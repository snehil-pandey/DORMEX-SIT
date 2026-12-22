/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated Allocation Concurrency, Correctness & Load Benchmark Suite.
 *
 * Exercises the real DORMEX domain engine (engine.ts + policyEngine.ts) and
 * DurableTransactionalRepository in an isolated temporary directory — zero
 * production/MongoDB Atlas data is ever touched.
 *
 * Covers all 12 verification scenarios + concurrent throughput & latency
 * percentiles (p50, p95, p99) at 50 / 100 / 200 simultaneous contenders.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInitialPlatformState } from './seed';
import {
  confirmSeatAllocation,
  evaluateCycleCapacity,
  joinWaitingRoomQueue,
  runRollingRefillForPool,
  setPriorityWindowState,
} from './engine';
import { decidePenaltyCase, proposePenaltyCase } from './policyEngine';
import { DurableTransactionalRepository } from './repository';
import type { PlatformStateSnapshot, PlatformUser, StudentRecord } from './types';

const TENANT_ID = 'tenant_nit_01';
const CYCLE_ID = 'cyc_nit_2026_autumn';
const TX_OPTS = { requireAcidTransactions: false };

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(3));
}

function summarizeLatencies(samplesMs: number[], elapsedMs: number) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  return {
    count: sorted.length,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    throughputOpsPerSec: Number(((sorted.length / Math.max(elapsedMs, 0.001)) * 1000).toFixed(1)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    minMs: Number((sorted[0] ?? 0).toFixed(3)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
  };
}

async function createTempRepo(prefix: string): Promise<{ repo: DurableTransactionalRepository; cleanup: () => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dormex-bench-${prefix}-`));
  const filePath = path.join(dir, 'state.json');
  const repo = new DurableTransactionalRepository(filePath);
  await repo.executeTransaction('init_baseline', TX_OPTS, (state) => {
    Object.assign(state, createInitialPlatformState());
  });
  return {
    repo,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort temp cleanup
      }
    },
  };
}

function addSyntheticStudents(
  state: PlatformStateSnapshot,
  count: number,
  options?: {
    prefix?: string;
    priorityCount?: number;
    gender?: 'MALE' | 'FEMALE';
  }
): { userId: string; studentId: string; isPriority: boolean }[] {
  const prefix = options?.prefix || 'bench';
  const priorityCount = options?.priorityCount || 0;
  const gender = options?.gender || 'MALE';
  const created: { userId: string; studentId: string; isPriority: boolean }[] = [];

  for (let i = 1; i <= count; i++) {
    const isPriority = i <= priorityCount;
    const studentId = `stu_${prefix}_${i}`;
    const userId = `usr_${prefix}_${i}`;
    const student: StudentRecord = {
      id: studentId,
      tenantId: TENANT_ID,
      userId,
      registrationNumber: `BENCH-${prefix.toUpperCase()}-${String(i).padStart(4, '0')}`,
      fullName: `Benchmark Student ${prefix}-${i}`,
      email: `${prefix}.${i}@bench.example.edu`,
      department: 'CSE',
      academicYear: 2 + (i % 3),
      gender,
      cgpa: Number((7.0 + (i % 25) * 0.1).toFixed(2)),
      distanceKm: 100 + i,
      quotaCategory: isPriority ? 'PWD' : 'GENERAL',
      assignedPriorityRank: isPriority ? i : null,
      applicationStatus: 'APPROVED',
      documentsVerified: true,
      isEligibleForAllocation: true,
      eligibilityNotes: 'Cleared for benchmark.',
      preferredPool: 'GENERAL',
      wishlistRoomNumbers: [],
      invitedRoommateStudentId: null,
      allocatedSeatId: null,
      allocatedRoomId: null,
      allocatedBuildingId: null,
      allocationConfirmedAt: null,
      feeTotalAmount: 45000,
      feePaidAmount: 45000,
      feeCleared: true,
      keyStatus: 'NOT_READY',
      checkInCompleted: false,
      clearanceStatus: 'NONE',
      clearanceCertificateId: null,
      documents: [],
      accommodationHistory: [],
    };
    const user: PlatformUser = {
      id: userId,
      tenantId: TENANT_ID,
      accountCategory: 'ORDINARY_USER',
      name: student.fullName,
      email: student.email,
      internalRoleId: 'role_student',
      canonicalRole: 'STUDENT',
      assignedBuildingId: null,
      supervisingWardenId: null,
      studentId,
      active: true,
      activationStatus: 'ACTIVE',
      appointedBy: 'usr_office_01',
      appointedAt: new Date().toISOString(),
      sessionVersion: 1,
    };
    state.students.push(student);
    state.users.push(user);
    created.push({ userId, studentId, isPriority });
  }
  return created;
}

function getAvailableActiveSeats(state: PlatformStateSnapshot, gender: 'MALE' | 'FEMALE' = 'MALE') {
  const activeBuildingIds = new Set(
    state.buildings
      .filter(
        (b) =>
          b.tenantId === TENANT_ID &&
          b.lifecycleState === 'ACTIVE' &&
          (b.genderPolicy === 'COED' || b.genderPolicy === gender)
      )
      .map((b) => b.id)
  );
  return state.seats.filter(
    (s) =>
      s.tenantId === TENANT_ID &&
      activeBuildingIds.has(s.buildingId) &&
      s.status === 'AVAILABLE' &&
      s.occupiedByStudentId === null
  );
}

function resetCycleForFreshAllocation(state: PlatformStateSnapshot) {
  const cycle = state.cycles.find((c) => c.id === CYCLE_ID)!;
  cycle.status = 'ACTIVE';
  cycle.maxTotalAdmissions = 20;
  cycle.standardCapBeforeRelease = 15;
  cycle.reservedPriorityPlaces = 5;
  cycle.admittedStandardCount = 0;
  cycle.admittedPriorityCount = 0;
  cycle.totalAdmittedCount = 0;
  cycle.priorityWindowOpen = true;

  // Activate seeded Kalam block in test fixture so ≥24 MALE seats are available in active buildings
  const kalam = state.buildings.find((b) => b.id === 'bldg_kalam');
  if (kalam) {
    kalam.lifecycleState = 'ACTIVE';
  }

  state.waitingRoom = [];
  for (const p of state.pools.filter((pool) => pool.cycleId === CYCLE_ID)) {
    p.active = true;
    p.activeTurnStudentId = null;
    p.turnStartedAt = null;
    p.turnExpiresAt = null;
  }
  for (const s of state.seats) {
    if (s.tenantId === TENANT_ID) {
      s.status = 'AVAILABLE';
      s.occupiedByStudentId = null;
      s.allocationId = null;
    }
  }
  for (const stu of state.students) {
    if (stu.tenantId === TENANT_ID) {
      stu.allocatedSeatId = null;
      stu.allocatedRoomId = null;
      stu.allocatedBuildingId = null;
      stu.allocationConfirmedAt = null;
    }
  }
  for (const r of state.rooms) {
    if (r.tenantId === TENANT_ID) {
      r.status = 'OPERATIONAL';
      r.occupiedCount = 0;
    }
  }
  for (const b of state.buildings) {
    if (b.tenantId === TENANT_ID) {
      b.occupiedSeats = 0;
    }
  }
  return cycle;
}

test('Scenario 1 & 2: 20-person limit with 15 standard + 5 reserved priority protection', () => {
  const state = createInitialPlatformState();
  resetCycleForFreshAllocation(state);
  const candidates = addSyntheticStudents(state, 22, { prefix: 's12', priorityCount: 5 });
  const seats = getAvailableActiveSeats(state, 'MALE');
  assert.ok(seats.length >= 20, `Need at least 20 active seats, found ${seats.length}`);

  for (const c of candidates) {
    joinWaitingRoomQueue(state, c.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: c.studentId,
    });
  }

  let confirmed = 0;
  let seatIdx = 0;
  for (let round = 0; round < 25; round++) {
    const active = state.waitingRoom.find(
      (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
    );
    if (!active) break;
    const cand = candidates.find((c) => c.studentId === active.studentId)!;
    confirmSeatAllocation(state, cand.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: cand.studentId,
      seatId: seats[seatIdx++].id,
      idempotencyKey: `idem_s12_${cand.studentId}`,
    });
    confirmed++;
  }

  const cycle = state.cycles.find((c) => c.id === CYCLE_ID)!;
  assert.equal(confirmed, 20);
  assert.equal(cycle.admittedPriorityCount, 5);
  assert.equal(cycle.admittedStandardCount, 15);
  assert.equal(cycle.totalAdmittedCount, 20);
  assert.equal(evaluateCycleCapacity(cycle).totalRemaining, 0);
  assert.equal(
    state.waitingRoom.filter((e) => e.cycleId === CYCLE_ID && e.status === 'ACTIVE_TURN').length,
    0,
    'No candidate should hold an active turn once 20-person cap is reached'
  );
});

test('Scenario 2b & 3: Standard capped at 15 while window open; closing releases 5 reserved within 20 cap', () => {
  const state = createInitialPlatformState();
  resetCycleForFreshAllocation(state);
  const stdCandidates = addSyntheticStudents(state, 18, { prefix: 's2b', priorityCount: 0 });
  const seats = getAvailableActiveSeats(state, 'MALE');
  assert.ok(seats.length >= 20);

  for (const c of stdCandidates) {
    joinWaitingRoomQueue(state, c.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: c.studentId,
    });
  }

  let confirmed = 0;
  for (let i = 0; i < 18; i++) {
    const active = state.waitingRoom.find(
      (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
    );
    if (!active) break;
    const cand = stdCandidates.find((c) => c.studentId === active.studentId)!;
    confirmSeatAllocation(state, cand.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: cand.studentId,
      seatId: seats[i].id,
    });
    confirmed++;
  }

  const cycle = state.cycles.find((c) => c.id === CYCLE_ID)!;
  assert.equal(confirmed, 15);
  assert.equal(cycle.admittedStandardCount, 15);
  assert.equal(cycle.admittedPriorityCount, 0);
  assert.equal(evaluateCycleCapacity(cycle).priorityReservedRemaining, 5);
  assert.equal(evaluateCycleCapacity(cycle).canAdmitStandardCandidate, false);
  assert.equal(evaluateCycleCapacity(cycle).canAdmitPriorityCandidate, true);

  setPriorityWindowState(state, 'usr_chief_01', {
    tenantId: TENANT_ID,
    cycleId: CYCLE_ID,
    priorityWindowOpen: false,
  });

  const capReleased = evaluateCycleCapacity(cycle);
  assert.equal(capReleased.standardRemaining, 5);
  assert.equal(capReleased.priorityReservedRemaining, 0);
  assert.equal(capReleased.totalRemaining, 5);

  let postCloseConfirmed = 0;
  for (let i = 0; i < 5; i++) {
    const active = state.waitingRoom.find(
      (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
    );
    if (!active) break;
    const cand = stdCandidates.find((c) => c.studentId === active.studentId)!;
    confirmSeatAllocation(state, cand.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: cand.studentId,
      seatId: seats[15 + i].id,
    });
    postCloseConfirmed++;
  }
  assert.equal(postCloseConfirmed, 3);
  assert.equal(cycle.totalAdmittedCount, 18);
  assert.ok(cycle.totalAdmittedCount <= 20);
});

test('Scenario 4, 5 & 6: Simultaneous queue entry, seat-claim race (no double-allocation), and idempotent duplicate submissions', async () => {
  const { repo, cleanup } = await createTempRepo('race');
  try {
    await repo.executeTransaction('seed_race', TX_OPTS, (state) => {
      resetCycleForFreshAllocation(state);
      addSyntheticStudents(state, 50, { prefix: 'race', priorityCount: 5 });
    });

    const entryLatencies: number[] = [];
    let entryErrors = 0;
    const entryStart = performance.now();
    await Promise.all(
      Array.from({ length: 50 }, (_, idx) => {
        const i = idx + 1;
        const t0 = performance.now();
        return repo
          .executeTransaction(`join_${i}`, TX_OPTS, (state) => {
            joinWaitingRoomQueue(state, `usr_race_${i}`, {
              tenantId: TENANT_ID,
              cycleId: CYCLE_ID,
              poolCode: 'GENERAL',
              studentId: `stu_race_${i}`,
            });
          })
          .catch(() => {
            entryErrors++;
          })
          .finally(() => {
            entryLatencies.push(performance.now() - t0);
          });
      })
    );
    const entryElapsed = performance.now() - entryStart;
    assert.equal(entryErrors, 0);

    // Duplicate queue entry rejected
    await assert.rejects(
      () =>
        repo.executeTransaction('dup_join', TX_OPTS, (state) => {
          joinWaitingRoomQueue(state, 'usr_race_1', {
            tenantId: TENANT_ID,
            cycleId: CYCLE_ID,
            poolCode: 'GENERAL',
            studentId: 'stu_race_1',
          });
        }),
      /already registered/i
    );

    const snap = repo.getStateSnapshot();
    const targetSeat = getAvailableActiveSeats(snap, 'MALE')[0];
    const activeEntry = snap.waitingRoom.find(
      (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
    )!;
    assert.ok(activeEntry, 'One student must hold the active turn');

    // 20 contenders simultaneously race for the exact same seat
    let claimSuccess = 0;
    let claimRejected = 0;
    const raceLatencies: number[] = [];
    const raceStart = performance.now();
    await Promise.all(
      Array.from({ length: 20 }, (_, idx) => {
        const studentNum = idx + 1;
        const t0 = performance.now();
        return repo
          .executeTransaction(`race_claim_${studentNum}`, TX_OPTS, (state) => {
            confirmSeatAllocation(state, `usr_race_${studentNum}`, {
              tenantId: TENANT_ID,
              cycleId: CYCLE_ID,
              poolCode: 'GENERAL',
              studentId: `stu_race_${studentNum}`,
              seatId: targetSeat.id,
              idempotencyKey: `idem_race_${studentNum}`,
            });
          })
          .then(() => {
            claimSuccess++;
          })
          .catch(() => {
            claimRejected++;
          })
          .finally(() => {
            raceLatencies.push(performance.now() - t0);
          });
      })
    );
    const raceElapsed = performance.now() - raceStart;
    assert.equal(claimSuccess, 1, 'Exactly one contender may claim the contested seat');
    assert.equal(claimRejected, 19);

    // Idempotent retry by the winner returns idempotentReplay: true without double-counting
    const winnerSuffix = activeEntry.studentId.replace('stu_', '');
    const replayTx = await repo.executeTransaction('replay_winner', TX_OPTS, (state) => {
      return confirmSeatAllocation(state, `usr_${winnerSuffix}`, {
        tenantId: TENANT_ID,
        cycleId: CYCLE_ID,
        poolCode: 'GENERAL',
        studentId: activeEntry.studentId,
        seatId: targetSeat.id,
        idempotencyKey: `idem_${winnerSuffix}`,
      });
    });
    assert.equal(replayTx.result.idempotentReplay, true);
    assert.equal(repo.getStateSnapshot().cycles.find((c) => c.id === CYCLE_ID)!.totalAdmittedCount, 1);

    console.log(
      '[BENCH:SEAT_CLAIM_RACE_20x1]',
      JSON.stringify({
        join50: summarizeLatencies(entryLatencies, entryElapsed),
        race20: summarizeLatencies(raceLatencies, raceElapsed),
        claimSuccess,
        claimRejected,
      })
    );
  } finally {
    cleanup();
  }
});

test('Scenario 7, 8 & 9: Turn expiration, penalty application, cancellation & auto-advancement', () => {
  const state = createInitialPlatformState();
  resetCycleForFreshAllocation(state);
  const candidates = addSyntheticStudents(state, 3, { prefix: 'exp', priorityCount: 0 });
  const seats = getAvailableActiveSeats(state, 'MALE');

  // Seed an active PENALTY_DISCIPLINARY policy for Scenario 8 due-process testing
  const nowIso = new Date().toISOString();
  state.policyVersions = [
    ...(state.policyVersions || []),
    {
      id: 'pol_pen_bench_v1',
      tenantId: TENANT_ID,
      policyFamilyKey: 'penalty_disciplinary_default',
      domain: 'PENALTY_DISCIPLINARY',
      version: 1,
      title: 'Benchmark Disciplinary Policy',
      description: 'Due-process penalty verification policy.',
      lifecycleState: 'ACTIVE',
      effectiveFrom: nowIso,
      effectiveUntil: null,
      previousVersionId: null,
      config: {
        rules: [
          {
            violationCode: 'TURN_ABUSE_NO_SHOW',
            label: 'Repeated Turn No-Show',
            severity: 'MEDIUM',
            monetaryFineAmount: 500,
            nonMonetaryConsequence: 'WAITLIST_COOLDOWN_24H',
            evidenceRequired: true,
            minimumEvidenceCount: 1,
            repeatOffenceThreshold: 2,
            repeatEscalatedConsequence: 'DISCIPLINARY_HOLD',
            requiresApprovalRole: 'CHIEF_WARDEN',
            autoApplyProhibited: true,
            impactsAllocationEligibility: true,
            allocationScorePenalty: 50,
            appealWindowDays: 7,
            defaultExpiryDays: 30,
          },
        ],
      },
      validationPassed: true,
      conflicts: [],
      createdByUserId: 'usr_chief_01',
      createdAt: nowIso,
      updatedAt: nowIso,
      submittedByUserId: 'usr_chief_01',
      approvedByUserId: 'usr_chief_01',
      approvedAt: nowIso,
      activatedAt: nowIso,
      retiredAt: null,
      revisionNotes: 'Seeded benchmark disciplinary policy.',
    },
  ];

  for (const c of candidates) {
    joinWaitingRoomQueue(state, c.userId, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      poolCode: 'GENERAL',
      studentId: c.studentId,
    });
  }

  const firstActive = state.waitingRoom.find(
    (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
  )!;
  assert.ok(firstActive?.turnExpiresAt);

  // Scenario 7: Advance clock past turn expiry -> fail with TURN_EXPIRED and auto-advance queue
  const expiredNowIso = new Date(new Date(firstActive.turnExpiresAt!).getTime() + 1000).toISOString();
  const firstUserId = candidates.find((c) => c.studentId === firstActive.studentId)!.userId;
  assert.throws(
    () =>
      confirmSeatAllocation(state, firstUserId, {
        tenantId: TENANT_ID,
        cycleId: CYCLE_ID,
        poolCode: 'GENERAL',
        studentId: firstActive.studentId,
        seatId: seats[0].id,
        nowIso: expiredNowIso,
      }),
    /expired/i
  );

  assert.equal(state.waitingRoom.find((e) => e.studentId === firstActive.studentId)!.status, 'EXPIRED');
  const nextActive = state.waitingRoom.find(
    (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
  );
  assert.ok(nextActive && nextActive.studentId !== firstActive.studentId);

  // Scenario 8: Penalty case proposal + Chief Warden approval (server-side due-process)
  const deputy = state.users.find((u) => u.canonicalRole === 'DEPUTY_WARDEN' && u.tenantId === TENANT_ID)!;
  const chief = state.users.find((u) => u.canonicalRole === 'CHIEF_WARDEN' && u.tenantId === TENANT_ID)!;
  const penaltyCase = proposePenaltyCase(state, deputy, {
    tenantId: TENANT_ID,
    studentId: firstActive.studentId,
    violationCode: 'TURN_ABUSE_NO_SHOW',
    evidenceRefs: ['audit:turn_expired_1'],
    notes: 'Automated benchmark verification of due-process penalty workflow.',
  });
  assert.equal(penaltyCase.status, 'PENDING_APPROVAL');
  const decided = decidePenaltyCase(state, chief, TENANT_ID, penaltyCase.id, {
    approve: true,
    notes: 'Approved in test.',
  });
  assert.equal(decided.status, 'ACTIVE');

  // Scenario 9: Cancellation (withdrawing active turn) + rolling refill auto-advancement
  nextActive!.status = 'WITHDRAWN';
  const refill = runRollingRefillForPool(state, CYCLE_ID, 'GENERAL', expiredNowIso);
  assert.ok(refill.advancedStudentId && refill.advancedStudentId !== nextActive!.studentId);
});

test('Scenario 10, 11 & 12: Pool isolation (GENERAL vs MERIT), stale client conflict, and multi-session consistency', async () => {
  const { repo, cleanup } = await createTempRepo('iso');
  try {
    await repo.executeTransaction('seed_iso', TX_OPTS, (state) => {
      resetCycleForFreshAllocation(state);
      const gen = addSyntheticStudents(state, 2, { prefix: 'gen' });
      const mer = addSyntheticStudents(state, 2, { prefix: 'mer', priorityCount: 1 });
      for (const c of gen) {
        joinWaitingRoomQueue(state, c.userId, {
          tenantId: TENANT_ID,
          cycleId: CYCLE_ID,
          poolCode: 'GENERAL',
          studentId: c.studentId,
        });
      }
      for (const c of mer) {
        joinWaitingRoomQueue(state, c.userId, {
          tenantId: TENANT_ID,
          cycleId: CYCLE_ID,
          poolCode: 'MERIT',
          studentId: c.studentId,
        });
      }
    });

    const snapA = repo.getStateSnapshot();
    const snapB = repo.getStateSnapshot();
    assert.equal(snapA.waitingRoom.length, snapB.waitingRoom.length);

    const genActive = snapA.waitingRoom.find((e) => e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN')!;
    const merActive = snapA.waitingRoom.find((e) => e.poolCode === 'MERIT' && e.status === 'ACTIVE_TURN')!;
    assert.notEqual(genActive.studentId, merActive.studentId);

    const genUser = snapA.users.find((u) => u.studentId === genActive.studentId)!;
    const availSeat = getAvailableActiveSeats(snapA, 'MALE')[0];

    // Cross-pool confirmation rejected
    await assert.rejects(
      () =>
        repo.executeTransaction('cross_pool_attempt', TX_OPTS, (state) => {
          confirmSeatAllocation(state, genUser.id, {
            tenantId: TENANT_ID,
            cycleId: CYCLE_ID,
            poolCode: 'MERIT',
            studentId: genActive.studentId,
            seatId: availSeat.id,
          });
        }),
      /does not hold an active seat-selection turn/i
    );

    // Session A confirms in GENERAL; Session B (stale seat view) rejected
    await repo.executeTransaction('gen_confirm', TX_OPTS, (state) => {
      confirmSeatAllocation(state, genUser.id, {
        tenantId: TENANT_ID,
        cycleId: CYCLE_ID,
        poolCode: 'GENERAL',
        studentId: genActive.studentId,
        seatId: availSeat.id,
      });
    });

    const merUser = snapB.users.find((u) => u.studentId === merActive.studentId)!;
    await assert.rejects(
      () =>
        repo.executeTransaction('stale_client_claim', TX_OPTS, (state) => {
          confirmSeatAllocation(state, merUser.id, {
            tenantId: TENANT_ID,
            cycleId: CYCLE_ID,
            poolCode: 'MERIT',
            studentId: merActive.studentId,
            seatId: availSeat.id,
          });
        }),
      /no longer available/i
    );

    // Multi-session consistency: MERIT active turn remains untouched
    const freshSnap = repo.getStateSnapshot();
    assert.equal(
      freshSnap.waitingRoom.find((e) => e.poolCode === 'MERIT' && e.studentId === merActive.studentId)?.status,
      'ACTIVE_TURN'
    );
  } finally {
    cleanup();
  }
});

test('Load Benchmark: Measured latency percentiles (p50/p95/p99) at 50, 100, and 200 simultaneous contenders', async () => {
  for (const concurrency of [50, 100, 200]) {
    const { repo, cleanup } = await createTempRepo(`load-${concurrency}`);
    try {
      await repo.executeTransaction('seed_load', TX_OPTS, (state) => {
        resetCycleForFreshAllocation(state);
        addSyntheticStudents(state, concurrency, { prefix: `ld${concurrency}`, priorityCount: 5 });
      });

      const joinLatencies: number[] = [];
      let joinErrors = 0;
      const tJoinStart = performance.now();
      await Promise.all(
        Array.from({ length: concurrency }, (_, idx) => {
          const i = idx + 1;
          const t0 = performance.now();
          return repo
            .executeTransaction(`load_join_${i}`, TX_OPTS, (state) => {
              joinWaitingRoomQueue(state, `usr_ld${concurrency}_${i}`, {
                tenantId: TENANT_ID,
                cycleId: CYCLE_ID,
                poolCode: 'GENERAL',
                studentId: `stu_ld${concurrency}_${i}`,
              });
            })
            .catch(() => {
              joinErrors++;
            })
            .finally(() => {
              joinLatencies.push(performance.now() - t0);
            });
        })
      );
      const joinElapsed = performance.now() - tJoinStart;

      const seats = getAvailableActiveSeats(repo.getStateSnapshot(), 'MALE');
      const allocLatencies: number[] = [];
      let allocErrors = 0;
      let allocCount = 0;
      const tAllocStart = performance.now();
      for (let i = 0; i < 20; i++) {
        const cur = repo.getStateSnapshot();
        const active = cur.waitingRoom.find(
          (e) => e.cycleId === CYCLE_ID && e.poolCode === 'GENERAL' && e.status === 'ACTIVE_TURN'
        );
        if (!active) break;
        const userId = `usr_ld${concurrency}_${active.studentId.split('_').pop()}`;
        const t0 = performance.now();
        try {
          await repo.executeTransaction(`load_alloc_${i}`, TX_OPTS, (state) => {
            confirmSeatAllocation(state, userId, {
              tenantId: TENANT_ID,
              cycleId: CYCLE_ID,
              poolCode: 'GENERAL',
              studentId: active.studentId,
              seatId: seats[i].id,
              idempotencyKey: `idem_ld${concurrency}_${i}`,
            });
          });
          allocCount++;
        } catch {
          allocErrors++;
        } finally {
          allocLatencies.push(performance.now() - t0);
        }
      }
      const allocElapsed = performance.now() - tAllocStart;

      const finalSnap = repo.getStateSnapshot();
      const finalCycle = finalSnap.cycles.find((c) => c.id === CYCLE_ID)!;
      const occupiedSeats = finalSnap.seats.filter((s) => s.tenantId === TENANT_ID && s.status === 'OCCUPIED');
      const uniqueOccupants = new Set(occupiedSeats.map((s) => s.occupiedByStudentId));
      assert.equal(joinErrors, 0);
      assert.equal(allocErrors, 0);
      assert.equal(allocCount, 20);
      assert.equal(finalCycle.totalAdmittedCount, 20);
      assert.equal(occupiedSeats.length, 20);
      assert.equal(uniqueOccupants.size, 20);

      console.log(
        `[BENCH:${concurrency}_CONTENDERS]`,
        JSON.stringify({
          join: summarizeLatencies(joinLatencies, joinElapsed),
          joinErrors,
          confirm20Seats: summarizeLatencies(allocLatencies, allocElapsed),
          allocErrors,
          finalAdmitted: finalCycle.totalAdmittedCount,
          admittedPriority: finalCycle.admittedPriorityCount,
          admittedStandard: finalCycle.admittedStandardCount,
        })
      );
    } finally {
      cleanup();
    }
  }
});
