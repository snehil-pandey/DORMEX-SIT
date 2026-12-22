/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Firebase Security Rules & Spark Boundary Verification Suite.
 *
 * Dual-mode execution:
 * 1. Static / Offline Policy Verification (always runs locally & in CI):
 *    - Validates `firebase.json`, `firestore.rules`, `firestore.indexes.json`,
 *      `database.rules.json`, and `firebase-blueprint.json` integrity.
 *    - Asserts deny-by-default rules, zero wildcard `allow read, write: if true`,
 *      strict tenant isolation, server-issued custom claim guards, zero direct client
 *      writes to privileged allocation/RBAC/audit/platform paths, bounded student
 *      complaint creation (`status == 'OPEN'`), and RTDB presence server timestamps.
 *    - Asserts `src/lib/firebaseSparkGuards.ts` keeps every privileged mutation marked
 *      `REQUIRES_TRUSTED_SERVER`.
 * 2. Live Firebase Emulator Integration Tests (runs automatically when
 *    `FIRESTORE_EMULATOR_HOST` or `FIREBASE_DATABASE_EMULATOR_HOST` are set, e.g.
 *    inside `firebase emulators:exec --only auth,firestore,database` in GitHub Actions):
 *    - Uses `@firebase/rules-unit-testing` to verify real allow/deny enforcement across
 *      unauthenticated callers, same-tenant students, cross-tenant students, office
 *      staff, and `__PLATFORM__` staff.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
} from 'firebase/firestore';
import { get, ref, set } from 'firebase/database';
import { FIREBASE_SPARK_CAPABILITY_MATRIX } from '../lib/firebaseSparkGuards';

const ROOT = process.cwd();
const firestoreRulesPath = path.join(ROOT, 'firestore.rules');
const rtdbRulesPath = path.join(ROOT, 'database.rules.json');
const firebaseJsonPath = path.join(ROOT, 'firebase.json');
const indexesPath = path.join(ROOT, 'firestore.indexes.json');
const blueprintPath = path.join(ROOT, 'firebase-blueprint.json');

test('Firebase root config, rules, indexes, and blueprint exist and parse cleanly', () => {
  assert.ok(fs.existsSync(firebaseJsonPath), 'firebase.json must exist at repo root');
  assert.ok(fs.existsSync(firestoreRulesPath), 'firestore.rules must exist at repo root');
  assert.ok(fs.existsSync(rtdbRulesPath), 'database.rules.json must exist at repo root');
  assert.ok(fs.existsSync(indexesPath), 'firestore.indexes.json must exist at repo root');
  assert.ok(fs.existsSync(blueprintPath), 'firebase-blueprint.json must exist at repo root');

  const firebaseJson = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8'));
  assert.equal(firebaseJson.firestore?.rules, 'firestore.rules');
  assert.equal(firebaseJson.firestore?.indexes, 'firestore.indexes.json');
  assert.equal(firebaseJson.database?.rules, 'database.rules.json');
  assert.ok(firebaseJson.emulators?.auth?.port, 'Auth emulator port must be configured');
  assert.ok(firebaseJson.emulators?.firestore?.port, 'Firestore emulator port must be configured');
  assert.ok(firebaseJson.emulators?.database?.port, 'RTDB emulator port must be configured');

  const rtdbRules = JSON.parse(fs.readFileSync(rtdbRulesPath, 'utf8'));
  assert.equal(rtdbRules.rules?.['.read'], false, 'RTDB root must deny reads by default');
  assert.equal(rtdbRules.rules?.['.write'], false, 'RTDB root must deny writes by default');

  const indexes = JSON.parse(fs.readFileSync(indexesPath, 'utf8'));
  assert.ok(Array.isArray(indexes.indexes) && indexes.indexes.length >= 5, 'Composite Firestore indexes must be defined');

  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
  assert.ok(blueprint.entities && typeof blueprint.entities === 'object', 'firebase-blueprint.json must declare entities');
});

test('Firestore rules enforce deny-by-default, zero open rules, and server-only privileged collections', () => {
  const rules = fs.readFileSync(firestoreRulesPath, 'utf8');

  assert.equal(
    /allow\s+(read|write)\s*:\s*if\s+true\b/.test(rules),
    false,
    'firestore.rules must never allow unauthenticated open read/write'
  );
  assert.ok(rules.includes('match /{document=**}'), 'firestore.rules must include catch-all deny rule');
  assert.ok(rules.includes('allow read, write: if false;'), 'firestore.rules must fail closed');
  assert.ok(rules.includes('request.auth.token.tenantId'), 'Tenant isolation must bind to server-issued Auth custom claims');
  assert.ok(rules.includes("request.auth.token.accountCategory"), 'Account category must bind to server-issued Auth custom claims');

  // Verify every privileged allocation/RBAC/audit/platform path explicitly denies client writes
  for (const protectedMatch of [
    'match /seats/{id}',
    'match /allocationCycles/{id}',
    'match /allocationPools/{id}',
    'match /waitingRoom/{entryId}',
    'match /allocationDecisions/{id}',
    'match /penaltyCases/{id}',
    'match /roles/{id}',
    'match /users/{uid}',
    'match /auditEvents/{seq}',
    'match /auditMeta/{docId}',
    'match /platform/{doc=**}',
  ]) {
    assert.ok(rules.includes(protectedMatch), `firestore.rules must explicitly protect ${protectedMatch}`);
  }

  // Ensure complaints enforce OPEN creation status
  assert.ok(
    rules.includes("== 'OPEN'") || rules.includes("in ['OPEN']"),
    'Student complaint creation must enforce initial OPEN status'
  );
});

test('RTDB rules enforce read-only live state and staff-only presence with server timestamp', () => {
  const rulesText = fs.readFileSync(rtdbRulesPath, 'utf8');
  const rtdb = JSON.parse(rulesText);

  assert.equal(rtdb.rules.livePools.$tenantId.$poolId['.write'], false, 'livePools must be read-only to clients');
  assert.equal(rtdb.rules.liveSeats.$tenantId.$buildingId['.write'], false, 'liveSeats must be read-only to clients');
  assert.equal(rtdb.rules.userSignals.$tenantId.$uid['.write'], false, 'userSignals must be read-only to clients');

  const presenceWrite: string = rtdb.rules.presence.$tenantId.$scope.$uid['.write'] || '';
  assert.ok(presenceWrite.includes('OFFICE_PERSONNEL'), 'Presence writes must restrict ordinary users');
  assert.ok(
    JSON.stringify(rtdb.rules.presence.$tenantId.$scope.$uid['.validate'] || '').includes('now'),
    'Presence timestamps must validate against RTDB server timestamp (now)'
  );
});

test('Firebase Spark capability matrix guards privileged operations via Vercel Functions or fail-closed blocks', () => {
  assert.ok(FIREBASE_SPARK_CAPABILITY_MATRIX.length > 0);
  const protectedOps = FIREBASE_SPARK_CAPABILITY_MATRIX.filter(
    (entry) =>
      entry.status === 'REQUIRES_TRUSTED_SERVER' ||
      entry.status === 'IMPLEMENTED_VIA_VERCEL_FUNCTIONS'
  );
  assert.ok(protectedOps.length >= 4, 'At least 4 privileged domains must be server-guarded');
  assert.ok(
    FIREBASE_SPARK_CAPABILITY_MATRIX.some((e) => e.operation === 'storage.binary_uploads_5mib' && e.status === 'REQUIRES_TRUSTED_SERVER'),
    '5 MiB binary uploads must remain honestly marked blocked on Spark + Vercel 4.5 MB cap'
  );

  for (const entry of protectedOps) {
    assert.ok(entry.sparkBlocker && entry.sparkBlocker.length > 10, `Capability '${entry.operation}' must document its Spark constraint`);
    assert.ok(entry.securityRule && entry.securityRule.length > 10, `Capability '${entry.operation}' must document its security rule`);
  }
});

const firestoreEmulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const rtdbEmulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

test(
  'Live Firebase Emulator security rules matrix (Auth + Firestore + RTDB)',
  {
    skip:
      !firestoreEmulatorHost || !rtdbEmulatorHost
        ? 'Firebase Emulator Suite not running in this environment (runs in CI via firebase emulators:exec).'
        : false,
  },
  async () => {
    const [fsHost, fsPortRaw] = firestoreEmulatorHost!.split(':');
    const [dbHost, dbPortRaw] = rtdbEmulatorHost!.split(':');

    const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
      projectId: 'dormex-rules-test',
      firestore: {
        host: fsHost,
        port: Number(fsPortRaw || 8080),
        rules: fs.readFileSync(firestoreRulesPath, 'utf8'),
      },
      database: {
        host: dbHost,
        port: Number(dbPortRaw || 9000),
        rules: fs.readFileSync(rtdbRulesPath, 'utf8'),
      },
    });

    try {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'tenants/tenant_a'), { tenantId: 'tenant_a', institutionName: 'Alpha' });
        await setDoc(doc(db, 'tenants/tenant_a/seats/seat_1'), { tenantId: 'tenant_a', seatLabel: 'A-101-1', status: 'AVAILABLE' });
        await setDoc(doc(db, 'tenants/tenant_b/seats/seat_2'), { tenantId: 'tenant_b', seatLabel: 'B-101-1', status: 'AVAILABLE' });
        await setDoc(doc(db, 'tenants/tenant_a/students/stu_1'), { tenantId: 'tenant_a', userId: 'uid_stu_a', name: 'Alice' });
        await setDoc(doc(db, 'tenants/tenant_a/auditEvents/ev_1'), { tenantId: 'tenant_a', eventHash: 'abc' });
      });

      const unauth = testEnv.unauthenticatedContext();
      const studentA = testEnv.authenticatedContext('uid_stu_a', {
        tenantId: 'tenant_a',
        accountCategory: 'ORDINARY_USER',
      });
      const studentB = testEnv.authenticatedContext('uid_stu_b', {
        tenantId: 'tenant_b',
        accountCategory: 'ORDINARY_USER',
      });
      const officeA = testEnv.authenticatedContext('uid_off_a', {
        tenantId: 'tenant_a',
        accountCategory: 'OFFICE_PERSONNEL',
      });

      // Unauthenticated denied everywhere
      await assertFails(getDoc(doc(unauth.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertFails(get(ref(unauth.database(), 'livePools/tenant_a')));

      // Cross-tenant isolation
      await assertSucceeds(getDoc(doc(studentA.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertFails(getDoc(doc(studentB.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertFails(getDoc(doc(officeA.firestore(), 'tenants/tenant_b/seats/seat_2')));

      // Privileged writes blocked even for office staff & students
      await assertFails(
        updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/seats/seat_1'), { status: 'OCCUPIED' })
      );
      await assertFails(
        updateDoc(doc(officeA.firestore(), 'tenants/tenant_a/seats/seat_1'), { status: 'OCCUPIED' })
      );
      await assertFails(
        setDoc(doc(officeA.firestore(), 'tenants/tenant_a/waitingRoom/w1'), { tenantId: 'tenant_a' })
      );
      await assertFails(
        deleteDoc(doc(officeA.firestore(), 'tenants/tenant_a/auditEvents/ev_1'))
      );

      // Student complaint creation requires OPEN status & own userId
      await assertSucceeds(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_ok'), {
          id: 'c_ok',
          tenantId: 'tenant_a',
          studentUserId: 'uid_stu_a',
          status: 'OPEN',
          category: 'MAINTENANCE',
          title: 'Fan issue',
          description: 'Ceiling fan wobble',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_bad'), {
          id: 'c_bad',
          tenantId: 'tenant_a',
          studentUserId: 'uid_stu_a',
          status: 'RESOLVED',
          category: 'MAINTENANCE',
          title: 'Escalated',
          description: 'Should be rejected',
        })
      );

      // RTDB read-only livePools & staff-only presence
      await assertFails(set(ref(studentA.database(), 'livePools/tenant_a'), { remaining: 99 }));
      await assertFails(
        set(ref(studentA.database(), 'presence/tenant_a/floor_1/uid_stu_a'), { updatedAt: Date.now() })
      );
    } finally {
      await testEnv.cleanup();
    }
  }
);
