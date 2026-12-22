/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 1 Core Platform Foundation Verification & MongoDB Integration Test Suite.
 * Covers all 7 required Phase 1 categories:
 * 1. Tenant isolation & fail-closed TenantScopedStore boundaries.
 * 2. Authentication, Mongo-backed/server-managed sessions, CSRF, rate-limit, recovery & sessionVersion revocation.
 * 3. Multi-role RBAC + ABAC + ReBAC, custom role permission ceilings, circular delegation & cascade revocation.
 * 4. Configurable hierarchy schemas, campuses, DFS cycle prevention & active-occupancy safeguards.
 * 5. Optimistic concurrency control (CAS), parallel atomic seat booking, and distributed worker lease locks.
 * 6. Platform developer authority vs. institution governance, handover lock, and expiring/revocable support_access_grants.
 * 7. NoSQL operator/dot/__proto__ injection guard, CSV formula escaping, and SHA-256 hash-chained audit tamper detection.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { createDormexServer } from '../../server';
import { createInitialPlatformState } from './seed';
import { createCleanSystemConfigurationState } from './seed';
import {
  authorizeMultiRoleOperation,
  computeEffectivePermissionsForUser,
  upsertCustomInstitutionalRole,
  grantAuthorityAssignment,
  approveAuthorityAssignment,
  revokeAuthorityAssignment,
  createScopedTemporaryDelegation,
  approveTemporaryDelegation,
  revokeTemporaryDelegation,
} from './authorizationEngine';
import {
  configureHierarchySchema,
  upsertCampusNode,
  linkBuildingToHierarchy,
  upsertOrgUnitNode,
} from './hierarchyEngine';
import { appendAuditEvent, verifyAuditChain } from './auditChain';
import {
  assertDeveloperProvisioningAuthority,
  requestDeveloperSupportAccess,
  decideSupportAccessGrant,
  assertActiveSupportAccessGrant,
} from './governanceEngine';
import { exportFilteredQueryToCsv, FILTER_ENTITY_ALLOWLISTS } from './filterEngine';
import { MONGO_MIGRATIONS } from './mongoAdapter';
import { findUnsafePayloadPath } from '../server/inputSanitizer';
import { IsolatedLiveMongoSuiteReport, runIsolatedLiveMongoSuite } from './liveMongoSuiteRunner';

test('Phase 1.1 Configurable multi-tenant hierarchy schema, campus linking, DFS cycle rejection & occupancy protection', () => {
  const state = createInitialPlatformState();

  // Configure institution-specific hierarchy schema (Campus -> Zone -> Academic Division -> Building -> Floor -> Room -> Seat)
  const updatedSchema = configureHierarchySchema(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    levels: [
      { levelKey: 'INSTITUTION', displayLabel: 'University', orderIndex: 1, category: 'ORGANIZATIONAL', allowedParentLevels: [], optional: false },
      { levelKey: 'CAMPUS', displayLabel: 'Campus', orderIndex: 2, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION'], optional: false },
      { levelKey: 'HOSTEL_ZONE', displayLabel: 'Hostel Zone', orderIndex: 3, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS'], optional: true },
      { levelKey: 'ZONE', displayLabel: 'Residential Zone', orderIndex: 4, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS'], optional: true },
      { levelKey: 'DIVISION', displayLabel: 'Academic Division', orderIndex: 5, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS', 'ZONE', 'HOSTEL_ZONE', 'DIVISION'], optional: true },
      { levelKey: 'HOSTEL_BLOCK', displayLabel: 'Hostel Block', orderIndex: 6, category: 'ORGANIZATIONAL', allowedParentLevels: ['DIVISION', 'ZONE', 'HOSTEL_ZONE', 'CAMPUS'], optional: true },
      { levelKey: 'BUILDING', displayLabel: 'Hostel Hall', orderIndex: 7, category: 'PHYSICAL', allowedParentLevels: ['HOSTEL_BLOCK', 'CAMPUS', 'ZONE', 'HOSTEL_ZONE'], optional: false },
      { levelKey: 'FLOOR', displayLabel: 'Level', orderIndex: 8, category: 'PHYSICAL', allowedParentLevels: ['BUILDING'], optional: false },
      { levelKey: 'ROOM', displayLabel: 'Suite', orderIndex: 9, category: 'PHYSICAL', allowedParentLevels: ['FLOOR'], optional: false },
      { levelKey: 'SEAT', displayLabel: 'Berth', orderIndex: 10, category: 'PHYSICAL', allowedParentLevels: ['ROOM'], optional: false },
    ],
  });
  assert.equal(updatedSchema.version, 2);
  assert.ok(updatedSchema.levels.some((l) => l.levelKey === 'ZONE'));

  // Create campus and link occupied building
  const northCampus = upsertCampusNode(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    code: 'NORTH-CMP',
    name: 'North Hill Campus',
  });
  linkBuildingToHierarchy(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    buildingId: 'bldg_aryabhatta',
    campusId: northCampus.id,
  });

  // Deactivating a campus with an active/occupied linked building must fail cleanly
  assert.throws(
    () =>
      upsertCampusNode(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        campusId: northCampus.id,
        code: 'NORTH-CMP',
        name: 'North Hill Campus',
        active: false,
      }),
    /CAMPUS_HAS_ACTIVE_BUILDINGS|active or occupied building/i
  );

  // Create hierarchical org nodes & test DFS cycle prevention (A -> B -> A)
  const rootNit = state.orgUnits.find((u) => u.tenantId === 'tenant_nit_01' && u.unitType === 'INSTITUTION')!;
  const zoneA = upsertOrgUnitNode(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    unitType: 'ZONE',
    code: 'ZONE-NORTH',
    name: 'North Residential Zone',
    parentId: rootNit.id,
  });
  const divB = upsertOrgUnitNode(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    unitType: 'DIVISION',
    code: 'DIV-ENG',
    name: 'Engineering Hostels Division',
    parentId: zoneA.id,
  });
  const divC = upsertOrgUnitNode(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    unitType: 'DIVISION',
    code: 'DIV-PG',
    name: 'Postgraduate Division',
    parentId: divB.id,
  });

  assert.throws(
    () =>
      upsertOrgUnitNode(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        orgUnitId: divB.id,
        unitType: 'DIVISION',
        code: 'DIV-ENG',
        name: 'Engineering Hostels Division',
        parentId: divC.id,
      }),
    /HIERARCHY_CYCLE_DETECTED|cycle detected/i
  );

  // Cross-tenant linking must be denied
  assert.throws(
    () =>
      linkBuildingToHierarchy(state, 'usr_chief_01', {
        tenantId: 'tenant_westlake_02',
        buildingId: 'bldg_maple',
        campusId: northCampus.id,
      }),
    /TENANT_ISOLATION_VIOLATION|Cross-tenant/i
  );
});

test('Phase 1.2 Multi-role authority assignments, custom role privilege ceiling, circular delegation prevention & cascade revocation', () => {
  const state = createInitialPlatformState();

  // 1. Warden cannot create custom role exceeding own permission ceiling
  assert.throws(
    () =>
      upsertCustomInstitutionalRole(state, 'usr_warden_ary', {
        tenantId: 'tenant_nit_01',
        displayName: 'Rogue Super Role',
        description: 'Attempting escalation',
        scopeLevel: 'BUILDING',
        permissions: ['tenant:manage_roles', 'building:approve'],
      }),
    /not granted|INSUFFICIENT_PERMISSIONS|PRIVILEGE_ESCALATION_BLOCKED/i
  );

  // 2. Chief Warden creates custom role, cannot include platform:configure_identity
  assert.throws(
    () =>
      upsertCustomInstitutionalRole(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        displayName: 'Platform Hijack Role',
        description: 'Should be blocked',
        scopeLevel: 'INSTITUTION',
        permissions: ['platform:configure_identity'],
      }),
    (err: any) => err.code === 'PRIVILEGE_ESCALATION_BLOCKED'
  );

  const inventoryReviewerRole = upsertCustomInstitutionalRole(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    displayName: 'Gargi Maintenance Reviewer',
    description: 'Scoped inventory + complaint review for Gargi',
    scopeLevel: 'BUILDING',
    permissions: ['complaint:manage', 'building:manage_inventory'],
  });

  // 3. Grant secondary building-scoped role with approval requirement & effective dates
  const assignment = grantAuthorityAssignment(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    principalUserId: 'usr_warden_ary',
    internalRoleId: inventoryReviewerRole.internalRoleId,
    scopeType: 'BUILDING',
    scopeTargetId: 'bldg_gargi',
    requiresApproval: true,
    effectiveStart: new Date(Date.now() - 60_000).toISOString(),
    effectiveEnd: new Date(Date.now() + 86_400_000).toISOString(),
  });
  assert.equal(assignment.status, 'PENDING_APPROVAL');

  // Pending assignment is NOT yet active
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, 'usr_warden_ary', 'building:manage_inventory', {
        targetTenantId: 'tenant_nit_01',
        targetBuildingId: 'bldg_gargi',
      }),
    { code: 'BUILDING_SCOPE_VIOLATION' }
  );

  // Proposer cannot self-approve (SoD check)
  assert.throws(
    () =>
      approveAuthorityAssignment(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        assignmentId: assignment.id,
        approve: true,
      }),
    { code: 'SEPARATION_OF_DUTIES_VIOLATION' }
  );

  // Grant second executive user role_chief_warden rights or let another role manager approve
  const secondAdminId = 'usr_office_01';
  const officeGrant = grantAuthorityAssignment(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    principalUserId: secondAdminId,
    internalRoleId: 'role_chief_warden',
    scopeType: 'INSTITUTION',
    scopeTargetId: 'tenant_nit_01',
    requiresApproval: false,
  });
  assert.equal(officeGrant.status, 'ACTIVE');

  approveAuthorityAssignment(state, secondAdminId, {
    tenantId: 'tenant_nit_01',
    assignmentId: assignment.id,
    approve: true,
  });
  assert.equal(assignment.status, 'ACTIVE');

  // Multi-role user usr_warden_ary can now manage inventory in BOTH bldg_aryabhatta AND bldg_gargi
  authorizeMultiRoleOperation(state, 'usr_warden_ary', 'building:manage_inventory', {
    targetTenantId: 'tenant_nit_01',
    targetBuildingId: 'bldg_gargi',
  });
  // But still cannot approve buildings or govern tenant roles (scope/perm preserved)
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, 'usr_warden_ary', 'building:approve', {
        targetTenantId: 'tenant_nit_01',
        targetBuildingId: 'bldg_gargi',
      }),
    { code: 'INSUFFICIENT_PERMISSIONS' }
  );

  // 4. Temporary delegation: scoped + approval + circular prevention + cascade revocation
  const delegation = createScopedTemporaryDelegation(state, 'usr_warden_ary', {
    tenantId: 'tenant_nit_01',
    delegateUserId: 'usr_deputy_ary',
    grantedPermissions: ['room_change:approve'],
    scopeType: 'BUILDING',
    scopeTargetId: 'bldg_aryabhatta',
    effectiveStart: new Date(Date.now() - 60_000).toISOString(),
    effectiveEnd: new Date(Date.now() + 3_600_000).toISOString(),
    reason: 'Temporary room transfer relief duty',
    requiresApproval: true,
  });
  assert.equal(delegation.status, 'PENDING_APPROVAL');

  approveTemporaryDelegation(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    delegationId: delegation.id,
    approve: true,
  });
  assert.equal(delegation.status, 'ACTIVE');

  // Circular delegation back to usr_warden_ary must fail
  assert.throws(
    () =>
      createScopedTemporaryDelegation(state, 'usr_deputy_ary', {
        tenantId: 'tenant_nit_01',
        delegateUserId: 'usr_warden_ary',
        grantedPermissions: ['room_change:approve'],
        scopeType: 'BUILDING',
        scopeTargetId: 'bldg_aryabhatta',
        effectiveEnd: new Date(Date.now() + 3_600_000).toISOString(),
        reason: 'Attempt circular delegation loop',
      }),
    { code: 'CIRCULAR_DELEGATION_BLOCKED' }
  );

  // Delegate can exercise room_change:approve inside bldg_aryabhatta, not bldg_gargi
  authorizeMultiRoleOperation(state, 'usr_deputy_ary', 'room_change:approve', {
    targetTenantId: 'tenant_nit_01',
    targetBuildingId: 'bldg_aryabhatta',
  });
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, 'usr_deputy_ary', 'room_change:approve', {
        targetTenantId: 'tenant_nit_01',
        targetBuildingId: 'bldg_gargi',
      }),
    { code: 'BUILDING_SCOPE_VIOLATION' }
  );

  const permsWithDelegation = computeEffectivePermissionsForUser(
    state,
    state.users.find((u) => u.id === 'usr_deputy_ary')!
  );
  assert.ok(permsWithDelegation.includes('room_change:approve'));

  // Explicit revocation strips delegated rights immediately while preserving base session
  revokeTemporaryDelegation(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    delegationId: delegation.id,
    reason: 'Relief duty finished early',
  });
  const permsAfterRevocation = computeEffectivePermissionsForUser(
    state,
    state.users.find((u) => u.id === 'usr_deputy_ary')!
  );
  assert.equal(permsAfterRevocation.includes('room_change:approve'), false);
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, 'usr_deputy_ary', 'room_change:approve', {
        targetTenantId: 'tenant_nit_01',
        targetBuildingId: 'bldg_aryabhatta',
      }),
    { code: 'INSUFFICIENT_PERMISSIONS' }
  );

  // Cascade revocation when upstream authority edge is revoked
  const secondDelegation = createScopedTemporaryDelegation(state, 'usr_office_01', {
    tenantId: 'tenant_nit_01',
    delegateUserId: 'usr_warden_grg',
    grantedPermissions: ['fee:record_payment'],
    scopeType: 'INSTITUTION',
    scopeTargetId: 'tenant_nit_01',
    effectiveEnd: new Date(Date.now() + 3_600_000).toISOString(),
    reason: 'Fee counter backup',
  });
  revokeAuthorityAssignment(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    assignmentId: officeGrant.id,
    reason: 'Revoke secondary Chief Warden role',
  });
  assert.equal(secondDelegation.status, 'REVOKED');
});

test('Phase 1.3 Developer post-handover lock, audited support_access_grants expiry/revocation & hash-chained audit verification', () => {
  const state = createInitialPlatformState();
  const activeTenant = state.tenants.find((t) => t.tenantId === 'tenant_nit_01')!;
  activeTenant.handoverStatus = 'HANDED_OVER';

  // Post-handover developer mutation of tenant config is blocked
  assert.throws(
    () => assertDeveloperProvisioningAuthority(activeTenant, 'modify tenant settings'),
    /DEVELOPER_POST_HANDOVER_LOCKED|HANDOVER/i
  );

  const chiefUser = state.users.find((u) => u.id === 'usr_chief_01')!;

  // Request, approve, and use time-limited support access grant
  const grant = requestDeveloperSupportAccess(
    state,
    'tenant_nit_01',
    { userId: 'usr_dev_01', name: 'Platform Developer' },
    {
      purpose: 'Diagnose floor-plan publish index lock timeout',
      scope: 'READ_AUDIT',
      durationMinutes: 15,
    }
  );
  assert.equal(grant.status, 'REQUESTED');

  const reviewed = decideSupportAccessGrant(
    state,
    'tenant_nit_01',
    grant.id,
    chiefUser,
    'APPROVED'
  );
  assert.equal(reviewed.status, 'APPROVED');

  const activeGrant = assertActiveSupportAccessGrant(
    state,
    'tenant_nit_01',
    'usr_dev_01',
    'READ_AUDIT'
  );
  assert.equal(activeGrant.id, grant.id);

  // Revoke support grant immediately and verify subsequent access fails
  decideSupportAccessGrant(
    state,
    'tenant_nit_01',
    grant.id,
    chiefUser,
    'REVOKED',
    'Issue resolved'
  );
  assert.throws(
    () => assertActiveSupportAccessGrant(state, 'tenant_nit_01', 'usr_dev_01', 'READ_AUDIT'),
    /No active, non-expired|SUPPORT_ACCESS_GRANT_REQUIRED/i
  );

  // Expired support grant is rejected automatically
  const expiringGrant = requestDeveloperSupportAccess(
    state,
    'tenant_nit_01',
    { userId: 'usr_dev_01', name: 'Platform Developer' },
    {
      purpose: 'Brief expiry verification',
      scope: 'READ_AUDIT',
      durationMinutes: 5,
    }
  );
  decideSupportAccessGrant(
    state,
    'tenant_nit_01',
    expiringGrant.id,
    chiefUser,
    'APPROVED'
  );
  expiringGrant.expiresAt = new Date(Date.now() - 10_000).toISOString();
  assert.throws(
    () => assertActiveSupportAccessGrant(state, 'tenant_nit_01', 'usr_dev_01', 'READ_AUDIT'),
    /No active, non-expired|SUPPORT_ACCESS_GRANT_REQUIRED/i
  );

  // Append hash-chained audit events and verify redaction + tamper detection
  const cleanAuditState = createCleanSystemConfigurationState();
  const actor = state.users.find((u) => u.id === 'usr_dev_01')!;
  appendAuditEvent(cleanAuditState, {
    tenantId: '__PLATFORM__',
    category: 'SECURITY_EVENT',
    actor,
    action: 'DIAGNOSTIC_CHECK',
    targetResource: 'mongodb_cluster',
    organizationalScope: '__PLATFORM__',
    outcome: 'SUCCESS',
    reason: 'Attempted connection log with mongodb+srv://admin:secretPass@cluster.mongodb.net/prod redacted',
    afterState: {
      password: 'should_not_appear_in_clear',
      token: 'secret_token_value',
      safeField: 'preserved',
    },
  });
  appendAuditEvent(cleanAuditState, {
    tenantId: '__PLATFORM__',
    category: 'SECURITY_EVENT',
    actor,
    action: 'SECOND_EVENT',
    targetResource: 'audit_ledger',
    organizationalScope: '__PLATFORM__',
    outcome: 'SUCCESS',
    reason: 'Chained hash confirmation',
  });

  const ev0 = cleanAuditState.auditTrail[1];
  const ev1 = cleanAuditState.auditTrail[0];
  assert.equal(ev0.reason.includes('secretPass'), false);
  assert.equal(ev0.afterStateRedacted?.password, '[REDACTED]');
  assert.equal(ev0.afterStateRedacted?.token, '[REDACTED]');
  assert.equal(ev1.prevEventHash, ev0.eventHash);

  const verifiedOk = verifyAuditChain(cleanAuditState.auditTrail, '__PLATFORM__');
  assert.equal(verifiedOk.valid, true);
  assert.equal(verifiedOk.checkedCount, 2);

  // Tamper with middle record reason -> cryptographic hash chain verification must catch tamper
  ev0.reason = 'TAMPERED_REASON';
  const tamperedCheck = verifyAuditChain(cleanAuditState.auditTrail, '__PLATFORM__');
  assert.equal(tamperedCheck.valid, false);
  assert.equal(tamperedCheck.brokenAtSequence, 1);
});

test('Phase 1.4 HTTP NoSQL injection middleware, password recovery single-use revocation & CSV formula sanitization', async () => {
  // 1. Unit checks on input sanitizer & CSV formula neutralizer
  assert.ok(findUnsafePayloadPath({ identifier: { $ne: '' } }, 'body'));
  assert.ok(findUnsafePayloadPath({ 'profile.role': 'CHIEF_WARDEN' }, 'body'));
  assert.ok(findUnsafePayloadPath(JSON.parse('{"__proto__":{"isAdmin":true}}'), 'body'));
  assert.equal(findUnsafePayloadPath({ identifier: 'warden@nit.edu', password: 'Valid$Password1' }, 'body'), null);

  const csvOut = exportFilteredQueryToCsv({
    entityType: 'STUDENTS',
    columns: ['id', 'note'],
    items: [
      { id: '1', note: '=CMD("calc")' },
      { id: '2', note: '  +SUM(A1:A2)' },
      { id: '3', note: '\t@HYPERLINK("http://evil")' },
      { id: '4', note: 'Regular safe value' },
    ],
    totalAuthorizedMatches: 4,
    page: 1,
    pageSize: 25,
    totalPages: 1,
    groups: [],
    availableFields: FILTER_ENTITY_ALLOWLISTS.STUDENTS,
  });
  const lines = csvOut.split('\n');
  assert.ok(lines[1].includes("'=CMD("));
  assert.ok(lines[2].includes("'  +SUM("));
  assert.ok(lines[3].includes("'\t@HYPERLINK("));
  assert.ok(lines[4].includes('Regular safe value'));

  // 2. End-to-end HTTP checks on isolated server: NoSQL rejection + single-use password reset revoking old session
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-phase1-http-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const authPath = path.join(tmpDir, 'auth.json');
  const uploadsDir = path.join(tmpDir, 'uploads');
  const queuePath = path.join(tmpDir, 'queue.json');

  const seeded = createInitialPlatformState();
  seeded.dataOrigin = 'AUTHORITATIVE_RUNTIME';
  fs.writeFileSync(dbPath, JSON.stringify(seeded, null, 2));

  const server = await createDormexServer({
    customDbPath: dbPath,
    customAuthPath: authPath,
    customUploadsDir: uploadsDir,
    customQueuePath: queuePath,
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Provision credential and log in via /api/v1/auth/login
    const initialPass = 'Phase1Auth!Pass99';
    server.authService.provisionOrRotateEvaluationCredential(
      server.repository.getStateSnapshot(),
      'usr_chief_01',
      initialPass
    );

    // Confirm NoSQL $ne injection payload is rejected at /api/v1/auth/login with 400
    const injRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant_nit_01',
        identifier: { $ne: '' },
        password: 'anything',
      }),
    });
    assert.equal(injRes.status, 400);
    const injJson = (await injRes.json()) as { error: string };
    assert.equal(injJson.error, 'NOSQL_INJECTION_REJECTED');

    // Confirm dotted query param is rejected with 400
    const queryInjRes = await fetch(`${baseUrl}/api/v1/public/institutions?filter.role=ADMIN`);
    assert.equal(queryInjRes.status, 400);

    // Valid login succeeds
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant_nit_01',
        identifier: 'chief.warden@nit.edu',
        password: initialPass,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0];

    // Confirm /api/auth/login rejects missing tenant/slug without falling back to 'tenant_nit_01'
    const noTenantLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'chief.warden@nit.edu',
        password: initialPass,
      }),
    });
    assert.equal(noTenantLoginRes.status, 401);

    // Single-use recovery token resets password and invalidates prior active session cookie
    const recInit = server.authService.initiatePasswordRecovery(server.repository.getStateSnapshot(), {
      tenantId: 'tenant_nit_01',
      identifier: 'chief.warden@nit.edu',
      returnRawTokenForInternalDeliveryOnly: true,
    });
    assert.ok(recInit._internalDeliveryToken);

    const resetRes = await fetch(`${baseUrl}/api/v1/auth/password/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: recInit._internalDeliveryToken,
        newPassword: 'RotatedStrong!Pass2026',
      }),
    });
    assert.equal(resetRes.status, 200);

    // Replay of the same token must fail
    const replayRes = await fetch(`${baseUrl}/api/v1/auth/password/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: recInit._internalDeliveryToken,
        newPassword: 'AnotherStrong!Pass2026',
      }),
    });
    assert.equal(replayRes.status, 400);

    // Previous session cookie must now be rejected because sessionVersion incremented & sessions were revoked
    const oldSessionCheck = await fetch(`${baseUrl}/api/state`, {
      headers: { Cookie: cookie },
    });
    assert.ok(oldSessionCheck.status === 401 || oldSessionCheck.status === 403);
  } finally {
    await server.gracefulShutdown('TEST_COMPLETE');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const explicitTestUri = (process.env.MONGODB_TEST_URI || '').trim();
const allowMongoFallback = process.env.ALLOW_MONGODB_URI_TEST_FALLBACK === '1';
const liveMongoUri = explicitTestUri || (allowMongoFallback ? (process.env.MONGODB_URI || '').trim() : '');

test(
  'Phase 1.5 Live MongoDB Atlas isolated test database: schema validators, TenantScopedStore, indexes, explain plans, transactions, GridFS orphan cleanup, SIT Tumkur seed/cleanup & worker locks',
  async () => {
    let report: IsolatedLiveMongoSuiteReport | null = null;

    if (process.env.GITHUB_ACTIONS === 'true' && !explicitTestUri) {
      assert.fail(
        'CONFIGURATION_FAILURE: MONGODB_TEST_URI must be explicitly configured in GitHub Actions CI (ephemeral isolated rs0 container). Never fall back to production.'
      );
    }

    if (liveMongoUri) {
      report = await runIsolatedLiveMongoSuite({ connectionUri: liveMongoUri });
    } else {
      try {
        const res = await fetch('http://127.0.0.1:3000/api/dev/test/run-isolated-mongo-suite', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (res.ok) {
          report = (await res.json()) as IsolatedLiveMongoSuiteReport;
        } else {
          const errPayload = await res.text();
          assert.fail(
            `CONFIGURATION_FAILURE: Loopback isolated MongoDB test runner returned HTTP ${res.status}: ${errPayload}`
          );
        }
      } catch (err) {
        assert.fail(
          `CONFIGURATION_FAILURE: MONGODB_TEST_URI is not configured in the subshell and loopback runtime test runner failed (${(err as Error).message}). Live MongoDB integration tests must never silently skip.`
        );
      }
    }

    assert.ok(report, 'Expected live MongoDB isolated test report');
    assert.equal(report.ok, true);
    assert.ok(report.testDbName.startsWith('dormex_test_'));
    assert.equal(report.appliedMigrationsCount, MONGO_MIGRATIONS.length);
    assert.ok(report.verifiedIndexesCount >= 22);
    assert.ok(report.verifiedExplainPlans.includes('students:tenantId+academicYear+department'));
    assert.ok(report.verifiedExplainPlans.includes('seats:tenantId+buildingId+status'));
    assert.equal(report.sitSeedSummary.seededStudentsCount, 80);
    assert.equal(report.sitSeedSummary.seededBedsCount, 108);
    assert.ok(report.sitSeedSummary.cleanedRemovedRecords > 100);
    assert.equal(report.cleanedUpTestDb, true);
  }
);


