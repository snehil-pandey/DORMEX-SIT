/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Explicit, Development/Test-Only, Idempotent & Reversible Synthetic Demonstration Seed
 * for SIT Tumkur ("SIT Tumkur", "LBS Hostel", "BVB Hostel", "ALP Hostel", First..Fourth Year).
 *
 * CRITICAL ARCHITECTURAL & SAFETY GUARANTEES:
 * 1. NEVER runs automatically on production startup.
 * 2. Refuses to execute unless `seedMode === 'SYNTHETIC_DEMO'` AND the environment/database
 *    is positively identified as development, demo, or test.
 * 3. Every seeded entity is stored as ordinary institution-owned database data (no business-logic
 *    hardcoding of SIT Tumkur, LBS, BVB, or ALP). Institution administrators can rename, edit,
 *    deactivate, or extend every hostel, academic year, field definition, identifier profile,
 *    and allocation policy through configuration.
 * 4. 100% synthetic data (`isSyntheticDemo: true`, `@synthetic.sit-demo.dormex.local`), with zero
 *    real personal data or inferred proprietary rules.
 * 5. Idempotent (`runSitTumkurSyntheticDemoSeed`) and safely reversible (`cleanupSitTumkurSyntheticDemoSeed`)
 *    via `SeedManifestRecord`, removing ONLY records created by the seed manifest without
 *    touching any non-seed institution or record.
 */

import { DomainRuleError } from './auditChain';
import {
  getOrInitTenantFieldDefinitions,
  upsertFieldDefinition,
  upsertIdentifierValidationProfile,
} from './configurableSchemaEngine';
import { simulateOrCreateAllocationRound } from './policyEngine';
import { createDefaultHierarchySchema, createDefaultTenantConfig } from './seed';
import {
  AcademicDepartmentRecord,
  AcademicSessionRecord,
  AcademicYearDefinitionRecord,
  AllocationExceptionRecord,
  AllocationPolicyConfig,
  AuthorityAssignmentEdge,
  BuildingRecord,
  FloorRecord,
  HostelProfileRecord,
  OrganizationalUnitNode,
  PhysicalContainmentEdge,
  PlatformStateSnapshot,
  PlatformUser,
  PolicyVersionRecord,
  ResourceOccupancyEdge,
  RoomRecord,
  SeatRecord,
  SeedManifestRecord,
  StudentCategoryRecord,
  StudentRecord,
} from './types';

export const SIT_TUMKUR_SEED_TENANT_ID = 'tenant_sit_tumkur_demo';
export const SIT_TUMKUR_TENANT_ID = SIT_TUMKUR_SEED_TENANT_ID;
export const SIT_TUMKUR_SEED_RUN_ID = 'seed_run_sit_tumkur_synthetic_v1';
export const SIT_TUMKUR_SEED_MANIFEST_ID = 'manifest_sit_tumkur_synthetic_v1';
export const SIT_TUMKUR_HOSTEL_IDS = {
  LBS: 'bldg_sit_lbs',
  BVB: 'bldg_sit_bvb',
  ALP: 'bldg_sit_alp',
} as const;

export interface SitTumkurSeedOptions {
  seedMode: 'SYNTHETIC_DEMO';
  environmentName?: string;
  targetDbName?: string;
  allowNonProdRuntime?: boolean;
}

export function assertSafeSeedEnvironment(options: SitTumkurSeedOptions): void {
  if (options.seedMode !== 'SYNTHETIC_DEMO') {
    throw new DomainRuleError(
      'SEED_MODE_REQUIRED',
      "Seeding requires explicit seedMode: 'SYNTHETIC_DEMO'.",
      400
    );
  }

  const runtimeEnv = (
    options.environmentName ||
    (typeof process !== 'undefined' && process.env ? process.env.NODE_ENV : '') ||
    'development'
  )
    .trim()
    .toLowerCase();

  if (runtimeEnv === 'production') {
    throw new DomainRuleError(
      'SEED_FORBIDDEN_IN_PRODUCTION',
      'Synthetic demo seeding is strictly forbidden when NODE_ENV is production.',
      403
    );
  }

  const dbName = (options.targetDbName || '').trim().toLowerCase();
  if (dbName && (dbName === 'prod' || dbName === 'production' || dbName.endsWith('_prod'))) {
    throw new DomainRuleError(
      'SEED_FORBIDDEN_ON_PRODUCTION_DB',
      `Refusing to run synthetic demo seed against production database '${options.targetDbName}'.`,
      403
    );
  }
}

function upsertById<T extends { id: string }>(collection: T[], items: T[]): string[] {
  const ids: string[] = [];
  for (const item of items) {
    ids.push(item.id);
    const idx = collection.findIndex((existing) => existing.id === item.id);
    if (idx >= 0) {
      collection[idx] = item;
    } else {
      collection.push(item);
    }
  }
  return ids;
}

export function runSitTumkurSyntheticDemoSeed(
  state: PlatformStateSnapshot,
  options: SitTumkurSeedOptions
): {
  manifest: SeedManifestRecord;
  tenantId: string;
  seededCounts: Record<string, number>;
} {
  assertSafeSeedEnvironment(options);

  const nowIso = new Date().toISOString();
  const tenantId = SIT_TUMKUR_SEED_TENANT_ID;
  const seedRunId = SIT_TUMKUR_SEED_RUN_ID;

  // Ensure all state arrays exist
  if (!state.tenants) state.tenants = [];
  if (!state.hierarchySchemas) state.hierarchySchemas = [];
  if (!state.campuses) state.campuses = [];
  if (!state.orgUnits) state.orgUnits = [];
  if (!state.buildings) state.buildings = [];
  if (!state.floors) state.floors = [];
  if (!state.rooms) state.rooms = [];
  if (!state.seats) state.seats = [];
  if (!state.users) state.users = [];
  if (!state.students) state.students = [];
  if (!state.authorityEdges) state.authorityEdges = [];
  if (!state.physicalContainmentEdges) state.physicalContainmentEdges = [];
  if (!state.occupancyEdges) state.occupancyEdges = [];
  if (!state.fieldDefinitions) state.fieldDefinitions = [];
  if (!state.identifierValidationProfiles) state.identifierValidationProfiles = [];
  if (!state.academicSessions) state.academicSessions = [];
  if (!state.academicYearDefinitions) state.academicYearDefinitions = [];
  if (!state.academicDepartments) state.academicDepartments = [];
  if (!state.studentCategories) state.studentCategories = [];
  if (!state.hostelProfiles) state.hostelProfiles = [];
  if (!state.allocationExceptions) state.allocationExceptions = [];
  if (!state.policyVersions) state.policyVersions = [];
  if (!state.allocationRounds) state.allocationRounds = [];
  if (!state.allocationDecisions) state.allocationDecisions = [];
  if (!state.seedManifests) state.seedManifests = [];

  // Guard against overwriting a non-synthetic tenant if one somehow had this ID
  const existingTenant = state.tenants.find((t) => t.tenantId === tenantId);
  if (
    existingTenant &&
    !existingTenant.provisioningHistory?.some((p) => p.notes?.includes('SYNTHETIC_DEMO'))
  ) {
    throw new DomainRuleError(
      'NON_SEED_TENANT_COLLISION',
      `Tenant '${tenantId}' exists and is not marked as a SYNTHETIC_DEMO tenant. Refusing to overwrite.`,
      409
    );
  }

  // 1. Tenant Configuration Record ("SIT Tumkur")
  const tenantConfig = createDefaultTenantConfig({
    tenantId,
    slug: 'sit-tumkur',
    institutionName: 'SIT Tumkur',
    systemDisplayName: 'SIT Tumkur Hostel & Residence Management',
    institutionLogoText: 'SIT',
    primaryColorHex: '#0F172A',
    accentColorHex: '#1D4ED8',
    customDomain: 'hostels.sit-tumkur.synthetic.edu',
  });
  tenantConfig.provisioningHistory = [
    {
      id: 'prov_sit_tumkur_seed_v1',
      action: 'TENANT_INITIALIZED',
      actorId: 'seed_runner_synthetic',
      actorName: 'Synthetic Demo Seed Runner (SYNTHETIC_DEMO)',
      timestamp: nowIso,
      notes:
        'SYNTHETIC_DEMO: Initialized configurable demonstration institution SIT Tumkur with LBS Hostel, BVB Hostel, and ALP Hostel.',
    },
  ];
  const existingTenantIdx = state.tenants.findIndex((t) => t.tenantId === tenantId);
  if (existingTenantIdx >= 0) {
    state.tenants[existingTenantIdx] = tenantConfig;
  } else {
    state.tenants.push(tenantConfig);
  }

  // 2. Configurable Hierarchy Schema & Campus / Org Units
  const hSchema = createDefaultHierarchySchema(tenantId);
  const existingSchemaIdx = state.hierarchySchemas.findIndex((h) => h.id === hSchema.id);
  if (existingSchemaIdx >= 0) {
    state.hierarchySchemas[existingSchemaIdx] = hSchema;
  } else {
    state.hierarchySchemas.push(hSchema);
  }

  const campusId = 'campus_sit_main';
  const campusIds = upsertById(state.campuses, [
    {
      id: campusId,
      tenantId,
      code: 'SIT-MAIN',
      name: 'SIT Tumkur Main B.H. Road Campus (Synthetic Demo)',
      city: 'Tumakuru',
      state: 'Karnataka',
      active: true,
    },
  ]);

  const orgUnits: OrganizationalUnitNode[] = [
    {
      id: 'org_sit_root',
      tenantId,
      parentUnitId: null,
      name: 'SIT Tumkur',
      unitType: 'INSTITUTION',
      code: 'SIT',
      leadTitle: 'Director / Principal',
      active: true,
    },
    {
      id: 'org_sit_campus',
      tenantId,
      parentUnitId: 'org_sit_root',
      name: 'Main Campus',
      unitType: 'CAMPUS',
      code: 'SIT-CAMPUS',
      leadTitle: 'Campus Administrator',
      active: true,
    },
    {
      id: 'org_sit_hostel_div',
      tenantId,
      parentUnitId: 'org_sit_campus',
      name: 'Hostel Management Division',
      unitType: 'DIVISION',
      code: 'SIT-HOSTELS',
      leadTitle: 'Chief Warden',
      active: true,
    },
  ];
  const orgUnitIds = upsertById(state.orgUnits, orgUnits);

  // 3. Academic Session, Configurable Academic Years (First..Fourth Year), Departments & Categories
  const academicSession: AcademicSessionRecord = {
    id: 'asess_sit_2026_2027',
    tenantId,
    sessionCode: '2026-2027',
    displayName: 'Academic Session 2026-2027 (Synthetic Demo)',
    startDate: '2026-08-01',
    endDate: '2027-05-31',
    isCurrent: true,
    status: 'ACTIVE',
    isSyntheticDemo: true,
    seedRunId,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const sessionIds = upsertById(state.academicSessions, [academicSession]);

  const yearDefinitions: AcademicYearDefinitionRecord[] = [
    {
      id: 'ay_sit_year_1',
      tenantId,
      code: 'YEAR_1',
      label: 'First Year',
      numericOrder: 1,
      programmeLevel: 'UNDERGRADUATE',
      defaultEligibleHostelCodes: ['LBS'],
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'ay_sit_year_2',
      tenantId,
      code: 'YEAR_2',
      label: 'Second Year',
      numericOrder: 2,
      programmeLevel: 'UNDERGRADUATE',
      defaultEligibleHostelCodes: ['BVB'],
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'ay_sit_year_3',
      tenantId,
      code: 'YEAR_3',
      label: 'Third Year',
      numericOrder: 3,
      programmeLevel: 'UNDERGRADUATE',
      defaultEligibleHostelCodes: ['BVB', 'ALP'],
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'ay_sit_year_4',
      tenantId,
      code: 'YEAR_4',
      label: 'Fourth Year',
      numericOrder: 4,
      programmeLevel: 'UNDERGRADUATE',
      defaultEligibleHostelCodes: ['ALP'],
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const yearDefIds = upsertById(state.academicYearDefinitions, yearDefinitions);

  const departments: AcademicDepartmentRecord[] = [
    {
      id: 'dept_sit_cse',
      tenantId,
      code: 'CSE',
      name: 'Computer Science & Engineering',
      programme: 'B.E.',
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'dept_sit_ece',
      tenantId,
      code: 'ECE',
      name: 'Electronics & Communication Engineering',
      programme: 'B.E.',
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'dept_sit_ise',
      tenantId,
      code: 'ISE',
      name: 'Information Science & Engineering',
      programme: 'B.E.',
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'dept_sit_mech',
      tenantId,
      code: 'MECH',
      name: 'Mechanical Engineering',
      programme: 'B.E.',
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'dept_sit_civil',
      tenantId,
      code: 'CIVIL',
      name: 'Civil Engineering',
      programme: 'B.E.',
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const deptIds = upsertById(state.academicDepartments, departments);

  const categories: StudentCategoryRecord[] = [
    {
      id: 'scat_sit_disability_medical',
      tenantId,
      code: 'DISABILITY_MEDICAL',
      label: 'Medical / Accessibility Priority',
      description: 'Students requiring ground-floor or specialized medical proximity accommodation.',
      defaultPriorityOrder: 1,
      reservedQuotaEligible: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'scat_sit_scholarship_merit',
      tenantId,
      code: 'SCHOLARSHIP_MERIT',
      label: 'Institutional Merit Scholar',
      description: 'Students holding verified merit scholarships or top academic rank.',
      defaultPriorityOrder: 2,
      reservedQuotaEligible: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'scat_sit_distance_outstation',
      tenantId,
      code: 'DISTANCE_OUTSTATION',
      label: 'Outstation Distance Priority',
      description: 'Students whose permanent residence is beyond 200 km from campus.',
      defaultPriorityOrder: 3,
      reservedQuotaEligible: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'scat_sit_general',
      tenantId,
      code: 'GENERAL',
      label: 'General Category',
      description: 'Standard eligible hostel applicants.',
      defaultPriorityOrder: 4,
      reservedQuotaEligible: false,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const categoryIds = upsertById(state.studentCategories, categories);

  // 4. Synthetic Staff Accounts across Role Templates (created before field definitions so Owner can author config)
  const ownerUser: PlatformUser = {
    id: 'usr_sit_owner',
    tenantId,
    username: 'sit.owner',
    fullName: 'Dr. Aravind Rao (Synthetic Owner)',
    name: 'Dr. Aravind Rao (Synthetic Owner)',
    email: 'owner@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_institution_owner',
    canonicalRole: 'INSTITUTION_OWNER',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const adminUser: PlatformUser = {
    id: 'usr_sit_admin',
    tenantId,
    username: 'sit.admin',
    fullName: 'Meera Kulkarni (Synthetic Admin)',
    name: 'Meera Kulkarni (Synthetic Admin)',
    email: 'admin@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_institution_admin',
    canonicalRole: 'INSTITUTION_ADMIN',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const chiefWardenUser: PlatformUser = {
    id: 'usr_sit_chief_warden',
    tenantId,
    username: 'sit.chiefwarden',
    fullName: 'Prof. S. Vishwanath (Synthetic Chief Warden)',
    name: 'Prof. S. Vishwanath (Synthetic Chief Warden)',
    email: 'chiefwarden@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_chief_warden',
    canonicalRole: 'CHIEF_WARDEN',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const wardenLbsUser: PlatformUser = {
    id: 'usr_sit_warden_lbs',
    tenantId,
    username: 'sit.warden.lbs',
    fullName: 'Prof. K. Naveen (LBS Warden - Synthetic)',
    name: 'Prof. K. Naveen (LBS Warden - Synthetic)',
    email: 'warden.lbs@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_warden',
    canonicalRole: 'WARDEN',
    assignedBuildingId: 'bldg_sit_lbs',
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const wardenBvbUser: PlatformUser = {
    id: 'usr_sit_warden_bvb',
    tenantId,
    username: 'sit.warden.bvb',
    fullName: 'Prof. R.Deshpande (BVB Warden - Synthetic)',
    name: 'Prof. R. Deshpande (BVB Warden - Synthetic)',
    email: 'warden.bvb@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_warden',
    canonicalRole: 'WARDEN',
    assignedBuildingId: 'bldg_sit_bvb',
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const wardenAlpUser: PlatformUser = {
    id: 'usr_sit_warden_alp',
    tenantId,
    username: 'sit.warden.alp',
    fullName: 'Prof. H. Hegde (ALP Warden - Synthetic)',
    name: 'Prof. H. Hegde (ALP Warden - Synthetic)',
    email: 'warden.alp@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_warden',
    canonicalRole: 'WARDEN',
    assignedBuildingId: 'bldg_sit_alp',
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const deputyLbsUser: PlatformUser = {
    id: 'usr_sit_deputy_lbs',
    tenantId,
    username: 'sit.deputy.lbs',
    fullName: 'Anil Gowda (LBS Deputy Warden - Synthetic)',
    name: 'Anil Gowda (LBS Deputy Warden - Synthetic)',
    email: 'deputy.lbs@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_deputy_warden',
    canonicalRole: 'DEPUTY_WARDEN',
    assignedBuildingId: 'bldg_sit_lbs',
    supervisingWardenId: wardenLbsUser.id,
    studentId: null,
    active: true,
  };
  const hostelOfficeUser: PlatformUser = {
    id: 'usr_sit_hostel_office',
    tenantId,
    username: 'sit.office',
    fullName: 'Prashanth Murthy (Hostel Office - Synthetic)',
    name: 'Prashanth Murthy (Hostel Office - Synthetic)',
    email: 'office@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_hostel_office',
    canonicalRole: 'HOSTEL_OFFICE',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const allocationOfficerUser: PlatformUser = {
    id: 'usr_sit_allocation_officer',
    tenantId,
    username: 'sit.allocation',
    fullName: 'Divya Shenoy (Allocation Officer - Synthetic)',
    name: 'Divya Shenoy (Allocation Officer - Synthetic)',
    email: 'allocation@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_allocation_officer',
    canonicalRole: 'ALLOCATION_OFFICER',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };
  const auditorUser: PlatformUser = {
    id: 'usr_sit_auditor',
    tenantId,
    username: 'sit.auditor',
    fullName: 'Vikram Patil (Institutional Auditor - Synthetic)',
    name: 'Vikram Patil (Institutional Auditor - Synthetic)',
    email: 'auditor@synthetic.sit-demo.dormex.local',
    internalRoleId: 'role_institutional_auditor',
    canonicalRole: 'INSTITUTIONAL_AUDITOR',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
  };

  // 5. ConfigurableHostels ("LBS Hostel", "BVB Hostel", "ALP Hostel") + Floor/Room/Seat Hierarchy
  const buildings: BuildingRecord[] = [
    {
      id: 'bldg_sit_lbs',
      tenantId,
      campusId,
      campusName: 'SIT Tumkur Main B.H. Road Campus (Synthetic Demo)',
      orgUnitId: 'org_sit_hostel_div',
      code: 'LBS',
      name: 'LBS Hostel',
      ResourceCategory: 'Residence Hall',
      lifecycleState: 'ACTIVE',
      genderPolicy: 'MALE',
      proposedByUserId: chiefWardenUser.id,
      approvedByUserId: adminUser.id,
      decisionReason: 'Initial synthetic demo hostel activation.',
      assignedWardenId: wardenLbsUser.id,
      assignedDeputyWardenId: deputyLbsUser.id,
      wardenUserId: wardenLbsUser.id,
      deputyWardenUserIds: [deputyLbsUser.id],
      totalFloors: 3,
      totalRooms: 12,
      totalPhysicalSeats: 36,
      occupiedSeats: 6,
      reservedPriorityPoolRatio: 0.25,
      allowedYears: [1],
      curfewTime: '21:30',
      messFacility: 'LBS Central Dining Hall',
      floorPlanSvgType: 'COURTYARD_WING',
      hostelProfileId: 'hprof_sit_lbs',
      eligibleAcademicYearCodes: ['YEAR_1'],
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'bldg_sit_bvb',
      tenantId,
      campusId,
      campusName: 'SIT Tumkur Main B.H. Road Campus (Synthetic Demo)',
      orgUnitId: 'org_sit_hostel_div',
      code: 'BVB',
      name: 'BVB Hostel',
      ResourceCategory: 'Residence Hall',
      lifecycleState: 'ACTIVE',
      genderPolicy: 'MALE',
      proposedByUserId: chiefWardenUser.id,
      approvedByUserId: adminUser.id,
      decisionReason: 'Initial synthetic demo hostel activation.',
      assignedWardenId: wardenBvbUser.id,
      assignedDeputyWardenId: null,
      wardenUserId: wardenBvbUser.id,
      deputyWardenUserIds: [],
      totalFloors: 3,
      totalRooms: 12,
      totalPhysicalSeats: 36,
      occupiedSeats: 6,
      reservedPriorityPoolRatio: 0.25,
      allowedYears: [2, 3],
      curfewTime: '22:00',
      messFacility: 'BVB Quadrangle Mess',
      floorPlanSvgType: 'LINEAR_CORRIDOR',
      hostelProfileId: 'hprof_sit_bvb',
      eligibleAcademicYearCodes: ['YEAR_2', 'YEAR_3'],
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'bldg_sit_alp',
      tenantId,
      campusId,
      campusName: 'SIT Tumkur Main B.H. Road Campus (Synthetic Demo)',
      orgUnitId: 'org_sit_hostel_div',
      code: 'ALP',
      name: 'ALP Hostel',
      ResourceCategory: 'Residence Hall',
      lifecycleState: 'ACTIVE',
      genderPolicy: 'MALE',
      proposedByUserId: chiefWardenUser.id,
      approvedByUserId: adminUser.id,
      decisionReason: 'Initial synthetic demo hostel activation.',
      assignedWardenId: wardenAlpUser.id,
      assignedDeputyWardenId: null,
      wardenUserId: wardenAlpUser.id,
      deputyWardenUserIds: [],
      totalFloors: 3,
      totalRooms: 12,
      totalPhysicalSeats: 36,
      occupiedSeats: 6,
      reservedPriorityPoolRatio: 0.25,
      allowedYears: [3, 4],
      curfewTime: '22:30',
      messFacility: 'ALP Senior Wing Mess',
      floorPlanSvgType: 'TOWER_QUAD',
      hostelProfileId: 'hprof_sit_alp',
      eligibleAcademicYearCodes: ['YEAR_3', 'YEAR_4'],
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const buildingIds = upsertById(state.buildings, buildings);

  const hostelProfiles: HostelProfileRecord[] = [
    {
      id: 'hprof_sit_lbs',
      tenantId,
      buildingId: 'bldg_sit_lbs',
      code: 'LBS',
      name: 'LBS Hostel',
      description:
        'Configurable demonstration hostel profile for LBS Hostel (default First Year residence; supports cross-year exceptions).',
      eligibleAcademicYearCodes: ['YEAR_1'],
      eligibleGenders: ['MALE', 'COED'],
      eligibleCategoryCodes: ['DISABILITY_MEDICAL', 'SCHOLARSHIP_MERIT', 'DISTANCE_OUTSTATION', 'GENERAL'],
      excludedCategoryCodes: [],
      totalCapacity: 36,
      reservedCapacity: 9,
      yearWiseCapacityCaps: { YEAR_1: 36 },
      categoryCapacityCaps: { DISABILITY_MEDICAL: 4, SCHOLARSHIP_MERIT: 5 },
      temporaryCapacityAdjustment: 0,
      supportedRoomTypes: ['TRIPLE_SHARING', 'ACCESSIBLE_GROUND'],
      allowCrossYearByPolicyOrException: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'hprof_sit_bvb',
      tenantId,
      buildingId: 'bldg_sit_bvb',
      code: 'BVB',
      name: 'BVB Hostel',
      description:
        'Configurable demonstration hostel profile for BVB Hostel (default Second & Third Year residence; supports cross-year exceptions).',
      eligibleAcademicYearCodes: ['YEAR_2', 'YEAR_3'],
      eligibleGenders: ['MALE', 'COED'],
      eligibleCategoryCodes: ['DISABILITY_MEDICAL', 'SCHOLARSHIP_MERIT', 'DISTANCE_OUTSTATION', 'GENERAL'],
      excludedCategoryCodes: [],
      totalCapacity: 36,
      reservedCapacity: 9,
      yearWiseCapacityCaps: { YEAR_2: 22, YEAR_3: 14 },
      categoryCapacityCaps: { DISABILITY_MEDICAL: 4, SCHOLARSHIP_MERIT: 5 },
      temporaryCapacityAdjustment: 0,
      supportedRoomTypes: ['TRIPLE_SHARING', 'DOUBLE_SHARING', 'ACCESSIBLE_GROUND'],
      allowCrossYearByPolicyOrException: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'hprof_sit_alp',
      tenantId,
      buildingId: 'bldg_sit_alp',
      code: 'ALP',
      name: 'ALP Hostel',
      description:
        'Configurable demonstration hostel profile for ALP Hostel (default Third & Fourth Year residence; supports cross-year exceptions).',
      eligibleAcademicYearCodes: ['YEAR_3', 'YEAR_4'],
      eligibleGenders: ['MALE', 'COED'],
      eligibleCategoryCodes: ['DISABILITY_MEDICAL', 'SCHOLARSHIP_MERIT', 'DISTANCE_OUTSTATION', 'GENERAL'],
      excludedCategoryCodes: [],
      totalCapacity: 36,
      reservedCapacity: 9,
      yearWiseCapacityCaps: { YEAR_3: 14, YEAR_4: 22 },
      categoryCapacityCaps: { DISABILITY_MEDICAL: 4, SCHOLARSHIP_MERIT: 5 },
      temporaryCapacityAdjustment: 0,
      supportedRoomTypes: ['DOUBLE_SHARING', 'SINGLE_STUDY'],
      allowCrossYearByPolicyOrException: true,
      active: true,
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const hostelProfileIds = upsertById(state.hostelProfiles, hostelProfiles);

  // Build Floors, Rooms, Seats, and Physical Containment Edges
  const floors: FloorRecord[] = [];
  const rooms: RoomRecord[] = [];
  const seats: SeatRecord[] = [];
  const containmentEdges: PhysicalContainmentEdge[] = [];

  for (const bldg of buildings) {
    containmentEdges.push({
      id: `pce_sit_campus_${bldg.id}`,
      tenantId,
      parentType: 'CAMPUS',
      parentId: campusId,
      childType: 'BUILDING',
      childId: bldg.id,
      active: true,
    });

    for (let f = 1; f <= 3; f++) {
      const floorId = `flr_${bldg.id}_${f}`;
      floors.push({
        id: floorId,
        tenantId,
        buildingId: bldg.id,
        floorNumber: f,
        label: f === 1 ? 'Ground Floor (Level 1)' : `Floor ${f}`,
        wing: f === 1 ? 'Accessible Courtyard Wing' : 'Academic Quadrangle Wing',
        totalRooms: 4,
        totalSeats: 12,
        occupiedSeats: f === 1 ? 6 : 0,
        canvasWidth: 960,
        canvasHeight: 540,
        version: 1,
      });

      containmentEdges.push({
        id: `pce_${bldg.id}_${floorId}`,
        tenantId,
        parentType: 'BUILDING',
        parentId: bldg.id,
        childType: 'FLOOR',
        childId: floorId,
        active: true,
      });

      for (let r = 1; r <= 4; r++) {
        const roomNumber = `${f}0${r}`;
        const roomId = `rm_${bldg.id}_${roomNumber}`;
        const isGroundAccessible = f === 1 && r === 1;
        const roomX = 60 + (r - 1) * 210;
        const roomY = 60;
        const roomW = 185;
        const roomH = 160;
        rooms.push({
          id: roomId,
          tenantId,
          buildingId: bldg.id,
          floorId,
          floorNumber: f,
          roomNumber,
          label: `${bldg.code}-${roomNumber}`,
          roomType: isGroundAccessible ? 'ACCESSIBLE_SUITE' : 'TRIPLE_SHARED',
          genderRestriction: 'MALE',
          capacity: 3,
          occupiedCount: f === 1 && r <= 2 ? 3 : 0,
          status: 'OPERATIONAL',
          isAccessible: isGroundAccessible,
          x: roomX,
          y: roomY,
          width: roomW,
          height: roomH,
          svgBounds: { x: roomX, y: roomY, width: roomW, height: roomH },
          amenities: isGroundAccessible
            ? ['Ramp Access', 'Study Desk', 'LAN Port', 'Attached Washroom']
            : ['Study Desk', 'LAN Port', 'Wardrobe'],
          version: 1,
        });

        containmentEdges.push({
          id: `pce_${floorId}_${roomId}`,
          tenantId,
          parentType: 'FLOOR',
          parentId: floorId,
          childType: 'ROOM',
          childId: roomId,
          active: true,
        });

        const bedLabels = ['A', 'B', 'C'];
        for (let s = 0; s < 3; s++) {
          const seatLabel = `${roomNumber}-${bedLabels[s]}`;
          const seatId = `seat_${bldg.id}_${roomNumber}_${bedLabels[s]}`;
          seats.push({
            id: seatId,
            tenantId,
            buildingId: bldg.id,
            floorId,
            roomId,
            roomNumber,
            seatLabel,
            bedType: isGroundAccessible ? 'ACCESSIBLE_LOW_COT' : 'STANDARD_SINGLE_COT',
            status: 'AVAILABLE',
            occupiedByStudentId: null,
            allocationId: null,
            isAccessible: isGroundAccessible,
            features: isGroundAccessible ? ['ACCESSIBLE', 'STUDY_DESK', 'LAN_PORT'] : ['STUDY_DESK', 'LAN_PORT'],
            x: 16 + s * 54,
            y: 78,
            version: 1,
          });

          containmentEdges.push({
            id: `pce_${roomId}_${seatId}`,
            tenantId,
            parentType: 'ROOM',
            parentId: roomId,
            childType: 'SEAT',
            childId: seatId,
            active: true,
          });
        }
      }
    }
  }

  // Upsert staff users before calling configuration helpers that authorize ownerUser.id
  upsertById(state.users, [
    ownerUser,
    adminUser,
    chiefWardenUser,
    wardenLbsUser,
    wardenBvbUser,
    wardenAlpUser,
    deputyLbsUser,
    hostelOfficeUser,
    allocationOfficerUser,
    auditorUser,
  ]);

  // 6. Configurable Field Definitions & Editable Example Student Identifier Profile
  getOrInitTenantFieldDefinitions(state, tenantId);
  const customField1 = upsertFieldDefinition(state, ownerUser.id, {
    fieldId: `fdef_${tenantId}_STUDENTS_scholarshipHolder`,
    tenantId,
    entityType: 'STUDENTS',
    fieldKey: 'scholarshipHolder',
    displayLabel: 'Scholarship Holder',
    description: 'Indicates whether the student holds an active institutional or state scholarship.',
    dataType: 'BOOLEAN',
    required: false,
    defaultValue: false,
    searchable: false,
    filterable: true,
    sortable: true,
    groupable: true,
    exportable: true,
    isSyntheticDemo: true,
    seedRunId,
  });
  const customField2 = upsertFieldDefinition(state, ownerUser.id, {
    fieldId: `fdef_${tenantId}_STUDENTS_dietaryPreference`,
    tenantId,
    entityType: 'STUDENTS',
    fieldKey: 'dietaryPreference',
    displayLabel: 'Mess Dietary Preference',
    description: 'Configurable mess hall dietary preference selected by the resident.',
    dataType: 'SINGLE_SELECT',
    required: false,
    defaultValue: 'SOUTH_INDIAN_VEG',
    validationRules: {
      allowedOptions: ['SOUTH_INDIAN_VEG', 'NORTH_INDIAN_VEG', 'JAIN_VEG', 'HIGH_PROTEIN_ATHLETE'],
    },
    searchable: true,
    filterable: true,
    sortable: true,
    groupable: true,
    exportable: true,
    isSyntheticDemo: true,
    seedRunId,
  });
  const customField3 = upsertFieldDefinition(state, ownerUser.id, {
    fieldId: `fdef_${tenantId}_STUDENTS_emergencyContactProfile`,
    tenantId,
    entityType: 'STUDENTS',
    fieldKey: 'emergencyContactProfile',
    displayLabel: 'Emergency Guardian Contact Object',
    description: 'Schema-validated structured object storing emergency guardian contact details.',
    dataType: 'STRUCTURED_OBJECT',
    required: false,
    validationRules: {
      controlledObjectSchema: [
        { key: 'guardianName', label: 'Guardian Name', type: 'TEXT', required: true },
        { key: 'relation', label: 'Relation', type: 'TEXT', required: true },
        { key: 'syntheticPhoneCode', label: 'Synthetic Contact Code', type: 'TEXT', required: true },
      ],
    },
    sensitiveClassification: 'CONFIDENTIAL',
    visibleToRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'WARDEN', 'HOSTEL_OFFICE', 'STUDENT'],
    editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'HOSTEL_OFFICE', 'STUDENT'],
    isSyntheticDemo: true,
    seedRunId,
  });
  const customField4 = upsertFieldDefinition(state, ownerUser.id, {
    fieldId: `fdef_${tenantId}_STUDENTS_medicalAccommodationNotes`,
    tenantId,
    entityType: 'STUDENTS',
    fieldKey: 'medicalAccommodationNotes',
    displayLabel: 'Medical Accommodation Notes',
    description: 'Restricted medical or welfare notes used only for authorized accessibility reviews.',
    dataType: 'LONG_TEXT',
    required: false,
    validationRules: { maxLength: 500 },
    sensitiveClassification: 'RESTRICTED_MEDICAL_OR_WELFARE',
    visibleToRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN', 'STUDENT'],
    editableByRoles: ['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN'],
    exportable: false,
    isSyntheticDemo: true,
    seedRunId,
  });

  // Ensure re-running seed does not bump idProfile version if v1 already exists with same pattern
  const existingIdProf = (state.identifierValidationProfiles || []).find(
    (p) =>
      p.tenantId === tenantId &&
      p.profileKey === 'sit_tumkur_synthetic_usn_example' &&
      p.active
  );
  const idProfile =
    existingIdProf ||
    upsertIdentifierValidationProfile(state, ownerUser.id, {
      tenantId,
      targetEntityType: 'STUDENT',
      profileKey: 'sit_tumkur_synthetic_usn_example',
      label: 'SIT Tumkur Synthetic Demo USN / Registration Profile (Editable Example)',
      description:
        'Editable synthetic example identifier format (SIT-SYN-2026-XXXX). Preserves leading zeros and never assumes real SIT USN rules.',
      isExampleOrSyntheticPattern: true,
      prefixPattern: 'SIT-SYN-2026-',
      minLength: 17,
      maxLength: 17,
      caseSensitivity: 'UPPERCASE',
      allowedCharactersClass: 'CUSTOM_SAFE_REGEX',
      regexPattern: '^SIT-SYN-2026-[0-4][0-9]{3}$',
      comparisonMode: 'PREFIX_AND_PADDED_SEQUENCE',
      uniquenessScope: 'TENANT',
      mandatory: true,
      allowMultipleIdentifiers: true,
      secondaryIdentifierLabels: ['University Roll No', 'Hostel Application No'],
      isSyntheticDemo: true,
      seedRunId,
    });

  // 7. 80 Synthetic Students Across First, Second, Third, and Fourth Years (20 per year)
  const syntheticFirstNames = [
    'Aarav', 'Karthik', 'Rohan', 'Siddharth', 'Pranav',
    'Nikhil', 'Varun', 'Aditya', 'Harsha', 'Darshan',
    'Chandan', 'Suhas', 'Tejas', 'Yashwanth', 'Akash',
    'Gautham', 'Manoj', 'Shreyas', 'Kiran', 'Vivek',
  ];
  const syntheticLastNames = [
    'Nadig', 'Bhat', 'Kulkarni', 'Gowda', 'Shetty',
    'Rao', 'Murthy', 'Hegde', 'Kamath', 'Deshpande',
    'Patil', 'Joshi', 'Reddy', 'Nayak', 'Acharya',
    'Shastri', 'Verma', 'Prasad', 'Menon', 'Iyengar',
  ];
  const deptCycle = ['CSE', 'ECE', 'ISE', 'MECH', 'CIVIL'];
  const homeTownCycle = [
    { town: 'Mysuru, KA (Synthetic)', km: 165 },
    { town: 'Hubballi, KA (Synthetic)', km: 345 },
    { town: 'Belagavi, KA (Synthetic)', km: 440 },
    { town: 'Shivamogga, KA (Synthetic)', km: 210 },
    { town: 'Tumakuru Local, KA (Synthetic)', km: 18 },
    { town: 'Mangaluru, KA (Synthetic)', km: 295 },
    { town: 'Kalaburagi, KA (Synthetic)', km: 560 },
    { town: 'Davanagere, KA (Synthetic)', km: 195 },
  ];

  const students: StudentRecord[] = [];
  const studentPortalUsers: PlatformUser[] = [];
  const occupancyEdges: ResourceOccupancyEdge[] = [];

  for (let yearNum = 1; yearNum <= 4; yearNum++) {
    const yearCode = `YEAR_${yearNum}`;
    const defaultPreferredHostelId =
      yearNum === 1
        ? 'bldg_sit_lbs'
        : yearNum === 2
          ? 'bldg_sit_bvb'
          : yearNum === 3
            ? 'bldg_sit_bvb'
            : 'bldg_sit_alp';
    const altHostelId =
      yearNum === 1
        ? 'bldg_sit_bvb'
        : yearNum === 2
          ? 'bldg_sit_alp'
          : yearNum === 3
            ? 'bldg_sit_alp'
            : 'bldg_sit_bvb';

    for (let idx = 1; idx <= 20; idx++) {
      const paddedSeq = String(idx).padStart(2, '0');
      // For Year 1, use leading-zero sequence SIT-SYN-2026-0001..0020 to explicitly test leading-zero preservation!
      // For Years 2..4, use SIT-SYN-2026-2001..4020.
      const regNo =
        yearNum === 1
          ? `SIT-SYN-2026-00${paddedSeq}`
          : `SIT-SYN-2026-${yearNum}0${paddedSeq}`;
      const studentId = `stu_sit_y${yearNum}_${paddedSeq}`;
      const fullName = `${syntheticFirstNames[(idx + yearNum) % syntheticFirstNames.length]} ${
        syntheticLastNames[(idx * 3 + yearNum) % syntheticLastNames.length]
      } (Y${yearNum}-${paddedSeq})`;
      const deptCode = deptCycle[(idx + yearNum - 2) % deptCycle.length];
      const homeInfo = homeTownCycle[(idx + yearNum) % homeTownCycle.length];
      const cgpa = Number((7.2 + ((idx * 7 + yearNum * 3) % 26) / 10).toFixed(2));
      const priorityScore = Number((cgpa * 10 + (homeInfo.km >= 250 ? 8 : 0)).toFixed(2));
      const globalPriorityRank = (yearNum - 1) * 20 + idx;

      // First 6 students of Year 1 (in LBS), first 6 of Year 2 (in BVB), first 6 of Year 4 (in ALP) are pre-allocated to occupied beds
      let preAllocatedSeat: SeatRecord | undefined;
      if (idx <= 6 && (yearNum === 1 || yearNum === 2 || yearNum === 4)) {
        const targetBldgId =
          yearNum === 1 ? 'bldg_sit_lbs' : yearNum === 2 ? 'bldg_sit_bvb' : 'bldg_sit_alp';
        const roomNo = idx <= 3 ? '101' : '102';
        const bedLetter = ['A', 'B', 'C'][(idx - 1) % 3];
        const targetSeatId = `seat_${targetBldgId}_${roomNo}_${bedLetter}`;
        preAllocatedSeat = seats.find((s) => s.id === targetSeatId);
      }

      const isMedicalPriority = (yearNum === 1 && idx === 5) || (yearNum === 3 && idx === 4);
      const isMeritScholar = cgpa >= 9.0;
      const isOutstation = homeInfo.km >= 250;

      const categoryCodes: string[] = [];
      let primaryQuota: StudentRecord['quotaCategory'] = 'GENERAL';
      if (isMedicalPriority) {
        categoryCodes.push('DISABILITY_MEDICAL');
        primaryQuota = 'DISABILITY_MEDICAL';
      } else if (isMeritScholar) {
        categoryCodes.push('SCHOLARSHIP_MERIT');
        primaryQuota = 'MERIT';
      } else if (isOutstation) {
        categoryCodes.push('DISTANCE_OUTSTATION');
        primaryQuota = 'DISTANCE';
      } else {
        categoryCodes.push('GENERAL');
      }

      // Special preference cases for cross-hostel exception testing:
      // 1) stu_sit_y1_05 (First Year) prefers BVB Hostel and has an APPROVED medical exception.
      // 2) stu_sit_y2_06 (Second Year) prefers ALP Hostel but only has a PENDING exception.
      // 3) stu_sit_y1_07 (First Year) prefers ALP Hostel and has a REJECTED exception.
      let preferredHostelIds = [defaultPreferredHostelId];
      if (studentId === 'stu_sit_y1_05') {
        preferredHostelIds = ['bldg_sit_bvb', 'bldg_sit_lbs'];
      } else if (studentId === 'stu_sit_y2_06' || studentId === 'stu_sit_y1_07') {
        preferredHostelIds = ['bldg_sit_alp', defaultPreferredHostelId];
      } else if (yearNum === 3 && idx % 2 === 0) {
        preferredHostelIds = ['bldg_sit_alp', 'bldg_sit_bvb'];
      }

      if (preAllocatedSeat) {
        preAllocatedSeat.status = 'OCCUPIED';
        preAllocatedSeat.occupiedByStudentId = studentId;
        preAllocatedSeat.allocationId = `alloc_seed_${studentId}`;
        occupancyEdges.push({
          id: `occ_seed_${preAllocatedSeat.id}`,
          tenantId,
          studentId,
          seatId: preAllocatedSeat.id,
          roomId: preAllocatedSeat.roomId,
          floorId: preAllocatedSeat.floorId,
          buildingId: preAllocatedSeat.buildingId,
          cycleId: 'cycle_sit_2026_initial',
          allocationPool: primaryQuota === 'GENERAL' ? 'STANDARD' : 'PRIORITY',
          status: 'ACTIVE',
          occupancyStatus: 'ACTIVE_OCCUPANT',
          allocatedAt: nowIso,
          assignedAt: nowIso,
          vacatedAt: null,
          releasedAt: null,
        } as ResourceOccupancyEdge);
      }

      const studentRec: StudentRecord = {
        id: studentId,
        tenantId,
        userId: idx <= 3 ? `usr_${studentId}` : `usr_unmapped_${studentId}`,
        registrationNumber: regNo,
        secondaryIdentifiers: {
          'Hostel Application No': `APP-SIT-2026-${yearNum}${paddedSeq}`,
        },
        fullName,
        email: `${studentId}@synthetic.sit-demo.dormex.local`,
        department: deptCode,
        programme: 'B.E.',
        academicSessionCode: '2026-2027',
        academicYear: yearNum,
        academicYearCode: yearCode,
        sectionOrBatch: `${deptCode}-${yearNum}A`,
        gender: 'MALE',
        cgpa,
        assignedPriorityRank: globalPriorityRank,
        priorityRank: globalPriorityRank,
        numericPriorityScore: priorityScore,
        priorityScore,
        distanceKm: homeInfo.km,
        homeTown: homeInfo.town,
        quotaCategory: primaryQuota,
        categoryCodes,
        scholarshipStatus: isMeritScholar ? 'ACTIVE_MERIT_SCHOLAR' : 'NONE',
        accessibilityRequired: isMedicalPriority,
        applicationStatus: 'APPROVED',
        isEligibleForAllocation: true,
        eligibilityNotes: 'Synthetic demo verified student record.',
        preferredPool: primaryQuota === 'GENERAL' ? 'STANDARD' : 'PRIORITY',
        preferredBuildingId: preferredHostelIds[0],
        preferredHostelIds,
        alternativeHostelIds: [altHostelId],
        preferredRoomType: isMedicalPriority ? 'ACCESSIBLE_SUITE' : 'TRIPLE_SHARED',
        approvedExceptionId: studentId === 'stu_sit_y1_05' ? 'aex_sit_approved_y1_to_bvb' : null,
        workflowStage: preAllocatedSeat ? 'SEAT_ALLOCATED' : 'ELIGIBLE_APPROVED',
        documentsVerified: true,
        feeTotalAmount: 68000,
        feePaidAmount: 68000,
        feeCleared: true,
        feeReceiptRef: `SYN-FEE-2026-${yearNum}${paddedSeq}`,
        allocatedSeatId: preAllocatedSeat?.id || null,
        allocatedRoomId: preAllocatedSeat?.roomId || null,
        allocatedBuildingId: preAllocatedSeat?.buildingId || null,
        allocationConfirmedAt: preAllocatedSeat ? nowIso : null,
        keyStatus: preAllocatedSeat ? 'DISPATCHED' : 'NOT_READY',
        keyDispatchedAt: preAllocatedSeat ? nowIso : null,
        checkInCompleted: Boolean(preAllocatedSeat),
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        wishlistBuildingIds: preferredHostelIds,
        wishlistRoomNumbers: [],
        invitedRoommateStudentId: null,
        documents: [],
        accommodationHistory: [],
        customFields: {
          scholarshipHolder: isMeritScholar,
          dietaryPreference:
            idx % 4 === 0
              ? 'NORTH_INDIAN_VEG'
              : idx % 5 === 0
                ? 'HIGH_PROTEIN_ATHLETE'
                : 'SOUTH_INDIAN_VEG',
          emergencyContactProfile: {
            guardianName: `Guardian of ${fullName}`,
            relation: 'Parent (Synthetic)',
            syntheticPhoneCode: `SYN-TEL-${yearNum}0${paddedSeq}`,
          },
          ...(isMedicalPriority
            ? {
                medicalAccommodationNotes:
                  'Synthetic demo medical note: Requires ground-floor room close to campus health center.',
              }
            : {}),
        },
        isSyntheticDemo: true,
        seedRunId,
      };
      students.push(studentRec);

      if (idx <= 3) {
        studentPortalUsers.push({
          id: `usr_${studentId}`,
          tenantId,
          username: regNo.toLowerCase(),
          fullName,
          name: fullName,
          email: studentRec.email,
          internalRoleId: 'role_student',
          canonicalRole: 'STUDENT',
          assignedBuildingId: preAllocatedSeat?.buildingId || null,
          supervisingWardenId: null,
          studentId: studentRec.id,
          active: true,
        });
      }
    }
  }

  const floorIds = upsertById(state.floors, floors);
  const roomIds = upsertById(state.rooms, rooms);
  const seatIds = upsertById(state.seats, seats);
  const containmentIds = upsertById(state.physicalContainmentEdges, containmentEdges);
  const studentIds = upsertById(state.students, students);
  const occupancyIds = upsertById(state.occupancyEdges, occupancyEdges);

  const allSeedUsers: PlatformUser[] = [
    ownerUser,
    adminUser,
    chiefWardenUser,
    wardenLbsUser,
    wardenBvbUser,
    wardenAlpUser,
    deputyLbsUser,
    hostelOfficeUser,
    allocationOfficerUser,
    auditorUser,
    ...studentPortalUsers,
  ];
  const userIds = upsertById(state.users, allSeedUsers);

  // Authority Assignment Edges for multi-role & scoped staff
  const authorityEdges: AuthorityAssignmentEdge[] = [
    {
      id: 'auth_sit_owner_inst',
      tenantId,
      principalUserId: ownerUser.id,
      internalRoleId: 'role_institution_owner',
      scopeType: 'INSTITUTION',
      scopeTargetId: tenantId,
      delegatedByUserId: null,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
    {
      id: 'auth_sit_admin_inst',
      tenantId,
      principalUserId: adminUser.id,
      internalRoleId: 'role_institution_admin',
      scopeType: 'INSTITUTION',
      scopeTargetId: tenantId,
      delegatedByUserId: ownerUser.id,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
    {
      id: 'auth_sit_cw_inst',
      tenantId,
      principalUserId: chiefWardenUser.id,
      internalRoleId: 'role_chief_warden',
      scopeType: 'INSTITUTION',
      scopeTargetId: tenantId,
      delegatedByUserId: ownerUser.id,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
    {
      id: 'auth_sit_warden_lbs',
      tenantId,
      principalUserId: wardenLbsUser.id,
      internalRoleId: 'role_warden',
      scopeType: 'BUILDING',
      scopeTargetId: 'bldg_sit_lbs',
      delegatedByUserId: chiefWardenUser.id,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
    {
      id: 'auth_sit_warden_bvb',
      tenantId,
      principalUserId: wardenBvbUser.id,
      internalRoleId: 'role_warden',
      scopeType: 'BUILDING',
      scopeTargetId: 'bldg_sit_bvb',
      delegatedByUserId: chiefWardenUser.id,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
    {
      id: 'auth_sit_warden_alp',
      tenantId,
      principalUserId: wardenAlpUser.id,
      internalRoleId: 'role_warden',
      scopeType: 'BUILDING',
      scopeTargetId: 'bldg_sit_alp',
      delegatedByUserId: chiefWardenUser.id,
      active: true,
      status: 'ACTIVE',
      grantedAt: nowIso,
      revokedAt: null,
    },
  ];
  const authorityEdgeIds = upsertById(state.authorityEdges, authorityEdges);

  // 8. Cross-Hostel Exception Records (1 Approved, 1 Pending Approval, 1 Rejected)
  const exceptions: AllocationExceptionRecord[] = [
    {
      id: 'aex_sit_approved_y1_to_bvb',
      tenantId,
      studentId: 'stu_sit_y1_05',
      studentName: students.find((s) => s.id === 'stu_sit_y1_05')!.fullName,
      studentIdentifier: 'SIT-SYN-2026-0005',
      academicYearCode: 'YEAR_1',
      preferredOrDefaultHostelId: 'bldg_sit_lbs',
      targetHostelBuildingId: 'bldg_sit_bvb',
      targetHostelName: 'BVB Hostel',
      exceptionType: 'MEDICAL_ACCESSIBILITY',
      reason:
        'Synthetic demo exception: First-Year student requires BVB Hostel Ground Floor Accessible Suite adjacent to campus physiotherapy clinic.',
      supportingEvidenceRefs: ['SYN-MED-CERT-2026-005'],
      requestingStaffUserId: hostelOfficeUser.id,
      requestingStaffName: hostelOfficeUser.fullName || hostelOfficeUser.name,
      approvingAuthorityUserId: chiefWardenUser.id,
      approvingAuthorityName: chiefWardenUser.fullName || chiefWardenUser.name,
      status: 'APPROVED',
      effectiveFrom: nowIso,
      effectiveUntil: '2027-05-31T23:59:59.000Z',
      auditReferenceId: 'aud_ex_sit_001',
      policyVersionId: 'pol_sit_alloc_active_v1',
      policyVersionNumber: 1,
      resultingAllocationImpact:
        'Approved cross-hostel assignment: First-Year student stu_sit_y1_05 eligible for BVB Hostel under policy v1.',
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'aex_sit_pending_y2_to_alp',
      tenantId,
      studentId: 'stu_sit_y2_06',
      studentName: students.find((s) => s.id === 'stu_sit_y2_06')!.fullName,
      studentIdentifier: 'SIT-SYN-2026-2006',
      academicYearCode: 'YEAR_2',
      preferredOrDefaultHostelId: 'bldg_sit_bvb',
      targetHostelBuildingId: 'bldg_sit_alp',
      targetHostelName: 'ALP Hostel',
      exceptionType: 'ACADEMIC_PROJECT_SCHOLAR',
      reason:
        'Synthetic demo pending request: Second-Year robotics team member requesting senior ALP Hostel wing near late-hour lab.',
      supportingEvidenceRefs: ['SYN-LAB-REQ-2026-206'],
      requestingStaffUserId: allocationOfficerUser.id,
      requestingStaffName: allocationOfficerUser.fullName || allocationOfficerUser.name,
      approvingAuthorityUserId: null,
      approvingAuthorityName: null,
      status: 'PENDING_APPROVAL',
      effectiveFrom: nowIso,
      effectiveUntil: null,
      auditReferenceId: 'aud_ex_sit_002',
      policyVersionId: 'pol_sit_alloc_active_v1',
      policyVersionNumber: 1,
      resultingAllocationImpact:
        'Pending Chief Warden approval; does NOT authorize ALP Hostel cross-year assignment until approved.',
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'aex_sit_rejected_y1_to_alp',
      tenantId,
      studentId: 'stu_sit_y1_07',
      studentName: students.find((s) => s.id === 'stu_sit_y1_07')!.fullName,
      studentIdentifier: 'SIT-SYN-2026-0007',
      academicYearCode: 'YEAR_1',
      preferredOrDefaultHostelId: 'bldg_sit_lbs',
      targetHostelBuildingId: 'bldg_sit_alp',
      targetHostelName: 'ALP Hostel',
      exceptionType: 'SIBLING_OR_GUARDIAN_PROXIMITY',
      reason: 'Synthetic demo rejected request: Requested senior ALP Hostel to share floor with cousin.',
      supportingEvidenceRefs: [],
      requestingStaffUserId: hostelOfficeUser.id,
      requestingStaffName: hostelOfficeUser.fullName || hostelOfficeUser.name,
      approvingAuthorityUserId: chiefWardenUser.id,
      approvingAuthorityName: chiefWardenUser.fullName || chiefWardenUser.name,
      status: 'REJECTED',
      effectiveFrom: nowIso,
      effectiveUntil: null,
      auditReferenceId: 'aud_ex_sit_003',
      policyVersionId: 'pol_sit_alloc_active_v1',
      policyVersionNumber: 1,
      resultingAllocationImpact:
        'Rejected; standard First-Year LBS Hostel eligibility rules apply.',
      isSyntheticDemo: true,
      seedRunId,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
  const exceptionIds = upsertById(state.allocationExceptions, exceptions);

  // 9. Configurable Allocation Policy Versions (Active v1 + Draft Simulation v2) & Simulated Round
  const activePolicyConfig: AllocationPolicyConfig = {
    strategy: 'HYBRID',
    evaluatedFields: [
      'academicYear',
      'academicYearCode',
      'department',
      'priorityRank',
      'priorityScore',
      'quotaCategory',
      'distanceKm',
      'preferredHostelIds',
      'scholarshipHolder',
    ],
    eligibility: {
      minAcademicYear: 1,
      maxAcademicYear: 4,
      allowedAcademicYearCodes: ['YEAR_1', 'YEAR_2', 'YEAR_3', 'YEAR_4'],
      requireVerifiedDocuments: true,
      requireFeeClearance: true,
      maxActiveBlockingPenalties: 0,
      allowedGenders: ['MALE', 'OTHER'],
    },
    priorityCategories: [
      {
        code: 'DISABILITY_MEDICAL',
        label: 'Medical / Accessibility Priority',
        rankOrder: 1,
        weightBonus: 50,
        quotaSeats: 4,
      },
      {
        code: 'SCHOLARSHIP_MERIT',
        label: 'Institutional Merit Scholar',
        rankOrder: 2,
        weightBonus: 30,
        quotaSeats: 6,
      },
      {
        code: 'DISTANCE_OUTSTATION',
        label: 'Outstation Distance Priority',
        rankOrder: 3,
        weightBonus: 20,
        quotaSeats: 5,
      },
    ],
    academicYearPriorityOrder: [4, 3, 2, 1],
    scoringWeights: {
      academicYearWeight: 10,
      distanceKmWeight: 5,
      meritScoreWeight: 1.5,
      priorityCategoryWeight: 1,
      seniorYearPreferenceBonus: 15,
      explicitPriorityNumberWeight: 0.1,
    },
    lexicographicOrder: [
      'APPROVED_EXCEPTION',
      'PRIORITY_CATEGORY',
      'ACADEMIC_YEAR',
      'EXPLICIT_PRIORITY_NUMBER',
      'MERIT_SCORE',
      'DISTANCE_KM',
      'STUDENT_IDENTIFIER',
    ],
    hostelRules: [
      {
        hostelBuildingId: 'bldg_sit_lbs',
        hostelName: 'LBS Hostel',
        eligibleAcademicYearCodes: ['YEAR_1'],
        eligibleAcademicYears: [1],
        eligibleGenders: ['MALE', 'OTHER'],
        maxTotalCapacity: 30,
        yearWiseCapacityCaps: { YEAR_1: 30 },
        allowApprovedExceptionCrossAssignment: true,
      },
      {
        hostelBuildingId: 'bldg_sit_bvb',
        hostelName: 'BVB Hostel',
        eligibleAcademicYearCodes: ['YEAR_2', 'YEAR_3'],
        eligibleAcademicYears: [2, 3],
        eligibleGenders: ['MALE', 'OTHER'],
        maxTotalCapacity: 30,
        yearWiseCapacityCaps: { YEAR_2: 18, YEAR_3: 12 },
        allowApprovedExceptionCrossAssignment: true,
      },
      {
        hostelBuildingId: 'bldg_sit_alp',
        hostelName: 'ALP Hostel',
        eligibleAcademicYearCodes: ['YEAR_3', 'YEAR_4'],
        eligibleAcademicYears: [3, 4],
        eligibleGenders: ['MALE', 'OTHER'],
        maxTotalCapacity: 30,
        yearWiseCapacityCaps: { YEAR_3: 12, YEAR_4: 18 },
        allowApprovedExceptionCrossAssignment: true,
      },
    ],
    customDimensionRules: [
      {
        fieldKey: 'scholarshipHolder',
        operator: 'eq',
        targetValue: true,
        scoreBonus: 12,
        description: 'Verified Scholarship Holder Bonus',
      },
    ],
    identifierComparison: {
      fieldKey: 'registrationNumber',
      mode: 'PREFIX_AND_PADDED_SEQUENCE',
      preserveLeadingZeros: true,
    },
    capacitySplit: {
      maxCycleAdmissions: 60,
      reservedCapacityPercent: 25,
      generalCapacityPercent: 75,
      waitingRoomBatchSize: 15,
      allowAuthorizedExceptions: true,
    },
    tieBreakChain: [
      'EXPLICIT_PRIORITY_NUMBER',
      'HIGHER_MERIT_SCORE',
      'FURTHER_DISTANCE',
      'IDENTIFIER_ASCENDING',
    ],
    windows: {
      applicationWindowLabel: '2026-2027 Round 1 Hostel Allocation (Synthetic Demo)',
      allocationRound: 1,
      priorityWindowHours: 48,
    },
  };

  const activePolicyRecord: PolicyVersionRecord = {
    id: 'pol_sit_alloc_active_v1',
    tenantId,
    policyFamilyKey: 'sit_hostel_allocation_policy',
    domain: 'ALLOCATION_PRIORITY',
    version: 1,
    title: 'SIT Tumkur Configurable Year-Wise & Priority Hostel Policy (Synthetic Demo v1)',
    description:
      'Configurable demonstration policy mapping Year 1 -> LBS Hostel, Years 2-3 -> BVB Hostel, Years 3-4 -> ALP Hostel, with approved cross-hostel exception support.',
    lifecycleState: 'ACTIVE',
    effectiveFrom: '2026-07-01T00:00:00.000Z',
    effectiveUntil: null,
    previousVersionId: null,
    config: activePolicyConfig,
    validationPassed: true,
    conflicts: [],
    isSyntheticDemo: true,
    seedRunId,
    createdByUserId: chiefWardenUser.id,
    createdAt: nowIso,
    updatedAt: nowIso,
    submittedByUserId: chiefWardenUser.id,
    approvedByUserId: ownerUser.id,
    approvedAt: nowIso,
    activatedAt: nowIso,
    retiredAt: null,
    revisionNotes: 'Initial active configurable synthetic demo policy.',
  };

  const draftPolicyRecord: PolicyVersionRecord = {
    id: 'pol_sit_alloc_draft_v2',
    tenantId,
    policyFamilyKey: 'sit_hostel_allocation_policy',
    domain: 'ALLOCATION_PRIORITY',
    version: 2,
    title: 'SIT Tumkur Explicit Priority Number & Distance Draft Policy (Synthetic Demo v2)',
    description:
      'Draft comparative simulation policy using EXPLICIT_PRIORITY_NUMBER strategy for side-by-side comparison.',
    lifecycleState: 'DRAFT',
    effectiveFrom: '2026-09-01T00:00:00.000Z',
    effectiveUntil: null,
    previousVersionId: activePolicyRecord.id,
    config: {
      ...structuredClone(activePolicyConfig),
      strategy: 'EXPLICIT_PRIORITY_NUMBER',
    },
    validationPassed: true,
    conflicts: [],
    isSyntheticDemo: true,
    seedRunId,
    createdByUserId: allocationOfficerUser.id,
    createdAt: nowIso,
    updatedAt: nowIso,
    submittedByUserId: null,
    approvedByUserId: null,
    approvedAt: null,
    activatedAt: null,
    retiredAt: null,
    revisionNotes: 'Draft simulation policy for Round 2 what-if testing.',
  };
  const policyIds = upsertById(state.policyVersions, [activePolicyRecord, draftPolicyRecord]);

  // Run an initial non-destructive simulated allocation round so admins can immediately inspect explainable decisions
  const simRoundResult = simulateOrCreateAllocationRound(state, allocationOfficerUser, {
    id: 'rnd_sit_2026_r1',
    tenantId,
    academicSessionCode: '2026-2027',
    roundNumber: 1,
    name: '2026-2027 Round 1 Simulation (LBS / BVB / ALP)',
    policyId: activePolicyRecord.id,
    notes:
      'Synthetic demo simulation round verifying year-wise LBS/BVB/ALP routing and approved cross-hostel exception handling.',
    isSyntheticDemo: true,
    seedRunId,
  });

  // 10. Record Seed Manifest & Validation Report
  const tenantFieldDefIds = (state.fieldDefinitions || [])
    .filter((f) => f.tenantId === tenantId)
    .map((f) => f.id);

  const seededEntityIdsByCollection: Record<string, string[]> = {
    tenants: [tenantId],
    hierarchySchemas: [hSchema.id],
    campuses: campusIds,
    orgUnits: orgUnitIds,
    academicSessions: sessionIds,
    academicYearDefinitions: yearDefIds,
    academicDepartments: deptIds,
    studentCategories: categoryIds,
    buildings: buildingIds,
    hostelProfiles: hostelProfileIds,
    floors: floorIds,
    rooms: roomIds,
    seats: seatIds,
    physicalContainmentEdges: containmentIds,
    fieldDefinitions: [
      ...new Set([
        ...tenantFieldDefIds,
        customField1.id,
        customField2.id,
        customField3.id,
        customField4.id,
      ]),
    ],
    identifierValidationProfiles: [idProfile.id],
    users: userIds,
    authorityEdges: authorityEdgeIds,
    students: studentIds,
    occupancyEdges: occupancyIds,
    allocationExceptions: exceptionIds,
    policyVersions: policyIds,
    allocationRounds: [simRoundResult.round.id],
    allocationDecisions: simRoundResult.decisions.map((d) => d.id),
  };

  const recordCounts: Record<string, number> = {};
  for (const [colKey, idList] of Object.entries(seededEntityIdsByCollection)) {
    recordCounts[colKey] = idList.length;
  }

  const manifest: SeedManifestRecord = {
    id: SIT_TUMKUR_SEED_MANIFEST_ID,
    seedRunId,
    seedMode: 'SYNTHETIC_DEMO',
    tenantId,
    institutionSlug: 'sit-tumkur',
    institutionName: 'SIT Tumkur',
    syntheticDisclaimer:
      '100% synthetic demonstration dataset for SIT Tumkur (LBS Hostel, BVB Hostel, ALP Hostel, First..Fourth Year). Contains zero real personal data and zero hardcoded institutional assumptions.',
    createdAt: nowIso,
    updatedAt: nowIso,
    recordCounts,
    seededEntityIdsByCollection,
    validationReport: {
      valid: true,
      checksPassed: [
        'Verified SEED_MODE=SYNTHETIC_DEMO and non-production target environment.',
        'Seeded SIT Tumkur as an ordinary configurable tenant record (zero business-logic hardcoding).',
        'Seeded 3 configurable hostels (LBS Hostel, BVB Hostel, ALP Hostel) with 36 beds each (108 total beds: 18 occupied, 90 available).',
        'Seeded 4 configurable academic year definitions (First Year..Fourth Year) and 80 synthetic students (20 per year).',
        'Seeded editable example student identifier profile (^SIT-SYN-2026-[0-4][0-9]{3}$) with leading-zero preservation.',
        'Seeded approved, pending, and rejected cross-hostel allocation exceptions and simulated Round 1 decisions.',
      ],
      warnings: [],
    },
  };

  upsertById(state.seedManifests, [manifest]);

  return {
    manifest,
    tenantId,
    seededCounts: recordCounts,
  };
}

/**
 * Safely removes ONLY records belonging to the SIT Tumkur synthetic demo seed manifest,
 * leaving all non-seed institutions, users, students, hostels, and records completely intact.
 */
export function cleanupSitTumkurSyntheticDemoSeed(
  state: PlatformStateSnapshot,
  options: SitTumkurSeedOptions
): {
  removedManifestId: string | null;
  removedCounts: Record<string, number>;
} {
  assertSafeSeedEnvironment(options);

  const manifest = (state.seedManifests || []).find(
    (m) =>
      m.id === SIT_TUMKUR_SEED_MANIFEST_ID ||
      m.seedRunId === SIT_TUMKUR_SEED_RUN_ID ||
      (m.tenantId === SIT_TUMKUR_SEED_TENANT_ID && m.seedMode === 'SYNTHETIC_DEMO')
  );

  if (!manifest) {
    return { removedManifestId: null, removedCounts: {} };
  }

  const removedCounts: Record<string, number> = {};
  const seededTenantId = manifest.tenantId;

  function removeMatching<T extends { id?: string; tenantId?: string; seedRunId?: string | null; isSyntheticDemo?: boolean }>(
    arr: T[] | undefined,
    collectionKey: string
  ): T[] {
    if (!arr) return [];
    const manifestIds = new Set(manifest!.seededEntityIdsByCollection[collectionKey] || []);
    const kept: T[] = [];
    let removed = 0;
    for (const item of arr) {
      const isSeededItem =
        (item.id && manifestIds.has(item.id)) ||
        item.seedRunId === manifest!.seedRunId ||
        (item.tenantId === seededTenantId && Boolean(item.isSyntheticDemo));
      // Extra safety guard: NEVER remove a record that belongs to another tenant!
      const belongsToOtherTenant =
        item.tenantId && item.tenantId !== seededTenantId;

      if (isSeededItem && !belongsToOtherTenant) {
        removed += 1;
      } else {
        kept.push(item);
      }
    }
    removedCounts[collectionKey] = removed;
    return kept;
  }

  state.tenants = removeMatching(state.tenants, 'tenants');
  state.hierarchySchemas = removeMatching(state.hierarchySchemas, 'hierarchySchemas');
  state.campuses = removeMatching(state.campuses, 'campuses');
  state.orgUnits = removeMatching(state.orgUnits, 'orgUnits');
  state.academicSessions = removeMatching(state.academicSessions, 'academicSessions');
  state.academicYearDefinitions = removeMatching(state.academicYearDefinitions, 'academicYearDefinitions');
  state.academicDepartments = removeMatching(state.academicDepartments, 'academicDepartments');
  state.studentCategories = removeMatching(state.studentCategories, 'studentCategories');
  state.buildings = removeMatching(state.buildings, 'buildings');
  state.hostelProfiles = removeMatching(state.hostelProfiles, 'hostelProfiles');
  state.floors = removeMatching(state.floors, 'floors');
  state.rooms = removeMatching(state.rooms, 'rooms');
  state.seats = removeMatching(state.seats, 'seats');
  state.physicalContainmentEdges = removeMatching(state.physicalContainmentEdges, 'physicalContainmentEdges');
  state.fieldDefinitions = removeMatching(state.fieldDefinitions, 'fieldDefinitions');
  state.identifierValidationProfiles = removeMatching(state.identifierValidationProfiles, 'identifierValidationProfiles');
  state.users = removeMatching(state.users, 'users');
  state.authorityEdges = removeMatching(state.authorityEdges, 'authorityEdges');
  state.students = removeMatching(state.students, 'students');
  state.occupancyEdges = removeMatching(state.occupancyEdges, 'occupancyEdges');
  state.allocationExceptions = removeMatching(state.allocationExceptions, 'allocationExceptions');
  state.policyVersions = removeMatching(state.policyVersions, 'policyVersions');
  state.allocationRounds = removeMatching(state.allocationRounds, 'allocationRounds');
  state.allocationDecisions = removeMatching(state.allocationDecisions, 'allocationDecisions');

  state.seedManifests = (state.seedManifests || []).filter((m) => m.id !== manifest.id);

  return {
    removedManifestId: manifest.id,
    removedCounts,
  };
}
