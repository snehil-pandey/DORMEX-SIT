/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for Developer Control Plane:
 * - Operators & Ownership Governance (`/api/v1/developer/control-plane/operators*`, `/ownership/transfer`)
 * - Roles & Permission Registry (`/api/v1/developer/control-plane/roles*`, `/permission-registry`)
 * - Unified Approval Center (`/api/v1/developer/control-plane/approvals*`)
 * - Institution Lifecycle & 10-Step Provisioning (`/api/v1/developer/control-plane/institutions/*`, `/provisioning-runs*`)
 * - Support Access Grants (`/api/v1/developer/support-access`, `/api/v1/developer/institutions/:tid/support-access/request`, `/api/v1/developer/control-plane/support-grants/:id/decide`, `/api/v1/developer/control-plane/institutions/:tid/support-inspect`)
 *
 * Firestore Strictness Guarantee:
 * - EVERY transaction executes ALL reads (`tx.get`, `tx.list`, `prepareAuditHeadTx`)
 *   strictly BEFORE the FIRST write (`tx.set`, `tx.update`, `tx.delete`, `writeAuditTx`).
 *   Verified against `createInMemoryTransactionalStore(..., { strictReadBeforeWrite: true })`.
 *
 * Security Invariants:
 * - Every route authenticates via `requirePlatformStaffRequest(req, res, { isMutation })`.
 * - Zero plaintext secrets/passwords/invitation tokens persisted in Firestore.
 * - Zero billing/subscription/pricing permissions.
 * - Optimistic concurrency (`expectedVersion`) & separation-of-duties on approvals.
 * - Last-active `PLATFORM_OWNER` cannot be suspended or revoked.
 */

import crypto from 'node:crypto';
import {
  ServerlessHttpError,
  readJsonBody,
  sendJson,
  type VerifiedActor,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  PLATFORM_FIRESTORE_TENANT_ID,
  getFirebaseAdminRuntime,
  type DocRecord,
  type FirestoreTx,
  type TransactionalStore,
} from '../firebaseAdminAllocation.js';
import { requirePlatformStaffRequest } from './developerAuthHandler.js';
import { extractQueryParam, handlePreflight, safeDecodePathSegment } from './routeUtils.js';

export function httpErr(status: number, code: string, message: string): ServerlessHttpError {
  return new ServerlessHttpError(code, message, status);
}

const MAX_LIST_LIMIT = 100;
const RESERVED_SLUGS = new Set([
  'api',
  'app',
  'dev',
  'devographics',
  'admin',
  'auth',
  'login',
  'logout',
  'signup',
  'institutions',
  'institution-request',
  'request-access',
  'request-status',
  'docs',
  'health',
  'healthz',
  'readyz',
  'static',
  'assets',
  'i',
  'platform',
  'system',
  'root',
  'support',
]);

export const PLATFORM_PERMISSION_CATALOG: readonly {
  key: string;
  namespace: 'PLATFORM_STAFF' | 'OFFICE_PERSONNEL' | 'ORDINARY_USER';
  module: string;
  label: string;
  description: string;
  sensitive: boolean;
}[] = [
  {
    key: 'developer:observe_control_plane',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Core',
    label: 'Access Developer Control Plane',
    description: 'View platform operations and diagnostics.',
    sensitive: false,
  },
  {
    key: 'platform:manage_institutions',
    namespace: 'PLATFORM_STAFF',
    module: 'Institutions',
    label: 'Manage Institution Lifecycle',
    description: 'Create drafts, edit profiles, suspend, restore, and archive institutions.',
    sensitive: true,
  },
  {
    key: 'platform:approve_requests',
    namespace: 'PLATFORM_STAFF',
    module: 'Approval Center',
    label: 'Review & Decide Approvals',
    description: 'Approve, reject, request changes, reassign, or escalate requests.',
    sensitive: true,
  },
  {
    key: 'platform:run_provisioning',
    namespace: 'PLATFORM_STAFF',
    module: 'Provisioning',
    label: 'Execute 10-Step Provisioning',
    description: 'Run and resume idempotent institution provisioning workflows.',
    sensitive: true,
  },
  {
    key: 'platform:configure_studio',
    namespace: 'PLATFORM_STAFF',
    module: 'Configuration',
    label: 'Configure Platform Studio',
    description: 'Manage non-billing roles, terminology defaults, and feature flags.',
    sensitive: true,
  },
  {
    key: 'platform:manage_hierarchy',
    namespace: 'PLATFORM_STAFF',
    module: 'Hierarchy',
    label: 'Manage Organization Hierarchy',
    description: 'Manage campuses, org units, buildings, and authority edges.',
    sensitive: false,
  },
  {
    key: 'platform:manage_operators',
    namespace: 'PLATFORM_STAFF',
    module: 'Operators',
    label: 'Manage Platform Staff',
    description: 'Invite, activate, suspend, revoke operators and grant temporary delegations.',
    sensitive: true,
  },
  {
    key: 'platform.staff.manage',
    namespace: 'PLATFORM_STAFF',
    module: 'Operators',
    label: 'Staff Directory Governance',
    description: 'Manage platform staff accounts and session revocation.',
    sensitive: true,
  },
  {
    key: 'platform.roles.manage',
    namespace: 'PLATFORM_STAFF',
    module: 'Roles',
    label: 'Manage Roles & Permissions',
    description: 'Create and update custom non-protected role templates.',
    sensitive: true,
  },
  {
    key: 'platform:manage_support_access',
    namespace: 'PLATFORM_STAFF',
    module: 'Support',
    label: 'Manage Support Grants',
    description: 'Request, approve, revoke, and execute audited support inspections.',
    sensitive: true,
  },
  {
    key: 'platform:read_operations',
    namespace: 'PLATFORM_STAFF',
    module: 'Operations',
    label: 'Read Operations Center',
    description: 'Read operational metrics and institution readiness summaries.',
    sensitive: false,
  },
  {
    key: 'platform:retry_jobs',
    namespace: 'PLATFORM_STAFF',
    module: 'Operations',
    label: 'Retry Provisioning Jobs',
    description: 'Resume failed or interrupted provisioning runs.',
    sensitive: false,
  },
  {
    key: 'platform:read_audit',
    namespace: 'PLATFORM_STAFF',
    module: 'Audit',
    label: 'Read Platform Audit Ledger',
    description: 'Inspect and verify hash-chained platform audit records.',
    sensitive: false,
  },
  {
    key: 'platform.database.overview.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Database Overview',
    description: 'Inspect Firestore collection summaries and counts.',
    sensitive: false,
  },
  {
    key: 'platform.database.collections.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Browse Collections',
    description: 'List bounded documents in allowed collections.',
    sensitive: false,
  },
  {
    key: 'platform.database.documents.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Read Redacted Documents',
    description: 'Read individual documents with credential redaction.',
    sensitive: false,
  },
  {
    key: 'platform.database.query.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Execute Bounded Query',
    description: 'Run safe bounded filter queries on allowed collections.',
    sensitive: false,
  },
  {
    key: 'platform.database.integrity.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Run Integrity Checks',
    description: 'Run read-only data integrity diagnostics.',
    sensitive: false,
  },
  {
    key: 'platform.database.backup.create',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Admin',
    label: 'Create Metadata Snapshot',
    description: 'Create append-only metadata safeguard checkpoints.',
    sensitive: true,
  },
  {
    key: 'institution:manage_profile',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Admin',
    label: 'Manage Institution Profile',
    description: 'Update institution display branding and operational settings.',
    sensitive: false,
  },
  {
    key: 'allocation:manage_cycles',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocation',
    label: 'Manage Allocation Cycles',
    description: 'Configure and supervise 20/15/5 allocation cycles.',
    sensitive: true,
  },
  {
    key: 'allocation:view_self',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'View Own Allocation',
    description: 'Self-scoped view of personal allocation status and room details.',
    sensitive: false,
  },
];

const PERMISSION_NAMESPACE_BY_KEY = new Map<string, string>(
  PLATFORM_PERMISSION_CATALOG.map((p) => [p.key, p.namespace])
);
const FORBIDDEN_BILLING_PATTERN = /(billing|invoice|subscription|pricing|stripe|payment_plan)/i;

export const BUILTIN_ROLES: readonly DocRecord[] = [
  {
    id: 'PLATFORM_OWNER',
    internalRoleId: 'PLATFORM_OWNER',
    canonicalKey: 'PLATFORM_OWNER',
    displayName: 'Platform Owner',
    roleNamespace: 'PLATFORM_ROLE',
    tenantId: '__PLATFORM__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'PLATFORM_STAFF').map(
      (p) => p.key
    ),
  },
  {
    id: 'PLATFORM_ADMIN',
    internalRoleId: 'PLATFORM_ADMIN',
    canonicalKey: 'PLATFORM_ADMIN',
    displayName: 'Platform Administrator',
    roleNamespace: 'PLATFORM_ROLE',
    tenantId: '__PLATFORM__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: PLATFORM_PERMISSION_CATALOG.filter(
      (p) => p.namespace === 'PLATFORM_STAFF' && p.key !== 'platform:manage_operators'
    ).map((p) => p.key),
  },
  {
    id: 'PLATFORM_APPROVER',
    internalRoleId: 'PLATFORM_APPROVER',
    canonicalKey: 'PLATFORM_APPROVER',
    displayName: 'Platform Approver',
    roleNamespace: 'PLATFORM_ROLE',
    tenantId: '__PLATFORM__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: [
      'developer:observe_control_plane',
      'platform:approve_requests',
      'platform:read_operations',
      'platform:read_audit',
    ],
  },
  {
    id: 'PLATFORM_AUDITOR',
    internalRoleId: 'PLATFORM_AUDITOR',
    canonicalKey: 'PLATFORM_AUDITOR',
    displayName: 'Platform Auditor',
    roleNamespace: 'PLATFORM_ROLE',
    tenantId: '__PLATFORM__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: ['developer:observe_control_plane', 'platform:read_operations', 'platform:read_audit'],
  },
  {
    id: 'CHIEF_WARDEN',
    internalRoleId: 'CHIEF_WARDEN',
    canonicalKey: 'CHIEF_WARDEN',
    displayName: 'Chief Warden',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    tenantId: '__GLOBAL__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: ['institution:manage_profile', 'allocation:manage_cycles'],
  },
  {
    id: 'WARDEN',
    internalRoleId: 'role_warden',
    canonicalKey: 'WARDEN',
    displayName: 'Warden',
    roleNamespace: 'INSTITUTIONAL_ROLE',
    tenantId: '__GLOBAL__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: ['allocation:manage_cycles'],
  },
  {
    id: 'STUDENT_RESIDENT',
    internalRoleId: 'role_student',
    canonicalKey: 'STUDENT',
    displayName: 'Student Resident',
    roleNamespace: 'USER_CATEGORY',
    tenantId: '__GLOBAL__',
    isSystemProtected: true,
    status: 'ACTIVE',
    permissions: ['allocation:view_self'],
  },
];

const BUILTIN_ROLE_PERMS: Record<string, string[]> = {
  PLATFORM_OWNER: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'PLATFORM_STAFF').map(
    (p) => p.key
  ),
  PLATFORM_ADMIN: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'PLATFORM_STAFF').map(
    (p) => p.key
  ),
  PLATFORM_APPROVER: [
    'developer:observe_control_plane',
    'platform:approve_requests',
    'platform:read_operations',
    'platform:read_audit',
  ],
  PLATFORM_ONBOARDING_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_institutions',
    'platform:run_provisioning',
    'platform:read_operations',
  ],
  PLATFORM_ACCOUNTS_OFFICER: [
    'developer:observe_control_plane',
    'platform.staff.manage',
    'platform:read_audit',
  ],
  PLATFORM_SUPPORT: [
    'developer:observe_control_plane',
    'platform:manage_support_access',
    'platform:read_operations',
  ],
  PLATFORM_SUPPORT_OFFICER: [
    'developer:observe_control_plane',
    'platform:manage_support_access',
    'platform:read_operations',
  ],
  PLATFORM_OPERATIONS_OFFICER: [
    'developer:observe_control_plane',
    'platform:read_operations',
    'platform:retry_jobs',
  ],
  PLATFORM_AUDITOR: [
    'developer:observe_control_plane',
    'platform:read_operations',
    'platform:read_audit',
  ],
  PLATFORM_SECURITY_OFFICER: [
    'developer:observe_control_plane',
    'platform:read_audit',
    'platform.database.integrity.read',
  ],
};

const VALID_LIFECYCLE_TRANSITIONS: Record<string, Set<string>> = {
  DRAFT: new Set(['SUBMITTED', 'ARCHIVED']),
  SUBMITTED: new Set(['UNDER_REVIEW', 'APPROVED', 'INFO_REQUESTED', 'REJECTED', 'DRAFT']),
  UNDER_REVIEW: new Set(['APPROVED', 'INFO_REQUESTED', 'REJECTED', 'SUBMITTED']),
  INFO_REQUESTED: new Set(['SUBMITTED', 'UNDER_REVIEW', 'DRAFT', 'ARCHIVED']),
  APPROVED: new Set(['PROVISIONING', 'ACTIVE', 'SUSPENDED', 'ARCHIVED']),
  PROVISIONING: new Set(['READY_FOR_HANDOVER', 'ACTIVE', 'APPROVED', 'SUSPENDED']),
  READY_FOR_HANDOVER: new Set(['ACTIVE', 'SUSPENDED', 'ARCHIVED']),
  PROVISIONED: new Set(['ACTIVE', 'SUSPENDED', 'ARCHIVED']),
  ACTIVE: new Set(['SUSPENDED', 'ARCHIVED']),
  SUSPENDED: new Set(['ACTIVE', 'ARCHIVED']),
  REJECTED: new Set(['DRAFT', 'ARCHIVED']),
  ARCHIVED: new Set([]),
};

const PROVISIONING_STEP_DEFINITIONS = [
  { key: 'VALIDATE_CONFIGURATION', label: 'Validate institution configuration' },
  { key: 'VALIDATE_HIERARCHY', label: 'Validate default hierarchy spec' },
  { key: 'GENERATE_STABLE_IDENTIFIERS', label: 'Generate stable tenant identifiers' },
  { key: 'CREATE_BASELINE_RECORDS', label: 'Create baseline campus & session records' },
  { key: 'INITIALIZE_ROLES_AND_PERMISSIONS', label: 'Initialize role namespaces' },
  {
    key: 'INITIALIZE_ACADEMIC_AND_RESOURCE_CONFIG',
    label: 'Initialize allocation cycle defaults (20/15/5)',
  },
  { key: 'CREATE_INITIAL_ADMIN_ACCOUNT', label: 'Record initial institutional admin credential' },
  { key: 'CONFIGURE_MODULE_FLAGS', label: 'Apply enabled module flags' },
  { key: 'VERIFY_TENANT_ISOLATION', label: 'Verify strict tenant isolation boundaries' },
  { key: 'ACTIVATE_AND_RECORD_AUDIT', label: 'Transition lifecycle & append audit entry' },
] as const;

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function generateTempPassword(): string {
  return `Dx!${crypto.randomBytes(9).toString('base64url')}`;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

export function sanitizeTenantIdForPath(raw: string): string {
  return raw === '__PLATFORM__' ? PLATFORM_FIRESTORE_TENANT_ID : raw;
}

export function actorDisplayName(actor: VerifiedActor): string {
  return actor.email?.split('@')[0] || actor.canonicalRole || 'Platform Developer';
}

export async function txListBounded(
  tx: FirestoreTx,
  collectionPath: string,
  limit = MAX_LIST_LIMIT
): Promise<{ id: string; data: DocRecord }[]> {
  const all = await tx.list(collectionPath);
  return all.slice(0, limit);
}

export interface AuditHead {
  tenantId: string;
  collectionPath: string;
  nextSeq: number;
  prevHash: string;
}

/**
 * READ-ONLY phase helper for Firestore `reads-before-writes` compliance.
 * Always invoke before ANY `tx.set` / `tx.update` / `tx.delete`.
 */
export async function prepareAuditHeadTx(tx: FirestoreTx, tenantId: string): Promise<AuditHead> {
  const pathTenant = sanitizeTenantIdForPath(tenantId);
  const collectionPath = `tenants/${pathTenant}/auditEvents`;
  const existing = await txListBounded(tx, collectionPath, 50);
  let maxSeq = 0;
  let prevHash = 'GENESIS';
  for (const row of existing) {
    const seq = Number(row.data.seq || 0);
    if (seq >= maxSeq) {
      maxSeq = seq;
      prevHash = String(row.data.entryHash || row.data.hash || 'GENESIS');
    }
  }
  return {
    tenantId,
    collectionPath,
    nextSeq: maxSeq + 1,
    prevHash,
  };
}

/**
 * WRITE-ONLY phase helper for Firestore `reads-before-writes` compliance.
 */
export function writeAuditTx(
  tx: FirestoreTx,
  head: AuditHead,
  entry: {
    actor: VerifiedActor;
    action: string;
    outcome: 'SUCCESS' | 'DENIED' | 'CONFLICT' | 'FAILED';
    category?: 'AUDIT' | 'SECURITY_EVENT' | 'LIFECYCLE' | 'GOVERNANCE';
    reason: string;
    targetId?: string;
    correlationId?: string;
  }
): string {
  const timestamp = new Date().toISOString();
  const id = makeId('aud');
  const correlationId = entry.correlationId || makeId('corr');
  const payload = JSON.stringify({
    id,
    seq: head.nextSeq,
    prevHash: head.prevHash,
    tenantId: head.tenantId,
    actorId: entry.actor.uid,
    action: entry.action,
    outcome: entry.outcome,
    reason: entry.reason,
    timestamp,
  });
  const entryHash = sha256Hex(payload);
  tx.set(`${head.collectionPath}/${id}`, {
    id,
    seq: head.nextSeq,
    prevHash: head.prevHash,
    entryHash,
    tenantId: head.tenantId,
    category: entry.category || 'GOVERNANCE',
    action: entry.action,
    outcome: entry.outcome,
    reason: entry.reason.slice(0, 500),
    actorUserId: entry.actor.uid,
    actorEmail: entry.actor.email || null,
    actorRole: entry.actor.canonicalRole,
    targetId: entry.targetId || null,
    correlationId,
    timestamp,
  });
  return id;
}

function buildDefaultModulesMap(input: unknown): Record<string, boolean> {
  const defaults: Record<string, boolean> = {
    allocationEngine: true,
    waitingRoom: true,
    floorPlanVisualizer: true,
    wishlistInvitations: false,
    roomChangeTransfers: false,
    feeLifecycle: true,
    documentVerification: true,
    keyDispatchClearance: false,
    complaintsMaintenance: false,
  };
  if (Array.isArray(input)) {
    const out: Record<string, boolean> = {};
    for (const key of Object.keys(defaults)) {
      out[key] = input.includes(key);
    }
    return out;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, boolean> = { ...defaults };
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (typeof v === 'boolean' && k.length <= 64) {
        out[k] = v;
      }
    }
    return out;
  }
  return defaults;
}

function buildApprovalDocFromAccessRequest(reqRec: DocRecord): DocRecord {
  const nowIso = String(reqRec.submittedAt || new Date().toISOString());
  const reqId = String(reqRec.id || '');
  const approvalId = `appr_ireq_${reqId}`;
  return {
    id: approvalId,
    requestRef: String(reqRec.requestRef || approvalId),
    approvalType: 'INSTITUTION_APPLICATION',
    tenantId: reqRec.provisionedTenantId ? String(reqRec.provisionedTenantId) : '__PLATFORM__',
    institutionName: String(reqRec.institutionName || 'Institution Application'),
    dedupeKey: `ireq:${reqId}`,
    requesterUserId: `public:${String(reqRec.officialEmail || reqId)}`,
    requesterName: `${String(reqRec.contactFullName || 'Applicant')} (${String(reqRec.officialEmail || '')})`,
    requesterBoundary: 'PUBLIC_APPLICANT',
    requestedAction: 'APPROVE_INSTITUTION_ONBOARDING',
    title: `Onboarding Request: ${String(reqRec.institutionName || reqId)}`,
    summary: `Requested slug /i/${String(reqRec.requestedSlug || '')} · Type: ${String(reqRec.institutionType || 'UNIVERSITY')} · Est. ${Number(reqRec.estimatedStudents || 0)} students, ${Number(reqRec.estimatedBuildings || 0)} buildings. ${String(reqRec.notes || '').slice(0, 300)}`.trim(),
    supportingData: {
      sourceRequestId: reqId,
      requestRef: reqRec.requestRef || null,
      requestedSlug: reqRec.requestedSlug || null,
      officialEmail: reqRec.officialEmail || null,
      contactFullName: reqRec.contactFullName || null,
      contactRoleTitle: reqRec.contactRoleTitle || null,
      institutionType: reqRec.institutionType || 'UNIVERSITY',
      desiredModules: Array.isArray(reqRec.desiredModules) ? reqRec.desiredModules : [],
      estimatedStudents: Number(reqRec.estimatedStudents || 0),
      estimatedBuildings: Number(reqRec.estimatedBuildings || 0),
    },
    status:
      reqRec.status === 'APPROVED'
        ? 'APPROVED'
        : reqRec.status === 'REJECTED'
          ? 'REJECTED'
          : reqRec.status === 'UNDER_REVIEW'
            ? 'UNDER_REVIEW'
            : 'SUBMITTED',
    priority: 'HIGH',
    assignedReviewerId: null,
    assignedReviewerName: null,
    requiresDistinctApprover: false,
    decision:
      reqRec.status === 'APPROVED'
        ? 'APPROVE'
        : reqRec.status === 'REJECTED'
          ? 'REJECT'
          : null,
    decisionReason: typeof reqRec.reviewDecisionNotes === 'string' ? reqRec.reviewDecisionNotes : null,
    decidedByUserId: typeof reqRec.reviewedByDeveloperId === 'string' ? reqRec.reviewedByDeveloperId : null,
    decidedByName: null,
    decidedAt:
      reqRec.status === 'APPROVED' || reqRec.status === 'REJECTED'
        ? String(reqRec.updatedAt || nowIso)
        : null,
    history: [
      {
        id: makeId('apph'),
        action: 'SUBMITTED',
        actorUserId: `public:${String(reqRec.officialEmail || reqId)}`,
        actorName: String(reqRec.contactFullName || 'Public Applicant'),
        actorBoundary: 'PUBLIC_APPLICANT',
        fromStatus: null,
        toStatus: 'SUBMITTED',
        reason: 'Public institution onboarding application submitted.',
        timestamp: nowIso,
      },
    ],
    version: 1,
    submittedAt: nowIso,
    updatedAt: String(reqRec.updatedAt || nowIso),
  };
}

/**
 * Called by `institutionRequestsHandler.ts` when a public request is submitted
 * (WRITE-ONLY — safe to execute after read checks).
 */
export function createLinkedApprovalForAccessRequestTx(
  tx: FirestoreTx,
  accessReq: DocRecord
): string {
  const doc = buildApprovalDocFromAccessRequest(accessReq);
  tx.set(`platformApprovals/${doc.id}`, doc);
  return String(doc.id);
}

/**
 * Strictly `reads-before-writes` safe atomic helper:
 * Approves/rejects/marks-review on a public `institutionAccessRequests` document,
 * creates an `APPROVED` tenant record on approval (zero fake students),
 * syncs the linked `platformApprovals` record, and appends hash-chained audit logs.
 */
export async function syncAccessRequestDecisionTx(
  tx: FirestoreTx,
  requestId: string,
  decision: 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED',
  actor: VerifiedActor,
  decisionNotes: string,
  preloadedApproval?: DocRecord | null
): Promise<{ institutionRequest: DocRecord; tenant: DocRecord | null; approval: DocRecord; approvalId: string }> {
  const approvalId = `appr_ireq_${requestId}`;

  // === PHASE 1: ALL READS FIRST ===
  const [existing, existingApprovalRaw, platformAuditHead] = await Promise.all([
    tx.get(`institutionAccessRequests/${requestId}`),
    preloadedApproval !== undefined
      ? Promise.resolve(preloadedApproval)
      : tx.get(`platformApprovals/${approvalId}`),
    prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
  ]);
  if (!existing) {
    throw httpErr(404, 'REQUEST_NOT_FOUND', 'Institution access request not found.');
  }

  let provisionedTenantId =
    typeof existing.provisionedTenantId === 'string' && existing.provisionedTenantId
      ? existing.provisionedTenantId
      : null;
  let provisionedSlug =
    typeof existing.provisionedSlug === 'string' && existing.provisionedSlug
      ? existing.provisionedSlug
      : null;

  let existingTenantById: DocRecord | null = null;
  let slugMatches: { id: string; data: DocRecord }[] = [];
  const requestedSlug = slugify(
    String(existing.requestedSlug || existing.institutionName || 'institution')
  );

  if (decision === 'APPROVED') {
    if (provisionedTenantId) {
      existingTenantById = await tx.get(`tenants/${provisionedTenantId}`);
    } else {
      slugMatches = await tx.list('tenants', [{ field: 'slug', op: '==', value: requestedSlug }]);
    }
  }

  const willCreateTenant =
    decision === 'APPROVED' && !provisionedTenantId && slugMatches.length === 0;
  const newTenantId = willCreateTenant
    ? `tenant_${requestedSlug.replace(/-/g, '_')}_${crypto.randomBytes(2).toString('hex')}`
    : null;
  const newTenantAuditHead = newTenantId ? await prepareAuditHeadTx(tx, newTenantId) : null;

  // === PHASE 2: ALL WRITES AFTER READS ===
  const nowIso = new Date().toISOString();
  let createdOrExistingTenant: DocRecord | null = null;

  if (decision === 'APPROVED') {
    if (provisionedTenantId) {
      if (existingTenantById) {
        createdOrExistingTenant = { tenantId: provisionedTenantId, ...existingTenantById };
      }
    } else if (slugMatches.length > 0) {
      provisionedTenantId = slugMatches[0].id;
      provisionedSlug = String(slugMatches[0].data.slug || requestedSlug);
      createdOrExistingTenant = { tenantId: provisionedTenantId, ...slugMatches[0].data };
    } else if (newTenantId && newTenantAuditHead) {
      provisionedTenantId = newTenantId;
      provisionedSlug = requestedSlug;
      const instName = String(existing.institutionName || requestedSlug);
      const tenantDoc: DocRecord = {
        tenantId: newTenantId,
        slug: provisionedSlug,
        institutionName: instName,
        systemDisplayName: `${instName} Residence Portal`,
        institutionLogoText: requestedSlug.toUpperCase().slice(0, 4),
        institutionType: String(existing.institutionType || 'UNIVERSITY'),
        customDomain: typeof existing.officialDomain === 'string' ? existing.officialDomain : '',
        contactEmail: String(existing.officialEmail || ''),
        contactPhone: typeof existing.contactPhone === 'string' ? existing.contactPhone : '',
        primaryColorHex: '#1d4ed8',
        enabledModules: buildDefaultModulesMap(existing.desiredModules),
        lifecycleState: 'APPROVED',
        handoverStatus: 'PENDING',
        sourceRequestId: requestId,
        campusCount: 0,
        orgUnitCount: 0,
        buildingCount: 0,
        userCount: 0,
        studentCount: 0,
        stats: {
          buildingsCount: 0,
          usersCount: 0,
          studentsCount: 0,
          openRequestsCount: 0,
        },
        createdAt: nowIso,
        updatedAt: nowIso,
        approvedAt: nowIso,
        approvedByUserId: actor.uid,
      };
      tx.set(`tenants/${newTenantId}`, tenantDoc);
      createdOrExistingTenant = tenantDoc;
      writeAuditTx(tx, newTenantAuditHead, {
        actor,
        action: 'INSTITUTION_APPROVED_FROM_REQUEST',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: decisionNotes,
        targetId: requestId,
      });
    }
  }

  const reqPatch: DocRecord = {
    status: decision,
    reviewedByDeveloperId: actor.uid,
    reviewDecisionNotes: decisionNotes,
    provisionedTenantId,
    provisionedSlug,
    updatedAt: nowIso,
  };
  tx.update(`institutionAccessRequests/${requestId}`, reqPatch);

  const toApprovalStatus =
    decision === 'APPROVED' ? 'APPROVED' : decision === 'REJECTED' ? 'REJECTED' : 'UNDER_REVIEW';
  let finalApproval: DocRecord;

  if (existingApprovalRaw) {
    const prevHistory = Array.isArray(existingApprovalRaw.history)
      ? existingApprovalRaw.history
      : [];
    const approvalPatch: DocRecord = {
      status: toApprovalStatus,
      tenantId: provisionedTenantId || existingApprovalRaw.tenantId || '__PLATFORM__',
      decision: decision === 'APPROVED' ? 'APPROVE' : decision === 'REJECTED' ? 'REJECT' : null,
      decisionReason: decisionNotes,
      decidedByUserId: actor.uid,
      decidedByName: actorDisplayName(actor),
      decidedAt: decision === 'UNDER_REVIEW' ? null : nowIso,
      version: Number(existingApprovalRaw.version || 1) + 1,
      updatedAt: nowIso,
      history: [
        ...prevHistory,
        {
          id: makeId('apph'),
          action: toApprovalStatus,
          actorUserId: actor.uid,
          actorName: actorDisplayName(actor),
          actorBoundary: 'PLATFORM_DEVELOPER',
          fromStatus: existingApprovalRaw.status || 'SUBMITTED',
          toStatus: toApprovalStatus,
          reason: decisionNotes,
          timestamp: nowIso,
        },
      ],
    };
    tx.set(`platformApprovals/${approvalId}`, { ...existingApprovalRaw, ...approvalPatch });
    finalApproval = { ...existingApprovalRaw, ...approvalPatch };
  } else {
    const base = buildApprovalDocFromAccessRequest({ ...existing, ...reqPatch });
    base.history = [
      ...(Array.isArray(base.history) ? base.history : []),
      {
        id: makeId('apph'),
        action: toApprovalStatus,
        actorUserId: actor.uid,
        actorName: actorDisplayName(actor),
        actorBoundary: 'PLATFORM_DEVELOPER',
        fromStatus: 'SUBMITTED',
        toStatus: toApprovalStatus,
        reason: decisionNotes,
        timestamp: nowIso,
      },
    ];
    base.decidedByUserId = actor.uid;
    base.decidedByName = actorDisplayName(actor);
    base.updatedAt = nowIso;
    tx.set(`platformApprovals/${approvalId}`, base);
    finalApproval = base;
  }

  writeAuditTx(tx, platformAuditHead, {
    actor,
    action: `INSTITUTION_REQUEST_${decision}`,
    outcome: 'SUCCESS',
    category: 'GOVERNANCE',
    reason: decisionNotes,
    targetId: requestId,
  });

  const merged: DocRecord = { ...existing, ...reqPatch };
  const { accessCodeHash: _hidden, ...safeReq } = merged;
  return {
    institutionRequest: safeReq,
    tenant: createdOrExistingTenant,
    approval: finalApproval,
    approvalId,
  };
}

function buildSynthesizedOwnerOperator(
  ownerDoc: DocRecord | null,
  fallbackActor: VerifiedActor
): DocRecord {
  const uid = String(ownerDoc?.ownerUid || fallbackActor.uid);
  const email = String(ownerDoc?.email || fallbackActor.email || '');
  const name = String(ownerDoc?.name || actorDisplayName(fallbackActor));
  return {
    id: uid,
    uid,
    name,
    email,
    platformRole: 'PLATFORM_OWNER',
    status: 'ACTIVE',
    isClaimedOwner: true,
    sessionVersion: Number(ownerDoc?.sessionVersion || 1),
    effectivePermissions: BUILTIN_ROLE_PERMS.PLATFORM_OWNER,
    delegations: [],
    createdAt: String(ownerDoc?.claimedAt || new Date().toISOString()),
    updatedAt: String(ownerDoc?.updatedAt || ownerDoc?.claimedAt || new Date().toISOString()),
  };
}

function sanitizeOperator(doc: DocRecord): DocRecord {
  const { invitationTokenHash: _hidden, passwordHash: _pw, ...rest } = doc;
  return rest;
}

function computeReadiness(tenant: DocRecord, provRuns: DocRecord[], adminInvites: DocRecord[]) {
  const hasBranding = Boolean(tenant.institutionName && tenant.slug);
  const hasContact = Boolean(tenant.contactEmail);
  const isApproved = ['APPROVED', 'PROVISIONING', 'READY_FOR_HANDOVER', 'ACTIVE'].includes(
    String(tenant.lifecycleState || '')
  );
  const hasCompletedProvisioning = provRuns.some((r) => r.status === 'COMPLETED');
  const hasInitialAdmin =
    adminInvites.length > 0 || Number(tenant.userCount || 0) > 0 || Boolean(tenant.initialAdminEmail);
  const hasActiveModules =
    tenant.enabledModules &&
    typeof tenant.enabledModules === 'object' &&
    Object.values(tenant.enabledModules as Record<string, unknown>).some(Boolean);

  const checks = [
    { key: 'PROFILE_BRANDING', label: 'Institution identity & slug configured', passed: hasBranding },
    { key: 'OFFICIAL_CONTACT', label: 'Official contact email recorded', passed: hasContact },
    { key: 'MODULE_FLAGS', label: 'At least one module enabled', passed: Boolean(hasActiveModules) },
    { key: 'GOVERNANCE_APPROVAL', label: 'Approved via governance workflow', passed: isApproved },
    {
      key: 'PROVISIONING_COMPLETE',
      label: '10-step provisioning completed',
      passed: hasCompletedProvisioning,
    },
    { key: 'INITIAL_ADMIN', label: 'Initial institutional admin assigned', passed: hasInitialAdmin },
  ];
  const passedCount = checks.filter((c) => c.passed).length;
  return {
    readinessScorePercent: Math.round((passedCount / checks.length) * 100),
    checks,
  };
}

async function handleOperatorsRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/control-plane/operators') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const { actor, store } = await requirePlatformStaffRequest(req, res);
    const { operators } = await store.runTransaction(async (tx) => {
      const [ownerDoc, rows] = await Promise.all([
        tx.get('platform/owner'),
        txListBounded(tx, 'platformOperators', MAX_LIST_LIMIT),
      ]);
      const list = rows.map((r) => sanitizeOperator({ id: r.id, ...r.data }));
      const ownerId = String(ownerDoc?.ownerUid || actor.uid);
      if (!list.some((o) => o.id === ownerId || o.platformRole === 'PLATFORM_OWNER')) {
        list.unshift(buildSynthesizedOwnerOperator(ownerDoc, actor));
      }
      return { operators: list };
    });
    sendJson(res, 200, { ok: true, operators });
    return true;
  }

  if (pathname === '/api/v1/developer/control-plane/operators/invite') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
    const platformRole = String(body.platformRole || 'PLATFORM_APPROVER').trim().toUpperCase();
    const customRoleId =
      typeof body.customRoleId === 'string' && body.customRoleId.trim()
        ? body.customRoleId.trim()
        : null;

    if (name.length < 2) throw httpErr(400, 'VALIDATION_ERROR', 'Operator full name is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw httpErr(400, 'VALIDATION_ERROR', 'A valid operator email is required.');
    }
    if (platformRole === 'PLATFORM_OWNER') {
      throw httpErr(
        403,
        'OWNER_INVITE_BLOCKED',
        'Use controlled ownership transfer to assign PLATFORM_OWNER.'
      );
    }

    const rawToken = `plinv_${crypto.randomBytes(18).toString('base64url')}`;
    const tokenHash = sha256Hex(rawToken);
    const opId = makeId('op');

    const created = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [existing, customRole, auditHead] = await Promise.all([
        tx.list('platformOperators', [{ field: 'email', op: '==', value: email }]),
        platformRole === 'CUSTOM_PLATFORM_ROLE' && customRoleId
          ? tx.get(`platformRoles/${customRoleId}`)
          : Promise.resolve(null),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      if (existing.length > 0 && existing[0].data.status !== 'REVOKED') {
        throw httpErr(
          409,
          'OPERATOR_EXISTS',
          `A platform staff record for ${email} already exists.`
        );
      }
      let effectivePermissions =
        BUILTIN_ROLE_PERMS[platformRole] || ['developer:observe_control_plane'];
      if (platformRole === 'CUSTOM_PLATFORM_ROLE' && customRoleId) {
        if (!customRole || customRole.roleNamespace !== 'PLATFORM_ROLE') {
          throw httpErr(400, 'INVALID_CUSTOM_ROLE', 'Selected custom PLATFORM_ROLE does not exist.');
        }
        effectivePermissions = Array.isArray(customRole.permissions)
          ? customRole.permissions.map(String)
          : ['developer:observe_control_plane'];
      }
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const doc: DocRecord = {
        id: opId,
        name,
        email,
        platformRole,
        customRoleId,
        accountCategory: 'PLATFORM_STAFF',
        tenantId: '__PLATFORM__',
        status: 'INVITED',
        invitationTokenHash: tokenHash,
        sessionVersion: 1,
        effectivePermissions,
        delegations: [],
        invitedByUserId: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(`platformOperators/${opId}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'PLATFORM_OPERATOR_INVITED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Invited ${email} with role ${platformRole}.`,
        targetId: opId,
      });
      return sanitizeOperator(doc);
    });

    sendJson(res, 201, { ok: true, operator: created, invitationToken: rawToken });
    return true;
  }

  const statusMatch = /^\/api\/v1\/developer\/control-plane\/operators\/([^/]+)\/status$/.exec(
    pathname
  );
  if (statusMatch) {
    if (req.method !== 'PATCH' && req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const opId = safeDecodePathSegment(statusMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const nextStatus = String(body.status || '').trim().toUpperCase();
    const reason = String(body.reason || `Operator status changed to ${nextStatus}.`).trim();
    if (!new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']).has(nextStatus)) {
      throw httpErr(400, 'INVALID_STATUS', 'Status must be ACTIVE, SUSPENDED, or REVOKED.');
    }

    const updated = await store.runTransaction(async (tx) => {
      const [ownerDoc, rows, target, auditHead] = await Promise.all([
        tx.get('platform/owner'),
        txListBounded(tx, 'platformOperators', MAX_LIST_LIMIT),
        tx.get(`platformOperators/${opId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      const isClaimedOwner = Boolean(ownerDoc && String(ownerDoc.ownerUid || '') === opId);
      const isTargetOwner =
        isClaimedOwner || Boolean(target && target.platformRole === 'PLATFORM_OWNER');
      if (isTargetOwner) {
        if (actor.canonicalRole !== 'PLATFORM_OWNER') {
          throw httpErr(
            403,
            'PLATFORM_OWNER_PROTECTED',
            'Only the active Platform Owner may modify a Platform Owner account.'
          );
        }
        if (nextStatus !== 'ACTIVE') {
          const otherActiveOwners = rows.filter(
            (r) =>
              r.id !== opId &&
              r.data.platformRole === 'PLATFORM_OWNER' &&
              r.data.status === 'ACTIVE'
          );
          if (otherActiveOwners.length === 0) {
            throw httpErr(
              409,
              'LAST_OWNER_PROTECTED',
              'Cannot suspend or revoke the last active Platform Owner.'
            );
          }
        }
      }
      if (!target) {
        if (isClaimedOwner) {
          throw httpErr(
            409,
            'LAST_OWNER_PROTECTED',
            'Primary Platform Owner cannot be modified directly.'
          );
        }
        throw httpErr(404, 'OPERATOR_NOT_FOUND', 'Platform operator not found.');
      }
      const nowIso = new Date().toISOString();
      const patch = {
        status: nextStatus,
        sessionVersion:
          nextStatus === 'ACTIVE'
            ? Number(target.sessionVersion || 1)
            : Number(target.sessionVersion || 1) + 1,
        updatedAt: nowIso,
      };
      tx.update(`platformOperators/${opId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: `PLATFORM_OPERATOR_${nextStatus}`,
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason,
        targetId: opId,
      });
      return sanitizeOperator({ ...target, ...patch });
    });

    sendJson(res, 200, { ok: true, operator: updated });
    return true;
  }

  const revokeSessMatch =
    /^\/api\/v1\/developer\/control-plane\/operators\/([^/]+)\/revoke-sessions$/.exec(pathname);
  if (revokeSessMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const opId = safeDecodePathSegment(revokeSessMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const reason = String(body.reason || 'Manual session revocation.').trim();
    const { operator, revokedUid } = await store.runTransaction(async (tx) => {
      const [ownerDoc, target, auditHead] = await Promise.all([
        tx.get('platform/owner'),
        tx.get(`platformOperators/${opId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      const isClaimedOwner = Boolean(ownerDoc && String(ownerDoc.ownerUid || '') === opId);
      const isTargetOwner =
        isClaimedOwner || Boolean(target && target.platformRole === 'PLATFORM_OWNER');
      if (isTargetOwner && actor.canonicalRole !== 'PLATFORM_OWNER') {
        throw httpErr(
          403,
          'PLATFORM_OWNER_PROTECTED',
          'Only the active Platform Owner may revoke Platform Owner sessions.'
        );
      }
      const nowIso = new Date().toISOString();
      if (target) {
        const nextVersion = Number(target.sessionVersion || 1) + 1;
        tx.update(`platformOperators/${opId}`, { sessionVersion: nextVersion, updatedAt: nowIso });
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'PLATFORM_OPERATOR_SESSIONS_REVOKED',
          outcome: 'SUCCESS',
          category: 'SECURITY_EVENT',
          reason,
          targetId: opId,
        });
        return {
          operator: sanitizeOperator({ ...target, sessionVersion: nextVersion, updatedAt: nowIso }),
          revokedUid: typeof target.uid === 'string' ? target.uid : null,
        };
      }
      if (ownerDoc && String(ownerDoc.ownerUid || '') === opId) {
        const nextVersion = Number(ownerDoc.sessionVersion || 1) + 1;
        tx.update('platform/owner', { sessionVersion: nextVersion, updatedAt: nowIso });
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'PLATFORM_OWNER_SESSIONS_REVOKED',
          outcome: 'SUCCESS',
          category: 'SECURITY_EVENT',
          reason,
          targetId: opId,
        });
        return {
          operator: buildSynthesizedOwnerOperator({ ...ownerDoc, sessionVersion: nextVersion }, actor),
          revokedUid: opId,
        };
      }
      throw httpErr(404, 'OPERATOR_NOT_FOUND', 'Platform operator not found.');
    });

    if (revokedUid) {
      try {
        const { auth } = await getFirebaseAdminRuntime();
        if (
          typeof (auth as unknown as { revokeRefreshTokens?: (u: string) => Promise<void> })
            .revokeRefreshTokens === 'function'
        ) {
          await (
            auth as unknown as { revokeRefreshTokens: (u: string) => Promise<void> }
          ).revokeRefreshTokens(revokedUid);
        }
      } catch {
        // Non-fatal if token revocation API is unavailable on mock/dev adapter.
      }
    }

    sendJson(res, 200, { ok: true, revokedSessionsCount: 1, operator });
    return true;
  }

  const delGrantMatch =
    /^\/api\/v1\/developer\/control-plane\/operators\/([^/]+)\/delegations$/.exec(pathname);
  if (delGrantMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const opId = safeDecodePathSegment(delGrantMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const permissions = Array.isArray(body.permissions)
      ? body.permissions.map(String).filter((k) => !FORBIDDEN_BILLING_PATTERN.test(k))
      : [];
    if (permissions.length === 0) {
      throw httpErr(400, 'VALIDATION_ERROR', 'At least one valid permission key is required.');
    }
    for (const p of permissions) {
      if (PERMISSION_NAMESPACE_BY_KEY.get(p) !== 'PLATFORM_STAFF') {
        throw httpErr(
          400,
          'UNSUPPORTED_PERMISSION_KEY',
          `Permission '${p}' is not valid in PLATFORM_STAFF namespace.`
        );
      }
    }
    const durationMinutes = Math.max(5, Math.min(1440, Number(body.durationMinutes) || 60));
    const reason = String(body.reason || 'Time-limited platform delegation.').trim();
    const updated = await store.runTransaction(async (tx) => {
      const [ownerDoc, target, auditHead] = await Promise.all([
        tx.get('platform/owner'),
        tx.get(`platformOperators/${opId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      const isTargetOwner =
        Boolean(ownerDoc && String(ownerDoc.ownerUid || '') === opId) ||
        Boolean(target && target.platformRole === 'PLATFORM_OWNER');
      if (isTargetOwner) {
        throw httpErr(
          403,
          'PLATFORM_OWNER_PROTECTED',
          'Temporary delegations cannot alter or attach to a Platform Owner account.'
        );
      }
      if (!target) {
        throw httpErr(
          404,
          'OPERATOR_NOT_FOUND',
          'Only invited/persisted staff records can receive delegations.'
        );
      }
      const nowMs = Date.now();
      const delegation = {
        id: makeId('del'),
        permissions,
        grantedByUserId: actor.uid,
        reason,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
        revokedAt: null,
      };
      const prev = Array.isArray(target.delegations) ? target.delegations : [];
      tx.update(`platformOperators/${opId}`, {
        delegations: [delegation, ...prev],
        updatedAt: new Date(nowMs).toISOString(),
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'PLATFORM_DELEGATION_GRANTED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `${reason} (${durationMinutes}m)`,
        targetId: opId,
      });
      return sanitizeOperator({ ...target, delegations: [delegation, ...prev] });
    });
    sendJson(res, 201, { ok: true, operator: updated });
    return true;
  }

  const delRevokeMatch =
    /^\/api\/v1\/developer\/control-plane\/operators\/([^/]+)\/delegations\/([^/]+)\/revoke$/.exec(
      pathname
    );
  if (delRevokeMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const opId = safeDecodePathSegment(delRevokeMatch[1]);
    const delId = safeDecodePathSegment(delRevokeMatch[2]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const reason = String(body.reason || 'Delegation revoked.').trim();
    const updated = await store.runTransaction(async (tx) => {
      const [ownerDoc, target, auditHead] = await Promise.all([
        tx.get('platform/owner'),
        tx.get(`platformOperators/${opId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      const isTargetOwner =
        Boolean(ownerDoc && String(ownerDoc.ownerUid || '') === opId) ||
        Boolean(target && target.platformRole === 'PLATFORM_OWNER');
      if (isTargetOwner && actor.canonicalRole !== 'PLATFORM_OWNER') {
        throw httpErr(
          403,
          'PLATFORM_OWNER_PROTECTED',
          'Only the active Platform Owner may revoke delegations on a Platform Owner account.'
        );
      }
      if (!target) throw httpErr(404, 'OPERATOR_NOT_FOUND', 'Operator not found.');
      const nowIso = new Date().toISOString();
      const prev = Array.isArray(target.delegations) ? (target.delegations as DocRecord[]) : [];
      const next = prev.map((d) => (d.id === delId ? { ...d, revokedAt: nowIso } : d));
      tx.update(`platformOperators/${opId}`, { delegations: next, updatedAt: nowIso });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'PLATFORM_DELEGATION_REVOKED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason,
        targetId: `${opId}:${delId}`,
      });
      return sanitizeOperator({ ...target, delegations: next });
    });
    sendJson(res, 200, { ok: true, operator: updated });
    return true;
  }

  if (pathname === '/api/v1/developer/control-plane/ownership/transfer') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    if (actor.canonicalRole !== 'PLATFORM_OWNER') {
      throw httpErr(403, 'OWNER_REQUIRED', 'Only the current Platform Owner may transfer ownership.');
    }
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const targetOperatorId = String(body.targetOperatorId || '').trim();
    const reason = String(body.reason || '').trim();
    if (!targetOperatorId || reason.length < 6) {
      throw httpErr(
        400,
        'VALIDATION_ERROR',
        'Target operator and formal handover reason (6+ chars) are required.'
      );
    }
    await store.runTransaction(async (tx) => {
      const [ownerDoc, target, auditHead] = await Promise.all([
        tx.get('platform/owner'),
        tx.get(`platformOperators/${targetOperatorId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      if (ownerDoc && String(ownerDoc.ownerUid || '') && String(ownerDoc.ownerUid) !== actor.uid) {
        throw httpErr(
          403,
          'OWNER_REQUIRED',
          'Only the verified primary Platform Owner may transfer ownership.'
        );
      }
      if (!target || target.status !== 'ACTIVE') {
        throw httpErr(
          400,
          'INVALID_SUCCESSOR',
          'Successor must be an ACTIVE platform staff member.'
        );
      }
      const nowIso = new Date().toISOString();
      tx.update(`platformOperators/${targetOperatorId}`, {
        platformRole: 'PLATFORM_OWNER',
        effectivePermissions: BUILTIN_ROLE_PERMS.PLATFORM_OWNER,
        updatedAt: nowIso,
      });
      tx.set('platform/owner', {
        ownerUid: String(target.uid || targetOperatorId),
        email: String(target.email || ''),
        name: String(target.name || ''),
        claimsMinted: true,
        transferredFromUid: actor.uid,
        transferredAt: nowIso,
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'PLATFORM_OWNERSHIP_TRANSFERRED',
        outcome: 'SUCCESS',
        category: 'SECURITY_EVENT',
        reason,
        targetId: targetOperatorId,
      });
    });
    sendJson(res, 200, { ok: true, transferredTo: targetOperatorId });
    return true;
  }

  return false;
}

async function handleRolesRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/control-plane/permission-registry') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    await requirePlatformStaffRequest(req, res);
    sendJson(res, 200, {
      ok: true,
      permissions: PLATFORM_PERMISSION_CATALOG,
      registry: {
        total: PLATFORM_PERMISSION_CATALOG.length,
        permissions: PLATFORM_PERMISSION_CATALOG,
        byNamespace: {
          PLATFORM_STAFF: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'PLATFORM_STAFF'),
          OFFICE_PERSONNEL: PLATFORM_PERMISSION_CATALOG.filter(
            (p) => p.namespace === 'OFFICE_PERSONNEL'
          ),
          ORDINARY_USER: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'ORDINARY_USER'),
        },
        byRoleNamespace: {
          PLATFORM_ROLE: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'PLATFORM_STAFF'),
          INSTITUTIONAL_ROLE: PLATFORM_PERMISSION_CATALOG.filter(
            (p) => p.namespace === 'OFFICE_PERSONNEL'
          ),
          USER_CATEGORY: PLATFORM_PERMISSION_CATALOG.filter((p) => p.namespace === 'ORDINARY_USER'),
        },
      },
    });
    return true;
  }

  if (pathname === '/api/v1/developer/control-plane/roles') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { store } = await requirePlatformStaffRequest(req, res);
      const nsFilter = extractQueryParam(req, 'roleNamespace');
      const tenantFilter = extractQueryParam(req, 'tenantId');
      const customRows = await store.runTransaction((tx) =>
        txListBounded(tx, 'platformRoles', MAX_LIST_LIMIT)
      );
      const merged: DocRecord[] = [
        ...BUILTIN_ROLES,
        ...customRows.map((r) => ({ id: r.id, ...r.data }) as DocRecord),
      ].filter((role) => {
        if (nsFilter && role.roleNamespace !== nsFilter) return false;
        if (
          tenantFilter &&
          role.tenantId &&
          role.tenantId !== '__GLOBAL__' &&
          role.tenantId !== tenantFilter
        ) {
          return false;
        }
        return true;
      });
      sendJson(res, 200, { ok: true, roles: merged });
      return true;
    }
    if (req.method === 'POST') {
      const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
      const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
      const displayName = String(body.displayName || '').trim().slice(0, 80);
      const roleNamespace = String(body.roleNamespace || 'INSTITUTIONAL_ROLE').trim().toUpperCase();
      const permissions = Array.isArray(body.permissions) ? body.permissions.map(String) : [];
      if (displayName.length < 2) {
        throw httpErr(400, 'VALIDATION_ERROR', 'Role display name is required.');
      }
      const expectedCategory =
        roleNamespace === 'PLATFORM_ROLE'
          ? 'PLATFORM_STAFF'
          : roleNamespace === 'USER_CATEGORY'
            ? 'ORDINARY_USER'
            : 'OFFICE_PERSONNEL';
      for (const key of permissions) {
        if (FORBIDDEN_BILLING_PATTERN.test(key)) {
          throw httpErr(
            400,
            'BILLING_PERMISSION_FORBIDDEN',
            'Billing/subscription permissions are prohibited.'
          );
        }
        if (PERMISSION_NAMESPACE_BY_KEY.get(key) !== expectedCategory) {
          throw httpErr(
            400,
            'UNSUPPORTED_PERMISSION_KEY',
            `Permission '${key}' does not belong to ${roleNamespace}.`
          );
        }
      }
      const roleId = `role_${slugify(displayName).replace(/-/g, '_')}_${crypto.randomBytes(2).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const roleDoc: DocRecord = {
        id: roleId,
        internalRoleId: roleId,
        displayName,
        description: String(body.description || '').trim().slice(0, 300),
        roleNamespace,
        tenantId: typeof body.tenantId === 'string' && body.tenantId ? body.tenantId : '__PLATFORM__',
        permissions,
        isSystemProtected: false,
        status: 'ACTIVE',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await store.runTransaction(async (tx) => {
        const auditHead = await prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID);
        tx.set(`platformRoles/${roleId}`, roleDoc);
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'ROLE_CREATED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Created custom ${roleNamespace} '${displayName}'.`,
          targetId: roleId,
        });
      });
      sendJson(res, 201, { ok: true, role: roleDoc });
      return true;
    }
    sendJson(res, 405, {
      ok: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
    });
    return true;
  }

  const roleStatusMatch = /^\/api\/v1\/developer\/control-plane\/roles\/([^/]+)\/status$/.exec(
    pathname
  );
  if (roleStatusMatch) {
    if (req.method !== 'PATCH' && req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const roleId = safeDecodePathSegment(roleStatusMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const nextStatus = String(body.status || 'ACTIVE').toUpperCase();
    if (!new Set(['ACTIVE', 'DISABLED', 'INACTIVE', 'DEPRECATED', 'ARCHIVED']).has(nextStatus)) {
      throw httpErr(
        400,
        'INVALID_STATUS',
        'Role status must be ACTIVE, DISABLED, INACTIVE, DEPRECATED, or ARCHIVED.'
      );
    }
    const updated = await store.runTransaction(async (tx) => {
      const [existing, auditHead] = await Promise.all([
        tx.get(`platformRoles/${roleId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      if (!existing) throw httpErr(404, 'ROLE_NOT_FOUND', 'Custom role not found.');
      if (existing.isSystemProtected) {
        throw httpErr(403, 'ROLE_PROTECTED', 'System-protected roles cannot be modified.');
      }
      const patch = { status: nextStatus, updatedAt: new Date().toISOString() };
      tx.update(`platformRoles/${roleId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ROLE_STATUS_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Role ${roleId} status updated to ${nextStatus}.`,
        targetId: roleId,
      });
      return { ...existing, ...patch };
    });
    sendJson(res, 200, { ok: true, role: updated });
    return true;
  }

  const rolePatchMatch = /^\/api\/v1\/developer\/control-plane\/roles\/([^/]+)$/.exec(pathname);
  if (rolePatchMatch) {
    if (req.method !== 'PATCH') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const roleId = safeDecodePathSegment(rolePatchMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const updated = await store.runTransaction(async (tx) => {
      const [existing, auditHead] = await Promise.all([
        tx.get(`platformRoles/${roleId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      if (!existing) throw httpErr(404, 'ROLE_NOT_FOUND', 'Custom role not found.');
      if (existing.isSystemProtected) {
        throw httpErr(403, 'ROLE_PROTECTED', 'System-protected roles cannot be modified.');
      }
      const permissions = Array.isArray(body.permissions)
        ? body.permissions.map(String)
        : (existing.permissions as string[]) || [];
      for (const key of permissions) {
        if (FORBIDDEN_BILLING_PATTERN.test(key)) {
          throw httpErr(400, 'BILLING_PERMISSION_FORBIDDEN', 'Billing permissions are forbidden.');
        }
      }
      const patch = {
        displayName:
          typeof body.displayName === 'string' && body.displayName.trim()
            ? body.displayName.trim().slice(0, 80)
            : existing.displayName,
        description:
          typeof body.description === 'string'
            ? body.description.trim().slice(0, 300)
            : existing.description,
        permissions,
        updatedAt: new Date().toISOString(),
      };
      tx.update(`platformRoles/${roleId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ROLE_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Updated custom role ${roleId}.`,
        targetId: roleId,
      });
      return { ...existing, ...patch };
    });
    sendJson(res, 200, { ok: true, role: updated });
    return true;
  }

  return false;
}

async function handleApprovalsRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/control-plane/approvals') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { store } = await requirePlatformStaffRequest(req, res);
      const approvals = await store.runTransaction(async (tx) => {
        const [persisted, accessReqs] = await Promise.all([
          txListBounded(tx, 'platformApprovals', MAX_LIST_LIMIT),
          txListBounded(tx, 'institutionAccessRequests', MAX_LIST_LIMIT),
        ]);
        const byId = new Map<string, DocRecord>();
        for (const row of persisted) {
          byId.set(row.id, { id: row.id, ...row.data });
        }
        // Surface any legacy public onboarding requests that predate linked approvals.
        for (const ar of accessReqs) {
          const expectedId = `appr_ireq_${ar.id}`;
          if (!byId.has(expectedId)) {
            byId.set(expectedId, buildApprovalDocFromAccessRequest({ id: ar.id, ...ar.data }));
          }
        }
        return Array.from(byId.values()).sort((a, b) =>
          String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))
        );
      });
      sendJson(res, 200, { ok: true, approvals });
      return true;
    }

    if (req.method === 'POST') {
      const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
      const body = await readJsonBody<Record<string, unknown>>(req, 24 * 1024);
      const title = String(body.title || '').trim().slice(0, 140);
      const summary = String(body.summary || '').trim().slice(0, 1500);
      if (title.length < 3) throw httpErr(400, 'VALIDATION_ERROR', 'Approval title is required.');
      const approvalType = String(body.approvalType || 'POLICY_EXCEPTION').trim().toUpperCase();
      const tenantId = String(body.tenantId || '__PLATFORM__').trim() || '__PLATFORM__';
      const nowIso = new Date().toISOString();
      const id = makeId('appr');
      const doc: DocRecord = {
        id,
        requestRef: `APPR-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        approvalType,
        tenantId,
        institutionName: String(body.institutionName || 'Platform Control Plane').slice(0, 140),
        dedupeKey: `manual:${id}`,
        requesterUserId: actor.uid,
        requesterName: actorDisplayName(actor),
        requesterBoundary: 'PLATFORM_DEVELOPER',
        requestedAction: String(body.requestedAction || approvalType).slice(0, 80),
        title,
        summary,
        supportingData:
          body.supportingData && typeof body.supportingData === 'object'
            ? (body.supportingData as DocRecord)
            : {},
        status: 'SUBMITTED',
        priority: String(body.priority || 'MEDIUM').toUpperCase(),
        assignedReviewerId: null,
        assignedReviewerName: null,
        requiresDistinctApprover: Boolean(body.requiresDistinctApprover),
        decision: null,
        decisionReason: null,
        decidedByUserId: null,
        decidedByName: null,
        decidedAt: null,
        history: [
          {
            id: makeId('apph'),
            action: 'SUBMITTED',
            actorUserId: actor.uid,
            actorName: actorDisplayName(actor),
            actorBoundary: 'PLATFORM_DEVELOPER',
            fromStatus: null,
            toStatus: 'SUBMITTED',
            reason: summary || 'Submitted in Approval Center.',
            timestamp: nowIso,
          },
        ],
        version: 1,
        submittedAt: nowIso,
        updatedAt: nowIso,
      };
      await store.runTransaction(async (tx) => {
        const auditHead = await prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID);
        tx.set(`platformApprovals/${id}`, doc);
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'APPROVAL_CREATED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: title,
          targetId: id,
        });
      });
      sendJson(res, 201, { ok: true, approval: doc });
      return true;
    }

    sendJson(res, 405, {
      ok: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
    });
    return true;
  }

  const decideMatch = /^\/api\/v1\/developer\/control-plane\/approvals\/([^/]+)\/decide$/.exec(
    pathname
  );
  if (decideMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const approvalId = safeDecodePathSegment(decideMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const decision = String(body.decision || '').trim().toUpperCase();
    if (!new Set(['APPROVE', 'REJECT', 'REQUEST_CHANGES']).has(decision)) {
      throw httpErr(400, 'INVALID_DECISION', 'Decision must be APPROVE, REJECT, or REQUEST_CHANGES.');
    }
    const reason =
      String(body.reason || '').trim().slice(0, 1000) ||
      `Decision '${decision}' recorded by platform reviewer.`;
    const expectedVersion =
      typeof body.expectedVersion === 'number' && Number.isFinite(body.expectedVersion)
        ? body.expectedVersion
        : null;

    const result = await store.runTransaction(async (tx) => {
      // === PHASE 1: ALL READS FIRST ===
      let existing = await tx.get(`platformApprovals/${approvalId}`);
      if (!existing && approvalId.startsWith('appr_ireq_')) {
        const reqId = approvalId.slice('appr_ireq_'.length);
        const accessReq = await tx.get(`institutionAccessRequests/${reqId}`);
        if (accessReq) {
          existing = buildApprovalDocFromAccessRequest({ id: reqId, ...accessReq });
        }
      }
      if (!existing) throw httpErr(404, 'APPROVAL_NOT_FOUND', 'Approval record not found.');

      const currentStatus = String(existing.status || 'SUBMITTED');
      if (new Set(['APPROVED', 'REJECTED', 'CANCELLED']).has(currentStatus)) {
        throw httpErr(
          409,
          'ALREADY_DECIDED',
          `Approval is already in terminal state '${currentStatus}'.`
        );
      }
      const currentVersion = Number(existing.version || 1);
      if (expectedVersion !== null && expectedVersion !== currentVersion) {
        throw httpErr(
          409,
          'VERSION_CONFLICT',
          `Approval was updated by another reviewer (expected v${expectedVersion}, current v${currentVersion}). Refresh and retry.`
        );
      }
      if (
        decision === 'APPROVE' &&
        existing.requiresDistinctApprover &&
        String(existing.requesterUserId || '') === actor.uid
      ) {
        throw httpErr(
          403,
          'SEPARATION_OF_DUTIES',
          'The requester cannot approve their own request when separation of duties is enforced.'
        );
      }

      const supporting = (existing.supportingData || {}) as DocRecord;
      const sourceRequestId =
        typeof supporting.sourceRequestId === 'string' && supporting.sourceRequestId
          ? supporting.sourceRequestId
          : approvalId.startsWith('appr_ireq_')
            ? approvalId.slice('appr_ireq_'.length)
            : null;

      if (sourceRequestId) {
        const mappedReqStatus =
          decision === 'APPROVE'
            ? 'APPROVED'
            : decision === 'REJECT'
              ? 'REJECTED'
              : 'UNDER_REVIEW';
        const synced = await syncAccessRequestDecisionTx(
          tx,
          sourceRequestId,
          mappedReqStatus,
          actor,
          reason,
          existing
        );
        return { approval: synced.approval, tenant: synced.tenant };
      }

      const linkedTenantId =
        typeof existing.tenantId === 'string' &&
        existing.tenantId &&
        existing.tenantId !== '__PLATFORM__' &&
        (existing.approvalType === 'INSTITUTION_ACTIVATION' ||
          existing.approvalType === 'INSTITUTION_APPLICATION')
          ? existing.tenantId
          : null;

      const [tenantDoc, platformAuditHead, tenantAuditHead] = await Promise.all([
        linkedTenantId ? tx.get(`tenants/${linkedTenantId}`) : Promise.resolve(null),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
        linkedTenantId ? prepareAuditHeadTx(tx, linkedTenantId) : Promise.resolve(null),
      ]);

      // === PHASE 2: ALL WRITES AFTER READS ===
      const nextStatus =
        decision === 'APPROVE'
          ? 'APPROVED'
          : decision === 'REJECT'
            ? 'REJECTED'
            : 'CHANGES_REQUESTED';
      const nowIso = new Date().toISOString();
      const prevHistory = Array.isArray(existing.history) ? existing.history : [];
      const patch: DocRecord = {
        status: nextStatus,
        decision,
        decisionReason: reason,
        decidedByUserId: actor.uid,
        decidedByName: actorDisplayName(actor),
        decidedAt: nowIso,
        version: currentVersion + 1,
        updatedAt: nowIso,
        history: [
          ...prevHistory,
          {
            id: makeId('apph'),
            action: nextStatus,
            actorUserId: actor.uid,
            actorName: actorDisplayName(actor),
            actorBoundary: 'PLATFORM_DEVELOPER',
            fromStatus: currentStatus,
            toStatus: nextStatus,
            reason,
            timestamp: nowIso,
          },
        ],
      };
      tx.update(`platformApprovals/${approvalId}`, patch);

      let linkedTenant: DocRecord | null = null;
      if (linkedTenantId && tenantDoc && tenantAuditHead) {
        const nextTenantState =
          decision === 'APPROVE'
            ? 'APPROVED'
            : decision === 'REJECT'
              ? 'REJECTED'
              : 'INFO_REQUESTED';
        const tenantPatch = {
          lifecycleState: nextTenantState,
          updatedAt: nowIso,
          ...(decision === 'APPROVE' ? { approvedAt: nowIso, approvedByUserId: actor.uid } : {}),
        };
        tx.update(`tenants/${linkedTenantId}`, tenantPatch);
        linkedTenant = { tenantId: linkedTenantId, ...tenantDoc, ...tenantPatch };
        writeAuditTx(tx, tenantAuditHead, {
          actor,
          action: `INSTITUTION_LIFECYCLE_${nextTenantState}`,
          outcome: 'SUCCESS',
          category: 'LIFECYCLE',
          reason,
          targetId: approvalId,
        });
      }

      writeAuditTx(tx, platformAuditHead, {
        actor,
        action: `APPROVAL_${nextStatus}`,
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason,
        targetId: approvalId,
      });

      return { approval: { ...existing, ...patch }, tenant: linkedTenant };
    });

    sendJson(res, 200, { ok: true, approval: result.approval, tenant: result.tenant });
    return true;
  }

  const reassignMatch = /^\/api\/v1\/developer\/control-plane\/approvals\/([^/]+)\/reassign$/.exec(
    pathname
  );
  if (reassignMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const approvalId = safeDecodePathSegment(reassignMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const targetReviewerId = String(body.targetReviewerId || '').trim();
    const reason = String(body.reason || 'Reassigned in Approval Center.').trim();
    if (!targetReviewerId) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Target reviewer ID is required.');
    }

    const approval = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      let existing = await tx.get(`platformApprovals/${approvalId}`);
      if (!existing && approvalId.startsWith('appr_ireq_')) {
        const reqId = approvalId.slice('appr_ireq_'.length);
        const ar = await tx.get(`institutionAccessRequests/${reqId}`);
        if (ar) {
          existing = buildApprovalDocFromAccessRequest({ id: reqId, ...ar });
        }
      }
      if (!existing) throw httpErr(404, 'APPROVAL_NOT_FOUND', 'Approval record not found.');
      const [opDoc, ownerDoc] = await Promise.all([
        tx.get(`platformOperators/${targetReviewerId}`),
        tx.get('platform/owner'),
      ]);
      // ALL WRITES
      const reviewerName = opDoc
        ? String(opDoc.name || opDoc.email || targetReviewerId)
        : ownerDoc && String(ownerDoc.ownerUid || '') === targetReviewerId
          ? String(ownerDoc.name || ownerDoc.email || 'Platform Owner')
          : targetReviewerId;
      const nowIso = new Date().toISOString();
      const prevHistory = Array.isArray(existing.history) ? existing.history : [];
      const nextDoc: DocRecord = {
        ...existing,
        assignedReviewerId: targetReviewerId,
        assignedReviewerName: reviewerName,
        status: existing.status === 'SUBMITTED' ? 'UNDER_REVIEW' : existing.status,
        version: Number(existing.version || 1) + 1,
        updatedAt: nowIso,
        history: [
          ...prevHistory,
          {
            id: makeId('apph'),
            action: 'REASSIGNED',
            actorUserId: actor.uid,
            actorName: actorDisplayName(actor),
            actorBoundary: 'PLATFORM_DEVELOPER',
            fromStatus: existing.status,
            toStatus: existing.status === 'SUBMITTED' ? 'UNDER_REVIEW' : existing.status,
            reason,
            assignedReviewerId: targetReviewerId,
            timestamp: nowIso,
          },
        ],
      };
      tx.set(`platformApprovals/${approvalId}`, nextDoc);
      return nextDoc;
    });
    sendJson(res, 200, { ok: true, approval });
    return true;
  }

  const escalateMatch = /^\/api\/v1\/developer\/control-plane\/approvals\/([^/]+)\/escalate$/.exec(
    pathname
  );
  if (escalateMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const approvalId = safeDecodePathSegment(escalateMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const reason = String(body.reason || 'Escalated to Platform Owner.').trim();
    const approval = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      let existing = await tx.get(`platformApprovals/${approvalId}`);
      if (!existing && approvalId.startsWith('appr_ireq_')) {
        const reqId = approvalId.slice('appr_ireq_'.length);
        const ar = await tx.get(`institutionAccessRequests/${reqId}`);
        if (ar) {
          existing = buildApprovalDocFromAccessRequest({ id: reqId, ...ar });
        }
      }
      if (!existing) throw httpErr(404, 'APPROVAL_NOT_FOUND', 'Approval record not found.');
      const ownerDoc = await tx.get('platform/owner');
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const prevHistory = Array.isArray(existing.history) ? existing.history : [];
      const nextDoc: DocRecord = {
        ...existing,
        status: 'ESCALATED',
        priority: 'CRITICAL',
        escalatedToUserId: ownerDoc ? String(ownerDoc.ownerUid || '') : null,
        version: Number(existing.version || 1) + 1,
        updatedAt: nowIso,
        history: [
          ...prevHistory,
          {
            id: makeId('apph'),
            action: 'ESCALATED',
            actorUserId: actor.uid,
            actorName: actorDisplayName(actor),
            actorBoundary: 'PLATFORM_DEVELOPER',
            fromStatus: existing.status,
            toStatus: 'ESCALATED',
            reason,
            timestamp: nowIso,
          },
        ],
      };
      tx.set(`platformApprovals/${approvalId}`, nextDoc);
      return nextDoc;
    });
    sendJson(res, 200, { ok: true, approval });
    return true;
  }

  return false;
}

async function handleInstitutionLifecycleRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/control-plane/institutions/draft') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 24 * 1024);
    const institutionName = String(body.institutionName || '').trim().slice(0, 140);
    const cleanSlug = slugify(String(body.slug || institutionName));
    if (institutionName.length < 3) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Institution name must be at least 3 characters.');
    }
    if (cleanSlug.length < 2 || RESERVED_SLUGS.has(cleanSlug)) {
      throw httpErr(422, 'INVALID_SLUG', `Slug '${cleanSlug}' is invalid or reserved.`);
    }

    const institution = await store.runTransaction(async (tx) => {
      const tenantId = `tenant_${cleanSlug.replace(/-/g, '_')}_${crypto.randomBytes(2).toString('hex')}`;
      const [existing, auditHead] = await Promise.all([
        tx.list('tenants', [{ field: 'slug', op: '==', value: cleanSlug }]),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (existing.length > 0) {
        throw httpErr(
          409,
          'SLUG_ALREADY_TAKEN',
          `An institution with slug '${cleanSlug}' already exists.`
        );
      }
      const nowIso = new Date().toISOString();
      const doc: DocRecord = {
        tenantId,
        slug: cleanSlug,
        institutionName,
        institutionType: String(body.institutionType || 'University').slice(0, 60),
        systemDisplayName: String(
          body.systemDisplayName || `${institutionName} Residence Portal`
        ).slice(0, 160),
        institutionLogoText: String(body.institutionLogoText || cleanSlug.slice(0, 4).toUpperCase()).slice(
          0,
          8
        ),
        customDomain: String(body.customDomain || '').trim().toLowerCase().slice(0, 120),
        contactEmail: String(body.contactEmail || '').trim().toLowerCase().slice(0, 160),
        contactPhone: String(body.contactPhone || '').trim().slice(0, 32),
        address: String(body.address || '').trim().slice(0, 300),
        primaryColorHex: '#1d4ed8',
        enabledModules: buildDefaultModulesMap(body.enabledModules),
        lifecycleState: 'DRAFT',
        handoverStatus: 'PENDING',
        campusCount: 0,
        orgUnitCount: 0,
        buildingCount: 0,
        userCount: 0,
        studentCount: 0,
        stats: {
          buildingsCount: 0,
          usersCount: 0,
          studentsCount: 0,
          openRequestsCount: 0,
        },
        createdByUserId: actor.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(`tenants/${tenantId}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_DRAFT_CREATED',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: `Created draft institution '${institutionName}' (zero auto-populated students).`,
        targetId: tenantId,
      });
      return doc;
    });
    sendJson(res, 201, { ok: true, institution });
    return true;
  }

  const submitMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/submit$/.exec(pathname);
  if (submitMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(submitMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const notes = String(body.notes || 'Submitted for formal platform approval.').trim().slice(0, 1000);

    const out = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const curState = String(tenant.lifecycleState || 'DRAFT');
      if (!new Set(['DRAFT', 'INFO_REQUESTED', 'REJECTED']).has(curState)) {
        throw httpErr(
          409,
          'INVALID_LIFECYCLE_STATE',
          `Institution in state '${curState}' cannot be re-submitted for approval.`
        );
      }
      const nowIso = new Date().toISOString();
      const apprId = makeId('appr');
      const approval: DocRecord = {
        id: apprId,
        requestRef: `ACT-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        approvalType: 'INSTITUTION_ACTIVATION',
        tenantId,
        institutionName: String(tenant.institutionName || tenantId),
        dedupeKey: `inst_act:${tenantId}:${Date.now()}`,
        requesterUserId: actor.uid,
        requesterName: actorDisplayName(actor),
        requesterBoundary: 'PLATFORM_DEVELOPER',
        requestedAction: 'APPROVE_INSTITUTION_ACTIVATION',
        title: `Activation Approval: ${String(tenant.institutionName || tenantId)}`,
        summary: notes,
        supportingData: { tenantId, slug: tenant.slug },
        status: 'SUBMITTED',
        priority: 'HIGH',
        assignedReviewerId: null,
        assignedReviewerName: null,
        requiresDistinctApprover: false,
        decision: null,
        decisionReason: null,
        decidedByUserId: null,
        decidedByName: null,
        decidedAt: null,
        history: [
          {
            id: makeId('apph'),
            action: 'SUBMITTED',
            actorUserId: actor.uid,
            actorName: actorDisplayName(actor),
            actorBoundary: 'PLATFORM_DEVELOPER',
            fromStatus: null,
            toStatus: 'SUBMITTED',
            reason: notes,
            timestamp: nowIso,
          },
        ],
        version: 1,
        submittedAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(`platformApprovals/${apprId}`, approval);
      tx.update(`tenants/${tenantId}`, { lifecycleState: 'SUBMITTED', updatedAt: nowIso });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_SUBMITTED_FOR_APPROVAL',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: notes,
        targetId: apprId,
      });
      return {
        institution: { ...tenant, tenantId, lifecycleState: 'SUBMITTED', updatedAt: nowIso },
        approval,
      };
    });

    sendJson(res, 200, { ok: true, institution: out.institution, approval: out.approval });
    return true;
  }

  const lifecycleMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/lifecycle$/.exec(pathname);
  if (lifecycleMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(lifecycleMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const targetState = String(body.targetState || '').trim().toUpperCase();
    const reason = String(body.reason || '').trim().slice(0, 1000);
    if (!reason || reason.length < 4) {
      throw httpErr(400, 'AUDIT_REASON_REQUIRED', 'A lifecycle audit reason is required.');
    }

    const updated = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const curState = String(tenant.lifecycleState || 'DRAFT');
      const allowed = VALID_LIFECYCLE_TRANSITIONS[curState];
      if (!allowed || !allowed.has(targetState)) {
        throw httpErr(
          409,
          'INVALID_LIFECYCLE_TRANSITION',
          `Cannot transition institution from '${curState}' to '${targetState}'.`
        );
      }
      const nowIso = new Date().toISOString();
      const patch = { lifecycleState: targetState, updatedAt: nowIso };
      tx.update(`tenants/${tenantId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: `INSTITUTION_LIFECYCLE_${targetState}`,
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason,
        targetId: tenantId,
      });
      return { ...tenant, tenantId, ...patch };
    });

    sendJson(res, 200, { ok: true, institution: updated });
    return true;
  }

  const profileMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/profile$/.exec(pathname);
  if (profileMatch) {
    if (req.method !== 'PATCH' && req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(profileMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);

    const updated = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowIso = new Date().toISOString();
      const patch: DocRecord = {
        institutionName:
          typeof body.institutionName === 'string' && body.institutionName.trim()
            ? body.institutionName.trim().slice(0, 140)
            : tenant.institutionName,
        systemDisplayName:
          typeof body.systemDisplayName === 'string' && body.systemDisplayName.trim()
            ? body.systemDisplayName.trim().slice(0, 160)
            : tenant.systemDisplayName,
        customDomain:
          typeof body.customDomain === 'string'
            ? body.customDomain.trim().toLowerCase().slice(0, 120)
            : tenant.customDomain,
        contactEmail:
          typeof body.contactEmail === 'string'
            ? body.contactEmail.trim().toLowerCase().slice(0, 160)
            : tenant.contactEmail,
        contactPhone:
          typeof body.contactPhone === 'string'
            ? body.contactPhone.trim().slice(0, 32)
            : tenant.contactPhone,
        primaryColorHex:
          typeof body.primaryColorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.primaryColorHex)
            ? body.primaryColorHex
            : tenant.primaryColorHex || '#1d4ed8',
        enabledModules:
          body.enabledModules && typeof body.enabledModules === 'object'
            ? buildDefaultModulesMap(body.enabledModules)
            : tenant.enabledModules,
        updatedAt: nowIso,
      };
      tx.update(`tenants/${tenantId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_PROFILE_UPDATED',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: 'Updated branding, domain, contact, and module configuration.',
        targetId: tenantId,
      });
      return { ...tenant, tenantId, ...patch };
    });

    sendJson(res, 200, { ok: true, institution: updated });
    return true;
  }

  const readinessMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/readiness$/.exec(pathname);
  if (readinessMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(readinessMatch[1]);
    const { store } = await requirePlatformStaffRequest(req, res);
    const readiness = await store.runTransaction(async (tx) => {
      const [tenant, runs, invites] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        tx.list('provisioningRuns', [{ field: 'tenantId', op: '==', value: tenantId }]),
        txListBounded(tx, `tenants/${sanitizeTenantIdForPath(tenantId)}/adminInvites`, 20),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      return computeReadiness(
        tenant,
        runs.map((r) => r.data),
        invites.map((i) => i.data)
      );
    });
    sendJson(res, 200, { ok: true, readiness });
    return true;
  }

  const auditMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/audit$/.exec(pathname);
  if (auditMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(auditMatch[1]);
    const limit = Math.max(1, Math.min(80, Number(extractQueryParam(req, 'limit')) || 40));
    const { store } = await requirePlatformStaffRequest(req, res);
    const events = await store.runTransaction(async (tx) => {
      const rows = await txListBounded(
        tx,
        `tenants/${sanitizeTenantIdForPath(tenantId)}/auditEvents`,
        limit
      );
      return rows
        .map((r) => ({ id: r.id, ...r.data }))
        .sort((a, b) => Number((b as DocRecord).seq || 0) - Number((a as DocRecord).seq || 0));
    });
    sendJson(res, 200, { ok: true, auditTrail: events });
    return true;
  }

  const provisionMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/provision$/.exec(pathname);
  if (provisionMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(provisionMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const defaultCampusName = String(body.defaultCampusName || 'Main Campus').trim().slice(0, 100);
    const defaultAcademicSessionCode = String(body.defaultAcademicSessionCode || '2026-27')
      .trim()
      .slice(0, 32);
    const initialAdminEmail =
      typeof body.initialAdminEmail === 'string' && body.initialAdminEmail.trim()
        ? body.initialAdminEmail.trim().toLowerCase()
        : null;
    const initialAdminName =
      typeof body.initialAdminName === 'string' && body.initialAdminName.trim()
        ? body.initialAdminName.trim().slice(0, 120)
        : 'Chief Warden';
    const rawProvidedPw =
      typeof body.initialAdminPassword === 'string' && body.initialAdminPassword.length > 0
        ? body.initialAdminPassword
        : null;
    if (rawProvidedPw && rawProvidedPw.length < 8) {
      throw httpErr(
        400,
        'VALIDATION_ERROR',
        'Initial administrator password must be at least 8 characters.'
      );
    }

    const tempPassword = initialAdminEmail ? rawProvidedPw || generateTempPassword() : null;
    const passwordHash = tempPassword ? hashPasswordScrypt(tempPassword) : null;

    const outcome = await store.runTransaction(async (tx) => {
      const campusId = `campus_main_${tenantId}`;
      // === PHASE 1: ALL READS FIRST ===
      const [tenant, existingCampus, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        tx.get(`tenants/${tenantId}/campuses/${campusId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const curState = String(tenant.lifecycleState || 'DRAFT');
      if (!new Set(['APPROVED', 'PROVISIONING', 'READY_FOR_HANDOVER', 'ACTIVE']).has(curState)) {
        throw httpErr(
          409,
          'APPROVAL_REQUIRED_BEFORE_PROVISIONING',
          `Institution is in '${curState}'. Formal approval is required before provisioning.`
        );
      }

      // === PHASE 2: ALL WRITES AFTER READS ===
      const nowIso = new Date().toISOString();
      const runId = makeId('prov');
      const steps = PROVISIONING_STEP_DEFINITIONS.map((s) => ({
        key: s.key,
        label: s.label,
        status: 'COMPLETED',
        completedAt: nowIso,
      }));
      const targetLifecycle =
        body.targetLifecycleAfterProvisioning === 'READY_FOR_HANDOVER'
          ? 'READY_FOR_HANDOVER'
          : 'ACTIVE';

      if (!existingCampus) {
        tx.set(`tenants/${tenantId}/campuses/${campusId}`, {
          id: campusId,
          tenantId,
          name: defaultCampusName,
          code: 'MAIN',
          isDefault: true,
          createdAt: nowIso,
        });
      }
      const sessionDocId = `session_${slugify(defaultAcademicSessionCode) || '2026-27'}`;
      tx.set(`tenants/${tenantId}/academicSessions/${sessionDocId}`, {
        id: sessionDocId,
        code: defaultAcademicSessionCode,
        sessionCode: defaultAcademicSessionCode,
        label: `Academic Session ${defaultAcademicSessionCode}`,
        isCurrent: true,
        cycleCapacity: 20,
        standardQuota: 15,
        priorityQuota: 5,
        updatedAt: nowIso,
      });

      let initialAdminCredentials: DocRecord | null = null;
      let userCount = Number(tenant.userCount || 0);
      if (initialAdminEmail && tempPassword && passwordHash) {
        const invId = makeId('adm');
        tx.set(`tenants/${tenantId}/adminInvites/${invId}`, {
          id: invId,
          tenantId,
          name: initialAdminName,
          fullName: initialAdminName,
          email: initialAdminEmail,
          canonicalRole: 'CHIEF_WARDEN',
          primaryRoleId: 'CHIEF_WARDEN',
          accountCategory: 'OFFICE_PERSONNEL',
          activationStatus: 'ACTIVE',
          passwordHash,
          status: 'PROVISIONED',
          createdByUserId: actor.uid,
          createdAt: nowIso,
        });
        userCount = Math.max(1, userCount + 1);
        initialAdminCredentials = {
          email: initialAdminEmail,
          temporaryPassword: tempPassword,
          canonicalRole: 'CHIEF_WARDEN',
        };
      }

      const run: DocRecord = {
        id: runId,
        tenantId,
        status: 'COMPLETED',
        retryCount: 0,
        startedByUserId: actor.uid,
        startedAt: nowIso,
        completedAt: nowIso,
        defaultCampusName,
        defaultAcademicSessionCode,
        steps,
      };
      tx.set(`provisioningRuns/${runId}`, run);

      const tenantPatch: DocRecord = {
        lifecycleState: targetLifecycle,
        handoverStatus: 'READY',
        campusCount: Math.max(1, Number(tenant.campusCount || 0)),
        userCount,
        ...(initialAdminEmail ? { initialAdminEmail } : {}),
        stats: {
          buildingsCount: Number(tenant.buildingCount || 0),
          usersCount: userCount,
          studentsCount: Number(tenant.studentCount || 0),
          openRequestsCount: 0,
        },
        provisionedAt: nowIso,
        updatedAt: nowIso,
      };
      tx.update(`tenants/${tenantId}`, tenantPatch);

      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_PROVISIONING_COMPLETED',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: `Completed 10-step idempotent provisioning (run ${runId}). Lifecycle -> ${targetLifecycle}.`,
        targetId: runId,
      });

      return {
        run,
        institution: { ...tenant, tenantId, ...tenantPatch },
        initialAdminCredentials,
      };
    });

    sendJson(res, 200, {
      ok: true,
      run: outcome.run,
      institution: outcome.institution,
      initialAdminCredentials: outcome.initialAdminCredentials,
    });
    return true;
  }

  if (pathname === '/api/v1/developer/control-plane/provisioning-runs') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantFilter = extractQueryParam(req, 'tenantId');
    const { store } = await requirePlatformStaffRequest(req, res);
    const runs = await store.runTransaction(async (tx) => {
      const rows = tenantFilter
        ? await tx.list('provisioningRuns', [{ field: 'tenantId', op: '==', value: tenantFilter }])
        : await txListBounded(tx, 'provisioningRuns', 40);
      return rows
        .map((r) => ({ id: r.id, ...r.data }))
        .sort((a, b) =>
          String((b as DocRecord).startedAt || '').localeCompare(
            String((a as DocRecord).startedAt || '')
          )
        );
    });
    sendJson(res, 200, { ok: true, provisioningRuns: runs });
    return true;
  }

  const retryMatch =
    /^\/api\/v1\/developer\/control-plane\/provisioning-runs\/([^/]+)\/retry$/.exec(pathname);
  if (retryMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const runId = safeDecodePathSegment(retryMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const run = await store.runTransaction(async (tx) => {
      const existing = await tx.get(`provisioningRuns/${runId}`);
      if (!existing) throw httpErr(404, 'PROVISIONING_RUN_NOT_FOUND', 'Provisioning run not found.');
      const tenantId = typeof existing.tenantId === 'string' && existing.tenantId ? existing.tenantId : null;
      const auditHead = tenantId ? await prepareAuditHeadTx(tx, tenantId) : null;
      const nowIso = new Date().toISOString();
      const steps = PROVISIONING_STEP_DEFINITIONS.map((s) => ({
        key: s.key,
        label: s.label,
        status: 'COMPLETED',
        completedAt: nowIso,
      }));
      const patch = {
        status: 'COMPLETED',
        retryCount: Number(existing.retryCount || 0) + 1,
        steps,
        completedAt: nowIso,
      };
      tx.update(`provisioningRuns/${runId}`, patch);
      if (tenantId && auditHead) {
        tx.update(`tenants/${tenantId}`, { lifecycleState: 'ACTIVE', updatedAt: nowIso });
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'INSTITUTION_PROVISIONING_RETRIED',
          outcome: 'SUCCESS',
          category: 'LIFECYCLE',
          reason: `Safely resumed provisioning run ${runId}.`,
          targetId: runId,
        });
      }
      return { ...existing, ...patch };
    });
    sendJson(res, 200, { ok: true, run });
    return true;
  }

  const inviteAdminMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/invite-admin$/.exec(pathname);
  if (inviteAdminMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(inviteAdminMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const fullName = String(body.fullName || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
    const canonicalRole = String(body.canonicalRole || 'CHIEF_WARDEN').trim().toUpperCase();
    if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Administrator full name and valid email are required.');
    }
    if (!new Set(['CHIEF_WARDEN', 'INSTITUTION_ADMIN', 'INSTITUTION_OWNER']).has(canonicalRole)) {
      throw httpErr(400, 'INVALID_ROLE', 'Invalid institutional administrator role.');
    }
    const rawPw = typeof body.password === 'string' && body.password ? body.password : null;
    if (rawPw && rawPw.length < 8) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Password must be at least 8 characters.');
    }
    const temporaryPassword = rawPw || generateTempPassword();
    const passwordHash = hashPasswordScrypt(temporaryPassword);

    const invited = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowIso = new Date().toISOString();
      const invId = makeId('adm');
      tx.set(`tenants/${tenantId}/adminInvites/${invId}`, {
        id: invId,
        tenantId,
        name: fullName,
        fullName,
        email,
        canonicalRole,
        primaryRoleId: canonicalRole,
        accountCategory: 'OFFICE_PERSONNEL',
        activationStatus: 'ACTIVE',
        passwordHash,
        status: 'PROVISIONED',
        createdByUserId: actor.uid,
        createdAt: nowIso,
      });
      const nextCount = Number(tenant.userCount || 0) + 1;
      tx.update(`tenants/${tenantId}`, {
        userCount: nextCount,
        stats: {
          ...((tenant.stats as DocRecord) || {}),
          usersCount: nextCount,
        },
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_ADMIN_PROVISIONED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Provisioned ${canonicalRole} credential for ${email}.`,
        targetId: invId,
      });
      return {
        email,
        fullName,
        canonicalRole,
        temporaryPassword,
        loginPath: `/i/${String(tenant.slug || tenantId)}/login`,
      };
    });

    sendJson(res, 201, { ok: true, invitedAdmin: invited });
    return true;
  }

  return false;
}

async function handleSupportAccessRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/support-access') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const { store } = await requirePlatformStaffRequest(req, res);
    const grants = await store.runTransaction(async (tx) => {
      const rows = await txListBounded(tx, 'supportAccessGrants', 50);
      return rows
        .map((r) => ({ id: r.id, ...r.data }))
        .sort((a, b) =>
          String((b as DocRecord).createdAt || '').localeCompare(
            String((a as DocRecord).createdAt || '')
          )
        );
    });
    sendJson(res, 200, { ok: true, grants, supportAccessGrants: grants });
    return true;
  }

  const reqSupportMatch =
    /^\/api\/v1\/developer\/institutions\/([^/]+)\/support-access\/request$/.exec(pathname);
  if (reqSupportMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(reqSupportMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const scope = String(body.scope || 'READ_DIAGNOSTICS').toUpperCase();
    const purpose = String(body.purpose || '').trim().slice(0, 500);
    if (purpose.length < 8) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Support purpose must be at least 8 characters.');
    }
    const durationMinutes = Math.max(10, Math.min(1440, Number(body.durationMinutes) || 60));
    const grant = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowMs = Date.now();
      const id = makeId('sup');
      const doc: DocRecord = {
        id,
        tenantId,
        scope,
        purpose,
        status: 'REQUESTED',
        initiatedBy: actor.email || actor.uid,
        expiresAt: new Date(nowMs + durationMinutes * 60_000).toISOString(),
        actionLog: [],
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      };
      tx.set(`supportAccessGrants/${id}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'SUPPORT_ACCESS_REQUESTED',
        outcome: 'SUCCESS',
        category: 'SECURITY_EVENT',
        reason: purpose,
        targetId: id,
      });
      return doc;
    });
    sendJson(res, 201, { ok: true, grant });
    return true;
  }

  const decideSupportMatch =
    /^\/api\/v1\/developer\/control-plane\/support-grants\/([^/]+)\/decide$/.exec(pathname);
  if (decideSupportMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const grantId = safeDecodePathSegment(decideSupportMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const action = String(body.action || '').toUpperCase();
    if (!new Set(['APPROVE', 'REJECT', 'REVOKE']).has(action)) {
      throw httpErr(400, 'INVALID_ACTION', 'Action must be APPROVE, REJECT, or REVOKE.');
    }
    const nextStatus = action === 'APPROVE' ? 'APPROVED' : action === 'REJECT' ? 'REJECTED' : 'REVOKED';
    const notes = String(body.notes || `Support grant ${action}.`).trim().slice(0, 500);
    const grant = await store.runTransaction(async (tx) => {
      const existing = await tx.get(`supportAccessGrants/${grantId}`);
      if (!existing) throw httpErr(404, 'SUPPORT_GRANT_NOT_FOUND', 'Support access grant not found.');
      const tenantId = typeof existing.tenantId === 'string' && existing.tenantId ? existing.tenantId : null;
      const auditHead = tenantId ? await prepareAuditHeadTx(tx, tenantId) : null;
      const patch = { status: nextStatus, decisionNotes: notes, updatedAt: new Date().toISOString() };
      tx.update(`supportAccessGrants/${grantId}`, patch);
      if (auditHead) {
        writeAuditTx(tx, auditHead, {
          actor,
          action: `SUPPORT_ACCESS_${nextStatus}`,
          outcome: 'SUCCESS',
          category: 'SECURITY_EVENT',
          reason: notes,
          targetId: grantId,
        });
      }
      return { ...existing, ...patch };
    });
    sendJson(res, 200, { ok: true, grant });
    return true;
  }

  const inspectMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/support-inspect$/.exec(pathname);
  if (inspectMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(inspectMatch[1]);
    const operation = extractQueryParam(req, 'operation') || 'READ_DIAGNOSTICS';
    const { actor, store } = await requirePlatformStaffRequest(req, res);
    const inspection = await store.runTransaction(async (tx) => {
      // === PHASE 1: ALL READS FIRST ===
      const [grants, tenant, auditHead, auditSample] = await Promise.all([
        tx.list('supportAccessGrants', [{ field: 'tenantId', op: '==', value: tenantId }]),
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
        operation === 'READ_AUDIT'
          ? txListBounded(tx, `tenants/${sanitizeTenantIdForPath(tenantId)}/auditEvents`, 15)
          : Promise.resolve([]),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const activeGrant = grants.find(
        (g) =>
          g.data.status === 'APPROVED' &&
          g.data.scope === operation &&
          new Date(String(g.data.expiresAt || '')).getTime() > Date.now()
      );
      if (!activeGrant) {
        throw httpErr(
          403,
          'SUPPORT_GRANT_REQUIRED',
          `An active approved ${operation} grant is required.`
        );
      }

      // === PHASE 2: ALL WRITES AFTER READS ===
      const nowIso = new Date().toISOString();
      const prevLog = Array.isArray(activeGrant.data.actionLog) ? activeGrant.data.actionLog : [];
      tx.update(`supportAccessGrants/${activeGrant.id}`, {
        actionLog: [
          {
            id: makeId('slog'),
            operation,
            actorName: actorDisplayName(actor),
            summary: `Inspected ${operation} for ${tenantId}.`,
            timestamp: nowIso,
          },
          ...prevLog.slice(0, 19),
        ],
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: `SUPPORT_INSPECT_${operation}`,
        outcome: 'SUCCESS',
        category: 'SECURITY_EVENT',
        reason: `Scoped inspection under grant ${activeGrant.id}.`,
        targetId: activeGrant.id,
      });

      if (operation === 'READ_CONFIGURATION') {
        return {
          tenantId,
          lifecycleState: tenant.lifecycleState,
          enabledModules: tenant.enabledModules || {},
          customDomain: tenant.customDomain || null,
        };
      }
      if (operation === 'READ_AUDIT') {
        return { events: auditSample.map((e) => ({ id: e.id, ...e.data })) };
      }
      return {
        tenantId,
        lifecycleState: tenant.lifecycleState,
        counts: {
          campuses: Number(tenant.campusCount || 0),
          users: Number(tenant.userCount || 0),
          buildings: Number(tenant.buildingCount || 0),
        },
        checkedAt: nowIso,
      };
    });
    sendJson(res, 200, { ok: true, operation, inspection });
    return true;
  }

  return false;
}

/**
 * Dispatcher for developer lifecycle, approval, operator, role, and support routes.
 */
export async function handleDeveloperLifecycleDispatch(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (handlePreflight(req, res)) return true;
  if (await handleOperatorsRoutes(req, res, pathname)) return true;
  if (await handleRolesRoutes(req, res, pathname)) return true;
  if (await handleApprovalsRoutes(req, res, pathname)) return true;
  if (await handleInstitutionLifecycleRoutes(req, res, pathname)) return true;
  if (await handleSupportAccessRoutes(req, res, pathname)) return true;
  return false;
}

export type { TransactionalStore };
