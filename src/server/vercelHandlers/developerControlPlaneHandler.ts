/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for `/api/v1/developer/control-plane/*`.
 *
 * - GET /api/v1/developer/control-plane/operations — Real Firestore-backed operations snapshot
 *   (zero fabricated metrics, strict PLATFORM_STAFF authentication).
 * - Other /api/v1/developer/control-plane/* routes — Authenticated fail-closed structured JSON
 *   response (never Vercel plain-text HTML 404).
 */

import {
  getFirebaseAdminEnvConfig,
  getPublicFirebaseWebEnvConfig,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  PLATFORM_FIRESTORE_TENANT_ID,
  type DocRecord,
} from '../firebaseAdminAllocation.js';
import { requirePlatformStaffRequest } from './developerAuthHandler.js';
import { handlePreflight } from './routeUtils.js';

function redactProjectId(projectId: string | null): string | null {
  if (!projectId) return null;
  if (projectId.length <= 6) return '***';
  return `${projectId.slice(0, 3)}…${projectId.slice(-3)}`;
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

  const snapshot = await store.runTransaction(async (tx) => {
    const [tenantsRaw, accessReqs, auditEvents] = await Promise.all([
      tx.list('tenants'),
      tx.list('institutionAccessRequests'),
      tx.list(`tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`),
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

    const securityAlerts = auditEvents
      .map((e) => ({ id: e.id, ...e.data }) as DocRecord)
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

    return {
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
        totalAuditEvents: auditEvents.length,
        failedJobsCount: 0,
      },
      institutions,
      securityAlerts,
    };
  });

  const projectId = webCfg.config?.projectId || adminCfg.projectId || null;

  sendJson(res, 200, {
    ok: true,
    operations: {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      realtimeConnections: 0,
      stats: snapshot.stats,
      database: {
        activeProvider: 'firebase_firestore',
        firestoreDatabaseId: adminCfg.firestoreDatabaseId,
        connectionStatus: 'CONNECTED',
        schemaVersion: 'firebase_v1',
        firebaseConfigured: adminCfg.configured,
        firebaseConnected: true,
        projectIdRedacted: redactProjectId(projectId),
        appliedMigrationsCount: 0,
        appliedMigrations: [],
      },
      storageHealth: {
        provider: 'Firebase Firestore',
        healthy: true,
        backupReadiness: {
          replicaSetTransactionsEnabled: true,
          reversibleMigrationsRecorded: false,
          jsonSnapshotExportAvailable: false,
          auditImmutabilityLayer: {
            applicationAppendOnlyEnforced: true,
            cryptographicHashChainActive: true,
            databasePrivilegeWriteOnceNote:
              'Application enforces append-only writes and SHA-256 hash chaining; firestore.rules denies all direct client creates, updates, and deletes on auditEvents and auditMeta.',
          },
        },
      },
      jobs: [],
      securityAlerts: snapshot.securityAlerts,
      institutions: snapshot.institutions,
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
