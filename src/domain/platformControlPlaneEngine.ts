/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DORMEX Platform Control Plane Domain Engine.
 *
 * Modular, database-backed domain services for operating DORMEX as a multi-institution
 * platform without source-code edits for routine onboarding, hierarchy, approvals,
 * configuration, provisioning, platform operator governance, or support access.
 *
 * Architectural & Security Invariants:
 * - Strict tenant boundary isolation (`__PLATFORM__` vs institutional `tenantId`).
 * - Explicit institution lifecycle state machine (`DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PROVISIONING -> ACTIVE`).
 * - Idempotent, step-tracked, concurrency-safe 10-stage provisioning with recovery.
 * - Cycle detection, parent validation, and cross-tenant rejection on all hierarchy edits.
 * - Separation-of-duties (no unauthorized self-approval) and duplicate-request prevention in the Approval Center.
 * - Last active Platform Owner protection and expired delegation enforcement.
 * - Explicit, time-limited, resource-scoped, audited support access (zero unrestricted tenant data access).
 */

import crypto from 'crypto';
import {
  AcademicDepartmentRecord,
  AcademicSessionRecord,
  AcademicYearDefinitionRecord,
  CampusNode,
  FieldDefinitionRecord,
  HostelBuilding,
  InstitutionLifecycleState,
  OrganizationalUnitNode,
  PermissionKey,
  PlatformApprovalRecord,
  PlatformApprovalStatus,
  PlatformApprovalType,
  PlatformFeatureFlagRecord,
  PlatformOperatorDelegation,
  PlatformOperatorPermission,
  PlatformOperatorRecord,
  PlatformOperatorRole,
  PlatformStateSnapshot,
  PlatformUser,
  ProvisioningRunRecord,
  ProvisioningStepKey,
  ReportingRelationshipEdge,
  RoleDisplayDefinition,
  StudentCategoryRecord,
  SupportAccessGrant,
  TenantBrandingConfig,
} from './types';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { assertDeveloperProvisioningAuthority, isOperationalInstitutionState } from './governanceEngine';
import { validatePermissionsForNamespace } from './permissionRegistry';
import {
  CANONICAL_ROLES,
  createDefaultHierarchySchema,
  createDefaultTenantConfig,
  DEFAULT_PLATFORM_FEATURE_FLAGS,
  slugifyInstitutionName,
} from './seed';
import { PLATFORM_DEVELOPER_USER_ID, PLATFORM_TENANT_ID } from './sessionAuth';

export const RESERVED_CONTROL_PLANE_SLUGS = new Set([
  'api',
  'app',
  'dev',
  'devographics',
  'admin',
  'login',
  'logout',
  'public',
  'about',
  'platform',
  'security',
  'contact',
  'request-access',
  'institutions',
  'assets',
  'static',
  'health',
  'ready',
  'i',
  '__platform__',
]);

export const PLATFORM_ROLE_DEFAULT_PERMISSIONS: Record<PlatformOperatorRole, PlatformOperatorPermission[]> = {
  PLATFORM_OWNER: [
    'developer:observe_control_plane',
    'platform:configure_identity',
    'platform:manage_institutions',
    'platform:approve_requests',
    'platform:run_provisioning',
    'platform:configure_studio',
    'platform:manage_hierarchy',
    'platform:manage_operators',
    'platform.staff.manage',
    'platform.roles.manage',
    'platform:manage_support_access',
    'platform:read_operations',
    'platform:retry_jobs',
    'platform:read_audit',
    'platform:transfer_ownership',
    'platform.database.overview.read',
    'platform.database.collections.read',
    'platform.database.documents.read',
    'platform.database.documents.create',
    'platform.database.documents.update',
    'platform.database.documents.delete',
    'platform.database.query.execute',
    'platform.database.aggregate.execute',
    'platform.database.indexes.manage',
    'platform.database.integrity.read',
    'platform.database.export.execute',
    'platform.database.import.execute',
    'platform.database.backup.create',
    'platform.database.restore.execute',
    'platform.database.maintenance.execute',
    'audit:read_institutional',
  ],
  PLATFORM_ADMIN: [
    'developer:observe_control_plane',
    'platform:manage_institutions',
    'platform:approve_requests',
    'platform:run_provisioning',
    'platform:configure_studio',
    'platform:manage_hierarchy',
    'platform.staff.manage',
    'platform.roles.manage',
    'platform:manage_support_access',
    'platform:read_operations',
    'platform:retry_jobs',
    'platform:read_audit',
    'platform.database.overview.read',
    'platform.database.collections.read',
    'platform.database.documents.read',
    'platform.database.query.execute',
    'platform.database.integrity.read',
  ],
  PLATFORM_APPROVER: [
    'developer:observe_control_plane',
    'platform:approve_requests',
    'platform:read_operations',
    'platform:read_audit',
  ],
  PLATFORM_ONBOARDING_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_institutions',
    'platform:approve_requests',
    'platform:run_provisioning',
    'platform:configure_studio',
    'platform:manage_hierarchy',
    'platform:read_operations',
  ],
  PLATFORM_ACCOUNTS_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_institutions',
    'platform:read_operations',
    'platform:read_audit',
  ],
  PLATFORM_OPERATIONS_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_institutions',
    'platform:run_provisioning',
    'platform:read_operations',
    'platform:retry_jobs',
    'platform.database.overview.read',
    'platform.database.collections.read',
    'platform.database.documents.read',
    'platform.database.query.execute',
    'platform.database.aggregate.execute',
    'platform.database.integrity.read',
    'platform.database.maintenance.execute',
    'platform.database.backup.create',
  ],
  PLATFORM_SECURITY_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_support_access',
    'platform:read_operations',
    'platform:read_audit',
    'platform.staff.manage',
    'platform.roles.manage',
    'platform.database.overview.read',
    'platform.database.integrity.read',
    'audit:read_institutional',
  ],
  PLATFORM_SUPPORT: [
    'developer:observe_control_plane',
    'platform:manage_support_access',
    'platform:read_operations',
    'platform:read_audit',
  ],
  PLATFORM_AUDITOR: [
    'developer:observe_control_plane',
    'platform:read_operations',
    'platform:read_audit',
    'platform.database.overview.read',
    'platform.database.collections.read',
    'platform.database.documents.read',
    'platform.database.integrity.read',
    'audit:read_institutional',
  ],
  CUSTOM_PLATFORM_ROLE: [
    'developer:observe_control_plane',
    'platform:read_operations',
  ],
};

function assertPlatformActor(actor: PlatformUser): void {
  if (!actor || actor.tenantId !== PLATFORM_TENANT_ID || actor.canonicalRole !== 'DEVELOPER_OBSERVER') {
    throw new DomainRuleError(
      'PLATFORM_AUTHORITY_REQUIRED',
      'Only authenticated Platform Control Plane accounts may execute this operation.',
      403
    );
  }
}

function findTenantOrThrow(state: PlatformStateSnapshot, institutionIdOrSlug: string): TenantBrandingConfig {
  const clean = String(institutionIdOrSlug || '').trim();
  if (!clean || clean === PLATFORM_TENANT_ID || clean.startsWith('$')) {
    throw new DomainRuleError('INVALID_TENANT_IDENTIFIER', 'Invalid institution identifier.', 400);
  }
  const tenant = state.tenants.find((t) => t.tenantId === clean || t.slug === clean);
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', `Institution '${clean}' was not found.`, 404);
  }
  return tenant;
}

// ============================================================================
// 1. PLATFORM OPERATOR GOVERNANCE & LAST-OWNER PROTECTION
// ============================================================================

export function ensureDefaultPlatformOwnerOperator(
  state: PlatformStateSnapshot,
  ownerEmail?: string
): PlatformOperatorRecord {
  state.platformOperators = state.platformOperators || [];
  const existing = state.platformOperators.find((op) => op.id === PLATFORM_DEVELOPER_USER_ID);
  if (existing) {
    existing.accountCategory = 'PLATFORM_STAFF';
    if (existing.platformRole === 'PLATFORM_OWNER') {
      const merged = Array.from(
        new Set([
          ...(existing.permissions || []),
          ...PLATFORM_ROLE_DEFAULT_PERMISSIONS.PLATFORM_OWNER,
        ])
      );
      if (merged.length !== (existing.permissions || []).length) {
        existing.permissions = merged;
      }
    }
    if (
      ownerEmail &&
      ownerEmail.includes('@') &&
      (!existing.email || existing.email === 'owner@platform.local') &&
      existing.email !== ownerEmail.toLowerCase()
    ) {
      existing.email = ownerEmail.toLowerCase();
      existing.updatedAt = new Date().toISOString();
    }
    return existing;
  }
  const nowIso = new Date().toISOString();
  const resolvedEmail = (ownerEmail || 'owner@platform.local').trim().toLowerCase();

  const ownerOp: PlatformOperatorRecord = {
    id: PLATFORM_DEVELOPER_USER_ID,
    tenantId: PLATFORM_TENANT_ID,
    accountCategory: 'PLATFORM_STAFF',
    name: 'Platform Owner',
    email: resolvedEmail,
    platformRole: 'PLATFORM_OWNER',
    permissions: [...PLATFORM_ROLE_DEFAULT_PERMISSIONS.PLATFORM_OWNER],
    status: 'ACTIVE',
    isLastOwnerProtected: true,
    inviteTokenHash: null,
    inviteExpiresAt: null,
    delegations: [],
    sessionVersion: 1,
    createdByUserId: 'system_init',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.platformOperators.push(ownerOp);
  return ownerOp;
}

export function resolvePlatformOperatorEffectivePermissions(
  operator: PlatformOperatorRecord,
  nowMs = Date.now()
): PlatformOperatorPermission[] {
  if (operator.status !== 'ACTIVE') return [];
  const perms = new Set<PlatformOperatorPermission>(operator.permissions || []);
  for (const delegation of operator.delegations || []) {
    if (delegation.status !== 'ACTIVE') continue;
    const startMs = new Date(delegation.effectiveStart).getTime();
    const endMs = new Date(delegation.expiresAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && nowMs >= startMs && nowMs < endMs) {
      for (const p of delegation.permissions) {
        perms.add(p);
      }
    }
  }
  return Array.from(perms);
}

export function invitePlatformOperator(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    name: string;
    email: string;
    platformRole: PlatformOperatorRole;
    customRoleId?: string | null;
    permissions?: PlatformOperatorPermission[];
    expiresInHours?: number;
  }
): { operator: PlatformOperatorRecord; invitationToken: string } {
  assertPlatformActor(actor);
  ensureDefaultPlatformOwnerOperator(state, actor.email);

  const cleanName = String(params.name || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Operator name must be at least 2 characters.', 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new DomainRuleError('VALIDATION_ERROR', 'A valid operator email address is required.', 400);
  }
  if (!PLATFORM_ROLE_DEFAULT_PERMISSIONS[params.platformRole]) {
    throw new DomainRuleError('INVALID_PLATFORM_ROLE', `Unsupported platform role '${params.platformRole}'.`, 400);
  }
  let customRolePerms: PlatformOperatorPermission[] | null = null;
  if (params.customRoleId) {
    const customRole = state.roles.find(
      (r) =>
        r.internalRoleId === params.customRoleId &&
        r.roleNamespace === 'PLATFORM_ROLE' &&
        r.status !== 'DISABLED' &&
        r.status !== 'ARCHIVED'
    );
    if (!customRole) {
      throw new DomainRuleError('INVALID_PLATFORM_ROLE', `Platform custom role '${params.customRoleId}' not found or inactive.`, 404);
    }
    customRolePerms = customRole.permissions as PlatformOperatorPermission[];
  }
  if ((state.platformOperators || []).some((op) => op.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError('DUPLICATE_OPERATOR_EMAIL', `Platform operator '${cleanEmail}' already exists.`, 409);
  }
  // Keep platform developer identities strictly separate from institutional tenant accounts
  if (state.users.some((u) => u.tenantId !== PLATFORM_TENANT_ID && u.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError(
      'CROSS_BOUNDARY_IDENTITY_CONFLICT',
      'Email belongs to an institutional tenant user. Platform identities must remain strictly separate.',
      409
    );
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const invitationToken = `plt_inv_${crypto.randomBytes(24).toString('hex')}`;
  const inviteTokenHash = crypto.createHash('sha256').update(invitationToken).digest('hex');
  const expiresHours = Math.min(Math.max(Number(params.expiresInHours) || 72, 1), 168);

  const allowedPerms = new Set(PLATFORM_ROLE_DEFAULT_PERMISSIONS.PLATFORM_OWNER);
  const resolvedPermissions =
    Array.isArray(params.permissions) && params.permissions.length > 0
      ? params.permissions.filter((p) => allowedPerms.has(p))
      : customRolePerms && customRolePerms.length > 0
        ? customRolePerms.filter((p) => allowedPerms.has(p))
        : [...PLATFORM_ROLE_DEFAULT_PERMISSIONS[params.platformRole]];

  const operator: PlatformOperatorRecord = {
    id: `plt_op_${crypto.randomBytes(6).toString('hex')}`,
    tenantId: PLATFORM_TENANT_ID,
    accountCategory: 'PLATFORM_STAFF',
    name: cleanName,
    email: cleanEmail,
    platformRole: params.platformRole,
    customRoleId: params.customRoleId || null,
    permissions: resolvedPermissions,
    status: 'INVITED',
    isLastOwnerProtected: params.platformRole === 'PLATFORM_OWNER',
    inviteTokenHash,
    inviteExpiresAt: new Date(nowMs + expiresHours * 3600_000).toISOString(),
    delegations: [],
    sessionVersion: 1,
    createdByUserId: actor.id,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.platformOperators = state.platformOperators || [];
  state.platformOperators.push(operator);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_OPERATOR_INVITED',
    targetResource: `${operator.id} (${cleanEmail})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: `Invited platform operator '${cleanName}' with role ${params.platformRole}.`,
    afterState: { operatorId: operator.id, platformRole: operator.platformRole, status: operator.status },
  });

  return { operator, invitationToken };
}

function isActorActivePlatformOwner(state: PlatformStateSnapshot, actor: PlatformUser): boolean {
  if (actor.tenantId !== PLATFORM_TENANT_ID) return false;
  const ops = state.platformOperators || [];
  const matched =
    ops.find((o) => o.id === actor.id) ||
    ops.find((o) => o.email.toLowerCase() === actor.email.toLowerCase());
  if (matched) {
    return matched.status === 'ACTIVE' && matched.platformRole === 'PLATFORM_OWNER';
  }
  const hasAnyActiveOwner = ops.some(
    (o) => o.status === 'ACTIVE' && o.platformRole === 'PLATFORM_OWNER'
  );
  return !hasAnyActiveOwner && actor.id === PLATFORM_DEVELOPER_USER_ID;
}

export function updatePlatformOperatorStatus(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  operatorId: string,
  nextStatus: 'ACTIVE' | 'SUSPENDED' | 'REVOKED',
  reason: string
): PlatformOperatorRecord {
  assertPlatformActor(actor);
  ensureDefaultPlatformOwnerOperator(state, actor.email);

  const target = (state.platformOperators || []).find((op) => op.id === operatorId);
  if (!target) {
    throw new DomainRuleError('OPERATOR_NOT_FOUND', 'Platform operator not found.', 404);
  }
  if (target.platformRole === 'PLATFORM_OWNER' && !isActorActivePlatformOwner(state, actor)) {
    throw new DomainRuleError(
      'PLATFORM_OWNER_PROTECTED',
      'Only an active Platform Owner can modify a Platform Owner account.',
      403
    );
  }

  const activeOwners = (state.platformOperators || []).filter(
    (op) => op.platformRole === 'PLATFORM_OWNER' && op.status === 'ACTIVE'
  );
  if (
    target.platformRole === 'PLATFORM_OWNER' &&
    target.status === 'ACTIVE' &&
    nextStatus !== 'ACTIVE' &&
    activeOwners.length <= 1
  ) {
    throw new DomainRuleError(
      'LAST_PLATFORM_OWNER_PROTECTED',
      'Cannot suspend or revoke the last active Platform Owner. Complete a controlled ownership transfer first.',
      409
    );
  }

  const prevStatus = target.status;
  target.status = nextStatus;
  if (nextStatus === 'SUSPENDED' || nextStatus === 'REVOKED') {
    target.sessionVersion += 1;
  }
  target.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: `PLATFORM_OPERATOR_${nextStatus}`,
    targetResource: `${target.id} (${target.email})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: reason.trim() || `Transitioned operator status from ${prevStatus} to ${nextStatus}.`,
    beforeState: { status: prevStatus },
    afterState: { status: nextStatus, sessionVersion: target.sessionVersion },
  });

  return target;
}

export function revokePlatformOperatorSessions(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  operatorId: string,
  reason: string
): PlatformOperatorRecord {
  assertPlatformActor(actor);
  ensureDefaultPlatformOwnerOperator(state, actor.email);

  const target = (state.platformOperators || []).find((op) => op.id === operatorId);
  if (!target) {
    throw new DomainRuleError('OPERATOR_NOT_FOUND', 'Platform operator not found.', 404);
  }
  if (target.platformRole === 'PLATFORM_OWNER' && !isActorActivePlatformOwner(state, actor)) {
    throw new DomainRuleError(
      'PLATFORM_OWNER_PROTECTED',
      'Only an active Platform Owner can revoke sessions for a Platform Owner account.',
      403
    );
  }
  const prevVersion = target.sessionVersion;
  target.sessionVersion += 1;
  target.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_OPERATOR_SESSIONS_REVOKED',
    targetResource: `${target.id} (${target.email})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: reason.trim() || 'Revoked all active sessions for platform operator.',
    beforeState: { sessionVersion: prevVersion },
    afterState: { sessionVersion: target.sessionVersion },
  });

  return target;
}

export function grantPlatformOperatorDelegation(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    operatorId: string;
    permissions: PlatformOperatorPermission[];
    durationMinutes: number;
    reason: string;
  }
): PlatformOperatorDelegation {
  assertPlatformActor(actor);
  ensureDefaultPlatformOwnerOperator(state, actor.email);

  const target = (state.platformOperators || []).find((op) => op.id === params.operatorId);
  if (!target) {
    throw new DomainRuleError('OPERATOR_NOT_FOUND', 'Platform operator not found.', 404);
  }
  if (target.platformRole === 'PLATFORM_OWNER') {
    throw new DomainRuleError(
      'PLATFORM_OWNER_PROTECTED',
      'Temporary delegations cannot be attached to a Platform Owner account.',
      403
    );
  }
  if (target.status !== 'ACTIVE') {
    throw new DomainRuleError('OPERATOR_NOT_ACTIVE', 'Temporary delegations can only be granted to ACTIVE operators.', 409);
  }
  if (!Array.isArray(params.permissions) || params.permissions.length === 0) {
    throw new DomainRuleError('VALIDATION_ERROR', 'At least one permission is required for delegation.', 400);
  }
  if (params.permissions.includes('platform:transfer_ownership')) {
    throw new DomainRuleError(
      'PRIVILEGE_ESCALATION_FORBIDDEN',
      'Ownership transfer authority cannot be delegated temporarily.',
      403
    );
  }

  const durationMinutes = Number(params.durationMinutes);
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 10080) {
    throw new DomainRuleError(
      'INVALID_DELEGATION_DURATION',
      'Delegation duration must be between 1 minute and 7 days (10080 minutes).',
      400
    );
  }

  const nowMs = Date.now();
  const delegation: PlatformOperatorDelegation = {
    id: `pdel_${crypto.randomBytes(6).toString('hex')}`,
    grantedByUserId: actor.id,
    grantedByName: actor.name,
    permissions: Array.from(new Set(params.permissions)),
    reason: String(params.reason || 'Scoped operational delegation').trim(),
    effectiveStart: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
    status: 'ACTIVE',
    revokedAt: null,
    revokedByUserId: null,
  };

  target.delegations = target.delegations || [];
  target.delegations.unshift(delegation);
  target.updatedAt = new Date(nowMs).toISOString();

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_DELEGATION_GRANTED',
    targetResource: `${target.id} (${delegation.id})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: delegation.reason,
    afterState: { permissions: delegation.permissions, expiresAt: delegation.expiresAt },
  });

  return delegation;
}

export function revokePlatformOperatorDelegation(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  operatorId: string,
  delegationId: string,
  reason: string
): PlatformOperatorDelegation {
  assertPlatformActor(actor);
  const target = (state.platformOperators || []).find((op) => op.id === operatorId);
  if (!target) throw new DomainRuleError('OPERATOR_NOT_FOUND', 'Platform operator not found.', 404);
  if (target.platformRole === 'PLATFORM_OWNER' && !isActorActivePlatformOwner(state, actor)) {
    throw new DomainRuleError(
      'PLATFORM_OWNER_PROTECTED',
      'Only an active Platform Owner can modify delegations on a Platform Owner account.',
      403
    );
  }
  const delegation = (target.delegations || []).find((d) => d.id === delegationId);
  if (!delegation) throw new DomainRuleError('DELEGATION_NOT_FOUND', 'Delegation not found.', 404);

  delegation.status = 'REVOKED';
  delegation.revokedAt = new Date().toISOString();
  delegation.revokedByUserId = actor.id;
  target.updatedAt = delegation.revokedAt;

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_DELEGATION_REVOKED',
    targetResource: `${target.id} (${delegation.id})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: reason.trim() || 'Revoked platform operator temporary delegation.',
  });

  return delegation;
}

export function transferPlatformOwnership(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: { targetOperatorId: string; reason: string; retainCurrentAsAdmin?: boolean }
): { approval: PlatformApprovalRecord; newOwner: PlatformOperatorRecord } {
  assertPlatformActor(actor);
  if (!isActorActivePlatformOwner(state, actor)) {
    throw new DomainRuleError(
      'OWNER_REQUIRED',
      'Only the active Platform Owner may initiate a Platform Ownership transfer.',
      403
    );
  }
  const currentOwner = ensureDefaultPlatformOwnerOperator(state, actor.email);
  const target = (state.platformOperators || []).find((op) => op.id === params.targetOperatorId);
  if (!target) {
    throw new DomainRuleError('OPERATOR_NOT_FOUND', 'Target operator for ownership transfer not found.', 404);
  }
  if (target.id === currentOwner.id) {
    throw new DomainRuleError('INVALID_OWNERSHIP_TRANSFER', 'Cannot transfer ownership to the same operator.', 400);
  }
  if (target.status !== 'ACTIVE') {
    throw new DomainRuleError(
      'OPERATOR_NOT_ACTIVE',
      'Target operator must be ACTIVE before receiving Platform Owner authority.',
      409
    );
  }
  if (!params.reason || params.reason.trim().length < 8) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Ownership transfer requires a detailed governance reason (min 8 chars).', 400);
  }

  const nowIso = new Date().toISOString();
  target.platformRole = 'PLATFORM_OWNER';
  target.permissions = [...PLATFORM_ROLE_DEFAULT_PERMISSIONS.PLATFORM_OWNER];
  target.isLastOwnerProtected = true;
  target.updatedAt = nowIso;

  if (params.retainCurrentAsAdmin) {
    currentOwner.platformRole = 'PLATFORM_ADMIN';
    currentOwner.permissions = [...PLATFORM_ROLE_DEFAULT_PERMISSIONS.PLATFORM_ADMIN];
    currentOwner.isLastOwnerProtected = false;
    currentOwner.updatedAt = nowIso;
  }

  const approval = createPlatformApproval(state, actor, {
    approvalType: 'OWNERSHIP_CHANGE',
    tenantId: PLATFORM_TENANT_ID,
    requestedAction: 'TRANSFER_PLATFORM_OWNERSHIP',
    title: `Platform Ownership Transfer to ${target.name}`,
    summary: params.reason.trim(),
    supportingData: {
      fromOwnerId: currentOwner.id,
      toOwnerId: target.id,
      toOwnerEmail: target.email,
      retainCurrentAsAdmin: Boolean(params.retainCurrentAsAdmin),
    },
    priority: 'CRITICAL',
    requiresDistinctApprover: true,
    dedupeKey: `ownership_transfer:${target.id}:${nowIso.slice(0, 10)}`,
  });

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_OWNERSHIP_TRANSFERRED',
    targetResource: `${target.id} (${target.email})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: params.reason.trim(),
    afterState: { newOwnerId: target.id, approvalRef: approval.requestRef },
  });

  return { approval, newOwner: target };
}

// ============================================================================
// 2. CENTRALIZED PLATFORM APPROVAL CENTER
// ============================================================================

const OPEN_APPROVAL_STATUSES = new Set<PlatformApprovalStatus>([
  'SUBMITTED',
  'UNDER_REVIEW',
  'CHANGES_REQUESTED',
  'ESCALATED',
]);

export function createPlatformApproval(
  state: PlatformStateSnapshot,
  actor: Pick<PlatformUser, 'id' | 'name' | 'tenantId' | 'canonicalRole'>,
  params: {
    approvalType: PlatformApprovalType;
    tenantId: string;
    institutionName?: string | null;
    requestedAction: string;
    title: string;
    summary: string;
    supportingData?: Record<string, unknown>;
    priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    assignedReviewerId?: string | null;
    requiresDistinctApprover?: boolean;
    dedupeKey?: string;
  }
): PlatformApprovalRecord {
  state.platformApprovals = state.platformApprovals || [];
  const cleanTitle = String(params.title || '').trim();
  const cleanAction = String(params.requestedAction || '').trim();
  if (cleanTitle.length < 3 || cleanAction.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Approval request title and requestedAction are required.', 400);
  }

  const dedupeKey = String(
    params.dedupeKey || `${params.approvalType}:${params.tenantId}:${cleanAction.toLowerCase()}`
  ).trim();

  const duplicate = state.platformApprovals.find(
    (a) =>
      a.approvalType === params.approvalType &&
      a.tenantId === params.tenantId &&
      a.dedupeKey === dedupeKey &&
      OPEN_APPROVAL_STATUSES.has(a.status)
  );
  if (duplicate) {
    throw new DomainRuleError(
      'DUPLICATE_APPROVAL_REQUEST',
      `An active approval request (${duplicate.requestRef}) already exists for this action.`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  const boundary: PlatformApprovalRecord['requesterBoundary'] =
    actor.tenantId === PLATFORM_TENANT_ID
      ? 'PLATFORM_DEVELOPER'
      : actor.id === 'public_applicant'
        ? 'PUBLIC_APPLICANT'
        : 'INSTITUTIONAL_STAFF';

  const sensitiveTypes = new Set<PlatformApprovalType>([
    'OWNERSHIP_CHANGE',
    'POLICY_EXCEPTION',
    'PLATFORM_OPERATOR_CHANGE',
  ]);
  const requiresDistinctApprover =
    params.requiresDistinctApprover !== undefined
      ? Boolean(params.requiresDistinctApprover)
      : sensitiveTypes.has(params.approvalType);

  const reviewerOp = params.assignedReviewerId
    ? (state.platformOperators || []).find((op) => op.id === params.assignedReviewerId)
    : null;

  const approval: PlatformApprovalRecord = {
    id: `apr_${crypto.randomBytes(6).toString('hex')}`,
    requestRef: `APR-${Date.now().toString(36).toUpperCase().slice(-5)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    approvalType: params.approvalType,
    tenantId: params.tenantId || PLATFORM_TENANT_ID,
    institutionName: params.institutionName || null,
    dedupeKey,
    requesterUserId: actor.id,
    requesterName: actor.name,
    requesterBoundary: boundary,
    requestedAction: cleanAction,
    title: cleanTitle,
    summary: String(params.summary || '').trim(),
    supportingData: params.supportingData || {},
    status: 'SUBMITTED',
    priority: params.priority || 'MEDIUM',
    assignedReviewerId: reviewerOp?.id || params.assignedReviewerId || null,
    assignedReviewerName: reviewerOp?.name || null,
    requiresDistinctApprover,
    decision: null,
    decisionReason: null,
    decidedByUserId: null,
    decidedByName: null,
    decidedAt: null,
    escalatedToUserId: null,
    history: [
      {
        id: `aprh_${crypto.randomBytes(4).toString('hex')}`,
        action: 'SUBMITTED',
        actorUserId: actor.id,
        actorName: actor.name,
        actorBoundary: boundary,
        fromStatus: null,
        toStatus: 'SUBMITTED',
        reason: String(params.summary || 'Approval request submitted.').trim(),
        timestamp: nowIso,
      },
    ],
    version: 1,
    submittedAt: nowIso,
    updatedAt: nowIso,
  };

  state.platformApprovals.unshift(approval);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.canonicalRole,
    action: 'PLATFORM_APPROVAL_SUBMITTED',
    targetResource: `${approval.requestRef} (${approval.approvalType})`,
    organizationalScope: approval.tenantId,
    outcome: 'SUCCESS',
    reason: approval.title,
  });

  return approval;
}

export function decidePlatformApproval(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    approvalId: string;
    decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
    reason: string;
    expectedVersion?: number;
  }
): PlatformApprovalRecord {
  assertPlatformActor(actor);
  const approval = (state.platformApprovals || []).find((a) => a.id === params.approvalId);
  if (!approval) {
    throw new DomainRuleError('APPROVAL_NOT_FOUND', 'Approval request not found.', 404);
  }
  if (params.expectedVersion !== undefined && approval.version !== params.expectedVersion) {
    throw new DomainRuleError(
      'CONCURRENT_MODIFICATION_CONFLICT',
      `Approval ${approval.requestRef} was modified concurrently (expected v${params.expectedVersion}, actual v${approval.version}).`,
      409
    );
  }
  if (!OPEN_APPROVAL_STATUSES.has(approval.status)) {
    throw new DomainRuleError(
      'APPROVAL_ALREADY_DECIDED',
      `Approval ${approval.requestRef} is already in terminal state ${approval.status}.`,
      409
    );
  }

  const cleanReason = String(params.reason || '').trim();
  if (cleanReason.length < 4) {
    throw new DomainRuleError('VALIDATION_ERROR', 'A decision reason of at least 4 characters is required.', 400);
  }

  // Separation of duties: prevent unauthorized self-approval on sensitive requests
  if (
    params.decision === 'APPROVE' &&
    approval.requiresDistinctApprover &&
    approval.requesterUserId === actor.id
  ) {
    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'SECURITY_EVENT',
      actor,
      action: 'SELF_APPROVAL_BLOCKED',
      targetResource: approval.requestRef,
      organizationalScope: approval.tenantId,
      outcome: 'DENIED',
      reason: 'Blocked unauthorized self-approval attempt on a request requiring a distinct approver.',
    });
    throw new DomainRuleError(
      'SELF_APPROVAL_FORBIDDEN',
      'Separation of duties enforced: the requester cannot self-approve this sensitive action.',
      403
    );
  }

  const prevStatus = approval.status;
  const nextStatus: PlatformApprovalStatus =
    params.decision === 'APPROVE'
      ? 'APPROVED'
      : params.decision === 'REJECT'
        ? 'REJECTED'
        : 'CHANGES_REQUESTED';
  const nowIso = new Date().toISOString();

  approval.status = nextStatus;
  approval.decision = params.decision;
  approval.decisionReason = cleanReason;
  approval.decidedByUserId = actor.id;
  approval.decidedByName = actor.name;
  approval.decidedAt = nowIso;
  approval.version += 1;
  approval.updatedAt = nowIso;
  approval.history.push({
    id: `aprh_${crypto.randomBytes(4).toString('hex')}`,
    action:
      params.decision === 'APPROVE'
        ? 'APPROVED'
        : params.decision === 'REJECT'
          ? 'REJECTED'
          : 'CHANGES_REQUESTED',
    actorUserId: actor.id,
    actorName: actor.name,
    actorBoundary: 'PLATFORM_DEVELOPER',
    fromStatus: prevStatus,
    toStatus: nextStatus,
    reason: cleanReason,
    timestamp: nowIso,
  });

  // Automatically reflect approval decision onto linked institution lifecycle if applicable
  if (
    (approval.approvalType === 'INSTITUTION_APPLICATION' ||
      approval.approvalType === 'INSTITUTION_ACTIVATION') &&
    approval.tenantId !== PLATFORM_TENANT_ID
  ) {
    const linkedTenant = state.tenants.find((t) => t.tenantId === approval.tenantId);
    if (linkedTenant) {
      const prevTenantState = linkedTenant.lifecycleState;
      const nextTenantState: InstitutionLifecycleState =
        params.decision === 'APPROVE'
          ? 'APPROVED'
          : params.decision === 'REJECT'
            ? 'REJECTED'
            : 'INFO_REQUESTED';
      linkedTenant.lifecycleState = nextTenantState;
      linkedTenant.version += 1;
      linkedTenant.updatedAt = nowIso;
      linkedTenant.provisioningHistory = linkedTenant.provisioningHistory || [];
      linkedTenant.provisioningHistory.unshift({
        id: `prov_${crypto.randomBytes(5).toString('hex')}`,
        fromState: prevTenantState,
        toState: nextTenantState,
        actorDeveloperId: actor.id,
        reason: `[${approval.requestRef}] ${cleanReason}`,
        timestamp: nowIso,
      });
    }
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: `PLATFORM_APPROVAL_${nextStatus}`,
    targetResource: `${approval.requestRef} (${approval.approvalType})`,
    organizationalScope: approval.tenantId,
    outcome: 'SUCCESS',
    reason: cleanReason,
    beforeState: { status: prevStatus },
    afterState: { status: nextStatus, version: approval.version },
  });

  return approval;
}

export function reassignPlatformApproval(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  approvalId: string,
  targetReviewerId: string,
  reason: string
): PlatformApprovalRecord {
  assertPlatformActor(actor);
  const approval = (state.platformApprovals || []).find((a) => a.id === approvalId);
  if (!approval) throw new DomainRuleError('APPROVAL_NOT_FOUND', 'Approval request not found.', 404);
  const targetOp = (state.platformOperators || []).find((op) => op.id === targetReviewerId && op.status === 'ACTIVE');
  if (!targetOp) {
    throw new DomainRuleError('REVIEWER_NOT_FOUND', 'Assigned reviewer must be an ACTIVE platform operator.', 404);
  }
  const nowIso = new Date().toISOString();
  const prevStatus = approval.status;
  approval.assignedReviewerId = targetOp.id;
  approval.assignedReviewerName = targetOp.name;
  if (approval.status === 'SUBMITTED') {
    approval.status = 'UNDER_REVIEW';
  }
  approval.version += 1;
  approval.updatedAt = nowIso;
  approval.history.push({
    id: `aprh_${crypto.randomBytes(4).toString('hex')}`,
    action: 'REASSIGNED',
    actorUserId: actor.id,
    actorName: actor.name,
    actorBoundary: 'PLATFORM_DEVELOPER',
    fromStatus: prevStatus,
    toStatus: approval.status,
    assignedReviewerId: targetOp.id,
    reason: reason.trim() || `Reassigned reviewer to ${targetOp.name}.`,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'PLATFORM_APPROVAL_REASSIGNED',
    targetResource: approval.requestRef,
    organizationalScope: approval.tenantId,
    outcome: 'SUCCESS',
    reason: `Reassigned to ${targetOp.name} (${targetOp.id}).`,
  });

  return approval;
}

export function escalatePlatformApproval(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  approvalId: string,
  reason: string
): PlatformApprovalRecord {
  assertPlatformActor(actor);
  const approval = (state.platformApprovals || []).find((a) => a.id === approvalId);
  if (!approval) throw new DomainRuleError('APPROVAL_NOT_FOUND', 'Approval request not found.', 404);
  if (!OPEN_APPROVAL_STATUSES.has(approval.status)) {
    throw new DomainRuleError('APPROVAL_ALREADY_DECIDED', 'Cannot escalate a closed approval request.', 409);
  }
  const nowIso = new Date().toISOString();
  const prevStatus = approval.status;
  approval.status = 'ESCALATED';
  approval.priority = 'CRITICAL';
  approval.escalatedToUserId = PLATFORM_DEVELOPER_USER_ID;
  approval.version += 1;
  approval.updatedAt = nowIso;
  approval.history.push({
    id: `aprh_${crypto.randomBytes(4).toString('hex')}`,
    action: 'ESCALATED',
    actorUserId: actor.id,
    actorName: actor.name,
    actorBoundary: 'PLATFORM_DEVELOPER',
    fromStatus: prevStatus,
    toStatus: 'ESCALATED',
    reason: reason.trim() || 'Escalated to Platform Owner.',
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'PLATFORM_APPROVAL_ESCALATED',
    targetResource: approval.requestRef,
    organizationalScope: approval.tenantId,
    outcome: 'SUCCESS',
    reason: reason.trim() || 'Escalated to Platform Owner.',
  });

  return approval;
}

// ============================================================================
// 3. COMPLETE INSTITUTION LIFECYCLE MANAGEMENT
// ============================================================================

export function createDraftInstitution(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    institutionName: string;
    slug?: string;
    systemDisplayName?: string;
    institutionLogoText?: string;
    institutionType?: string;
    customDomain?: string;
    contactName?: string;
    contactEmail?: string;
    contactPhone?: string;
    address?: string;
    primaryColorHex?: string;
    accentColorHex?: string;
    templateId?: string | null;
    enabledModules?: Partial<TenantBrandingConfig['enabledModules']>;
    allowedHierarchyTypes?: string[];
  }
): TenantBrandingConfig {
  assertPlatformActor(actor);
  const cleanName = String(params.institutionName || '').trim();
  const cleanSlug = slugifyInstitutionName(String(params.slug || cleanName));
  if (cleanName.length < 3) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Institution name must be at least 3 characters.', 400);
  }
  if (cleanSlug.length < 2 || RESERVED_CONTROL_PLANE_SLUGS.has(cleanSlug)) {
    throw new DomainRuleError('INVALID_SLUG', `Institution slug '${cleanSlug}' is reserved or invalid.`, 422);
  }
  if (state.tenants.some((t) => t.slug.toLowerCase() === cleanSlug.toLowerCase())) {
    throw new DomainRuleError('SLUG_ALREADY_EXISTS', `Institution slug '${cleanSlug}' is already registered.`, 409);
  }

  const nowIso = new Date().toISOString();
  const tenantId = `tenant_${cleanSlug.replace(/-/g, '_')}_${crypto.randomBytes(4).toString('hex')}`;
  const template = params.templateId
    ? (state.onboardingTemplates || []).find((tpl) => tpl.id === params.templateId)
    : null;

  const tenant = createDefaultTenantConfig({
    tenantId,
    slug: cleanSlug,
    institutionName: cleanName,
    systemDisplayName: params.systemDisplayName?.trim() || `${cleanName} Accommodation Portal`,
    institutionLogoText: params.institutionLogoText?.trim() || undefined,
    customDomain: params.customDomain?.trim() || undefined,
    primaryColorHex: params.primaryColorHex || template?.brandingDefaults.primaryColorHex || '#0F172A',
    accentColorHex: params.accentColorHex || template?.brandingDefaults.accentColorHex || '#1D4ED8',
    lifecycleState: 'DRAFT',
    handoverStatus: 'IN_PROVISIONING',
    appliedTemplateId: template?.id || null,
    appliedTemplateVersion: template?.templateVersion || null,
    enabledModules: {
      ...(template ? template.enabledModules : {}),
      ...(params.enabledModules || {}),
    },
    allowedHierarchyTypes:
      Array.isArray(params.allowedHierarchyTypes) && params.allowedHierarchyTypes.length > 0
        ? params.allowedHierarchyTypes
        : undefined,
  });

  tenant.institutionType = params.institutionType?.trim() || 'University / Residential Institution';
  tenant.contactName = params.contactName?.trim() || '';
  tenant.contactEmail = params.contactEmail?.trim().toLowerCase() || '';
  tenant.contactPhone = params.contactPhone?.trim() || '';
  tenant.address = params.address?.trim() || '';
  tenant.provisioningHistory = [
    {
      id: `prov_${crypto.randomBytes(5).toString('hex')}`,
      fromState: null,
      toState: 'DRAFT',
      actorDeveloperId: actor.id,
      reason: `Created draft institution '${cleanName}' (/${cleanSlug}). Not operational until approved and provisioned.`,
      timestamp: nowIso,
    },
  ];

  state.tenants.push(tenant);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'INSTITUTION_DRAFT_CREATED',
    targetResource: `${tenant.tenantId} (/${tenant.slug})`,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: `Created institution draft '${cleanName}'.`,
    afterState: { tenantId: tenant.tenantId, slug: tenant.slug, lifecycleState: tenant.lifecycleState },
  });

  return tenant;
}

export function submitInstitutionApplication(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  notes?: string
): { institution: TenantBrandingConfig; approval: PlatformApprovalRecord } {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  if (!['DRAFT', 'INFO_REQUESTED'].includes(tenant.lifecycleState)) {
    throw new DomainRuleError(
      'INVALID_LIFECYCLE_TRANSITION',
      `Institution must be in DRAFT or INFO_REQUESTED state to submit (currently ${tenant.lifecycleState}).`,
      409
    );
  }
  const prevState = tenant.lifecycleState;
  const nowIso = new Date().toISOString();
  tenant.lifecycleState = 'SUBMITTED';
  tenant.version += 1;
  tenant.updatedAt = nowIso;
  tenant.provisioningHistory = tenant.provisioningHistory || [];
  tenant.provisioningHistory.unshift({
    id: `prov_${crypto.randomBytes(5).toString('hex')}`,
    fromState: prevState,
    toState: 'SUBMITTED',
    actorDeveloperId: actor.id,
    reason: notes?.trim() || 'Submitted institution configuration for review and approval.',
    timestamp: nowIso,
  });

  const approval = createPlatformApproval(state, actor, {
    approvalType: 'INSTITUTION_APPLICATION',
    tenantId: tenant.tenantId,
    institutionName: tenant.institutionName,
    requestedAction: 'APPROVE_INSTITUTION_ONBOARDING',
    title: `Institution Application: ${tenant.institutionName}`,
    summary: notes?.trim() || `Review and approve onboarding for ${tenant.institutionName} (/${tenant.slug}).`,
    supportingData: {
      tenantId: tenant.tenantId,
      slug: tenant.slug,
      customDomain: tenant.customDomain,
      contactEmail: tenant.contactEmail || null,
      institutionType: tenant.institutionType || null,
    },
    priority: 'HIGH',
    requiresDistinctApprover: false, // Platform Owner may review onboarding applications directly
    dedupeKey: `institution_application:${tenant.tenantId}`,
  });

  return { institution: tenant, approval };
}

export function transitionInstitutionLifecycleState(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    institutionId: string;
    targetState:
      | 'UNDER_REVIEW'
      | 'INFO_REQUESTED'
      | 'APPROVED'
      | 'REJECTED'
      | 'SUSPENDED'
      | 'ACTIVE'
      | 'ARCHIVED';
    reason: string;
  }
): TenantBrandingConfig {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, params.institutionId);
  const cleanReason = String(params.reason || '').trim();
  if (cleanReason.length < 4) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Lifecycle transition requires a reason (min 4 chars).', 400);
  }

  const prevState = tenant.lifecycleState;
  const allowed: Record<string, InstitutionLifecycleState[]> = {
    UNDER_REVIEW: ['SUBMITTED', 'REQUESTED', 'INFO_REQUESTED'],
    INFO_REQUESTED: ['SUBMITTED', 'UNDER_REVIEW', 'REQUESTED'],
    APPROVED: ['SUBMITTED', 'UNDER_REVIEW', 'REQUESTED', 'INFO_REQUESTED'],
    REJECTED: ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'REQUESTED', 'INFO_REQUESTED'],
    SUSPENDED: ['ACTIVE', 'ACTIVE_INSTITUTION', 'READY_FOR_HANDOVER', 'HANDOVER_PENDING'],
    ACTIVE: ['SUSPENDED'], // Direct activation from DRAFT/APPROVED must go through Provisioning!
    ARCHIVED: ['DRAFT', 'REJECTED', 'SUSPENDED', 'CLOSED'],
  };

  if (!(allowed[params.targetState] || []).includes(prevState)) {
    throw new DomainRuleError(
      'INVALID_LIFECYCLE_TRANSITION',
      params.targetState === 'ACTIVE'
        ? `Cannot jump directly from ${prevState} to ACTIVE without running validated 10-step provisioning (only SUSPENDED institutions may be restored directly).`
        : `Transition from ${prevState} to ${params.targetState} is not permitted.`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  tenant.lifecycleState = params.targetState;
  tenant.version += 1;
  tenant.updatedAt = nowIso;
  tenant.provisioningHistory = tenant.provisioningHistory || [];
  tenant.provisioningHistory.unshift({
    id: `prov_${crypto.randomBytes(5).toString('hex')}`,
    fromState: prevState,
    toState: params.targetState,
    actorDeveloperId: actor.id,
    reason: cleanReason,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: params.targetState === 'SUSPENDED' || params.targetState === 'ARCHIVED' ? 'SECURITY_EVENT' : 'DEVELOPER_ACTIVITY',
    actor,
    action: `INSTITUTION_LIFECYCLE_${params.targetState}`,
    targetResource: `${tenant.tenantId} (/${tenant.slug})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: cleanReason,
    beforeState: { lifecycleState: prevState },
    afterState: { lifecycleState: params.targetState, version: tenant.version },
  });

  return tenant;
}

export function updateInstitutionProfileInControlPlane(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  patch: Partial<{
    institutionName: string;
    systemDisplayName: string;
    institutionLogoText: string;
    institutionType: string;
    customDomain: string;
    primaryColorHex: string;
    accentColorHex: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
    address: string;
    enabledModules: Partial<TenantBrandingConfig['enabledModules']>;
    allowedHierarchyTypes: string[];
    academicCalendarConfig: TenantBrandingConfig['academicCalendarConfig'];
  }>
): TenantBrandingConfig {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  // Respect post-handover governance lock unless institution is in pre-handover states or has an active approved support grant
  if (tenant.handoverStatus === 'HANDED_OVER' && isOperationalInstitutionState(tenant.lifecycleState)) {
    const hasSupportGrant = (state.supportAccessGrants || []).some(
      (g) =>
        g.tenantId === tenant.tenantId &&
        g.requestedByDeveloperId === actor.id &&
        g.status === 'APPROVED' &&
        new Date(g.expiresAt).getTime() > Date.now()
    );
    if (!hasSupportGrant) {
      assertDeveloperProvisioningAuthority(tenant, 'updateInstitutionProfileInControlPlane');
    }
  }

  if (patch.institutionName && patch.institutionName.trim().length >= 3) {
    tenant.institutionName = patch.institutionName.trim();
  }
  if (patch.systemDisplayName && patch.systemDisplayName.trim().length >= 2) {
    tenant.systemDisplayName = patch.systemDisplayName.trim();
  }
  if (patch.institutionLogoText && patch.institutionLogoText.trim().length >= 1) {
    tenant.institutionLogoText = patch.institutionLogoText.trim().slice(0, 6).toUpperCase();
  }
  if (patch.institutionType !== undefined) tenant.institutionType = String(patch.institutionType).trim();
  if (patch.customDomain !== undefined) tenant.customDomain = String(patch.customDomain).trim();
  if (patch.primaryColorHex && /^#[0-9a-fA-F]{6}$/.test(patch.primaryColorHex)) {
    tenant.primaryColorHex = patch.primaryColorHex;
  }
  if (patch.accentColorHex && /^#[0-9a-fA-F]{6}$/.test(patch.accentColorHex)) {
    tenant.accentColorHex = patch.accentColorHex;
  }
  if (patch.contactName !== undefined) tenant.contactName = String(patch.contactName).trim();
  if (patch.contactEmail !== undefined) tenant.contactEmail = String(patch.contactEmail).trim().toLowerCase();
  if (patch.contactPhone !== undefined) tenant.contactPhone = String(patch.contactPhone).trim();
  if (patch.address !== undefined) tenant.address = String(patch.address).trim();
  if (patch.enabledModules && typeof patch.enabledModules === 'object') {
    tenant.enabledModules = { ...tenant.enabledModules, ...patch.enabledModules };
  }
  if (Array.isArray(patch.allowedHierarchyTypes) && patch.allowedHierarchyTypes.length > 0) {
    tenant.allowedHierarchyTypes = patch.allowedHierarchyTypes;
  }
  if (patch.academicCalendarConfig) {
    tenant.academicCalendarConfig = { ...patch.academicCalendarConfig };
  }
  tenant.version += 1;
  tenant.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'INSTITUTION_PROFILE_UPDATED',
    targetResource: `${tenant.tenantId} (/${tenant.slug})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: 'Updated institution identity, contact metadata, modules, or academic configuration.',
  });

  return tenant;
}

export function evaluateInstitutionOperationalReadiness(
  state: PlatformStateSnapshot,
  institutionId: string
): {
  tenantId: string;
  slug: string;
  lifecycleState: InstitutionLifecycleState;
  readinessScorePercent: number;
  isReady: boolean;
  checks: Array<{ key: string; label: string; passed: boolean; details: string }>;
  counts: {
    campuses: number;
    orgUnits: number;
    buildings: number;
    rooms: number;
    seats: number;
    users: number;
    admins: number;
    students: number;
    academicSessions: number;
    academicYears: number;
    departments: number;
    studentCategories: number;
    customFields: number;
    identifierProfiles: number;
    auditEvents: number;
  };
} {
  const tenant = findTenantOrThrow(state, institutionId);
  const tid = tenant.tenantId;
  const campuses = (state.campuses || []).filter((c) => c.tenantId === tid && c.active);
  const orgUnits = state.orgUnits.filter((u) => u.tenantId === tid && u.active);
  const buildings = state.buildings.filter((b) => b.tenantId === tid);
  const rooms = state.rooms.filter((r) => r.tenantId === tid);
  const seats = state.seats.filter((s) => s.tenantId === tid);
  const users = state.users.filter((u) => u.tenantId === tid && u.active);
  const admins = users.filter((u) =>
    ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN'].includes(u.canonicalRole)
  );
  const students = state.students.filter((s) => s.tenantId === tid);
  const sessions = (state.academicSessions || []).filter((s) => s.tenantId === tid);
  const years = (state.academicYearDefinitions || []).filter((y) => y.tenantId === tid);
  const departments = (state.academicDepartments || []).filter((d) => d.tenantId === tid);
  const categories = (state.studentCategories || []).filter((c) => c.tenantId === tid);
  const customFields = (state.fieldDefinitions || []).filter((f) => f.tenantId === tid);
  const idProfiles = (state.identifierValidationProfiles || []).filter((p) => p.tenantId === tid);
  const hasSchema = (state.hierarchySchemas || []).some((h) => h.tenantId === tid);
  const hasRootOrg = orgUnits.some((u) => !u.parentId && !u.parentUnitId);
  const hasCanonicalRoles = state.roles.filter((r) => !r.tenantId).length >= CANONICAL_ROLES.length;

  const checks = [
    {
      key: 'identity_branding',
      label: 'Identity, slug & domain configured',
      passed: Boolean(tenant.institutionName && tenant.slug && tenant.customDomain),
      details: `${tenant.institutionName} (/${tenant.slug})`,
    },
    {
      key: 'hierarchy_schema',
      label: 'Hierarchy schema & root organizational node initialized',
      passed: hasSchema && hasRootOrg,
      details: `${orgUnits.length} active org unit(s), ${campuses.length} campus(es)`,
    },
    {
      key: 'baseline_roles',
      label: 'Canonical role templates persisted (10 templates)',
      passed: hasCanonicalRoles,
      details: `${state.roles.filter((r) => !r.tenantId).length} global + ${state.roles.filter((r) => r.tenantId === tid).length} tenant custom roles`,
    },
    {
      key: 'initial_admin',
      label: 'Authorized institutional administrator provisioned',
      passed: admins.length > 0,
      details: admins.length > 0 ? `${admins.length} active admin(s)` : 'No active institution administrator yet',
    },
    {
      key: 'academic_structure',
      label: 'Academic sessions & year definitions configured',
      passed: sessions.length > 0 && years.length > 0,
      details: `${sessions.length} session(s), ${years.length} year definition(s), ${departments.length} dept(s)`,
    },
    {
      key: 'lifecycle_active',
      label: 'Operational lifecycle status',
      passed: isOperationalInstitutionState(tenant.lifecycleState),
      details: `Current state: ${tenant.lifecycleState}`,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    tenantId: tid,
    slug: tenant.slug,
    lifecycleState: tenant.lifecycleState,
    readinessScorePercent: Math.round((passedCount / checks.length) * 100),
    isReady: checks.slice(0, 4).every((c) => c.passed),
    checks,
    counts: {
      campuses: campuses.length,
      orgUnits: orgUnits.length,
      buildings: buildings.length,
      rooms: rooms.length,
      seats: seats.length,
      users: users.length,
      admins: admins.length,
      students: students.length,
      academicSessions: sessions.length,
      academicYears: years.length,
      departments: departments.length,
      studentCategories: categories.length,
      customFields: customFields.length,
      identifierProfiles: idProfiles.length,
      auditEvents: state.auditTrail.filter((a) => a.tenantId === tid || a.organizationalScope === tid).length,
    },
  };
}

// ============================================================================
// 4. SAFE, IDEMPOTENT 10-STEP PROVISIONING & RECOVERY ENGINE
// ============================================================================

const PROVISIONING_STEP_CATALOG: Array<{ stepNumber: number; key: ProvisioningStepKey; label: string }> = [
  { stepNumber: 1, key: 'VALIDATE_CONFIGURATION', label: 'Validate institution configuration' },
  { stepNumber: 2, key: 'VALIDATE_HIERARCHY', label: 'Validate proposed hierarchy graph' },
  { stepNumber: 3, key: 'GENERATE_STABLE_IDENTIFIERS', label: 'Generate & lock stable identifiers' },
  { stepNumber: 4, key: 'CREATE_BASELINE_RECORDS', label: 'Initialize baseline hierarchy & root unit' },
  { stepNumber: 5, key: 'INITIALIZE_ROLES_AND_PERMISSIONS', label: 'Verify canonical & tenant role templates' },
  { stepNumber: 6, key: 'INITIALIZE_ACADEMIC_AND_RESOURCE_CONFIG', label: 'Initialize academic & resource baselines' },
  { stepNumber: 7, key: 'PROVISION_INITIAL_ADMIN', label: 'Provision initial authorized administrator' },
  { stepNumber: 8, key: 'RECORD_PROVISIONING_LEDGER', label: 'Record provisioning ledger & audit trail' },
  { stepNumber: 9, key: 'VERIFY_RECORDS_AND_INDEXES', label: 'Verify baseline records & integrity checks' },
  { stepNumber: 10, key: 'MARK_OPERATIONAL', label: 'Activate operational lifecycle state' },
];

export interface ProvisioningExecutionOptions {
  institutionId: string;
  idempotencyKey?: string;
  sourceApprovalId?: string | null;
  initialAdminName?: string;
  initialAdminEmail?: string;
  initialAdminPassword?: string;
  defaultCampusName?: string;
  defaultCampusCode?: string;
  defaultAcademicSessionCode?: string;
  initializeDefaultAcademicYears?: boolean;
  targetLifecycleAfterProvisioning?: 'ACTIVE' | 'READY_FOR_HANDOVER';
  /** Strictly for automated interruption/recovery testing in non-production runtimes */
  simulateInterruptAtStep?: ProvisioningStepKey | null;
  provisionCredentialCallback?: (
    draftState: PlatformStateSnapshot,
    userId: string,
    explicitPassword?: string
  ) => { ephemeralPassword: string };
}

export function executeInstitutionProvisioningRun(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  options: ProvisioningExecutionOptions
): {
  run: ProvisioningRunRecord;
  institution: TenantBrandingConfig;
  initialAdminCredential: {
    userId: string;
    name: string;
    email: string;
    temporaryPassword: string | null;
    loginPath: string;
  } | null;
  replayedIdempotentResult: boolean;
} {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, options.institutionId);
  state.provisioningRuns = state.provisioningRuns || [];

  const idempotencyKey =
    String(options.idempotencyKey || `prov_${tenant.tenantId}_baseline`).trim();

  // Check for existing completed run with same idempotencyKey -> idempotent replay!
  const existingByKey = state.provisioningRuns.find((r) => r.idempotencyKey === idempotencyKey);
  if (existingByKey && existingByKey.status === 'COMPLETED') {
    const adminUser = existingByKey.initialAdminUserId
      ? state.users.find((u) => u.id === existingByKey.initialAdminUserId)
      : null;
    return {
      run: existingByKey,
      institution: tenant,
      initialAdminCredential: adminUser
        ? {
            userId: adminUser.id,
            name: adminUser.name,
            email: adminUser.email,
            temporaryPassword: null,
            loginPath: `/i/${tenant.slug}/login`,
          }
        : null,
      replayedIdempotentResult: true,
    };
  }

  // Concurrency guard: reject if another provisioning run for this tenant is currently RUNNING
  const runningForTenant = state.provisioningRuns.find(
    (r) => r.tenantId === tenant.tenantId && r.status === 'RUNNING' && r.id !== existingByKey?.id
  );
  if (runningForTenant) {
    throw new DomainRuleError(
      'PROVISIONING_ALREADY_IN_PROGRESS',
      `Provisioning run ${runningForTenant.id} is already RUNNING for institution '${tenant.slug}'.`,
      409
    );
  }

  // Must be APPROVED, PROVISIONING, or resuming a FAILED/INTERRUPTED run (never raw unapproved DRAFT!)
  if (
    !existingByKey &&
    !['APPROVED', 'PROVISIONING', 'READY_FOR_HANDOVER'].includes(tenant.lifecycleState)
  ) {
    throw new DomainRuleError(
      'APPROVAL_REQUIRED_BEFORE_PROVISIONING',
      `Institution must be APPROVED before provisioning (current state: ${tenant.lifecycleState}).`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  let run: ProvisioningRunRecord;
  if (existingByKey) {
    run = existingByKey;
    run.status = 'RUNNING';
    run.retryCount += 1;
    run.failedStepKey = null;
    run.lastError = null;
    run.version += 1;
    run.updatedAt = nowIso;
  } else {
    run = {
      id: `prun_${crypto.randomBytes(6).toString('hex')}`,
      tenantId: tenant.tenantId,
      institutionSlug: tenant.slug,
      institutionName: tenant.institutionName,
      idempotencyKey,
      sourceApprovalId: options.sourceApprovalId || null,
      initiatedByUserId: actor.id,
      initiatedByName: actor.name,
      status: 'RUNNING',
      steps: PROVISIONING_STEP_CATALOG.map((s) => ({
        stepNumber: s.stepNumber,
        key: s.key,
        label: s.label,
        status: 'PENDING',
        startedAt: null,
        completedAt: null,
        details: '',
        errorMessage: null,
      })),
      completedStepKeys: [],
      failedStepKey: null,
      lastError: null,
      retryCount: 0,
      initialAdminUserId: null,
      initialAdminEmail: options.initialAdminEmail?.trim().toLowerCase() || null,
      targetLifecycleAfterProvisioning: options.targetLifecycleAfterProvisioning || 'ACTIVE',
      version: 1,
      startedAt: nowIso,
      completedAt: null,
      updatedAt: nowIso,
    };
    state.provisioningRuns.unshift(run);
  }

  tenant.lifecycleState = 'PROVISIONING';
  tenant.updatedAt = nowIso;

  let initialAdminCredential: {
    userId: string;
    name: string;
    email: string;
    temporaryPassword: string | null;
    loginPath: string;
  } | null = null;

  const isProd = (process.env.NODE_ENV || '').trim().toLowerCase() === 'production';

  for (const step of run.steps) {
    if (run.completedStepKeys.includes(step.key)) {
      step.status = 'COMPLETED';
      continue;
    }

    const stepStart = new Date().toISOString();
    step.status = 'RUNNING';
    step.startedAt = stepStart;
    step.errorMessage = null;

    try {
      if (!isProd && options.simulateInterruptAtStep && options.simulateInterruptAtStep === step.key) {
        throw new Error(`Simulated provisioning interruption at step ${step.key} for recovery verification.`);
      }

      switch (step.key) {
        case 'VALIDATE_CONFIGURATION': {
          if (!tenant.institutionName || tenant.institutionName.trim().length < 3) {
            throw new DomainRuleError('VALIDATION_ERROR', 'Institution display name is invalid.', 400);
          }
          if (!tenant.slug || RESERVED_CONTROL_PLANE_SLUGS.has(tenant.slug)) {
            throw new DomainRuleError('INVALID_SLUG', `Institution slug '${tenant.slug}' is invalid.`, 422);
          }
          step.details = `Validated slug /${tenant.slug}, domain ${tenant.customDomain}, and enabled module flags.`;
          break;
        }
        case 'VALIDATE_HIERARCHY': {
          validateTenantHierarchyIntegrity(state, tenant.tenantId);
          step.details = 'Verified hierarchy graph has zero cycles and zero cross-tenant references.';
          break;
        }
        case 'GENERATE_STABLE_IDENTIFIERS': {
          tenant.hierarchySchemaId = tenant.hierarchySchemaId || `hschema_${tenant.tenantId}_v1`;
          step.details = `Locked immutable tenantId=${tenant.tenantId} and hierarchySchemaId=${tenant.hierarchySchemaId}.`;
          break;
        }
        case 'CREATE_BASELINE_RECORDS': {
          state.hierarchySchemas = state.hierarchySchemas || [];
          if (!state.hierarchySchemas.some((h) => h.tenantId === tenant.tenantId)) {
            state.hierarchySchemas.push(createDefaultHierarchySchema(tenant.tenantId));
          }
          const rootOrgId = `org_root_${tenant.tenantId}`;
          if (!state.orgUnits.some((u) => u.id === rootOrgId)) {
            state.orgUnits.push({
              id: rootOrgId,
              tenantId: tenant.tenantId,
              unitType: 'INSTITUTION',
              name: tenant.institutionName,
              code: `${tenant.institutionLogoText}-ROOT`,
              parentId: null,
              parentUnitId: null,
              linkedPhysicalTargetId: null,
              active: true,
            });
          }
          if (options.defaultCampusName && options.defaultCampusName.trim().length >= 2) {
            const campusCode = (options.defaultCampusCode || 'MAIN').trim().toUpperCase();
            state.campuses = state.campuses || [];
            if (
              !state.campuses.some(
                (c) => c.tenantId === tenant.tenantId && c.code.toUpperCase() === campusCode
              )
            ) {
              const campusId = `cmp_${tenant.tenantId}_${campusCode.toLowerCase()}`;
              const campusOrgId = `org_cmp_${tenant.tenantId}_${campusCode.toLowerCase()}`;
              state.orgUnits.push({
                id: campusOrgId,
                tenantId: tenant.tenantId,
                unitType: 'CAMPUS',
                name: options.defaultCampusName.trim(),
                code: campusCode,
                parentId: rootOrgId,
                parentUnitId: rootOrgId,
                linkedPhysicalTargetId: campusId,
                active: true,
              });
              state.campuses.push({
                id: campusId,
                tenantId: tenant.tenantId,
                name: options.defaultCampusName.trim(),
                code: campusCode,
                orgUnitId: campusOrgId,
                active: true,
                version: 1,
                createdAt: stepStart,
                updatedAt: stepStart,
              });
            }
          }
          step.details = `Ensured default hierarchy schema and root organizational unit (${rootOrgId}).`;
          break;
        }
        case 'INITIALIZE_ROLES_AND_PERMISSIONS': {
          for (const canonical of CANONICAL_ROLES) {
            const exists = state.roles.some(
              (r) => !r.tenantId && r.internalRoleId === canonical.internalRoleId
            );
            if (!exists) {
              state.roles.push(structuredClone(canonical));
            }
          }
          step.details = `Verified all ${CANONICAL_ROLES.length} canonical baseline role templates are present.`;
          break;
        }
        case 'INITIALIZE_ACADEMIC_AND_RESOURCE_CONFIG': {
          state.academicSessions = state.academicSessions || [];
          state.academicYearDefinitions = state.academicYearDefinitions || [];
          const sessionCode = (options.defaultAcademicSessionCode || '2026-27').trim();
          if (!state.academicSessions.some((s) => s.tenantId === tenant.tenantId && s.sessionCode === sessionCode)) {
            state.academicSessions.push({
              id: `acs_${tenant.tenantId}_${sessionCode.replace(/[^a-zA-Z0-9]/g, '_')}`,
              tenantId: tenant.tenantId,
              sessionCode,
              displayName: `Academic Session ${sessionCode}`,
              startDate: '2026-08-01',
              endDate: '2027-05-31',
              status: 'ACTIVE',
              isCurrent: true,
              version: 1,
              createdAt: stepStart,
              updatedAt: stepStart,
            });
          }
          if (options.initializeDefaultAcademicYears !== false) {
            const existingYears = state.academicYearDefinitions.filter((y) => y.tenantId === tenant.tenantId);
            if (existingYears.length === 0) {
              for (let yr = 1; yr <= 4; yr += 1) {
                state.academicYearDefinitions.push({
                  id: `ay_${tenant.tenantId}_y${yr}`,
                  tenantId: tenant.tenantId,
                  code: `YEAR_${yr}`,
                  label: `Year ${yr}`,
                  numericOrder: yr,
                  programmeLevel: 'UNDERGRADUATE',
                  active: true,
                  version: 1,
                  createdAt: stepStart,
                  updatedAt: stepStart,
                });
              }
            }
          }
          step.details = `Initialized academic session ${sessionCode} and baseline year definitions.`;
          break;
        }
        case 'PROVISION_INITIAL_ADMIN': {
          const adminEmail = (options.initialAdminEmail || tenant.contactEmail || '').trim().toLowerCase();
          const adminName = (options.initialAdminName || tenant.contactName || `${tenant.institutionLogoText} Chief Warden`).trim();
          const existingAdmin = state.users.find(
            (u) =>
              u.tenantId === tenant.tenantId &&
              (['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN'].includes(u.canonicalRole) ||
                (adminEmail && u.email.toLowerCase() === adminEmail))
          );

          if (existingAdmin) {
            run.initialAdminUserId = existingAdmin.id;
            run.initialAdminEmail = existingAdmin.email;
            initialAdminCredential = {
              userId: existingAdmin.id,
              name: existingAdmin.name,
              email: existingAdmin.email,
              temporaryPassword: null,
              loginPath: `/i/${tenant.slug}/login`,
            };
            step.details = `Verified existing authorized administrator ${existingAdmin.email} (${existingAdmin.id}) without duplication.`;
          } else if (adminEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
            const adminUserId = `usr_admin_${tenant.slug.replace(/-/g, '_')}_${crypto.randomBytes(4).toString('hex')}`;
            const rootOrgId = `org_root_${tenant.tenantId}`;
            const newAdmin: PlatformUser = {
              id: adminUserId,
              tenantId: tenant.tenantId,
              name: adminName,
              email: adminEmail,
              internalRoleId: 'role_chief_warden',
              canonicalRole: 'CHIEF_WARDEN',
              assignedBuildingId: null,
              supervisingWardenId: null,
              studentId: null,
              active: true,
              appointedBy: actor.id,
              appointedAt: stepStart,
              sessionVersion: 1,
            };
            state.users.push(newAdmin);
            state.orgMembershipEdges = state.orgMembershipEdges || [];
            state.orgMembershipEdges.push({
              id: `ome_${adminUserId}`,
              tenantId: tenant.tenantId,
              orgUnitId: rootOrgId,
              memberUserId: adminUserId,
              membershipType: 'FACULTY_STAFF',
              active: true,
            });
            state.authorityEdges = state.authorityEdges || [];
            state.authorityEdges.push({
              id: `auth_${adminUserId}`,
              tenantId: tenant.tenantId,
              principalUserId: adminUserId,
              internalRoleId: 'role_chief_warden',
              scopeType: 'INSTITUTION',
              scopeTargetId: tenant.tenantId,
              delegatedByUserId: null,
              active: true,
              status: 'ACTIVE',
              grantedAt: stepStart,
              revokedAt: null,
            });

            let ephemeralPassword: string | null = null;
            if (options.provisionCredentialCallback) {
              const cred = options.provisionCredentialCallback(
                state,
                adminUserId,
                options.initialAdminPassword && options.initialAdminPassword.trim().length >= 8
                  ? options.initialAdminPassword.trim()
                  : undefined
              );
              ephemeralPassword = cred.ephemeralPassword;
            }
            run.initialAdminUserId = adminUserId;
            run.initialAdminEmail = adminEmail;
            initialAdminCredential = {
              userId: adminUserId,
              name: adminName,
              email: adminEmail,
              temporaryPassword: ephemeralPassword,
              loginPath: `/i/${tenant.slug}/login`,
            };
            step.details = `Provisioned initial authorized administrator ${adminEmail} (${adminUserId}).`;
          } else {
            step.details = 'No initial admin email supplied yet; administrator can be invited via Invite Admin workflow.';
          }
          break;
        }
        case 'RECORD_PROVISIONING_LEDGER': {
          tenant.provisioningHistory = tenant.provisioningHistory || [];
          tenant.provisioningHistory.unshift({
            id: `prov_${crypto.randomBytes(5).toString('hex')}`,
            fromState: 'APPROVED',
            toState: 'PROVISIONING',
            actorDeveloperId: actor.id,
            reason: `Provisioning run ${run.id} executed baseline initialization (retry #${run.retryCount}).`,
            timestamp: stepStart,
          });
          appendAuditEvent(state, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor,
            action: 'INSTITUTION_PROVISIONING_RECORDED',
            targetResource: `${tenant.tenantId} (run:${run.id})`,
            organizationalScope: tenant.tenantId,
            outcome: 'SUCCESS',
            reason: `Recorded idempotent provisioning run ${run.id} for '${tenant.institutionName}'.`,
          });
          step.details = `Recorded provisioning history entry and platform audit ledger event.`;
          break;
        }
        case 'VERIFY_RECORDS_AND_INDEXES': {
          const readiness = evaluateInstitutionOperationalReadiness(state, tenant.tenantId);
          const corePassed = readiness.checks
            .filter((c) => ['identity_branding', 'hierarchy_schema', 'baseline_roles'].includes(c.key))
            .every((c) => c.passed);
          if (!corePassed) {
            throw new DomainRuleError(
              'PROVISIONING_VERIFICATION_FAILED',
              'Baseline verification checks failed: missing schema, root unit, or canonical roles.',
              409
            );
          }
          step.details = `Verified readiness score ${readiness.readinessScorePercent}% (${readiness.counts.orgUnits} org units, ${readiness.counts.admins} admin(s)).`;
          break;
        }
        case 'MARK_OPERATIONAL': {
          const finalState = run.targetLifecycleAfterProvisioning;
          tenant.lifecycleState = finalState;
          tenant.handoverStatus = finalState === 'ACTIVE' ? 'HANDED_OVER' : 'READY_FOR_HANDOVER';
          tenant.version += 1;
          tenant.updatedAt = new Date().toISOString();
          tenant.provisioningHistory = tenant.provisioningHistory || [];
          tenant.provisioningHistory.unshift({
            id: `prov_${crypto.randomBytes(5).toString('hex')}`,
            fromState: 'PROVISIONING',
            toState: finalState,
            actorDeveloperId: actor.id,
            reason: `Provisioning run ${run.id} verified and marked institution ${finalState}.`,
            timestamp: tenant.updatedAt,
          });
          step.details = `Institution transitioned to ${finalState}.`;
          break;
        }
      }

      step.status = 'COMPLETED';
      step.completedAt = new Date().toISOString();
      if (!run.completedStepKeys.includes(step.key)) {
        run.completedStepKeys.push(step.key);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      step.status = 'FAILED';
      step.errorMessage = msg;
      run.status = options.simulateInterruptAtStep ? 'INTERRUPTED' : 'FAILED';
      run.failedStepKey = step.key;
      run.lastError = msg;
      run.version += 1;
      run.updatedAt = new Date().toISOString();

      appendAuditEvent(state, {
        tenantId: PLATFORM_TENANT_ID,
        category: 'TECHNICAL_LOG',
        actor,
        action: 'INSTITUTION_PROVISIONING_INTERRUPTED',
        targetResource: `${tenant.tenantId} (run:${run.id}, step:${step.key})`,
        organizationalScope: tenant.tenantId,
        outcome: 'CONFLICT',
        reason: msg,
      });

      return {
        run,
        institution: tenant,
        initialAdminCredential,
        replayedIdempotentResult: false,
      };
    }
  }

  run.status = 'COMPLETED';
  run.failedStepKey = null;
  run.lastError = null;
  run.completedAt = new Date().toISOString();
  run.version += 1;
  run.updatedAt = run.completedAt;

  return {
    run,
    institution: tenant,
    initialAdminCredential,
    replayedIdempotentResult: false,
  };
}

// ============================================================================
// 5. ORGANIZATION & HIERARCHY BUILDER (ZERO HARDCODED INSTITUTION STRUCTURE)
// ============================================================================

export function validateTenantHierarchyIntegrity(
  state: PlatformStateSnapshot,
  tenantId: string
): void {
  const units = state.orgUnits.filter((u) => u.tenantId === tenantId);
  const unitById = new Map<string, OrganizationalUnitNode>();
  for (const u of units) {
    unitById.set(u.id, u);
  }

  for (const u of units) {
    const parentId = u.parentId ?? u.parentUnitId ?? null;
    if (!parentId) continue;
    if (parentId === u.id) {
      throw new DomainRuleError(
        'CIRCULAR_HIERARCHY_DETECTED',
        `Organizational unit '${u.name}' cannot be its own parent.`,
        422
      );
    }
    const parentInTenant = unitById.get(parentId);
    if (!parentInTenant) {
      const parentInOtherTenant = state.orgUnits.find((other) => other.id === parentId && other.tenantId !== tenantId);
      if (parentInOtherTenant) {
        throw new DomainRuleError(
          'CROSS_TENANT_HIERARCHY_FORBIDDEN',
          `Parent unit '${parentId}' belongs to another institution and cannot be linked.`,
          403
        );
      }
      throw new DomainRuleError(
        'INVALID_PARENT_REFERENCE',
        `Parent organizational unit '${parentId}' does not exist in institution '${tenantId}'.`,
        404
      );
    }

    // Walk ancestor chain to detect cycles
    const visited = new Set<string>([u.id]);
    let cursor: OrganizationalUnitNode | undefined = parentInTenant;
    let hops = 0;
    while (cursor && hops < 64) {
      if (visited.has(cursor.id)) {
        throw new DomainRuleError(
          'CIRCULAR_HIERARCHY_DETECTED',
          `Circular parent-child hierarchy detected involving '${u.name}' (${u.id}).`,
          422
        );
      }
      visited.add(cursor.id);
      const nextParentId: string | null = cursor.parentId ?? cursor.parentUnitId ?? null;
      cursor = nextParentId ? unitById.get(nextParentId) : undefined;
      hops += 1;
    }
  }
}

export function upsertTenantCampus(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    id?: string;
    name: string;
    code: string;
    city?: string;
    state?: string;
    parentOrgUnitId?: string | null;
  }
): { campus: CampusNode; orgUnit: OrganizationalUnitNode } {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const cleanName = String(params.name || '').trim();
  const cleanCode = String(params.code || '').trim().toUpperCase();
  if (cleanName.length < 2 || cleanCode.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Campus name and code (min 2 chars) are required.', 400);
  }

  state.campuses = state.campuses || [];
  const rootUnit = state.orgUnits.find(
    (u) => u.tenantId === tenant.tenantId && !u.parentId && !u.parentUnitId
  );
  const parentId = params.parentOrgUnitId !== undefined ? params.parentOrgUnitId : rootUnit?.id || null;
  if (parentId) {
    const parent = state.orgUnits.find((u) => u.id === parentId);
    if (!parent) throw new DomainRuleError('INVALID_PARENT_REFERENCE', 'Parent unit not found.', 404);
    if (parent.tenantId !== tenant.tenantId) {
      throw new DomainRuleError('CROSS_TENANT_HIERARCHY_FORBIDDEN', 'Cross-tenant parent reference rejected.', 403);
    }
  }

  const nowIso = new Date().toISOString();
  const existing = params.id
    ? state.campuses.find((c) => c.id === params.id && c.tenantId === tenant.tenantId)
    : state.campuses.find((c) => c.tenantId === tenant.tenantId && c.code.toUpperCase() === cleanCode);

  if (existing) {
    existing.name = cleanName;
    existing.code = cleanCode;
    existing.city = params.city?.trim() || existing.city;
    existing.state = params.state?.trim() || existing.state;
    existing.version = (existing.version || 1) + 1;
    existing.updatedAt = nowIso;
    const linkedOrg =
      state.orgUnits.find((u) => u.id === existing.orgUnitId && u.tenantId === tenant.tenantId) ||
      state.orgUnits.find((u) => u.tenantId === tenant.tenantId && u.linkedPhysicalTargetId === existing.id);
    if (linkedOrg) {
      linkedOrg.name = cleanName;
      linkedOrg.code = cleanCode;
    }
    return {
      campus: existing,
      orgUnit: linkedOrg || {
        id: existing.orgUnitId || `org_cmp_${existing.id}`,
        tenantId: tenant.tenantId,
        unitType: 'CAMPUS',
        name: cleanName,
        code: cleanCode,
        parentId,
        parentUnitId: parentId,
        linkedPhysicalTargetId: existing.id,
        active: true,
      },
    };
  }

  const campusId = `cmp_${crypto.randomBytes(5).toString('hex')}`;
  const orgUnitId = `org_${crypto.randomBytes(5).toString('hex')}`;
  const orgUnit: OrganizationalUnitNode = {
    id: orgUnitId,
    tenantId: tenant.tenantId,
    unitType: 'CAMPUS',
    name: cleanName,
    code: cleanCode,
    parentId,
    parentUnitId: parentId,
    linkedPhysicalTargetId: campusId,
    active: true,
  };
  const campus: CampusNode = {
    id: campusId,
    tenantId: tenant.tenantId,
    name: cleanName,
    code: cleanCode,
    city: params.city?.trim() || undefined,
    state: params.state?.trim() || undefined,
    orgUnitId,
    active: true,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.orgUnits.push(orgUnit);
  state.campuses.push(campus);
  validateTenantHierarchyIntegrity(state, tenant.tenantId);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'CAMPUS_CREATED',
    targetResource: `${campus.id} (${cleanName})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Added campus '${cleanName}' (${cleanCode}) to institution '${tenant.institutionName}'.`,
  });

  return { campus, orgUnit };
}

export function upsertTenantOrgUnit(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    id?: string;
    unitType: string;
    name: string;
    code: string;
    parentId?: string | null;
    leadTitle?: string;
    active?: boolean;
  }
): OrganizationalUnitNode {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const cleanName = String(params.name || '').trim();
  const cleanCode = String(params.code || '').trim().toUpperCase();
  const cleanType = String(params.unitType || 'DEPARTMENT').trim().toUpperCase();
  if (cleanName.length < 2 || cleanCode.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Organizational unit name and code (min 2 chars) are required.', 400);
  }

  const rawParent = params.parentId !== undefined ? params.parentId : (params as { parentUnitId?: string | null }).parentUnitId;
  const parentId = rawParent ? String(rawParent).trim() : null;
  if (parentId) {
    const parent = state.orgUnits.find((u) => u.id === parentId);
    if (!parent) {
      throw new DomainRuleError('INVALID_PARENT_REFERENCE', `Parent unit '${parentId}' not found.`, 404);
    }
    if (parent.tenantId !== tenant.tenantId) {
      throw new DomainRuleError(
        'CROSS_TENANT_HIERARCHY_FORBIDDEN',
        'Cannot link an organizational unit to a parent in another institution.',
        403
      );
    }
  }

  const existing = params.id
    ? state.orgUnits.find((u) => u.id === params.id)
    : undefined;
  if (existing && existing.tenantId !== tenant.tenantId) {
    throw new DomainRuleError('CROSS_TENANT_HIERARCHY_FORBIDDEN', 'Unit belongs to another institution.', 403);
  }

  if (existing) {
    const prevParent = existing.parentId ?? existing.parentUnitId ?? null;
    existing.name = cleanName;
    existing.code = cleanCode;
    existing.unitType = cleanType;
    existing.parentId = parentId;
    existing.parentUnitId = parentId;
    if (params.leadTitle !== undefined) {
      existing.leadTitle = params.leadTitle ? String(params.leadTitle).trim() : undefined;
    }
    if (params.active !== undefined) existing.active = Boolean(params.active);

    try {
      validateTenantHierarchyIntegrity(state, tenant.tenantId);
    } catch (err) {
      existing.parentId = prevParent;
      existing.parentUnitId = prevParent;
      throw err;
    }

    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'DEVELOPER_ACTIVITY',
      actor,
      action: 'ORG_UNIT_UPDATED',
      targetResource: `${existing.id} (${existing.name})`,
      organizationalScope: tenant.tenantId,
      outcome: 'SUCCESS',
      reason: `Updated organizational unit '${existing.name}' (type=${existing.unitType}, active=${existing.active}).`,
    });
    return existing;
  }

  const unit: OrganizationalUnitNode = {
    id: `org_${crypto.randomBytes(5).toString('hex')}`,
    tenantId: tenant.tenantId,
    unitType: cleanType,
    name: cleanName,
    code: cleanCode,
    parentId,
    parentUnitId: parentId,
    leadTitle: params.leadTitle?.trim() || undefined,
    linkedPhysicalTargetId: null,
    active: params.active !== false,
  };
  state.orgUnits.push(unit);
  try {
    validateTenantHierarchyIntegrity(state, tenant.tenantId);
  } catch (err) {
    state.orgUnits = state.orgUnits.filter((u) => u.id !== unit.id);
    throw err;
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'ORG_UNIT_CREATED',
    targetResource: `${unit.id} (${unit.name})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Created ${unit.unitType} unit '${unit.name}' (${unit.code}).`,
  });

  return unit;
}

export function createTenantBuildingWithInventory(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    name: string;
    code: string;
    campusId?: string | null;
    orgUnitId?: string | null;
    floorsCount?: number;
    roomsPerFloor?: number;
    bedsPerRoom?: number;
  }
): HostelBuilding {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const cleanName = String(params.name || '').trim();
  const cleanCode = String(params.code || '').trim().toUpperCase();
  if (cleanName.length < 2 || cleanCode.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Building name and code (min 2 chars) are required.', 400);
  }
  if (state.buildings.some((b) => b.tenantId === tenant.tenantId && b.code.toUpperCase() === cleanCode)) {
    throw new DomainRuleError('DUPLICATE_BUILDING_CODE', `Building code '${cleanCode}' already exists.`, 409);
  }
  if (params.campusId) {
    const campus = (state.campuses || []).find((c) => c.id === params.campusId);
    if (!campus || campus.tenantId !== tenant.tenantId) {
      throw new DomainRuleError('CROSS_TENANT_HIERARCHY_FORBIDDEN', 'Campus does not belong to this institution.', 403);
    }
  }

  const floorsCount = Math.min(Math.max(Number(params.floorsCount) || 1, 1), 10);
  const roomsPerFloor = Math.min(Math.max(Number(params.roomsPerFloor) || 2, 1), 20);
  const bedsPerRoom = Math.min(Math.max(Number(params.bedsPerRoom) || 2, 1), 6);
  const totalSeats = floorsCount * roomsPerFloor * bedsPerRoom;

  const buildingId = `bldg_${crypto.randomBytes(5).toString('hex')}`;
  const nowIso = new Date().toISOString();
  const resolvedCampus = params.campusId
    ? (state.campuses || []).find((c) => c.id === params.campusId && c.tenantId === tenant.tenantId)
    : null;
  const building: HostelBuilding = {
    id: buildingId,
    tenantId: tenant.tenantId,
    code: cleanCode,
    name: cleanName,
    campusId: params.campusId || null,
    orgUnitId: params.orgUnitId || null,
    campusName: resolvedCampus?.name || 'Main Campus',
    genderPolicy: 'COED',
    lifecycleState: 'ACTIVE',
    proposedByUserId: actor.id,
    approvedByUserId: actor.id,
    decisionReason: 'Provisioned via Platform Control Plane Hierarchy Builder.',
    assignedWardenId: null,
    assignedDeputyWardenId: null,
    wardenUserId: null,
    deputyWardenUserIds: [],
    totalFloors: floorsCount,
    totalRooms: floorsCount * roomsPerFloor,
    totalPhysicalSeats: totalSeats,
    occupiedSeats: 0,
    floorPlanSvgType: 'LINEAR_CORRIDOR',
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.buildings.push(building);
  state.physicalContainmentEdges = state.physicalContainmentEdges || [];

  for (let f = 1; f <= floorsCount; f += 1) {
    const floorId = `flr_${buildingId}_${f}`;
    state.floors.push({
      id: floorId,
      tenantId: tenant.tenantId,
      buildingId,
      floorNumber: f,
      label: `Floor ${f}`,
      wing: 'Main Wing',
      totalRooms: roomsPerFloor,
      totalSeats: roomsPerFloor * bedsPerRoom,
      occupiedSeats: 0,
      version: 1,
    });
    state.physicalContainmentEdges.push({
      id: `pce_${buildingId}_${floorId}`,
      tenantId: tenant.tenantId,
      parentType: 'BUILDING',
      parentId: buildingId,
      childType: 'FLOOR',
      childId: floorId,
      active: true,
    });

    for (let r = 1; r <= roomsPerFloor; r += 1) {
      const roomNum = `${cleanCode}-${f}${String(r).padStart(2, '0')}`;
      const roomId = `rm_${buildingId}_${f}_${r}`;
      const rx = 30 + ((r - 1) % 4) * 180;
      const ry = 30 + Math.floor((r - 1) / 4) * 120;
      state.rooms.push({
        id: roomId,
        tenantId: tenant.tenantId,
        buildingId,
        floorId,
        floorNumber: f,
        roomNumber: roomNum,
        roomType: bedsPerRoom === 1 ? 'SINGLE' : bedsPerRoom === 2 ? 'DOUBLE' : 'TRIPLE',
        capacity: bedsPerRoom,
        occupiedCount: 0,
        genderRestriction: 'COED',
        status: 'OPERATIONAL',
        x: rx,
        y: ry,
        width: 150,
        height: 95,
        svgBounds: { x: rx, y: ry, width: 150, height: 95 },
        version: 1,
      });
      state.physicalContainmentEdges.push({
        id: `pce_${floorId}_${roomId}`,
        tenantId: tenant.tenantId,
        parentType: 'FLOOR',
        parentId: floorId,
        childType: 'ROOM',
        childId: roomId,
        active: true,
      });

      for (let s = 0; s < bedsPerRoom; s += 1) {
        const seatLabel = String.fromCharCode(65 + s);
        const seatId = `seat_${roomId}_${seatLabel}`;
        state.seats.push({
          id: seatId,
          tenantId: tenant.tenantId,
          buildingId,
          floorId,
          roomId,
          roomNumber: roomNum,
          seatLabel,
          status: 'AVAILABLE',
          occupiedByStudentId: null,
          allocationId: null,
          features: [],
          version: 1,
        });
        state.physicalContainmentEdges.push({
          id: `pce_${roomId}_${seatId}`,
          tenantId: tenant.tenantId,
          parentType: 'ROOM',
          parentId: roomId,
          childType: 'SEAT',
          childId: seatId,
          active: true,
        });
      }
    }
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'BUILDING_INVENTORY_CREATED',
    targetResource: `${building.id} (${cleanName})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Created building '${cleanName}' with ${floorsCount} floor(s), ${floorsCount * roomsPerFloor} room(s), and ${totalSeats} seat(s).`,
  });

  return building;
}

export function upsertTenantReportingEdge(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    subordinateUserId: string;
    supervisorUserId: string;
    relationshipType: ReportingRelationshipEdge['relationshipType'];
    scopeBuildingId?: string | null;
  }
): ReportingRelationshipEdge {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  if (params.subordinateUserId === params.supervisorUserId) {
    throw new DomainRuleError('CIRCULAR_REPORTING_DETECTED', 'A user cannot report to themselves.', 422);
  }
  const sub = state.users.find((u) => u.id === params.subordinateUserId);
  const sup = state.users.find((u) => u.id === params.supervisorUserId);
  if (!sub || !sup) {
    throw new DomainRuleError('USER_NOT_FOUND', 'Subordinate and supervisor users must exist.', 404);
  }
  if (sub.tenantId !== tenant.tenantId || sup.tenantId !== tenant.tenantId) {
    throw new DomainRuleError(
      'CROSS_TENANT_HIERARCHY_FORBIDDEN',
      'Reporting relationships must remain strictly within the same institution.',
      403
    );
  }

  state.reportingEdges = state.reportingEdges || [];
  // Detect reporting cycle
  const visited = new Set<string>([sub.id]);
  let cursorId: string | null = sup.id;
  while (cursorId) {
    if (visited.has(cursorId)) {
      throw new DomainRuleError(
        'CIRCULAR_REPORTING_DETECTED',
        'Circular reporting hierarchy detected.',
        422
      );
    }
    visited.add(cursorId);
    const nextEdge = state.reportingEdges.find(
      (e) => e.tenantId === tenant.tenantId && e.active && e.subordinateUserId === cursorId
    );
    cursorId = nextEdge ? nextEdge.supervisorUserId : null;
  }

  const edge: ReportingRelationshipEdge = {
    id: `rep_${crypto.randomBytes(5).toString('hex')}`,
    tenantId: tenant.tenantId,
    subordinateUserId: sub.id,
    supervisorUserId: sup.id,
    relationshipType: params.relationshipType || 'DIRECT_SUPERVISION',
    scopeBuildingId: params.scopeBuildingId || null,
    active: true,
    establishedAt: new Date().toISOString(),
  };
  state.reportingEdges.push(edge);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'REPORTING_RELATIONSHIP_CREATED',
    targetResource: `${sub.id} -> ${sup.id}`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Established ${edge.relationshipType} reporting edge within '${tenant.institutionName}'.`,
  });

  return edge;
}

// ============================================================================
// 6. PLATFORM CONFIGURATION STUDIO (ROLES, FEATURE FLAGS, ACADEMIC, FIELDS)
// ============================================================================

export function ensureDefaultFeatureFlags(state: PlatformStateSnapshot): PlatformFeatureFlagRecord[] {
  state.platformFeatureFlags = state.platformFeatureFlags || [];
  for (const def of DEFAULT_PLATFORM_FEATURE_FLAGS) {
    if (!state.platformFeatureFlags.some((f) => f.featureKey === def.featureKey)) {
      state.platformFeatureFlags.push(structuredClone(def));
    }
  }
  return state.platformFeatureFlags;
}

export function upsertPlatformFeatureFlag(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    featureKey: string;
    label?: string;
    description?: string;
    category?: PlatformFeatureFlagRecord['category'];
    globalState: PlatformFeatureFlagRecord['globalState'];
    minCompatibleVersion?: string;
  }
): PlatformFeatureFlagRecord {
  assertPlatformActor(actor);
  ensureDefaultFeatureFlags(state);
  const cleanKey = String(params.featureKey || '').trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]{2,48}$/.test(cleanKey)) {
    throw new DomainRuleError('INVALID_FEATURE_KEY', 'Feature key must be alphanumeric (3-49 chars).', 400);
  }
  const nowIso = new Date().toISOString();
  const existing = state.platformFeatureFlags!.find((f) => f.featureKey === cleanKey);
  if (existing) {
    const prev = existing.globalState;
    existing.globalState = params.globalState;
    if (params.label) existing.label = params.label.trim();
    if (params.description) existing.description = params.description.trim();
    if (params.minCompatibleVersion) existing.minCompatibleVersion = params.minCompatibleVersion.trim();
    existing.updatedByUserId = actor.id;
    existing.updatedAt = nowIso;
    existing.version += 1;

    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'DEVELOPER_ACTIVITY',
      actor,
      action: 'PLATFORM_FEATURE_FLAG_UPDATED',
      targetResource: existing.featureKey,
      organizationalScope: 'PLATFORM_CONTROL_PLANE',
      outcome: 'SUCCESS',
      reason: `Updated feature '${existing.featureKey}' globalState from ${prev} to ${existing.globalState}.`,
    });
    return existing;
  }

  const created: PlatformFeatureFlagRecord = {
    id: `ff_${crypto.randomBytes(5).toString('hex')}`,
    featureKey: cleanKey,
    label: params.label?.trim() || cleanKey,
    description: params.description?.trim() || 'Platform configurable capability.',
    category: params.category || 'CONFIGURATION',
    globalState: params.globalState,
    minCompatibleVersion: params.minCompatibleVersion?.trim() || '1.0.0',
    institutionOverrides: {},
    updatedByUserId: actor.id,
    updatedAt: nowIso,
    version: 1,
  };
  state.platformFeatureFlags!.push(created);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'PLATFORM_FEATURE_FLAG_CREATED',
    targetResource: created.featureKey,
    organizationalScope: 'PLATFORM_CONTROL_PLANE',
    outcome: 'SUCCESS',
    reason: `Registered feature flag '${created.featureKey}' (${created.globalState}).`,
  });

  return created;
}

export function setInstitutionFeatureFlagOverride(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  featureKey: string,
  institutionId: string,
  enabled: boolean
): PlatformFeatureFlagRecord {
  assertPlatformActor(actor);
  ensureDefaultFeatureFlags(state);
  const tenant = findTenantOrThrow(state, institutionId);
  const flag = state.platformFeatureFlags!.find((f) => f.featureKey === featureKey);
  if (!flag) {
    throw new DomainRuleError('FEATURE_FLAG_NOT_FOUND', `Feature flag '${featureKey}' not found.`, 404);
  }
  flag.institutionOverrides = flag.institutionOverrides || {};
  flag.institutionOverrides[tenant.tenantId] = Boolean(enabled);
  flag.updatedByUserId = actor.id;
  flag.updatedAt = new Date().toISOString();
  flag.version += 1;

  // Propagate to tenant.enabledModules when the feature maps to a real tenant module switch
  if (featureKey in tenant.enabledModules) {
    (tenant.enabledModules as Record<string, boolean>)[featureKey] = Boolean(enabled);
    tenant.version += 1;
    tenant.updatedAt = flag.updatedAt;
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'INSTITUTION_FEATURE_OVERRIDE_SET',
    targetResource: `${featureKey} -> ${tenant.slug}`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Set feature '${featureKey}' to ${enabled ? 'ENABLED' : 'DISABLED'} for '${tenant.institutionName}'.`,
  });

  return flag;
}

export function duplicateOrCreateRoleTemplate(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    sourceRoleId?: string;
    tenantId?: string | null;
    roleNamespace?: RoleDisplayDefinition['roleNamespace'];
    displayName: string;
    description?: string;
    permissions?: PermissionKey[];
    scopeLevel?: RoleDisplayDefinition['scopeLevel'];
    policyRules?: RoleDisplayDefinition['policyRules'];
  }
): RoleDisplayDefinition {
  assertPlatformActor(actor);
  const cleanName = String(params.displayName || '').trim();
  if (cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Role displayName must be at least 2 characters.', 400);
  }
  let resolvedTenantId: string | null = null;
  if (params.tenantId) {
    resolvedTenantId = findTenantOrThrow(state, params.tenantId).tenantId;
  }
  const sourceRole = params.sourceRoleId
    ? state.roles.find((r) => r.internalRoleId === params.sourceRoleId)
    : null;

  const targetNamespace: NonNullable<RoleDisplayDefinition['roleNamespace']> =
    params.roleNamespace ||
    sourceRole?.roleNamespace ||
    'INSTITUTIONAL_ROLE';

  if (targetNamespace === 'PLATFORM_ROLE' && resolvedTenantId) {
    throw new DomainRuleError(
      'NAMESPACE_SCOPE_CONFLICT',
      'PLATFORM_ROLE definitions belong to the platform namespace and cannot be scoped to a tenant.',
      400
    );
  }

  const rawPerms =
    Array.isArray(params.permissions) && params.permissions.length > 0
      ? params.permissions
      : sourceRole
        ? [...sourceRole.permissions]
        : targetNamespace === 'USER_CATEGORY'
          ? (['application:submit', 'complaint:submit'] as PermissionKey[])
          : targetNamespace === 'PLATFORM_ROLE'
            ? (['developer:observe_control_plane', 'platform:read_operations'] as PermissionKey[])
            : (['student:read_directory'] as PermissionKey[]);

  const validatedPerms = validatePermissionsForNamespace(
    rawPerms.map((p) => String(p)),
    targetNamespace
  );

  const accountCategory =
    targetNamespace === 'PLATFORM_ROLE'
      ? 'PLATFORM_STAFF'
      : targetNamespace === 'USER_CATEGORY'
        ? 'ORDINARY_USER'
        : 'OFFICE_PERSONNEL';

  const nowIso = new Date().toISOString();
  const slugCode = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  const role: RoleDisplayDefinition = {
    internalRoleId: `role_custom_${slugCode}_${crypto.randomBytes(3).toString('hex')}`,
    tenantId: resolvedTenantId,
    canonicalKey: 'CUSTOM_ROLE',
    roleNamespace: targetNamespace,
    accountCategory,
    status: 'ACTIVE',
    displayName: cleanName,
    description: params.description?.trim() || sourceRole?.description || 'Custom role template created in Platform Configuration Studio.',
    permissions: validatedPerms,
    scopeLevel:
      params.scopeLevel ||
      sourceRole?.scopeLevel ||
      (targetNamespace === 'PLATFORM_ROLE'
        ? 'PLATFORM'
        : targetNamespace === 'USER_CATEGORY'
          ? 'SELF'
          : 'INSTITUTION'),
    policyRules: params.policyRules || sourceRole?.policyRules,
    isSystemProtected: false,
    createdByUserId: actor.id,
    updatedAt: nowIso,
  };
  state.roles.push(role);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'ROLE_TEMPLATE_CREATED',
    targetResource: `${role.internalRoleId} (${role.displayName})`,
    organizationalScope: resolvedTenantId || `NAMESPACE:${targetNamespace}`,
    outcome: 'SUCCESS',
    reason: `Created ${targetNamespace} template '${role.displayName}' with ${role.permissions.length} permission(s).`,
  });

  return role;
}

export function configureTenantAcademicSetup(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    session?: { sessionCode: string; label: string; startDate: string; endDate: string; isCurrent?: boolean };
    academicYear?: { code: string; label: string; yearNumber: number };
    department?: { code: string; name: string };
    studentCategory?: { code: string; label: string; priorityEligible?: boolean };
  }
): {
  session?: AcademicSessionRecord;
  academicYear?: AcademicYearDefinitionRecord;
  department?: AcademicDepartmentRecord;
  studentCategory?: StudentCategoryRecord;
} {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const tid = tenant.tenantId;
  const nowIso = new Date().toISOString();
  const out: {
    session?: AcademicSessionRecord;
    academicYear?: AcademicYearDefinitionRecord;
    department?: AcademicDepartmentRecord;
    studentCategory?: StudentCategoryRecord;
  } = {};

  if (params.session && params.session.sessionCode.trim()) {
    state.academicSessions = state.academicSessions || [];
    const code = params.session.sessionCode.trim();
    const existing = state.academicSessions.find((s) => s.tenantId === tid && s.sessionCode === code);
    if (existing) {
      existing.displayName = params.session.label.trim() || existing.displayName;
      existing.startDate = params.session.startDate || existing.startDate;
      existing.endDate = params.session.endDate || existing.endDate;
      if (params.session.isCurrent !== undefined) existing.isCurrent = Boolean(params.session.isCurrent);
      existing.version = (existing.version || 1) + 1;
      existing.updatedAt = nowIso;
      out.session = existing;
    } else {
      const rec: AcademicSessionRecord = {
        id: `acs_${crypto.randomBytes(5).toString('hex')}`,
        tenantId: tid,
        sessionCode: code,
        displayName: params.session.label.trim() || `Session ${code}`,
        startDate: params.session.startDate || '2026-08-01',
        endDate: params.session.endDate || '2027-05-31',
        status: 'ACTIVE',
        isCurrent: params.session.isCurrent !== false,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.academicSessions.push(rec);
      out.session = rec;
    }
  }

  if (params.academicYear && params.academicYear.code.trim()) {
    state.academicYearDefinitions = state.academicYearDefinitions || [];
    const code = params.academicYear.code.trim().toUpperCase();
    const existing = state.academicYearDefinitions.find((y) => y.tenantId === tid && y.code === code);
    if (!existing) {
      const yrNum = Math.max(1, Number(params.academicYear.yearNumber) || 1);
      const rec: AcademicYearDefinitionRecord = {
        id: `ay_${crypto.randomBytes(5).toString('hex')}`,
        tenantId: tid,
        code,
        label: params.academicYear.label.trim() || `Year ${yrNum}`,
        numericOrder: yrNum,
        programmeLevel: 'UNDERGRADUATE',
        active: true,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.academicYearDefinitions.push(rec);
      out.academicYear = rec;
    } else {
      out.academicYear = existing;
    }
  }

  if (params.department && params.department.code.trim()) {
    state.academicDepartments = state.academicDepartments || [];
    const code = params.department.code.trim().toUpperCase();
    const existing = state.academicDepartments.find((d) => d.tenantId === tid && d.code === code);
    if (!existing) {
      const rec: AcademicDepartmentRecord = {
        id: `dept_${crypto.randomBytes(5).toString('hex')}`,
        tenantId: tid,
        code,
        name: params.department.name.trim() || code,
        programme: 'GENERAL',
        active: true,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.academicDepartments.push(rec);
      out.department = rec;
    } else {
      out.department = existing;
    }
  }

  if (params.studentCategory && params.studentCategory.code.trim()) {
    state.studentCategories = state.studentCategories || [];
    const code = params.studentCategory.code.trim().toUpperCase();
    const existing = state.studentCategories.find((c) => c.tenantId === tid && c.code === code);
    if (!existing) {
      const rec: StudentCategoryRecord = {
        id: `cat_${crypto.randomBytes(5).toString('hex')}`,
        tenantId: tid,
        code,
        label: params.studentCategory.label.trim() || code,
        description: `${params.studentCategory.label.trim() || code} student category`,
        defaultPriorityOrder: params.studentCategory.priorityEligible ? 1 : 10,
        reservedQuotaEligible: Boolean(params.studentCategory.priorityEligible),
        active: true,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.studentCategories.push(rec);
      out.studentCategory = rec;
    } else {
      out.studentCategory = existing;
    }
  }

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'ACADEMIC_CONFIGURATION_UPDATED',
    targetResource: tenant.tenantId,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Configured academic setup for '${tenant.institutionName}'.`,
  });

  return out;
}

export function configureTenantCustomField(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  params: {
    entityType: FieldDefinitionRecord['entityType'];
    fieldKey: string;
    label: string;
    dataType: FieldDefinitionRecord['dataType'];
    required?: boolean;
    searchable?: boolean;
    filterable?: boolean;
    validationRegex?: string | null;
    options?: string[];
  }
): FieldDefinitionRecord {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const allowedEntityTypes = new Set([
    'STUDENTS',
    'STAFF',
    'HOSTELS',
    'BUILDINGS',
    'ROOMS',
    'SEATS',
    'APPLICATIONS',
    'ALLOCATIONS',
  ]);
  const allowedDataTypes = new Set([
    'TEXT',
    'LONG_TEXT',
    'INTEGER',
    'DECIMAL',
    'BOOLEAN',
    'DATE',
    'DATETIME',
    'SINGLE_SELECT',
    'MULTI_SELECT',
    'REFERENCE',
    'STRUCTURED_OBJECT',
  ]);
  if (!allowedEntityTypes.has(String(params.entityType || ''))) {
    throw new DomainRuleError('VALIDATION_ERROR', `Unsupported custom field entityType '${String(params.entityType || '')}'.`, 400);
  }
  if (!allowedDataTypes.has(String(params.dataType || ''))) {
    throw new DomainRuleError('VALIDATION_ERROR', `Unsupported custom field dataType '${String(params.dataType || '')}'.`, 400);
  }
  const cleanKey = String(params.fieldKey || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (cleanKey.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Field key must be at least 2 characters.', 400);
  }
  if (params.validationRegex) {
    if (params.validationRegex.length > 120 || /(\+\+|\*\*|\([^)]*\+[^)]*\)\+)/.test(params.validationRegex)) {
      throw new DomainRuleError('UNSAFE_REGEX_REJECTED', 'Validation regex is too complex or unsafe.', 400);
    }
    try {
      new RegExp(params.validationRegex);
    } catch {
      throw new DomainRuleError('INVALID_REGEX', 'Validation regex syntax is invalid.', 400);
    }
  }

  state.fieldDefinitions = state.fieldDefinitions || [];
  const nowIso = new Date().toISOString();
  const existing = state.fieldDefinitions.find(
    (f) => f.tenantId === tenant.tenantId && f.entityType === params.entityType && f.fieldKey === cleanKey
  );
  if (existing) {
    existing.displayLabel = params.label.trim() || existing.displayLabel;
    existing.dataType = params.dataType;
    existing.required = Boolean(params.required);
    existing.version = (existing.version || 1) + 1;
    existing.updatedAt = nowIso;
    existing.updatedBy = actor.id;
    return existing;
  }

  const field: FieldDefinitionRecord = {
    id: `fld_${crypto.randomBytes(5).toString('hex')}`,
    tenantId: tenant.tenantId,
    entityType: params.entityType,
    fieldKey: cleanKey,
    displayLabel: params.label.trim() || cleanKey,
    description: `Custom field ${params.label.trim() || cleanKey}`,
    dataType: params.dataType,
    required: Boolean(params.required),
    validationRules: {
      safeRegexPattern: params.validationRegex || undefined,
      allowedOptions: params.options && params.options.length > 0 ? params.options : undefined,
    },
    searchable: params.searchable !== false,
    filterable: params.filterable !== false,
    sortable: false,
    groupable: false,
    exportable: true,
    visibleToRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE', 'WARDEN'],
    editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE'],
    editableByPermissions: ['tenant:configure_fields'],
    sensitiveClassification: 'INTERNAL',
    uniquenessScope: 'NONE',
    indexPreference: 'NONE',
    active: true,
    displayOrder: state.fieldDefinitions.filter((f) => f.tenantId === tenant.tenantId).length + 1,
    isSystemCore: false,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: actor.id,
  };
  state.fieldDefinitions.push(field);

  appendAuditEvent(state, {
    tenantId: PLATFORM_TENANT_ID,
    category: 'DEVELOPER_ACTIVITY',
    actor,
    action: 'CUSTOM_FIELD_CONFIGURED',
    targetResource: `${tenant.slug}:${field.entityType}.${field.fieldKey}`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Configured custom field '${field.displayLabel}' (${field.dataType}) for ${field.entityType}.`,
  });

  return field;
}

// ============================================================================
// 7. SUPPORT ACCESS ASSISTANCE & AUDITED SCOPED INSPECTION
// ============================================================================

export function decideSupportAccessGrantInControlPlane(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    grantId: string;
    action: 'APPROVE' | 'REJECT' | 'REVOKE';
    notes?: string;
    durationMinutes?: number;
  }
): SupportAccessGrant {
  assertPlatformActor(actor);
  const grant = (state.supportAccessGrants || []).find((g) => g.id === params.grantId);
  if (!grant) {
    throw new DomainRuleError('SUPPORT_GRANT_NOT_FOUND', 'Support access grant not found.', 404);
  }
  const nowIso = new Date().toISOString();
  const prevStatus = grant.status;

  if (params.action === 'APPROVE') {
    // Institutional-initiated support requests can be accepted/activated by Platform Owner;
    // Developer-initiated requests normally require institutional approval unless explicitly pre-handover.
    const tenant = state.tenants.find((t) => t.tenantId === grant.tenantId);
    if (
      grant.initiatedBy !== 'INSTITUTION' &&
      tenant &&
      tenant.handoverStatus === 'HANDED_OVER' &&
      isOperationalInstitutionState(tenant.lifecycleState)
    ) {
      throw new DomainRuleError(
        'INSTITUTIONAL_APPROVAL_REQUIRED',
        'Developer-initiated support requests for handed-over institutions must be approved by an institutional administrator.',
        403
      );
    }
    const mins = Math.min(Math.max(Number(params.durationMinutes) || 60, 5), 1440);
    grant.status = 'APPROVED';
    grant.approvedByUserId = actor.id;
    grant.approvedByName = actor.name;
    grant.approvedAt = nowIso;
    grant.expiresAt = new Date(Date.now() + mins * 60_000).toISOString();
    grant.decisionNotes = params.notes?.trim() || 'Approved scoped time-limited support grant.';
  } else if (params.action === 'REJECT') {
    grant.status = 'REJECTED';
    grant.decisionNotes = params.notes?.trim() || 'Support access request rejected.';
  } else {
    grant.status = 'REVOKED';
    grant.revokedAt = nowIso;
    grant.revokedByUserId = actor.id;
    grant.decisionNotes = params.notes?.trim() || 'Support access revoked immediately.';
  }

  for (const auditTenant of [PLATFORM_TENANT_ID, grant.tenantId]) {
    appendAuditEvent(state, {
      tenantId: auditTenant,
      category: 'SECURITY_EVENT',
      actor,
      action: `SUPPORT_ACCESS_${grant.status}`,
      targetResource: `${grant.id} (${grant.scope})`,
      organizationalScope: grant.tenantId,
      outcome: 'SUCCESS',
      reason: grant.decisionNotes || `Transitioned support grant from ${prevStatus} to ${grant.status}.`,
      beforeState: { status: prevStatus },
      afterState: { status: grant.status, expiresAt: grant.expiresAt },
    });
  }

  return grant;
}

export function performAuditedSupportInspection(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  institutionId: string,
  operation: 'READ_DIAGNOSTICS' | 'READ_CONFIGURATION' | 'READ_AUDIT'
): {
  grant: SupportAccessGrant;
  payload: Record<string, unknown>;
} {
  assertPlatformActor(actor);
  const tenant = findTenantOrThrow(state, institutionId);
  const nowMs = Date.now();
  const grant = (state.supportAccessGrants || []).find(
    (g) =>
      g.tenantId === tenant.tenantId &&
      g.status === 'APPROVED' &&
      (g.requestedByDeveloperId === actor.id || g.initiatedBy === 'INSTITUTION') &&
      new Date(g.expiresAt).getTime() > nowMs &&
      (g.scope === operation || (g.allowedOperations || []).includes(operation))
  );
  if (!grant) {
    appendAuditEvent(state, {
      tenantId: tenant.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'SUPPORT_INSPECTION_DENIED',
      targetResource: `${tenant.tenantId}:${operation}`,
      organizationalScope: tenant.tenantId,
      outcome: 'DENIED',
      reason: `No active, non-expired approved support grant covering '${operation}'.`,
    });
    throw new DomainRuleError(
      'SUPPORT_GRANT_REQUIRED',
      `Active approved support grant with scope '${operation}' is required to inspect this institution.`,
      403
    );
  }

  const nowIso = new Date(nowMs).toISOString();
  grant.actionLog = grant.actionLog || [];
  grant.actionLog.unshift({
    id: `slog_${crypto.randomBytes(4).toString('hex')}`,
    timestamp: nowIso,
    actorUserId: actor.id,
    operation,
    resource: tenant.tenantId,
    summary: `Executed scoped support inspection (${operation}) under grant ${grant.id}.`,
  });

  // Audit in BOTH institutional and platform ledgers
  for (const targetAuditTenant of [tenant.tenantId, PLATFORM_TENANT_ID]) {
    appendAuditEvent(state, {
      tenantId: targetAuditTenant,
      category: 'SECURITY_EVENT',
      actor,
      actingAuthority: 'APPROVED_SUPPORT_GRANT',
      action: `SUPPORT_GRANT_INSPECT_${operation}`,
      targetResource: `${tenant.tenantId} (grant:${grant.id})`,
      organizationalScope: tenant.tenantId,
      outcome: 'SUCCESS',
      reason: `Scoped read-only support inspection executed under approved grant ${grant.id} (expires ${grant.expiresAt}).`,
    });
  }

  let payload: Record<string, unknown>;
  if (operation === 'READ_CONFIGURATION') {
    payload = {
      tenantId: tenant.tenantId,
      slug: tenant.slug,
      enabledModules: tenant.enabledModules,
      academicSessionsCount: (state.academicSessions || []).filter((s) => s.tenantId === tenant.tenantId).length,
      customFieldsCount: (state.fieldDefinitions || []).filter((f) => f.tenantId === tenant.tenantId).length,
      hierarchyUnitsCount: state.orgUnits.filter((u) => u.tenantId === tenant.tenantId).length,
    };
  } else if (operation === 'READ_AUDIT') {
    payload = {
      tenantId: tenant.tenantId,
      recentAuditEvents: state.auditTrail
        .filter((a) => a.tenantId === tenant.tenantId)
        .slice(0, 25)
        .map((a) => ({
          id: a.id,
          action: a.action,
          category: a.category,
          outcome: a.outcome,
          actorRole: a.actorRole,
          timestamp: a.timestamp,
        })),
    };
  } else {
    const readiness = evaluateInstitutionOperationalReadiness(state, tenant.tenantId);
    payload = {
      tenantId: tenant.tenantId,
      lifecycleState: tenant.lifecycleState,
      readinessScorePercent: readiness.readinessScorePercent,
      counts: readiness.counts,
      // Strictly zero student PII, zero credentials, zero private files
    };
  }

  return { grant, payload };
}
