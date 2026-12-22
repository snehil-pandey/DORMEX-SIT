/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Multi-Role RBAC + ABAC + Relationship-Based Authorization (ReBAC) & Scoped Delegation Engine.
 * Enforces:
 * - Strict tenant isolation (Platform boundary vs. Institution tenants)
 * - Multi-role authority_assignments per user with effective date windows & approval status
 * - Hierarchical scope resolution (INSTITUTION -> CAMPUS -> ORG_UNIT -> BUILDING -> FLOOR -> SELF)
 * - Active supervision-chain verification for Deputy Wardens
 * - Permission-ceiling & privilege-escalation prevention on custom roles, grants, and delegations
 * - Cycle detection across temporary delegations & live revocation cascades
 */

import crypto from 'crypto';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { resolveHierarchyAncestors } from './hierarchyEngine';
import {
  AuthorityAssignmentEdge,
  AuthorityScopeType,
  CanonicalRoleKey,
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  RoleDisplayDefinition,
  StudentRecord,
  TemporaryDelegationRecord,
} from './types';
import {
  getEffectiveAccountCategory,
  PERMISSION_REGISTRY,
  validatePermissionsForNamespace,
} from './permissionRegistry';
import {
  getActiveIdentifierProfile,
  getOrInitTenantFieldDefinitions,
  validateCandidateIdentifier,
  validateEntityCustomFields,
} from './configurableSchemaEngine';

export interface AuthorizationContext {
  targetTenantId: string;
  targetBuildingId?: string | null;
  targetFloorId?: string | null;
  targetCampusId?: string | null;
  targetOrgUnitId?: string | null;
  targetRoomId?: string | null;
  targetResourceId?: string | null;
  targetStudentId?: string | null;
  requireInstitutionScope?: boolean;
}

const PLATFORM_RESERVED_PERMISSIONS = new Set<PermissionKey>(
  PERMISSION_REGISTRY.filter((p) => p.namespace === 'PLATFORM_STAFF').map((p) => p.key)
);

const ORDINARY_USER_ALLOWED_PERMISSIONS = new Set<PermissionKey>(
  PERMISSION_REGISTRY.filter((p) => p.namespace === 'ORDINARY_USER').map((p) => p.key)
);

const INSTITUTION_LEVEL_ONLY_PERMISSIONS = new Set<PermissionKey>([
  'tenant:configure_hierarchy',
  'tenant:approve_hierarchy',
  'tenant:manage_roles',
  'tenant:manage_office_personnel',
  'tenant:manage_user_categories',
  'warden:appoint',
  'warden:revoke',
  'allocation:configure_cycle',
  'floorplan:approve_publish',
  'audit:read_institutional',
]);

function isWithinEffectiveWindow(
  effectiveStart?: string | null,
  effectiveEnd?: string | null,
  nowMs: number = Date.now()
): boolean {
  if (effectiveStart) {
    const startMs = new Date(effectiveStart).getTime();
    if (Number.isNaN(startMs) || nowMs < startMs) return false;
  }
  if (effectiveEnd) {
    const endMs = new Date(effectiveEnd).getTime();
    if (Number.isNaN(endMs) || nowMs >= endMs) return false;
  }
  return true;
}

function isAssignmentCurrentlyActive(edge: AuthorityAssignmentEdge, nowMs: number = Date.now()): boolean {
  if (!edge.active || edge.revokedAt) return false;
  if (edge.status && edge.status !== 'ACTIVE') return false;
  return isWithinEffectiveWindow(edge.effectiveStart, edge.effectiveEnd, nowMs);
}

function doesScopeMatchContext(
  state: PlatformStateSnapshot,
  tenantId: string,
  scopeType: AuthorityScopeType,
  scopeTargetId: string,
  actor: PlatformUser,
  context: AuthorizationContext,
  ancestors: Set<string>,
  requiredPermission?: PermissionKey
): { matches: boolean; violationCode?: 'BUILDING_SCOPE_VIOLATION' | 'SELF_SCOPE_VIOLATION' } {
  const mustHoldInstitutionScope =
    Boolean(context.requireInstitutionScope) ||
    Boolean(requiredPermission && INSTITUTION_LEVEL_ONLY_PERMISSIONS.has(requiredPermission));

  switch (scopeType) {
    case 'PLATFORM':
      return { matches: tenantId === '__PLATFORM__' };
    case 'INSTITUTION':
      return { matches: scopeTargetId === context.targetTenantId };
    case 'CAMPUS':
    case 'ORG_UNIT':
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      return {
        matches:
          ancestors.has(scopeTargetId) ||
          (!context.targetBuildingId &&
            !context.targetFloorId &&
            !context.targetCampusId &&
            !context.targetOrgUnitId),
        violationCode: 'BUILDING_SCOPE_VIOLATION',
      };
    case 'HOSTEL':
    case 'BUILDING': {
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      if (context.targetBuildingId) {
        return {
          matches: scopeTargetId === context.targetBuildingId || ancestors.has(scopeTargetId),
          violationCode: 'BUILDING_SCOPE_VIOLATION',
        };
      }
      if (context.targetFloorId) {
        const flr = state.floors.find(
          (f) => f.id === context.targetFloorId && f.tenantId === tenantId
        );
        return {
          matches: Boolean(flr && flr.buildingId === scopeTargetId),
          violationCode: 'BUILDING_SCOPE_VIOLATION',
        };
      }
      if ((context.targetCampusId || context.targetOrgUnitId) && !context.targetBuildingId) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      return { matches: true };
    }
    case 'FLOOR': {
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      if (context.targetFloorId) {
        return {
          matches: scopeTargetId === context.targetFloorId,
          violationCode: 'BUILDING_SCOPE_VIOLATION',
        };
      }
      return {
        matches: !context.targetBuildingId && !context.targetCampusId && !context.targetOrgUnitId,
        violationCode: 'BUILDING_SCOPE_VIOLATION',
      };
    }
    case 'ROOM': {
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      if (context.targetRoomId) {
        return {
          matches: scopeTargetId === context.targetRoomId,
          violationCode: 'BUILDING_SCOPE_VIOLATION',
        };
      }
      return {
        matches: !context.targetBuildingId && !context.targetFloorId && !context.targetCampusId,
        violationCode: 'BUILDING_SCOPE_VIOLATION',
      };
    }
    case 'RESOURCE':
    case 'OPERATION': {
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'BUILDING_SCOPE_VIOLATION' };
      }
      if (context.targetResourceId) {
        return {
          matches: scopeTargetId === context.targetResourceId,
          violationCode: 'BUILDING_SCOPE_VIOLATION',
        };
      }
      return {
        matches: !context.targetBuildingId && !context.targetFloorId && !context.targetCampusId,
        violationCode: 'BUILDING_SCOPE_VIOLATION',
      };
    }
    case 'SELF': {
      if (mustHoldInstitutionScope) {
        return { matches: false, violationCode: 'SELF_SCOPE_VIOLATION' };
      }
      if (context.targetStudentId) {
        return {
          matches: actor.studentId === context.targetStudentId || actor.id === context.targetStudentId,
          violationCode: 'SELF_SCOPE_VIOLATION',
        };
      }
      return { matches: !context.targetBuildingId && !context.targetFloorId && !context.targetCampusId };
    }
    default:
      return { matches: false };
  }
}

interface ResolvedGrant {
  sourceType: 'PRIMARY_ROLE' | 'AUTHORITY_ASSIGNMENT' | 'TEMPORARY_DELEGATION';
  roleId?: string;
  canonicalRole?: string;
  scopeType: AuthorityScopeType;
  scopeTargetId: string;
  permissions: PermissionKey[];
  delegatorUserId?: string;
}

function collectCandidateGrantsForUser(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  targetTenantId: string,
  nowMs: number = Date.now(),
  visitedDelegators: Set<string> = new Set()
): ResolvedGrant[] {
  const grants: ResolvedGrant[] = [];
  const rolesById = new Map(
    state.roles
      .filter((r) => !r.tenantId || r.tenantId === targetTenantId)
      .map((r) => [r.internalRoleId, r])
  );

  const actorTenantEdges = (state.authorityEdges || []).filter(
    (e) => e.tenantId === targetTenantId && e.principalUserId === actor.id
  );
  const edgesForPrimaryRole = actorTenantEdges.filter(
    (e) => e.internalRoleId === actor.internalRoleId
  );

  // Include primary user role unless explicit authority edges exist for that role and none are active
  const activePrimaryEdgeExists = edgesForPrimaryRole.some((e) => isAssignmentCurrentlyActive(e, nowMs));
  const primaryRoleExplicitlyManaged = edgesForPrimaryRole.length > 0;

  if (!primaryRoleExplicitlyManaged || activePrimaryEdgeExists) {
    const roleDef = rolesById.get(actor.internalRoleId);
    if (roleDef && roleDef.status !== 'DISABLED' && roleDef.status !== 'ARCHIVED') {
      let scopeType: ResolvedGrant['scopeType'] = 'INSTITUTION';
      let scopeTargetId = actor.tenantId;
      if (roleDef.scopeLevel === 'PLATFORM') {
        scopeType = 'PLATFORM';
        scopeTargetId = '__PLATFORM__';
      } else if (roleDef.scopeLevel === 'BUILDING' || roleDef.scopeLevel === 'HOSTEL') {
        scopeType = roleDef.scopeLevel;
        scopeTargetId = actor.assignedBuildingId || '';
      } else if (roleDef.scopeLevel === 'CAMPUS') {
        scopeType = 'CAMPUS';
        scopeTargetId = actor.campusId || actor.tenantId;
      } else if (roleDef.scopeLevel === 'ORG_UNIT') {
        scopeType = 'ORG_UNIT';
        scopeTargetId = actor.orgUnitId || actor.tenantId;
      } else if (roleDef.scopeLevel === 'SELF') {
        scopeType = 'SELF';
        scopeTargetId = actor.studentId || actor.id;
      }

      if (!primaryRoleExplicitlyManaged) {
        grants.push({
          sourceType: 'PRIMARY_ROLE',
          roleId: roleDef.internalRoleId,
          canonicalRole: roleDef.canonicalKey,
          scopeType,
          scopeTargetId,
          permissions: roleDef.permissions,
        });
      }
    }
  }

  // Include all active, approved, non-expired authority assignments in targetTenantId
  for (const edge of actorTenantEdges) {
    if (!isAssignmentCurrentlyActive(edge, nowMs)) continue;
    const roleDef = rolesById.get(edge.internalRoleId);
    if (!roleDef || roleDef.status === 'DISABLED' || roleDef.status === 'ARCHIVED') continue;
    grants.push({
      sourceType: 'AUTHORITY_ASSIGNMENT',
      roleId: roleDef.internalRoleId,
      canonicalRole: roleDef.canonicalKey,
      scopeType: edge.scopeType,
      scopeTargetId: edge.scopeTargetId,
      permissions: roleDef.permissions,
    });
  }

  // Include active, approved, non-expired, non-circular temporary delegations
  if (!visitedDelegators.has(actor.id)) {
    const nextVisited = new Set(visitedDelegators);
    nextVisited.add(actor.id);

    for (const del of state.temporaryDelegations || []) {
      if (
        del.tenantId !== targetTenantId ||
        del.delegateUserId !== actor.id ||
        del.status !== 'ACTIVE' ||
        Boolean(del.revokedAt) ||
        !isWithinEffectiveWindow(del.effectiveStart, del.effectiveEnd, nowMs)
      ) {
        continue;
      }

      const delegator = state.users.find(
        (u) => u.id === del.delegatorUserId && u.tenantId === targetTenantId && u.active
      );
      if (!delegator || visitedDelegators.has(delegator.id)) continue;

      // Re-verify delegator still actively holds delegated permissions right now
      const delegatorGrants = collectCandidateGrantsForUser(
        state,
        delegator,
        targetTenantId,
        nowMs,
        nextVisited
      );
      const targetAncestors = resolveHierarchyAncestors(state, targetTenantId, {
        buildingId: del.scopeType === 'BUILDING' ? del.scopeTargetId : undefined,
        floorId: del.scopeType === 'FLOOR' ? del.scopeTargetId : undefined,
        campusId: del.scopeType === 'CAMPUS' ? del.scopeTargetId : undefined,
        orgUnitId: del.scopeType === 'ORG_UNIT' ? del.scopeTargetId : undefined,
      });
      const delFloor =
        del.scopeType === 'FLOOR'
          ? state.floors.find((f) => f.id === del.scopeTargetId && f.tenantId === targetTenantId)
          : undefined;
      const delegatorAllowedPerms = new Set<PermissionKey>();
      for (const dg of delegatorGrants) {
        // Delegator's grant must genuinely cover or equal the delegation's scope
        const canCoverScope =
          dg.scopeType === 'INSTITUTION' ||
          (dg.scopeType === del.scopeType && dg.scopeTargetId === del.scopeTargetId) ||
          ((dg.scopeType === 'CAMPUS' || dg.scopeType === 'ORG_UNIT') &&
            targetAncestors.has(dg.scopeTargetId)) ||
          (dg.scopeType === 'BUILDING' &&
            del.scopeType === 'FLOOR' &&
            Boolean(delFloor && delFloor.buildingId === dg.scopeTargetId));
        if (canCoverScope) {
          for (const p of dg.permissions) {
            if (!PLATFORM_RESERVED_PERMISSIONS.has(p)) {
              delegatorAllowedPerms.add(p);
            }
          }
        }
      }

      const boundedPermissions = del.grantedPermissions.filter(
        (p) => !PLATFORM_RESERVED_PERMISSIONS.has(p) && delegatorAllowedPerms.has(p)
      );
      if (boundedPermissions.length > 0) {
        grants.push({
          sourceType: 'TEMPORARY_DELEGATION',
          scopeType: del.scopeType,
          scopeTargetId: del.scopeTargetId || del.tenantId,
          permissions: boundedPermissions,
          delegatorUserId: delegator.id,
        });
      }
    }
  }

  return grants;
}

/**
 * Evaluates all active roles, multi-role authority assignments, scoped delegations,
 * ABAC scope targets, and Deputy supervision chains for an operation.
 */
export function authorizeMultiRoleOperation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  requiredPermission: PermissionKey,
  context: AuthorizationContext
): PlatformUser {
  const actor = state.users.find((u) => u.id === actorUserId);
  if (!actor) {
    throw new DomainRuleError('AUTH_USER_NOT_FOUND', 'Authenticated user identity does not exist.', 401);
  }

  if (!actor.active || actor.activationStatus === 'SUSPENDED' || actor.activationStatus === 'REVOKED') {
    throw new DomainRuleError(
      'AUTH_AUTHORITY_REVOKED',
      `Access denied: Authority for ${actor.name} has been revoked or deactivated.`,
      403
    );
  }

  const actorCategory = getEffectiveAccountCategory(actor);
  if (actorCategory === 'ORDINARY_USER' && !ORDINARY_USER_ALLOWED_PERMISSIONS.has(requiredPermission)) {
    appendAuditEvent(state, {
      tenantId: context.targetTenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: `ACCOUNT_CATEGORY_BOUNDARY_BLOCKED:${requiredPermission}`,
      targetResource: context.targetTenantId,
      organizationalScope: actor.tenantId,
      outcome: 'DENIED',
      reason: `Ordinary user '${actor.id}' cannot invoke office/platform permission '${requiredPermission}'.`,
    });
    throw new DomainRuleError(
      'INSUFFICIENT_PERMISSIONS',
      `Ordinary user accounts cannot invoke administrative or staff permission '${requiredPermission}'.`,
      403
    );
  }

  // Strict cross-tenant isolation:
  // Institutional actors can NEVER operate outside their own tenant.
  // Platform Developer (__PLATFORM__ + DEVELOPER_OBSERVER) can invoke developer control-plane actions.
  const isPlatformActor =
    actorCategory === 'PLATFORM_STAFF' &&
    actor.tenantId === '__PLATFORM__' &&
    actor.canonicalRole === 'DEVELOPER_OBSERVER';
  if (actor.tenantId !== context.targetTenantId) {
    const isAllowedPlatformScope =
      isPlatformActor &&
      (requiredPermission === 'developer:observe_control_plane' ||
        requiredPermission === 'platform:configure_identity' ||
        PLATFORM_RESERVED_PERMISSIONS.has(requiredPermission));

    if (!isAllowedPlatformScope) {
      appendAuditEvent(state, {
        tenantId: context.targetTenantId,
        category: 'SECURITY_EVENT',
        actor,
        action: `CROSS_TENANT_ACCESS_BLOCKED:${requiredPermission}`,
        targetResource: `tenant:${context.targetTenantId}`,
        organizationalScope: actor.tenantId,
        outcome: 'DENIED',
        reason: `Actor from tenant ${actor.tenantId} attempted operation '${requiredPermission}' in ${context.targetTenantId}.`,
      });
      throw new DomainRuleError(
        'TENANT_ISOLATION_VIOLATION',
        'Cross-tenant access is strictly prohibited by platform security invariants.',
        403
      );
    }
  }

  // Institutional roles cannot hold or invoke platform-reserved permissions even inside their tenant
  if (!isPlatformActor && PLATFORM_RESERVED_PERMISSIONS.has(requiredPermission)) {
    appendAuditEvent(state, {
      tenantId: context.targetTenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: `PRIVILEGE_BOUNDARY_VIOLATION:${requiredPermission}`,
      targetResource: context.targetTenantId,
      organizationalScope: actor.tenantId,
      outcome: 'DENIED',
      reason: `Institutional account attempted platform-level permission '${requiredPermission}'.`,
    });
    throw new DomainRuleError(
      'INSUFFICIENT_PERMISSIONS',
      `Operation requires platform-level permission '${requiredPermission}'.`,
      403
    );
  }

  // Relationship integrity for Deputy Warden
  if (actor.canonicalRole === 'DEPUTY_WARDEN') {
    if (!actor.supervisingWardenId) {
      throw new DomainRuleError(
        'DEPUTY_MISSING_SUPERVISOR',
        'Deputy Warden lacks a valid supervising Warden relationship.',
        403
      );
    }
    const supervisor = state.users.find((u) => u.id === actor.supervisingWardenId);
    if (!supervisor || !supervisor.active || supervisor.assignedBuildingId !== actor.assignedBuildingId) {
      throw new DomainRuleError(
        'DEPUTY_SUPERVISOR_INACTIVE',
        'Deputy authority is invalid because the supervising Warden has been revoked or reassigned.',
        403
      );
    }
  }

  const nowMs = Date.now();
  const grantLookupTenant = isPlatformActor ? actor.tenantId : context.targetTenantId;
  const grants = collectCandidateGrantsForUser(state, actor, grantLookupTenant, nowMs);
  const grantsWithPerm = grants.filter((g) => g.permissions.includes(requiredPermission));

  if (grantsWithPerm.length === 0) {
    appendAuditEvent(state, {
      tenantId: context.targetTenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: `PERMISSION_DENIED:${requiredPermission}`,
      targetResource: context.targetBuildingId || context.targetStudentId || context.targetTenantId,
      organizationalScope: actor.tenantId,
      outcome: 'DENIED',
      reason: `User ${actor.id} lacks active role or delegation permission '${requiredPermission}'.`,
    });
    throw new DomainRuleError(
      'INSUFFICIENT_PERMISSIONS',
      `Operation requires permission '${requiredPermission}' which is not granted to your authority scope.`,
      403
    );
  }

  if (isPlatformActor) {
    return actor;
  }

  const ancestors = resolveHierarchyAncestors(state, context.targetTenantId, {
    buildingId: context.targetBuildingId,
    floorId: context.targetFloorId,
    campusId: context.targetCampusId,
    orgUnitId: context.targetOrgUnitId,
  });

  let sawSelfScopeViolation = false;
  let sawBuildingScopeViolation = false;

  for (const grant of grantsWithPerm) {
    const scopeCheck = doesScopeMatchContext(
      state,
      context.targetTenantId,
      grant.scopeType,
      grant.scopeTargetId,
      actor,
      context,
      ancestors,
      requiredPermission
    );
    if (scopeCheck.matches) {
      return actor;
    }
    if (scopeCheck.violationCode === 'SELF_SCOPE_VIOLATION') sawSelfScopeViolation = true;
    if (scopeCheck.violationCode === 'BUILDING_SCOPE_VIOLATION') sawBuildingScopeViolation = true;
  }

  if (sawSelfScopeViolation) {
    appendAuditEvent(state, {
      tenantId: context.targetTenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: `IDOR_SELF_SCOPE_VIOLATION:${requiredPermission}`,
      targetResource: String(context.targetStudentId || ''),
      organizationalScope: `self:${actor.studentId}`,
      outcome: 'DENIED',
      reason: `Student ${actor.studentId} attempted to access student record ${context.targetStudentId}.`,
    });
    throw new DomainRuleError(
      'SELF_SCOPE_VIOLATION',
      'Students may only access or modify their own accommodation and application records.',
      403
    );
  }

  if (sawBuildingScopeViolation) {
    appendAuditEvent(state, {
      tenantId: context.targetTenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: `BUILDING_SCOPE_VIOLATION:${requiredPermission}`,
      targetResource: String(context.targetBuildingId || context.targetCampusId || context.targetOrgUnitId || ''),
      organizationalScope: `assigned:${actor.assignedBuildingId || 'scoped'}`,
      outcome: 'DENIED',
      reason: `Scoped user attempted action on resource outside assigned authority boundary.`,
    });
    throw new DomainRuleError(
      'BUILDING_SCOPE_VIOLATION',
      'Building-level authority cannot access or modify another building.',
      403
    );
  }

  throw new DomainRuleError(
    'INSUFFICIENT_PERMISSIONS',
    `Operation '${requiredPermission}' is outside your active authority scope.`,
    403
  );
}

/**
 * Computes effective permissions across all active authority assignments and scoped delegations
 * for session hydration (preserving scope boundaries during actual operation checks).
 */
export function computeEffectivePermissionsForUser(
  state: PlatformStateSnapshot,
  user: PlatformUser
): PermissionKey[] {
  const grants = collectCandidateGrantsForUser(state, user, user.tenantId, Date.now());
  const permSet = new Set<PermissionKey>();
  for (const g of grants) {
    for (const p of g.permissions) {
      permSet.add(p);
    }
  }
  return Array.from(permSet);
}

/**
 * Creates or updates a tenant-scoped custom role while preventing privilege escalation
 * (institutional actors cannot grant platform permissions or permissions they do not hold).
 */
export function upsertCustomInstitutionalRole(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    internalRoleId?: string;
    duplicateFromRoleId?: string;
    displayName: string;
    description: string;
    scopeLevel: 'INSTITUTION' | 'CAMPUS' | 'ORG_UNIT' | 'BUILDING' | 'OPERATIONAL' | 'SELF';
    permissions?: PermissionKey[];
    fieldVisibility?: RoleDisplayDefinition['fieldVisibility'];
    crudCapabilities?: RoleDisplayDefinition['crudCapabilities'];
    effectiveStart?: string | null;
    effectiveEnd?: string | null;
  }
): RoleDisplayDefinition {
  const actor = authorizeMultiRoleOperation(state, actorUserId, 'tenant:manage_roles', {
    targetTenantId: params.tenantId,
  });

  let templateRole: RoleDisplayDefinition | undefined;
  if (params.duplicateFromRoleId) {
    templateRole = state.roles.find(
      (r) =>
        r.internalRoleId === params.duplicateFromRoleId &&
        (!r.tenantId || r.tenantId === params.tenantId)
    );
    if (!templateRole) {
      throw new DomainRuleError('TEMPLATE_ROLE_NOT_FOUND', 'Source role template for duplication not found.', 404);
    }
  }

  const rawBasePermissions =
    params.permissions && params.permissions.length > 0
      ? params.permissions
      : templateRole?.permissions || [];
  if (rawBasePermissions.length === 0) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Custom role must grant at least one permission.', 400);
  }

  // Validate against central PermissionRegistry & block platform-level permissions on institutional roles
  const requestedPerms = validatePermissionsForNamespace(
    rawBasePermissions.map((p) => String(p)),
    'INSTITUTIONAL_ROLE'
  );

  // Actor permission ceiling check: actor cannot create a role with permissions they do not hold
  const actorPerms = new Set(computeEffectivePermissionsForUser(state, actor));
  const exceeding = requestedPerms.filter((p) => !actorPerms.has(p));
  if (exceeding.length > 0) {
    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'CUSTOM_ROLE_PRIVILEGE_ESCALATION_BLOCKED',
      targetResource: params.displayName,
      organizationalScope: params.tenantId,
      outcome: 'DENIED',
      reason: `Actor attempted to assign permissions exceeding own scope: ${exceeding.join(', ')}.`,
    });
    throw new DomainRuleError(
      'PRIVILEGE_ESCALATION_BLOCKED',
      `Privilege escalation blocked: You cannot grant permissions you do not possess (${exceeding.join(', ')}).`,
      403
    );
  }

  if (params.internalRoleId) {
    const existing = state.roles.find((r) => r.internalRoleId === params.internalRoleId);
    if (!existing) {
      throw new DomainRuleError('ROLE_NOT_FOUND', 'Role definition not found.', 404);
    }
    if (existing.isSystemProtected || (existing.tenantId && existing.tenantId !== params.tenantId)) {
      throw new DomainRuleError(
        'SYSTEM_ROLE_PROTECTED',
        'Cannot overwrite a system-protected or foreign-tenant role definition.',
        403
      );
    }
    existing.displayName = params.displayName.trim();
    existing.description = params.description.trim();
    existing.scopeLevel = params.scopeLevel;
    existing.permissions = requestedPerms;
    if (params.fieldVisibility) existing.fieldVisibility = structuredClone(params.fieldVisibility);
    if (params.crudCapabilities) existing.crudCapabilities = structuredClone(params.crudCapabilities);
    if (params.effectiveStart !== undefined) existing.effectiveStart = params.effectiveStart;
    if (params.effectiveEnd !== undefined) existing.effectiveEnd = params.effectiveEnd;

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'INSTITUTIONAL_AUDIT',
      actor,
      action: 'CUSTOM_ROLE_UPDATED',
      targetResource: existing.internalRoleId,
      organizationalScope: params.tenantId,
      outcome: 'SUCCESS',
      reason: `Updated custom role '${existing.displayName}'.`,
    });
    return existing;
  }

  const roleDef: RoleDisplayDefinition = {
    internalRoleId: `role_custom_${crypto.randomBytes(5).toString('hex')}`,
    tenantId: params.tenantId,
    canonicalKey: 'CUSTOM_ROLE',
    displayName: params.displayName.trim(),
    description: params.description.trim(),
    scopeLevel: params.scopeLevel,
    isSystemProtected: false,
    permissions: requestedPerms,
    fieldVisibility: params.fieldVisibility
      ? structuredClone(params.fieldVisibility)
      : templateRole?.fieldVisibility
        ? structuredClone(templateRole.fieldVisibility)
        : undefined,
    crudCapabilities: params.crudCapabilities
      ? structuredClone(params.crudCapabilities)
      : templateRole?.crudCapabilities
        ? structuredClone(templateRole.crudCapabilities)
        : undefined,
    effectiveStart: params.effectiveStart ?? null,
    effectiveEnd: params.effectiveEnd ?? null,
  };
  state.roles.push(roleDef);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'CUSTOM_ROLE_CREATED',
    targetResource: roleDef.internalRoleId,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Created custom institutional role '${roleDef.displayName}'${templateRole ? ` (duplicated from ${templateRole.displayName})` : ''} with ${requestedPerms.length} permission(s).`,
  });

  return roleDef;
}

/**
 * Assigns an additional or scoped role (`authority_assignments`) to an institutional user
 * with optional approval gate, effective window, and permission-ceiling enforcement.
 */
export function grantAuthorityAssignment(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    principalUserId: string;
    internalRoleId: string;
    scopeType: AuthorityScopeType;
    scopeTargetId: string;
    effectiveStart?: string | null;
    effectiveEnd?: string | null;
    requiresApproval?: boolean;
    reason?: string | null;
  }
): AuthorityAssignmentEdge {
  const actor = authorizeMultiRoleOperation(state, actorUserId, 'tenant:manage_roles', {
    targetTenantId: params.tenantId,
    requireInstitutionScope: true,
  });

  const targetUser = state.users.find(
    (u) => u.id === params.principalUserId && u.tenantId === params.tenantId && u.active
  );
  if (!targetUser) {
    throw new DomainRuleError('USER_NOT_FOUND', 'Target user does not exist or is inactive in this institution.', 404);
  }
  if (targetUser.id === actor.id) {
    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'SELF_PROMOTION_BLOCKED',
      targetResource: `${actor.id}:${params.internalRoleId}`,
      organizationalScope: params.tenantId,
      outcome: 'DENIED',
      reason: 'Blocked self-promotion attempt via authority assignment.',
    });
    throw new DomainRuleError(
      'SELF_PROMOTION_BLOCKED',
      'Users cannot grant additional roles or broader authority scopes to themselves.',
      403
    );
  }

  const targetRole = state.roles.find(
    (r) =>
      r.internalRoleId === params.internalRoleId &&
      (!r.tenantId || r.tenantId === params.tenantId)
  );
  if (
    !targetRole ||
    targetRole.canonicalKey === 'DEVELOPER_OBSERVER' ||
    targetRole.roleNamespace === 'PLATFORM_ROLE'
  ) {
    throw new DomainRuleError('ROLE_NOT_FOUND', 'Target role is invalid for institutional assignment.', 404);
  }
  if (targetRole.status === 'DISABLED' || targetRole.status === 'ARCHIVED') {
    throw new DomainRuleError('ROLE_INACTIVE', `Role '${targetRole.displayName}' is ${targetRole.status.toLowerCase()} and cannot be assigned.`, 409);
  }

  // Three-Tier Identity enforcement: assigning a role never promotes an Ordinary User into Office Personnel
  const targetCategory = getEffectiveAccountCategory(targetUser);
  const roleCategory =
    targetRole.accountCategory ||
    (targetRole.roleNamespace === 'USER_CATEGORY' || targetRole.canonicalKey === 'STUDENT'
      ? 'ORDINARY_USER'
      : 'OFFICE_PERSONNEL');

  if (targetCategory === 'ORDINARY_USER' && roleCategory !== 'ORDINARY_USER') {
    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'ORDINARY_USER_OFFICE_ROLE_BLOCKED',
      targetResource: `${targetUser.id}:${targetRole.internalRoleId}`,
      organizationalScope: params.tenantId,
      outcome: 'DENIED',
      reason: `Blocked attempt to assign office role '${targetRole.displayName}' to ORDINARY_USER '${targetUser.id}'.`,
    });
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      `Ordinary users cannot be assigned institutional office role '${targetRole.displayName}'. Provision an Office Personnel account instead.`,
      403
    );
  }
  if (targetCategory === 'OFFICE_PERSONNEL' && targetRole.roleNamespace === 'USER_CATEGORY') {
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      `User category '${targetRole.displayName}' applies only to ORDINARY_USER accounts.`,
      400
    );
  }

  if (
    targetRole.policyRules?.allowedScopeTypes &&
    targetRole.policyRules.allowedScopeTypes.length > 0 &&
    !targetRole.policyRules.allowedScopeTypes.includes(params.scopeType)
  ) {
    throw new DomainRuleError(
      'INVALID_ROLE_SCOPE_TYPE',
      `Role '${targetRole.displayName}' only permits scopes: ${targetRole.policyRules.allowedScopeTypes.join(', ')}.`,
      400
    );
  }

  // Separation-of-duties check against existing active role assignments on targetUser
  const activeRoleIds = new Set<string>([targetUser.internalRoleId]);
  for (const edge of state.authorityEdges || []) {
    if (
      edge.tenantId === params.tenantId &&
      edge.principalUserId === targetUser.id &&
      edge.active &&
      !edge.revokedAt &&
      (!edge.status || edge.status === 'ACTIVE' || edge.status === 'PENDING_APPROVAL')
    ) {
      activeRoleIds.add(edge.internalRoleId);
    }
  }
  const conflictList = targetRole.policyRules?.separationOfDutiesWithRoleIds || [];
  const conflictingRoleId = conflictList.find((rid) => activeRoleIds.has(rid));
  if (conflictingRoleId) {
    throw new DomainRuleError(
      'SEPARATION_OF_DUTIES_CONFLICT',
      `Separation-of-duties policy prohibits holding '${targetRole.displayName}' alongside '${conflictingRoleId}'.`,
      409
    );
  }

  // Verify scope target exists within the tenant
  if (params.scopeType === 'INSTITUTION') {
    if (params.scopeTargetId !== params.tenantId) {
      throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'INSTITUTION scopeTargetId must match tenantId.', 403);
    }
  } else if (params.scopeType === 'CAMPUS') {
    const ok =
      (state.campuses || []).some((c) => c.id === params.scopeTargetId && c.tenantId === params.tenantId) ||
      state.orgUnits.some((u) => u.id === params.scopeTargetId && u.tenantId === params.tenantId && u.unitType === 'CAMPUS');
    if (!ok) throw new DomainRuleError('CAMPUS_NOT_FOUND', 'Target campus does not exist in this institution.', 404);
  } else if (params.scopeType === 'ORG_UNIT') {
    const ok = state.orgUnits.some((u) => u.id === params.scopeTargetId && u.tenantId === params.tenantId);
    if (!ok) throw new DomainRuleError('ORG_UNIT_NOT_FOUND', 'Target organizational unit does not exist in this institution.', 404);
  } else if (params.scopeType === 'HOSTEL' || params.scopeType === 'BUILDING') {
    const ok = state.buildings.some((b) => b.id === params.scopeTargetId && b.tenantId === params.tenantId);
    if (!ok) throw new DomainRuleError('BUILDING_NOT_FOUND', 'Target building/hostel does not exist in this institution.', 404);
  } else if (params.scopeType === 'FLOOR') {
    const ok = state.floors.some((f) => f.id === params.scopeTargetId && f.tenantId === params.tenantId);
    if (!ok) throw new DomainRuleError('FLOOR_NOT_FOUND', 'Target floor does not exist in this institution.', 404);
  } else if (params.scopeType === 'ROOM') {
    const ok = state.rooms.some((r) => r.id === params.scopeTargetId && r.tenantId === params.tenantId);
    if (!ok) throw new DomainRuleError('ROOM_NOT_FOUND', 'Target room does not exist in this institution.', 404);
  } else if (params.scopeType === 'SELF') {
    if (params.scopeTargetId !== (targetUser.studentId || targetUser.id) && params.scopeTargetId !== targetUser.id) {
      throw new DomainRuleError('SELF_SCOPE_VIOLATION', 'SELF scopeTargetId must belong to the target user.', 403);
    }
  }

  const actorPerms = new Set(computeEffectivePermissionsForUser(state, actor));
  const exceeding = targetRole.permissions.filter((p) => !actorPerms.has(p));
  if (exceeding.length > 0) {
    throw new DomainRuleError(
      'PRIVILEGE_ESCALATION_BLOCKED',
      `Cannot assign role '${targetRole.displayName}': exceeds grantor permission ceiling (${exceeding.join(', ')}).`,
      403
    );
  }

  // Prevent duplicate active authority edge hitting raw DB E11000
  const duplicateEdge = (state.authorityEdges || []).some(
    (e) =>
      e.tenantId === params.tenantId &&
      e.principalUserId === targetUser.id &&
      e.internalRoleId === targetRole.internalRoleId &&
      e.scopeType === params.scopeType &&
      e.scopeTargetId === params.scopeTargetId &&
      e.active
  );
  if (duplicateEdge) {
    throw new DomainRuleError(
      'DUPLICATE_AUTHORITY_ASSIGNMENT',
      'User already holds an active assignment for this exact role and scope.',
      409
    );
  }

  if (params.effectiveStart && params.effectiveEnd) {
    if (new Date(params.effectiveEnd).getTime() <= new Date(params.effectiveStart).getTime()) {
      throw new DomainRuleError('INVALID_DATE_RANGE', 'effectiveEnd must be strictly after effectiveStart.', 400);
    }
  }

  const nowIso = new Date().toISOString();
  const needsApproval = Boolean(params.requiresApproval);
  const assignment: AuthorityAssignmentEdge = {
    id: `auth_${crypto.randomBytes(6).toString('hex')}`,
    tenantId: params.tenantId,
    principalUserId: targetUser.id,
    internalRoleId: targetRole.internalRoleId,
    scopeType: params.scopeType,
    scopeTargetId: params.scopeTargetId,
    delegatedByUserId: actor.id,
    active: !needsApproval,
    status: needsApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
    effectiveStart: params.effectiveStart ?? nowIso,
    effectiveEnd: params.effectiveEnd ?? null,
    requiresApproval: needsApproval,
    approvedByUserId: needsApproval ? null : actor.id,
    approvedAt: needsApproval ? null : nowIso,
    reason: params.reason ? String(params.reason).trim() : null,
    grantedAt: nowIso,
    revokedAt: null,
  };

  state.authorityEdges = state.authorityEdges || [];
  state.authorityEdges.push(assignment);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: needsApproval ? 'AUTHORITY_ASSIGNMENT_PROPOSED' : 'AUTHORITY_ASSIGNMENT_GRANTED',
    targetResource: `${targetUser.id}:${targetRole.internalRoleId}`,
    organizationalScope: `${params.scopeType}:${params.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason || `${needsApproval ? 'Proposed' : 'Granted'} role '${targetRole.displayName}' for ${targetUser.name}.`,
  });

  return assignment;
}

export function approveAuthorityAssignment(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    assignmentId: string;
    approve: boolean;
    reason?: string;
  }
): AuthorityAssignmentEdge {
  const actor = authorizeMultiRoleOperation(state, actorUserId, 'tenant:manage_roles', {
    targetTenantId: params.tenantId,
  });

  state.authorityEdges = state.authorityEdges || [];
  const edge = state.authorityEdges.find(
    (e) => e.id === params.assignmentId && e.tenantId === params.tenantId
  );
  if (!edge) {
    throw new DomainRuleError('ASSIGNMENT_NOT_FOUND', 'Authority assignment does not exist.', 404);
  }
  if (edge.status !== 'PENDING_APPROVAL') {
    throw new DomainRuleError('INVALID_LIFECYCLE_TRANSITION', 'Assignment is not awaiting approval.', 409);
  }
  if (edge.delegatedByUserId === actor.id || edge.principalUserId === actor.id) {
    throw new DomainRuleError(
      'SEPARATION_OF_DUTIES_VIOLATION',
      'Authority assignment approval must be executed by an independent authorized officer.',
      403
    );
  }

  const nowIso = new Date().toISOString();
  if (params.approve) {
    edge.status = 'ACTIVE';
    edge.active = true;
    edge.approvedByUserId = actor.id;
    edge.approvedAt = nowIso;
  } else {
    edge.status = 'REJECTED';
    edge.active = false;
    edge.revokedAt = nowIso;
    edge.revokedByUserId = actor.id;
    edge.revocationReason = params.reason || 'Rejected during governance approval.';
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: params.approve ? 'AUTHORITY_ASSIGNMENT_APPROVED' : 'AUTHORITY_ASSIGNMENT_REJECTED',
    targetResource: edge.id,
    organizationalScope: `${edge.scopeType}:${edge.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason || (params.approve ? 'Approved multi-role authority assignment.' : 'Rejected multi-role authority assignment.'),
  });

  return edge;
}

export function revokeAuthorityAssignment(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    assignmentId: string;
    reason: string;
  }
): AuthorityAssignmentEdge {
  const actor = authorizeMultiRoleOperation(state, actorUserId, 'tenant:manage_roles', {
    targetTenantId: params.tenantId,
  });

  const edge = (state.authorityEdges || []).find(
    (e) => e.id === params.assignmentId && e.tenantId === params.tenantId
  );
  if (!edge) {
    throw new DomainRuleError('ASSIGNMENT_NOT_FOUND', 'Authority assignment does not exist.', 404);
  }

  const nowIso = new Date().toISOString();
  edge.active = false;
  edge.status = 'REVOKED';
  edge.revokedAt = nowIso;
  edge.revokedByUserId = actor.id;
  edge.revocationReason = params.reason;

  // Bump target user's sessionVersion so existing sessions re-evaluate / invalidate
  const targetUser = state.users.find(
    (u) => u.id === edge.principalUserId && u.tenantId === params.tenantId
  );
  if (targetUser) {
    targetUser.sessionVersion = (targetUser.sessionVersion || 1) + 1;
  }

  // Cascade revoke any temporary delegations issued by this principal relying on that scope
  for (const del of state.temporaryDelegations || []) {
    if (
      del.tenantId === params.tenantId &&
      del.delegatorUserId === edge.principalUserId &&
      del.status === 'ACTIVE'
    ) {
      del.status = 'REVOKED';
      del.revokedAt = nowIso;
      del.revokedByUserId = actor.id;
      del.revocationReason = `Cascaded revocation after upstream authority '${edge.id}' was revoked.`;
    }
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'AUTHORITY_ASSIGNMENT_REVOKED',
    targetResource: `${edge.principalUserId}:${edge.internalRoleId}`,
    organizationalScope: `${edge.scopeType}:${edge.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason,
  });

  return edge;
}

/**
 * Checks whether creating a delegation `delegatorUserId -> delegateUserId` would create a cycle
 * among active/pending delegations in the same tenant.
 */
function wouldCreateDelegationCycle(
  delegations: TemporaryDelegationRecord[],
  tenantId: string,
  delegatorUserId: string,
  delegateUserId: string
): boolean {
  if (delegatorUserId === delegateUserId) return true;
  const activeEdges = delegations.filter(
    (d) =>
      d.tenantId === tenantId &&
      (d.status === 'ACTIVE' || d.status === 'PENDING_APPROVAL') &&
      !d.revokedAt
  );
  // Check if delegateUserId can already reach delegatorUserId along delegation edges
  const queue = [delegateUserId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr === delegatorUserId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const edge of activeEdges) {
      if (edge.delegatorUserId === curr && !visited.has(edge.delegateUserId)) {
        queue.push(edge.delegateUserId);
      }
    }
  }
  return false;
}

/**
 * Creates a bounded, non-circular, scope-restricted Temporary Delegation with optional executive approval.
 */
export function createScopedTemporaryDelegation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    delegateUserId: string;
    grantedPermissions: PermissionKey[];
    scopeType: 'INSTITUTION' | 'CAMPUS' | 'ORG_UNIT' | 'BUILDING' | 'FLOOR';
    scopeTargetId: string;
    effectiveStart?: string;
    effectiveEnd: string;
    reason: string;
    requiresApproval?: boolean;
  }
): TemporaryDelegationRecord {
  const actor = state.users.find((u) => u.id === actorUserId && u.tenantId === params.tenantId && u.active);
  if (!actor) {
    throw new DomainRuleError('AUTH_AUTHORITY_REVOKED', 'Delegator must be an active institutional member.', 403);
  }

  const delegate = state.users.find(
    (u) => u.id === params.delegateUserId && u.tenantId === params.tenantId && u.active
  );
  if (!delegate) {
    throw new DomainRuleError('DELEGATE_NOT_FOUND', 'Delegate user does not exist or is inactive in this institution.', 404);
  }
  if (getEffectiveAccountCategory(delegate) !== 'OFFICE_PERSONNEL') {
    throw new DomainRuleError(
      'ACCOUNT_CATEGORY_MISMATCH',
      'Temporary institutional delegations can only be granted to active Office Personnel accounts.',
      403
    );
  }

  state.temporaryDelegations = state.temporaryDelegations || [];
  if (wouldCreateDelegationCycle(state.temporaryDelegations, params.tenantId, actor.id, delegate.id)) {
    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'CIRCULAR_DELEGATION_BLOCKED',
      targetResource: `${actor.id} -> ${delegate.id}`,
      organizationalScope: params.tenantId,
      outcome: 'DENIED',
      reason: `Blocked circular or self delegation from ${actor.id} to ${delegate.id}.`,
    });
    throw new DomainRuleError(
      'CIRCULAR_DELEGATION_BLOCKED',
      'Circular or self-referential temporary delegation is strictly forbidden.',
      409
    );
  }

  const startIso = params.effectiveStart || new Date().toISOString();
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(params.effectiveEnd).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    throw new DomainRuleError('INVALID_DELEGATION_WINDOW', 'Delegation effectiveEnd must be a valid future date after effectiveStart.', 400);
  }

  const requestedPerms = Array.from(new Set(params.grantedPermissions || []));
  if (requestedPerms.length === 0) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Delegation must specify at least one permission.', 400);
  }

  // Verify delegator holds every requested permission within the target scope
  for (const perm of requestedPerms) {
    if (PLATFORM_RESERVED_PERMISSIONS.has(perm)) {
      throw new DomainRuleError('PRIVILEGE_ESCALATION_BLOCKED', `Cannot delegate platform permission '${perm}'.`, 403);
    }
    authorizeMultiRoleOperation(state, actor.id, perm, {
      targetTenantId: params.tenantId,
      targetBuildingId: params.scopeType === 'BUILDING' ? params.scopeTargetId : undefined,
      targetCampusId: params.scopeType === 'CAMPUS' ? params.scopeTargetId : undefined,
      targetOrgUnitId: params.scopeType === 'ORG_UNIT' ? params.scopeTargetId : undefined,
      targetFloorId: params.scopeType === 'FLOOR' ? params.scopeTargetId : undefined,
    });
  }

  const needsApproval = Boolean(params.requiresApproval);
  const nowIso = new Date().toISOString();
  const record: TemporaryDelegationRecord = {
    id: `del_${crypto.randomBytes(6).toString('hex')}`,
    tenantId: params.tenantId,
    delegatorUserId: actor.id,
    delegatorName: actor.name,
    delegatorRole: actor.canonicalRole,
    delegateUserId: delegate.id,
    delegateName: delegate.name,
    delegateRole: delegate.canonicalRole,
    grantedPermissions: requestedPerms,
    scopeType: params.scopeType,
    scopeTargetId: params.scopeTargetId,
    effectiveStart: startIso,
    effectiveEnd: params.effectiveEnd,
    status: needsApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
    requiresApproval: needsApproval,
    approvedByUserId: needsApproval ? null : actor.id,
    approvedAt: needsApproval ? null : nowIso,
    reason: params.reason.trim(),
    createdAt: nowIso,
    revokedAt: null,
    revokedByUserId: null,
    revocationReason: null,
  };

  state.temporaryDelegations.push(record);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: needsApproval ? 'TEMPORARY_DELEGATION_PROPOSED' : 'TEMPORARY_DELEGATION_CREATED',
    targetResource: `${delegate.id} (${requestedPerms.join(', ')})`,
    organizationalScope: `${params.scopeType}:${params.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason,
  });

  return record;
}

export function approveTemporaryDelegation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    delegationId: string;
    approve: boolean;
    reason?: string;
  }
): TemporaryDelegationRecord {
  const actor = authorizeMultiRoleOperation(state, actorUserId, 'warden:appoint', {
    targetTenantId: params.tenantId,
  });

  const del = (state.temporaryDelegations || []).find(
    (d) => d.id === params.delegationId && d.tenantId === params.tenantId
  );
  if (!del) {
    throw new DomainRuleError('DELEGATION_NOT_FOUND', 'Temporary delegation not found.', 404);
  }
  if (del.status !== 'PENDING_APPROVAL') {
    throw new DomainRuleError('INVALID_LIFECYCLE_TRANSITION', 'Temporary delegation is not awaiting approval.', 409);
  }
  if (actor.id === del.delegatorUserId || actor.id === del.delegateUserId) {
    throw new DomainRuleError(
      'SEPARATION_OF_DUTIES_VIOLATION',
      'Temporary delegation must be approved by an independent executive officer.',
      403
    );
  }

  const nowIso = new Date().toISOString();
  if (params.approve) {
    del.status = 'ACTIVE';
    del.approvedByUserId = actor.id;
    del.approvedAt = nowIso;
  } else {
    del.status = 'REJECTED';
    del.revokedAt = nowIso;
    del.revokedByUserId = actor.id;
    del.revocationReason = params.reason || 'Delegation request rejected.';
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: params.approve ? 'TEMPORARY_DELEGATION_APPROVED' : 'TEMPORARY_DELEGATION_REJECTED',
    targetResource: del.id,
    organizationalScope: `${del.scopeType}:${del.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason || (params.approve ? 'Approved scoped temporary delegation.' : 'Rejected temporary delegation.'),
  });

  return del;
}

export function revokeTemporaryDelegation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    delegationId: string;
    reason: string;
  }
): TemporaryDelegationRecord {
  const del = (state.temporaryDelegations || []).find(
    (d) => d.id === params.delegationId && d.tenantId === params.tenantId
  );
  if (!del) {
    throw new DomainRuleError('DELEGATION_NOT_FOUND', 'Temporary delegation not found.', 404);
  }

  const actor = state.users.find((u) => u.id === actorUserId && u.tenantId === params.tenantId && u.active);
  if (!actor) {
    throw new DomainRuleError('AUTH_AUTHORITY_REVOKED', 'Unauthorized revocation actor.', 403);
  }

  // Either the original delegator or a role manager (`tenant:manage_roles` / `warden:revoke`) may revoke
  if (actor.id !== del.delegatorUserId) {
    authorizeMultiRoleOperation(state, actor.id, 'warden:revoke', {
      targetTenantId: params.tenantId,
    });
  }

  del.status = 'REVOKED';
  del.revokedAt = new Date().toISOString();
  del.revokedByUserId = actor.id;
  del.revocationReason = params.reason;

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'TEMPORARY_DELEGATION_REVOKED',
    targetResource: del.id,
    organizationalScope: `${del.scopeType}:${del.scopeTargetId}`,
    outcome: 'SUCCESS',
    reason: params.reason,
  });

  return del;
}

// ============================================================================
// FIELD-LEVEL VISIBILITY, EDIT AUTHORIZATION & REDACTED AUDIT TRAIL
// ============================================================================

export function resolveActorEffectiveRoleKeys(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string
): CanonicalRoleKey[] {
  const grants = collectCandidateGrantsForUser(state, actor, tenantId, Date.now());
  const roleKeys = new Set<CanonicalRoleKey>([actor.canonicalRole, ...(actor.additionalRoles || [])]);
  for (const g of grants) {
    if (g.canonicalRole) {
      roleKeys.add(g.canonicalRole as CanonicalRoleKey);
    }
  }
  return Array.from(roleKeys);
}

export function canActorViewStudentField(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  fieldKey: string,
  targetStudent?: StudentRecord
): boolean {
  if (!actor.active || actor.tenantId !== tenantId) return false;
  const roleKeys = resolveActorEffectiveRoleKeys(state, actor, tenantId);

  // If the actor is ONLY a STUDENT, they can only view their own record
  const isOnlyStudent = roleKeys.length === 1 && roleKeys[0] === 'STUDENT';
  if (isOnlyStudent && targetStudent && actor.studentId !== targetStudent.id) {
    return false;
  }

  const fieldDefs = getOrInitTenantFieldDefinitions(state, tenantId).filter(
    (fd) => fd.entityType === 'STUDENTS' && fd.active
  );
  const def = fieldDefs.find((fd) => fd.fieldKey === fieldKey);
  if (!def) {
    // Unknown/unregistered internal fields are restricted to executive or directory roles
    return !isOnlyStudent;
  }

  // Union of role visibility across all active roles held by the actor
  const roleVisible = roleKeys.some((rk) => def.visibleToRoles.includes(rk));
  if (!roleVisible) return false;

  // Additional sensitive classification check
  if (
    def.sensitiveClassification === 'CONFIDENTIAL' ||
    def.sensitiveClassification === 'RESTRICTED_MEDICAL_OR_WELFARE'
  ) {
    if (isOnlyStudent && targetStudent && actor.studentId === targetStudent.id) {
      return def.visibleToRoles.includes('STUDENT');
    }
    const effectivePerms = computeEffectivePermissionsForUser(state, actor);
    if (
      !effectivePerms.includes('student:view_sensitive_fields') &&
      !roleKeys.includes('INSTITUTION_OWNER') &&
      !roleKeys.includes('INSTITUTION_ADMIN') &&
      !roleKeys.includes('CHIEF_WARDEN')
    ) {
      return false;
    }
  }

  return true;
}

export function canActorEditStudentField(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  fieldKey: string,
  targetStudent?: StudentRecord
): boolean {
  if (!actor.active || actor.tenantId !== tenantId) return false;
  if (!canActorViewStudentField(state, actor, tenantId, fieldKey, targetStudent)) {
    return false;
  }
  const roleKeys = resolveActorEffectiveRoleKeys(state, actor, tenantId);
  const isOnlyStudent = roleKeys.length === 1 && roleKeys[0] === 'STUDENT';
  if (isOnlyStudent && targetStudent && actor.studentId !== targetStudent.id) {
    return false;
  }

  const fieldDefs = getOrInitTenantFieldDefinitions(state, tenantId).filter(
    (fd) => fd.entityType === 'STUDENTS' && fd.active
  );
  const def = fieldDefs.find((fd) => fd.fieldKey === fieldKey);
  if (!def) return false;

  const byRole = roleKeys.some((rk) => def.editableByRoles.includes(rk));
  if (byRole) return true;

  // Restricted medical/welfare and confidential fields require explicit role authorization,
  // never a generic broad permission fallback.
  if (
    def.sensitiveClassification === 'RESTRICTED_MEDICAL_OR_WELFARE' ||
    def.sensitiveClassification === 'CONFIDENTIAL'
  ) {
    return false;
  }

  const effectivePerms = new Set(computeEffectivePermissionsForUser(state, actor));
  return def.editableByPermissions.some((p) => effectivePerms.has(p));
}

export function projectStudentRecordForActor(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  student: StudentRecord
): Record<string, unknown> {
  if (!actor.active || actor.tenantId !== tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant student access denied.', 403);
  }
  const roleKeys = resolveActorEffectiveRoleKeys(state, actor, tenantId);
  const isOnlyStudent = roleKeys.length === 1 && roleKeys[0] === 'STUDENT';
  if (isOnlyStudent && actor.studentId !== student.id) {
    throw new DomainRuleError(
      'SELF_SCOPE_VIOLATION',
      'Students may only view their own student record.',
      403
    );
  }

  const projected: Record<string, unknown> = {
    id: student.id,
    tenantId: student.tenantId,
  };

  const fieldDefs = getOrInitTenantFieldDefinitions(state, tenantId).filter(
    (fd) => fd.entityType === 'STUDENTS' && fd.active
  );

  for (const def of fieldDefs) {
    if (!canActorViewStudentField(state, actor, tenantId, def.fieldKey, student)) {
      continue;
    }
    const topVal = (student as unknown as Record<string, unknown>)[def.fieldKey];
    if (topVal !== undefined) {
      projected[def.fieldKey] = topVal;
    } else if (student.customFields && def.fieldKey in student.customFields) {
      if (!projected.customFields) projected.customFields = {};
      (projected.customFields as Record<string, unknown>)[def.fieldKey] =
        student.customFields[def.fieldKey];
    }
  }

  return projected;
}

export function updateStudentRecordWithFieldAudit(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    studentId: string;
    updates: Record<string, unknown>;
    reason?: string;
  }
): StudentRecord {
  const actor = state.users.find((u) => u.id === actorUserId);
  if (!actor || !actor.active) {
    throw new DomainRuleError('AUTH_USER_NOT_FOUND', 'Active authenticated user required.', 401);
  }
  if (actor.tenantId !== params.tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant student modification denied.', 403);
  }

  const student = state.students.find(
    (s) => s.id === params.studentId && s.tenantId === params.tenantId
  );
  if (!student) {
    throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student record not found.', 404);
  }

  const roleKeys = resolveActorEffectiveRoleKeys(state, actor, params.tenantId);
  const isOnlyStudent = roleKeys.length === 1 && roleKeys[0] === 'STUDENT';
  if (isOnlyStudent && actor.studentId !== student.id) {
    throw new DomainRuleError(
      'SELF_SCOPE_VIOLATION',
      'Students cannot modify another student record.',
      403
    );
  }

  // If actor is a building-scoped Warden/Deputy Warden, verify the student belongs to or prefers their building if allocated
  if (
    (roleKeys.includes('WARDEN') || roleKeys.includes('DEPUTY_WARDEN')) &&
    !roleKeys.includes('INSTITUTION_OWNER') &&
    !roleKeys.includes('INSTITUTION_ADMIN') &&
    !roleKeys.includes('CHIEF_WARDEN') &&
    !roleKeys.includes('HOSTEL_OFFICE')
  ) {
    if (student.allocatedSeatId && actor.assignedBuildingId) {
      const seat = state.seats.find(
        (s) => s.id === student.allocatedSeatId && s.tenantId === params.tenantId
      );
      if (seat && seat.buildingId !== actor.assignedBuildingId) {
        throw new DomainRuleError(
          'BUILDING_SCOPE_VIOLATION',
          'Building-scoped Warden can only update student records within their assigned hostel.',
          403
        );
      }
    }
  }

  const fieldDefs = getOrInitTenantFieldDefinitions(state, params.tenantId).filter(
    (fd) => fd.entityType === 'STUDENTS' && fd.active
  );
  const defByKey = new Map(fieldDefs.map((d) => [d.fieldKey, d]));

  const beforeState: Record<string, unknown> = {};
  const afterState: Record<string, unknown> = {};
  let identifierChanged = false;

  for (const [key, newVal] of Object.entries(params.updates)) {
    if (key === 'id' || key === 'tenantId') continue;

    if (!canActorEditStudentField(state, actor, params.tenantId, key, student)) {
      appendAuditEvent(state, {
        tenantId: params.tenantId,
        category: 'SECURITY_EVENT',
        actor,
        action: `FIELD_EDIT_DENIED:${key}`,
        targetResource: student.id,
        organizationalScope: `TENANT:${params.tenantId}`,
        outcome: 'DENIED',
        reason: `Actor (${actor.canonicalRole}) attempted unauthorized edit on field '${key}' of student ${student.id}.`,
      });
      throw new DomainRuleError(
        'FIELD_EDIT_FORBIDDEN',
        `Your role is not authorized to edit student field '${key}'.`,
        403
      );
    }

    const def = defByKey.get(key);
    const isSensitive =
      def?.sensitiveClassification === 'CONFIDENTIAL' ||
      def?.sensitiveClassification === 'RESTRICTED_MEDICAL_OR_WELFARE';

    if (key === 'registrationNumber') {
      const activeProfile = getActiveIdentifierProfile(state, params.tenantId, 'STUDENT');
      const idCheck = validateCandidateIdentifier(activeProfile, String(newVal ?? ''));
      if (!idCheck.valid) {
        throw new DomainRuleError(
          'IDENTIFIER_VALIDATION_FAILED',
          idCheck.errors.join(' | '),
          400
        );
      }
      const duplicateStudent = state.students.find(
        (s) =>
          s.tenantId === params.tenantId &&
          s.id !== student.id &&
          s.registrationNumber.toUpperCase() === idCheck.normalized.toUpperCase()
      );
      if (duplicateStudent) {
        throw new DomainRuleError(
          'DUPLICATE_IDENTIFIER',
          `Identifier '${idCheck.normalized}' is already assigned to another student in this institution.`,
          409
        );
      }
      beforeState[key] = student.registrationNumber;
      student.registrationNumber = idCheck.normalized;
      afterState[key] = student.registrationNumber;
      identifierChanged = true;
      continue;
    }

    if (def && !def.isSystemCore) {
      // Custom metadata-defined field stored in student.customFields
      const mergedCustom = { ...(student.customFields || {}), [key]: newVal };
      const sanitizedCustomFields = validateEntityCustomFields(state, {
        tenantId: params.tenantId,
        entityType: 'STUDENTS',
        recordId: student.id,
        academicSessionCode: student.academicSessionCode,
        customFields: mergedCustom,
        existingRecordsOfType: state.students.filter((s) => s.tenantId === params.tenantId),
      });
      const prevVal = student.customFields?.[key];
      beforeState[key] = isSensitive ? '[REDACTED_SENSITIVE_FIELD]' : prevVal;
      student.customFields = sanitizedCustomFields;
      afterState[key] = isSensitive ? '[REDACTED_SENSITIVE_FIELD]' : student.customFields[key];
    } else {
      const recordMap = student as unknown as Record<string, unknown>;
      const prevVal = recordMap[key];
      beforeState[key] = isSensitive ? '[REDACTED_SENSITIVE_FIELD]' : prevVal;
      recordMap[key] = newVal;
      afterState[key] = isSensitive ? '[REDACTED_SENSITIVE_FIELD]' : newVal;
    }
  }

  const redactedSummary = Object.entries(afterState)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(', ');

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: identifierChanged ? 'STUDENT_IDENTIFIER_UPDATED' : 'STUDENT_RECORD_UPDATED',
    targetResource: student.id,
    organizationalScope: `TENANT:${params.tenantId}`,
    outcome: 'SUCCESS',
    reason: `${params.reason || `Updated student record ${student.id}`} (${redactedSummary}).`,
    beforeState,
    afterState,
  });

  return student;
}

