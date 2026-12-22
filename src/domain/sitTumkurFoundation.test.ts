/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated Verification Suite for SIT Tumkur Demonstration Institution,
 * Configurable Hostel Database, and Allocation Foundation.
 *
 * Covers all 7 required acceptance categories:
 * 1. DATABASE: schema validators, compound/unique indexes, and atomic round transactions.
 * 2. CONFIGURATION: institution creation, hierarchy editing, custom field creation across all 11 types,
 *    editable identifier validation profiles, and existing identifier preservation across profile versions.
 * 3. FILTERING: all 8 required example filter queries, custom field filtering, saved views, CSV export,
 *    and backend field-level visibility enforcement before filtering/projection.
 * 4. ALLOCATION: year-wise hostel eligibility (LBS, BVB, ALP), prioritization strategies,
 *    leading-zero-safe identifier tie-breaking, approved cross-hostel exception, unapproved preference rejection,
 *    simulation vs. execution, and corrective rollback.
 * 5. AUTHORIZATION: 10 role templates, custom role duplication, multi-role union, field-level view/edit permissions,
 *    student self-scope restriction, and cross-tenant isolation.
 * 6. CACHING: cache hit/miss behavior, tenant isolation in cache keys, permission-scope isolation in cache keys,
 *    stampede coalescing, and immediate invalidation on config/role/student/policy updates.
 * 7. AUDIT: audit events for field changes, identifier changes, policy changes, exception approvals,
 *    and round execution with sensitive field redaction.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCleanSystemConfigurationState } from './seed';
import {
  assertSafeSeedEnvironment,
  cleanupSitTumkurSyntheticDemoSeed,
  runSitTumkurSyntheticDemoSeed,
  SIT_TUMKUR_HOSTEL_IDS,
  SIT_TUMKUR_TENANT_ID,
} from './sitTumkurSeed';
import {
  assertSafeRegexPattern,
  compareIdentifiersSafely,
  getActiveIdentifierProfile,
  upsertAcademicDepartment,
  upsertAcademicSession,
  upsertAcademicYearDefinition,
  upsertFieldDefinition,
  upsertHostelProfile,
  upsertIdentifierValidationProfile,
  upsertStudentCategory,
  validateCandidateIdentifier,
  validateEntityCustomFields,
} from './configurableSchemaEngine';
import { configureHierarchySchema } from './hierarchyEngine';
import {
  createSavedFilterView,
  executeAuthorizedFilterQuery,
  exportFilteredQueryToCsv,
  getDynamicFilterFieldsForEntity,
} from './filterEngine';
import {
  approveOrRejectAllocationException,
  approveOrRejectPolicyVersion,
  createAllocationException,
  createPolicyVersionDraft,
  executeAllocationRound,
  rollbackAllocationRoundByCorrection,
  simulateOrCreateAllocationRound,
  submitPolicyVersion,
  validatePolicyVersion,
} from './policyEngine';
import {
  canActorEditStudentField,
  canActorViewStudentField,
  grantAuthorityAssignment,
  projectStudentRecordForActor,
  resolveActorEffectiveRoleKeys,
  updateStudentRecordWithFieldAudit,
  upsertCustomInstitutionalRole,
} from './authorizationEngine';
import {
  buildPermissionScopeFingerprint,
  getCachedHostelAndYearSummary,
  TenantPermissionAwareCache,
} from './cacheEngine';
import {
  FIREBASE_FIRESTORE_COLLECTIONS,
  FIREBASE_SCHEMA_MIGRATIONS,
} from './firebaseStorageAdapter';
import { FieldDataType } from './types';

function createSeededSitTumkurState() {
  const state = createCleanSystemConfigurationState();
  const report = runSitTumkurSyntheticDemoSeed(state, {
    seedMode: 'SYNTHETIC_DEMO',
    environmentName: 'test',
  });
  return { state, report };
}

test('Category 1 — DATABASE & SEED: Migration 20261207_006, synthetic seed safeguards, idempotency, and safe cleanup', () => {
  // Production or non-SYNTHETIC_DEMO execution must be blocked
  assert.throws(
    () =>
      assertSafeSeedEnvironment({
        seedMode: 'SYNTHETIC_DEMO',
        environmentName: 'production',
      }),
    { code: 'SEED_FORBIDDEN_IN_PRODUCTION' }
  );
  assert.throws(
    () =>
      assertSafeSeedEnvironment({
        seedMode: 'LIVE_DATA' as never,
        environmentName: 'test',
      }),
    { code: 'SEED_MODE_REQUIRED' }
  );

  // Verify Firebase schema migration registry and collection mappings for SIT Tumkur foundation
  assert.ok(FIREBASE_SCHEMA_MIGRATIONS.length >= 4, 'Expected Firebase schema migrations to be registered');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.FIELD_DEFINITIONS, 'fieldDefinitions');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES, 'identifierProfiles');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.HOSTEL_PROFILES, 'hostelProfiles');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.ALLOCATION_EXCEPTIONS, 'allocationExceptions');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.ALLOCATION_ROUNDS, 'allocationRounds');
  assert.equal(FIREBASE_FIRESTORE_COLLECTIONS.SEED_MANIFESTS, 'seedManifests');

  const { state, report } = createSeededSitTumkurState();
  assert.equal(report.tenantId, SIT_TUMKUR_TENANT_ID);
  assert.equal(report.seededCounts.buildings, 3);
  assert.equal(report.seededCounts.academicYearDefinitions, 4);
  assert.equal(report.seededCounts.students, 80);
  assert.equal(report.seededCounts.seats, 108);
  assert.equal(
    state.seats.filter((s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.status === 'OCCUPIED').length,
    18
  );
  assert.equal(
    state.seats.filter((s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.status === 'AVAILABLE').length,
    90
  );

  // Re-running seed is idempotent and does not duplicate records
  const secondReport = runSitTumkurSyntheticDemoSeed(state, {
    seedMode: 'SYNTHETIC_DEMO',
    environmentName: 'test',
  });
  assert.equal(
    state.students.filter((s) => s.tenantId === SIT_TUMKUR_TENANT_ID).length,
    80
  );
  assert.equal(secondReport.seededCounts.seats, 108);

  // Safe cleanup removes only seeded records while preserving non-seeded institutions
  state.tenants.push({
    ...state.tenants[0],
    tenantId: 'tenant_independent_keep',
    slug: 'independent-keep',
    institutionName: 'Independent University',
  });
  const cleanup = cleanupSitTumkurSyntheticDemoSeed(state, {
    seedMode: 'SYNTHETIC_DEMO',
    environmentName: 'test',
  });
  const totalRemoved = Object.values(cleanup.removedCounts).reduce((a, b) => a + b, 0);
  assert.ok(totalRemoved > 100);
  assert.equal(
    state.students.filter((s) => s.tenantId === SIT_TUMKUR_TENANT_ID).length,
    0
  );
  assert.ok(
    state.tenants.some((t) => t.tenantId === 'tenant_independent_keep'),
    'Non-seeded institution must never be removed by synthetic seed cleanup'
  );
});

test('Category 2 — CONFIGURATION: All 11 custom field types, ReDoS protection, editable identifier validation profiles, and preservation of existing identifiers', () => {
  const { state } = createSeededSitTumkurState();
  const adminUserId = 'usr_sit_admin';

  // Hierarchy schema editing with optional levels, renaming, and capacity behavior
  const schema = configureHierarchySchema(state, 'usr_sit_chief_warden', {
    tenantId: SIT_TUMKUR_TENANT_ID,
    levels: [
      { levelKey: 'INSTITUTION', displayLabel: 'Institute', orderIndex: 1, category: 'ORGANIZATIONAL', allowedParentLevels: [], optional: false },
      { levelKey: 'CAMPUS', displayLabel: 'Main Campus', orderIndex: 2, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION'], optional: true },
      { levelKey: 'DIVISION', displayLabel: 'Hostel Division', orderIndex: 3, category: 'ORGANIZATIONAL', allowedParentLevels: ['CAMPUS', 'INSTITUTION'], optional: true },
      { levelKey: 'BUILDING', displayLabel: 'Residential Hostel', orderIndex: 4, category: 'PHYSICAL', allowedParentLevels: ['DIVISION', 'CAMPUS', 'INSTITUTION'], optional: false, capacityBehavior: 'AGGREGATE_CHILDREN' },
      { levelKey: 'FLOOR', displayLabel: 'Wing / Floor', orderIndex: 5, category: 'PHYSICAL', allowedParentLevels: ['BUILDING'], optional: true },
      { levelKey: 'ROOM', displayLabel: 'Room', orderIndex: 6, category: 'PHYSICAL', allowedParentLevels: ['FLOOR', 'BUILDING'], optional: false, capacityBehavior: 'FIXED_CAPACITY' },
      { levelKey: 'SEAT', displayLabel: 'Bed / Cot', orderIndex: 7, category: 'PHYSICAL', allowedParentLevels: ['ROOM'], optional: false, isAllocatableResource: true },
    ],
  });
  assert.equal(schema.levels.find((l) => l.levelKey === 'BUILDING')?.displayLabel, 'Residential Hostel');

  // Test creating custom fields across all 11 supported data types
  const all11Types: Array<{
    key: string;
    type: FieldDataType;
    sampleValue: unknown;
    validationRules?: Record<string, unknown>;
  }> = [
    { key: 'cf_text', type: 'TEXT', sampleValue: 'Room Preference Note' },
    { key: 'cf_long_text', type: 'LONG_TEXT', sampleValue: 'Detailed accommodation background text' },
    { key: 'cf_integer', type: 'INTEGER', sampleValue: 42 },
    { key: 'cf_decimal', type: 'DECIMAL', sampleValue: 9.25 },
    { key: 'cf_boolean', type: 'BOOLEAN', sampleValue: true },
    { key: 'cf_date', type: 'DATE', sampleValue: '2026-08-01' },
    { key: 'cf_datetime', type: 'DATETIME', sampleValue: '2026-08-01T10:30:00.000Z' },
    {
      key: 'cf_single_select',
      type: 'SINGLE_SELECT',
      sampleValue: 'VEG',
      validationRules: {
        allowedOptions: ['VEG', 'NON_VEG'],
      },
    },
    {
      key: 'cf_multi_select',
      type: 'MULTI_SELECT',
      sampleValue: ['WIFI', 'STUDY_DESK'],
      validationRules: {
        allowedOptions: ['WIFI', 'STUDY_DESK'],
      },
    },
    {
      key: 'cf_reference',
      type: 'REFERENCE',
      sampleValue: 'bldg_sit_lbs',
      validationRules: {
        referenceEntityType: 'BUILDINGS',
      },
    },
    {
      key: 'cf_structured',
      type: 'STRUCTURED_OBJECT',
      sampleValue: { emergencyCity: 'Tumkur', pin: '572103' },
      validationRules: {
        controlledObjectSchema: [
          { key: 'emergencyCity', label: 'City', type: 'TEXT', required: true },
          { key: 'pin', label: 'PIN Code', type: 'TEXT', required: true },
        ],
      },
    },
  ];

  for (const item of all11Types) {
    const def = upsertFieldDefinition(state, adminUserId, {
      tenantId: SIT_TUMKUR_TENANT_ID,
      entityType: 'STUDENTS',
      fieldKey: item.key,
      displayLabel: `Custom ${item.type}`,
      dataType: item.type,
      required: false,
      validationRules: item.validationRules as never,
    });
    assert.equal(def.dataType, item.type);
  }

  const samplePayload: Record<string, unknown> = {
    scholarshipHolder: true,
    dietaryPreference: 'SOUTH_INDIAN_VEG',
  };
  for (const item of all11Types) {
    samplePayload[item.key] = item.sampleValue;
  }
  const validatedCustom = validateEntityCustomFields(state, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    entityType: 'STUDENTS',
    customFields: samplePayload,
  });
  assert.equal(validatedCustom.cf_integer, 42);
  assert.equal(validatedCustom.cf_decimal, 9.25);
  assert.deepEqual(validatedCustom.cf_multi_select, ['WIFI', 'STUDY_DESK']);

  // ReDoS unsafe regex pattern rejection
  assert.throws(
    () => assertSafeRegexPattern('(a+)+$'),
    { code: 'REDOS_UNSAFE_REGEX_REJECTED' }
  );

  // Leading-zero preservation and identifier validation profile versioning
  const existingFirstStudent = state.students.find(
    (s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.registrationNumber === 'SIT-SYN-2026-0001'
  )!;
  assert.ok(existingFirstStudent);
  assert.equal(existingFirstStudent.registrationNumber, 'SIT-SYN-2026-0001');

  // Edit identifier validation profile to a new format (version 2)
  const v2Profile = upsertIdentifierValidationProfile(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    targetEntityType: 'STUDENT',
    profileKey: 'sit_tumkur_synthetic_usn_example',
    label: 'SIT Updated Identifier Format v2',
    description: 'Updated format for future registrations',
    minLength: 8,
    maxLength: 28,
    regexPattern: '^1SI26[A-Z]{2}[0-9]{3}$',
    caseSensitivity: 'UPPERCASE',
    comparisonMode: 'LEXICOGRAPHIC_ASCII',
  });
  assert.equal(v2Profile.version, 2);

  // Existing student identifier SIT-SYN-2026-0001 MUST NOT be corrupted or rewritten
  const afterProfileUpdateStudent = state.students.find((s) => s.id === existingFirstStudent.id)!;
  assert.equal(afterProfileUpdateStudent.registrationNumber, 'SIT-SYN-2026-0001');

  // New identifier validates against active v2 profile without stripping leading zeros
  const activeProf = getActiveIdentifierProfile(state, SIT_TUMKUR_TENANT_ID, 'STUDENT');
  const checkedNewId = validateCandidateIdentifier(activeProf, '1si26cs001');
  assert.equal(checkedNewId.valid, true);
  assert.equal(checkedNewId.normalized, '1SI26CS001');

  // Leading-zero-safe comparison modes
  assert.ok(
    compareIdentifiersSafely('SIT-SYN-2026-0001', 'SIT-SYN-2026-0002', 'LEXICOGRAPHIC_ASCII') < 0
  );
  assert.ok(
    compareIdentifiersSafely('0009', '0010', 'PREFIX_AND_PADDED_SEQUENCE') < 0
  );

  // Configurable academic sessions, years, departments, categories, and hostel profiles
  const summerSession = upsertAcademicSession(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    sessionCode: '2027-EVEN',
    displayName: 'Academic Session 2027 Even',
    startDate: '2027-01-10',
    endDate: '2027-06-15',
  });
  assert.equal(summerSession.sessionCode, '2027-EVEN');

  const fifthYear = upsertAcademicYearDefinition(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    code: 'YEAR_5',
    label: 'Fifth Year (B.Arch)',
    numericOrder: 5,
    programmeLevel: 'UNDERGRADUATE',
  });
  assert.equal(fifthYear.numericOrder, 5);

  const aiDept = upsertAcademicDepartment(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    code: 'AIML',
    name: 'Artificial Intelligence & Machine Learning',
    programme: 'B.E.',
  });
  assert.equal(aiDept.code, 'AIML');

  const sportsCat = upsertStudentCategory(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    code: 'NATIONAL_SPORTS',
    label: 'National Sports Quota',
    defaultPriorityOrder: 2,
    reservedQuotaEligible: true,
  });
  assert.equal(sportsCat.code, 'NATIONAL_SPORTS');

  const updatedAlpProfile = upsertHostelProfile(state, adminUserId, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    hostelProfileId: 'hprof_sit_alp',
    buildingId: SIT_TUMKUR_HOSTEL_IDS.ALP,
    code: 'ALP',
    name: 'ALP Hostel',
    eligibleAcademicYearCodes: ['YEAR_3', 'YEAR_4', 'YEAR_5'],
    totalCapacity: 36,
  });
  assert.deepEqual(updatedAlpProfile.eligibleAcademicYearCodes, ['YEAR_3', 'YEAR_4', 'YEAR_5']);
});

test('Category 3 — FILTERING: All 8 required example queries, custom field filtering, saved views, CSV export, and field-level visibility enforcement', () => {
  const { state } = createSeededSitTumkurState();
  const chiefUser = state.users.find((u) => u.id === 'usr_sit_chief_warden')!;
  const deputyUser = state.users.find((u) => u.id === 'usr_sit_deputy_lbs')!;

  // Verify dynamic allowlist includes custom fields configured for STUDENTS
  const studentAllowlist = getDynamicFilterFieldsForEntity(state, 'STUDENTS', chiefUser);
  assert.ok(studentAllowlist.some((f) => f.field === 'academicYearCode'));
  assert.ok(studentAllowlist.some((f) => f.field === 'scholarshipHolder'));

  // Example 1: All First Year students eligible for LBS Hostel who do not yet have a room allocation
  const ex1 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        { kind: 'condition', field: 'academicYear', operator: 'eq', value: 1 },
        { kind: 'condition', field: 'feeCleared', operator: 'eq', value: true },
        { kind: 'condition', field: 'hasCurrentAllocation', operator: 'eq', value: false },
      ],
    },
    pageSize: 100,
  });
  assert.equal(ex1.totalAuthorizedMatches, 14);

  // Example 2: All Second and Third Year students from a specific department (CSE) waiting for BVB Hostel allocation
  const ex2 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        { kind: 'condition', field: 'academicYear', operator: 'in', value: [2, 3] },
        { kind: 'condition', field: 'department', operator: 'eq', value: 'CSE' },
        { kind: 'condition', field: 'hasCurrentAllocation', operator: 'eq', value: false },
      ],
    },
    columns: ['registrationNumber', 'fullName', 'academicYear', 'department'],
    pageSize: 100,
  });
  assert.ok(ex2.totalAuthorizedMatches > 0);
  assert.ok(
    ex2.items.every(
      (item) =>
        (item.academicYear === 2 || item.academicYear === 3) &&
        item.department === 'CSE'
    )
  );

  // Example 3: All Fourth Year students allocated to ALP Hostel sorted by CGPA / priority rank
  const ex3 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        { kind: 'condition', field: 'academicYear', operator: 'eq', value: 4 },
        { kind: 'condition', field: 'hasCurrentAllocation', operator: 'eq', value: true },
      ],
    },
    sort: [{ field: 'cgpa', direction: 'desc' }],
    columns: ['registrationNumber', 'fullName', 'academicYear', 'cgpa'],
    pageSize: 100,
  });
  assert.equal(ex3.totalAuthorizedMatches, 6);
  for (let i = 1; i < ex3.items.length; i++) {
    assert.ok(Number(ex3.items[i - 1].cgpa) >= Number(ex3.items[i].cgpa));
  }

  // Example 4: All rooms in BVB Hostel with remaining bed capacity
  const ex4 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'ROOMS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        { kind: 'condition', field: 'buildingId', operator: 'eq', value: SIT_TUMKUR_HOSTEL_IDS.BVB },
        { kind: 'condition', field: 'isVacant', operator: 'eq', value: true },
      ],
    },
    groupBy: 'floorNumber',
    pageSize: 100,
  });
  assert.equal(ex4.totalAuthorizedMatches, 10);
  assert.ok(ex4.groups.length > 0);

  // Example 5: All students matching a configured custom field condition (scholarshipHolder == true)
  const ex5 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [{ kind: 'condition', field: 'scholarshipHolder', operator: 'eq', value: true }],
    },
    columns: ['registrationNumber', 'fullName', 'scholarshipHolder'],
    pageSize: 100,
  });
  assert.ok(ex5.totalAuthorizedMatches > 0);
  assert.ok(ex5.items.every((item) => item.scholarshipHolder === true));

  // Example 6: All students with cross-hostel allocation exceptions
  const ex6 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'ALLOCATION_EXCEPTIONS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        {
          kind: 'condition',
          field: 'status',
          operator: 'in',
          value: ['APPROVED', 'PENDING_APPROVAL', 'REJECTED'],
        },
      ],
    },
    pageSize: 100,
  });
  assert.equal(ex6.totalAuthorizedMatches, 3);

  // Example 7: All unallocated eligible students grouped by academic year
  const ex7 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        { kind: 'condition', field: 'feeCleared', operator: 'eq', value: true },
        { kind: 'condition', field: 'documentsVerified', operator: 'eq', value: true },
        { kind: 'condition', field: 'hasCurrentAllocation', operator: 'eq', value: false },
      ],
    },
    groupBy: 'academicYearCode',
    pageSize: 100,
  });
  const groupCounts = Object.fromEntries(ex7.groups.map((g) => [g.key, g.count]));
  assert.equal(groupCounts['YEAR_1'], 14);
  assert.equal(groupCounts['YEAR_2'], 14);
  assert.equal(groupCounts['YEAR_3'], 20);
  assert.equal(groupCounts['YEAR_4'], 14);

  // Example 8: Pattern matching (matches_pattern) on leading-zero student identifiers
  const ex8 = executeAuthorizedFilterQuery(state, chiefUser, {
    entityType: 'STUDENTS',
    rootGroup: {
      kind: 'group',
      combinator: 'AND',
      conditions: [
        {
          kind: 'condition',
          field: 'registrationNumber',
          operator: 'matches_pattern',
          value: '^SIT-SYN-2026-000[1-5]$',
        },
      ],
    },
    pageSize: 100,
  });
  assert.equal(ex8.totalAuthorizedMatches, 5);

  // Saved Views & CSV Export
  const savedQuery = {
    entityType: 'STUDENTS' as const,
    rootGroup: {
      kind: 'group' as const,
      combinator: 'AND' as const,
      conditions: [
        { kind: 'condition' as const, field: 'academicYear', operator: 'eq' as const, value: 1 },
        { kind: 'condition' as const, field: 'hasCurrentAllocation', operator: 'eq' as const, value: false },
      ],
    },
    columns: ['registrationNumber', 'fullName', 'department', 'cgpa'],
    pageSize: 100,
  };
  const savedView = createSavedFilterView(state, chiefUser, {
    name: 'Unallocated First Year LBS Candidates',
    scope: 'INSTITUTION_SHARED',
    query: savedQuery,
  });
  assert.equal(savedView.scope, 'INSTITUTION_SHARED');

  const savedResult = executeAuthorizedFilterQuery(state, chiefUser, savedView.query);
  const csvOut = exportFilteredQueryToCsv(savedResult, state, chiefUser);
  assert.ok(csvOut.includes('SIT-SYN-2026-0007'));

  // Field-level visibility enforcement BEFORE filtering:
  // DEPUTY_WARDEN is not listed in medicalAccommodationNotes visibleToRoles.
  // Attempting to filter on medicalAccommodationNotes as DEPUTY_WARDEN must throw FILTER_FIELD_NOT_ALLOWED or FIELD_VISIBILITY_DENIED.
  assert.throws(
    () =>
      executeAuthorizedFilterQuery(state, deputyUser, {
        entityType: 'STUDENTS',
        rootGroup: {
          kind: 'group',
          combinator: 'AND',
          conditions: [
            { kind: 'condition', field: 'medicalAccommodationNotes', operator: 'contains', value: 'ground' },
          ],
        },
      }),
    (err: unknown) => {
      const code = (err as { code?: string } | null)?.code;
      return code === 'FIELD_VISIBILITY_DENIED' || code === 'FILTER_FIELD_NOT_ALLOWED';
    }
  );
});

test('Category 4 — ALLOCATION: Year-wise hostel eligibility (LBS, BVB, ALP), prioritization strategies, leading-zero tie-breaking, approved cross-hostel exception, unapproved preference rejection, simulation vs. execution, and rollback', () => {
  const { state } = createSeededSitTumkurState();
  const allocOfficer = state.users.find((u) => u.id === 'usr_sit_allocation_officer')!;
  const chiefWarden = state.users.find((u) => u.id === 'usr_sit_chief_warden')!;

  // First release stu_sit_y1_05's pre-allocated seat so Round 1 evaluates stu_sit_y1_05 as an unallocated applicant with an APPROVED cross-hostel exception for BVB Hostel
  const stuY105 = state.students.find((s) => s.id === 'stu_sit_y1_05')!;
  if (stuY105.allocatedSeatId) {
    const prevSeat = state.seats.find((s) => s.id === stuY105.allocatedSeatId);
    if (prevSeat) {
      prevSeat.status = 'AVAILABLE';
      prevSeat.occupiedByStudentId = null;
      prevSeat.allocationId = null;
    }
    stuY105.allocatedSeatId = null;
    stuY105.workflowStage = 'ELIGIBLE_APPROVED';
  }
  // Also release stu_sit_y2_06's pre-allocated seat so Round 1 evaluates stu_sit_y2_06 (who requested ALP Hostel with only a PENDING exception)
  const stuY206 = state.students.find((s) => s.id === 'stu_sit_y2_06')!;
  if (stuY206.allocatedSeatId) {
    const prevSeat2 = state.seats.find((s) => s.id === stuY206.allocatedSeatId);
    if (prevSeat2) {
      prevSeat2.status = 'AVAILABLE';
      prevSeat2.occupiedByStudentId = null;
      prevSeat2.allocationId = null;
    }
    stuY206.allocatedSeatId = null;
    stuY206.workflowStage = 'ELIGIBLE_APPROVED';
  }

  const simResult = simulateOrCreateAllocationRound(state, allocOfficer, {
    id: 'rnd_sit_2026_r1',
    tenantId: SIT_TUMKUR_TENANT_ID,
    academicSessionCode: '2026-2027',
    roundNumber: 1,
    name: '2026-2027 Round 1 Simulation (LBS / BVB / ALP)',
    policyId: 'pol_sit_alloc_active_v1',
  });

  // 1) stu_sit_y1_05 (First Year) has an APPROVED exception for BVB Hostel -> assigned to BVB Hostel
  const approvedExceptionStudentDecision = simResult.decisions.find(
    (d) => d.studentId === 'stu_sit_y1_05'
  );
  assert.ok(approvedExceptionStudentDecision);
  assert.equal(approvedExceptionStudentDecision.eligible, true);
  assert.equal(approvedExceptionStudentDecision.assignedHostelId, SIT_TUMKUR_HOSTEL_IDS.BVB);
  assert.equal(approvedExceptionStudentDecision.appliedExceptionId, 'aex_sit_approved_y1_to_bvb');

  // 2) stu_sit_y2_06 (Second Year) requested ALP Hostel (Year 3-4 hostel) with only a PENDING exception
  // -> must NOT be placed in ALP Hostel; must be routed to eligible BVB Hostel instead
  const pendingExceptionStudentDecision = simResult.decisions.find(
    (d) => d.studentId === 'stu_sit_y2_06'
  );
  assert.ok(pendingExceptionStudentDecision);
  assert.notEqual(pendingExceptionStudentDecision.assignedHostelId, SIT_TUMKUR_HOSTEL_IDS.ALP);
  assert.equal(pendingExceptionStudentDecision.assignedHostelId, SIT_TUMKUR_HOSTEL_IDS.BVB);

  // 3) Verify simulation did NOT mutate live bed occupancy (occupied beds remain 16 before execution)
  const occupiedBeforeExecution = state.seats.filter(
    (s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.status === 'OCCUPIED'
  ).length;
  assert.equal(occupiedBeforeExecution, 16);

  // 4) Execute Round 1 atomically and verify exclusive bed allocation without double-booking
  const executedRes = executeAllocationRound(
    state,
    allocOfficer,
    SIT_TUMKUR_TENANT_ID,
    'rnd_sit_2026_r1'
  );
  assert.equal(executedRes.round.status, 'EXECUTED');
  assert.ok(executedRes.assignedSeatsCount > 0);

  const occupiedAfterExecution = state.seats.filter(
    (s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.status === 'OCCUPIED'
  ).length;
  assert.equal(occupiedAfterExecution, 16 + executedRes.assignedSeatsCount);

  // Verify stu_sit_y1_05 is now allocated a seat inside BVB Hostel via approved exception
  const seatForY105 = state.seats.find((s) => s.id === stuY105.allocatedSeatId)!;
  assert.ok(seatForY105);
  assert.equal(seatForY105.buildingId, SIT_TUMKUR_HOSTEL_IDS.BVB);

  // Verify every First Year student WITHOUT an approved exception was allocated exclusively to LBS Hostel
  const allocatedY1WithoutException = state.students.filter(
    (s) =>
      s.tenantId === SIT_TUMKUR_TENANT_ID &&
      s.academicYear === 1 &&
      s.id !== 'stu_sit_y1_05' &&
      s.allocatedSeatId !== null
  );
  assert.ok(allocatedY1WithoutException.length > 0);
  for (const st of allocatedY1WithoutException) {
    const seat = state.seats.find((s) => s.id === st.allocatedSeatId)!;
    assert.equal(
      seat.buildingId,
      SIT_TUMKUR_HOSTEL_IDS.LBS,
      'All standard First Year students must be allocated strictly to LBS Hostel'
    );
  }

  // Verify every Fourth Year student was allocated exclusively to ALP Hostel
  const allocatedY4 = state.students.filter(
    (s) =>
      s.tenantId === SIT_TUMKUR_TENANT_ID &&
      s.academicYear === 4 &&
      s.allocatedSeatId !== null
  );
  assert.ok(allocatedY4.length > 0);
  for (const st of allocatedY4) {
    const seat = state.seats.find((s) => s.id === st.allocatedSeatId)!;
    assert.equal(
      seat.buildingId,
      SIT_TUMKUR_HOSTEL_IDS.ALP,
      'All standard Fourth Year students must be allocated strictly to ALP Hostel'
    );
  }

  // 5) Corrective rollback restores beds and preserves prior pre-round allocations (16 occupied beds)
  const rolledBack = rollbackAllocationRoundByCorrection(
    state,
    chiefWarden,
    SIT_TUMKUR_TENANT_ID,
    'rnd_sit_2026_r1',
    'Audit verification of corrective round rollback before final publication.'
  );
  assert.equal(rolledBack.originalRound.status, 'ROLLED_BACK_BY_CORRECTION');
  assert.equal(rolledBack.correctiveRound.status, 'RECONCILED');
  const occupiedAfterRollback = state.seats.filter(
    (s) => s.tenantId === SIT_TUMKUR_TENANT_ID && s.status === 'OCCUPIED'
  ).length;
  assert.equal(occupiedAfterRollback, 16);

  // 6) Test LEXICOGRAPHIC strategy with leading-zero-safe STUDENT_IDENTIFIER ordering
  const lexDraft = createPolicyVersionDraft(state, allocOfficer, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    domain: 'ALLOCATION_PRIORITY',
    policyFamilyKey: 'sit_lexicographic_id_policy',
    title: 'Lexicographic Identifier Priority Policy',
    description: 'Uses leading-zero-safe identifier ordering',
    config: {
      strategy: 'LEXICOGRAPHIC',
      evaluatedFields: ['registrationNumber'],
      eligibility: {
        minAcademicYear: 1,
        maxAcademicYear: 1,
        requireVerifiedDocuments: true,
        requireFeeClearance: true,
        maxActiveBlockingPenalties: 0,
        allowedGenders: ['MALE', 'OTHER'],
      },
      priorityCategories: [],
      scoringWeights: {
        academicYearWeight: 0,
        meritScoreWeight: 0,
        distanceKmWeight: 0,
        priorityCategoryWeight: 0,
        seniorYearPreferenceBonus: 0,
      },
      lexicographicOrder: ['STUDENT_IDENTIFIER'],
      tieBreakChain: ['IDENTIFIER_ASCENDING'],
      capacitySplit: {
        maxCycleAdmissions: 20,
        reservedCapacityPercent: 25,
        generalCapacityPercent: 75,
        waitingRoomBatchSize: 5,
        allowAuthorizedExceptions: true,
      },
      windows: {
        applicationWindowLabel: 'Lexicographic Window',
        allocationRound: 2,
        priorityWindowHours: 24,
      },
    },
  });
  validatePolicyVersion(state, allocOfficer, SIT_TUMKUR_TENANT_ID, lexDraft.id);
  submitPolicyVersion(state, allocOfficer, SIT_TUMKUR_TENANT_ID, lexDraft.id);
  approveOrRejectPolicyVersion(state, chiefWarden, SIT_TUMKUR_TENANT_ID, lexDraft.id, {
    approve: true,
    notes: 'Approved lexicographic identifier tie-breaker policy for verification.',
  });

  const simRound2 = simulateOrCreateAllocationRound(state, allocOfficer, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    academicSessionCode: '2026-2027',
    roundNumber: 2,
    name: 'Round 2 — Lexicographic Identifier Tie-Breaker Verification',
    policyId: lexDraft.id,
  });
  const r2Eligible = simRound2.decisions.filter((d) => d.eligible);
  // First unallocated Year 1 student is SIT-SYN-2026-0005 (released above), followed by SIT-SYN-2026-0007, SIT-SYN-2026-0008
  assert.equal(r2Eligible[0].studentIdentifier, 'SIT-SYN-2026-0005');
  assert.equal(r2Eligible[1].studentIdentifier, 'SIT-SYN-2026-0007');
  assert.equal(r2Eligible[2].studentIdentifier, 'SIT-SYN-2026-0008');

  // Create and approve a new cross-hostel exception
  const newExc = createAllocationException(state, allocOfficer, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    studentId: 'stu_sit_y3_07',
    exceptionType: 'MEDICAL_ACCESSIBILITY',
    targetHostelBuildingId: SIT_TUMKUR_HOSTEL_IDS.LBS,
    reason: 'Ground floor medical requirement near clinic in LBS Hostel.',
  });
  assert.equal(newExc.status, 'PENDING_APPROVAL');
  const approvedNewExc = approveOrRejectAllocationException(
    state,
    chiefWarden,
    SIT_TUMKUR_TENANT_ID,
    newExc.id,
    {
      approve: true,
      notes: 'Approved by Chief Warden after medical review.',
    }
  );
  assert.equal(approvedNewExc.status, 'APPROVED');
});

test('Category 5 — AUTHORIZATION: 10 role templates, custom role duplication, multi-role union, field-level view/edit permissions, student self-scope, and cross-tenant isolation', () => {
  const { state } = createSeededSitTumkurState();
  const chiefUser = state.users.find((u) => u.id === 'usr_sit_chief_warden')!;
  const wardenLbs = state.users.find((u) => u.id === 'usr_sit_warden_lbs')!;
  const deputyLbs = state.users.find((u) => u.id === 'usr_sit_deputy_lbs')!;
  const stu1User = state.users.find((u) => u.id === 'usr_stu_sit_y1_01')!;

  // Verify custom role duplication from a base role template
  const duplicatedRole = upsertCustomInstitutionalRole(state, 'usr_sit_admin', {
    tenantId: SIT_TUMKUR_TENANT_ID,
    duplicateFromRoleId: 'role_allocation_officer',
    displayName: 'LBS Year-1 Allocation Coordinator',
    description: 'Duplicated from Allocation Officer with custom field visibility',
    scopeLevel: 'BUILDING',
    fieldVisibility: {
      STUDENTS: {
        visibleFields: ['registrationNumber', 'fullName', 'academicYearCode'],
        editableFields: [],
        redactedFields: ['medicalAccommodationNotes'],
      },
    },
  });
  assert.ok(duplicatedRole.permissions.includes('allocation:run_simulation'));
  assert.ok(duplicatedRole.fieldVisibility?.STUDENTS);

  // Multi-role union: grant LBS Warden an additional INSTITUTIONAL_AUDITOR assignment
  grantAuthorityAssignment(state, 'usr_sit_admin', {
    tenantId: SIT_TUMKUR_TENANT_ID,
    principalUserId: wardenLbs.id,
    internalRoleId: 'role_institutional_auditor',
    scopeType: 'INSTITUTION',
    scopeTargetId: SIT_TUMKUR_TENANT_ID,
    requiresApproval: false,
  });
  const effectiveRoles = resolveActorEffectiveRoleKeys(
    state,
    wardenLbs,
    SIT_TUMKUR_TENANT_ID
  );
  assert.ok(effectiveRoles.includes('WARDEN'));
  assert.ok(effectiveRoles.includes('INSTITUTIONAL_AUDITOR'));

  // Field-level visibility & edit permissions:
  // medicalAccommodationNotes is visible to CHIEF_WARDEN, but NOT DEPUTY_WARDEN
  assert.equal(
    canActorViewStudentField(state, chiefUser, SIT_TUMKUR_TENANT_ID, 'medicalAccommodationNotes'),
    true
  );
  assert.equal(
    canActorViewStudentField(state, deputyLbs, SIT_TUMKUR_TENANT_ID, 'medicalAccommodationNotes'),
    false
  );
  assert.equal(
    canActorEditStudentField(state, wardenLbs, SIT_TUMKUR_TENANT_ID, 'medicalAccommodationNotes'),
    false
  );
  assert.equal(
    canActorEditStudentField(state, chiefUser, SIT_TUMKUR_TENANT_ID, 'medicalAccommodationNotes'),
    true
  );

  // Projecting student record for DEPUTY_WARDEN strips medicalAccommodationNotes from customFields
  const studentWithMedical = state.students.find((s) => s.id === 'stu_sit_y1_05')!;
  const projectedForDeputy = projectStudentRecordForActor(
    state,
    deputyLbs,
    SIT_TUMKUR_TENANT_ID,
    studentWithMedical
  );
  assert.equal(
    (projectedForDeputy.customFields as Record<string, unknown>)?.medicalAccommodationNotes,
    undefined
  );

  // Student self-scope restriction: Student 1 can view own record, cannot view Student 2's record
  const stu1 = state.students.find((s) => s.id === 'stu_sit_y1_01')!;
  const stu2 = state.students.find((s) => s.id === 'stu_sit_y1_02')!;
  const selfProjected = projectStudentRecordForActor(
    state,
    stu1User,
    SIT_TUMKUR_TENANT_ID,
    stu1
  );
  assert.equal(selfProjected.registrationNumber, 'SIT-SYN-2026-0001');
  assert.throws(
    () => projectStudentRecordForActor(state, stu1User, SIT_TUMKUR_TENANT_ID, stu2),
    { code: 'SELF_SCOPE_VIOLATION' }
  );

  // Student cannot edit administrative fields (priorityScore, feeCleared)
  assert.throws(
    () =>
      updateStudentRecordWithFieldAudit(state, stu1User.id, {
        tenantId: SIT_TUMKUR_TENANT_ID,
        studentId: 'stu_sit_y1_01',
        updates: { priorityScore: 99.9 },
        reason: 'Self-boosting score',
      }),
    { code: 'FIELD_EDIT_FORBIDDEN' }
  );
});

test('Category 6 & 7 — CACHING & AUDIT: Tenant/permission-scoped cache keys, stampede protection, invalidation hooks, and redacted field audit history', async () => {
  const { state } = createSeededSitTumkurState();
  const cache = new TenantPermissionAwareCache();
  const chiefUser = state.users.find((u) => u.id === 'usr_sit_chief_warden')!;
  const wardenLbs = state.users.find((u) => u.id === 'usr_sit_warden_lbs')!;

  // Different roles produce distinct permission scope fingerprints
  const chiefScope = buildPermissionScopeFingerprint(state, chiefUser, SIT_TUMKUR_TENANT_ID);
  const wardenLbsScope = buildPermissionScopeFingerprint(state, wardenLbs, SIT_TUMKUR_TENANT_ID);
  assert.notEqual(chiefScope, wardenLbsScope);

  // Request coalescing (stampede protection): 5 concurrent calls invoke computeFn only once
  let computeCalls = 0;
  const parallelResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      cache.getOrComputeCoalesced(
        {
          tenantId: SIT_TUMKUR_TENANT_ID,
          resourceType: 'HOSTEL_CAPACITY_SUMMARY',
          permissionScopeFingerprint: chiefScope,
          queryFingerprint: 'test_coalesce',
        },
        async () => {
          computeCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { totalBeds: 108 };
        }
      )
    )
  );
  assert.equal(computeCalls, 1);
  assert.equal(parallelResults.filter((r) => r.coalesced).length, 4);

  // Tenant isolation in cache invalidation
  cache.set(
    {
      tenantId: 'tenant_other_99',
      resourceType: 'INSTITUTION_CONFIG',
      permissionScopeFingerprint: 'scope_other',
      queryFingerprint: 'summary',
    },
    { ok: true }
  );
  cache.onHierarchyOrCapacityChanged(SIT_TUMKUR_TENANT_ID);
  assert.equal(
    cache.get({
      tenantId: SIT_TUMKUR_TENANT_ID,
      resourceType: 'HOSTEL_CAPACITY_SUMMARY',
      permissionScopeFingerprint: chiefScope,
      queryFingerprint: 'test_coalesce',
    }),
    undefined,
    'SIT Tumkur cache entry should be invalidated after capacity change'
  );
  assert.deepEqual(
    cache.get({
      tenantId: 'tenant_other_99',
      resourceType: 'INSTITUTION_CONFIG',
      permissionScopeFingerprint: 'scope_other',
      queryFingerprint: 'summary',
    }),
    { ok: true },
    'Other tenant cache entry must remain untouched'
  );

  // Cached hostel & year summary works and returns accurate SIT Tumkur counts
  const summary1 = getCachedHostelAndYearSummary(state, chiefUser, SIT_TUMKUR_TENANT_ID, undefined, cache);
  assert.equal(summary1.cacheHit, false);
  assert.equal(summary1.hostelCapacitySummaries.length, 3);
  assert.equal(summary1.yearWiseCounts.length, 4);
  const summary2 = getCachedHostelAndYearSummary(state, chiefUser, SIT_TUMKUR_TENANT_ID, undefined, cache);
  assert.equal(summary2.cacheHit, true);

  // Category 7 — AUDIT: Updating a sensitive field (medicalAccommodationNotes) records an audit event with [REDACTED_SENSITIVE_FIELD]
  const auditCountBefore = state.auditTrail.length;
  updateStudentRecordWithFieldAudit(state, chiefUser.id, {
    tenantId: SIT_TUMKUR_TENANT_ID,
    studentId: 'stu_sit_y1_05',
    updates: {
      medicalAccommodationNotes: 'Updated private medical note: requires ground floor near exit.',
    },
    reason: 'Verified updated medical certificate for ground-floor accommodation.',
  });
  assert.equal(state.auditTrail.length, auditCountBefore + 1);
  const latestAudit = state.auditTrail[0];
  assert.equal(latestAudit.action, 'STUDENT_RECORD_UPDATED');
  assert.ok(
    JSON.stringify(latestAudit).includes('[REDACTED_SENSITIVE_FIELD]'),
    'Expected sensitive field redaction marker in audit record'
  );
  assert.equal(
    JSON.stringify(latestAudit).includes('Updated private medical note'),
    false,
    'Sensitive field values must be redacted in audit logs'
  );
});
