/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * System Configuration Baseline & Isolated Test Fixtures for DORMEX Platform.
 *
 * ZERO-DUMMY-DATA ENFORCEMENT:
 * - `createCleanSystemConfigurationState()` is the sole runtime initializer used by
 *   `DurableTransactionalRepository`. It contains ONLY canonical system configuration
 *   (default platform identity, real runtime storage capability detection, and system RBAC role
 *   definitions) with ZERO pre-populated tenants, buildings, students, staff, cycles,
 *   complaints, audit events, or fabricated GitHub commits.
 * - `createDefaultTenantConfig()` constructs a clean tenant configuration record when an
 *   authorized administrator bootstraps a real institution via `POST /api/onboarding/bootstrap-institution`.
 * - `createIsolatedTestFixtureState()` (aliased as `createInitialPlatformState` for `node:test`)
 *   is strictly isolated to automated unit/integration test suites (`src/domain/engine.test.ts`)
 *   and is tagged with `dataOrigin: 'TEST_FIXTURE'` so it is never loaded as live runtime data.
 */

import {
  AuthorityAssignmentEdge,
  FloorRecord,
  OrganizationalMembershipEdge,
  OrganizationalUnitNode,
  PhysicalContainmentEdge,
  PlatformFeatureFlagRecord,
  PlatformStateSnapshot,
  ReportingRelationshipEdge,
  ResourceOccupancyEdge,
  RoleDisplayDefinition,
  RoomRecord,
  SeatRecord,
  StorageCapabilityContract,
  TenantBrandingConfig,
} from './types';

export const DEFAULT_PLATFORM_FEATURE_FLAGS: PlatformFeatureFlagRecord[] = [
  {
    id: 'ff_allocation_engine',
    featureKey: 'allocationEngine',
    label: 'Allocation & Ranking Engine',
    description: 'Deterministic priority-aware bed allocation cycles, simulations, and execution rounds.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_waiting_room',
    featureKey: 'waitingRoom',
    label: 'Waiting Room & Queue Turns',
    description: 'Timed waiting-room allocation turns with automatic refill safeguards.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_floor_plan_visualizer',
    featureKey: 'floorPlanVisualizer',
    label: 'Transactional Floor Plan Visualizer',
    description: 'Draft-to-publish spatial floor plan revisions with active-occupant protection.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_room_change_transfers',
    featureKey: 'roomChangeTransfers',
    label: 'Room Change Transfers',
    description: 'Audited student room transfer requests with warden review.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_fee_lifecycle',
    featureKey: 'feeLifecycle',
    label: 'Fee Clearance & Payment Verification',
    description: 'Institutional fee clearance tracking and provider-independent payment verification.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_document_verification',
    featureKey: 'documentVerification',
    label: 'Document Verification & Evidence Storage',
    description: 'Tenant-isolated private document uploads and institutional verification workflow.',
    category: 'GOVERNANCE',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_complaints_maintenance',
    featureKey: 'complaintsMaintenance',
    label: 'Complaints & Maintenance Desk',
    description: 'Resident complaint tickets, deputy triage, and warden oversight.',
    category: 'CORE_OPERATIONS',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_custom_fields_engine',
    featureKey: 'customFieldsEngine',
    label: 'Configurable Custom Fields & Identifiers',
    description: 'Institution-defined metadata schemas and versioned identifier regex profiles.',
    category: 'CONFIGURATION',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.1.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
  {
    id: 'ff_policy_engine',
    featureKey: 'configurablePolicyEngine',
    label: 'Versioned Policy & Disciplinary Engine',
    description: 'Draft, simulate, approve, and activate institutional allocation & disciplinary policies.',
    category: 'GOVERNANCE',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.1.0',
    institutionOverrides: {},
    updatedByUserId: 'system_init',
    updatedAt: '2026-12-07T00:00:00.000Z',
    version: 1,
  },
];

export const CANONICAL_ROLES: RoleDisplayDefinition[] = [
  {
    internalRoleId: 'role_institution_owner',
    canonicalKey: 'INSTITUTION_OWNER',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Institution Owner',
    description: 'Supreme institutional governance authority over handover, hierarchy, custom fields, identifier profiles, roles, policies, and exceptions.',
    scopeLevel: 'INSTITUTION',
    isSystemProtected: true,
    permissions: [
      'tenant:configure_branding',
      'tenant:configure_hierarchy',
      'tenant:approve_hierarchy',
      'tenant:manage_roles',
      'tenant:manage_office_personnel',
      'tenant:import_users',
      'tenant:manage_user_lifecycle',
      'tenant:manage_user_categories',
      'tenant:configure_fields',
      'tenant:configure_identifiers',
      'tenant:configure_academic_structure',
      'building:propose',
      'building:approve',
      'building:activate',
      'building:manage_inventory',
      'floorplan:edit_draft',
      'floorplan:submit_proposal',
      'floorplan:approve_publish',
      'warden:appoint',
      'warden:revoke',
      'deputy:override',
      'allocation:configure_cycle',
      'allocation:manage_pools',
      'allocation:approve_exception',
      'allocation:run_simulation',
      'allocation:execute_round',
      'student:read_directory',
      'student:manage_records',
      'student:view_sensitive_fields',
      'student:export_records',
      'application:verify_documents',
      'application:decide_eligibility',
      'fee:record_payment',
      'fee:grant_clearance',
      'registration:manage_programs',
      'registration:review',
      'payment:verify',
      'payment:assign_reviewer',
      'key:dispatch',
      'clearance:issue_certificate',
      'room_change:approve',
      'complaint:manage',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_institution_admin',
    canonicalKey: 'INSTITUTION_ADMIN',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Institution Administrator',
    description: 'Central institutional administrator managing custom schemas, academic structure, hostel rules, staff roles, and operational policies.',
    scopeLevel: 'INSTITUTION',
    isSystemProtected: true,
    permissions: [
      'tenant:configure_branding',
      'tenant:configure_hierarchy',
      'tenant:approve_hierarchy',
      'tenant:manage_roles',
      'tenant:manage_office_personnel',
      'tenant:import_users',
      'tenant:manage_user_lifecycle',
      'tenant:manage_user_categories',
      'tenant:configure_fields',
      'tenant:configure_identifiers',
      'tenant:configure_academic_structure',
      'building:propose',
      'building:approve',
      'building:activate',
      'building:manage_inventory',
      'floorplan:edit_draft',
      'floorplan:submit_proposal',
      'floorplan:approve_publish',
      'warden:appoint',
      'warden:revoke',
      'allocation:configure_cycle',
      'allocation:manage_pools',
      'allocation:approve_exception',
      'allocation:run_simulation',
      'allocation:execute_round',
      'student:read_directory',
      'student:manage_records',
      'student:view_sensitive_fields',
      'student:export_records',
      'application:verify_documents',
      'application:decide_eligibility',
      'registration:manage_programs',
      'registration:review',
      'payment:verify',
      'payment:assign_reviewer',
      'room_change:approve',
      'complaint:manage',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_chief_warden',
    canonicalKey: 'CHIEF_WARDEN',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Chief Warden',
    description: 'Institution-wide executive authority over hostel governance, building activation, warden appointments, exceptions, and capacity policy.',
    scopeLevel: 'INSTITUTION',
    isSystemProtected: true,
    permissions: [
      'tenant:configure_branding',
      'tenant:configure_hierarchy',
      'tenant:approve_hierarchy',
      'tenant:manage_roles',
      'tenant:manage_office_personnel',
      'tenant:import_users',
      'tenant:manage_user_lifecycle',
      'tenant:manage_user_categories',
      'tenant:configure_fields',
      'tenant:configure_identifiers',
      'tenant:configure_academic_structure',
      'building:propose',
      'building:approve',
      'building:activate',
      'building:manage_inventory',
      'floorplan:edit_draft',
      'floorplan:submit_proposal',
      'floorplan:approve_publish',
      'warden:appoint',
      'warden:revoke',
      'deputy:override',
      'allocation:configure_cycle',
      'allocation:manage_pools',
      'allocation:approve_exception',
      'allocation:run_simulation',
      'allocation:execute_round',
      'student:read_directory',
      'student:manage_records',
      'student:view_sensitive_fields',
      'student:export_records',
      'application:decide_eligibility',
      'registration:manage_programs',
      'registration:review',
      'payment:verify',
      'payment:assign_reviewer',
      'room_change:approve',
      'complaint:manage',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_warden',
    canonicalKey: 'WARDEN',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Warden',
    description: 'Building-level supervisory authority responsible for assigned hostel operations, deputy appointments, and overrides.',
    scopeLevel: 'BUILDING',
    isSystemProtected: true,
    permissions: [
      'building:manage_inventory',
      'floorplan:edit_draft',
      'floorplan:submit_proposal',
      'deputy:appoint',
      'deputy:revoke',
      'deputy:override',
      'student:read_directory',
      'student:manage_records',
      'registration:review',
      'payment:verify',
      'complaint:manage',
      'room_change:approve',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_deputy_warden',
    canonicalKey: 'DEPUTY_WARDEN',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Deputy Warden',
    description: 'Subordinate building-scoped assistant appointed by and reporting to an active supervising Warden.',
    scopeLevel: 'BUILDING',
    isSystemProtected: true,
    permissions: ['deputy:act', 'student:read_directory', 'complaint:manage'],
  },
  {
    internalRoleId: 'role_hostel_office',
    canonicalKey: 'HOSTEL_OFFICE',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Hostel Office',
    description: 'Central administrative office handling building proposals, document verification, fee clearance, student records, and key dispatch.',
    scopeLevel: 'OPERATIONAL',
    isSystemProtected: true,
    permissions: [
      'tenant:configure_hierarchy',
      'tenant:import_users',
      'tenant:manage_user_lifecycle',
      'building:propose',
      'building:manage_inventory',
      'floorplan:edit_draft',
      'floorplan:submit_proposal',
      'allocation:manage_pools',
      'student:read_directory',
      'student:manage_records',
      'student:export_records',
      'application:verify_documents',
      'application:decide_eligibility',
      'fee:record_payment',
      'fee:grant_clearance',
      'registration:manage_programs',
      'registration:review',
      'payment:verify',
      'payment:assign_reviewer',
      'key:dispatch',
      'clearance:issue_certificate',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_allocation_officer',
    canonicalKey: 'ALLOCATION_OFFICER',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Allocation Officer',
    description: 'Specialist officer responsible for hostel allocation policy drafts, round simulations, priority rules, and round execution.',
    scopeLevel: 'INSTITUTION',
    isSystemProtected: true,
    permissions: [
      'allocation:configure_cycle',
      'allocation:manage_pools',
      'allocation:run_simulation',
      'allocation:execute_round',
      'student:read_directory',
      'student:export_records',
      'application:decide_eligibility',
      'registration:review',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_institutional_auditor',
    canonicalKey: 'INSTITUTIONAL_AUDITOR',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    accountCategory: 'OFFICE_PERSONNEL',
    status: 'ACTIVE',
    displayName: 'Institutional Auditor',
    description: 'Read-only institutional compliance and forensic audit reviewer with access to audit logs, allocation explanations, and occupancy reports.',
    scopeLevel: 'INSTITUTION',
    isSystemProtected: true,
    permissions: [
      'student:read_directory',
      'student:export_records',
      'audit:read_institutional',
    ],
  },
  {
    internalRoleId: 'role_student',
    canonicalKey: 'STUDENT',
    roleNamespace: 'USER_CATEGORY',
    accountCategory: 'ORDINARY_USER',
    status: 'ACTIVE',
    displayName: 'Student Resident',
    description: 'Self-scoped applicant and resident managing accommodation applications, waiting-room turns, seat booking, and requests.',
    scopeLevel: 'SELF',
    isSystemProtected: true,
    permissions: [
      'application:submit',
      'registration:submit',
      'payment:submit_evidence',
      'allocation:join_queue',
      'allocation:confirm_seat',
      'fee:record_payment',
      'complaint:submit',
      'room_change:request',
    ],
  },
  {
    internalRoleId: 'role_developer_observer',
    canonicalKey: 'DEVELOPER_OBSERVER',
    roleNamespace: 'PLATFORM_ROLE',
    accountCategory: 'PLATFORM_STAFF',
    status: 'ACTIVE',
    displayName: 'Platform Owner & Control Plane Authority',
    description: 'Internal platform authority across control plane governance, staff roles, database administration, and security audits.',
    scopeLevel: 'PLATFORM',
    isSystemProtected: true,
    permissions: [
      'platform:configure_identity',
      'developer:observe_control_plane',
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
  },
];

function getRuntimeEnvVar(key: string): string | undefined {
  if (typeof process !== 'undefined' && process.env) {
    return process.env[key];
  }
  return undefined;
}

/**
 * Inspects actual runtime environment variables and Firebase persistence diagnostics
 * to report honest storage adapter capabilities.
 */
export function buildRuntimeStorageCapabilities(runtimeStatus?: {
  firebaseConfigured?: boolean;
  firebaseProjectIdRedacted?: string | null;
  usingEmulators?: boolean;
}): StorageCapabilityContract[] {
  const projectId = getRuntimeEnvVar('FIREBASE_PROJECT_ID') || getRuntimeEnvVar('FIREBASE_ADMIN_PROJECT_ID');
  const firebaseConfigured =
    typeof runtimeStatus?.firebaseConfigured === 'boolean'
      ? runtimeStatus.firebaseConfigured
      : Boolean(projectId && !/^your[-_]/i.test(projectId));

  return [
    {
      provider: 'firebase',
      displayName: 'Firebase (Cloud Firestore + Realtime Database + Authentication)',
      supportsAcidTransactions: true,
      supportsRowOrDocLocking: true,
      supportsUniqueConstraints: true,
      supportsConcurrentProductionAllocation: false, // Server-side Admin SDK required for authoritative seat claims
      supportsReversibleMigrations: true,
      supportsAtomicRevisionPublishing: false,
      connectionStatus: firebaseConfigured ? 'CONNECTED' : 'STANDBY_ADAPTER',
      activeReplicaSetOrPool: firebaseConfigured
        ? runtimeStatus?.usingEmulators
          ? 'firebase-emulator-suite'
          : `firebase-spark (${runtimeStatus?.firebaseProjectIdRedacted || 'configured'})`
        : 'FIREBASE_* not configured',
      schemaVersion: '20261222_005',
    },
    {
      provider: 'local_transactional',
      displayName: 'Isolated Local Transactional Engine (Dev/Test Mode)',
      supportsAcidTransactions: true,
      supportsRowOrDocLocking: true,
      supportsUniqueConstraints: true,
      supportsConcurrentProductionAllocation: true,
      supportsReversibleMigrations: true,
      supportsAtomicRevisionPublishing: true,
      connectionStatus: firebaseConfigured ? 'STANDBY_ADAPTER' : 'CONNECTED',
      activeReplicaSetOrPool: 'fs-mutex-wal-local',
      schemaVersion: '20261222_005',
    },
    {
      provider: 'json',
      displayName: 'JSON Snapshot Interchange (Import/Export Only)',
      supportsAcidTransactions: false,
      supportsRowOrDocLocking: false,
      supportsUniqueConstraints: false,
      supportsConcurrentProductionAllocation: false,
      supportsReversibleMigrations: false,
      supportsAtomicRevisionPublishing: false,
      connectionStatus: 'LOCAL_PORTABLE',
      activeReplicaSetOrPool: 'read-export-only',
      schemaVersion: '20261207_008',
    },
  ];
}

export function createDefaultHierarchySchema(tenantId: string): {
  id: string;
  tenantId: string;
  name: string;
  version: number;
  levels: Array<{
    levelKey: string;
    displayLabel: string;
    orderIndex: number;
    category: 'ORGANIZATIONAL' | 'PHYSICAL';
    allowedParentLevels: string[];
    allowMultipleRoots?: boolean;
    optional?: boolean;
  }>;
  isDefault: boolean;
  updatedAt: string;
  updatedBy: string;
} {
  return {
    id: `hschema_${tenantId}_v1`,
    tenantId,
    name: 'Default Institutional Residential Hierarchy',
    version: 1,
    isDefault: true,
    levels: [
      { levelKey: 'INSTITUTION', displayLabel: 'Institution', orderIndex: 1, category: 'ORGANIZATIONAL', allowedParentLevels: [], allowMultipleRoots: false, optional: false },
      { levelKey: 'CAMPUS', displayLabel: 'Campus', orderIndex: 2, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION'], allowMultipleRoots: true, optional: true },
      { levelKey: 'DIVISION', displayLabel: 'Academic / Admin Division', orderIndex: 3, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS', 'DIVISION'], optional: true },
      { levelKey: 'HOSTEL_ZONE', displayLabel: 'Hostel Zone / Wing', orderIndex: 4, category: 'ORGANIZATIONAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS', 'DIVISION', 'HOSTEL_ZONE'], optional: true },
      { levelKey: 'BUILDING', displayLabel: 'Building', orderIndex: 5, category: 'PHYSICAL', allowedParentLevels: ['INSTITUTION', 'CAMPUS', 'DIVISION', 'HOSTEL_ZONE'], optional: false },
      { levelKey: 'FLOOR', displayLabel: 'Floor', orderIndex: 6, category: 'PHYSICAL', allowedParentLevels: ['BUILDING'], optional: false },
      { levelKey: 'ROOM', displayLabel: 'Room', orderIndex: 7, category: 'PHYSICAL', allowedParentLevels: ['FLOOR'], optional: false },
      { levelKey: 'SEAT', displayLabel: 'Bed / Seat', orderIndex: 8, category: 'PHYSICAL', allowedParentLevels: ['ROOM'], optional: false },
    ],
    updatedAt: new Date().toISOString(),
    updatedBy: 'system_init',
  };
}

/**
 * Helper to construct a clean tenant configuration record during real institution onboarding.
 */
export function slugifyInstitutionName(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'institution';
}

export function createDefaultTenantConfig(params: {
  tenantId: string;
  slug?: string;
  lifecycleState?: TenantBrandingConfig['lifecycleState'];
  handoverStatus?: TenantBrandingConfig['handoverStatus'];
  appliedTemplateId?: string | null;
  appliedTemplateVersion?: number | null;
  institutionName: string;
  systemDisplayName?: string;
  institutionLogoText?: string;
  primaryColorHex?: string;
  accentColorHex?: string;
  customDomain?: string;
  allowedHierarchyTypes?: string[];
  enabledModules?: Partial<TenantBrandingConfig['enabledModules']>;
}): TenantBrandingConfig {
  const nowIso = new Date().toISOString();
  const words = params.institutionName
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const defaultMonogram =
    params.institutionLogoText?.trim() ||
    (words.length >= 2
      ? `${words[0][0]}${words[1][0]}${words[2]?.[0] || ''}`.toUpperCase()
      : params.institutionName.slice(0, 3).toUpperCase());
  const resolvedSlug = params.slug ? slugifyInstitutionName(params.slug) : slugifyInstitutionName(params.institutionName);

  return {
    tenantId: params.tenantId,
    slug: resolvedSlug,
    lifecycleState: params.lifecycleState || 'ACTIVE',
    institutionName: params.institutionName.trim(),
    systemDisplayName: params.systemDisplayName?.trim() || `${defaultMonogram} Residence Portal`,
    institutionLogoText: defaultMonogram,
    primaryColorHex: params.primaryColorHex || '#0F172A',
    accentColorHex: params.accentColorHex || '#1D4ED8',
    customDomain:
      params.customDomain?.trim() ||
      `housing.${resolvedSlug}.edu`,
    loginMethods: ['EMAIL_PASSWORD', 'REGISTRATION_NO'],
    selfRegistrationEnabled: true,
    terminology: {
      institutionSingular: 'Institution',
      campusSingular: 'Campus',
      buildingSingular: 'Hostel',
      buildingPlural: 'Hostels',
      floorSingular: 'Floor',
      roomSingular: 'Room',
      seatSingular: 'Cot',
      seatPlural: 'Cots',
      allocationCycleLabel: 'Admission Cycle',
      waitingRoomLabel: 'Live Waiting Room',
    },
    roleLabels: {
      INSTITUTION_OWNER: 'Institution Owner',
      INSTITUTION_ADMIN: 'Institution Administrator',
      CHIEF_WARDEN: 'Chief Warden',
      WARDEN: 'Warden',
      DEPUTY_WARDEN: 'Deputy Warden',
      HOSTEL_OFFICE: 'Hostel Office',
      ALLOCATION_OFFICER: 'Allocation Officer',
      INSTITUTIONAL_AUDITOR: 'Institutional Auditor',
      STUDENT: 'Student Resident',
      DEVELOPER_OBSERVER: 'Platform Developer',
      CUSTOM_ROLE: 'Specialist Role',
    },
    navigationLabels: {
      overview: 'Command Overview',
      applications: 'Verification & Fees',
      allocation: '20/15/5 Allocation Engine',
      buildings: 'Hostels & CAD Studio',
      operations: 'Maintenance & Transfers',
      governance: 'Hierarchy & Role Graph',
      requests: 'Resident Services',
      audit: 'Forensic Audit Trail',
    },
    hierarchyTemplate: ['Institution', 'Campus', 'Hostel', 'Floor', 'Room', 'Cot'],
    allowedHierarchyTypes: params.allowedHierarchyTypes || ['INSTITUTION', 'CAMPUS', 'DIVISION', 'HOSTEL_ZONE', 'BUILDING', 'BLOCK'],
    workflowStages: [
      'Application Submitted',
      'Document Verification',
      'Eligibility Decision',
      'Waiting Room Queue',
      'Active Seat Turn',
      'Fee Clearance',
      'Key Handover & Check-In',
    ],
    enabledModules: {
      allocationEngine: true,
      waitingRoom: true,
      floorPlanVisualizer: true,
      wishlistInvitations: true,
      roomChangeTransfers: true,
      feeLifecycle: true,
      documentVerification: true,
      keyDispatchClearance: true,
      complaintsMaintenance: true,
      ...(params.enabledModules || {}),
    },
    appliedTemplateId: params.appliedTemplateId ?? null,
    appliedTemplateVersion: params.appliedTemplateVersion ?? null,
    institutionCustomizations: [],
    handoverStatus:
      params.handoverStatus ||
      (params.lifecycleState === 'PROVISIONING'
        ? 'IN_PROVISIONING'
        : params.lifecycleState === 'READY_FOR_HANDOVER'
          ? 'READY_FOR_HANDOVER'
          : params.lifecycleState === 'HANDOVER_PENDING'
            ? 'HANDOVER_PENDING'
            : 'HANDED_OVER'),
    handoverHistory: [],
    resourceCategories: ['Residence Hall', 'Academic Floor', 'Study Wing', 'Accessible Suite'],
    notificationPolicies: {
      operationalDigestEnabled: true,
      escalationHours: 24,
      allowStudentRoomChangeNotices: true,
    },
    userOnboardingPolicy: {
      allowPublicSelfSignup: false,
      requirePreRegistrationMatch: true,
      requireEmailVerification: false,
      allowedEmailDomains: [],
      defaultUserCategoryRoleId: 'role_student',
    },
    provisioningHistory: [
      {
        id: `prov_${Date.now().toString(36)}`,
        action: 'TENANT_INITIALIZED',
        actorId: 'platform_developer',
        actorName: 'Platform Governance',
        timestamp: nowIso,
        notes: `Provisioned tenant '${params.institutionName.trim()}' with slug /${resolvedSlug}.`,
      },
    ],
    version: 1,
    updatedAt: nowIso,
  };
}

/**
 * Authoritative runtime system configuration initializer.
 * Starts with zero fabricated operational records.
 */
export function createCleanSystemConfigurationState(): PlatformStateSnapshot {
  const firebaseProjectId =
    getRuntimeEnvVar('FIREBASE_PROJECT_ID') || getRuntimeEnvVar('FIREBASE_ADMIN_PROJECT_ID');
  const hasFirebaseEnv = Boolean(firebaseProjectId && !/^your[-_]/i.test(firebaseProjectId));
  const nowIso = new Date().toISOString();

  return {
    dataOrigin: 'AUTHORITATIVE_RUNTIME',
    platformIdentity: {
      internalPlatformId: 'plat_core_v1',
      productName: 'DORMEX',
      productTagline: 'Multi-Tenant Institutional Accommodation & Spatial Governance Architecture',
      logoMonogram: 'DX',
      faviconUrl: '/favicon.svg',
      loginPageTitle: 'Institutional Accommodation Portal',
      loginPageSubtitle: 'Sign in to your provisioned institution workspace or submit a formal institutional access request.',
      allowInstitutionalLoginBranding: true,
      emailSenderName: 'DORMEX Institutional Operations',
      emailFooterNotice: 'Transactional record issued by DORMEX Core (plat_core_v1).',
      customDomainPrimary:
        getRuntimeEnvVar('APP_URL') ||
        (getRuntimeEnvVar('NODE_ENV') === 'production' ? 'unconfigured-production-host' : 'localhost:3000'),
      updatedAt: nowIso,
      updatedBy: 'system_init',
      version: 1,
    },
    activeStorageProvider: 'local_transactional',
    storageCapabilities: buildRuntimeStorageCapabilities(),
    tenants: [],
    hierarchySchemas: [],
    campuses: [],
    orgUnits: [],
    roles: structuredClone(CANONICAL_ROLES),
    users: [],
    buildings: [],
    floors: [],
    rooms: [],
    seats: [],
    students: [],
    cycles: [],
    pools: [],
    waitingRoom: [],
    complaints: [],
    roomChanges: [],
    deputyActions: [],
    physicalContainmentEdges: [],
    orgMembershipEdges: [],
    reportingEdges: [],
    authorityEdges: [],
    occupancyEdges: [],
    floorPlanRevisions: [],
    hierarchyRevisions: [],
    activeEditors: [],
    institutionAccessRequests: [],
    platformRequests: [],
    githubWebhookEvents: [],
    supportAccessGrants: [],
    resourceGovernance: [],
    resourceAssignments: [],
    resourceSharingAgreements: [],
    savedFilterViews: [],
    policyNodes: [],
    onboardingTemplates: [],
    temporaryDelegations: [],
    policyVersions: [],
    allocationDecisions: [],
    penaltyCases: [],
    fieldDefinitions: [],
    identifierValidationProfiles: [],
    academicSessions: [],
    academicYearDefinitions: [],
    academicDepartments: [],
    studentCategories: [],
    hostelProfiles: [],
    allocationExceptions: [],
    allocationRounds: [],
    seedManifests: [],
    registrationPrograms: [],
    registrations: [],
    paymentSubmissions: [],
    paymentVerificationDecisions: [],
    platformApprovals: [],
    provisioningRuns: [],
    platformOperators: [],
    platformFeatureFlags: structuredClone(DEFAULT_PLATFORM_FEATURE_FLAGS),
    dbSnapshots: [],
    auditTrail: [],
    notifications: [],
    githubControlPlane: {
      connectedRepo: 'Removed (internal request desk active)',
      appInstallationId: 'Removed',
      activeBranch: 'main',
      allowedBranches: ['dev', 'staging', 'feature/*'],
      protectedBranches: ['main', 'production'],
      recentCommits: [],
      pullRequests: [],
      deploymentProfiles: [
        {
          id: 'dep_runtime_active',
          name: hasFirebaseEnv ? 'Firebase + Vercel Architecture Runtime' : 'Isolated Local Test Runtime',
          frontendHost:
            getRuntimeEnvVar('APP_URL') ||
            (getRuntimeEnvVar('NODE_ENV') === 'production' ? '' : 'http://localhost:3000'),
          backendHost: getRuntimeEnvVar('APP_URL')
            ? `${getRuntimeEnvVar('APP_URL')}/api`
            : getRuntimeEnvVar('NODE_ENV') === 'production'
              ? '/api'
              : 'http://localhost:3000/api',
          databaseProvider: hasFirebaseEnv
            ? 'Firebase (Firestore + RTDB + Auth)'
            : 'Isolated Local Transactional Engine',
          environment: getRuntimeEnvVar('NODE_ENV') === 'production' ? 'PRODUCTION' : 'LOCAL',
          healthStatus: 'HEALTHY',
        },
      ],
    },
  };
}

// ============================================================================
// ISOLATED AUTOMATED TEST FIXTURES (Strictly for `node:test` in engine.test.ts)
// ============================================================================

function buildTestBuildingTopology(
  tenantId: string,
  buildingId: string,
  buildingCode: string,
  gender: 'MALE' | 'FEMALE' | 'COED',
  floorsCount: number,
  roomsPerFloor: number,
  seatsPerRoom: number,
  occupiedSpecs: { roomIndex: number; floorNumber: number; seatLabel: string; studentId: string; allocId: string }[]
): { floors: FloorRecord[]; rooms: RoomRecord[]; seats: SeatRecord[] } {
  const floors: FloorRecord[] = [];
  const rooms: RoomRecord[] = [];
  const seats: SeatRecord[] = [];
  const seatLabels = ['A', 'B', 'C', 'D'];

  for (let f = 1; f <= floorsCount; f++) {
    const floorId = `flr_${buildingId}_${f}`;
    floors.push({
      id: floorId,
      tenantId,
      buildingId,
      floorNumber: f,
      label: f === 1 ? 'Ground Level (Floor 1)' : `Level ${f}`,
      wing: f % 2 === 0 ? 'North Courtyard Wing' : 'East Academic Wing',
    });

    for (let r = 1; r <= roomsPerFloor; r++) {
      const roomNumber = `${buildingCode}-${f}0${r}`;
      const roomId = `rm_${buildingId}_${f}0${r}`;
      const col = (r - 1) % 4;
      const row = Math.floor((r - 1) / 4);
      const svgBounds = {
        x: 36 + col * 180,
        y: 36 + row * 125,
        width: 156,
        height: 96,
      };

      let occupiedCount = 0;
      for (let s = 0; s < seatsPerRoom; s++) {
        const seatLabel = seatLabels[s] || `S${s + 1}`;
        const seatId = `seat_${buildingId}_${f}0${r}_${seatLabel}`;
        const occ = occupiedSpecs.find(
          (o) => o.floorNumber === f && o.roomIndex === r && o.seatLabel === seatLabel
        );
        if (occ) {
          occupiedCount += 1;
        }
        seats.push({
          id: seatId,
          tenantId,
          buildingId,
          floorId,
          roomId,
          roomNumber,
          seatLabel,
          status: occ ? 'OCCUPIED' : 'AVAILABLE',
          occupiedByStudentId: occ ? occ.studentId : null,
          allocationId: occ ? occ.allocId : null,
          features: s === 0 ? ['Window Desk', 'LAN Port'] : ['Aisle Study Desk', 'LAN Port'],
        });
      }

      rooms.push({
        id: roomId,
        tenantId,
        buildingId,
        floorId,
        floorNumber: f,
        roomNumber,
        capacity: seatsPerRoom,
        occupiedCount,
        genderRestriction: gender,
        roomType: seatsPerRoom === 1 ? 'SINGLE' : seatsPerRoom === 2 ? 'DOUBLE' : 'TRIPLE',
        status: 'OPERATIONAL',
        svgBounds,
      });
    }
  }

  return { floors, rooms, seats };
}

/**
 * Isolated test fixture generator used exclusively by automated tests (`src/domain/engine.test.ts`).
 * Marked with `dataOrigin: 'TEST_FIXTURE'` so the runtime repository never treats it as production data.
 */
export function createIsolatedTestFixtureState(): PlatformStateSnapshot {
  const aryabhatta = buildTestBuildingTopology(
    'tenant_nit_01',
    'bldg_aryabhatta',
    'ARY',
    'MALE',
    2,
    4,
    2,
    [
      { floorNumber: 1, roomIndex: 1, seatLabel: 'A', studentId: 'stu_nit_01', allocId: 'alloc_1001' },
      { floorNumber: 1, roomIndex: 1, seatLabel: 'B', studentId: 'stu_nit_02', allocId: 'alloc_1002' },
      { floorNumber: 1, roomIndex: 2, seatLabel: 'A', studentId: 'stu_nit_05', allocId: 'alloc_1005' },
    ]
  );

  const gargi = buildTestBuildingTopology(
    'tenant_nit_01',
    'bldg_gargi',
    'GRG',
    'FEMALE',
    2,
    4,
    2,
    [{ floorNumber: 1, roomIndex: 1, seatLabel: 'A', studentId: 'stu_nit_06', allocId: 'alloc_1006' }]
  );

  const kalam = buildTestBuildingTopology('tenant_nit_01', 'bldg_kalam', 'KLM', 'MALE', 2, 3, 2, []);
  const westlakeNorth = buildTestBuildingTopology('tenant_westlake_02', 'bldg_westlake_north', 'WLN', 'COED', 2, 3, 2, []);

  const allFloors = [...aryabhatta.floors, ...gargi.floors, ...kalam.floors, ...westlakeNorth.floors];
  const allRooms = [...aryabhatta.rooms, ...gargi.rooms, ...kalam.rooms, ...westlakeNorth.rooms];
  const allSeats = [...aryabhatta.seats, ...gargi.seats, ...kalam.seats, ...westlakeNorth.seats];

  const orgUnits: OrganizationalUnitNode[] = [
    { id: 'org_nit_root', tenantId: 'tenant_nit_01', unitType: 'INSTITUTION', name: 'National Institute of Technology', code: 'NIT-ROOT', parentId: null, linkedPhysicalTargetId: null, active: true },
    { id: 'org_nit_main_campus', tenantId: 'tenant_nit_01', unitType: 'CAMPUS', name: 'North Academic Campus', code: 'NAC', parentId: 'org_nit_root', linkedPhysicalTargetId: null, active: true },
    { id: 'org_nit_east_zone', tenantId: 'tenant_nit_01', unitType: 'HOSTEL_ZONE', name: 'East Residential Directorate', code: 'ERD', parentId: 'org_nit_main_campus', linkedPhysicalTargetId: null, active: true },
    { id: 'org_nit_bldg_ary', tenantId: 'tenant_nit_01', unitType: 'BUILDING', name: 'Aryabhatta Scholars Hall', code: 'ARY', parentId: 'org_nit_east_zone', linkedPhysicalTargetId: 'bldg_aryabhatta', active: true },
    { id: 'org_nit_bldg_grg', tenantId: 'tenant_nit_01', unitType: 'BUILDING', name: 'Gargi Honors Residence', code: 'GRG', parentId: 'org_nit_east_zone', linkedPhysicalTargetId: 'bldg_gargi', active: true },
    { id: 'org_nit_bldg_klm', tenantId: 'tenant_nit_01', unitType: 'BUILDING', name: 'Dr. A.P.J. Abdul Kalam Block', code: 'KLM', parentId: 'org_nit_east_zone', linkedPhysicalTargetId: 'bldg_kalam', active: true },
    { id: 'org_wl_root', tenantId: 'tenant_westlake_02', unitType: 'INSTITUTION', name: 'Westlake Collegiate University', code: 'WCU-ROOT', parentId: null, linkedPhysicalTargetId: null, active: true },
  ];

  const physicalContainmentEdges: PhysicalContainmentEdge[] = [];
  for (const flr of allFloors) {
    physicalContainmentEdges.push({
      id: `pce_bldg_flr_${flr.id}`,
      tenantId: flr.tenantId,
      parentType: 'BUILDING',
      parentId: flr.buildingId,
      childType: 'FLOOR',
      childId: flr.id,
      active: true,
    });
  }
  for (const rm of allRooms) {
    physicalContainmentEdges.push({
      id: `pce_flr_rm_${rm.id}`,
      tenantId: rm.tenantId,
      parentType: 'FLOOR',
      parentId: rm.floorId,
      childType: 'ROOM',
      childId: rm.id,
      active: true,
    });
  }
  for (const st of allSeats) {
    physicalContainmentEdges.push({
      id: `pce_rm_seat_${st.id}`,
      tenantId: st.tenantId,
      parentType: 'ROOM',
      parentId: st.roomId,
      childType: 'SEAT',
      childId: st.id,
      active: true,
    });
  }

  const orgMembershipEdges: OrganizationalMembershipEdge[] = [
    { id: 'ome_chief_01', tenantId: 'tenant_nit_01', orgUnitId: 'org_nit_root', memberUserId: 'usr_chief_01', membershipType: 'FACULTY_STAFF', active: true },
    { id: 'ome_office_01', tenantId: 'tenant_nit_01', orgUnitId: 'org_nit_east_zone', memberUserId: 'usr_office_01', membershipType: 'ADMINISTRATIVE_STAFF', active: true },
    { id: 'ome_warden_ary', tenantId: 'tenant_nit_01', orgUnitId: 'org_nit_bldg_ary', memberUserId: 'usr_warden_ary', membershipType: 'FACULTY_STAFF', active: true },
    { id: 'ome_deputy_ary', tenantId: 'tenant_nit_01', orgUnitId: 'org_nit_bldg_ary', memberUserId: 'usr_deputy_ary', membershipType: 'FACULTY_STAFF', active: true },
    { id: 'ome_warden_grg', tenantId: 'tenant_nit_01', orgUnitId: 'org_nit_bldg_grg', memberUserId: 'usr_warden_grg', membershipType: 'FACULTY_STAFF', active: true },
  ];

  const reportingEdges: ReportingRelationshipEdge[] = [
    { id: 'rep_deputy_to_warden_ary', tenantId: 'tenant_nit_01', subordinateUserId: 'usr_deputy_ary', supervisorUserId: 'usr_warden_ary', relationshipType: 'DIRECT_SUPERVISION', scopeBuildingId: 'bldg_aryabhatta', active: true, establishedAt: '2026-08-05T11:30:00.000Z' },
    { id: 'rep_warden_ary_to_chief', tenantId: 'tenant_nit_01', subordinateUserId: 'usr_warden_ary', supervisorUserId: 'usr_chief_01', relationshipType: 'EXECUTIVE_REPORTING', scopeBuildingId: 'bldg_aryabhatta', active: true, establishedAt: '2026-08-01T10:00:00.000Z' },
    { id: 'rep_warden_grg_to_chief', tenantId: 'tenant_nit_01', subordinateUserId: 'usr_warden_grg', supervisorUserId: 'usr_chief_01', relationshipType: 'EXECUTIVE_REPORTING', scopeBuildingId: 'bldg_gargi', active: true, establishedAt: '2026-08-01T10:15:00.000Z' },
  ];

  const authorityEdges: AuthorityAssignmentEdge[] = [
    { id: 'auth_chief_01', tenantId: 'tenant_nit_01', principalUserId: 'usr_chief_01', internalRoleId: 'role_chief_warden', scopeType: 'INSTITUTION', scopeTargetId: 'tenant_nit_01', delegatedByUserId: null, active: true, grantedAt: '2026-01-10T09:00:00.000Z', revokedAt: null },
    { id: 'auth_warden_ary', tenantId: 'tenant_nit_01', principalUserId: 'usr_warden_ary', internalRoleId: 'role_warden', scopeType: 'BUILDING', scopeTargetId: 'bldg_aryabhatta', delegatedByUserId: 'usr_chief_01', active: true, grantedAt: '2026-08-01T10:00:00.000Z', revokedAt: null },
    { id: 'auth_deputy_ary', tenantId: 'tenant_nit_01', principalUserId: 'usr_deputy_ary', internalRoleId: 'role_deputy_warden', scopeType: 'BUILDING', scopeTargetId: 'bldg_aryabhatta', delegatedByUserId: 'usr_warden_ary', active: true, grantedAt: '2026-08-05T11:30:00.000Z', revokedAt: null },
    { id: 'auth_warden_grg', tenantId: 'tenant_nit_01', principalUserId: 'usr_warden_grg', internalRoleId: 'role_warden', scopeType: 'BUILDING', scopeTargetId: 'bldg_gargi', delegatedByUserId: 'usr_chief_01', active: true, grantedAt: '2026-08-01T10:15:00.000Z', revokedAt: null },
    { id: 'auth_office_01', tenantId: 'tenant_nit_01', principalUserId: 'usr_office_01', internalRoleId: 'role_hostel_office', scopeType: 'INSTITUTION', scopeTargetId: 'tenant_nit_01', delegatedByUserId: 'usr_chief_01', active: true, grantedAt: '2026-01-15T09:00:00.000Z', revokedAt: null },
  ];

  const occupancyEdges: ResourceOccupancyEdge[] = allSeats
    .filter((s) => s.status === 'OCCUPIED' && s.occupiedByStudentId)
    .map((s) => ({
      id: `occ_${s.id}`,
      tenantId: s.tenantId,
      studentId: s.occupiedByStudentId!,
      seatId: s.id,
      roomId: s.roomId,
      buildingId: s.buildingId,
      cycleId: s.tenantId === 'tenant_nit_01' ? 'cyc_nit_2026_autumn' : 'cyc_wl_2026',
      occupancyStatus: 'ACTIVE_OCCUPANT',
      assignedAt: '2026-11-18T11:20:00.000Z',
      releasedAt: null,
    }));

  return {
    dataOrigin: 'TEST_FIXTURE',
    platformIdentity: {
      internalPlatformId: 'plat_core_v1',
      productName: 'DORMEX',
      productTagline: 'Multi-Tenant Institutional Accommodation & Hostel Operations Engine',
      logoMonogram: 'DX',
      faviconUrl: '/favicon.svg',
      loginPageTitle: 'Institutional Accommodation Portal',
      loginPageSubtitle: 'Sign in with your verified institutional identity or registration credentials',
      allowInstitutionalLoginBranding: true,
      emailSenderName: 'DORMEX Platform Operations',
      emailFooterNotice: 'Powered by DORMEX Core Architecture (Internal ID: plat_core_v1)',
      customDomainPrimary: 'platform.dormex.io',
      updatedAt: '2026-12-06T08:00:00.000Z',
      updatedBy: 'usr_dev_01',
      version: 3,
    },
    activeStorageProvider: 'local_transactional',
    storageCapabilities: [
      {
        provider: 'firebase',
        displayName: 'Firebase (Cloud Firestore + Realtime Database + Authentication)',
        supportsAcidTransactions: true,
        supportsRowOrDocLocking: true,
        supportsUniqueConstraints: true,
        supportsConcurrentProductionAllocation: false,
        supportsReversibleMigrations: true,
        supportsAtomicRevisionPublishing: false,
        connectionStatus: 'STANDBY_ADAPTER',
        activeReplicaSetOrPool: 'firebase-spark-client-sdk',
        schemaVersion: '20261222_005',
      },
      {
        provider: 'local_transactional',
        displayName: 'Isolated Test WAL Engine',
        supportsAcidTransactions: true,
        supportsRowOrDocLocking: true,
        supportsUniqueConstraints: true,
        supportsConcurrentProductionAllocation: true,
        supportsReversibleMigrations: true,
        supportsAtomicRevisionPublishing: true,
        connectionStatus: 'CONNECTED',
        activeReplicaSetOrPool: 'fs-mutex-wal-test',
        schemaVersion: '20261207_004',
      },
      {
        provider: 'json',
        displayName: 'JSON Snapshot Interchange (Import/Export/Backup Only)',
        supportsAcidTransactions: false,
        supportsRowOrDocLocking: false,
        supportsUniqueConstraints: false,
        supportsConcurrentProductionAllocation: false,
        supportsReversibleMigrations: false,
        supportsAtomicRevisionPublishing: false,
        connectionStatus: 'LOCAL_PORTABLE',
        activeReplicaSetOrPool: 'single-file-interchange',
        schemaVersion: '20261207_004',
      },
    ],
    tenants: [
      createDefaultTenantConfig({
        tenantId: 'tenant_nit_01',
        institutionName: 'National Institute of Technology',
        systemDisplayName: 'NIT Residence Central',
        institutionLogoText: 'NIT',
      }),
      createDefaultTenantConfig({
        tenantId: 'tenant_westlake_02',
        institutionName: 'Westlake Collegiate University',
        systemDisplayName: 'Westlake Campus Living',
        institutionLogoText: 'WCU',
      }),
    ],
    hierarchySchemas: [
      createDefaultHierarchySchema('tenant_nit_01'),
      createDefaultHierarchySchema('tenant_westlake_02'),
    ],
    campuses: [
      {
        id: 'cmp_nit_north',
        tenantId: 'tenant_nit_01',
        code: 'NAC',
        name: 'North Academic Campus',
        orgUnitId: 'org_nit_root',
        active: true,
        version: 1,
        createdAt: '2026-01-10T09:00:00.000Z',
        updatedAt: '2026-01-10T09:00:00.000Z',
      },
      {
        id: 'cmp_nit_east',
        tenantId: 'tenant_nit_01',
        code: 'ERA',
        name: 'East Research Annex',
        orgUnitId: 'org_nit_root',
        active: true,
        version: 1,
        createdAt: '2026-01-10T09:00:00.000Z',
        updatedAt: '2026-01-10T09:00:00.000Z',
      },
      {
        id: 'cmp_wl_lake',
        tenantId: 'tenant_westlake_02',
        code: 'LQD',
        name: 'Lakeside Quadrangle',
        orgUnitId: 'org_wl_root',
        active: true,
        version: 1,
        createdAt: '2026-02-01T09:00:00.000Z',
        updatedAt: '2026-02-01T09:00:00.000Z',
      },
    ],
    orgUnits,
    roles: structuredClone(CANONICAL_ROLES),
    users: [
      {
        id: 'usr_chief_01',
        tenantId: 'tenant_nit_01',
        name: 'Prof. Raghavan Iyer',
        email: 'chief.warden@nit.edu',
        internalRoleId: 'role_chief_warden',
        canonicalRole: 'CHIEF_WARDEN',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'SYSTEM_GOVERNANCE',
        appointedAt: '2026-01-10T09:00:00.000Z',
      },
      {
        id: 'usr_warden_ary',
        tenantId: 'tenant_nit_01',
        name: 'Dr. Vikramaditya Menon',
        email: 'v.menon@nit.edu',
        internalRoleId: 'role_warden',
        canonicalRole: 'WARDEN',
        assignedBuildingId: 'bldg_aryabhatta',
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'usr_chief_01',
        appointedAt: '2026-08-01T10:00:00.000Z',
      },
      {
        id: 'usr_deputy_ary',
        tenantId: 'tenant_nit_01',
        name: 'Mr. Ashwin Kulkarni',
        email: 'a.kulkarni@nit.edu',
        internalRoleId: 'role_deputy_warden',
        canonicalRole: 'DEPUTY_WARDEN',
        assignedBuildingId: 'bldg_aryabhatta',
        supervisingWardenId: 'usr_warden_ary',
        studentId: null,
        active: true,
        appointedBy: 'usr_warden_ary',
        appointedAt: '2026-08-05T11:30:00.000Z',
      },
      {
        id: 'usr_warden_grg',
        tenantId: 'tenant_nit_01',
        name: 'Dr. Sunanda Sen',
        email: 's.sen@nit.edu',
        internalRoleId: 'role_warden',
        canonicalRole: 'WARDEN',
        assignedBuildingId: 'bldg_gargi',
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'usr_chief_01',
        appointedAt: '2026-08-01T10:15:00.000Z',
      },
      {
        id: 'usr_office_01',
        tenantId: 'tenant_nit_01',
        name: 'Ms. Meenakshi Nair (Hostel Office)',
        email: 'hostel.office@nit.edu',
        internalRoleId: 'role_hostel_office',
        canonicalRole: 'HOSTEL_OFFICE',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'usr_chief_01',
        appointedAt: '2026-01-15T09:00:00.000Z',
      },
      {
        id: 'usr_stu_03',
        tenantId: 'tenant_nit_01',
        name: 'Aarav Sharma',
        email: 'aarav.sharma@student.nit.edu',
        registrationNumber: 'NIT2026CS03',
        internalRoleId: 'role_student',
        canonicalRole: 'STUDENT',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: 'stu_nit_03',
        active: true,
        appointedBy: null,
        appointedAt: '2026-09-01T08:00:00.000Z',
      },
      {
        id: 'usr_stu_01',
        tenantId: 'tenant_nit_01',
        name: 'Rohan Deshmukh',
        email: 'rohan.deshmukh@student.nit.edu',
        registrationNumber: 'NIT2026CS01',
        internalRoleId: 'role_student',
        canonicalRole: 'STUDENT',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: 'stu_nit_01',
        active: true,
        appointedBy: null,
        appointedAt: '2026-09-01T08:00:00.000Z',
      },
      {
        id: 'usr_dev_01',
        tenantId: '__PLATFORM__',
        name: 'Siddharth Rao (Platform SRE)',
        email: 'sre@dormex.io',
        internalRoleId: 'role_developer_observer',
        canonicalRole: 'DEVELOPER_OBSERVER',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'SYSTEM_GOVERNANCE',
        appointedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'usr_westlake_chief',
        tenantId: 'tenant_westlake_02',
        name: 'Dean Eleanor Vance',
        email: 'e.vance@westlake.edu',
        internalRoleId: 'role_chief_warden',
        canonicalRole: 'CHIEF_WARDEN',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: null,
        active: true,
        appointedBy: 'SYSTEM_GOVERNANCE',
        appointedAt: '2026-02-01T09:00:00.000Z',
      },
    ],
    buildings: [
      {
        id: 'bldg_aryabhatta',
        tenantId: 'tenant_nit_01',
        code: 'ARY',
        name: 'Aryabhatta Scholars Hall',
        campusName: 'North Academic Campus',
        genderPolicy: 'MALE',
        lifecycleState: 'ACTIVE',
        proposedByUserId: 'usr_office_01',
        approvedByUserId: 'usr_chief_01',
        decisionReason: 'Structural safety, IoT locks, and 16-seat inventory verified for Autumn 2026.',
        assignedWardenId: 'usr_warden_ary',
        assignedDeputyWardenId: 'usr_deputy_ary',
        totalFloors: 2,
        totalRooms: 8,
        totalPhysicalSeats: 16,
        occupiedSeats: 3,
        floorPlanSvgType: 'COURTYARD_WING',
        createdAt: '2026-07-10T10:00:00.000Z',
        updatedAt: '2026-11-01T14:00:00.000Z',
      },
      {
        id: 'bldg_gargi',
        tenantId: 'tenant_nit_01',
        code: 'GRG',
        name: 'Gargi Honors Residence',
        campusName: 'North Academic Campus',
        genderPolicy: 'FEMALE',
        lifecycleState: 'ACTIVE',
        proposedByUserId: 'usr_office_01',
        approvedByUserId: 'usr_chief_01',
        decisionReason: 'Approved and activated for female merit and general pools.',
        assignedWardenId: 'usr_warden_grg',
        assignedDeputyWardenId: null,
        totalFloors: 2,
        totalRooms: 8,
        totalPhysicalSeats: 16,
        occupiedSeats: 1,
        floorPlanSvgType: 'LINEAR_CORRIDOR',
        createdAt: '2026-07-12T10:00:00.000Z',
        updatedAt: '2026-11-01T14:30:00.000Z',
      },
      {
        id: 'bldg_kalam',
        tenantId: 'tenant_nit_01',
        code: 'KLM',
        name: 'Dr. A.P.J. Abdul Kalam Block',
        campusName: 'East Research Annex',
        genderPolicy: 'MALE',
        lifecycleState: 'SUBMITTED',
        proposedByUserId: 'usr_office_01',
        approvedByUserId: null,
        decisionReason: 'Submitted by Hostel Office; awaiting Chief Warden executive approval and activation.',
        assignedWardenId: null,
        assignedDeputyWardenId: null,
        totalFloors: 2,
        totalRooms: 6,
        totalPhysicalSeats: 12,
        occupiedSeats: 0,
        floorPlanSvgType: 'TOWER_QUAD',
        createdAt: '2026-11-28T09:30:00.000Z',
        updatedAt: '2026-12-02T16:10:00.000Z',
      },
      {
        id: 'bldg_westlake_north',
        tenantId: 'tenant_westlake_02',
        code: 'WLN',
        name: 'Westlake Founders House',
        campusName: 'Lakeside Quadrangle',
        genderPolicy: 'COED',
        lifecycleState: 'ACTIVE',
        proposedByUserId: 'usr_westlake_chief',
        approvedByUserId: 'usr_westlake_chief',
        decisionReason: 'Active co-ed residential college.',
        assignedWardenId: null,
        assignedDeputyWardenId: null,
        totalFloors: 2,
        totalRooms: 6,
        totalPhysicalSeats: 12,
        occupiedSeats: 0,
        floorPlanSvgType: 'COURTYARD_WING',
        createdAt: '2026-08-01T09:00:00.000Z',
        updatedAt: '2026-09-01T09:00:00.000Z',
      },
    ],
    floors: allFloors,
    rooms: allRooms,
    seats: allSeats,
    students: [
      {
        id: 'stu_nit_01',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_01',
        registrationNumber: 'NIT2026CS01',
        fullName: 'Rohan Deshmukh',
        email: 'rohan.deshmukh@student.nit.edu',
        department: 'Computer Science & Engineering',
        academicYear: 3,
        gender: 'MALE',
        cgpa: 9.42,
        distanceKm: 640,
        quotaCategory: 'MERIT_SCHOLAR',
        assignedPriorityRank: 1,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'Verified merit scholar + outstation distance > 500km.',
        preferredPool: 'MERIT',
        wishlistRoomNumbers: ['ARY-101', 'ARY-102'],
        invitedRoommateStudentId: 'stu_nit_02',
        allocatedSeatId: 'seat_bldg_aryabhatta_101_A',
        allocatedRoomId: 'rm_bldg_aryabhatta_101',
        allocatedBuildingId: 'bldg_aryabhatta',
        allocationConfirmedAt: '2026-11-18T11:20:00.000Z',
        feeTotalAmount: 42000,
        feePaidAmount: 42000,
        feeCleared: true,
        keyStatus: 'RECEIVED',
        checkInCompleted: true,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [
          {
            id: 'hist_01',
            action: 'INITIAL_ALLOCATION',
            buildingName: 'Aryabhatta Scholars Hall',
            roomNumber: 'ARY-101',
            seatLabel: 'A',
            timestamp: '2026-11-18T11:20:00.000Z',
            notes: 'Confirmed under Priority Window (Merit Rank #1)',
          },
        ],
      },
      {
        id: 'stu_nit_02',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_02',
        registrationNumber: 'NIT2026CS02',
        fullName: 'Karthik Subramanian',
        email: 'karthik.s@student.nit.edu',
        department: 'Computer Science & Engineering',
        academicYear: 3,
        gender: 'MALE',
        cgpa: 8.85,
        distanceKm: 410,
        quotaCategory: 'GENERAL',
        assignedPriorityRank: null,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'Standard eligibility verified.',
        preferredPool: 'GENERAL',
        wishlistRoomNumbers: ['ARY-101'],
        invitedRoommateStudentId: 'stu_nit_01',
        allocatedSeatId: 'seat_bldg_aryabhatta_101_B',
        allocatedRoomId: 'rm_bldg_aryabhatta_101',
        allocatedBuildingId: 'bldg_aryabhatta',
        allocationConfirmedAt: '2026-11-19T14:05:00.000Z',
        feeTotalAmount: 42000,
        feePaidAmount: 42000,
        feeCleared: true,
        keyStatus: 'RECEIVED',
        checkInCompleted: true,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      },
      {
        id: 'stu_nit_03',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_03',
        registrationNumber: 'NIT2026CS03',
        fullName: 'Aarav Sharma',
        email: 'aarav.sharma@student.nit.edu',
        department: 'Electronics & Communication',
        academicYear: 2,
        gender: 'MALE',
        cgpa: 9.15,
        distanceKm: 820,
        quotaCategory: 'GENERAL',
        assignedPriorityRank: null,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'All documents verified. Active waiting-room turn granted.',
        preferredPool: 'GENERAL',
        wishlistRoomNumbers: ['ARY-102', 'ARY-103'],
        invitedRoommateStudentId: 'stu_nit_04',
        allocatedSeatId: null,
        allocatedRoomId: null,
        allocatedBuildingId: null,
        allocationConfirmedAt: null,
        feeTotalAmount: 42000,
        feePaidAmount: 42000,
        feeCleared: true,
        keyStatus: 'NOT_READY',
        checkInCompleted: false,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      },
      {
        id: 'stu_nit_04',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_04',
        registrationNumber: 'NIT2026ME04',
        fullName: 'Devansh Verma',
        email: 'devansh.v@student.nit.edu',
        department: 'Mechanical Engineering',
        academicYear: 2,
        gender: 'MALE',
        cgpa: 8.64,
        distanceKm: 530,
        quotaCategory: 'GENERAL',
        assignedPriorityRank: null,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'Eligible and queued in GENERAL waiting room.',
        preferredPool: 'GENERAL',
        wishlistRoomNumbers: ['ARY-102', 'ARY-104'],
        invitedRoommateStudentId: 'stu_nit_03',
        allocatedSeatId: null,
        allocatedRoomId: null,
        allocatedBuildingId: null,
        allocationConfirmedAt: null,
        feeTotalAmount: 42000,
        feePaidAmount: 21000,
        feeCleared: false,
        keyStatus: 'NOT_READY',
        checkInCompleted: false,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      },
      {
        id: 'stu_nit_05',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_05',
        registrationNumber: 'NIT2026EE05',
        fullName: 'Pranav Kulkarni',
        email: 'pranav.k@student.nit.edu',
        department: 'Electrical Engineering',
        academicYear: 4,
        gender: 'MALE',
        cgpa: 9.6,
        distanceKm: 390,
        quotaCategory: 'ACCESSIBILITY_PRIORITY',
        assignedPriorityRank: 2,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'Ground-floor accessibility priority verified.',
        preferredPool: 'MERIT',
        wishlistRoomNumbers: ['ARY-102'],
        invitedRoommateStudentId: null,
        allocatedSeatId: 'seat_bldg_aryabhatta_102_A',
        allocatedRoomId: 'rm_bldg_aryabhatta_102',
        allocatedBuildingId: 'bldg_aryabhatta',
        allocationConfirmedAt: '2026-11-18T12:10:00.000Z',
        feeTotalAmount: 42000,
        feePaidAmount: 42000,
        feeCleared: true,
        keyStatus: 'DISPATCHED',
        checkInCompleted: false,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      },
      {
        id: 'stu_nit_06',
        tenantId: 'tenant_nit_01',
        userId: 'usr_stu_06',
        registrationNumber: 'NIT2026CS06',
        fullName: 'Ananya Chatterjee',
        email: 'ananya.c@student.nit.edu',
        department: 'Computer Science & Engineering',
        academicYear: 3,
        gender: 'FEMALE',
        cgpa: 9.55,
        distanceKm: 910,
        quotaCategory: 'MERIT_SCHOLAR',
        assignedPriorityRank: 3,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: 'Verified merit scholar.',
        preferredPool: 'MERIT',
        wishlistRoomNumbers: ['GRG-101'],
        invitedRoommateStudentId: null,
        allocatedSeatId: 'seat_bldg_gargi_101_A',
        allocatedRoomId: 'rm_bldg_gargi_101',
        allocatedBuildingId: 'bldg_gargi',
        allocationConfirmedAt: '2026-11-19T09:30:00.000Z',
        feeTotalAmount: 42000,
        feePaidAmount: 42000,
        feeCleared: true,
        keyStatus: 'RECEIVED',
        checkInCompleted: true,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      },
    ],
    cycles: [
      {
        id: 'cyc_nit_2026_autumn',
        tenantId: 'tenant_nit_01',
        name: 'Autumn 2026 Residential Admission Cycle',
        academicSession: '2026-2027',
        status: 'ACTIVE',
        maxTotalAdmissions: 20,
        standardCapBeforeRelease: 15,
        reservedPriorityPlaces: 5,
        priorityWindowOpen: true,
        priorityWindowClosesAt: '2026-12-15T18:00:00.000Z',
        admittedStandardCount: 2,
        admittedPriorityCount: 2,
        totalAdmittedCount: 4,
      },
    ],
    pools: [
      {
        id: 'pool_nit_general',
        cycleId: 'cyc_nit_2026_autumn',
        tenantId: 'tenant_nit_01',
        poolCode: 'GENERAL',
        name: 'General Residential Pool',
        active: true,
        activeTurnStudentId: 'stu_nit_03',
        turnStartedAt: '2026-12-06T07:50:00.000Z',
        turnExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        turnDurationSeconds: 900,
      },
      {
        id: 'pool_nit_merit',
        cycleId: 'cyc_nit_2026_autumn',
        tenantId: 'tenant_nit_01',
        poolCode: 'MERIT',
        name: 'Merit & Priority Honours Pool',
        active: true,
        activeTurnStudentId: null,
        turnStartedAt: null,
        turnExpiresAt: null,
        turnDurationSeconds: 900,
      },
    ],
    waitingRoom: [
      {
        id: 'wr_nit_01',
        tenantId: 'tenant_nit_01',
        cycleId: 'cyc_nit_2026_autumn',
        poolCode: 'GENERAL',
        studentId: 'stu_nit_03',
        studentName: 'Aarav Sharma',
        registrationNumber: 'NIT2026CS03',
        isPriorityQualified: false,
        deterministicRankScore: 892,
        queuePosition: 1,
        status: 'ACTIVE_TURN',
        joinedAt: '2026-12-01T10:00:00.000Z',
        turnAssignedAt: '2026-12-06T07:50:00.000Z',
        turnExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        confirmedSeatId: null,
      },
      {
        id: 'wr_nit_02',
        tenantId: 'tenant_nit_01',
        cycleId: 'cyc_nit_2026_autumn',
        poolCode: 'GENERAL',
        studentId: 'stu_nit_04',
        studentName: 'Devansh Verma',
        registrationNumber: 'NIT2026ME04',
        isPriorityQualified: false,
        deterministicRankScore: 841,
        queuePosition: 2,
        status: 'WAITING',
        joinedAt: '2026-12-01T10:05:00.000Z',
        turnAssignedAt: null,
        turnExpiresAt: null,
        confirmedSeatId: null,
      },
    ],
    complaints: [],
    roomChanges: [
      {
        id: 'rc_nit_01',
        tenantId: 'tenant_nit_01',
        studentId: 'stu_nit_01',
        studentName: 'Rohan Deshmukh',
        currentBuildingId: 'bldg_aryabhatta',
        currentSeatId: 'seat_bldg_aryabhatta_101_A',
        currentRoomNumber: 'ARY-101',
        targetBuildingId: 'bldg_aryabhatta',
        targetSeatId: 'seat_bldg_aryabhatta_201_A',
        targetRoomNumber: 'ARY-201',
        reason: 'Requesting quiet 2nd floor study wing room.',
        status: 'PENDING',
        reviewedByUserId: null,
        decisionNotes: null,
        createdAt: '2026-12-05T11:00:00.000Z',
        decidedAt: null,
      },
    ],
    deputyActions: [
      {
        id: 'dep_act_01',
        tenantId: 'tenant_nit_01',
        buildingId: 'bldg_aryabhatta',
        deputyUserId: 'usr_deputy_ary',
        deputyName: 'Mr. Ashwin Kulkarni',
        supervisingWardenId: 'usr_warden_ary',
        actionType: 'ROOM_INSPECTION_HOLD',
        targetResourceId: 'rm_bldg_aryabhatta_104',
        summary: 'Temporary inspection hold placed on ARY-104 due to window latch repair.',
        originalOutcome: 'HOLD_APPLIED_BY_DEPUTY',
        status: 'ACTIVE',
        overriddenByWardenId: null,
        overrideReason: null,
        overrideOutcome: null,
        createdAt: '2026-12-05T15:00:00.000Z',
        reviewedAt: null,
      },
    ],
    physicalContainmentEdges,
    orgMembershipEdges,
    reportingEdges,
    authorityEdges,
    occupancyEdges,
    floorPlanRevisions: [],
    hierarchyRevisions: [],
    activeEditors: [],
    registrationPrograms: [],
    registrations: [],
    paymentSubmissions: [],
    paymentVerificationDecisions: [],
    platformApprovals: [],
    provisioningRuns: [],
    platformOperators: [],
    platformFeatureFlags: structuredClone(DEFAULT_PLATFORM_FEATURE_FLAGS),
    auditTrail: [],
    notifications: [],
    githubControlPlane: {
      connectedRepo: 'test-org/dormex-core',
      appInstallationId: 'gh_app_test',
      activeBranch: 'dev',
      allowedBranches: ['dev', 'staging', 'feature/*'],
      protectedBranches: ['main', 'production'],
      recentCommits: [],
      pullRequests: [],
      deploymentProfiles: [],
    },
  };
}

/**
 * Alias preserved strictly for automated test suites (`src/domain/engine.test.ts`).
 */
export const createInitialPlatformState = createIsolatedTestFixtureState;
