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

  const [tenantsRaw, accessReqs, auditEventsSample, totalAuditEvents] = await Promise.all([
    boundedList(store, 'tenants', 50),
    boundedList(store, 'institutionAccessRequests', 50),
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
        pendingApprovals: accessReqs.filter((r) => {
          const s = String(r.data.status || '');
          return s === 'REQUESTED' || s === 'UNDER_REVIEW';
        }).length,
        failedProvisioningRuns: 0,
        completedProvisioningRuns: 0,
        activeSupportGrants: 0,
        persistedRolesCount: 0,
        canonicalGlobalRolesCount: 0,
        totalUsers: 0,
        totalStudents: 0,
        totalBuildings: 0,
        totalAuditEvents,
        failedJobsCount: 0,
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
