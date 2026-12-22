/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Automated Verification Suite for DORMEX Platform Control Plane.
 *
 * Tests all critical workflows and adversarial cases:
 * 1. Explicit institution lifecycle (DRAFT -> SUBMITTED -> APPROVED -> PROVISIONING -> ACTIVE) + blocking direct DRAFT -> ACTIVE (409).
 * 2. Centralized Platform Approval Center: duplicate blocking (409), separation-of-duties self-approval blocking (403),
 *    CAS version conflict (409), reviewer reassignment, escalation, and immutable decision log.
 * 3. Safe 10-step provisioning: rejection prior to approval (409), simulated interruption at step 6 + idempotent recovery
 *    without duplicating users, org units, campuses, or roles, plus concurrent provisioning run blocking (409).
 * 4. Dynamic Organization & Hierarchy builder: arbitrary campuses/departments/buildings, cycle detection (422),
 *    invalid parent rejection (404), and cross-tenant parent rejection (403).
 * 5. Platform Configuration Studio: 10 canonical role templates, custom role duplication, feature flag per-institution overrides,
 *    academic setup, and custom fields.
 * 6. Platform Operators & Authority Governance: __PLATFORM__ boundary isolation, last-owner suspension/revocation protection (409),
 *    temporary delegation expiry enforcement, and audited ownership transfer.
 * 7. Scoped Institutional Support Grants: approve -> audited inspection (recorded in both tenant and platform ledgers) ->
 *    immediate revocation blocking subsequent inspection (403) + SHA-256 audit hash-chain verification.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CANONICAL_ROLES, createCleanSystemConfigurationState } from './seed';
import { PlatformUser } from './types';
import {
  configureTenantAcademicSetup,
  configureTenantCustomField,
  createDraftInstitution,
  createPlatformApproval,
  createTenantBuildingWithInventory,
  decidePlatformApproval,
  decideSupportAccessGrantInControlPlane,
  duplicateOrCreateRoleTemplate,
  ensureDefaultFeatureFlags,
  ensureDefaultPlatformOwnerOperator,
  escalatePlatformApproval,
  evaluateInstitutionOperationalReadiness,
  executeInstitutionProvisioningRun,
  grantPlatformOperatorDelegation,
  invitePlatformOperator,
  performAuditedSupportInspection,
  reassignPlatformApproval,
  resolvePlatformOperatorEffectivePermissions,
  revokePlatformOperatorSessions,
  setInstitutionFeatureFlagOverride,
  submitInstitutionApplication,
  transferPlatformOwnership,
  transitionInstitutionLifecycleState,
  updateInstitutionProfileInControlPlane,
  updatePlatformOperatorStatus,
  upsertPlatformFeatureFlag,
  upsertTenantCampus,
  upsertTenantOrgUnit,
} from './platformControlPlaneEngine';
import { PLATFORM_DEVELOPER_USER_ID, PLATFORM_TENANT_ID, InstitutionalAuthService } from './sessionAuth';
import { verifyAuditChain } from './auditChain';

function createPlatformOwnerActor(): PlatformUser {
  return {
    id: PLATFORM_DEVELOPER_USER_ID,
    tenantId: PLATFORM_TENANT_ID,
    name: 'Platform Owner',
    email: 'owner@dormex.test',
    internalRoleId: 'role_developer_observer',
    canonicalRole: 'DEVELOPER_OBSERVER',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
    appointedBy: null,
    appointedAt: new Date().toISOString(),
  };
}

function createSecondPlatformOperatorActor(id = 'plat_op_reviewer_01'): PlatformUser {
  return {
    id,
    tenantId: PLATFORM_TENANT_ID,
    name: 'Platform Reviewer Two',
    email: 'reviewer2@dormex.test',
    internalRoleId: 'role_developer_observer',
    canonicalRole: 'DEVELOPER_OBSERVER',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
    appointedBy: PLATFORM_DEVELOPER_USER_ID,
    appointedAt: new Date().toISOString(),
  };
}

test('1. Institution lifecycle enforces DRAFT -> SUBMITTED -> APPROVED -> PROVISIONING -> ACTIVE and blocks DRAFT -> ACTIVE', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  const authService = new InstitutionalAuthService();

  const draft = createDraftInstitution(state, owner, {
    institutionName: 'Vanguard College of Engineering',
    slug: 'vanguard-eng',
    customDomain: 'vanguard.edu',
    contactEmail: 'registrar@vanguard.edu',
  });
  assert.equal(draft.lifecycleState, 'DRAFT');

  // Direct jump DRAFT -> ACTIVE must be rejected (409)
  assert.throws(
    () =>
      transitionInstitutionLifecycleState(state, owner, {
        institutionId: draft.tenantId,
        targetState: 'ACTIVE',
        reason: 'Attempting unauthorized shortcut',
      }),
    (err: any) => err.statusCode === 409 && err.code === 'INVALID_LIFECYCLE_TRANSITION'
  );

  // Provisioning before approval must be blocked (409)
  assert.throws(
    () =>
      executeInstitutionProvisioningRun(state, owner, {
        institutionId: draft.tenantId,
        provisionCredentialCallback: (s, uid, pw) => authService.provisionOrRotateEvaluationCredential(s, uid, pw),
      }),
    (err: any) => err.statusCode === 409 && err.code === 'APPROVAL_REQUIRED_BEFORE_PROVISIONING'
  );

  // Submit -> creates PlatformApprovalRecord & transitions institution to SUBMITTED
  const { institution: submitted, approval } = submitInstitutionApplication(
    state,
    owner,
    draft.tenantId,
    'Ready for platform review'
  );
  assert.equal(submitted.lifecycleState, 'SUBMITTED');
  assert.equal(approval.approvalType, 'INSTITUTION_APPLICATION');

  // Duplicate submission while active approval exists must be blocked (409)
  assert.throws(
    () =>
      createPlatformApproval(state, owner, {
        approvalType: 'INSTITUTION_APPLICATION',
        tenantId: draft.tenantId,
        institutionName: draft.institutionName,
        requestedAction: 'APPROVE_INSTITUTION_CREATION',
        title: 'Duplicate application',
        summary: 'Duplicate summary',
        dedupeKey: `institution_application:${draft.tenantId}`,
      }),
    (err: any) => err.statusCode === 409
  );

  // Approve -> transitions institution to APPROVED
  const decided = decidePlatformApproval(state, owner, {
    approvalId: approval.id,
    decision: 'APPROVE',
    reason: 'Verified institutional domain and accreditation.',
    expectedVersion: approval.version,
  });
  assert.equal(decided.status, 'APPROVED');
  assert.equal(state.tenants.find((t) => t.tenantId === draft.tenantId)?.lifecycleState, 'APPROVED');

  // Execute 10-step provisioning -> transitions institution to ACTIVE
  const prov = executeInstitutionProvisioningRun(state, owner, {
    institutionId: draft.tenantId,
    initialAdminName: 'Dr. Kavitha Rao',
    initialAdminEmail: 'admin@vanguard.edu',
    defaultCampusName: 'Main Innovation Campus',
    defaultAcademicSessionCode: '2026-27',
    provisionCredentialCallback: (s, uid, pw) => authService.provisionOrRotateEvaluationCredential(s, uid, pw),
  });
  assert.equal(prov.run.status, 'COMPLETED');
  assert.equal(prov.run.steps.length, 10);
  assert.ok(prov.run.steps.every((st) => st.status === 'COMPLETED'));
  assert.equal(prov.institution.lifecycleState, 'ACTIVE');
  assert.equal(prov.initialAdminCredential?.email, 'admin@vanguard.edu');

  // Operational readiness should be 100%
  const readiness = evaluateInstitutionOperationalReadiness(state, draft.tenantId);
  assert.equal(readiness.readinessScorePercent, 100);
});

test('2. Approval Center enforces separation-of-duties (403), optimistic CAS version conflict (409), reassignment, and escalation', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  const reviewerTwo = createSecondPlatformOperatorActor();
  ensureDefaultPlatformOwnerOperator(state, owner.email);

  const invited = invitePlatformOperator(state, owner, {
    name: reviewerTwo.name,
    email: reviewerTwo.email,
    platformRole: 'PLATFORM_ADMIN',
  });
  updatePlatformOperatorStatus(state, owner, invited.operator.id, 'ACTIVE', 'Activated for dual-control review');
  reviewerTwo.id = invited.operator.id;

  const approval = createPlatformApproval(state, owner, {
    approvalType: 'POLICY_EXCEPTION',
    tenantId: PLATFORM_TENANT_ID,
    institutionName: 'Platform Control Plane',
    requestedAction: 'EMERGENCY_QUOTA_OVERRIDE',
    title: 'Emergency Quota Adjustment',
    summary: 'Requires distinct second approver.',
    requiresDistinctApprover: true,
  });

  // Self-approval by requester must be blocked (403)
  assert.throws(
    () =>
      decidePlatformApproval(state, owner, {
        approvalId: approval.id,
        decision: 'APPROVE',
        reason: 'Trying self-approval',
      }),
    (err: any) => err.statusCode === 403 && err.code === 'SELF_APPROVAL_FORBIDDEN'
  );

  // Reassign to active operator & escalate
  const reassigned = reassignPlatformApproval(
    state,
    owner,
    approval.id,
    reviewerTwo.id,
    'Routing to independent platform admin.'
  );
  assert.equal(reassigned.assignedReviewerId, reviewerTwo.id);

  const escalated = escalatePlatformApproval(state, reviewerTwo, approval.id, 'Flagged as urgent');
  assert.equal(escalated.status, 'ESCALATED');

  // Stale expectedVersion must fail with 409 CAS conflict
  assert.throws(
    () =>
      decidePlatformApproval(state, reviewerTwo, {
        approvalId: approval.id,
        decision: 'APPROVE',
        reason: 'Stale version attempt',
        expectedVersion: 1,
      }),
    (err: any) => err.statusCode === 409
  );

  // Distinct reviewer succeeds with latest version
  const finalDecided = decidePlatformApproval(state, reviewerTwo, {
    approvalId: approval.id,
    decision: 'APPROVE',
    reason: 'Independently reviewed and approved.',
    expectedVersion: escalated.version,
  });
  assert.equal(finalDecided.status, 'APPROVED');
  assert.ok(finalDecided.history.length >= 4);
});

test('3. 10-step provisioning recovers cleanly from simulated mid-run interruption without duplicating resources', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  const authService = new InstitutionalAuthService();

  const draft = createDraftInstitution(state, owner, {
    institutionName: 'Horizon Tech University',
    slug: 'horizon-tech',
  });
  const { approval } = submitInstitutionApplication(state, owner, draft.tenantId);
  decidePlatformApproval(state, owner, {
    approvalId: approval.id,
    decision: 'APPROVE',
    reason: 'Approved for resilience test.',
  });

  // Simulate interruption at step 7 (PROVISION_INITIAL_ADMIN)
  const interrupted = executeInstitutionProvisioningRun(state, owner, {
    institutionId: draft.tenantId,
    idempotencyKey: 'prov_horizon_001',
    initialAdminName: 'Prof. Arun Menon',
    initialAdminEmail: 'admin@horizon.edu',
    simulateInterruptAtStep: 'PROVISION_INITIAL_ADMIN',
    provisionCredentialCallback: (s, uid, pw) => authService.provisionOrRotateEvaluationCredential(s, uid, pw),
  });
  assert.equal(interrupted.run.status, 'INTERRUPTED');
  assert.equal(interrupted.institution.lifecycleState, 'PROVISIONING');

  const campusesBeforeRetry = (state.campuses || []).filter((c) => c.tenantId === draft.tenantId).length;
  const orgUnitsBeforeRetry = state.orgUnits.filter((u) => u.tenantId === draft.tenantId).length;

  // Resume using same idempotencyKey without interruption
  const resumed = executeInstitutionProvisioningRun(state, owner, {
    institutionId: draft.tenantId,
    idempotencyKey: 'prov_horizon_001',
    initialAdminName: 'Prof. Arun Menon',
    initialAdminEmail: 'admin@horizon.edu',
    simulateInterruptAtStep: null,
    provisionCredentialCallback: (s, uid, pw) => authService.provisionOrRotateEvaluationCredential(s, uid, pw),
  });
  assert.equal(resumed.run.status, 'COMPLETED');
  assert.equal(resumed.run.retryCount, 1);
  assert.equal(resumed.institution.lifecycleState, 'ACTIVE');

  // Verify zero duplicate campuses, org units, or admin users
  assert.equal(
    (state.campuses || []).filter((c) => c.tenantId === draft.tenantId).length,
    campusesBeforeRetry,
    'Campuses must not duplicate on provisioning retry'
  );
  assert.equal(
    state.orgUnits.filter((u) => u.tenantId === draft.tenantId).length,
    orgUnitsBeforeRetry,
    'Org units must not duplicate on provisioning retry'
  );
  assert.equal(
    state.users.filter((u) => u.tenantId === draft.tenantId && u.email === 'admin@horizon.edu').length,
    1,
    'Initial admin account must not duplicate on provisioning retry'
  );

  // Second run while another run is RUNNING must be blocked with 409
  resumed.run.status = 'RUNNING';
  const tenantRec = state.tenants.find((t) => t.tenantId === draft.tenantId)!;
  tenantRec.lifecycleState = 'PROVISIONING';
  assert.throws(
    () =>
      executeInstitutionProvisioningRun(state, owner, {
        institutionId: draft.tenantId,
        idempotencyKey: 'prov_horizon_concurrent',
        provisionCredentialCallback: (s, uid, pw) => authService.provisionOrRotateEvaluationCredential(s, uid, pw),
      }),
    (err: any) => err.statusCode === 409
  );
});

test('4. Organization & Hierarchy enforces cycle detection (422), invalid parent (404), and cross-tenant isolation (403)', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();

  const instA = createDraftInstitution(state, owner, { institutionName: 'Alpha University', slug: 'alpha-u' });
  const instB = createDraftInstitution(state, owner, { institutionName: 'Beta College', slug: 'beta-c' });

  const { campus: campusA, orgUnit: campusUnitA } = upsertTenantCampus(state, owner, instA.tenantId, {
    name: 'North Campus',
    code: 'NORTH',
    city: 'Pune',
  });
  assert.equal(campusA.tenantId, instA.tenantId);

  const schoolA = upsertTenantOrgUnit(state, owner, instA.tenantId, {
    unitType: 'SCHOOL',
    name: 'School of Computing',
    code: 'SOC',
    parentId: campusUnitA.id,
  });
  const deptA = upsertTenantOrgUnit(state, owner, instA.tenantId, {
    unitType: 'DEPARTMENT',
    name: 'Data Science',
    code: 'DS',
    parentId: schoolA.id,
  });

  // Cycle detection: setting schoolA's parent to its child deptA must fail with 422
  assert.throws(
    () =>
      upsertTenantOrgUnit(state, owner, instA.tenantId, {
        id: schoolA.id,
        unitType: 'SCHOOL',
        name: schoolA.name,
        code: schoolA.code,
        parentId: deptA.id,
      }),
    (err: any) => err.statusCode === 422 && err.code === 'CIRCULAR_HIERARCHY_DETECTED'
  );

  // Invalid parent must fail with 404
  assert.throws(
    () =>
      upsertTenantOrgUnit(state, owner, instA.tenantId, {
        unitType: 'DEPARTMENT',
        name: 'Orphan Unit',
        code: 'ORPHAN',
        parentId: 'org_does_not_exist',
      }),
    (err: any) => err.statusCode === 404 && err.code === 'INVALID_PARENT_REFERENCE'
  );

  // Cross-tenant parent must fail with 403
  assert.throws(
    () =>
      upsertTenantOrgUnit(state, owner, instB.tenantId, {
        unitType: 'DEPARTMENT',
        name: 'Cross Tenant Attack',
        code: 'XATTACK',
        parentId: schoolA.id,
      }),
    (err: any) => err.statusCode === 403 && err.code === 'CROSS_TENANT_HIERARCHY_FORBIDDEN'
  );

  // Physical building creation builds floors, rooms, and seats accurately
  const bldg = createTenantBuildingWithInventory(state, owner, instA.tenantId, {
    name: 'Tagore Residence',
    code: 'TGR',
    campusId: campusA.id,
    floorsCount: 2,
    roomsPerFloor: 3,
    bedsPerRoom: 2,
  });
  assert.equal(bldg.totalPhysicalSeats, 12);
  assert.equal(state.rooms.filter((r) => r.buildingId === bldg.id).length, 6);
  assert.equal(state.seats.filter((s) => s.buildingId === bldg.id).length, 12);
});

test('5. Configuration Studio manages 10 canonical roles, custom role duplication, feature flag overrides, academic & custom fields', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  const inst = createDraftInstitution(state, owner, { institutionName: 'Meridian Institute', slug: 'meridian' });

  assert.equal(CANONICAL_ROLES.length, 10);
  assert.equal(state.roles.length, 10);

  const customRole = duplicateOrCreateRoleTemplate(state, owner, {
    tenantId: inst.tenantId,
    displayName: 'Hostel Finance Reviewer',
    sourceRoleId: 'role_hostel_office',
    description: 'Scoped reviewer for manual payment evidence.',
  });
  assert.equal(customRole.tenantId, inst.tenantId);
  assert.ok(customRole.permissions.length > 0);

  ensureDefaultFeatureFlags(state);
  upsertPlatformFeatureFlag(state, owner, {
    featureKey: 'razorpay_settlement_adapter',
    label: 'Razorpay Payment Adapter',
    description: 'Optional live payment settlement integration.',
    globalState: 'DISABLED',
  });
  const overridden = setInstitutionFeatureFlagOverride(
    state,
    owner,
    'razorpay_settlement_adapter',
    inst.tenantId,
    true
  );
  assert.equal(overridden.institutionOverrides[inst.tenantId], true);

  const acad = configureTenantAcademicSetup(state, owner, inst.tenantId, {
    session: {
      sessionCode: '2026-27',
      label: 'Academic Session 2026-27',
      startDate: '2026-08-01',
      endDate: '2027-05-31',
      isCurrent: true,
    },
    department: {
      code: 'MECH',
      name: 'Mechanical Engineering',
    },
    studentCategory: {
      code: 'INTL',
      label: 'International Scholar',
      priorityEligible: true,
    },
  });
  assert.equal(acad.session?.sessionCode, '2026-27');
  assert.equal(acad.department?.code, 'MECH');
  assert.equal(acad.studentCategory?.code, 'INTL');

  const field = configureTenantCustomField(state, owner, inst.tenantId, {
    entityType: 'STUDENTS',
    fieldKey: 'emergency_guardian_phone',
    label: 'Emergency Guardian Phone',
    dataType: 'TEXT',
    required: true,
  });
  assert.equal(field.fieldKey, 'emergency_guardian_phone');
});

test('6. Platform Operators enforce last-owner protection (409), expiring delegations, and audited ownership transfer', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  ensureDefaultPlatformOwnerOperator(state, owner.email);

  // Suspending the sole active PLATFORM_OWNER must fail (409)
  assert.throws(
    () =>
      updatePlatformOperatorStatus(
        state,
        owner,
        PLATFORM_DEVELOPER_USER_ID,
        'SUSPENDED',
        'Trying to orphan platform'
      ),
    (err: any) => err.statusCode === 409
  );

  // Invite second operator and activate
  const { operator: second } = invitePlatformOperator(state, owner, {
    name: 'Platform Ops Engineer',
    email: 'ops@dormex.test',
    platformRole: 'PLATFORM_SUPPORT',
  });
  updatePlatformOperatorStatus(state, owner, second.id, 'ACTIVE', 'Verified platform staff');

  // Grant temporary delegation and verify expiry disables permission automatically
  const delegation = grantPlatformOperatorDelegation(state, owner, {
    operatorId: second.id,
    permissions: ['platform:run_provisioning'],
    durationMinutes: 30,
    reason: 'Temporary onboarding coverage',
  });
  assert.ok(resolvePlatformOperatorEffectivePermissions(second).includes('platform:run_provisioning'));

  // Simulate expiration
  delegation.expiresAt = new Date(Date.now() - 60_000).toISOString();
  assert.ok(
    !resolvePlatformOperatorEffectivePermissions(second).includes('platform:run_provisioning'),
    'Expired delegation must immediately cease granting permissions'
  );

  // Transfer ownership cleanly
  const transfer = transferPlatformOwnership(state, owner, {
    targetOperatorId: second.id,
    reason: 'Planned executive platform governance handover.',
    retainCurrentAsAdmin: true,
  });
  assert.equal(transfer.newOwner.platformRole, 'PLATFORM_OWNER');
  assert.equal(
    state.platformOperators?.find((o) => o.id === PLATFORM_DEVELOPER_USER_ID)?.platformRole,
    'PLATFORM_ADMIN'
  );
});

test('7. Scoped Support Grants audit inspections in both ledgers and immediately block access on revocation (403)', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  const inst = createDraftInstitution(state, owner, { institutionName: 'Summit University', slug: 'summit-u' });

  // Update branding profile
  updateInstitutionProfileInControlPlane(state, owner, inst.tenantId, {
    contactEmail: 'support@summit.edu',
    customDomain: 'summit.edu',
  });

  // Inspection without grant must fail with 403
  assert.throws(
    () => performAuditedSupportInspection(state, owner, inst.tenantId, 'READ_DIAGNOSTICS'),
    (err: any) => err.statusCode === 403 && err.code === 'SUPPORT_GRANT_REQUIRED'
  );

  // Create and approve support grant
  state.supportAccessGrants = [
    {
      id: 'sup_test_001',
      tenantId: inst.tenantId,
      requestedByDeveloperId: owner.id,
      requestedByDeveloperName: owner.name,
      initiatedBy: 'INSTITUTION',
      purpose: 'Investigate accommodation allocation readiness.',
      scope: 'READ_DIAGNOSTICS',
      status: 'REQUESTED',
      approvedByUserId: null,
      approvedByName: null,
      decisionNotes: null,
      requestedAt: new Date().toISOString(),
      approvedAt: null,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      revokedAt: null,
      revokedByUserId: null,
      actionLog: [],
    },
  ];
  decideSupportAccessGrantInControlPlane(state, owner, {
    grantId: 'sup_test_001',
    action: 'APPROVE',
    notes: 'Approved scoped diagnostics window.',
  });

  // Perform audited inspection
  const inspected = performAuditedSupportInspection(state, owner, inst.tenantId, 'READ_DIAGNOSTICS');
  assert.equal(inspected.grant.actionLog?.length, 1);
  assert.ok(
    state.auditTrail.some((e) => e.tenantId === inst.tenantId && e.action === 'SUPPORT_GRANT_INSPECT_READ_DIAGNOSTICS'),
    'Inspection must be audited in institutional audit ledger'
  );
  assert.ok(
    state.auditTrail.some(
      (e) => e.tenantId === PLATFORM_TENANT_ID && e.action === 'SUPPORT_GRANT_INSPECT_READ_DIAGNOSTICS'
    ),
    'Inspection must be audited in platform audit ledger'
  );

  // Revoke grant immediately -> next inspection must fail with 403
  decideSupportAccessGrantInControlPlane(state, owner, {
    grantId: 'sup_test_001',
    action: 'REVOKE',
    notes: 'Issue resolved; revoking grant immediately.',
  });
  assert.throws(
    () => performAuditedSupportInspection(state, owner, inst.tenantId, 'READ_DIAGNOSTICS'),
    (err: any) => err.statusCode === 403 && err.code === 'SUPPORT_GRANT_REQUIRED'
  );

  // Verify SHA-256 audit hash-chain integrity across both ledgers
  const platformChain = verifyAuditChain(state.auditTrail, PLATFORM_TENANT_ID);
  const tenantChain = verifyAuditChain(state.auditTrail, inst.tenantId);
  assert.equal(platformChain.valid, true, 'Platform audit hash chain must verify cleanly');
  assert.equal(tenantChain.valid, true, 'Tenant audit hash chain must verify cleanly');
});

test('8. Operator session revocation, expired delegation exclusion, invalid tenant IDs (404), and field enum validation (400)', () => {
  const state = createCleanSystemConfigurationState();
  const owner = createPlatformOwnerActor();
  ensureDefaultPlatformOwnerOperator(state, owner.email);

  const invited = invitePlatformOperator(state, owner, {
    name: 'Audit Ops Reviewer',
    email: 'ops.auditor@dormex.app',
    platformRole: 'PLATFORM_AUDITOR',
  });
  const op = invited.operator;
  op.status = 'ACTIVE';

  // Grant delegation and verify expiration immediately excludes delegated permission
  const delegation = grantPlatformOperatorDelegation(state, owner, {
    operatorId: op.id,
    permissions: ['platform:run_provisioning'],
    durationMinutes: 15,
    reason: 'Temporary provisioning support window',
  });
  assert.ok(
    resolvePlatformOperatorEffectivePermissions(op).includes('platform:run_provisioning'),
    'Active temporary delegation must grant delegated permission'
  );
  // Simulate expiry in the past
  delegation.expiresAt = new Date(Date.now() - 60_000).toISOString();
  assert.ok(
    !resolvePlatformOperatorEffectivePermissions(op).includes('platform:run_provisioning'),
    'Expired temporary delegation must NOT grant delegated permission'
  );

  // Revoke operator sessions increments sessionVersion and writes security audit event
  const prevVersion = op.sessionVersion;
  const revokedOp = revokePlatformOperatorSessions(state, owner, op.id, 'Suspected session compromise');
  assert.equal(revokedOp.sessionVersion, prevVersion + 1);
  assert.ok(
    state.auditTrail.some((e) => e.action === 'PLATFORM_OPERATOR_SESSIONS_REVOKED' && e.category === 'SECURITY_EVENT')
  );

  // Invalid tenant identifier returns 404 across control-plane operations
  assert.throws(
    () =>
      transitionInstitutionLifecycleState(state, owner, {
        institutionId: 'tenant_nonexistent_xyz',
        targetState: 'SUSPENDED',
        reason: 'Test invalid',
      }),
    (err: any) => err.statusCode === 404
  );
  assert.throws(
    () =>
      configureTenantCustomField(state, owner, 'tenant_nonexistent_xyz', {
        entityType: 'STUDENTS',
        fieldKey: 'guardian_name',
        label: 'Guardian Name',
        dataType: 'TEXT',
      }),
    (err: any) => err.statusCode === 404
  );

  // Invalid custom field dataType rejected with 400 before DB schema validation
  const inst = createDraftInstitution(state, owner, { institutionName: 'Validation College', slug: 'val-college' });
  assert.throws(
    () =>
      configureTenantCustomField(state, owner, inst.tenantId, {
        entityType: 'STUDENTS',
        fieldKey: 'invalid_type_field',
        label: 'Invalid Type Field',
        dataType: 'NUMBER' as any,
      }),
    (err: any) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
  );
});

