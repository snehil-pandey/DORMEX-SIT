/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative Governance, Formal Handover, Resource Ownership/Visibility/Sharing,
 * Hierarchical Policy Inheritance, Onboarding Templates, Resource Lifecycle Impact,
 * Support Access Grants & Temporary Delegation Engine.
 *
 * Governing Principle:
 * "The platform developer builds and maintains DORMEX. Institutional Staff govern
 *  their institution. Operational roles perform their assigned work. No administrative
 *  layer silently inherits the authority of another."
 */

import crypto from 'crypto';
import { appendAuditEvent, DomainRuleError } from './engine';
import { computeEffectivePermissionsForUser } from './authorizationEngine';
import { PLATFORM_TENANT_ID } from './sessionAuth';
import {
  ActingAuthorityType,
  BuildingLifecycleState,
  CanonicalRoleKey,
  HandoverChecklistItem,
  HostelBuilding,
  InstitutionHandoverRecord,
  InstitutionLifecycleState,
  OnboardingTemplate,
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  PolicyDefinitionNode,
  PolicyScopeLevel,
  ResourceAssignmentRecord,
  ResourceGovernanceRecord,
  ResourceSharingAgreement,
  ResourceTargetType,
  ResourceVisibilityPolicy,
  SupportAccessGrant,
  TemporaryDelegationRecord,
  TenantBrandingConfig,
} from './types';

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function isOperationalInstitutionState(lifecycleState: InstitutionLifecycleState): boolean {
  return lifecycleState === 'ACTIVE' || lifecycleState === 'ACTIVE_INSTITUTION';
}

export function isDeveloperProvisioningState(lifecycleState: InstitutionLifecycleState): boolean {
  return lifecycleState === 'PROVISIONING' || lifecycleState === 'READY_FOR_HANDOVER';
}

/**
 * Strictly enforces that Platform Developer institutional setup authority exists ONLY
 * during the explicit PROVISIONING / READY_FOR_HANDOVER stages.
 * Once handed over (HANDOVER_PENDING / ACTIVE_INSTITUTION / ACTIVE / SUSPENDED / CLOSED),
 * routine developer mutations to institutional configuration or operational records are blocked.
 */
export function assertDeveloperProvisioningAuthority(
  tenant: TenantBrandingConfig,
  operationLabel: string
): void {
  if (!isDeveloperProvisioningState(tenant.lifecycleState)) {
    throw new DomainRuleError(
      'DEVELOPER_AUTHORITY_REVOKED_POST_HANDOVER',
      `Developer operation '${operationLabel}' is blocked because '${tenant.institutionName}' is in '${tenant.lifecycleState}' state (handoverStatus=${tenant.handoverStatus || 'HANDED_OVER'}). Reopen provisioning via an audited lifecycle transition or request time-limited support access.`,
      403
    );
  }
}

// ============================================================================
// 1. FORMAL 10-STEP DEVELOPER-TO-INSTITUTION HANDOVER LIFECYCLE
// ============================================================================

export function evaluateHandoverReadiness(
  state: PlatformStateSnapshot,
  tenantId: string
): { ready: boolean; checklist: HandoverChecklistItem[]; receivingAdmins: PlatformUser[] } {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }

  const tenantUsers = state.users.filter((u) => u.tenantId === tenantId && u.active);
  const receivingAdmins = tenantUsers.filter((u) => u.canonicalRole === 'CHIEF_WARDEN');
  const tenantOrgUnits = state.orgUnits.filter((u) => u.tenantId === tenantId && u.active);
  const tenantBuildings = state.buildings.filter((b) => b.tenantId === tenantId);
  const enabledModuleCount = Object.values(tenant.enabledModules).filter(Boolean).length;
  const hasBranding = Boolean(
    tenant.institutionName.trim() &&
      tenant.systemDisplayName.trim() &&
      tenant.slug.trim() &&
      tenant.terminology.buildingSingular.trim()
  );
  const hasRoleCoverage = receivingAdmins.length > 0 && state.roles.length > 0;
  const hasHierarchy = tenantOrgUnits.length > 0;
  const hasResourcesOrCategories =
    tenantBuildings.length > 0 || (tenant.resourceCategories && tenant.resourceCategories.length > 0);
  const hasModules = enabledModuleCount > 0;

  const checklist: HandoverChecklistItem[] = [
    {
      stepNumber: 1,
      key: 'REQUIRED_CONFIGURATION',
      label: 'Required institutional identity, branding, and terminology configured',
      passed: hasBranding,
      details: hasBranding
        ? `${tenant.institutionName} (/${tenant.slug}) branding and terminology verified.`
        : 'Institution display name, slug, or terminology is incomplete.',
    },
    {
      stepNumber: 2,
      key: 'RECEIVING_ADMINISTRATORS',
      label: 'Receiving institutional administrator account(s) active and verified',
      passed: receivingAdmins.length > 0,
      details:
        receivingAdmins.length > 0
          ? `${receivingAdmins.length} active receiving administrator(s): ${receivingAdmins.map((a) => a.email).join(', ')}.`
          : 'At least one active institutional Chief Warden / Staff Admin is required before handover.',
    },
    {
      stepNumber: 3,
      key: 'ROLE_ASSIGNMENTS_OWNERSHIP',
      label: 'Role definitions and administrative ownership confirmed',
      passed: hasRoleCoverage,
      details: hasRoleCoverage
        ? `Confirmed ownership across ${tenantUsers.length} active institutional user(s) and canonical/custom role definitions.`
        : 'Role ownership assignments are missing.',
    },
    {
      stepNumber: 4,
      key: 'HIERARCHY_PERMISSIONS',
      label: 'Institutional organizational hierarchy and permission boundaries validated',
      passed: hasHierarchy,
      details: hasHierarchy
        ? `${tenantOrgUnits.length} active organizational unit node(s) validated.`
        : 'At least one active organizational unit (institution/campus root) must exist before handover.',
    },
    {
      stepNumber: 5,
      key: 'BUILDINGS_RESOURCE_CONFIG',
      label: 'Initial buildings and resource categories reviewed',
      passed: Boolean(hasResourcesOrCategories),
      details: `${tenantBuildings.length} building(s) and ${(tenant.resourceCategories || []).length} resource category definitions ready.`,
    },
    {
      stepNumber: 6,
      key: 'MODULE_AVAILABILITY',
      label: 'Platform module availability and operational readiness validated',
      passed: hasModules,
      details: `${enabledModuleCount} operational platform module(s) enabled.`,
    },
    {
      stepNumber: 7,
      key: 'HANDOVER_ACCOUNTABILITY',
      label: 'Handover event attribution and responsible parties prepared',
      passed: receivingAdmins.length > 0,
      details: 'Developer initiator and institutional acceptor identities will be recorded in immutable audit trail.',
    },
    {
      stepNumber: 8,
      key: 'AUTHORITY_TRANSFER_READY',
      label: 'Institutional administrative authority transfer target confirmed',
      passed: receivingAdmins.length > 0 && hasHierarchy,
      details: 'Authority transfers cleanly to institutional Staff upon acceptance.',
    },
    {
      stepNumber: 9,
      key: 'PROVISIONING_REVOCATION_READY',
      label: 'Developer provisioning-only authority revocation armed',
      passed: true,
      details: 'Developer institutional setup endpoints automatically lock when institution becomes ACTIVE_INSTITUTION.',
    },
    {
      stepNumber: 10,
      key: 'HANDOVER_HISTORY_PRESERVATION',
      label: 'Immutable handover history ledger ready',
      passed: true,
      details: `Existing handover history contains ${(tenant.handoverHistory || []).length} preserved record(s).`,
    },
  ];

  return {
    ready: checklist.every((c) => c.passed),
    checklist,
    receivingAdmins,
  };
}

export function markInstitutionReadyForHandover(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerActor: { userId: string; name: string },
  notes = ''
): InstitutionHandoverRecord {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }
  if (tenant.lifecycleState !== 'PROVISIONING') {
    throw new DomainRuleError(
      'INVALID_HANDOVER_TRANSITION',
      `Only institutions in PROVISIONING state can be validated for handover (current: ${tenant.lifecycleState}).`,
      409
    );
  }

  const evaluation = evaluateHandoverReadiness(state, tenantId);
  const nowIso = new Date().toISOString();
  tenant.handoverHistory = tenant.handoverHistory || [];

  if (!evaluation.ready) {
    const failedSteps = evaluation.checklist.filter((c) => !c.passed).map((c) => c.label);
    const failedRecord: InstitutionHandoverRecord = {
      id: makeId('hnd'),
      tenantId,
      initiatedByDeveloperId: developerActor.userId,
      initiatedByDeveloperName: developerActor.name,
      receivingAdminUserIds: evaluation.receivingAdmins.map((a) => a.id),
      acceptedByUserId: null,
      acceptedByName: null,
      fromState: tenant.lifecycleState,
      toState: 'PROVISIONING',
      status: 'FAILED_VALIDATION',
      checklist: evaluation.checklist,
      provisioningAuthorityRevoked: false,
      notes: notes || `Validation failed: ${failedSteps.join('; ')}`,
      createdAt: nowIso,
      completedAt: null,
    };
    tenant.handoverHistory.push(failedRecord);
    appendAuditEvent(state, {
      tenantId,
      category: 'DEVELOPER_ACTIVITY',
      actorUserId: developerActor.userId,
      actorName: developerActor.name,
      actorRole: 'DEVELOPER_OBSERVER',
      actingAuthority: 'PLATFORM_DEVELOPER',
      action: 'HANDOVER_VALIDATION_FAILED',
      targetResource: tenantId,
      organizationalScope: `TENANT:${tenantId}`,
      outcome: 'CONFLICT',
      reason: `Handover readiness validation failed: ${failedSteps.join('; ')}`,
      beforeStateRedacted: { lifecycleState: tenant.lifecycleState },
      afterStateRedacted: { failedSteps },
    });
    throw new DomainRuleError(
      'HANDOVER_VALIDATION_FAILED',
      `Cannot mark '${tenant.institutionName}' ready for handover. Failed checks: ${failedSteps.join('; ')}`,
      409
    );
  }

  const prevState = tenant.lifecycleState;
  tenant.lifecycleState = 'READY_FOR_HANDOVER';
  tenant.handoverStatus = 'READY_FOR_HANDOVER';
  tenant.version += 1;
  tenant.updatedAt = nowIso;

  const record: InstitutionHandoverRecord = {
    id: makeId('hnd'),
    tenantId,
    initiatedByDeveloperId: developerActor.userId,
    initiatedByDeveloperName: developerActor.name,
    receivingAdminUserIds: evaluation.receivingAdmins.map((a) => a.id),
    acceptedByUserId: null,
    acceptedByName: null,
    fromState: prevState,
    toState: 'READY_FOR_HANDOVER',
    status: 'READY_VALIDATED',
    checklist: evaluation.checklist,
    provisioningAuthorityRevoked: false,
    notes: notes || 'All 10 handover readiness criteria passed.',
    createdAt: nowIso,
    completedAt: null,
  };
  tenant.handoverHistory.push(record);
  tenant.provisioningHistory = tenant.provisioningHistory || [];
  tenant.provisioningHistory.push({
    id: makeId('prov'),
    fromState: prevState,
    toState: 'READY_FOR_HANDOVER',
    actorDeveloperId: developerActor.userId,
    actorId: developerActor.userId,
    actorName: developerActor.name,
    action: 'MARK_READY_FOR_HANDOVER',
    reason: record.notes,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId,
    category: 'DEVELOPER_ACTIVITY',
    actorUserId: developerActor.userId,
    actorName: developerActor.name,
    actorRole: 'DEVELOPER_OBSERVER',
    actingAuthority: 'PLATFORM_DEVELOPER',
    action: 'INSTITUTION_READY_FOR_HANDOVER',
    targetResource: tenantId,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: record.notes,
    beforeStateRedacted: { lifecycleState: prevState },
    afterStateRedacted: { lifecycleState: 'READY_FOR_HANDOVER', handoverRecordId: record.id },
  });

  return record;
}

export function initiateInstitutionHandover(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerActor: { userId: string; name: string },
  notes = ''
): InstitutionHandoverRecord {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }
  if (tenant.lifecycleState !== 'READY_FOR_HANDOVER') {
    throw new DomainRuleError(
      'INVALID_HANDOVER_TRANSITION',
      `Institution must be in READY_FOR_HANDOVER before initiating handover (current: ${tenant.lifecycleState}).`,
      409
    );
  }

  const evaluation = evaluateHandoverReadiness(state, tenantId);
  if (!evaluation.ready) {
    throw new DomainRuleError(
      'HANDOVER_VALIDATION_FAILED',
      'Institution no longer satisfies all handover readiness checks. Re-validate before handover.',
      409
    );
  }

  const prevState = tenant.lifecycleState;
  const nowIso = new Date().toISOString();
  tenant.lifecycleState = 'HANDOVER_PENDING';
  tenant.handoverStatus = 'HANDOVER_PENDING';
  tenant.version += 1;
  tenant.updatedAt = nowIso;

  const record: InstitutionHandoverRecord = {
    id: makeId('hnd'),
    tenantId,
    initiatedByDeveloperId: developerActor.userId,
    initiatedByDeveloperName: developerActor.name,
    receivingAdminUserIds: evaluation.receivingAdmins.map((a) => a.id),
    acceptedByUserId: null,
    acceptedByName: null,
    fromState: prevState,
    toState: 'HANDOVER_PENDING',
    status: 'HANDOVER_PENDING',
    checklist: evaluation.checklist,
    provisioningAuthorityRevoked: false,
    notes: notes || 'Formal handover initiated; awaiting institutional administrator acceptance.',
    createdAt: nowIso,
    completedAt: null,
  };
  tenant.handoverHistory = tenant.handoverHistory || [];
  tenant.handoverHistory.push(record);
  tenant.provisioningHistory = tenant.provisioningHistory || [];
  tenant.provisioningHistory.push({
    id: makeId('prov'),
    fromState: prevState,
    toState: 'HANDOVER_PENDING',
    actorDeveloperId: developerActor.userId,
    actorId: developerActor.userId,
    actorName: developerActor.name,
    action: 'INITIATE_HANDOVER',
    reason: record.notes,
    timestamp: nowIso,
  });

  state.notifications.unshift({
    id: makeId('ntf'),
    tenantId,
    recipientStudentId: null,
    recipientRole: 'CHIEF_WARDEN',
    channelBoundary: 'PLATFORM_DEVELOPER_NOTICE',
    sentByBoundary: 'PLATFORM_DEVELOPER',
    eventType: 'HANDOVER_PENDING_ACCEPTANCE',
    title: `Formal handover ready for ${tenant.institutionName}`,
    message:
      'Platform provisioning is complete. Sign in to review the 10-step readiness verification and formally accept institutional governance authority.',
    linkedResourceId: record.id,
    createdAt: nowIso,
    read: false,
  });

  appendAuditEvent(state, {
    tenantId,
    category: 'DEVELOPER_ACTIVITY',
    actorUserId: developerActor.userId,
    actorName: developerActor.name,
    actorRole: 'DEVELOPER_OBSERVER',
    actingAuthority: 'PLATFORM_DEVELOPER',
    action: 'INSTITUTION_HANDOVER_INITIATED',
    targetResource: tenantId,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: record.notes,
    beforeStateRedacted: { lifecycleState: prevState },
    afterStateRedacted: { lifecycleState: 'HANDOVER_PENDING', handoverRecordId: record.id },
  });

  return record;
}

export function acceptInstitutionHandover(
  state: PlatformStateSnapshot,
  tenantId: string,
  adminUser: PlatformUser,
  notes = ''
): InstitutionHandoverRecord {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }
  if (adminUser.tenantId !== tenantId || adminUser.canonicalRole !== 'CHIEF_WARDEN' || !adminUser.active) {
    throw new DomainRuleError(
      'HANDOVER_ACCEPTANCE_UNAUTHORIZED',
      'Only an active receiving institutional Chief Warden / Staff Admin can accept formal handover.',
      403
    );
  }
  if (tenant.lifecycleState !== 'HANDOVER_PENDING') {
    throw new DomainRuleError(
      'INVALID_HANDOVER_TRANSITION',
      `Institution must be in HANDOVER_PENDING to accept handover (current: ${tenant.lifecycleState}).`,
      409
    );
  }

  const evaluation = evaluateHandoverReadiness(state, tenantId);
  const prevState = tenant.lifecycleState;
  const nowIso = new Date().toISOString();
  tenant.lifecycleState = 'ACTIVE_INSTITUTION';
  tenant.handoverStatus = 'HANDED_OVER';
  tenant.version += 1;
  tenant.updatedAt = nowIso;

  const latestPending = [...(tenant.handoverHistory || [])]
    .reverse()
    .find((h) => h.status === 'HANDOVER_PENDING');

  const completedRecord: InstitutionHandoverRecord = {
    id: makeId('hnd'),
    tenantId,
    initiatedByDeveloperId: latestPending?.initiatedByDeveloperId || 'dev_platform_owner',
    initiatedByDeveloperName: latestPending?.initiatedByDeveloperName || 'Platform Developer',
    receivingAdminUserIds: evaluation.receivingAdmins.map((a) => a.id),
    acceptedByUserId: adminUser.id,
    acceptedByName: adminUser.name,
    fromState: prevState,
    toState: 'ACTIVE_INSTITUTION',
    status: 'COMPLETED',
    checklist: evaluation.checklist,
    provisioningAuthorityRevoked: true,
    notes: notes || `Institutional governance formally accepted by ${adminUser.name}. Developer provisioning authority revoked.`,
    createdAt: latestPending?.createdAt || nowIso,
    completedAt: nowIso,
  };
  tenant.handoverHistory = tenant.handoverHistory || [];
  tenant.handoverHistory.push(completedRecord);
  tenant.provisioningHistory = tenant.provisioningHistory || [];
  tenant.provisioningHistory.push({
    id: makeId('prov'),
    fromState: prevState,
    toState: 'ACTIVE_INSTITUTION',
    actorId: adminUser.id,
    actorName: adminUser.name,
    action: 'HANDOVER_ACCEPTED_AUTHORITY_TRANSFERRED',
    reason: completedRecord.notes,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actorUserId: adminUser.id,
    actorName: adminUser.name,
    actorRole: adminUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'INSTITUTION_HANDOVER_COMPLETED',
    targetResource: tenantId,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: completedRecord.notes,
    beforeStateRedacted: { lifecycleState: prevState, handoverStatus: 'HANDOVER_PENDING' },
    afterStateRedacted: {
      lifecycleState: 'ACTIVE_INSTITUTION',
      handoverStatus: 'HANDED_OVER',
      provisioningAuthorityRevoked: true,
    },
  });

  return completedRecord;
}

export function reopenInstitutionProvisioning(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerActor: { userId: string; name: string },
  params: { institutionalApprovalRef: string; reason: string }
): InstitutionHandoverRecord {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }
  const approvalRef = String(params.institutionalApprovalRef || '').trim();
  const reason = String(params.reason || '').trim();
  if (approvalRef.length < 6 || reason.length < 10) {
    throw new DomainRuleError(
      'REOPEN_APPROVAL_REQUIRED',
      'Reopening provisioning requires an explicit institutionalApprovalRef (min 6 chars) and detailed audit reason (min 10 chars).',
      400
    );
  }
  if (!isOperationalInstitutionState(tenant.lifecycleState) && tenant.lifecycleState !== 'SUSPENDED') {
    throw new DomainRuleError(
      'INVALID_HANDOVER_TRANSITION',
      `Cannot reopen provisioning from '${tenant.lifecycleState}' state.`,
      409
    );
  }

  const prevState = tenant.lifecycleState;
  const nowIso = new Date().toISOString();
  tenant.lifecycleState = 'PROVISIONING';
  tenant.handoverStatus = 'IN_PROVISIONING';
  tenant.version += 1;
  tenant.updatedAt = nowIso;

  const evaluation = evaluateHandoverReadiness(state, tenantId);
  const record: InstitutionHandoverRecord = {
    id: makeId('hnd'),
    tenantId,
    initiatedByDeveloperId: developerActor.userId,
    initiatedByDeveloperName: developerActor.name,
    receivingAdminUserIds: evaluation.receivingAdmins.map((a) => a.id),
    acceptedByUserId: null,
    acceptedByName: null,
    fromState: prevState,
    toState: 'PROVISIONING',
    status: 'REOPENED_PROVISIONING',
    checklist: evaluation.checklist,
    provisioningAuthorityRevoked: false,
    notes: `[Approval Ref: ${approvalRef}] ${reason}`,
    createdAt: nowIso,
    completedAt: null,
  };
  tenant.handoverHistory = tenant.handoverHistory || [];
  tenant.handoverHistory.push(record);

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: developerActor.userId,
    actorName: developerActor.name,
    actorRole: 'DEVELOPER_OBSERVER',
    actingAuthority: 'PLATFORM_DEVELOPER',
    action: 'INSTITUTION_PROVISIONING_REOPENED',
    targetResource: tenantId,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: record.notes,
    beforeStateRedacted: { lifecycleState: prevState },
    afterStateRedacted: { lifecycleState: 'PROVISIONING', institutionalApprovalRef: approvalRef },
  });

  return record;
}

// ============================================================================
// 2. TIME-LIMITED, INSTITUTION-APPROVED DEVELOPER SUPPORT ACCESS GRANTS
// ============================================================================

export function requestDeveloperSupportAccess(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerActor: { userId: string; name: string },
  params: { purpose: string; scope: SupportAccessGrant['scope']; durationMinutes?: number }
): SupportAccessGrant {
  const tenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Institution '${tenantId}' does not exist.`, 404);
  }
  const purpose = String(params.purpose || '').trim();
  if (purpose.length < 10) {
    throw new DomainRuleError('INVALID_SUPPORT_PURPOSE', 'Support access purpose must be at least 10 characters.', 400);
  }
  const durationMinutes = Math.min(240, Math.max(5, Number(params.durationMinutes) || 60));
  const nowMs = Date.now();
  const grant: SupportAccessGrant = {
    id: makeId('sup'),
    tenantId,
    requestedByDeveloperId: developerActor.userId,
    requestedByDeveloperName: developerActor.name,
    purpose,
    scope: params.scope,
    status: 'REQUESTED',
    approvedByUserId: null,
    approvedByName: null,
    decisionNotes: null,
    requestedAt: new Date(nowMs).toISOString(),
    approvedAt: null,
    expiresAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
    revokedAt: null,
    revokedByUserId: null,
  };
  state.supportAccessGrants = state.supportAccessGrants || [];
  state.supportAccessGrants.unshift(grant);

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: developerActor.userId,
    actorName: developerActor.name,
    actorRole: 'DEVELOPER_OBSERVER',
    actingAuthority: 'PLATFORM_DEVELOPER',
    action: 'SUPPORT_ACCESS_REQUESTED',
    targetResource: grant.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Requested ${grant.scope} support access for ${durationMinutes}m: ${purpose}`,
    beforeStateRedacted: null,
    afterStateRedacted: { grantId: grant.id, scope: grant.scope, expiresAt: grant.expiresAt },
  });

  return grant;
}

export function decideSupportAccessGrant(
  state: PlatformStateSnapshot,
  tenantId: string,
  grantId: string,
  adminUser: PlatformUser,
  decision: 'APPROVED' | 'REJECTED' | 'REVOKED',
  notes = '',
  durationMinutesOverride?: number
): SupportAccessGrant {
  if (adminUser.tenantId !== tenantId || adminUser.canonicalRole !== 'CHIEF_WARDEN') {
    throw new DomainRuleError(
      'SUPPORT_GRANT_DECISION_FORBIDDEN',
      'Only the institution Chief Warden can approve, reject, or revoke developer support access grants.',
      403
    );
  }
  const grant = (state.supportAccessGrants || []).find(
    (g) => g.id === grantId && g.tenantId === tenantId
  );
  if (!grant) {
    throw new DomainRuleError('SUPPORT_GRANT_NOT_FOUND', `Support grant '${grantId}' not found.`, 404);
  }

  const prevStatus = grant.status;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (decision === 'APPROVED') {
    if (grant.status !== 'REQUESTED') {
      throw new DomainRuleError('INVALID_GRANT_STATE', `Cannot approve grant in state ${grant.status}.`, 409);
    }
    const mins = Math.min(240, Math.max(5, Number(durationMinutesOverride) || 60));
    grant.status = 'APPROVED';
    grant.approvedByUserId = adminUser.id;
    grant.approvedByName = adminUser.name;
    grant.approvedAt = nowIso;
    grant.expiresAt = new Date(nowMs + mins * 60_000).toISOString();
    grant.decisionNotes = notes || `Approved for ${mins} minutes.`;
  } else if (decision === 'REJECTED') {
    grant.status = 'REJECTED';
    grant.approvedByUserId = adminUser.id;
    grant.approvedByName = adminUser.name;
    grant.decisionNotes = notes || 'Rejected by institutional administration.';
  } else {
    grant.status = 'REVOKED';
    grant.revokedByUserId = adminUser.id;
    grant.revokedAt = nowIso;
    grant.decisionNotes = notes || 'Revoked by institutional administration.';
  }

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: adminUser.id,
    actorName: adminUser.name,
    actorRole: adminUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: `SUPPORT_ACCESS_${decision}`,
    targetResource: grant.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: grant.decisionNotes || decision,
    beforeStateRedacted: { status: prevStatus },
    afterStateRedacted: { status: grant.status, expiresAt: grant.expiresAt },
  });

  return grant;
}

export function assertActiveSupportAccessGrant(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerId: string,
  requiredScope: SupportAccessGrant['scope'],
  nowMs = Date.now()
): SupportAccessGrant {
  const grant = (state.supportAccessGrants || []).find(
    (g) =>
      g.tenantId === tenantId &&
      g.requestedByDeveloperId === developerId &&
      g.scope === requiredScope &&
      g.status === 'APPROVED' &&
      !g.revokedAt &&
      new Date(g.expiresAt).getTime() > nowMs
  );
  if (!grant) {
    throw new DomainRuleError(
      'SUPPORT_ACCESS_GRANT_REQUIRED',
      `No active, non-expired institution-approved support access grant exists for scope '${requiredScope}'.`,
      403
    );
  }
  return grant;
}

export function hasActiveApprovedSupportGrant(
  state: PlatformStateSnapshot,
  tenantId: string,
  developerId: string,
  nowMs = Date.now()
): boolean {
  return (state.supportAccessGrants || []).some(
    (g) =>
      g.tenantId === tenantId &&
      g.requestedByDeveloperId === developerId &&
      g.status === 'APPROVED' &&
      !g.revokedAt &&
      new Date(g.expiresAt).getTime() > nowMs
  );
}

// ============================================================================
// 3. INDEPENDENT RESOURCE OWNERSHIP, VISIBILITY, ASSIGNMENT & SHARING ENGINE
// ============================================================================

export function getDefaultResourceGovernance(
  tenantId: string,
  resourceType: ResourceTargetType,
  resourceId: string
): ResourceGovernanceRecord {
  const nowIso = new Date().toISOString();
  return {
    id: `rg_default_${resourceType.toLowerCase()}_${resourceId}`,
    tenantId,
    resourceType,
    resourceId,
    ownership: {
      ownerTenantId: tenantId,
      ownershipType: 'EXCLUSIVE',
      stewardOrgUnitId: null,
    },
    visibility: {
      policy: 'INSTITUTION_WIDE',
      allowedRoles: [],
      allowedOrgUnitIds: [],
      allowedBuildingIds: [],
      discoverableInPublicCatalog: resourceType === 'BUILDING',
    },
    access: {
      requiresExplicitScopeMatch: false,
      allowedUserIds: [],
      restrictedToStaffOnly: false,
    },
    availability: {
      state: 'AVAILABLE',
      unavailableReason: null,
      availableFrom: null,
      availableUntil: null,
    },
    reservation: {
      reserved: false,
      eligibleCategories: [],
      reservedForOrgUnitId: null,
      reservedUntil: null,
      notes: null,
    },
    exclusivity: {
      mode: 'EXCLUSIVE_INSTITUTION',
      allowCrossTenantSharing: false,
    },
    version: 1,
    updatedAt: nowIso,
    updatedBy: 'system_default',
  };
}

export function getResourceGovernance(
  state: PlatformStateSnapshot,
  tenantId: string,
  resourceType: ResourceTargetType,
  resourceId: string
): ResourceGovernanceRecord {
  const existing = (state.resourceGovernance || []).find(
    (rg) => rg.tenantId === tenantId && rg.resourceType === resourceType && rg.resourceId === resourceId
  );
  return existing || getDefaultResourceGovernance(tenantId, resourceType, resourceId);
}

export function upsertResourceGovernance(
  state: PlatformStateSnapshot,
  tenantId: string,
  actorUser: PlatformUser,
  input: {
    resourceType: ResourceTargetType;
    resourceId: string;
    expectedVersion?: number;
    ownership?: Partial<ResourceGovernanceRecord['ownership']>;
    visibility?: Partial<ResourceGovernanceRecord['visibility']>;
    access?: Partial<ResourceGovernanceRecord['access']>;
    availability?: Partial<ResourceGovernanceRecord['availability']>;
    reservation?: Partial<ResourceGovernanceRecord['reservation']>;
    exclusivity?: Partial<ResourceGovernanceRecord['exclusivity']>;
  }
): ResourceGovernanceRecord {
  if (actorUser.tenantId !== tenantId) {
    throw new DomainRuleError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant governance mutation rejected.', 403);
  }
  if (actorUser.canonicalRole !== 'CHIEF_WARDEN' && actorUser.canonicalRole !== 'HOSTEL_OFFICE') {
    throw new DomainRuleError(
      'RESOURCE_GOVERNANCE_FORBIDDEN',
      'Only authorized institutional staff (Chief Warden or Hostel Office) may configure resource ownership, visibility, or availability.',
      403
    );
  }

  // Ensure the target physical resource exists inside this tenant (prevents forging governance records for foreign IDs)
  if (input.resourceType === 'BUILDING') {
    if (!state.buildings.some((b) => b.id === input.resourceId && b.tenantId === tenantId)) {
      throw new DomainRuleError('RESOURCE_NOT_FOUND', 'Target building not found in institution.', 404);
    }
  } else if (input.resourceType === 'FLOOR') {
    if (!state.floors.some((f) => f.id === input.resourceId && f.tenantId === tenantId)) {
      throw new DomainRuleError('RESOURCE_NOT_FOUND', 'Target floor not found in institution.', 404);
    }
  } else if (input.resourceType === 'ROOM') {
    if (!state.rooms.some((r) => r.id === input.resourceId && r.tenantId === tenantId)) {
      throw new DomainRuleError('RESOURCE_NOT_FOUND', 'Target room not found in institution.', 404);
    }
  } else if (input.resourceType === 'SEAT') {
    if (!state.seats.some((s) => s.id === input.resourceId && s.tenantId === tenantId)) {
      throw new DomainRuleError('RESOURCE_NOT_FOUND', 'Target seat not found in institution.', 404);
    }
  }

  state.resourceGovernance = state.resourceGovernance || [];
  const existingIdx = state.resourceGovernance.findIndex(
    (rg) =>
      rg.tenantId === tenantId &&
      rg.resourceType === input.resourceType &&
      rg.resourceId === input.resourceId
  );
  const current =
    existingIdx >= 0
      ? state.resourceGovernance[existingIdx]
      : getDefaultResourceGovernance(tenantId, input.resourceType, input.resourceId);

  if (
    typeof input.expectedVersion === 'number' &&
    existingIdx >= 0 &&
    current.version !== input.expectedVersion
  ) {
    throw new DomainRuleError(
      'CONCURRENT_MODIFICATION_CONFLICT',
      `Resource governance version mismatch: expected v${input.expectedVersion}, current is v${current.version}. Reload before saving.`,
      409
    );
  }

  const beforeRedacted = {
    visibility: current.visibility.policy,
    availability: current.availability.state,
    exclusivity: current.exclusivity.mode,
    reserved: current.reservation.reserved,
    version: current.version,
  };

  const nowIso = new Date().toISOString();
  const next: ResourceGovernanceRecord = {
    ...current,
    id: existingIdx >= 0 ? current.id : makeId('rg'),
    ownership: {
      ...current.ownership,
      ...(input.ownership || {}),
      ownerTenantId: tenantId, // Authoritative tenancy cannot be silently reassigned to another tenant
    },
    visibility: { ...current.visibility, ...(input.visibility || {}) },
    access: { ...current.access, ...(input.access || {}) },
    availability: { ...current.availability, ...(input.availability || {}) },
    reservation: { ...current.reservation, ...(input.reservation || {}) },
    exclusivity: { ...current.exclusivity, ...(input.exclusivity || {}) },
    version: existingIdx >= 0 ? current.version + 1 : 1,
    updatedAt: nowIso,
    updatedBy: actorUser.id,
  };

  if (existingIdx >= 0) {
    state.resourceGovernance[existingIdx] = next;
  } else {
    state.resourceGovernance.push(next);
  }

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'RESOURCE_GOVERNANCE_UPDATED',
    targetResource: `${input.resourceType}:${input.resourceId}`,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Updated ownership/visibility/availability (policy=${next.visibility.policy}, availability=${next.availability.state}).`,
    beforeStateRedacted: beforeRedacted,
    afterStateRedacted: {
      visibility: next.visibility.policy,
      availability: next.availability.state,
      exclusivity: next.exclusivity.mode,
      reserved: next.reservation.reserved,
      version: next.version,
    },
  });

  return next;
}

/**
 * Authoritative server-side check evaluating ownership, cross-tenant sharing agreements,
 * visibility policies, resource assignments, and role/building/org-unit scopes.
 * Visibility NEVER substitutes for security: hidden resources remain strictly protected.
 */
export function canUserAccessResource(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  resourceType: ResourceTargetType,
  resourceId: string,
  ownerTenantId: string,
  nowMs = Date.now(),
  requiredOperation: 'VIEW' | 'ALLOCATE' | 'INSPECT' = 'VIEW'
): { allowed: boolean; viaSharingAgreementId: string | null; reason: string } {
  // 1. Cross-tenant check: permitted ONLY if an active, non-expired, non-revoked sharing agreement exists for THIS exact resource and operation
  if (user.tenantId !== ownerTenantId) {
    if (user.canonicalRole === 'STUDENT') {
      return {
        allowed: false,
        viaSharingAgreementId: null,
        reason: 'Cross-tenant access denied: student accounts cannot inspect foreign institution resources.',
      };
    }
    const activeAgreement = (state.resourceSharingAgreements || []).find(
      (ag) =>
        ag.ownerTenantId === ownerTenantId &&
        ag.receivingTenantId === user.tenantId &&
        ag.resourceType === resourceType &&
        ag.resourceId === resourceId &&
        ag.status === 'ACTIVE' &&
        !ag.revokedAt &&
        Array.isArray(ag.allowedOperations) &&
        ag.allowedOperations.includes(requiredOperation) &&
        new Date(ag.effectiveStart).getTime() <= nowMs &&
        (!ag.effectiveEnd || new Date(ag.effectiveEnd).getTime() > nowMs)
    );
    if (!activeAgreement) {
      return {
        allowed: false,
        viaSharingAgreementId: null,
        reason: `Cross-tenant access denied: no active resource sharing agreement covers ${requiredOperation} on this resource.`,
      };
    }
    return {
      allowed: true,
      viaSharingAgreementId: activeAgreement.id,
      reason: `Authorized via active sharing agreement ${activeAgreement.id}.`,
    };
  }

  // 2. Chief Warden retains institutional administrative visibility over own-tenant resources
  if (user.canonicalRole === 'CHIEF_WARDEN') {
    return { allowed: true, viaSharingAgreementId: null, reason: 'Institutional Chief Warden scope.' };
  }

  const gov = getResourceGovernance(state, ownerTenantId, resourceType, resourceId);

  // 3. Explicit active resource assignment directly to user or their role
  const hasDirectAssignment = (state.resourceAssignments || []).some(
    (ra) =>
      ra.tenantId === ownerTenantId &&
      ra.resourceType === resourceType &&
      ra.resourceId === resourceId &&
      ra.status === 'ACTIVE' &&
      !ra.revokedAt &&
      new Date(ra.effectiveStart).getTime() <= nowMs &&
      (!ra.effectiveEnd || new Date(ra.effectiveEnd).getTime() > nowMs) &&
      ((ra.receivingEntityType === 'USER' && ra.receivingEntityId === user.id) ||
        (ra.receivingEntityType === 'ROLE' && ra.receivingEntityId === user.canonicalRole))
  );

  // 4. Staff-only access constraint
  if (gov.access.restrictedToStaffOnly && user.canonicalRole === 'STUDENT') {
    return {
      allowed: false,
      viaSharingAgreementId: null,
      reason: 'Resource is restricted to authorized institutional staff.',
    };
  }

  // 5. Explicit user allowlist check when access requires explicit match
  if (gov.access.requiresExplicitScopeMatch) {
    const explicitlyAllowed =
      gov.access.allowedUserIds.includes(user.id) || hasDirectAssignment;
    if (!explicitlyAllowed) {
      return {
        allowed: false,
        viaSharingAgreementId: null,
        reason: 'Resource requires explicit user assignment or allowlist authorization.',
      };
    }
  }

  // 6. Visibility policy enforcement
  const policy: ResourceVisibilityPolicy = gov.visibility.policy;
  if (policy === 'PRIVATE_ADMINISTRATIVE') {
    if (user.canonicalRole === 'HOSTEL_OFFICE' || hasDirectAssignment || gov.access.allowedUserIds.includes(user.id)) {
      return { allowed: true, viaSharingAgreementId: null, reason: 'Private administrative authorization matched.' };
    }
    return {
      allowed: false,
      viaSharingAgreementId: null,
      reason: 'Resource is PRIVATE_ADMINISTRATIVE and hidden from unauthorized roles.',
    };
  }

  if (policy === 'ROLE_RESTRICTED') {
    if (gov.visibility.allowedRoles.includes(user.canonicalRole) || hasDirectAssignment) {
      return { allowed: true, viaSharingAgreementId: null, reason: 'Role restriction satisfied.' };
    }
    return {
      allowed: false,
      viaSharingAgreementId: null,
      reason: `Role '${user.canonicalRole}' is not permitted under ROLE_RESTRICTED visibility policy.`,
    };
  }

  if (policy === 'BUILDING_ASSIGNMENT_ONLY') {
    const matchesBuilding =
      user.canonicalRole === 'HOSTEL_OFFICE' ||
      hasDirectAssignment ||
      (user.assignedBuildingId !== null &&
        (user.assignedBuildingId === resourceId ||
          gov.visibility.allowedBuildingIds.includes(user.assignedBuildingId)));
    if (!matchesBuilding) {
      return {
        allowed: false,
        viaSharingAgreementId: null,
        reason: 'Resource is scoped to assigned building staff only.',
      };
    }
  }

  if (policy === 'ORG_UNIT_ONLY') {
    const userOrgUnits = new Set(
      (state.orgMembershipEdges || [])
        .filter((e) => e.tenantId === ownerTenantId && e.memberUserId === user.id && e.active)
        .map((e) => e.orgUnitId)
    );
    const matchesOrgUnit =
      hasDirectAssignment ||
      gov.visibility.allowedOrgUnitIds.some((id) => userOrgUnits.has(id)) ||
      (gov.ownership.stewardOrgUnitId !== null && userOrgUnits.has(gov.ownership.stewardOrgUnitId));
    if (!matchesOrgUnit) {
      return {
        allowed: false,
        viaSharingAgreementId: null,
        reason: 'Resource is restricted to members of its assigned organizational unit.',
      };
    }
  }

  return { allowed: true, viaSharingAgreementId: null, reason: `Authorized under ${policy} policy.` };
}

export function createResourceAssignment(
  state: PlatformStateSnapshot,
  tenantId: string,
  actorUser: PlatformUser,
  input: {
    resourceType: ResourceTargetType;
    resourceId: string;
    receivingEntityType: ResourceAssignmentRecord['receivingEntityType'];
    receivingEntityId: string;
    receivingEntityName: string;
    effectiveStart?: string;
    effectiveEnd?: string | null;
    grantedPermissions?: PermissionKey[];
    requiresApproval?: boolean;
    notes?: string;
  }
): ResourceAssignmentRecord {
  if (actorUser.tenantId !== tenantId) {
    throw new DomainRuleError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant resource assignment rejected.', 403);
  }
  if (actorUser.canonicalRole !== 'CHIEF_WARDEN' && actorUser.canonicalRole !== 'HOSTEL_OFFICE') {
    throw new DomainRuleError('ASSIGNMENT_FORBIDDEN', 'Only institutional staff may assign resources.', 403);
  }
  const nowIso = new Date().toISOString();
  const effectiveStart = input.effectiveStart || nowIso;
  const effectiveEnd = input.effectiveEnd || null;
  if (effectiveEnd && new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
    throw new DomainRuleError('INVALID_DATE_RANGE', 'effectiveEnd must be after effectiveStart.', 400);
  }

  const requiresApproval = Boolean(input.requiresApproval && actorUser.canonicalRole !== 'CHIEF_WARDEN');
  const record: ResourceAssignmentRecord = {
    id: makeId('asgn'),
    tenantId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    assigningEntityType: 'USER',
    assigningEntityId: actorUser.id,
    receivingEntityType: input.receivingEntityType,
    receivingEntityId: input.receivingEntityId,
    receivingEntityName: input.receivingEntityName.trim() || input.receivingEntityId,
    effectiveStart,
    effectiveEnd,
    status: requiresApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
    grantedPermissions: input.grantedPermissions || [],
    requiresApproval,
    approvedByUserId: requiresApproval ? null : actorUser.id,
    approvedAt: requiresApproval ? null : nowIso,
    revokedByUserId: null,
    revokedAt: null,
    revocationReason: null,
    notes: String(input.notes || '').trim(),
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.resourceAssignments = state.resourceAssignments || [];
  state.resourceAssignments.unshift(record);

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'RESOURCE_ASSIGNMENT_CREATED',
    targetResource: `${record.resourceType}:${record.resourceId}`,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Assigned to ${record.receivingEntityType}:${record.receivingEntityName} (${record.status}).`,
    beforeStateRedacted: null,
    afterStateRedacted: {
      assignmentId: record.id,
      receivingEntityId: record.receivingEntityId,
      status: record.status,
      effectiveEnd: record.effectiveEnd,
    },
  });

  return record;
}

export function revokeResourceAssignment(
  state: PlatformStateSnapshot,
  tenantId: string,
  assignmentId: string,
  actorUser: PlatformUser,
  reason = ''
): ResourceAssignmentRecord {
  if (actorUser.tenantId !== tenantId) {
    throw new DomainRuleError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant revocation rejected.', 403);
  }
  if (actorUser.canonicalRole !== 'CHIEF_WARDEN' && actorUser.canonicalRole !== 'HOSTEL_OFFICE') {
    throw new DomainRuleError('ASSIGNMENT_REVOKE_FORBIDDEN', 'Only authorized institutional staff may revoke assignments.', 403);
  }
  const assignment = (state.resourceAssignments || []).find(
    (a) => a.id === assignmentId && a.tenantId === tenantId
  );
  if (!assignment) {
    throw new DomainRuleError('ASSIGNMENT_NOT_FOUND', `Resource assignment '${assignmentId}' not found.`, 404);
  }
  const prevStatus = assignment.status;
  const nowIso = new Date().toISOString();
  assignment.status = 'REVOKED';
  assignment.revokedByUserId = actorUser.id;
  assignment.revokedAt = nowIso;
  assignment.revocationReason = reason || 'Revoked by institutional governance.';
  assignment.version += 1;
  assignment.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'RESOURCE_ASSIGNMENT_REVOKED',
    targetResource: `${assignment.resourceType}:${assignment.resourceId}`,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: assignment.revocationReason,
    beforeStateRedacted: { status: prevStatus },
    afterStateRedacted: { status: 'REVOKED', assignmentId: assignment.id },
  });

  return assignment;
}

export function createResourceSharingAgreement(
  state: PlatformStateSnapshot,
  ownerTenantId: string,
  actorUser: PlatformUser,
  input: {
    receivingTenantId: string;
    resourceType: ResourceTargetType;
    resourceId: string;
    agreementTitle: string;
    purpose: string;
    allowedOperations: ('VIEW' | 'ALLOCATE' | 'INSPECT')[];
    effectiveStart?: string;
    effectiveEnd?: string | null;
    activateImmediately?: boolean;
  }
): ResourceSharingAgreement {
  if (actorUser.tenantId !== ownerTenantId || actorUser.canonicalRole !== 'CHIEF_WARDEN') {
    throw new DomainRuleError(
      'SHARING_AGREEMENT_FORBIDDEN',
      'Only the owning institution Chief Warden may establish inter-institutional sharing agreements.',
      403
    );
  }
  if (input.receivingTenantId === ownerTenantId) {
    throw new DomainRuleError('INVALID_SHARING_TARGET', 'Receiving institution must differ from owning institution.', 400);
  }
  const receiverTenant = state.tenants.find((t) => t.tenantId === input.receivingTenantId);
  if (!receiverTenant) {
    throw new DomainRuleError('RECEIVING_TENANT_NOT_FOUND', `Receiving institution '${input.receivingTenantId}' not found.`, 404);
  }

  const nowIso = new Date().toISOString();
  const agreement: ResourceSharingAgreement = {
    id: makeId('shr'),
    ownerTenantId,
    receivingTenantId: input.receivingTenantId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    agreementTitle: input.agreementTitle.trim(),
    purpose: input.purpose.trim(),
    allowedOperations: input.allowedOperations.length > 0 ? input.allowedOperations : ['VIEW'],
    effectiveStart: input.effectiveStart || nowIso,
    effectiveEnd: input.effectiveEnd || null,
    status: input.activateImmediately ? 'ACTIVE' : 'PROPOSED',
    approvedByOwnerUserId: actorUser.id,
    approvedByReceiverUserId: input.activateImmediately ? actorUser.id : null,
    revokedByUserId: null,
    revokedAt: null,
    revocationReason: null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.resourceSharingAgreements = state.resourceSharingAgreements || [];
  state.resourceSharingAgreements.unshift(agreement);

  // Mark resource exclusivity to allow controlled sharing while preserving authoritative ownership
  const gov = getResourceGovernance(state, ownerTenantId, input.resourceType, input.resourceId);
  upsertResourceGovernance(state, ownerTenantId, actorUser, {
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    exclusivity: { mode: 'SHARED_CONTROLLED', allowCrossTenantSharing: true },
    visibility: { ...gov.visibility, policy: 'EXPLICITLY_SHARED' },
  });

  appendAuditEvent(state, {
    tenantId: ownerTenantId,
    category: 'DATA_GOVERNANCE',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'RESOURCE_SHARING_AGREEMENT_CREATED',
    targetResource: `${input.resourceType}:${input.resourceId}`,
    organizationalScope: `TENANT:${ownerTenantId}->${input.receivingTenantId}`,
    outcome: 'SUCCESS',
    reason: `Agreement '${agreement.agreementTitle}' (${agreement.status}) granting [${agreement.allowedOperations.join(', ')}].`,
    beforeStateRedacted: null,
    afterStateRedacted: { agreementId: agreement.id, receivingTenantId: agreement.receivingTenantId, status: agreement.status },
  });

  return agreement;
}

export function revokeResourceSharingAgreement(
  state: PlatformStateSnapshot,
  tenantId: string,
  agreementId: string,
  actorUser: PlatformUser,
  reason = ''
): ResourceSharingAgreement {
  if (actorUser.canonicalRole !== 'CHIEF_WARDEN') {
    throw new DomainRuleError('SHARING_REVOKE_FORBIDDEN', 'Only a Chief Warden may revoke a sharing agreement.', 403);
  }
  const agreement = (state.resourceSharingAgreements || []).find(
    (ag) =>
      ag.id === agreementId &&
      (ag.ownerTenantId === tenantId || ag.receivingTenantId === tenantId)
  );
  if (!agreement) {
    throw new DomainRuleError('SHARING_AGREEMENT_NOT_FOUND', `Sharing agreement '${agreementId}' not found.`, 404);
  }
  const prevStatus = agreement.status;
  const nowIso = new Date().toISOString();
  agreement.status = 'REVOKED';
  agreement.revokedByUserId = actorUser.id;
  agreement.revokedAt = nowIso;
  agreement.revocationReason = reason || 'Sharing agreement revoked.';
  agreement.version += 1;
  agreement.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId: agreement.ownerTenantId,
    category: 'SECURITY_EVENT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'RESOURCE_SHARING_AGREEMENT_REVOKED',
    targetResource: `${agreement.resourceType}:${agreement.resourceId}`,
    organizationalScope: `TENANT:${agreement.ownerTenantId}->${agreement.receivingTenantId}`,
    outcome: 'SUCCESS',
    reason: agreement.revocationReason,
    beforeStateRedacted: { status: prevStatus },
    afterStateRedacted: { status: 'REVOKED', agreementId: agreement.id },
  });

  return agreement;
}

// ============================================================================
// 4. RESOURCE LIFECYCLE IMPACT ANALYSIS & SAFE TRANSITIONS
// ============================================================================

export interface ResourceDeactivationImpact {
  resourceType: ResourceTargetType;
  resourceId: string;
  hasBlockingImpacts: boolean;
  activeOccupants: Array<{ studentId: string; fullName: string; roomNumber: string; seatLabel: string }>;
  activeReservationsCount: number;
  assignedStaff: Array<{ userId: string; name: string; role: CanonicalRoleKey }>;
  activeResourceAssignmentsCount: number;
  activeSharingAgreementsCount: number;
  activeComplaintsOrTransfersCount: number;
  dependentFloorsCount: number;
  dependentRoomsCount: number;
}

export function analyzeResourceDeactivationImpact(
  state: PlatformStateSnapshot,
  tenantId: string,
  resourceType: ResourceTargetType,
  resourceId: string
): ResourceDeactivationImpact {
  const matchingSeats = state.seats.filter((s) => {
    if (s.tenantId !== tenantId) return false;
    if (resourceType === 'BUILDING') return s.buildingId === resourceId;
    if (resourceType === 'FLOOR') return s.floorId === resourceId;
    if (resourceType === 'ROOM') return s.roomId === resourceId;
    if (resourceType === 'SEAT') return s.id === resourceId;
    return false;
  });

  const activeOccupants = matchingSeats
    .filter((s) => s.status === 'OCCUPIED' && s.occupiedByStudentId)
    .map((s) => {
      const student = state.students.find((st) => st.id === s.occupiedByStudentId);
      return {
        studentId: s.occupiedByStudentId!,
        fullName: student?.fullName || s.occupiedByStudentId!,
        roomNumber: s.roomNumber,
        seatLabel: s.seatLabel,
      };
    });

  const activeReservationsCount = matchingSeats.filter((s) => s.status === 'RESERVED_HOLD').length;
  const assignedStaff =
    resourceType === 'BUILDING'
      ? state.users
          .filter((u) => u.tenantId === tenantId && u.active && u.assignedBuildingId === resourceId)
          .map((u) => ({ userId: u.id, name: u.name, role: u.canonicalRole }))
      : [];

  const activeResourceAssignmentsCount = (state.resourceAssignments || []).filter(
    (ra) =>
      ra.tenantId === tenantId &&
      ra.resourceType === resourceType &&
      ra.resourceId === resourceId &&
      ra.status === 'ACTIVE'
  ).length;

  const activeSharingAgreementsCount = (state.resourceSharingAgreements || []).filter(
    (ag) =>
      ag.ownerTenantId === tenantId &&
      ag.resourceType === resourceType &&
      ag.resourceId === resourceId &&
      ag.status === 'ACTIVE'
  ).length;

  const activeComplaintsOrTransfersCount =
    resourceType === 'BUILDING'
      ? state.complaints.filter(
          (c) =>
            c.tenantId === tenantId &&
            c.buildingId === resourceId &&
            c.status !== 'RESOLVED'
        ).length +
        state.roomChanges.filter(
          (rc) =>
            rc.tenantId === tenantId &&
            (rc.currentBuildingId === resourceId || rc.targetBuildingId === resourceId) &&
            rc.status === 'PENDING'
        ).length
      : 0;

  const dependentFloorsCount =
    resourceType === 'BUILDING'
      ? state.floors.filter((f) => f.tenantId === tenantId && f.buildingId === resourceId).length
      : 0;
  const dependentRoomsCount =
    resourceType === 'BUILDING'
      ? state.rooms.filter((r) => r.tenantId === tenantId && r.buildingId === resourceId).length
      : resourceType === 'FLOOR'
        ? state.rooms.filter((r) => r.tenantId === tenantId && r.floorId === resourceId).length
        : 0;

  return {
    resourceType,
    resourceId,
    hasBlockingImpacts:
      activeOccupants.length > 0 ||
      activeReservationsCount > 0 ||
      activeSharingAgreementsCount > 0,
    activeOccupants,
    activeReservationsCount,
    assignedStaff,
    activeResourceAssignmentsCount,
    activeSharingAgreementsCount,
    activeComplaintsOrTransfersCount,
    dependentFloorsCount,
    dependentRoomsCount,
  };
}

export function transitionBuildingLifecycle(
  state: PlatformStateSnapshot,
  tenantId: string,
  buildingId: string,
  targetState: BuildingLifecycleState,
  actorUser: PlatformUser,
  reason = ''
): { building: HostelBuilding; impact: ResourceDeactivationImpact } {
  if (actorUser.tenantId !== tenantId || actorUser.canonicalRole !== 'CHIEF_WARDEN') {
    throw new DomainRuleError(
      'LIFECYCLE_TRANSITION_FORBIDDEN',
      'Only the institution Chief Warden may execute building lifecycle transitions.',
      403
    );
  }
  const building = state.buildings.find((b) => b.id === buildingId && b.tenantId === tenantId);
  if (!building) {
    throw new DomainRuleError('BUILDING_NOT_FOUND', `Building '${buildingId}' not found.`, 404);
  }

  const impact = analyzeResourceDeactivationImpact(state, tenantId, 'BUILDING', buildingId);
  const isDestructive =
    targetState === 'INACTIVE' || targetState === 'RETIRED' || targetState === 'ARCHIVED';

  if (isDestructive && impact.hasBlockingImpacts) {
    throw new DomainRuleError(
      'RESOURCE_HAS_ACTIVE_DEPENDENCIES',
      `Cannot transition '${building.name}' to ${targetState}: ${impact.activeOccupants.length} active occupant(s), ${impact.activeReservationsCount} reservation(s), and ${impact.activeSharingAgreementsCount} active sharing agreement(s) must be resolved first.`,
      409
    );
  }

  const prevState = building.lifecycleState;
  building.lifecycleState = targetState;
  building.decisionReason = reason || `Transitioned to ${targetState} by ${actorUser.name}.`;
  building.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: `BUILDING_LIFECYCLE_${targetState}`,
    targetResource: `BUILDING:${buildingId}`,
    organizationalScope: `BUILDING:${buildingId}`,
    outcome: 'SUCCESS',
    reason: building.decisionReason,
    beforeStateRedacted: { lifecycleState: prevState },
    afterStateRedacted: { lifecycleState: targetState, assignedStaffCount: impact.assignedStaff.length },
  });

  return { building, impact };
}

// ============================================================================
// 5. HIERARCHICAL POLICY INHERITANCE & OVERRIDES
// ============================================================================

export const PLATFORM_SECURITY_INVARIANTS: readonly PolicyDefinitionNode[] = [
  {
    id: 'pol_invariant_tenant_isolation',
    tenantId: PLATFORM_TENANT_ID,
    scopeLevel: 'PLATFORM',
    targetId: PLATFORM_TENANT_ID,
    policyKey: 'security.enforceTenantIsolation',
    value: true,
    inheritable: true,
    overridable: false,
    immutableSecurityInvariant: true,
    allowedOverrideRoles: [],
    requiresApproval: false,
    approvedByUserId: null,
    status: 'ACTIVE',
    conflictResolution: 'PLATFORM_INVARIANT_ALWAYS_WINS',
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'platform_constitution',
  },
  {
    id: 'pol_invariant_20_15_5',
    tenantId: PLATFORM_TENANT_ID,
    scopeLevel: 'PLATFORM',
    targetId: PLATFORM_TENANT_ID,
    policyKey: 'security.allocationRule20155',
    value: true,
    inheritable: true,
    overridable: false,
    immutableSecurityInvariant: true,
    allowedOverrideRoles: [],
    requiresApproval: false,
    approvedByUserId: null,
    status: 'ACTIVE',
    conflictResolution: 'PLATFORM_INVARIANT_ALWAYS_WINS',
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'platform_constitution',
  },
  {
    id: 'pol_invariant_server_auth',
    tenantId: PLATFORM_TENANT_ID,
    scopeLevel: 'PLATFORM',
    targetId: PLATFORM_TENANT_ID,
    policyKey: 'security.requireServerSideAuthorization',
    value: true,
    inheritable: true,
    overridable: false,
    immutableSecurityInvariant: true,
    allowedOverrideRoles: [],
    requiresApproval: false,
    approvedByUserId: null,
    status: 'ACTIVE',
    conflictResolution: 'PLATFORM_INVARIANT_ALWAYS_WINS',
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'platform_constitution',
  },
];

const SCOPE_PRECEDENCE: Record<PolicyScopeLevel, number> = {
  PLATFORM: 0,
  INSTITUTION: 1,
  CAMPUS: 2,
  ORG_UNIT: 3,
  BUILDING: 4,
  FLOOR: 5,
  ROOM: 6,
};

export function upsertPolicyNode(
  state: PlatformStateSnapshot,
  tenantId: string,
  actorUser: PlatformUser,
  input: {
    scopeLevel: PolicyScopeLevel;
    targetId: string;
    policyKey: string;
    value: string | number | boolean;
    inheritable?: boolean;
    overridable?: boolean;
    allowedOverrideRoles?: CanonicalRoleKey[];
    requiresApproval?: boolean;
    conflictResolution?: PolicyDefinitionNode['conflictResolution'];
    expectedVersion?: number;
  }
): PolicyDefinitionNode {
  if (actorUser.tenantId !== tenantId) {
    throw new DomainRuleError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant policy change rejected.', 403);
  }
  if (input.scopeLevel === 'PLATFORM') {
    throw new DomainRuleError('PLATFORM_POLICY_FORBIDDEN', 'Institutional staff cannot modify PLATFORM-level policies.', 403);
  }

  const policyKey = input.policyKey.trim();
  const invariant = PLATFORM_SECURITY_INVARIANTS.find((p) => p.policyKey === policyKey);
  if (invariant || policyKey.startsWith('security.')) {
    throw new DomainRuleError(
      'SECURITY_INVARIANT_IMMUTABLE',
      `Security invariant '${policyKey}' cannot be overridden by institutional configuration.`,
      403
    );
  }

  state.policyNodes = state.policyNodes || [];
  // Check parent policies for overridable & allowedOverrideRoles constraints
  const targetRank = SCOPE_PRECEDENCE[input.scopeLevel];
  const higherPolicies = state.policyNodes.filter(
    (p) =>
      p.tenantId === tenantId &&
      p.policyKey === policyKey &&
      p.status === 'ACTIVE' &&
      SCOPE_PRECEDENCE[p.scopeLevel] < targetRank
  );
  for (const parentPolicy of higherPolicies) {
    if (!parentPolicy.overridable) {
      throw new DomainRuleError(
        'POLICY_OVERRIDE_NOT_ALLOWED',
        `Policy '${policyKey}' is locked at ${parentPolicy.scopeLevel} level and cannot be overridden at ${input.scopeLevel} level.`,
        403
      );
    }
    if (
      parentPolicy.allowedOverrideRoles.length > 0 &&
      !parentPolicy.allowedOverrideRoles.includes(actorUser.canonicalRole)
    ) {
      throw new DomainRuleError(
        'POLICY_OVERRIDE_ROLE_FORBIDDEN',
        `Role '${actorUser.canonicalRole}' is not permitted to override '${policyKey}' (allowed: ${parentPolicy.allowedOverrideRoles.join(', ')}).`,
        403
      );
    }
  }

  if (
    actorUser.canonicalRole !== 'CHIEF_WARDEN' &&
    actorUser.canonicalRole !== 'HOSTEL_OFFICE' &&
    actorUser.canonicalRole !== 'WARDEN'
  ) {
    throw new DomainRuleError('POLICY_WRITE_FORBIDDEN', 'Insufficient role authority to set institutional policies.', 403);
  }

  const existingIdx = state.policyNodes.findIndex(
    (p) =>
      p.tenantId === tenantId &&
      p.scopeLevel === input.scopeLevel &&
      p.targetId === input.targetId &&
      p.policyKey === policyKey
  );
  const existing = existingIdx >= 0 ? state.policyNodes[existingIdx] : null;
  if (typeof input.expectedVersion === 'number' && existing && existing.version !== input.expectedVersion) {
    throw new DomainRuleError(
      'CONCURRENT_MODIFICATION_CONFLICT',
      `Policy '${policyKey}' version conflict: expected v${input.expectedVersion}, actual v${existing.version}.`,
      409
    );
  }

  const parentRequiresApproval = higherPolicies.some((p) => p.requiresApproval);
  const needsApproval =
    (Boolean(input.requiresApproval) || parentRequiresApproval) &&
    actorUser.canonicalRole !== 'CHIEF_WARDEN';

  const nowIso = new Date().toISOString();
  const next: PolicyDefinitionNode = {
    id: existing ? existing.id : makeId('pol'),
    tenantId,
    scopeLevel: input.scopeLevel,
    targetId: input.targetId,
    policyKey,
    value: input.value,
    inheritable: input.inheritable ?? true,
    overridable: input.overridable ?? true,
    immutableSecurityInvariant: false,
    allowedOverrideRoles: input.allowedOverrideRoles ?? ['CHIEF_WARDEN', 'WARDEN'],
    requiresApproval: input.requiresApproval ?? false,
    approvedByUserId: needsApproval ? null : actorUser.id,
    status: needsApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
    conflictResolution: input.conflictResolution || 'CHILD_WINS_IF_AUTHORIZED',
    version: existing ? existing.version + 1 : 1,
    updatedAt: nowIso,
    updatedBy: actorUser.id,
  };

  if (existingIdx >= 0) {
    state.policyNodes[existingIdx] = next;
  } else {
    state.policyNodes.push(next);
  }

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'HIERARCHICAL_POLICY_UPDATED',
    targetResource: `${input.scopeLevel}:${input.targetId}:${policyKey}`,
    organizationalScope: `${input.scopeLevel}:${input.targetId}`,
    outcome: 'SUCCESS',
    reason: `Set ${policyKey}=${String(next.value)} (${next.status}, v${next.version}).`,
    beforeStateRedacted: existing ? { value: existing.value, version: existing.version } : null,
    afterStateRedacted: { value: next.value, status: next.status, version: next.version },
  });

  return next;
}

export interface ResolvedEffectivePolicy {
  policyKey: string;
  effectiveValue: string | number | boolean;
  sourceScopeLevel: PolicyScopeLevel;
  sourceTargetId: string;
  inherited: boolean;
  overridden: boolean;
  immutableSecurityInvariant: boolean;
  conflictResolution: PolicyDefinitionNode['conflictResolution'];
  lineage: Array<{
    scopeLevel: PolicyScopeLevel;
    targetId: string;
    value: string | number | boolean;
    overridable: boolean;
  }>;
}

export function resolveEffectivePolicies(
  state: PlatformStateSnapshot,
  tenantId: string,
  chain: Array<{ scopeLevel: PolicyScopeLevel; targetId: string }>
): ResolvedEffectivePolicy[] {
  const baseChain: Array<{ scopeLevel: PolicyScopeLevel; targetId: string }> = [
    { scopeLevel: 'PLATFORM', targetId: PLATFORM_TENANT_ID },
    { scopeLevel: 'INSTITUTION', targetId: tenantId },
    ...chain.filter((c) => c.scopeLevel !== 'PLATFORM' && c.scopeLevel !== 'INSTITUTION'),
  ];
  const fullChain = [...baseChain].sort(
    (a, b) => SCOPE_PRECEDENCE[a.scopeLevel] - SCOPE_PRECEDENCE[b.scopeLevel]
  );

  const allNodes: PolicyDefinitionNode[] = [
    ...PLATFORM_SECURITY_INVARIANTS,
    ...(state.policyNodes || []).filter((p) => p.tenantId === tenantId && p.status === 'ACTIVE'),
  ];

  const matchingByKey = new Map<string, PolicyDefinitionNode[]>();
  for (const step of fullChain) {
    for (const node of allNodes) {
      if (node.scopeLevel === step.scopeLevel && node.targetId === step.targetId) {
        const list = matchingByKey.get(node.policyKey) || [];
        list.push(node);
        matchingByKey.set(node.policyKey, list);
      }
    }
  }

  const targetLeaf = fullChain[fullChain.length - 1];
  const resolved: ResolvedEffectivePolicy[] = [];

  for (const [policyKey, nodes] of matchingByKey.entries()) {
    const ordered = nodes.sort((a, b) => SCOPE_PRECEDENCE[a.scopeLevel] - SCOPE_PRECEDENCE[b.scopeLevel]);
    let winner = ordered[0];
    for (let i = 1; i < ordered.length; i++) {
      const candidate = ordered[i];
      if (winner.immutableSecurityInvariant) {
        break;
      }
      if (!winner.overridable) {
        break;
      }
      if (!winner.inheritable && candidate.scopeLevel !== winner.scopeLevel) {
        winner = candidate;
        continue;
      }
      if (winner.conflictResolution === 'MOST_RESTRICTIVE_WINS') {
        if (typeof winner.value === 'boolean' && typeof candidate.value === 'boolean') {
          if (candidate.value === false) winner = candidate;
        } else if (typeof winner.value === 'number' && typeof candidate.value === 'number') {
          if (candidate.value < winner.value) winner = candidate;
        } else {
          winner = candidate;
        }
      } else {
        winner = candidate;
      }
    }

    resolved.push({
      policyKey,
      effectiveValue: winner.value,
      sourceScopeLevel: winner.scopeLevel,
      sourceTargetId: winner.targetId,
      inherited: winner.scopeLevel !== targetLeaf.scopeLevel || winner.targetId !== targetLeaf.targetId,
      overridden: ordered.length > 1 && winner.id !== ordered[0].id,
      immutableSecurityInvariant: winner.immutableSecurityInvariant,
      conflictResolution: winner.conflictResolution,
      lineage: ordered.map((n) => ({
        scopeLevel: n.scopeLevel,
        targetId: n.targetId,
        value: n.value,
        overridable: n.overridable,
      })),
    });
  }

  return resolved.sort((a, b) => a.policyKey.localeCompare(b.policyKey));
}

// ============================================================================
// 6. TEMPORARY AUTHORITY & DELEGATION ENGINE (SUBSET, NON-CIRCULAR, EXPIRING)
// ============================================================================

export function getUserBasePermissions(state: PlatformStateSnapshot, user: PlatformUser): PermissionKey[] {
  return computeEffectivePermissionsForUser(state, user);
}

export function getActiveDelegatedPermissions(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  nowMs = Date.now()
): { permissions: PermissionKey[]; activeDelegations: TemporaryDelegationRecord[] } {
  const activeDelegations = (state.temporaryDelegations || []).filter((d) => {
    if (d.tenantId !== user.tenantId || d.delegateUserId !== user.id) return false;
    if (d.status !== 'ACTIVE' || d.revokedAt) return false;
    const startMs = new Date(d.effectiveStart).getTime();
    const endMs = new Date(d.effectiveEnd).getTime();
    if (nowMs < startMs || nowMs >= endMs) return false;
    // Also verify delegator is still active (no stale delegation after delegator revocation!)
    const delegator = state.users.find((u) => u.id === d.delegatorUserId && u.tenantId === user.tenantId);
    return Boolean(delegator && delegator.active);
  });

  const permSet = new Set<PermissionKey>();
  for (const d of activeDelegations) {
    const delegator = state.users.find((u) => u.id === d.delegatorUserId && u.tenantId === user.tenantId);
    if (!delegator) continue;
    const delegatorPerms = new Set(getUserBasePermissions(state, delegator));
    for (const p of d.grantedPermissions) {
      if (delegatorPerms.has(p)) permSet.add(p);
    }
  }

  return { permissions: Array.from(permSet), activeDelegations };
}

export function createTemporaryDelegation(
  state: PlatformStateSnapshot,
  tenantId: string,
  delegatorUser: PlatformUser,
  input: {
    delegateUserId: string;
    grantedPermissions: PermissionKey[];
    scopeType: TemporaryDelegationRecord['scopeType'];
    scopeTargetId?: string | null;
    reason: string;
    effectiveStart?: string;
    effectiveEnd: string;
  }
): TemporaryDelegationRecord {
  if (delegatorUser.tenantId !== tenantId) {
    throw new DomainRuleError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant delegation rejected.', 403);
  }
  if (delegatorUser.id === input.delegateUserId) {
    throw new DomainRuleError('SELF_DELEGATION_FORBIDDEN', 'Cannot delegate authority to yourself.', 400);
  }
  const delegateUser = state.users.find(
    (u) => u.id === input.delegateUserId && u.tenantId === tenantId && u.active
  );
  if (!delegateUser) {
    throw new DomainRuleError('DELEGATE_NOT_FOUND', `Active institutional user '${input.delegateUserId}' not found.`, 404);
  }
  if (delegateUser.canonicalRole === 'STUDENT') {
    throw new DomainRuleError('DELEGATE_ROLE_FORBIDDEN', 'Operational administrative authority cannot be delegated to a student.', 403);
  }

  const nowMs = Date.now();
  const effectiveStart = input.effectiveStart || new Date(nowMs).toISOString();
  const startMs = new Date(effectiveStart).getTime();
  const endMs = new Date(input.effectiveEnd).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new DomainRuleError('INVALID_DELEGATION_WINDOW', 'Delegation effectiveEnd must be a valid timestamp after effectiveStart.', 400);
  }

  // Enforce strict subset: delegator cannot grant permissions they do not hold
  const delegatorPerms = new Set(getUserBasePermissions(state, delegatorUser));
  const unauthorizedPerms = input.grantedPermissions.filter((p) => !delegatorPerms.has(p));
  if (unauthorizedPerms.length > 0 || input.grantedPermissions.length === 0) {
    throw new DomainRuleError(
      'DELEGATION_EXCEEDS_AUTHORITY',
      `Delegator cannot grant permissions outside their own authority: ${unauthorizedPerms.join(', ') || 'empty permission list'}.`,
      403
    );
  }

  // Enforce building scope containment for building-scoped delegators (e.g., Warden)
  if (
    delegatorUser.assignedBuildingId &&
    input.scopeTargetId &&
    input.scopeTargetId !== delegatorUser.assignedBuildingId
  ) {
    throw new DomainRuleError(
      'DELEGATION_SCOPE_EXCEEDED',
      `Delegator is scoped to building '${delegatorUser.assignedBuildingId}' and cannot delegate authority on '${input.scopeTargetId}'.`,
      403
    );
  }

  // Detect circular delegation (A -> B -> ... -> A)
  const activeEdges = (state.temporaryDelegations || []).filter(
    (d) =>
      d.tenantId === tenantId &&
      d.status === 'ACTIVE' &&
      !d.revokedAt &&
      new Date(d.effectiveEnd).getTime() > nowMs
  );
  const visited = new Set<string>([input.delegateUserId]);
  const queue = [input.delegateUserId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const edge of activeEdges) {
      if (edge.delegatorUserId === curr) {
        if (edge.delegateUserId === delegatorUser.id) {
          throw new DomainRuleError(
            'CIRCULAR_DELEGATION',
            `Circular delegation detected between ${delegatorUser.name} and ${delegateUser.name}.`,
            409
          );
        }
        if (!visited.has(edge.delegateUserId)) {
          visited.add(edge.delegateUserId);
          queue.push(edge.delegateUserId);
        }
      }
    }
  }

  const record: TemporaryDelegationRecord = {
    id: makeId('del'),
    tenantId,
    delegatorUserId: delegatorUser.id,
    delegatorName: delegatorUser.name,
    delegatorRole: delegatorUser.canonicalRole,
    delegateUserId: delegateUser.id,
    delegateName: delegateUser.name,
    delegateRole: delegateUser.canonicalRole,
    grantedPermissions: Array.from(new Set(input.grantedPermissions)),
    scopeType: input.scopeType,
    scopeTargetId: input.scopeTargetId ?? delegatorUser.assignedBuildingId ?? null,
    reason: String(input.reason || '').trim() || 'Temporary operational coverage.',
    effectiveStart,
    effectiveEnd: input.effectiveEnd,
    status: 'ACTIVE',
    revokedByUserId: null,
    revokedAt: null,
    revocationReason: null,
    createdAt: new Date(nowMs).toISOString(),
  };

  state.temporaryDelegations = state.temporaryDelegations || [];
  state.temporaryDelegations.unshift(record);

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: delegatorUser.id,
    actorName: delegatorUser.name,
    actorRole: delegatorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'TEMPORARY_DELEGATION_GRANTED',
    targetResource: `USER:${delegateUser.id}`,
    organizationalScope: `${record.scopeType}:${record.scopeTargetId || tenantId}`,
    outcome: 'SUCCESS',
    reason: `Delegated [${record.grantedPermissions.join(', ')}] to ${delegateUser.name} until ${record.effectiveEnd}.`,
    beforeStateRedacted: null,
    afterStateRedacted: { delegationId: record.id, grantedPermissions: record.grantedPermissions, effectiveEnd: record.effectiveEnd },
  });

  return record;
}

export function revokeTemporaryDelegation(
  state: PlatformStateSnapshot,
  tenantId: string,
  delegationId: string,
  actorUser: PlatformUser,
  reason = ''
): TemporaryDelegationRecord {
  const delegation = (state.temporaryDelegations || []).find(
    (d) => d.id === delegationId && d.tenantId === tenantId
  );
  if (!delegation) {
    throw new DomainRuleError('DELEGATION_NOT_FOUND', `Temporary delegation '${delegationId}' not found.`, 404);
  }
  if (
    actorUser.tenantId !== tenantId ||
    (actorUser.canonicalRole !== 'CHIEF_WARDEN' && actorUser.id !== delegation.delegatorUserId)
  ) {
    throw new DomainRuleError('DELEGATION_REVOKE_FORBIDDEN', 'Only the delegator or Chief Warden may revoke this delegation.', 403);
  }

  const prevStatus = delegation.status;
  const nowIso = new Date().toISOString();
  delegation.status = 'REVOKED';
  delegation.revokedByUserId = actorUser.id;
  delegation.revokedAt = nowIso;
  delegation.revocationReason = reason || 'Revoked immediately.';

  appendAuditEvent(state, {
    tenantId,
    category: 'SECURITY_EVENT',
    actorUserId: actorUser.id,
    actorName: actorUser.name,
    actorRole: actorUser.canonicalRole,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'TEMPORARY_DELEGATION_REVOKED',
    targetResource: `DELEGATION:${delegation.id}`,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: delegation.revocationReason,
    beforeStateRedacted: { status: prevStatus },
    afterStateRedacted: { status: 'REVOKED' },
  });

  return delegation;
}

// ============================================================================
// 7. DEVELOPER ONBOARDING CONFIGURATION TEMPLATES
// ============================================================================

export function createOnboardingTemplate(
  state: PlatformStateSnapshot,
  developerActor: { userId: string; name: string },
  input: Omit<OnboardingTemplate, 'id' | 'templateVersion' | 'createdByDeveloperId' | 'createdAt' | 'updatedAt'> & {
    id?: string;
  }
): OnboardingTemplate {
  const nowIso = new Date().toISOString();
  state.onboardingTemplates = state.onboardingTemplates || [];
  const existing = input.id
    ? state.onboardingTemplates.find((t) => t.id === input.id)
    : null;

  const template: OnboardingTemplate = {
    ...input,
    id: existing ? existing.id : makeId('tpl'),
    templateVersion: existing ? existing.templateVersion + 1 : 1,
    createdByDeveloperId: developerActor.userId,
    createdAt: existing ? existing.createdAt : nowIso,
    updatedAt: nowIso,
  };

  if (existing) {
    const idx = state.onboardingTemplates.findIndex((t) => t.id === existing.id);
    state.onboardingTemplates[idx] = template;
  } else {
    state.onboardingTemplates.unshift(template);
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actorUserId: developerActor.userId,
    actorName: developerActor.name,
    actorRole: 'DEVELOPER_OBSERVER',
    actingAuthority: 'PLATFORM_DEVELOPER',
    action: existing ? 'ONBOARDING_TEMPLATE_UPDATED' : 'ONBOARDING_TEMPLATE_CREATED',
    targetResource: template.id,
    organizationalScope: 'PLATFORM',
    outcome: 'SUCCESS',
    reason: `Saved onboarding template '${template.name}' (v${template.templateVersion}).`,
    beforeStateRedacted: existing ? { templateVersion: existing.templateVersion } : null,
    afterStateRedacted: { templateId: template.id, templateVersion: template.templateVersion },
  });

  return template;
}

export function sendSeparatedNotification(
  state: PlatformStateSnapshot,
  params: {
    tenantId: string;
    channelBoundary: 'INSTITUTIONAL_OPERATIONAL' | 'PLATFORM_DEVELOPER_NOTICE';
    sentByBoundary: 'INSTITUTION' | 'PLATFORM_DEVELOPER';
    actorUserId: string;
    actorName: string;
    actorRole: string;
    actingAuthority: ActingAuthorityType;
    recipientRole: CanonicalRoleKey | 'ALL';
    title: string;
    message: string;
    eventType?: string;
  }
) {
  const nowIso = new Date().toISOString();
  const notification = {
    id: makeId('ntf'),
    tenantId: params.tenantId,
    recipientStudentId: null,
    recipientRole: params.recipientRole,
    channelBoundary: params.channelBoundary,
    sentByBoundary: params.sentByBoundary,
    eventType: params.eventType || (params.sentByBoundary === 'PLATFORM_DEVELOPER' ? 'PLATFORM_NOTICE' : 'INSTITUTIONAL_NOTICE'),
    title: params.title.trim(),
    message: params.message.trim(),
    linkedResourceId: params.tenantId,
    createdAt: nowIso,
    read: false,
  };
  state.notifications.unshift(notification);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: params.sentByBoundary === 'PLATFORM_DEVELOPER' ? 'DEVELOPER_ACTIVITY' : 'INSTITUTIONAL_AUDIT',
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    actorRole: params.actorRole,
    actingAuthority: params.actingAuthority,
    action: params.sentByBoundary === 'PLATFORM_DEVELOPER' ? 'PLATFORM_NOTIFICATION_SENT' : 'INSTITUTIONAL_NOTIFICATION_SENT',
    targetResource: notification.id,
    organizationalScope: params.tenantId === PLATFORM_TENANT_ID ? 'PLATFORM' : `TENANT:${params.tenantId}`,
    outcome: 'SUCCESS',
    reason: `Dispatched '${notification.title}' to ${notification.recipientRole} via ${notification.channelBoundary}.`,
    beforeStateRedacted: null,
    afterStateRedacted: { notificationId: notification.id, channelBoundary: notification.channelBoundary },
  });

  return notification;
}
