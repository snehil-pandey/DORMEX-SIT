/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Metadata-Driven Advanced Filtering, Query Validation, Field-Level Visibility,
 * and Named Views Engine.
 *
 * Security & Zero-Leakage Guarantees:
 * - Derives available fields from baseline entity metadata + institution-configured `FieldDefinitionRecord`s.
 * - Enforces field-level data visibility per role & custom role `fieldVisibility` rules before filtering
 *   and before projecting results so hidden fields can never be read or probed via filter predicates.
 * - Tenant isolation, resource visibility/sharing authorization, and role scope are applied BEFORE user
 *   predicates and BEFORE aggregate/group counts are calculated.
 * - Prevents NoSQL operator injection and unbounded ReDoS regex searches (`assertSafeRegexPattern`).
 * - Saved views store validated declarative ASTs only and NEVER expand user permissions.
 */

import crypto from 'crypto';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { computeEffectivePermissionsForUser } from './authorizationEngine';
import { assertSafeRegexPattern, getOrInitTenantFieldDefinitions } from './configurableSchemaEngine';
import { canUserAccessResource, getResourceGovernance } from './governanceEngine';
import {
  CanonicalRoleKey,
  CustomFieldEntityType,
  FieldDataType,
  FieldDefinitionRecord,
  FieldSensitiveClassification,
  FilterCondition,
  FilterEntityType,
  FilterGroup,
  FilterOperator,
  FilterQueryDefinition,
  PlatformStateSnapshot,
  PlatformUser,
  SavedFilterView,
} from './types';

type FieldValueType = 'string' | 'number' | 'boolean' | 'date' | 'array' | 'object';

export interface FilterFieldSpec {
  field: string;
  label: string;
  type: FieldValueType;
  sortable: boolean;
  groupable?: boolean;
  filterable?: boolean;
  searchable?: boolean;
  exportable?: boolean;
  enumValues?: string[];
  isCustomField?: boolean;
  sensitiveClassification?: FieldSensitiveClassification;
  visibleToRoles?: CanonicalRoleKey[];
}

export const FILTER_ENTITY_ALLOWLISTS: Record<FilterEntityType, readonly FilterFieldSpec[]> = {
  BUILDINGS: [
    { field: 'code', label: 'Code', type: 'string', sortable: true },
    { field: 'name', label: 'Building Name', type: 'string', sortable: true },
    { field: 'campusName', label: 'Campus', type: 'string', sortable: true, groupable: true },
    {
      field: 'genderPolicy',
      label: 'Gender Policy',
      type: 'string',
      sortable: true,
      groupable: true,
      enumValues: ['MALE', 'FEMALE', 'COED'],
    },
    { field: 'lifecycleState', label: 'Lifecycle State', type: 'string', sortable: true, groupable: true },
    { field: 'totalFloors', label: 'Floors', type: 'number', sortable: true },
    { field: 'totalRooms', label: 'Rooms', type: 'number', sortable: true },
    { field: 'totalPhysicalSeats', label: 'Total Beds', type: 'number', sortable: true },
    { field: 'occupiedSeats', label: 'Occupied Beds', type: 'number', sortable: true },
    { field: 'availableSeats', label: 'Available Beds', type: 'number', sortable: true },
    { field: 'visibilityPolicy', label: 'Visibility Policy', type: 'string', sortable: true, groupable: true },
    { field: 'availabilityState', label: 'Availability', type: 'string', sortable: true, groupable: true },
    { field: 'ownershipMode', label: 'Ownership / Sharing', type: 'string', sortable: true, groupable: true },
    { field: 'createdAt', label: 'Created Date', type: 'date', sortable: true },
  ],
  HOSTELS: [
    { field: 'code', label: 'Hostel Code', type: 'string', sortable: true },
    { field: 'name', label: 'Hostel Name', type: 'string', sortable: true },
    { field: 'buildingId', label: 'Building ID', type: 'string', sortable: true },
    { field: 'eligibleAcademicYearsLabel', label: 'Eligible Years', type: 'string', sortable: true, groupable: true },
    { field: 'totalCapacity', label: 'Total Capacity', type: 'number', sortable: true },
    { field: 'reservedCapacity', label: 'Reserved Capacity', type: 'number', sortable: true },
    { field: 'occupiedSeats', label: 'Occupied Beds', type: 'number', sortable: true },
    { field: 'availableSeats', label: 'Available Beds', type: 'number', sortable: true },
    { field: 'allowCrossYearByPolicyOrException', label: 'Allows Cross-Year Exceptions', type: 'boolean', sortable: true, groupable: true },
    { field: 'active', label: 'Active', type: 'boolean', sortable: true, groupable: true },
  ],
  ROOMS: [
    { field: 'roomNumber', label: 'Room Number', type: 'string', sortable: true },
    { field: 'buildingId', label: 'Building', type: 'string', sortable: true, groupable: true },
    { field: 'hostelName', label: 'Hostel Name', type: 'string', sortable: true, groupable: true },
    { field: 'floorNumber', label: 'Floor', type: 'number', sortable: true, groupable: true },
    { field: 'roomType', label: 'Room Type', type: 'string', sortable: true, groupable: true },
    { field: 'genderRestriction', label: 'Gender Policy', type: 'string', sortable: true, groupable: true },
    { field: 'capacity', label: 'Capacity', type: 'number', sortable: true },
    { field: 'occupiedCount', label: 'Occupied', type: 'number', sortable: true },
    { field: 'availableCount', label: 'Available', type: 'number', sortable: true },
    { field: 'isVacant', label: 'Has Vacant Beds', type: 'boolean', sortable: true, groupable: true },
    { field: 'status', label: 'Operational Status', type: 'string', sortable: true, groupable: true },
    { field: 'visibilityPolicy', label: 'Visibility Policy', type: 'string', sortable: true, groupable: true },
  ],
  SEATS: [
    { field: 'seatLabel', label: 'Bed Label', type: 'string', sortable: true },
    { field: 'roomNumber', label: 'Room Number', type: 'string', sortable: true },
    { field: 'buildingId', label: 'Building', type: 'string', sortable: true, groupable: true },
    { field: 'hostelName', label: 'Hostel Name', type: 'string', sortable: true, groupable: true },
    { field: 'status', label: 'Occupancy Status', type: 'string', sortable: true, groupable: true },
  ],
  STUDENTS: [
    { field: 'registrationNumber', label: 'Student Identifier', type: 'string', sortable: true },
    { field: 'fullName', label: 'Full Name', type: 'string', sortable: true },
    { field: 'department', label: 'Department', type: 'string', sortable: true, groupable: true },
    { field: 'programme', label: 'Programme', type: 'string', sortable: true, groupable: true },
    { field: 'academicSessionCode', label: 'Academic Session', type: 'string', sortable: true, groupable: true },
    { field: 'academicYear', label: 'Academic Year (Numeric)', type: 'number', sortable: true, groupable: true },
    { field: 'academicYearCode', label: 'Academic Year Code', type: 'string', sortable: true, groupable: true },
    { field: 'academicYearLabel', label: 'Academic Year Group', type: 'string', sortable: true, groupable: true },
    { field: 'academicStatus', label: 'Academic Status', type: 'string', sortable: true, groupable: true },
    { field: 'gender', label: 'Gender', type: 'string', sortable: true, groupable: true },
    {
      field: 'assignedPriorityRank',
      label: 'Priority Number',
      type: 'number',
      sortable: true,
      sensitiveClassification: 'INTERNAL',
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'INSTITUTIONAL_AUDITOR',
        'STUDENT',
      ],
    },
    {
      field: 'cgpa',
      label: 'CGPA / Score',
      type: 'number',
      sortable: true,
      sensitiveClassification: 'CONFIDENTIAL',
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'STUDENT',
      ],
    },
    { field: 'quotaCategory', label: 'Quota Category', type: 'string', sortable: true, groupable: true },
    { field: 'applicationStatus', label: 'Application Status', type: 'string', sortable: true, groupable: true },
    {
      field: 'documentsVerified',
      label: 'Documents Verified',
      type: 'boolean',
      sortable: true,
      groupable: true,
      sensitiveClassification: 'CONFIDENTIAL',
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'STUDENT',
      ],
    },
    {
      field: 'feeCleared',
      label: 'Fee Cleared',
      type: 'boolean',
      sortable: true,
      groupable: true,
      sensitiveClassification: 'CONFIDENTIAL',
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'STUDENT',
      ],
    },
    { field: 'preferredHostelId', label: 'Preferred Hostel ID', type: 'string', sortable: true, groupable: true },
    { field: 'preferredHostelName', label: 'Preferred Hostel', type: 'string', sortable: true, groupable: true },
    { field: 'allocatedBuildingId', label: 'Allocated Building ID', type: 'string', sortable: true, groupable: true },
    { field: 'allocatedHostelName', label: 'Allocated Hostel', type: 'string', sortable: true, groupable: true },
    { field: 'allocatedRoomNumber', label: 'Allocated Room', type: 'string', sortable: true },
    { field: 'hasCurrentAllocation', label: 'Has Current Allocation', type: 'boolean', sortable: true, groupable: true },
    {
      field: 'allocatedDifferentlyFromPreference',
      label: 'Assigned Other Than Preferred Hostel',
      type: 'boolean',
      sortable: true,
      groupable: true,
    },
    { field: 'hasApprovedException', label: 'Has Approved Exception', type: 'boolean', sortable: true, groupable: true },
    {
      field: 'internalStaffNotes',
      label: 'Internal Staff Notes',
      type: 'string',
      sortable: false,
      groupable: false,
      exportable: false,
      sensitiveClassification: 'INTERNAL_STAFF_NOTES',
      visibleToRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE'],
    },
  ],
  USERS: [
    { field: 'name', label: 'Name', type: 'string', sortable: true },
    { field: 'email', label: 'Email', type: 'string', sortable: true },
    { field: 'canonicalRole', label: 'Role', type: 'string', sortable: true, groupable: true },
    { field: 'assignedBuildingId', label: 'Assigned Building', type: 'string', sortable: true, groupable: true },
    { field: 'active', label: 'Active', type: 'boolean', sortable: true, groupable: true },
    { field: 'appointedAt', label: 'Appointed Date', type: 'date', sortable: true },
  ],
  AUDIT_EVENTS: [
    { field: 'category', label: 'Category', type: 'string', sortable: true, groupable: true },
    { field: 'action', label: 'Action', type: 'string', sortable: true, groupable: true },
    { field: 'actorName', label: 'Actor', type: 'string', sortable: true },
    { field: 'actorRole', label: 'Actor Role', type: 'string', sortable: true, groupable: true },
    { field: 'actingAuthority', label: 'Acting Authority', type: 'string', sortable: true, groupable: true },
    { field: 'outcome', label: 'Outcome', type: 'string', sortable: true, groupable: true },
    { field: 'targetResource', label: 'Target Resource', type: 'string', sortable: true },
    { field: 'timestamp', label: 'Timestamp', type: 'date', sortable: true },
  ],
  ASSIGNMENTS: [
    { field: 'resourceType', label: 'Resource Type', type: 'string', sortable: true, groupable: true },
    { field: 'resourceId', label: 'Resource ID', type: 'string', sortable: true },
    { field: 'receivingEntityType', label: 'Recipient Type', type: 'string', sortable: true, groupable: true },
    { field: 'receivingEntityName', label: 'Recipient', type: 'string', sortable: true },
    { field: 'status', label: 'Status', type: 'string', sortable: true, groupable: true },
    { field: 'effectiveStart', label: 'Effective Start', type: 'date', sortable: true },
    { field: 'effectiveEnd', label: 'Effective End', type: 'date', sortable: true },
  ],
  REQUESTS: [
    { field: 'requestRef', label: 'Reference', type: 'string', sortable: true },
    { field: 'category', label: 'Category', type: 'string', sortable: true, groupable: true },
    { field: 'priority', label: 'Priority', type: 'string', sortable: true, groupable: true },
    { field: 'lifecycleState', label: 'Status', type: 'string', sortable: true, groupable: true },
    { field: 'title', label: 'Title', type: 'string', sortable: true },
    { field: 'createdAt', label: 'Submitted Date', type: 'date', sortable: true },
  ],
  ALLOCATION_EXCEPTIONS: [
    { field: 'studentIdentifier', label: 'Student Identifier', type: 'string', sortable: true },
    { field: 'studentName', label: 'Student Name', type: 'string', sortable: true },
    { field: 'academicYearCode', label: 'Academic Year', type: 'string', sortable: true, groupable: true },
    { field: 'targetHostelName', label: 'Target Hostel', type: 'string', sortable: true, groupable: true },
    { field: 'exceptionType', label: 'Exception Type', type: 'string', sortable: true, groupable: true },
    { field: 'status', label: 'Approval Status', type: 'string', sortable: true, groupable: true },
    { field: 'requestingStaffName', label: 'Requested By', type: 'string', sortable: true },
    { field: 'approvingAuthorityName', label: 'Approved By', type: 'string', sortable: true },
    { field: 'policyVersionNumber', label: 'Policy Version', type: 'number', sortable: true },
    { field: 'createdAt', label: 'Created Date', type: 'date', sortable: true },
  ],
  ALLOCATION_ROUNDS: [
    { field: 'academicSessionCode', label: 'Academic Session', type: 'string', sortable: true, groupable: true },
    { field: 'roundNumber', label: 'Round #', type: 'number', sortable: true },
    { field: 'name', label: 'Round Name', type: 'string', sortable: true },
    { field: 'policyVersion', label: 'Policy Version', type: 'number', sortable: true },
    { field: 'status', label: 'Round Status', type: 'string', sortable: true, groupable: true },
    { field: 'createdAt', label: 'Created Date', type: 'date', sortable: true },
  ],
};

function mapFieldDataTypeToFilterValueType(dt: FieldDataType): FieldValueType {
  switch (dt) {
    case 'INTEGER':
    case 'DECIMAL':
      return 'number';
    case 'BOOLEAN':
      return 'boolean';
    case 'DATE':
    case 'DATETIME':
      return 'date';
    case 'MULTI_SELECT':
      return 'array';
    case 'STRUCTURED_OBJECT':
      return 'object';
    default:
      return 'string';
  }
}

function mapFilterEntityToCustomFieldEntity(entityType: FilterEntityType): CustomFieldEntityType | null {
  switch (entityType) {
    case 'STUDENTS':
      return 'STUDENTS';
    case 'USERS':
      return 'STAFF';
    case 'HOSTELS':
      return 'HOSTELS';
    case 'BUILDINGS':
      return 'BUILDINGS';
    case 'ROOMS':
      return 'ROOMS';
    case 'SEATS':
      return 'SEATS';
    default:
      return null;
  }
}

/**
 * Evaluates whether a user's active roles, custom role field-visibility rules, and permissions
 * allow viewing a specific field definition or filter column.
 */
export function canUserViewField(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  spec: {
    field: string;
    sensitiveClassification?: FieldSensitiveClassification;
    visibleToRoles?: CanonicalRoleKey[];
  }
): boolean {
  // Check custom role field-level hidden rules on any active role assigned to the user
  const activeRoleIds = new Set<string>([user.internalRoleId]);
  for (const edge of state.authorityEdges || []) {
    if (edge.tenantId === user.tenantId && edge.principalUserId === user.id && edge.active && !edge.revokedAt) {
      activeRoleIds.add(edge.internalRoleId);
    }
  }
  const userRoleDefs = state.roles.filter((r) => activeRoleIds.has(r.internalRoleId));
  for (const r of userRoleDefs) {
    if (r.fieldVisibility?.hiddenFieldKeys?.includes(spec.field)) {
      return false;
    }
    if (
      spec.sensitiveClassification &&
      r.fieldVisibility?.allowedSensitiveClassifications &&
      r.fieldVisibility.allowedSensitiveClassifications.length > 0 &&
      !r.fieldVisibility.allowedSensitiveClassifications.includes(spec.sensitiveClassification)
    ) {
      return false;
    }
  }

  const effectivePerms = new Set(computeEffectivePermissionsForUser(state, user));

  // Internal staff notes are NEVER visible to students or auditors without explicit sensitive permission
  if (spec.sensitiveClassification === 'INTERNAL_STAFF_NOTES') {
    if (user.canonicalRole === 'STUDENT' || user.canonicalRole === 'INSTITUTIONAL_AUDITOR') {
      return false;
    }
    if (
      user.canonicalRole !== 'INSTITUTION_OWNER' &&
      user.canonicalRole !== 'INSTITUTION_ADMIN' &&
      user.canonicalRole !== 'CHIEF_WARDEN' &&
      user.canonicalRole !== 'HOSTEL_OFFICE' &&
      !effectivePerms.has('student:view_sensitive_fields')
    ) {
      return false;
    }
  }

  // Institutional auditor sees minimized student personal data unless explicitly granted student:view_sensitive_fields
  if (
    user.canonicalRole === 'INSTITUTIONAL_AUDITOR' &&
    (spec.sensitiveClassification === 'CONFIDENTIAL' || spec.sensitiveClassification === 'RESTRICTED_PII') &&
    !effectivePerms.has('student:view_sensitive_fields')
  ) {
    return false;
  }

  if (spec.visibleToRoles && spec.visibleToRoles.length > 0) {
    const userCanonicalRoles = new Set<CanonicalRoleKey>([
      user.canonicalRole,
      ...userRoleDefs.map((r) => r.canonicalKey),
    ]);
    const roleMatch = spec.visibleToRoles.some((allowed) => userCanonicalRoles.has(allowed));
    if (!roleMatch && !effectivePerms.has('student:view_sensitive_fields')) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves all filterable & visible fields for an entity by combining baseline fields
 * with institution-configured `FieldDefinitionRecord`s.
 */
export function getDynamicFilterFieldsForEntity(
  state: PlatformStateSnapshot | undefined,
  entityType: FilterEntityType,
  user?: PlatformUser
): FilterFieldSpec[] {
  const baseline = [...(FILTER_ENTITY_ALLOWLISTS[entityType] || [])];
  if (!state || !user) {
    return baseline;
  }

  const customEntity = mapFilterEntityToCustomFieldEntity(entityType);
  const dynamicDefs: FieldDefinitionRecord[] = customEntity
    ? getOrInitTenantFieldDefinitions(state, user.tenantId).filter(
        (d) => d.entityType === customEntity && d.active
      )
    : [];

  const byFieldKey = new Map<string, FilterFieldSpec>();
  for (const b of baseline) {
    byFieldKey.set(b.field, { ...b });
  }

  for (const def of dynamicDefs) {
    const existing = byFieldKey.get(def.fieldKey);
    const mergedSpec: FilterFieldSpec = {
      field: def.fieldKey,
      label: def.displayLabel || existing?.label || def.fieldKey,
      type: existing?.type || mapFieldDataTypeToFilterValueType(def.dataType),
      sortable: def.sortable,
      groupable: def.groupable,
      filterable: def.filterable,
      searchable: def.searchable,
      exportable: def.exportable,
      enumValues: def.validationRules?.allowedOptions || existing?.enumValues,
      isCustomField: !def.isSystemCore && !existing,
      sensitiveClassification: def.sensitiveClassification,
      visibleToRoles: def.visibleToRoles,
    };
    byFieldKey.set(def.fieldKey, mergedSpec);
  }

  return Array.from(byFieldKey.values()).filter((spec) => canUserViewField(state, user, spec));
}

const VALID_OPERATORS: Set<FilterOperator> = new Set([
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'matches_pattern',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'relative_days_lte',
  'relative_days_gte',
  'is_null',
  'is_not_null',
]);

const MAX_NESTING_DEPTH = 4;
const MAX_TOTAL_CONDITIONS = 40;
const MAX_PAGE_SIZE = 100;

export function validateFilterQueryDefinition(
  query: FilterQueryDefinition,
  state?: PlatformStateSnapshot,
  user?: PlatformUser
): FilterQueryDefinition {
  if (!query || typeof query !== 'object') {
    throw new DomainRuleError('INVALID_FILTER_QUERY', 'Filter query payload must be a JSON object.', 400);
  }
  const baseAllowlist = FILTER_ENTITY_ALLOWLISTS[query.entityType];
  if (!baseAllowlist) {
    throw new DomainRuleError(
      'INVALID_FILTER_ENTITY',
      `Unsupported filter entityType '${String(query.entityType)}'.`,
      400
    );
  }

  const fieldSpecs = getDynamicFilterFieldsForEntity(state, query.entityType, user);
  const fieldMap = new Map(fieldSpecs.map((f) => [f.field, f]));

  let conditionCount = 0;

  const validateGroup = (group: FilterGroup, depth: number): void => {
    if (depth > MAX_NESTING_DEPTH) {
      throw new DomainRuleError(
        'FILTER_NESTING_EXCEEDED',
        `Filter condition nesting exceeds maximum depth of ${MAX_NESTING_DEPTH}.`,
        400
      );
    }
    if (!group || group.kind !== 'group' || (group.combinator !== 'AND' && group.combinator !== 'OR')) {
      throw new DomainRuleError(
        'INVALID_FILTER_GROUP',
        'Filter group must specify kind="group" and combinator "AND" or "OR".',
        400
      );
    }
    if (!Array.isArray(group.conditions)) {
      throw new DomainRuleError('INVALID_FILTER_GROUP', 'Filter group conditions must be an array.', 400);
    }
    for (const node of group.conditions) {
      if (!node || typeof node !== 'object') {
        throw new DomainRuleError('INVALID_FILTER_NODE', 'Each filter node must be an object.', 400);
      }
      if (node.kind === 'group') {
        validateGroup(node, depth + 1);
      } else if (node.kind === 'condition') {
        conditionCount += 1;
        if (conditionCount > MAX_TOTAL_CONDITIONS) {
          throw new DomainRuleError(
            'FILTER_CONDITION_LIMIT_EXCEEDED',
            `Filter query exceeds maximum ${MAX_TOTAL_CONDITIONS} conditions.`,
            400
          );
        }
        const spec = fieldMap.get(node.field);
        if (!spec || spec.filterable === false || node.field.startsWith('$') || node.field.includes('__proto__')) {
          throw new DomainRuleError(
            'FILTER_FIELD_NOT_ALLOWED',
            `Field '${String(node.field)}' is not in the authorized filterable allowlist for ${query.entityType}.`,
            400
          );
        }
        if (!VALID_OPERATORS.has(node.operator)) {
          throw new DomainRuleError(
            'FILTER_OPERATOR_NOT_ALLOWED',
            `Operator '${String(node.operator)}' is not permitted.`,
            400
          );
        }
        validateConditionValue(spec, node);
      } else {
        throw new DomainRuleError('INVALID_FILTER_NODE', 'Filter node kind must be "group" or "condition".', 400);
      }
    }
  };

  validateGroup(query.rootGroup, 1);

  if (query.sort) {
    if (!Array.isArray(query.sort) || query.sort.length > 3) {
      throw new DomainRuleError('INVALID_SORT', 'Sort must be an array of at most 3 sort clauses.', 400);
    }
    for (const s of query.sort) {
      const spec = fieldMap.get(s.field);
      if (!spec || !spec.sortable) {
        throw new DomainRuleError('SORT_FIELD_NOT_ALLOWED', `Field '${String(s.field)}' cannot be sorted.`, 400);
      }
      if (s.direction !== 'asc' && s.direction !== 'desc') {
        throw new DomainRuleError('INVALID_SORT_DIRECTION', 'Sort direction must be "asc" or "desc".', 400);
      }
    }
  }

  if (query.groupBy) {
    const groupSpec = fieldMap.get(query.groupBy);
    if (!groupSpec || !groupSpec.groupable) {
      throw new DomainRuleError('GROUP_FIELD_NOT_ALLOWED', `Field '${query.groupBy}' is not groupable.`, 400);
    }
  }

  if (query.columns) {
    for (const col of query.columns) {
      if (!fieldMap.has(col)) {
        throw new DomainRuleError('COLUMN_NOT_ALLOWED', `Column '${col}' is not allowed for ${query.entityType}.`, 400);
      }
    }
  }

  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(query.pageSize) || 25)));

  return {
    ...query,
    search: typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '',
    page,
    pageSize,
  };
}

function validateConditionValue(spec: FilterFieldSpec, cond: FilterCondition): void {
  if (cond.operator === 'is_null' || cond.operator === 'is_not_null') return;
  if (cond.operator === 'matches_pattern') {
    if (spec.type !== 'string' || typeof cond.value !== 'string') {
      throw new DomainRuleError(
        'INVALID_FILTER_VALUE',
        `Operator 'matches_pattern' requires a string regex pattern on a text field.`,
        400
      );
    }
    assertSafeRegexPattern(cond.value, `filter(${spec.field}).matches_pattern`);
    return;
  }
  if (cond.operator === 'in' || cond.operator === 'not_in') {
    if (!Array.isArray(cond.value) || cond.value.length > 50) {
      throw new DomainRuleError(
        'INVALID_FILTER_VALUE',
        `Operator '${cond.operator}' requires an array (max 50 values).`,
        400
      );
    }
    return;
  }
  if (cond.operator === 'between') {
    if (!Array.isArray(cond.value) || cond.value.length !== 2) {
      throw new DomainRuleError(
        'INVALID_FILTER_VALUE',
        `Operator 'between' requires a [min, max] 2-element array.`,
        400
      );
    }
    return;
  }
  if (cond.operator === 'relative_days_lte' || cond.operator === 'relative_days_gte') {
    if (spec.type !== 'date' || typeof Number(cond.value) !== 'number' || !Number.isFinite(Number(cond.value))) {
      throw new DomainRuleError(
        'INVALID_FILTER_VALUE',
        `Relative date operator requires a numeric day count on a date field.`,
        400
      );
    }
    return;
  }
  if (spec.type === 'number' && !Number.isFinite(Number(cond.value))) {
    throw new DomainRuleError('INVALID_FILTER_VALUE', `Field '${spec.field}' requires a numeric value.`, 400);
  }
  if (
    spec.type === 'boolean' &&
    typeof cond.value !== 'boolean' &&
    cond.value !== 'true' &&
    cond.value !== 'false'
  ) {
    throw new DomainRuleError('INVALID_FILTER_VALUE', `Field '${spec.field}' requires a boolean value.`, 400);
  }
}

function evaluateCondition(record: Record<string, unknown>, cond: FilterCondition, nowMs: number): boolean {
  const raw = record[cond.field];
  switch (cond.operator) {
    case 'is_null':
      return raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0);
    case 'is_not_null':
      return raw !== null && raw !== undefined && raw !== '' && (!Array.isArray(raw) || raw.length > 0);
    case 'eq':
      if (typeof raw === 'boolean') return raw === (cond.value === true || cond.value === 'true');
      if (typeof raw === 'number') return raw === Number(cond.value);
      if (Array.isArray(raw)) {
        return raw.some((item) => String(item).toLowerCase() === String(cond.value ?? '').toLowerCase());
      }
      return String(raw ?? '').toLowerCase() === String(cond.value ?? '').toLowerCase();
    case 'neq':
      if (typeof raw === 'boolean') return raw !== (cond.value === true || cond.value === 'true');
      if (typeof raw === 'number') return raw !== Number(cond.value);
      if (Array.isArray(raw)) {
        return !raw.some((item) => String(item).toLowerCase() === String(cond.value ?? '').toLowerCase());
      }
      return String(raw ?? '').toLowerCase() !== String(cond.value ?? '').toLowerCase();
    case 'in': {
      const targetList = (cond.value as unknown[]).map((v) => String(v).toLowerCase());
      if (Array.isArray(raw)) {
        return raw.some((item) => targetList.includes(String(item).toLowerCase()));
      }
      return targetList.includes(String(raw ?? '').toLowerCase());
    }
    case 'not_in': {
      const targetList = (cond.value as unknown[]).map((v) => String(v).toLowerCase());
      if (Array.isArray(raw)) {
        return !raw.some((item) => targetList.includes(String(item).toLowerCase()));
      }
      return !targetList.includes(String(raw ?? '').toLowerCase());
    }
    case 'contains':
      if (Array.isArray(raw)) {
        return raw.some((item) => String(item).toLowerCase().includes(String(cond.value ?? '').toLowerCase()));
      }
      if (typeof raw === 'object' && raw !== null) {
        return JSON.stringify(raw).toLowerCase().includes(String(cond.value ?? '').toLowerCase());
      }
      return String(raw ?? '').toLowerCase().includes(String(cond.value ?? '').toLowerCase());
    case 'not_contains':
      if (Array.isArray(raw)) {
        return !raw.some((item) => String(item).toLowerCase().includes(String(cond.value ?? '').toLowerCase()));
      }
      if (typeof raw === 'object' && raw !== null) {
        return !JSON.stringify(raw).toLowerCase().includes(String(cond.value ?? '').toLowerCase());
      }
      return !String(raw ?? '').toLowerCase().includes(String(cond.value ?? '').toLowerCase());
    case 'matches_pattern': {
      const rx = assertSafeRegexPattern(String(cond.value ?? ''));
      const candidate = String(raw ?? '').slice(0, 128);
      return rx.test(candidate);
    }
    case 'gt':
      return raw !== null && raw !== undefined && Number(raw) > Number(cond.value);
    case 'gte':
      return raw !== null && raw !== undefined && Number(raw) >= Number(cond.value);
    case 'lt':
      return raw !== null && raw !== undefined && Number(raw) < Number(cond.value);
    case 'lte':
      return raw !== null && raw !== undefined && Number(raw) <= Number(cond.value);
    case 'between': {
      if (raw === null || raw === undefined) return false;
      const [minVal, maxVal] = cond.value as [unknown, unknown];
      if (typeof raw === 'number') {
        return raw >= Number(minVal) && raw <= Number(maxVal);
      }
      const ts = new Date(String(raw)).getTime();
      return ts >= new Date(String(minVal)).getTime() && ts <= new Date(String(maxVal)).getTime();
    }
    case 'relative_days_lte': {
      const ts = new Date(String(raw)).getTime();
      if (!Number.isFinite(ts)) return false;
      const days = Number(cond.value);
      return nowMs - ts <= days * 86_400_000;
    }
    case 'relative_days_gte': {
      const ts = new Date(String(raw)).getTime();
      if (!Number.isFinite(ts)) return false;
      const days = Number(cond.value);
      return nowMs - ts >= days * 86_400_000;
    }
    default:
      return false;
  }
}

function evaluateGroup(record: Record<string, unknown>, group: FilterGroup, nowMs: number): boolean {
  if (group.conditions.length === 0) return true;
  if (group.combinator === 'AND') {
    return group.conditions.every((node) =>
      node.kind === 'group' ? evaluateGroup(record, node, nowMs) : evaluateCondition(record, node, nowMs)
    );
  }
  return group.conditions.some((node) =>
    node.kind === 'group' ? evaluateGroup(record, node, nowMs) : evaluateCondition(record, node, nowMs)
  );
}

function hasInstitutionWideStudentRead(state: PlatformStateSnapshot, user: PlatformUser): boolean {
  const allowedRoles: CanonicalRoleKey[] = [
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'HOSTEL_OFFICE',
    'ALLOCATION_OFFICER',
    'INSTITUTIONAL_AUDITOR',
  ];
  if (allowedRoles.includes(user.canonicalRole)) return true;
  const perms = new Set(computeEffectivePermissionsForUser(state, user));
  return (
    perms.has('student:manage_records') ||
    perms.has('application:verify_documents') ||
    perms.has('allocation:run_simulation') ||
    perms.has('audit:read_institutional')
  );
}

/**
 * Resolves ONLY the records and ONLY the fields the authenticated user is authorized to see.
 * Runs BEFORE user filters and BEFORE aggregate totals to guarantee zero data leakage.
 */
function loadAuthorizedRecordsForEntity(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  entityType: FilterEntityType,
  visibleFields: FilterFieldSpec[],
  nowMs: number
): Array<Record<string, unknown>> {
  const tenantId = user.tenantId;
  const visibleKeySet = new Set(visibleFields.map((f) => f.field));
  const buildingsById = new Map(
    state.buildings.filter((b) => b.tenantId === tenantId).map((b) => [b.id, b])
  );
  const yearDefsByCode = new Map(
    (state.academicYearDefinitions || [])
      .filter((y) => y.tenantId === tenantId)
      .map((y) => [y.code.toUpperCase(), y])
  );
  const yearDefsByNum = new Map(
    (state.academicYearDefinitions || [])
      .filter((y) => y.tenantId === tenantId)
      .map((y) => [y.numericOrder, y])
  );
  const approvedExceptionStudentIds = new Set(
    (state.allocationExceptions || [])
      .filter((e) => e.tenantId === tenantId && e.status === 'APPROVED')
      .map((e) => e.studentId)
  );

  const maskToVisibleFields = (rawRecord: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { id: rawRecord.id };
    for (const [k, v] of Object.entries(rawRecord)) {
      if (k === 'id' || visibleKeySet.has(k)) {
        out[k] = v;
      }
    }
    return out;
  };

  if (entityType === 'BUILDINGS') {
    return state.buildings
      .filter((b) => canUserAccessResource(state, user, 'BUILDING', b.id, b.tenantId, nowMs).allowed)
      .map((b) => {
        const access = canUserAccessResource(state, user, 'BUILDING', b.id, b.tenantId, nowMs);
        const gov = getResourceGovernance(state, b.tenantId, 'BUILDING', b.id);
        return maskToVisibleFields({
          id: b.id,
          code: b.code,
          name: b.name,
          campusName: b.campusName,
          genderPolicy: b.genderPolicy,
          lifecycleState: b.lifecycleState,
          totalFloors: b.totalFloors,
          totalRooms: b.totalRooms,
          totalPhysicalSeats: b.totalPhysicalSeats,
          occupiedSeats: b.occupiedSeats,
          availableSeats: Math.max(0, b.totalPhysicalSeats - b.occupiedSeats),
          visibilityPolicy: gov.visibility.policy,
          availabilityState: gov.availability.state,
          ownershipMode: access.viaSharingAgreementId ? 'SHARED_INBOUND' : gov.exclusivity.mode,
          sharedViaAgreementId: access.viaSharingAgreementId,
          createdAt: b.createdAt,
          ...(b.customFields || {}),
        });
      });
  }

  if (entityType === 'HOSTELS') {
    return (state.hostelProfiles || [])
      .filter((h) => h.tenantId === tenantId && canUserAccessResource(state, user, 'BUILDING', h.buildingId, h.tenantId, nowMs).allowed)
      .map((h) => {
        const b = buildingsById.get(h.buildingId);
        const occupiedSeats = b ? b.occupiedSeats : 0;
        return maskToVisibleFields({
          id: h.id,
          code: h.code,
          name: h.name,
          buildingId: h.buildingId,
          eligibleAcademicYearsLabel: h.eligibleAcademicYearCodes.join(', '),
          totalCapacity: h.totalCapacity,
          reservedCapacity: h.reservedCapacity,
          occupiedSeats,
          availableSeats: Math.max(0, h.totalCapacity - occupiedSeats),
          allowCrossYearByPolicyOrException: h.allowCrossYearByPolicyOrException,
          active: h.active,
          ...(h.customFields || {}),
        });
      });
  }

  if (entityType === 'ROOMS') {
    return state.rooms
      .filter((r) => {
        const b = state.buildings.find((bld) => bld.id === r.buildingId);
        if (!b) return false;
        const bAuth = canUserAccessResource(state, user, 'BUILDING', b.id, b.tenantId, nowMs);
        const rAuth = canUserAccessResource(state, user, 'ROOM', r.id, r.tenantId, nowMs);
        return bAuth.allowed && rAuth.allowed;
      })
      .map((r) => {
        const gov = getResourceGovernance(state, r.tenantId, 'ROOM', r.id);
        const b = buildingsById.get(r.buildingId);
        const availableCount = Math.max(0, r.capacity - r.occupiedCount);
        return maskToVisibleFields({
          id: r.id,
          roomNumber: r.roomNumber,
          buildingId: r.buildingId,
          hostelName: b?.name || r.buildingId,
          floorNumber: r.floorNumber,
          roomType: r.roomType,
          genderRestriction: r.genderRestriction,
          capacity: r.capacity,
          occupiedCount: r.occupiedCount,
          availableCount,
          isVacant: r.status === 'OPERATIONAL' && availableCount > 0,
          status: r.status,
          visibilityPolicy: gov.visibility.policy,
        });
      });
  }

  if (entityType === 'SEATS') {
    return state.seats
      .filter((s) => s.tenantId === tenantId && canUserAccessResource(state, user, 'BUILDING', s.buildingId, s.tenantId, nowMs).allowed)
      .map((s) => {
        const b = buildingsById.get(s.buildingId);
        return maskToVisibleFields({
          id: s.id,
          seatLabel: s.seatLabel,
          roomNumber: s.roomNumber,
          buildingId: s.buildingId,
          hostelName: b?.name || s.buildingId,
          status: s.status,
        });
      });
  }

  if (entityType === 'STUDENTS') {
    const canSeeAllInTenant = hasInstitutionWideStudentRead(state, user);
    const scopedBuildingIds = new Set<string>();
    if (user.assignedBuildingId) scopedBuildingIds.add(user.assignedBuildingId);
    for (const edge of state.authorityEdges || []) {
      if (
        edge.tenantId === tenantId &&
        edge.principalUserId === user.id &&
        edge.active &&
        !edge.revokedAt &&
        edge.scopeType === 'BUILDING'
      ) {
        scopedBuildingIds.add(edge.scopeTargetId);
      }
    }

    return state.students
      .filter((st) => {
        if (st.tenantId !== tenantId) return false;
        if (user.canonicalRole === 'STUDENT') return st.userId === user.id || st.id === user.studentId;
        if (canSeeAllInTenant) return true;
        if (user.canonicalRole === 'WARDEN' || user.canonicalRole === 'DEPUTY_WARDEN' || scopedBuildingIds.size > 0) {
          return st.allocatedBuildingId !== null && scopedBuildingIds.has(st.allocatedBuildingId);
        }
        return false;
      })
      .map((st) => {
        const yearDef =
          (st.academicYearCode ? yearDefsByCode.get(st.academicYearCode.toUpperCase()) : undefined) ||
          yearDefsByNum.get(st.academicYear);
        const preferredHostelId = st.preferredHostelIds?.[0] || null;
        const preferredBldg = preferredHostelId ? buildingsById.get(preferredHostelId) : undefined;
        const allocatedBldg = st.allocatedBuildingId ? buildingsById.get(st.allocatedBuildingId) : undefined;
        const allocatedRoom = st.allocatedRoomId
          ? state.rooms.find((r) => r.id === st.allocatedRoomId && r.tenantId === tenantId)
          : undefined;
        const hasCurrentAllocation = Boolean(st.allocatedBuildingId || st.allocatedSeatId);
        const allocatedDifferentlyFromPreference = Boolean(
          preferredHostelId &&
            st.allocatedBuildingId &&
            st.allocatedBuildingId !== preferredHostelId
        );
        const hasApprovedException = Boolean(
          st.approvedExceptionId || approvedExceptionStudentIds.has(st.id)
        );

        return maskToVisibleFields({
          id: st.id,
          registrationNumber: st.registrationNumber,
          fullName: st.fullName,
          department: st.department,
          programme: st.programme || 'B.E.',
          academicSessionCode: st.academicSessionCode || '2026-2027',
          academicYear: st.academicYear,
          academicYearCode: st.academicYearCode || yearDef?.code || `YEAR_${st.academicYear}`,
          academicYearLabel: st.academicYearLabel || yearDef?.label || `Year ${st.academicYear}`,
          academicStatus: st.academicStatus || 'ACTIVE',
          gender: st.gender,
          assignedPriorityRank: st.assignedPriorityRank,
          cgpa: st.cgpa,
          quotaCategory: st.quotaCategory,
          applicationStatus: st.applicationStatus,
          documentsVerified: st.documentsVerified,
          feeCleared: st.feeCleared,
          preferredHostelId,
          preferredHostelName: preferredBldg?.name || null,
          allocatedBuildingId: st.allocatedBuildingId,
          allocatedHostelName: allocatedBldg?.name || null,
          allocatedRoomNumber: allocatedRoom?.roomNumber || null,
          hasCurrentAllocation,
          allocatedDifferentlyFromPreference,
          hasApprovedException,
          internalStaffNotes: st.internalStaffNotes || null,
          ...(st.customFields || {}),
        });
      });
  }

  if (entityType === 'USERS') {
    if (user.canonicalRole === 'STUDENT') {
      return [
        maskToVisibleFields({
          id: user.id,
          name: user.name,
          email: user.email,
          canonicalRole: user.canonicalRole,
          assignedBuildingId: user.assignedBuildingId,
          active: user.active,
          appointedAt: user.appointedAt,
        }),
      ];
    }
    return state.users
      .filter((u) => {
        if (u.tenantId !== tenantId) return false;
        if (user.canonicalRole === 'WARDEN' || user.canonicalRole === 'DEPUTY_WARDEN') {
          return u.id === user.id || u.assignedBuildingId === user.assignedBuildingId;
        }
        return true;
      })
      .map((u) =>
        maskToVisibleFields({
          id: u.id,
          name: u.name,
          email: u.email,
          canonicalRole: u.canonicalRole,
          assignedBuildingId: u.assignedBuildingId,
          active: u.active,
          appointedAt: u.appointedAt,
        })
      );
  }

  if (entityType === 'AUDIT_EVENTS') {
    const perms = new Set(computeEffectivePermissionsForUser(state, user));
    const canReadAudit =
      user.canonicalRole === 'INSTITUTION_OWNER' ||
      user.canonicalRole === 'INSTITUTION_ADMIN' ||
      user.canonicalRole === 'CHIEF_WARDEN' ||
      user.canonicalRole === 'HOSTEL_OFFICE' ||
      user.canonicalRole === 'INSTITUTIONAL_AUDITOR' ||
      perms.has('audit:read_institutional');
    if (!canReadAudit) {
      return [];
    }
    return state.auditTrail
      .filter((a) => a.tenantId === tenantId)
      .map((a) =>
        maskToVisibleFields({
          id: a.id,
          category: a.category,
          action: a.action,
          actorName: a.actorName,
          actorRole: a.actorRole,
          actingAuthority: a.actingAuthority || 'INSTITUTIONAL_STAFF',
          outcome: a.outcome,
          targetResource: a.targetResource,
          reason: a.reason,
          timestamp: a.timestamp,
        })
      );
  }

  if (entityType === 'ASSIGNMENTS') {
    return (state.resourceAssignments || [])
      .filter((ra) => {
        if (ra.tenantId !== tenantId) return false;
        if (
          user.canonicalRole === 'INSTITUTION_OWNER' ||
          user.canonicalRole === 'INSTITUTION_ADMIN' ||
          user.canonicalRole === 'CHIEF_WARDEN' ||
          user.canonicalRole === 'HOSTEL_OFFICE'
        ) {
          return true;
        }
        return ra.receivingEntityType === 'USER' && ra.receivingEntityId === user.id;
      })
      .map((ra) =>
        maskToVisibleFields({
          id: ra.id,
          resourceType: ra.resourceType,
          resourceId: ra.resourceId,
          receivingEntityType: ra.receivingEntityType,
          receivingEntityName: ra.receivingEntityName,
          status: ra.status,
          effectiveStart: ra.effectiveStart,
          effectiveEnd: ra.effectiveEnd,
        })
      );
  }

  if (entityType === 'ALLOCATION_EXCEPTIONS') {
    if (user.canonicalRole === 'STUDENT') {
      return (state.allocationExceptions || [])
        .filter((ex) => ex.tenantId === tenantId && ex.studentId === user.studentId)
        .map((ex) => maskToVisibleFields({ ...ex }));
    }
    return (state.allocationExceptions || [])
      .filter((ex) => ex.tenantId === tenantId)
      .map((ex) => maskToVisibleFields({ ...ex }));
  }

  if (entityType === 'ALLOCATION_ROUNDS') {
    if (user.canonicalRole === 'STUDENT') return [];
    return (state.allocationRounds || [])
      .filter((r) => r.tenantId === tenantId)
      .map((r) => maskToVisibleFields({ ...r }));
  }

  // REQUESTS (institutional platform change requests)
  if (user.canonicalRole === 'STUDENT') return [];
  return (state.platformRequests || [])
    .filter((r) => r.tenantId === tenantId)
    .map((r) =>
      maskToVisibleFields({
        id: r.id,
        requestRef: r.requestRef,
        category: r.category,
        priority: r.priority,
        lifecycleState: r.lifecycleState,
        title: r.title,
        createdAt: r.createdAt,
      })
    );
}

export interface FilterQueryExecutionResult {
  entityType: FilterEntityType;
  items: Array<Record<string, unknown>>;
  totalAuthorizedMatches: number;
  page: number;
  pageSize: number;
  totalPages: number;
  groups: Array<{ key: string; count: number }>;
  columns: string[];
  availableFields: readonly FilterFieldSpec[];
}

export function executeAuthorizedFilterQuery(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  rawQuery: FilterQueryDefinition,
  nowMs = Date.now()
): FilterQueryExecutionResult {
  const query = validateFilterQueryDefinition(rawQuery, state, user);
  const availableFields = getDynamicFilterFieldsForEntity(state, query.entityType, user);
  const authorizedRecords = loadAuthorizedRecordsForEntity(
    state,
    user,
    query.entityType,
    availableFields,
    nowMs
  );

  const searchableFields = availableFields.filter((f) => f.searchable !== false).map((f) => f.field);
  const searchLower = (query.search || '').toLowerCase();

  let matched = authorizedRecords.filter((rec) => {
    if (searchLower) {
      const hay = searchableFields
        .map((k) => rec[k])
        .filter((v) => v !== null && v !== undefined)
        .map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v)).toLowerCase())
        .join(' ');
      if (!hay.includes(searchLower)) return false;
    }
    return evaluateGroup(rec, query.rootGroup, nowMs);
  });

  if (query.sort && query.sort.length > 0) {
    matched = [...matched].sort((a, b) => {
      for (const s of query.sort!) {
        const av = a[s.field];
        const bv = b[s.field];
        if (av === bv) continue;
        const dir = s.direction === 'asc' ? 1 : -1;
        if (typeof av === 'number' && typeof bv === 'number') {
          return (av - bv) * dir;
        }
        return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
      }
      return 0;
    });
  }

  const groupsMap = new Map<string, number>();
  if (query.groupBy) {
    for (const row of matched) {
      const k = String(row[query.groupBy] ?? 'Unassigned');
      groupsMap.set(k, (groupsMap.get(k) || 0) + 1);
    }
  }

  const totalAuthorizedMatches = matched.length;
  const pageSize = query.pageSize || 25;
  const page = query.page || 1;
  const totalPages = Math.max(1, Math.ceil(totalAuthorizedMatches / pageSize));
  const start = (page - 1) * pageSize;
  const paged = matched.slice(start, start + pageSize);

  const visibleFieldSet = new Set(availableFields.map((f) => f.field));
  const columns =
    query.columns && query.columns.length > 0
      ? query.columns.filter((c) => visibleFieldSet.has(c))
      : availableFields.slice(0, 7).map((f) => f.field);

  const projectedItems = paged.map((row) => {
    const out: Record<string, unknown> = { id: row.id };
    for (const col of columns) {
      out[col] = row[col];
    }
    return out;
  });

  return {
    entityType: query.entityType,
    items: projectedItems,
    totalAuthorizedMatches,
    page,
    pageSize,
    totalPages,
    groups: Array.from(groupsMap.entries()).map(([key, count]) => ({ key, count })),
    columns,
    availableFields,
  };
}

export function exportFilteredQueryToCsv(
  result: FilterQueryExecutionResult,
  state?: PlatformStateSnapshot,
  actor?: PlatformUser
): string {
  if (state && actor) {
    const perms = new Set(computeEffectivePermissionsForUser(state, actor));
    const canExport =
      actor.canonicalRole === 'INSTITUTION_OWNER' ||
      actor.canonicalRole === 'INSTITUTION_ADMIN' ||
      actor.canonicalRole === 'CHIEF_WARDEN' ||
      actor.canonicalRole === 'HOSTEL_OFFICE' ||
      actor.canonicalRole === 'ALLOCATION_OFFICER' ||
      actor.canonicalRole === 'INSTITUTIONAL_AUDITOR' ||
      perms.has('records:export');
    if (!canExport) {
      throw new DomainRuleError('EXPORT_FORBIDDEN', 'Your role does not hold export permission.', 403);
    }
  }

  const exportableColumns = result.columns.filter((col) => {
    const spec = result.availableFields.find((f) => f.field === col);
    return !spec || spec.exportable !== false;
  });

  const escapeCell = (val: unknown): string => {
    const str = typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? '');
    // Defend against CSV spreadsheet formula injection including tab/CR and leading whitespace variants
    const safe = /^\s*[=+\-@\t\r]|^[\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = exportableColumns.map(escapeCell).join(',');
  const rows = result.items.map((row) => exportableColumns.map((c) => escapeCell(row[c])).join(','));

  if (state && actor) {
    appendAuditEvent(state, {
      tenantId: actor.tenantId,
      category: 'DATA_GOVERNANCE',
      actor,
      action: 'FILTERED_RECORDS_EXPORTED_CSV',
      targetResource: `${result.entityType}:${result.items.length}_rows`,
      organizationalScope: actor.tenantId,
      outcome: 'SUCCESS',
      reason: `Exported ${result.items.length} authorized ${result.entityType} record(s) to CSV.`,
      afterState: {
        entityType: result.entityType,
        rowCount: result.items.length,
        exportedColumns: exportableColumns,
      },
    });
  }

  return [header, ...rows].join('\n');
}

// ============================================================================
// NAMED VIEWS CRUD (PERSONAL, INSTITUTION_SHARED, ROLE_DEFAULT)
// ============================================================================

export function listAuthorizedSavedViews(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  entityType?: FilterEntityType
): SavedFilterView[] {
  return (state.savedFilterViews || []).filter((v) => {
    if (v.tenantId !== user.tenantId) return false;
    if (entityType && v.entityType !== entityType) return false;
    if (v.scope === 'PERSONAL') return v.ownerUserId === user.id;
    if (v.scope === 'ROLE_DEFAULT') {
      return (
        v.targetRole === user.canonicalRole ||
        user.canonicalRole === 'CHIEF_WARDEN' ||
        user.canonicalRole === 'INSTITUTION_OWNER' ||
        user.canonicalRole === 'INSTITUTION_ADMIN'
      );
    }
    return v.scope === 'INSTITUTION_SHARED';
  });
}

export function createSavedFilterView(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  input: {
    name: string;
    description?: string;
    scope: SavedFilterView['scope'];
    targetRole?: CanonicalRoleKey | null;
    query: FilterQueryDefinition;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): SavedFilterView {
  const cleanName = String(input.name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 80) {
    throw new DomainRuleError('INVALID_VIEW_NAME', 'Saved view name must be between 2 and 80 characters.', 400);
  }
  const canCreateShared =
    user.canonicalRole === 'INSTITUTION_OWNER' ||
    user.canonicalRole === 'INSTITUTION_ADMIN' ||
    user.canonicalRole === 'CHIEF_WARDEN' ||
    user.canonicalRole === 'HOSTEL_OFFICE' ||
    user.canonicalRole === 'ALLOCATION_OFFICER';

  if ((input.scope === 'INSTITUTION_SHARED' || input.scope === 'ROLE_DEFAULT') && !canCreateShared) {
    throw new DomainRuleError(
      'SHARED_VIEW_FORBIDDEN',
      'Only authorized institutional staff may create shared or role-default saved views.',
      403
    );
  }
  const validatedQuery = validateFilterQueryDefinition(input.query, state, user);
  const nowIso = new Date().toISOString();
  const view: SavedFilterView = {
    id: `view_${crypto.randomBytes(6).toString('hex')}`,
    tenantId: user.tenantId,
    name: cleanName,
    description: String(input.description || '').trim(),
    entityType: validatedQuery.entityType,
    scope: input.scope,
    ownerUserId: user.id,
    targetRole: input.scope === 'ROLE_DEFAULT' ? input.targetRole || 'HOSTEL_OFFICE' : null,
    query: validatedQuery,
    isTemplatePreset: Boolean(input.isSyntheticDemo),
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.savedFilterViews = state.savedFilterViews || [];
  state.savedFilterViews.unshift(view);

  if (view.scope !== 'PERSONAL') {
    appendAuditEvent(state, {
      tenantId: user.tenantId,
      category: 'INSTITUTIONAL_AUDIT',
      actorUserId: user.id,
      actorName: user.name,
      actorRole: user.canonicalRole,
      actingAuthority: 'INSTITUTIONAL_STAFF',
      action: 'SAVED_FILTER_VIEW_CREATED',
      targetResource: view.id,
      organizationalScope: `TENANT:${user.tenantId}`,
      outcome: 'SUCCESS',
      reason: `Created ${view.scope} saved view '${view.name}' on ${view.entityType}.`,
      beforeState: null,
      afterState: { viewId: view.id, scope: view.scope, entityType: view.entityType },
    });
  }

  return view;
}

export function updateSavedFilterView(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  viewId: string,
  input: {
    name?: string;
    description?: string;
    scope?: SavedFilterView['scope'];
    query?: FilterQueryDefinition;
    expectedVersion?: number;
  }
): SavedFilterView {
  const view = (state.savedFilterViews || []).find(
    (v) => v.id === viewId && v.tenantId === user.tenantId
  );
  if (!view) {
    throw new DomainRuleError('SAVED_VIEW_NOT_FOUND', `Saved view '${viewId}' not found.`, 404);
  }
  const isAdminStaff =
    user.canonicalRole === 'INSTITUTION_OWNER' ||
    user.canonicalRole === 'INSTITUTION_ADMIN' ||
    user.canonicalRole === 'CHIEF_WARDEN';
  const canEdit = view.ownerUserId === user.id || (view.scope !== 'PERSONAL' && isAdminStaff);
  if (!canEdit) {
    throw new DomainRuleError('SAVED_VIEW_EDIT_FORBIDDEN', 'You do not have permission to edit this saved view.', 403);
  }
  if (typeof input.expectedVersion === 'number' && view.version !== input.expectedVersion) {
    throw new DomainRuleError(
      'CONCURRENT_MODIFICATION_CONFLICT',
      `Saved view '${view.name}' was modified concurrently (expected v${input.expectedVersion}, actual v${view.version}).`,
      409
    );
  }
  if (input.name !== undefined) view.name = String(input.name).trim();
  if (input.description !== undefined) view.description = String(input.description).trim();
  if (input.scope !== undefined) {
    if (
      input.scope !== 'PERSONAL' &&
      !isAdminStaff &&
      user.canonicalRole !== 'HOSTEL_OFFICE' &&
      user.canonicalRole !== 'ALLOCATION_OFFICER'
    ) {
      throw new DomainRuleError('SHARED_VIEW_FORBIDDEN', 'Only institutional staff may share views institution-wide.', 403);
    }
    view.scope = input.scope;
  }
  if (input.query !== undefined) {
    const validated = validateFilterQueryDefinition(input.query, state, user);
    view.query = validated;
    view.entityType = validated.entityType;
  }
  view.version += 1;
  view.updatedAt = new Date().toISOString();
  return view;
}

export function deleteSavedFilterView(
  state: PlatformStateSnapshot,
  user: PlatformUser,
  viewId: string
): void {
  const list = state.savedFilterViews || [];
  const idx = list.findIndex((v) => v.id === viewId && v.tenantId === user.tenantId);
  if (idx < 0) {
    throw new DomainRuleError('SAVED_VIEW_NOT_FOUND', `Saved view '${viewId}' not found.`, 404);
  }
  const view = list[idx];
  const isAdminStaff =
    user.canonicalRole === 'INSTITUTION_OWNER' ||
    user.canonicalRole === 'INSTITUTION_ADMIN' ||
    user.canonicalRole === 'CHIEF_WARDEN';
  const canDelete = view.ownerUserId === user.id || (view.scope !== 'PERSONAL' && isAdminStaff);
  if (!canDelete) {
    throw new DomainRuleError('SAVED_VIEW_DELETE_FORBIDDEN', 'You do not have permission to delete this saved view.', 403);
  }
  list.splice(idx, 1);
}
