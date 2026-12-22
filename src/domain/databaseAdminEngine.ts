/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * First-Class Database Administration Engine for DORMEX Platform Control Plane (/dev/database).
 *
 * Architectural & Security Invariants:
 * 1. Backed strictly by live MongoDB Atlas (`MongoStorageAdapter`) when connected, with full
 *    domain snapshot parity in isolated test repositories.
 * 2. Never exposes raw connection URIs, passwords, scrypt hashes, session tokens, CSRF secrets,
 *    or snapshot serialized payloads inside normal list/read views.
 * 3. Protected security & immutable ledger collections (`dormex_audit_events`, `dormex_audit_chain_heads`,
 *    `dormex_schema_migrations`, `dormex_user_credentials`, `dormex_sessions`, `dormex_developer_principals`,
 *    `dormex_password_recovery_tokens`, `dormex_auth_rate_limits`) reject creates/updates/deletes
 *    with HTTP 403 `PROTECTED_LEDGER_IMMUTABLE`.
 * 4. Rejects NoSQL injection operators (`$where`, `$function`, `$accumulator`, `$expr`, `$out`, `$merge`),
 *    blocks cross-tenant document movement (`403 CROSS_TENANT_MOVE_FORBIDDEN`), protects occupied
 *    rooms/seats (`409 ACTIVE_OCCUPANCY_CONFLICT`), and protects the last active Platform/Institution Owner.
 * 5. Every mutation & snapshot restore runs atomically inside `repository.executeTransaction(...)`
 *    and appends a redacted `DATA_GOVERNANCE` audit event.
 */

import crypto from 'crypto';
import type { Db, Document } from 'mongodb';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { DistributedJobQueueService } from './jobQueue';
import { COLLECTION_JSON_SCHEMAS, MONGO_COLLECTIONS, MongoStorageAdapter } from './mongoAdapter';
import { getPermissionsForNamespace } from './permissionRegistry';
import { DurableTransactionalRepository } from './repository';
import { CANONICAL_ROLES } from './seed';
import { PLATFORM_TENANT_ID } from './sessionAuth';
import { DatabaseSnapshotRecord, PlatformStateSnapshot } from './types';

export interface DatabaseCollectionCatalogEntry {
  collectionName: string;
  title: string;
  module:
    | 'Platform & Control Plane'
    | 'Identity & Authority'
    | 'Institutions & Hierarchy'
    | 'Accommodations & Allocations'
    | 'Registrations & Operations'
    | 'Security & Audit Ledgers';
  snapshotKey: keyof PlatformStateSnapshot | null;
  primaryKey: string;
  tenantScoped: boolean;
  mutable: boolean;
  protectionReason: string | null;
  redactFields: string[];
  requiredFields: string[];
}

const DEFAULT_REDACT_FIELDS = [
  'passwordSaltHex',
  'passwordHashHex',
  'inviteTokenHash',
  'tokenHashHex',
  'csrfToken',
  'sessionId',
  'snapshotPayloadJson',
];

export const DATABASE_COLLECTION_CATALOG: DatabaseCollectionCatalogEntry[] = [
  {
    collectionName: MONGO_COLLECTIONS.INSTITUTIONS,
    title: 'Institutions (Tenants)',
    module: 'Institutions & Hierarchy',
    snapshotKey: 'tenants',
    primaryKey: 'tenantId',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['tenantId', 'slug', 'institutionName', 'lifecycleState', 'version'],
  },
  {
    collectionName: MONGO_COLLECTIONS.USERS,
    title: 'Three-Tier User Accounts',
    module: 'Identity & Authority',
    snapshotKey: 'users',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'email', 'canonicalRole', 'active'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ROLES,
    title: 'Roles & User Categories (3-Namespace)',
    module: 'Identity & Authority',
    snapshotKey: 'roles',
    primaryKey: 'internalRoleId',
    tenantScoped: false,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['internalRoleId', 'canonicalKey', 'displayName', 'permissions'],
  },
  {
    collectionName: MONGO_COLLECTIONS.PLATFORM_OPERATORS,
    title: 'Platform Staff Operators',
    module: 'Platform & Control Plane',
    snapshotKey: 'platformOperators',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: ['inviteTokenHash'],
    requiredFields: ['id', 'tenantId', 'name', 'email', 'platformRole', 'status'],
  },
  {
    collectionName: MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS,
    title: 'Scoped Authority Edges',
    module: 'Identity & Authority',
    snapshotKey: 'authorityEdges',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'principalUserId', 'internalRoleId', 'scopeType', 'scopeTargetId', 'active'],
  },
  {
    collectionName: MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS,
    title: 'Temporary Authority Delegations',
    module: 'Identity & Authority',
    snapshotKey: 'temporaryDelegations',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'delegatorUserId', 'delegateUserId', 'grantedPermissions', 'status'],
  },
  {
    collectionName: MONGO_COLLECTIONS.CAMPUSES,
    title: 'Campuses',
    module: 'Institutions & Hierarchy',
    snapshotKey: 'campuses',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'code', 'name', 'active'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ORG_UNITS,
    title: 'Organizational Units',
    module: 'Institutions & Hierarchy',
    snapshotKey: 'orgUnits',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'unitType', 'name', 'code', 'active'],
  },
  {
    collectionName: MONGO_COLLECTIONS.BUILDINGS,
    title: 'Hostel Buildings',
    module: 'Accommodations & Allocations',
    snapshotKey: 'buildings',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'code', 'name', 'totalPhysicalSeats', 'occupiedSeats'],
  },
  {
    collectionName: MONGO_COLLECTIONS.FLOORS,
    title: 'Building Floors',
    module: 'Accommodations & Allocations',
    snapshotKey: 'floors',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'buildingId', 'floorNumber', 'label'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ROOMS,
    title: 'Hostel Rooms',
    module: 'Accommodations & Allocations',
    snapshotKey: 'rooms',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'buildingId', 'floorId', 'roomNumber', 'capacity'],
  },
  {
    collectionName: MONGO_COLLECTIONS.SEATS,
    title: 'Bed / Seat Inventory',
    module: 'Accommodations & Allocations',
    snapshotKey: 'seats',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'buildingId', 'roomId', 'seatLabel', 'status'],
  },
  {
    collectionName: MONGO_COLLECTIONS.OCCUPANCY_EDGES,
    title: 'Resource Occupancy Edges',
    module: 'Accommodations & Allocations',
    snapshotKey: 'occupancyEdges',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'seatId', 'studentId', 'occupancyStatus'],
  },
  {
    collectionName: MONGO_COLLECTIONS.STUDENTS,
    title: 'Student Profiles',
    module: 'Accommodations & Allocations',
    snapshotKey: 'students',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'userId', 'name'],
  },
  {
    collectionName: MONGO_COLLECTIONS.CYCLES,
    title: 'Allocation Cycles',
    module: 'Accommodations & Allocations',
    snapshotKey: 'cycles',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.POOLS,
    title: 'Allocation Pools',
    module: 'Accommodations & Allocations',
    snapshotKey: 'pools',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.WAITING_ROOM,
    title: 'Waiting Room Entries',
    module: 'Accommodations & Allocations',
    snapshotKey: 'waitingRoom',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ALLOCATION_ROUNDS,
    title: 'Allocation Rounds',
    module: 'Accommodations & Allocations',
    snapshotKey: 'allocationRounds',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'academicSessionCode', 'roundNumber', 'name', 'status', 'version'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ALLOCATION_DECISIONS,
    title: 'Allocation Decisions',
    module: 'Accommodations & Allocations',
    snapshotKey: 'allocationDecisions',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.POLICY_VERSIONS,
    title: 'Policy Versions',
    module: 'Registrations & Operations',
    snapshotKey: 'policyVersions',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'domain', 'version', 'lifecycleState'],
  },
  {
    collectionName: MONGO_COLLECTIONS.COMPLAINTS,
    title: 'Hostel Complaints',
    module: 'Registrations & Operations',
    snapshotKey: 'complaints',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.ROOM_CHANGES,
    title: 'Room Change Requests',
    module: 'Registrations & Operations',
    snapshotKey: 'roomChanges',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.NOTIFICATIONS,
    title: 'Notifications',
    module: 'Registrations & Operations',
    snapshotKey: 'notifications',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.PLATFORM_APPROVALS,
    title: 'Platform Approvals',
    module: 'Platform & Control Plane',
    snapshotKey: 'platformApprovals',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'requestRef', 'approvalType', 'tenantId', 'status', 'version'],
  },
  {
    collectionName: MONGO_COLLECTIONS.PROVISIONING_RUNS,
    title: 'Provisioning Runs',
    module: 'Platform & Control Plane',
    snapshotKey: 'provisioningRuns',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'idempotencyKey', 'status', 'version'],
  },
  {
    collectionName: MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS,
    title: 'Platform Feature Flags',
    module: 'Platform & Control Plane',
    snapshotKey: 'platformFeatureFlags',
    primaryKey: 'id',
    tenantScoped: false,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'featureKey', 'label', 'globalState', 'version'],
  },
  {
    collectionName: MONGO_COLLECTIONS.INSTITUTION_ACCESS_REQUESTS,
    title: 'Institution Access Requests',
    module: 'Platform & Control Plane',
    snapshotKey: 'institutionAccessRequests',
    primaryKey: 'id',
    tenantScoped: false,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id'],
  },
  {
    collectionName: MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS,
    title: 'Support Access Grants',
    module: 'Platform & Control Plane',
    snapshotKey: 'supportAccessGrants',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: true,
    protectionReason: null,
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'requestedByDeveloperId', 'status'],
  },
  {
    collectionName: MONGO_COLLECTIONS.DB_SNAPSHOTS,
    title: 'Verified Application Snapshots',
    module: 'Platform & Control Plane',
    snapshotKey: 'dbSnapshots',
    primaryKey: 'id',
    tenantScoped: false,
    mutable: false,
    protectionReason: 'Verified snapshot archives are append-only checkpoints managed via the Snapshot & Restore engine.',
    redactFields: ['snapshotPayloadJson'],
    requiredFields: ['id', 'label', 'scopeType', 'checksumSha256', 'createdAt'],
  },
  {
    collectionName: MONGO_COLLECTIONS.STORED_FILES,
    title: 'GridFS Stored Evidence Metadata',
    module: 'Registrations & Operations',
    snapshotKey: null,
    primaryKey: 'id',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Evidence file metadata references immutable GridFS content hashes and must be managed via Evidence endpoints.',
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'sha256Hex', 'storageKey'],
  },
  {
    collectionName: MONGO_COLLECTIONS.BACKGROUND_JOBS,
    title: 'Distributed Background Jobs',
    module: 'Platform & Control Plane',
    snapshotKey: null,
    primaryKey: 'id',
    tenantScoped: false,
    mutable: false,
    protectionReason: 'Background jobs must be triggered or retried through the Operations Queue API to preserve lease locks.',
    redactFields: [],
    requiredFields: ['id', 'jobType', 'status'],
  },
  // Immutable Security & Audit Ledgers
  {
    collectionName: MONGO_COLLECTIONS.AUDIT_EVENTS,
    title: 'Cryptographic Audit Event Ledger',
    module: 'Security & Audit Ledgers',
    snapshotKey: 'auditTrail',
    primaryKey: 'id',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Append-only SHA-256 hash-chained audit ledger; direct modifications would break cryptographic chain verification.',
    redactFields: [],
    requiredFields: ['id', 'tenantId', 'sequence', 'prevEventHash', 'eventHash'],
  },
  {
    collectionName: MONGO_COLLECTIONS.AUDIT_CHAIN_HEADS,
    title: 'Audit Chain Heads',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'tenantId',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Maintained atomically inside database transactions alongside audit event appends.',
    redactFields: [],
    requiredFields: ['tenantId', 'lastSequence', 'lastEventHash'],
  },
  {
    collectionName: MONGO_COLLECTIONS.SCHEMA_MIGRATIONS,
    title: 'Applied Schema Migrations',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'version',
    tenantScoped: false,
    mutable: false,
    protectionReason: 'Immutable schema migration ledger verified at server boot via SHA-256 checksums.',
    redactFields: [],
    requiredFields: ['version', 'checksumSha256'],
  },
  {
    collectionName: MONGO_COLLECTIONS.USER_CREDENTIALS,
    title: 'User Password Credentials (Redacted)',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'userId',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Salted scrypt credential hashes are strictly sealed and only mutated by InstitutionalAuthService.',
    redactFields: ['passwordSaltHex', 'passwordHashHex'],
    requiredFields: ['userId', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.SESSIONS,
    title: 'Active Session Records (Redacted)',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'sessionId',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Session tokens and CSRF secrets are strictly managed by InstitutionalAuthService.',
    redactFields: ['sessionId', 'csrfToken'],
    requiredFields: ['userId', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.DEVELOPER_PRINCIPALS,
    title: 'Platform Owner Principal Anchor',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: '_id',
    tenantScoped: false,
    mutable: false,
    protectionReason: 'Platform Owner security anchor cannot be edited from the Database Explorer.',
    redactFields: ['passwordSaltHex', 'passwordHashHex'],
    requiredFields: ['_id'],
  },
  {
    collectionName: MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS,
    title: 'Password Recovery Tokens (Redacted)',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'userId',
    tenantScoped: true,
    mutable: false,
    protectionReason: 'Single-use hashed recovery tokens cannot be viewed unredacted or edited manually.',
    redactFields: ['tokenHashHex'],
    requiredFields: ['userId', 'tenantId'],
  },
  {
    collectionName: MONGO_COLLECTIONS.AUTH_RATE_LIMITS,
    title: 'Authentication Rate Limit Windows',
    module: 'Security & Audit Ledgers',
    snapshotKey: null,
    primaryKey: 'rateKeyHash',
    tenantScoped: false,
    mutable: false,
    protectionReason: 'TTL-enforced brute-force protection counters cannot be bypassed manually.',
    redactFields: ['rateKey'],
    requiredFields: ['rateKeyHash'],
  },
];

const CATALOG_BY_NAME = new Map(DATABASE_COLLECTION_CATALOG.map((c) => [c.collectionName, c]));

const SNAPSHOT_RESTORE_KEYS: Array<{
  snapshotKey: keyof PlatformStateSnapshot;
  collectionName: string;
}> = [
  { snapshotKey: 'tenants', collectionName: MONGO_COLLECTIONS.INSTITUTIONS },
  { snapshotKey: 'roles', collectionName: MONGO_COLLECTIONS.ROLES },
  { snapshotKey: 'users', collectionName: MONGO_COLLECTIONS.USERS },
  { snapshotKey: 'platformOperators', collectionName: MONGO_COLLECTIONS.PLATFORM_OPERATORS },
  { snapshotKey: 'platformFeatureFlags', collectionName: MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS },
  { snapshotKey: 'platformApprovals', collectionName: MONGO_COLLECTIONS.PLATFORM_APPROVALS },
  { snapshotKey: 'provisioningRuns', collectionName: MONGO_COLLECTIONS.PROVISIONING_RUNS },
  { snapshotKey: 'hierarchySchemas', collectionName: MONGO_COLLECTIONS.HIERARCHY_SCHEMAS },
  { snapshotKey: 'campuses', collectionName: MONGO_COLLECTIONS.CAMPUSES },
  { snapshotKey: 'orgUnits', collectionName: MONGO_COLLECTIONS.ORG_UNITS },
  { snapshotKey: 'buildings', collectionName: MONGO_COLLECTIONS.BUILDINGS },
  { snapshotKey: 'floors', collectionName: MONGO_COLLECTIONS.FLOORS },
  { snapshotKey: 'rooms', collectionName: MONGO_COLLECTIONS.ROOMS },
  { snapshotKey: 'seats', collectionName: MONGO_COLLECTIONS.SEATS },
  { snapshotKey: 'physicalContainmentEdges', collectionName: MONGO_COLLECTIONS.PHYSICAL_CONTAINMENT_EDGES },
  { snapshotKey: 'orgMembershipEdges', collectionName: MONGO_COLLECTIONS.ORG_MEMBERSHIP_EDGES },
  { snapshotKey: 'reportingEdges', collectionName: MONGO_COLLECTIONS.REPORTING_EDGES },
  { snapshotKey: 'authorityEdges', collectionName: MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS },
  { snapshotKey: 'occupancyEdges', collectionName: MONGO_COLLECTIONS.OCCUPANCY_EDGES },
  { snapshotKey: 'students', collectionName: MONGO_COLLECTIONS.STUDENTS },
  { snapshotKey: 'cycles', collectionName: MONGO_COLLECTIONS.CYCLES },
  { snapshotKey: 'pools', collectionName: MONGO_COLLECTIONS.POOLS },
  { snapshotKey: 'waitingRoom', collectionName: MONGO_COLLECTIONS.WAITING_ROOM },
  { snapshotKey: 'complaints', collectionName: MONGO_COLLECTIONS.COMPLAINTS },
  { snapshotKey: 'roomChanges', collectionName: MONGO_COLLECTIONS.ROOM_CHANGES },
  { snapshotKey: 'policyVersions', collectionName: MONGO_COLLECTIONS.POLICY_VERSIONS },
  { snapshotKey: 'allocationDecisions', collectionName: MONGO_COLLECTIONS.ALLOCATION_DECISIONS },
  { snapshotKey: 'allocationRounds', collectionName: MONGO_COLLECTIONS.ALLOCATION_ROUNDS },
  { snapshotKey: 'allocationExceptions', collectionName: MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS },
  { snapshotKey: 'temporaryDelegations', collectionName: MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS },
  { snapshotKey: 'notifications', collectionName: MONGO_COLLECTIONS.NOTIFICATIONS },
  { snapshotKey: 'supportAccessGrants', collectionName: MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS },
  { snapshotKey: 'institutionAccessRequests', collectionName: MONGO_COLLECTIONS.INSTITUTION_ACCESS_REQUESTS },
];

export function resolveCollectionCatalogEntry(collectionName: string): DatabaseCollectionCatalogEntry {
  const entry = CATALOG_BY_NAME.get(collectionName.trim());
  if (!entry) {
    throw new DomainRuleError(
      'UNKNOWN_COLLECTION',
      `Collection '${collectionName}' is not registered in the Database Administration catalog.`,
      404
    );
  }
  return entry;
}

export function redactSensitiveDocumentFields(
  doc: Record<string, unknown>,
  entry?: DatabaseCollectionCatalogEntry
): Record<string, unknown> {
  const redactSet = new Set([...DEFAULT_REDACT_FIELDS, ...(entry?.redactFields || [])]);
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === '_id') {
      copy._id = typeof v === 'object' && v !== null ? String(v) : v;
      continue;
    }
    if (redactSet.has(k)) {
      copy[k] = v ? '[REDACTED]' : null;
    } else if (v instanceof Date) {
      copy[k] = v.toISOString();
    } else {
      copy[k] = v;
    }
  }
  return copy;
}

function getCollectionArrayFromState(
  state: PlatformStateSnapshot,
  entry: DatabaseCollectionCatalogEntry
): Array<Record<string, unknown>> {
  if (!entry.snapshotKey) return [];
  const raw = state[entry.snapshotKey];
  if (!Array.isArray(raw)) return [];
  return (raw as unknown) as Array<Record<string, unknown>>;
}

function setCollectionArrayOnState(
  state: PlatformStateSnapshot,
  entry: DatabaseCollectionCatalogEntry,
  docs: Array<Record<string, unknown>>
): void {
  if (!entry.snapshotKey) {
    throw new DomainRuleError(
      'PROTECTED_LEDGER_IMMUTABLE',
      entry.protectionReason || `Collection '${entry.collectionName}' cannot be edited directly.`,
      403
    );
  }
  (state as unknown as Record<string, unknown>)[entry.snapshotKey as string] = docs;
}

function assertMutableCollection(entry: DatabaseCollectionCatalogEntry): void {
  if (!entry.mutable) {
    throw new DomainRuleError(
      'PROTECTED_LEDGER_IMMUTABLE',
      entry.protectionReason ||
        `Collection '${entry.collectionName}' is a protected security or audit ledger and cannot be mutated directly.`,
      403
    );
  }
}

function assertNoDangerousObjectKeys(val: unknown, depth = 0): void {
  if (depth > 16) {
    throw new DomainRuleError('UNSAFE_QUERY_OPERATOR', 'Nested payload depth limit exceeded.', 400);
  }
  if (!val || typeof val !== 'object') return;
  if (Array.isArray(val)) {
    for (const item of val) assertNoDangerousObjectKeys(item, depth + 1);
    return;
  }
  for (const key of Object.keys(val as Record<string, unknown>)) {
    if (
      key.startsWith('$') ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      throw new DomainRuleError(
        'UNSAFE_QUERY_OPERATOR',
        `Forbidden MongoDB operator or prototype key '${key}' rejected.`,
        403
      );
    }
    assertNoDangerousObjectKeys((val as Record<string, unknown>)[key], depth + 1);
  }
}

function parseRfc4180Csv(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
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
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim()).filter(Boolean);
  const objects: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r += 1) {
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = rows[r][c] ?? '';
    }
    objects.push(rec);
  }
  return objects;
}

function escapeCsvCell(value: unknown): string {
  const raw =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  // Neutralize CSV formula injection if string starts with =, +, -, @
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

// ============================================================================
// 1. OVERVIEW & COLLECTION METADATA
// ============================================================================

export async function getDatabaseOverview(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  appliedMigrations: Array<{ version: string; description: string; reversible: boolean; appliedAt?: string }>;
  jobQueue?: DistributedJobQueueService;
}): Promise<{
  connection: {
    configured: boolean;
    connected: boolean;
    reusedPooledClient: boolean;
    databaseNameRedacted: string | null;
    maxPoolSize: number;
    minPoolSize: number;
    provider: string;
    schemaVersion: string;
  };
  dbStats: {
    collectionsCount: number;
    totalDocuments: number;
    dataSizeBytes: number;
    storageSizeBytes: number;
    indexSizeBytes: number;
    totalIndexes: number;
  };
  gridFsSummary: {
    bucketName: string;
    fileCount: number;
    totalBytes: number;
    metadataRecordCount: number;
  };
  migrations: Array<{ version: string; description: string; reversible: boolean; appliedAt?: string }>;
  failedJobsCount: number;
  recentSnapshotsCount: number;
  backupPolicyHonestyNote: string;
  collections: Array<{
    collectionName: string;
    title: string;
    module: string;
    primaryKey: string;
    tenantScoped: boolean;
    mutable: boolean;
    protectionReason: string | null;
    documentCount: number;
    storageBytes: number | null;
    indexCount: number;
    hasJsonSchemaValidator: boolean;
    indexes: Array<{ name: string; keys: Record<string, unknown>; unique: boolean }>;
  }>;
}> {
  const { mongoAdapter, state, appliedMigrations, jobQueue } = params;
  const db: Db | null = mongoAdapter?.getConnectedDb() ?? null;
  const poolSummary = mongoAdapter
    ? mongoAdapter.getPoolDiagnosticsSummary()
    : {
        configured: false,
        connected: false,
        reusedPooledClient: false,
        databaseNameRedacted: null,
        maxPoolSize: 0,
        minPoolSize: 0,
        ownsCustomClient: false,
      };

  let dbDataSizeBytes = 0;
  let dbStorageSizeBytes = 0;
  let dbIndexSizeBytes = 0;
  let gridFsFileCount = 0;
  let gridFsTotalBytes = 0;
  let storedMetaCount = 0;

  if (db) {
    try {
      const stats = await db.stats();
      dbDataSizeBytes = Number(stats.dataSize || 0);
      dbStorageSizeBytes = Number(stats.storageSize || 0);
      dbIndexSizeBytes = Number(stats.indexSize || 0);
    } catch {
      // Ignore restricted stats commands on shared Atlas tiers
    }
    try {
      const filesCol = db.collection('fs.files');
      gridFsFileCount = await filesCol.countDocuments({});
      const agg = await filesCol
        .aggregate([{ $group: { _id: null, totalBytes: { $sum: '$length' } } }])
        .toArray();
      gridFsTotalBytes = Number(agg[0]?.totalBytes || 0);
    } catch {
      gridFsFileCount = 0;
    }
    try {
      storedMetaCount = await db.collection(MONGO_COLLECTIONS.STORED_FILES).countDocuments({});
    } catch {
      storedMetaCount = 0;
    }
  }

  let failedJobsCount = 0;
  if (jobQueue) {
    const jobs = await jobQueue.listJobs(100);
    failedJobsCount = jobs.filter((j) => j.status === 'FAILED').length;
  }

  const collectionsOut = await Promise.all(
    DATABASE_COLLECTION_CATALOG.map(async (entry) => {
      let documentCount = getCollectionArrayFromState(state, entry).length;
      let storageBytes: number | null = null;
      let indexes: Array<{ name: string; keys: Record<string, unknown>; unique: boolean }> = [];

      if (db) {
        try {
          const col = db.collection(entry.collectionName);
          documentCount = await col.countDocuments({});
          const rawIdx = await col.indexes();
          indexes = rawIdx.map((idx) => ({
            name: String(idx.name || 'unnamed'),
            keys: (idx.key || {}) as Record<string, unknown>,
            unique: Boolean(idx.unique),
          }));
          try {
            const cStats = await db.command({ collStats: entry.collectionName });
            storageBytes = Number(cStats.size ?? cStats.storageSize ?? 0);
          } catch {
            storageBytes = null;
          }
        } catch {
          // Collection may not yet exist if empty
        }
      } else {
        indexes = [{ name: `${entry.primaryKey}_1`, keys: { [entry.primaryKey]: 1 }, unique: true }];
      }

      return {
        collectionName: entry.collectionName,
        title: entry.title,
        module: entry.module,
        primaryKey: entry.primaryKey,
        tenantScoped: entry.tenantScoped,
        mutable: entry.mutable,
        protectionReason: entry.protectionReason,
        documentCount,
        storageBytes,
        indexCount: indexes.length,
        hasJsonSchemaValidator: Boolean(COLLECTION_JSON_SCHEMAS[entry.collectionName]),
        indexes,
      };
    })
  );

  const totalDocuments = collectionsOut.reduce((sum, c) => sum + c.documentCount, 0);
  const totalIndexes = collectionsOut.reduce((sum, c) => sum + c.indexCount, 0);
  const activeCap = state.storageCapabilities.find((s) => s.provider === state.activeStorageProvider);

  return {
    connection: {
      configured: poolSummary.configured,
      connected: poolSummary.connected,
      reusedPooledClient: poolSummary.reusedPooledClient,
      databaseNameRedacted: poolSummary.databaseNameRedacted,
      maxPoolSize: poolSummary.maxPoolSize,
      minPoolSize: poolSummary.minPoolSize,
      provider: db ? 'mongodb-atlas' : state.activeStorageProvider,
      schemaVersion: activeCap?.schemaVersion || '20261207_008',
    },
    dbStats: {
      collectionsCount: collectionsOut.length,
      totalDocuments,
      dataSizeBytes: dbDataSizeBytes,
      storageSizeBytes: dbStorageSizeBytes,
      indexSizeBytes: dbIndexSizeBytes,
      totalIndexes,
    },
    gridFsSummary: {
      bucketName: 'fs (MongoDB GridFS)',
      fileCount: gridFsFileCount,
      totalBytes: gridFsTotalBytes,
      metadataRecordCount: storedMetaCount,
    },
    migrations: appliedMigrations,
    failedJobsCount,
    recentSnapshotsCount: (state.dbSnapshots || []).length,
    backupPolicyHonestyNote:
      'Cluster-level Point-In-Time Recovery (PITR) is managed exclusively inside MongoDB Atlas Cloud Backup. Application-level Verified Snapshots here capture consistent domain collections with SHA-256 verification and automatic pre-restore safeguard checkpoints.',
    collections: collectionsOut,
  };
}

// ============================================================================
// 2. DOCUMENT EXPLORER (LIST & DETAIL WITH REDACTION)
// ============================================================================

export async function listCollectionDocuments(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  collectionName: string;
  tenantId?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}): Promise<{
  collection: DatabaseCollectionCatalogEntry;
  total: number;
  page: number;
  pageSize: number;
  documents: Array<Record<string, unknown>>;
}> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  const page = Math.max(1, Number(params.page || 1));
  const pageSize = Math.max(1, Math.min(100, Number(params.pageSize || 25)));
  const cleanTenant = params.tenantId?.trim() || '';
  const searchLower = (params.search || '').trim().toLowerCase();
  const sortField = (params.sortBy || entry.primaryKey).trim();
  const sortDir = params.sortDir === 'asc' ? 1 : -1;

  const db = params.mongoAdapter?.getConnectedDb() ?? null;
  let rawDocs: Array<Record<string, unknown>> = [];

  if (db) {
    const mongoFilter: Record<string, unknown> = {};
    if (cleanTenant && entry.tenantScoped) {
      mongoFilter.tenantId = cleanTenant;
    }
    rawDocs = (await db.collection(entry.collectionName).find(mongoFilter).toArray()) as Array<
      Record<string, unknown>
    >;
  } else {
    rawDocs = getCollectionArrayFromState(params.state, entry);
    if (cleanTenant && entry.tenantScoped) {
      rawDocs = rawDocs.filter((d) => String(d.tenantId || '') === cleanTenant);
    }
  }

  let redacted = rawDocs.map((d) => redactSensitiveDocumentFields(d, entry));

  if (searchLower) {
    redacted = redacted.filter((doc) => JSON.stringify(doc).toLowerCase().includes(searchLower));
  }

  redacted.sort((a, b) => {
    const av = String(a[sortField] ?? '');
    const bv = String(b[sortField] ?? '');
    if (av === bv) return 0;
    return av > bv ? sortDir : -sortDir;
  });

  const total = redacted.length;
  const start = (page - 1) * pageSize;
  const paged = redacted.slice(start, start + pageSize);

  return {
    collection: entry,
    total,
    page,
    pageSize,
    documents: paged,
  };
}

export async function getCollectionDocumentDetail(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  collectionName: string;
  documentId: string;
}): Promise<Record<string, unknown>> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  const db = params.mongoAdapter?.getConnectedDb() ?? null;

  let found: Record<string, unknown> | null = null;
  if (db) {
    found = (await db
      .collection(entry.collectionName)
      .findOne({ [entry.primaryKey]: params.documentId })) as Record<string, unknown> | null;
  } else {
    const list = getCollectionArrayFromState(params.state, entry);
    found = list.find((d) => String(d[entry.primaryKey] || '') === params.documentId) || null;
  }

  if (!found) {
    throw new DomainRuleError(
      'DOCUMENT_NOT_FOUND',
      `Document '${params.documentId}' was not found in '${entry.collectionName}'.`,
      404
    );
  }

  return redactSensitiveDocumentFields(found, entry);
}

// ============================================================================
// 3. SAFE DOCUMENT MUTATIONS (CREATE / UPDATE / DELETE + PROTECTION RULES)
// ============================================================================

function validateDocumentDomainSafety(params: {
  state: PlatformStateSnapshot;
  entry: DatabaseCollectionCatalogEntry;
  mode: 'CREATE' | 'UPDATE' | 'DELETE';
  existingDoc: Record<string, unknown> | null;
  candidateDoc: Record<string, unknown> | null;
}): void {
  const { state, entry, mode, existingDoc, candidateDoc } = params;

  if (mode !== 'DELETE' && candidateDoc) {
    assertNoDangerousObjectKeys(candidateDoc);

    // 1. Required fields check
    for (const reqField of entry.requiredFields) {
      const val = candidateDoc[reqField];
      if (val === undefined || val === null || val === '') {
        throw new DomainRuleError(
          'VALIDATION_ERROR',
          `Required field '${reqField}' is missing or empty for '${entry.collectionName}'.`,
          400
        );
      }
    }

    // 2. Cross-tenant reassignment forbidden
    if (
      mode === 'UPDATE' &&
      existingDoc &&
      entry.tenantScoped &&
      existingDoc.tenantId &&
      candidateDoc.tenantId &&
      String(existingDoc.tenantId) !== String(candidateDoc.tenantId)
    ) {
      throw new DomainRuleError(
        'CROSS_TENANT_MOVE_FORBIDDEN',
        `Document tenantId cannot be changed from '${existingDoc.tenantId}' to '${candidateDoc.tenantId}'.`,
        403
      );
    }

    // 3. User / Operator safety rules
    if (entry.collectionName === MONGO_COLLECTIONS.USERS) {
      const role = String(candidateDoc.canonicalRole || '');
      const cat = String(candidateDoc.accountCategory || '');
      if (cat === 'ORDINARY_USER' && role && role !== 'STUDENT') {
        throw new DomainRuleError(
          'ACCOUNT_CATEGORY_MISMATCH',
          'ORDINARY_USER accounts cannot hold administrative or office roles.',
          403
        );
      }
      if (mode === 'UPDATE' && existingDoc?.accountCategory === 'ORDINARY_USER' && cat === 'OFFICE_PERSONNEL') {
        throw new DomainRuleError(
          'ACCOUNT_CATEGORY_MISMATCH',
          'Ordinary user accounts cannot be silently converted into Office Personnel via raw document edits.',
          403
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.PLATFORM_OPERATORS) {
      const role = String(candidateDoc.platformRole || '');
      if (mode === 'CREATE' && role === 'PLATFORM_OWNER') {
        throw new DomainRuleError(
          'PLATFORM_OWNER_LOCKED',
          'Additional PLATFORM_OWNER accounts cannot be created directly. Use the audited Ownership Transfer workflow.',
          403
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.ROLES) {
      const ns = (candidateDoc.roleNamespace as string) || 'INSTITUTIONAL_ROLE';
      const perms = Array.isArray(candidateDoc.permissions) ? (candidateDoc.permissions as string[]) : [];
      if (ns === 'USER_CATEGORY' || ns === 'PLATFORM_ROLE' || ns === 'INSTITUTIONAL_ROLE') {
        const allowedSet = new Set(getPermissionsForNamespace(ns).map((p) => p.key as string));
        for (const perm of perms) {
          if (!allowedSet.has(perm)) {
            throw new DomainRuleError(
              'NAMESPACE_PERMISSION_FORBIDDEN',
              `Permission '${perm}' is not permitted in namespace '${ns}'.`,
              403
            );
          }
        }
      }
    }
  }

  // 4. Active Occupancy & Last Owner Delete / Deactivate Guards
  if (mode === 'DELETE' && existingDoc) {
    if (entry.collectionName === MONGO_COLLECTIONS.SEATS) {
      const seatId = String(existingDoc.id || '');
      const occupied =
        String(existingDoc.status || '') === 'OCCUPIED' ||
        (state.occupancyEdges || []).some(
          (e) => e.seatId === seatId && e.occupancyStatus === 'ACTIVE_OCCUPANT'
        );
      if (occupied) {
        throw new DomainRuleError(
          'ACTIVE_OCCUPANCY_CONFLICT',
          `Cannot delete occupied seat '${seatId}'. Reassign or release the occupant first.`,
          409
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.ROOMS) {
      const roomId = String(existingDoc.id || '');
      const hasOccupiedSeat = state.seats.some(
        (s) => s.roomId === roomId && s.status === 'OCCUPIED'
      );
      if (hasOccupiedSeat) {
        throw new DomainRuleError(
          'ACTIVE_OCCUPANCY_CONFLICT',
          `Cannot delete room '${roomId}' because one or more beds are currently occupied.`,
          409
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.BUILDINGS) {
      const buildingId = String(existingDoc.id || '');
      const hasOccupiedSeat = state.seats.some(
        (s) => s.buildingId === buildingId && s.status === 'OCCUPIED'
      );
      if (hasOccupiedSeat) {
        throw new DomainRuleError(
          'ACTIVE_OCCUPANCY_CONFLICT',
          `Cannot delete building '${buildingId}' while seats remain occupied.`,
          409
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.PLATFORM_OPERATORS) {
      if (String(existingDoc.platformRole) === 'PLATFORM_OWNER') {
        throw new DomainRuleError(
          'LAST_OWNER_PROTECTED',
          'The Platform Owner operator record cannot be deleted.',
          403
        );
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.USERS) {
      if (String(existingDoc.canonicalRole) === 'INSTITUTION_OWNER') {
        const tenantId = String(existingDoc.tenantId || '');
        const otherOwners = state.users.filter(
          (u) =>
            u.tenantId === tenantId &&
            u.canonicalRole === 'INSTITUTION_OWNER' &&
            u.active &&
            u.id !== String(existingDoc.id)
        );
        if (otherOwners.length === 0) {
          throw new DomainRuleError(
            'LAST_OWNER_PROTECTED',
            `Cannot delete the last active INSTITUTION_OWNER for tenant '${tenantId}'.`,
            409
          );
        }
      }
    }

    if (entry.collectionName === MONGO_COLLECTIONS.ROLES) {
      const canonicalIds = new Set(CANONICAL_ROLES.map((r) => r.internalRoleId));
      if (Boolean(existingDoc.isSystemProtected) || canonicalIds.has(String(existingDoc.internalRoleId))) {
        throw new DomainRuleError(
          'PROTECTED_ROLE_IMMUTABLE',
          'System canonical baseline roles cannot be deleted.',
          403
        );
      }
    }
  }
}

export async function createDatabaseDocument(params: {
  repository: DurableTransactionalRepository;
  collectionName: string;
  document: Record<string, unknown>;
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  assertMutableCollection(entry);

  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new DomainRuleError(
      'REASON_REQUIRED',
      'A descriptive audit reason (min 5 characters) is required for database mutations.',
      400
    );
  }

  const { result } = await params.repository.executeTransaction(
    `db_admin_create_${entry.collectionName}`,
    { requireAcidTransactions: true },
    (draft) => {
      const list = getCollectionArrayFromState(draft, entry);
      const { _id: _stripId, ...cleanDoc } = params.document;
      const pkVal = String(cleanDoc[entry.primaryKey] || '').trim();
      if (!pkVal) {
        throw new DomainRuleError(
          'VALIDATION_ERROR',
          `Primary key '${entry.primaryKey}' is required.`,
          400
        );
      }
      if (list.some((d) => String(d[entry.primaryKey] || '') === pkVal)) {
        throw new DomainRuleError(
          'DUPLICATE_PRIMARY_KEY',
          `Document with ${entry.primaryKey}='${pkVal}' already exists in '${entry.collectionName}'.`,
          409
        );
      }

      validateDocumentDomainSafety({
        state: draft,
        entry,
        mode: 'CREATE',
        existingDoc: null,
        candidateDoc: cleanDoc,
      });

      const nextList = [...list, cleanDoc];
      setCollectionArrayOnState(draft, entry, nextList);

      appendAuditEvent(draft, {
        tenantId: String(cleanDoc.tenantId || PLATFORM_TENANT_ID),
        category: 'DATA_GOVERNANCE',
        actorUserId: params.actorUserId,
        actorName: params.actorName,
        actorRole: 'PLATFORM_STAFF',
        actingAuthority: 'PLATFORM_DATABASE_ADMIN',
        action: 'DB_DOCUMENT_CREATED',
        targetResource: `${entry.collectionName}:${pkVal}`,
        organizationalScope: String(cleanDoc.tenantId || PLATFORM_TENANT_ID),
        outcome: 'SUCCESS',
        reason: cleanReason,
        correlationId: params.correlationId || '',
        beforeStateRedacted: null,
        afterStateRedacted: redactSensitiveDocumentFields(cleanDoc, entry),
      });

      return redactSensitiveDocumentFields(cleanDoc, entry);
    }
  );

  return result;
}

export async function updateDatabaseDocument(params: {
  repository: DurableTransactionalRepository;
  collectionName: string;
  documentId: string;
  updates: Record<string, unknown>;
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  assertMutableCollection(entry);

  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new DomainRuleError(
      'REASON_REQUIRED',
      'A descriptive audit reason (min 5 characters) is required for database mutations.',
      400
    );
  }

  const { result } = await params.repository.executeTransaction(
    `db_admin_update_${entry.collectionName}`,
    { requireAcidTransactions: true },
    (draft) => {
      const list = getCollectionArrayFromState(draft, entry);
      const idx = list.findIndex((d) => String(d[entry.primaryKey] || '') === params.documentId);
      if (idx === -1) {
        throw new DomainRuleError(
          'DOCUMENT_NOT_FOUND',
          `Document '${params.documentId}' was not found in '${entry.collectionName}'.`,
          404
        );
      }

      const existing = list[idx];
      const { _id: _stripId, ...cleanUpdates } = params.updates;
      const merged: Record<string, unknown> = {
        ...existing,
        ...cleanUpdates,
        [entry.primaryKey]: existing[entry.primaryKey],
      };

      validateDocumentDomainSafety({
        state: draft,
        entry,
        mode: 'UPDATE',
        existingDoc: existing,
        candidateDoc: merged,
      });

      const nextList = [...list];
      nextList[idx] = merged;
      setCollectionArrayOnState(draft, entry, nextList);

      appendAuditEvent(draft, {
        tenantId: String(merged.tenantId || PLATFORM_TENANT_ID),
        category: 'DATA_GOVERNANCE',
        actorUserId: params.actorUserId,
        actorName: params.actorName,
        actorRole: 'PLATFORM_STAFF',
        actingAuthority: 'PLATFORM_DATABASE_ADMIN',
        action: 'DB_DOCUMENT_UPDATED',
        targetResource: `${entry.collectionName}:${params.documentId}`,
        organizationalScope: String(merged.tenantId || PLATFORM_TENANT_ID),
        outcome: 'SUCCESS',
        reason: cleanReason,
        correlationId: params.correlationId || '',
        beforeStateRedacted: redactSensitiveDocumentFields(existing, entry),
        afterStateRedacted: redactSensitiveDocumentFields(merged, entry),
      });

      return redactSensitiveDocumentFields(merged, entry);
    }
  );

  return result;
}

export async function deleteDatabaseDocument(params: {
  repository: DurableTransactionalRepository;
  collectionName: string;
  documentId: string;
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<{ deleted: true; collectionName: string; documentId: string }> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  assertMutableCollection(entry);

  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new DomainRuleError(
      'REASON_REQUIRED',
      'A descriptive audit reason (min 5 characters) is required for deleting a document.',
      400
    );
  }

  return (
    await params.repository.executeTransaction(
      `db_admin_delete_${entry.collectionName}`,
      { requireAcidTransactions: true },
      (draft) => {
        const list = getCollectionArrayFromState(draft, entry);
        const idx = list.findIndex((d) => String(d[entry.primaryKey] || '') === params.documentId);
        if (idx === -1) {
          throw new DomainRuleError(
            'DOCUMENT_NOT_FOUND',
            `Document '${params.documentId}' was not found in '${entry.collectionName}'.`,
            404
          );
        }

        const existing = list[idx];
        validateDocumentDomainSafety({
          state: draft,
          entry,
          mode: 'DELETE',
          existingDoc: existing,
          candidateDoc: null,
        });

        const nextList = [...list.slice(0, idx), ...list.slice(idx + 1)];
        setCollectionArrayOnState(draft, entry, nextList);

        appendAuditEvent(draft, {
          tenantId: String(existing.tenantId || PLATFORM_TENANT_ID),
          category: 'DATA_GOVERNANCE',
          actorUserId: params.actorUserId,
          actorName: params.actorName,
          actorRole: 'PLATFORM_STAFF',
          actingAuthority: 'PLATFORM_DATABASE_ADMIN',
          action: 'DB_DOCUMENT_DELETED',
          targetResource: `${entry.collectionName}:${params.documentId}`,
          organizationalScope: String(existing.tenantId || PLATFORM_TENANT_ID),
          outcome: 'SUCCESS',
          reason: cleanReason,
          correlationId: params.correlationId || '',
          beforeStateRedacted: redactSensitiveDocumentFields(existing, entry),
          afterStateRedacted: null,
        });

        return { deleted: true as const, collectionName: entry.collectionName, documentId: params.documentId };
      }
    )
  ).result;
}

// ============================================================================
// 4. SAFE FILTER QUERY & READ-ONLY AGGREGATION WORKBENCH
// ============================================================================

export type SafeFilterOperator = 'eq' | 'ne' | 'contains' | 'startsWith' | 'in' | 'gte' | 'lte';

export interface SafeQueryCondition {
  field: string;
  operator: SafeFilterOperator;
  value: unknown;
}

const FORBIDDEN_QUERY_TOKENS = ['$where', '$function', '$accumulator', '$expr', '$out', '$merge'];

function assertSafeFieldName(field: string): string {
  const clean = field.trim();
  if (!clean || clean.startsWith('$') || !/^[a-zA-Z0-9_.]+$/.test(clean)) {
    throw new DomainRuleError(
      'UNSAFE_QUERY_OPERATOR',
      `Field name '${field}' contains disallowed operators or characters.`,
      403
    );
  }
  return clean;
}

function getNestedValue(obj: Record<string, unknown>, fieldPath: string): unknown {
  const parts = fieldPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function matchesCondition(doc: Record<string, unknown>, cond: SafeQueryCondition): boolean {
  const actual = getNestedValue(doc, cond.field);
  switch (cond.operator) {
    case 'eq':
      return actual === cond.value || String(actual ?? '') === String(cond.value ?? '');
    case 'ne':
      return actual !== cond.value && String(actual ?? '') !== String(cond.value ?? '');
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(cond.value ?? '').toLowerCase());
    case 'startsWith':
      return String(actual ?? '').toLowerCase().startsWith(String(cond.value ?? '').toLowerCase());
    case 'in': {
      const arr = Array.isArray(cond.value)
        ? cond.value
        : String(cond.value ?? '')
            .split(',')
            .map((v) => v.trim());
      return arr.some((item) => item === actual || String(item) === String(actual ?? ''));
    }
    case 'gte':
      return Number(actual) >= Number(cond.value);
    case 'lte':
      return Number(actual) <= Number(cond.value);
    default:
      return false;
  }
}

export async function executeSafeCollectionQuery(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  collectionName: string;
  conditions: SafeQueryCondition[];
  projectionFields?: string[];
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}): Promise<{
  collectionName: string;
  matchedCount: number;
  results: Array<Record<string, unknown>>;
}> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  const rawSerialized = JSON.stringify(params.conditions || []);
  for (const forbidden of FORBIDDEN_QUERY_TOKENS) {
    if (rawSerialized.includes(forbidden)) {
      throw new DomainRuleError(
        'UNSAFE_QUERY_OPERATOR',
        `Forbidden MongoDB operator '${forbidden}' is blocked by the Database Query Guard.`,
        403
      );
    }
  }
  assertNoDangerousObjectKeys(params.conditions);

  const validatedConditions = (params.conditions || []).map((c) => ({
    field: assertSafeFieldName(c.field),
    operator: c.operator,
    value: c.value,
  }));

  const limit = Math.max(1, Math.min(200, Number(params.limit || 50)));
  const db = params.mongoAdapter?.getConnectedDb() ?? null;

  let docs: Array<Record<string, unknown>> = [];
  if (db) {
    docs = (await db.collection(entry.collectionName).find({}).toArray()) as Array<
      Record<string, unknown>
    >;
  } else {
    docs = getCollectionArrayFromState(params.state, entry);
  }

  let matched = docs.filter((d) => validatedConditions.every((c) => matchesCondition(d, c)));
  if (params.sortBy) {
    const sf = assertSafeFieldName(params.sortBy);
    const dir = params.sortDir === 'asc' ? 1 : -1;
    matched = [...matched].sort((a, b) => {
      const av = String(getNestedValue(a, sf) ?? '');
      const bv = String(getNestedValue(b, sf) ?? '');
      return av === bv ? 0 : av > bv ? dir : -dir;
    });
  }

  const matchedCount = matched.length;
  const sliced = matched.slice(0, limit).map((d) => redactSensitiveDocumentFields(d, entry));

  const projected =
    params.projectionFields && params.projectionFields.length > 0
      ? sliced.map((doc) => {
          const out: Record<string, unknown> = {};
          for (const pf of params.projectionFields!) {
            const safeField = assertSafeFieldName(pf);
            out[safeField] = doc[safeField];
          }
          return out;
        })
      : sliced;

  return {
    collectionName: entry.collectionName,
    matchedCount,
    results: projected,
  };
}

const ALLOWED_AGG_STAGES = new Set(['$match', '$project', '$sort', '$group', '$count', '$limit']);

export async function executeReadOnlyAggregation(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  collectionName: string;
  pipeline: Array<Record<string, unknown>>;
}): Promise<{
  collectionName: string;
  stageCount: number;
  results: Array<Record<string, unknown>>;
}> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  if (!Array.isArray(params.pipeline) || params.pipeline.length === 0) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Aggregation pipeline must be a non-empty array of stages.', 400);
  }
  if (params.pipeline.length > 8) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Aggregation pipeline is capped at 8 stages.', 400);
  }

  const serialized = JSON.stringify(params.pipeline);
  for (const forbidden of [
    '$where',
    '$function',
    '$accumulator',
    '$expr',
    '$jsonSchema',
    '$out',
    '$merge',
    '$lookup',
    '$unionWith',
  ]) {
    if (serialized.includes(forbidden)) {
      throw new DomainRuleError(
        'UNSAFE_AGGREGATION_STAGE',
        `Aggregation stage or operator '${forbidden}' is prohibited in read-only Database Workbench.`,
        403
      );
    }
  }

  const safePipeline: Array<Record<string, unknown>> = [];
  for (const stage of params.pipeline) {
    const keys = Object.keys(stage || {});
    if (keys.length !== 1 || !ALLOWED_AGG_STAGES.has(keys[0])) {
      throw new DomainRuleError(
        'UNSAFE_AGGREGATION_STAGE',
        `Only allowlisted read-only stages ($match, $project, $sort, $group, $count, $limit) are permitted.`,
        403
      );
    }
    const stageKey = keys[0];
    if (stageKey === '$limit') {
      const n = Math.max(1, Math.min(200, Number(stage.$limit || 50)));
      safePipeline.push({ $limit: n });
    } else {
      safePipeline.push(stage);
    }
  }

  if (!safePipeline.some((s) => '$limit' in s)) {
    safePipeline.push({ $limit: 200 });
  }

  const db = params.mongoAdapter?.getConnectedDb() ?? null;
  if (db) {
    const raw = (await db.collection(entry.collectionName).aggregate(safePipeline).toArray()) as Array<
      Record<string, unknown>
    >;
    return {
      collectionName: entry.collectionName,
      stageCount: safePipeline.length,
      results: raw.map((r) => redactSensitiveDocumentFields(r, entry)),
    };
  }

  // Deterministic in-memory execution for $match, $group, $count, $sort, $project, $limit when offline/isolated
  let rows = getCollectionArrayFromState(params.state, entry).map((r) =>
    redactSensitiveDocumentFields(r, entry)
  );
  for (const stage of safePipeline) {
    if ('$match' in stage && typeof stage.$match === 'object' && stage.$match) {
      const m = stage.$match as Record<string, unknown>;
      rows = rows.filter((doc) => Object.entries(m).every(([k, v]) => doc[k] === v));
    } else if ('$group' in stage && typeof stage.$group === 'object' && stage.$group) {
      const g = stage.$group as Record<string, unknown>;
      const idExpr = String(g._id || '');
      const fieldName = idExpr.startsWith('$') ? idExpr.slice(1) : null;
      const buckets = new Map<string, { _id: unknown; rows: Array<Record<string, unknown>> }>();
      for (const r of rows) {
        const keyVal = fieldName ? r[fieldName] ?? null : null;
        const mapKey = String(keyVal);
        if (!buckets.has(mapKey)) buckets.set(mapKey, { _id: keyVal, rows: [] });
        buckets.get(mapKey)!.rows.push(r);
      }
      rows = Array.from(buckets.values()).map((b) => {
        const out: Record<string, unknown> = { _id: b._id };
        for (const [accKey, accSpec] of Object.entries(g)) {
          if (accKey === '_id') continue;
          if (accSpec && typeof accSpec === 'object' && '$sum' in (accSpec as Record<string, unknown>)) {
            const sumExpr = (accSpec as Record<string, unknown>).$sum;
            if (sumExpr === 1) {
              out[accKey] = b.rows.length;
            } else if (typeof sumExpr === 'string' && sumExpr.startsWith('$')) {
              const fn = sumExpr.slice(1);
              out[accKey] = b.rows.reduce((s, x) => s + Number(x[fn] || 0), 0);
            }
          }
        }
        return out;
      });
    } else if ('$count' in stage && typeof stage.$count === 'string') {
      rows = [{ [stage.$count]: rows.length }];
    } else if ('$sort' in stage && typeof stage.$sort === 'object' && stage.$sort) {
      const entries = Object.entries(stage.$sort as Record<string, number>);
      rows = [...rows].sort((a, b) => {
        for (const [k, dir] of entries) {
          const av = String(a[k] ?? '');
          const bv = String(b[k] ?? '');
          if (av !== bv) return av > bv ? dir : -dir;
        }
        return 0;
      });
    } else if ('$limit' in stage) {
      rows = rows.slice(0, Number(stage.$limit || 200));
    }
  }

  return {
    collectionName: entry.collectionName,
    stageCount: safePipeline.length,
    results: rows,
  };
}

// ============================================================================
// 5. INTEGRITY DIAGNOSTICS, INDEXES & SAFE MAINTENANCE
// ============================================================================

export interface DataIntegrityFinding {
  code: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  collectionName: string;
  documentId: string;
  tenantId: string | null;
  message: string;
}

export function runDataIntegrityChecks(state: PlatformStateSnapshot): {
  checkedAt: string;
  healthy: boolean;
  totalIssues: number;
  findings: DataIntegrityFinding[];
} {
  const findings: DataIntegrityFinding[] = [];
  const tenantIds = new Set(state.tenants.map((t) => t.tenantId));
  const roomIds = new Set(state.rooms.map((r) => r.id));
  const seatIds = new Set(state.seats.map((s) => s.id));
  const studentIds = new Set(state.students.map((s) => s.id));
  const orgUnitIds = new Set((state.orgUnits || []).map((u) => u.id));
  const roleIds = new Set(state.roles.map((r) => r.internalRoleId));

  // 1. Seats referencing missing rooms
  for (const seat of state.seats) {
    if (!roomIds.has(seat.roomId)) {
      findings.push({
        code: 'ORPHANED_SEAT_ROOM',
        severity: 'HIGH',
        collectionName: MONGO_COLLECTIONS.SEATS,
        documentId: seat.id,
        tenantId: seat.tenantId,
        message: `Seat '${seat.seatLabel}' (${seat.id}) references non-existent room '${seat.roomId}'.`,
      });
    }
  }

  // 2. Active occupancy edges missing seat or student
  for (const edge of state.occupancyEdges || []) {
    if (edge.occupancyStatus === 'ACTIVE_OCCUPANT') {
      if (!seatIds.has(edge.seatId)) {
        findings.push({
          code: 'ORPHANED_OCCUPANCY_SEAT',
          severity: 'HIGH',
          collectionName: MONGO_COLLECTIONS.OCCUPANCY_EDGES,
          documentId: edge.id,
          tenantId: edge.tenantId,
          message: `Occupancy edge '${edge.id}' references missing seat '${edge.seatId}'.`,
        });
      }
      if (!studentIds.has(edge.studentId)) {
        findings.push({
          code: 'ORPHANED_OCCUPANCY_STUDENT',
          severity: 'HIGH',
          collectionName: MONGO_COLLECTIONS.OCCUPANCY_EDGES,
          documentId: edge.id,
          tenantId: edge.tenantId,
          message: `Occupancy edge '${edge.id}' references missing student '${edge.studentId}'.`,
        });
      }
    }
  }

  // 3. Org units referencing missing parents
  for (const unit of state.orgUnits || []) {
    if (unit.parentId && !orgUnitIds.has(unit.parentId)) {
      findings.push({
        code: 'BROKEN_ORG_UNIT_PARENT',
        severity: 'MEDIUM',
        collectionName: MONGO_COLLECTIONS.ORG_UNITS,
        documentId: unit.id,
        tenantId: unit.tenantId,
        message: `Organizational unit '${unit.name}' references missing parent '${unit.parentId}'.`,
      });
    }
  }

  // 4. Users with unknown tenant, unknown internalRoleId, or duplicate registration number per tenant
  const seenRegByTenant = new Set<string>();
  for (const user of state.users) {
    if (user.tenantId !== PLATFORM_TENANT_ID && !tenantIds.has(user.tenantId)) {
      findings.push({
        code: 'USER_MISSING_TENANT',
        severity: 'HIGH',
        collectionName: MONGO_COLLECTIONS.USERS,
        documentId: user.id,
        tenantId: user.tenantId,
        message: `User '${user.email}' references unknown tenant '${user.tenantId}'.`,
      });
    }
    if (user.internalRoleId && !roleIds.has(user.internalRoleId)) {
      findings.push({
        code: 'USER_UNKNOWN_ROLE',
        severity: 'MEDIUM',
        collectionName: MONGO_COLLECTIONS.USERS,
        documentId: user.id,
        tenantId: user.tenantId,
        message: `User '${user.email}' references unknown role '${user.internalRoleId}'.`,
      });
    }
    if (user.registrationNumber) {
      const key = `${user.tenantId}::${user.registrationNumber.trim().toUpperCase()}`;
      if (seenRegByTenant.has(key)) {
        findings.push({
          code: 'DUPLICATE_REGISTRATION_NUMBER',
          severity: 'HIGH',
          collectionName: MONGO_COLLECTIONS.USERS,
          documentId: user.id,
          tenantId: user.tenantId,
          message: `Duplicate registrationNumber '${user.registrationNumber}' inside tenant '${user.tenantId}'.`,
        });
      }
      seenRegByTenant.add(key);
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    healthy: findings.length === 0,
    totalIssues: findings.length,
    findings,
  };
}

export async function createCollectionIndex(params: {
  mongoAdapter: MongoStorageAdapter | null;
  repository: DurableTransactionalRepository;
  collectionName: string;
  field: string;
  direction: 1 | -1;
  unique: boolean;
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<{ collectionName: string; indexName: string }> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  const safeField = assertSafeFieldName(params.field);
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new DomainRuleError('REASON_REQUIRED', 'Audit reason (min 5 chars) required for index creation.', 400);
  }

  const indexName = `idx_admin_${safeField.replace(/\./g, '_')}_${params.direction === 1 ? 'asc' : 'desc'}`;
  const db = params.mongoAdapter?.getConnectedDb() ?? null;
  if (db) {
    await db.collection(entry.collectionName).createIndex(
      { [safeField]: params.direction },
      { unique: Boolean(params.unique), name: indexName }
    );
  }

  await params.repository.executeTransaction('db_admin_create_index', {}, (draft) => {
    appendAuditEvent(draft, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'DATA_GOVERNANCE',
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      actorRole: 'PLATFORM_STAFF',
      actingAuthority: 'PLATFORM_DATABASE_ADMIN',
      action: 'DB_INDEX_CREATED',
      targetResource: `${entry.collectionName}:${indexName}`,
      organizationalScope: PLATFORM_TENANT_ID,
      outcome: 'SUCCESS',
      reason: cleanReason,
      correlationId: params.correlationId || '',
      beforeStateRedacted: null,
      afterStateRedacted: { collectionName: entry.collectionName, field: safeField, direction: params.direction, unique: Boolean(params.unique), indexName },
    });
  });

  return { collectionName: entry.collectionName, indexName };
}

export async function runDatabaseMaintenanceAction(params: {
  repository: DurableTransactionalRepository;
  mongoAdapter: MongoStorageAdapter | null;
  actionType: 'PRUNE_STALE_EDITORS' | 'RECONCILE_VALIDATORS';
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<{ actionType: string; details: Record<string, unknown> }> {
  const cleanReason = (params.reason || '').trim() || 'Routine Platform Control Plane database maintenance';
  const details: Record<string, unknown> = {};

  if (params.actionType === 'PRUNE_STALE_EDITORS') {
    const cutoff = Date.now() - 30 * 60_000;
    const { result } = await params.repository.executeTransaction('db_maintenance_prune_editors', {}, (draft) => {
      const before = (draft.activeEditors || []).length;
      draft.activeEditors = (draft.activeEditors || []).filter(
        (ed) => Date.parse(ed.lastHeartbeatAt) > cutoff
      );
      const removed = before - draft.activeEditors.length;
      appendAuditEvent(draft, {
        tenantId: PLATFORM_TENANT_ID,
        category: 'DATA_GOVERNANCE',
        actorUserId: params.actorUserId,
        actorName: params.actorName,
        actorRole: 'PLATFORM_STAFF',
        actingAuthority: 'PLATFORM_DATABASE_ADMIN',
        action: 'DB_MAINTENANCE_EXECUTED',
        targetResource: MONGO_COLLECTIONS.ACTIVE_EDITORS,
        organizationalScope: PLATFORM_TENANT_ID,
        outcome: 'SUCCESS',
        reason: cleanReason,
        correlationId: params.correlationId || '',
        beforeStateRedacted: { activeEditorsCount: before },
        afterStateRedacted: { activeEditorsCount: draft.activeEditors.length, removed },
      });
      return { removed };
    });
    details.removedStaleEditorSessions = result.removed;
  } else if (params.actionType === 'RECONCILE_VALIDATORS') {
    const db = params.mongoAdapter?.getConnectedDb() ?? null;
    let verifiedCount = 0;
    if (db) {
      const cols = await db.listCollections().toArray();
      verifiedCount = cols.filter((c) => Boolean((c as { options?: { validator?: unknown } }).options?.validator)).length;
    }
    details.collectionsWithActiveValidators = verifiedCount;
    details.schemaRegistryCount = Object.keys(COLLECTION_JSON_SCHEMAS).length;
  }

  return { actionType: params.actionType, details };
}

// ============================================================================
// 6. SAFE EXPORT & VALIDATED IMPORT (CSV / JSON)
// ============================================================================

export async function exportDatabaseCollectionSlice(params: {
  mongoAdapter: MongoStorageAdapter | null;
  state: PlatformStateSnapshot;
  collectionName: string;
  tenantId?: string;
  format: 'json' | 'csv';
}): Promise<{
  collectionName: string;
  format: 'json' | 'csv';
  recordCount: number;
  contentType: string;
  filename: string;
  content: string;
}> {
  const listed = await listCollectionDocuments({
    mongoAdapter: params.mongoAdapter,
    state: params.state,
    collectionName: params.collectionName,
    tenantId: params.tenantId,
    page: 1,
    pageSize: 1000,
  });

  const safeName = listed.collection.collectionName.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (params.format === 'csv') {
    const headers = Array.from(
      new Set(listed.documents.flatMap((doc) => Object.keys(doc)))
    );
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...listed.documents.map((doc) => headers.map((h) => escapeCsvCell(doc[h])).join(',')),
    ];
    return {
      collectionName: listed.collection.collectionName,
      format: 'csv',
      recordCount: listed.documents.length,
      contentType: 'text/csv; charset=utf-8',
      filename: `${safeName}_redacted_export.csv`,
      content: lines.join('\n'),
    };
  }

  return {
    collectionName: listed.collection.collectionName,
    format: 'json',
    recordCount: listed.documents.length,
    contentType: 'application/json; charset=utf-8',
    filename: `${safeName}_redacted_export.json`,
    content: JSON.stringify(listed.documents, null, 2),
  };
}

export interface DatabaseImportPreviewRow {
  rowIndex: number;
  primaryKeyValue: string;
  valid: boolean;
  action: 'INSERT' | 'SKIP_DUPLICATE' | 'UPDATE_EXISTING' | 'INVALID';
  errors: string[];
  mappedDocument: Record<string, unknown>;
}

export function previewDatabaseImport(params: {
  state: PlatformStateSnapshot;
  collectionName: string;
  format: 'json' | 'csv';
  rawContent: string;
  fieldMapping?: Record<string, string>;
  duplicateMode?: 'SKIP' | 'UPSERT' | 'REJECT';
}): {
  collectionName: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  rows: DatabaseImportPreviewRow[];
} {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  assertMutableCollection(entry);

  let rawObjects: Array<Record<string, unknown>> = [];
  if (params.format === 'csv') {
    rawObjects = parseRfc4180Csv(params.rawContent);
  } else {
    const parsed = JSON.parse(params.rawContent);
    if (!Array.isArray(parsed)) {
      throw new DomainRuleError('VALIDATION_ERROR', 'JSON import payload must be an array of documents.', 400);
    }
    rawObjects = parsed;
  }

  const existingList = getCollectionArrayFromState(params.state, entry);
  const existingKeys = new Set(existingList.map((d) => String(d[entry.primaryKey] || '')));
  const seenInBatch = new Set<string>();
  const dupMode = params.duplicateMode || 'SKIP';

  const rows: DatabaseImportPreviewRow[] = rawObjects.map((raw, idx) => {
    const mapped: Record<string, unknown> = {};
    if (params.fieldMapping && Object.keys(params.fieldMapping).length > 0) {
      for (const [src, target] of Object.entries(params.fieldMapping)) {
        if (target && raw[src] !== undefined) mapped[target] = raw[src];
      }
    } else {
      Object.assign(mapped, raw);
    }

    const errors: string[] = [];
    try {
      assertNoDangerousObjectKeys(mapped);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : 'Forbidden operator key.');
    }

    for (const reqField of entry.requiredFields) {
      if (mapped[reqField] === undefined || mapped[reqField] === null || mapped[reqField] === '') {
        errors.push(`Missing required field '${reqField}'.`);
      }
    }

    const pkVal = String(mapped[entry.primaryKey] || '').trim();
    const isDuplicate = pkVal.length > 0 && (existingKeys.has(pkVal) || seenInBatch.has(pkVal));
    if (pkVal) seenInBatch.add(pkVal);

    if (isDuplicate && dupMode === 'REJECT') {
      errors.push(`Duplicate ${entry.primaryKey} '${pkVal}' rejected.`);
    }

    let action: DatabaseImportPreviewRow['action'] = 'INSERT';
    if (errors.length > 0) {
      action = 'INVALID';
    } else if (isDuplicate) {
      action = dupMode === 'UPSERT' ? 'UPDATE_EXISTING' : 'SKIP_DUPLICATE';
    }

    return {
      rowIndex: idx + 1,
      primaryKeyValue: pkVal,
      valid: errors.length === 0,
      action,
      errors,
      mappedDocument: mapped,
    };
  });

  return {
    collectionName: entry.collectionName,
    totalRows: rows.length,
    validRows: rows.filter((r) => r.valid && r.action !== 'SKIP_DUPLICATE').length,
    invalidRows: rows.filter((r) => !r.valid).length,
    duplicateRows: rows.filter((r) => r.action === 'SKIP_DUPLICATE' || r.action === 'UPDATE_EXISTING').length,
    rows,
  };
}

export async function executeDatabaseImport(params: {
  repository: DurableTransactionalRepository;
  collectionName: string;
  format: 'json' | 'csv';
  rawContent: string;
  fieldMapping?: Record<string, string>;
  duplicateMode?: 'SKIP' | 'UPSERT' | 'REJECT';
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<{
  collectionName: string;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
}> {
  const entry = resolveCollectionCatalogEntry(params.collectionName);
  assertMutableCollection(entry);
  const cleanReason = (params.reason || '').trim() || 'Database Administration verified bulk import';

  return (
    await params.repository.executeTransaction(
      `db_admin_import_${entry.collectionName}`,
      { requireAcidTransactions: true },
      (draft) => {
        const preview = previewDatabaseImport({
          state: draft,
          collectionName: params.collectionName,
          format: params.format,
          rawContent: params.rawContent,
          fieldMapping: params.fieldMapping,
          duplicateMode: params.duplicateMode,
        });

        if (preview.invalidRows > 0) {
          throw new DomainRuleError(
            'IMPORT_VALIDATION_FAILED',
            `Import rejected: ${preview.invalidRows} row(s) failed schema or duplicate validation.`,
            400
          );
        }

        const list = [...getCollectionArrayFromState(draft, entry)];
        let insertedCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;

        for (const row of preview.rows) {
          if (row.action === 'SKIP_DUPLICATE') {
            skippedCount += 1;
            continue;
          }
          const idx = list.findIndex(
            (d) => String(d[entry.primaryKey] || '') === row.primaryKeyValue
          );
          if (idx >= 0) {
            validateDocumentDomainSafety({
              state: draft,
              entry,
              mode: 'UPDATE',
              existingDoc: list[idx],
              candidateDoc: row.mappedDocument,
            });
            list[idx] = { ...list[idx], ...row.mappedDocument };
            updatedCount += 1;
          } else {
            validateDocumentDomainSafety({
              state: draft,
              entry,
              mode: 'CREATE',
              existingDoc: null,
              candidateDoc: row.mappedDocument,
            });
            list.push(row.mappedDocument);
            insertedCount += 1;
          }
        }

        setCollectionArrayOnState(draft, entry, list);
        appendAuditEvent(draft, {
          tenantId: PLATFORM_TENANT_ID,
          category: 'DATA_GOVERNANCE',
          actorUserId: params.actorUserId,
          actorName: params.actorName,
          actorRole: 'PLATFORM_STAFF',
          actingAuthority: 'PLATFORM_DATABASE_ADMIN',
          action: 'DB_COLLECTION_IMPORT_EXECUTED',
          targetResource: entry.collectionName,
          organizationalScope: PLATFORM_TENANT_ID,
          outcome: 'SUCCESS',
          reason: cleanReason,
          correlationId: params.correlationId || '',
          beforeStateRedacted: null,
          afterStateRedacted: { insertedCount, updatedCount, skippedCount },
        });

        return {
          collectionName: entry.collectionName,
          insertedCount,
          updatedCount,
          skippedCount,
        };
      }
    )
  ).result;
}

// ============================================================================
// 7. VERIFIED APPLICATION SNAPSHOTS & SAFEGUARDED RESTORE
// ============================================================================

function buildSnapshotPayload(
  state: PlatformStateSnapshot,
  scopeType: DatabaseSnapshotRecord['scopeType'],
  targetTenantId?: string | null,
  selectedCollections?: string[]
): {
  payload: Record<string, Array<Record<string, unknown>>>;
  includedCollections: string[];
  documentCountsByCollection: Record<string, number>;
  totalDocuments: number;
} {
  const payload: Record<string, Array<Record<string, unknown>>> = {};
  const includedCollections: string[] = [];
  const documentCountsByCollection: Record<string, number> = {};
  let totalDocuments = 0;

  const selectedSet =
    scopeType === 'COLLECTIONS_SELECTED' && selectedCollections?.length
      ? new Set(selectedCollections)
      : null;

  for (const mapping of SNAPSHOT_RESTORE_KEYS) {
    if (selectedSet && !selectedSet.has(mapping.collectionName)) continue;
    const raw = ((state[mapping.snapshotKey] as unknown[]) || []) as Array<Record<string, unknown>>;
    const entry = CATALOG_BY_NAME.get(mapping.collectionName);
    const filtered =
      scopeType === 'TENANT_SCOPED' && targetTenantId && entry?.tenantScoped
        ? raw.filter((doc) => String(doc.tenantId || '') === targetTenantId)
        : raw;

    payload[mapping.collectionName] = structuredClone(filtered);
    includedCollections.push(mapping.collectionName);
    documentCountsByCollection[mapping.collectionName] = filtered.length;
    totalDocuments += filtered.length;
  }

  return {
    payload,
    includedCollections,
    documentCountsByCollection,
    totalDocuments,
  };
}

export async function createApplicationSnapshot(params: {
  repository: DurableTransactionalRepository;
  label: string;
  scopeType?: DatabaseSnapshotRecord['scopeType'];
  targetTenantId?: string | null;
  selectedCollections?: string[];
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<Omit<DatabaseSnapshotRecord, 'snapshotPayloadJson'>> {
  const cleanLabel = (params.label || '').trim();
  if (cleanLabel.length < 2) {
    throw new DomainRuleError('VALIDATION_ERROR', 'Snapshot label must be at least 2 characters.', 400);
  }
  const cleanReason = (params.reason || '').trim() || 'Verified Database Control Plane checkpoint';
  const scopeType = params.scopeType || 'FULL_PLATFORM';

  const { result } = await params.repository.executeTransaction(
    'db_admin_create_snapshot',
    { requireAcidTransactions: true },
    (draft) => {
      const built = buildSnapshotPayload(
        draft,
        scopeType,
        params.targetTenantId || null,
        params.selectedCollections
      );
      const serialized = JSON.stringify(built.payload);
      const checksumSha256 = crypto.createHash('sha256').update(serialized).digest('hex');
      const nowIso = new Date().toISOString();

      const record: DatabaseSnapshotRecord = {
        id: `snap_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        label: cleanLabel,
        scopeType,
        targetTenantId: params.targetTenantId || null,
        includedCollections: built.includedCollections,
        documentCountsByCollection: built.documentCountsByCollection,
        totalDocuments: built.totalDocuments,
        checksumSha256,
        createdByUserId: params.actorUserId,
        createdByName: params.actorName,
        reason: cleanReason,
        status: 'VERIFIED',
        snapshotPayloadJson: serialized,
        createdAt: nowIso,
        lastRestoredAt: null,
        lastRestoredByUserId: null,
      };

      draft.dbSnapshots = [record, ...(draft.dbSnapshots || [])];

      appendAuditEvent(draft, {
        tenantId: params.targetTenantId || PLATFORM_TENANT_ID,
        category: 'DATA_GOVERNANCE',
        actorUserId: params.actorUserId,
        actorName: params.actorName,
        actorRole: 'PLATFORM_STAFF',
        actingAuthority: 'PLATFORM_DATABASE_ADMIN',
        action: 'DB_SNAPSHOT_CREATED',
        targetResource: `dbSnapshot:${record.id}`,
        organizationalScope: params.targetTenantId || PLATFORM_TENANT_ID,
        outcome: 'SUCCESS',
        reason: cleanReason,
        correlationId: params.correlationId || '',
        beforeStateRedacted: null,
        afterStateRedacted: {
          snapshotId: record.id,
          label: record.label,
          scopeType: record.scopeType,
          totalDocuments: record.totalDocuments,
          checksumSha256: record.checksumSha256,
        },
      });

      const { snapshotPayloadJson: _omitted, ...summary } = record;
      return summary;
    }
  );

  return result;
}

export function listApplicationSnapshots(
  state: PlatformStateSnapshot
): Array<Omit<DatabaseSnapshotRecord, 'snapshotPayloadJson'>> {
  return (state.dbSnapshots || []).map((snap) => {
    const { snapshotPayloadJson: _omitted, ...summary } = snap;
    return summary;
  });
}

export function previewSnapshotRestore(
  state: PlatformStateSnapshot,
  snapshotId: string
): {
  snapshotId: string;
  label: string;
  scopeType: DatabaseSnapshotRecord['scopeType'];
  targetTenantId: string | null;
  checksumVerified: boolean;
  createdAt: string;
  collectionDeltas: Array<{
    collectionName: string;
    currentCount: number;
    snapshotCount: number;
    delta: number;
  }>;
} {
  const snap = (state.dbSnapshots || []).find((s) => s.id === snapshotId);
  if (!snap) {
    throw new DomainRuleError('SNAPSHOT_NOT_FOUND', `Snapshot '${snapshotId}' does not exist.`, 404);
  }

  const actualHash = crypto.createHash('sha256').update(snap.snapshotPayloadJson).digest('hex');
  const checksumVerified = actualHash === snap.checksumSha256;
  const parsed = JSON.parse(snap.snapshotPayloadJson) as Record<string, Array<Record<string, unknown>>>;

  const collectionDeltas = snap.includedCollections.map((colName) => {
    const mapping = SNAPSHOT_RESTORE_KEYS.find((m) => m.collectionName === colName);
    const catalog = CATALOG_BY_NAME.get(colName);
    const rawCurrent = mapping
      ? (((state[mapping.snapshotKey] as unknown[]) || []) as Array<Record<string, unknown>>)
      : [];
    const scopedCurrent =
      snap.scopeType === 'TENANT_SCOPED' && snap.targetTenantId && catalog?.tenantScoped
        ? rawCurrent.filter((d) => String(d.tenantId || '') === snap.targetTenantId)
        : rawCurrent;
    const snapCount = Array.isArray(parsed[colName]) ? parsed[colName].length : 0;
    return {
      collectionName: colName,
      currentCount: scopedCurrent.length,
      snapshotCount: snapCount,
      delta: snapCount - scopedCurrent.length,
    };
  });

  return {
    snapshotId: snap.id,
    label: snap.label,
    scopeType: snap.scopeType,
    targetTenantId: snap.targetTenantId || null,
    checksumVerified,
    createdAt: snap.createdAt,
    collectionDeltas,
  };
}

export async function restoreApplicationSnapshot(params: {
  repository: DurableTransactionalRepository;
  snapshotId: string;
  confirmRestoreToken: string;
  actorUserId: string;
  actorName: string;
  reason: string;
  correlationId?: string;
}): Promise<{
  restoredSnapshotId: string;
  safeguardSnapshotId: string;
  restoredCollections: string[];
  restoredAt: string;
}> {
  if (params.confirmRestoreToken !== 'CONFIRM_RESTORE') {
    throw new DomainRuleError(
      'RESTORE_CONFIRMATION_REQUIRED',
      'Snapshot restore aborted: explicit confirmation token "CONFIRM_RESTORE" is required.',
      400
    );
  }
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new DomainRuleError('REASON_REQUIRED', 'Restore requires an audit reason (min 5 chars).', 400);
  }

  const { result } = await params.repository.executeTransaction(
    'db_admin_restore_snapshot',
    { requireAcidTransactions: true },
    (draft) => {
      const snapIdx = (draft.dbSnapshots || []).findIndex((s) => s.id === params.snapshotId);
      if (snapIdx === -1) {
        throw new DomainRuleError('SNAPSHOT_NOT_FOUND', `Snapshot '${params.snapshotId}' not found.`, 404);
      }

      const targetSnap = draft.dbSnapshots![snapIdx];
      const verifiedHash = crypto
        .createHash('sha256')
        .update(targetSnap.snapshotPayloadJson)
        .digest('hex');
      if (verifiedHash !== targetSnap.checksumSha256) {
        throw new DomainRuleError(
          'SNAPSHOT_CHECKSUM_MISMATCH',
          'Snapshot integrity verification failed (SHA-256 mismatch). Restore aborted.',
          409
        );
      }

      // 1. Automatically capture pre-restore safeguard checkpoint before mutating state
      const safeguardBuilt = buildSnapshotPayload(
        draft,
        targetSnap.scopeType,
        targetSnap.targetTenantId || null,
        targetSnap.includedCollections
      );
      const safeguardSerialized = JSON.stringify(safeguardBuilt.payload);
      const safeguardRecord: DatabaseSnapshotRecord = {
        id: `snap_safeguard_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        label: `Pre-Restore Safeguard before ${targetSnap.id}`,
        scopeType: 'PRE_RESTORE_SAFEGUARD',
        targetTenantId: targetSnap.targetTenantId || null,
        includedCollections: safeguardBuilt.includedCollections,
        documentCountsByCollection: safeguardBuilt.documentCountsByCollection,
        totalDocuments: safeguardBuilt.totalDocuments,
        checksumSha256: crypto.createHash('sha256').update(safeguardSerialized).digest('hex'),
        createdByUserId: params.actorUserId,
        createdByName: params.actorName,
        reason: `Automatic safeguard prior to restoring '${targetSnap.id}': ${cleanReason}`,
        status: 'VERIFIED',
        snapshotPayloadJson: safeguardSerialized,
        createdAt: new Date().toISOString(),
        lastRestoredAt: null,
        lastRestoredByUserId: null,
      };

      // 2. Restore target collections atomically (preserving protected ledgers & safeguard snapshot)
      const parsedPayload = JSON.parse(targetSnap.snapshotPayloadJson) as Record<
        string,
        Array<Record<string, unknown>>
      >;
      const restoredCollections: string[] = [];

      for (const colName of targetSnap.includedCollections) {
        const mapping = SNAPSHOT_RESTORE_KEYS.find((m) => m.collectionName === colName);
        if (!mapping) continue;
        const catalog = CATALOG_BY_NAME.get(colName);
        const restoredDocs = Array.isArray(parsedPayload[colName])
          ? structuredClone(parsedPayload[colName])
          : [];

        if (
          targetSnap.scopeType === 'TENANT_SCOPED' &&
          targetSnap.targetTenantId &&
          catalog?.tenantScoped
        ) {
          const currentAll = ((draft[mapping.snapshotKey] as unknown[]) || []) as Array<
            Record<string, unknown>
          >;
          const preservedOtherTenants = currentAll.filter(
            (d) => String(d.tenantId || '') !== targetSnap.targetTenantId
          );
          (draft as unknown as Record<string, unknown>)[mapping.snapshotKey as string] = [
            ...preservedOtherTenants,
            ...restoredDocs,
          ];
        } else {
          (draft as unknown as Record<string, unknown>)[mapping.snapshotKey as string] = restoredDocs;
        }
        restoredCollections.push(colName);
      }

      const nowIso = new Date().toISOString();
      draft.dbSnapshots![snapIdx] = {
        ...targetSnap,
        status: 'RESTORED_FROM',
        lastRestoredAt: nowIso,
        lastRestoredByUserId: params.actorUserId,
      };
      draft.dbSnapshots = [safeguardRecord, ...(draft.dbSnapshots || [])];

      appendAuditEvent(draft, {
        tenantId: targetSnap.targetTenantId || PLATFORM_TENANT_ID,
        category: 'DATA_GOVERNANCE',
        actorUserId: params.actorUserId,
        actorName: params.actorName,
        actorRole: 'PLATFORM_STAFF',
        actingAuthority: 'PLATFORM_DATABASE_ADMIN',
        action: 'DB_SNAPSHOT_RESTORED',
        targetResource: `dbSnapshot:${targetSnap.id}`,
        organizationalScope: targetSnap.targetTenantId || PLATFORM_TENANT_ID,
        outcome: 'SUCCESS',
        reason: cleanReason,
        correlationId: params.correlationId || '',
        beforeStateRedacted: { safeguardSnapshotId: safeguardRecord.id },
        afterStateRedacted: {
          restoredSnapshotId: targetSnap.id,
          restoredCollections,
          restoredAt: nowIso,
        },
      });

      return {
        restoredSnapshotId: targetSnap.id,
        safeguardSnapshotId: safeguardRecord.id,
        restoredCollections,
        restoredAt: nowIso,
      };
    }
  );

  return result;
}
