/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative MongoDB Atlas Persistence Engine, Schema Validator, Index Manager,
 * Fail-Closed Tenant Query Guardrail (`TenantScopedStore`), Optimistic Concurrency Control,
 * Multi-Document ACID Transaction Helper, and Versioned Migration Runner.
 *
 * Security & Architectural Invariants:
 * - Reads `MONGODB_URI` strictly via server-side `getMongoClient()` (from `src/server/mongoConnection.ts`)
 *   or an isolated ephemeral test database override (`testDbName`).
 * - Never exposes connection URIs, credentials, or raw driver stack internals.
 * - Normalizes platform, tenant, hierarchy, auth, session, rate-limit, governance, and audit records
 *   into dedicated schema-validated collections (zero monolithic 16 MB state blobs).
 * - Enforces fail-closed `tenantId` scoping on every multi-tenant collection query.
 */

import crypto from 'crypto';
import {
  ClientSession,
  Collection,
  Db,
  Document,
  Filter,
  MongoClient,
  ReadConcern,
  WriteConcern,
} from 'mongodb';
import { getMongoClient } from '../server/mongoConnection';
import { computeCanonicalAuditHash } from './auditChain';
import { DomainRuleError } from './engine';
import { CANONICAL_ROLES, DEFAULT_PLATFORM_FEATURE_FLAGS } from './seed';
import { PlatformStateSnapshot } from './types';

export const MONGO_COLLECTIONS = {
  SCHEMA_MIGRATIONS: 'dormex_schema_migrations',
  PLATFORM_CONFIG: 'dormex_platform_config',
  DEVELOPER_PRINCIPALS: 'dormex_developer_principals',
  INSTITUTIONS: 'dormex_institutions',
  HIERARCHY_SCHEMAS: 'dormex_hierarchy_schemas',
  CAMPUSES: 'dormex_campuses',
  ORG_UNITS: 'dormex_org_units',
  BUILDINGS: 'dormex_buildings',
  FLOORS: 'dormex_floors',
  ROOMS: 'dormex_rooms',
  SEATS: 'dormex_seats',
  PHYSICAL_CONTAINMENT_EDGES: 'dormex_physical_containment_edges',
  ORG_MEMBERSHIP_EDGES: 'dormex_org_membership_edges',
  REPORTING_EDGES: 'dormex_reporting_edges',
  AUTHORITY_ASSIGNMENTS: 'dormex_authority_assignments',
  OCCUPANCY_EDGES: 'dormex_occupancy_edges',
  ROLES: 'dormex_roles',
  USERS: 'dormex_users',
  USER_CREDENTIALS: 'dormex_user_credentials',
  SESSIONS: 'dormex_sessions',
  AUTH_RATE_LIMITS: 'dormex_auth_rate_limits',
  PASSWORD_RECOVERY_TOKENS: 'dormex_password_recovery_tokens',
  TEMPORARY_DELEGATIONS: 'dormex_temporary_delegations',
  INSTITUTION_ACCESS_REQUESTS: 'dormex_institution_access_requests',
  INSTITUTION_HANDOVER_RECORDS: 'dormex_institution_handover_records',
  SUPPORT_ACCESS_GRANTS: 'dormex_support_access_grants',
  AUDIT_EVENTS: 'dormex_audit_events',
  AUDIT_CHAIN_HEADS: 'dormex_audit_chain_heads',
  BACKGROUND_JOBS: 'dormex_background_jobs',
  DISTRIBUTED_LOCKS: 'dormex_distributed_locks',
  STORED_FILES: 'dormex_stored_files',
  NOTIFICATIONS: 'dormex_notifications',
  IDEMPOTENCY_KEYS: 'dormex_idempotency_keys',
  // Operational domain collections normalized per document
  STUDENTS: 'dormex_students',
  CYCLES: 'dormex_allocation_cycles',
  POOLS: 'dormex_allocation_pools',
  WAITING_ROOM: 'dormex_waiting_room_entries',
  COMPLAINTS: 'dormex_complaints',
  ROOM_CHANGES: 'dormex_room_changes',
  DEPUTY_ACTIONS: 'dormex_deputy_actions',
  FLOOR_PLAN_REVISIONS: 'dormex_floor_plan_revisions',
  HIERARCHY_REVISIONS: 'dormex_hierarchy_revisions',
  ACTIVE_EDITORS: 'dormex_active_editors',
  PLATFORM_REQUESTS: 'dormex_platform_requests',
  GITHUB_WEBHOOK_EVENTS: 'dormex_github_webhook_events',
  RESOURCE_GOVERNANCE: 'dormex_resource_governance',
  RESOURCE_ASSIGNMENTS: 'dormex_resource_assignments',
  RESOURCE_SHARING_AGREEMENTS: 'dormex_resource_sharing_agreements',
  SAVED_FILTER_VIEWS: 'dormex_saved_filter_views',
  POLICY_NODES: 'dormex_policy_nodes',
  ONBOARDING_TEMPLATES: 'dormex_onboarding_templates',
  POLICY_VERSIONS: 'dormex_policy_versions',
  ALLOCATION_DECISIONS: 'dormex_allocation_decisions',
  PENALTY_CASES: 'dormex_penalty_cases',
  FIELD_DEFINITIONS: 'dormex_field_definitions',
  IDENTIFIER_VALIDATION_PROFILES: 'dormex_identifier_validation_profiles',
  ACADEMIC_SESSIONS: 'dormex_academic_sessions',
  ACADEMIC_YEAR_DEFINITIONS: 'dormex_academic_year_definitions',
  ACADEMIC_DEPARTMENTS: 'dormex_academic_departments',
  STUDENT_CATEGORIES: 'dormex_student_categories',
  HOSTEL_PROFILES: 'dormex_hostel_profiles',
  ALLOCATION_EXCEPTIONS: 'dormex_allocation_exceptions',
  ALLOCATION_ROUNDS: 'dormex_allocation_rounds',
  SEED_MANIFESTS: 'dormex_seed_manifests',
  // Platform Control Plane governance, provisioning, operators, and feature flags
  PLATFORM_APPROVALS: 'dormex_platform_approvals',
  PROVISIONING_RUNS: 'dormex_provisioning_runs',
  PLATFORM_OPERATORS: 'dormex_platform_operators',
  PLATFORM_FEATURE_FLAGS: 'dormex_platform_feature_flags',
  DB_SNAPSHOTS: 'dormex_db_snapshots',
} as const;

export const COLLECTION_JSON_SCHEMAS: Partial<Record<string, Document>> = {
  [MONGO_COLLECTIONS.INSTITUTIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['tenantId', 'slug', 'institutionName', 'lifecycleState', 'version'],
      properties: {
        tenantId: { bsonType: 'string', minLength: 2 },
        slug: { bsonType: 'string', minLength: 2 },
        institutionName: { bsonType: 'string', minLength: 2 },
        lifecycleState: {
          enum: [
            'DRAFT',
            'SUBMITTED',
            'INFO_REQUESTED',
            'REQUESTED',
            'UNDER_REVIEW',
            'APPROVED',
            'PROVISIONING',
            'READY_FOR_HANDOVER',
            'HANDOVER_PENDING',
            'ACTIVE_INSTITUTION',
            'ACTIVE',
            'REJECTED',
            'SUSPENDED',
            'CLOSED',
            'ARCHIVED',
          ],
        },
        version: { bsonType: 'int', minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.USERS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'email', 'canonicalRole', 'active'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        email: { bsonType: 'string', minLength: 3 },
        active: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.USER_CREDENTIALS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['userId', 'tenantId', 'passwordSaltHex', 'passwordHashHex', 'revoked'],
      properties: {
        userId: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        passwordSaltHex: { bsonType: 'string', minLength: 16 },
        passwordHashHex: { bsonType: 'string', minLength: 32 },
        revoked: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.SESSIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['sessionId', 'csrfToken', 'userId', 'tenantId', 'expiresAt', 'revoked'],
      properties: {
        sessionId: { bsonType: 'string', minLength: 32 },
        csrfToken: { bsonType: 'string', minLength: 16 },
        userId: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        expiresAt: { bsonType: 'date' },
        revoked: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'principalUserId', 'internalRoleId', 'scopeType', 'scopeTargetId', 'active'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        principalUserId: { bsonType: 'string', minLength: 2 },
        internalRoleId: { bsonType: 'string', minLength: 2 },
        scopeType: {
          enum: [
            'PLATFORM',
            'INSTITUTION',
            'CAMPUS',
            'ORG_UNIT',
            'HOSTEL',
            'BUILDING',
            'FLOOR',
            'ROOM',
            'RESOURCE',
            'OPERATION',
            'SELF',
          ],
        },
        scopeTargetId: { bsonType: 'string', minLength: 1 },
        active: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'delegatorUserId', 'delegateUserId', 'grantedPermissions', 'status', 'effectiveStart', 'effectiveEnd'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        delegatorUserId: { bsonType: 'string', minLength: 2 },
        delegateUserId: { bsonType: 'string', minLength: 2 },
        grantedPermissions: { bsonType: 'array', minItems: 1 },
        status: { enum: ['PENDING_APPROVAL', 'ACTIVE', 'EXPIRED', 'REVOKED', 'REJECTED'] },
      },
    },
  },
  [MONGO_COLLECTIONS.AUDIT_EVENTS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'category', 'action', 'outcome', 'timestamp', 'sequence', 'prevEventHash', 'eventHash'],
      properties: {
        id: { bsonType: 'string', minLength: 4 },
        tenantId: { bsonType: 'string', minLength: 2 },
        sequence: { bsonType: 'int', minimum: 1 },
        prevEventHash: { bsonType: 'string', minLength: 6 },
        eventHash: { bsonType: 'string', minLength: 32 },
        outcome: { enum: ['SUCCESS', 'DENIED', 'CONFLICT', 'OVERRIDDEN'] },
      },
    },
  },
  [MONGO_COLLECTIONS.CAMPUSES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'code', 'name', 'active'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        code: { bsonType: 'string', minLength: 1 },
        name: { bsonType: 'string', minLength: 1 },
        active: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.ORG_UNITS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'unitType', 'name', 'code', 'active'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        unitType: { bsonType: 'string', minLength: 2 },
        name: { bsonType: 'string', minLength: 1 },
        code: { bsonType: 'string', minLength: 1 },
        active: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.BUILDINGS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'code', 'name', 'totalPhysicalSeats', 'occupiedSeats'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        code: { bsonType: 'string', minLength: 1 },
        name: { bsonType: 'string', minLength: 1 },
        totalPhysicalSeats: { bsonType: ['int', 'double', 'long'], minimum: 0 },
        occupiedSeats: { bsonType: ['int', 'double', 'long'], minimum: 0 },
      },
    },
  },
  [MONGO_COLLECTIONS.ROOMS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'buildingId', 'floorId', 'roomNumber', 'capacity'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        buildingId: { bsonType: 'string', minLength: 2 },
        floorId: { bsonType: 'string', minLength: 2 },
        roomNumber: { bsonType: 'string', minLength: 1 },
        capacity: { bsonType: ['int', 'double', 'long'], minimum: 0 },
      },
    },
  },
  [MONGO_COLLECTIONS.SEATS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'buildingId', 'roomId', 'seatLabel', 'status'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        buildingId: { bsonType: 'string', minLength: 2 },
        roomId: { bsonType: 'string', minLength: 2 },
        seatLabel: { bsonType: 'string', minLength: 1 },
        status: { bsonType: 'string', minLength: 2 },
      },
    },
  },
  [MONGO_COLLECTIONS.OCCUPANCY_EDGES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'seatId', 'studentId', 'occupancyStatus'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        seatId: { bsonType: 'string', minLength: 2 },
        studentId: { bsonType: 'string', minLength: 2 },
        occupancyStatus: { enum: ['ACTIVE_OCCUPANT', 'RELEASED', 'TRANSFERRED'] },
      },
    },
  },
  [MONGO_COLLECTIONS.STORED_FILES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'uploadedByUserId', 'originalName', 'mimeType', 'sizeBytes', 'sha256Hex', 'storageProvider', 'storageKey'],
      properties: {
        id: { bsonType: 'string', minLength: 4 },
        tenantId: { bsonType: 'string', minLength: 2 },
        uploadedByUserId: { bsonType: 'string', minLength: 2 },
        originalName: { bsonType: 'string', minLength: 1 },
        mimeType: { bsonType: 'string', minLength: 3 },
        sizeBytes: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        sha256Hex: { bsonType: 'string', minLength: 64 },
        storageProvider: { enum: ['s3_compatible', 'mongodb_gridfs', 'local_dev'] },
        storageKey: { bsonType: 'string', minLength: 5 },
      },
    },
  },
  [MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'requestedByDeveloperId', 'status', 'expiresAt'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        requestedByDeveloperId: { bsonType: 'string', minLength: 2 },
        status: { enum: ['REQUESTED', 'APPROVED', 'REJECTED', 'EXPIRED', 'REVOKED'] },
      },
    },
  },
  [MONGO_COLLECTIONS.BACKGROUND_JOBS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'jobType', 'status'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: ['string', 'null'] },
        jobType: { bsonType: 'string', minLength: 2 },
        status: { enum: ['PENDING', 'RUNNING', 'COMPLETED', 'SUCCEEDED', 'FAILED', 'DEAD_LETTER'] },
      },
    },
  },
  [MONGO_COLLECTIONS.ROLES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['internalRoleId', 'canonicalKey', 'displayName', 'permissions'],
      properties: {
        internalRoleId: { bsonType: 'string', minLength: 2 },
        canonicalKey: { bsonType: 'string', minLength: 2 },
        displayName: { bsonType: 'string', minLength: 1 },
        permissions: { bsonType: 'array' },
      },
    },
  },
  [MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['tokenHashHex', 'userId', 'tenantId', 'expiresAtMs', 'used'],
      properties: {
        tokenHashHex: { bsonType: 'string', minLength: 32 },
        userId: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        used: { bsonType: 'bool' },
      },
    },
  },
  [MONGO_COLLECTIONS.FIELD_DEFINITIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'entityType', 'fieldKey', 'displayLabel', 'dataType', 'active', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        entityType: {
          enum: ['STUDENTS', 'STAFF', 'HOSTELS', 'BUILDINGS', 'ROOMS', 'SEATS', 'APPLICATIONS', 'ALLOCATIONS'],
        },
        fieldKey: { bsonType: 'string', minLength: 2 },
        displayLabel: { bsonType: 'string', minLength: 1 },
        dataType: {
          enum: [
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
          ],
        },
        active: { bsonType: 'bool' },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'id',
        'tenantId',
        'targetEntityType',
        'profileKey',
        'label',
        'minLength',
        'maxLength',
        'regexPattern',
        'preserveLeadingZeros',
        'version',
      ],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        targetEntityType: { enum: ['STUDENT', 'STAFF'] },
        profileKey: { bsonType: 'string', minLength: 2 },
        label: { bsonType: 'string', minLength: 2 },
        minLength: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        maxLength: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        regexPattern: { bsonType: 'string', minLength: 1 },
        preserveLeadingZeros: { bsonType: 'bool' },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.ACADEMIC_SESSIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'sessionCode', 'displayName', 'status', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        sessionCode: { bsonType: 'string', minLength: 2 },
        displayName: { bsonType: 'string', minLength: 2 },
        status: { enum: ['UPCOMING', 'ACTIVE', 'COMPLETED', 'ARCHIVED'] },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'code', 'label', 'numericOrder', 'active', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        code: { bsonType: 'string', minLength: 1 },
        label: { bsonType: 'string', minLength: 1 },
        numericOrder: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        active: { bsonType: 'bool' },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.HOSTEL_PROFILES]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'buildingId', 'code', 'name', 'totalCapacity', 'active', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        buildingId: { bsonType: 'string', minLength: 2 },
        code: { bsonType: 'string', minLength: 1 },
        name: { bsonType: 'string', minLength: 1 },
        totalCapacity: { bsonType: ['int', 'double', 'long'], minimum: 0 },
        active: { bsonType: 'bool' },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'id',
        'tenantId',
        'studentId',
        'targetHostelBuildingId',
        'reason',
        'requestingStaffUserId',
        'status',
        'policyVersionId',
        'version',
      ],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        studentId: { bsonType: 'string', minLength: 2 },
        targetHostelBuildingId: { bsonType: 'string', minLength: 2 },
        reason: { bsonType: 'string', minLength: 3 },
        requestingStaffUserId: { bsonType: 'string', minLength: 2 },
        status: { enum: ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'EXPIRED', 'REVOKED'] },
        policyVersionId: { bsonType: 'string', minLength: 2 },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.ALLOCATION_ROUNDS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'academicSessionCode', 'roundNumber', 'name', 'policyId', 'policyVersion', 'status', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 2 },
        tenantId: { bsonType: 'string', minLength: 2 },
        academicSessionCode: { bsonType: 'string', minLength: 2 },
        roundNumber: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        name: { bsonType: 'string', minLength: 2 },
        policyId: { bsonType: 'string', minLength: 2 },
        policyVersion: { bsonType: ['int', 'double', 'long'], minimum: 1 },
        status: {
          enum: [
            'DRAFT',
            'SIMULATED',
            'APPROVED',
            'EXECUTING',
            'EXECUTED',
            'RECONCILED',
            'ROLLED_BACK_BY_CORRECTION',
          ],
        },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.PLATFORM_APPROVALS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'id',
        'requestRef',
        'approvalType',
        'tenantId',
        'dedupeKey',
        'requesterUserId',
        'requestedAction',
        'title',
        'status',
        'requiresDistinctApprover',
        'version',
      ],
      properties: {
        id: { bsonType: 'string', minLength: 3 },
        requestRef: { bsonType: 'string', minLength: 3 },
        approvalType: {
          enum: [
            'INSTITUTION_APPLICATION',
            'INSTITUTION_ACTIVATION',
            'HIERARCHY_CHANGE',
            'SUPPORT_ACCESS',
            'OWNERSHIP_CHANGE',
            'POLICY_EXCEPTION',
            'PLATFORM_OPERATOR_CHANGE',
          ],
        },
        tenantId: { bsonType: 'string', minLength: 2 },
        dedupeKey: { bsonType: 'string', minLength: 2 },
        requesterUserId: { bsonType: 'string', minLength: 2 },
        requestedAction: { bsonType: 'string', minLength: 2 },
        title: { bsonType: 'string', minLength: 3 },
        status: {
          enum: ['SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'ESCALATED', 'APPROVED', 'REJECTED', 'CANCELLED'],
        },
        requiresDistinctApprover: { bsonType: 'bool' },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.PROVISIONING_RUNS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'idempotencyKey', 'status', 'steps', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 3 },
        tenantId: { bsonType: 'string', minLength: 2 },
        idempotencyKey: { bsonType: 'string', minLength: 3 },
        status: { enum: ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'INTERRUPTED'] },
        steps: { bsonType: 'array', minItems: 1 },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.PLATFORM_OPERATORS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'tenantId', 'name', 'email', 'emailLower', 'platformRole', 'status', 'permissions'],
      properties: {
        id: { bsonType: 'string', minLength: 3 },
        tenantId: { enum: ['__PLATFORM__'] },
        name: { bsonType: 'string', minLength: 2 },
        email: { bsonType: 'string', minLength: 3 },
        emailLower: { bsonType: 'string', minLength: 3 },
        platformRole: {
          enum: [
            'PLATFORM_OWNER',
            'PLATFORM_ADMIN',
            'PLATFORM_ONBOARDING_OFFICER',
            'PLATFORM_ACCOUNTS_OFFICER',
            'PLATFORM_SUPPORT_OFFICER',
            'PLATFORM_OPERATIONS_OFFICER',
            'PLATFORM_APPROVER',
            'PLATFORM_SUPPORT',
            'PLATFORM_AUDITOR',
            'PLATFORM_SECURITY_OFFICER',
            'CUSTOM_PLATFORM_ROLE',
          ],
        },
        status: { enum: ['INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED'] },
        permissions: { bsonType: 'array' },
      },
    },
  },
  [MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'featureKey', 'label', 'globalState', 'version'],
      properties: {
        id: { bsonType: 'string', minLength: 3 },
        featureKey: { bsonType: 'string', minLength: 3 },
        label: { bsonType: 'string', minLength: 2 },
        globalState: { enum: ['ENABLED', 'ROLLOUT', 'DISABLED'] },
        version: { bsonType: ['int', 'double', 'long'], minimum: 1 },
      },
    },
  },
  [MONGO_COLLECTIONS.DB_SNAPSHOTS]: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['id', 'label', 'scopeType', 'checksumSha256', 'createdAt'],
      properties: {
        id: { bsonType: 'string', minLength: 3 },
        label: { bsonType: 'string', minLength: 2 },
        scopeType: { enum: ['FULL_PLATFORM', 'TENANT_SCOPED', 'COLLECTIONS_SELECTED', 'PRE_RESTORE_SAFEGUARD'] },
        checksumSha256: { bsonType: 'string', minLength: 32 },
        createdAt: { bsonType: 'string', minLength: 10 },
      },
    },
  },
};

export interface MongoMigrationDefinition {
  version: string;
  description: string;
  destructiveDown: boolean;
  up: (db: Db) => Promise<void>;
  down: (db: Db) => Promise<void>;
}

async function ensureCollectionWithSchema(db: Db, collectionName: string): Promise<void> {
  const existing = await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  const validator = COLLECTION_JSON_SCHEMAS[collectionName];
  if (existing.length === 0) {
    if (validator) {
      await db.createCollection(collectionName, {
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    } else {
      await db.createCollection(collectionName);
    }
  } else if (validator) {
    await db.command({
      collMod: collectionName,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
  }
}

export const MONGO_MIGRATIONS: MongoMigrationDefinition[] = [
  {
    version: '20261207_001_core_identity_tenants_and_schemas',
    description: 'Create schema migrations ledger, platform config, developer principals, and tenant institutions with strict JSON Schema validation and unique slug/domain indexes',
    destructiveDown: true,
    up: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.SCHEMA_MIGRATIONS,
        MONGO_COLLECTIONS.PLATFORM_CONFIG,
        MONGO_COLLECTIONS.DEVELOPER_PRINCIPALS,
        MONGO_COLLECTIONS.INSTITUTIONS,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }
      await db.collection(MONGO_COLLECTIONS.INSTITUTIONS).createIndex(
        { tenantId: 1 },
        { unique: true, name: 'idx_inst_tenant_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.INSTITUTIONS).createIndex(
        { slugLower: 1 },
        {
          unique: true,
          name: 'idx_inst_slug_unique',
          partialFilterExpression: { slugLower: { $type: 'string' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.INSTITUTIONS).createIndex(
        { customDomainLower: 1 },
        {
          unique: true,
          name: 'idx_inst_domain_unique',
          partialFilterExpression: { customDomainLower: { $type: 'string', $gt: '' } },
        }
      );
    },
    down: async (db: Db) => {
      await db.collection(MONGO_COLLECTIONS.INSTITUTIONS).drop().catch(() => {});
      await db.collection(MONGO_COLLECTIONS.DEVELOPER_PRINCIPALS).drop().catch(() => {});
      await db.collection(MONGO_COLLECTIONS.PLATFORM_CONFIG).drop().catch(() => {});
    },
  },
  {
    version: '20261207_002_configurable_hierarchy_and_five_graphs',
    description: 'Create configurable hierarchy schemas, campuses, org units, physical structure collections, and the five separated relationship graphs with partial unique occupancy & authority indexes',
    destructiveDown: true,
    up: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.HIERARCHY_SCHEMAS,
        MONGO_COLLECTIONS.CAMPUSES,
        MONGO_COLLECTIONS.ORG_UNITS,
        MONGO_COLLECTIONS.BUILDINGS,
        MONGO_COLLECTIONS.FLOORS,
        MONGO_COLLECTIONS.ROOMS,
        MONGO_COLLECTIONS.SEATS,
        MONGO_COLLECTIONS.PHYSICAL_CONTAINMENT_EDGES,
        MONGO_COLLECTIONS.ORG_MEMBERSHIP_EDGES,
        MONGO_COLLECTIONS.REPORTING_EDGES,
        MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS,
        MONGO_COLLECTIONS.OCCUPANCY_EDGES,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }

      await db.collection(MONGO_COLLECTIONS.HIERARCHY_SCHEMAS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_hschema_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.CAMPUSES).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_campuses_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.ORG_UNITS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_org_units_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.BUILDINGS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_buildings_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.FLOORS).createIndex(
        { tenantId: 1, buildingId: 1, floorNumber: 1 },
        { name: 'idx_floors_tenant_building' }
      );
      await db.collection(MONGO_COLLECTIONS.ROOMS).createIndex(
        { tenantId: 1, floorId: 1, id: 1 },
        { unique: true, name: 'idx_rooms_tenant_floor' }
      );
      await db.collection(MONGO_COLLECTIONS.SEATS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_seats_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.SEATS).createIndex(
        { tenantId: 1, occupiedByStudentId: 1 },
        {
          unique: true,
          name: 'idx_unique_active_seat_student',
          partialFilterExpression: { status: 'OCCUPIED', occupiedByStudentId: { $type: 'string' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS).createIndex(
        { tenantId: 1, principalUserId: 1, active: 1 },
        { name: 'idx_auth_assign_lookup' }
      );
      await db.collection(MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS).createIndex(
        { tenantId: 1, principalUserId: 1, internalRoleId: 1, scopeType: 1, scopeTargetId: 1 },
        {
          unique: true,
          name: 'idx_unique_active_authority_assignment',
          partialFilterExpression: { active: true },
        }
      );
      await db.collection(MONGO_COLLECTIONS.OCCUPANCY_EDGES).createIndex(
        { tenantId: 1, seatId: 1 },
        {
          unique: true,
          name: 'idx_unique_active_occupancy_seat',
          partialFilterExpression: { occupancyStatus: 'ACTIVE_OCCUPANT' },
        }
      );
      await db.collection(MONGO_COLLECTIONS.OCCUPANCY_EDGES).createIndex(
        { tenantId: 1, studentId: 1 },
        {
          unique: true,
          name: 'idx_unique_active_occupancy_student',
          partialFilterExpression: { occupancyStatus: 'ACTIVE_OCCUPANT' },
        }
      );
    },
    down: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.OCCUPANCY_EDGES,
        MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS,
        MONGO_COLLECTIONS.REPORTING_EDGES,
        MONGO_COLLECTIONS.ORG_MEMBERSHIP_EDGES,
        MONGO_COLLECTIONS.PHYSICAL_CONTAINMENT_EDGES,
        MONGO_COLLECTIONS.SEATS,
        MONGO_COLLECTIONS.ROOMS,
        MONGO_COLLECTIONS.FLOORS,
        MONGO_COLLECTIONS.BUILDINGS,
        MONGO_COLLECTIONS.ORG_UNITS,
        MONGO_COLLECTIONS.CAMPUSES,
        MONGO_COLLECTIONS.HIERARCHY_SCHEMAS,
      ]) {
        await db.collection(col).drop().catch(() => {});
      }
    },
  },
  {
    version: '20261207_003_auth_sessions_rate_limits_recovery',
    description: 'Create normalized identity, scrypt credentials, TTL sessions, atomic brute-force rate limit buckets, single-use recovery tokens, roles, and temporary delegations',
    destructiveDown: true,
    up: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.USERS,
        MONGO_COLLECTIONS.USER_CREDENTIALS,
        MONGO_COLLECTIONS.SESSIONS,
        MONGO_COLLECTIONS.AUTH_RATE_LIMITS,
        MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS,
        MONGO_COLLECTIONS.ROLES,
        MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }

      await db.collection(MONGO_COLLECTIONS.USERS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_users_tenant_id' }
      );
      await db.collection(MONGO_COLLECTIONS.USERS).createIndex(
        { tenantId: 1, emailLower: 1 },
        {
          unique: true,
          name: 'idx_users_tenant_email_unique',
          partialFilterExpression: { emailLower: { $type: 'string' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.USERS).createIndex(
        { tenantId: 1, regNoUpper: 1 },
        {
          unique: true,
          name: 'idx_users_tenant_regno_unique',
          partialFilterExpression: { regNoUpper: { $type: 'string', $gt: '' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.USER_CREDENTIALS).createIndex(
        { tenantId: 1, userId: 1 },
        { unique: true, name: 'idx_creds_tenant_user_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.SESSIONS).createIndex(
        { sessionId: 1 },
        { unique: true, name: 'idx_sessions_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.SESSIONS).createIndex(
        { tenantId: 1, userId: 1, revoked: 1 },
        { name: 'idx_sessions_tenant_user' }
      );
      await db.collection(MONGO_COLLECTIONS.SESSIONS).createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'idx_sessions_ttl' }
      );
      await db.collection(MONGO_COLLECTIONS.AUTH_RATE_LIMITS).createIndex(
        { rateKeyHash: 1 },
        { unique: true, name: 'idx_rate_limits_key_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.AUTH_RATE_LIMITS).createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'idx_rate_limits_ttl' }
      );
      await db.collection(MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS).createIndex(
        { tokenHashHex: 1 },
        { unique: true, name: 'idx_recovery_token_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS).createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'idx_recovery_token_ttl' }
      );
      await db.collection(MONGO_COLLECTIONS.ROLES).createIndex(
        { scopeTenantKey: 1, internalRoleId: 1 },
        { unique: true, name: 'idx_roles_scope_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS).createIndex(
        { tenantId: 1, delegateUserId: 1, status: 1, effectiveEnd: 1 },
        { name: 'idx_delegations_delegate_lookup' }
      );
    },
    down: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS,
        MONGO_COLLECTIONS.ROLES,
        MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS,
        MONGO_COLLECTIONS.AUTH_RATE_LIMITS,
        MONGO_COLLECTIONS.SESSIONS,
        MONGO_COLLECTIONS.USER_CREDENTIALS,
        MONGO_COLLECTIONS.USERS,
      ]) {
        await db.collection(col).drop().catch(() => {});
      }
    },
  },
  {
    version: '20261207_004_governance_audit_jobs_files_and_ops',
    description: 'Create governance grants, handover records, hash-chained audit ledger, background job queue, distributed locks, GridFS file metadata, idempotency keys, and normalized operational collections',
    destructiveDown: true,
    up: async (db: Db) => {
      const operationalCollections = [
        MONGO_COLLECTIONS.INSTITUTION_ACCESS_REQUESTS,
        MONGO_COLLECTIONS.INSTITUTION_HANDOVER_RECORDS,
        MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS,
        MONGO_COLLECTIONS.AUDIT_EVENTS,
        MONGO_COLLECTIONS.AUDIT_CHAIN_HEADS,
        MONGO_COLLECTIONS.BACKGROUND_JOBS,
        MONGO_COLLECTIONS.DISTRIBUTED_LOCKS,
        MONGO_COLLECTIONS.STORED_FILES,
        MONGO_COLLECTIONS.NOTIFICATIONS,
        MONGO_COLLECTIONS.IDEMPOTENCY_KEYS,
        MONGO_COLLECTIONS.STUDENTS,
        MONGO_COLLECTIONS.CYCLES,
        MONGO_COLLECTIONS.POOLS,
        MONGO_COLLECTIONS.WAITING_ROOM,
        MONGO_COLLECTIONS.COMPLAINTS,
        MONGO_COLLECTIONS.ROOM_CHANGES,
        MONGO_COLLECTIONS.DEPUTY_ACTIONS,
        MONGO_COLLECTIONS.FLOOR_PLAN_REVISIONS,
        MONGO_COLLECTIONS.HIERARCHY_REVISIONS,
        MONGO_COLLECTIONS.ACTIVE_EDITORS,
        MONGO_COLLECTIONS.PLATFORM_REQUESTS,
        MONGO_COLLECTIONS.GITHUB_WEBHOOK_EVENTS,
        MONGO_COLLECTIONS.RESOURCE_GOVERNANCE,
        MONGO_COLLECTIONS.RESOURCE_ASSIGNMENTS,
        MONGO_COLLECTIONS.RESOURCE_SHARING_AGREEMENTS,
        MONGO_COLLECTIONS.SAVED_FILTER_VIEWS,
        MONGO_COLLECTIONS.POLICY_NODES,
        MONGO_COLLECTIONS.ONBOARDING_TEMPLATES,
        MONGO_COLLECTIONS.POLICY_VERSIONS,
        MONGO_COLLECTIONS.ALLOCATION_DECISIONS,
        MONGO_COLLECTIONS.PENALTY_CASES,
      ];
      for (const col of operationalCollections) {
        await ensureCollectionWithSchema(db, col);
      }

      await db.collection(MONGO_COLLECTIONS.AUDIT_EVENTS).createIndex(
        { tenantId: 1, sequence: 1 },
        { unique: true, name: 'idx_audit_tenant_seq_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.AUDIT_EVENTS).createIndex(
        { tenantId: 1, category: 1, timestamp: -1 },
        { name: 'idx_audit_tenant_cat_ts' }
      );
      await db.collection(MONGO_COLLECTIONS.AUDIT_CHAIN_HEADS).createIndex(
        { tenantId: 1 },
        { unique: true, name: 'idx_audit_head_tenant_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS).createIndex(
        { tenantId: 1, requestedByDeveloperId: 1, status: 1, expiresAt: 1 },
        { name: 'idx_support_grants_lookup' }
      );
      await db.collection(MONGO_COLLECTIONS.DISTRIBUTED_LOCKS).createIndex(
        { lockKey: 1 },
        { unique: true, name: 'idx_locks_key_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.DISTRIBUTED_LOCKS).createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'idx_locks_ttl' }
      );
      await db.collection(MONGO_COLLECTIONS.BACKGROUND_JOBS).createIndex(
        { idempotencyKey: 1 },
        {
          unique: true,
          name: 'idx_jobs_idemp_unique',
          partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.BACKGROUND_JOBS).createIndex(
        { status: 1, runAfter: 1 },
        { name: 'idx_jobs_due_lookup' }
      );
      await db.collection(MONGO_COLLECTIONS.STORED_FILES).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_files_tenant_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.IDEMPOTENCY_KEYS).createIndex(
        { tenantId: 1, scopeKey: 1, idempotencyKey: 1 },
        { unique: true, name: 'idx_idempotency_tenant_scope_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.IDEMPOTENCY_KEYS).createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'idx_idempotency_ttl' }
      );
      await db.collection(MONGO_COLLECTIONS.NOTIFICATIONS).createIndex(
        { tenantId: 1, createdAt: -1 },
        { name: 'idx_notifications_tenant_ts' }
      );
    },
    down: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.IDEMPOTENCY_KEYS,
        MONGO_COLLECTIONS.DISTRIBUTED_LOCKS,
        MONGO_COLLECTIONS.BACKGROUND_JOBS,
        MONGO_COLLECTIONS.STORED_FILES,
        MONGO_COLLECTIONS.AUDIT_CHAIN_HEADS,
        MONGO_COLLECTIONS.AUDIT_EVENTS,
        MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS,
        MONGO_COLLECTIONS.INSTITUTION_HANDOVER_RECORDS,
        MONGO_COLLECTIONS.INSTITUTION_ACCESS_REQUESTS,
      ]) {
        await db.collection(col).drop().catch(() => {});
      }
    },
  },
  {
    version: '20261207_005_extended_collection_validators',
    description: 'Enforce strict MongoDB $jsonSchema validation rules across campuses, org units, buildings, rooms, seats, occupancy edges, stored files, support grants, roles, recovery tokens, and background jobs',
    destructiveDown: true,
    up: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.CAMPUSES,
        MONGO_COLLECTIONS.ORG_UNITS,
        MONGO_COLLECTIONS.BUILDINGS,
        MONGO_COLLECTIONS.ROOMS,
        MONGO_COLLECTIONS.SEATS,
        MONGO_COLLECTIONS.OCCUPANCY_EDGES,
        MONGO_COLLECTIONS.STORED_FILES,
        MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS,
        MONGO_COLLECTIONS.BACKGROUND_JOBS,
        MONGO_COLLECTIONS.ROLES,
        MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }
    },
    down: async () => {
      // Non-destructive metadata migration: keeps data intact
    },
  },
  {
    version: '20261207_006_configurable_institutional_data_foundation',
    description:
      'Create configurable field definitions, identifier validation profiles, academic sessions/years/departments/categories, hostel profiles, allocation exceptions, allocation rounds, seed manifests, and high-frequency operational compound indexes',
    destructiveDown: true,
    up: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.FIELD_DEFINITIONS,
        MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES,
        MONGO_COLLECTIONS.ACADEMIC_SESSIONS,
        MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS,
        MONGO_COLLECTIONS.ACADEMIC_DEPARTMENTS,
        MONGO_COLLECTIONS.STUDENT_CATEGORIES,
        MONGO_COLLECTIONS.HOSTEL_PROFILES,
        MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS,
        MONGO_COLLECTIONS.ALLOCATION_ROUNDS,
        MONGO_COLLECTIONS.SEED_MANIFESTS,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }

      await db.collection(MONGO_COLLECTIONS.FIELD_DEFINITIONS).createIndex(
        { tenantId: 1, entityType: 1, fieldKey: 1 },
        { unique: true, name: 'idx_field_defs_tenant_entity_key_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES).createIndex(
        { tenantId: 1, targetEntityType: 1, profileKey: 1, version: 1 },
        { unique: true, name: 'idx_id_profiles_tenant_key_ver_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ACADEMIC_SESSIONS).createIndex(
        { tenantId: 1, sessionCode: 1 },
        { unique: true, name: 'idx_academic_sessions_tenant_code_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS).createIndex(
        { tenantId: 1, code: 1 },
        { unique: true, name: 'idx_academic_years_tenant_code_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ACADEMIC_DEPARTMENTS).createIndex(
        { tenantId: 1, code: 1 },
        { unique: true, name: 'idx_academic_depts_tenant_code_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.STUDENT_CATEGORIES).createIndex(
        { tenantId: 1, code: 1 },
        { unique: true, name: 'idx_student_cats_tenant_code_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.HOSTEL_PROFILES).createIndex(
        { tenantId: 1, code: 1 },
        { unique: true, name: 'idx_hostel_profiles_tenant_code_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_alloc_exceptions_tenant_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS).createIndex(
        { tenantId: 1, studentId: 1, status: 1 },
        { name: 'idx_alloc_exceptions_student_status' }
      );
      await db.collection(MONGO_COLLECTIONS.ALLOCATION_ROUNDS).createIndex(
        { tenantId: 1, id: 1 },
        { unique: true, name: 'idx_alloc_rounds_tenant_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.ALLOCATION_ROUNDS).createIndex(
        { tenantId: 1, academicSessionCode: 1, roundNumber: 1 },
        { name: 'idx_alloc_rounds_session_num' }
      );
      await db.collection(MONGO_COLLECTIONS.SEED_MANIFESTS).createIndex(
        { tenantId: 1, seedRunId: 1 },
        { unique: true, name: 'idx_seed_manifests_tenant_run_unique' }
      );

      // Compound operational indexes for high-volume student, hostel, room, and seat queries
      await db.collection(MONGO_COLLECTIONS.STUDENTS).createIndex(
        { tenantId: 1, registrationNumber: 1 },
        {
          unique: true,
          name: 'idx_students_tenant_regno_unique',
          partialFilterExpression: { registrationNumber: { $type: 'string', $gt: '' } },
        }
      );
      await db.collection(MONGO_COLLECTIONS.STUDENTS).createIndex(
        { tenantId: 1, academicYear: 1, allocatedBuildingId: 1 },
        { name: 'idx_students_tenant_year_building' }
      );
      await db.collection(MONGO_COLLECTIONS.STUDENTS).createIndex(
        { tenantId: 1, assignedPriorityRank: 1 },
        { name: 'idx_students_tenant_priority_rank' }
      );
      await db.collection(MONGO_COLLECTIONS.ROOMS).createIndex(
        { tenantId: 1, buildingId: 1, status: 1, roomType: 1 },
        { name: 'idx_rooms_tenant_bldg_status_type' }
      );
      await db.collection(MONGO_COLLECTIONS.SEATS).createIndex(
        { tenantId: 1, buildingId: 1, status: 1 },
        { name: 'idx_seats_tenant_bldg_status' }
      );
      await db.collection(MONGO_COLLECTIONS.ALLOCATION_DECISIONS).createIndex(
        { tenantId: 1, runId: 1, rank: 1 },
        { name: 'idx_alloc_decisions_tenant_run_rank' }
      );
    },
    down: async (db: Db) => {
      for (const col of [
        MONGO_COLLECTIONS.SEED_MANIFESTS,
        MONGO_COLLECTIONS.ALLOCATION_ROUNDS,
        MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS,
        MONGO_COLLECTIONS.HOSTEL_PROFILES,
        MONGO_COLLECTIONS.STUDENT_CATEGORIES,
        MONGO_COLLECTIONS.ACADEMIC_DEPARTMENTS,
        MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS,
        MONGO_COLLECTIONS.ACADEMIC_SESSIONS,
        MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES,
        MONGO_COLLECTIONS.FIELD_DEFINITIONS,
      ]) {
        await db.collection(col).drop().catch(() => {});
      }
    },
  },
  {
    version: '20261207_007_platform_control_plane_and_role_sync',
    description:
      'Add Platform Control Plane collections (approvals, 10-step provisioning runs, platform operators, feature flags), expand institution lifecycle states, and idempotently synchronize all 10 canonical role templates in dormex_roles',
    destructiveDown: true,
    up: async (db: Db) => {
      // 1. Expand dormex_institutions validator to include DRAFT, SUBMITTED, INFO_REQUESTED
      await ensureCollectionWithSchema(db, MONGO_COLLECTIONS.INSTITUTIONS);

      // 2. Create new Platform Control Plane collections with strict $jsonSchema validators
      for (const col of [
        MONGO_COLLECTIONS.PLATFORM_APPROVALS,
        MONGO_COLLECTIONS.PROVISIONING_RUNS,
        MONGO_COLLECTIONS.PLATFORM_OPERATORS,
        MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS,
      ]) {
        await ensureCollectionWithSchema(db, col);
      }

      // 3. Unique & operational indexes
      await db.collection(MONGO_COLLECTIONS.PLATFORM_APPROVALS).createIndex(
        { id: 1 },
        { unique: true, name: 'idx_platform_approvals_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PLATFORM_APPROVALS).createIndex(
        { requestRef: 1 },
        { unique: true, name: 'idx_platform_approvals_ref_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PLATFORM_APPROVALS).createIndex(
        { approvalType: 1, tenantId: 1, dedupeKey: 1 },
        {
          unique: true,
          name: 'idx_platform_approvals_active_dedupe_unique',
          partialFilterExpression: {
            status: { $in: ['SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'ESCALATED'] },
          },
        }
      );
      await db.collection(MONGO_COLLECTIONS.PLATFORM_APPROVALS).createIndex(
        { status: 1, submittedAt: -1 },
        { name: 'idx_platform_approvals_status_ts' }
      );

      await db.collection(MONGO_COLLECTIONS.PROVISIONING_RUNS).createIndex(
        { id: 1 },
        { unique: true, name: 'idx_prov_runs_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PROVISIONING_RUNS).createIndex(
        { idempotencyKey: 1 },
        { unique: true, name: 'idx_prov_runs_idempotency_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PROVISIONING_RUNS).createIndex(
        { tenantId: 1 },
        {
          unique: true,
          name: 'idx_prov_runs_active_tenant_unique',
          partialFilterExpression: { status: 'RUNNING' },
        }
      );

      await db.collection(MONGO_COLLECTIONS.PLATFORM_OPERATORS).createIndex(
        { id: 1 },
        { unique: true, name: 'idx_platform_operators_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.PLATFORM_OPERATORS).createIndex(
        { emailLower: 1 },
        { unique: true, name: 'idx_platform_operators_email_unique' }
      );

      await db.collection(MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS).createIndex(
        { featureKey: 1 },
        { unique: true, name: 'idx_platform_features_key_unique' }
      );

      // 4. Resolve dormex_roles discrepancy (6 -> 10 canonical baseline role templates) idempotently
      // Preserves all existing tenant-customized roles (scopeTenantKey !== '__GLOBAL__')
      const rolesCol = db.collection(MONGO_COLLECTIONS.ROLES);
      for (const canonicalRole of CANONICAL_ROLES) {
        const existingRole = await rolesCol.findOne({
          scopeTenantKey: '__GLOBAL__',
          internalRoleId: canonicalRole.internalRoleId,
        });
        if (!existingRole) {
          await rolesCol.insertOne({
            ...structuredClone(canonicalRole),
            scopeTenantKey: '__GLOBAL__',
          } as never);
        } else {
          const mergedPerms = Array.from(
            new Set([
              ...(Array.isArray(existingRole.permissions) ? (existingRole.permissions as string[]) : []),
              ...canonicalRole.permissions,
            ])
          );
          await rolesCol.updateOne(
            { _id: existingRole._id },
            {
              $set: {
                permissions: mergedPerms,
                description: canonicalRole.description,
                scopeLevel: canonicalRole.scopeLevel,
                isSystemProtected: true,
              },
            }
          );
        }
      }

      // 5. Idempotently seed baseline platform feature flags
      const flagsCol = db.collection(MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS);
      for (const flag of DEFAULT_PLATFORM_FEATURE_FLAGS) {
        await flagsCol.updateOne(
          { featureKey: flag.featureKey },
          { $setOnInsert: structuredClone(flag) },
          { upsert: true }
        );
      }

      // 6. Idempotently ensure canonical Platform Owner operator record (zero duplicate identity)
      const ownerEmail = String(process.env.DEVELOPER_ADMIN_EMAIL || 'owner@platform.local')
        .trim()
        .toLowerCase();
      const nowIso = new Date().toISOString();
      await db.collection(MONGO_COLLECTIONS.PLATFORM_OPERATORS).updateOne(
        { id: 'dev_platform_owner' },
        {
          $setOnInsert: {
            id: 'dev_platform_owner',
            tenantId: '__PLATFORM__',
            name: 'Platform Owner',
            email: ownerEmail,
            emailLower: ownerEmail,
            platformRole: 'PLATFORM_OWNER',
            permissions: [
              'platform:manage_institutions',
              'platform:approve_requests',
              'platform:run_provisioning',
              'platform:configure_studio',
              'platform:manage_hierarchy',
              'platform:manage_operators',
              'platform:manage_support_access',
              'platform:read_operations',
              'platform:retry_jobs',
              'platform:read_audit',
              'platform:transfer_ownership',
            ],
            status: 'ACTIVE',
            isLastOwnerProtected: true,
            inviteTokenHash: null,
            inviteExpiresAt: null,
            delegations: [],
            sessionVersion: 1,
            createdByUserId: 'system_init',
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      );
    },
    down: async () => {
      // Non-destructive rollback: preserves operational governance records and canonical roles
    },
  },
  {
    version: '20261207_008_three_tier_identity_and_db_admin',
    description:
      'Add dormex_db_snapshots collection, expand authority scopeType and platformRole schemas, backfill accountCategory & roleNamespace safely without weakening permissions',
    destructiveDown: true,
    up: async (db) => {
      // 1. Ensure DB_SNAPSHOTS collection & indexes + collMod updated schemas
      await ensureCollectionWithSchema(db, MONGO_COLLECTIONS.DB_SNAPSHOTS);
      await ensureCollectionWithSchema(db, MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS);
      await ensureCollectionWithSchema(db, MONGO_COLLECTIONS.PLATFORM_OPERATORS);

      await db.collection(MONGO_COLLECTIONS.DB_SNAPSHOTS).createIndex(
        { id: 1 },
        { unique: true, name: 'idx_db_snapshots_id_unique' }
      );
      await db.collection(MONGO_COLLECTIONS.DB_SNAPSHOTS).createIndex(
        { createdAt: -1 },
        { name: 'idx_db_snapshots_created_at' }
      );

      // 2. Backfill accountCategory & activationStatus on existing users ONLY where missing
      const usersCol = db.collection(MONGO_COLLECTIONS.USERS);
      await usersCol.updateMany(
        { accountCategory: { $exists: false }, canonicalRole: 'STUDENT' },
        { $set: { accountCategory: 'ORDINARY_USER' } }
      );
      await usersCol.updateMany(
        { accountCategory: { $exists: false }, canonicalRole: 'DEVELOPER_OBSERVER' },
        { $set: { accountCategory: 'PLATFORM_STAFF' } }
      );
      await usersCol.updateMany(
        { accountCategory: { $exists: false } },
        { $set: { accountCategory: 'OFFICE_PERSONNEL' } }
      );
      await usersCol.updateMany(
        { activationStatus: { $exists: false } },
        { $set: { activationStatus: 'ACTIVE' } }
      );

      // 3. Backfill roleNamespace & accountCategory on dormex_roles ONLY where missing, and sync canonical role permissions
      const rolesCol = db.collection(MONGO_COLLECTIONS.ROLES);
      for (const canonicalRole of CANONICAL_ROLES) {
        const existingRole = await rolesCol.findOne({
          scopeTenantKey: '__GLOBAL__',
          internalRoleId: canonicalRole.internalRoleId,
        });
        if (existingRole) {
          const mergedPerms = Array.from(
            new Set([
              ...(Array.isArray(existingRole.permissions) ? (existingRole.permissions as string[]) : []),
              ...canonicalRole.permissions,
            ])
          );
          await rolesCol.updateOne(
            { _id: existingRole._id },
            {
              $set: {
                permissions: mergedPerms,
                roleNamespace: canonicalRole.roleNamespace,
                accountCategory: canonicalRole.accountCategory,
                status: canonicalRole.status || 'ACTIVE',
                description: canonicalRole.description,
                scopeLevel: canonicalRole.scopeLevel,
                isSystemProtected: true,
              },
            }
          );
        }
      }
      await rolesCol.updateMany(
        { roleNamespace: { $exists: false }, canonicalKey: 'DEVELOPER_OBSERVER' },
        { $set: { roleNamespace: 'PLATFORM_ROLE', accountCategory: 'PLATFORM_STAFF', status: 'ACTIVE' } }
      );
      await rolesCol.updateMany(
        { roleNamespace: { $exists: false }, canonicalKey: 'STUDENT' },
        { $set: { roleNamespace: 'USER_CATEGORY', accountCategory: 'ORDINARY_USER', status: 'ACTIVE' } }
      );
      await rolesCol.updateMany(
        { roleNamespace: { $exists: false } },
        { $set: { roleNamespace: 'INSTITUTIONAL_ROLE', accountCategory: 'OFFICE_PERSONNEL', status: 'ACTIVE' } }
      );

      // 4. Sync Platform Owner permissions safely without touching email/credentials
      const ownerOp = await db.collection(MONGO_COLLECTIONS.PLATFORM_OPERATORS).findOne({ id: 'dev_platform_owner' });
      if (ownerOp) {
        const ownerPerms = Array.from(
          new Set([
            ...(Array.isArray(ownerOp.permissions) ? (ownerOp.permissions as string[]) : []),
            'platform:manage_institutions',
            'platform:approve_requests',
            'platform:run_provisioning',
            'platform:configure_studio',
            'platform:manage_hierarchy',
            'platform:manage_operators',
            'platform:manage_support_access',
            'platform:read_operations',
            'platform:retry_jobs',
            'platform:read_audit',
            'platform:transfer_ownership',
            'platform.staff.manage',
            'platform.roles.manage',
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
            'developer:observe_control_plane',
            'platform:configure_identity',
            'audit:read_institutional',
          ])
        );
        await db.collection(MONGO_COLLECTIONS.PLATFORM_OPERATORS).updateOne(
          { id: 'dev_platform_owner' },
          {
            $set: {
              accountCategory: 'PLATFORM_STAFF',
              permissions: ownerPerms,
              updatedAt: new Date().toISOString(),
            },
          }
        );
      }
    },
    down: async () => {
      // Non-destructive rollback: preserves operational user records and verified database snapshots
    },
  },
];

export interface AppliedMongoMigration {
  version: string;
  description: string;
  checksumSha256: string;
  destructiveDown: boolean;
  appliedAt: string;
}

export interface MongoConnectionDiagnostics {
  configured: boolean;
  connected: boolean;
  reusedPooledClient: boolean;
  databaseNameRedacted: string | null;
  appliedMigrations: AppliedMongoMigration[];
  lastError: string | null;
}

function migrationChecksum(m: MongoMigrationDefinition): string {
  return crypto
    .createHash('sha256')
    .update(`${m.version}|${m.description}|${m.destructiveDown}`)
    .digest('hex');
}

function assertSafeTenantId(tenantId: string): string {
  const clean = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!clean || clean === '*' || clean.startsWith('$') || clean.includes('.')) {
    throw new DomainRuleError(
      'TENANT_ISOLATION_VIOLATION',
      'Tenant-scoped MongoDB operation rejected: valid explicit tenantId is required.',
      403
    );
  }
  return clean;
}

function assertNoTenantOverrideInFilter(filter: unknown, depth = 0): void {
  if (depth > 20) {
    throw new DomainRuleError('TENANT_FILTER_TAMPER_REJECTED', 'Filter nesting depth limit exceeded.', 403);
  }
  if (!filter || typeof filter !== 'object') return;
  if (Array.isArray(filter)) {
    for (const item of filter) {
      assertNoTenantOverrideInFilter(item, depth + 1);
    }
    return;
  }
  const FORBIDDEN_FILTER_KEYS = new Set([
    'tenantId',
    '$where',
    '$function',
    '$accumulator',
    '$expr',
    '__proto__',
    'constructor',
    'prototype',
  ]);
  for (const key of Object.keys(filter as Record<string, unknown>)) {
    if (FORBIDDEN_FILTER_KEYS.has(key)) {
      throw new DomainRuleError(
        'TENANT_FILTER_TAMPER_REJECTED',
        `Forbidden filter key '${key}' in tenant-scoped query.`,
        403
      );
    }
    assertNoTenantOverrideInFilter((filter as Record<string, unknown>)[key], depth + 1);
  }
}

/**
 * Fail-closed tenant-scoped collection gateway.
 * Forces an immutable top-level `tenantId` predicate on every query and supports
 * optimistic CAS versioning (`version` compare-and-increment).
 */
export class TenantScopedStore<T extends Document & { tenantId: string; version?: number }> {
  private readonly collection: Collection<T>;
  private readonly tenantId: string;

  constructor(db: Db, collectionName: string, tenantId: string) {
    this.tenantId = assertSafeTenantId(tenantId);
    this.collection = db.collection<T>(collectionName);
  }

  public getTenantId(): string {
    return this.tenantId;
  }

  public async find(
    filter: Filter<Document> = {},
    options?: { session?: ClientSession; limit?: number; sort?: Record<string, 1 | -1> }
  ): Promise<T[]> {
    assertNoTenantOverrideInFilter(filter);
    const scopedFilter = { ...filter, tenantId: this.tenantId } as Filter<T>;
    let cursor = this.collection.find(scopedFilter, {
      session: options?.session,
    });
    if (options?.sort) cursor = cursor.sort(options.sort);
    if (options?.limit) cursor = cursor.limit(options.limit);
    return cursor.toArray() as Promise<T[]>;
  }

  public async findOne(
    filter: Filter<Document>,
    options?: { session?: ClientSession }
  ): Promise<T | null> {
    assertNoTenantOverrideInFilter(filter);
    const scopedFilter = { ...filter, tenantId: this.tenantId } as Filter<T>;
    return (await this.collection.findOne(scopedFilter, {
      session: options?.session,
    })) as T | null;
  }

  public async insertOne(
    doc: T,
    options?: { session?: ClientSession }
  ): Promise<void> {
    if (doc.tenantId !== this.tenantId) {
      throw new DomainRuleError(
        'TENANT_ISOLATION_VIOLATION',
        'Inserted document tenantId does not match active TenantScopedStore boundary.',
        403
      );
    }
    await this.collection.insertOne(doc as never, { session: options?.session });
  }

  public async updateWithCas(
    filter: Filter<Document>,
    expectedVersion: number,
    updateFields: Record<string, unknown>,
    options?: { session?: ClientSession }
  ): Promise<T> {
    assertNoTenantOverrideInFilter(filter);
    const scopedFilter = {
      ...filter,
      tenantId: this.tenantId,
      version: expectedVersion,
    } as Filter<T>;
    const updated = await this.collection.findOneAndUpdate(
      scopedFilter,
      {
        $set: { ...updateFields, updatedAt: new Date().toISOString() } as never,
        $inc: { version: 1 } as never,
      },
      {
        returnDocument: 'after',
        session: options?.session,
      }
    );
    if (!updated) {
      throw new DomainRuleError(
        'CONCURRENT_MODIFICATION_CONFLICT',
        `Optimistic concurrency mismatch (expected version ${expectedVersion}) or tenant boundary mismatch.`,
        409
      );
    }
    return updated as T;
  }

  public async deleteOne(
    filter: Filter<Document>,
    options?: { session?: ClientSession }
  ): Promise<boolean> {
    assertNoTenantOverrideInFilter(filter);
    const scopedFilter = { ...filter, tenantId: this.tenantId } as Filter<T>;
    const res = await this.collection.deleteOne(scopedFilter, { session: options?.session });
    return res.deletedCount === 1;
  }
}

export async function withMongoTransaction<T>(
  client: MongoClient,
  fn: (session: ClientSession) => Promise<T>
): Promise<T> {
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      {
        readConcern: new ReadConcern('majority'),
        writeConcern: new WriteConcern('majority', undefined, true),
      }
    );
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * Normalizes state snapshot synchronization against MongoDB Atlas collections.
 */
const COLLECTION_MAPPING: Array<{
  snapshotKey: keyof PlatformStateSnapshot;
  collectionName: string;
  idField?: string;
}> = [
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
  { snapshotKey: 'users', collectionName: MONGO_COLLECTIONS.USERS },
  { snapshotKey: 'students', collectionName: MONGO_COLLECTIONS.STUDENTS },
  { snapshotKey: 'cycles', collectionName: MONGO_COLLECTIONS.CYCLES },
  { snapshotKey: 'pools', collectionName: MONGO_COLLECTIONS.POOLS },
  { snapshotKey: 'waitingRoom', collectionName: MONGO_COLLECTIONS.WAITING_ROOM },
  { snapshotKey: 'complaints', collectionName: MONGO_COLLECTIONS.COMPLAINTS },
  { snapshotKey: 'roomChanges', collectionName: MONGO_COLLECTIONS.ROOM_CHANGES },
  { snapshotKey: 'deputyActions', collectionName: MONGO_COLLECTIONS.DEPUTY_ACTIONS },
  { snapshotKey: 'floorPlanRevisions', collectionName: MONGO_COLLECTIONS.FLOOR_PLAN_REVISIONS },
  { snapshotKey: 'hierarchyRevisions', collectionName: MONGO_COLLECTIONS.HIERARCHY_REVISIONS },
  { snapshotKey: 'activeEditors', collectionName: MONGO_COLLECTIONS.ACTIVE_EDITORS, idField: 'sessionId' },
  { snapshotKey: 'institutionAccessRequests', collectionName: MONGO_COLLECTIONS.INSTITUTION_ACCESS_REQUESTS },
  { snapshotKey: 'platformRequests', collectionName: MONGO_COLLECTIONS.PLATFORM_REQUESTS },
  { snapshotKey: 'githubWebhookEvents', collectionName: MONGO_COLLECTIONS.GITHUB_WEBHOOK_EVENTS, idField: 'deliveryId' },
  { snapshotKey: 'supportAccessGrants', collectionName: MONGO_COLLECTIONS.SUPPORT_ACCESS_GRANTS },
  { snapshotKey: 'resourceGovernance', collectionName: MONGO_COLLECTIONS.RESOURCE_GOVERNANCE },
  { snapshotKey: 'resourceAssignments', collectionName: MONGO_COLLECTIONS.RESOURCE_ASSIGNMENTS },
  { snapshotKey: 'resourceSharingAgreements', collectionName: MONGO_COLLECTIONS.RESOURCE_SHARING_AGREEMENTS },
  { snapshotKey: 'savedFilterViews', collectionName: MONGO_COLLECTIONS.SAVED_FILTER_VIEWS },
  { snapshotKey: 'policyNodes', collectionName: MONGO_COLLECTIONS.POLICY_NODES },
  { snapshotKey: 'onboardingTemplates', collectionName: MONGO_COLLECTIONS.ONBOARDING_TEMPLATES },
  { snapshotKey: 'temporaryDelegations', collectionName: MONGO_COLLECTIONS.TEMPORARY_DELEGATIONS },
  { snapshotKey: 'policyVersions', collectionName: MONGO_COLLECTIONS.POLICY_VERSIONS },
  { snapshotKey: 'allocationDecisions', collectionName: MONGO_COLLECTIONS.ALLOCATION_DECISIONS },
  { snapshotKey: 'penaltyCases', collectionName: MONGO_COLLECTIONS.PENALTY_CASES },
  { snapshotKey: 'fieldDefinitions', collectionName: MONGO_COLLECTIONS.FIELD_DEFINITIONS },
  { snapshotKey: 'identifierValidationProfiles', collectionName: MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES },
  { snapshotKey: 'academicSessions', collectionName: MONGO_COLLECTIONS.ACADEMIC_SESSIONS },
  { snapshotKey: 'academicYearDefinitions', collectionName: MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS },
  { snapshotKey: 'academicDepartments', collectionName: MONGO_COLLECTIONS.ACADEMIC_DEPARTMENTS },
  { snapshotKey: 'studentCategories', collectionName: MONGO_COLLECTIONS.STUDENT_CATEGORIES },
  { snapshotKey: 'hostelProfiles', collectionName: MONGO_COLLECTIONS.HOSTEL_PROFILES },
  { snapshotKey: 'allocationExceptions', collectionName: MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS },
  { snapshotKey: 'allocationRounds', collectionName: MONGO_COLLECTIONS.ALLOCATION_ROUNDS },
  { snapshotKey: 'seedManifests', collectionName: MONGO_COLLECTIONS.SEED_MANIFESTS },
  { snapshotKey: 'platformApprovals', collectionName: MONGO_COLLECTIONS.PLATFORM_APPROVALS },
  { snapshotKey: 'provisioningRuns', collectionName: MONGO_COLLECTIONS.PROVISIONING_RUNS },
  { snapshotKey: 'platformOperators', collectionName: MONGO_COLLECTIONS.PLATFORM_OPERATORS },
  { snapshotKey: 'platformFeatureFlags', collectionName: MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS },
  { snapshotKey: 'dbSnapshots', collectionName: MONGO_COLLECTIONS.DB_SNAPSHOTS },
  { snapshotKey: 'notifications', collectionName: MONGO_COLLECTIONS.NOTIFICATIONS },
  { snapshotKey: 'auditTrail', collectionName: MONGO_COLLECTIONS.AUDIT_EVENTS },
];

export class MongoStorageAdapter {
  private readonly overrideUri?: string;
  private readonly overrideDbName?: string;
  private client: MongoClient | null = null;
  private ownsCustomClient = false;
  private db: Db | null = null;
  private connected = false;
  private reusedPooledClient = false;
  private lastError: string | null = null;
  private appliedMigrations: AppliedMongoMigration[] = [];

  constructor(options?: { connectionUri?: string; testDbName?: string }) {
    this.overrideUri = options?.connectionUri?.trim() || undefined;
    this.overrideDbName = options?.testDbName?.trim() || undefined;
  }

  public isConfigured(): boolean {
    return Boolean(this.overrideUri || (process.env.MONGODB_URI || '').trim());
  }

  public isConnected(): boolean {
    return this.connected && this.client !== null && this.db !== null;
  }

  public getDb(): Db | null {
    return this.db;
  }

  public getConnectedDb(): Db | null {
    return this.connected && this.db ? this.db : null;
  }

  public getClient(): MongoClient | null {
    return this.client;
  }

  public getPoolDiagnosticsSummary(): {
    configured: boolean;
    connected: boolean;
    reusedPooledClient: boolean;
    databaseNameRedacted: string | null;
    maxPoolSize: number;
    minPoolSize: number;
    ownsCustomClient: boolean;
  } {
    return {
      configured: this.isConfigured(),
      connected: this.isConnected(),
      reusedPooledClient: this.reusedPooledClient,
      databaseNameRedacted: this.db ? (this.overrideDbName ? this.overrideDbName : 'atlas_configured_db') : null,
      maxPoolSize: this.ownsCustomClient ? 10 : 20,
      minPoolSize: this.ownsCustomClient ? 1 : 2,
      ownsCustomClient: this.ownsCustomClient,
    };
  }

  public getTenantStore<T extends Document & { tenantId: string; version?: number }>(
    collectionName: string,
    tenantId: string
  ): TenantScopedStore<T> {
    if (!this.db) {
      throw new DomainRuleError('MONGODB_NOT_CONNECTED', 'MongoDB Atlas connection is not established.', 503);
    }
    return new TenantScopedStore<T>(this.db, collectionName, tenantId);
  }

  public async connectAndMigrate(options?: { runMigrations?: boolean }): Promise<MongoConnectionDiagnostics> {
    if (!this.isConfigured()) {
      this.connected = false;
      this.lastError = 'MONGODB_URI is not configured.';
      return this.getDiagnostics();
    }

    try {
      if (this.overrideDbName) {
        if (!this.overrideDbName.startsWith('dormex_test_')) {
          throw new Error(
            'Refusing isolated test database connection: testDbName must start with "dormex_test_".'
          );
        }
        const liveDevUri = (process.env.MONGODB_URI || '').trim();
        if (liveDevUri) {
          try {
            const parsedLive = new URL(
              liveDevUri.replace(/^mongodb\+srv:\/\//, 'https://').replace(/^mongodb:\/\//, 'http://')
            );
            const liveDbName = parsedLive.pathname.replace(/^\//, '').split('/')[0] || '';
            if (liveDbName && liveDbName === this.overrideDbName) {
              throw new Error(
                'Refusing test database connection targeting active MONGODB_URI operational database name.'
              );
            }
          } catch (urlErr) {
            if (urlErr instanceof Error && urlErr.message.startsWith('Refusing test database')) {
              throw urlErr;
            }
          }
        }
      }

      if (this.overrideUri) {
        if (!this.client) {
          this.client = new MongoClient(this.overrideUri, {
            maxPoolSize: 10,
            minPoolSize: 1,
            serverSelectionTimeoutMS: 15000,
            connectTimeoutMS: 10000,
            socketTimeoutMS: 30000,
            retryWrites: true,
            appName: 'dormex-mongo-adapter',
          });
          await this.client.connect();
          this.ownsCustomClient = true;
          this.reusedPooledClient = false;
        }
      } else {
        const pooled = await getMongoClient();
        this.client = pooled.client;
        this.ownsCustomClient = false;
        this.reusedPooledClient = pooled.reusedPooledClient;
      }

      this.db = this.overrideDbName ? this.client.db(this.overrideDbName) : this.client.db();
      await this.db.command({ ping: 1 });
      this.connected = true;
      this.lastError = null;

      if (options?.runMigrations === false) {
        await this.loadAppliedMigrationsReadOnly();
      } else {
        await this.runPendingMigrations();
      }
      return this.getDiagnostics();
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : 'MongoDB connection failed.';
      return this.getDiagnostics();
    }
  }

  public async loadAppliedMigrationsReadOnly(): Promise<AppliedMongoMigration[]> {
    if (!this.db) {
      throw new Error('MongoDB database is not connected.');
    }
    const existing = await this.db
      .collection<AppliedMongoMigration>(MONGO_COLLECTIONS.SCHEMA_MIGRATIONS)
      .find({})
      .sort({ version: 1 })
      .toArray()
      .catch(() => [] as AppliedMongoMigration[]);
    this.appliedMigrations = existing.map((r) => ({
      version: r.version,
      description: r.description,
      checksumSha256: r.checksumSha256,
      destructiveDown: Boolean(r.destructiveDown),
      appliedAt: r.appliedAt,
    }));
    return [...this.appliedMigrations];
  }

  public async runPendingMigrations(): Promise<AppliedMongoMigration[]> {
    if (!this.db) {
      throw new Error('MongoDB database is not connected.');
    }
    const lockOwner = `migrate_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    const lockCol = this.db.collection(MONGO_COLLECTIONS.DISTRIBUTED_LOCKS);
    await ensureCollectionWithSchema(this.db, MONGO_COLLECTIONS.SCHEMA_MIGRATIONS);

    const migCol = this.db.collection<AppliedMongoMigration>(MONGO_COLLECTIONS.SCHEMA_MIGRATIONS);
    const existing = await migCol.find({}).sort({ version: 1 }).toArray();
    const appliedMap = new Map(existing.map((m) => [m.version, m]));

    // Verify immutability of already applied migrations
    for (const mig of MONGO_MIGRATIONS) {
      const prev = appliedMap.get(mig.version);
      if (prev) {
        const expectedChecksum = migrationChecksum(mig);
        if (prev.checksumSha256 && prev.checksumSha256 !== expectedChecksum) {
          throw new Error(
            `Migration checksum mismatch for '${mig.version}'. Already applied migrations must never be modified.`
          );
        }
      }
    }

    const pending = MONGO_MIGRATIONS.filter((m) => !appliedMap.has(m.version));
    if (pending.length > 0) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 60_000);
      await lockCol
        .findOneAndUpdate(
          {
            lockKey: 'dormex_schema_migration_lock',
            $or: [{ expiresAt: { $lte: now } }, { ownerInstance: lockOwner }],
          },
          {
            $set: {
              lockKey: 'dormex_schema_migration_lock',
              ownerInstance: lockOwner,
              acquiredAt: now,
              expiresAt,
            },
          },
          { upsert: true }
        )
        .catch(() => null);

      try {
        for (const mig of pending) {
          await mig.up(this.db);
          await migCol.updateOne(
            { version: mig.version },
            {
              $setOnInsert: {
                version: mig.version,
                description: mig.description,
                checksumSha256: migrationChecksum(mig),
                destructiveDown: mig.destructiveDown,
                appliedAt: new Date().toISOString(),
              },
            },
            { upsert: true }
          );
        }
      } finally {
        await lockCol
          .deleteOne({ lockKey: 'dormex_schema_migration_lock', ownerInstance: lockOwner })
          .catch(() => {});
      }
    }

    const finalRows = await migCol.find({}).sort({ version: 1 }).toArray();
    this.appliedMigrations = finalRows.map((r) => ({
      version: r.version,
      description: r.description,
      checksumSha256: r.checksumSha256,
      destructiveDown: Boolean(r.destructiveDown),
      appliedAt: r.appliedAt,
    }));
    return [...this.appliedMigrations];
  }

  public async rollbackLastMigration(options: { confirmDestructive?: boolean } = {}): Promise<{
    rolledBackVersion: string | null;
    remainingCount: number;
  }> {
    if (!this.db || !this.connected) {
      throw new Error('MongoDB database is not connected.');
    }
    const migCol = this.db.collection<AppliedMongoMigration>(MONGO_COLLECTIONS.SCHEMA_MIGRATIONS);
    const applied = await migCol.find({}).sort({ version: -1 }).limit(1).toArray();
    if (applied.length === 0) {
      return { rolledBackVersion: null, remainingCount: 0 };
    }
    const latestVersion = applied[0].version;
    const mig = MONGO_MIGRATIONS.find((m) => m.version === latestVersion);
    if (!mig) {
      throw new Error(`Migration '${latestVersion}' not found in MONGO_MIGRATIONS registry.`);
    }
    if (mig.destructiveDown && !options.confirmDestructive) {
      throw new Error(
        `Refusing destructive migration rollback for '${mig.version}' without explicit confirmation (confirmDestructive: true).`
      );
    }
    await mig.down(this.db);
    await migCol.deleteOne({ version: mig.version });
    const remaining = await migCol.find({}).sort({ version: 1 }).toArray();
    this.appliedMigrations = remaining;
    return { rolledBackVersion: mig.version, remainingCount: remaining.length };
  }

  public async ping(): Promise<{ ok: boolean; latencyMs: number }> {
    const start = Date.now();
    if (!this.db) return { ok: false, latencyMs: 0 };
    try {
      await this.db.command({ ping: 1 });
      return { ok: true, latencyMs: Date.now() - start };
    } catch {
      return { ok: false, latencyMs: Date.now() - start };
    }
  }

  public getDiagnostics(): MongoConnectionDiagnostics {
    return {
      configured: this.isConfigured(),
      connected: this.connected,
      reusedPooledClient: this.reusedPooledClient,
      databaseNameRedacted: this.db ? (this.overrideDbName ? this.overrideDbName : 'atlas_configured_db') : null,
      appliedMigrations: [...this.appliedMigrations],
      lastError: this.lastError,
    };
  }

  public async acquireDistributedLock(
    lockKey: string,
    ownerInstance: string,
    ttlSeconds: number
  ): Promise<boolean> {
    if (!this.db || !this.connected) return false;
    const col = this.db.collection(MONGO_COLLECTIONS.DISTRIBUTED_LOCKS);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    try {
      const res = await col.findOneAndUpdate(
        {
          lockKey,
          $or: [{ expiresAt: { $lte: now } }, { ownerInstance }],
        },
        {
          $set: {
            lockKey,
            ownerInstance,
            acquiredAt: now,
            expiresAt,
          },
        },
        { upsert: true, returnDocument: 'after' }
      );
      return Boolean(res && res.ownerInstance === ownerInstance);
    } catch (err) {
      // Duplicate key race when two workers upsert simultaneously means another instance won
      if (err && typeof err === 'object' && (err as { code?: number }).code === 11000) {
        return false;
      }
      throw err;
    }
  }

  public async releaseDistributedLock(lockKey: string, ownerInstance: string): Promise<void> {
    if (!this.db || !this.connected) return;
    await this.db
      .collection(MONGO_COLLECTIONS.DISTRIBUTED_LOCKS)
      .deleteOne({ lockKey, ownerInstance });
  }

  /**
   * Loads normalized collections from MongoDB Atlas into the domain state representation.
   * Returns null if no platform configuration has been initialized yet.
   */
  public async loadNormalizedSnapshot(): Promise<PlatformStateSnapshot | null> {
    if (!this.db || !this.connected) return null;
    const platDoc = await this.db
      .collection(MONGO_COLLECTIONS.PLATFORM_CONFIG)
      .findOne({ _id: '__PLATFORM__' as never });
    if (!platDoc) return null;

    const clean = (doc: Document): Record<string, unknown> => {
      const { _id: _mongoId, slugLower: _sl, customDomainLower: _cdl, emailLower: _el, regNoUpper: _rn, scopeTenantKey: _stk, ...rest } = doc;
      return rest;
    };

    const tenantsRaw = await this.db.collection(MONGO_COLLECTIONS.INSTITUTIONS).find({}).toArray();
    const rolesRaw = await this.db.collection(MONGO_COLLECTIONS.ROLES).find({}).toArray();

    const snapshot: Record<string, unknown> = {
      platformIdentity: platDoc.platformIdentity,
      activeStorageProvider: 'mongodb',
      storageCapabilities: platDoc.storageCapabilities || [],
      githubControlPlane: platDoc.githubControlPlane,
      dataOrigin: platDoc.dataOrigin || 'AUTHORITATIVE_RUNTIME',
      tenants: tenantsRaw.map(clean),
      roles: rolesRaw.map(clean),
    };

    await Promise.all(
      COLLECTION_MAPPING.map(async ({ snapshotKey, collectionName }) => {
        const sortSpec = collectionName === MONGO_COLLECTIONS.AUDIT_EVENTS
          ? ({ sequence: -1 } as const)
          : undefined;
        const docs = sortSpec
          ? await this.db!.collection(collectionName).find({}).sort(sortSpec).toArray()
          : await this.db!.collection(collectionName).find({}).toArray();
        snapshot[snapshotKey as string] = docs.map(clean);
      })
    );

    return snapshot as unknown as PlatformStateSnapshot;
  }

  /**
   * Atomically commits normalized domain documents across all MongoDB collections
   * inside a replica-set multi-document ACID transaction.
   */
  public async commitNormalizedSnapshot(snapshot: PlatformStateSnapshot): Promise<void> {
    if (!this.db || !this.client || !this.connected) return;

    await withMongoTransaction(this.client, async (session) => {
      const db = this.db!;
      const nowIso = new Date().toISOString();

      await db.collection(MONGO_COLLECTIONS.PLATFORM_CONFIG).updateOne(
        { _id: '__PLATFORM__' as never },
        {
          $set: {
            platformIdentity: snapshot.platformIdentity,
            activeStorageProvider: 'mongodb',
            storageCapabilities: snapshot.storageCapabilities,
            githubControlPlane: snapshot.githubControlPlane,
            dataOrigin: snapshot.dataOrigin || 'AUTHORITATIVE_RUNTIME',
            updatedAt: nowIso,
          },
        },
        { upsert: true, session }
      );

      // Sync institutions with normalized unique lowercase keys
      await this.syncCollectionDocs(
        db,
        MONGO_COLLECTIONS.INSTITUTIONS,
        snapshot.tenants.map((t) => ({
          ...t,
          slugLower: t.slug.toLowerCase(),
          customDomainLower: (t.customDomain || '').trim().toLowerCase(),
        })),
        'tenantId',
        session
      );

      // Sync roles with canonical + namespace + tenant scope composite uniqueness key
      // Preserves exact 10 canonical baseline roles under scopeTenantKey === '__GLOBAL__'
      await this.syncCollectionDocs(
        db,
        MONGO_COLLECTIONS.ROLES,
        snapshot.roles.map((r) => ({
          ...r,
          scopeTenantKey: r.tenantId
            ? r.tenantId
            : r.isSystemProtected
              ? '__GLOBAL__'
              : r.roleNamespace === 'PLATFORM_ROLE'
                ? '__PLATFORM__'
                : r.roleNamespace === 'USER_CATEGORY'
                  ? '__USER_CATEGORY__'
                  : '__TEMPLATE__',
        })),
        'internalRoleId',
        session,
        (r) => `${String(r.scopeTenantKey)}::${String(r.internalRoleId)}`
      );

      for (const mapping of COLLECTION_MAPPING) {
        const rawList = (snapshot[mapping.snapshotKey] as unknown[] | undefined) || [];
        const idField = mapping.idField || 'id';

        if (mapping.collectionName === MONGO_COLLECTIONS.USERS) {
          const enrichedUsers = (rawList as Array<Record<string, unknown>>).map((u) => ({
            ...u,
            emailLower: String(u.email || '').trim().toLowerCase(),
            regNoUpper: u.registrationNumber ? String(u.registrationNumber).trim().toUpperCase() : '',
          }));
          await this.syncCollectionDocs(db, mapping.collectionName, enrichedUsers, idField, session);
        } else if (mapping.collectionName === MONGO_COLLECTIONS.PLATFORM_OPERATORS) {
          const enrichedOps = (rawList as Array<Record<string, unknown>>).map((op) => ({
            ...op,
            emailLower: String(op.email || '').trim().toLowerCase(),
          }));
          await this.syncCollectionDocs(db, mapping.collectionName, enrichedOps, idField, session);
        } else if (mapping.collectionName === MONGO_COLLECTIONS.AUDIT_EVENTS) {
          // Audit log is strictly append-only: only insert missing sequences, NEVER update/delete existing rows
          const events = rawList as Array<Record<string, unknown>>;
          if (events.length > 0) {
            const existingDocs = await db
              .collection(MONGO_COLLECTIONS.AUDIT_EVENTS)
              .find({}, { projection: { id: 1, tenantId: 1, sequence: 1, eventHash: 1 }, session })
              .toArray();
            const existingIds = new Set(existingDocs.map((d) => String(d.id)));
            const newEvents = events.filter((ev) => !existingIds.has(String(ev.id)));
            if (newEvents.length > 0) {
              const sortedNew = [...newEvents].sort(
                (a, b) => Number(a.sequence || 0) - Number(b.sequence || 0)
              );
              const normalized = sortedNew.map((ev, idx) => {
                const sequence =
                  typeof ev.sequence === 'number' ? ev.sequence : existingDocs.length + idx + 1;
                const prevEventHash = String(ev.prevEventHash || 'GENESIS');
                const computedHash =
                  typeof ev.eventHash === 'string' && ev.eventHash.length >= 32
                    ? ev.eventHash
                    : computeCanonicalAuditHash({
                        id: String(ev.id),
                        tenantId: String(ev.tenantId || '__PLATFORM__'),
                        sequence,
                        prevEventHash,
                        timestamp: String(ev.timestamp || new Date().toISOString()),
                        category: String(ev.category || 'SECURITY_EVENT'),
                        actorUserId: String(ev.actorUserId || 'system'),
                        actorName: String(ev.actorName || 'System'),
                        actorRole: String(ev.actorRole || 'SYSTEM'),
                        actingAuthority: String(ev.actingAuthority || 'SYSTEM'),
                        action: String(ev.action || 'EVENT'),
                        targetResource: String(ev.targetResource || ''),
                        organizationalScope: String(ev.organizationalScope || ''),
                        outcome: String(ev.outcome || 'SUCCESS'),
                        reason: String(ev.reason || ''),
                        correlationId: String(ev.correlationId || ''),
                        beforeStateRedacted:
                          (ev.beforeStateRedacted as Record<string, unknown> | null) ?? null,
                        afterStateRedacted:
                          (ev.afterStateRedacted as Record<string, unknown> | null) ?? null,
                      });
                return {
                  ...(ev as Record<string, unknown>),
                  sequence,
                  prevEventHash,
                  eventHash: computedHash,
                };
              });
              await db
                .collection(MONGO_COLLECTIONS.AUDIT_EVENTS)
                .insertMany(normalized as never[], { session });

              // Atomically update per-tenant AUDIT_CHAIN_HEADS within the same transaction
              const headsByTenant = new Map<string, { sequence: number; eventHash: string }>();
              for (const ev of normalized) {
                const evRecord = ev as Record<string, unknown>;
                const tid = String(evRecord.tenantId || '__PLATFORM__');
                const prevHead = headsByTenant.get(tid);
                if (!prevHead || ev.sequence > prevHead.sequence) {
                  headsByTenant.set(tid, { sequence: ev.sequence, eventHash: ev.eventHash });
                }
              }
              for (const [tid, head] of headsByTenant.entries()) {
                await db.collection(MONGO_COLLECTIONS.AUDIT_CHAIN_HEADS).updateOne(
                  { tenantId: tid },
                  {
                    $set: {
                      tenantId: tid,
                      lastSequence: head.sequence,
                      lastEventHash: head.eventHash,
                      updatedAt: nowIso,
                    },
                  },
                  { upsert: true, session }
                );
              }
            }
          }
        } else {
          await this.syncCollectionDocs(
            db,
            mapping.collectionName,
            rawList as Array<Record<string, unknown>>,
            idField,
            session
          );
        }
      }
    });
  }

  private async syncCollectionDocs(
    db: Db,
    collectionName: string,
    docs: Array<Record<string, unknown>>,
    idField: string,
    session: ClientSession,
    customKeyFn?: (doc: Record<string, unknown>) => string
  ): Promise<void> {
    const col = db.collection(collectionName);
    const getKey = customKeyFn || ((d: Record<string, unknown>) => String(d[idField] || ''));

    const existing = await col.find({}, { projection: { _id: 1, [idField]: 1, scopeTenantKey: 1 }, session }).toArray();
    const desiredKeys = new Set(docs.map(getKey));
    const keysToDelete = existing
      .filter((e) => !desiredKeys.has(getKey(e)))
      .map((e) => e._id);

    if (keysToDelete.length > 0) {
      await col.deleteMany({ _id: { $in: keysToDelete } }, { session });
    }

    if (docs.length > 0) {
      const bulkOps = docs.map((doc) => {
        const filter = customKeyFn
          ? { scopeTenantKey: doc.scopeTenantKey, [idField]: doc[idField] }
          : { [idField]: doc[idField] };
        return {
          replaceOne: {
            filter,
            replacement: doc,
            upsert: true,
          },
        };
      });
      await col.bulkWrite(bulkOps as never[], { ordered: true, session });
    }
  }

  public async loadAuthCollections(): Promise<{
    credentials: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    rateLimits: Array<Record<string, unknown>>;
    recoveryTokens: Array<Record<string, unknown>>;
    developerProfile: Record<string, unknown> | null;
  } | null> {
    if (!this.db || !this.connected) return null;
    const [credentials, sessions, rateLimits, recoveryTokens, devDocs] = await Promise.all([
      this.db.collection(MONGO_COLLECTIONS.USER_CREDENTIALS).find({}).toArray(),
      this.db.collection(MONGO_COLLECTIONS.SESSIONS).find({ revoked: false }).toArray(),
      this.db.collection(MONGO_COLLECTIONS.AUTH_RATE_LIMITS).find({}).toArray(),
      this.db.collection(MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS).find({ used: false }).toArray(),
      this.db.collection(MONGO_COLLECTIONS.DEVELOPER_PRINCIPALS).find({ _id: 'dev_platform_owner' as never }).toArray(),
    ]);
    const stripId = (d: Document) => {
      const { _id: _mongoId, ...rest } = d;
      return rest;
    };
    return {
      credentials: credentials.map(stripId),
      sessions: sessions.map((s) => {
        const clean = stripId(s);
        return {
          ...clean,
          expiresAt: clean.expiresAt instanceof Date ? clean.expiresAt.toISOString() : clean.expiresAt,
        };
      }),
      rateLimits: rateLimits.map(stripId),
      recoveryTokens: recoveryTokens.map(stripId),
      developerProfile: devDocs.length > 0 ? stripId(devDocs[0]) : null,
    };
  }

  public async saveAuthCollections(payload: {
    credentials: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    rateLimits: Array<Record<string, unknown>>;
    recoveryTokens: Array<Record<string, unknown>>;
    developerProfile: Record<string, unknown> | null;
  }): Promise<void> {
    if (!this.db || !this.client || !this.connected) return;
    await withMongoTransaction(this.client, async (session) => {
      const db = this.db!;
      if (payload.developerProfile) {
        await db.collection(MONGO_COLLECTIONS.DEVELOPER_PRINCIPALS).updateOne(
          { _id: 'dev_platform_owner' as never },
          { $set: payload.developerProfile },
          { upsert: true, session }
        );
      }

      await this.syncCollectionDocs(db, MONGO_COLLECTIONS.USER_CREDENTIALS, payload.credentials, 'userId', session);

      // Preserve revoked sessions in MongoDB until TTL expiry; never un-revoke a revoked session
      const formattedSessions = payload.sessions.map((s) => ({
        ...(s as Record<string, unknown>),
        expiresAt: s.expiresAt instanceof Date ? s.expiresAt : new Date(String(s.expiresAt)),
      }));
      const sessionCol = db.collection(MONGO_COLLECTIONS.SESSIONS);
      if (formattedSessions.length > 0) {
        const sIds = formattedSessions.map((s) => String((s as Record<string, unknown>).sessionId));
        const existingSessions = await sessionCol
          .find({ sessionId: { $in: sIds } }, { projection: { sessionId: 1, revoked: 1 }, session })
          .toArray();
        const existingRevokedMap = new Map(
          existingSessions.map((es) => [String(es.sessionId), Boolean(es.revoked)])
        );
        const sessionOps = [];
        for (const fsDoc of formattedSessions) {
          const sid = String((fsDoc as Record<string, unknown>).sessionId);
          const alreadyExist = existingRevokedMap.has(sid);
          const alreadyRevoked = existingRevokedMap.get(sid) === true;
          if (!alreadyExist) {
            sessionOps.push({ insertOne: { document: fsDoc } });
          } else if (!alreadyRevoked) {
            sessionOps.push({
              replaceOne: {
                filter: { sessionId: sid },
                replacement: fsDoc,
                upsert: false,
              },
            });
          } else if ((fsDoc as Record<string, unknown>).revoked) {
            sessionOps.push({
              updateOne: {
                filter: { sessionId: sid },
                update: { $set: { revoked: true } },
              },
            });
          }
        }
        if (sessionOps.length > 0) {
          await sessionCol.bulkWrite(sessionOps as never[], { ordered: true, session });
        }
      }

      // Compute rateKeyHash + expiresAt matching unique and TTL indexes on AUTH_RATE_LIMITS
      const formattedRates = payload.rateLimits.map((r) => {
        const keyStr = String(r.rateKey || '');
        const lockedMs = Number(r.lockedUntilMs || 0);
        const fallbackMs = Number(r.firstFailedAtMs || Date.now()) + 300_000;
        const expiryMs = lockedMs > Date.now() ? lockedMs + 300_000 : fallbackMs;
        return {
          ...r,
          rateKeyHash: crypto.createHash('sha256').update(keyStr).digest('hex'),
          expiresAt: r.expiresAt instanceof Date ? r.expiresAt : new Date(expiryMs),
        };
      });
      await this.syncCollectionDocs(db, MONGO_COLLECTIONS.AUTH_RATE_LIMITS, formattedRates, 'rateKeyHash', session);

      // Recovery tokens: insert new tokens only; propagate used=true one-way without ever reverting consumed tokens
      const formattedTokens = payload.recoveryTokens.map((t) => ({
        ...t,
        expiresAt: t.expiresAt instanceof Date ? t.expiresAt : new Date(Number(t.expiresAtMs || Date.now() + 900_000)),
      }));
      const tokCol = db.collection(MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS);
      if (formattedTokens.length > 0) {
        const tokHashes = formattedTokens.map((t) => String((t as Record<string, unknown>).tokenHashHex));
        const existingToks = await tokCol
          .find({ tokenHashHex: { $in: tokHashes } }, { projection: { tokenHashHex: 1, used: 1 }, session })
          .toArray();
        const existingTokMap = new Map(existingToks.map((et) => [String(et.tokenHashHex), Boolean(et.used)]));
        const tokOps = [];
        for (const ft of formattedTokens) {
          const hashHex = String((ft as Record<string, unknown>).tokenHashHex);
          const exists = existingTokMap.has(hashHex);
          const alreadyUsed = existingTokMap.get(hashHex) === true;
          if (!exists) {
            tokOps.push({ insertOne: { document: ft } });
          } else if (!alreadyUsed && (ft as Record<string, unknown>).used === true) {
            tokOps.push({
              updateOne: {
                filter: { tokenHashHex: hashHex, used: false },
                update: { $set: { used: true, consumedAt: new Date().toISOString() } },
              },
            });
          }
        }
        if (tokOps.length > 0) {
          await tokCol.bulkWrite(tokOps as never[], { ordered: true, session });
        }
      }
    });
  }

  public async consumeRecoveryTokenAtomic(tokenHashHex: string): Promise<{
    userId: string;
    tenantId: string;
  } | null> {
    if (!this.db || !this.connected) return null;
    const res = await this.db.collection(MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS).findOneAndUpdate(
      {
        tokenHashHex,
        used: false,
        expiresAtMs: { $gt: Date.now() },
      },
      {
        $set: { used: true, consumedAt: new Date().toISOString() },
      },
      { returnDocument: 'after' }
    );
    if (!res) return null;
    return {
      userId: String(res.userId),
      tenantId: String(res.tenantId),
    };
  }

  public async dropTestDatabase(): Promise<void> {
    if (!this.overrideDbName || !this.overrideDbName.startsWith('dormex_test_')) {
      throw new Error('Refusing dropTestDatabase on non-test database.');
    }
    if (this.db) {
      await this.db.dropDatabase();
    }
  }

  public async close(): Promise<void> {
    if (this.ownsCustomClient && this.client) {
      try {
        await this.client.close();
      } catch {
        // Ignore close errors
      }
    }
    this.client = null;
    this.db = null;
    this.connected = false;
  }
}
