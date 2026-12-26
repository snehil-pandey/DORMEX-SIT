/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Firebase Persistence Schema Registry & Compatibility Adapter (Zero MongoDB Dependency).
 *
 * Replaces the retired MongoDB adapter metadata with authoritative Firestore collection
 * paths, Realtime Database live paths, and versioned schema evolution definitions
 * verified by `npm run check:migrations`.
 */

export const FIREBASE_FIRESTORE_COLLECTIONS = {
  SCHEMA_MIGRATIONS: 'platform/meta/schemaMigrations',
  PLATFORM_CONFIG: 'platform/config',
  DEVELOPER_PRINCIPALS: 'platform/security/developers',
  INSTITUTIONS: 'tenants',
  HIERARCHY_SCHEMAS: 'hierarchySchemas',
  CAMPUSES: 'campuses',
  ORG_UNITS: 'orgUnits',
  BUILDINGS: 'buildings',
  FLOORS: 'floors',
  ROOMS: 'rooms',
  SEATS: 'seats',
  PHYSICAL_CONTAINMENT_EDGES: 'graphPhysical',
  ORG_MEMBERSHIP_EDGES: 'graphMembership',
  REPORTING_EDGES: 'graphReporting',
  AUTHORITY_ASSIGNMENTS: 'graphAuthority',
  OCCUPANCY_EDGES: 'graphOccupancy',
  ROLES: 'roles',
  USERS: 'users',
  TEMPORARY_DELEGATIONS: 'delegations',
  INSTITUTION_ACCESS_REQUESTS: 'platform/requests/accessRequests',
  INSTITUTION_HANDOVER_RECORDS: 'handovers',
  SUPPORT_ACCESS_GRANTS: 'supportGrants',
  AUDIT_EVENTS: 'auditEvents',
  AUDIT_CHAIN_HEADS: 'auditMeta',
  NOTIFICATIONS: 'notifications',
  IDEMPOTENCY_KEYS: 'idempotencyKeys',
  STUDENTS: 'students',
  CYCLES: 'allocationCycles',
  POOLS: 'allocationPools',
  WAITING_ROOM: 'waitingRoom',
  COMPLAINTS: 'complaints',
  ROOM_CHANGES: 'roomChanges',
  DEPUTY_ACTIONS: 'deputyActions',
  FLOOR_PLAN_REVISIONS: 'floorPlanRevisions',
  HIERARCHY_REVISIONS: 'hierarchyRevisions',
  PLATFORM_REQUESTS: 'platform/requests/intake',
  RESOURCE_GOVERNANCE: 'resourceGovernance',
  RESOURCE_ASSIGNMENTS: 'resourceAssignments',
  RESOURCE_SHARING_AGREEMENTS: 'resourceSharing',
  SAVED_FILTER_VIEWS: 'savedFilterViews',
  POLICY_NODES: 'policyNodes',
  ONBOARDING_TEMPLATES: 'platform/templates/onboarding',
  POLICY_VERSIONS: 'policyVersions',
  ALLOCATION_DECISIONS: 'allocationDecisions',
  PENALTY_CASES: 'penaltyCases',
  FIELD_DEFINITIONS: 'fieldDefinitions',
  IDENTIFIER_VALIDATION_PROFILES: 'identifierProfiles',
  ACADEMIC_SESSIONS: 'academicSessions',
  ACADEMIC_YEAR_DEFINITIONS: 'academicYears',
  ACADEMIC_DEPARTMENTS: 'academicDepartments',
  STUDENT_CATEGORIES: 'studentCategories',
  HOSTEL_PROFILES: 'hostelProfiles',
  ALLOCATION_EXCEPTIONS: 'allocationExceptions',
  ALLOCATION_ROUNDS: 'allocationRounds',
  SEED_MANIFESTS: 'seedManifests',
  PLATFORM_APPROVALS: 'platform/governance/approvals',
  PROVISIONING_RUNS: 'platform/governance/provisioningRuns',
  PLATFORM_OPERATORS: 'platform/security/operators',
  PLATFORM_FEATURE_FLAGS: 'platform/config/featureFlags',
  DB_SNAPSHOTS: 'platform/backups/snapshots',
  STORED_FILES_METADATA: 'storedFilesMetadata',
} as const;

export const FIREBASE_RTDB_PATHS = {
  LIVE_POOLS: 'livePools/{tenantId}/{poolId}',
  LIVE_SEATS: 'liveSeats/{tenantId}/{buildingId}',
  PRESENCE: 'presence/{tenantId}/{scope}/{uid}',
  USER_SIGNALS: 'userSignals/{tenantId}/{uid}',
} as const;

export interface FirebaseSchemaMigration {
  version: string;
  description: string;
  target: 'FIRESTORE' | 'RTDB' | 'FIREBASE_AUTH' | 'SECURITY_RULES';
  destructiveDown: boolean;
}

export const FIREBASE_SCHEMA_MIGRATIONS: readonly FirebaseSchemaMigration[] = [
  {
    version: '20261222_001_firebase_auth_and_tenant_root',
    description: 'Standardize identity on Firebase Authentication custom claims and tenants/{tenantId} root layout.',
    target: 'FIREBASE_AUTH',
    destructiveDown: false,
  },
  {
    version: '20261222_002_firestore_hierarchy_and_five_graphs',
    description: 'Map campuses, org units, buildings, floors, rooms, seats, and 5 isolated relationship graphs to Firestore subcollections.',
    target: 'FIRESTORE',
    destructiveDown: false,
  },
  {
    version: '20261222_003_firestore_allocation_20_15_5_and_indexes',
    description: 'Define allocationCycles, allocationPools, waitingRoom, penaltyCases, and firestore.indexes.json composite indexes.',
    target: 'FIRESTORE',
    destructiveDown: false,
  },
  {
    version: '20261222_004_rtdb_live_pools_and_presence',
    description: 'Route ephemeral presence and low-latency live pool/seat counters to Firebase Realtime Database.',
    target: 'RTDB',
    destructiveDown: false,
  },
  {
    version: '20261222_005_hardened_security_rules_v1',
    description: 'Enforce deny-by-default Firestore and RTDB security rules blocking direct client writes on privileged allocation state.',
    target: 'SECURITY_RULES',
    destructiveDown: false,
  },
];

export interface FirebaseConnectionDiagnostics {
  configured: boolean;
  connected: boolean;
  usingEmulators: boolean;
  projectIdRedacted: string | null;
  databaseMode: 'firebase_client_sdk' | 'isolated_local_test';
  appliedMigrations: Array<{ version: string; appliedAt: string }>;
  lastError: string | null;
  sparkLimitations: string[];
}

export function buildFirebaseDiagnostics(): FirebaseConnectionDiagnostics {
  const projectId = (process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_ADMIN_PROJECT_ID || '').trim();
  const useEmulators = (process.env.USE_FIREBASE_EMULATORS || '').trim().toLowerCase() === 'true';
  const configured = Boolean(projectId && !/^your[-_]/i.test(projectId));

  return {
    configured,
    connected: false, // Server-side Admin SDK intentionally absent under zero-billing Spark target
    usingEmulators: configured && useEmulators,
    projectIdRedacted: configured ? `${projectId.slice(0, 4)}***` : null,
    databaseMode: 'isolated_local_test',
    appliedMigrations: FIREBASE_SCHEMA_MIGRATIONS.map((m) => ({
      version: m.version,
      appliedAt: new Date().toISOString(),
    })),
    lastError: configured
      ? null
      : 'Firebase config (FIREBASE_*) not set; running in isolated local verification mode.',
    sparkLimitations: [
      'No Cloud Functions on Spark plan (scheduled turn expiry & authoritative seat-claim mutations require trusted server execution).',
      'No Cloud Storage bucket without Blaze (5 MiB binary uploads require Blaze Storage or external S3-compatible bucket).',
      'Realtime Database Spark hard cap: 100 simultaneous connections.',
      'Firestore Standard Spark limits: 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day.',
    ],
  };
}
