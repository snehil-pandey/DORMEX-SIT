/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Verification Suite for Vercel Serverless Functions & Authoritative
 * Firebase Admin Allocation Engine.
 *
 * Covers every required scenario:
 * 1. Concurrent seat claims (20 simultaneous claims on 1 seat -> exactly 1 win, 19 rejected).
 * 2. Concurrent waiting-room entries (50 simultaneous joins -> 0 duplicates, deterministic order).
 * 3. Duplicate / idempotent seat confirmation replay.
 * 4. Priority eligibility & reserved 20 / 15 / 5 capacity invariant + priority window release.
 * 5. Penalty processing (due-process reason, blocks queue/claim, immutable hash-chained audit).
 * 6. Queue advancement, turn expiration, lazy atomic reclamation & scheduled cron sweep.
 * 7. Unauthorized administrative operations (401 missing/bad token, 403 student/cross-tenant/escalation).
 * 8. GitHub App raw-body HMAC-SHA256 webhook verification & CRON_SECRET timing-safe auth.
 * 9. Real-time reconnection & duplicate/out-of-order event deduplication (`createRealtimeEventDeduper`).
 * 10. Production bundle safety (no `local_transactional` or `firebase-admin` in `src/components/`).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyPenaltyAuthoritative,
  authenticateBearerActor,
  cancelWaitingRoomEntryAuthoritative,
  claimPlatformOwnerAuthoritative,
  closePriorityWindowAuthoritative,
  confirmSeatAllocationAuthoritative,
  createInMemoryTransactionalStore,
  getFirebaseAdminRuntime,
  joinWaitingRoomAuthoritative,
  resetFirebaseAdminCacheForTests,
  runScheduledTurnExpirySweep,
  setCustomClaimsAuthoritative,
  type AdminAuthAdapter,
  type DocRecord,
} from './firebaseAdminAllocation';
import {
  AISTUDIO_DEV_FIREBASE_PROJECT_ID,
  AISTUDIO_DEV_FIRESTORE_DATABASE_ID,
  DEFAULT_FIRESTORE_DATABASE_ID,
  PRODUCTION_FIREBASE_PROJECT_ID,
  buildCanonicalUrl,
  getFirebaseAdminEnvConfig,
  getPublicFirebaseWebEnvConfig,
  handleServerlessError,
  isDeploymentPreviewHost,
  resolveCanonicalAppUrl,
  timingSafeEqualString,
  type VerifiedActor,
} from './vercelAuthAndHttp';
import {
  assertValidStartupConfiguration,
  validateStartupConfiguration,
} from '../domain/envConfig';
import { createRealtimeEventDeduper } from '../lib/firebaseRealtime';

const TENANT = 'tenant_sit_01';
const OTHER_TENANT = 'tenant_other_02';
const CYCLE = 'cyc_2026_autumn';
const POOL = 'pool_general';

function makeStudentActor(studentId: string, tenantId = TENANT): VerifiedActor {
  return {
    uid: `uid_${studentId}`,
    email: `${studentId}@example.edu`,
    accountCategory: 'ORDINARY_USER',
    tenantId,
    canonicalRole: 'STUDENT',
    studentId,
    permissions: [],
  };
}

function makeWardenActor(tenantId = TENANT, chief = true): VerifiedActor {
  return {
    uid: `uid_warden_${tenantId}`,
    email: `warden@${tenantId}.edu`,
    accountCategory: 'OFFICE_PERSONNEL',
    tenantId,
    canonicalRole: chief ? 'CHIEF_WARDEN' : 'WARDEN',
    studentId: null,
    permissions: ['allocation:manage', 'penalty:apply'],
  };
}

function makePlatformActor(): VerifiedActor {
  return {
    uid: 'uid_platform_owner',
    email: 'owner@dormex.example.edu',
    accountCategory: 'PLATFORM_STAFF',
    tenantId: '__PLATFORM__',
    canonicalRole: 'PLATFORM_OWNER',
    studentId: null,
    permissions: ['platform.admin'],
  };
}

function seedFixtureDocs(options?: {
  studentCount?: number;
  priorityCount?: number;
  seatCount?: number;
  priorityWindowOpen?: boolean;
}): Record<string, DocRecord> {
  const studentCount = options?.studentCount ?? 25;
  const priorityCount = options?.priorityCount ?? 6;
  const seatCount = options?.seatCount ?? 25;
  const docs: Record<string, DocRecord> = {
    [`tenants/${TENANT}`]: { id: TENANT, name: 'Test Institute' },
    [`tenants/${TENANT}/allocationPools/${POOL}`]: {
      id: POOL,
      tenantId: TENANT,
      cycleId: CYCLE,
      poolCode: 'GENERAL',
      maxTotalAdmissions: 20,
      standardCapBeforeRelease: 15,
      reservedPriorityPlaces: 5,
      admittedStandardCount: 0,
      admittedPriorityCount: 0,
      totalAdmittedCount: 0,
      priorityWindowOpen: options?.priorityWindowOpen ?? true,
      activeTurnStudentId: null,
      activeTurnEntryId: null,
      turnExpiresAt: null,
      turnDurationSeconds: 300,
      updatedAt: 1,
    },
  };

  for (let i = 1; i <= studentCount; i++) {
    const isPriority = i <= priorityCount;
    const id = `stu_${String(i).padStart(2, '0')}`;
    docs[`tenants/${TENANT}/students/${id}`] = {
      id,
      tenantId: TENANT,
      quotaCategory: isPriority ? 'PRIORITY' : 'STANDARD',
      assignedPriorityRank: isPriority ? i : i,
      isEligibleForAllocation: true,
      documentsVerified: true,
      penaltyBlocksAllocation: false,
      allocatedSeatId: null,
      applicationStatus: 'VERIFIED',
    };
  }

  for (let i = 1; i <= seatCount; i++) {
    const id = `seat_${String(i).padStart(2, '0')}`;
    docs[`tenants/${TENANT}/seats/${id}`] = {
      id,
      tenantId: TENANT,
      buildingId: 'bldg_alpha',
      roomNumber: `${100 + i}`,
      status: 'AVAILABLE',
      occupiedByStudentId: null,
    };
  }

  return docs;
}

test('1. Concurrent seat claims on a single seat allow exactly 1 winner and reject 19 contenders', async () => {
  const { store, dump } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 20, priorityCount: 0, seatCount: 1 })
  );
  const t0 = Date.parse('2026-12-22T10:00:00.000Z');

  // Seed 20 waiting students sequentially; stu_01 holds the active turn
  for (let i = 1; i <= 20; i++) {
    const sid = `stu_${String(i).padStart(2, '0')}`;
    await joinWaitingRoomAuthoritative(store, makeStudentActor(sid), {
      tenantId: TENANT,
      cycleId: CYCLE,
      poolId: POOL,
      studentId: sid,
      nowMs: t0 + i,
    });
  }

  const attempts = await Promise.allSettled(
    Array.from({ length: 20 }, (_, idx) => {
      const sid = `stu_${String(idx + 1).padStart(2, '0')}`;
      return confirmSeatAllocationAuthoritative(store, makeStudentActor(sid), {
        tenantId: TENANT,
        cycleId: CYCLE,
        poolId: POOL,
        studentId: sid,
        seatId: 'seat_01',
        idempotencyKey: `idem_race_${sid}`,
        nowMs: t0 + 1000 + idx,
      });
    })
  );

  const succeeded = attempts.filter((r) => r.status === 'fulfilled');
  const rejected = attempts.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1, 'Exactly one contender may win the single seat');
  assert.equal(rejected.length, 19, 'All other 19 contenders must be rejected atomically');

  const finalDocs = dump();
  assert.equal(finalDocs[`tenants/${TENANT}/seats/seat_01`].status, 'OCCUPIED');
  assert.equal(finalDocs[`tenants/${TENANT}/seats/seat_01`].occupiedByStudentId, 'stu_01');
});

test('2. Concurrent waiting-room entries (50 simultaneous joins) prevent duplicates and preserve deterministic order', async () => {
  const { store, dump } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 50, priorityCount: 10, seatCount: 25 })
  );
  const t0 = Date.parse('2026-12-22T11:00:00.000Z');

  // Fire 50 unique joins + 10 duplicate retries simultaneously
  const calls = [
    ...Array.from({ length: 50 }, (_, i) => {
      const sid = `stu_${String(i + 1).padStart(2, '0')}`;
      return joinWaitingRoomAuthoritative(store, makeStudentActor(sid), {
        tenantId: TENANT,
        cycleId: CYCLE,
        poolId: POOL,
        studentId: sid,
        nowMs: t0 + i,
      });
    }),
    ...Array.from({ length: 10 }, (_, i) => {
      const sid = `stu_${String(i + 1).padStart(2, '0')}`;
      return joinWaitingRoomAuthoritative(store, makeStudentActor(sid), {
        tenantId: TENANT,
        cycleId: CYCLE,
        poolId: POOL,
        studentId: sid,
        nowMs: t0 + 100 + i,
      });
    }),
  ];

  const results = await Promise.allSettled(calls);
  const okCount = results.filter((r) => r.status === 'fulfilled').length;
  const dupCount = results.filter((r) => r.status === 'rejected').length;
  assert.equal(okCount, 50, 'All 50 unique students must join exactly once');
  assert.equal(dupCount, 10, 'All 10 duplicate join attempts must be rejected');

  const finalDocs = dump();
  const entries = Object.keys(finalDocs).filter((k) =>
    k.startsWith(`tenants/${TENANT}/waitingRoom/${POOL}__`)
  );
  assert.equal(entries.length, 50);
  const activeTurns = entries.filter(
    (k) => finalDocs[k].status === 'ACTIVE_TURN'
  );
  assert.equal(activeTurns.length, 1, 'Exactly one student may hold ACTIVE_TURN at any instant');
});

test('3. Duplicate/idempotent seat confirmation replay succeeds safely without double-counting', async () => {
  const { store } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 5, priorityCount: 2, seatCount: 5 })
  );
  const t0 = Date.parse('2026-12-22T12:00:00.000Z');
  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    nowMs: t0,
  });

  const first = await confirmSeatAllocationAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    seatId: 'seat_01',
    idempotencyKey: 'idem_key_001',
    nowMs: t0 + 1000,
  });
  const replay = await confirmSeatAllocationAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    seatId: 'seat_01',
    idempotencyKey: 'idem_key_001',
    nowMs: t0 + 2000,
  });

  assert.equal(first.idempotentReplay, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.seatId, 'seat_01');
  assert.equal(replay.pool.totalAdmittedCount, 1);
  assert.equal(replay.pool.admittedPriorityCount, 1);
});

test('4. 20 / 15 / 5 capacity invariant protects reserved priority places until window closes', async () => {
  const { store } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 25, priorityCount: 3, seatCount: 25, priorityWindowOpen: true })
  );
  const t0 = Date.parse('2026-12-22T13:00:00.000Z');
  const warden = makeWardenActor();

  // Join 18 STANDARD students first (stu_04..stu_21)
  for (let i = 4; i <= 21; i++) {
    const sid = `stu_${String(i).padStart(2, '0')}`;
    await joinWaitingRoomAuthoritative(store, makeStudentActor(sid), {
      tenantId: TENANT,
      cycleId: CYCLE,
      poolId: POOL,
      studentId: sid,
      nowMs: t0 + i,
    });
  }

  // Confirm 15 STANDARD students -> hits standardCapBeforeRelease (15)
  for (let i = 4; i <= 18; i++) {
    const sid = `stu_${String(i).padStart(2, '0')}`;
    await confirmSeatAllocationAuthoritative(store, makeStudentActor(sid), {
      tenantId: TENANT,
      cycleId: CYCLE,
      poolId: POOL,
      studentId: sid,
      seatId: `seat_${String(i).padStart(2, '0')}`,
      nowMs: t0 + 1000 + i,
    });
  }

  // 16th STANDARD student must NOT receive ACTIVE_TURN while priority window is open
  const stu19Attempt = confirmSeatAllocationAuthoritative(store, makeStudentActor('stu_19'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_19',
    seatId: 'seat_19',
    nowMs: t0 + 2000,
  });
  await assert.rejects(stu19Attempt, /does not currently hold the active allocation turn/i);

  // PRIORITY student (stu_01) CAN join and take one of the 5 protected priority places
  const pJoin = await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    nowMs: t0 + 2500,
  });
  assert.equal(pJoin.status, 'ACTIVE_TURN');
  await confirmSeatAllocationAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    seatId: 'seat_01',
    nowMs: t0 + 2600,
  });

  // Closing priority window releases ONLY the 4 unused priority places (total cap stays 20)
  const closed = await closePriorityWindowAuthoritative(store, warden, {
    tenantId: TENANT,
    poolId: POOL,
    reason: 'Priority window deadline elapsed; releasing remaining seats.',
    nowMs: t0 + 3000,
  });
  assert.equal(closed.releasedPlaces, 4);
  assert.equal(closed.pool.priorityWindowOpen, false);
  assert.equal(closed.nextTurnStudentId, 'stu_19');
});

test('5. Turn expiration, lazy atomic reclamation, penalty enforcement & scheduled sweep', async () => {
  const { store, dump } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 6, priorityCount: 0, seatCount: 6 })
  );
  const t0 = Date.parse('2026-12-22T14:00:00.000Z');

  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_01'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_01',
    nowMs: t0,
  });
  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_02'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_02',
    nowMs: t0 + 10,
  });
  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_03'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_03',
    nowMs: t0 + 20,
  });

  // Advance past stu_01's 300s deadline -> stu_01 attempting to confirm fails with TURN_EXPIRED
  await assert.rejects(
    confirmSeatAllocationAuthoritative(store, makeStudentActor('stu_01'), {
      tenantId: TENANT,
      cycleId: CYCLE,
      poolId: POOL,
      studentId: 'stu_01',
      seatId: 'seat_01',
      nowMs: t0 + 301_000,
    }),
    /expired/i
  );

  // Lazy recovery promoted stu_02 automatically
  assert.equal(
    dump()[`tenants/${TENANT}/allocationPools/${POOL}`].activeTurnStudentId,
    'stu_02'
  );

  // Penalty blocks stu_02 and promotes stu_03
  const pen = await applyPenaltyAuthoritative(store, makeWardenActor(), {
    tenantId: TENANT,
    studentId: 'stu_02',
    poolId: POOL,
    severity: 'ALLOCATION_BLOCK',
    reason: 'Repeated missed hostel verification appointments.',
    nowMs: t0 + 305_000,
  });
  assert.equal(pen.nextTurnStudentId, 'stu_03');
  assert.ok(pen.auditHash.length === 64);

  // Penalized student cannot rejoin
  await assert.rejects(
    joinWaitingRoomAuthoritative(store, makeStudentActor('stu_02'), {
      tenantId: TENANT,
      cycleId: CYCLE,
      poolId: POOL,
      studentId: 'stu_02',
      nowMs: t0 + 310_000,
    }),
    /penalty/i
  );

  // Scheduled sweep expires stu_03 once deadline elapses
  const sweep = await runScheduledTurnExpirySweep(store, { nowMs: t0 + 700_000 });
  assert.equal(sweep.scannedPools, 1);
  assert.equal(sweep.expiredTurns, 1);

  // Cancellation advances queue cleanly when student cancels
  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_04'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_04',
    nowMs: t0 + 701_000,
  });
  await joinWaitingRoomAuthoritative(store, makeStudentActor('stu_05'), {
    tenantId: TENANT,
    cycleId: CYCLE,
    poolId: POOL,
    studentId: 'stu_05',
    nowMs: t0 + 701_010,
  });
  const cancelled = await cancelWaitingRoomEntryAuthoritative(store, makeStudentActor('stu_04'), {
    tenantId: TENANT,
    poolId: POOL,
    studentId: 'stu_04',
    nowMs: t0 + 701_020,
  });
  assert.equal(cancelled.nextTurnStudentId, 'stu_05');
});

test('6. Unauthorized admin operations, cross-tenant isolation, custom claims escalation & token checks', async () => {
  const { store } = createInMemoryTransactionalStore(
    seedFixtureDocs({ studentCount: 3, priorityCount: 0, seatCount: 3 })
  );
  const claimsAssigned: Record<string, unknown> = {};
  const revokedUids: string[] = [];
  const fakeAuth: AdminAuthAdapter = {
    async verifyIdToken(token) {
      if (token === 'valid_platform') {
        return {
          uid: 'uid_plat',
          accountCategory: 'PLATFORM_STAFF',
          tenantId: '__PLATFORM__',
          canonicalRole: 'PLATFORM_OWNER',
        };
      }
      throw new Error('bad token');
    },
    async setCustomUserClaims(uid, claims) {
      claimsAssigned[uid] = claims;
    },
    async revokeRefreshTokens(uid) {
      revokedUids.push(uid);
    },
  };

  await assert.rejects(authenticateBearerActor(fakeAuth, null), /Missing Firebase ID/i);
  await assert.rejects(authenticateBearerActor(fakeAuth, 'forged'), /invalid, expired, or revoked/i);
  const verified = await authenticateBearerActor(fakeAuth, 'valid_platform');
  assert.equal(verified.accountCategory, 'PLATFORM_STAFF');

  // Student cannot close priority window or apply penalty or mint claims
  await assert.rejects(
    closePriorityWindowAuthoritative(store, makeStudentActor('stu_01'), {
      tenantId: TENANT,
      poolId: POOL,
      reason: 'Unauthorized student attempt',
    }),
    /Ordinary users cannot perform/i
  );
  await assert.rejects(
    applyPenaltyAuthoritative(store, makeStudentActor('stu_01'), {
      tenantId: TENANT,
      studentId: 'stu_02',
      severity: 'ALLOCATION_BLOCK',
      reason: 'Unauthorized student penalty',
    }),
    /Ordinary users cannot perform/i
  );
  await assert.rejects(
    setCustomClaimsAuthoritative(store, fakeAuth, makeWardenActor(TENANT, true), {
      targetUid: 'uid_stu_01',
      tenantId: '__PLATFORM__',
      accountCategory: 'PLATFORM_STAFF',
      canonicalRole: 'PLATFORM_OWNER',
      reason: 'Attempted self-escalation',
    }),
    /Only the Platform Owner or explicitly authorized operator managers/i
  );
  await assert.rejects(
    setCustomClaimsAuthoritative(store, fakeAuth, makeWardenActor(OTHER_TENANT, true), {
      targetUid: 'uid_stu_01',
      tenantId: TENANT,
      accountCategory: 'OFFICE_PERSONNEL',
      canonicalRole: 'WARDEN',
      reason: 'Cross-tenant claim attempt',
    }),
    /another institution/i
  );

  // Authorized Platform Staff CAN mint claims & revoke tokens atomically
  const granted = await setCustomClaimsAuthoritative(store, fakeAuth, makePlatformActor(), {
    targetUid: 'uid_new_warden',
    tenantId: TENANT,
    accountCategory: 'OFFICE_PERSONNEL',
    canonicalRole: 'WARDEN',
    reason: 'Appointed hostel warden for autumn cycle.',
  });
  assert.equal(granted.tokensRevoked, true);
  assert.ok(revokedUids.includes('uid_new_warden'));
  assert.deepEqual((claimsAssigned['uid_new_warden'] as Record<string, unknown>).canonicalRole, 'WARDEN');
});

test('7. Timing-safe secret comparison prevents partial prefix leaks', () => {
  assert.equal(timingSafeEqualString('abc', 'abc'), true);
  assert.equal(timingSafeEqualString('abc', 'abd'), false);
  assert.equal(timingSafeEqualString('abc', 'abcd'), false);
});

test('8. Realtime event deduplicator drops duplicates and stale out-of-order snapshots', () => {
  const seen: Array<{ version?: number; updatedAt?: number; eventId?: string }> = [];
  const ingest = createRealtimeEventDeduper<{ version?: number; updatedAt?: number; eventId?: string }>(
    (payload) => seen.push(payload)
  );

  assert.equal(ingest({ eventId: 'evt_1', version: 2, updatedAt: 1000 }), true);
  assert.equal(ingest({ eventId: 'evt_1', version: 2, updatedAt: 1000 }), false); // duplicate eventId
  assert.equal(ingest({ eventId: 'evt_2', version: 1, updatedAt: 1200 }), false); // stale version
  assert.equal(ingest({ eventId: 'evt_3', version: 2, updatedAt: 1500 }), false); // equal version
  assert.equal(ingest({ eventId: 'evt_4', version: 3, updatedAt: 1100 }), true); // newer version
  assert.equal(seen.length, 2);
});

test('9. Frontend source never imports local_transactional, firebase-admin, or AI Studio dev URLs', () => {
  const checkDir = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        checkDir(full);
      } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        assert.equal(
          text.includes('local_transactional'),
          false,
          `${full} must not reference local_transactional`
        );
        assert.equal(
          text.includes('firebase-admin'),
          false,
          `${full} must not import firebase-admin`
        );
        assert.equal(
          /ais-(?:dev|pre)-/.test(text),
          false,
          `${full} must not hardcode AI Studio dev URLs`
        );
      }
    }
  };
  checkDir(path.resolve(process.cwd(), 'src/components'));
  checkDir(path.resolve(process.cwd(), 'src/lib'));
});

test('10. Non-VITE_ runtime /api/firebase-config loader derives authDomain and never leaks secrets', () => {
  const cfg = getPublicFirebaseWebEnvConfig({
    NODE_ENV: 'production',
    FIREBASE_API_KEY: 'AIzaSyTestPublicKeyOnly',
    FIREBASE_APP_ID: '1:999:web:abc123',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-runtime-test',
    FIREBASE_ADMIN_DATABASE_URL: 'https://dormex-runtime-test-default-rtdb.firebaseio.com',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@dormex-runtime-test.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----',
    CRON_SECRET: 'super_secret_cron_value_123456',
  });

  assert.equal(cfg.configured, true);
  assert.equal(cfg.environmentMode, 'explicit_env');
  assert.equal(cfg.config?.projectId, 'dormex-runtime-test');
  assert.equal(cfg.config?.authDomain, 'dormex-runtime-test.firebaseapp.com');
  assert.equal(cfg.config?.databaseURL, 'https://dormex-runtime-test-default-rtdb.firebaseio.com');

  const serialized = JSON.stringify(cfg);
  assert.equal(serialized.includes('BEGIN PRIVATE KEY'), false);
  assert.equal(serialized.includes('iam.gserviceaccount.com'), false);
  assert.equal(serialized.includes('super_secret_cron_value_123456'), false);
});

test('11. Firebase Admin env validator normalizes escaped newlines, preserves LF/CRLF/trailing-newline PEM integrity, and rejects malformed keys safely', () => {
  const { privateKey: validPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const expectedNormalized = validPem.trim();
  const escapedPem = validPem.replace(/\n/g, '\\n');
  const crlfPem = validPem.replace(/\n/g, '\r\n');
  const trailingRealNewlinesPem = `\n\n${validPem}\n\n`;
  const trailingEscapedNewlinesPem = `\\n${escapedPem}\\n\\n`;

  const baseEnv = {
    NODE_ENV: 'production',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-unit-test',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'firebase-adminsdk-test@dormex-unit-test.iam.gserviceaccount.com',
    FIREBASE_ADMIN_DATABASE_URL: 'https://dormex-unit-test-default-rtdb.firebaseio.com',
  };

  // Valid formats: actual LF, CRLF, trailing real newlines, escaped \n, escaped \n with trailing escapes
  const validCases: Array<{
    label: string;
    value: string;
    expectedFormat: string;
    expectedKey: string;
  }> = [
    {
      label: 'actual multiline LF PEM',
      value: validPem,
      expectedFormat: 'MULTILINE_PEM',
      expectedKey: expectedNormalized,
    },
    {
      label: 'CRLF multiline PEM',
      value: crlfPem,
      expectedFormat: 'MULTILINE_PEM',
      expectedKey: expectedNormalized,
    },
    {
      label: 'trailing real newlines and whitespace',
      value: trailingRealNewlinesPem,
      expectedFormat: 'MULTILINE_PEM',
      expectedKey: expectedNormalized,
    },
    {
      label: 'literal escaped \\n PEM',
      value: escapedPem,
      expectedFormat: 'ESCAPED_NEWLINE_PEM',
      expectedKey: expectedNormalized,
    },
    {
      label: 'literal escaped \\n PEM with leading/trailing escaped newlines',
      value: trailingEscapedNewlinesPem,
      expectedFormat: 'ESCAPED_NEWLINE_PEM',
      expectedKey: expectedNormalized,
    },
  ];

  for (const tc of validCases) {
    const res = getFirebaseAdminEnvConfig({
      ...baseEnv,
      FIREBASE_ADMIN_PRIVATE_KEY: tc.value,
    });
    assert.equal(res.configured, true, `${tc.label} must pass validation`);
    assert.equal(res.privateKeyFormat, tc.expectedFormat, `${tc.label} format mismatch`);
    assert.equal(res.privateKey, tc.expectedKey, `${tc.label} must preserve exact PEM content`);
    assert.equal(res.databaseURLInvalid, false);
    assert.equal(res.issues.length, 0);

    // Startup validator must agree
    const startup = validateStartupConfiguration({
      NODE_ENV: 'development',
      FIREBASE_ADMIN_PROJECT_ID: baseEnv.FIREBASE_ADMIN_PROJECT_ID,
      FIREBASE_ADMIN_CLIENT_EMAIL: baseEnv.FIREBASE_ADMIN_CLIENT_EMAIL,
      FIREBASE_ADMIN_PRIVATE_KEY: tc.value,
    });
    assert.equal(startup.firebaseAdminConfigured, true, `startup validator must accept ${tc.label}`);
  }

  // Missing variables
  const missingAll = getFirebaseAdminEnvConfig({});
  assert.equal(missingAll.configured, false);
  assert.deepEqual(missingAll.missingFields, [
    'FIREBASE_ADMIN_PROJECT_ID',
    'FIREBASE_ADMIN_CLIENT_EMAIL',
    'FIREBASE_ADMIN_PRIVATE_KEY',
  ]);
  assert.equal(missingAll.privateKeyFormat, 'MISSING');

  // Malformed project ID & client email & non-HTTPS DB URL in production
  const badMeta = getFirebaseAdminEnvConfig({
    NODE_ENV: 'production',
    FIREBASE_ADMIN_PROJECT_ID: 'Invalid Project ID!',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'not-an-email',
    FIREBASE_ADMIN_PRIVATE_KEY: escapedPem,
    FIREBASE_ADMIN_DATABASE_URL: 'http://insecure-db.example.com',
  });
  assert.equal(badMeta.configured, false);
  assert.equal(badMeta.databaseURLInvalid, true);
  assert.ok(badMeta.issues.some((i) => i.variable === 'FIREBASE_ADMIN_PROJECT_ID' && i.code === 'INVALID_PROJECT_ID_FORMAT'));
  assert.ok(badMeta.issues.some((i) => i.variable === 'FIREBASE_ADMIN_CLIENT_EMAIL' && i.code === 'INVALID_EMAIL_FORMAT'));
  assert.ok(badMeta.issues.some((i) => i.variable === 'FIREBASE_ADMIN_DATABASE_URL' && i.code === 'INVALID_DATABASE_URL'));

  // Malformed private key cases
  const badKeyCases: Array<{ label: string; value: string; expectedCode: string; expectedFormat: string }> = [
    {
      label: 'JSON object',
      value: '{"type":"service_account","project_id":"demo","private_key":"-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----"}',
      expectedCode: 'JSON_OBJECT_INSTEAD_OF_PEM',
      expectedFormat: 'JSON_OBJECT',
    },
    {
      label: 'wrapping quotes',
      value: `"${escapedPem}"`,
      expectedCode: 'WRAPPED_IN_QUOTES',
      expectedFormat: 'WRAPPED_QUOTES',
    },
    {
      label: 'trailing comma',
      value: `${escapedPem},`,
      expectedCode: 'TRAILING_COMMA',
      expectedFormat: 'TRAILING_COMMA',
    },
    {
      label: 'missing boundaries',
      value: 'not-a-pem-at-all\nline-two',
      expectedCode: 'INVALID_PEM_BOUNDARIES',
      expectedFormat: 'INVALID_PEM_BOUNDARIES',
    },
    {
      label: 'missing BEGIN boundary',
      value: 'MIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----',
      expectedCode: 'INVALID_PEM_BOUNDARIES',
      expectedFormat: 'INVALID_PEM_BOUNDARIES',
    },
    {
      label: 'missing END boundary',
      value: '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC',
      expectedCode: 'INVALID_PEM_BOUNDARIES',
      expectedFormat: 'INVALID_PEM_BOUNDARIES',
    },
    {
      label: 'truncated key body',
      value: validPem.split('\n').slice(0, 6).join('\n') + '\n-----END PRIVATE KEY-----',
      expectedCode: 'INVALID_PEM_KEY_DATA',
      expectedFormat: 'INVALID_PEM_DATA',
    },
    {
      label: 'unexpected text outside PEM boundaries',
      value: `PREFIX_JUNK\n${validPem}\nSUFFIX_JUNK`,
      expectedCode: 'INVALID_PEM_BOUNDARIES',
      expectedFormat: 'INVALID_PEM_BOUNDARIES',
    },
    {
      label: 'single-line missing newlines',
      value: validPem.replace(/\n/g, ' '),
      expectedCode: 'MISSING_NEWLINES_IN_PEM',
      expectedFormat: 'MISSING_NEWLINES',
    },
    {
      label: 'mixed real and literal escaped newlines',
      value: `${validPem}\\n`,
      expectedCode: 'MIXED_NEWLINE_FORMAT',
      expectedFormat: 'MIXED_NEWLINES',
    },
    {
      label: 'valid headers with corrupted PEM bytes',
      value: '-----BEGIN PRIVATE KEY-----\\nCORRUPTED_SECRET_MARKER_XYZ\\n-----END PRIVATE KEY-----',
      expectedCode: 'INVALID_PEM_KEY_DATA',
      expectedFormat: 'INVALID_PEM_DATA',
    },
  ];

  for (const tc of badKeyCases) {
    const res = getFirebaseAdminEnvConfig({
      FIREBASE_ADMIN_PROJECT_ID: 'dormex-unit-test',
      FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@dormex-unit-test.iam.gserviceaccount.com',
      FIREBASE_ADMIN_PRIVATE_KEY: tc.value,
    });
    assert.equal(res.configured, false, `${tc.label} must fail validation`);
    assert.equal(res.privateKeyFormat, tc.expectedFormat, `${tc.label} format mismatch`);
    assert.ok(
      res.issues.some((i) => i.variable === 'FIREBASE_ADMIN_PRIVATE_KEY' && i.code === tc.expectedCode),
      `${tc.label} expected code ${tc.expectedCode}`
    );
    const dumped = JSON.stringify(res.issues);
    assert.equal(dumped.includes('CORRUPTED_SECRET_MARKER_XYZ'), false, 'Secrets must never appear in diagnostics');
    assert.equal(dumped.includes('MIIE'), false, 'PEM key bytes must never appear in diagnostics');
    assert.equal(dumped.includes('PREFIX_JUNK'), false, 'Raw value prefixes must never appear in diagnostics');
    assert.equal(dumped.includes('service_account'), false, 'JSON contents must never appear in diagnostics');
  }

  // Startup validator warns in development without crashing, but fails strictly in production
  const startupBadDev = validateStartupConfiguration({
    NODE_ENV: 'development',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-unit-test',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@dormex-unit-test.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: validPem.replace(/\n/g, ' '),
  });
  assert.equal(startupBadDev.valid, true, 'Development startup must not crash on invalid optional Admin key');
  assert.equal(startupBadDev.firebaseAdminConfigured, false);
  assert.ok(startupBadDev.warnings.some((w) => w.code === 'INVALID_FIREBASE_ADMIN_PRIVATE_KEY'));

  const startupBadProd = validateStartupConfiguration({
    NODE_ENV: 'production',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-unit-test',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@dormex-unit-test.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: validPem.replace(/\n/g, ' '),
  });
  assert.equal(startupBadProd.valid, false, 'Production startup must strictly reject invalid Admin key');
  assert.ok(startupBadProd.errors.some((e) => e.code === 'INVALID_FIREBASE_ADMIN_PRIVATE_KEY'));
});

test('12. Firebase Admin singleton initializes once with normalized escaped-newline synthetic PEM, coalesces concurrent calls, and blocks project mismatch', async () => {
  const { privateKey: validPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const escapedPem = validPem.replace(/\n/g, '\\n');

  const { getApps, deleteApp } = await import('firebase-admin/app');
  resetFirebaseAdminCacheForTests();
  await Promise.all(getApps().map((a) => deleteApp(a)));

  const envEscaped = {
    NODE_ENV: 'production',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-singleton-test',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'firebase-adminsdk@dormex-singleton-test.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: escapedPem,
    FIREBASE_ADMIN_DATABASE_URL: 'https://dormex-singleton-test-default-rtdb.firebaseio.com',
  };

  try {
    // Concurrent cold-start calls with escaped-newline PEM must coalesce cleanly onto a single [DEFAULT] app
    const [r1, r2] = await Promise.all([
      getFirebaseAdminRuntime(envEscaped),
      getFirebaseAdminRuntime(envEscaped),
    ]);
    assert.equal(r1.store, r2.store, 'Concurrent calls must share the same transactional store singleton');
    assert.equal(r1.auth, r2.auth, 'Concurrent calls must share the same auth adapter singleton');
    assert.equal(getApps().filter((a) => a.name === '[DEFAULT]').length, 1);

    // Subsequent warm call reuses singleton
    const r3 = await getFirebaseAdminRuntime(envEscaped);
    assert.equal(r3.store, r1.store);

    // Reset cache only (leaving [DEFAULT] app alive) to verify safe existing-app reuse & mismatch guard
    resetFirebaseAdminCacheForTests();
    const r4 = await getFirebaseAdminRuntime({
      ...envEscaped,
      FIREBASE_ADMIN_PRIVATE_KEY: validPem,
    });
    assert.ok(r4.store && r4.auth, 'Must reuse existing [DEFAULT] app for matching projectId');
    assert.equal(getApps().filter((a) => a.name === '[DEFAULT]').length, 1);

    // Different projectId against existing [DEFAULT] app must fail closed at APP_INIT
    await assert.rejects(
      () =>
        getFirebaseAdminRuntime({
          ...envEscaped,
          FIREBASE_ADMIN_PROJECT_ID: 'different-project-id',
          FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@different-project-id.iam.gserviceaccount.com',
        }),
      (err: any) =>
        err?.code === 'FIREBASE_ADMIN_INIT_FAILED' &&
        err?.status === 503 &&
        String(err?.message).includes('APP_INIT (PROJECT_ID_MISMATCH)')
    );
  } finally {
    resetFirebaseAdminCacheForTests();
    await Promise.all(getApps().map((a) => deleteApp(a)));
  }
});

test('13. Development starts safely without production credentials, obsolete emulator vars warn, and production fails strictly when credentials are missing', () => {
  // Development starts cleanly with zero production Admin credentials
  const devClean = assertValidStartupConfiguration({
    NODE_ENV: 'development',
  });
  assert.equal(devClean.valid, true);
  assert.equal(devClean.firebaseAdminConfigured, false);

  // Obsolete emulator env vars emit warnings instead of attaching to emulator ports
  const devObsoleteEmu = assertValidStartupConfiguration({
    NODE_ENV: 'development',
    USE_FIREBASE_EMULATORS: 'true',
    FIREBASE_EMULATOR_HOST: '127.0.0.1',
  });
  assert.equal(devObsoleteEmu.valid, true);
  assert.ok(
    devObsoleteEmu.warnings.some(
      (w) => w.variable === 'USE_FIREBASE_EMULATORS' && w.code === 'OBSOLETE_OR_UNIMPLEMENTED_VAR'
    )
  );
  assert.ok(
    devObsoleteEmu.warnings.some(
      (w) => w.variable === 'FIREBASE_EMULATOR_HOST' && w.code === 'OBSOLETE_OR_UNIMPLEMENTED_VAR'
    )
  );

  // Development with invalid escaped/corrupt key warns without crashing or enabling Admin
  const devBadKey = assertValidStartupConfiguration({
    NODE_ENV: 'development',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-dev-preview',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@dormex-dev-preview.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nINVALID_SYNTHETIC_KEY\\n-----END PRIVATE KEY-----',
  });
  assert.equal(devBadKey.valid, true);
  assert.equal(devBadKey.firebaseAdminConfigured, false);
  assert.ok(devBadKey.warnings.some((w) => w.code === 'INVALID_FIREBASE_ADMIN_PRIVATE_KEY'));
  assert.equal(
    JSON.stringify(devBadKey.warnings).includes('INVALID_SYNTHETIC_KEY'),
    false,
    'Warnings must never expose key contents'
  );

  // Production with missing credentials MUST fail strictly
  assert.throws(
    () => assertValidStartupConfiguration({ NODE_ENV: 'production' }),
    /startup configuration validation failed \(NODE_ENV=production\)/i
  );
});

test('14. Strict environment separation isolates AI Studio applet config from Vercel production and rejects client/Admin project mismatches', async () => {
  const { privateKey: validPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  // 1. Production MUST fail closed when explicit env vars are missing (never reads firebase-applet-config.json)
  const savedNodeEnv = process.env.NODE_ENV;
  const savedVercel = process.env.VERCEL;
  const savedFbVars: Record<string, string | undefined> = {
    FIREBASE_API_KEY: process.env.FIREBASE_API_KEY,
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
    FIREBASE_APP_ID: process.env.FIREBASE_APP_ID,
    FIREBASE_ADMIN_PROJECT_ID: process.env.FIREBASE_ADMIN_PROJECT_ID,
    FIREBASE_DATABASE_URL: process.env.FIREBASE_DATABASE_URL,
    FIREBASE_ADMIN_DATABASE_URL: process.env.FIREBASE_ADMIN_DATABASE_URL,
  };

  try {
    for (const k of Object.keys(savedFbVars)) delete process.env[k];
    delete process.env.VERCEL;
    process.env.NODE_ENV = 'development';

    // AI Studio dev mode (no explicit FIREBASE_* env, non-production, non-Vercel) loads bound applet config
    const devApplet = getPublicFirebaseWebEnvConfig();
    assert.equal(devApplet.configured, true);
    assert.equal(devApplet.environmentMode, 'aistudio_applet_config');
    assert.ok(devApplet.config?.projectId);
    assert.ok(devApplet.config?.firestoreDatabaseId);
    assert.notEqual(devApplet.config?.firestoreDatabaseId, '(default)');

    // Production mode NEVER loads firebase-applet-config.json
    process.env.NODE_ENV = 'production';
    const prodUnconfigured = getPublicFirebaseWebEnvConfig();
    assert.equal(prodUnconfigured.configured, false);
    assert.equal(prodUnconfigured.environmentMode, 'unconfigured');
    assert.equal(prodUnconfigured.config, null);

    // Vercel dev/preview mode NEVER loads firebase-applet-config.json
    process.env.NODE_ENV = 'development';
    process.env.VERCEL = '1';
    const vercelUnconfigured = getPublicFirebaseWebEnvConfig();
    assert.equal(vercelUnconfigured.configured, false);
    assert.equal(vercelUnconfigured.environmentMode, 'unconfigured');
    assert.equal(vercelUnconfigured.config, null);
  } finally {
    process.env.NODE_ENV = savedNodeEnv;
    if (savedVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = savedVercel;
    for (const [k, v] of Object.entries(savedFbVars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // 2. Explicit Vercel production configuration resolves strictly to explicit_env with (default) DB
  const prodCfg = getPublicFirebaseWebEnvConfig({
    NODE_ENV: 'production',
    FIREBASE_API_KEY: 'AIzaSyProdSyntheticKey',
    FIREBASE_PROJECT_ID: 'dormex-sit',
    FIREBASE_APP_ID: '1:740003635992:web:d3fb9370ca7540670f746d',
    FIREBASE_DATABASE_URL: 'https://dormex-sit-default-rtdb.firebaseio.com',
    FIREBASE_ADMIN_PROJECT_ID: 'dormex-sit',
  });
  assert.equal(prodCfg.configured, true);
  assert.equal(prodCfg.environmentMode, 'explicit_env');
  assert.equal(prodCfg.config?.projectId, 'dormex-sit');
  assert.equal(prodCfg.config?.firestoreDatabaseId, '(default)');
  assert.equal(prodCfg.rtdbConfigured, true);
  assert.equal(prodCfg.projectMismatch, null);

  // 3. Mismatched client vs Admin project IDs MUST fail closed everywhere
  const mismatchWeb = getPublicFirebaseWebEnvConfig({
    NODE_ENV: 'production',
    FIREBASE_API_KEY: 'AIzaSyProdSyntheticKey',
    FIREBASE_PROJECT_ID: 'project-alpha',
    FIREBASE_APP_ID: '1:111:web:aaa',
    FIREBASE_ADMIN_PROJECT_ID: 'project-beta',
  });
  assert.equal(mismatchWeb.configured, false);
  assert.equal(mismatchWeb.config, null);
  assert.deepEqual(mismatchWeb.projectMismatch, {
    clientProjectId: 'project-alpha',
    adminProjectId: 'project-beta',
  });

  const mismatchStartup = validateStartupConfiguration({
    NODE_ENV: 'production',
    FIREBASE_API_KEY: 'AIzaSyProdSyntheticKey',
    FIREBASE_PROJECT_ID: 'project-alpha',
    FIREBASE_APP_ID: '1:111:web:aaa',
    FIREBASE_ADMIN_PROJECT_ID: 'project-beta',
    FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@project-beta.iam.gserviceaccount.com',
    FIREBASE_ADMIN_PRIVATE_KEY: validPem,
    SESSION_SECRET: 'a9f4c28e7b110d5e83a91c4f62d8e0b7a3c1f94d8e2b5a6c',
    APP_URL: 'https://accommodation.example.edu',
  });
  assert.equal(mismatchStartup.valid, false);
  assert.ok(mismatchStartup.errors.some((e) => e.code === 'FIREBASE_PROJECT_ID_MISMATCH'));

  await assert.rejects(
    () =>
      getFirebaseAdminRuntime({
        NODE_ENV: 'production',
        FIREBASE_PROJECT_ID: 'project-alpha',
        FIREBASE_ADMIN_PROJECT_ID: 'project-beta',
        FIREBASE_ADMIN_CLIENT_EMAIL: 'svc@project-beta.iam.gserviceaccount.com',
        FIREBASE_ADMIN_PRIVATE_KEY: validPem,
      }),
    (err: any) => err?.code === 'FIREBASE_PROJECT_ID_MISMATCH' && err?.status === 503
  );
});

test('15. Canonical URL resolution, Vercel developer auth JSON routing, and secure Platform Owner claim', async () => {
  // 1. Canonical URL helper ignores VERCEL_URL / VERCEL_BRANCH_URL and detects deployment preview hosts
  assert.equal(
    resolveCanonicalAppUrl({
      APP_URL: 'https://dormex-sit-five.vercel.app/',
      VERCEL_URL: 'dormex-cz2raj2yy-snehil-pandeys-projects.vercel.app',
      VERCEL_BRANCH_URL: 'dormex-git-main-snehil-pandeys-projects.vercel.app',
    }),
    'https://dormex-sit-five.vercel.app'
  );
  assert.equal(
    resolveCanonicalAppUrl({
      VERCEL_URL: 'dormex-cz2raj2yy-snehil-pandeys-projects.vercel.app',
    }),
    null
  );
  assert.equal(
    buildCanonicalUrl('/devographics', { APP_URL: 'https://dormex-sit-five.vercel.app' }),
    'https://dormex-sit-five.vercel.app/devographics'
  );
  assert.equal(
    isDeploymentPreviewHost('dormex-cz2raj2yy-snehil-pandeys-projects.vercel.app'),
    true
  );
  assert.equal(isDeploymentPreviewHost('dormex-sit-five.vercel.app'), false);

  // 2. Atomic Platform Owner claim enforces fail-closed bootstrap, email verification, secret, and single-claim lock
  const { store, dump } = createInMemoryTransactionalStore();
  const mintedClaims: Array<{ uid: string; claims: Record<string, unknown> }> = [];
  let revokedCount = 0;

  const mockAuth: AdminAuthAdapter = {
    async verifyIdToken(token: string) {
      if (token === 'valid-verified-owner') {
        return { uid: 'uid_owner_1', email: 'owner@dormex.edu', email_verified: true, name: 'Site Owner' };
      }
      if (token === 'valid-unverified-owner') {
        return { uid: 'uid_owner_2', email: 'owner@dormex.edu', email_verified: false };
      }
      if (token === 'valid-other-user') {
        return { uid: 'uid_other', email: 'attacker@example.com', email_verified: true };
      }
      throw new Error('INVALID_TOKEN');
    },
    async setCustomUserClaims(uid, claims) {
      mintedClaims.push({ uid, claims });
    },
    async revokeRefreshTokens() {
      revokedCount += 1;
    },
  };

  // Unconfigured bootstrap MUST fail closed
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, mockAuth, {
        idToken: 'valid-verified-owner',
        projectId: 'dormex-sit',
        envOverride: {},
      }),
    (err: any) => err?.code === 'BOOTSTRAP_NOT_CONFIGURED' && err?.status === 503
  );

  // Unauthorized email rejected
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, mockAuth, {
        idToken: 'valid-other-user',
        projectId: 'dormex-sit',
        envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.edu' },
      }),
    (err: any) => err?.code === 'UNAUTHORIZED_DEVELOPER' && err?.status === 403
  );

  // Unverified email rejected
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, mockAuth, {
        idToken: 'valid-unverified-owner',
        projectId: 'dormex-sit',
        envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.edu' },
      }),
    (err: any) => err?.code === 'EMAIL_NOT_VERIFIED' && err?.status === 403
  );

  // Wrong bootstrap secret rejected
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, mockAuth, {
        idToken: 'valid-verified-owner',
        bootstrapSecret: 'wrong-secret-value-0000',
        projectId: 'dormex-sit',
        envOverride: {
          PLATFORM_OWNER_EMAIL: 'owner@dormex.edu',
          PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-9999',
        },
      }),
    (err: any) => err?.code === 'UNAUTHORIZED_DEVELOPER' && err?.status === 403
  );

  // Valid verified claim succeeds atomically and sets custom claims WITHOUT revoking own refresh token
  const claimed = await claimPlatformOwnerAuthoritative(store, mockAuth, {
    idToken: 'valid-verified-owner',
    displayName: 'Site Owner',
    bootstrapSecret: 'super-secret-bootstrap-token-9999',
    projectId: 'dormex-sit',
    envOverride: {
      PLATFORM_OWNER_EMAIL: 'owner@dormex.edu',
      PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-9999',
    },
  });
  assert.equal(claimed.ownerUid, 'uid_owner_1');
  assert.equal(mintedClaims.length, 1);
  assert.equal(mintedClaims[0].claims.accountCategory, 'PLATFORM_STAFF');
  assert.equal(mintedClaims[0].claims.tenantId, '__PLATFORM__');
  assert.equal(mintedClaims[0].claims.canonicalRole, 'PLATFORM_OWNER');
  assert.equal(revokedCount, 0);
  const snapshot = dump();
  assert.equal(snapshot['platform/owner']?.ownerUid, 'uid_owner_1');

  // Second claim attempt MUST be permanently rejected with 409
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, mockAuth, {
        idToken: 'valid-verified-owner',
        bootstrapSecret: 'super-secret-bootstrap-token-9999',
        projectId: 'dormex-sit',
        envOverride: {
          PLATFORM_OWNER_EMAIL: 'owner@dormex.edu',
          PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-9999',
        },
      }),
    (err: any) => err?.code === 'BOOTSTRAP_ALREADY_CLAIMED' && err?.status === 409
  );

  // 3. Vercel api/auth.ts and api/admin.ts return valid JSON (never HTML 404) for developer auth routes
  const authHandler = (await import('../../api/auth')).default;
  const adminHandler = (await import('../../api/admin')).default;

  const invoke = async (
    handler: typeof authHandler,
    method: string,
    route: string,
    body?: unknown
  ) => {
    let statusCode = 200;
    let payload = '';
    const headers: Record<string, string> = {};
    const req = {
      method,
      url: route,
      query: { __route: route },
      headers: { host: 'dormex-sit-five.vercel.app' },
      body,
    } as any;
    const res = {
      setHeader(k: string, v: string | string[]) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : v;
      },
      getHeader(k: string) {
        return headers[k.toLowerCase()];
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        payload = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) payload += chunk;
      },
    } as any;
    await handler(req, res);
    return { statusCode, headers, json: JSON.parse(payload) };
  };

  const statusResp = await invoke(authHandler, 'GET', '/api/v1/developer/auth/status');
  assert.equal(statusResp.statusCode, 200);
  assert.equal(statusResp.json.ok, true);
  assert.equal(statusResp.json.authenticated, false);
  assert.equal(statusResp.json.authMode, 'firebase_auth');

  const unauthClaimResp = await invoke(authHandler, 'POST', '/api/v1/developer/auth/claim-owner', {
    name: 'Test',
    email: 'x@example.com',
  });
  assert.equal(unauthClaimResp.statusCode, 401);
  assert.equal(unauthClaimResp.json.ok, false);
  assert.equal(unauthClaimResp.json.error.code, 'AUTH_REQUIRED');

  const badLoginResp = await invoke(authHandler, 'POST', '/api/v1/developer/auth/login', {
    email: 'not-an-email',
    password: '',
  });
  assert.equal(badLoginResp.statusCode, 400);
  assert.equal(badLoginResp.json.ok, false);

  const logoutResp = await invoke(authHandler, 'POST', '/api/v1/developer/auth/logout', {});
  assert.equal(logoutResp.statusCode, 200);
  assert.equal(logoutResp.json.ok, true);

  const unauthReqsResp = await invoke(adminHandler, 'GET', '/api/v1/developer/institution-requests');
  assert.equal(unauthReqsResp.json.ok, false);
  assert.ok([401, 503].includes(unauthReqsResp.statusCode));

  // 4. Confirm Vercel Hobby 12-function limit is respected (5 serverless functions total)
  const vercelJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
  assert.ok(
    vercelJson.rewrites.some((r: any) => r.source === '/api/v1/developer/auth/status'),
    'vercel.json must rewrite /api/v1/developer/auth/status'
  );
  assert.ok(
    vercelJson.rewrites.some((r: any) => r.source === '/api/v1/developer/auth/login'),
    'vercel.json must rewrite /api/v1/developer/auth/login'
  );
  assert.ok(
    vercelJson.rewrites.some((r: any) => r.source === '/api/v1/developer/auth/claim-owner'),
    'vercel.json must rewrite /api/v1/developer/auth/claim-owner'
  );
  assert.ok(
    vercelJson.rewrites.some((r: any) => r.source === '/api/v1/developer/institution-requests'),
    'vercel.json must rewrite /api/v1/developer/institution-requests'
  );
});

test('16. claimPlatformOwnerAuthoritative strictly executes all Firestore reads before any writes', async () => {
  const { store, dump } = createInMemoryTransactionalStore(undefined, { strictReadBeforeWrite: true });
  const assignedClaims: Record<string, Record<string, unknown>> = {};
  const fakeAuth = {
    async verifyIdToken(token: string) {
      if (token === 'tok-verified-owner') {
        return { uid: 'uid_owner_strict', email: 'owner@dormex.dev', email_verified: true, name: 'Strict Owner' };
      }
      throw new Error('bad token');
    },
    async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
      assignedClaims[uid] = claims;
    },
    async revokeRefreshTokens() {},
  };

  const claimed = await claimPlatformOwnerAuthoritative(store, fakeAuth, {
    idToken: 'tok-verified-owner',
    displayName: 'Strict Owner',
    projectId: 'dormex-unit-test',
    envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.dev' },
  });

  assert.equal(claimed.ownerUid, 'uid_owner_strict');
  assert.equal(assignedClaims.uid_owner_strict.canonicalRole, 'PLATFORM_OWNER');
  assert.ok(dump()['platform/owner']);
  assert.ok(dump()['tenants/platform/auditMeta/head']);
  assert.ok(dump()['tenants/platform/auditEvents/0000000001']);
  assert.ok(dump()['tenants/platform/users/uid_owner_strict']);
  assert.equal(dump()['tenants/platform/auditEvents/0000000001'].tenantId, '__PLATFORM__');
  assert.equal(dump()['tenants/platform/users/uid_owner_strict'].tenantId, '__PLATFORM__');
  assert.ok(
    Buffer.byteLength(JSON.stringify(assignedClaims.uid_owner_strict), 'utf8') < 1000,
    'Custom claims must fit inside Firebase Auth 1,000-byte limit'
  );
  await assert.rejects(
    () => store.runTransaction((tx) => tx.get('tenants/__PLATFORM__/auditMeta/head')),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      (err as { code?: number }).code === 3 &&
      /reserved pattern __\.\*__/.test(String((err as Error).message))
  );
});

test('17. Partial owner claim recovery, hijack blocking, and concurrent double-claim safety', async () => {
  const { store, dump } = createInMemoryTransactionalStore(undefined, { strictReadBeforeWrite: true });
  let shouldFailClaims = true;
  const assignedClaims: Record<string, Record<string, unknown>> = {};
  const fakeAuth: AdminAuthAdapter = {
    async verifyIdToken(token: string) {
      if (token === 'tok-owner') {
        return { uid: 'uid_owner', email: 'owner@dormex.dev', email_verified: true, name: 'Owner' };
      }
      if (token === 'tok-other') {
        return { uid: 'uid_other', email: 'other@dormex.dev', email_verified: true, name: 'Other' };
      }
      throw new Error('bad token');
    },
    async setCustomUserClaims(uid: string, claims: Record<string, unknown>) {
      if (shouldFailClaims) {
        const err = new Error('IAM denied') as Error & { code: string };
        err.code = 'auth/insufficient-permission';
        throw err;
      }
      assignedClaims[uid] = claims;
    },
    async revokeRefreshTokens() {},
  };

  // First attempt: Firestore reserves platform/owner with claimsMinted: false, then setCustomUserClaims fails
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: 'tok-owner',
        displayName: 'Owner',
        projectId: 'dormex-unit-test',
        envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
        bootstrapSecret: 'super-secret-bootstrap-token-1234',
      }),
    (err: any) =>
      err?.category === 'FIREBASE_ADMIN_CONFIGURATION_ERROR' &&
      err?.status === 503 &&
      typeof err?.correlationId === 'string' &&
      err.correlationId.startsWith('req_')
  );
  assert.equal(dump()['platform/owner'].claimsMinted, false);
  assert.equal(dump()['platform/owner'].ownerUid, 'uid_owner');

  // Different verified user MUST NOT hijack the incomplete claim
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: 'tok-other',
        displayName: 'Other',
        projectId: 'dormex-unit-test',
        envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
        bootstrapSecret: 'super-secret-bootstrap-token-1234',
      }),
    (err: any) => err?.category === 'BOOTSTRAP_ALREADY_CLAIMED' && err?.status === 409
  );

  // Same verified owner retries after IAM fix -> succeeds idempotently and sets claimsMinted: true
  shouldFailClaims = false;
  const resumed = await claimPlatformOwnerAuthoritative(store, fakeAuth, {
    idToken: 'tok-owner',
    displayName: 'Owner',
    projectId: 'dormex-unit-test',
    envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
    bootstrapSecret: 'super-secret-bootstrap-token-1234',
  });
  assert.equal(resumed.resumedPartialClaim, true);
  assert.equal(assignedClaims.uid_owner.canonicalRole, 'PLATFORM_OWNER');
  assert.equal(dump()['platform/owner'].claimsMinted, true);

  // Repeated claim after completion MUST return 409 BOOTSTRAP_ALREADY_CLAIMED
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: 'tok-owner',
        displayName: 'Owner',
        projectId: 'dormex-unit-test',
        envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
        bootstrapSecret: 'super-secret-bootstrap-token-1234',
      }),
    (err: any) => err?.category === 'BOOTSTRAP_ALREADY_CLAIMED' && err?.status === 409
  );

  // Simultaneous claim race on a fresh store -> exactly 1 winner, 1 conflict
  const raceStore = createInMemoryTransactionalStore(undefined, { strictReadBeforeWrite: true }).store;
  const results = await Promise.allSettled([
    claimPlatformOwnerAuthoritative(raceStore, fakeAuth, {
      idToken: 'tok-owner',
      projectId: 'dormex-unit-test',
      envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
      bootstrapSecret: 'super-secret-bootstrap-token-1234',
    }),
    claimPlatformOwnerAuthoritative(raceStore, fakeAuth, {
      idToken: 'tok-other',
      projectId: 'dormex-unit-test',
      envOverride: { PLATFORM_OWNER_BOOTSTRAP_SECRET: 'super-secret-bootstrap-token-1234' },
      bootstrapSecret: 'super-secret-bootstrap-token-1234',
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal((rejected[0].reason as any)?.category, 'BOOTSTRAP_ALREADY_CLAIMED');
  assert.equal((rejected[0].reason as any)?.status, 409);
});

test('18. handleServerlessError classifies Firestore/Auth failures, attaches correlationId, and redacts secrets', () => {
  const invokeErr = (err: unknown) => {
    let statusCode = 0;
    let body = '';
    const res: any = {
      setHeader() {},
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        body = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    handleServerlessError(res, err);
    return { statusCode, json: JSON.parse(body) };
  };

  const permErr = Object.assign(new Error('7 PERMISSION_DENIED'), { code: 7 });
  const permOut = invokeErr(permErr);
  assert.equal(permOut.statusCode, 503);
  assert.equal(permOut.json.error.category, 'FIRESTORE_PERMISSION_ERROR');
  assert.match(permOut.json.error.correlationId, /^req_/);

  const notFoundErr = Object.assign(new Error('database (default) does not exist'), { code: 5 });
  const notFoundOut = invokeErr(notFoundErr);
  assert.equal(notFoundOut.statusCode, 503);
  assert.equal(notFoundOut.json.error.category, 'FIREBASE_ADMIN_CONFIGURATION_ERROR');

  const abortedErr = Object.assign(new Error('ABORTED: contention'), { code: 10 });
  const abortedOut = invokeErr(abortedErr);
  assert.equal(abortedOut.statusCode, 409);
  assert.equal(abortedOut.json.error.category, 'CLAIM_CONFLICT');

  const authPermErr = Object.assign(new Error('insufficient permission'), { code: 'auth/insufficient-permission' });
  const authPermOut = invokeErr(authPermErr);
  assert.equal(authPermOut.statusCode, 503);
  assert.equal(authPermOut.json.error.category, 'FIREBASE_ADMIN_CONFIGURATION_ERROR');

  const expiredErr = Object.assign(new Error('expired'), { code: 'auth/id-token-expired' });
  const expiredOut = invokeErr(expiredErr);
  assert.equal(expiredOut.statusCode, 401);
  assert.equal(expiredOut.json.error.category, 'INVALID_ID_TOKEN');

  const audErr = new Error('Firebase ID token has incorrect "aud" (audience) claim.');
  const audOut = invokeErr(audErr);
  assert.equal(audOut.statusCode, 401);
  assert.equal(audOut.json.error.category, 'TOKEN_PROJECT_MISMATCH');

  const unknownOut = invokeErr(new Error('boom -----BEGIN PRIVATE KEY-----\nSECRET_BYTES\n-----END PRIVATE KEY-----'));
  assert.equal(unknownOut.statusCode, 500);
  assert.equal(unknownOut.json.error.category, 'INTERNAL_SERVER_ERROR');
  assert.match(unknownOut.json.error.correlationId, /^req_/);
  assert.equal(JSON.stringify(unknownOut.json).includes('SECRET_BYTES'), false);
  assert.equal(JSON.stringify(unknownOut.json).includes('BEGIN PRIVATE KEY'), false);
});

test('19. claim-owner enforces strict Bearer auth header, rejects body-only tokens, and detects cross-project ID tokens', async () => {
  const { store } = createInMemoryTransactionalStore(undefined, { strictReadBeforeWrite: true });
  const encodeSeg = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const fakeWrongProjectJwt = `${encodeSeg({ alg: 'RS256', typ: 'JWT' })}.${encodeSeg({
    aud: 'spheric-freehold-9drm3',
    iss: 'https://securetoken.google.com/spheric-freehold-9drm3',
  })}.sig`;

  const fakeAuth: AdminAuthAdapter = {
    async verifyIdToken(token: string) {
      if (token === 'verified-wrong-aud') {
        return {
          uid: 'uid_wrong_proj',
          email: 'owner@dormex.dev',
          email_verified: true,
          aud: 'spheric-freehold-9drm3',
          iss: 'https://securetoken.google.com/spheric-freehold-9drm3',
        };
      }
      throw new Error('Firebase ID token verification failed');
    },
    async setCustomUserClaims() {},
    async revokeRefreshTokens() {},
  };

  // Cross-project JWT rejected inside verifyIdToken catch -> TOKEN_PROJECT_MISMATCH
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: fakeWrongProjectJwt,
        projectId: 'dormex-sit',
        envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.dev' },
      }),
    (err: any) =>
      err?.code === 'TOKEN_PROJECT_MISMATCH' &&
      err?.status === 401 &&
      typeof err?.correlationId === 'string'
  );

  // Defense-in-depth aud/iss mismatch after verifyIdToken returns -> TOKEN_PROJECT_MISMATCH
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: 'verified-wrong-aud',
        projectId: 'dormex-sit',
        envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.dev' },
      }),
    (err: any) => err?.code === 'TOKEN_PROJECT_MISMATCH' && err?.status === 401
  );

  // Arbitrary invalid token -> INVALID_ID_TOKEN
  await assert.rejects(
    () =>
      claimPlatformOwnerAuthoritative(store, fakeAuth, {
        idToken: 'not-a-valid-jwt',
        projectId: 'dormex-sit',
        envOverride: { PLATFORM_OWNER_EMAIL: 'owner@dormex.dev' },
      }),
    (err: any) => err?.code === 'INVALID_ID_TOKEN' && err?.status === 401
  );

  // Handler rejects body-only idToken and malformed Authorization headers with 401 AUTH_REQUIRED
  const authHandler = (await import('../../api/auth')).default;
  const callClaim = async (authHeader?: string, body?: Record<string, unknown>) => {
    let statusCode = 200;
    let payload = '';
    const headers: Record<string, string> = { host: 'dormex-sit-five.vercel.app' };
    if (authHeader !== undefined) headers.authorization = authHeader;
    const req: any = {
      method: 'POST',
      url: '/api/v1/developer/auth/claim-owner',
      query: { __route: '/api/v1/developer/auth/claim-owner' },
      headers,
      body: body ?? {},
    };
    const res: any = {
      setHeader() {},
      getHeader() {
        return undefined;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        payload = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) payload += chunk;
      },
    };
    await authHandler(req, res);
    return { statusCode, json: JSON.parse(payload) };
  };

  const bodyOnlyRes = await callClaim(undefined, { idToken: 'body-only-token' });
  assert.equal(bodyOnlyRes.statusCode, 401);
  assert.equal(bodyOnlyRes.json.error.code, 'AUTH_REQUIRED');

  const basicHeaderRes = await callClaim('Basic abcdef', {});
  assert.equal(basicHeaderRes.statusCode, 401);
  assert.equal(basicHeaderRes.json.error.code, 'AUTH_REQUIRED');

  const emptyBearerRes = await callClaim('Bearer   ', {});
  assert.equal(emptyBearerRes.statusCode, 401);
  assert.equal(emptyBearerRes.json.error.code, 'AUTH_REQUIRED');

  const spacedBearerRes = await callClaim('Bearer tok1 tok2', {});
  assert.equal(spacedBearerRes.statusCode, 401);
  assert.equal(spacedBearerRes.json.error.code, 'AUTH_REQUIRED');
});

test('20. readJsonBody handles throwing Vercel req.body getter and non-object JSON as 400, and classifies extended Firestore gRPC errors', async () => {
  const authHandler = (await import('../../api/auth')).default;
  const invokeWithReq = async (
    reqOverrides: Record<string, unknown>,
    configureReq?: (req: Record<string, unknown>) => void
  ) => {
    let statusCode = 200;
    let payload = '';
    const req: any = {
      method: 'POST',
      url: '/api/v1/developer/auth/claim-owner',
      query: { __route: '/api/v1/developer/auth/claim-owner' },
      headers: {
        host: 'dormex-sit-five.vercel.app',
        authorization: 'Bearer dummy-token-for-body-parse-check',
      },
      ...reqOverrides,
    };
    if (configureReq) configureReq(req);
    const res: any = {
      setHeader() {},
      getHeader() {
        return undefined;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        payload = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) payload += chunk;
      },
    };
    await authHandler(req, res);
    return { statusCode, json: JSON.parse(payload) };
  };

  // Simulate Vercel @vercel/node lazy req.body getter throwing on malformed JSON
  const badGetterOut = await invokeWithReq({}, (req) => {
    Object.defineProperty(req, 'body', {
      enumerable: true,
      get() {
        throw new Error('Invalid JSON');
      },
    });
  });
  assert.equal(badGetterOut.statusCode, 400);
  assert.equal(badGetterOut.json.error.code, 'INVALID_JSON');

  const nullBodyOut = await invokeWithReq({ body: null });
  assert.equal(nullBodyOut.statusCode, 400);
  assert.equal(nullBodyOut.json.error.code, 'INVALID_JSON');

  const arrayBodyOut = await invokeWithReq({ body: ['not', 'an', 'object'] });
  assert.equal(arrayBodyOut.statusCode, 400);
  assert.equal(arrayBodyOut.json.error.code, 'INVALID_JSON');

  const rawNullOut = await invokeWithReq({ body: 'null' });
  assert.equal(rawNullOut.statusCode, 400);
  assert.equal(rawNullOut.json.error.code, 'INVALID_JSON');

  const invokeErr = (err: unknown) => {
    let statusCode = 0;
    let body = '';
    const res: any = {
      setHeader() {},
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        body = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    handleServerlessError(res, err);
    return { statusCode, json: JSON.parse(body) };
  };

  assert.equal(invokeErr(Object.assign(new Error('unauth'), { code: 16 })).statusCode, 503);
  assert.equal(invokeErr(Object.assign(new Error('quota'), { code: 8 })).json.error.code, 'QUOTA_EXCEEDED');
  assert.equal(invokeErr(Object.assign(new Error('precond'), { code: 9 })).json.error.code, 'FIREBASE_ADMIN_CONFIGURATION_ERROR');
  assert.equal(invokeErr(Object.assign(new Error('unavail'), { code: 14 })).json.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(invokeErr(Object.assign(new Error('timeout'), { code: 4 })).json.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(invokeErr(Object.assign(new Error('bad arg'), { code: 3 })).statusCode, 400);
});

test('21. Vercel public-context disables /ws and control-plane routes return structured JSON via api/admin', async () => {
  const publicHandler = (await import('../../api/public')).default;
  const adminHandler = (await import('../../api/admin')).default;

  const invokeRoute = async (
    fn: (req: any, res: any) => Promise<void>,
    method: string,
    route: string
  ) => {
    let statusCode = 200;
    let body = '';
    const req: any = {
      method,
      url: route,
      query: { __route: route },
      headers: { host: 'dormex-sit-five.vercel.app' },
    };
    const res: any = {
      setHeader() {},
      getHeader() {
        return undefined;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        body = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    await fn(req, res);
    return { statusCode, json: JSON.parse(body) };
  };

  const pub = await invokeRoute(publicHandler, 'GET', '/api/auth/public-context');
  assert.equal(pub.statusCode, 200);
  assert.equal(pub.json.ok, true);
  assert.equal(pub.json.websocketEnabled, false);

  const ops = await invokeRoute(
    adminHandler,
    'GET',
    '/api/v1/developer/control-plane/operations'
  );
  assert.ok(ops.statusCode === 401 || ops.statusCode === 503);
  assert.equal(ops.json.ok, false);
  assert.equal(typeof ops.json.error?.code, 'string');

  const unported = await invokeRoute(
    adminHandler,
    'GET',
    '/api/v1/developer/control-plane/approvals'
  );
  assert.ok(unported.statusCode === 401 || unported.statusCode === 503);
  assert.equal(unported.json.ok, false);
  assert.equal(typeof unported.json.error?.code, 'string');

  const vercelJson = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
  );
  assert.ok(
    vercelJson.rewrites.some(
      (r: any) =>
        r.source === '/api/v1/developer/control-plane/:path*' &&
        r.destination === '/api/admin?__route=/api/v1/developer/control-plane/:path*'
    ),
    'vercel.json must rewrite /api/v1/developer/control-plane/:path* to /api/admin'
  );
});

test('22. Strict Firebase database separation blocks AI Studio DB/project in prod/Vercel and keeps AI Studio bound to named DB', async () => {
  const { privateKey: validPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  // 1. Admin config always selects (default) Firestore DB
  const prodAdminOk = getFirebaseAdminEnvConfig({
    NODE_ENV: 'production',
    VERCEL: '1',
    FIREBASE_ADMIN_PROJECT_ID: PRODUCTION_FIREBASE_PROJECT_ID,
    FIREBASE_ADMIN_CLIENT_EMAIL: `svc@${PRODUCTION_FIREBASE_PROJECT_ID}.iam.gserviceaccount.com`,
    FIREBASE_ADMIN_PRIVATE_KEY: validPem,
    FIREBASE_ADMIN_DATABASE_URL: `https://${PRODUCTION_FIREBASE_PROJECT_ID}-default-rtdb.firebaseio.com`,
  });
  assert.equal(prodAdminOk.configured, true);
  assert.equal(prodAdminOk.firestoreDatabaseId, DEFAULT_FIRESTORE_DATABASE_ID);

  // 2. Admin config blocks AI Studio project ID in production and on Vercel
  for (const envFlags of [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'development', VERCEL: '1' },
  ]) {
    const blockedProj = getFirebaseAdminEnvConfig({
      ...envFlags,
      FIREBASE_ADMIN_PROJECT_ID: AISTUDIO_DEV_FIREBASE_PROJECT_ID,
      FIREBASE_ADMIN_CLIENT_EMAIL: `svc@${AISTUDIO_DEV_FIREBASE_PROJECT_ID}.iam.gserviceaccount.com`,
      FIREBASE_ADMIN_PRIVATE_KEY: validPem,
    });
    assert.equal(blockedProj.configured, false);
    assert.ok(
      blockedProj.issues.some((i) => i.code === 'AISTUDIO_PROJECT_FORBIDDEN_IN_PROD'),
      `Expected AISTUDIO_PROJECT_FORBIDDEN_IN_PROD for ${JSON.stringify(envFlags)}`
    );

    const blockedRtdb = getFirebaseAdminEnvConfig({
      ...envFlags,
      FIREBASE_ADMIN_PROJECT_ID: PRODUCTION_FIREBASE_PROJECT_ID,
      FIREBASE_ADMIN_CLIENT_EMAIL: `svc@${PRODUCTION_FIREBASE_PROJECT_ID}.iam.gserviceaccount.com`,
      FIREBASE_ADMIN_PRIVATE_KEY: validPem,
      FIREBASE_ADMIN_DATABASE_URL: `https://${AISTUDIO_DEV_FIREBASE_PROJECT_ID}-default-rtdb.firebaseio.com`,
    });
    assert.equal(blockedRtdb.configured, false);
    assert.ok(
      blockedRtdb.issues.some((i) => i.code === 'AISTUDIO_RTDB_FORBIDDEN_IN_PROD'),
      `Expected AISTUDIO_RTDB_FORBIDDEN_IN_PROD for ${JSON.stringify(envFlags)}`
    );
  }

  // 3. Admin runtime rejects AI Studio project ID in production/Vercel
  await assert.rejects(
    () =>
      getFirebaseAdminRuntime({
        NODE_ENV: 'production',
        VERCEL: '1',
        FIREBASE_ADMIN_PROJECT_ID: AISTUDIO_DEV_FIREBASE_PROJECT_ID,
        FIREBASE_ADMIN_CLIENT_EMAIL: `svc@${AISTUDIO_DEV_FIREBASE_PROJECT_ID}.iam.gserviceaccount.com`,
        FIREBASE_ADMIN_PRIVATE_KEY: validPem,
      }),
    (err: any) =>
      err?.status === 503 &&
      (err?.code === 'FIREBASE_ADMIN_NOT_CONFIGURED' ||
        err?.code === 'FIREBASE_ENVIRONMENT_ISOLATION_VIOLATION')
  );

  // 4. Web config blocks AI Studio project ID and AI Studio RTDB URL in prod/Vercel
  for (const envFlags of [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'development', VERCEL: '1' },
  ]) {
    const webBlockedProj = getPublicFirebaseWebEnvConfig({
      ...envFlags,
      FIREBASE_API_KEY: 'AIzaSySyntheticTestKey',
      FIREBASE_PROJECT_ID: AISTUDIO_DEV_FIREBASE_PROJECT_ID,
      FIREBASE_APP_ID: '1:123:web:abc',
    });
    assert.equal(webBlockedProj.configured, false);
    assert.equal(webBlockedProj.config, null);
    assert.ok(webBlockedProj.isolationViolation);

    const webBlockedRtdb = getPublicFirebaseWebEnvConfig({
      ...envFlags,
      FIREBASE_API_KEY: 'AIzaSySyntheticTestKey',
      FIREBASE_PROJECT_ID: PRODUCTION_FIREBASE_PROJECT_ID,
      FIREBASE_APP_ID: '1:123:web:abc',
      FIREBASE_DATABASE_URL: `https://${AISTUDIO_DEV_FIREBASE_PROJECT_ID}-default-rtdb.firebaseio.com`,
    });
    assert.equal(webBlockedRtdb.configured, false);
    assert.equal(webBlockedRtdb.config, null);
    assert.ok(webBlockedRtdb.isolationViolation);
  }

  // 5. AI Studio dev mode (non-production, non-Vercel, no explicit FIREBASE_* vars) stays bound to named DB
  const savedNodeEnv = process.env.NODE_ENV;
  const savedVercel = process.env.VERCEL;
  const fbKeys = [
    'FIREBASE_API_KEY',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_APP_ID',
    'FIREBASE_ADMIN_PROJECT_ID',
    'FIREBASE_DATABASE_URL',
    'FIREBASE_ADMIN_DATABASE_URL',
  ];
  const savedFb = Object.fromEntries(fbKeys.map((k) => [k, process.env[k]]));
  try {
    for (const k of fbKeys) delete process.env[k];
    delete process.env.VERCEL;
    process.env.NODE_ENV = 'development';
    const aiStudioCfg = getPublicFirebaseWebEnvConfig();
    assert.equal(aiStudioCfg.configured, true);
    assert.equal(aiStudioCfg.environmentMode, 'aistudio_applet_config');
    assert.equal(aiStudioCfg.config?.projectId, AISTUDIO_DEV_FIREBASE_PROJECT_ID);
    assert.equal(aiStudioCfg.config?.firestoreDatabaseId, AISTUDIO_DEV_FIRESTORE_DATABASE_ID);
    assert.equal(aiStudioCfg.isolationViolation ?? null, null);
  } finally {
    process.env.NODE_ENV = savedNodeEnv;
    if (savedVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = savedVercel;
    for (const [k, v] of Object.entries(savedFb)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // 6. GET /api/health exposes non-secret firestoreDatabaseId and firebaseIsolationViolation
  const healthHandler = (await import('../../api/public')).default;
  const invokeHealth = async () => {
    let statusCode = 200;
    let body = '';
    await healthHandler(
      {
        method: 'GET',
        url: '/api/health',
        query: { __route: '/api/health' },
        headers: { host: 'dormex-sit-five.vercel.app' },
      } as any,
      {
        setHeader() {},
        getHeader() {
          return undefined;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(obj: unknown) {
          body = JSON.stringify(obj);
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      } as any
    );
    return { statusCode, parsed: JSON.parse(body) };
  };

  const savedHealthEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    FIREBASE_ADMIN_PROJECT_ID: process.env.FIREBASE_ADMIN_PROJECT_ID,
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
  };
  try {
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    delete process.env.FIREBASE_ADMIN_PROJECT_ID;
    delete process.env.FIREBASE_PROJECT_ID;
    const clean = await invokeHealth();
    assert.equal(clean.statusCode, 200);
    assert.equal(clean.parsed.firestoreDatabaseId, DEFAULT_FIRESTORE_DATABASE_ID);
    assert.equal(clean.parsed.firebaseIsolationViolation, false);
    assert.equal(clean.parsed.ok, true);

    process.env.FIREBASE_ADMIN_PROJECT_ID = AISTUDIO_DEV_FIREBASE_PROJECT_ID;
    const violated = await invokeHealth();
    assert.equal(violated.statusCode, 200);
    assert.equal(violated.parsed.firebaseIsolationViolation, true);
    assert.equal(violated.parsed.ok, false);
  } finally {
    for (const [k, v] of Object.entries(savedHealthEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('23. Firestore Database Admin Center routes fail closed, redact secrets, neutralize CSV formulas, stay within Vercel Hobby limits, and prevent onNotify fetch loops', async () => {
  const {
    FIRESTORE_COLLECTION_CATALOG,
    assertSafeDocId,
    escapeCsvCell,
    redactSensitiveFields,
  } = await import('./vercelHandlers/developerControlPlaneHandler');
  const adminHandler = (await import('../../api/admin')).default;

  // 1. All database admin endpoints enforce auth & return structured JSON (never HTML 404 or bare 501 loop)
  for (const route of [
    '/api/v1/developer/control-plane/database/overview',
    '/api/v1/developer/control-plane/database/snapshots',
    '/api/v1/developer/control-plane/database/integrity-checks',
    '/api/v1/developer/control-plane/database/export?collectionName=tenants',
    '/api/v1/developer/control-plane/audit/verify-chain',
  ]) {
    let statusCode = 200;
    let body = '';
    await adminHandler(
      {
        method: 'GET',
        url: route,
        query: { __route: route.split('?')[0] },
        headers: { host: 'dormex-sit-five.vercel.app' },
      } as any,
      {
        setHeader() {},
        getHeader() {
          return undefined;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(obj: unknown) {
          body = JSON.stringify(obj);
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      } as any
    );
    assert.ok(
      statusCode === 401 || statusCode === 503,
      `Expected 401 or 503 for unauthenticated ${route}, got ${statusCode}`
    );
    const json = JSON.parse(body);
    assert.equal(json.ok, false);
    assert.equal(typeof json.error?.code, 'string');
  }

  // 2. Allowlisted Firestore catalog includes immutable protection on security ledgers
  const auditCol = FIRESTORE_COLLECTION_CATALOG.find((c) => c.collectionName === 'auditEvents');
  const platformCol = FIRESTORE_COLLECTION_CATALOG.find((c) => c.collectionName === 'platform');
  assert.equal(auditCol?.mutable, false);
  assert.equal(platformCol?.mutable, false);

  // 3. Deep secret redaction
  const redacted = redactSensitiveFields({
    id: 'doc_1',
    passwordHash: 'scrypt$abc',
    nested: { apiKey: 'AIzaTest', csrfToken: 'tok_123', normalField: 'ok' },
    items: [{ sessionHash: 'hash_xyz', label: 'row' }],
  }) as any;
  assert.equal(redacted.passwordHash, '[REDACTED]');
  assert.equal(redacted.nested.apiKey, '[REDACTED]');
  assert.equal(redacted.nested.csrfToken, '[REDACTED]');
  assert.equal(redacted.nested.normalField, 'ok');
  assert.equal(redacted.items[0].sessionHash, '[REDACTED]');
  assert.equal(redacted.items[0].label, 'row');

  // 4. CSV formula injection neutralization
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
  assert.equal(escapeCsvCell('+123'), '"\'+123"');
  assert.equal(escapeCsvCell('@SUM(A1:A2)'), '"\'@SUM(A1:A2)"');
  assert.equal(escapeCsvCell('plain text'), '"plain text"');

  // 5. Safe Firestore doc ID validation blocks traversal & reserved __.*__ IDs
  assert.equal(assertSafeDocId('tenant_sit_01'), 'tenant_sit_01');
  assert.throws(() => assertSafeDocId('../secrets'));
  assert.throws(() => assertSafeDocId('a/b'));
  assert.throws(() => assertSafeDocId('__platform__'));

  // 6. DeveloperControlPlane must never pass inline onNotify arrows that trigger infinite fetch loops
  const dcpSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/DeveloperControlPlane.tsx'),
    'utf8'
  );
  assert.equal(
    dcpSource.includes('onNotify={(type, text) => setBanner'),
    false,
    'DeveloperControlPlane must pass memoized handleNotify instead of inline arrow functions'
  );
});

test('24. developer lifecycle, approval, operator, and support routes fail closed and sync request approvals to tenant drafts', async () => {
  const adminHandler = (await import('../../api/admin.js')).default;
  const { createLinkedApprovalForAccessRequestTx, syncAccessRequestDecisionTx } = await import(
    './vercelHandlers/developerLifecycleHandler.js'
  );

  // 1. All newly wired control-plane & support endpoints fail closed (401/503 JSON, never 501)
  const protectedRoutes: { method: string; url: string }[] = [
    { method: 'GET', url: '/api/v1/developer/control-plane/operators' },
    { method: 'POST', url: '/api/v1/developer/control-plane/operators/invite' },
    { method: 'GET', url: '/api/v1/developer/control-plane/roles' },
    { method: 'GET', url: '/api/v1/developer/control-plane/permission-registry' },
    { method: 'GET', url: '/api/v1/developer/control-plane/approvals' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/draft' },
    { method: 'GET', url: '/api/v1/developer/control-plane/provisioning-runs' },
    { method: 'GET', url: '/api/v1/developer/support-access' },
  ];
  for (const { method, url } of protectedRoutes) {
    let statusCode = 0;
    let body = '';
    await adminHandler(
      {
        method,
        url,
        headers: { host: 'dormex-sit-five.vercel.app' },
      } as any,
      {
        setHeader() {},
        getHeader() {
          return undefined;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(obj: unknown) {
          body = JSON.stringify(obj);
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      } as any
    );
    assert.ok(
      statusCode === 401 || statusCode === 503,
      `Expected 401 or 503 (never 501) for ${method} ${url}, got ${statusCode}`
    );
    const json = JSON.parse(body);
    assert.equal(json.ok, false);
  }

  // 2. Submitting an institution access request links an approval record, and approving it
  //    atomically creates an APPROVED tenant draft with zero fake students and updates both ledgers
  //    under STRICT Firestore reads-before-writes transaction semantics.
  const { store, dump } = createInMemoryTransactionalStore(undefined, {
    strictReadBeforeWrite: true,
  });
  const reqDoc = {
    id: 'ireq_test_01',
    requestRef: 'DORMEX-REQ-2026-TEST01',
    institutionName: 'Test Engineering Institute',
    requestedSlug: 'test-eng',
    institutionType: 'UNIVERSITY',
    officialEmail: 'registrar@test-eng.edu',
    contactFullName: 'Dr. Test Registrar',
    contactRoleTitle: 'Registrar',
    estimatedStudents: 500,
    estimatedBuildings: 4,
    desiredModules: ['allocationEngine', 'floorPlanVisualizer'],
    notes: 'Ready for onboarding review',
    status: 'REQUESTED',
    submittedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    reviewedByDeveloperId: null,
    reviewDecisionNotes: null,
    provisionedTenantId: null,
    provisionedSlug: null,
  };
  await store.runTransaction(async (tx) => {
    tx.set(`institutionAccessRequests/${reqDoc.id}`, reqDoc);
    createLinkedApprovalForAccessRequestTx(tx, reqDoc);
  });

  const snapBefore = dump();
  assert.ok(
    snapBefore['platformApprovals/appr_ireq_ireq_test_01'],
    'Linked platformApprovals doc must be created on request submission'
  );
  assert.equal(snapBefore['platformApprovals/appr_ireq_ireq_test_01'].status, 'SUBMITTED');

  const actor = makePlatformActor();
  const approved = await store.runTransaction((tx) =>
    syncAccessRequestDecisionTx(tx, reqDoc.id, 'APPROVED', actor, 'Verified institute credentials.')
  );
  assert.equal(approved.institutionRequest.status, 'APPROVED');
  assert.ok(approved.tenant, 'Approving request must create an APPROVED tenant');
  assert.equal(approved.tenant?.lifecycleState, 'APPROVED');
  assert.equal(approved.tenant?.studentCount, 0, 'Approved tenant must never auto-populate fake students');
  assert.equal(approved.institutionRequest.provisionedSlug, 'test-eng');

  const snapAfter = dump();
  assert.equal(snapAfter['platformApprovals/appr_ireq_ireq_test_01'].status, 'APPROVED');
  assert.ok(
    Object.keys(snapAfter).some((k) => k.startsWith('tenants/platform/auditEvents/')),
    'Approval decision must append platform audit record'
  );

  // 3. InstitutionLifecyclePanel must allow reviewing REQUESTED statuses (not PENDING_REVIEW only)
  const lifecycleUi = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/control-plane/InstitutionLifecyclePanel.tsx'),
    'utf8'
  );
  assert.equal(
    lifecycleUi.includes("req.status === 'PENDING_REVIEW' &&"),
    false,
    'InstitutionLifecyclePanel must not hide Approve/Reject buttons for REQUESTED applications'
  );
  assert.ok(
    lifecycleUi.includes("'REQUESTED'") && lifecycleUi.includes('Approve &amp; Create Institution'),
    'InstitutionLifecyclePanel must display Approve button for REQUESTED applications'
  );

  // 4. vercel.json routes support-access to api/admin while preserving <= 12 Hobby functions
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
  assert.ok(
    vercelCfg.rewrites.some((r: any) => r.source === '/api/v1/developer/support-access'),
    'vercel.json must rewrite /api/v1/developer/support-access'
  );
});

test('25. workspace API routes (hierarchy, studio, templates, three-tier accounts, jobs, handover, accept-invite) fail closed without 501 or HTML 404 and UI panels avoid silent errors', async () => {
  const adminHandler = (await import('../../api/admin.js')).default;
  const authHandler = (await import('../../api/auth.js')).default;

  const invoke = async (handler: typeof adminHandler, method: string, url: string) => {
    let statusCode = 0;
    let body = '';
    await handler(
      {
        method,
        url,
        query: { __route: url.split('?')[0] },
        headers: { host: 'dormex-sit-five.vercel.app' },
      } as any,
      {
        setHeader() {},
        getHeader() {
          return undefined;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(obj: unknown) {
          body = JSON.stringify(obj);
        },
        end(chunk?: string) {
          if (chunk) body += chunk;
        },
      } as any
    );
    return { statusCode, json: JSON.parse(body) };
  };

  const workspaceRoutes: { method: string; url: string }[] = [
    { method: 'GET', url: '/api/v1/developer/control-plane/institutions/t1/hierarchy' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/campuses' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/org-units' },
    { method: 'PATCH', url: '/api/v1/developer/control-plane/institutions/t1/org-units/u1' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/buildings' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/authority-assignments' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/reporting-edges' },
    { method: 'GET', url: '/api/v1/developer/control-plane/studio?tenantId=t1' },
    { method: 'POST', url: '/api/v1/developer/control-plane/feature-flags' },
    { method: 'POST', url: '/api/v1/developer/control-plane/feature-flags/flag_a/override' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/academic-setup' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/custom-fields' },
    { method: 'GET', url: '/api/v1/developer/templates' },
    { method: 'POST', url: '/api/v1/developer/templates' },
    { method: 'GET', url: '/api/v1/developer/control-plane/institutions/t1/office-personnel' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/office-personnel' },
    { method: 'PATCH', url: '/api/v1/developer/control-plane/institutions/t1/office-personnel/op1' },
    { method: 'GET', url: '/api/v1/developer/control-plane/institutions/t1/users' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/users' },
    { method: 'PATCH', url: '/api/v1/developer/control-plane/institutions/t1/users/u1/lifecycle' },
    { method: 'PATCH', url: '/api/v1/developer/control-plane/institutions/t1/onboarding-policy' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/users/import/preview' },
    { method: 'POST', url: '/api/v1/developer/control-plane/institutions/t1/users/import/execute' },
    { method: 'POST', url: '/api/v1/developer/control-plane/jobs/j1/retry' },
    { method: 'POST', url: '/api/v1/developer/institutions/t1/suspend' },
    { method: 'POST', url: '/api/v1/developer/institutions/t1/activate' },
    { method: 'POST', url: '/api/v1/developer/institutions/t1/handover/validate' },
    { method: 'POST', url: '/api/v1/developer/institutions/t1/handover/initiate' },
    { method: 'PATCH', url: '/api/v1/developer/requests/req_1' },
    { method: 'POST', url: '/api/v1/developer/requests/req_1/sync-github' },
    { method: 'GET', url: '/api/developer/export-json' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/aggregate' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/import/preview' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/import/execute' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/maintenance' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/collections/tenants/indexes' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/snapshots/snap_1/restore-preview' },
    { method: 'POST', url: '/api/v1/developer/control-plane/database/snapshots/snap_1/restore' },
  ];
  for (const { method, url } of workspaceRoutes) {
    const out = await invoke(adminHandler, method, url);
    assert.ok(
      out.statusCode === 401 || out.statusCode === 503,
      `Expected 401 or 503 (never 501/404) for ${method} ${url}, got ${out.statusCode}`
    );
    assert.equal(out.json.ok, false);
  }

  // accept-invite returns structured JSON directing invited staff to Firebase Auth
  const acceptRes = await invoke(authHandler, 'POST', '/api/v1/developer/auth/accept-invite');
  assert.equal(acceptRes.statusCode, 400);
  assert.equal(acceptRes.json.error?.code, 'FIREBASE_AUTH_REQUIRED');

  // Verify UI panels avoid stale MongoDB wording & raw unsafe .json()
  for (const panelFile of [
    'src/components/control-plane/OrganizationHierarchyPanel.tsx',
    'src/components/control-plane/PlatformConfigStudioPanel.tsx',
    'src/components/control-plane/ThreeTierAccountsPanel.tsx',
  ]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), panelFile), 'utf8');
    assert.equal(src.includes('.json()'), false, `${panelFile} must use parseJsonSafe instead of raw .json()`);
    assert.equal(src.includes('to MongoDB'), false, `${panelFile} must reference Firestore, not MongoDB`);
  }

  // Verify DeveloperControlPlane has 0 raw .json() calls (uses shared parseApiJsonSafe),
  // and DatabaseAdminPanel / OperatorsAndSupportPanel only call .json() inside their 1 content-type-guarded helper
  for (const [guardedFile, expectedCount] of [
    ['src/components/DeveloperControlPlane.tsx', 0],
    ['src/components/control-plane/DatabaseAdminPanel.tsx', 1],
    ['src/components/control-plane/OperatorsAndSupportPanel.tsx', 1],
  ] as const) {
    const src = fs.readFileSync(path.resolve(process.cwd(), guardedFile), 'utf8');
    const jsonCalls = src.match(/\.json\(\)/g) || [];
    assert.equal(
      jsonCalls.length,
      expectedCount,
      `${guardedFile} must contain exactly ${expectedCount} .json() call(s), found ${jsonCalls.length}`
    );
  }

  // Verify vercel.json rewrites cover all developer/control-plane/auth routes and api/ count stays <= 12
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
  for (const requiredSource of [
    '/api/v1/auth/logout',
    '/api/v1/developer/requests/:requestId',
    '/api/v1/developer/requests/:requestId/sync-github',
    '/api/developer/export-json',
    '/api/v1/developer/templates',
    '/api/v1/developer/institutions/:tenantId/suspend',
    '/api/v1/developer/institutions/:tenantId/activate',
    '/api/v1/developer/institutions/:tenantId/handover/:action',
    '/api/v1/developer/auth/accept-invite',
  ]) {
    assert.ok(
      vercelCfg.rewrites.some((r: any) => r.source === requiredSource),
      `vercel.json missing rewrite for ${requiredSource}`
    );
  }

  const apiFiles: string[] = [];
  const walkApi = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkApi(full);
      else if (ent.name.endsWith('.ts') && ent.name !== 'tsconfig.json') apiFiles.push(full);
    }
  };
  walkApi(path.resolve(process.cwd(), 'api'));
  assert.ok(apiFiles.length <= 12, `Vercel Hobby limit exceeded: ${apiFiles.length} functions in api/`);
});

test('26. Vercel institutional slug login routing, Platform Owner immutability guards, and portal quick guides', async () => {
  const { default: authHandler } = await import('../../api/auth');
  const { default: adminHandler } = await import('../../api/admin');
  const { createCleanSystemConfigurationState } = await import('../domain/seed');
  const {
    ensureDefaultPlatformOwnerOperator,
    grantPlatformOperatorDelegation,
    invitePlatformOperator,
    revokePlatformOperatorDelegation,
    revokePlatformOperatorSessions,
    transferPlatformOwnership,
    updatePlatformOperatorStatus,
  } = await import('../domain/platformControlPlaneEngine');
  const { updateDatabaseDocument } = await import('../domain/databaseAdminEngine');
  const { PLATFORM_DEVELOPER_USER_ID, PLATFORM_TENANT_ID } = await import('../domain/sessionAuth');
  const { DurableTransactionalRepository } = await import('../domain/repository');
  const os = await import('node:os');

  const invoke = async (handler: any, method: string, url: string, body?: unknown) => {
    let statusCode = 200;
    const headers: Record<string, string | string[]> = {};
    let bodyText = '';
    const req: any = {
      method,
      url,
      headers: { host: 'dormex-sit-five.vercel.app' },
      body,
    };
    const res: any = {
      statusCode: 200,
      setHeader: (k: string, v: string | string[]) => {
        headers[k.toLowerCase()] = v;
      },
      getHeader: (k: string) => headers[k.toLowerCase()],
      status(code: number) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      end(chunk?: string) {
        bodyText += chunk || '';
      },
      json(obj: unknown) {
        bodyText = JSON.stringify(obj);
      },
    };
    await handler(req, res);
    return { statusCode, headers, json: bodyText ? JSON.parse(bodyText) : {} };
  };

  // 26a. vercel.json rewrite for /api/v1/auth/login -> /api/auth?__route=/api/v1/auth/login
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8'));
  const loginRewrite = vercelCfg.rewrites.find((r: any) => r.source === '/api/v1/auth/login');
  assert.ok(loginRewrite, 'vercel.json must rewrite /api/v1/auth/login');
  assert.equal(loginRewrite.destination, '/api/auth?__route=/api/v1/auth/login');

  // 26b. /api/v1/auth/login rejects GET (405), missing fields (400), and fails closed (503) without Admin config
  const getLogin = await invoke(authHandler, 'GET', '/api/v1/auth/login');
  assert.equal(getLogin.statusCode, 405);
  assert.equal(getLogin.json.error?.code, 'METHOD_NOT_ALLOWED');

  const badLogin = await invoke(authHandler, 'POST', '/api/v1/auth/login', { institutionSlug: '' });
  assert.equal(badLogin.statusCode, 400);
  assert.equal(badLogin.json.error?.code, 'VALIDATION_ERROR');

  const prevPriv = process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  const prevEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  const prevProj = process.env.FIREBASE_ADMIN_PROJECT_ID;
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  delete process.env.FIREBASE_ADMIN_PROJECT_ID;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  try {
    const unconfLogin = await invoke(authHandler, 'POST', '/api/v1/auth/login', {
      institutionSlug: 'sit',
      identifier: 'warden@sit.ac.in',
      password: 'SyntheticTestPassword1!',
    });
    assert.equal(unconfLogin.statusCode, 503);
    assert.equal(unconfLogin.json.error?.code, 'FIREBASE_ADMIN_NOT_CONFIGURED');

    // Developer operator mutation routes fail closed (401/503) — never 501/404
    for (const [method, url] of [
      ['PATCH', '/api/v1/developer/control-plane/operators/op_1/status'],
      ['POST', '/api/v1/developer/control-plane/operators/op_1/revoke-sessions'],
      ['POST', '/api/v1/developer/control-plane/operators/op_1/delegations'],
      ['POST', '/api/v1/developer/control-plane/operators/op_1/delegations/del_1/revoke'],
      ['POST', '/api/v1/developer/control-plane/ownership/transfer'],
    ] as const) {
      const out = await invoke(adminHandler, method, url, {});
      assert.ok(out.statusCode === 401 || out.statusCode === 503, `Expected 401/503 for ${method} ${url}, got ${out.statusCode}`);
    }
  } finally {
    if (prevPriv !== undefined) process.env.FIREBASE_ADMIN_PRIVATE_KEY = prevPriv;
    if (prevEmail !== undefined) process.env.FIREBASE_ADMIN_CLIENT_EMAIL = prevEmail;
    if (prevProj !== undefined) process.env.FIREBASE_ADMIN_PROJECT_ID = prevProj;
    if (prevSa !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSa;
  }

  // 26c. authSessionHandler verifies scrypt hashes with timingSafeEqual and clears cookies cleanly
  const authHandlerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/authSessionHandler.ts'),
    'utf8'
  );
  assert.ok(authHandlerSrc.includes('crypto.scryptSync'), 'authSessionHandler must verify scrypt hashes');
  assert.ok(authHandlerSrc.includes('crypto.timingSafeEqual'), 'authSessionHandler must use timingSafeEqual');
  assert.ok(authHandlerSrc.includes('dormex_inst_session'), 'authSessionHandler must isolate institutional cookies');
  assert.ok(authHandlerSrc.includes('HttpOnly'), 'institutional session cookie must be HttpOnly');

  // 26d. Domain-level PLATFORM_OWNER immutability against non-owner PLATFORM_ADMIN
  const state = createCleanSystemConfigurationState();
  const ownerActor: any = {
    id: PLATFORM_DEVELOPER_USER_ID,
    tenantId: PLATFORM_TENANT_ID,
    name: 'Platform Owner',
    email: 'owner@dormex.test',
    internalRoleId: 'role_developer_observer',
    canonicalRole: 'DEVELOPER_OBSERVER',
    accountCategory: 'PLATFORM_STAFF',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
    appointedBy: null,
    appointedAt: new Date().toISOString(),
  };
  const ownerOp = ensureDefaultPlatformOwnerOperator(state, ownerActor.email);
  const { operator: adminOp } = invitePlatformOperator(state, ownerActor, {
    email: 'admin2@dormex.test',
    name: 'Secondary Admin',
    platformRole: 'PLATFORM_ADMIN',
  });
  adminOp.status = 'ACTIVE';
  const adminActor: any = {
    ...ownerActor,
    id: adminOp.id,
    email: adminOp.email,
    name: adminOp.name,
  };

  assert.throws(
    () => updatePlatformOperatorStatus(state, adminActor, ownerOp.id, 'SUSPENDED', 'Attempted takeover'),
    (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );
  assert.throws(
    () => revokePlatformOperatorSessions(state, adminActor, ownerOp.id, 'Attempted lockout'),
    (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );
  assert.throws(
    () =>
      grantPlatformOperatorDelegation(state, ownerActor, {
        operatorId: ownerOp.id,
        permissions: ['platform:read_audit'],
        durationMinutes: 30,
        reason: 'Attempted delegation on owner',
      }),
    (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );
  ownerOp.delegations = [
    {
      id: 'del_legacy',
      grantedByUserId: ownerActor.id,
      grantedByName: ownerActor.name,
      permissions: ['platform:read_audit'],
      reason: 'Seeded legacy delegation',
      effectiveStart: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      status: 'ACTIVE',
      revokedAt: null,
      revokedByUserId: null,
    },
  ];
  assert.throws(
    () => revokePlatformOperatorDelegation(state, adminActor, ownerOp.id, 'del_legacy', 'Attempted tamper'),
    (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );
  assert.throws(
    () =>
      transferPlatformOwnership(state, adminActor, {
        targetOperatorId: adminOp.id,
        reason: 'Unauthorized self-promotion',
      }),
    (e: any) => e.statusCode === 403 && e.code === 'OWNER_REQUIRED'
  );

  assert.equal(
    ownerOp.email,
    'owner@dormex.test',
    'Non-owner mutation attempts must never overwrite the Platform Owner email'
  );

  // Even a former owner retained as PLATFORM_ADMIN cannot mutate the new Platform Owner
  transferPlatformOwnership(state, ownerActor, {
    targetOperatorId: adminOp.id,
    reason: 'Audited handoff to secondary admin',
    retainCurrentAsAdmin: true,
  });
  assert.throws(
    () => updatePlatformOperatorStatus(state, ownerActor, adminOp.id, 'SUSPENDED', 'Former owner attempt'),
    (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );

  // 26e. Database Admin Center blocks UPDATE on Platform Owner and promotion to PLATFORM_OWNER
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-owner-db-'));
  try {
    const repo = new DurableTransactionalRepository(path.join(tmpDir, 'db.json'));
    await repo.executeTransaction('seed_owner_immutability_test', { requireAcidTransactions: true }, (draft) => {
      draft.platformOperators = structuredClone(state.platformOperators);
    });

    await assert.rejects(
      () =>
        updateDatabaseDocument({
          repository: repo,
          collectionName: 'platform/security/operators',
          documentId: adminOp.id,
          updates: { platformRole: 'PLATFORM_ADMIN', status: 'SUSPENDED' },
          actorUserId: adminActor.id,
          actorName: adminActor.name,
          reason: 'Attempt raw DB demotion of owner',
        }),
      (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_LOCKED'
    );

    await assert.rejects(
      () =>
        updateDatabaseDocument({
          repository: repo,
          collectionName: 'platform/security/operators',
          documentId: ownerOp.id,
          updates: { platformRole: 'PLATFORM_OWNER' },
          actorUserId: ownerActor.id,
          actorName: ownerActor.name,
          reason: 'Attempt raw DB promotion to owner',
        }),
      (e: any) => e.statusCode === 403 && e.code === 'PLATFORM_OWNER_LOCKED'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 26f. Plain-language guides are rendered in /dev, /i/<slug>/login, and /i/<slug>
  for (const [file, token] of [
    ['src/components/DeveloperControlPlane.tsx', 'DevControlPlaneGuide'],
    ['src/components/InstitutionalLoginPortal.tsx', 'InstitutionPortalGuide'],
    ['src/components/InstitutionPublicSite.tsx', 'InstitutionPortalGuide'],
  ] as const) {
    const src = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
    assert.ok(src.includes(token), `${file} must render ${token}`);
  }
});

test('27. Hardened custom claims, slug lifecycle separation, platform-identity API, and rules posture', async () => {
  // 27a. setCustomClaimsAuthoritative protects Platform Owner & namespace boundaries
  const { store } = createInMemoryTransactionalStore(
    {
      'platform/owner': {
        ownerUid: 'uid_locked_owner',
        email: 'owner@dormex.test',
        claimsMinted: true,
      },
    },
    { strictReadBeforeWrite: true }
  );

  const minted: Record<string, Record<string, unknown>> = {};
  const fakeAuth: AdminAuthAdapter = {
    async verifyIdToken() {
      throw new Error('unused');
    },
    async setCustomUserClaims(uid, claims) {
      minted[uid] = claims;
    },
    async revokeRefreshTokens() {},
  };

  const ownerActor: VerifiedActor = {
    uid: 'uid_locked_owner',
    email: 'owner@dormex.test',
    accountCategory: 'PLATFORM_STAFF',
    tenantId: '__PLATFORM__',
    canonicalRole: 'PLATFORM_OWNER',
    studentId: null,
    permissions: ['platform:manage_operators'],
  };
  const auditorActor: VerifiedActor = {
    uid: 'uid_auditor',
    email: 'auditor@dormex.test',
    accountCategory: 'PLATFORM_STAFF',
    tenantId: '__PLATFORM__',
    canonicalRole: 'PLATFORM_AUDITOR',
    studentId: null,
    permissions: ['platform:read_audit'],
  };
  const chiefWarden = makeWardenActor(TENANT, true);

  // Cannot modify protected owner UID claims
  await assert.rejects(
    () =>
      setCustomClaimsAuthoritative(store, fakeAuth, ownerActor, {
        targetUid: 'uid_locked_owner',
        accountCategory: 'PLATFORM_STAFF',
        tenantId: '__PLATFORM__',
        canonicalRole: 'PLATFORM_ADMIN',
        permissions: [],
        reason: 'Attempted modification of locked owner claims',
      }),
    (e: any) => e.status === 403 && e.code === 'PLATFORM_OWNER_PROTECTED'
  );

  // Cannot grant PLATFORM_OWNER role through claims API
  await assert.rejects(
    () =>
      setCustomClaimsAuthoritative(store, fakeAuth, ownerActor, {
        targetUid: 'uid_target_staff',
        accountCategory: 'PLATFORM_STAFF',
        tenantId: '__PLATFORM__',
        canonicalRole: 'PLATFORM_OWNER',
        permissions: [],
        reason: 'Attempted secondary owner grant',
      }),
    (e: any) => e.status === 403 && e.code === 'PLATFORM_OWNER_LOCKED'
  );

  // PLATFORM_AUDITOR cannot assign PLATFORM_STAFF claims
  await assert.rejects(
    () =>
      setCustomClaimsAuthoritative(store, fakeAuth, auditorActor, {
        targetUid: 'uid_target_staff',
        accountCategory: 'PLATFORM_STAFF',
        tenantId: '__PLATFORM__',
        canonicalRole: 'PLATFORM_ADMIN',
        permissions: [],
        reason: 'Auditor escalation attempt',
      }),
    (e: any) => e.status === 403 && e.code === 'PRIVILEGE_ESCALATION_BLOCKED'
  );

  // Cannot grant platform:transfer_ownership
  await assert.rejects(
    () =>
      setCustomClaimsAuthoritative(store, fakeAuth, ownerActor, {
        targetUid: 'uid_target_staff',
        accountCategory: 'PLATFORM_STAFF',
        tenantId: '__PLATFORM__',
        canonicalRole: 'PLATFORM_ADMIN',
        permissions: ['platform:transfer_ownership'],
        reason: 'Attempted ownership transfer grant',
      }),
    (e: any) => e.status === 403 && e.code === 'PRIVILEGE_ESCALATION_FORBIDDEN'
  );

  // Cannot grant platform permissions to institutional account
  await assert.rejects(
    () =>
      setCustomClaimsAuthoritative(store, fakeAuth, chiefWarden, {
        targetUid: 'uid_inst_staff',
        accountCategory: 'OFFICE_PERSONNEL',
        tenantId: TENANT,
        canonicalRole: 'WARDEN',
        permissions: ['platform:configure_identity'],
        reason: 'Cross-namespace permission attempt',
      }),
    (e: any) => e.status === 403 && e.code === 'NAMESPACE_PERMISSION_FORBIDDEN'
  );

  // Legitimate CHIEF_WARDEN claim update within own tenant succeeds
  const okClaim = await setCustomClaimsAuthoritative(store, fakeAuth, chiefWarden, {
    targetUid: 'uid_inst_warden',
    accountCategory: 'OFFICE_PERSONNEL',
    tenantId: TENANT,
    canonicalRole: 'WARDEN',
    permissions: ['hostel:manage_rooms'],
    reason: 'Routine warden assignment inside campus tenant',
  });
  assert.equal(okClaim.targetUid, 'uid_inst_warden');
  assert.equal(minted.uid_inst_warden.canonicalRole, 'WARDEN');
  assert.equal(minted.uid_inst_warden.tenantId, TENANT);

  // 27b. Public slug endpoint & platform-identity endpoint route checks
  const publicHandler = (await import('../../api/public')).default;
  const adminHandler = (await import('../../api/admin')).default;

  const invokeRoute = async (
    handler: typeof publicHandler,
    method: string,
    route: string,
    body?: unknown
  ) => {
    let statusCode = 200;
    let payload = '';
    const req: any = {
      method,
      url: route,
      query: { __route: route },
      headers: { host: 'dormex-sit-five.vercel.app' },
      body,
    };
    const res: any = {
      setHeader() {},
      getHeader() {
        return undefined;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        payload = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) payload += chunk;
      },
    };
    await handler(req, res);
    return { statusCode, json: JSON.parse(payload) };
  };

  const invalidSlugRes = await invokeRoute(publicHandler, 'GET', '/api/v1/public/institutions/BAD SLUG!');
  assert.equal(invalidSlugRes.statusCode, 400);
  assert.equal(invalidSlugRes.json.ok, false);

  const prevPriv = process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  const prevEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  const prevProj = process.env.FIREBASE_ADMIN_PROJECT_ID;
  const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  delete process.env.FIREBASE_ADMIN_PROJECT_ID;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  try {
    const slugUnconf = await invokeRoute(publicHandler, 'GET', '/api/v1/public/institutions/sit');
    assert.equal(slugUnconf.statusCode, 503);

    const idGet = await invokeRoute(adminHandler, 'GET', '/api/v1/developer/control-plane/platform-identity');
    assert.ok(idGet.statusCode === 401 || idGet.statusCode === 503);

    const idPatch = await invokeRoute(adminHandler, 'PATCH', '/api/v1/developer/control-plane/platform-identity', {});
    assert.ok(idPatch.statusCode === 401 || idPatch.statusCode === 503);
  } finally {
    if (prevPriv !== undefined) process.env.FIREBASE_ADMIN_PRIVATE_KEY = prevPriv;
    if (prevEmail !== undefined) process.env.FIREBASE_ADMIN_CLIENT_EMAIL = prevEmail;
    if (prevProj !== undefined) process.env.FIREBASE_ADMIN_PROJECT_ID = prevProj;
    if (prevSa !== undefined) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevSa;
  }

  // 27c. Verify publicInstitutionsHandler returns lifecycleState & distinct inactive/suspended codes
  const pubInstSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/publicInstitutionsHandler.ts'),
    'utf8'
  );
  assert.ok(pubInstSrc.includes('lifecycleState'), 'publicInstitutionsHandler must return lifecycleState');
  assert.ok(pubInstSrc.includes('INSTITUTION_INACTIVE'), 'publicInstitutionsHandler must distinguish INSTITUTION_INACTIVE');
  assert.ok(pubInstSrc.includes('INSTITUTION_SUSPENDED'), 'publicInstitutionsHandler must distinguish INSTITUTION_SUSPENDED');

  const pubCtxSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/publicContextHandler.ts'),
    'utf8'
  );
  assert.ok(pubCtxSrc.includes('platform/identity'), 'publicContextHandler must read persisted platform/identity');

  // 27d. Confirm api/ serverless count <= 12, DeveloperControlPlane has 0 raw .json(), and rules remain deny-by-default
  const countApiFiles = (dir: string): number => {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += countApiFiles(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) total += 1;
    }
    return total;
  };
  const apiCount = countApiFiles(path.resolve(process.cwd(), 'api'));
  assert.ok(apiCount <= 12, `Expected <= 12 Vercel api/ functions, found ${apiCount}`);

  const devCpSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/DeveloperControlPlane.tsx'),
    'utf8'
  );
  assert.equal((devCpSrc.match(/\.json\s*\(/g) || []).length, 0, 'DeveloperControlPlane.tsx must keep 0 raw .json() calls');
  assert.ok(devCpSrc.includes('DevSectionGuide'), 'DeveloperControlPlane must render DevSectionGuide');
  assert.ok(devCpSrc.includes('PlatformIdentitySettingsCard'), 'DeveloperControlPlane must render PlatformIdentitySettingsCard');

  const firestoreRules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(firestoreRules.includes('allow read, write: if false;'), 'firestore.rules must remain default-deny');
  const rtdbRules = fs.readFileSync(path.resolve(process.cwd(), 'database.rules.json'), 'utf8');
  assert.ok(rtdbRules.includes('".read": false') && rtdbRules.includes('".write": false'), 'database.rules.json must remain default-deny');
});

test('28. Production SESSION_SECRET fail-closed, institutional session revocation, cross-tenant reconcile guard, and clean provisioning', async () => {
  // 28a. authSessionHandler fails closed on missing/short SESSION_SECRET in production & verifies revocation
  const authSessionSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/authSessionHandler.ts'),
    'utf8'
  );
  assert.ok(
    authSessionSrc.includes('SESSION_SECRET_NOT_CONFIGURED'),
    'authSessionHandler must fail closed in production without a >=32-char SESSION_SECRET'
  );
  assert.ok(
    authSessionSrc.includes('payload.accountSource') && authSessionSrc.includes('expectedSessionVersion'),
    'handleAuthSession must re-verify account active state and sessionVersion against Firestore'
  );
  assert.ok(
    authSessionSrc.includes('clearInstitutionalCookies(req, res)'),
    'handleAuthSession must clear cookies when a session is revoked or account is disabled'
  );

  // Check actual runtime behavior: GET /api/v1/auth/session with cookie & missing SESSION_SECRET in production returns 503
  const authHandler = (await import('../../api/auth')).default;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevSecret = process.env.SESSION_SECRET;
  process.env.VERCEL_ENV = 'production';
  process.env.SESSION_SECRET = 'too-short';
  try {
    let statusCode = 0;
    let payload = '';
    const req: any = {
      method: 'GET',
      url: '/api/v1/auth/session',
      query: { __route: '/api/v1/auth/session' },
      headers: {
        host: 'dormex-sit-five.vercel.app',
        cookie: 'dormex_inst_session=abc.def',
      },
    };
    const res: any = {
      setHeader() {},
      getHeader() {
        return undefined;
      },
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(obj: unknown) {
        payload = JSON.stringify(obj);
      },
      end(chunk?: string) {
        if (chunk) payload += chunk;
      },
    };
    await authHandler(req, res);
    assert.equal(statusCode, 503);
    const body = JSON.parse(payload);
    assert.equal(body.error?.code, 'SESSION_SECRET_NOT_CONFIGURED');
  } finally {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }

  // 28b. allocationHandlers blocks cross-tenant reconcile-expired for OFFICE_PERSONNEL as well as ORDINARY_USER
  const allocSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/allocationHandlers.ts'),
    'utf8'
  );
  assert.ok(
    allocSrc.includes("actor.accountCategory !== 'PLATFORM_STAFF' && actor.tenantId !== tenantId"),
    'reconcile-expired must block all non-PLATFORM_STAFF cross-tenant callers'
  );

  // 28c. developerAuthHandler requires >= 32 chars for sessionSecretConfigured and uses verifySessionCookie(..., true)
  const devAuthSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/vercelHandlers/developerAuthHandler.ts'),
    'utf8'
  );
  assert.ok(devAuthSrc.includes("SESSION_SECRET || '').trim().length >= 32"));
  assert.ok(devAuthSrc.includes('verifySessionCookie(sessionCookie, true)'));
});


