/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Firebase Security Rules, RTDB Hardening & Spark Boundary Verification Suite.
 *
 * Dual-mode execution:
 * 1. Static / Offline Policy & Lifecycle Verification (always runs locally & in CI):
 *    - Validates `firebase.json`, `firestore.rules`, `firestore.indexes.json`,
 *      `database.rules.json`, `firebase-blueprint.json`, and `.github/workflows/ci.yml`
 *      project-ID consistency (`demo-dormex-rules-test`).
 *    - Asserts deny-by-default rules, zero broad parent grants, custom-claim RBAC
 *      (`accountCategory` + `canonicalRole`), UID binding, non-whitespace `displayName`,
 *      numeric server timestamp (`now`), strict `$other: false`, and Spark trust boundaries.
 *    - Verifies `createRealtimeEventDeduper` duplicate suppression, stale event dropping,
 *      monotonic versioning, and bounded memory without requiring Java.
 * 2. Live Firebase Emulator Integration Tests (runs automatically when
 *    `FIRESTORE_EMULATOR_HOST` and `FIREBASE_DATABASE_EMULATOR_HOST` are set, e.g.
 *    inside `firebase emulators:exec --project demo-dormex-rules-test --only auth,firestore,database`
 *    in GitHub Actions):
 *    - FAILS loudly instead of silently skipping when `REQUIRE_FIREBASE_EMULATOR=true`.
 *    - Tests RTDB and Firestore security boundaries SEPARATELY using `@firebase/rules-unit-testing`.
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
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { get, ref, remove, serverTimestamp, set } from 'firebase/database';
import { FIREBASE_SPARK_CAPABILITY_MATRIX } from '../lib/firebaseSparkGuards';
import { assertSafeRtdbSegment, createRealtimeEventDeduper } from '../lib/firebaseRealtime';

export const RULES_TEST_PROJECT_ID =
  process.env.FIREBASE_RULES_TEST_PROJECT_ID || 'demo-dormex-rules-test';

const ROOT = process.cwd();
const firestoreRulesPath = path.join(ROOT, 'firestore.rules');
const rtdbRulesPath = path.join(ROOT, 'database.rules.json');
const firebaseJsonPath = path.join(ROOT, 'firebase.json');
const indexesPath = path.join(ROOT, 'firestore.indexes.json');
const blueprintPath = path.join(ROOT, 'firebase-blueprint.json');
const ciWorkflowPath = path.join(ROOT, '.github', 'workflows', 'ci.yml');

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
  assert.ok(
    Array.isArray(indexes.indexes) && indexes.indexes.length >= 5,
    'Composite Firestore indexes must be defined'
  );

  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));
  assert.ok(
    blueprint.entities && typeof blueprint.entities === 'object',
    'firebase-blueprint.json must declare entities'
  );
});

test('CI workflow stays Firebase-independent and emulator project ID stays demo-scoped', () => {
  assert.ok(fs.existsSync(ciWorkflowPath), '.github/workflows/ci.yml must exist');
  const ciYaml = fs.readFileSync(ciWorkflowPath, 'utf8');
  assert.equal(
    ciYaml.includes('firebase-emulator-and-rules'),
    false,
    'Ordinary CI validation must stay independent of Firebase Emulator Suite'
  );
  assert.equal(
    ciYaml.includes('FIREBASE_SERVICE_ACCOUNT'),
    false,
    'Ordinary CI validation must not require Firebase service-account secrets'
  );
  assert.equal(
    RULES_TEST_PROJECT_ID.startsWith('demo-'),
    true,
    'Local emulator test project ID must use Firebase demo- prefix so production projects are never contacted'
  );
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
  assert.ok(rules.includes('request.auth.token.accountCategory'), 'Account category must bind to server-issued Auth custom claims');
  assert.ok(rules.includes('isBoundedString(request.resource.data.category, 2, 60)'), 'Optional complaint category must be bounded');
  assert.ok(rules.includes('isBoundedString(request.resource.data.id, 1, 128)'), 'Optional complaint id must be bounded');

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

  assert.ok(
    rules.includes("== 'OPEN'") || rules.includes("in ['OPEN']"),
    'Student complaint creation must enforce initial OPEN status'
  );
});

test('RTDB rules enforce read-only live state, zero parent bypass, canonicalRole checks, and strict presence validation', () => {
  const rtdb = JSON.parse(fs.readFileSync(rtdbRulesPath, 'utf8'));

  // Zero broad parent permissions that could override scoped checks
  assert.equal(rtdb.rules.livePools['.read'], undefined);
  assert.equal(rtdb.rules.livePools.$tenantId['.read'], undefined);
  assert.equal(rtdb.rules.liveSeats['.read'], undefined);
  assert.equal(rtdb.rules.liveSeats.$tenantId['.read'], undefined);
  assert.equal(rtdb.rules.presence['.read'], undefined);
  assert.equal(rtdb.rules.presence.$tenantId['.read'], undefined);
  assert.equal(rtdb.rules.presence.$tenantId.$scope['.read'], undefined);
  assert.equal(rtdb.rules.userSignals['.read'], undefined);
  assert.equal(rtdb.rules.userSignals.$tenantId['.read'], undefined);

  // Read-only server-mirrored feeds
  assert.equal(rtdb.rules.livePools.$tenantId.$poolId['.write'], false);
  assert.equal(rtdb.rules.liveSeats.$tenantId.$buildingId['.write'], false);
  assert.equal(rtdb.rules.userSignals.$tenantId.$uid['.write'], false);

  const presenceNode = rtdb.rules.presence.$tenantId.$scope.$uid;
  assert.ok(String(presenceNode['.read']).includes('OFFICE_PERSONNEL'));
  assert.ok(String(presenceNode['.read']).includes('canonicalRole'));
  assert.ok(String(presenceNode['.write']).includes('auth.uid == $uid'));
  assert.ok(String(presenceNode['.write']).includes('OFFICE_PERSONNEL'));
  assert.ok(String(presenceNode['.write']).includes('HOSTEL_OFFICE'));
  assert.ok(String(presenceNode['.validate']).includes('now'));
  assert.ok(String(presenceNode.displayName['.validate']).includes('matches'));
  assert.ok(String(presenceNode.updatedAt['.validate']).includes('isNumber()'));
  assert.equal(presenceNode.$other['.validate'], false);
});

test('Realtime event deduper suppresses duplicates, stale out-of-order events, and respects version monotonicity', () => {
  const received: Array<{ eventId?: string; updatedAt?: number; version?: number }> = [];
  const emit = createRealtimeEventDeduper<{ eventId?: string; updatedAt?: number; version?: number }>(
    (payload) => received.push(payload)
  );

  // Initial event accepted
  assert.equal(emit({ eventId: 'e1', updatedAt: 1000, version: 1 }), true);
  // Duplicate event ID rejected
  assert.equal(emit({ eventId: 'e1', updatedAt: 2000, version: 2 }), false);
  // Stale lower timestamp / version rejected
  assert.equal(emit({ eventId: 'e2', updatedAt: 900, version: 1 }), false);
  // Equal timestamp without newer version rejected
  assert.equal(emit({ eventId: 'e3', updatedAt: 1000 }), false);
  // Newer version accepted even with clock skew
  assert.equal(emit({ eventId: 'e4', updatedAt: 950, version: 2 }), true);
  // Newer timestamp accepted
  assert.equal(emit({ eventId: 'e5', updatedAt: 1500, version: 3 }), true);

  assert.equal(received.length, 3);
  assert.deepEqual(
    received.map((r) => r.eventId),
    ['e1', 'e4', 'e5']
  );

  // Verify ring-buffer bounding doesn't crash across >150 distinct events
  for (let i = 10; i < 180; i += 1) {
    assert.equal(emit({ eventId: `ev_${i}`, updatedAt: 2000 + i, version: i }), true);
  }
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
    FIREBASE_SPARK_CAPABILITY_MATRIX.some(
      (e) => e.operation === 'storage.binary_uploads_5mib' && e.status === 'REQUIRES_TRUSTED_SERVER'
    ),
    '5 MiB binary uploads must remain honestly marked blocked on Spark + Vercel 4.5 MB cap'
  );

  for (const entry of protectedOps) {
    assert.ok(entry.sparkBlocker && entry.sparkBlocker.length > 10);
    assert.ok(entry.securityRule && entry.securityRule.length > 10);
  }
});

test('RTDB path segment validator blocks traversal, slashes, empty, and oversized keys', () => {
  assert.equal(assertSafeRtdbSegment('tenantId', 'tenant_sit_demo_v1'), 'tenant_sit_demo_v1');
  assert.equal(assertSafeRtdbSegment('scope', 'floor:1-block_A'), 'floor:1-block_A');
  for (const bad of ['', '   ', '../tenant_b', 'a/b', 'a.b', 'x'.repeat(129), 'a b']) {
    assert.throws(() => assertSafeRtdbSegment('scope', bad), /Invalid RTDB path segment/);
  }
});

const firestoreEmulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const rtdbEmulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const authEmulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const requireEmulator = process.env.REQUIRE_FIREBASE_EMULATOR === 'true';

const emulatorReady = Boolean(firestoreEmulatorHost && rtdbEmulatorHost);
if (requireEmulator && (!emulatorReady || !authEmulatorHost)) {
  test('CI requires Auth, Firestore, and RTDB Emulator Suite hosts', () => {
    assert.fail(
      'REQUIRE_FIREBASE_EMULATOR=true, but FIREBASE_AUTH_EMULATOR_HOST / FIRESTORE_EMULATOR_HOST / FIREBASE_DATABASE_EMULATOR_HOST are not all set.'
    );
  });
}

async function createRulesTestEnv(): Promise<RulesTestEnvironment> {
  const [fsHost, fsPortRaw] = firestoreEmulatorHost!.split(':');
  const [dbHost, dbPortRaw] = rtdbEmulatorHost!.split(':');
  return initializeTestEnvironment({
    projectId: RULES_TEST_PROJECT_ID,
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
}

test(
  'Live RTDB Emulator security rules matrix (reads, writes, validation, concurrency & lifecycle)',
  {
    skip: !emulatorReady
      ? 'Firebase Emulator Suite not running in this environment (runs mandatorily in CI with REQUIRE_FIREBASE_EMULATOR=true).'
      : false,
  },
  async () => {
    const testEnv = await createRulesTestEnv();
    try {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.database();
        await set(ref(db, 'livePools/tenant_a/pool_1'), { waitingCount: 3, updatedAt: 100 });
        await set(ref(db, 'livePools/tenant_b/pool_1'), { waitingCount: 5, updatedAt: 100 });
        await set(ref(db, 'liveSeats/tenant_a/bldg_1'), { availableCount: 12, updatedAt: 100 });
        await set(ref(db, 'userSignals/tenant_a/uid_stu_a'), { refreshAt: 100 });
      });

      const unauth = testEnv.unauthenticatedContext();
      const studentA = testEnv.authenticatedContext('uid_stu_a', {
        tenantId: 'tenant_a',
        accountCategory: 'ORDINARY_USER',
        canonicalRole: 'STUDENT',
        studentId: 'stu_1',
      });
      const studentB = testEnv.authenticatedContext('uid_stu_b', {
        tenantId: 'tenant_b',
        accountCategory: 'ORDINARY_USER',
        canonicalRole: 'STUDENT',
        studentId: 'stu_2',
      });
      const officeA = testEnv.authenticatedContext('uid_off_a', {
        tenantId: 'tenant_a',
        accountCategory: 'OFFICE_PERSONNEL',
        canonicalRole: 'HOSTEL_OFFICE',
      });
      const wardenA = testEnv.authenticatedContext('uid_wrd_a', {
        tenantId: 'tenant_a',
        accountCategory: 'OFFICE_PERSONNEL',
        canonicalRole: 'WARDEN',
      });
      const bogusRoleStaffA = testEnv.authenticatedContext('uid_bad_role', {
        tenantId: 'tenant_a',
        accountCategory: 'OFFICE_PERSONNEL',
        canonicalRole: 'UNAPPROVED_ROLE',
      });
      const missingTenantUser = testEnv.authenticatedContext('uid_no_tenant', {
        accountCategory: 'ORDINARY_USER',
        canonicalRole: 'STUDENT',
      });

      // --- Read Tests ---
      await assertFails(get(ref(unauth.database(), 'livePools/tenant_a/pool_1')));
      await assertFails(get(ref(unauth.database(), 'liveSeats/tenant_a/bldg_1')));
      await assertFails(get(ref(unauth.database(), 'userSignals/tenant_a/uid_stu_a')));

      await assertSucceeds(get(ref(studentA.database(), 'livePools/tenant_a/pool_1')));
      await assertSucceeds(get(ref(studentA.database(), 'liveSeats/tenant_a/bldg_1')));
      await assertSucceeds(get(ref(studentA.database(), 'userSignals/tenant_a/uid_stu_a')));

      // Missing tenant claim, wrong tenant, cross-user userSignals & unmapped root path denied
      await assertFails(get(ref(missingTenantUser.database(), 'livePools/tenant_a/pool_1')));
      await assertFails(get(ref(missingTenantUser.database(), 'liveSeats/tenant_a/bldg_1')));
      await assertFails(get(ref(missingTenantUser.database(), 'userSignals/tenant_a/uid_no_tenant')));
      await assertFails(get(ref(studentA.database(), 'userSignals/tenant_a/uid_other')));
      await assertFails(get(ref(studentA.database(), 'unmappedRoot/tenant_a/item_1')));

      // Cross-tenant & unauthorized role reads denied
      await assertFails(get(ref(studentB.database(), 'livePools/tenant_a/pool_1')));
      await assertFails(get(ref(studentB.database(), 'liveSeats/tenant_a/bldg_1')));
      await assertFails(get(ref(officeA.database(), 'livePools/tenant_b/pool_1')));
      await assertFails(get(ref(studentA.database(), 'presence/tenant_a/floor_1/uid_off_a')));
      await assertFails(get(ref(officeA.database(), 'userSignals/tenant_a/uid_stu_a')));
      await assertFails(get(ref(bogusRoleStaffA.database(), 'presence/tenant_a/floor_1/uid_off_a')));

      // Parent-level reads cannot bypass scoped authorization
      await assertFails(get(ref(studentA.database(), 'livePools/tenant_a')));
      await assertFails(get(ref(studentA.database(), 'liveSeats/tenant_a')));
      await assertFails(get(ref(officeA.database(), 'presence/tenant_a')));
      await assertFails(get(ref(officeA.database(), 'presence/tenant_a/floor_1')));
      await assertFails(get(ref(studentA.database(), 'userSignals/tenant_a')));

      // --- Write Tests ---
      await assertFails(set(ref(studentA.database(), 'livePools/tenant_a/pool_1'), { waitingCount: 99 }));
      await assertFails(set(ref(officeA.database(), 'livePools/tenant_a/pool_1'), { waitingCount: 99 }));
      await assertFails(set(ref(officeA.database(), 'liveSeats/tenant_a/bldg_1'), { availableCount: 99 }));
      await assertFails(set(ref(studentA.database(), 'userSignals/tenant_a/uid_stu_a'), { refreshAt: 999 }));

      // Student & invalid-role staff denied presence writes; UID impersonation & cross-tenant denied
      await assertFails(
        set(ref(studentA.database(), 'presence/tenant_a/floor_1/uid_stu_a'), {
          displayName: 'Student A',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        set(ref(bogusRoleStaffA.database(), 'presence/tenant_a/floor_1/uid_bad_role'), {
          displayName: 'Bad Role',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        set(ref(officeA.database(), 'presence/tenant_a/floor_1/uid_wrd_a'), {
          displayName: 'Impersonate Warden',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        set(ref(officeA.database(), 'presence/tenant_b/floor_1/uid_off_a'), {
          displayName: 'Cross Tenant',
          updatedAt: serverTimestamp(),
        })
      );

      // Valid own presence write succeeds
      const officePresenceRef = ref(officeA.database(), 'presence/tenant_a/floor_1/uid_off_a');
      await assertSucceeds(
        set(officePresenceRef, {
          displayName: 'Office Coordinator',
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(get(ref(wardenA.database(), 'presence/tenant_a/floor_1/uid_off_a')));

      // Payload validation failures
      await assertFails(
        set(officePresenceRef, { displayName: 'Missing Timestamp' })
      );
      await assertFails(
        set(officePresenceRef, { updatedAt: serverTimestamp() })
      );
      await assertFails(
        set(officePresenceRef, { displayName: '   ', updatedAt: serverTimestamp() })
      );
      await assertFails(
        set(officePresenceRef, { displayName: 'A'.repeat(121), updatedAt: serverTimestamp() })
      );
      await assertFails(
        set(officePresenceRef, { displayName: 12345, updatedAt: serverTimestamp() })
      );
      await assertFails(
        set(officePresenceRef, { displayName: 'Bad TS Type', updatedAt: 'now' })
      );
      await assertFails(
        set(officePresenceRef, { displayName: 'Forged TS', updatedAt: Date.now() - 60_000 })
      );
      await assertFails(
        set(officePresenceRef, {
          displayName: 'Extra Field',
          updatedAt: serverTimestamp(),
          injectedRole: 'SUPER_ADMIN',
        })
      );

      // --- Concurrency & Disconnect/Cleanup Lifecycle ---
      const wardenPresenceRef = ref(wardenA.database(), 'presence/tenant_a/floor_1/uid_wrd_a');
      await assertSucceeds(
        Promise.all([
          set(officePresenceRef, { displayName: 'Office Updated', updatedAt: serverTimestamp() }),
          set(wardenPresenceRef, { displayName: 'Warden Active', updatedAt: serverTimestamp() }),
        ])
      );
      // Repeated write + owner remove (matches onDisconnect().remove())
      await assertSucceeds(
        set(officePresenceRef, { displayName: 'Office Reconnected', updatedAt: serverTimestamp() })
      );
      await assertFails(remove(ref(wardenA.database(), 'presence/tenant_a/floor_1/uid_off_a')));
      await assertSucceeds(remove(officePresenceRef));
    } finally {
      await testEnv.cleanup();
    }
  }
);

test(
  'Live Firestore Emulator security rules matrix (independent from RTDB)',
  {
    skip: !emulatorReady
      ? 'Firebase Emulator Suite not running in this environment (runs mandatorily in CI with REQUIRE_FIREBASE_EMULATOR=true).'
      : false,
  },
  async () => {
    const testEnv = await createRulesTestEnv();
    try {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'tenants/tenant_a'), { tenantId: 'tenant_a', institutionName: 'Alpha' });
        await setDoc(doc(db, 'tenants/tenant_a/seats/seat_1'), { tenantId: 'tenant_a', status: 'AVAILABLE' });
        await setDoc(doc(db, 'tenants/tenant_b/seats/seat_2'), { tenantId: 'tenant_b', status: 'AVAILABLE' });
        await setDoc(doc(db, 'tenants/tenant_a/students/stu_1'), {
          id: 'stu_1',
          tenantId: 'tenant_a',
          isEligibleForAllocation: true,
          assignedPriorityRank: 10,
          quotaCategory: 'STANDARD',
          allocatedSeatId: null,
          documentsVerified: true,
          applicationStatus: 'VERIFIED',
          wishlistRoomNumbers: [],
        });
        await setDoc(doc(db, 'tenants/tenant_a/notifications/n_1'), {
          tenantId: 'tenant_a',
          recipientStudentId: 'stu_1',
          read: false,
        });
        await setDoc(doc(db, 'tenants/tenant_a/auditEvents/ev_1'), { tenantId: 'tenant_a', eventHash: 'abc' });
      });

      const unauth = testEnv.unauthenticatedContext();
      const studentA = testEnv.authenticatedContext('uid_stu_a', {
        tenantId: 'tenant_a',
        accountCategory: 'ORDINARY_USER',
        canonicalRole: 'STUDENT',
        studentId: 'stu_1',
      });
      const studentB = testEnv.authenticatedContext('uid_stu_b', {
        tenantId: 'tenant_b',
        accountCategory: 'ORDINARY_USER',
        canonicalRole: 'STUDENT',
        studentId: 'stu_2',
      });
      const officeA = testEnv.authenticatedContext('uid_off_a', {
        tenantId: 'tenant_a',
        accountCategory: 'OFFICE_PERSONNEL',
        canonicalRole: 'HOSTEL_OFFICE',
      });

      // Unauthenticated & cross-tenant denied
      await assertFails(getDoc(doc(unauth.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertSucceeds(getDoc(doc(studentA.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertFails(getDoc(doc(studentB.firestore(), 'tenants/tenant_a/seats/seat_1')));
      await assertFails(getDoc(doc(officeA.firestore(), 'tenants/tenant_b/seats/seat_2')));

      // Privileged writes blocked even for office staff
      await assertFails(updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/seats/seat_1'), { status: 'OCCUPIED' }));
      await assertFails(updateDoc(doc(officeA.firestore(), 'tenants/tenant_a/seats/seat_1'), { status: 'OCCUPIED' }));
      await assertFails(setDoc(doc(officeA.firestore(), 'tenants/tenant_a/waitingRoom/w1'), { tenantId: 'tenant_a' }));
      await assertFails(deleteDoc(doc(officeA.firestore(), 'tenants/tenant_a/auditEvents/ev_1')));
      await assertFails(setDoc(doc(officeA.firestore(), 'platform/settings'), { hacked: true }));

      // Student preference update allowed; privilege escalation blocked
      await assertSucceeds(
        updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/students/stu_1'), {
          wishlistRoomNumbers: ['A-101'],
        })
      );
      await assertFails(
        updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/students/stu_1'), {
          assignedPriorityRank: 1,
        })
      );

      // Notification read-only toggle allowed; extra field denied
      await assertSucceeds(
        updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/notifications/n_1'), { read: true })
      );
      await assertFails(
        updateDoc(doc(studentA.firestore(), 'tenants/tenant_a/notifications/n_1'), {
          read: false,
          title: 'Forged',
        })
      );

      // Complaint creation rules
      await assertSucceeds(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_ok'), {
          id: 'c_ok',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'OPEN',
          category: 'MAINTENANCE',
          title: 'Fan issue',
          description: 'Ceiling fan wobble',
          createdAt: '2026-12-26T00:00:00.000Z',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_bad_status'), {
          id: 'c_bad_status',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'RESOLVED',
          category: 'MAINTENANCE',
          title: 'Escalated',
          description: 'Should be rejected',
          createdAt: '2026-12-26T00:00:00.000Z',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_bad_category'), {
          id: 'c_bad_category',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'OPEN',
          category: 'X'.repeat(80),
          title: 'Too long category',
          description: 'Should fail category length bound',
          createdAt: '2026-12-26T00:00:00.000Z',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_extra_field'), {
          id: 'c_extra_field',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'OPEN',
          title: 'Extra field',
          description: 'Should reject injected privilege field',
          createdAt: '2026-12-26T00:00:00.000Z',
          assignedByAdmin: true,
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_spoof_student'), {
          id: 'c_spoof_student',
          tenantId: 'tenant_a',
          studentId: 'stu_other',
          status: 'OPEN',
          title: 'Spoofed studentId',
          description: 'Cannot file complaint on behalf of another student',
          createdAt: '2026-12-26T00:00:00.000Z',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_missing_created'), {
          id: 'c_missing_created',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'OPEN',
          title: 'Missing timestamp',
          description: 'createdAt is required by firestore.rules',
        })
      );
      await assertFails(
        setDoc(doc(studentA.firestore(), 'tenants/tenant_a/complaints/c_short_title'), {
          id: 'c_short_title',
          tenantId: 'tenant_a',
          studentId: 'stu_1',
          status: 'OPEN',
          title: 'Hi',
          description: 'Title shorter than minimum bound of 3 chars',
          createdAt: '2026-12-26T00:00:00.000Z',
        })
      );
    } finally {
      await testEnv.cleanup();
    }
  }
);
