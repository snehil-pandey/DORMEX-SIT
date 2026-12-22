/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Multi-Tenant Hierarchy & Campus Topology Engine.
 * Supports institution-specific hierarchy schemas (e.g., Campus, Zone, Faculty, Wing, Block),
 * strict cross-tenant node isolation, DFS cycle prevention, active occupancy safeguards,
 * and ancestor traversal for scoped RBAC/ABAC/ReBAC enforcement.
 */

import crypto from 'crypto';
import { appendAuditEvent, authorizeOperation, DomainRuleError } from './engine';
import { createDefaultHierarchySchema } from './seed';
import {
  CampusNode,
  HierarchyLevelRule,
  HierarchySchemaConfig,
  OrganizationalUnitNode,
  PlatformStateSnapshot,
} from './types';

export function getOrInitTenantHierarchySchema(
  state: PlatformStateSnapshot,
  tenantId: string
): HierarchySchemaConfig {
  state.hierarchySchemas = state.hierarchySchemas || [];
  let schema = state.hierarchySchemas.find((s) => s.tenantId === tenantId);
  if (!schema) {
    schema = createDefaultHierarchySchema(tenantId);
    state.hierarchySchemas.push(schema);
  }
  return schema;
}

/**
 * Configures or updates an institution's dynamic hierarchy schema
 * (custom intermediate levels such as CAMPUS, ZONE, FACULTY, WING, BLOCK).
 */
export function configureHierarchySchema(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    name?: string;
    levels: HierarchyLevelRule[];
  }
): HierarchySchemaConfig {
  const actor = authorizeOperation(state, actorUserId, 'tenant:configure_hierarchy', {
    targetTenantId: params.tenantId,
  });

  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (!tenant) {
    throw new DomainRuleError('TENANT_NOT_FOUND', `Tenant '${params.tenantId}' does not exist.`, 404);
  }

  if (!Array.isArray(params.levels) || params.levels.length < 5) {
    throw new DomainRuleError(
      'INVALID_HIERARCHY_SCHEMA',
      'Hierarchy schema must include core structural levels (INSTITUTION, BUILDING, FLOOR, ROOM, SEAT).',
      400
    );
  }

  const normalizedLevels: HierarchyLevelRule[] = [];
  const seenKeys = new Set<string>();
  for (const lvl of params.levels) {
    const key = String(lvl.levelKey || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_');
    if (!key) {
      throw new DomainRuleError('INVALID_HIERARCHY_SCHEMA', 'Every hierarchy level requires a valid levelKey.', 400);
    }
    if (seenKeys.has(key)) {
      throw new DomainRuleError('DUPLICATE_HIERARCHY_LEVEL', `Duplicate hierarchy level '${key}' in schema.`, 400);
    }
    seenKeys.add(key);
    normalizedLevels.push({
      levelKey: key,
      displayLabel: String(lvl.displayLabel || key).trim(),
      orderIndex: Number(lvl.orderIndex),
      category: lvl.category,
      allowedParentLevels: (lvl.allowedParentLevels || []).map((p) => String(p).trim().toUpperCase()),
      allowMultipleRoots: Boolean(lvl.allowMultipleRoots),
      optional: Boolean(lvl.optional),
      requiredAttributes: Array.isArray(lvl.requiredAttributes)
        ? lvl.requiredAttributes.map((a) => String(a).trim()).filter(Boolean)
        : undefined,
      isAllocatableResource: lvl.isAllocatableResource ?? key === 'SEAT',
      capacityBehavior:
        lvl.capacityBehavior ??
        (key === 'SEAT'
          ? 'EXCLUSIVE_SLOT'
          : key === 'ROOM'
            ? 'FIXED_CAPACITY'
            : key === 'BUILDING' || key === 'FLOOR'
              ? 'AGGREGATE_CHILDREN'
              : 'NONE'),
      defaultVisibilityPolicy: lvl.defaultVisibilityPolicy,
    });
  }

  for (const coreKey of ['INSTITUTION', 'BUILDING', 'FLOOR', 'ROOM', 'SEAT']) {
    const found = normalizedLevels.find((l) => l.levelKey === coreKey);
    if (!found) {
      throw new DomainRuleError(
        'CORE_HIERARCHY_LEVEL_REQUIRED',
        `Required active core level '${coreKey}' cannot be omitted from hierarchy schema.`,
        400
      );
    }
  }

  // Enforce strict physical core order: INSTITUTION < BUILDING < FLOOR < ROOM < SEAT
  const orderOf = (k: string) => normalizedLevels.find((l) => l.levelKey === k)!.orderIndex;
  if (
    !(
      orderOf('INSTITUTION') < orderOf('BUILDING') &&
      orderOf('BUILDING') < orderOf('FLOOR') &&
      orderOf('FLOOR') < orderOf('ROOM') &&
      orderOf('ROOM') < orderOf('SEAT')
    )
  ) {
    throw new DomainRuleError(
      'INVALID_PHYSICAL_ORDER',
      'Core hierarchy ordering must preserve INSTITUTION < BUILDING < FLOOR < ROOM < SEAT.',
      400
    );
  }

  // Reject removing any non-core level currently in active use by orgUnits
  const activeOrgUnitTypes = new Set(
    state.orgUnits
      .filter((u) => u.tenantId === params.tenantId && u.active)
      .map((u) => String(u.unitType).toUpperCase())
  );
  for (const usedType of activeOrgUnitTypes) {
    const schemaRule = normalizedLevels.find((l) => l.levelKey === usedType);
    if (!schemaRule) {
      throw new DomainRuleError(
        'HIERARCHY_LEVEL_IN_USE',
        `Cannot remove hierarchy level '${usedType}' while active organizational units use it.`,
        409
      );
    }
  }

  normalizedLevels.sort((a, b) => a.orderIndex - b.orderIndex);

  state.hierarchySchemas = state.hierarchySchemas || [];
  const existingIdx = state.hierarchySchemas.findIndex((s) => s.tenantId === params.tenantId);
  const nowIso = new Date().toISOString();
  const nextVersion = existingIdx >= 0 ? state.hierarchySchemas[existingIdx].version + 1 : 1;

  const updatedSchema: HierarchySchemaConfig = {
    id: existingIdx >= 0 ? state.hierarchySchemas[existingIdx].id : `hschema_${params.tenantId}_v1`,
    tenantId: params.tenantId,
    name: params.name?.trim() || (existingIdx >= 0 ? state.hierarchySchemas[existingIdx].name : 'Institutional Hierarchy Schema'),
    version: nextVersion,
    levels: normalizedLevels,
    isDefault: existingIdx >= 0 ? state.hierarchySchemas[existingIdx].isDefault : false,
    updatedAt: nowIso,
    updatedBy: actor.id,
  };

  if (existingIdx >= 0) {
    state.hierarchySchemas[existingIdx] = updatedSchema;
  } else {
    state.hierarchySchemas.push(updatedSchema);
  }

  tenant.allowedHierarchyTypes = normalizedLevels.map((l) => l.levelKey);
  tenant.hierarchyTemplate = normalizedLevels.map((l) => l.displayLabel);
  tenant.version += 1;
  tenant.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'HIERARCHY_SCHEMA_UPDATED',
    targetResource: updatedSchema.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Updated configurable hierarchy schema (v${nextVersion}) with levels: ${tenant.allowedHierarchyTypes.join(' -> ')}.`,
  });

  return updatedSchema;
}

/**
 * Creates or updates a first-class Campus node inside a tenant boundary.
 */
export function upsertCampusNode(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    campusId?: string;
    code: string;
    name: string;
    orgUnitId?: string | null;
    active?: boolean;
  }
): CampusNode {
  const actor = authorizeOperation(state, actorUserId, 'tenant:configure_hierarchy', {
    targetTenantId: params.tenantId,
  });

  const cleanCode = String(params.code || '').trim().toUpperCase();
  const cleanName = String(params.name || '').trim();
  if (cleanCode.length < 2 || cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Campus code and name must each be at least 2 characters.', 400);
  }

  state.campuses = state.campuses || [];
  const dup = state.campuses.find(
    (c) =>
      c.tenantId === params.tenantId &&
      c.code.toUpperCase() === cleanCode &&
      c.id !== params.campusId
  );
  if (dup) {
    throw new DomainRuleError('DUPLICATE_CAMPUS_CODE', `Campus code '${cleanCode}' already exists in this institution.`, 409);
  }

  const nowIso = new Date().toISOString();
  if (params.campusId) {
    const existing = state.campuses.find((c) => c.id === params.campusId);
    if (!existing || existing.tenantId !== params.tenantId) {
      throw new DomainRuleError('CAMPUS_NOT_FOUND', 'Target campus does not exist within your institution.', 404);
    }

    if (params.active === false) {
      const blockingBldgs = state.buildings.filter(
        (b) =>
          b.tenantId === params.tenantId &&
          b.campusId === existing.id &&
          (b.lifecycleState === 'ACTIVE' || b.occupiedSeats > 0)
      );
      if (blockingBldgs.length > 0) {
        throw new DomainRuleError(
          'CAMPUS_HAS_ACTIVE_BUILDINGS',
          `Cannot deactivate campus '${existing.name}' while ${blockingBldgs.length} active or occupied building(s) are linked to it.`,
          409
        );
      }
    }

    existing.code = cleanCode;
    existing.name = cleanName;
    if (params.orgUnitId !== undefined) existing.orgUnitId = params.orgUnitId;
    if (params.active !== undefined) existing.active = params.active;
    existing.version = (existing.version || 1) + 1;
    existing.updatedAt = nowIso;

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'DATA_GOVERNANCE',
      actor,
      action: 'CAMPUS_UPDATED',
      targetResource: existing.id,
      organizationalScope: existing.id,
      outcome: 'SUCCESS',
      reason: `Updated campus '${existing.name}' (${existing.code}).`,
    });
    return existing;
  }

  const campus: CampusNode = {
    id: `cmp_${crypto.randomBytes(6).toString('hex')}`,
    tenantId: params.tenantId,
    code: cleanCode,
    name: cleanName,
    orgUnitId: params.orgUnitId ?? null,
    active: params.active !== false,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.campuses.push(campus);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'CAMPUS_CREATED',
    targetResource: campus.id,
    organizationalScope: campus.id,
    outcome: 'SUCCESS',
    reason: `Created campus '${campus.name}' (${campus.code}).`,
  });

  return campus;
}

/**
 * Links an existing HostelBuilding to a verified CampusNode and/or OrganizationalUnitNode within the same tenant.
 */
export function linkBuildingToHierarchy(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    buildingId: string;
    campusId?: string | null;
    orgUnitId?: string | null;
  }
): void {
  const actor = authorizeOperation(state, actorUserId, 'tenant:configure_hierarchy', {
    targetTenantId: params.tenantId,
    targetBuildingId: params.buildingId,
  });

  const building = state.buildings.find(
    (b) => b.id === params.buildingId && b.tenantId === params.tenantId
  );
  if (!building) {
    throw new DomainRuleError('BUILDING_NOT_FOUND', 'Building not found in institution.', 404);
  }

  if (params.campusId) {
    const campus = (state.campuses || []).find(
      (c) => c.id === params.campusId && c.tenantId === params.tenantId && c.active
    );
    if (!campus) {
      throw new DomainRuleError('CAMPUS_NOT_FOUND', 'Target campus not found or inactive within institution.', 404);
    }
    building.campusId = campus.id;
    building.campusName = campus.name;
    building.updatedAt = new Date().toISOString();

    state.physicalContainmentEdges = (state.physicalContainmentEdges || []).filter(
      (e) => !(e.tenantId === params.tenantId && e.childType === 'BUILDING' && e.childId === building.id)
    );
    state.physicalContainmentEdges.push({
      id: `pce_cmp_bldg_${building.id}`,
      tenantId: params.tenantId,
      parentType: 'CAMPUS',
      parentId: campus.id,
      childType: 'BUILDING',
      childId: building.id,
      active: true,
    });
  }

  if (params.orgUnitId) {
    const orgUnit = state.orgUnits.find(
      (u) => u.id === params.orgUnitId && u.tenantId === params.tenantId && u.active
    );
    if (!orgUnit) {
      throw new DomainRuleError('ORG_UNIT_NOT_FOUND', 'Target organizational unit not found in institution.', 404);
    }
    orgUnit.linkedPhysicalTargetId = building.id;
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'BUILDING_HIERARCHY_LINKED',
    targetResource: building.id,
    organizationalScope: params.campusId || params.orgUnitId || params.tenantId,
    outcome: 'SUCCESS',
    reason: `Linked building '${building.name}' inside hierarchy.`,
  });
}

/**
 * Creates or updates an OrganizationalUnitNode while enforcing schema rules, cross-tenant boundaries,
 * cycle prevention, and active-allocation safeguards.
 */
export function upsertOrgUnitNode(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    orgUnitId?: string;
    unitType: string;
    name: string;
    code: string;
    parentId?: string | null;
    linkedPhysicalTargetId?: string | null;
    active?: boolean;
  }
): OrganizationalUnitNode {
  const actor = authorizeOperation(state, actorUserId, 'tenant:configure_hierarchy', {
    targetTenantId: params.tenantId,
  });

  const schema = getOrInitTenantHierarchySchema(state, params.tenantId);
  const unitTypeUpper = String(params.unitType || '').trim().toUpperCase();
  const levelRule = schema.levels.find((l) => l.levelKey === unitTypeUpper);
  if (!levelRule) {
    throw new DomainRuleError(
      'INVALID_HIERARCHY_LEVEL',
      `Organizational unit type '${unitTypeUpper}' is not enabled in the institution hierarchy schema.`,
      400
    );
  }

  const cleanCode = String(params.code || '').trim().toUpperCase();
  const cleanName = String(params.name || '').trim();
  if (cleanCode.length < 2 || cleanName.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Organizational unit code and name are required.', 400);
  }

  const dup = state.orgUnits.find(
    (u) => u.tenantId === params.tenantId && u.code.toUpperCase() === cleanCode && u.id !== params.orgUnitId
  );
  if (dup) {
    throw new DomainRuleError('DUPLICATE_ORG_UNIT_CODE', `Organizational unit code '${cleanCode}' already exists.`, 409);
  }

  const parentId = params.parentId ?? null;
  if (parentId) {
    if (parentId === params.orgUnitId) {
      throw new DomainRuleError('HIERARCHY_CYCLE_DETECTED', 'An organizational unit cannot be its own parent.', 409);
    }
    const parent = state.orgUnits.find((u) => u.id === parentId && u.tenantId === params.tenantId);
    if (!parent) {
      throw new DomainRuleError(
        'CROSS_TENANT_OR_MISSING_PARENT',
        'Parent organizational unit does not exist within this institution.',
        404
      );
    }
    if (
      levelRule.allowedParentLevels.length > 0 &&
      !levelRule.allowedParentLevels.includes(String(parent.unitType).toUpperCase())
    ) {
      throw new DomainRuleError(
        'INVALID_HIERARCHY_PARENT_RULE',
        `Level '${unitTypeUpper}' cannot sit directly under '${parent.unitType}'. Allowed parents: ${levelRule.allowedParentLevels.join(', ')}.`,
        400
      );
    }
  } else if (levelRule.allowedParentLevels.length > 0 && unitTypeUpper !== 'INSTITUTION') {
    throw new DomainRuleError(
      'HIERARCHY_PARENT_REQUIRED',
      `Organizational level '${unitTypeUpper}' requires a valid parent node (${levelRule.allowedParentLevels.join(' / ')}).`,
      400
    );
  }

  if (params.linkedPhysicalTargetId) {
    const targetExists =
      state.buildings.some((b) => b.id === params.linkedPhysicalTargetId && b.tenantId === params.tenantId) ||
      (state.campuses || []).some((c) => c.id === params.linkedPhysicalTargetId && c.tenantId === params.tenantId);
    if (!targetExists) {
      throw new DomainRuleError(
        'PHYSICAL_TARGET_NOT_FOUND',
        'Linked physical campus or building does not exist within this institution.',
        404
      );
    }
  }

  const nodeId = params.orgUnitId || `org_${crypto.randomBytes(6).toString('hex')}`;
  const existingIdx = params.orgUnitId
    ? state.orgUnits.findIndex((u) => u.id === params.orgUnitId && u.tenantId === params.tenantId)
    : -1;

  if (params.orgUnitId && existingIdx < 0) {
    throw new DomainRuleError('ORG_UNIT_NOT_FOUND', 'Organizational unit not found in institution.', 404);
  }

  // Deactivation protections
  if (params.active === false && existingIdx >= 0) {
    const hasActiveChildren = state.orgUnits.some(
      (u) => u.tenantId === params.tenantId && u.parentId === nodeId && u.active
    );
    if (hasActiveChildren) {
      throw new DomainRuleError(
        'ORG_UNIT_HAS_ACTIVE_CHILDREN',
        'Cannot deactivate organizational unit while active child units depend on it.',
        409
      );
    }
    const existing = state.orgUnits[existingIdx];
    const linkedBldg = existing.linkedPhysicalTargetId
      ? state.buildings.find((b) => b.id === existing.linkedPhysicalTargetId && b.tenantId === params.tenantId)
      : null;
    if (linkedBldg && linkedBldg.occupiedSeats > 0) {
      throw new DomainRuleError(
        'BUILDING_DEACTIVATED_WITH_OCCUPANTS',
        `Cannot deactivate unit '${existing.name}' while linked building '${linkedBldg.name}' has occupied beds.`,
        409
      );
    }
  }

  const candidateNode: OrganizationalUnitNode = {
    id: nodeId,
    tenantId: params.tenantId,
    unitType: unitTypeUpper,
    name: cleanName,
    code: cleanCode,
    parentId,
    linkedPhysicalTargetId: params.linkedPhysicalTargetId ?? null,
    active: params.active !== false,
  };

  // Cycle check via DFS across tenant orgUnits with candidateNode applied
  const simulatedUnits =
    existingIdx >= 0
      ? state.orgUnits.map((u, idx) => (idx === existingIdx ? candidateNode : u))
      : [...state.orgUnits, candidateNode];
  assertNoOrgUnitCycles(simulatedUnits.filter((u) => u.tenantId === params.tenantId));

  if (existingIdx >= 0) {
    state.orgUnits[existingIdx] = candidateNode;
  } else {
    state.orgUnits.push(candidateNode);
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: existingIdx >= 0 ? 'ORG_UNIT_UPDATED' : 'ORG_UNIT_CREATED',
    targetResource: candidateNode.id,
    organizationalScope: parentId || params.tenantId,
    outcome: 'SUCCESS',
    reason: `${existingIdx >= 0 ? 'Updated' : 'Created'} ${unitTypeUpper} unit '${cleanName}' (${cleanCode}).`,
  });

  return candidateNode;
}

export function assertNoOrgUnitCycles(tenantOrgUnits: OrganizationalUnitNode[]): void {
  const byId = new Map(tenantOrgUnits.map((u) => [u.id, u]));
  for (const unit of tenantOrgUnits) {
    const visited = new Set<string>();
    let cursor: OrganizationalUnitNode | undefined = unit;
    while (cursor && cursor.parentId) {
      if (visited.has(cursor.id)) {
        throw new DomainRuleError(
          'HIERARCHY_CYCLE_DETECTED',
          `Organizational hierarchy cycle detected involving '${cursor.name}' (${cursor.id}).`,
          409
        );
      }
      visited.add(cursor.id);
      cursor = byId.get(cursor.parentId);
    }
  }
}

/**
 * Resolves all ancestor IDs (orgUnit chain + campusId + tenantId) for a physical or organizational target
 * inside the same tenant boundary, enabling hierarchical ABAC scope evaluation.
 */
export function resolveHierarchyAncestors(
  state: PlatformStateSnapshot,
  tenantId: string,
  target: {
    buildingId?: string | null;
    floorId?: string | null;
    orgUnitId?: string | null;
    campusId?: string | null;
  }
): Set<string> {
  const scopes = new Set<string>([tenantId]);

  if (target.floorId) {
    scopes.add(target.floorId);
    const flr = state.floors.find((f) => f.id === target.floorId && f.tenantId === tenantId);
    if (flr) {
      scopes.add(flr.buildingId);
      const bldg = state.buildings.find((b) => b.id === flr.buildingId && b.tenantId === tenantId);
      if (bldg?.campusId) scopes.add(bldg.campusId);
    }
  }

  if (target.buildingId) {
    scopes.add(target.buildingId);
    const bldg = state.buildings.find((b) => b.id === target.buildingId && b.tenantId === tenantId);
    if (bldg?.campusId) scopes.add(bldg.campusId);

    for (const edge of state.physicalContainmentEdges || []) {
      if (edge.tenantId === tenantId && edge.active && edge.childId === target.buildingId) {
        scopes.add(edge.parentId);
      }
    }

    for (const ou of state.orgUnits) {
      if (ou.tenantId === tenantId && ou.active && ou.linkedPhysicalTargetId === target.buildingId) {
        collectOrgAncestors(state.orgUnits, tenantId, ou.id, scopes);
      }
    }
  }

  if (target.campusId) {
    scopes.add(target.campusId);
    for (const ou of state.orgUnits) {
      if (ou.tenantId === tenantId && ou.active && ou.linkedPhysicalTargetId === target.campusId) {
        collectOrgAncestors(state.orgUnits, tenantId, ou.id, scopes);
      }
    }
  }

  if (target.orgUnitId) {
    collectOrgAncestors(state.orgUnits, tenantId, target.orgUnitId, scopes);
  }

  return scopes;
}

function collectOrgAncestors(
  orgUnits: OrganizationalUnitNode[],
  tenantId: string,
  startUnitId: string,
  out: Set<string>
): void {
  const byId = new Map(
    orgUnits.filter((u) => u.tenantId === tenantId).map((u) => [u.id, u])
  );
  const visited = new Set<string>();
  let cursor = byId.get(startUnitId);
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    out.add(cursor.id);
    if (cursor.linkedPhysicalTargetId) {
      out.add(cursor.linkedPhysicalTargetId);
    }
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
}
