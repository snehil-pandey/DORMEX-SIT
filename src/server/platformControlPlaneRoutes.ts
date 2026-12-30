/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular Express Router for DORMEX Platform Control Plane (/api/v1/developer/control-plane/*).
 *
 * Enforces:
 * - Strict Platform Developer trust boundary (`__PLATFORM__`, HttpOnly session + CSRF).
 * - Repository ACID transactions (`repository.executeTransaction`).
 * - Zero secret exposure (never returns connection strings, hashes, passwords, or private keys).
 * - Strict separation between Platform Operations and Institutional Tenant boundaries.
 */

import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { DurableTransactionalRepository } from '../domain/repository';
import {
  buildSessionSetCookieHeader,
  InstitutionalAuthService,
  PLATFORM_DEVELOPER_USER_ID,
  PLATFORM_TENANT_ID,
} from '../domain/sessionAuth';
import { DistributedJobQueueService } from '../domain/jobQueue';
import { appendAuditEvent, DomainRuleError, verifyAuditChain } from '../domain/auditChain';
import { AuthenticatedSessionInfo, PermissionKey, PlatformUser, SupportAccessGrant } from '../domain/types';
import { requirePlatformPermission } from './databaseAdminRoutes';
import {
  createOfficePersonnelAccount,
  createOrdinaryUserAccount,
  configureTenantUserOnboardingPolicy,
  executeBulkOrdinaryUsersImport,
  getPermissionRegistrySummary,
  listOfficePersonnelForTenant,
  listOrdinaryUsersForTenant,
  listRolesByNamespace,
  previewBulkOrdinaryUsersImport,
  setRoleStatusInStudio,
  updateOfficePersonnelAccount,
  updateOrdinaryUserLifecycle,
  upsertRoleInThreeTierStudio,
} from '../domain/threeTierIdentityEngine';
import {
  configureTenantAcademicSetup,
  configureTenantCustomField,
  createDraftInstitution,
  createPlatformApproval,
  createTenantBuildingWithInventory,
  decidePlatformApproval,
  decideSupportAccessGrantInControlPlane,
  duplicateOrCreateRoleTemplate,
  ensureDefaultFeatureFlags,
  ensureDefaultPlatformOwnerOperator,
  escalatePlatformApproval,
  evaluateInstitutionOperationalReadiness,
  executeInstitutionProvisioningRun,
  grantPlatformOperatorDelegation,
  invitePlatformOperator,
  performAuditedSupportInspection,
  reassignPlatformApproval,
  resolvePlatformOperatorEffectivePermissions,
  revokePlatformOperatorDelegation,
  revokePlatformOperatorSessions,
  setInstitutionFeatureFlagOverride,
  submitInstitutionApplication,
  transferPlatformOwnership,
  transitionInstitutionLifecycleState,
  updateInstitutionProfileInControlPlane,
  updatePlatformOperatorStatus,
  upsertPlatformFeatureFlag,
  upsertTenantCampus,
  upsertTenantOrgUnit,
  upsertTenantReportingEdge,
} from '../domain/platformControlPlaneEngine';
import { isOperationalInstitutionState } from '../domain/governanceEngine';
import { CANONICAL_ROLES } from '../domain/seed';

type AuthedRequest = Request & {
  authSession?: AuthenticatedSessionInfo;
  correlationId?: string;
};

export function registerPlatformControlPlaneRoutes(deps: {
  app: Express;
  repository: DurableTransactionalRepository;
  authService: InstitutionalAuthService;
  jobQueue?: DistributedJobQueueService;
  requireAuthenticatedSession: (req: Request, res: Response, next: NextFunction) => void;
  requirePlatformDeveloperSession: (req: Request, res: Response, next: NextFunction) => void;
  broadcastToAuthorizedTenants: (
    eventType: string,
    affectedTenantId: string | 'ALL',
    payload?: Record<string, unknown>
  ) => void;
  getConnectedClientsCount: () => number;
  isSecureRequest?: (req: Request) => boolean;
}): void {
  const {
    app,
    repository,
    authService,
    jobQueue,
    requireAuthenticatedSession,
    requirePlatformDeveloperSession,
    broadcastToAuthorizedTenants,
    getConnectedClientsCount,
    isSecureRequest,
  } = deps;

  // ============================================================================
  // 0. PLATFORM STAFF INVITATION TOKEN ACCEPTANCE & ACCOUNT ACTIVATION
  // ============================================================================

  app.post('/api/v1/developer/auth/accept-invite', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, invitationToken, password } = req.body || {};
      const { result } = await repository.executeTransaction(
        'DEV_ACCEPT_PLATFORM_STAFF_INVITE',
        { requireAcidTransactions: true },
        (draftState) =>
          authService.acceptPlatformOperatorInvite(draftState, {
            email: String(email || ''),
            invitationToken: String(invitationToken || ''),
            password: String(password || ''),
            ipAddress: req.ip || req.socket?.remoteAddress || 'unknown',
            userAgent: req.get('user-agent') || 'unknown',
          })
      );
      await authService.flushPendingPersistence();
      const secureCookie = isSecureRequest ? isSecureRequest(req) : false;
      res.setHeader('Set-Cookie', buildSessionSetCookieHeader(result.session.sessionId, secureCookie));
      res.status(201).json({ ok: true, auth: result.authInfo });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // 1. PLATFORM OPERATIONS CENTER (READ-ONLY DIAGNOSTICS + AUTHORIZED JOB RETRY)
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/operations',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:read_operations', 'developer:observe_control_plane'], repository, 'ANY'),
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const activeAdapter = repository.getActiveCapabilities();
        const persistenceDiag = repository.getPersistenceDiagnostics();
        const migrations = repository.getAppliedMigrations();
        const jobs = jobQueue ? await jobQueue.listJobs(50) : [];
        const approvals = state.platformApprovals || [];
        const provRuns = state.provisioningRuns || [];
        const supportGrants = state.supportAccessGrants || [];
        const securityEvents = state.auditTrail
          .filter((a) => a.category === 'SECURITY_EVENT' || a.outcome === 'DENIED' || a.outcome === 'CONFLICT')
          .slice(0, 30);

        const institutionSummaries = state.tenants.map((t) => {
          const readiness = evaluateInstitutionOperationalReadiness(state, t.tenantId);
          return {
            tenantId: t.tenantId,
            slug: t.slug,
            institutionName: t.institutionName,
            lifecycleState: t.lifecycleState,
            handoverStatus: t.handoverStatus || 'HANDED_OVER',
            readinessScorePercent: readiness.readinessScorePercent,
            counts: readiness.counts,
            updatedAt: t.updatedAt,
          };
        });

        res.json({
          ok: true,
          operations: {
            timestamp: new Date().toISOString(),
            uptimeSeconds: Math.round(process.uptime()),
            realtimeConnections: getConnectedClientsCount(),
            stats: {
              totalInstitutions: state.tenants.length,
              activeInstitutions: state.tenants.filter((t) => isOperationalInstitutionState(t.lifecycleState)).length,
              draftOrReviewInstitutions: state.tenants.filter((t) =>
                ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED', 'PROVISIONING'].includes(
                  t.lifecycleState
                )
              ).length,
              suspendedInstitutions: state.tenants.filter((t) => t.lifecycleState === 'SUSPENDED').length,
              archivedInstitutions: state.tenants.filter((t) => t.lifecycleState === 'ARCHIVED').length,
              pendingApprovals: approvals.filter((a) =>
                ['SUBMITTED', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'ESCALATED'].includes(a.status)
              ).length,
              failedProvisioningRuns: provRuns.filter((r) => r.status === 'FAILED' || r.status === 'INTERRUPTED').length,
              completedProvisioningRuns: provRuns.filter((r) => r.status === 'COMPLETED').length,
              activeSupportGrants: supportGrants.filter(
                (g) => g.status === 'APPROVED' && new Date(g.expiresAt).getTime() > Date.now()
              ).length,
              persistedRolesCount: state.roles.length,
              canonicalGlobalRolesCount: state.roles.filter((r) => !r.tenantId).length,
              totalUsers: state.users.length,
              totalStudents: state.students.length,
              totalBuildings: state.buildings.length,
              totalAuditEvents: state.auditTrail.length,
              failedJobsCount: jobs.filter((j) => j.status === 'FAILED').length,
            },
            database: {
              activeProvider: state.activeStorageProvider,
              connectionStatus: activeAdapter.connectionStatus,
              schemaVersion: activeAdapter.schemaVersion,
              firebaseConfigured: Boolean(persistenceDiag?.configured),
              firebaseConnected: Boolean(persistenceDiag?.connected),
              projectIdRedacted: persistenceDiag?.projectIdRedacted || null,
              appliedMigrationsCount: migrations.length,
              appliedMigrations: migrations.map((m) => ({
                version: m.version,
                description: m.description,
                appliedAt: m.appliedAt,
              })),
            },
            storageHealth: {
              provider: persistenceDiag?.configured
                ? 'Firebase Firestore (Spark free tier)'
                : 'Local Durable Object Store',
              healthy: true,
              backupReadiness: {
                replicaSetTransactionsEnabled: activeAdapter.supportsAcidTransactions,
                reversibleMigrationsRecorded: migrations.length > 0,
                jsonSnapshotExportAvailable: true,
                auditImmutabilityLayer: {
                  applicationAppendOnlyEnforced: true,
                  cryptographicHashChainActive: true,
                  databasePrivilegeWriteOnceNote:
                    'Application enforces append-only writes and SHA-256 hash chaining; firestore.rules denies all direct client creates/updates/deletes on auditEvents and auditMeta.',
                },
              },
            },
            jobs: jobs.slice(0, 25),
            securityAlerts: securityEvents,
            institutions: institutionSummaries,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/jobs/:jobId/retry',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:retry_jobs'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        if (!jobQueue) {
          throw new DomainRuleError('JOB_QUEUE_UNAVAILABLE', 'Background job queue is not active.', 503);
        }
        const jobs = await jobQueue.listJobs(100);
        const target = jobs.find((j) => j.id === req.params.jobId);
        if (!target) {
          throw new DomainRuleError('JOB_NOT_FOUND', 'Background job not found.', 404);
        }
        if (target.status !== 'FAILED') {
          throw new DomainRuleError(
            'JOB_NOT_RETRYABLE',
            `Only FAILED jobs may be retried (current status: ${target.status}).`,
            409
          );
        }
        const requeued = await jobQueue.enqueueJob({
          tenantId: target.tenantId,
          jobType: target.jobType,
          payload: { ...target.payload, retriedFromJobId: target.id, retriedBy: auth.user.id },
          idempotencyKey: `retry_${target.id}_${Date.now()}`,
        });

        await repository.executeTransaction('DEV_RETRY_JOB_AUDIT', { requireAcidTransactions: true }, (draftState) => {
          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'BACKGROUND_JOB_RETRIED',
            targetResource: `${target.id} -> ${requeued.job.id} (${target.jobType})`,
            organizationalScope: target.tenantId || PLATFORM_TENANT_ID,
            outcome: 'SUCCESS',
            reason: String(req.body?.reason || 'Operator initiated safe retry of failed background job.').trim(),
          });
        });

        res.status(201).json({ ok: true, retriedJob: requeued.job });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 2. COMPLETE INSTITUTION LIFECYCLE & SAFE 10-STEP PROVISIONING
  // ============================================================================

  app.post(
    '/api/v1/developer/control-plane/institutions/draft',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: institution } = await repository.executeTransaction(
          'DEV_CREATE_DRAFT_INSTITUTION',
          { requireAcidTransactions: true },
          (draftState) => createDraftInstitution(draftState, auth.user, req.body || {})
        );
        res.status(201).json({ ok: true, institution });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/submit',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'DEV_SUBMIT_INSTITUTION_APPLICATION',
          { requireAcidTransactions: true },
          (draftState) =>
            submitInstitutionApplication(draftState, auth.user, req.params.institutionId, req.body?.notes)
        );
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/lifecycle',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { targetState, reason } = req.body || {};
        const { result: institution } = await repository.executeTransaction(
          'DEV_TRANSITION_INSTITUTION_LIFECYCLE',
          { requireAcidTransactions: true },
          (draftState) =>
            transitionInstitutionLifecycleState(draftState, auth.user, {
              institutionId: req.params.institutionId,
              targetState,
              reason: String(reason || ''),
            })
        );
        if (targetState === 'SUSPENDED' || targetState === 'ARCHIVED') {
          broadcastToAuthorizedTenants('session:check', institution.tenantId);
        }
        res.json({ ok: true, institution });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/institutions/:institutionId/profile',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: institution } = await repository.executeTransaction(
          'DEV_UPDATE_INSTITUTION_PROFILE',
          { requireAcidTransactions: true },
          (draftState) =>
            updateInstitutionProfileInControlPlane(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        broadcastToAuthorizedTenants('state:updated', institution.tenantId);
        res.json({ ok: true, institution });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/readiness',
    requirePlatformDeveloperSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const readiness = evaluateInstitutionOperationalReadiness(state, req.params.institutionId);
        res.json({ ok: true, readiness });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/audit',
    requirePlatformDeveloperSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const limit = Math.min(Number(req.query.limit) || 60, 200);
        const events = state.auditTrail
          .filter((a) => a.tenantId === tenant.tenantId || a.organizationalScope === tenant.tenantId)
          .slice(0, limit);
        res.json({ ok: true, tenantId: tenant.tenantId, auditTrail: events });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/provisioning-runs',
    requirePlatformDeveloperSession,
    (req: Request, res: Response) => {
      const state = repository.getStateSnapshot();
      const tenantFilter = req.query.tenantId ? String(req.query.tenantId) : null;
      let runs = state.provisioningRuns || [];
      if (tenantFilter) {
        runs = runs.filter((r) => r.tenantId === tenantFilter || r.institutionSlug === tenantFilter);
      }
      res.json({ ok: true, provisioningRuns: runs });
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/provision',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:run_provisioning'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const body = req.body || {};
        const { result } = await repository.executeTransaction(
          'DEV_RUN_10STEP_PROVISIONING',
          { requireAcidTransactions: true },
          (draftState) =>
            executeInstitutionProvisioningRun(draftState, auth.user, {
              institutionId: req.params.institutionId,
              idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
              sourceApprovalId: body.sourceApprovalId ? String(body.sourceApprovalId) : null,
              initialAdminName: body.initialAdminName ? String(body.initialAdminName) : undefined,
              initialAdminEmail: body.initialAdminEmail ? String(body.initialAdminEmail) : undefined,
              initialAdminPassword: body.initialAdminPassword ? String(body.initialAdminPassword) : undefined,
              defaultCampusName: body.defaultCampusName ? String(body.defaultCampusName) : undefined,
              defaultCampusCode: body.defaultCampusCode ? String(body.defaultCampusCode) : undefined,
              defaultAcademicSessionCode: body.defaultAcademicSessionCode
                ? String(body.defaultAcademicSessionCode)
                : undefined,
              initializeDefaultAcademicYears: body.initializeDefaultAcademicYears !== false,
              targetLifecycleAfterProvisioning:
                body.targetLifecycleAfterProvisioning === 'READY_FOR_HANDOVER'
                  ? 'READY_FOR_HANDOVER'
                  : 'ACTIVE',
              simulateInterruptAtStep: body.simulateInterruptAtStep || null,
              provisionCredentialCallback: (s, userId, explicitPw) =>
                authService.provisionOrRotateEvaluationCredential(s, userId, explicitPw),
            })
        );
        await authService.flushPendingPersistence();
        const httpStatus = result.run.status === 'COMPLETED' ? 200 : 202;
        res.status(httpStatus).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/provisioning-runs/:runId/retry',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:run_provisioning'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const existingRun = (repository.getStateSnapshot().provisioningRuns || []).find(
          (r) => r.id === req.params.runId
        );
        if (!existingRun) {
          throw new DomainRuleError('PROVISIONING_RUN_NOT_FOUND', 'Provisioning run not found.', 404);
        }
        const body = req.body || {};
        const { result } = await repository.executeTransaction(
          'DEV_RETRY_PROVISIONING_RUN',
          { requireAcidTransactions: true },
          (draftState) =>
            executeInstitutionProvisioningRun(draftState, auth.user, {
              institutionId: existingRun.tenantId,
              idempotencyKey: existingRun.idempotencyKey,
              sourceApprovalId: existingRun.sourceApprovalId,
              initialAdminName: body.initialAdminName ? String(body.initialAdminName) : undefined,
              initialAdminEmail: body.initialAdminEmail
                ? String(body.initialAdminEmail)
                : existingRun.initialAdminEmail || undefined,
              initialAdminPassword: body.initialAdminPassword ? String(body.initialAdminPassword) : undefined,
              targetLifecycleAfterProvisioning: existingRun.targetLifecycleAfterProvisioning,
              simulateInterruptAtStep: null,
              provisionCredentialCallback: (s, userId, explicitPw) =>
                authService.provisionOrRotateEvaluationCredential(s, userId, explicitPw),
            })
        );
        await authService.flushPendingPersistence();
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/invite-admin',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { fullName, email, password, canonicalRole } = req.body || {};
        const cleanName = String(fullName || '').trim();
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (cleanName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new DomainRuleError('VALIDATION_ERROR', 'Valid administrator full name and email are required.', 400);
        }
        const allowedAdminRoles = new Set(['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN']);
        const resolvedRole = allowedAdminRoles.has(String(canonicalRole))
          ? (String(canonicalRole) as 'INSTITUTION_OWNER' | 'INSTITUTION_ADMIN' | 'CHIEF_WARDEN')
          : 'CHIEF_WARDEN';
        const roleIdMap = {
          INSTITUTION_OWNER: 'role_institution_owner',
          INSTITUTION_ADMIN: 'role_institution_admin',
          CHIEF_WARDEN: 'role_chief_warden',
        };

        const { result } = await repository.executeTransaction(
          'DEV_INVITE_INSTITUTION_ADMIN',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);

            const ownerEmail = authService.hasDeveloperOwnerConfigured().claimedEmail?.toLowerCase() || null;
            if (
              (ownerEmail && ownerEmail === cleanEmail) ||
              (draftState.platformOperators || []).some((op) => op.email.toLowerCase() === cleanEmail)
            ) {
              throw new DomainRuleError(
                'CROSS_BOUNDARY_IDENTITY_CONFLICT',
                'Email belongs to an internal Platform Staff account. Institutional and platform identities must remain separate.',
                409
              );
            }

            const nowIso = new Date().toISOString();
            let user = draftState.users.find(
              (u) => u.tenantId === tenant.tenantId && u.email.toLowerCase() === cleanEmail
            );
            if (!user) {
              const userId = `usr_admin_${tenant.slug.replace(/-/g, '_')}_${crypto.randomBytes(4).toString('hex')}`;
              user = {
                id: userId,
                tenantId: tenant.tenantId,
                accountCategory: 'OFFICE_PERSONNEL',
                name: cleanName,
                fullName: cleanName,
                email: cleanEmail,
                internalRoleId: roleIdMap[resolvedRole],
                canonicalRole: resolvedRole,
                registrationSource: 'ADMIN_CREATED',
                activationStatus: 'ACTIVE',
                assignedBuildingId: null,
                supervisingWardenId: null,
                studentId: null,
                active: true,
                appointedBy: auth.user.id,
                appointedAt: nowIso,
                sessionVersion: 1,
              };
              draftState.users.push(user);

              const rootOrg = draftState.orgUnits.find(
                (u) => u.tenantId === tenant.tenantId && !u.parentId && !u.parentUnitId
              );
              if (rootOrg) {
                draftState.orgMembershipEdges = draftState.orgMembershipEdges || [];
                draftState.orgMembershipEdges.push({
                  id: `ome_${userId}`,
                  tenantId: tenant.tenantId,
                  orgUnitId: rootOrg.id,
                  memberUserId: userId,
                  membershipType: 'FACULTY_STAFF',
                  active: true,
                });
              }

              draftState.authorityEdges = draftState.authorityEdges || [];
              draftState.authorityEdges.push({
                id: `auth_${userId}`,
                tenantId: tenant.tenantId,
                principalUserId: userId,
                internalRoleId: roleIdMap[resolvedRole],
                scopeType: 'INSTITUTION',
                scopeTargetId: tenant.tenantId,
                delegatedByUserId: null,
                active: true,
                status: 'ACTIVE',
                grantedAt: nowIso,
                revokedAt: null,
              });
            }

            const cred = authService.provisionOrRotateEvaluationCredential(
              draftState,
              user.id,
              password && String(password).trim().length >= 8 ? String(password).trim() : undefined
            );

            appendAuditEvent(draftState, {
              tenantId: PLATFORM_TENANT_ID,
              category: 'SECURITY_EVENT',
              actor: auth.user,
              action: 'INSTITUTION_ADMIN_INVITED',
              targetResource: `${user.id} (${cleanEmail})`,
              organizationalScope: tenant.tenantId,
              outcome: 'SUCCESS',
              reason: `Provisioned institutional ${resolvedRole} account '${cleanEmail}' for '${tenant.institutionName}'.`,
            });

            return {
              userId: user.id,
              tenantId: tenant.tenantId,
              slug: tenant.slug,
              name: user.name,
              email: user.email,
              canonicalRole: user.canonicalRole,
              temporaryPassword: cred.ephemeralPassword,
              loginPath: `/i/${tenant.slug}/login`,
            };
          }
        );
        await authService.flushPendingPersistence();

        res.status(201).json({ ok: true, invitedAdmin: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 3. ORGANIZATION & HIERARCHY BUILDER
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/hierarchy',
    requirePlatformDeveloperSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const tid = tenant.tenantId;
        res.json({
          ok: true,
          hierarchy: {
            tenantId: tid,
            slug: tenant.slug,
            institutionName: tenant.institutionName,
            campuses: (state.campuses || []).filter((c) => c.tenantId === tid),
            orgUnits: state.orgUnits.filter((u) => u.tenantId === tid),
            buildings: state.buildings.filter((b) => b.tenantId === tid),
            floors: state.floors.filter((f) => f.tenantId === tid),
            roomsCount: state.rooms.filter((r) => r.tenantId === tid).length,
            seatsCount: state.seats.filter((s) => s.tenantId === tid).length,
            reportingEdges: (state.reportingEdges || []).filter((e) => e.tenantId === tid),
            authorityEdges: (state.authorityEdges || []).filter((e) => e.tenantId === tid),
            users: state.users
              .filter((u) => u.tenantId === tid)
              .map((u) => ({
                id: u.id,
                name: u.name,
                email: u.email,
                canonicalRole: u.canonicalRole,
                internalRoleId: u.internalRoleId,
                active: u.active,
              })),
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/campuses',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_hierarchy'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'DEV_UPSERT_TENANT_CAMPUS',
          { requireAcidTransactions: true },
          (draftState) => upsertTenantCampus(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/org-units',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_hierarchy'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: orgUnit } = await repository.executeTransaction(
          'DEV_CREATE_TENANT_ORG_UNIT',
          { requireAcidTransactions: true },
          (draftState) => upsertTenantOrgUnit(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, orgUnit });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/institutions/:institutionId/org-units/:unitId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_hierarchy'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const existing = repository.getStateSnapshot().orgUnits.find((u) => u.id === req.params.unitId);
        if (!existing) throw new DomainRuleError('ORG_UNIT_NOT_FOUND', 'Organizational unit not found.', 404);
        const body = req.body || {};
        const { result: orgUnit } = await repository.executeTransaction(
          'DEV_UPDATE_TENANT_ORG_UNIT',
          { requireAcidTransactions: true },
          (draftState) =>
            upsertTenantOrgUnit(draftState, auth.user, req.params.institutionId, {
              id: req.params.unitId,
              unitType: body.unitType || existing.unitType,
              name: body.name || existing.name,
              code: body.code || existing.code,
              parentId:
                body.parentId !== undefined
                  ? body.parentId
                  : body.parentUnitId !== undefined
                    ? body.parentUnitId
                    : existing.parentId ?? existing.parentUnitId ?? null,
              leadTitle: body.leadTitle !== undefined ? body.leadTitle : existing.leadTitle ?? undefined,
              active: body.active !== undefined ? Boolean(body.active) : existing.active,
            })
        );
        res.json({ ok: true, orgUnit });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/buildings',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_hierarchy'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: building } = await repository.executeTransaction(
          'DEV_CREATE_TENANT_BUILDING',
          { requireAcidTransactions: true },
          (draftState) =>
            createTenantBuildingWithInventory(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, building });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/reporting-edges',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_hierarchy'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: edge } = await repository.executeTransaction(
          'DEV_CREATE_REPORTING_EDGE',
          { requireAcidTransactions: true },
          (draftState) => upsertTenantReportingEdge(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, reportingEdge: edge });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 4. CENTRALIZED PLATFORM APPROVAL CENTER
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/approvals',
    requirePlatformDeveloperSession,
    (req: Request, res: Response) => {
      const state = repository.getStateSnapshot();
      let approvals = state.platformApprovals || [];
      if (req.query.status) approvals = approvals.filter((a) => a.status === String(req.query.status));
      if (req.query.approvalType) approvals = approvals.filter((a) => a.approvalType === String(req.query.approvalType));
      if (req.query.tenantId) approvals = approvals.filter((a) => a.tenantId === String(req.query.tenantId));
      res.json({ ok: true, approvals });
    }
  );

  app.post(
    '/api/v1/developer/control-plane/approvals',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: approval } = await repository.executeTransaction(
          'DEV_CREATE_PLATFORM_APPROVAL',
          { requireAcidTransactions: true },
          (draftState) => createPlatformApproval(draftState, auth.user, req.body || {})
        );
        res.status(201).json({ ok: true, approval });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/approvals/:approvalId/decide',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:approve_requests'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { decision, reason, expectedVersion } = req.body || {};
        const { result: approval } = await repository.executeTransaction(
          'DEV_DECIDE_PLATFORM_APPROVAL',
          { requireAcidTransactions: true },
          (draftState) =>
            decidePlatformApproval(draftState, auth.user, {
              approvalId: req.params.approvalId,
              decision,
              reason: String(reason || ''),
              expectedVersion: expectedVersion !== undefined ? Number(expectedVersion) : undefined,
            })
        );
        res.json({ ok: true, approval });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/approvals/:approvalId/reassign',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:approve_requests'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: approval } = await repository.executeTransaction(
          'DEV_REASSIGN_PLATFORM_APPROVAL',
          { requireAcidTransactions: true },
          (draftState) =>
            reassignPlatformApproval(
              draftState,
              auth.user,
              req.params.approvalId,
              String(req.body?.targetReviewerId || ''),
              String(req.body?.reason || '')
            )
        );
        res.json({ ok: true, approval });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/approvals/:approvalId/escalate',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:approve_requests'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: approval } = await repository.executeTransaction(
          'DEV_ESCALATE_PLATFORM_APPROVAL',
          { requireAcidTransactions: true },
          (draftState) =>
            escalatePlatformApproval(draftState, auth.user, req.params.approvalId, String(req.body?.reason || ''))
        );
        res.json({ ok: true, approval });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 5. PLATFORM CONFIGURATION STUDIO
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/studio',
    requirePlatformDeveloperSession,
    (req: Request, res: Response) => {
      const state = repository.getStateSnapshot();
      const selectedTenantId = req.query.tenantId ? String(req.query.tenantId) : null;
      const flags =
        state.platformFeatureFlags && state.platformFeatureFlags.length > 0
          ? state.platformFeatureFlags
          : ensureDefaultFeatureFlags(structuredClone(state));

      const availablePermissions: PermissionKey[] = Array.from(
        new Set(CANONICAL_ROLES.flatMap((r) => r.permissions))
      );

      res.json({
        ok: true,
        studio: {
          templates: state.onboardingTemplates || [],
          roles: state.roles,
          canonicalRolesCount: state.roles.filter((r) => !r.tenantId).length,
          availablePermissions,
          featureFlags: flags,
          academicSessions: selectedTenantId
            ? (state.academicSessions || []).filter((s) => s.tenantId === selectedTenantId)
            : state.academicSessions || [],
          academicYears: selectedTenantId
            ? (state.academicYearDefinitions || []).filter((y) => y.tenantId === selectedTenantId)
            : state.academicYearDefinitions || [],
          academicDepartments: selectedTenantId
            ? (state.academicDepartments || []).filter((d) => d.tenantId === selectedTenantId)
            : state.academicDepartments || [],
          studentCategories: selectedTenantId
            ? (state.studentCategories || []).filter((c) => c.tenantId === selectedTenantId)
            : state.studentCategories || [],
          fieldDefinitions: selectedTenantId
            ? (state.fieldDefinitions || []).filter((f) => f.tenantId === selectedTenantId)
            : state.fieldDefinitions || [],
          identifierProfiles: selectedTenantId
            ? (state.identifierValidationProfiles || []).filter((p) => p.tenantId === selectedTenantId)
            : state.identifierValidationProfiles || [],
          policyVersions: selectedTenantId
            ? (state.policyVersions || []).filter((p) => p.tenantId === selectedTenantId)
            : state.policyVersions || [],
        },
      });
    }
  );

  app.get(
    '/api/v1/developer/control-plane/permission-registry',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.roles.manage', 'platform:configure_studio'], repository, 'ANY'),
    (_req: Request, res: Response) => {
      res.json({ ok: true, registry: getPermissionRegistrySummary() });
    }
  );

  app.get(
    '/api/v1/developer/control-plane/roles',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.roles.manage', 'platform:configure_studio', 'platform:read_operations'], repository, 'ANY'),
    (req: Request, res: Response) => {
      const state = repository.getStateSnapshot();
      const roleNamespace = req.query.roleNamespace
        ? (String(req.query.roleNamespace) as 'PLATFORM_ROLE' | 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY')
        : undefined;
      const tenantId = req.query.tenantId ? String(req.query.tenantId) : null;
      const includeArchived = req.query.includeArchived === 'true';
      const roles = listRolesByNamespace(state, { roleNamespace, tenantId, includeArchived });
      res.json({ ok: true, roles });
    }
  );

  app.post(
    '/api/v1/developer/control-plane/roles',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.roles.manage', 'platform:configure_studio'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const body = req.body || {};
        const { result: role } = await repository.executeTransaction(
          'DEV_CREATE_ROLE_TEMPLATE',
          { requireAcidTransactions: true },
          (draftState) => {
            if (body.roleNamespace) {
              return upsertRoleInThreeTierStudio(draftState, auth.user, body);
            }
            return duplicateOrCreateRoleTemplate(draftState, auth.user, body);
          }
        );
        res.status(201).json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/roles/:roleId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.roles.manage'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const body = req.body || {};
        const existing = repository.getStateSnapshot().roles.find((r) => r.internalRoleId === req.params.roleId);
        if (!existing) throw new DomainRuleError('ROLE_NOT_FOUND', 'Role definition not found.', 404);
        const { result: role } = await repository.executeTransaction(
          'DEV_UPDATE_ROLE_STUDIO',
          { requireAcidTransactions: true },
          (draftState) =>
            upsertRoleInThreeTierStudio(draftState, auth.user, {
              ...body,
              internalRoleId: req.params.roleId,
              roleNamespace: body.roleNamespace || existing.roleNamespace || 'INSTITUTIONAL_ROLE',
              displayName: body.displayName || existing.displayName,
              permissions: body.permissions || existing.permissions,
              tenantId: body.tenantId !== undefined ? body.tenantId : existing.tenantId,
            })
        );
        res.json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/roles/:roleId/status',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform.roles.manage'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { status, reason } = req.body || {};
        const { result: role } = await repository.executeTransaction(
          'DEV_UPDATE_ROLE_STATUS',
          { requireAcidTransactions: true },
          (draftState) =>
            setRoleStatusInStudio(draftState, auth.user, {
              internalRoleId: req.params.roleId,
              status,
              reason: reason ? String(reason) : undefined,
            })
        );
        res.json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/feature-flags',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:configure_studio'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: featureFlag } = await repository.executeTransaction(
          'DEV_UPSERT_FEATURE_FLAG',
          { requireAcidTransactions: true },
          (draftState) => upsertPlatformFeatureFlag(draftState, auth.user, req.body || {})
        );
        res.json({ ok: true, featureFlag });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/feature-flags/:featureKey/override',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:configure_studio'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { institutionId, enabled } = req.body || {};
        const { result: featureFlag } = await repository.executeTransaction(
          'DEV_OVERRIDE_INSTITUTION_FEATURE_FLAG',
          { requireAcidTransactions: true },
          (draftState) =>
            setInstitutionFeatureFlagOverride(
              draftState,
              auth.user,
              req.params.featureKey,
              String(institutionId || ''),
              Boolean(enabled)
            )
        );
        res.json({ ok: true, featureFlag });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/academic-setup',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:configure_studio', 'platform:manage_institutions'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'DEV_CONFIGURE_ACADEMIC_SETUP',
          { requireAcidTransactions: true },
          (draftState) =>
            configureTenantAcademicSetup(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/custom-fields',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:configure_studio', 'platform:manage_institutions'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: fieldDefinition } = await repository.executeTransaction(
          'DEV_CONFIGURE_CUSTOM_FIELD',
          { requireAcidTransactions: true },
          (draftState) => configureTenantCustomField(draftState, auth.user, req.params.institutionId, req.body || {})
        );
        res.status(201).json({ ok: true, fieldDefinition });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/authority-assignments',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions', 'platform.roles.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { principalUserId, internalRoleId, scopeType, scopeTargetId } = req.body || {};
        const { result: assignment } = await repository.executeTransaction(
          'DEV_GRANT_INSTITUTION_AUTHORITY_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            const user = draftState.users.find((u) => u.id === principalUserId);
            if (!user) throw new DomainRuleError('USER_NOT_FOUND', 'Target user not found.', 404);
            if (user.tenantId !== tenant.tenantId) {
              throw new DomainRuleError(
                'CROSS_TENANT_ASSIGNMENT_FORBIDDEN',
                'Cannot assign institutional authority to a user from another tenant.',
                403
              );
            }
            const role = draftState.roles.find(
              (r) => r.internalRoleId === internalRoleId && (!r.tenantId || r.tenantId === tenant.tenantId)
            );
            if (!role) throw new DomainRuleError('ROLE_NOT_FOUND', 'Role template not found for institution.', 404);
            if (role.canonicalKey === 'DEVELOPER_OBSERVER') {
              throw new DomainRuleError(
                'PRIVILEGE_ESCALATION_FORBIDDEN',
                'Platform developer roles cannot be granted to institutional users.',
                403
              );
            }
            const nowIso = new Date().toISOString();
            const edge = {
              id: `auth_${crypto.randomBytes(5).toString('hex')}`,
              tenantId: tenant.tenantId,
              principalUserId: user.id,
              internalRoleId: role.internalRoleId,
              scopeType: (scopeType || 'INSTITUTION') as
                | 'INSTITUTION'
                | 'CAMPUS'
                | 'ORG_UNIT'
                | 'BUILDING'
                | 'FLOOR'
                | 'SELF',
              scopeTargetId: String(scopeTargetId || tenant.tenantId),
              delegatedByUserId: auth.user.id,
              active: true,
              status: 'ACTIVE' as const,
              grantedAt: nowIso,
              revokedAt: null,
            };
            draftState.authorityEdges = draftState.authorityEdges || [];
            draftState.authorityEdges.push(edge);

            appendAuditEvent(draftState, {
              tenantId: PLATFORM_TENANT_ID,
              category: 'SECURITY_EVENT',
              actor: auth.user,
              action: 'INSTITUTION_AUTHORITY_ASSIGNED',
              targetResource: `${user.id} -> ${role.internalRoleId}`,
              organizationalScope: tenant.tenantId,
              outcome: 'SUCCESS',
              reason: `Assigned role '${role.displayName}' (${edge.scopeType}) to '${user.email}'.`,
            });
            return edge;
          }
        );
        res.status(201).json({ ok: true, authorityAssignment: assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 6. PLATFORM USER & AUTHORITY MANAGEMENT (STRICTLY __PLATFORM__ BOUNDARY)
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/operators',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const operatorsCopy = structuredClone(state.platformOperators || []);
        if (!operatorsCopy.some((o) => o.id === PLATFORM_DEVELOPER_USER_ID)) {
          await repository.executeTransaction('ENSURE_PLATFORM_OWNER_OP', { requireAcidTransactions: true }, (draft) => {
            ensureDefaultPlatformOwnerOperator(draft, auth.user.email);
          });
        }
        const latestOps = (repository.getStateSnapshot().platformOperators || []).map(
          ({ inviteTokenHash: _hidden, ...op }) => ({
            ...op,
            effectivePermissions: resolvePlatformOperatorEffectivePermissions(op),
          })
        );
        res.json({ ok: true, operators: latestOps });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/operators/invite',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_operators', 'platform.staff.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'DEV_INVITE_PLATFORM_OPERATOR',
          { requireAcidTransactions: true },
          (draftState) => invitePlatformOperator(draftState, auth.user, req.body || {})
        );
        const { inviteTokenHash: _hidden, ...safeOp } = result.operator;
        res.status(201).json({ ok: true, operator: safeOp, invitationToken: result.invitationToken });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/operators/:operatorId/status',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_operators', 'platform.staff.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { status, reason } = req.body || {};
        const { result: operator } = await repository.executeTransaction(
          'DEV_UPDATE_OPERATOR_STATUS',
          { requireAcidTransactions: true },
          (draftState) => {
            const updated = updatePlatformOperatorStatus(
              draftState,
              auth.user,
              req.params.operatorId,
              status,
              String(reason || '')
            );
            if (status === 'SUSPENDED' || status === 'REVOKED') {
              authService.revokeAllSessionsForUser(draftState, updated.id);
            }
            return updated;
          }
        );
        if (status === 'SUSPENDED' || status === 'REVOKED') {
          await authService.flushPendingPersistence();
        }
        const { inviteTokenHash: _hidden, ...safeOp } = operator;
        res.json({ ok: true, operator: safeOp });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/operators/:operatorId/revoke-sessions',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_operators', 'platform.staff.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const reason = String(req.body?.reason || 'Manual session revocation from Platform Control Plane.');
        const { result } = await repository.executeTransaction(
          'DEV_REVOKE_OPERATOR_SESSIONS',
          { requireAcidTransactions: true },
          (draftState) => {
            const updated = revokePlatformOperatorSessions(draftState, auth.user, req.params.operatorId, reason);
            const revokedCount = authService.revokeAllSessionsForUser(draftState, updated.id);
            return { operator: updated, revokedSessionsCount: revokedCount };
          }
        );
        await authService.flushPendingPersistence();
        const { inviteTokenHash: _hidden, ...safeOp } = result.operator;
        res.json({ ok: true, operator: safeOp, revokedSessionsCount: result.revokedSessionsCount });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/operators/:operatorId/delegations',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_operators', 'platform.staff.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: delegation } = await repository.executeTransaction(
          'DEV_GRANT_OPERATOR_DELEGATION',
          { requireAcidTransactions: true },
          (draftState) =>
            grantPlatformOperatorDelegation(draftState, auth.user, {
              operatorId: req.params.operatorId,
              permissions: req.body?.permissions || [],
              durationMinutes: Number(req.body?.durationMinutes) || 60,
              reason: String(req.body?.reason || ''),
            })
        );
        res.status(201).json({ ok: true, delegation });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/operators/:operatorId/delegations/:delegationId/revoke',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_operators', 'platform.staff.manage'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: delegation } = await repository.executeTransaction(
          'DEV_REVOKE_OPERATOR_DELEGATION',
          { requireAcidTransactions: true },
          (draftState) =>
            revokePlatformOperatorDelegation(
              draftState,
              auth.user,
              req.params.operatorId,
              req.params.delegationId,
              String(req.body?.reason || '')
            )
        );
        res.json({ ok: true, delegation });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/ownership/transfer',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:transfer_ownership'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'DEV_TRANSFER_PLATFORM_OWNERSHIP',
          { requireAcidTransactions: true },
          (draftState) =>
            transferPlatformOwnership(draftState, auth.user, {
              targetOperatorId: String(req.body?.targetOperatorId || ''),
              reason: String(req.body?.reason || ''),
              retainCurrentAsAdmin: Boolean(req.body?.retainCurrentAsAdmin),
            })
        );
        const { inviteTokenHash: _hidden, ...safeNewOwner } = result.newOwner;
        res.json({ ok: true, approval: result.approval, newOwner: safeNewOwner });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // 7. INSTITUTIONAL SUPPORT REQUEST SUBMISSION, SCOPED GRANTS & AUDIT CHAIN
  // ============================================================================

  // Allows an authenticated institutional administrator to submit a scoped support request to the Platform Control Plane
  app.post(
    '/api/v1/institutions/:institutionId/support-access/submit',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        if (auth.user.tenantId === PLATFORM_TENANT_ID) {
          throw new DomainRuleError(
            'TENANT_BOUNDARY_REQUIRED',
            'Use /api/v1/developer/institutions/:institutionId/support-access/request for developer-initiated support requests.',
            403
          );
        }
        if (req.params.institutionId !== auth.user.tenantId) {
          throw new DomainRuleError(
            'CROSS_TENANT_ACCESS_DENIED',
            'Cannot submit a support request for another institution.',
            403
          );
        }
        if (!['INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'CHIEF_WARDEN'].includes(auth.user.canonicalRole)) {
          throw new DomainRuleError(
            'INSUFFICIENT_AUTHORITY',
            'Only an authorized institutional administrator may submit a support access grant request.',
            403
          );
        }

        const { purpose, scope, durationMinutes, requestedResourceIds } = req.body || {};
        const cleanPurpose = String(purpose || '').trim();
        if (cleanPurpose.length < 8) {
          throw new DomainRuleError('VALIDATION_ERROR', 'Support request purpose must be at least 8 characters.', 400);
        }
        const validScopes = new Set(['READ_DIAGNOSTICS', 'READ_CONFIGURATION', 'READ_AUDIT']);
        const resolvedScope = (validScopes.has(scope) ? scope : 'READ_DIAGNOSTICS') as SupportAccessGrant['scope'];
        const mins = Math.min(Math.max(Number(durationMinutes) || 60, 10), 1440);

        const { result } = await repository.executeTransaction(
          'INSTITUTION_SUBMIT_SUPPORT_REQUEST',
          { requireAcidTransactions: true },
          (draftState) => {
            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();
            const grant: SupportAccessGrant = {
              id: `sup_${crypto.randomBytes(6).toString('hex')}`,
              tenantId: auth.user.tenantId,
              requestedByDeveloperId: PLATFORM_DEVELOPER_USER_ID,
              requestedByDeveloperName: `Institution Request (${auth.user.name})`,
              initiatedBy: 'INSTITUTION',
              purpose: cleanPurpose,
              scope: resolvedScope,
              requestedResourceIds: Array.isArray(requestedResourceIds)
                ? requestedResourceIds.map(String).slice(0, 20)
                : [],
              allowedOperations: [resolvedScope],
              status: 'REQUESTED',
              approvedByUserId: null,
              approvedByName: null,
              decisionNotes: null,
              requestedAt: nowIso,
              approvedAt: null,
              expiresAt: new Date(nowMs + mins * 60_000).toISOString(),
              revokedAt: null,
              revokedByUserId: null,
              actionLog: [],
            };
            draftState.supportAccessGrants = draftState.supportAccessGrants || [];
            draftState.supportAccessGrants.unshift(grant);

            // Also surface in Centralized Platform Approval Center
            const tenant = draftState.tenants.find((t) => t.tenantId === auth.user.tenantId);
            const approval = createPlatformApproval(draftState, auth.user as PlatformUser, {
              approvalType: 'SUPPORT_ACCESS',
              tenantId: auth.user.tenantId,
              institutionName: tenant?.institutionName || auth.user.tenantId,
              requestedAction: `SUPPORT_GRANT_${resolvedScope}`,
              title: `Support Request (${resolvedScope}): ${tenant?.institutionName || auth.user.tenantId}`,
              summary: cleanPurpose,
              supportingData: {
                supportGrantId: grant.id,
                scope: resolvedScope,
                durationMinutes: mins,
              },
              priority: 'HIGH',
              requiresDistinctApprover: true,
              dedupeKey: `support_grant:${grant.id}`,
            });

            appendAuditEvent(draftState, {
              tenantId: auth.user.tenantId,
              category: 'SECURITY_EVENT',
              actor: auth.user,
              action: 'INSTITUTION_SUPPORT_REQUEST_SUBMITTED',
              targetResource: `${grant.id} (${resolvedScope})`,
              organizationalScope: auth.user.tenantId,
              outcome: 'SUCCESS',
              reason: cleanPurpose,
            });

            return { grant, approval };
          }
        );

        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/support-grants/:grantId/decide',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_support_access'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: grant } = await repository.executeTransaction(
          'DEV_DECIDE_SUPPORT_GRANT',
          { requireAcidTransactions: true },
          (draftState) =>
            decideSupportAccessGrantInControlPlane(draftState, auth.user, {
              grantId: req.params.grantId,
              action: req.body?.action,
              notes: req.body?.notes,
              durationMinutes: req.body?.durationMinutes,
            })
        );
        res.json({ ok: true, grant });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/support-inspect',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const rawOp = String(req.query.operation || 'READ_DIAGNOSTICS').toUpperCase();
        const op = (['READ_DIAGNOSTICS', 'READ_CONFIGURATION', 'READ_AUDIT'].includes(rawOp)
          ? rawOp
          : 'READ_DIAGNOSTICS') as 'READ_DIAGNOSTICS' | 'READ_CONFIGURATION' | 'READ_AUDIT';

        const { result } = await repository.executeTransaction(
          'DEV_AUDITED_SUPPORT_INSPECT',
          { requireAcidTransactions: true },
          (draftState) => performAuditedSupportInspection(draftState, auth.user, req.params.institutionId, op)
        );
        res.json({
          ok: true,
          grantId: result.grant.id,
          expiresAt: result.grant.expiresAt,
          operation: op,
          inspection: result.payload,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/audit/verify-chain',
    requirePlatformDeveloperSession,
    (req: Request, res: Response) => {
      const state = repository.getStateSnapshot();
      const targetTenant = req.query.tenantId ? String(req.query.tenantId) : null;
      const tenantIds = targetTenant
        ? [targetTenant]
        : Array.from(new Set([PLATFORM_TENANT_ID, ...state.tenants.map((t) => t.tenantId)]));

      const reports = tenantIds.map((tid) => {
        const tenantEvents = state.auditTrail.filter((e) => e.tenantId === tid);
        const verification = verifyAuditChain(state.auditTrail, tid);
        return {
          tenantId: tid,
          eventCount: tenantEvents.length,
          ...verification,
        };
      });

      res.json({
        ok: true,
        allChainsValid: reports.every((r) => r.valid),
        immutabilityModel: {
          applicationLevelAppendOnly: true,
          hashChainAlgorithm: 'SHA-256 per-tenant sequential chain',
          databasePrivilegeEnforcement:
            'Distinct from application immutability: Firestore security rules deny all direct client creates, updates, and deletes on auditEvents and auditMeta.',
        },
        reports,
      });
    }
  );

  // ============================================================================
  // 8. THREE-TIER INSTITUTIONAL PEOPLE & USER LIFECYCLE CONTROL PLANE APIs
  // ============================================================================

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/office-personnel',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions', 'platform:read_operations'], repository, 'ANY'),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        res.json({
          ok: true,
          tenantId: tenant.tenantId,
          officePersonnel: listOfficePersonnelForTenant(state, tenant.tenantId),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/office-personnel',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const body = req.body || {};

        const { result } = await repository.executeTransaction(
          'DEV_CREATE_OFFICE_PERSONNEL',
          { requireAcidTransactions: true },
          (draftState) => {
            const created = createOfficePersonnelAccount(draftState, auth.user, {
              ...body,
              tenantId: tenant.tenantId,
            });
            const cred = authService.provisionOrRotateEvaluationCredential(
              draftState,
              created.user.id,
              body.password && String(body.password).trim().length >= 8 ? String(body.password).trim() : undefined
            );
            return { ...created, temporaryPassword: cred.ephemeralPassword };
          }
        );
        await authService.flushPendingPersistence();
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/institutions/:institutionId/office-personnel/:userId',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);

        const { result: user } = await repository.executeTransaction(
          'DEV_UPDATE_OFFICE_PERSONNEL',
          { requireAcidTransactions: true },
          (draftState) => {
            const updated = updateOfficePersonnelAccount(draftState, auth.user, {
              tenantId: tenant.tenantId,
              userId: req.params.userId,
              activationStatus: req.body?.activationStatus,
              primaryRoleId: req.body?.primaryRoleId,
              assignedBuildingId: req.body?.assignedBuildingId,
              reason: req.body?.reason,
            });
            if (req.body?.activationStatus === 'SUSPENDED' || req.body?.activationStatus === 'REVOKED') {
              authService.revokeAllSessionsForUser(draftState, updated.id);
            }
            return updated;
          }
        );
        if (req.body?.activationStatus === 'SUSPENDED' || req.body?.activationStatus === 'REVOKED') {
          await authService.flushPendingPersistence();
        }
        res.json({ ok: true, user });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/developer/control-plane/institutions/:institutionId/users',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions', 'platform:read_operations'], repository, 'ANY'),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        res.json({
          ok: true,
          tenantId: tenant.tenantId,
          onboardingPolicy: tenant.userOnboardingPolicy || null,
          users: listOrdinaryUsersForTenant(state, tenant.tenantId),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/users',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const body = req.body || {};

        const { result } = await repository.executeTransaction(
          'DEV_CREATE_ORDINARY_USER',
          { requireAcidTransactions: true },
          (draftState) => {
            const created = createOrdinaryUserAccount(draftState, auth.user, {
              ...body,
              tenantId: tenant.tenantId,
            });
            const cred =
              body.password || created.user.activationStatus === 'ACTIVE'
                ? authService.provisionOrRotateEvaluationCredential(
                    draftState,
                    created.user.id,
                    body.password && String(body.password).trim().length >= 8 ? String(body.password).trim() : undefined
                  )
                : null;
            return { ...created, temporaryPassword: cred?.ephemeralPassword || null };
          }
        );
        await authService.flushPendingPersistence();
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/users/import/preview',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const preview = previewBulkOrdinaryUsersImport(state, {
          tenantId: tenant.tenantId,
          format: String(req.body?.format || 'CSV').toUpperCase() === 'JSON' ? 'JSON' : 'CSV',
          content: String(req.body?.content || ''),
          fieldMapping: req.body?.fieldMapping,
          defaultUserCategoryRoleId: req.body?.defaultUserCategoryRoleId,
        });
        res.json({ ok: true, preview });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/control-plane/institutions/:institutionId/users/import/execute',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);

        const { result } = await repository.executeTransaction(
          'DEV_EXECUTE_BULK_USERS_IMPORT',
          { requireAcidTransactions: true },
          (draftState) =>
            executeBulkOrdinaryUsersImport(draftState, auth.user, {
              tenantId: tenant.tenantId,
              format: String(req.body?.format || 'CSV').toUpperCase() === 'JSON' ? 'JSON' : 'CSV',
              content: String(req.body?.content || ''),
              fieldMapping: req.body?.fieldMapping,
              activationStatus: req.body?.activationStatus,
              defaultUserCategoryRoleId: req.body?.defaultUserCategoryRoleId,
            })
        );
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/institutions/:institutionId/users/:userId/lifecycle',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions'], repository),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);

        const { result: user } = await repository.executeTransaction(
          'DEV_UPDATE_ORDINARY_USER_LIFECYCLE',
          { requireAcidTransactions: true },
          (draftState) => {
            const updated = updateOrdinaryUserLifecycle(draftState, auth.user, {
              tenantId: tenant.tenantId,
              userId: req.params.userId,
              activationStatus: req.body?.activationStatus,
              userCategoryRoleId: req.body?.userCategoryRoleId,
              reason: req.body?.reason,
            });
            if (req.body?.activationStatus === 'SUSPENDED' || req.body?.activationStatus === 'REVOKED') {
              authService.revokeAllSessionsForUser(draftState, updated.id);
            }
            return updated;
          }
        );
        if (req.body?.activationStatus === 'SUSPENDED' || req.body?.activationStatus === 'REVOKED') {
          await authService.flushPendingPersistence();
        }
        res.json({ ok: true, user });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/institutions/:institutionId/onboarding-policy',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:manage_institutions', 'platform:configure_studio'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);

        const { result: policy } = await repository.executeTransaction(
          'DEV_UPDATE_USER_ONBOARDING_POLICY',
          { requireAcidTransactions: true },
          (draftState) =>
            configureTenantUserOnboardingPolicy(draftState, auth.user, {
              tenantId: tenant.tenantId,
              allowPublicSelfSignup: req.body?.allowPublicSelfSignup,
              requirePreRegistrationMatch: req.body?.requirePreRegistrationMatch,
              requireEmailVerification: req.body?.requireEmailVerification,
              allowedEmailDomains: req.body?.allowedEmailDomains,
              defaultUserCategoryRoleId: req.body?.defaultUserCategoryRoleId,
            })
        );
        res.json({ ok: true, onboardingPolicy: policy });
      } catch (err) {
        next(err);
      }
    }
  );

  const EXPRESS_PLATFORM_IDENTITY_DEFAULTS = {
    productName: 'DORMEX',
    productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
    logoMonogram: 'DX',
    supportEmail: 'support@dormex.local',
    brandAccentHex: '#0F4C81',
    defaultPageSize: 25,
    defaultPrioritySharePct: 25,
  };
  const ALLOWED_EXPRESS_IDENTITY_KEYS = new Set([
    'productName',
    'productTagline',
    'logoMonogram',
    'supportEmail',
    'brandAccentHex',
    'defaultPageSize',
    'defaultPrioritySharePct',
    'reason',
    'expectedVersion',
  ]);

  app.get(
    '/api/v1/developer/control-plane/platform-identity',
    requirePlatformDeveloperSession,
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const saved = (state.platformIdentity || {}) as unknown as Record<string, unknown>;
        res.json({
          ok: true,
          platformIdentity: {
            productName:
              typeof saved.productName === 'string' && saved.productName.trim()
                ? saved.productName
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.productName,
            productTagline:
              typeof saved.productTagline === 'string' && saved.productTagline.trim()
                ? saved.productTagline
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.productTagline,
            logoMonogram:
              typeof saved.logoMonogram === 'string' && saved.logoMonogram.trim()
                ? saved.logoMonogram
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.logoMonogram,
            supportEmail:
              typeof saved.supportEmail === 'string' && saved.supportEmail.trim()
                ? saved.supportEmail
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.supportEmail,
            brandAccentHex:
              typeof saved.brandAccentHex === 'string' && saved.brandAccentHex.trim()
                ? saved.brandAccentHex
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.brandAccentHex,
            defaultPageSize:
              typeof saved.defaultPageSize === 'number' && Number.isInteger(saved.defaultPageSize)
                ? saved.defaultPageSize
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.defaultPageSize,
            defaultPrioritySharePct:
              typeof saved.defaultPrioritySharePct === 'number' &&
              Number.isInteger(saved.defaultPrioritySharePct)
                ? saved.defaultPrioritySharePct
                : EXPRESS_PLATFORM_IDENTITY_DEFAULTS.defaultPrioritySharePct,
            version: typeof saved.version === 'number' ? saved.version : 1,
            updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
            updatedByEmail:
              typeof saved.updatedByEmail === 'string'
                ? saved.updatedByEmail
                : typeof saved.updatedBy === 'string'
                  ? saved.updatedBy
                  : null,
          },
          defaults: EXPRESS_PLATFORM_IDENTITY_DEFAULTS,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/developer/control-plane/platform-identity',
    requirePlatformDeveloperSession,
    requirePlatformPermission(['platform:configure_identity'], repository, 'ANY'),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
          string,
          unknown
        >;
        for (const key of Object.keys(body)) {
          if (!ALLOWED_EXPRESS_IDENTITY_KEYS.has(key)) {
            throw new DomainRuleError(
              'UNKNOWN_CONFIG_KEY',
              `Configuration key '${key}' is not allowed or cannot be changed via Platform Identity settings.`,
              400
            );
          }
        }

        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (reason.length < 5) {
          throw new DomainRuleError(
            'REASON_REQUIRED',
            'Enter an audit reason (minimum 5 characters) explaining why you changed platform configuration.',
            400
          );
        }

        const productName =
          body.productName === undefined
            ? undefined
            : typeof body.productName === 'string'
              ? body.productName.trim()
              : null;
        if (
          productName !== undefined &&
          (!productName || productName.length < 2 || productName.length > 60)
        ) {
          throw new DomainRuleError('VALIDATION_ERROR', 'productName must be 2–60 characters.', 400);
        }

        const productTagline =
          body.productTagline === undefined
            ? undefined
            : typeof body.productTagline === 'string'
              ? body.productTagline.trim()
              : null;
        if (
          productTagline !== undefined &&
          (!productTagline || productTagline.length < 4 || productTagline.length > 180)
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'productTagline must be 4–180 characters.',
            400
          );
        }

        const logoMonogram =
          body.logoMonogram === undefined
            ? undefined
            : typeof body.logoMonogram === 'string'
              ? body.logoMonogram.trim().toUpperCase()
              : null;
        if (
          logoMonogram !== undefined &&
          (!logoMonogram || !/^[A-Z0-9]{1,4}$/.test(logoMonogram))
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'logoMonogram must be 1–4 uppercase letters or digits.',
            400
          );
        }

        const supportEmail =
          body.supportEmail === undefined
            ? undefined
            : typeof body.supportEmail === 'string'
              ? body.supportEmail.trim().toLowerCase()
              : null;
        if (
          supportEmail !== undefined &&
          (!supportEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail))
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'supportEmail must be a valid email address.',
            400
          );
        }

        const brandAccentHex =
          body.brandAccentHex === undefined
            ? undefined
            : typeof body.brandAccentHex === 'string'
              ? body.brandAccentHex.trim().toUpperCase()
              : null;
        if (
          brandAccentHex !== undefined &&
          (!brandAccentHex || !/^#[0-9A-F]{6}$/.test(brandAccentHex))
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'brandAccentHex must be a 6-digit hex color like #0F4C81.',
            400
          );
        }

        const defaultPageSize =
          body.defaultPageSize === undefined ? undefined : Number(body.defaultPageSize);
        if (
          defaultPageSize !== undefined &&
          (!Number.isInteger(defaultPageSize) || defaultPageSize < 10 || defaultPageSize > 100)
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'defaultPageSize must be an integer between 10 and 100.',
            400
          );
        }

        const defaultPrioritySharePct =
          body.defaultPrioritySharePct === undefined
            ? undefined
            : Number(body.defaultPrioritySharePct);
        if (
          defaultPrioritySharePct !== undefined &&
          (!Number.isInteger(defaultPrioritySharePct) ||
            defaultPrioritySharePct < 5 ||
            defaultPrioritySharePct > 50)
        ) {
          throw new DomainRuleError(
            'VALIDATION_ERROR',
            'defaultPrioritySharePct must be an integer between 5 and 50 (default 25%).',
            400
          );
        }

        const expectedVersion =
          body.expectedVersion === undefined ? undefined : Number(body.expectedVersion);

        const { result: saved } = await repository.executeTransaction(
          'DEV_UPDATE_PLATFORM_IDENTITY',
          { requireAcidTransactions: true },
          (draftState) => {
            const existing = (draftState.platformIdentity || {}) as unknown as Record<string, unknown>;
            const currentVersion = typeof existing.version === 'number' ? existing.version : 1;
            if (
              expectedVersion !== undefined &&
              Number.isFinite(expectedVersion) &&
              expectedVersion !== currentVersion
            ) {
              throw new DomainRuleError(
                'CONFIG_VERSION_CONFLICT',
                `Configuration was updated by someone else (expected v${expectedVersion}, current v${currentVersion}). Refresh and retry.`,
                409
              );
            }
            const nowIso = new Date().toISOString();
            const nextDoc = {
              ...EXPRESS_PLATFORM_IDENTITY_DEFAULTS,
              ...existing,
              ...(productName !== undefined ? { productName } : {}),
              ...(productTagline !== undefined ? { productTagline } : {}),
              ...(logoMonogram !== undefined ? { logoMonogram } : {}),
              ...(supportEmail !== undefined ? { supportEmail } : {}),
              ...(brandAccentHex !== undefined ? { brandAccentHex } : {}),
              ...(defaultPageSize !== undefined ? { defaultPageSize } : {}),
              ...(defaultPrioritySharePct !== undefined ? { defaultPrioritySharePct } : {}),
              version: currentVersion + 1,
              updatedAt: nowIso,
              updatedBy: auth.user.email || auth.user.id,
              updatedByEmail: auth.user.email || auth.user.id,
            };
            draftState.platformIdentity = nextDoc as unknown as typeof draftState.platformIdentity;
            appendAuditEvent(draftState, {
              tenantId: PLATFORM_TENANT_ID,
              category: 'DEVELOPER_ACTIVITY',
              actor: auth.user,
              action: 'PLATFORM_IDENTITY_CONFIG_UPDATED',
              targetResource: 'platform/identity',
              organizationalScope: PLATFORM_TENANT_ID,
              outcome: 'SUCCESS',
              reason: `${reason} [v${nextDoc.version}, product=${nextDoc.productName}, pageSize=${nextDoc.defaultPageSize}, priorityShare=${nextDoc.defaultPrioritySharePct}%]`,
            });
            return nextDoc;
          }
        );

        res.json({ ok: true, platformIdentity: saved });
      } catch (err) {
        next(err);
      }
    }
  );
}
