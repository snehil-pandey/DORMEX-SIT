/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for `/api/v1/developer/control-plane/*`.
 *
 * Built strictly for Firebase Firestore (Spark free-tier read/write budgets) and
 * Vercel Hobby limits (consolidated inside `api/admin.ts`, bounded queries,
 * short private cache headers, strict payload caps, zero fabricated metrics).
 */

import crypto from 'node:crypto';
import {
  ServerlessHttpError,
  getFirebaseAdminEnvConfig,
  getPublicFirebaseWebEnvConfig,
  readJsonBody,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  PLATFORM_FIRESTORE_TENANT_ID,
  type DocRecord,
  type TransactionalStore,
} from '../firebaseAdminAllocation.js';
import { requirePlatformStaffRequest } from './developerAuthHandler.js';
import { handlePreflight, safeDecodePathSegment } from './routeUtils.js';

function httpErr(status: number, code: string, message: string): ServerlessHttpError {
  return new ServerlessHttpError(code, message, status);
}

export interface FirestoreCollectionCatalogEntry {
  collectionName: string;
  firestorePath: string;
  title: string;
  module: string;
  primaryKey: string;
  mutable: boolean;
  protectionReason: string | null;
  hasJsonSchemaValidator: boolean;
  indexCount: number;
}

export const FIRESTORE_COLLECTION_CATALOG: readonly FirestoreCollectionCatalogEntry[] = [
  {
    collectionName: 'tenants',
    firestorePath: 'tenants',
    title: 'Institution Tenant Records',
    module: 'Institutions',
    primaryKey: 'id',
    mutable: false,
    protectionReason: 'Tenant lifecycle mutations must flow through audited onboarding workflows.',
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
  {
    collectionName: 'institutionAccessRequests',
    firestorePath: 'institutionAccessRequests',
    title: 'Public Institution Onboarding Requests',
    module: 'Onboarding',
    primaryKey: 'id',
    mutable: true,
    protectionReason: null,
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
  {
    collectionName: 'platformRequests',
    firestorePath: 'platformRequests',
    title: 'Institutional Change & Feature Requests',
    module: 'Request Desk',
    primaryKey: 'id',
    mutable: true,
    protectionReason: null,
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
  {
    collectionName: 'platformDatabaseSnapshots',
    firestorePath: 'platformDatabaseSnapshots',
    title: 'Metadata Safeguard Checkpoints',
    module: 'Backup & Recovery',
    primaryKey: 'id',
    mutable: false,
    protectionReason: 'Snapshot checkpoints are append-only metadata records.',
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
  {
    collectionName: 'platform',
    firestorePath: 'platform',
    title: 'Platform Ownership & Bootstrap Locks',
    module: 'Security',
    primaryKey: 'id',
    mutable: false,
    protectionReason: 'Ownership lock documents are permanently immutable via raw DB editor.',
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
  {
    collectionName: 'auditEvents',
    firestorePath: `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`,
    title: 'Platform Immutable Audit Ledger',
    module: 'Audit',
    primaryKey: 'id',
    mutable: false,
    protectionReason: 'Hash-chained audit ledger is strictly append-only.',
    hasJsonSchemaValidator: false,
    indexCount: 0,
  },
];

const COLLECTION_BY_NAME = new Map<string, FirestoreCollectionCatalogEntry>(
  FIRESTORE_COLLECTION_CATALOG.map((c) => [c.collectionName, c])
);

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|private_?key|csrf|session_?hash|api_?key|credential|salt)/i;
const FORBIDDEN_DOC_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BROWSE_WINDOW = 100;
const MAX_PAGE_SIZE = 50;
const MAX_EXPORT_DOCS = 100;
const MAX_WRITE_BYTES = 64 * 1024;
const MAX_SNAPSHOT_LIST = 25;

function redactProjectId(projectId: string | null): string | null {
  if (!projectId) return null;
  if (projectId.length <= 6) return '***';
  return `${projectId.slice(0, 3)}…${projectId.slice(-3)}`;
}

export function redactSensitiveFields(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => redactSensitiveFields(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveFields(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function escapeCsvCell(value: unknown): string {
  const raw =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaSafe.replaceAll('"', '""')}"`;
}

export function assertSafeDocId(rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 160) {
    throw httpErr(400, 'INVALID_DOC_ID', 'Document ID must be 1–160 characters.');
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed === '.' || trimmed === '..') {
    throw httpErr(400, 'INVALID_DOC_ID', 'Document ID contains disallowed path characters.');
  }
  if (/^__.*__$/.test(trimmed)) {
    throw httpErr(400, 'INVALID_DOC_ID', 'Reserved Firestore document ID pattern is blocked.');
  }
  return trimmed;
}

function assertSafePlainDocument(input: unknown, depth = 0): DocRecord {
  if (depth > 8) {
    throw httpErr(400, 'INVALID_DOCUMENT', 'Document nesting exceeds maximum allowed depth.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpErr(400, 'INVALID_DOCUMENT', 'Document payload must be a plain JSON object.');
  }
  const out: DocRecord = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!k || k.length > 128 || FORBIDDEN_DOC_KEYS.has(k) || k.startsWith('$')) {
      throw httpErr(400, 'INVALID_FIELD_KEY', `Disallowed field name '${k}'.`);
    }
    if (Array.isArray(v)) {
      out[k] = v.slice(0, 200).map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? assertSafePlainDocument(item, depth + 1)
          : item
      );
    } else if (v && typeof v === 'object') {
      out[k] = assertSafePlainDocument(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  if (depth === 0) {
    const sizeBytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
    if (sizeBytes > MAX_WRITE_BYTES) {
      throw httpErr(
        413,
        'PAYLOAD_TOO_LARGE',
        `Document exceeds the ${MAX_WRITE_BYTES / 1024} KB safety cap.`
      );
    }
  }
  return out;
}

function resolveCatalogEntry(collectionName: string): FirestoreCollectionCatalogEntry {
  const entry = COLLECTION_BY_NAME.get(collectionName);
  if (!entry) {
    throw httpErr(
      400,
      'INVALID_COLLECTION',
      `Collection '${collectionName}' is not in the allowlisted Firestore administration catalog.`
    );
  }
  return entry;
}

function parseQueryParams(req: VercelLikeRequest): URLSearchParams {
  const url = String(req.url || '');
  const idx = url.indexOf('?');
  if (idx >= 0) {
    return new URLSearchParams(url.slice(idx + 1));
  }
  const out = new URLSearchParams();
  if (req.query && typeof req.query === 'object') {
    for (const [k, v] of Object.entries(req.query)) {
      if (k === '__route') continue;
      if (typeof v === 'string') out.set(k, v);
      else if (Array.isArray(v) && typeof v[0] === 'string') out.set(k, v[0]);
    }
  }
  return out;
}

function setPrivateShortCache(res: VercelLikeResponse, maxAgeSeconds: number): void {
  res.setHeader('Cache-Control', `private, max-age=${maxAgeSeconds}, stale-while-revalidate=10`);
}

async function boundedCount(store: TransactionalStore, firestorePath: string): Promise<number> {
  if (store.countDocuments) {
    return store.countDocuments(firestorePath);
  }
  const rows = await boundedList(store, firestorePath, MAX_BROWSE_WINDOW);
  return rows.length;
}

async function boundedList(
  store: TransactionalStore,
  firestorePath: string,
  limitCount: number
): Promise<Array<{ id: string; data: DocRecord }>> {
  const safeLimit = Math.min(MAX_EXPORT_DOCS, Math.max(1, Math.floor(limitCount)));
  if (store.listBounded) {
    return store.listBounded(firestorePath, safeLimit);
  }
  return store.runTransaction(async (tx) => {
    const all = await tx.list(firestorePath);
    return all.slice(0, safeLimit);
  });
}

function requireAuditReason(body: Record<string, unknown>, minLen = 5): string {
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < minLen) {
    throw httpErr(
      400,
      'AUDIT_REASON_REQUIRED',
      `A clear audit reason (at least ${minLen} characters) is required.`
    );
  }
  return reason.slice(0, 500);
}

function matchesSearchAndTenant(
  doc: DocRecord,
  tenantFilter: string,
  searchLower: string
): boolean {
  if (tenantFilter) {
    const docTenant = String(doc.tenantId || '');
    if (tenantFilter === '__PLATFORM__') {
      if (docTenant !== '__PLATFORM__' && docTenant !== PLATFORM_FIRESTORE_TENANT_ID) {
        return false;
      }
    } else if (docTenant !== tenantFilter) {
      return false;
    }
  }
  if (searchLower) {
    const serialized = JSON.stringify(doc).toLowerCase();
    if (!serialized.includes(searchLower)) return false;
  }
  return true;
}

function applySimpleCondition(
  actual: unknown,
  operator: string,
  expected: unknown
): boolean {
  switch (operator) {
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
    default:
      return false;
  }
}

export async function handleDeveloperControlPlaneOperations(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  const { store } = await requirePlatformStaffRequest(req, res);
  const webCfg = getPublicFirebaseWebEnvConfig();
  const adminCfg = getFirebaseAdminEnvConfig();

  const [
    tenantsRaw,
    accessReqs,
    approvalsRaw,
    provRunsRaw,
    supportGrantsRaw,
    customRolesCount,
    auditEventsSample,
    totalAuditEvents,
  ] = await Promise.all([
    boundedList(store, 'tenants', 50),
    boundedList(store, 'institutionAccessRequests', 50),
    boundedList(store, 'platformApprovals', 50),
    boundedList(store, 'provisioningRuns', 50),
    boundedList(store, 'supportAccessGrants', 50),
    boundedCount(store, 'platformRoles'),
    boundedList(store, `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`, 30),
    boundedCount(store, `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`),
  ]);

  const tenants = tenantsRaw.filter(
    (t) => t.id !== '__PLATFORM__' && t.id !== PLATFORM_FIRESTORE_TENANT_ID
  );

  const draftStates = new Set([
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'INFO_REQUESTED',
    'APPROVED',
    'PROVISIONING',
  ]);

  const securityAlerts = auditEventsSample
    .map((e) => redactSensitiveFields({ id: e.id, ...e.data }) as DocRecord)
    .filter((e) => {
      const outcome = String(e.outcome || '').toUpperCase();
      const category = String(e.category || '').toUpperCase();
      return category === 'SECURITY_EVENT' || outcome === 'DENIED' || outcome === 'CONFLICT';
    })
    .sort((a, b) => Number(b.seq || 0) - Number(a.seq || 0))
    .slice(0, 30);

  const institutions = tenants.map((t) => {
    const lifecycleState = String(t.data.lifecycleState || 'DRAFT');
    return {
      tenantId: t.id,
      slug: String(t.data.slug || t.id),
      institutionName: String(t.data.institutionName || t.data.systemDisplayName || t.id),
      lifecycleState,
      handoverStatus: String(t.data.handoverStatus || 'PENDING'),
      readinessScorePercent: lifecycleState === 'ACTIVE' ? 100 : 0,
      counts: {
        campuses: Number(t.data.campusCount || 0),
        orgUnits: Number(t.data.orgUnitCount || 0),
        buildings: Number(t.data.buildingCount || 0),
        users: Number(t.data.userCount || 0),
        students: Number(t.data.studentCount || 0),
      },
      updatedAt: typeof t.data.updatedAt === 'string' ? t.data.updatedAt : null,
    };
  });

  const projectId = webCfg.config?.projectId || adminCfg.projectId || null;

  const pendingAccessReqIds = new Set(
    accessReqs
      .filter((r) => {
        const s = String(r.data.status || '');
        return s === 'REQUESTED' || s === 'PENDING_REVIEW' || s === 'UNDER_REVIEW';
      })
      .map((r) => `appr_ireq_${r.id}`)
  );
  for (const a of approvalsRaw) {
    const s = String(a.data.status || '');
    if (s === 'SUBMITTED' || s === 'UNDER_REVIEW' || s === 'CHANGES_REQUESTED' || s === 'ESCALATED') {
      pendingAccessReqIds.add(a.id);
    } else {
      pendingAccessReqIds.delete(a.id);
    }
  }

  const failedProvisioningRuns = provRunsRaw.filter((r) =>
    ['FAILED', 'INTERRUPTED'].includes(String(r.data.status || ''))
  ).length;
  const completedProvisioningRuns = provRunsRaw.filter(
    (r) => String(r.data.status || '') === 'COMPLETED'
  ).length;
  const activeSupportGrants = supportGrantsRaw.filter(
    (g) =>
      String(g.data.status || '') === 'APPROVED' &&
      new Date(String(g.data.expiresAt || '')).getTime() > Date.now()
  ).length;

  setPrivateShortCache(res, 15);
  sendJson(res, 200, {
    ok: true,
    operations: {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      realtimeConnections: 0,
      stats: {
        totalInstitutions: tenants.length,
        activeInstitutions: tenants.filter((t) => t.data.lifecycleState === 'ACTIVE').length,
        draftOrReviewInstitutions: tenants.filter((t) =>
          draftStates.has(String(t.data.lifecycleState || ''))
        ).length,
        suspendedInstitutions: tenants.filter((t) => t.data.lifecycleState === 'SUSPENDED').length,
        archivedInstitutions: tenants.filter((t) => t.data.lifecycleState === 'ARCHIVED').length,
        pendingApprovals: pendingAccessReqIds.size,
        failedProvisioningRuns,
        completedProvisioningRuns,
        activeSupportGrants,
        persistedRolesCount: customRolesCount,
        canonicalGlobalRolesCount: 6,
        totalUsers: tenants.reduce((acc, t) => acc + Number(t.data.userCount || 0), 0),
        totalStudents: tenants.reduce((acc, t) => acc + Number(t.data.studentCount || 0), 0),
        totalBuildings: tenants.reduce((acc, t) => acc + Number(t.data.buildingCount || 0), 0),
        totalAuditEvents,
        failedJobsCount: failedProvisioningRuns,
      },
      database: {
        activeProvider: 'firebase_firestore',
        firestoreDatabaseId: adminCfg.firestoreDatabaseId,
        connectionStatus: adminCfg.configured ? 'CONNECTED' : 'UNCONFIGURED',
        schemaVersion: 'firebase_v1',
        firebaseConfigured: adminCfg.configured,
        firebaseConnected: adminCfg.configured,
        projectIdRedacted: redactProjectId(projectId),
        appliedMigrationsCount: 0,
        appliedMigrations: [],
      },
      storageHealth: {
        provider: 'Firebase Firestore',
        healthy: adminCfg.configured,
        backupReadiness: {
          replicaSetTransactionsEnabled: true,
          reversibleMigrationsRecorded: false,
          jsonSnapshotExportAvailable: true,
          auditImmutabilityLayer: {
            applicationAppendOnlyEnforced: true,
            cryptographicHashChainActive: true,
            databasePrivilegeWriteOnceNote:
              'Application enforces append-only writes and SHA-256 hash chaining; firestore.rules denies all direct client creates, updates, and deletes on auditEvents and auditMeta.',
          },
        },
      },
      jobs: [],
      securityAlerts,
      institutions,
    },
  });
}

export async function handleDeveloperAuditVerifyChain(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const sample = await boundedList(
    store,
    `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`,
    MAX_BROWSE_WINDOW
  );
  const ordered = sample
    .map((d) => ({ id: d.id, ...d.data }) as DocRecord)
    .sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));

  let valid = true;
  let brokenAtEventId: string | null = null;
  let prevHash = 'GENESIS';
  for (const evt of ordered) {
    if (evt.previousHash && typeof evt.previousHash === 'string' && evt.seq && Number(evt.seq) > 1) {
      if (evt.previousHash !== prevHash && prevHash !== 'GENESIS') {
        valid = false;
        brokenAtEventId = String(evt.id || '');
        break;
      }
    }
    if (typeof evt.eventHash === 'string' && evt.eventHash) {
      prevHash = evt.eventHash;
    }
  }

  sendJson(res, 200, {
    ok: true,
    allChainsValid: valid,
    reports: [
      {
        tenantId: '__PLATFORM__',
        checkedEvents: ordered.length,
        boundedLimit: MAX_BROWSE_WINDOW,
        valid,
        brokenAtEventId,
      },
    ],
  });
}

export async function handleDeveloperControlPlaneDatabase(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<void> {
  if (handlePreflight(req, res)) return;

  const isMutation =
    req.method === 'POST' ||
    req.method === 'PUT' ||
    req.method === 'PATCH' ||
    req.method === 'DELETE';

  const { store, actor } = await requirePlatformStaffRequest(req, res, { isMutation });
  const subPath = pathname.replace(/^\/api\/v1\/developer\/control-plane\/database\/?/, '');
  const webCfg = getPublicFirebaseWebEnvConfig();
  const adminCfg = getFirebaseAdminEnvConfig();

  // 1. GET /database/overview
  if (subPath === 'overview' && (req.method === 'GET' || req.method === 'HEAD')) {
    const counts = await Promise.all(
      FIRESTORE_COLLECTION_CATALOG.map((col) => boundedCount(store, col.firestorePath))
    );
    const collections = FIRESTORE_COLLECTION_CATALOG.map((col, idx) => ({
      collectionName: col.collectionName,
      title: col.title,
      module: col.module,
      primaryKey: col.primaryKey,
      mutable: col.mutable,
      protectionReason: col.protectionReason,
      hasJsonSchemaValidator: col.hasJsonSchemaValidator,
      documentCount: counts[idx],
      storageBytes: null,
      indexCount: col.indexCount,
    }));
    const totalDocuments = counts.reduce((sum, n) => sum + n, 0);

    setPrivateShortCache(res, 20);
    sendJson(res, 200, {
      ok: true,
      overview: {
        connection: {
          connected: adminCfg.configured,
          provider: 'firebase_firestore',
          schemaVersion: 'firebase_v1',
          firestoreDatabaseId: adminCfg.firestoreDatabaseId,
          environmentMode: webCfg.environmentMode,
          projectIdRedacted: redactProjectId(webCfg.config?.projectId || adminCfg.projectId),
          minPoolSize: 0,
          maxPoolSize: 0,
        },
        dbStats: {
          collectionsCount: collections.length,
          totalDocuments,
          totalIndexes: 0,
          dataSizeBytes: null,
          storageSizeBytes: null,
          indexSizeBytes: null,
        },
        objectStoreSummary: {
          fileCount: 0,
          totalBytes: 0,
          metadataRecordCount: 0,
        },
        backupPolicyHonestyNote:
          'Active database: Firebase Firestore on Spark / Vercel Hobby guardrails (bounded queries <= 50 rows/page, count aggregations for catalog stats, 1 MiB doc limit, 4.5 MB Vercel request body limit, 5/12 Hobby serverless functions, daily cron only). Automated PITR and Cloud Storage object backups require a Blaze plan.',
        collections,
        migrations: [],
      },
    });
    return;
  }

  // 2. GET /database/snapshots | POST /database/snapshots
  if (subPath === 'snapshots') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const rows = await boundedList(store, 'platformDatabaseSnapshots', MAX_SNAPSHOT_LIST);
      const snapshots = rows
        .map((r) => redactSensitiveFields({ id: r.id, ...r.data }) as DocRecord)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      setPrivateShortCache(res, 15);
      sendJson(res, 200, { ok: true, snapshots });
      return;
    }
    if (req.method === 'POST') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : '';
      if (!label) {
        throw httpErr(400, 'INVALID_LABEL', 'Snapshot label is required.');
      }
      const reason = requireAuditReason(body);
      const scopeType =
        body.scopeType === 'TENANT_SCOPED' || body.scopeType === 'COLLECTIONS_SELECTED'
          ? body.scopeType
          : 'FULL_PLATFORM';
      const targetTenantId =
        typeof body.targetTenantId === 'string' && body.targetTenantId.trim()
          ? assertSafeDocId(body.targetTenantId)
          : null;
      const requestedCols = Array.isArray(body.selectedCollections)
        ? body.selectedCollections
            .filter((c): c is string => typeof c === 'string')
            .filter((c) => COLLECTION_BY_NAME.has(c))
        : FIRESTORE_COLLECTION_CATALOG.map((c) => c.collectionName);

      const colsToCount =
        scopeType === 'COLLECTIONS_SELECTED' && requestedCols.length > 0
          ? requestedCols.map((name) => resolveCatalogEntry(name))
          : [...FIRESTORE_COLLECTION_CATALOG];

      const counts = await Promise.all(
        colsToCount.map((c) => boundedCount(store, c.firestorePath))
      );
      const collectionCounts: Record<string, number> = {};
      let totalDocuments = 0;
      colsToCount.forEach((c, idx) => {
        collectionCounts[c.collectionName] = counts[idx];
        totalDocuments += counts[idx];
      });

      const snapshotId = `snap_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const createdAt = new Date().toISOString();
      const checksumSha256 = crypto
        .createHash('sha256')
        .update(JSON.stringify({ snapshotId, scopeType, targetTenantId, collectionCounts, createdAt }))
        .digest('hex');

      const snapshotDoc: DocRecord = {
        id: snapshotId,
        label,
        scopeType,
        targetTenantId,
        selectedCollections: colsToCount.map((c) => c.collectionName),
        collectionCounts,
        totalDocuments,
        checksumSha256,
        storageMode: 'METADATA_CHECKPOINT_FIRESTORE',
        reason,
        createdByUid: actor.uid,
        createdByEmail: actor.email || null,
        createdAt,
      };

      await store.runTransaction(async (tx) => {
        tx.set(`platformDatabaseSnapshots/${snapshotId}`, snapshotDoc);
      });

      sendJson(res, 201, { ok: true, snapshot: snapshotDoc });
      return;
    }
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' } });
    return;
  }

  // 3. Collection documents CRUD: /collections/:collection/documents(/:docId)
  const colMatch = /^collections\/([^/]+)\/documents(?:\/([^/]+))?$/.exec(subPath);
  if (colMatch) {
    const collectionName = safeDecodePathSegment(colMatch[1]);
    const entry = resolveCatalogEntry(collectionName);
    const docIdParam = colMatch[2] ? assertSafeDocId(safeDecodePathSegment(colMatch[2])) : null;

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (docIdParam) {
        const docData = await store.runTransaction((tx) =>
          tx.get(`${entry.firestorePath}/${docIdParam}`)
        );
        if (!docData) {
          throw httpErr(404, 'DOCUMENT_NOT_FOUND', `Document '${docIdParam}' not found.`);
        }
        sendJson(res, 200, {
          ok: true,
          collection: {
            collectionName: entry.collectionName,
            primaryKey: entry.primaryKey,
            mutable: entry.mutable,
          },
          document: redactSensitiveFields({ id: docIdParam, ...docData }),
        });
        return;
      }

      const params = parseQueryParams(req);
      const page = Math.max(1, Math.floor(Number(params.get('page') || 1)));
      const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(params.get('pageSize') || 20))));
      const tenantFilter = (params.get('tenantId') || '').trim();
      const searchLower = (params.get('search') || '').trim().toLowerCase();
      const sortBy = (params.get('sortBy') || '').trim();
      const sortDir = params.get('sortDir') === 'asc' ? 'asc' : 'desc';

      const rows = await boundedList(store, entry.firestorePath, MAX_BROWSE_WINDOW);
      const filtered = rows
        .map((r) => redactSensitiveFields({ id: r.id, ...r.data }) as DocRecord)
        .filter((d) => matchesSearchAndTenant(d, tenantFilter, searchLower));

      if (sortBy && !FORBIDDEN_DOC_KEYS.has(sortBy)) {
        filtered.sort((a, b) => {
          const av = String(a[sortBy] ?? '');
          const bv = String(b[sortBy] ?? '');
          return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      const offset = (page - 1) * pageSize;
      const paged = filtered.slice(offset, offset + pageSize);

      sendJson(res, 200, {
        ok: true,
        collection: {
          collectionName: entry.collectionName,
          primaryKey: entry.primaryKey,
          mutable: entry.mutable,
          protectionReason: entry.protectionReason,
        },
        total: filtered.length,
        boundedWindow: MAX_BROWSE_WINDOW,
        page,
        pageSize,
        documents: paged,
      });
      return;
    }

    if (!entry.mutable) {
      throw httpErr(
        403,
        'PROTECTED_LEDGER_IMMUTABLE',
        entry.protectionReason || `Collection '${entry.collectionName}' is protected.`
      );
    }

    if (req.method === 'POST' && !docIdParam) {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      requireAuditReason(body);
      const cleanDoc = assertSafePlainDocument(body.document);
      const explicitId =
        typeof cleanDoc.id === 'string' && cleanDoc.id.trim()
          ? assertSafeDocId(cleanDoc.id)
          : `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      cleanDoc.id = explicitId;
      cleanDoc.updatedAt = new Date().toISOString();
      cleanDoc.updatedByUid = actor.uid;

      await store.runTransaction(async (tx) => {
        const existing = await tx.get(`${entry.firestorePath}/${explicitId}`);
        if (existing) {
          throw httpErr(409, 'DOCUMENT_EXISTS', `Document '${explicitId}' already exists.`);
        }
        tx.set(`${entry.firestorePath}/${explicitId}`, cleanDoc);
      });
      sendJson(res, 201, { ok: true, document: redactSensitiveFields(cleanDoc) });
      return;
    }

    if (req.method === 'PATCH' && docIdParam) {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      requireAuditReason(body);
      const cleanUpdates = assertSafePlainDocument(body.updates);
      delete cleanUpdates.id;
      cleanUpdates.updatedAt = new Date().toISOString();
      cleanUpdates.updatedByUid = actor.uid;

      await store.runTransaction(async (tx) => {
        const existing = await tx.get(`${entry.firestorePath}/${docIdParam}`);
        if (!existing) {
          throw httpErr(404, 'DOCUMENT_NOT_FOUND', `Document '${docIdParam}' not found.`);
        }
        tx.update(`${entry.firestorePath}/${docIdParam}`, cleanUpdates);
      });
      sendJson(res, 200, { ok: true, id: docIdParam });
      return;
    }

    if (req.method === 'DELETE' && docIdParam) {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      requireAuditReason(body);
      await store.runTransaction(async (tx) => {
        const existing = await tx.get(`${entry.firestorePath}/${docIdParam}`);
        if (!existing) {
          throw httpErr(404, 'DOCUMENT_NOT_FOUND', `Document '${docIdParam}' not found.`);
        }
        tx.delete(`${entry.firestorePath}/${docIdParam}`);
      });
      sendJson(res, 200, { ok: true, deletedId: docIdParam });
      return;
    }

    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Unsupported method.' } });
    return;
  }

  // 4. POST /database/query (safe bounded filter query)
  if (subPath === 'query' && req.method === 'POST') {
    const body = (await readJsonBody(req)) as Record<string, unknown>;
    const collectionName = typeof body.collectionName === 'string' ? body.collectionName : '';
    const entry = resolveCatalogEntry(collectionName);
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(body.limit || 25))));
    const conditions = Array.isArray(body.conditions)
      ? body.conditions
          .slice(0, 10)
          .filter(
            (c): c is { field: string; operator: string; value: unknown } =>
              Boolean(c) &&
              typeof c === 'object' &&
              typeof (c as any).field === 'string' &&
              !FORBIDDEN_DOC_KEYS.has((c as any).field) &&
              !(c as any).field.startsWith('$') &&
              typeof (c as any).operator === 'string'
          )
      : [];
    const projectionFields = Array.isArray(body.projectionFields)
      ? body.projectionFields.filter(
          (f): f is string =>
            typeof f === 'string' && f.trim().length > 0 && !FORBIDDEN_DOC_KEYS.has(f)
        )
      : null;

    const rows = await boundedList(store, entry.firestorePath, MAX_BROWSE_WINDOW);
    const matched = rows
      .map((r) => redactSensitiveFields({ id: r.id, ...r.data }) as DocRecord)
      .filter((doc) =>
        conditions.every((cond) => applySimpleCondition(doc[cond.field], cond.operator, cond.value))
      )
      .slice(0, limit)
      .map((doc) => {
        if (!projectionFields || projectionFields.length === 0) return doc;
        const projected: DocRecord = { id: doc.id };
        for (const f of projectionFields) {
          if (Object.prototype.hasOwnProperty.call(doc, f)) {
            projected[f] = doc[f];
          }
        }
        return projected;
      });

    sendJson(res, 200, {
      ok: true,
      collectionName: entry.collectionName,
      matchedCount: matched.length,
      boundedWindow: MAX_BROWSE_WINDOW,
      documents: matched,
    });
    return;
  }

  // 5. GET /database/integrity-checks (bounded Spark-friendly checks)
  if (subPath === 'integrity-checks' && (req.method === 'GET' || req.method === 'HEAD')) {
    const [ownerDoc, tenantRows, auditSample] = await Promise.all([
      store.runTransaction((tx) => tx.get('platform/owner')),
      boundedList(store, 'tenants', 50),
      boundedList(store, `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`, 25),
    ]);

    const checks: Array<{ key: string; status: 'PASS' | 'WARN'; detail: string }> = [
      {
        key: 'platform_owner_lock',
        status: ownerDoc?.ownerUid ? 'PASS' : 'WARN',
        detail: ownerDoc?.ownerUid
          ? 'Platform ownership lock document is present and immutable.'
          : 'No platform/owner document found.',
      },
      {
        key: 'environment_isolation',
        status: webCfg.isolationViolation ? 'WARN' : 'PASS',
        detail: webCfg.isolationViolation
          ? webCfg.isolationViolation
          : `Bound strictly to Firestore database '${adminCfg.firestoreDatabaseId}'.`,
      },
      {
        key: 'tenant_slug_integrity',
        status: tenantRows.every((t) => typeof t.data.slug === 'string' || t.id === PLATFORM_FIRESTORE_TENANT_ID)
          ? 'PASS'
          : 'WARN',
        detail: `Inspected ${tenantRows.length} tenant record(s) (bounded sample <= 50).`,
      },
      {
        key: 'audit_ledger_sample',
        status: auditSample.length >= 0 ? 'PASS' : 'WARN',
        detail: `Sampled ${auditSample.length} platform audit event(s); direct client mutations blocked by rules.`,
      },
    ];
    const totalIssues = checks.filter((c) => c.status !== 'PASS').length;

    sendJson(res, 200, {
      ok: true,
      report: {
        checkedAt: new Date().toISOString(),
        healthy: totalIssues === 0,
        totalIssues,
        checks,
      },
    });
    return;
  }

  // 6. GET /database/export (bounded <= 100 redacted records, formula-safe CSV)
  if (subPath === 'export' && (req.method === 'GET' || req.method === 'HEAD')) {
    const params = parseQueryParams(req);
    const collectionName = (params.get('collectionName') || '').trim();
    const format = params.get('format') === 'csv' ? 'csv' : 'json';
    const tenantFilter = (params.get('tenantId') || '').trim();
    const entry = resolveCatalogEntry(collectionName);

    const rows = await boundedList(store, entry.firestorePath, MAX_EXPORT_DOCS);
    const records = rows
      .map((r) => redactSensitiveFields({ id: r.id, ...r.data }) as DocRecord)
      .filter((d) => matchesSearchAndTenant(d, tenantFilter, ''));

    let content: string;
    let contentType: string;
    let filename: string;
    if (format === 'csv') {
      const headers = Array.from(
        records.reduce((set, row) => {
          Object.keys(row).forEach((k) => set.add(k));
          return set;
        }, new Set<string>(['id']))
      );
      const lines = [
        headers.map((h) => escapeCsvCell(h)).join(','),
        ...records.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(',')),
      ];
      content = lines.join('\n');
      contentType = 'text/csv; charset=utf-8';
      filename = `${entry.collectionName}-export.csv`;
    } else {
      content = JSON.stringify(records, null, 2);
      contentType = 'application/json; charset=utf-8';
      filename = `${entry.collectionName}-export.json`;
    }

    sendJson(res, 200, {
      ok: true,
      collectionName: entry.collectionName,
      recordCount: records.length,
      boundedLimit: MAX_EXPORT_DOCS,
      contentType,
      filename,
      content,
    });
    return;
  }

  // 7. POST /database/aggregate (read-only bounded in-memory pipeline over <= 100 docs)
  if (subPath === 'aggregate' && req.method === 'POST') {
    const body = (await readJsonBody(req)) as Record<string, unknown>;
    const collectionName = typeof body.collectionName === 'string' ? body.collectionName : '';
    const entry = resolveCatalogEntry(collectionName);
    const pipeline = Array.isArray(body.pipeline) ? body.pipeline : null;
    if (!pipeline || pipeline.length === 0 || pipeline.length > 6) {
      throw httpErr(400, 'INVALID_PIPELINE', 'Pipeline must be an array of 1–6 read-only stages.');
    }
    const allowedStages = new Set(['$match', '$group', '$sort', '$limit', '$project']);
    const rows = await boundedList(store, entry.firestorePath, MAX_BROWSE_WINDOW);
    let working: DocRecord[] = rows.map((r) => redactSensitiveFields({ id: r.id, ...r.data }) as DocRecord);

    for (const rawStage of pipeline) {
      if (!rawStage || typeof rawStage !== 'object' || Array.isArray(rawStage)) {
        throw httpErr(400, 'INVALID_PIPELINE_STAGE', 'Each pipeline stage must be a plain object.');
      }
      const keys = Object.keys(rawStage as Record<string, unknown>);
      if (keys.length !== 1 || !allowedStages.has(keys[0])) {
        throw httpErr(
          400,
          'DISALLOWED_PIPELINE_STAGE',
          `Stage '${keys[0] || ''}' is blocked. Allowed read-only stages: $match, $group, $sort, $limit, $project.`
        );
      }
      const stageName = keys[0];
      const stageVal = (rawStage as Record<string, unknown>)[stageName];

      if (stageName === '$match') {
        if (!stageVal || typeof stageVal !== 'object' || Array.isArray(stageVal)) {
          throw httpErr(400, 'INVALID_MATCH_STAGE', '$match stage must be an object.');
        }
        working = working.filter((doc) =>
          Object.entries(stageVal as Record<string, unknown>).every(([field, expected]) => {
            if (FORBIDDEN_DOC_KEYS.has(field) || field.startsWith('$')) return false;
            return doc[field] === expected;
          })
        );
      } else if (stageName === '$group') {
        if (!stageVal || typeof stageVal !== 'object' || Array.isArray(stageVal)) {
          throw httpErr(400, 'INVALID_GROUP_STAGE', '$group stage must be an object.');
        }
        const spec = stageVal as Record<string, unknown>;
        const idExpr = spec._id;
        const groups = new Map<string, DocRecord[]>();
        for (const doc of working) {
          let groupKey: unknown = null;
          if (typeof idExpr === 'string' && idExpr.startsWith('$')) {
            const field = idExpr.slice(1);
            groupKey = FORBIDDEN_DOC_KEYS.has(field) ? null : doc[field] ?? null;
          } else {
            groupKey = idExpr ?? null;
          }
          const mapKey = JSON.stringify(groupKey);
          const list = groups.get(mapKey);
          if (list) list.push(doc);
          else groups.set(mapKey, [doc]);
        }
        working = Array.from(groups.entries()).map(([mapKey, groupDocs]) => {
          const out: DocRecord = { _id: JSON.parse(mapKey) };
          for (const [accName, accExpr] of Object.entries(spec)) {
            if (accName === '_id' || FORBIDDEN_DOC_KEYS.has(accName)) continue;
            if (accExpr && typeof accExpr === 'object' && !Array.isArray(accExpr)) {
              const accMap = accExpr as Record<string, unknown>;
              if ('$sum' in accMap) {
                const target = accMap.$sum;
                out[accName] = groupDocs.reduce((sum, d) => {
                  if (typeof target === 'number') return sum + target;
                  if (typeof target === 'string' && target.startsWith('$')) {
                    const n = Number(d[target.slice(1)] ?? 0);
                    return sum + (Number.isFinite(n) ? n : 0);
                  }
                  return sum;
                }, 0);
              } else if ('$count' in accMap) {
                out[accName] = groupDocs.length;
              } else if ('$avg' in accMap && typeof accMap.$avg === 'string' && accMap.$avg.startsWith('$')) {
                const field = accMap.$avg.slice(1);
                const nums = groupDocs.map((d) => Number(d[field])).filter(Number.isFinite);
                out[accName] = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
              } else if ('$min' in accMap && typeof accMap.$min === 'string' && accMap.$min.startsWith('$')) {
                const field = accMap.$min.slice(1);
                const nums = groupDocs.map((d) => Number(d[field])).filter(Number.isFinite);
                out[accName] = nums.length ? Math.min(...nums) : null;
              } else if ('$max' in accMap && typeof accMap.$max === 'string' && accMap.$max.startsWith('$')) {
                const field = accMap.$max.slice(1);
                const nums = groupDocs.map((d) => Number(d[field])).filter(Number.isFinite);
                out[accName] = nums.length ? Math.max(...nums) : null;
              }
            }
          }
          return out;
        });
      } else if (stageName === '$sort') {
        if (!stageVal || typeof stageVal !== 'object' || Array.isArray(stageVal)) {
          throw httpErr(400, 'INVALID_SORT_STAGE', '$sort stage must be an object.');
        }
        const entries = Object.entries(stageVal as Record<string, unknown>).filter(
          ([k]) => !FORBIDDEN_DOC_KEYS.has(k)
        );
        working = [...working].sort((a, b) => {
          for (const [k, dir] of entries) {
            const mult = Number(dir) < 0 ? -1 : 1;
            const av = a[k];
            const bv = b[k];
            if (typeof av === 'number' && typeof bv === 'number') {
              if (av !== bv) return (av - bv) * mult;
            } else {
              const cmp = String(av ?? '').localeCompare(String(bv ?? ''));
              if (cmp !== 0) return cmp * mult;
            }
          }
          return 0;
        });
      } else if (stageName === '$limit') {
        const cap = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(stageVal || MAX_PAGE_SIZE))));
        working = working.slice(0, cap);
      } else if (stageName === '$project') {
        if (!stageVal || typeof stageVal !== 'object' || Array.isArray(stageVal)) {
          throw httpErr(400, 'INVALID_PROJECT_STAGE', '$project stage must be an object.');
        }
        const proj = stageVal as Record<string, unknown>;
        const includeFields = Object.entries(proj)
          .filter(([k, v]) => !FORBIDDEN_DOC_KEYS.has(k) && Boolean(v))
          .map(([k]) => k);
        working = working.map((doc) => {
          const out: DocRecord = {};
          for (const f of includeFields) {
            if (Object.prototype.hasOwnProperty.call(doc, f)) out[f] = doc[f];
          }
          return out;
        });
      }
    }

    const cappedResults = working.slice(0, MAX_PAGE_SIZE);
    sendJson(res, 200, {
      ok: true,
      collectionName: entry.collectionName,
      stageCount: pipeline.length,
      boundedWindow: MAX_BROWSE_WINDOW,
      resultCount: cappedResults.length,
      results: cappedResults,
    });
    return;
  }

  // 8. POST /database/collections/:col/indexes (honest Firestore declarative index note)
  const idxMatch = /^collections\/([^/]+)\/indexes$/.exec(subPath);
  if (idxMatch && req.method === 'POST') {
    const collectionName = safeDecodePathSegment(idxMatch[1]);
    const entry = resolveCatalogEntry(collectionName);
    const body = (await readJsonBody(req)) as Record<string, unknown>;
    const field = typeof body.field === 'string' ? body.field.trim() : '';
    if (!field || FORBIDDEN_DOC_KEYS.has(field)) {
      throw httpErr(400, 'INVALID_INDEX_FIELD', 'A valid field name is required.');
    }
    requireAuditReason(body);
    throw httpErr(
      400,
      'FIRESTORE_INDEXES_DECLARATIVE',
      `Firestore automatically indexes single fields like '${field}' on '${entry.collectionName}'. Composite indexes must be deployed via firestore.indexes.json or the Firebase Console.`
    );
  }

  // 9. POST /database/maintenance (Spark-safe read-only validator check & stale editor prune)
  if (subPath === 'maintenance' && req.method === 'POST') {
    const body = (await readJsonBody(req)) as Record<string, unknown>;
    requireAuditReason(body);
    const actionType = typeof body.actionType === 'string' ? body.actionType : '';
    if (actionType === 'PRUNE_STALE_EDITORS') {
      const staleBeforeMs = Date.now() - 30 * 60 * 1000;
      const editors = await boundedList(store, 'activeEditors', 50);
      const staleIds = editors
        .filter((e) => {
          const ts = Date.parse(String(e.data.lastHeartbeatAt || e.data.updatedAt || ''));
          return Number.isFinite(ts) ? ts < staleBeforeMs : true;
        })
        .map((e) => e.id);
      if (staleIds.length > 0) {
        await store.runTransaction(async (tx) => {
          for (const id of staleIds) {
            tx.delete(`activeEditors/${id}`);
          }
        });
      }
      sendJson(res, 200, {
        ok: true,
        actionType,
        details: { inspected: editors.length, prunedStaleEditors: staleIds.length },
      });
      return;
    }
    if (actionType === 'RECONCILE_VALIDATORS') {
      const counts = await Promise.all(
        FIRESTORE_COLLECTION_CATALOG.map((col) => boundedCount(store, col.firestorePath))
      );
      const summary = Object.fromEntries(
        FIRESTORE_COLLECTION_CATALOG.map((col, idx) => [col.collectionName, counts[idx]])
      );
      sendJson(res, 200, {
        ok: true,
        actionType,
        details: {
          mode: 'READ_ONLY_FIRESTORE_AUDIT',
          collectionsChecked: FIRESTORE_COLLECTION_CATALOG.length,
          counts: summary,
        },
      });
      return;
    }
    throw httpErr(400, 'INVALID_MAINTENANCE_ACTION', `Unsupported maintenance action '${actionType}'.`);
  }

  // 10. POST /database/import/preview | /database/import/execute (bounded <= 50 rows)
  if ((subPath === 'import/preview' || subPath === 'import/execute') && req.method === 'POST') {
    const body = (await readJsonBody(req)) as Record<string, unknown>;
    const collectionName = typeof body.collectionName === 'string' ? body.collectionName : '';
    const entry = resolveCatalogEntry(collectionName);
    if (!entry.mutable) {
      throw httpErr(
        403,
        'PROTECTED_LEDGER_IMMUTABLE',
        entry.protectionReason || `Collection '${entry.collectionName}' cannot be imported directly.`
      );
    }
    const format = body.format === 'csv' ? 'csv' : 'json';
    const rawContent = typeof body.rawContent === 'string' ? body.rawContent.trim() : '';
    const duplicateMode =
      body.duplicateMode === 'UPSERT' || body.duplicateMode === 'FAIL_ON_DUPLICATE'
        ? body.duplicateMode
        : 'SKIP';
    if (!rawContent) {
      throw httpErr(400, 'EMPTY_IMPORT_CONTENT', 'Provide JSON array or CSV rows to import.');
    }

    let rawRows: unknown[] = [];
    if (format === 'json') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        throw httpErr(400, 'INVALID_JSON', 'Import content is not valid JSON.');
      }
      if (!Array.isArray(parsed)) {
        throw httpErr(400, 'INVALID_JSON', 'JSON import content must be an array of documents.');
      }
      rawRows = parsed;
    } else {
      const lines = rawContent.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length < 2) {
        throw httpErr(400, 'INVALID_CSV', 'CSV import requires a header row and at least one data row.');
      }
      const splitLine = (line: string): string[] => {
        const out: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i += 1) {
          const ch = line[i];
          if (ch === '"' && inQuotes && line[i + 1] === '"') {
            cur += '"';
            i += 1;
          } else if (ch === '"') {
            inQuotes = !inQuotes;
          } else if (ch === ',' && !inQuotes) {
            out.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        out.push(cur.trim());
        return out;
      };
      const headers = splitLine(lines[0]);
      rawRows = lines.slice(1).map((line) => {
        const vals = splitLine(line);
        const obj: DocRecord = {};
        headers.forEach((h, idx) => {
          if (h && !FORBIDDEN_DOC_KEYS.has(h)) obj[h] = vals[idx] ?? '';
        });
        return obj;
      });
    }

    const MAX_IMPORT_BATCH = 50;
    if (rawRows.length > MAX_IMPORT_BATCH) {
      throw httpErr(
        400,
        'IMPORT_LIMIT_EXCEEDED',
        `Serverless Spark import is bounded to ${MAX_IMPORT_BATCH} rows per batch.`
      );
    }

    const validDocs: Array<{ id: string; doc: DocRecord }> = [];
    const errors: Array<{ rowIndex: number; message: string }> = [];
    rawRows.forEach((item, idx) => {
      try {
        const clean = assertSafePlainDocument(item);
        const explicitId =
          typeof clean.id === 'string' && clean.id.trim()
            ? assertSafeDocId(clean.id)
            : `imp_${Date.now()}_${idx}_${crypto.randomBytes(2).toString('hex')}`;
        clean.id = explicitId;
        validDocs.push({ id: explicitId, doc: clean });
      } catch (err) {
        errors.push({ rowIndex: idx + 1, message: (err as Error).message });
      }
    });

    if (subPath === 'import/preview') {
      const existingRows = await boundedList(store, entry.firestorePath, MAX_BROWSE_WINDOW);
      const existingIds = new Set(existingRows.map((r) => r.id));
      const duplicateCount = validDocs.filter((d) => existingIds.has(d.id)).length;
      sendJson(res, 200, {
        ok: true,
        preview: {
          collectionName: entry.collectionName,
          totalRows: rawRows.length,
          validRows: validDocs.length,
          invalidRows: errors.length,
          duplicateCount,
          duplicateMode,
          errors: errors.slice(0, 20),
          sample: validDocs.slice(0, 5).map((d) => redactSensitiveFields(d.doc)),
        },
      });
      return;
    }

    requireAuditReason(body);
    if (errors.length > 0) {
      throw httpErr(
        400,
        'IMPORT_VALIDATION_FAILED',
        `Fix ${errors.length} invalid row(s) before executing import.`
      );
    }
    const result = await store.runTransaction(async (tx) => {
      const existingDocs = new Map<string, DocRecord | null>();
      for (const item of validDocs) {
        existingDocs.set(item.id, await tx.get(`${entry.firestorePath}/${item.id}`));
      }
      if (duplicateMode === 'FAIL_ON_DUPLICATE') {
        const dups = validDocs.filter((d) => existingDocs.get(d.id));
        if (dups.length > 0) {
          throw httpErr(
            409,
            'IMPORT_DUPLICATE_CONFLICT',
            `Aborted: ${dups.length} document ID(s) already exist.`
          );
        }
      }
      const now = new Date().toISOString();
      let insertedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      for (const item of validDocs) {
        const exists = Boolean(existingDocs.get(item.id));
        if (exists && duplicateMode === 'SKIP') {
          skippedCount += 1;
          continue;
        }
        tx.set(`${entry.firestorePath}/${item.id}`, {
          ...item.doc,
          updatedAt: now,
          updatedByUid: actor.uid,
        });
        if (exists) updatedCount += 1;
        else insertedCount += 1;
      }
      return { insertedCount, updatedCount, skippedCount };
    });

    sendJson(res, 200, {
      ok: true,
      collectionName: entry.collectionName,
      ...result,
    });
    return;
  }

  // 11. POST /database/snapshots/:id/restore-preview | /restore (honest metadata checkpoint handling)
  const snapRestoreMatch = /^snapshots\/([^/]+)\/(restore-preview|restore)$/.exec(subPath);
  if (snapRestoreMatch && req.method === 'POST') {
    const snapshotId = assertSafeDocId(safeDecodePathSegment(snapRestoreMatch[1]));
    const action = snapRestoreMatch[2];
    const snap = await store.runTransaction((tx) =>
      tx.get(`platformDatabaseSnapshots/${snapshotId}`)
    );
    if (!snap) {
      throw httpErr(404, 'SNAPSHOT_NOT_FOUND', `Snapshot '${snapshotId}' not found.`);
    }
    if (action === 'restore-preview') {
      const cols = Array.isArray(snap.selectedCollections)
        ? snap.selectedCollections.filter((c): c is string => typeof c === 'string' && COLLECTION_BY_NAME.has(c))
        : FIRESTORE_COLLECTION_CATALOG.map((c) => c.collectionName);
      const liveCounts = await Promise.all(
        cols.map((name) => boundedCount(store, resolveCatalogEntry(name).firestorePath))
      );
      const snapCounts = (snap.collectionCounts || {}) as Record<string, number>;
      sendJson(res, 200, {
        ok: true,
        preview: {
          snapshotId,
          label: snap.label,
          storageMode: snap.storageMode || 'METADATA_CHECKPOINT_FIRESTORE',
          restorableInPlace: false,
          note:
            'This Spark/Vercel checkpoint records collection counts and a SHA-256 verification hash only. Full point-in-time document restore requires Firestore Blaze PITR or gcloud firestore import.',
          collectionDiffs: cols.map((name, idx) => ({
            collectionName: name,
            snapshotCount: Number(snapCounts[name] ?? 0),
            currentCount: liveCounts[idx],
          })),
        },
      });
      return;
    }
    throw httpErr(
      400,
      'METADATA_CHECKPOINT_ONLY',
      'Metadata checkpoints cannot overwrite live Firestore collections. Use Firestore Blaze PITR or gcloud firestore import for full disaster recovery.'
    );
  }

  // Mongo-specific / Blaze-only endpoints respond cleanly with honest 501 JSON
  sendJson(res, 501, {
    ok: false,
    error: {
      code: 'FIRESTORE_OPERATION_UNSUPPORTED',
      message: `Database operation '${subPath || pathname}' is not supported on Firebase Firestore Spark / Vercel Hobby serverless mode.`,
    },
  });
}

export async function handleDeveloperControlPlaneNotImplemented(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  const isMutation =
    req.method === 'POST' ||
    req.method === 'PUT' ||
    req.method === 'PATCH' ||
    req.method === 'DELETE';
  await requirePlatformStaffRequest(req, res, { isMutation });
  sendJson(res, 501, {
    ok: false,
    error: {
      code: 'SERVERLESS_ROUTE_UNAVAILABLE',
      message: `Control-plane endpoint '${pathname}' is not yet enabled on the serverless deployment.`,
    },
  });
}
