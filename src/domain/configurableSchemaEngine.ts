/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Metadata-Driven Institutional Field Definition Engine, ReDoS-Safe Configurable Identifier
 * Validation Profile Manager, and Year-Wise Academic & Hostel Profile Configuration Engine.
 *
 * Core Invariants:
 * - Zero hardcoded institution schemas, student identifier formats, or academic-year constants.
 * - ReDoS-safe regular expression validation with strict complexity and input length bounds.
 * - Versioned identifier validation profiles that NEVER silently rewrite existing identifiers.
 * - Deterministic identifier comparison that NEVER coerces identifiers to numbers or drops leading zeros.
 * - Strict tenant isolation, role/permission checks, optimistic concurrency control (CAS), and audit logging.
 */

import crypto from 'crypto';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { authorizeMultiRoleOperation, computeEffectivePermissionsForUser } from './authorizationEngine';
import {
  AcademicDepartmentRecord,
  AcademicSessionRecord,
  AcademicYearDefinitionRecord,
  CanonicalRoleKey,
  CustomFieldEntityType,
  FieldDataType,
  FieldDefinitionRecord,
  FieldSensitiveClassification,
  FieldValidationRuleSpec,
  HostelProfileRecord,
  IdentifierComparisonMode,
  IdentifierValidationProfileRecord,
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  StudentCategoryRecord,
} from './types';

const MAX_REGEX_PATTERN_LENGTH = 120;
const MAX_IDENTIFIER_INPUT_LENGTH = 64;

/**
 * Guards against Regular Expression Denial of Service (ReDoS) and unsafe executable patterns.
 * Rejects nested quantifiers (e.g., `(a+)+`, `([a-z]*)*`, `(a|aa)+`), backreferences (`\1`),
 * lookbehinds, and overly long patterns.
 */
export function assertSafeRegexPattern(pattern: string, contextLabel = 'regexPattern'): RegExp {
  const clean = String(pattern || '').trim();
  if (!clean) {
    throw new DomainRuleError('INVALID_REGEX_PATTERN', `${contextLabel} cannot be empty.`, 400);
  }
  if (clean.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new DomainRuleError(
      'REGEX_COMPLEXITY_REJECTED',
      `${contextLabel} exceeds maximum safe length of ${MAX_REGEX_PATTERN_LENGTH} characters.`,
      400
    );
  }

  // Block nested quantifiers: a group containing a quantifier followed by an outer quantifier
  const nestedQuantifierHeuristic = /\([^()]*[+*?{][^()]*\)\s*[+*?{]/;
  // Block overlapping alternation inside quantified group such as (a|a)+ or (\w|\d)+
  const quantifiedAlternationHeuristic = /\([^()]*\|[^()]*\)\s*[+*]/;
  // Block backreferences and lookaround assertions that can cause super-linear backtracking
  const unsafeConstructsHeuristic = /\\[1-9]|\(\?<=|\(\?<!|\(\?=|\(\?!/;

  if (
    nestedQuantifierHeuristic.test(clean) ||
    quantifiedAlternationHeuristic.test(clean) ||
    unsafeConstructsHeuristic.test(clean)
  ) {
    throw new DomainRuleError(
      'REDOS_UNSAFE_REGEX_REJECTED',
      `${contextLabel} contains potentially catastrophic backtracking constructs (nested quantifiers, quantified alternations, or lookarounds). Use bounded character classes such as ^[A-Z0-9-]{4,20}$.`,
      400
    );
  }

  try {
    return new RegExp(clean);
  } catch {
    throw new DomainRuleError('INVALID_REGEX_SYNTAX', `${contextLabel} is not a valid regular expression.`, 400);
  }
}

const FORBIDDEN_CODE_TOKENS = [
  'function(',
  'eval(',
  'new Function',
  'process.env',
  'require(',
  'import(',
  '$where',
  '$function',
  '$accumulator',
  '__proto__',
  'constructor.prototype',
  '<script',
  'javascript:',
];

function assertNoExecutableExpressions(input: unknown, fieldPath = 'fieldDefinition'): void {
  if (input === null || input === undefined) return;
  if (typeof input === 'string') {
    const lower = input.toLowerCase();
    for (const token of FORBIDDEN_CODE_TOKENS) {
      if (lower.includes(token.toLowerCase())) {
        throw new DomainRuleError(
          'UNSAFE_FIELD_EXPRESSION_REJECTED',
          `Unsafe or executable expression token '${token}' is prohibited in ${fieldPath}.`,
          400
        );
      }
    }
    return;
  }
  if (Array.isArray(input)) {
    input.forEach((item, idx) => assertNoExecutableExpressions(item, `${fieldPath}[${idx}]`));
    return;
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (k.startsWith('$') || k === '__proto__' || k === 'constructor' || k === 'prototype') {
        throw new DomainRuleError(
          'UNSAFE_FIELD_EXPRESSION_REJECTED',
          `Forbidden key '${k}' in ${fieldPath}.`,
          400
        );
      }
      assertNoExecutableExpressions(v, `${fieldPath}.${k}`);
    }
  }
}

function authorizeConfigurationActor(
  state: PlatformStateSnapshot,
  actorUserId: string,
  tenantId: string,
  preferredPerm: PermissionKey
): PlatformUser {
  const actor = state.users.find((u) => u.id === actorUserId && u.tenantId === tenantId && u.active);
  if (!actor) {
    throw new DomainRuleError(
      'TENANT_ISOLATION_VIOLATION',
      'Actor does not belong to the target institution or is inactive.',
      403
    );
  }
  const effectivePerms = new Set(computeEffectivePermissionsForUser(state, actor));
  if (
    effectivePerms.has(preferredPerm) ||
    effectivePerms.has('tenant:configure_hierarchy') ||
    effectivePerms.has('tenant:manage_roles') ||
    actor.canonicalRole === 'INSTITUTION_OWNER' ||
    actor.canonicalRole === 'INSTITUTION_ADMIN' ||
    actor.canonicalRole === 'CHIEF_WARDEN'
  ) {
    return actor;
  }
  return authorizeMultiRoleOperation(state, actorUserId, preferredPerm, {
    targetTenantId: tenantId,
    requireInstitutionScope: true,
  });
}

// ============================================================================
// 1. DEFAULT CORE METADATA FIELD DEFINITIONS PER INSTITUTION
// ============================================================================

export function getOrInitTenantFieldDefinitions(
  state: PlatformStateSnapshot,
  tenantId: string
): FieldDefinitionRecord[] {
  state.fieldDefinitions = state.fieldDefinitions || [];
  const existing = state.fieldDefinitions.filter((f) => f.tenantId === tenantId);
  if (existing.length > 0) {
    return existing.sort((a, b) => a.displayOrder - b.displayOrder);
  }

  const nowIso = new Date().toISOString();
  const allStaffRoles: CanonicalRoleKey[] = [
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'WARDEN',
    'DEPUTY_WARDEN',
    'HOSTEL_OFFICE',
    'ALLOCATION_OFFICER',
    'INSTITUTIONAL_AUDITOR',
  ];
  const allRolesWithStudent: CanonicalRoleKey[] = [...allStaffRoles, 'STUDENT'];
  const recordEditors: CanonicalRoleKey[] = [
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'HOSTEL_OFFICE',
  ];

  const coreStudentFields: Array<
    Omit<
      FieldDefinitionRecord,
      'id' | 'tenantId' | 'entityType' | 'version' | 'createdAt' | 'updatedAt' | 'updatedBy'
    >
  > = [
    {
      fieldKey: 'registrationNumber',
      displayLabel: 'Primary Student Identifier',
      description: 'Institution-configured primary student identifier (e.g., USN, Registration Number, Admission Code).',
      dataType: 'TEXT',
      required: true,
      validationRules: { minLength: 3, maxLength: 32 },
      searchable: true,
      filterable: true,
      sortable: true,
      groupable: false,
      exportable: true,
      visibleToRoles: allRolesWithStudent,
      editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN'],
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'INTERNAL',
      uniquenessScope: 'TENANT',
      indexPreference: 'SPARSE_UNIQUE',
      active: true,
      displayOrder: 1,
      isSystemCore: true,
    },
    {
      fieldKey: 'fullName',
      displayLabel: 'Student Full Name',
      description: 'Legal or institutional display name of the student.',
      dataType: 'TEXT',
      required: true,
      validationRules: { minLength: 2, maxLength: 120 },
      searchable: true,
      filterable: true,
      sortable: true,
      groupable: false,
      exportable: true,
      visibleToRoles: allRolesWithStudent,
      editableByRoles: recordEditors,
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'INTERNAL',
      uniquenessScope: 'NONE',
      indexPreference: 'STANDARD_INDEX',
      active: true,
      displayOrder: 2,
      isSystemCore: true,
    },
    {
      fieldKey: 'academicYearCode',
      displayLabel: 'Academic Year Group',
      description: 'Configurable institutional academic-year classification.',
      dataType: 'SINGLE_SELECT',
      required: true,
      validationRules: {},
      searchable: true,
      filterable: true,
      sortable: true,
      groupable: true,
      exportable: true,
      visibleToRoles: allRolesWithStudent,
      editableByRoles: recordEditors,
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'PUBLIC',
      uniquenessScope: 'NONE',
      indexPreference: 'STANDARD_INDEX',
      active: true,
      displayOrder: 3,
      isSystemCore: true,
    },
    {
      fieldKey: 'department',
      displayLabel: 'Department / Branch',
      description: 'Academic department, discipline, or branch.',
      dataType: 'SINGLE_SELECT',
      required: true,
      validationRules: {},
      searchable: true,
      filterable: true,
      sortable: true,
      groupable: true,
      exportable: true,
      visibleToRoles: allRolesWithStudent,
      editableByRoles: recordEditors,
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'PUBLIC',
      uniquenessScope: 'NONE',
      indexPreference: 'STANDARD_INDEX',
      active: true,
      displayOrder: 4,
      isSystemCore: true,
    },
    {
      fieldKey: 'programme',
      displayLabel: 'Academic Programme',
      description: 'Degree or academic programme (e.g., B.E., M.Tech, MBA).',
      dataType: 'SINGLE_SELECT',
      required: false,
      validationRules: {},
      searchable: true,
      filterable: true,
      sortable: true,
      groupable: true,
      exportable: true,
      visibleToRoles: allRolesWithStudent,
      editableByRoles: recordEditors,
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'PUBLIC',
      uniquenessScope: 'NONE',
      indexPreference: 'NONE',
      active: true,
      displayOrder: 5,
      isSystemCore: true,
    },
    {
      fieldKey: 'assignedPriorityRank',
      displayLabel: 'Priority Number',
      description: 'Institution-assigned priority rank or numeric order.',
      dataType: 'INTEGER',
      required: false,
      validationRules: { minValue: 1, maxValue: 100000 },
      searchable: false,
      filterable: true,
      sortable: true,
      groupable: false,
      exportable: true,
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'INSTITUTIONAL_AUDITOR',
        'STUDENT',
      ],
      editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'ALLOCATION_OFFICER'],
      editableByPermissions: ['allocation:configure_cycle'],
      sensitiveClassification: 'INTERNAL',
      uniquenessScope: 'NONE',
      indexPreference: 'STANDARD_INDEX',
      active: true,
      displayOrder: 6,
      isSystemCore: true,
    },
    {
      fieldKey: 'cgpa',
      displayLabel: 'Academic Score / CGPA',
      description: 'Normalized academic merit score or CGPA.',
      dataType: 'DECIMAL',
      required: false,
      validationRules: { minValue: 0, maxValue: 10 },
      searchable: false,
      filterable: true,
      sortable: true,
      groupable: false,
      exportable: true,
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'STUDENT',
      ],
      editableByRoles: recordEditors,
      editableByPermissions: ['student:manage_records'],
      sensitiveClassification: 'CONFIDENTIAL',
      uniquenessScope: 'NONE',
      indexPreference: 'NONE',
      active: true,
      displayOrder: 7,
      isSystemCore: true,
    },
    {
      fieldKey: 'documentsVerified',
      displayLabel: 'Documents Verified',
      description: 'Verification status of required admission and residence documents.',
      dataType: 'BOOLEAN',
      required: true,
      defaultValue: false,
      validationRules: {},
      searchable: false,
      filterable: true,
      sortable: true,
      groupable: true,
      exportable: true,
      visibleToRoles: [
        'INSTITUTION_OWNER',
        'INSTITUTION_ADMIN',
        'CHIEF_WARDEN',
        'HOSTEL_OFFICE',
        'ALLOCATION_OFFICER',
        'STUDENT',
      ],
      editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE'],
      editableByPermissions: ['application:verify_documents'],
      sensitiveClassification: 'CONFIDENTIAL',
      uniquenessScope: 'NONE',
      indexPreference: 'NONE',
      active: true,
      displayOrder: 8,
      isSystemCore: true,
    },
    {
      fieldKey: 'internalStaffNotes',
      displayLabel: 'Internal Staff Verification Notes',
      description: 'Confidential administrative notes restricted to authorized staff (never visible to students).',
      dataType: 'LONG_TEXT',
      required: false,
      validationRules: { maxLength: 2000 },
      searchable: true,
      filterable: false,
      sortable: false,
      groupable: false,
      exportable: false,
      visibleToRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE'],
      editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'HOSTEL_OFFICE'],
      editableByPermissions: ['student:view_sensitive_fields'],
      sensitiveClassification: 'INTERNAL_STAFF_NOTES',
      uniquenessScope: 'NONE',
      indexPreference: 'NONE',
      active: true,
      displayOrder: 9,
      isSystemCore: true,
    },
  ];

  const created: FieldDefinitionRecord[] = coreStudentFields.map((spec) => ({
    ...spec,
    id: `fdef_${tenantId}_STUDENTS_${spec.fieldKey}`,
    tenantId,
    entityType: 'STUDENTS',
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: 'system_init',
  }));

  state.fieldDefinitions.push(...created);
  return created;
}

// ============================================================================
// 2. UPSERT CUSTOM / CONFIGURABLE FIELD DEFINITIONS
// ============================================================================

export function upsertFieldDefinition(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    fieldId?: string;
    entityType: CustomFieldEntityType;
    fieldKey: string;
    displayLabel: string;
    description?: string;
    dataType: FieldDataType;
    required?: boolean;
    defaultValue?: unknown;
    validationRules?: FieldValidationRuleSpec;
    searchable?: boolean;
    filterable?: boolean;
    sortable?: boolean;
    groupable?: boolean;
    exportable?: boolean;
    visibleToRoles?: CanonicalRoleKey[];
    editableByRoles?: CanonicalRoleKey[];
    editableByPermissions?: PermissionKey[];
    sensitiveClassification?: FieldSensitiveClassification;
    uniquenessScope?: 'NONE' | 'TENANT' | 'TENANT_AND_SESSION';
    indexPreference?: 'NONE' | 'STANDARD_INDEX' | 'SPARSE_UNIQUE';
    active?: boolean;
    displayOrder?: number;
    expectedVersion?: number;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): FieldDefinitionRecord {
  const actor = authorizeConfigurationActor(state, actorUserId, params.tenantId, 'tenant:configure_fields');
  assertNoExecutableExpressions(params, 'fieldDefinition');

  const cleanKey = String(params.fieldKey || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '');
  if (!/^[a-zA-Z][a-zA-Z0-9_]{1,48}$/.test(cleanKey)) {
    throw new DomainRuleError(
      'INVALID_FIELD_KEY',
      'fieldKey must start with a letter and contain 2–49 alphanumeric or underscore characters.',
      400
    );
  }
  const cleanLabel = String(params.displayLabel || '').trim();
  if (cleanLabel.length < 2 || cleanLabel.length > 80) {
    throw new DomainRuleError('INVALID_FIELD_LABEL', 'displayLabel must be between 2 and 80 characters.', 400);
  }

  const allowedTypes: FieldDataType[] = [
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
  ];
  if (!allowedTypes.includes(params.dataType)) {
    throw new DomainRuleError('INVALID_FIELD_DATA_TYPE', `Unsupported field dataType '${String(params.dataType)}'.`, 400);
  }

  const rules: FieldValidationRuleSpec = params.validationRules ? { ...params.validationRules } : {};
  if (rules.safeRegexPattern) {
    assertSafeRegexPattern(rules.safeRegexPattern, `fieldDefinition(${cleanKey}).safeRegexPattern`);
  }
  if (
    (params.dataType === 'SINGLE_SELECT' || params.dataType === 'MULTI_SELECT') &&
    rules.allowedOptions &&
    (!Array.isArray(rules.allowedOptions) || rules.allowedOptions.length === 0)
  ) {
    throw new DomainRuleError('INVALID_SELECT_OPTIONS', 'Select fields must provide non-empty allowedOptions when specified.', 400);
  }
  if (params.dataType === 'STRUCTURED_OBJECT') {
    if (!Array.isArray(rules.controlledObjectSchema) || rules.controlledObjectSchema.length === 0) {
      throw new DomainRuleError(
        'CONTROLLED_OBJECT_SCHEMA_REQUIRED',
        'STRUCTURED_OBJECT fields require a non-empty controlledObjectSchema definition.',
        400
      );
    }
  }

  getOrInitTenantFieldDefinitions(state, params.tenantId);
  state.fieldDefinitions = state.fieldDefinitions || [];

  const existingById = params.fieldId
    ? state.fieldDefinitions.find((f) => f.id === params.fieldId && f.tenantId === params.tenantId)
    : undefined;
  const existingByKey = state.fieldDefinitions.find(
    (f) =>
      f.tenantId === params.tenantId &&
      f.entityType === params.entityType &&
      f.fieldKey.toLowerCase() === cleanKey.toLowerCase()
  );

  if (!existingById && existingByKey && params.fieldId) {
    throw new DomainRuleError('FIELD_DEFINITION_NOT_FOUND', 'Field definition not found in this institution.', 404);
  }
  const target = existingById || existingByKey;
  const nowIso = new Date().toISOString();

  if (target) {
    if (
      typeof params.expectedVersion === 'number' &&
      target.version !== params.expectedVersion
    ) {
      throw new DomainRuleError(
        'CONCURRENT_MODIFICATION_CONFLICT',
        `Field definition '${target.fieldKey}' was modified concurrently (expected v${params.expectedVersion}, actual v${target.version}).`,
        409
      );
    }
    if (target.isSystemCore && target.dataType !== params.dataType) {
      throw new DomainRuleError(
        'CORE_FIELD_TYPE_IMMUTABLE',
        `System core field '${target.fieldKey}' cannot change its fundamental dataType.`,
        409
      );
    }

    const beforeSnapshot = {
      displayLabel: target.displayLabel,
      required: target.required,
      active: target.active,
      sensitiveClassification: target.sensitiveClassification,
      version: target.version,
    };

    target.displayLabel = cleanLabel;
    if (params.description !== undefined) target.description = String(params.description).trim();
    if (params.required !== undefined) target.required = Boolean(params.required);
    if (params.defaultValue !== undefined) target.defaultValue = params.defaultValue;
    if (params.validationRules !== undefined) target.validationRules = rules;
    if (params.searchable !== undefined) target.searchable = Boolean(params.searchable);
    if (params.filterable !== undefined) target.filterable = Boolean(params.filterable);
    if (params.sortable !== undefined) target.sortable = Boolean(params.sortable);
    if (params.groupable !== undefined) target.groupable = Boolean(params.groupable);
    if (params.exportable !== undefined) target.exportable = Boolean(params.exportable);
    if (params.visibleToRoles !== undefined) target.visibleToRoles = [...params.visibleToRoles];
    if (params.editableByRoles !== undefined) target.editableByRoles = [...params.editableByRoles];
    if (params.editableByPermissions !== undefined) target.editableByPermissions = [...params.editableByPermissions];
    if (params.sensitiveClassification !== undefined) target.sensitiveClassification = params.sensitiveClassification;
    if (params.uniquenessScope !== undefined) target.uniquenessScope = params.uniquenessScope;
    if (params.indexPreference !== undefined) target.indexPreference = params.indexPreference;
    if (params.active !== undefined) target.active = Boolean(params.active);
    if (params.displayOrder !== undefined) target.displayOrder = Number(params.displayOrder);
    if (params.isSyntheticDemo !== undefined) target.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) target.seedRunId = params.seedRunId;
    target.version += 1;
    target.updatedAt = nowIso;
    target.updatedBy = actor.id;

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'DATA_GOVERNANCE',
      actor,
      action: 'FIELD_DEFINITION_UPDATED',
      targetResource: `${target.entityType}:${target.fieldKey}`,
      organizationalScope: params.tenantId,
      outcome: 'SUCCESS',
      reason: `Updated field definition '${target.displayLabel}' (${target.entityType}.${target.fieldKey}) to v${target.version}.`,
      beforeState: beforeSnapshot,
      afterState: {
        displayLabel: target.displayLabel,
        required: target.required,
        active: target.active,
        sensitiveClassification: target.sensitiveClassification,
        version: target.version,
      },
    });
    return target;
  }

  const defaultVisibleRoles: CanonicalRoleKey[] = [
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'WARDEN',
    'DEPUTY_WARDEN',
    'HOSTEL_OFFICE',
    'ALLOCATION_OFFICER',
  ];

  const created: FieldDefinitionRecord = {
    id: params.fieldId || `fdef_${params.tenantId}_${params.entityType}_${cleanKey}`,
    tenantId: params.tenantId,
    entityType: params.entityType,
    fieldKey: cleanKey,
    displayLabel: cleanLabel,
    description: String(params.description || '').trim(),
    dataType: params.dataType,
    required: Boolean(params.required),
    defaultValue: params.defaultValue,
    validationRules: rules,
    searchable: params.searchable ?? true,
    filterable: params.filterable ?? true,
    sortable: params.sortable ?? (params.dataType !== 'MULTI_SELECT' && params.dataType !== 'STRUCTURED_OBJECT'),
    groupable:
      params.groupable ??
      (params.dataType === 'SINGLE_SELECT' || params.dataType === 'BOOLEAN' || params.dataType === 'TEXT'),
    exportable: params.exportable ?? true,
    visibleToRoles: params.visibleToRoles || defaultVisibleRoles,
    editableByRoles: params.editableByRoles || [
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'CHIEF_WARDEN',
      'HOSTEL_OFFICE',
    ],
    editableByPermissions: params.editableByPermissions || ['student:manage_records'],
    sensitiveClassification: params.sensitiveClassification || 'INTERNAL',
    uniquenessScope: params.uniquenessScope || 'NONE',
    indexPreference: params.indexPreference || 'NONE',
    active: params.active !== false,
    displayOrder:
      params.displayOrder ??
      state.fieldDefinitions.filter((f) => f.tenantId === params.tenantId && f.entityType === params.entityType).length + 1,
    isSystemCore: false,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: actor.id,
  };

  state.fieldDefinitions.push(created);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'FIELD_DEFINITION_CREATED',
    targetResource: `${created.entityType}:${created.fieldKey}`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Created custom field '${created.displayLabel}' (${created.entityType}.${created.fieldKey}, type=${created.dataType}).`,
    afterState: {
      id: created.id,
      entityType: created.entityType,
      fieldKey: created.fieldKey,
      dataType: created.dataType,
      required: created.required,
      uniquenessScope: created.uniquenessScope,
    },
  });

  return created;
}

/**
 * Validates custom field values on an institutional record against active metadata field definitions
 * and enforces tenant-scoped uniqueness constraints.
 */
export function validateEntityCustomFields(
  state: PlatformStateSnapshot,
  params: {
    tenantId: string;
    entityType: CustomFieldEntityType;
    recordId?: string;
    academicSessionCode?: string;
    customFields: Record<string, unknown>;
    existingRecordsOfType?: Array<{ id: string; academicSessionCode?: string; customFields?: Record<string, unknown> }>;
  }
): Record<string, unknown> {
  assertNoExecutableExpressions(params.customFields, 'customFields');
  const definitions = getOrInitTenantFieldDefinitions(state, params.tenantId).filter(
    (f) => f.entityType === params.entityType && f.active && !f.isSystemCore
  );
  const defByKey = new Map(definitions.map((d) => [d.fieldKey, d]));

  const normalized: Record<string, unknown> = {};
  const input = params.customFields || {};

  // Reject undeclared custom fields when custom definitions exist
  for (const key of Object.keys(input)) {
    if (!defByKey.has(key)) {
      throw new DomainRuleError(
        'UNDECLARED_CUSTOM_FIELD',
        `Custom field '${key}' is not defined or active for ${params.entityType} in this institution.`,
        400
      );
    }
  }

  for (const def of definitions) {
    let raw = input[def.fieldKey];
    if ((raw === undefined || raw === null || raw === '') && def.defaultValue !== undefined) {
      raw = structuredClone(def.defaultValue);
    }

    if (raw === undefined || raw === null || raw === '') {
      if (def.required) {
        throw new DomainRuleError(
          'REQUIRED_CUSTOM_FIELD_MISSING',
          `Required custom field '${def.displayLabel}' (${def.fieldKey}) is missing.`,
          400
        );
      }
      continue;
    }

    const rules = def.validationRules || {};
    switch (def.dataType) {
      case 'TEXT':
      case 'LONG_TEXT': {
        if (typeof raw !== 'string') {
          throw new DomainRuleError('CUSTOM_FIELD_TYPE_MISMATCH', `Field '${def.displayLabel}' must be text.`, 400);
        }
        const str = raw.trim();
        if (rules.minLength !== undefined && str.length < rules.minLength) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' must be at least ${rules.minLength} characters.`,
            400
          );
        }
        if (rules.maxLength !== undefined && str.length > rules.maxLength) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' cannot exceed ${rules.maxLength} characters.`,
            400
          );
        }
        if (rules.safeRegexPattern) {
          const rx = assertSafeRegexPattern(rules.safeRegexPattern);
          if (!rx.test(str.slice(0, 256))) {
            throw new DomainRuleError(
              'CUSTOM_FIELD_PATTERN_MISMATCH',
              `Field '${def.displayLabel}' does not match required pattern ${rules.safeRegexPattern}.`,
              400
            );
          }
        }
        normalized[def.fieldKey] = str;
        break;
      }
      case 'INTEGER': {
        const num = Number(raw);
        if (!Number.isInteger(num)) {
          throw new DomainRuleError('CUSTOM_FIELD_TYPE_MISMATCH', `Field '${def.displayLabel}' must be an integer.`, 400);
        }
        if (rules.minValue !== undefined && num < rules.minValue) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' must be >= ${rules.minValue}.`,
            400
          );
        }
        if (rules.maxValue !== undefined && num > rules.maxValue) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' must be <= ${rules.maxValue}.`,
            400
          );
        }
        normalized[def.fieldKey] = num;
        break;
      }
      case 'DECIMAL': {
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          throw new DomainRuleError('CUSTOM_FIELD_TYPE_MISMATCH', `Field '${def.displayLabel}' must be a decimal number.`, 400);
        }
        if (rules.minValue !== undefined && num < rules.minValue) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' must be >= ${rules.minValue}.`,
            400
          );
        }
        if (rules.maxValue !== undefined && num > rules.maxValue) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_VALIDATION_FAILED',
            `Field '${def.displayLabel}' must be <= ${rules.maxValue}.`,
            400
          );
        }
        normalized[def.fieldKey] = num;
        break;
      }
      case 'BOOLEAN': {
        if (typeof raw !== 'boolean') {
          throw new DomainRuleError('CUSTOM_FIELD_TYPE_MISMATCH', `Field '${def.displayLabel}' must be a boolean.`, 400);
        }
        normalized[def.fieldKey] = raw;
        break;
      }
      case 'DATE':
      case 'DATETIME': {
        const ts = new Date(String(raw)).getTime();
        if (Number.isNaN(ts)) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_TYPE_MISMATCH',
            `Field '${def.displayLabel}' must be a valid ISO date/datetime.`,
            400
          );
        }
        normalized[def.fieldKey] = String(raw);
        break;
      }
      case 'SINGLE_SELECT': {
        const val = String(raw).trim();
        if (rules.allowedOptions && rules.allowedOptions.length > 0 && !rules.allowedOptions.includes(val)) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_OPTION_INVALID',
            `Value '${val}' is not an allowed option for '${def.displayLabel}'. Allowed: ${rules.allowedOptions.join(', ')}.`,
            400
          );
        }
        normalized[def.fieldKey] = val;
        break;
      }
      case 'MULTI_SELECT': {
        if (!Array.isArray(raw)) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_TYPE_MISMATCH',
            `Field '${def.displayLabel}' requires an array of selected options.`,
            400
          );
        }
        const vals = raw.map((v) => String(v).trim());
        if (rules.allowedOptions && rules.allowedOptions.length > 0) {
          for (const v of vals) {
            if (!rules.allowedOptions.includes(v)) {
              throw new DomainRuleError(
                'CUSTOM_FIELD_OPTION_INVALID',
                `Option '${v}' is not allowed for '${def.displayLabel}'.`,
                400
              );
            }
          }
        }
        normalized[def.fieldKey] = Array.from(new Set(vals));
        break;
      }
      case 'REFERENCE': {
        const refId = String(raw).trim();
        if (!refId) {
          throw new DomainRuleError('CUSTOM_FIELD_VALIDATION_FAILED', `Reference ID required for '${def.displayLabel}'.`, 400);
        }
        // Verify reference target exists inside the SAME tenant boundary
        if (rules.referenceEntityType === 'HOSTELS' || rules.referenceEntityType === 'BUILDINGS') {
          const exists =
            state.buildings.some((b) => b.id === refId && b.tenantId === params.tenantId) ||
            (state.hostelProfiles || []).some((h) => h.id === refId && h.tenantId === params.tenantId);
          if (!exists) {
            throw new DomainRuleError(
              'CROSS_TENANT_OR_MISSING_REFERENCE',
              `Referenced hostel/building '${refId}' does not exist in this institution.`,
              400
            );
          }
        }
        normalized[def.fieldKey] = refId;
        break;
      }
      case 'STRUCTURED_OBJECT': {
        if (typeof raw !== 'object' || Array.isArray(raw) || raw === null) {
          throw new DomainRuleError(
            'CUSTOM_FIELD_TYPE_MISMATCH',
            `Field '${def.displayLabel}' requires a structured object matching its controlled schema.`,
            400
          );
        }
        const schemaProps = rules.controlledObjectSchema || [];
        const rawObj = raw as Record<string, unknown>;
        const cleanObj: Record<string, unknown> = {};
        const allowedKeys = new Set(schemaProps.map((p) => p.key));
        for (const k of Object.keys(rawObj)) {
          if (!allowedKeys.has(k)) {
            throw new DomainRuleError(
              'UNDECLARED_STRUCTURED_PROPERTY',
              `Property '${k}' is not permitted in structured field '${def.displayLabel}'.`,
              400
            );
          }
        }
        for (const prop of schemaProps) {
          const pv = rawObj[prop.key];
          if (pv === undefined || pv === null || pv === '') {
            if (prop.required) {
              throw new DomainRuleError(
                'REQUIRED_STRUCTURED_PROPERTY_MISSING',
                `Structured field '${def.displayLabel}' requires property '${prop.label}' (${prop.key}).`,
                400
              );
            }
            continue;
          }
          cleanObj[prop.key] = pv;
        }
        normalized[def.fieldKey] = cleanObj;
        break;
      }
    }

    // Check uniquenessScope across existing tenant records
    if (def.uniquenessScope !== 'NONE' && params.existingRecordsOfType) {
      const candidateVal = JSON.stringify(normalized[def.fieldKey]);
      const duplicate = params.existingRecordsOfType.find((other) => {
        if (params.recordId && other.id === params.recordId) return false;
        if (
          def.uniquenessScope === 'TENANT_AND_SESSION' &&
          params.academicSessionCode &&
          other.academicSessionCode !== params.academicSessionCode
        ) {
          return false;
        }
        const otherVal = other.customFields?.[def.fieldKey];
        return otherVal !== undefined && JSON.stringify(otherVal) === candidateVal;
      });
      if (duplicate) {
        throw new DomainRuleError(
          'CUSTOM_FIELD_UNIQUENESS_VIOLATION',
          `Duplicate value for unique custom field '${def.displayLabel}' (${def.fieldKey}) within ${def.uniquenessScope}.`,
          409
        );
      }
    }
  }

  return normalized;
}

// ============================================================================
// 3. VERSIONED IDENTIFIER VALIDATION PROFILES (ReDoS-Safe & Non-Destructive)
// ============================================================================

export function getActiveIdentifierProfile(
  state: PlatformStateSnapshot,
  tenantId: string,
  targetEntityType: 'STUDENT' | 'STAFF' = 'STUDENT'
): IdentifierValidationProfileRecord {
  state.identifierValidationProfiles = state.identifierValidationProfiles || [];
  const activeList = state.identifierValidationProfiles
    .filter((p) => p.tenantId === tenantId && p.targetEntityType === targetEntityType && p.active)
    .sort((a, b) => b.version - a.version);

  if (activeList.length > 0) {
    return activeList[0];
  }

  const nowIso = new Date().toISOString();
  const defaultProfile: IdentifierValidationProfileRecord = {
    id: `idp_${tenantId}_${targetEntityType}_v1`,
    tenantId,
    targetEntityType,
    profileKey: targetEntityType === 'STUDENT' ? 'student_primary_id' : 'staff_employee_id',
    label: targetEntityType === 'STUDENT' ? 'Student Identifier (Configurable Example)' : 'Employee ID',
    description:
      'Configurable institution-owned identifier validation profile. Editable by authorized staff without rewriting existing identifiers.',
    isExampleOrSyntheticPattern: true,
    prefixPattern: '',
    minLength: 4,
    maxLength: 24,
    caseSensitivity: 'UPPERCASE',
    allowedCharactersClass: 'ALPHANUMERIC_HYPHEN',
    regexPattern: '^[A-Z0-9][A-Z0-9_-]{2,22}[A-Z0-9]$',
    comparisonMode: 'LEXICOGRAPHIC_ASCII',
    preserveLeadingZeros: true,
    uniquenessScope: 'TENANT',
    mandatory: true,
    allowMultipleIdentifiers: true,
    secondaryIdentifierLabels: ['Admission Number', 'University Roll Code'],
    active: true,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: 'system_init',
  };

  state.identifierValidationProfiles.push(defaultProfile);
  return defaultProfile;
}

/**
 * Updates an institution's identifier validation profile by creating a new versioned record.
 * NEVER rewrites or mutates existing student or staff identifiers.
 */
export function upsertIdentifierValidationProfile(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    targetEntityType?: 'STUDENT' | 'STAFF';
    profileKey?: string;
    label: string;
    description?: string;
    isExampleOrSyntheticPattern?: boolean;
    prefixPattern?: string;
    minLength: number;
    maxLength: number;
    caseSensitivity?: 'UPPERCASE' | 'LOWERCASE' | 'CASE_INSENSITIVE' | 'CASE_SENSITIVE';
    allowedCharactersClass?: 'ALPHANUMERIC' | 'ALPHANUMERIC_HYPHEN' | 'DIGITS_ONLY' | 'CUSTOM_SAFE_REGEX';
    regexPattern: string;
    comparisonMode?: IdentifierComparisonMode;
    uniquenessScope?: 'TENANT' | 'TENANT_AND_SESSION';
    mandatory?: boolean;
    allowMultipleIdentifiers?: boolean;
    secondaryIdentifierLabels?: string[];
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): IdentifierValidationProfileRecord {
  const actor = authorizeConfigurationActor(state, actorUserId, params.tenantId, 'tenant:configure_fields');
  const targetEntityType = params.targetEntityType || 'STUDENT';
  const profileKey = (params.profileKey || (targetEntityType === 'STUDENT' ? 'student_primary_id' : 'staff_employee_id')).trim();

  if (params.minLength < 1 || params.maxLength > MAX_IDENTIFIER_INPUT_LENGTH || params.minLength > params.maxLength) {
    throw new DomainRuleError(
      'INVALID_IDENTIFIER_LENGTH_BOUNDS',
      `Identifier minLength (${params.minLength}) and maxLength (${params.maxLength}) must satisfy 1 <= minLength <= maxLength <= ${MAX_IDENTIFIER_INPUT_LENGTH}.`,
      400
    );
  }

  assertSafeRegexPattern(params.regexPattern, 'identifierValidationProfile.regexPattern');

  state.identifierValidationProfiles = state.identifierValidationProfiles || [];
  const previousVersions = state.identifierValidationProfiles
    .filter((p) => p.tenantId === params.tenantId && p.targetEntityType === targetEntityType && p.profileKey === profileKey)
    .sort((a, b) => b.version - a.version);

  const prev = previousVersions[0] || null;
  const nextVersion = prev ? prev.version + 1 : 1;
  const nowIso = new Date().toISOString();

  // Deactivate previous active versions in the same profile family
  for (const old of previousVersions) {
    old.active = false;
  }

  const nextProfile: IdentifierValidationProfileRecord = {
    id: `idp_${params.tenantId}_${targetEntityType}_${profileKey}_v${nextVersion}`,
    tenantId: params.tenantId,
    targetEntityType,
    profileKey,
    label: params.label.trim(),
    description: (
      params.description ||
      'Synthetic / institution-configurable identifier validation profile. Does not rewrite historical identifiers.'
    ).trim(),
    isExampleOrSyntheticPattern: params.isExampleOrSyntheticPattern ?? true,
    prefixPattern: (params.prefixPattern || '').trim(),
    minLength: Number(params.minLength),
    maxLength: Number(params.maxLength),
    caseSensitivity: params.caseSensitivity || 'UPPERCASE',
    allowedCharactersClass: params.allowedCharactersClass || 'CUSTOM_SAFE_REGEX',
    regexPattern: params.regexPattern.trim(),
    comparisonMode: params.comparisonMode || 'LEXICOGRAPHIC_ASCII',
    preserveLeadingZeros: true,
    uniquenessScope: params.uniquenessScope || 'TENANT',
    mandatory: params.mandatory ?? true,
    allowMultipleIdentifiers: params.allowMultipleIdentifiers ?? true,
    secondaryIdentifierLabels: params.secondaryIdentifierLabels || ['Admission Number'],
    active: true,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: nextVersion,
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: actor.id,
  };

  state.identifierValidationProfiles.push(nextProfile);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'IDENTIFIER_VALIDATION_PROFILE_VERSIONED',
    targetResource: nextProfile.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Published identifier validation profile '${nextProfile.label}' v${nextProfile.version} (pattern=${nextProfile.regexPattern}); existing student identifiers preserved unchanged.`,
    beforeState: prev
      ? { version: prev.version, label: prev.label, regexPattern: prev.regexPattern }
      : null,
    afterState: {
      version: nextProfile.version,
      label: nextProfile.label,
      regexPattern: nextProfile.regexPattern,
      existingIdentifiersRewritten: false,
    },
  });

  return nextProfile;
}

/**
 * Validates and normalizes a candidate identifier against the institution's active profile
 * while strictly preserving leading zeros and string representation.
 */
export function validateCandidateIdentifier(
  profile: IdentifierValidationProfileRecord,
  rawIdentifier: string
): { valid: boolean; normalized: string; errors: string[] } {
  const errors: string[] = [];
  const raw = typeof rawIdentifier === 'string' ? rawIdentifier.trim() : '';

  if (!raw) {
    if (profile.mandatory) {
      errors.push(`${profile.label} is mandatory.`);
    }
    return { valid: errors.length === 0, normalized: '', errors };
  }

  if (raw.length > MAX_IDENTIFIER_INPUT_LENGTH) {
    errors.push(`${profile.label} exceeds maximum safe input limit (${MAX_IDENTIFIER_INPUT_LENGTH} chars).`);
    return { valid: false, normalized: raw, errors };
  }

  let normalized = raw;
  if (profile.caseSensitivity === 'UPPERCASE') {
    normalized = raw.toUpperCase();
  } else if (profile.caseSensitivity === 'LOWERCASE') {
    normalized = raw.toLowerCase();
  }

  if (profile.caseSensitivity === 'CASE_SENSITIVE') {
    // Keep exact case
    normalized = raw;
  }

  if (normalized.length < profile.minLength || normalized.length > profile.maxLength) {
    errors.push(
      `${profile.label} length (${normalized.length}) must be between ${profile.minLength} and ${profile.maxLength} characters.`
    );
  }

  if (profile.prefixPattern) {
    const checkTarget = profile.caseSensitivity === 'CASE_INSENSITIVE' ? normalized.toUpperCase() : normalized;
    const checkPrefix =
      profile.caseSensitivity === 'CASE_INSENSITIVE' ? profile.prefixPattern.toUpperCase() : profile.prefixPattern;
    if (!checkTarget.startsWith(checkPrefix)) {
      errors.push(`${profile.label} must start with configured prefix '${profile.prefixPattern}'.`);
    }
  }

  if (profile.allowedCharactersClass === 'DIGITS_ONLY' && !/^[0-9]+$/.test(normalized)) {
    errors.push(`${profile.label} allows digits only (leading zeros preserved as string).`);
  } else if (profile.allowedCharactersClass === 'ALPHANUMERIC' && !/^[A-Za-z0-9]+$/.test(normalized)) {
    errors.push(`${profile.label} allows alphanumeric characters only.`);
  } else if (
    profile.allowedCharactersClass === 'ALPHANUMERIC_HYPHEN' &&
    !/^[A-Za-z0-9_-]+$/.test(normalized)
  ) {
    errors.push(`${profile.label} allows alphanumeric, hyphen, and underscore characters only.`);
  }

  const rx = assertSafeRegexPattern(profile.regexPattern, profile.label);
  const testTarget =
    profile.caseSensitivity === 'CASE_INSENSITIVE' ? normalized.toUpperCase() : normalized;
  if (!rx.test(testTarget)) {
    errors.push(`${profile.label} '${raw}' does not match validation pattern ${profile.regexPattern}.`);
  }

  return {
    valid: errors.length === 0,
    normalized,
    errors,
  };
}

/**
 * Deterministic string-based identifier comparator that NEVER converts arbitrary identifiers
 * into numbers and NEVER loses leading zeros (e.g. "0012" < "0120" and "007" !== "7").
 */
export function compareIdentifiersSafely(
  idA: string,
  idB: string,
  mode: IdentifierComparisonMode = 'LEXICOGRAPHIC_ASCII'
): number {
  const strA = String(idA ?? '');
  const strB = String(idB ?? '');

  if (mode === 'CASE_INSENSITIVE_ASCII') {
    const upA = strA.toUpperCase();
    const upB = strB.toUpperCase();
    if (upA < upB) return -1;
    if (upA > upB) return 1;
    return strA < strB ? -1 : strA > strB ? 1 : 0;
  }

  if (mode === 'PREFIX_AND_PADDED_SEQUENCE') {
    // Splits into exact string segments without numeric coercion so "004" stays 3-char "004"
    const cleanA = strA.toUpperCase();
    const cleanB = strB.toUpperCase();
    if (cleanA < cleanB) return -1;
    if (cleanA > cleanB) return 1;
    return 0;
  }

  // Default: strict ASCII code-point lexicographic order (preserves leading zeros 100%)
  if (strA < strB) return -1;
  if (strA > strB) return 1;
  return 0;
}

// ============================================================================
// 4. CONFIGURABLE ACADEMIC SESSIONS, ACADEMIC YEARS, DEPARTMENTS, CATEGORIES & HOSTELS
// ============================================================================

export function upsertAcademicSession(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    sessionId?: string;
    sessionCode: string;
    displayName: string;
    startDate: string;
    endDate: string;
    isCurrent?: boolean;
    status?: AcademicSessionRecord['status'];
    expectedVersion?: number;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): AcademicSessionRecord {
  const actor = authorizeConfigurationActor(
    state,
    actorUserId,
    params.tenantId,
    'tenant:configure_academic_structure'
  );
  const cleanCode = String(params.sessionCode || '').trim().toUpperCase();
  if (cleanCode.length < 3) {
    throw new DomainRuleError('INVALID_SESSION_CODE', 'Academic sessionCode is required (e.g., 2026-2027).', 400);
  }

  state.academicSessions = state.academicSessions || [];
  const existing = state.academicSessions.find(
    (s) =>
      s.tenantId === params.tenantId &&
      (s.id === params.sessionId || s.sessionCode.toUpperCase() === cleanCode)
  );
  const nowIso = new Date().toISOString();

  if (params.isCurrent) {
    for (const other of state.academicSessions) {
      if (other.tenantId === params.tenantId) {
        other.isCurrent = false;
      }
    }
  }

  if (existing) {
    if (typeof params.expectedVersion === 'number' && existing.version !== params.expectedVersion) {
      throw new DomainRuleError('CONCURRENT_MODIFICATION_CONFLICT', 'Academic session version conflict.', 409);
    }
    existing.sessionCode = cleanCode;
    existing.displayName = params.displayName.trim();
    existing.startDate = params.startDate;
    existing.endDate = params.endDate;
    if (params.isCurrent !== undefined) existing.isCurrent = params.isCurrent;
    if (params.status !== undefined) existing.status = params.status;
    if (params.isSyntheticDemo !== undefined) existing.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) existing.seedRunId = params.seedRunId;
    existing.version += 1;
    existing.updatedAt = nowIso;
    return existing;
  }

  const created: AcademicSessionRecord = {
    id: params.sessionId || `asess_${params.tenantId}_${cleanCode.replace(/[^A-Z0-9]/g, '_')}`,
    tenantId: params.tenantId,
    sessionCode: cleanCode,
    displayName: params.displayName.trim(),
    startDate: params.startDate,
    endDate: params.endDate,
    isCurrent: Boolean(params.isCurrent),
    status: params.status || 'ACTIVE',
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.academicSessions.push(created);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'ACADEMIC_SESSION_CONFIGURED',
    targetResource: created.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Configured academic session '${created.displayName}' (${created.sessionCode}).`,
  });

  return created;
}

export function upsertAcademicYearDefinition(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    yearDefId?: string;
    code: string;
    label: string;
    numericOrder: number;
    programmeLevel?: string;
    defaultEligibleHostelCodes?: string[];
    active?: boolean;
    expectedVersion?: number;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): AcademicYearDefinitionRecord {
  const actor = authorizeConfigurationActor(
    state,
    actorUserId,
    params.tenantId,
    'tenant:configure_academic_structure'
  );
  const cleanCode = String(params.code || '').trim().toUpperCase();
  const cleanLabel = String(params.label || '').trim();
  if (!cleanCode || !cleanLabel) {
    throw new DomainRuleError('INVALID_ACADEMIC_YEAR_DEF', 'Academic year code and label are required.', 400);
  }

  state.academicYearDefinitions = state.academicYearDefinitions || [];
  const existing = state.academicYearDefinitions.find(
    (y) =>
      y.tenantId === params.tenantId &&
      (y.id === params.yearDefId || y.code.toUpperCase() === cleanCode)
  );
  const nowIso = new Date().toISOString();

  if (existing) {
    if (typeof params.expectedVersion === 'number' && existing.version !== params.expectedVersion) {
      throw new DomainRuleError('CONCURRENT_MODIFICATION_CONFLICT', 'Academic year definition version conflict.', 409);
    }
    existing.label = cleanLabel;
    existing.numericOrder = Number(params.numericOrder);
    if (params.programmeLevel !== undefined) existing.programmeLevel = params.programmeLevel;
    if (params.defaultEligibleHostelCodes !== undefined) {
      existing.defaultEligibleHostelCodes = [...params.defaultEligibleHostelCodes];
    }
    if (params.active !== undefined) existing.active = params.active;
    if (params.isSyntheticDemo !== undefined) existing.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) existing.seedRunId = params.seedRunId;
    existing.version += 1;
    existing.updatedAt = nowIso;

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'DATA_GOVERNANCE',
      actor,
      action: 'ACADEMIC_YEAR_DEFINITION_UPDATED',
      targetResource: existing.id,
      organizationalScope: params.tenantId,
      outcome: 'SUCCESS',
      reason: `Updated academic-year classification '${existing.label}' (${existing.code}).`,
    });
    return existing;
  }

  const created: AcademicYearDefinitionRecord = {
    id: params.yearDefId || `ayear_${params.tenantId}_${cleanCode}`,
    tenantId: params.tenantId,
    code: cleanCode,
    label: cleanLabel,
    numericOrder: Number(params.numericOrder),
    programmeLevel: params.programmeLevel || 'UNDERGRADUATE',
    defaultEligibleHostelCodes: params.defaultEligibleHostelCodes || [],
    active: params.active !== false,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.academicYearDefinitions.push(created);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'ACADEMIC_YEAR_DEFINITION_CREATED',
    targetResource: created.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Created configurable academic-year classification '${created.label}' (${created.code}, order=${created.numericOrder}).`,
  });

  return created;
}

export function upsertAcademicDepartment(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    departmentId?: string;
    code: string;
    name: string;
    programme: string;
    active?: boolean;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): AcademicDepartmentRecord {
  const actor = authorizeConfigurationActor(
    state,
    actorUserId,
    params.tenantId,
    'tenant:configure_academic_structure'
  );
  const cleanCode = String(params.code || '').trim().toUpperCase();
  if (!cleanCode || !params.name?.trim()) {
    throw new DomainRuleError('INVALID_DEPARTMENT', 'Department code and name are required.', 400);
  }

  state.academicDepartments = state.academicDepartments || [];
  const existing = state.academicDepartments.find(
    (d) =>
      d.tenantId === params.tenantId &&
      (d.id === params.departmentId || d.code.toUpperCase() === cleanCode)
  );
  const nowIso = new Date().toISOString();

  if (existing) {
    existing.name = params.name.trim();
    existing.programme = params.programme.trim();
    if (params.active !== undefined) existing.active = params.active;
    if (params.isSyntheticDemo !== undefined) existing.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) existing.seedRunId = params.seedRunId;
    existing.version += 1;
    existing.updatedAt = nowIso;
    return existing;
  }

  const created: AcademicDepartmentRecord = {
    id: params.departmentId || `adept_${params.tenantId}_${cleanCode}`,
    tenantId: params.tenantId,
    code: cleanCode,
    name: params.name.trim(),
    programme: params.programme.trim(),
    active: params.active !== false,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.academicDepartments.push(created);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'ACADEMIC_DEPARTMENT_CONFIGURED',
    targetResource: created.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Configured department '${created.name}' (${created.code}, ${created.programme}).`,
  });

  return created;
}

export function upsertStudentCategory(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    categoryId?: string;
    code: string;
    label: string;
    description?: string;
    defaultPriorityOrder: number;
    reservedQuotaEligible?: boolean;
    active?: boolean;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): StudentCategoryRecord {
  const actor = authorizeConfigurationActor(
    state,
    actorUserId,
    params.tenantId,
    'tenant:configure_academic_structure'
  );
  const cleanCode = String(params.code || '').trim().toUpperCase();
  if (!cleanCode || !params.label?.trim()) {
    throw new DomainRuleError('INVALID_STUDENT_CATEGORY', 'Category code and label are required.', 400);
  }

  state.studentCategories = state.studentCategories || [];
  const existing = state.studentCategories.find(
    (c) =>
      c.tenantId === params.tenantId &&
      (c.id === params.categoryId || c.code.toUpperCase() === cleanCode)
  );
  const nowIso = new Date().toISOString();

  if (existing) {
    existing.label = params.label.trim();
    if (params.description !== undefined) existing.description = params.description.trim();
    existing.defaultPriorityOrder = Number(params.defaultPriorityOrder);
    if (params.reservedQuotaEligible !== undefined) existing.reservedQuotaEligible = params.reservedQuotaEligible;
    if (params.active !== undefined) existing.active = params.active;
    if (params.isSyntheticDemo !== undefined) existing.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) existing.seedRunId = params.seedRunId;
    existing.version += 1;
    existing.updatedAt = nowIso;
    return existing;
  }

  const created: StudentCategoryRecord = {
    id: params.categoryId || `scat_${params.tenantId}_${cleanCode}`,
    tenantId: params.tenantId,
    code: cleanCode,
    label: params.label.trim(),
    description: (params.description || '').trim(),
    defaultPriorityOrder: Number(params.defaultPriorityOrder),
    reservedQuotaEligible: Boolean(params.reservedQuotaEligible),
    active: params.active !== false,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.studentCategories.push(created);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'STUDENT_CATEGORY_CONFIGURED',
    targetResource: created.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Configured student category '${created.label}' (${created.code}).`,
  });

  return created;
}

export function upsertHostelProfile(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    hostelProfileId?: string;
    buildingId: string;
    code: string;
    name: string;
    description?: string;
    eligibleAcademicYearCodes: string[];
    eligibleGenders?: ('MALE' | 'FEMALE' | 'COED')[];
    eligibleCategoryCodes?: string[];
    excludedCategoryCodes?: string[];
    totalCapacity: number;
    reservedCapacity?: number;
    yearWiseCapacityCaps?: Record<string, number>;
    categoryCapacityCaps?: Record<string, number>;
    temporaryCapacityAdjustment?: number;
    supportedRoomTypes?: string[];
    allowCrossYearByPolicyOrException?: boolean;
    customFields?: Record<string, unknown>;
    active?: boolean;
    expectedVersion?: number;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): HostelProfileRecord {
  const actor = authorizeConfigurationActor(
    state,
    actorUserId,
    params.tenantId,
    'building:manage_inventory'
  );
  const building = state.buildings.find(
    (b) => b.id === params.buildingId && b.tenantId === params.tenantId
  );
  if (!building) {
    throw new DomainRuleError(
      'BUILDING_NOT_FOUND',
      'Target physical building does not exist within this institution.',
      404
    );
  }

  const cleanCode = String(params.code || '').trim().toUpperCase();
  const cleanName = String(params.name || '').trim();
  if (!cleanCode || !cleanName) {
    throw new DomainRuleError('INVALID_HOSTEL_PROFILE', 'Hostel code and name are required.', 400);
  }

  state.hostelProfiles = state.hostelProfiles || [];
  const existing = state.hostelProfiles.find(
    (h) =>
      h.tenantId === params.tenantId &&
      (h.id === params.hostelProfileId || h.code.toUpperCase() === cleanCode || h.buildingId === params.buildingId)
  );
  const nowIso = new Date().toISOString();

  if (existing) {
    if (typeof params.expectedVersion === 'number' && existing.version !== params.expectedVersion) {
      throw new DomainRuleError('CONCURRENT_MODIFICATION_CONFLICT', 'Hostel profile version mismatch.', 409);
    }
    existing.code = cleanCode;
    existing.name = cleanName;
    if (params.description !== undefined) existing.description = params.description.trim();
    existing.eligibleAcademicYearCodes = [...params.eligibleAcademicYearCodes];
    if (params.eligibleGenders) existing.eligibleGenders = [...params.eligibleGenders];
    if (params.eligibleCategoryCodes) existing.eligibleCategoryCodes = [...params.eligibleCategoryCodes];
    if (params.excludedCategoryCodes) existing.excludedCategoryCodes = [...params.excludedCategoryCodes];
    existing.totalCapacity = Number(params.totalCapacity);
    if (params.reservedCapacity !== undefined) existing.reservedCapacity = Number(params.reservedCapacity);
    if (params.yearWiseCapacityCaps) existing.yearWiseCapacityCaps = { ...params.yearWiseCapacityCaps };
    if (params.categoryCapacityCaps) existing.categoryCapacityCaps = { ...params.categoryCapacityCaps };
    if (params.temporaryCapacityAdjustment !== undefined) {
      existing.temporaryCapacityAdjustment = Number(params.temporaryCapacityAdjustment);
    }
    if (params.supportedRoomTypes) existing.supportedRoomTypes = [...params.supportedRoomTypes];
    if (params.allowCrossYearByPolicyOrException !== undefined) {
      existing.allowCrossYearByPolicyOrException = params.allowCrossYearByPolicyOrException;
    }
    if (params.customFields) existing.customFields = { ...params.customFields };
    if (params.active !== undefined) existing.active = params.active;
    if (params.isSyntheticDemo !== undefined) existing.isSyntheticDemo = params.isSyntheticDemo;
    if (params.seedRunId !== undefined) existing.seedRunId = params.seedRunId;
    existing.version += 1;
    existing.updatedAt = nowIso;

    building.hostelProfileId = existing.id;
    building.eligibleAcademicYearCodes = [...existing.eligibleAcademicYearCodes];

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'DATA_GOVERNANCE',
      actor,
      action: 'HOSTEL_PROFILE_UPDATED',
      targetResource: existing.id,
      organizationalScope: building.id,
      outcome: 'SUCCESS',
      reason: `Updated hostel profile '${existing.name}' (${existing.code}) v${existing.version}.`,
    });

    return existing;
  }

  const created: HostelProfileRecord = {
    id: params.hostelProfileId || `hprof_${params.tenantId}_${cleanCode}`,
    tenantId: params.tenantId,
    buildingId: building.id,
    code: cleanCode,
    name: cleanName,
    description: (params.description || '').trim(),
    eligibleAcademicYearCodes: [...params.eligibleAcademicYearCodes],
    eligibleGenders: params.eligibleGenders || [building.genderPolicy],
    eligibleCategoryCodes: params.eligibleCategoryCodes || [],
    excludedCategoryCodes: params.excludedCategoryCodes || [],
    totalCapacity: Number(params.totalCapacity),
    reservedCapacity: Number(params.reservedCapacity ?? 0),
    yearWiseCapacityCaps: params.yearWiseCapacityCaps || {},
    categoryCapacityCaps: params.categoryCapacityCaps || {},
    temporaryCapacityAdjustment: Number(params.temporaryCapacityAdjustment ?? 0),
    supportedRoomTypes: params.supportedRoomTypes || ['DOUBLE', 'TRIPLE', 'SINGLE'],
    allowCrossYearByPolicyOrException: params.allowCrossYearByPolicyOrException ?? true,
    customFields: params.customFields || {},
    active: params.active !== false,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.hostelProfiles.push(created);
  building.hostelProfileId = created.id;
  building.eligibleAcademicYearCodes = [...created.eligibleAcademicYearCodes];

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'HOSTEL_PROFILE_CREATED',
    targetResource: created.id,
    organizationalScope: building.id,
    outcome: 'SUCCESS',
    reason: `Created configurable hostel profile '${created.name}' (${created.code}, capacity=${created.totalCapacity}).`,
  });

  return created;
}
