/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Versioned Authoritative Backend API (/api/v1/*) for DORMEX Platform.
 *
 * Enforces:
 * - Three strict trust boundaries: Public Platform, Institutional Tenants (slug-scoped), Restricted Platform Developer Portal (/devographics).
 * - Institutional CHIEF_WARDEN (SUPER_ADMIN) receives 403 FORBIDDEN on all /api/v1/developer/* endpoints.
 * - Routes and URL slugs never grant permissions; backend derives identity, institution, role, and resource scope from server-managed HttpOnly session.
 * - Transactional persistence through DurableTransactionalRepository.
 * - Real GitHub Issue sync with PII/secret redaction, idempotency, PENDING_SYNC fallback, and signed webhook receiver.
 */

import crypto from 'crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import {
  appendAuditEvent,
  approveRoomChangeTransfer,
  authorizeOperation,
  confirmSeatAllocation,
  DomainRuleError,
  joinWaitingRoomQueue,
  saveFloorPlanRevisionDraft,
  saveHierarchyRevisionDraft,
  setPriorityWindowState,
  transitionFloorPlanRevision,
  transitionHierarchyRevision,
  validateAndApplyBrandingConfig,
  validateFloorPlanRevision,
} from '../domain/engine';
import {
  getGitHubIntegrationStatus,
  syncPlatformRequestToGitHub,
  verifyGitHubWebhookSignature,
} from '../domain/githubIntegration';
import { DurableTransactionalRepository } from '../domain/repository';
import { validateStartupConfiguration } from '../domain/envConfig';
import {
  assertDeveloperProvisioningAuthority,
  isOperationalInstitutionState,
} from '../domain/governanceEngine';
import { upsertOrgUnitNode } from '../domain/hierarchyEngine';
import { grantAuthorityAssignment, revokeAuthorityAssignment } from '../domain/authorizationEngine';
import { registerGovernanceRoutes } from './governanceRoutes';
import { registerPolicyRoutes } from './policyRoutes';
import { registerPlatformControlPlaneRoutes } from './platformControlPlaneRoutes';
import { registerDatabaseAdminRoutes } from './databaseAdminRoutes';
import {
  activatePreRegisteredOrdinaryUser,
  configureTenantUserOnboardingPolicy,
  createOfficePersonnelAccount,
  createOrdinaryUserAccount,
  executeBulkOrdinaryUsersImport,
  listOfficePersonnelForTenant,
  listOrdinaryUsersForTenant,
  listRolesByNamespace,
  previewBulkOrdinaryUsersImport,
  setRoleStatusInStudio,
  updateOfficePersonnelAccount,
  updateOrdinaryUserLifecycle,
  upsertRoleInThreeTierStudio,
} from '../domain/threeTierIdentityEngine';
import type { DistributedJobQueueService } from '../domain/jobQueue';
import { createDefaultHierarchySchema, createDefaultTenantConfig, slugifyInstitutionName } from '../domain/seed';
import {
  buildSessionClearCookieHeader,
  buildSessionSetCookieHeader,
  extractVerifiedSessionIdFromCookie,
  filterStateForTenantScope,
  getSessionSecurityDiagnostics,
  InstitutionalAuthService,
  PLATFORM_TENANT_ID,
} from '../domain/sessionAuth';
import {
  AuthenticatedSessionInfo,
  HostelBuilding,
  InstitutionAccessRequest,
  InstitutionLifecycleState,
  OrgUnitType,
  PlatformChangeRequest,
  PlatformRequestCategory,
  PlatformRequestLifecycleState,
  PlatformStateSnapshot,
  RoomRecord,
  SeatRecord,
  TenantBrandingConfig,
} from '../domain/types';

export type V1AuthenticatedRequest = Request & {
  correlationId?: string;
  authSession?: AuthenticatedSessionInfo;
  rawBodyBuffer?: Buffer;
};

interface SlidingRateBucket {
  timestamps: number[];
}

const VALID_REQUEST_CATEGORIES: PlatformRequestCategory[] = [
  'BUG_REPORT',
  'FEATURE_REQUEST',
  'CONFIGURATION_CHANGE',
  'MODULE_ACTIVATION',
  'INTEGRATION_REQUEST',
  'SECURITY_ISSUE',
  'DATA_EXPORT_MIGRATION',
  'UI_UX_IMPROVEMENT',
];

const VALID_REQUEST_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

const VALID_REQUEST_LIFECYCLE: PlatformRequestLifecycleState[] = [
  'SUBMITTED',
  'ISSUE_CREATED',
  'UNDER_REVIEW',
  'ACCEPTED',
  'NEEDS_INFORMATION',
  'REJECTED',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
];

const RESERVED_SLUGS = new Set([
  'about',
  'platform',
  'security',
  'contact',
  'request-access',
  'institution-request',
  'request-status',
  'login',
  'privacy',
  'terms',
  'devographics',
  'api',
  'ws',
  'assets',
  'admin',
  'staff',
  'student',
  'support',
  'developer',
]);

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf-8');
  const bb = Buffer.from(b, 'utf-8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function sanitizePlatformRequestForInstitution(req: PlatformChangeRequest): PlatformChangeRequest {
  return {
    ...req,
    internalDeveloperNotes: [],
    githubIssue: req.githubIssue
      ? {
          ...req.githubIssue,
          issueUrl: req.githubIssue.isPubliclyVisible ? req.githubIssue.issueUrl : null,
          repository: req.githubIssue.isPubliclyVisible ? req.githubIssue.repository : 'restricted',
        }
      : null,
  };
}

export function registerV1ApiRoutes(deps: {
  app: Express;
  repository: DurableTransactionalRepository;
  authService: InstitutionalAuthService;
  jobQueue?: DistributedJobQueueService;
  broadcastToAuthorizedTenants: (
    eventType: string,
    affectedTenantId: string | 'ALL',
    payload?: Record<string, unknown>
  ) => void;
  requireAuthenticatedSession: (req: Request, res: Response, next: NextFunction) => void;
  isSecureRequest: (req: Request) => boolean;
  getConnectedClientsCount: () => number;
  githubFetchImpl?: typeof fetch;
}) {
  const {
    app,
    repository,
    authService,
    jobQueue,
    broadcastToAuthorizedTenants,
    requireAuthenticatedSession,
    isSecureRequest,
    getConnectedClientsCount,
    githubFetchImpl,
  } = deps;

  const publicRateBuckets = new Map<string, SlidingRateBucket>();

  function enforceRateLimit(key: string, maxRequests: number, windowMs: number) {
    const now = Date.now();
    const bucket = publicRateBuckets.get(key) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs);
    if (bucket.timestamps.length >= maxRequests) {
      throw new DomainRuleError(
        'RATE_LIMIT_EXCEEDED',
        'Too many requests from this network address. Please wait a few minutes before trying again.',
        429
      );
    }
    bucket.timestamps.push(now);
    publicRateBuckets.set(key, bucket);
  }

  /**
   * Strict Platform Developer Trust Boundary Middleware.
   * Rejects unauthenticated callers (401) AND rejects ALL institutional users—including CHIEF_WARDEN / SUPER_ADMIN—with 403.
   */
  function requirePlatformDeveloperSession(req: Request, res: Response, next: NextFunction) {
    requireAuthenticatedSession(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      const auth = (req as V1AuthenticatedRequest).authSession;
      if (
        !auth ||
        auth.user.tenantId !== PLATFORM_TENANT_ID ||
        auth.user.canonicalRole !== 'DEVELOPER_OBSERVER'
      ) {
        // Record unauthorized boundary crossing attempt in audit trail
        if (auth) {
          void repository
            .executeTransaction('AUDIT_DEVELOPER_BOUNDARY_DENIED', {}, (draftState) => {
              appendAuditEvent(draftState, {
                tenantId: auth.user.tenantId,
                category: 'SECURITY_EVENT',
                actor: auth.user,
                action: 'DEVELOPER_PORTAL_ACCESS_DENIED',
                targetResource: req.originalUrl,
                organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
                outcome: 'DENIED',
                reason: `Institutional role '${auth.user.canonicalRole}' attempted to access restricted platform developer endpoint.`,
              });
            })
            .catch(() => {});
        }
        next(
          new DomainRuleError(
            'DEVELOPER_TRUST_BOUNDARY_REQUIRED',
            'Forbidden: Platform developer credentials are required. Institutional administrators (including Chief Wardens) cannot access /devographics or /api/v1/developer/* APIs.',
            403
          )
        );
        return;
      }
      next();
    });
  }

  /**
   * Resolves :institutionId (accepts stable tenantId OR URL slug) and enforces strict multi-tenant isolation.
   */
  function resolveAuthorizedInstitution(
    state: PlatformStateSnapshot,
    auth: AuthenticatedSessionInfo,
    institutionIdOrSlug: string
  ): TenantBrandingConfig {
    if (auth.user.tenantId === PLATFORM_TENANT_ID) {
      throw new DomainRuleError(
        'INSTITUTIONAL_SESSION_REQUIRED',
        'Platform developer accounts must use /api/v1/developer/* endpoints rather than institutional tenant operational endpoints.',
        403
      );
    }

    const cleanParam = String(institutionIdOrSlug || '').trim();
    const tenant = state.tenants.find(
      (t) => t.tenantId === cleanParam || t.slug.toLowerCase() === cleanParam.toLowerCase()
    );

    if (!tenant) {
      throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Requested institution does not exist.', 404);
    }

    if (tenant.tenantId !== auth.user.tenantId) {
      throw new DomainRuleError(
        'TENANT_BOUNDARY_VIOLATION',
        'Forbidden: Cross-tenant access denied. Your session is strictly bound to your own institution.',
        403
      );
    }

    if (!isOperationalInstitutionState(tenant.lifecycleState)) {
      throw new DomainRuleError(
        'INSTITUTION_NOT_ACTIVE',
        `Institution '${tenant.institutionName}' is currently ${tenant.lifecycleState}.`,
        403
      );
    }

    return tenant;
  }

  function requireStaffOrAdmin(auth: AuthenticatedSessionInfo) {
    if (
      auth.user.canonicalRole !== 'CHIEF_WARDEN' &&
      auth.user.canonicalRole !== 'HOSTEL_OFFICE' &&
      auth.user.canonicalRole !== 'WARDEN' &&
      auth.user.canonicalRole !== 'DEPUTY_WARDEN'
    ) {
      throw new DomainRuleError(
        'STAFF_ROLE_REQUIRED',
        'Forbidden: Institutional staff or administrative authority is required for this endpoint.',
        403
      );
    }
  }

  function requireAdminOrOffice(auth: AuthenticatedSessionInfo) {
    if (auth.user.canonicalRole !== 'CHIEF_WARDEN' && auth.user.canonicalRole !== 'HOSTEL_OFFICE') {
      throw new DomainRuleError(
        'ADMIN_AUTHORITY_REQUIRED',
        'Forbidden: Institutional administrator (Chief Warden or Hostel Office) authority is required.',
        403
      );
    }
  }

  // ============================================================================
  // PUBLIC PLATFORM ROUTES (SAFE METADATA & RATE-LIMITED ACCESS REQUESTS)
  // ============================================================================

  // Public Platform Institution Discovery Directory (safe active institution metadata only — zero PII or developer internals)
  app.get('/api/v1/public/institutions', (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const activeInstitutions = state.tenants
      .filter((t) => isOperationalInstitutionState(t.lifecycleState))
      .map((t) => {
        const activeBuildings = state.buildings.filter(
          (b) => b.tenantId === t.tenantId && b.lifecycleState === 'ACTIVE'
        );
        const openCycles = state.cycles.filter(
          (c) => c.tenantId === t.tenantId && c.status === 'ACTIVE'
        );
        return {
          tenantId: t.tenantId,
          slug: t.slug,
          institutionName: t.institutionName,
          systemDisplayName: t.systemDisplayName,
          institutionLogoText: t.institutionLogoText,
          accentColorHex: t.accentColorHex,
          loginPageSubtitle: t.loginPageSubtitle,
          terminology: t.terminology,
          activeBuildingCount: activeBuildings.length,
          openCycleCount: openCycles.length,
          portalPath: `/i/${t.slug}`,
          loginPath: `/i/${t.slug}/login`,
        };
      });

    res.json({
      ok: true,
      platformIdentity: {
        productName: state.platformIdentity.productName,
        productTagline: state.platformIdentity.productTagline,
        logoMonogram: state.platformIdentity.logoMonogram,
      },
      institutions: activeInstitutions,
      totalActive: activeInstitutions.length,
    });
  });

  // Safe Public Institution Metadata Lookup by Slug (powers /i/:institution/* & /<slug>/login — zero operational PII)
  app.get('/api/v1/public/institutions/:slug', (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const state = repository.getStateSnapshot();
      const tenant = state.tenants.find((t) => t.slug.toLowerCase() === slug);
      if (!tenant) {
        throw new DomainRuleError('INSTITUTION_NOT_FOUND', `No institutional portal exists for slug '${slug}'.`, 404);
      }

      const activeBuildings = state.buildings
        .filter((b) => b.tenantId === tenant.tenantId && b.lifecycleState === 'ACTIVE')
        .map((b) => ({
          id: b.id,
          code: b.code,
          name: b.name,
          campus: b.campusName,
          genderPolicy: b.genderPolicy,
          floorCount: b.totalFloors,
        }));

      const publicNotices = state.cycles
        .filter((c) => c.tenantId === tenant.tenantId && c.status === 'ACTIVE')
        .map((c) => ({
          id: `notice_cycle_${c.id}`,
          category: 'Allocation Cycle',
          title: `${c.name} (${c.academicSession}) is open`,
          summary: c.priorityWindowOpen
            ? 'Priority residential allocation window is currently active alongside standard applications.'
            : 'Standard residential allocation window is currently accepting eligible applicants.',
          publishedAt: c.priorityWindowClosesAt,
        }));

      res.json({
        ok: true,
        institution: {
          tenantId: tenant.tenantId,
          slug: tenant.slug,
          institutionName: tenant.institutionName,
          systemDisplayName: tenant.systemDisplayName,
          institutionLogoText: tenant.institutionLogoText,
          lifecycleState: tenant.lifecycleState,
          loginPageSubtitle: tenant.loginPageSubtitle,
          accentColorHex: tenant.accentColorHex,
          terminology: tenant.terminology,
          roleLabels: tenant.roleLabels,
          enabledModules: tenant.enabledModules,
          activeBuildings,
          publicNotices,
          supportGuidance: `Authenticated residents and staff of ${tenant.institutionName} can sign in at /i/${tenant.slug}/login to manage accommodation, verification, and operational requests.`,
        },
        platformIdentity: {
          productName: state.platformIdentity.productName,
          productTagline: state.platformIdentity.productTagline,
          logoMonogram: state.platformIdentity.logoMonogram,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Route-Agnostic Authenticated Context Resolution (backend determines workspace & permissions, never URL paths)
  app.get('/api/v1/app/session-context', requireAuthenticatedSession, (req: Request, res: Response) => {
    const auth = (req as V1AuthenticatedRequest).authSession!;
    const isDeveloper = auth.user.tenantId === PLATFORM_TENANT_ID;
    let recommendedPath = '/app';
    if (isDeveloper) {
      recommendedPath = '/dev';
    } else if (auth.user.canonicalRole === 'STUDENT') {
      recommendedPath = '/app/student';
    } else if (auth.user.canonicalRole === 'HOSTEL_OFFICE') {
      recommendedPath = '/app/hostel-office';
    } else if (auth.user.canonicalRole === 'DEPUTY_WARDEN') {
      recommendedPath = '/app/deputy-warden';
    } else if (auth.user.canonicalRole === 'WARDEN') {
      recommendedPath = '/app/warden';
    } else if (auth.user.canonicalRole === 'CHIEF_WARDEN') {
      recommendedPath = '/app/chief-warden';
    }

    res.json({
      ok: true,
      context: {
        userId: auth.user.id,
        name: auth.user.name,
        email: auth.user.email,
        tenantId: auth.user.tenantId,
        institutionSlug: isDeveloper ? null : auth.tenant.slug,
        institutionName: isDeveloper ? null : auth.tenant.institutionName,
        canonicalRole: auth.user.canonicalRole,
        roleDisplayLabel: isDeveloper
          ? 'Platform Developer'
          : auth.tenant.roleLabels[auth.user.canonicalRole] || auth.user.canonicalRole,
        permissions: auth.effectivePermissions,
        isDeveloper,
        recommendedPath,
      },
    });
  });

  // Public Institution Access Request Submission (Rate-Limited)
  app.post('/api/v1/institution-requests', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ip = getClientIp(req);
      enforceRateLimit(`inst_req_submit:${ip}`, 10, 15 * 60 * 1000);

      const {
        institutionName,
        requestedSlug,
        institutionType,
        officialEmail,
        contactFullName,
        contactRoleTitle,
        contactPhone,
        officialDomain,
        estimatedStudents,
        estimatedBuildings,
        desiredModules,
        notes,
      } = req.body || {};

      const cleanName = String(institutionName || '').trim();
      const cleanEmail = String(officialEmail || '').trim().toLowerCase();
      const cleanContact = String(contactFullName || '').trim();
      const cleanRoleTitle = String(contactRoleTitle || '').trim();

      if (cleanName.length < 3) {
        throw new DomainRuleError('VALIDATION_ERROR', 'Institution name must be at least 3 characters.', 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new DomainRuleError('VALIDATION_ERROR', 'A valid official institutional email address is required.', 400);
      }
      if (cleanContact.length < 2) {
        throw new DomainRuleError('VALIDATION_ERROR', 'Primary contact full name is required.', 400);
      }

      const candidateSlug = slugifyInstitutionName(String(requestedSlug || cleanName));
      if (candidateSlug.length < 2 || RESERVED_SLUGS.has(candidateSlug)) {
        throw new DomainRuleError(
          'INVALID_SLUG',
          `Requested URL slug '${candidateSlug}' is reserved or invalid. Choose a distinct institutional slug (e.g. 'sit', 'nit-campus').`,
          422
        );
      }

      const rawAccessCode = `DXR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const accessCodeHash = sha256Hex(rawAccessCode);

      const { result: created } = await repository.executeTransaction(
        'SUBMIT_INSTITUTION_ACCESS_REQUEST',
        { requireAcidTransactions: true },
        (draftState) => {
          draftState.institutionAccessRequests = draftState.institutionAccessRequests || [];
          const existingTenantSlug = draftState.tenants.find(
            (t) => t.slug.toLowerCase() === candidateSlug.toLowerCase()
          );
          if (existingTenantSlug) {
            throw new DomainRuleError(
              'SLUG_ALREADY_TAKEN',
              `The institutional slug '${candidateSlug}' is already registered. Please propose an alternative slug.`,
              409
            );
          }

          const nowIso = new Date().toISOString();
          const seq = String(draftState.institutionAccessRequests.length + 1).padStart(4, '0');
          const reqId = `ireq_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
          const reqRef = `DORMEX-REQ-${new Date().getFullYear()}-${seq}`;

          const record: InstitutionAccessRequest = {
            id: reqId,
            requestRef: reqRef,
            accessCodeHash,
            institutionName: cleanName,
            requestedSlug: candidateSlug,
            institutionType: ['UNIVERSITY', 'COLLEGE', 'SCHOOL', 'POLYTECHNIC', 'RESEARCH_INSTITUTE', 'OTHER'].includes(
              institutionType
            )
              ? institutionType
              : 'UNIVERSITY',
            officialEmail: cleanEmail,
            contactFullName: cleanContact,
            contactRoleTitle: cleanRoleTitle || 'Institution Administrator',
            contactPhone: contactPhone ? String(contactPhone).trim() : undefined,
            officialDomain: officialDomain ? String(officialDomain).trim().toLowerCase() : undefined,
            estimatedStudents: Math.max(1, Number(estimatedStudents) || 100),
            estimatedBuildings: Math.max(1, Number(estimatedBuildings) || 1),
            desiredModules: Array.isArray(desiredModules)
              ? desiredModules.map((m) => String(m).trim()).filter(Boolean)
              : ['ALLOCATION_20_15_5', 'FLOOR_PLAN_EDITOR', 'HIERARCHY_BUILDER'],
            notes: String(notes || '').trim().slice(0, 2000),
            status: 'REQUESTED',
            submittedAt: nowIso,
            updatedAt: nowIso,
            reviewedByDeveloperId: null,
            reviewDecisionNotes: null,
            provisionedTenantId: null,
            provisionedSlug: null,
          };

          draftState.institutionAccessRequests.unshift(record);
          return record;
        }
      );

      res.status(201).json({
        ok: true,
        request: {
          id: created.id,
          requestRef: created.requestRef,
          institutionName: created.institutionName,
          requestedSlug: created.requestedSlug,
          status: created.status,
          submittedAt: created.submittedAt,
        },
        accessCode: rawAccessCode,
        statusCheckPath: `/request-status`,
        message:
          'Institutional access request received. Save your Request Reference and Verification Code to track approval and provisioning status.',
      });
    } catch (err) {
      next(err);
    }
  });

  // Public Request Status Lookup (Requires Matching Request Reference/ID + Verification Code)
  app.get('/api/v1/institution-requests/:requestId', (req: Request, res: Response, next: NextFunction) => {
    try {
      const ip = getClientIp(req);
      enforceRateLimit(`inst_req_lookup:${ip}`, 30, 15 * 60 * 1000);

      const lookupKey = String(req.params.requestId || '').trim();
      const accessCode = String(
        req.query.accessCode || req.headers['x-request-access-code'] || ''
      ).trim();

      if (!lookupKey || !accessCode) {
        throw new DomainRuleError(
          'VERIFICATION_CODE_REQUIRED',
          'Both request reference (or ID) and verification access code are required to view request status.',
          400
        );
      }

      const state = repository.getStateSnapshot();
      const rec = (state.institutionAccessRequests || []).find(
        (r) =>
          r.id === lookupKey || r.requestRef.toUpperCase() === lookupKey.toUpperCase()
      );

      if (!rec || !timingSafeHexEqual(sha256Hex(accessCode), rec.accessCodeHash)) {
        throw new DomainRuleError(
          'REQUEST_NOT_FOUND_OR_INVALID_CODE',
          'No matching institutional access request was found for that reference and verification code.',
          404
        );
      }

      res.json({
        ok: true,
        request: {
          id: rec.id,
          requestRef: rec.requestRef,
          institutionName: rec.institutionName,
          requestedSlug: rec.requestedSlug,
          institutionType: rec.institutionType,
          status: rec.status,
          submittedAt: rec.submittedAt,
          updatedAt: rec.updatedAt,
          reviewDecisionNotes: rec.reviewDecisionNotes,
          provisionedSlug: rec.provisionedSlug,
          portalLoginPath: rec.provisionedSlug ? `/${rec.provisionedSlug}/login` : null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION A: AUTHENTICATION & DEVELOPER AUTH ENDPOINTS
  // ============================================================================

  app.post('/api/v1/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { tenantId, institutionSlug, identifier, password } = req.body || {};
      const ipAddress = getClientIp(req);
      const userAgent = req.headers['user-agent'] || 'unknown';

      await authService.syncFromSharedStore();
      const { result, state } = await repository.executeTransaction('V1_AUTH_LOGIN', {}, (draftState) => {
        return authService.authenticateLogin(draftState, {
          tenantId: tenantId ? String(tenantId).trim() : undefined,
          institutionSlug: institutionSlug ? String(institutionSlug).trim() : undefined,
          identifier: String(identifier || ''),
          password: String(password || ''),
          ipAddress,
          userAgent,
        });
      });
      await authService.flushPendingPersistence();

      res.setHeader(
        'Set-Cookie',
        buildSessionSetCookieHeader(result.session.sessionId, isSecureRequest(req))
      );

      const scopedState = filterStateForTenantScope(state, result.authInfo.user.tenantId);
      const workspacePath =
        result.authInfo.user.canonicalRole === 'STUDENT'
          ? `/${result.authInfo.tenant.slug}/student`
          : result.authInfo.user.canonicalRole === 'CHIEF_WARDEN'
            ? `/${result.authInfo.tenant.slug}/admin`
            : `/${result.authInfo.tenant.slug}/staff`;

      res.json({
        ok: true,
        auth: result.authInfo,
        redirectPath: workspacePath,
        state: scopedState,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/auth/logout', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessionId = extractVerifiedSessionIdFromCookie(req.headers.cookie);
      await repository.executeTransaction('V1_AUTH_LOGOUT', {}, (draftState) => {
        authService.logoutSession(draftState, sessionId);
      });
      await authService.flushPendingPersistence();
      res.setHeader('Set-Cookie', buildSessionClearCookieHeader(isSecureRequest(req)));
      res.json({ ok: true, authenticated: false });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/auth/session', async (req: Request, res: Response) => {
    const mongo = repository.getMongoAdapter();
    if (mongo && mongo.isConnected()) {
      await authService.syncFromSharedStore();
      await repository.syncFromBackingStore();
    }
    const sessionId = extractVerifiedSessionIdFromCookie(req.headers.cookie);
    const fullState = repository.getStateSnapshot();

    if (!sessionId) {
      res.json({ ok: true, authenticated: false });
      return;
    }

    try {
      const authInfo = authService.validateSession(fullState, sessionId);
      const isDeveloper = authInfo.user.tenantId === PLATFORM_TENANT_ID;
      const scopedState = filterStateForTenantScope(fullState, authInfo.user.tenantId);
      res.json({
        ok: true,
        authenticated: true,
        trustBoundary: isDeveloper ? 'PLATFORM_DEVELOPER' : 'INSTITUTIONAL_TENANT',
        auth: authInfo,
        state: scopedState,
      });
    } catch (err) {
      res.setHeader('Set-Cookie', buildSessionClearCookieHeader(isSecureRequest(req)));
      res.json({
        ok: true,
        authenticated: false,
        reason: (err as Error).message,
      });
    }
  });

  app.post('/api/v1/auth/refresh', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const fullState = repository.getStateSnapshot();
      const refreshed = authService.refreshSession(
        fullState,
        auth.sessionId,
        getClientIp(req),
        req.headers['user-agent'] || 'unknown'
      );
      await authService.flushPendingPersistence();
      res.setHeader(
        'Set-Cookie',
        buildSessionSetCookieHeader(refreshed.session.sessionId, isSecureRequest(req))
      );
      res.json({ ok: true, auth: refreshed.authInfo });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/auth/revoke', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { result: revokedCount } = await repository.executeTransaction('V1_AUTH_REVOKE', {}, (draftState) => {
        return authService.revokeAllSessionsForUser(draftState, auth.user.id);
      });
      await authService.flushPendingPersistence();
      res.setHeader('Set-Cookie', buildSessionClearCookieHeader(isSecureRequest(req)));
      broadcastToAuthorizedTenants('session:check', auth.user.tenantId === PLATFORM_TENANT_ID ? 'ALL' : auth.user.tenantId);
      res.json({ ok: true, revokedSessions: revokedCount });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/auth/password/forgot', async (req: Request, res: Response, next: NextFunction) => {
    try {
      enforceRateLimit(`pwd_forgot:${getClientIp(req)}`, 8, 15 * 60 * 1000);
      const { institutionSlug, tenantId, identifier } = req.body || {};
      const { result } = await repository.executeTransaction('V1_PASSWORD_FORGOT', {}, (draftState) => {
        return authService.initiatePasswordRecovery(draftState, {
          institutionSlug: institutionSlug ? String(institutionSlug) : undefined,
          tenantId: tenantId ? String(tenantId) : undefined,
          identifier: String(identifier || ''),
        });
      });
      await authService.flushPendingPersistence();
      res.json({
        ok: true,
        ...result,
        message: 'If a matching active institutional account exists, recovery instructions have been recorded.',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/auth/password/reset', async (req: Request, res: Response, next: NextFunction) => {
    try {
      enforceRateLimit(`pwd_reset:${getClientIp(req)}`, 8, 15 * 60 * 1000);
      const { token, newPassword } = req.body || {};
      await repository.executeTransaction('V1_PASSWORD_RESET', {}, async (draftState) => {
        await authService.completePasswordResetAtomic(draftState, {
          token: String(token || ''),
          newPassword: String(newPassword || ''),
        });
      });
      await authService.flushPendingPersistence();
      res.json({ ok: true, message: 'Password updated successfully. You may now sign in.' });
    } catch (err) {
      next(err);
    }
  });

  // Developer Auth Endpoints (Restricted Trust Boundary for /devographics)
  app.get('/api/v1/developer/auth/status', (_req: Request, res: Response) => {
    const status = authService.hasDeveloperOwnerConfigured();
    res.json({
      ok: true,
      ownerConfigured: status.configured,
      configuredViaEnvironment: status.viaEnv,
    });
  });

  app.post('/api/v1/developer/auth/claim-owner', async (req: Request, res: Response, next: NextFunction) => {
    try {
      enforceRateLimit(`dev_claim:${getClientIp(req)}`, 10, 15 * 60 * 1000);
      const { name, email, password } = req.body || {};
      const { result } = await repository.executeTransaction(
        'CLAIM_PLATFORM_DEVELOPER_OWNER',
        { requireAcidTransactions: true },
        (draftState) => {
          return authService.claimPlatformDeveloperOwner(draftState, {
            name: String(name || ''),
            email: String(email || ''),
            password: String(password || ''),
            ipAddress: getClientIp(req),
            userAgent: req.headers['user-agent'] || 'unknown',
          });
        }
      );
      await authService.flushPendingPersistence();

      res.setHeader(
        'Set-Cookie',
        buildSessionSetCookieHeader(result.session.sessionId, isSecureRequest(req))
      );
      res.status(201).json({
        ok: true,
        trustBoundary: 'PLATFORM_DEVELOPER',
        auth: result.authInfo,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/developer/auth/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, password } = req.body || {};
      await authService.syncFromSharedStore();
      const { result } = await repository.executeTransaction('DEVELOPER_AUTH_LOGIN', {}, (draftState) => {
        return authService.authenticateDeveloperLogin(draftState, {
          email: String(email || ''),
          password: String(password || ''),
          ipAddress: getClientIp(req),
          userAgent: req.headers['user-agent'] || 'unknown',
        });
      });
      await authService.flushPendingPersistence();

      res.setHeader(
        'Set-Cookie',
        buildSessionSetCookieHeader(result.session.sessionId, isSecureRequest(req))
      );
      res.json({
        ok: true,
        trustBoundary: 'PLATFORM_DEVELOPER',
        auth: result.authInfo,
      });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION B: INSTITUTION ENDPOINTS
  // ============================================================================

  app.get('/api/v1/institutions/current', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, auth.user.tenantId);
      res.json({ ok: true, institution: tenant });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({ ok: true, institution: tenant });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/configuration', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({
        ok: true,
        configuration: {
          tenantId: tenant.tenantId,
          slug: tenant.slug,
          lifecycleState: tenant.lifecycleState,
          terminology: tenant.terminology,
          roleLabels: tenant.roleLabels,
          enabledModules: tenant.enabledModules,
          allowedHierarchyTypes: tenant.allowedHierarchyTypes,
          customDomain: tenant.customDomain,
          loginPageSubtitle: tenant.loginPageSubtitle,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/configuration', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { tenantUpdates, dryRunOnly } = req.body || {};
      const { result: validation, state } = await repository.executeTransaction(
        'V1_UPDATE_INSTITUTION_CONFIG',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return validateAndApplyBrandingConfig(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            tenantUpdates,
            dryRunOnly: Boolean(dryRunOnly),
          });
        }
      );
      if (!dryRunOnly && validation.valid) {
        broadcastToAuthorizedTenants('branding:updated', auth.user.tenantId, {});
      }
      res.json({
        ok: validation.valid,
        validation,
        institution: state.tenants.find((t) => t.tenantId === auth.user.tenantId),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/modules', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({ ok: true, tenantId: tenant.tenantId, enabledModules: tenant.enabledModules });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/branding', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({
        ok: true,
        branding: {
          institutionName: tenant.institutionName,
          systemDisplayName: tenant.systemDisplayName,
          institutionLogoText: tenant.institutionLogoText,
          accentColorHex: tenant.accentColorHex,
          loginPageSubtitle: tenant.loginPageSubtitle,
          terminology: tenant.terminology,
          roleLabels: tenant.roleLabels,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION C: STUDENT ENDPOINTS
  // ============================================================================

  app.get('/api/v1/institutions/:institutionId/students/me', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      if (auth.user.canonicalRole !== 'STUDENT' || !auth.user.studentId) {
        throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'This endpoint is scoped to authenticated students.', 403);
      }
      const student = state.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
      if (!student) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student profile not found.', 404);
      res.json({ ok: true, student });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/students/me', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { program, academicYear } = req.body || {};
      const { result: student } = await repository.executeTransaction(
        'V1_STUDENT_UPDATE_PROFILE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          if (auth.user.canonicalRole !== 'STUDENT' || !auth.user.studentId) {
            throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'Only students can update their own student profile.', 403);
          }
          const stu = draftState.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
          if (!stu) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student profile not found.', 404);
          if (program && String(program).trim()) stu.department = String(program).trim().slice(0, 120);
          if (academicYear !== undefined) {
            const yr = Number(academicYear);
            if (yr >= 1 && yr <= 6) stu.academicYear = yr;
          }
          return stu;
        }
      );
      res.json({ ok: true, student });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/students/me/application', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      if (!auth.user.studentId) throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'Student profile required.', 403);
      const stu = state.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
      if (!stu) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found.', 404);
      res.json({
        ok: true,
        application: {
          studentId: stu.id,
          registrationNumber: stu.registrationNumber,
          status: stu.applicationStatus,
          quotaCategory: stu.quotaCategory,
          documents: stu.documents,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/applications', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { quotaCategory, program } = req.body || {};
      const { result: stu } = await repository.executeTransaction(
        'V1_SUBMIT_APPLICATION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          if (!auth.user.studentId) throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'Student role required.', 403);
          const student = draftState.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
          if (!student) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found.', 404);
          if (quotaCategory === 'STANDARD' || quotaCategory === 'PRIORITY') {
            student.quotaCategory = quotaCategory;
          }
          if (program && String(program).trim()) {
            student.department = String(program).trim();
          }
          if (student.applicationStatus === 'DRAFT' || student.applicationStatus === 'REJECTED') {
            student.applicationStatus = 'SUBMITTED';
          }
          appendAuditEvent(draftState, {
            tenantId: tenant.tenantId,
            category: 'INSTITUTIONAL_AUDIT',
            actor: auth.user,
            action: 'STUDENT_APPLICATION_SUBMITTED',
            targetResource: student.registrationNumber,
            organizationalScope: `self:${student.id}`,
            outcome: 'SUCCESS',
            reason: `Submitted accommodation application (${student.quotaCategory}).`,
          });
          return student;
        }
      );
      broadcastToAuthorizedTenants('student:application_submitted', auth.user.tenantId, { studentId: stu.id });
      res.status(201).json({ ok: true, applicationStatus: stu.applicationStatus, student: stu });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/students/me/allocation', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      if (!auth.user.studentId) throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'Student role required.', 403);
      const stu = state.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
      if (!stu) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found.', 404);
      const queueEntries = state.waitingRoom.filter((w) => w.studentId === stu.id && w.tenantId === tenant.tenantId);
      const seat = stu.allocatedSeatId ? state.seats.find((s) => s.id === stu.allocatedSeatId) : null;
      res.json({ ok: true, allocatedSeat: seat, queueEntries });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/students/me/accommodation', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      if (!auth.user.studentId) throw new DomainRuleError('STUDENT_ROLE_REQUIRED', 'Student role required.', 403);
      const stu = state.students.find((s) => s.id === auth.user.studentId && s.tenantId === tenant.tenantId);
      if (!stu) throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found.', 404);
      const seat = stu.allocatedSeatId ? state.seats.find((s) => s.id === stu.allocatedSeatId) : null;
      const room = stu.allocatedRoomId ? state.rooms.find((r) => r.id === stu.allocatedRoomId) : null;
      const building = stu.allocatedBuildingId
        ? state.buildings.find((b) => b.id === stu.allocatedBuildingId)
        : null;
      res.json({
        ok: true,
        accommodation: {
          building,
          room,
          seat,
          feeCleared: stu.feeCleared,
          keyStatus: stu.keyStatus,
          clearanceStatus: stu.clearanceStatus,
          history: stu.accommodationHistory,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/room-change-requests', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { targetSeatId, reason } = req.body || {};
      const { result: rc } = await repository.executeTransaction(
        'V1_REQUEST_ROOM_CHANGE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const targetStuId = auth.user.studentId || String(req.body.studentId || '');
          const actor = authorizeOperation(draftState, auth.user.id, 'room_change:request', {
            targetTenantId: tenant.tenantId,
            targetStudentId: targetStuId,
          });
          const stu = draftState.students.find((s) => s.id === targetStuId && s.tenantId === tenant.tenantId);
          if (!stu || !stu.allocatedSeatId) {
            throw new DomainRuleError('NO_CURRENT_ALLOCATION', 'Active room allocation is required before requesting a room change.', 400);
          }
          const currentSeat = draftState.seats.find((s) => s.id === stu.allocatedSeatId)!;
          const targetSeat = draftState.seats.find((s) => s.id === targetSeatId && s.tenantId === tenant.tenantId);
          if (!targetSeat || targetSeat.status !== 'AVAILABLE') {
            throw new DomainRuleError('TARGET_SEAT_UNAVAILABLE', 'Selected destination seat is unavailable.', 409);
          }
          const record = {
            id: `rc_${Date.now().toString(36)}`,
            tenantId: tenant.tenantId,
            studentId: stu.id,
            studentName: stu.fullName,
            currentBuildingId: currentSeat.buildingId,
            currentSeatId: currentSeat.id,
            currentRoomNumber: currentSeat.roomNumber,
            targetBuildingId: targetSeat.buildingId,
            targetSeatId: targetSeat.id,
            targetRoomNumber: targetSeat.roomNumber,
            reason: String(reason || 'Transfer requested').trim(),
            status: 'PENDING' as const,
            reviewedByUserId: null,
            decisionNotes: null,
            createdAt: new Date().toISOString(),
            decidedAt: null,
          };
          draftState.roomChanges.unshift(record);
          appendAuditEvent(draftState, {
            tenantId: tenant.tenantId,
            category: 'INSTITUTIONAL_AUDIT',
            actor,
            action: 'ROOM_CHANGE_REQUESTED',
            targetResource: `${currentSeat.roomNumber} -> ${targetSeat.roomNumber}`,
            organizationalScope: `${tenant.tenantId}/${currentSeat.buildingId}`,
            outcome: 'SUCCESS',
            reason: record.reason,
          });
          return record;
        }
      );
      broadcastToAuthorizedTenants('student:room_change_requested', auth.user.tenantId, { roomChangeId: rc.id });
      res.status(201).json({ ok: true, roomChange: rc });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/students/me/notifications', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const notifications = state.notifications.filter(
        (n) =>
          n.tenantId === tenant.tenantId &&
          (!n.recipientStudentId || n.recipientStudentId === auth.user.studentId) &&
          (n.recipientRole === 'ALL' || n.recipientRole === auth.user.canonicalRole)
      );
      res.json({ ok: true, notifications });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION D: STAFF & OPERATIONAL ENDPOINTS
  // ============================================================================

  app.get('/api/v1/institutions/:institutionId/staff/me/workspace', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);

      const scopedBuildings =
        auth.user.canonicalRole === 'WARDEN' || auth.user.canonicalRole === 'DEPUTY_WARDEN'
          ? state.buildings.filter(
              (b) => b.tenantId === tenant.tenantId && b.id === auth.user.assignedBuildingId
            )
          : state.buildings.filter((b) => b.tenantId === tenant.tenantId);

      const allowedBuildingIds = new Set(scopedBuildings.map((b) => b.id));
      const pendingRoomChanges = state.roomChanges.filter(
        (rc) =>
          rc.tenantId === tenant.tenantId &&
          rc.status === 'PENDING' &&
          (auth.user.canonicalRole === 'CHIEF_WARDEN' ||
            auth.user.canonicalRole === 'HOSTEL_OFFICE' ||
            allowedBuildingIds.has(rc.currentBuildingId))
      );
      const openComplaints = state.complaints.filter(
        (c) =>
          c.tenantId === tenant.tenantId &&
          c.status !== 'RESOLVED' &&
          (auth.user.canonicalRole === 'CHIEF_WARDEN' ||
            auth.user.canonicalRole === 'HOSTEL_OFFICE' ||
            allowedBuildingIds.has(c.buildingId))
      );

      res.json({
        ok: true,
        workspace: {
          staffUser: auth.user,
          institution: { tenantId: tenant.tenantId, slug: tenant.slug, institutionName: tenant.institutionName },
          scopedBuildings,
          counts: {
            buildings: scopedBuildings.length,
            pendingRoomChanges: pendingRoomChanges.length,
            openComplaints: openComplaints.length,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/buildings/:buildingId/overview', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const building = state.buildings.find(
        (b) => b.id === req.params.buildingId && b.tenantId === tenant.tenantId
      );
      if (!building) throw new DomainRuleError('BUILDING_NOT_FOUND', 'Building not found.', 404);

      if (
        (auth.user.canonicalRole === 'WARDEN' || auth.user.canonicalRole === 'DEPUTY_WARDEN') &&
        auth.user.assignedBuildingId !== building.id
      ) {
        throw new DomainRuleError(
          'BUILDING_SCOPE_VIOLATION',
          'Forbidden: Your institutional role is scoped strictly to your assigned building.',
          403
        );
      }

      const floors = state.floors.filter((f) => f.buildingId === building.id);
      const rooms = state.rooms.filter((r) => r.buildingId === building.id);
      const seats = state.seats.filter((s) => s.buildingId === building.id);
      const complaints = state.complaints.filter((c) => c.buildingId === building.id);
      res.json({ ok: true, building, floors, rooms, seats, complaints });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/students', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      let students = state.students.filter((s) => s.tenantId === tenant.tenantId);
      if (auth.user.canonicalRole === 'WARDEN' || auth.user.canonicalRole === 'DEPUTY_WARDEN') {
        students = students.filter((s) => s.allocatedBuildingId === auth.user.assignedBuildingId);
      }
      res.json({ ok: true, students });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/requests', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const roomChanges = state.roomChanges.filter(
        (rc) =>
          rc.tenantId === tenant.tenantId &&
          (auth.user.canonicalRole === 'CHIEF_WARDEN' ||
            auth.user.canonicalRole === 'HOSTEL_OFFICE' ||
            rc.currentBuildingId === auth.user.assignedBuildingId)
      );
      const complaints = state.complaints.filter(
        (c) =>
          c.tenantId === tenant.tenantId &&
          (auth.user.canonicalRole === 'CHIEF_WARDEN' ||
            auth.user.canonicalRole === 'HOSTEL_OFFICE' ||
            c.buildingId === auth.user.assignedBuildingId)
      );
      res.json({ ok: true, roomChanges, complaints });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/requests/:requestId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const { kind, decision, status, notes } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_UPDATE_OPERATIONAL_REQUEST',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          if (kind === 'ROOM_CHANGE' || req.params.requestId.startsWith('rc_')) {
            return approveRoomChangeTransfer(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              roomChangeId: req.params.requestId,
              decision: decision === 'REJECTED' ? 'REJECTED' : 'APPROVED',
              decisionNotes: String(notes || 'Processed via operational desk.'),
            });
          }
          const cmp = draftState.complaints.find(
            (c) => c.id === req.params.requestId && c.tenantId === tenant.tenantId
          );
          if (!cmp) throw new DomainRuleError('REQUEST_NOT_FOUND', 'Operational request not found.', 404);
          authorizeOperation(draftState, auth.user.id, 'complaint:manage', {
            targetTenantId: tenant.tenantId,
            targetBuildingId: cmp.buildingId,
          });
          cmp.status = status || 'IN_PROGRESS';
          cmp.handledByUserId = auth.user.id;
          cmp.resolutionNotes = notes ? String(notes) : cmp.resolutionNotes;
          cmp.updatedAt = new Date().toISOString();
          return cmp;
        }
      );
      broadcastToAuthorizedTenants('operations:request_updated', auth.user.tenantId, { requestId: req.params.requestId });
      res.json({ ok: true, updated: result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/documents/:documentId/verification', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { decision, rejectionReason } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_VERIFY_DOCUMENT',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const actor = authorizeOperation(draftState, auth.user.id, 'application:verify_documents', {
            targetTenantId: tenant.tenantId,
          });
          const stu = draftState.students.find(
            (s) => s.tenantId === tenant.tenantId && s.documents.some((d) => d.id === req.params.documentId)
          );
          if (!stu) throw new DomainRuleError('DOCUMENT_NOT_FOUND', 'Document not found.', 404);
          const doc = stu.documents.find((d) => d.id === req.params.documentId)!;
          doc.status = decision === 'REJECTED' ? 'REJECTED' : 'VERIFIED';
          doc.verifiedByUserId = actor.id;
          doc.rejectionReason = doc.status === 'REJECTED' ? String(rejectionReason || 'Verification rejected.') : null;
          if (doc.status === 'VERIFIED' && stu.documents.every((d) => d.status === 'VERIFIED')) {
            stu.applicationStatus = 'APPROVED';
            stu.documentsVerified = true;
            stu.isEligibleForAllocation = true;
          }
          appendAuditEvent(draftState, {
            tenantId: tenant.tenantId,
            category: 'INSTITUTIONAL_AUDIT',
            actor,
            action: `DOCUMENT_${doc.status}`,
            targetResource: `${stu.registrationNumber}:${doc.fileName}`,
            organizationalScope: tenant.tenantId,
            outcome: 'SUCCESS',
            reason: doc.rejectionReason || 'Document verified by Hostel Office.',
          });
          return { studentId: stu.id, document: doc };
        }
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/staff/:staffId/delegations', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { deputyName, deputyEmail, deputyPassword } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_CREATE_DELEGATION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const supervisor = draftState.users.find(
            (u) => u.id === req.params.staffId && u.tenantId === tenant.tenantId && u.active
          );
          if (!supervisor || !supervisor.assignedBuildingId) {
            throw new DomainRuleError('SUPERVISOR_NOT_FOUND', 'Supervising Warden with assigned building not found.', 404);
          }
          authorizeOperation(draftState, auth.user.id, 'deputy:appoint', {
            targetTenantId: tenant.tenantId,
            targetBuildingId: supervisor.assignedBuildingId,
          });
          const cleanEmail = String(deputyEmail || '').trim().toLowerCase();
          if (!deputyName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            throw new DomainRuleError('VALIDATION_ERROR', 'Deputy name and valid email are required.', 400);
          }
          if (draftState.users.some((u) => u.tenantId === tenant.tenantId && u.email.toLowerCase() === cleanEmail)) {
            throw new DomainRuleError('EMAIL_ALREADY_EXISTS', 'A user with this email already exists in the institution.', 409);
          }
          const nowIso = new Date().toISOString();
          const depId = `usr_deputy_${crypto.randomBytes(6).toString('hex')}`;
          const deputyUser = {
            id: depId,
            tenantId: tenant.tenantId,
            name: String(deputyName).trim(),
            email: cleanEmail,
            internalRoleId: 'role_deputy_warden',
            canonicalRole: 'DEPUTY_WARDEN' as const,
            assignedBuildingId: supervisor.assignedBuildingId,
            supervisingWardenId: supervisor.id,
            studentId: null,
            active: true,
            appointedBy: auth.user.id,
            appointedAt: nowIso,
            sessionVersion: 1,
          };
          draftState.users.push(deputyUser);
          const edge = {
            id: `auth_del_${crypto.randomBytes(6).toString('hex')}`,
            tenantId: tenant.tenantId,
            principalUserId: depId,
            internalRoleId: 'role_deputy_warden',
            scopeType: 'BUILDING' as const,
            scopeTargetId: supervisor.assignedBuildingId,
            delegatedByUserId: supervisor.id,
            active: true,
            grantedAt: nowIso,
            revokedAt: null,
          };
          draftState.authorityEdges = draftState.authorityEdges || [];
          draftState.authorityEdges.push(edge);
          const cred = authService.provisionOrRotateEvaluationCredential(
            draftState,
            depId,
            deputyPassword ? String(deputyPassword) : undefined
          );
          return { delegation: edge, deputyUser, initialPassword: cred.ephemeralPassword };
        }
      );
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/v1/institutions/:institutionId/staff/:staffId/delegations/:delegationId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      await repository.executeTransaction(
        'V1_REVOKE_DELEGATION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          draftState.authorityEdges = draftState.authorityEdges || [];
          const edge = draftState.authorityEdges.find(
            (e) => e.id === req.params.delegationId && e.tenantId === tenant.tenantId
          );
          if (!edge) throw new DomainRuleError('DELEGATION_NOT_FOUND', 'Delegation record not found.', 404);
          authorizeOperation(draftState, auth.user.id, 'deputy:revoke', {
            targetTenantId: tenant.tenantId,
            targetBuildingId: edge.scopeTargetId,
          });
          edge.active = false;
          edge.revokedAt = new Date().toISOString();
          const depUser = draftState.users.find((u) => u.id === edge.principalUserId);
          if (depUser) {
            depUser.active = false;
            depUser.sessionVersion = (depUser.sessionVersion || 1) + 1;
            authService.revokeAllSessionsForUser(draftState, depUser.id);
          }
        }
      );
      res.json({ ok: true, revokedDelegationId: req.params.delegationId });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION E: BUILDING & FLOOR PLAN ENDPOINTS
  // ============================================================================

  app.get('/api/v1/institutions/:institutionId/buildings', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const buildings = state.buildings.filter((b) => b.tenantId === tenant.tenantId);
      res.json({ ok: true, buildings });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/buildings/proposals', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { code, name, campusName, genderPolicy, floorsCount, roomsPerFloor, seatsPerRoom, submitImmediately } =
        req.body || {};

      const { result: bldg } = await repository.executeTransaction(
        'V1_PROPOSE_BUILDING',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const actor = authorizeOperation(draftState, auth.user.id, 'building:propose', {
            targetTenantId: tenant.tenantId,
          });
          if (!code || !name) {
            throw new DomainRuleError('VALIDATION_ERROR', 'Building code and name are required.', 400);
          }
          const cleanCode = String(code).trim().toUpperCase().slice(0, 6);
          const buildingId = `bldg_${cleanCode.toLowerCase()}_${crypto.randomBytes(4).toString('hex')}`;
          const fCount = Math.max(1, Math.min(4, Number(floorsCount) || 2));
          const rPerFloor = Math.max(1, Math.min(6, Number(roomsPerFloor) || 3));
          const sPerRoom = Math.max(1, Math.min(4, Number(seatsPerRoom) || 2));
          const nowIso = new Date().toISOString();

          const newBldg: HostelBuilding = {
            id: buildingId,
            tenantId: tenant.tenantId,
            code: cleanCode,
            name: String(name).trim(),
            campusName: String(campusName || 'Main Campus').trim(),
            genderPolicy: genderPolicy || 'MALE',
            lifecycleState: submitImmediately ? 'SUBMITTED' : 'PROPOSED',
            proposedByUserId: actor.id,
            approvedByUserId: null,
            decisionReason: submitImmediately ? 'Submitted for approval.' : 'Draft proposal.',
            assignedWardenId: null,
            assignedDeputyWardenId: null,
            totalFloors: fCount,
            totalRooms: fCount * rPerFloor,
            totalPhysicalSeats: fCount * rPerFloor * sPerRoom,
            occupiedSeats: 0,
            floorPlanSvgType: 'COURTYARD_WING',
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          draftState.buildings.push(newBldg);

          for (let f = 1; f <= fCount; f++) {
            const floorId = `flr_${buildingId}_${f}`;
            draftState.floors.push({
              id: floorId,
              tenantId: tenant.tenantId,
              buildingId,
              floorNumber: f,
              label: `Level ${f} — ${newBldg.name}`,
              wing: 'Main Wing',
            });
            for (let r = 1; r <= rPerFloor; r++) {
              const roomNum = `${f}0${r}`;
              const roomId = `rm_${buildingId}_${roomNum}`;
              const roomObj: RoomRecord = {
                id: roomId,
                tenantId: tenant.tenantId,
                buildingId,
                floorId,
                floorNumber: f,
                roomNumber: `${cleanCode}-${roomNum}`,
                capacity: sPerRoom,
                occupiedCount: 0,
                genderRestriction: newBldg.genderPolicy,
                roomType: sPerRoom === 1 ? 'SINGLE' : sPerRoom === 2 ? 'DOUBLE' : 'TRIPLE',
                status: 'OPERATIONAL',
                svgBounds: { x: 40 + ((r - 1) % 3) * 165, y: r <= 3 ? 36 : 196, width: 145, height: 105 },
              };
              draftState.rooms.push(roomObj);
              const labels = ['A', 'B', 'C', 'D'];
              for (let s = 0; s < sPerRoom; s++) {
                const seatObj: SeatRecord = {
                  id: `seat_${buildingId}_${roomNum}_${labels[s]}`,
                  tenantId: tenant.tenantId,
                  buildingId,
                  floorId,
                  roomId,
                  roomNumber: `${cleanCode}-${roomNum}`,
                  seatLabel: labels[s],
                  status: 'AVAILABLE',
                  occupiedByStudentId: null,
                  allocationId: null,
                  features: ['Study Desk'],
                };
                draftState.seats.push(seatObj);
              }
            }
          }
          return newBldg;
        }
      );

      broadcastToAuthorizedTenants('building:proposed', auth.user.tenantId, { buildingId: bldg.id });
      res.status(201).json({ ok: true, building: bldg });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/buildings/:buildingId', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const building = state.buildings.find((b) => b.id === req.params.buildingId && b.tenantId === tenant.tenantId);
      if (!building) throw new DomainRuleError('BUILDING_NOT_FOUND', 'Building not found.', 404);
      res.json({ ok: true, building });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/buildings/:buildingId/floors', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const floors = state.floors.filter(
        (f) => f.buildingId === req.params.buildingId && f.tenantId === tenant.tenantId
      );
      res.json({ ok: true, floors });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/floors/:floorId/floor-plan', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const floor = state.floors.find((f) => f.id === req.params.floorId && f.tenantId === tenant.tenantId);
      if (!floor) throw new DomainRuleError('FLOOR_NOT_FOUND', 'Floor not found.', 404);
      const rooms = state.rooms.filter((r) => r.floorId === floor.id && r.tenantId === tenant.tenantId);
      const seats = state.seats.filter((s) => s.floorId === floor.id && s.tenantId === tenant.tenantId);
      const revisions = (state.floorPlanRevisions || []).filter(
        (r) => r.floorId === floor.id && r.tenantId === tenant.tenantId
      );
      res.json({ ok: true, floor, rooms, seats, revisions });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/floors/:floorId/floor-plan/revisions', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { title, description, proposedRooms, proposedSeats, conflictResolutions, rawImportedSvg } = req.body || {};
      const { result: revision } = await repository.executeTransaction(
        'V1_CREATE_FLOORPLAN_REVISION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const floor = draftState.floors.find((f) => f.id === req.params.floorId && f.tenantId === tenant.tenantId);
          if (!floor) throw new DomainRuleError('FLOOR_NOT_FOUND', 'Floor not found.', 404);
          return saveFloorPlanRevisionDraft(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            buildingId: floor.buildingId,
            floorId: floor.id,
            title: String(title || 'Floor Plan Revision'),
            description: String(description || ''),
            proposedRooms: proposedRooms || [],
            proposedSeats: proposedSeats || [],
            conflictResolutions: conflictResolutions || [],
            rawImportedSvg,
          });
        }
      );
      res.status(201).json({ ok: true, revision });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { title, description, expectedVersion, proposedRooms, proposedSeats, conflictResolutions, rawImportedSvg } =
        req.body || {};
      const { result: revision } = await repository.executeTransaction(
        'V1_PATCH_FLOORPLAN_REVISION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const existing = (draftState.floorPlanRevisions || []).find(
            (r) => r.id === req.params.revisionId && r.tenantId === tenant.tenantId
          );
          if (!existing) throw new DomainRuleError('REVISION_NOT_FOUND', 'Floor plan revision not found.', 404);
          return saveFloorPlanRevisionDraft(draftState, auth.user.id, {
            revisionId: existing.id,
            tenantId: tenant.tenantId,
            buildingId: existing.buildingId,
            floorId: existing.floorId,
            title: String(title || existing.title),
            description: String(description ?? existing.description),
            expectedVersion: expectedVersion !== undefined ? Number(expectedVersion) : existing.version,
            proposedRooms: proposedRooms || existing.proposedRooms,
            proposedSeats: proposedSeats || existing.proposedSeats,
            conflictResolutions: conflictResolutions || existing.conflictResolutions,
            rawImportedSvg,
          });
        }
      );
      res.json({ ok: true, revision });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/validate', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const rev = (state.floorPlanRevisions || []).find(
        (r) => r.id === req.params.revisionId && r.tenantId === tenant.tenantId
      );
      if (!rev) throw new DomainRuleError('REVISION_NOT_FOUND', 'Floor plan revision not found.', 404);
      const report = validateFloorPlanRevision(state, {
        tenantId: tenant.tenantId,
        buildingId: rev.buildingId,
        floorId: rev.floorId,
        proposedRooms: rev.proposedRooms,
        proposedSeats: rev.proposedSeats,
        conflictResolutions: rev.conflictResolutions,
      });
      res.json({ ok: true, report });
    } catch (err) {
      next(err);
    }
  });

  const fpActions: Array<{ pathSuffix: string; targetState: 'SUBMITTED' | 'APPROVED' | 'PUBLISHED' }> = [
    { pathSuffix: 'submit', targetState: 'SUBMITTED' },
    { pathSuffix: 'approve', targetState: 'APPROVED' },
    { pathSuffix: 'publish', targetState: 'PUBLISHED' },
  ];
  for (const action of fpActions) {
    app.post(
      `/api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/${action.pathSuffix}`,
      requireAuthenticatedSession,
      async (req: Request, res: Response, next: NextFunction) => {
        try {
          const auth = (req as V1AuthenticatedRequest).authSession!;
          const { expectedVersion, reason } = req.body || {};
          const { result: revision } = await repository.executeTransaction(
            `V1_FLOORPLAN_${action.targetState}`,
            {
              requireAcidTransactions: true,
              requireAtomicRevisionPublishing: action.targetState === 'PUBLISHED',
            },
            (draftState) => {
              const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
              return transitionFloorPlanRevision(draftState, auth.user.id, {
                tenantId: tenant.tenantId,
                revisionId: req.params.revisionId,
                targetState: action.targetState,
                expectedVersion: expectedVersion !== undefined ? Number(expectedVersion) : undefined,
                reason: String(reason || `Transitioned to ${action.targetState}`),
              });
            }
          );
          broadcastToAuthorizedTenants('floorplan:revision_transitioned', auth.user.tenantId, {
            revisionId: revision.id,
            lifecycleState: revision.lifecycleState,
          });
          res.json({ ok: true, revision });
        } catch (err) {
          next(err);
        }
      }
    );
  }

  app.get('/api/v1/institutions/:institutionId/floors/:floorId/floor-plan/history', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const history = (state.floorPlanRevisions || []).filter(
        (r) => r.floorId === req.params.floorId && r.tenantId === tenant.tenantId
      );
      res.json({ ok: true, history });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION F: ORGANIZATIONAL HIERARCHY & ROLE ENDPOINTS
  // ============================================================================

  app.get('/api/v1/institutions/:institutionId/hierarchy', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({
        ok: true,
        orgUnits: state.orgUnits.filter((u) => u.tenantId === tenant.tenantId),
        graphs: {
          physicalContainmentEdges: (state.physicalContainmentEdges || []).filter((e) => e.tenantId === tenant.tenantId),
          orgMembershipEdges: (state.orgMembershipEdges || []).filter((e) => e.tenantId === tenant.tenantId),
          reportingEdges: (state.reportingEdges || []).filter((e) => e.tenantId === tenant.tenantId),
          authorityEdges: (state.authorityEdges || []).filter((e) => e.tenantId === tenant.tenantId),
          occupancyEdges: (state.occupancyEdges || []).filter((e) => e.tenantId === tenant.tenantId),
        },
        revisions: (state.hierarchyRevisions || []).filter((r) => r.tenantId === tenant.tenantId),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/hierarchy/schema', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({
        ok: true,
        allowedHierarchyTypes: tenant.allowedHierarchyTypes,
        graphLayers: [
          'PHYSICAL_CONTAINMENT',
          'ORGANIZATIONAL_MEMBERSHIP',
          'REPORTING_LINES',
          'AUTHORITY_SCOPES',
          'RESOURCE_OCCUPANCY',
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/hierarchy/nodes', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { unitType, name, code, parentId, linkedPhysicalTargetId } = req.body || {};
      const { result: node } = await repository.executeTransaction(
        'V1_CREATE_HIERARCHY_NODE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return upsertOrgUnitNode(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            unitType: String(unitType || ''),
            name: String(name || ''),
            code: String(code || name || ''),
            parentId: parentId || null,
            linkedPhysicalTargetId: linkedPhysicalTargetId || null,
          });
        }
      );
      res.status(201).json({ ok: true, node });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/hierarchy/nodes/:nodeId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { name, code, parentId, active, unitType, linkedPhysicalTargetId } = req.body || {};
      const { result: node } = await repository.executeTransaction(
        'V1_UPDATE_HIERARCHY_NODE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const existing = draftState.orgUnits.find(
            (u) => u.id === req.params.nodeId && u.tenantId === tenant.tenantId
          );
          if (!existing) throw new DomainRuleError('NODE_NOT_FOUND', 'Hierarchy node not found.', 404);
          return upsertOrgUnitNode(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            orgUnitId: existing.id,
            unitType: unitType ? String(unitType) : String(existing.unitType),
            name: name !== undefined ? String(name) : existing.name,
            code: code !== undefined ? String(code) : existing.code,
            parentId: parentId !== undefined ? (parentId || null) : existing.parentId,
            linkedPhysicalTargetId:
              linkedPhysicalTargetId !== undefined
                ? (linkedPhysicalTargetId || null)
                : existing.linkedPhysicalTargetId,
            active: active !== undefined ? Boolean(active) : existing.active,
          });
        }
      );
      res.json({ ok: true, node });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/hierarchy/changes', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { title, description, proposedOrgUnits, proposedRoles, proposedReportingEdges, proposedAuthorityEdges } = req.body || {};
      const { result: revision } = await repository.executeTransaction(
        'V1_CREATE_HIERARCHY_CHANGE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return saveHierarchyRevisionDraft(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            title: String(title || 'Hierarchy Revision'),
            description: String(description || ''),
            proposedOrgUnits: proposedOrgUnits || draftState.orgUnits.filter((u) => u.tenantId === tenant.tenantId),
            proposedRoles: proposedRoles || draftState.roles.filter((r) => !r.tenantId || r.tenantId === tenant.tenantId),
            proposedReportingEdges:
              proposedReportingEdges || (draftState.reportingEdges || []).filter((e) => e.tenantId === tenant.tenantId),
            proposedAuthorityEdges:
              proposedAuthorityEdges || (draftState.authorityEdges || []).filter((e) => e.tenantId === tenant.tenantId),
          });
        }
      );
      res.status(201).json({ ok: true, revision });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/hierarchy/changes/:changeId/approve', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { publishNow, reason } = req.body || {};
      const { result: revision } = await repository.executeTransaction(
        'V1_APPROVE_HIERARCHY_CHANGE',
        { requireAcidTransactions: true, requireAtomicRevisionPublishing: Boolean(publishNow) },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return transitionHierarchyRevision(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            revisionId: req.params.changeId,
            targetState: publishNow ? 'PUBLISHED' : 'APPROVED',
            reason: String(reason || 'Approved by institutional governance authority.'),
          });
        }
      );
      res.json({ ok: true, revision });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/roles', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const institutionalRoles = state.roles.filter((r) => r.canonicalKey !== 'DEVELOPER_OBSERVER');
      res.json({ ok: true, roles: institutionalRoles, roleLabels: tenant.roleLabels });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/roles', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireAdminOrOffice(auth);
      const { canonicalRole, displayLabel } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_DEFINE_ROLE_LABEL',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          if (!canonicalRole || !displayLabel || canonicalRole === 'DEVELOPER_OBSERVER') {
            throw new DomainRuleError('VALIDATION_ERROR', 'Valid institutional role and displayLabel are required.', 400);
          }
          tenant.roleLabels[canonicalRole as keyof typeof tenant.roleLabels] = String(displayLabel).trim();
          return tenant.roleLabels;
        }
      );
      res.status(201).json({ ok: true, roleLabels: result });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/institutions/:institutionId/roles/:roleId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireAdminOrOffice(auth);
      const { displayLabel } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_UPDATE_ROLE_LABEL',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const role = draftState.roles.find(
            (r) =>
              (r.internalRoleId === req.params.roleId || r.canonicalKey === req.params.roleId) &&
              r.canonicalKey !== 'DEVELOPER_OBSERVER'
          );
          if (!role) throw new DomainRuleError('ROLE_NOT_FOUND', 'Institutional role not found.', 404);
          if (displayLabel) {
            tenant.roleLabels[role.canonicalKey] = String(displayLabel).trim();
          }
          return { role, displayLabel: tenant.roleLabels[role.canonicalKey] };
        }
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/role-assignments', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const {
        principalUserId,
        internalRoleId,
        scopeType,
        scopeTargetId,
        effectiveStart,
        effectiveEnd,
        requiresApproval,
      } = req.body || {};
      const { result: edge } = await repository.executeTransaction(
        'V1_CREATE_ROLE_ASSIGNMENT',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const resolvedScopeType = (scopeType || 'INSTITUTION') as
            | 'INSTITUTION'
            | 'CAMPUS'
            | 'ORG_UNIT'
            | 'BUILDING'
            | 'FLOOR'
            | 'SELF';
          const resolvedScopeTarget =
            scopeTargetId !== undefined && scopeTargetId !== null && String(scopeTargetId).trim() !== ''
              ? String(scopeTargetId).trim()
              : resolvedScopeType === 'INSTITUTION'
                ? tenant.tenantId
                : '';
          return grantAuthorityAssignment(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            principalUserId: String(principalUserId || ''),
            internalRoleId: String(internalRoleId || ''),
            scopeType: resolvedScopeType,
            scopeTargetId: resolvedScopeTarget,
            effectiveStart: effectiveStart ?? null,
            effectiveEnd: effectiveEnd ?? null,
            requiresApproval: Boolean(requiresApproval),
          });
        }
      );
      res.status(201).json({ ok: true, assignment: edge });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/v1/institutions/:institutionId/role-assignments/:assignmentId', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const reason = String(req.body?.reason || 'Revoked via institutional role-assignments API.');
      await repository.executeTransaction(
        'V1_REVOKE_ROLE_ASSIGNMENT',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          revokeAuthorityAssignment(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            assignmentId: req.params.assignmentId,
            reason,
          });
        }
      );
      await authService.flushPendingPersistence();
      res.json({ ok: true, revokedAssignmentId: req.params.assignmentId });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION G: ALLOCATION ENDPOINTS (20 / 15 / 5 INVARIANT)
  // ============================================================================

  app.get('/api/v1/institutions/:institutionId/allocation/cycles', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      res.json({ ok: true, cycles: state.cycles.filter((c) => c.tenantId === tenant.tenantId) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/cycles', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { name, academicSession, priorityWindowOpen, turnDurationSeconds } = req.body || {};
      const { result: cycle } = await repository.executeTransaction(
        'V1_CREATE_ALLOCATION_CYCLE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          authorizeOperation(draftState, auth.user.id, 'allocation:configure_cycle', {
            targetTenantId: tenant.tenantId,
          });
          const cleanName = String(name || '').trim();
          const cleanSession = String(academicSession || '').trim();
          if (cleanName.length < 3 || cleanSession.length < 4) {
            throw new DomainRuleError('VALIDATION_ERROR', 'Cycle name and academicSession are required.', 400);
          }
          const cycleId = `cyc_${tenant.tenantId}_${Date.now().toString(36)}`;
          const created = {
            id: cycleId,
            tenantId: tenant.tenantId,
            name: cleanName,
            academicSession: cleanSession,
            status: 'ACTIVE' as const,
            maxTotalAdmissions: 20,
            standardCapBeforeRelease: 15,
            reservedPriorityPlaces: 5,
            priorityWindowOpen: priorityWindowOpen !== undefined ? Boolean(priorityWindowOpen) : true,
            priorityWindowClosesAt: new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString(),
            admittedStandardCount: 0,
            admittedPriorityCount: 0,
            totalAdmittedCount: 0,
          };
          draftState.cycles.unshift(created);
          const duration = Math.max(60, Number(turnDurationSeconds) || 900);
          draftState.pools.push(
            {
              id: `pool_${cycleId}_general`,
              cycleId,
              tenantId: tenant.tenantId,
              poolCode: 'GENERAL',
              name: 'General Residential Pool',
              active: true,
              activeTurnStudentId: null,
              turnStartedAt: null,
              turnExpiresAt: null,
              turnDurationSeconds: duration,
            },
            {
              id: `pool_${cycleId}_merit`,
              cycleId,
              tenantId: tenant.tenantId,
              poolCode: 'MERIT',
              name: 'Merit & Priority Pool',
              active: true,
              activeTurnStudentId: null,
              turnStartedAt: null,
              turnExpiresAt: null,
              turnDurationSeconds: duration,
            }
          );
          return created;
        }
      );
      res.status(201).json({ ok: true, cycle });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/allocation/cycles/:cycleId', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const cycle = state.cycles.find((c) => c.id === req.params.cycleId && c.tenantId === tenant.tenantId);
      if (!cycle) throw new DomainRuleError('CYCLE_NOT_FOUND', 'Allocation cycle not found.', 404);
      const pools = state.pools.filter((p) => p.cycleId === cycle.id);
      res.json({ ok: true, cycle, pools });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/cycles/:cycleId/open', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { result: cycle } = await repository.executeTransaction(
        'V1_OPEN_CYCLE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return setPriorityWindowState(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            cycleId: req.params.cycleId,
            priorityWindowOpen: true,
          });
        }
      );
      res.json({ ok: true, cycle });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/cycles/:cycleId/close', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { result: cycle } = await repository.executeTransaction(
        'V1_CLOSE_PRIORITY_WINDOW',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return setPriorityWindowState(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            cycleId: req.params.cycleId,
            priorityWindowOpen: false,
          });
        }
      );
      res.json({ ok: true, cycle });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/institutions/:institutionId/allocation/cycles/:cycleId/queue', requireAuthenticatedSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
      const queue = state.waitingRoom.filter(
        (w) => w.cycleId === req.params.cycleId && w.tenantId === tenant.tenantId
      );
      res.json({ ok: true, queue });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/entries', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { cycleId, poolCode, studentId } = req.body || {};
      const { result: entry } = await repository.executeTransaction(
        'V1_JOIN_ALLOCATION_QUEUE',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          return joinWaitingRoomQueue(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            cycleId: String(cycleId || ''),
            poolCode: poolCode === 'MERIT' ? 'MERIT' : 'GENERAL',
            studentId: String(studentId || auth.user.studentId || ''),
          });
        }
      );
      res.status(201).json({ ok: true, entry });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/sessions/:sessionId/confirm', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { seatId, idempotencyKey } = req.body || {};
      const { result } = await repository.executeTransaction(
        'V1_CONFIRM_ALLOCATION_SESSION',
        { requireAcidTransactions: true, requireConcurrentAllocationSafety: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const queueEntry = draftState.waitingRoom.find(
            (w) => w.id === req.params.sessionId && w.tenantId === tenant.tenantId
          );
          if (!queueEntry) {
            throw new DomainRuleError('ALLOCATION_SESSION_NOT_FOUND', 'Booking queue session not found.', 404);
          }
          return confirmSeatAllocation(draftState, auth.user.id, {
            tenantId: tenant.tenantId,
            cycleId: queueEntry.cycleId,
            poolCode: queueEntry.poolCode,
            studentId: queueEntry.studentId,
            seatId: String(seatId || ''),
            idempotencyKey,
          });
        }
      );
      res.json({ ok: true, allocation: result });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/institutions/:institutionId/allocation/sessions/:sessionId/cancel', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { result: cancelled } = await repository.executeTransaction(
        'V1_CANCEL_ALLOCATION_SESSION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const entry = draftState.waitingRoom.find(
            (w) => w.id === req.params.sessionId && w.tenantId === tenant.tenantId
          );
          if (!entry) throw new DomainRuleError('ALLOCATION_SESSION_NOT_FOUND', 'Queue session not found.', 404);
          if (auth.user.canonicalRole === 'STUDENT' && auth.user.studentId !== entry.studentId) {
            throw new DomainRuleError('FORBIDDEN', 'Students can only cancel their own queue entry.', 403);
          }
          entry.status = 'WITHDRAWN';
          return entry;
        }
      );
      res.json({ ok: true, entry: cancelled });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION H: INSTITUTIONAL PLATFORM REQUEST ENDPOINTS (/<slug>/support/requests)
  // ============================================================================

  const handleCreateInstitutionPlatformRequest = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const targetInstitutionParam = req.params.institutionId || auth.user.tenantId;

      const {
        category,
        title,
        summary,
        description,
        problemStatement,
        desiredOutcome,
        businessJustification,
        affectedModules,
        affectedRoles,
        expectedBehavior,
        constraints,
        priority,
        impactUrgency,
        reproductionSteps,
        sanitizedErrorInfo,
        acceptanceCriteria,
        attachments,
      } = req.body || {};

      if (!VALID_REQUEST_CATEGORIES.includes(category)) {
        throw new DomainRuleError(
          'INVALID_CATEGORY',
          `Category must be one of: ${VALID_REQUEST_CATEGORIES.join(', ')}.`,
          400
        );
      }
      const cleanTitle = String(title || '').trim();
      const cleanSummary = String(summary || description || '').trim();
      const cleanProblem = String(problemStatement || description || summary || '').trim();
      if (cleanTitle.length < 5 || cleanSummary.length < 10 || cleanProblem.length < 10) {
        throw new DomainRuleError(
          'VALIDATION_ERROR',
          'Title (5+ chars), summary/description (10+ chars), and problem statement (10+ chars) are required.',
          400
        );
      }

      const corrId = (req as V1AuthenticatedRequest).correlationId || `corr_${Date.now().toString(36)}`;
      const safePriority = (VALID_REQUEST_PRIORITIES as readonly string[]).includes(priority) ? priority : 'MEDIUM';

      // Step 1: Persist to authoritative database FIRST (never lose a request even if GitHub fails)
      const { result: createdRequest, state: postCreateState } = await repository.executeTransaction(
        'CREATE_PLATFORM_CHANGE_REQUEST',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, targetInstitutionParam);
          draftState.platformRequests = draftState.platformRequests || [];
          const seq = String(draftState.platformRequests.length + 1).padStart(4, '0');
          const nowIso = new Date().toISOString();

          const reqRecord: PlatformChangeRequest = {
            id: `preq_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
            requestRef: `REQ-${tenant.slug.toUpperCase().slice(0, 8)}-${seq}`,
            tenantId: tenant.tenantId,
            institutionSlug: tenant.slug,
            institutionName: tenant.institutionName,
            submittedByUserId: auth.user.id,
            submittedByName: auth.user.name,
            submittedByRole: auth.user.canonicalRole,
            category,
            title: cleanTitle.slice(0, 140),
            summary: cleanSummary.slice(0, 1000),
            problemStatement: cleanProblem.slice(0, 3000),
            desiredOutcome: String(desiredOutcome || '').trim().slice(0, 2000),
            businessJustification: String(businessJustification || '').trim().slice(0, 2000),
            affectedModules: Array.isArray(affectedModules)
              ? affectedModules.map((m) => String(m).trim()).filter(Boolean)
              : ['Core Platform'],
            affectedRoles: Array.isArray(affectedRoles)
              ? affectedRoles.map((r) => String(r).trim()).filter(Boolean)
              : [auth.user.canonicalRole],
            expectedBehavior: String(expectedBehavior || '').trim().slice(0, 2000),
            constraints: String(constraints || '').trim().slice(0, 1500),
            priority: safePriority,
            impactUrgency: String(impactUrgency || 'Standard operational impact').trim().slice(0, 500),
            reproductionSteps: reproductionSteps ? String(reproductionSteps).trim().slice(0, 2000) : undefined,
            sanitizedErrorInfo: sanitizedErrorInfo ? String(sanitizedErrorInfo).trim().slice(0, 1500) : undefined,
            acceptanceCriteria: String(acceptanceCriteria || 'Verified in staging and accepted by institution admin.').trim().slice(0, 1500),
            attachments: Array.isArray(attachments)
              ? attachments.slice(0, 5).map((a: { fileName?: string; mimeType?: string; fileSizeBytes?: number }) => ({
                  id: `att_${crypto.randomBytes(3).toString('hex')}`,
                  fileName: String(a.fileName || 'attachment.pdf').replace(/[^a-zA-Z0-9._-]/g, '_'),
                  mimeType: String(a.mimeType || 'application/pdf'),
                  fileSizeBytes: Number(a.fileSizeBytes) || 0,
                  uploadedAt: nowIso,
                }))
              : [],
            lifecycleState: 'SUBMITTED',
            correlationId: corrId,
            githubIssue: null,
            comments: [],
            internalDeveloperNotes: [],
            linkedPullRequests: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          draftState.platformRequests.unshift(reqRecord);

          appendAuditEvent(draftState, {
            tenantId: tenant.tenantId,
            category: 'INSTITUTIONAL_AUDIT',
            actor: auth.user,
            action: 'PLATFORM_CHANGE_REQUEST_SUBMITTED',
            targetResource: `${reqRecord.requestRef} (${reqRecord.category})`,
            organizationalScope: tenant.tenantId,
            outcome: 'SUCCESS',
            reason: reqRecord.title,
          });

          return reqRecord;
        }
      );

      // Step 2: Synchronize to GitHub (idempotent, PII/secret-redacted, SECURITY_ISSUE restricted locally)
      const tenant = postCreateState.tenants.find((t) => t.tenantId === createdRequest.tenantId)!;
      const syncResult = await syncPlatformRequestToGitHub(createdRequest, tenant, {
        fetchImpl: githubFetchImpl,
      });

      const { result: finalRequest } = await repository.executeTransaction(
        'UPDATE_PLATFORM_REQUEST_GITHUB_SYNC',
        { requireAcidTransactions: true },
        (draftState) => {
          const target = (draftState.platformRequests || []).find((r) => r.id === createdRequest.id);
          if (!target) return createdRequest;
          target.githubIssue = syncResult;
          if (syncResult.syncStatus === 'SYNCED') {
            target.lifecycleState = 'ISSUE_CREATED';
          }
          target.updatedAt = new Date().toISOString();
          return target;
        }
      );

      broadcastToAuthorizedTenants('platform_request:created', auth.user.tenantId, {
        requestId: finalRequest.id,
        requestRef: finalRequest.requestRef,
      });

      res.status(201).json({
        ok: true,
        request: sanitizePlatformRequestForInstitution(finalRequest),
      });
    } catch (err) {
      next(err);
    }
  };

  const handleListInstitutionPlatformRequests = (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(
        state,
        auth,
        req.params.institutionId || auth.user.tenantId
      );
      const list = (state.platformRequests || [])
        .filter((r) => r.tenantId === tenant.tenantId)
        .map(sanitizePlatformRequestForInstitution);
      res.json({ ok: true, requests: list });
    } catch (err) {
      next(err);
    }
  };

  const handleGetInstitutionPlatformRequest = (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const state = repository.getStateSnapshot();
      const tenant = resolveAuthorizedInstitution(
        state,
        auth,
        req.params.institutionId || auth.user.tenantId
      );
      const lookupId = req.params.requestId || req.params.id;
      const found = (state.platformRequests || []).find(
        (r) => (r.id === lookupId || r.requestRef === lookupId) && r.tenantId === tenant.tenantId
      );
      if (!found) throw new DomainRuleError('PLATFORM_REQUEST_NOT_FOUND', 'Platform request not found.', 404);
      res.json({ ok: true, request: sanitizePlatformRequestForInstitution(found) });
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/v1/institutions/:institutionId/platform-requests', requireAuthenticatedSession, handleCreateInstitutionPlatformRequest);
  app.get('/api/v1/institutions/:institutionId/platform-requests', requireAuthenticatedSession, handleListInstitutionPlatformRequests);
  app.get('/api/v1/institutions/:institutionId/platform-requests/:requestId', requireAuthenticatedSession, handleGetInstitutionPlatformRequest);

  // Session-bound institutional request contract aliases (tenant derived strictly from HttpOnly session)
  app.post('/api/institution/requests', requireAuthenticatedSession, handleCreateInstitutionPlatformRequest);
  app.get('/api/institution/requests', requireAuthenticatedSession, handleListInstitutionPlatformRequests);
  app.get('/api/institution/requests/:id', requireAuthenticatedSession, handleGetInstitutionPlatformRequest);

  app.post('/api/v1/institutions/:institutionId/platform-requests/:requestId/comments', requireAuthenticatedSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      requireStaffOrAdmin(auth);
      const bodyText = String(req.body?.body || '').trim();
      if (bodyText.length < 2) {
        throw new DomainRuleError('VALIDATION_ERROR', 'Comment body cannot be empty.', 400);
      }

      const { result: updated } = await repository.executeTransaction(
        'ADD_PLATFORM_REQUEST_COMMENT',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
          const found = (draftState.platformRequests || []).find(
            (r) =>
              (r.id === req.params.requestId || r.requestRef === req.params.requestId) &&
              r.tenantId === tenant.tenantId
          );
          if (!found) throw new DomainRuleError('PLATFORM_REQUEST_NOT_FOUND', 'Platform request not found.', 404);

          found.comments.push({
            id: `cmt_${Date.now().toString(36)}`,
            authorUserId: auth.user.id,
            authorName: auth.user.name,
            authorRole: auth.user.canonicalRole,
            authorBoundary: 'INSTITUTION',
            body: bodyText.slice(0, 2000),
            createdAt: new Date().toISOString(),
          });
          found.updatedAt = new Date().toISOString();
          return found;
        }
      );

      res.status(201).json({ ok: true, request: sanitizePlatformRequestForInstitution(updated) });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // SECTION I: RESTRICTED DEVELOPER PORTAL APIs (/api/v1/developer/*)
  // ============================================================================

  app.get('/api/v1/developer/overview', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const activeAdapter = repository.getActiveCapabilities();
    const ghStatus = getGitHubIntegrationStatus();
    const requests = state.platformRequests || [];
    const accessRequests = state.institutionAccessRequests || [];

    res.json({
      ok: true,
      overview: {
        platformIdentity: state.platformIdentity,
        counts: {
          totalInstitutions: state.tenants.length,
          activeInstitutions: state.tenants.filter((t) => isOperationalInstitutionState(t.lifecycleState)).length,
          suspendedInstitutions: state.tenants.filter((t) => t.lifecycleState === 'SUSPENDED').length,
          pendingAccessRequests: accessRequests.filter(
            (r) => r.status === 'REQUESTED' || r.status === 'UNDER_REVIEW' || r.status === 'APPROVED'
          ).length,
          openPlatformRequests: requests.filter(
            (r) => r.lifecycleState !== 'RESOLVED' && r.lifecycleState !== 'CLOSED' && r.lifecycleState !== 'REJECTED'
          ).length,
          pendingGitHubSync: requests.filter(
            (r) => r.githubIssue && (r.githubIssue.syncStatus === 'PENDING_SYNC' || r.githubIssue.syncStatus === 'SYNC_FAILED')
          ).length,
          totalBuildings: state.buildings.length,
          totalUsers: state.users.length,
        },
        storage: {
          activeProvider: state.activeStorageProvider,
          connectionStatus: activeAdapter.connectionStatus,
          schemaVersion: activeAdapter.schemaVersion,
          appliedMigrations: repository.getAppliedMigrations().length,
          mongoDiagnostics: repository.getMongoDiagnostics(),
        },
        sessionSecurity: getSessionSecurityDiagnostics(),
        githubIntegration: ghStatus,
        realtimeConnections: getConnectedClientsCount(),
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.get('/api/v1/developer/institution-requests', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const requests = (state.institutionAccessRequests || []).map(({ accessCodeHash: _hidden, ...rest }) => rest);
    res.json({ ok: true, institutionRequests: requests });
  });

  app.post('/api/v1/developer/institution-requests/:requestId/review', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { status, decisionNotes } = req.body || {};
      const allowedStatuses: InstitutionLifecycleState[] = ['UNDER_REVIEW', 'APPROVED', 'REJECTED'];
      if (!allowedStatuses.includes(status)) {
        throw new DomainRuleError('INVALID_STATUS', 'Review status must be UNDER_REVIEW, APPROVED, or REJECTED.', 400);
      }

      const { result: updated } = await repository.executeTransaction(
        'DEV_REVIEW_INSTITUTION_REQUEST',
        { requireAcidTransactions: true },
        (draftState) => {
          const rec = (draftState.institutionAccessRequests || []).find((r) => r.id === req.params.requestId);
          if (!rec) throw new DomainRuleError('REQUEST_NOT_FOUND', 'Institution access request not found.', 404);
          rec.status = status;
          rec.reviewedByDeveloperId = auth.user.id;
          rec.reviewDecisionNotes = decisionNotes ? String(decisionNotes).trim() : `Marked ${status} by platform developer.`;
          rec.updatedAt = new Date().toISOString();

          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: `INSTITUTION_REQUEST_${status}`,
            targetResource: `${rec.requestRef} (${rec.institutionName})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason: rec.reviewDecisionNotes,
          });

          return rec;
        }
      );

      const { accessCodeHash: _hidden, ...safeRec } = updated;
      res.json({ ok: true, institutionRequest: safeRec });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/developer/institutions', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const institutions = state.tenants.map((t) => ({
      ...t,
      stats: {
        buildingsCount: state.buildings.filter((b) => b.tenantId === t.tenantId).length,
        usersCount: state.users.filter((u) => u.tenantId === t.tenantId).length,
        studentsCount: state.students.filter((s) => s.tenantId === t.tenantId).length,
        openRequestsCount: (state.platformRequests || []).filter(
          (r) => r.tenantId === t.tenantId && r.lifecycleState !== 'CLOSED' && r.lifecycleState !== 'RESOLVED'
        ).length,
      },
    }));
    res.json({ ok: true, institutions });
  });

  // Developer-Controlled Institution Provisioning (from approved access request or direct provisioning)
  app.post('/api/v1/developer/institutions', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const {
        sourceRequestId,
        institutionName,
        slug,
        systemDisplayName,
        institutionLogoText,
        customDomain,
        enabledModules,
        allowedHierarchyTypes,
        adminFullName,
        adminEmail,
        adminPassword,
        startInProvisioning,
        templateId,
      } = req.body || {};

      const cleanInstName = String(institutionName || '').trim();
      const cleanAdminName = String(adminFullName || '').trim();
      const cleanAdminEmail = String(adminEmail || '').trim().toLowerCase();
      const cleanSlug = slugifyInstitutionName(String(slug || cleanInstName));

      if (cleanInstName.length < 3) {
        throw new DomainRuleError('VALIDATION_ERROR', 'Institution name must be at least 3 characters.', 400);
      }
      if (cleanSlug.length < 2 || RESERVED_SLUGS.has(cleanSlug)) {
        throw new DomainRuleError('INVALID_SLUG', `Slug '${cleanSlug}' is reserved or invalid.`, 422);
      }
      if (cleanAdminName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanAdminEmail)) {
        throw new DomainRuleError('VALIDATION_ERROR', 'Initial Chief Warden full name and valid email are required.', 400);
      }

      const { result: provisioned } = await repository.executeTransaction(
        'DEV_PROVISION_INSTITUTION',
        { requireAcidTransactions: true },
        (draftState) => {
          if (draftState.tenants.some((t) => t.slug.toLowerCase() === cleanSlug.toLowerCase())) {
            throw new DomainRuleError('SLUG_ALREADY_EXISTS', `Institution slug '${cleanSlug}' is already in use.`, 409);
          }

          const nowIso = new Date().toISOString();
          const tenantId = `tenant_${cleanSlug.replace(/-/g, '_')}_${crypto.randomBytes(4).toString('hex')}`;
          const selectedTemplate = templateId
            ? (draftState.onboardingTemplates || []).find((tpl) => tpl.id === String(templateId))
            : null;
          const initialLifecycle = startInProvisioning ? 'PROVISIONING' : 'ACTIVE';

          const tenant = createDefaultTenantConfig({
            tenantId,
            slug: cleanSlug,
            institutionName: cleanInstName,
            systemDisplayName: systemDisplayName ? String(systemDisplayName).trim() : undefined,
            institutionLogoText: institutionLogoText ? String(institutionLogoText).trim() : undefined,
            customDomain: customDomain ? String(customDomain).trim() : undefined,
            lifecycleState: initialLifecycle,
            handoverStatus: startInProvisioning ? 'IN_PROVISIONING' : 'HANDED_OVER',
            appliedTemplateId: selectedTemplate ? selectedTemplate.id : null,
            appliedTemplateVersion: selectedTemplate ? selectedTemplate.templateVersion : null,
            primaryColorHex: selectedTemplate?.brandingDefaults.primaryColorHex,
            accentColorHex: selectedTemplate?.brandingDefaults.accentColorHex,
            enabledModules: {
              ...(selectedTemplate ? selectedTemplate.enabledModules : {}),
              ...(enabledModules && typeof enabledModules === 'object' && !Array.isArray(enabledModules)
                ? enabledModules
                : {}),
            },
            allowedHierarchyTypes:
              Array.isArray(allowedHierarchyTypes) && allowedHierarchyTypes.length > 0
                ? allowedHierarchyTypes
                : undefined,
          });
          if (selectedTemplate) {
            tenant.terminology = structuredClone(selectedTemplate.brandingDefaults.terminology);
            tenant.roleLabels = structuredClone(selectedTemplate.roleLabels);
            tenant.hierarchyTemplate = [...selectedTemplate.hierarchyTemplate];
            tenant.workflowStages = [...selectedTemplate.workflowStages];
            tenant.resourceCategories = [...selectedTemplate.resourceCategories];
            tenant.notificationPolicies = {
              operationalDigestEnabled: selectedTemplate.notificationPreferences.operationalDigestEnabled,
              escalationHours: selectedTemplate.notificationPreferences.escalationHours,
              allowStudentRoomChangeNotices: true,
            };
          }

          tenant.provisioningHistory = [
            {
              id: `prov_${crypto.randomBytes(6).toString('hex')}_1`,
              fromState: sourceRequestId ? 'APPROVED' : null,
              toState: 'PROVISIONING',
              actorDeveloperId: auth.user.id,
              reason: sourceRequestId
                ? `Provisioning initiated from access request ${sourceRequestId}.`
                : 'Direct platform developer provisioning initiated.',
              timestamp: nowIso,
            },
            ...(initialLifecycle === 'ACTIVE'
              ? [
                  {
                    id: `prov_${crypto.randomBytes(6).toString('hex')}_2`,
                    fromState: 'PROVISIONING' as const,
                    toState: 'ACTIVE' as const,
                    actorDeveloperId: auth.user.id,
                    reason: `Provisioned tenant '${tenantId}' with URL slug '/${cleanSlug}' and initial Chief Warden '${cleanAdminEmail}'.`,
                    timestamp: nowIso,
                  },
                ]
              : []),
          ];

          draftState.tenants.push(tenant);
          draftState.hierarchySchemas = draftState.hierarchySchemas || [];
          draftState.hierarchySchemas.push(createDefaultHierarchySchema(tenantId));

          const rootOrgId = `org_root_${tenantId}`;
          draftState.orgUnits.push({
            id: rootOrgId,
            tenantId,
            unitType: 'INSTITUTION',
            name: cleanInstName,
            code: `${tenant.institutionLogoText}-ROOT`,
            parentId: null,
            linkedPhysicalTargetId: null,
            active: true,
          });

          const chiefUserId = `usr_chief_${crypto.randomBytes(6).toString('hex')}`;
          const chiefUser = {
            id: chiefUserId,
            tenantId,
            name: cleanAdminName,
            email: cleanAdminEmail,
            internalRoleId: 'role_chief_warden',
            canonicalRole: 'CHIEF_WARDEN' as const,
            assignedBuildingId: null,
            supervisingWardenId: null,
            studentId: null,
            active: true,
            appointedBy: auth.user.id,
            appointedAt: nowIso,
            sessionVersion: 1,
          };
          draftState.users.push(chiefUser);

          draftState.orgMembershipEdges = draftState.orgMembershipEdges || [];
          draftState.orgMembershipEdges.push({
            id: `ome_${chiefUserId}`,
            tenantId,
            orgUnitId: rootOrgId,
            memberUserId: chiefUserId,
            membershipType: 'FACULTY_STAFF',
            active: true,
          });

          draftState.authorityEdges = draftState.authorityEdges || [];
          draftState.authorityEdges.push({
            id: `auth_${chiefUserId}`,
            tenantId,
            principalUserId: chiefUserId,
            internalRoleId: 'role_chief_warden',
            scopeType: 'INSTITUTION',
            scopeTargetId: tenantId,
            delegatedByUserId: null,
            active: true,
            grantedAt: nowIso,
            revokedAt: null,
          });

          const cred = authService.provisionOrRotateEvaluationCredential(
            draftState,
            chiefUserId,
            adminPassword && String(adminPassword).trim().length >= 8 ? String(adminPassword).trim() : undefined
          );

          if (sourceRequestId) {
            const accessReq = (draftState.institutionAccessRequests || []).find((r) => r.id === sourceRequestId);
            if (accessReq) {
              accessReq.status = 'ACTIVE';
              accessReq.reviewedByDeveloperId = auth.user.id;
              accessReq.provisionedTenantId = tenantId;
              accessReq.provisionedSlug = cleanSlug;
              accessReq.reviewDecisionNotes = `Provisioned and activated at /${cleanSlug}/login.`;
              accessReq.updatedAt = nowIso;
            }
          }

          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'INSTITUTION_PROVISIONED',
            targetResource: `${tenantId} (/${cleanSlug})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason: `Provisioned '${cleanInstName}' with slug '/${cleanSlug}' and Chief Warden '${cleanAdminEmail}'.`,
          });

          return {
            institution: tenant,
            initialAdmin: {
              userId: chiefUserId,
              name: cleanAdminName,
              email: cleanAdminEmail,
              temporaryPassword: cred.ephemeralPassword,
              loginPath: `/${cleanSlug}/login`,
            },
          };
        }
      );

      res.status(201).json({ ok: true, ...provisioned });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/developer/institutions/:institutionId', requirePlatformDeveloperSession, (req: Request, res: Response, next: NextFunction) => {
    try {
      const state = repository.getStateSnapshot();
      const tenant = state.tenants.find(
        (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
      );
      if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
      res.json({ ok: true, institution: tenant });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/v1/developer/institutions/:institutionId', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const { systemDisplayName, enabledModules, allowedHierarchyTypes, customDomain, accentColorHex } = req.body || {};
      const { result: updated } = await repository.executeTransaction(
        'DEV_UPDATE_INSTITUTION',
        { requireAcidTransactions: true },
        (draftState) => {
          const tenant = draftState.tenants.find(
            (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
          );
          if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
          // Enforce post-handover authority boundary: developer cannot silently modify institutional config after handover
          assertDeveloperProvisioningAuthority(tenant, 'PATCH /api/v1/developer/institutions/:institutionId');
          if (systemDisplayName) tenant.systemDisplayName = String(systemDisplayName).trim();
          if (enabledModules && typeof enabledModules === 'object' && !Array.isArray(enabledModules)) {
            tenant.enabledModules = { ...tenant.enabledModules, ...enabledModules };
          }
          if (Array.isArray(allowedHierarchyTypes)) tenant.allowedHierarchyTypes = allowedHierarchyTypes as OrgUnitType[];
          if (customDomain !== undefined) tenant.customDomain = String(customDomain).trim();
          if (accentColorHex && /^#[0-9a-fA-F]{6}$/.test(accentColorHex)) tenant.accentColorHex = accentColorHex;
          tenant.version += 1;
          tenant.updatedAt = new Date().toISOString();

          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'INSTITUTION_CONFIG_UPDATED',
            targetResource: `${tenant.tenantId} (/${tenant.slug})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason: 'Updated institution modules, hierarchy schema, or branding configuration.',
          });
          return tenant;
        }
      );
      res.json({ ok: true, institution: updated });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/developer/institutions/:institutionId/suspend', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const reason = String(req.body?.reason || 'Suspended by platform administration.').trim();
      const { result: tenant } = await repository.executeTransaction(
        'DEV_SUSPEND_INSTITUTION',
        { requireAcidTransactions: true },
        (draftState) => {
          const target = draftState.tenants.find(
            (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
          );
          if (!target) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
          const prev = target.lifecycleState;
          target.lifecycleState = 'SUSPENDED';
          target.provisioningHistory = target.provisioningHistory || [];
          target.provisioningHistory.unshift({
            id: `prov_${Date.now().toString(36)}`,
            fromState: prev,
            toState: 'SUSPENDED',
            actorDeveloperId: auth.user.id,
            reason,
            timestamp: new Date().toISOString(),
          });
          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'SECURITY_EVENT',
            actor: auth.user,
            action: 'INSTITUTION_SUSPENDED',
            targetResource: `${target.tenantId} (/${target.slug})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason,
          });
          return target;
        }
      );
      broadcastToAuthorizedTenants('session:check', tenant.tenantId);
      res.json({ ok: true, institution: tenant });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/developer/institutions/:institutionId/activate', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const reason = String(req.body?.reason || 'Activated by platform administration.').trim();
      const { result: tenant } = await repository.executeTransaction(
        'DEV_ACTIVATE_INSTITUTION',
        { requireAcidTransactions: true },
        (draftState) => {
          const target = draftState.tenants.find(
            (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
          );
          if (!target) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
          const prev = target.lifecycleState;
          target.lifecycleState = 'ACTIVE';
          target.provisioningHistory = target.provisioningHistory || [];
          target.provisioningHistory.unshift({
            id: `prov_${Date.now().toString(36)}`,
            fromState: prev,
            toState: 'ACTIVE',
            actorDeveloperId: auth.user.id,
            reason,
            timestamp: new Date().toISOString(),
          });
          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'INSTITUTION_ACTIVATED',
            targetResource: `${target.tenantId} (/${target.slug})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason,
          });
          return target;
        }
      );
      res.json({ ok: true, institution: tenant });
    } catch (err) {
      next(err);
    }
  });

  const handleDevListPlatformRequests = (req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const { tenantId, category, status, priority } = req.query;
    let list = state.platformRequests || [];
    if (tenantId) list = list.filter((r) => r.tenantId === String(tenantId));
    if (category) list = list.filter((r) => r.category === String(category));
    if (status) list = list.filter((r) => r.lifecycleState === String(status));
    if (priority) list = list.filter((r) => r.priority === String(priority));
    res.json({ ok: true, requests: list });
  };

  const handleDevGetPlatformRequest = (req: Request, res: Response, next: NextFunction) => {
    try {
      const state = repository.getStateSnapshot();
      const lookupId = req.params.requestId || req.params.id;
      const found = (state.platformRequests || []).find(
        (r) => r.id === lookupId || r.requestRef === lookupId
      );
      if (!found) throw new DomainRuleError('REQUEST_NOT_FOUND', 'Platform request not found.', 404);
      res.json({ ok: true, request: found });
    } catch (err) {
      next(err);
    }
  };

  app.get('/api/v1/developer/requests', requirePlatformDeveloperSession, handleDevListPlatformRequests);
  app.get('/api/v1/developer/requests/:requestId', requirePlatformDeveloperSession, handleDevGetPlatformRequest);
  app.get('/api/dev/requests', requirePlatformDeveloperSession, handleDevListPlatformRequests);
  app.get('/api/dev/requests/:id', requirePlatformDeveloperSession, handleDevGetPlatformRequest);

  app.patch('/api/v1/developer/requests/:requestId', requirePlatformDeveloperSession, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const {
        lifecycleState,
        priority,
        internalNote,
        publicReply,
        pullRequestUrl,
        githubIssuePubliclyVisible,
      } = req.body || {};

      const { result: updated } = await repository.executeTransaction(
        'DEV_UPDATE_PLATFORM_REQUEST',
        { requireAcidTransactions: true },
        (draftState) => {
          const found = (draftState.platformRequests || []).find(
            (r) => r.id === req.params.requestId || r.requestRef === req.params.requestId
          );
          if (!found) throw new DomainRuleError('REQUEST_NOT_FOUND', 'Platform request not found.', 404);

          const nowIso = new Date().toISOString();

          if (lifecycleState && VALID_REQUEST_LIFECYCLE.includes(lifecycleState)) {
            found.lifecycleState = lifecycleState;
          }
          if (priority && (VALID_REQUEST_PRIORITIES as readonly string[]).includes(priority)) {
            found.priority = priority;
          }
          if (internalNote && String(internalNote).trim()) {
            found.internalDeveloperNotes.push({
              id: `note_${Date.now().toString(36)}`,
              authorDeveloperId: auth.user.id,
              authorName: auth.user.name,
              body: String(internalNote).trim().slice(0, 2000),
              createdAt: nowIso,
            });
          }
          if (publicReply && String(publicReply).trim()) {
            found.comments.push({
              id: `cmt_${Date.now().toString(36)}`,
              authorUserId: auth.user.id,
              authorName: `${auth.user.name} (Platform Team)`,
              authorRole: 'DEVELOPER_OBSERVER',
              authorBoundary: 'PLATFORM_DEVELOPER',
              body: String(publicReply).trim().slice(0, 2000),
              createdAt: nowIso,
            });
          }
          if (pullRequestUrl && String(pullRequestUrl).trim()) {
            const cleanPr = String(pullRequestUrl).trim();
            if (!found.linkedPullRequests.includes(cleanPr)) {
              found.linkedPullRequests.push(cleanPr);
            }
          }
          if (typeof githubIssuePubliclyVisible === 'boolean' && found.githubIssue) {
            found.githubIssue.isPubliclyVisible = githubIssuePubliclyVisible;
          }
          found.updatedAt = nowIso;

          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'DEVELOPER_PLATFORM_REQUEST_UPDATED',
            targetResource: `${found.requestRef} (${found.lifecycleState})`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: 'SUCCESS',
            reason: `Updated request status=${found.lifecycleState}, priority=${found.priority}.`,
          });

          return found;
        }
      );

      broadcastToAuthorizedTenants('platform_request:updated', updated.tenantId, {
        requestId: updated.id,
        lifecycleState: updated.lifecycleState,
      });
      res.json({ ok: true, request: updated });
    } catch (err) {
      next(err);
    }
  });

  const handleDevSyncPlatformRequest = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth = (req as V1AuthenticatedRequest).authSession!;
      const state = repository.getStateSnapshot();
      const lookupId = req.params.requestId || req.params.id;
      const found = (state.platformRequests || []).find(
        (r) => r.id === lookupId || r.requestRef === lookupId
      );
      if (!found) throw new DomainRuleError('REQUEST_NOT_FOUND', 'Platform request not found.', 404);
      const tenant = state.tenants.find((t) => t.tenantId === found.tenantId);

      const syncRecord = await syncPlatformRequestToGitHub(found, tenant, {
        fetchImpl: githubFetchImpl,
      });

      const { result: updated } = await repository.executeTransaction(
        'DEV_RETRY_GITHUB_SYNC',
        { requireAcidTransactions: true },
        (draftState) => {
          const target = (draftState.platformRequests || []).find((r) => r.id === found.id)!;
          target.githubIssue = syncRecord;
          if (syncRecord.syncStatus === 'SYNCED' && target.lifecycleState === 'SUBMITTED') {
            target.lifecycleState = 'ISSUE_CREATED';
          }
          target.updatedAt = new Date().toISOString();

          appendAuditEvent(draftState, {
            tenantId: PLATFORM_TENANT_ID,
            category: 'DEVELOPER_ACTIVITY',
            actor: auth.user,
            action: 'GITHUB_ISSUE_SYNC_ATTEMPTED',
            targetResource: `${target.requestRef} -> ${syncRecord.syncStatus}`,
            organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
            outcome: syncRecord.syncStatus === 'SYNCED' ? 'SUCCESS' : 'DENIED',
            reason: syncRecord.lastSyncError || `Synced issue #${syncRecord.issueNumber}`,
          });
          return target;
        }
      );

      res.json({ ok: true, request: updated, githubSync: syncRecord });
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/v1/developer/requests/:requestId/sync-github', requirePlatformDeveloperSession, handleDevSyncPlatformRequest);
  app.post('/api/dev/requests/:id/sync', requirePlatformDeveloperSession, handleDevSyncPlatformRequest);

  app.get('/api/v1/developer/github/issues', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const status = getGitHubIntegrationStatus();
    const linkedIssues = (state.platformRequests || [])
      .filter((r) => r.githubIssue !== null)
      .map((r) => ({
        requestId: r.id,
        requestRef: r.requestRef,
        tenantId: r.tenantId,
        institutionName: r.institutionName,
        category: r.category,
        priority: r.priority,
        lifecycleState: r.lifecycleState,
        githubIssue: r.githubIssue,
        linkedPullRequests: r.linkedPullRequests,
      }));
    res.json({
      ok: true,
      integration: status,
      linkedIssues,
      recentWebhookEvents: (state.githubWebhookEvents || []).slice(0, 25),
    });
  });

  app.get('/api/v1/developer/modules', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const catalog = [
      { id: 'ALLOCATION_20_15_5', name: '20/15/5 Allocation & Waiting Room Engine', tier: 'CORE' },
      { id: 'FLOOR_PLAN_EDITOR', name: 'Transactional Visual Floor Plan Editor', tier: 'CORE' },
      { id: 'HIERARCHY_BUILDER', name: 'Multi-Graph Organizational Hierarchy Builder', tier: 'CORE' },
      { id: 'DOCUMENT_VERIFICATION', name: 'Student Document Verification & Fees Desk', tier: 'OPERATIONAL' },
      { id: 'COMPLAINTS_TRANSFERS', name: 'Building Complaints & Room Transfer Workflows', tier: 'OPERATIONAL' },
      { id: 'SUPPORT_REQUEST_DESK', name: 'Institutional Platform Change Request Desk', tier: 'PLATFORM' },
    ];
    res.json({
      ok: true,
      modules: catalog,
      storageCapabilities: state.storageCapabilities,
      activeStorageProvider: state.activeStorageProvider,
    });
  });

  app.get('/api/v1/developer/health', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const activeAdapter = repository.getActiveCapabilities();
    res.json({
      ok: true,
      health: {
        status: 'HEALTHY',
        uptimeSeconds: Math.floor(process.uptime()),
        activeStorageProvider: state.activeStorageProvider,
        storageReadiness: activeAdapter.connectionStatus,
        schemaVersion: activeAdapter.schemaVersion,
        appliedMigrations: repository.getAppliedMigrations(),
        mongoDiagnostics: repository.getMongoDiagnostics(),
        sessionSecurity: getSessionSecurityDiagnostics(),
        githubIntegration: getGitHubIntegrationStatus(),
        configValidation: validateStartupConfiguration(),
        connectedRealtimeClients: getConnectedClientsCount(),
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.get('/api/v1/developer/audit', requirePlatformDeveloperSession, (req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    const { category, tenantId, correlationId, limit } = req.query;
    let logs = state.auditTrail || [];
    if (category) logs = logs.filter((l) => l.category === String(category));
    if (tenantId) logs = logs.filter((l) => l.tenantId === String(tenantId));
    if (correlationId) logs = logs.filter((l) => l.correlationId === String(correlationId));
    const maxItems = Math.min(200, Math.max(1, Number(limit) || 100));
    res.json({ ok: true, auditTrail: logs.slice(0, maxItems), totalMatched: logs.length });
  });

  // ============================================================================
  // SECTION J: SIGNED GITHUB WEBHOOK RECEIVER (/api/v1/webhooks/github & /api/webhooks/github)
  // ============================================================================

  const handleGitHubWebhook = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const deliveryId = String(req.headers['x-github-delivery'] || '').trim();
      const eventName = String(req.headers['x-github-event'] || 'unknown').trim();
      const signature = req.headers['x-hub-signature-256'] as string | undefined;
      const rawBody =
        (req as V1AuthenticatedRequest).rawBodyBuffer ||
        Buffer.from(JSON.stringify(req.body || {}), 'utf-8');

      const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET;
      const verification = verifyGitHubWebhookSignature(rawBody, signature, webhookSecret);
      if (!verification.valid) {
        res.status(verification.reason.includes('not configured') ? 503 : 401).json({
          ok: false,
          error: {
            code: 'GITHUB_WEBHOOK_SIGNATURE_INVALID',
            message: verification.reason,
          },
        });
        return;
      }

      if (!deliveryId) {
        throw new DomainRuleError('MISSING_DELIVERY_ID', 'X-GitHub-Delivery header is required for idempotency.', 400);
      }

      const payload = req.body || {};
      const action = String(payload.action || '');
      const issueNum = payload.issue?.number ? Number(payload.issue.number) : undefined;
      const prUrl = payload.pull_request?.html_url ? String(payload.pull_request.html_url) : undefined;

      const { result } = await repository.executeTransaction(
        'PROCESS_GITHUB_WEBHOOK',
        { requireAcidTransactions: true },
        (draftState) => {
          draftState.githubWebhookEvents = draftState.githubWebhookEvents || [];
          const duplicate = draftState.githubWebhookEvents.find((ev) => ev.deliveryId === deliveryId);
          if (duplicate) {
            return { deduplicated: true, deliveryId };
          }

          let linkedRequestId: string | null = null;
          if (issueNum) {
            const matched = (draftState.platformRequests || []).find(
              (r) => r.githubIssue && r.githubIssue.issueNumber === issueNum
            );
            if (matched) {
              linkedRequestId = matched.id;
              if (eventName === 'issues') {
                if (action === 'closed') {
                  matched.lifecycleState = 'RESOLVED';
                  if (matched.githubIssue) matched.githubIssue.issueState = 'closed';
                } else if (action === 'reopened') {
                  matched.lifecycleState = 'IN_PROGRESS';
                  if (matched.githubIssue) matched.githubIssue.issueState = 'open';
                }
              }
              if (prUrl && !matched.linkedPullRequests.includes(prUrl)) {
                matched.linkedPullRequests.push(prUrl);
              }
              matched.updatedAt = new Date().toISOString();
            }
          }

          draftState.githubWebhookEvents.unshift({
            deliveryId,
            event: eventName,
            action,
            issueNumber: issueNum,
            processedAt: new Date().toISOString(),
            outcome: linkedRequestId ? 'PROCESSED' : 'IGNORED',
            linkedRequestId,
          });
          if (draftState.githubWebhookEvents.length > 200) {
            draftState.githubWebhookEvents.length = 200;
          }

          return { deduplicated: false, deliveryId, linkedRequestId };
        }
      );

      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/v1/webhooks/github', handleGitHubWebhook);
  app.post('/api/webhooks/github', handleGitHubWebhook);

  // Mount Formal Handover, Resource Ownership/Visibility/Sharing, Policy Inheritance,
  // Temporary Delegation, Support Access Grants, Onboarding Templates & Allowlisted Filter Engine APIs
  registerGovernanceRoutes({
    app,
    repository,
    requireAuthenticatedSession,
    requirePlatformDeveloperSession,
  });

  // Mount Versioned Configurable Institutional Policy Engine, Isolated Simulation & Disciplinary Safeguard APIs
  registerPolicyRoutes({
    app,
    repository,
    requireAuthenticatedSession,
  });

  // Mount Modular Platform Control Plane APIs (/api/v1/developer/control-plane/*)
  registerPlatformControlPlaneRoutes({
    app,
    repository,
    authService,
    jobQueue,
    requireAuthenticatedSession,
    requirePlatformDeveloperSession,
    broadcastToAuthorizedTenants,
    getConnectedClientsCount,
    isSecureRequest,
  });

  // Mount First-Class Database Administration Center APIs (/api/v1/developer/control-plane/database/*)
  registerDatabaseAdminRoutes({
    app,
    repository,
    jobQueue,
    requirePlatformDeveloperSession,
  });

  // ============================================================================
  // SECTION K: INSTITUTIONAL THREE-TIER PEOPLE, ROLE STUDIO & PRE-REGISTERED ACTIVATION
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/office-personnel',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
        authorizeOperation(state, auth.user.id, 'tenant:manage_office_personnel', {
          targetTenantId: tenant.tenantId,
        });
        res.json({ ok: true, officePersonnel: listOfficePersonnelForTenant(state, tenant.tenantId) });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/office-personnel',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const body = req.body || {};
        const { result } = await repository.executeTransaction(
          'INST_CREATE_OFFICE_PERSONNEL',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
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
    '/api/v1/institutions/:institutionId/office-personnel/:userId',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const { result: user } = await repository.executeTransaction(
          'INST_UPDATE_OFFICE_PERSONNEL',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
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
    '/api/v1/institutions/:institutionId/users',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
        authorizeOperation(state, auth.user.id, 'tenant:manage_user_lifecycle', {
          targetTenantId: tenant.tenantId,
        });
        res.json({
          ok: true,
          onboardingPolicy: tenant.userOnboardingPolicy || null,
          users: listOrdinaryUsersForTenant(state, tenant.tenantId),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/users',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const body = req.body || {};
        const { result } = await repository.executeTransaction(
          'INST_CREATE_ORDINARY_USER',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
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
    '/api/v1/institutions/:institutionId/users/import/preview',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
        authorizeOperation(state, auth.user.id, 'tenant:import_users', { targetTenantId: tenant.tenantId });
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
    '/api/v1/institutions/:institutionId/users/import/execute',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const { result } = await repository.executeTransaction(
          'INST_EXECUTE_BULK_USERS_IMPORT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
            return executeBulkOrdinaryUsersImport(draftState, auth.user, {
              tenantId: tenant.tenantId,
              format: String(req.body?.format || 'CSV').toUpperCase() === 'JSON' ? 'JSON' : 'CSV',
              content: String(req.body?.content || ''),
              fieldMapping: req.body?.fieldMapping,
              activationStatus: req.body?.activationStatus,
              defaultUserCategoryRoleId: req.body?.defaultUserCategoryRoleId,
            });
          }
        );
        res.status(201).json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/institutions/:institutionId/users/:userId/lifecycle',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const { result: user } = await repository.executeTransaction(
          'INST_UPDATE_ORDINARY_USER_LIFECYCLE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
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
    '/api/v1/institutions/:institutionId/onboarding-policy',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const { result: onboardingPolicy } = await repository.executeTransaction(
          'INST_UPDATE_ONBOARDING_POLICY',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
            return configureTenantUserOnboardingPolicy(draftState, auth.user, {
              tenantId: tenant.tenantId,
              allowPublicSelfSignup: req.body?.allowPublicSelfSignup,
              requirePreRegistrationMatch: req.body?.requirePreRegistrationMatch,
              requireEmailVerification: req.body?.requireEmailVerification,
              allowedEmailDomains: req.body?.allowedEmailDomains,
              defaultUserCategoryRoleId: req.body?.defaultUserCategoryRoleId,
            });
          }
        );
        res.json({ ok: true, onboardingPolicy });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/roles/studio',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveAuthorizedInstitution(state, auth, req.params.institutionId);
        const roleNamespace = req.query.roleNamespace
          ? (String(req.query.roleNamespace) as 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY')
          : undefined;
        if (roleNamespace === ('PLATFORM_ROLE' as string)) {
          throw new DomainRuleError(
            'PRIVILEGE_ESCALATION_BLOCKED',
            'Institutional users cannot view or manage PLATFORM_ROLE definitions.',
            403
          );
        }
        const roles = listRolesByNamespace(state, {
          roleNamespace,
          tenantId: tenant.tenantId,
        }).filter((r) => r.roleNamespace !== 'PLATFORM_ROLE');
        res.json({ ok: true, roles });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/roles/studio',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const body = req.body || {};
        const { result: role } = await repository.executeTransaction(
          'INST_UPSERT_ROLE_STUDIO',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
            return upsertRoleInThreeTierStudio(draftState, auth.user, {
              ...body,
              tenantId: tenant.tenantId,
              roleNamespace: body.roleNamespace || 'INSTITUTIONAL_ROLE',
            });
          }
        );
        res.status(201).json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/institutions/:institutionId/roles/studio/:roleId/status',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as V1AuthenticatedRequest).authSession!;
        const { result: role } = await repository.executeTransaction(
          'INST_UPDATE_ROLE_STATUS',
          { requireAcidTransactions: true },
          (draftState) => {
            resolveAuthorizedInstitution(draftState, auth, req.params.institutionId);
            return setRoleStatusInStudio(draftState, auth.user, {
              internalRoleId: req.params.roleId,
              status: req.body?.status,
              reason: req.body?.reason,
            });
          }
        );
        res.json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  // Public Pre-Registered User Activation or Policy-Permitted Ordinary User Signup
  app.post('/api/v1/public/institutions/:slug/activate-user', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email, registrationNumber, name, password } = req.body || {};
      const cleanPw = String(password || '').trim();
      if (cleanPw.length < 8) {
        throw new DomainRuleError('WEAK_PASSWORD', 'Password must be at least 8 characters.', 400);
      }
      const { result } = await repository.executeTransaction(
        'PUBLIC_PRE_REGISTERED_USER_ACTIVATE',
        { requireAcidTransactions: true },
        (draftState) => {
          const out = activatePreRegisteredOrdinaryUser(draftState, {
            tenantIdOrSlug: req.params.slug,
            email: String(email || ''),
            registrationNumber: registrationNumber ? String(registrationNumber) : undefined,
            name: name ? String(name) : undefined,
          });
          authService.provisionOrRotateEvaluationCredential(draftState, out.user.id, cleanPw);
          const loginRes = authService.authenticateLogin(draftState, {
            tenantId: out.tenant.tenantId,
            identifier: out.user.email,
            password: cleanPw,
            ipAddress: getClientIp(req),
            userAgent: req.get('user-agent') || 'unknown',
          });
          return {
            activatedUserId: out.user.id,
            sessionId: loginRes.session.sessionId,
            auth: loginRes.authInfo,
          };
        }
      );
      await authService.flushPendingPersistence();
      res.setHeader('Set-Cookie', buildSessionSetCookieHeader(result.sessionId, isSecureRequest(req)));
      res.status(201).json({ ok: true, auth: result.auth });
    } catch (err) {
      next(err);
    }
  });
}
