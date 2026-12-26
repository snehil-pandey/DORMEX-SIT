/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive QA Suite for:
 * 1. SIT 300-student synthetic dataset invariants (13 official departments, sequential USNs,
 *    zero real PII, explicit synthetic labels, hash-chained audit records, 1:1 bed consistency).
 * 2. Isolated negative test fixtures (invalid USNs, bad emails, missing fields, duplicates,
 *    conflicting allocations, maintenance resources, oversized payloads, invalid transitions).
 * 3. Safe idempotent seed CLI lifecycle (dry-run, test, repeat-idempotency, verify, scoped cleanup).
 * 4. Hardened RTDB & Firestore security rules static assertions (`$other` reject, category bound).
 * 5. Conflict, concurrency, optimistic locking, and rollback transaction simulations.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  generateNegativeTestFixtures,
  generateSitSyntheticDataset,
  SIT_EXPECTED_STUDENT_COUNT,
  SIT_OFFICIAL_DEPARTMENTS,
  validateSitDataset,
  validateSitStudentRecord,
} from '../../scripts/seed/sitDataset';
import { runSitSeedOperation } from '../../scripts/seed/sit-seed';
import {
  assertExactDormexSitLiveEnv,
  buildDemoClgFirestorePlan,
  TARGET_FIREBASE_PROJECT_ID,
} from '../../scripts/seed/populate-sit-demo-once';

test('SIT synthetic dataset generates exact 300 valid students across all 13 official departments', () => {
  const dataset = generateSitSyntheticDataset('qa_sit_mem_v1');
  const validation = validateSitDataset(dataset);
  assert.equal(
    validation.valid,
    true,
    `Dataset validation failed: ${JSON.stringify(validation.issues)}`
  );

  assert.equal(dataset.students.length, SIT_EXPECTED_STUDENT_COUNT);
  assert.equal(dataset.departments.length, 13);
  assert.equal(dataset.dashboardStats.departmentsCovered, 13);

  const expectedCodes = [
    'CS', 'CI', 'AD', 'IS', 'EC', 'EE', 'EI', 'ET', 'CV', 'ME', 'CH', 'BT', 'IM',
  ];
  assert.deepEqual(
    SIT_OFFICIAL_DEPARTMENTS.map((d) => d.code),
    expectedCodes
  );

  const usnSet = new Set(dataset.students.map((s) => s.usn));
  assert.equal(usnSet.size, 300, 'All 300 USNs must be unique');
  assert.ok(usnSet.has('1SI23CS001'));
  assert.ok(usnSet.has('1SI23IM018'));

  // Zero real personal emails or phone numbers
  for (const stu of dataset.students) {
    assert.ok(stu.email.endsWith('@synthetic.sit-demo.dormex.local'));
    assert.ok(stu.phone.startsWith('+91-00000-'));
    assert.equal(stu.isSyntheticDemo, true);
  }

  // Hostels explicitly labeled DEMO / SYNTHETIC
  for (const hostel of dataset.hostels) {
    assert.equal(hostel.labelBadge, 'DEMO / SYNTHETIC');
    assert.equal(hostel.isSyntheticDemo, true);
  }

  // Multiple room states exist (available, partially occupied, occupied, maintenance)
  const roomStatuses = new Set(dataset.rooms.map((r) => r.status));
  assert.ok(roomStatuses.has('AVAILABLE'));
  assert.ok(roomStatuses.has('OCCUPIED'));
  assert.ok(roomStatuses.has('MAINTENANCE'));

  // Deterministic checksum across repeated calls
  const dataset2 = generateSitSyntheticDataset('qa_sit_mem_v1');
  assert.equal(dataset.checksumSha256, dataset2.checksumSha256);
});

test('Isolated negative test fixtures are strictly rejected and never mixed into valid seed', () => {
  const dataset = generateSitSyntheticDataset('qa_neg_check');
  const negatives = generateNegativeTestFixtures();
  assert.ok(negatives.length >= 9);

  // Confirm none of the malformed fixture USNs appear in the valid dataset
  const validIds = new Set(dataset.students.map((s) => s.id));
  for (const fixture of negatives) {
    assert.equal(validIds.has(fixture.fixtureId), false);
  }

  // Student schema validator catches malformed inputs
  const invalidUsn = negatives.find((f) => f.fixtureId === 'neg_invalid_usn_01')!;
  assert.ok(
    validateSitStudentRecord(invalidUsn.payload).some((i) => i.code === 'INVALID_USN')
  );

  const unknownDept = negatives.find((f) => f.fixtureId === 'neg_unknown_dept_02')!;
  assert.ok(
    validateSitStudentRecord(unknownDept.payload).some((i) => i.code === 'INVALID_DEPARTMENT')
  );

  const badEmail = negatives.find((f) => f.fixtureId === 'neg_invalid_email_03')!;
  assert.ok(
    validateSitStudentRecord(badEmail.payload).some((i) => i.code === 'INVALID_EMAIL')
  );

  const missingName = negatives.find((f) => f.fixtureId === 'neg_missing_fields_04')!;
  assert.ok(
    validateSitStudentRecord(missingName.payload).some((i) => i.code === 'INVALID_NAME')
  );

  // Duplicate USN detection catches collision against valid dataset
  const dupFixture = negatives.find((f) => f.fixtureId === 'neg_duplicate_usn_05')!;
  const mutated = structuredClone(dataset);
  mutated.students[1].usn = String(dupFixture.payload.usn);
  const dupCheck = validateSitDataset(mutated);
  assert.equal(dupCheck.valid, false);
  assert.ok(dupCheck.issues.some((i) => i.code === 'DUPLICATE_USN'));

  // Audit hash-chain tampering detection
  const tampered = structuredClone(dataset);
  tampered.auditRecords[2].eventType = 'TAMPERED_EVENT';
  const tamperCheck = validateSitDataset(tampered);
  assert.equal(tamperCheck.valid, false);
  assert.ok(tamperCheck.issues.some((i) => i.code === 'AUDIT_HASH_MISMATCH'));
});

test('Seed CLI lifecycle is dry-run safe, idempotent on re-run, verifiable, and strictly scoped on cleanup', () => {
  const ns = 'qa_cli_ns_test';
  const unrelatedPath = path.resolve(process.cwd(), '.seed-artifacts', 'qa_unrelated_keep.json');
  fs.mkdirSync(path.dirname(unrelatedPath), { recursive: true });
  fs.writeFileSync(unrelatedPath, JSON.stringify({ sentinel: true }), 'utf8');

  try {
    // 1. Dry-run makes zero writes
    const dry = runSitSeedOperation({ mode: 'dry-run', namespace: ns });
    assert.equal(dry.valid, true);
    assert.equal(dry.inserted, 0);
    assert.equal(dry.rejected, 0);
    assert.equal(dry.artifactPath, null);
    assert.equal(
      fs.existsSync(path.resolve(process.cwd(), '.seed-artifacts', `${ns}.json`)),
      false
    );

    // 2. First test run inserts all records
    const run1 = runSitSeedOperation({ mode: 'test', namespace: ns });
    assert.equal(run1.valid, true);
    assert.ok(run1.inserted > 600);
    assert.equal(run1.skipped, 0);
    assert.equal(run1.rejected, 0);

    // 3. Re-running test seed is strictly idempotent (0 inserted, all skipped)
    const run2 = runSitSeedOperation({ mode: 'test', namespace: ns });
    assert.equal(run2.valid, true);
    assert.equal(run2.inserted, 0);
    assert.equal(run2.updated, 0);
    assert.equal(run2.skipped, run1.inserted);
    assert.equal(run2.checksumSha256, run1.checksumSha256);

    // 4. Verify passes against materialized artifact
    const verify = runSitSeedOperation({ mode: 'verify', namespace: ns });
    assert.equal(verify.valid, true);
    assert.equal(verify.target, 'local-artifact');
    assert.equal(verify.rejected, 0);

    // 5. Cleanup removes only target namespace & preserves unrelated files
    const clean = runSitSeedOperation({ mode: 'cleanup', namespace: ns });
    assert.equal(clean.valid, true);
    assert.ok(clean.removed > 600);
    assert.equal(
      fs.existsSync(path.resolve(process.cwd(), '.seed-artifacts', `${ns}.json`)),
      false
    );
    assert.equal(fs.existsSync(unrelatedPath), true);
  } finally {
    if (fs.existsSync(unrelatedPath)) fs.unlinkSync(unrelatedPath);
    runSitSeedOperation({ mode: 'cleanup', namespace: ns });
  }
});

test('Seed CLI blocks live writes in production or without backup confirmation', () => {
  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.throws(
      () => runSitSeedOperation({ mode: 'test', live: true, backupConfirmed: true }),
      /NODE_ENV=production/
    );

    process.env.NODE_ENV = 'test';
    assert.throws(
      () => runSitSeedOperation({ mode: 'test', live: true, backupConfirmed: false }),
      /--backup-confirmed/
    );
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('Hardened Firestore & RTDB security rules reject unexpected keys and oversized categories', () => {
  const firestoreRules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(
    firestoreRules.includes("isBoundedString(request.resource.data.category, 2, 60)"),
    'Firestore complaints create must bound optional category length'
  );
  assert.ok(
    firestoreRules.includes("isBoundedString(request.resource.data.id, 1, 128)"),
    'Firestore complaints create must bound optional id length'
  );
  assert.ok(
    firestoreRules.includes("hasOnly(['id', 'tenantId', 'studentId', 'category', 'title', 'description', 'status', 'createdAt'])"),
    'Firestore complaints create must reject unexpected fields'
  );

  const rtdbRules = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'database.rules.json'), 'utf8')
  );
  assert.equal(
    rtdbRules.rules.presence.$tenantId.$scope.$uid.$other['.validate'],
    false,
    'RTDB presence nodes must reject unexpected properties via $other: false'
  );
  assert.equal(rtdbRules.rules['.read'], false);
  assert.equal(rtdbRules.rules['.write'], false);
});

test('Transactional conflict & concurrency harness prevents double-booking, stale updates, and partial writes', async () => {
  // Minimal optimistic-locking transaction harness modeling Firestore/RTDB transaction retry semantics
  interface BedState {
    status: 'AVAILABLE' | 'OCCUPIED' | 'MAINTENANCE';
    occupantStudentId: string | null;
    version: number;
  }

  let bed: BedState = { status: 'AVAILABLE', occupantStudentId: null, version: 1 };
  let committedAllocations: string[] = [];

  async function claimBedAtomically(studentId: string, expectedVersion?: number): Promise<{
    ok: boolean;
    reason?: string;
  }> {
    // Snapshot read
    const snapshot = { ...bed };
    if (expectedVersion !== undefined && snapshot.version !== expectedVersion) {
      return { ok: false, reason: 'STALE_VERSION_CONFLICT' };
    }
    if (snapshot.status === 'MAINTENANCE') {
      return { ok: false, reason: 'RESOURCE_IN_MAINTENANCE' };
    }
    if (snapshot.status !== 'AVAILABLE') {
      return { ok: false, reason: 'SEAT_ALREADY_OCCUPIED' };
    }
    // Simulated synchronous CAS commit check (models server transaction serialization)
    if (bed.version !== snapshot.version) {
      return { ok: false, reason: 'TRANSACTION_ABORT_RETRY_EXHAUSTED' };
    }
    bed = { status: 'OCCUPIED', occupantStudentId: studentId, version: snapshot.version + 1 };
    committedAllocations.push(studentId);
    return { ok: true };
  }

  // 1. Race: 5 students attempt to claim the exact same bed concurrently
  const results = await Promise.all([
    claimBedAtomically('1SI23CS001'),
    claimBedAtomically('1SI23CS002'),
    claimBedAtomically('1SI23CS003'),
    claimBedAtomically('1SI23CS004'),
    claimBedAtomically('1SI23CS005'),
  ]);
  const winners = results.filter((r) => r.ok);
  const losers = results.filter((r) => !r.ok);
  assert.equal(winners.length, 1, 'Exactly one concurrent claimant may win the seat');
  assert.equal(losers.length, 4);
  assert.equal(committedAllocations.length, 1);

  // 2. Stale update with outdated version rejected
  const stale = await claimBedAtomically('1SI23CS006', 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'STALE_VERSION_CONFLICT');

  // 3. Maintenance room rejects allocation even if unoccupied
  bed = { status: 'MAINTENANCE', occupantStudentId: null, version: 10 };
  committedAllocations = [];
  const maintAttempt = await claimBedAtomically('1SI23CS007');
  assert.equal(maintAttempt.ok, false);
  assert.equal(maintAttempt.reason, 'RESOURCE_IN_MAINTENANCE');
  assert.equal(committedAllocations.length, 0);

  // 4. Multi-step partial failure rolls back atomically
  const stateBackup = structuredClone(bed);
  const ledgerBackup = [...committedAllocations];
  bed = { status: 'AVAILABLE', occupantStudentId: null, version: 11 };
  try {
    const step1 = await claimBedAtomically('1SI23CS008');
    assert.equal(step1.ok, true);
    throw new Error('SIMULATED_AUDIT_WRITE_FAILURE');
  } catch {
    bed = stateBackup;
    committedAllocations = ledgerBackup;
  }
  assert.equal(bed.status, 'MAINTENANCE');
  assert.equal(bed.occupantStudentId, null);
  assert.equal(committedAllocations.length, 0);
});

test('One-time demo-clg population plan aligns with real Firestore/RTDB schema and enforces dormex-sit guards', () => {
  const plan = buildDemoClgFirestorePlan();
  assert.equal(plan.projectId, TARGET_FIREBASE_PROJECT_ID);
  assert.equal(plan.slug, 'demo-clg');
  assert.equal(plan.collectionCounts.tenants, 1);
  assert.equal(plan.collectionCounts.academicDepartments, 13);
  assert.equal(plan.collectionCounts.students, 300);
  assert.equal(plan.collectionCounts.allocationCycles, 1);
  assert.equal(plan.collectionCounts.allocationPools, 2);
  assert.equal(plan.collectionCounts.auditMeta, 1);
  assert.ok(plan.collectionCounts.buildings === 3);
  assert.ok(plan.collectionCounts.seats > 200);
  assert.ok(Object.keys(plan.rtdbPaths.livePools).length === 2);
  assert.ok(Object.keys(plan.rtdbPaths.liveSeats).length === 3);

  const tenantDoc = plan.firestoreDocs.find((d) => d.collection === 'tenants')!.data;
  assert.equal(tenantDoc.slug, 'demo-clg');
  assert.equal(tenantDoc.lifecycleState, 'ACTIVE');
  assert.equal(tenantDoc.portalPath, '/i/demo-clg');

  // Strict complaint schema matches firestore.rules allowed keys
  const allowedComplaintKeys = new Set([
    'id',
    'tenantId',
    'studentId',
    'category',
    'title',
    'description',
    'status',
    'createdAt',
  ]);
  for (const c of plan.firestoreDocs.filter((d) => d.collection === 'complaints')) {
    assert.equal(c.data.status, 'OPEN');
    for (const k of Object.keys(c.data)) {
      assert.ok(allowedComplaintKeys.has(k), `Unexpected complaint key: ${k}`);
    }
  }

  // Must refuse wrong project ID or missing confirmation
  assert.throws(
    () =>
      assertExactDormexSitLiveEnv({
        confirmProject: 'wrong-project',
        projectId: 'dormex-sit',
        clientEmail: 'svc@dormex-sit.iam.gserviceaccount.com',
        privateKey: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----',
        databaseURL: 'https://dormex-sit-default-rtdb.firebaseio.com',
      }),
    /confirm-project=dormex-sit/
  );
  assert.throws(
    () =>
      assertExactDormexSitLiveEnv({
        confirmProject: 'dormex-sit',
        projectId: 'other-firebase-project',
        clientEmail: 'svc@dormex-sit.iam.gserviceaccount.com',
        privateKey: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----',
        databaseURL: 'https://dormex-sit-default-rtdb.firebaseio.com',
      }),
    /must be exactly "dormex-sit"/
  );
});
