/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Three-Tier Identity, Account Category & 3-Namespace Configurable Role Engine.
 *
 * Architectural & Security Invariants:
 * 1. Three immutable account categories:
 *    - PLATFORM_STAFF (`__PLATFORM__`): DORMEX internal staff/operators.
 *    - OFFICE_PERSONNEL (tenant-scoped): Institutional executives, wardens, officers, auditors.
 *    - ORDINARY_USER (tenant-scoped): Students / applicants / residents.
 * 2. Three strict role namespaces:
 *    - PLATFORM_ROLE -> PLATFORM_STAFF only.
 *    - INSTITUTIONAL_ROLE -> OFFICE_PERSONNEL only.
 *    - USER_CATEGORY -> ORDINARY_USER only (strictly zero administrative permissions).
 * 3. Assigning a role NEVER mutates or promotes an account's `accountCategory`.
 * 4. Bulk user import (CSV/JSON) with preview, field mapping, duplicate & identifier regex checks,
 *    pre-registered activation enforcement, and immediate sessionVersion revocation.
 */

import crypto from 'crypto';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import {
  authorizeMultiRoleOperation,
  computeEffectivePermissionsForUser,
} from './authorizationEngine';
import {
  getActiveIdentifierProfile,
  validateCandidateIdentifier,
} from './configurableSchemaEngine';
import {
  getEffectiveAccountCategory,
  getPermissionRegistry,
  getPermissionsForNamespace,
  validatePermissionsForNamespace,
} from './permissionRegistry';
import { PLATFORM_TENANT_ID } from './sessionAuth';
import {
  AccountCategory,
  AuthorityAssignmentEdge,
  AuthorityScopeType,
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  RoleDisplayDefinition,
  RoleNamespace,
  RolePermissionPolicyRules,
  StudentRecord,
  TenantBrandingConfig,
} from './types';

function assertActorCanManageRoles(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  roleNamespace: RoleNamespace,
  tenantId: string | null
): void {
  const actorCategory = getEffectiveAccountCategory(actor);
  if (actorCategory === 'PLATFORM_STAFF' && actor.tenantId === PLATFORM_TENANT_ID) {
    return;
  }
  if (roleNamespace === 'PLATFORM_ROLE') {
    throw new DomainRuleError(
      'PRIVILEGE_ESCALATION_BLOCKED',
      'Institutional personnel cannot create or modify PLATFORM_ROLE definitions.',
      403
    );
  }
  if (!tenantId || tenantId !== actor.tenantId) {
    throw new DomainRuleError(
      'TENANT_ISOLATION_VIOLATION',
      'Institutional role changes must target your own tenant.',
      403
    );
  }
  const requiredPerm: PermissionKey =
    roleNamespace === 'USER_CATEGORY' ? 'tenant:manage_user_categories' : 'tenant:manage_roles';
  try {
    authorizeMultiRoleOperation(state, actor.id, requiredPerm, {
      targetTenantId: tenantId,
      requireInstitutionScope: true,
    });
  } catch (err) {
    if (roleNamespace === 'USER_CATEGORY') {
      authorizeMultiRoleOperation(state, actor.id, 'tenant:manage_roles', {
        targetTenantId: tenantId,
        requireInstitutionScope: true,
      });
    } else {
      throw err;
    }
  }
}

function assertActorCanManageTenantPeople(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  requiredPerm: PermissionKey
): void {
  if (getEffectiveAccountCategory(actor) === 'PLATFORM_STAFF' && actor.tenantId === PLATFORM_TENANT_ID) {
    return;
  }
  authorizeMultiRoleOperation(state, actor.id, requiredPerm, {
    targetTenantId: tenantId,
    requireInstitutionScope: true,
  });
}

// ============================================================================
// 1. THREE-NAMESPACE CONFIGURABLE ROLE STUDIO
// ============================================================================

export function listRolesByNamespace(
  state: PlatformStateSnapshot,
  params?: {
    roleNamespace?: RoleNamespace;
    tenantId?: string | null;
    includeArchived?: boolean;
  }
): RoleDisplayDefinition[] {
  return (state.roles || []).filter((r) => {
    const ns: RoleNamespace =
      r.roleNamespace ||
      (r.canonicalKey === 'DEVELOPER_OBSERVER'
        ? 'PLATFORM_ROLE'
        : r.canonicalKey === 'STUDENT'
          ? 'USER_CATEGORY'
          : 'INSTITUTIONAL_ROLE');
    if (params?.roleNamespace && ns !== params.roleNamespace) return false;
    if (!params?.includeArchived && r.status === 'ARCHIVED') return false;
    if (params?.tenantId) {
      return !r.tenantId || r.tenantId === params.tenantId;
    }
    return true;
  });
}

export function upsertRoleInThreeTierStudio(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    internalRoleId?: string;
    duplicateFromRoleId?: string;
    tenantId?: string | null;
    roleNamespace: RoleNamespace;
    displayName: string;
    description?: string;
    permissions?: string[];
    scopeLevel?: RoleDisplayDefinition['scopeLevel'];
    policyRules?: RolePermissionPolicyRules;
    status?: 'ACTIVE' | 'DISABLED' | 'ARCHIVED';
  }
): RoleDisplayDefinition {
  const resolvedTenantId =
    params.roleNamespace === 'PLATFORM_ROLE' ? null : params.tenantId?.trim() || null;

  if (resolvedTenantId) {
    const tenantExists = state.tenants.some((t) => t.tenantId === resolvedTenantId);
    if (!tenantExists) {
      throw new DomainRuleError('INSTITUTION_NOT_FOUND', `Institution '${resolvedTenantId}' not found.`, 404);
    }
  }

  assertActorCanManageRoles(state, actor, params.roleNamespace, resolvedTenantId);

  const cleanName = String(params.displayName || '').trim();
  if (cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Role displayName must be at least 2 characters.', 400);
  }

  let templateRole: RoleDisplayDefinition | undefined;
  if (params.duplicateFromRoleId) {
    templateRole = state.roles.find((r) => r.internalRoleId === params.duplicateFromRoleId);
    if (!templateRole) {
      throw new DomainRuleError('TEMPLATE_ROLE_NOT_FOUND', 'Source role for duplication not found.', 404);
    }
  }

  const candidatePermissions =
    Array.isArray(params.permissions) && params.permissions.length > 0
      ? params.permissions
      : templateRole?.permissions || [];

  const validatedPermissions = validatePermissionsForNamespace(
    candidatePermissions.map((p) => String(p)),
    params.roleNamespace
  );

  // Enforce permission ceiling when created by non-platform institutional staff
  if (getEffectiveAccountCategory(actor) !== 'PLATFORM_STAFF') {
    const actorPerms = new Set(computeEffectivePermissionsForUser(state, actor));
    // For USER_CATEGORY templates configured by Office Personnel, allow any valid ORDINARY_USER perm
    if (params.roleNamespace !== 'USER_CATEGORY') {
      const exceeding = validatedPermissions.filter((p) => !actorPerms.has(p));
      if (exceeding.length > 0) {
        throw new DomainRuleError(
          'PRIVILEGE_ESCALATION_BLOCKED',
          `Cannot assign permissions outside your own authority ceiling: ${exceeding.join(', ')}.`,
          403
        );
      }
    }
  }

  const accountCategory: AccountCategory =
    params.roleNamespace === 'PLATFORM_ROLE'
      ? 'PLATFORM_STAFF'
      : params.roleNamespace === 'USER_CATEGORY'
        ? 'ORDINARY_USER'
        : 'OFFICE_PERSONNEL';

  const nowIso = new Date().toISOString();

  if (params.internalRoleId) {
    const existing = state.roles.find((r) => r.internalRoleId === params.internalRoleId);
    if (!existing) {
      throw new DomainRuleError('ROLE_NOT_FOUND', 'Target role definition does not exist.', 404);
    }
    if (existing.isSystemProtected) {
      throw new DomainRuleError(
        'SYSTEM_ROLE_PROTECTED',
        'System canonical roles cannot be overwritten directly; duplicate them to customize.',
        403
      );
    }
    if (
      getEffectiveAccountCategory(actor) !== 'PLATFORM_STAFF' &&
      existing.tenantId !== actor.tenantId
    ) {
      throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cannot edit another institution role.', 403);
    }

    existing.displayName = cleanName;
    existing.description = params.description?.trim() || existing.description;
    existing.permissions = validatedPermissions;
    existing.roleNamespace = params.roleNamespace;
    existing.accountCategory = accountCategory;
    if (params.scopeLevel) existing.scopeLevel = params.scopeLevel;
    if (params.policyRules) existing.policyRules = structuredClone(params.policyRules);
    if (params.status) existing.status = params.status;
    existing.updatedAt = nowIso;

    // Bump sessionVersion of affected tenant users if role changed
    for (const u of state.users) {
      if (u.internalRoleId === existing.internalRoleId || u.userCategoryRoleId === existing.internalRoleId) {
        u.sessionVersion = (u.sessionVersion || 1) + 1;
      }
    }

    appendAuditEvent(state, {
      tenantId: resolvedTenantId || PLATFORM_TENANT_ID,
      category: 'SECURITY_EVENT',
      actor,
      action: 'THREE_TIER_ROLE_UPDATED',
      targetResource: `${existing.internalRoleId} (${existing.displayName})`,
      organizationalScope: resolvedTenantId || `NAMESPACE:${params.roleNamespace}`,
      outcome: 'SUCCESS',
      reason: `Updated ${params.roleNamespace} '${existing.displayName}' (${validatedPermissions.length} permission(s)).`,
    });

    return existing;
  }

  const slugCode = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 26);

  const prefix =
    params.roleNamespace === 'PLATFORM_ROLE'
      ? 'role_plat_'
      : params.roleNamespace === 'USER_CATEGORY'
        ? 'role_ucat_'
        : 'role_custom_';

  const created: RoleDisplayDefinition = {
    internalRoleId: `${prefix}${slugCode || 'role'}_${crypto.randomBytes(3).toString('hex')}`,
    tenantId: resolvedTenantId,
    canonicalKey: params.roleNamespace === 'USER_CATEGORY' ? 'STUDENT' : 'CUSTOM_ROLE',
    roleNamespace: params.roleNamespace,
    accountCategory,
    status: params.status || 'ACTIVE',
    displayName: cleanName,
    description:
      params.description?.trim() ||
      templateRole?.description ||
      `${params.roleNamespace} definition configured in Role & Permission Studio.`,
    permissions: validatedPermissions,
    scopeLevel:
      params.scopeLevel ||
      templateRole?.scopeLevel ||
      (params.roleNamespace === 'PLATFORM_ROLE'
        ? 'PLATFORM'
        : params.roleNamespace === 'USER_CATEGORY'
          ? 'SELF'
          : 'INSTITUTION'),
    policyRules: params.policyRules
      ? structuredClone(params.policyRules)
      : templateRole?.policyRules
        ? structuredClone(templateRole.policyRules)
        : undefined,
    isSystemProtected: false,
    createdByUserId: actor.id,
    updatedAt: nowIso,
  };

  state.roles.push(created);

  appendAuditEvent(state, {
    tenantId: resolvedTenantId || PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'THREE_TIER_ROLE_CREATED',
    targetResource: `${created.internalRoleId} (${created.displayName})`,
    organizationalScope: resolvedTenantId || `NAMESPACE:${params.roleNamespace}`,
    outcome: 'SUCCESS',
    reason: `Created ${params.roleNamespace} '${created.displayName}' with ${validatedPermissions.length} permission(s).`,
  });

  return created;
}

export function setRoleStatusInStudio(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    internalRoleId: string;
    status: 'ACTIVE' | 'DISABLED' | 'ARCHIVED';
    reason?: string;
  }
): RoleDisplayDefinition {
  const target = state.roles.find((r) => r.internalRoleId === params.internalRoleId);
  if (!target) {
    throw new DomainRuleError('ROLE_NOT_FOUND', 'Role definition not found.', 404);
  }
  if (target.isSystemProtected) {
    throw new DomainRuleError(
      'SYSTEM_ROLE_PROTECTED',
      'System canonical roles cannot be disabled or archived.',
      403
    );
  }
  const ns: RoleNamespace =
    target.roleNamespace || (target.canonicalKey === 'STUDENT' ? 'USER_CATEGORY' : 'INSTITUTIONAL_ROLE');
  assertActorCanManageRoles(state, actor, ns, target.tenantId || null);

  const prevStatus = target.status || 'ACTIVE';
  target.status = params.status;
  target.updatedAt = new Date().toISOString();

  if (params.status === 'DISABLED' || params.status === 'ARCHIVED') {
    for (const u of state.users) {
      if (u.internalRoleId === target.internalRoleId || u.userCategoryRoleId === target.internalRoleId) {
        u.sessionVersion = (u.sessionVersion || 1) + 1;
      }
    }
    for (const op of state.platformOperators || []) {
      if (op.customRoleId === target.internalRoleId) {
        op.sessionVersion = (op.sessionVersion || 1) + 1;
      }
    }
  }

  appendAuditEvent(state, {
    tenantId: target.tenantId || PLATFORM_TENANT_ID,
    category: 'SECURITY_EVENT',
    actor,
    action: 'THREE_TIER_ROLE_STATUS_CHANGED',
    targetResource: `${target.internalRoleId} (${target.displayName})`,
    organizationalScope: target.tenantId || `NAMESPACE:${ns}`,
    outcome: 'SUCCESS',
    reason: params.reason?.trim() || `Role status changed from ${prevStatus} to ${params.status}.`,
  });

  return target;
}

export function getPermissionRegistrySummary() {
  const all = getPermissionRegistry();
  return {
    total: all.length,
    namespaces: {
      PLATFORM_STAFF: all.filter((p) => p.namespace === 'PLATFORM_STAFF'),
      OFFICE_PERSONNEL: all.filter((p) => p.namespace === 'OFFICE_PERSONNEL'),
      ORDINARY_USER: all.filter((p) => p.namespace === 'ORDINARY_USER'),
    },
    byRoleNamespace: {
      PLATFORM_ROLE: getPermissionsForNamespace('PLATFORM_ROLE'),
      INSTITUTIONAL_ROLE: getPermissionsForNamespace('INSTITUTIONAL_ROLE'),
      USER_CATEGORY: getPermissionsForNamespace('USER_CATEGORY'),
    },
  };
}

// ============================================================================
// 2. INSTITUTIONAL OFFICE PERSONNEL GOVERNANCE (TIER 2)
// ============================================================================

export function listOfficePersonnelForTenant(
  state: PlatformStateSnapshot,
  tenantId: string
): Array<
  PlatformUser & {
    effectiveAccountCategory: AccountCategory;
    roleDisplayName: string;
    activeAssignments: AuthorityAssignmentEdge[];
  }
> {
  const roleMap = new Map(state.roles.map((r) => [r.internalRoleId, r]));
  return state.users
    .filter((u) => u.tenantId === tenantId && getEffectiveAccountCategory(u) === 'OFFICE_PERSONNEL')
    .map((u) => {
      const roleDef = roleMap.get(u.internalRoleId);
      const edges = (state.authorityEdges || []).filter(
        (e) => e.tenantId === tenantId && e.principalUserId === u.id && e.active && !e.revokedAt
      );
      return {
        ...u,
        effectiveAccountCategory: 'OFFICE_PERSONNEL' as const,
        roleDisplayName: roleDef?.displayName || u.canonicalRole,
        activeAssignments: edges,
      };
    });
}

export function createOfficePersonnelAccount(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    name: string;
    email: string;
    primaryRoleId: string;
    assignedBuildingId?: string | null;
    supervisingWardenId?: string | null;
    orgUnitId?: string | null;
    campusId?: string | null;
    department?: string | null;
    additionalScopedRoles?: Array<{
      internalRoleId: string;
      scopeType: AuthorityScopeType;
      scopeTargetId: string;
      reason?: string;
    }>;
  }
): { user: PlatformUser; assignments: AuthorityAssignmentEdge[] } {
  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Target institution does not exist.', 404);
  }
  assertActorCanManageTenantPeople(state, actor, tenant.tenantId, 'tenant:manage_office_personnel');

  const cleanName = String(params.name || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Office personnel full name must be at least 2 characters.', 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Valid email address is required.', 400);
  }

  // Strictly block collision with Platform Staff accounts
  if ((state.platformOperators || []).some((op) => op.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError(
      'CROSS_BOUNDARY_IDENTITY_CONFLICT',
      'Email belongs to an internal Platform Staff account. Institutional and platform identities must remain separate.',
      409
    );
  }
  if (state.users.some((u) => u.tenantId === tenant.tenantId && u.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError('DUPLICATE_EMAIL', `An account with email '${cleanEmail}' already exists in this institution.`, 409);
  }

  const primaryRole = state.roles.find(
    (r) => r.internalRoleId === params.primaryRoleId && (!r.tenantId || r.tenantId === tenant.tenantId)
  );
  if (!primaryRole) {
    throw new DomainRuleError('ROLE_NOT_FOUND', `Role '${params.primaryRoleId}' does not exist in this institution.`, 404);
  }
  if (primaryRole.status === 'DISABLED' || primaryRole.status === 'ARCHIVED') {
    throw new DomainRuleError('ROLE_INACTIVE', `Role '${primaryRole.displayName}' is inactive.`, 409);
  }
  if (
    primaryRole.roleNamespace === 'PLATFORM_ROLE' ||
    primaryRole.roleNamespace === 'USER_CATEGORY' ||
    primaryRole.canonicalKey === 'DEVELOPER_OBSERVER' ||
    primaryRole.canonicalKey === 'STUDENT'
  ) {
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      `Role '${primaryRole.displayName}' is not an institutional OFFICE_PERSONNEL role.`,
      400
    );
  }

  // Ceiling check for institutional actors
  if (getEffectiveAccountCategory(actor) !== 'PLATFORM_STAFF') {
    const actorPerms = new Set(computeEffectivePermissionsForUser(state, actor));
    const exceeding = primaryRole.permissions.filter((p) => !actorPerms.has(p));
    if (exceeding.length > 0) {
      throw new DomainRuleError(
        'PRIVILEGE_ESCALATION_BLOCKED',
        `Cannot create personnel with role '${primaryRole.displayName}' exceeding your permission ceiling (${exceeding.join(', ')}).`,
        403
      );
    }
  }

  if (params.assignedBuildingId) {
    const bldg = state.buildings.find((b) => b.id === params.assignedBuildingId && b.tenantId === tenant.tenantId);
    if (!bldg) {
      throw new DomainRuleError('BUILDING_NOT_FOUND', 'Assigned building does not belong to this institution.', 404);
    }
  }

  if (primaryRole.canonicalKey === 'DEPUTY_WARDEN') {
    const sup = state.users.find(
      (u) => u.id === params.supervisingWardenId && u.tenantId === tenant.tenantId && u.active
    );
    if (!sup) {
      throw new DomainRuleError(
        'DEPUTY_MISSING_SUPERVISOR',
        'Deputy Warden requires an active supervising Warden in this institution.',
        400
      );
    }
  }

  const nowIso = new Date().toISOString();
  const user: PlatformUser = {
    id: `usr_staff_${crypto.randomBytes(5).toString('hex')}`,
    tenantId: tenant.tenantId,
    accountCategory: 'OFFICE_PERSONNEL',
    name: cleanName,
    fullName: cleanName,
    email: cleanEmail,
    internalRoleId: primaryRole.internalRoleId,
    canonicalRole: primaryRole.canonicalKey,
    additionalRoles: [],
    registrationSource: 'ADMIN_CREATED',
    activationStatus: 'ACTIVE',
    orgUnitId: params.orgUnitId || null,
    campusId: params.campusId || null,
    department: params.department?.trim() || undefined,
    assignedBuildingId: params.assignedBuildingId || null,
    supervisingWardenId: params.supervisingWardenId || null,
    studentId: null,
    active: true,
    appointedBy: actor.id,
    appointedAt: nowIso,
    updatedAt: nowIso,
    sessionVersion: 1,
  };

  state.users.push(user);

  const assignments: AuthorityAssignmentEdge[] = [];
  state.authorityEdges = state.authorityEdges || [];

  // Primary assignment edge when scoped or custom
  if (Array.isArray(params.additionalScopedRoles)) {
    for (const spec of params.additionalScopedRoles) {
      const rDef = state.roles.find(
        (r) => r.internalRoleId === spec.internalRoleId && (!r.tenantId || r.tenantId === tenant.tenantId)
      );
      if (!rDef || rDef.roleNamespace === 'PLATFORM_ROLE' || rDef.roleNamespace === 'USER_CATEGORY') {
        throw new DomainRuleError('ACCOUNT_CATEGORY_MISMATCH', `Invalid office role '${spec.internalRoleId}'.`, 400);
      }
      const conflictId = (rDef.policyRules?.separationOfDutiesWithRoleIds || []).find(
        (rid) => rid === user.internalRoleId || assignments.some((a) => a.internalRoleId === rid)
      );
      if (conflictId) {
        state.users = state.users.filter((u) => u.id !== user.id);
        throw new DomainRuleError(
          'SEPARATION_OF_DUTIES_CONFLICT',
          `Separation-of-duties prohibits combining '${rDef.displayName}' with '${conflictId}'.`,
          409
        );
      }
      const edge: AuthorityAssignmentEdge = {
        id: `auth_${crypto.randomBytes(6).toString('hex')}`,
        tenantId: tenant.tenantId,
        principalUserId: user.id,
        internalRoleId: rDef.internalRoleId,
        scopeType: spec.scopeType,
        scopeTargetId: spec.scopeTargetId || tenant.tenantId,
        delegatedByUserId: actor.id,
        active: true,
        status: 'ACTIVE',
        effectiveStart: nowIso,
        effectiveEnd: null,
        requiresApproval: false,
        approvedByUserId: actor.id,
        approvedAt: nowIso,
        reason: spec.reason || 'Assigned during office personnel provisioning.',
        grantedAt: nowIso,
        revokedAt: null,
      };
      state.authorityEdges.push(edge);
      assignments.push(edge);
    }
  }

  appendAuditEvent(state, {
    tenantId: tenant.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'OFFICE_PERSONNEL_CREATED',
    targetResource: `${user.id} (${user.email})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Provisioned OFFICE_PERSONNEL '${user.name}' with primary role '${primaryRole.displayName}'.`,
  });

  return { user, assignments };
}

export function updateOfficePersonnelAccount(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    userId: string;
    activationStatus?: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
    primaryRoleId?: string;
    assignedBuildingId?: string | null;
    reason?: string;
  }
): PlatformUser {
  assertActorCanManageTenantPeople(state, actor, params.tenantId, 'tenant:manage_office_personnel');

  const target = state.users.find((u) => u.id === params.userId && u.tenantId === params.tenantId);
  if (!target) {
    throw new DomainRuleError('USER_NOT_FOUND', 'Office personnel account not found in this institution.', 404);
  }
  if (getEffectiveAccountCategory(target) !== 'OFFICE_PERSONNEL') {
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      'Target user is an ORDINARY_USER, not OFFICE_PERSONNEL.',
      403
    );
  }

  if (
    target.canonicalRole === 'INSTITUTION_OWNER' &&
    (params.activationStatus === 'SUSPENDED' || params.activationStatus === 'REVOKED')
  ) {
    const activeOwners = state.users.filter(
      (u) => u.tenantId === params.tenantId && u.canonicalRole === 'INSTITUTION_OWNER' && u.active
    );
    if (activeOwners.length <= 1) {
      throw new DomainRuleError(
        'LAST_INSTITUTION_OWNER_PROTECTED',
        'Cannot suspend or revoke the last active Institution Owner.',
        409
      );
    }
  }

  const nowIso = new Date().toISOString();
  if (params.primaryRoleId) {
    const nextRole = state.roles.find(
      (r) => r.internalRoleId === params.primaryRoleId && (!r.tenantId || r.tenantId === params.tenantId)
    );
    if (
      !nextRole ||
      nextRole.roleNamespace === 'PLATFORM_ROLE' ||
      nextRole.roleNamespace === 'USER_CATEGORY' ||
      nextRole.canonicalKey === 'STUDENT' ||
      nextRole.canonicalKey === 'DEVELOPER_OBSERVER'
    ) {
      throw new DomainRuleError('ACCOUNT_CATEGORY_MISMATCH', 'New role must belong to INSTITUTIONAL_ROLE.', 400);
    }
    target.internalRoleId = nextRole.internalRoleId;
    target.canonicalRole = nextRole.canonicalKey;
    target.sessionVersion = (target.sessionVersion || 1) + 1;
  }

  if (params.assignedBuildingId !== undefined) {
    target.assignedBuildingId = params.assignedBuildingId;
  }

  if (params.activationStatus) {
    target.activationStatus = params.activationStatus;
    target.active = params.activationStatus === 'ACTIVE';
    if (params.activationStatus === 'SUSPENDED' || params.activationStatus === 'REVOKED') {
      target.revokedAt = nowIso;
      target.sessionVersion = (target.sessionVersion || 1) + 1;
    } else {
      target.revokedAt = null;
    }
  }
  target.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'OFFICE_PERSONNEL_UPDATED',
    targetResource: `${target.id} (${target.email})`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: params.reason?.trim() || `Updated OFFICE_PERSONNEL '${target.name}' (status=${target.activationStatus}).`,
  });

  return target;
}

// ============================================================================
// 3. INSTITUTIONAL ORDINARY USERS, CSV/JSON BULK IMPORT & ONBOARDING (TIER 3)
// ============================================================================

export function listOrdinaryUsersForTenant(
  state: PlatformStateSnapshot,
  tenantId: string
): Array<
  PlatformUser & {
    effectiveAccountCategory: AccountCategory;
    studentProfile: StudentRecord | null;
    categoryDisplayName: string;
  }
> {
  const studentsById = new Map(
    state.students.filter((s) => s.tenantId === tenantId).map((s) => [s.id, s])
  );
  const roleMap = new Map(state.roles.map((r) => [r.internalRoleId, r]));

  return state.users
    .filter((u) => u.tenantId === tenantId && getEffectiveAccountCategory(u) === 'ORDINARY_USER')
    .map((u) => {
      const catId = u.userCategoryRoleId || u.internalRoleId || 'role_student';
      const roleDef = roleMap.get(catId);
      return {
        ...u,
        effectiveAccountCategory: 'ORDINARY_USER' as const,
        studentProfile: u.studentId ? studentsById.get(u.studentId) || null : null,
        categoryDisplayName: roleDef?.displayName || 'Student Resident',
      };
    });
}

export function createOrdinaryUserAccount(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    name: string;
    email: string;
    registrationNumber?: string;
    department?: string;
    yearOfStudy?: number;
    academicYearCode?: string;
    gender?: 'MALE' | 'FEMALE' | 'OTHER';
    userCategoryRoleId?: string;
    priorityClaimed?: boolean;
    registrationSource?: PlatformUser['registrationSource'];
    activationStatus?: 'ACTIVE' | 'PENDING_ACTIVATION';
  }
): { user: PlatformUser; student: StudentRecord } {
  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Target institution does not exist.', 404);
  }
  assertActorCanManageTenantPeople(state, actor, tenant.tenantId, 'tenant:manage_user_lifecycle');

  const cleanName = String(params.name || '').trim();
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  if (cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'User full name must be at least 2 characters.', 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Valid email address is required.', 400);
  }

  if ((state.platformOperators || []).some((op) => op.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError(
      'CROSS_BOUNDARY_IDENTITY_CONFLICT',
      'Email belongs to an internal Platform Staff operator.',
      409
    );
  }
  if (state.users.some((u) => u.tenantId === tenant.tenantId && u.email.toLowerCase() === cleanEmail)) {
    throw new DomainRuleError('DUPLICATE_EMAIL', `Email '${cleanEmail}' already exists in this institution.`, 409);
  }

  let normalizedRegNo = String(params.registrationNumber || '').trim();
  if (normalizedRegNo) {
    const activeProfile = getActiveIdentifierProfile(state, tenant.tenantId, 'STUDENT');
    const idCheck = validateCandidateIdentifier(activeProfile, normalizedRegNo);
    if (!idCheck.valid) {
      throw new DomainRuleError('IDENTIFIER_VALIDATION_FAILED', idCheck.errors.join(' | '), 400);
    }
    normalizedRegNo = idCheck.normalized;
  } else {
    normalizedRegNo = `USR${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  const duplicateReg = state.students.some(
    (s) => s.tenantId === tenant.tenantId && s.registrationNumber.toUpperCase() === normalizedRegNo.toUpperCase()
  );
  if (duplicateReg) {
    throw new DomainRuleError(
      'DUPLICATE_IDENTIFIER',
      `Registration identifier '${normalizedRegNo}' already exists in this institution.`,
      409
    );
  }

  let categoryRoleId = params.userCategoryRoleId || tenant.userOnboardingPolicy?.defaultUserCategoryRoleId || 'role_student';
  const catRole = state.roles.find(
    (r) => r.internalRoleId === categoryRoleId && (!r.tenantId || r.tenantId === tenant.tenantId)
  );
  if (!catRole) {
    throw new DomainRuleError('ROLE_NOT_FOUND', `User category '${categoryRoleId}' not found.`, 404);
  }
  if (
    catRole.roleNamespace === 'PLATFORM_ROLE' ||
    catRole.roleNamespace === 'INSTITUTIONAL_ROLE' ||
    (catRole.accountCategory && catRole.accountCategory !== 'ORDINARY_USER') ||
    (catRole.canonicalKey !== 'STUDENT' && catRole.roleNamespace !== 'USER_CATEGORY')
  ) {
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      `Ordinary users can only receive USER_CATEGORY definitions (rejected '${catRole.displayName}').`,
      403
    );
  }

  const nowIso = new Date().toISOString();
  const yr = Math.min(Math.max(Number(params.yearOfStudy) || 1, 1), 6);
  const yrCode = params.academicYearCode || `YEAR_${yr}`;
  const studentId = `stu_${crypto.randomBytes(5).toString('hex')}`;
  const userId = `usr_stu_${crypto.randomBytes(5).toString('hex')}`;
  const activationStatus = params.activationStatus || 'ACTIVE';

  const student: StudentRecord = {
    id: studentId,
    tenantId: tenant.tenantId,
    userId,
    fullName: cleanName,
    registrationNumber: normalizedRegNo,
    email: cleanEmail,
    academicYear: yr,
    academicYearCode: yrCode,
    department: params.department?.trim() || 'General Studies',
    gender: params.gender === 'FEMALE' ? 'FEMALE' : 'MALE',
    cgpa: 0,
    distanceKm: 0,
    quotaCategory: params.priorityClaimed ? 'PRIORITY_MERIT' : 'GENERAL',
    assignedPriorityRank: null,
    applicationStatus: 'DRAFT',
    documentsVerified: false,
    isEligibleForAllocation: false,
    eligibilityNotes: 'Created via Three-Tier Ordinary User Governance.',
    preferredPool: params.priorityClaimed ? 'PRIORITY' : 'STANDARD',
    preferredBuildingId: null,
    wishlistRoomNumbers: [],
    invitedRoommateStudentId: null,
    allocatedSeatId: null,
    allocatedRoomId: null,
    allocatedBuildingId: null,
    allocationConfirmedAt: null,
    feeTotalAmount: 0,
    feePaidAmount: 0,
    feeCleared: false,
    keyStatus: 'NOT_READY',
    checkInCompleted: false,
    clearanceStatus: 'NONE',
    clearanceCertificateId: null,
    documents: [],
    accommodationHistory: [],
  };

  const user: PlatformUser = {
    id: userId,
    tenantId: tenant.tenantId,
    accountCategory: 'ORDINARY_USER',
    name: cleanName,
    fullName: cleanName,
    email: cleanEmail,
    registrationNumber: normalizedRegNo,
    internalRoleId: 'role_student',
    canonicalRole: 'STUDENT',
    userCategoryRoleId: catRole.internalRoleId,
    registrationSource: params.registrationSource || 'ADMIN_CREATED',
    activationStatus,
    department: student.department,
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId,
    active: activationStatus === 'ACTIVE',
    appointedBy: actor.id,
    appointedAt: nowIso,
    updatedAt: nowIso,
    sessionVersion: 1,
  };

  state.students.push(student);
  state.users.push(user);

  appendAuditEvent(state, {
    tenantId: tenant.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'ORDINARY_USER_CREATED',
    targetResource: `${user.id} (${user.email})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Provisioned ORDINARY_USER '${user.name}' (${normalizedRegNo}, activation=${activationStatus}).`,
  });

  return { user, student };
}

function parseCsvRows(csvContent: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = String(csvContent || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

export interface BulkUserNormalizedRow {
  rowIndex: number;
  name: string;
  email: string;
  registrationNumber: string;
  department: string;
  yearOfStudy: number;
  gender: 'MALE' | 'FEMALE' | 'OTHER';
  userCategoryRoleId?: string;
  status: 'VALID' | 'ERROR' | 'DUPLICATE';
  errors: string[];
}

const MAX_BULK_IMPORT_BYTES = 1_048_576; // 1 MB hard cap
const FORMULA_INJECTION_PREFIX_REGEX = /^[=+\-@\t\r]/;
const FORBIDDEN_IMPORT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function containsSpreadsheetFormulaRisk(value: string): boolean {
  return FORMULA_INJECTION_PREFIX_REGEX.test(String(value || ''));
}

export interface InstitutionalImportTemplate {
  entity: string;
  filename: string;
  description: string;
  requiredColumns: string[];
  csvHeaderAndExample: string;
  notes: string;
}

export function getInstitutionalImportTemplates(): InstitutionalImportTemplate[] {
  return [
    {
      entity: 'departments',
      filename: 'dormex-departments-template.csv',
      description: 'Academic departments or faculties belonging to an institution.',
      requiredColumns: ['code', 'name'],
      csvHeaderAndExample: 'code,name\nCSE,Computer Science & Engineering\nECE,Electronics & Communication',
      notes: 'Department codes must be unique within your institution.',
    },
    {
      entity: 'academic_years',
      filename: 'dormex-academic-years-template.csv',
      description: 'Academic years, levels, or cohorts configured for allocation eligibility.',
      requiredColumns: ['code', 'label', 'sequenceOrder'],
      csvHeaderAndExample: 'code,label,sequenceOrder\nYEAR_1,First Year,1\nYEAR_2,Second Year,2',
      notes: 'Use positive integers for sequenceOrder.',
    },
    {
      entity: 'buildings',
      filename: 'dormex-buildings-template.csv',
      description: 'Hostel or residence buildings managed by the institution.',
      requiredColumns: ['code', 'name', 'genderPolicy', 'totalFloors'],
      csvHeaderAndExample: 'code,name,genderPolicy,totalFloors\nNORTH_HALL,North Residence Hall,MALE,4\nSOUTH_HALL,South Residence Hall,FEMALE,4',
      notes: 'genderPolicy must be MALE, FEMALE, or MIXED.',
    },
    {
      entity: 'floors',
      filename: 'dormex-floors-template.csv',
      description: 'Floor definitions mapped to building codes.',
      requiredColumns: ['buildingCode', 'floorNumber', 'label'],
      csvHeaderAndExample: 'buildingCode,floorNumber,label\nNORTH_HALL,1,First Floor\nNORTH_HALL,2,Second Floor',
      notes: 'buildingCode must match an existing or imported building code.',
    },
    {
      entity: 'rooms',
      filename: 'dormex-rooms-template.csv',
      description: 'Room inventory with declared bed capacity per floor.',
      requiredColumns: ['buildingCode', 'floorNumber', 'roomNumber', 'capacity'],
      csvHeaderAndExample: 'buildingCode,floorNumber,roomNumber,capacity\nNORTH_HALL,1,101,3\nNORTH_HALL,1,102,2',
      notes: 'capacity must be a positive integer. Occupied capacity cannot be reduced below active assignments.',
    },
    {
      entity: 'seats',
      filename: 'dormex-seats-template.csv',
      description: 'Individual bed/cot inventory linked to room numbers.',
      requiredColumns: ['buildingCode', 'roomNumber', 'seatCode'],
      csvHeaderAndExample: 'buildingCode,roomNumber,seatCode\nNORTH_HALL,101,101-A\nNORTH_HALL,101,101-B',
      notes: 'seatCode must be unique within the building.',
    },
    {
      entity: 'staff',
      filename: 'dormex-staff-template.csv',
      description: 'Institutional office personnel records (never include plaintext passwords).',
      requiredColumns: ['name', 'email', 'roleKey'],
      csvHeaderAndExample: 'name,email,roleKey,assignedBuildingCode\nSample Warden,warden@example.edu,WARDEN,NORTH_HALL',
      notes: 'Accounts are activated through controlled onboarding — never add password columns.',
    },
    {
      entity: 'students',
      filename: 'dormex-students-template.csv',
      description: 'Ordinary student/resident records (never grants administrative privileges).',
      requiredColumns: ['name', 'email', 'registrationNumber', 'department', 'yearOfStudy', 'gender'],
      csvHeaderAndExample:
        'name,email,registrationNumber,department,yearOfStudy,gender\nSample Student,student@example.edu,REG2026001,CSE,1,MALE',
      notes: 'Do not include passwords or formula prefixes (=, +, -, @). Students activate accounts via invitation or pre-registered activation.',
    },
  ];
}

export function previewBulkOrdinaryUsersImport(
  state: PlatformStateSnapshot,
  params: {
    tenantId: string;
    format: 'CSV' | 'JSON';
    content: string;
    fieldMapping?: Record<string, string>;
    defaultUserCategoryRoleId?: string;
  }
): {
  tenantId: string;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  rows: BulkUserNormalizedRow[];
} {
  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Target institution does not exist.', 404);
  }

  const rawContent = String(params.content || '');
  if (Buffer.byteLength(rawContent, 'utf8') > MAX_BULK_IMPORT_BYTES) {
    throw new DomainRuleError(
      'PAYLOAD_TOO_LARGE',
      'Bulk import payload exceeds the 1 MB maximum allowed size. Split the file into smaller batches.',
      413
    );
  }

  let rawObjects: Array<Record<string, unknown>> = [];
  if (params.format === 'JSON') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      throw new DomainRuleError('INVALID_IMPORT_PAYLOAD', 'Bulk import JSON payload could not be parsed.', 400);
    }
    if (!Array.isArray(parsed)) {
      throw new DomainRuleError('INVALID_IMPORT_PAYLOAD', 'Bulk import JSON payload must be an array of records.', 400);
    }
    rawObjects = parsed.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return {};
      const record = item as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (FORBIDDEN_IMPORT_KEYS.has(key)) {
          throw new DomainRuleError(
            'INVALID_IMPORT_PAYLOAD',
            `Disallowed object property '${key}' detected in import payload.`,
            400
          );
        }
      }
      return record;
    });
  } else {
    const matrix = parseCsvRows(rawContent);
    if (matrix.length < 2) {
      throw new DomainRuleError('INVALID_IMPORT_PAYLOAD', 'CSV import requires a header row and at least one data row.', 400);
    }
    const headers = matrix[0].map((h) => h.trim());
    for (const h of headers) {
      if (FORBIDDEN_IMPORT_KEYS.has(h) || containsSpreadsheetFormulaRisk(h)) {
        throw new DomainRuleError(
          'INVALID_IMPORT_PAYLOAD',
          'CSV header contains a disallowed key or unsafe spreadsheet formula prefix.',
          400
        );
      }
    }
    for (let i = 1; i < matrix.length; i += 1) {
      const rec: Record<string, unknown> = {};
      for (let c = 0; c < headers.length; c += 1) {
        if (headers[c]) rec[headers[c]] = matrix[i][c] ?? '';
      }
      rawObjects.push(rec);
    }
  }

  if (rawObjects.length > 500) {
    throw new DomainRuleError('BATCH_SIZE_EXCEEDED', 'Maximum 500 ordinary users per import batch.', 400);
  }

  const mapping = params.fieldMapping || {};
  const resolveVal = (obj: Record<string, unknown>, targetField: string, fallbacks: string[]): string => {
    const mappedCol = Object.entries(mapping).find(([, dest]) => dest === targetField)?.[0];
    if (mappedCol && obj[mappedCol] !== undefined) return String(obj[mappedCol]).trim();
    if (obj[targetField] !== undefined) return String(obj[targetField]).trim();
    for (const key of fallbacks) {
      if (obj[key] !== undefined) return String(obj[key]).trim();
    }
    return '';
  };

  const existingEmails = new Set(
    state.users.filter((u) => u.tenantId === tenant.tenantId).map((u) => u.email.toLowerCase())
  );
  const platformStaffEmails = new Set(
    (state.platformOperators || []).map((op) => op.email.toLowerCase())
  );
  const existingRegNos = new Set(
    state.students.filter((s) => s.tenantId === tenant.tenantId).map((s) => s.registrationNumber.toUpperCase())
  );
  const seenBatchEmails = new Set<string>();
  const seenBatchRegNos = new Set<string>();
  const activeIdProfile = getActiveIdentifierProfile(state, tenant.tenantId, 'STUDENT');

  const rows: BulkUserNormalizedRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  rawObjects.forEach((raw, idx) => {
    const name = resolveVal(raw, 'name', ['fullName', 'full_name', 'studentName', 'student_name']);
    const email = resolveVal(raw, 'email', ['emailAddress', 'email_address', 'mail']).toLowerCase();
    let regNo = resolveVal(raw, 'registrationNumber', ['regNo', 'reg_no', 'usn', 'rollNumber', 'roll_no', 'identifier']);
    const department = resolveVal(raw, 'department', ['dept', 'branch', 'programme']) || 'General Studies';
    const yearStr = resolveVal(raw, 'yearOfStudy', ['year', 'academicYear', 'sem_year']);
    const genderRaw = resolveVal(raw, 'gender', ['sex']).toUpperCase();
    const catRoleId = resolveVal(raw, 'userCategoryRoleId', ['categoryRoleId', 'category']) || params.defaultUserCategoryRoleId;

    const errors: string[] = [];
    if ('password' in raw && String(raw.password || '').trim().length > 0) {
      errors.push('Plaintext password columns are prohibited in import files. Use account activation.');
    }
    for (const [col, val] of Object.entries(raw)) {
      if (typeof val === 'string' && containsSpreadsheetFormulaRisk(val.trim())) {
        errors.push(`Unsafe spreadsheet formula prefix detected in column '${col}'.`);
      }
    }
    if (name.length < 2) errors.push('Name is required (min 2 chars)');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Invalid email address');
    if (email && platformStaffEmails.has(email)) {
      errors.push('Email collides with an internal Platform Staff account and cannot be imported.');
    }
    if (regNo) {
      const check = validateCandidateIdentifier(activeIdProfile, regNo);
      if (!check.valid) errors.push(...check.errors);
      else regNo = check.normalized;
    }

    let isDuplicate = false;
    if (email && (existingEmails.has(email) || seenBatchEmails.has(email))) {
      isDuplicate = true;
      errors.push(`Duplicate email '${email}'`);
    }
    if (regNo && (existingRegNos.has(regNo.toUpperCase()) || seenBatchRegNos.has(regNo.toUpperCase()))) {
      isDuplicate = true;
      errors.push(`Duplicate registration identifier '${regNo}'`);
    }

    if (catRoleId) {
      const catRole = state.roles.find(
        (r) => r.internalRoleId === catRoleId && (!r.tenantId || r.tenantId === tenant.tenantId)
      );
      if (!catRole || (catRole.roleNamespace && catRole.roleNamespace !== 'USER_CATEGORY')) {
        errors.push(`Invalid USER_CATEGORY role '${catRoleId}'`);
      }
    }

    const gender: 'MALE' | 'FEMALE' | 'OTHER' =
      genderRaw === 'FEMALE' || genderRaw === 'F'
        ? 'FEMALE'
        : genderRaw === 'OTHER'
          ? 'OTHER'
          : 'MALE';
    const parsedYear = Number(yearStr);
    const yearOfStudy = Number.isFinite(parsedYear) && parsedYear >= 1 && parsedYear <= 6 ? Math.trunc(parsedYear) : 1;

    const status: BulkUserNormalizedRow['status'] =
      errors.length === 0 ? 'VALID' : isDuplicate ? 'DUPLICATE' : 'ERROR';

    if (status === 'VALID') {
      validCount += 1;
      if (email) seenBatchEmails.add(email);
      if (regNo) seenBatchRegNos.add(regNo.toUpperCase());
    } else if (status === 'DUPLICATE') {
      duplicateCount += 1;
    } else {
      errorCount += 1;
    }

    rows.push({
      rowIndex: idx + 1,
      name,
      email,
      registrationNumber: regNo,
      department,
      yearOfStudy,
      gender,
      userCategoryRoleId: catRoleId || undefined,
      status,
      errors,
    });
  });

  return {
    tenantId: tenant.tenantId,
    totalRows: rows.length,
    validCount,
    duplicateCount,
    errorCount,
    rows,
  };
}

export function executeBulkOrdinaryUsersImport(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    format: 'CSV' | 'JSON';
    content: string;
    fieldMapping?: Record<string, string>;
    activationStatus?: 'ACTIVE' | 'PENDING_ACTIVATION';
    defaultUserCategoryRoleId?: string;
  }
): {
  importedCount: number;
  skippedDuplicateCount: number;
  errorCount: number;
  createdUserIds: string[];
  rejectedRows: BulkUserNormalizedRow[];
} {
  assertActorCanManageTenantPeople(state, actor, params.tenantId, 'tenant:import_users');

  const preview = previewBulkOrdinaryUsersImport(state, params);
  if (preview.validCount === 0) {
    throw new DomainRuleError(
      'IMPORT_VALIDATION_FAILED',
      `No valid rows to import (${preview.duplicateCount} duplicate, ${preview.errorCount} validation errors).`,
      400
    );
  }

  const createdUserIds: string[] = [];
  const rejectedRows: BulkUserNormalizedRow[] = [];

  for (const row of preview.rows) {
    if (row.status !== 'VALID') {
      rejectedRows.push(row);
      continue;
    }
    const created = createOrdinaryUserAccount(state, actor, {
      tenantId: params.tenantId,
      name: row.name,
      email: row.email,
      registrationNumber: row.registrationNumber || undefined,
      department: row.department,
      yearOfStudy: row.yearOfStudy,
      gender: row.gender,
      userCategoryRoleId: row.userCategoryRoleId,
      registrationSource: 'BULK_IMPORT',
      activationStatus: params.activationStatus || 'ACTIVE',
    });
    createdUserIds.push(created.user.id);
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'ORDINARY_USERS_BULK_IMPORTED',
    targetResource: `batch:${createdUserIds.length}_users`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Bulk imported ${createdUserIds.length} ordinary user(s) via ${params.format} (${rejectedRows.length} skipped/invalid).`,
  });

  return {
    importedCount: createdUserIds.length,
    skippedDuplicateCount: preview.duplicateCount,
    errorCount: preview.errorCount,
    createdUserIds,
    rejectedRows,
  };
}

export function configureTenantUserOnboardingPolicy(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    allowPublicSelfSignup?: boolean;
    requirePreRegistrationMatch?: boolean;
    requireEmailVerification?: boolean;
    allowedEmailDomains?: string[];
    defaultUserCategoryRoleId?: string;
  }
): NonNullable<TenantBrandingConfig['userOnboardingPolicy']> {
  assertActorCanManageTenantPeople(state, actor, params.tenantId, 'tenant:manage_user_lifecycle');
  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Target institution not found.', 404);
  }

  const current = tenant.userOnboardingPolicy || {
    allowPublicSelfSignup: false,
    requirePreRegistrationMatch: true,
    requireEmailVerification: false,
    allowedEmailDomains: [],
    defaultUserCategoryRoleId: 'role_student',
  };

  if (params.defaultUserCategoryRoleId) {
    const r = state.roles.find(
      (role) =>
        role.internalRoleId === params.defaultUserCategoryRoleId &&
        (!role.tenantId || role.tenantId === tenant.tenantId)
    );
    if (!r || (r.roleNamespace && r.roleNamespace !== 'USER_CATEGORY')) {
      throw new DomainRuleError(
        'ACCOUNT_CATEGORY_MISMATCH',
        'defaultUserCategoryRoleId must reference a USER_CATEGORY definition.',
        400
      );
    }
  }

  const updated: NonNullable<TenantBrandingConfig['userOnboardingPolicy']> = {
    allowPublicSelfSignup:
      params.allowPublicSelfSignup !== undefined ? Boolean(params.allowPublicSelfSignup) : current.allowPublicSelfSignup,
    requirePreRegistrationMatch:
      params.requirePreRegistrationMatch !== undefined
        ? Boolean(params.requirePreRegistrationMatch)
        : current.requirePreRegistrationMatch,
    requireEmailVerification:
      params.requireEmailVerification !== undefined
        ? Boolean(params.requireEmailVerification)
        : current.requireEmailVerification,
    allowedEmailDomains: Array.isArray(params.allowedEmailDomains)
      ? params.allowedEmailDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
      : current.allowedEmailDomains,
    defaultUserCategoryRoleId: params.defaultUserCategoryRoleId || current.defaultUserCategoryRoleId,
  };

  tenant.userOnboardingPolicy = updated;
  tenant.selfRegistrationEnabled = updated.allowPublicSelfSignup;
  tenant.version += 1;
  tenant.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId: tenant.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'USER_ONBOARDING_POLICY_UPDATED',
    targetResource: tenant.tenantId,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: `Updated onboarding policy (allowPublicSelfSignup=${updated.allowPublicSelfSignup}, requirePreRegistrationMatch=${updated.requirePreRegistrationMatch}).`,
  });

  return updated;
}

export function activatePreRegisteredOrdinaryUser(
  state: PlatformStateSnapshot,
  params: {
    tenantIdOrSlug: string;
    email: string;
    registrationNumber?: string;
    name?: string;
  }
): { user: PlatformUser; tenant: TenantBrandingConfig } {
  const cleanSlug = String(params.tenantIdOrSlug || '').trim().toLowerCase();
  const tenant = state.tenants.find(
    (t) => t.tenantId === params.tenantIdOrSlug || t.slug.toLowerCase() === cleanSlug
  );
  if (!tenant) {
    throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
  }

  const cleanEmail = String(params.email || '').trim().toLowerCase();
  const cleanReg = String(params.registrationNumber || '').trim().toUpperCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Valid institutional email is required.', 400);
  }

  const policy = tenant.userOnboardingPolicy || {
    allowPublicSelfSignup: tenant.selfRegistrationEnabled,
    requirePreRegistrationMatch: !tenant.selfRegistrationEnabled,
    requireEmailVerification: false,
    allowedEmailDomains: [],
    defaultUserCategoryRoleId: 'role_student',
  };

  const preRegUser = state.users.find(
    (u) =>
      u.tenantId === tenant.tenantId &&
      u.email.toLowerCase() === cleanEmail &&
      getEffectiveAccountCategory(u) === 'ORDINARY_USER'
  );

  if (preRegUser) {
    if (
      cleanReg &&
      preRegUser.registrationNumber &&
      preRegUser.registrationNumber.toUpperCase() !== cleanReg
    ) {
      throw new DomainRuleError(
        'PRE_REGISTRATION_MISMATCH',
        'Provided registration identifier does not match pre-registered record.',
        403
      );
    }
    if (preRegUser.activationStatus === 'SUSPENDED' || preRegUser.activationStatus === 'REVOKED') {
      throw new DomainRuleError('ACCOUNT_INACTIVE', 'Account has been suspended or revoked by your institution.', 403);
    }
    preRegUser.activationStatus = 'ACTIVE';
    preRegUser.active = true;
    preRegUser.updatedAt = new Date().toISOString();

    appendAuditEvent(state, {
      tenantId: tenant.tenantId,
      category: 'SECURITY_EVENT',
      actor: preRegUser,
      action: 'PRE_REGISTERED_USER_ACTIVATED',
      targetResource: `${preRegUser.id} (${preRegUser.email})`,
      organizationalScope: tenant.tenantId,
      outcome: 'SUCCESS',
      reason: 'Activated pre-registered ORDINARY_USER record after identifier verification.',
    });

    return { user: preRegUser, tenant };
  }

  // Strictly block arbitrary self-signup unless explicitly enabled by institutional policy
  if (!policy.allowPublicSelfSignup || policy.requirePreRegistrationMatch) {
    throw new DomainRuleError(
      'PUBLIC_SIGNUP_DISABLED',
      'Public self-registration is disabled for this institution. Your email/ID must be pre-registered by the institution first.',
      403
    );
  }

  if (policy.allowedEmailDomains && policy.allowedEmailDomains.length > 0) {
    const domain = cleanEmail.split('@')[1] || '';
    if (!policy.allowedEmailDomains.includes(domain)) {
      throw new DomainRuleError(
        'EMAIL_DOMAIN_RESTRICTED',
        `Email domain '@${domain}' is not permitted by this institution's onboarding policy.`,
        403
      );
    }
  }

  const nowIso = new Date().toISOString();
  const studentId = `stu_${crypto.randomBytes(5).toString('hex')}`;
  const userId = `usr_stu_${crypto.randomBytes(5).toString('hex')}`;
  const regNo = cleanReg || `USR${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const displayFullName = String(params.name || cleanEmail.split('@')[0]).trim();
  state.students.push({
    id: studentId,
    tenantId: tenant.tenantId,
    userId,
    fullName: displayFullName,
    registrationNumber: regNo,
    email: cleanEmail,
    academicYear: 1,
    academicYearCode: 'YEAR_1',
    department: 'General Studies',
    gender: 'MALE',
    cgpa: 0,
    distanceKm: 0,
    quotaCategory: 'GENERAL',
    assignedPriorityRank: null,
    applicationStatus: 'DRAFT',
    documentsVerified: false,
    isEligibleForAllocation: false,
    eligibilityNotes: 'Self-service ordinary user onboarding.',
    preferredPool: 'STANDARD',
    preferredBuildingId: null,
    wishlistRoomNumbers: [],
    invitedRoommateStudentId: null,
    allocatedSeatId: null,
    allocatedRoomId: null,
    allocatedBuildingId: null,
    allocationConfirmedAt: null,
    feeTotalAmount: 0,
    feePaidAmount: 0,
    feeCleared: false,
    keyStatus: 'NOT_READY',
    checkInCompleted: false,
    clearanceStatus: 'NONE',
    clearanceCertificateId: null,
    documents: [],
    accommodationHistory: [],
  });

  const createdUser: PlatformUser = {
    id: userId,
    tenantId: tenant.tenantId,
    accountCategory: 'ORDINARY_USER',
    name: String(params.name || cleanEmail.split('@')[0]).trim(),
    email: cleanEmail,
    registrationNumber: regNo,
    internalRoleId: 'role_student',
    canonicalRole: 'STUDENT',
    userCategoryRoleId: policy.defaultUserCategoryRoleId || 'role_student',
    registrationSource: 'SELF_SERVICE',
    activationStatus: 'ACTIVE',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId,
    active: true,
    appointedBy: 'SELF_SERVICE_ONBOARDING',
    appointedAt: nowIso,
    updatedAt: nowIso,
    sessionVersion: 1,
  };
  state.users.push(createdUser);

  appendAuditEvent(state, {
    tenantId: tenant.tenantId,
    category: 'SECURITY_EVENT',
    actor: createdUser,
    action: 'ORDINARY_USER_SELF_REGISTERED',
    targetResource: `${createdUser.id} (${createdUser.email})`,
    organizationalScope: tenant.tenantId,
    outcome: 'SUCCESS',
    reason: 'Completed restricted self-registration strictly as ORDINARY_USER.',
  });

  return { user: createdUser, tenant };
}

export function updateOrdinaryUserLifecycle(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    userId: string;
    activationStatus?: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
    userCategoryRoleId?: string;
    reason?: string;
  }
): PlatformUser {
  assertActorCanManageTenantPeople(state, actor, params.tenantId, 'tenant:manage_user_lifecycle');
  const target = state.users.find((u) => u.id === params.userId && u.tenantId === params.tenantId);
  if (!target) {
    throw new DomainRuleError('USER_NOT_FOUND', 'Ordinary user account not found.', 404);
  }
  if (getEffectiveAccountCategory(target) !== 'ORDINARY_USER') {
    throw new DomainRuleError('ACCOUNT_CATEGORY_MISMATCH', 'Target account is not an ORDINARY_USER.', 403);
  }

  const nowIso = new Date().toISOString();
  if (params.userCategoryRoleId) {
    const roleDef = state.roles.find(
      (r) => r.internalRoleId === params.userCategoryRoleId && (!r.tenantId || r.tenantId === params.tenantId)
    );
    if (!roleDef || (roleDef.roleNamespace && roleDef.roleNamespace !== 'USER_CATEGORY')) {
      throw new DomainRuleError(
        'ACCOUNT_CATEGORY_MISMATCH',
        'Ordinary user category must reference a USER_CATEGORY definition.',
        400
      );
    }
    target.userCategoryRoleId = roleDef.internalRoleId;
    target.sessionVersion = (target.sessionVersion || 1) + 1;
  }

  if (params.activationStatus) {
    target.activationStatus = params.activationStatus;
    target.active = params.activationStatus === 'ACTIVE';
    if (params.activationStatus === 'SUSPENDED' || params.activationStatus === 'REVOKED') {
      target.revokedAt = nowIso;
      target.sessionVersion = (target.sessionVersion || 1) + 1;
    } else {
      target.revokedAt = null;
    }
  }
  target.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'ORDINARY_USER_LIFECYCLE_UPDATED',
    targetResource: `${target.id} (${target.email})`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: params.reason?.trim() || `Updated ordinary user '${target.name}' (status=${target.activationStatus}).`,
  });

  return target;
}
