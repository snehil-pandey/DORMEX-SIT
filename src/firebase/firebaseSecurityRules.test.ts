/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Firebase Security Rules, RTDB Hardening & Spark Boundary Verification Suite.
 *
 * Static / Offline Policy & Lifecycle Verification (always runs locally & in CI):
 * - Validates `firebase.json` (no emulator suite config), `firestore.rules`,
 *   `firestore.indexes.json`, `database.rules.json`, `firebase-blueprint.json`,
 *   and `.github/workflows/ci.yml`.
 * - Asserts deny-by-default rules, zero broad parent grants, custom-claim RBAC
 *   (`accountCategory` + `canonicalRole`), UID binding, non-whitespace `displayName`,
 *   numeric server timestamp (`now`), strict `$other: false`, and Spark trust boundaries.
 * - Verifies `createRealtimeEventDeduper` duplicate suppression, stale event dropping,
 *   monotonic versioning, and bounded memory.
 *
 * NOTE: Live Security Rules matrix enforcement (role-based read/write denials across
 * Auth custom claims) requires explicit manual verification against an isolated test
 * Firebase project with deployed rules — static checks alone do not prove live rules
 * behavior.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FIREBASE_SPARK_CAPABILITY_MATRIX } from '../lib/firebaseSparkGuards';
import { assertSafeRtdbSegment, createRealtimeEventDeduper } from '../lib/firebaseRealtime';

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
  assert.equal(firebaseJson.emulators, undefined, 'firebase.json must not configure removed Firebase Emulator Suite');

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

test('CI workflow stays Firebase-secret-independent and free of emulator jobs', () => {
  assert.ok(fs.existsSync(ciWorkflowPath), '.github/workflows/ci.yml must exist');
  const ciYaml = fs.readFileSync(ciWorkflowPath, 'utf8');
  assert.equal(
    ciYaml.includes('firebase-emulator-and-rules'),
    false,
    'CI workflow must not reference removed Firebase Emulator Suite jobs'
  );
  assert.equal(
    ciYaml.includes('FIREBASE_SERVICE_ACCOUNT'),
    false,
    'Ordinary CI validation must not require Firebase service-account secrets'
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
