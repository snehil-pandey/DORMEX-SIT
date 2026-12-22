/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * First-Class Database Administration API Router (/api/v1/developer/control-plane/database/*).
 *
 * Security & Governance Guarantees:
 * - Requires strict `__PLATFORM__` staff session (`requirePlatformDeveloperSession`) PLUS
 *   granular `PermissionKey` authorization (`requirePlatformPermission`).
 * - Redacts sensitive credential/session/token/payload fields across list, detail, query,
 *   aggregation, and export responses.
 * - Rejects direct mutations on protected ledger/security collections (`403 PROTECTED_LEDGER_IMMUTABLE`).
 * - Blocks NoSQL injection operators (`$where`, `$function`, `$out`, `$merge`, `$lookup`, etc.).
 * - Requires explicit audit reason + confirmation token for destructive restores, with automatic
 *   pre-restore safeguard checkpoints.
 */

import type { Express, NextFunction, Request, Response } from 'express';
import { appendAuditEvent, DomainRuleError } from '../domain/auditChain';
import {
  createApplicationSnapshot,
  createCollectionIndex,
  createDatabaseDocument,
  DATABASE_COLLECTION_CATALOG,
  deleteDatabaseDocument,
  executeDatabaseImport,
  executeReadOnlyAggregation,
  executeSafeCollectionQuery,
  exportDatabaseCollectionSlice,
  getCollectionDocumentDetail,
  getDatabaseOverview,
  listApplicationSnapshots,
  listCollectionDocuments,
  previewDatabaseImport,
  previewSnapshotRestore,
  restoreApplicationSnapshot,
  runDatabaseMaintenanceAction,
  runDataIntegrityChecks,
  updateDatabaseDocument,
} from '../domain/databaseAdminEngine';
import { DistributedJobQueueService } from '../domain/jobQueue';
import { DurableTransactionalRepository } from '../domain/repository';
import { PLATFORM_DEVELOPER_USER_ID, PLATFORM_TENANT_ID } from '../domain/sessionAuth';
import { AuthenticatedSessionInfo, PermissionKey } from '../domain/types';

export type PlatformAuthedRequest = Request & {
  authSession?: AuthenticatedSessionInfo;
  correlationId?: string;
};

/**
 * Granular Platform Staff RBAC middleware.
 * Checks that the authenticated `__PLATFORM__` staff principal holds ALL (or ANY when `mode === 'ANY'`)
 * of the specified granular `PermissionKey`s inside `auth.effectivePermissions`.
 */
export function requirePlatformPermission(
  requiredPermissions: PermissionKey[],
  repository: DurableTransactionalRepository,
  mode: 'ALL' | 'ANY' = 'ALL'
) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = (req as PlatformAuthedRequest).authSession;
    if (!auth || !auth.authenticated) {
      next(new DomainRuleError('AUTHENTICATION_REQUIRED', 'Platform staff authentication is required.', 401));
      return;
    }
    if (auth.user.tenantId !== PLATFORM_TENANT_ID || auth.user.canonicalRole !== 'DEVELOPER_OBSERVER') {
      next(
        new DomainRuleError(
          'DEVELOPER_TRUST_BOUNDARY_REQUIRED',
          'Platform staff identity in __PLATFORM__ boundary is required.',
          403
        )
      );
      return;
    }

    const granted = new Set<string>(auth.effectivePermissions || []);
    const satisfied =
      requiredPermissions.length === 0 ||
      (mode === 'ANY'
        ? requiredPermissions.some((p) => granted.has(p))
        : requiredPermissions.every((p) => granted.has(p)));

    if (!satisfied) {
      // Append security denial audit asynchronously without blocking response
      repository
        .executeTransaction('PLATFORM_PERMISSION_DENIED_AUDIT', {}, (draft) => {
          appendAuditEvent(draft, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'SECURITY_EVENT',
            actorUserId: auth.user.id,
            actorName: auth.user.name,
            actorRole: auth.user.canonicalRole,
            actingAuthority: 'PLATFORM_RBAC_GUARD',
            action: 'PLATFORM_PERMISSION_DENIED',
            targetResource: req.originalUrl,
            organizationalScope: PLATFORM_TENANT_ID,
            outcome: 'DENIED',
            reason: `Missing required platform permission(s): ${requiredPermissions.join(', ')}`,
            correlationId: (req as PlatformAuthedRequest).correlationId || '',
            beforeStateRedacted: null,
            afterStateRedacted: null,
          });
        })
        .catch(() => {});

      next(
        new DomainRuleError(
          'INSUFFICIENT_PLATFORM_PERMISSION',
          `Forbidden: Missing required platform permission (${requiredPermissions.join(', ')}).`,
          403
        )
      );
      return;
    }

    next();
  };
}

export function registerDatabaseAdminRoutes(deps: {
  app: Express;
  repository: DurableTransactionalRepository;
  jobQueue?: DistributedJobQueueService;
  requirePlatformDeveloperSession: (req: Request, res: Response, next: NextFunction) => void;
}): void {
  const { app, repository, jobQueue, requirePlatformDeveloperSession } = deps;

  // 1. Database Overview (Atlas stats, pool diagnostics, migrations, GridFS, collections)
  app.get(
    '/api/v1/developer/control-plane/database/overview',
    requirePlatformDeveloperSession,
    requirePlatformPermission(
      ['platform.database.overview.read', 'platform.database.collections.read'],
      repository,
      'ANY'
    ),
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const overview = await getDatabaseOverview({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          appliedMigrations: repository.getAppliedMigrations(),
          jobQueue,
        });
        res.json({ ok: true, overview });
      } catch (err) {
        next(err);
      }
    }
  );

  // 2. Collection Catalog
  app.get(
    '/api/v1/developer/control-plane/database/collections',
    requirePlatformDeveloperSession,
    requirePlatformPermission(
      ['platform.database.collections.read', 'platform.database.overview.read'],
      repository,
      'ANY'
    ),
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const overview = await getDatabaseOverview({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          appliedMigrations: repository.getAppliedMigrations(),
          jobQueue,
        });
        res.json({
          ok: true,
          catalog: DATABASE_COLLECTION_CATALOG,
          collections: overview.collections,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // 3. Collection Documents Explorer (Paginated + Search + Sort + Tenant Filter + Redaction)
  app.get(
    '/api/v1/developer/control-plane/database/collections/:collectionName/documents',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.documents.read'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await listCollectionDocuments({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          collectionName: req.params.collectionName,
          tenantId: req.query.tenantId ? String(req.query.tenantId) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          sortBy: req.query.sortBy ? String(req.query.sortBy) : undefined,
          sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
          page: req.query.page ? Number(req.query.page) : 1,
          pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  // 4. Single Document Inspector (Redacted)
  app.get(
    '/api/v1/developer/control-plane/database/collections/:collectionName/documents/:documentId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.documents.read'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const document = await getCollectionDocumentDetail({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          collectionName: req.params.collectionName,
          documentId: req.params.documentId,
        });
        res.json({ ok: true, document });
      } catch (err) {
        next(err);
      }
    }
  );

  // 5. Create Schema-Validated Document (Blocked on protected ledgers)
  app.post(
    '/api/v1/developer/control-plane/database/collections/:collectionName/documents',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.documents.create'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { document, reason } = req.body || {};
        if (!document || typeof document !== 'object' || Array.isArray(document)) {
          throw new DomainRuleError('VALIDATION_ERROR', 'Request body must include a valid document object.', 400);
        }
        const created = await createDatabaseDocument({
          repository,
          collectionName: req.params.collectionName,
          document: document as Record<string, unknown>,
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.status(201).json({ ok: true, document: created });
      } catch (err) {
        next(err);
      }
    }
  );

  // 6. Update Mutable Document (Blocked on protected ledgers & cross-tenant moves)
  app.patch(
    '/api/v1/developer/control-plane/database/collections/:collectionName/documents/:documentId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.documents.update'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { updates, reason } = req.body || {};
        if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
          throw new DomainRuleError('VALIDATION_ERROR', 'Request body must include an updates object.', 400);
        }
        const updated = await updateDatabaseDocument({
          repository,
          collectionName: req.params.collectionName,
          documentId: req.params.documentId,
          updates: updates as Record<string, unknown>,
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.json({ ok: true, document: updated });
      } catch (err) {
        next(err);
      }
    }
  );

  // 7. Delete Mutable Document (Blocked on protected ledgers, occupied seats/rooms, last owners)
  app.delete(
    '/api/v1/developer/control-plane/database/collections/:collectionName/documents/:documentId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.documents.delete'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const reason = String(req.body?.reason || req.query.reason || '');
        const deleted = await deleteDatabaseDocument({
          repository,
          collectionName: req.params.collectionName,
          documentId: req.params.documentId,
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason,
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.json({ ok: true, ...deleted });
      } catch (err) {
        next(err);
      }
    }
  );

  // 8. Safe Structured Query Workbench
  app.post(
    '/api/v1/developer/control-plane/database/query',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.query.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { collectionName, conditions, projectionFields, sortBy, sortDir, limit } = req.body || {};
        const result = await executeSafeCollectionQuery({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          collectionName: String(collectionName || ''),
          conditions: Array.isArray(conditions) ? conditions : [],
          projectionFields: Array.isArray(projectionFields) ? projectionFields : undefined,
          sortBy: sortBy ? String(sortBy) : undefined,
          sortDir: sortDir === 'asc' ? 'asc' : 'desc',
          limit: limit ? Number(limit) : 50,
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  // 9. Read-Only Bounded Aggregation Workbench
  app.post(
    '/api/v1/developer/control-plane/database/aggregate',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.aggregate.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { collectionName, pipeline } = req.body || {};
        const result = await executeReadOnlyAggregation({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          collectionName: String(collectionName || ''),
          pipeline: Array.isArray(pipeline) ? pipeline : [],
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  // 10. Create Safe Index on Collection
  app.post(
    '/api/v1/developer/control-plane/database/collections/:collectionName/indexes',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.indexes.manage'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { field, direction, unique, reason } = req.body || {};
        const created = await createCollectionIndex({
          mongoAdapter: repository.getMongoAdapter(),
          repository,
          collectionName: req.params.collectionName,
          field: String(field || ''),
          direction: Number(direction) === -1 ? -1 : 1,
          unique: Boolean(unique),
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.status(201).json({ ok: true, ...created });
      } catch (err) {
        next(err);
      }
    }
  );

  // 11. Data Integrity & Orphan Scanner
  app.get(
    '/api/v1/developer/control-plane/database/integrity-checks',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.integrity.read'], repository),
    (_req: Request, res: Response, next: NextFunction) => {
      try {
        const report = runDataIntegrityChecks(repository.getStateSnapshot());
        res.json({ ok: true, report });
      } catch (err) {
        next(err);
      }
    }
  );

  // 12. Controlled Database Maintenance Actions
  app.post(
    '/api/v1/developer/control-plane/database/maintenance',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.maintenance.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { actionType, reason } = req.body || {};
        const outcome = await runDatabaseMaintenanceAction({
          repository,
          mongoAdapter: repository.getMongoAdapter(),
          actionType: actionType === 'RECONCILE_VALIDATORS' ? 'RECONCILE_VALIDATORS' : 'PRUNE_STALE_EDITORS',
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.json({ ok: true, ...outcome });
      } catch (err) {
        next(err);
      }
    }
  );

  // 13. Redacted Slice Export (JSON / CSV)
  app.get(
    '/api/v1/developer/control-plane/database/export',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.export.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const collectionName = String(req.query.collectionName || '');
        const format = String(req.query.format || 'json').toLowerCase() === 'csv' ? 'csv' : 'json';
        const tenantId = req.query.tenantId ? String(req.query.tenantId) : undefined;
        const exported = await exportDatabaseCollectionSlice({
          mongoAdapter: repository.getMongoAdapter(),
          state: repository.getStateSnapshot(),
          collectionName,
          tenantId,
          format,
        });
        res.json({ ok: true, ...exported });
      } catch (err) {
        next(err);
      }
    }
  );

  // 14. Import Preview & Execute
  app.post(
    '/api/v1/developer/control-plane/database/import/preview',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.import.execute'], repository),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { collectionName, format, rawContent, fieldMapping, duplicateMode } = req.body || {};
        const preview = previewDatabaseImport({
          state: repository.getStateSnapshot(),
          collectionName: String(collectionName || ''),
          format: String(format || 'json').toLowerCase() === 'csv' ? 'csv' : 'json',
          rawContent: String(rawContent || ''),
          fieldMapping: fieldMapping && typeof fieldMapping === 'object' ? fieldMapping : undefined,
          duplicateMode,
        });
        res.json({ ok: true, preview });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/database/import/execute',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.import.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { collectionName, format, rawContent, fieldMapping, duplicateMode, reason } = req.body || {};
        const result = await executeDatabaseImport({
          repository,
          collectionName: String(collectionName || ''),
          format: String(format || 'json').toLowerCase() === 'csv' ? 'csv' : 'json',
          rawContent: String(rawContent || ''),
          fieldMapping: fieldMapping && typeof fieldMapping === 'object' ? fieldMapping : undefined,
          duplicateMode,
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  // 15. Verified Application Snapshots & Safeguard Restore
  app.get(
    '/api/v1/developer/control-plane/database/snapshots',
    requirePlatformDeveloperSession,
    requirePlatformPermission(
      ['platform.database.overview.read', 'platform.database.backup.create'],
      repository,
      'ANY'
    ),
    (_req: Request, res: Response) => {
      const snapshots = listApplicationSnapshots(repository.getStateSnapshot());
      res.json({ ok: true, snapshots });
    }
  );

  app.post(
    '/api/v1/developer/control-plane/database/snapshots',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.backup.create'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { label, scopeType, targetTenantId, selectedCollections, reason } = req.body || {};
        const snapshot = await createApplicationSnapshot({
          repository,
          label: String(label || ''),
          scopeType,
          targetTenantId: targetTenantId ? String(targetTenantId) : null,
          selectedCollections: Array.isArray(selectedCollections) ? selectedCollections : undefined,
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.status(201).json({ ok: true, snapshot });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/database/snapshots/:snapshotId/restore-preview',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.restore.execute'], repository),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const preview = previewSnapshotRestore(repository.getStateSnapshot(), req.params.snapshotId);
        res.json({ ok: true, preview });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/database/snapshots/:snapshotId/restore',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.database.restore.execute'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as PlatformAuthedRequest).authSession!;
        const { confirmRestoreToken, reason } = req.body || {};
        const result = await restoreApplicationSnapshot({
          repository,
          snapshotId: req.params.snapshotId,
          confirmRestoreToken: String(confirmRestoreToken || ''),
          actorUserId: auth.user.id || PLATFORM_DEVELOPER_USER_ID,
          actorName: auth.user.name,
          reason: String(reason || ''),
          correlationId: (req as PlatformAuthedRequest).correlationId,
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );
}
