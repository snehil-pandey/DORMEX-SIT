/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular Governance, Handover, Resource Ownership/Visibility/Sharing,
 * Hierarchical Policy Inheritance, Temporary Delegation, Support Access Grants,
 * Onboarding Templates & Reusable Allowlisted Filtering / Named Views API Routes.
 *
 * Every endpoint enforces:
 * - Server-managed HttpOnly session identity & CSRF protection (inherited from v1Routes).
 * - Strict separation between Platform Developer authority and Institutional Staff authority.
 * - Server-derived tenant resolution (never trusting client-supplied tenant IDs as proof of access).
 */

import { Express, NextFunction, Request, Response } from 'express';
import { verifyAuditChain } from '../domain/auditChain';
import {
  approveAuthorityAssignment,
  approveTemporaryDelegation,
  authorizeMultiRoleOperation,
  createScopedTemporaryDelegation,
  grantAuthorityAssignment,
  revokeAuthorityAssignment,
  revokeTemporaryDelegation as revokeScopedTemporaryDelegation,
  upsertCustomInstitutionalRole,
} from '../domain/authorizationEngine';
import { DomainRuleError } from '../domain/engine';
import {
  createSavedFilterView,
  deleteSavedFilterView,
  executeAuthorizedFilterQuery,
  exportFilteredQueryToCsv,
  FILTER_ENTITY_ALLOWLISTS,
  listAuthorizedSavedViews,
  updateSavedFilterView,
} from '../domain/filterEngine';
import {
  acceptInstitutionHandover,
  analyzeResourceDeactivationImpact,
  assertActiveSupportAccessGrant,
  canUserAccessResource,
  createOnboardingTemplate,
  createResourceAssignment,
  createResourceSharingAgreement,
  decideSupportAccessGrant,
  evaluateHandoverReadiness,
  getResourceGovernance,
  initiateInstitutionHandover,
  isOperationalInstitutionState,
  markInstitutionReadyForHandover,
  PLATFORM_SECURITY_INVARIANTS,
  reopenInstitutionProvisioning,
  requestDeveloperSupportAccess,
  resolveEffectivePolicies,
  revokeResourceAssignment,
  revokeResourceSharingAgreement,
  sendSeparatedNotification,
  transitionBuildingLifecycle,
  upsertPolicyNode,
  upsertResourceGovernance,
} from '../domain/governanceEngine';
import {
  configureHierarchySchema,
  getOrInitTenantHierarchySchema,
  linkBuildingToHierarchy,
  upsertCampusNode,
  upsertOrgUnitNode,
} from '../domain/hierarchyEngine';
import { DurableTransactionalRepository } from '../domain/repository';
import { PLATFORM_TENANT_ID } from '../domain/sessionAuth';
import {
  AuthenticatedSessionInfo,
  BuildingLifecycleState,
  FilterEntityType,
  PlatformStateSnapshot,
  PolicyScopeLevel,
  ResourceTargetType,
  TenantBrandingConfig,
} from '../domain/types';

type AuthedRequest = Request & {
  authSession?: AuthenticatedSessionInfo;
};

interface GovernanceRoutesDeps {
  app: Express;
  repository: DurableTransactionalRepository;
  requireAuthenticatedSession: (req: Request, res: Response, next: NextFunction) => void;
  requirePlatformDeveloperSession: (req: Request, res: Response, next: NextFunction) => void;
}

const VALID_RESOURCE_TYPES: Set<ResourceTargetType> = new Set([
  'BUILDING',
  'FLOOR',
  'ROOM',
  'SEAT',
  'FACILITY',
]);

function resolveInstitutionalTenantStrict(
  state: PlatformStateSnapshot,
  auth: AuthenticatedSessionInfo,
  institutionIdOrSlug: string,
  allowHandoverPending = false
): TenantBrandingConfig {
  if (auth.user.tenantId === PLATFORM_TENANT_ID) {
    throw new DomainRuleError(
      'DEVELOPER_BOUNDARY_SEPARATION',
      'Platform Developers cannot invoke institutional staff governance endpoints directly. Use /api/v1/developer/* within permitted platform boundaries.',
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
      'Forbidden: Cross-tenant access denied. Server session is bound to your own institution.',
      403
    );
  }
  const stateAllowed =
    isOperationalInstitutionState(tenant.lifecycleState) ||
    (allowHandoverPending && tenant.lifecycleState === 'HANDOVER_PENDING');
  if (!stateAllowed) {
    throw new DomainRuleError(
      'INSTITUTION_NOT_ACTIVE',
      `Institution '${tenant.institutionName}' is currently '${tenant.lifecycleState}'.`,
      403
    );
  }
  return tenant;
}

export function registerGovernanceRoutes(deps: GovernanceRoutesDeps): void {
  const { app, repository, requireAuthenticatedSession, requirePlatformDeveloperSession } = deps;

  // ============================================================================
  // A. PLATFORM DEVELOPER HANDOVER, TEMPLATES, SUPPORT ACCESS & NOTICES
  // ============================================================================

  app.get(
    '/api/v1/developer/institutions/:institutionId/handover/readiness',
    requirePlatformDeveloperSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const evaluation = evaluateHandoverReadiness(state, tenant.tenantId);
        res.json({
          ok: true,
          tenantId: tenant.tenantId,
          lifecycleState: tenant.lifecycleState,
          handoverStatus: tenant.handoverStatus || 'HANDED_OVER',
          ready: evaluation.ready,
          checklist: evaluation.checklist,
          receivingAdmins: evaluation.receivingAdmins.map((u) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            role: u.canonicalRole,
          })),
          handoverHistory: tenant.handoverHistory || [],
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/institutions/:institutionId/handover/validate',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const notes = String(req.body?.notes || '').trim();
        const { result: record } = await repository.executeTransaction(
          'DEV_HANDOVER_VALIDATE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            return markInstitutionReadyForHandover(
              draftState,
              tenant.tenantId,
              { userId: auth.user.id, name: auth.user.name },
              notes
            );
          }
        );
        res.json({ ok: true, handover: record });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/institutions/:institutionId/handover/initiate',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const notes = String(req.body?.notes || '').trim();
        const { result: record } = await repository.executeTransaction(
          'DEV_HANDOVER_INITIATE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            return initiateInstitutionHandover(
              draftState,
              tenant.tenantId,
              { userId: auth.user.id, name: auth.user.name },
              notes
            );
          }
        );
        res.json({ ok: true, handover: record });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/institutions/:institutionId/handover/reopen-provisioning',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { institutionalApprovalRef, reason } = req.body || {};
        const { result: record } = await repository.executeTransaction(
          'DEV_HANDOVER_REOPEN_PROVISIONING',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            return reopenInstitutionProvisioning(
              draftState,
              tenant.tenantId,
              { userId: auth.user.id, name: auth.user.name },
              {
                institutionalApprovalRef: String(institutionalApprovalRef || ''),
                reason: String(reason || ''),
              }
            );
          }
        );
        res.json({ ok: true, handover: record });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/developer/institutions/:institutionId/close',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const reason = String(req.body?.reason || 'Institution formally closed.').trim();
        const { result: tenant } = await repository.executeTransaction(
          'DEV_CLOSE_INSTITUTION',
          { requireAcidTransactions: true },
          (draftState) => {
            const target = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!target) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            const prev = target.lifecycleState;
            target.lifecycleState = 'CLOSED';
            target.updatedAt = new Date().toISOString();
            target.version += 1;
            target.provisioningHistory = target.provisioningHistory || [];
            target.provisioningHistory.push({
              id: `prov_${Date.now().toString(36)}`,
              fromState: prev,
              toState: 'CLOSED',
              actorDeveloperId: auth.user.id,
              reason,
              timestamp: target.updatedAt,
            });
            return target;
          }
        );
        res.json({ ok: true, institution: tenant });
      } catch (err) {
        next(err);
      }
    }
  );

  // Onboarding Configuration Templates
  app.get('/api/v1/developer/templates', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    res.json({ ok: true, templates: state.onboardingTemplates || [] });
  });

  app.post(
    '/api/v1/developer/templates',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const body = req.body || {};
        if (!body.name || String(body.name).trim().length < 3) {
          throw new DomainRuleError('INVALID_TEMPLATE_NAME', 'Template name must be at least 3 characters.', 400);
        }
        const { result: template } = await repository.executeTransaction(
          'DEV_UPSERT_ONBOARDING_TEMPLATE',
          { requireAcidTransactions: true },
          (draftState) =>
            createOnboardingTemplate(
              draftState,
              { userId: auth.user.id, name: auth.user.name },
              {
                id: body.id ? String(body.id) : undefined,
                name: String(body.name).trim(),
                description: String(body.description || '').trim(),
                isActive: body.isActive !== false,
                hierarchyTemplate: Array.isArray(body.hierarchyTemplate)
                  ? body.hierarchyTemplate
                  : ['Institution', 'Campus', 'Residence Hall', 'Floor', 'Room', 'Bed'],
                roleLabels: body.roleLabels || {
                  CHIEF_WARDEN: 'Chief Warden',
                  WARDEN: 'Warden',
                  DEPUTY_WARDEN: 'Deputy Warden',
                  HOSTEL_OFFICE: 'Hostel Office',
                  STUDENT: 'Resident Student',
                  DEVELOPER_OBSERVER: 'Platform Developer',
                  CUSTOM_ROLE: 'Custom Staff Role',
                },
                workflowStages: Array.isArray(body.workflowStages)
                  ? body.workflowStages
                  : ['Application', 'Document Verification', 'Allocation', 'Fee Clearance', 'Key Dispatch'],
                resourceCategories: Array.isArray(body.resourceCategories)
                  ? body.resourceCategories
                  : ['Residence Hall', 'Academic Floor', 'Accessible Wing'],
                defaultFilterPresets: Array.isArray(body.defaultFilterPresets)
                  ? body.defaultFilterPresets
                  : [],
                dashboardLayout: Array.isArray(body.dashboardLayout)
                  ? body.dashboardLayout
                  : ['overview', 'buildings', 'allocations', 'governance'],
                notificationPreferences: body.notificationPreferences || {
                  operationalDigestEnabled: true,
                  escalationHours: 24,
                },
                brandingDefaults: body.brandingDefaults || {
                  primaryColorHex: '#0F172A',
                  accentColorHex: '#1D4ED8',
                  terminology: {
                    institutionSingular: 'Institution',
                    campusSingular: 'Campus',
                    buildingSingular: 'Residence Hall',
                    buildingPlural: 'Residence Halls',
                    floorSingular: 'Floor',
                    roomSingular: 'Room',
                    seatSingular: 'Bed',
                    seatPlural: 'Beds',
                    allocationCycleLabel: 'Allocation Cycle',
                    waitingRoomLabel: 'Waiting Room',
                  },
                },
                enabledModules: body.enabledModules || {
                  allocationEngine: true,
                  waitingRoom: true,
                  floorPlanVisualizer: true,
                  wishlistInvitations: true,
                  roomChangeTransfers: true,
                  feeLifecycle: true,
                  documentVerification: true,
                  keyDispatchClearance: true,
                  complaintsMaintenance: true,
                },
              }
            )
        );
        res.status(201).json({ ok: true, template });
      } catch (err) {
        next(err);
      }
    }
  );

  // Developer Support Access Requests (time-limited, purpose-specific, institution-approved)
  app.get('/api/v1/developer/support-access', requirePlatformDeveloperSession, (_req: Request, res: Response) => {
    const state = repository.getStateSnapshot();
    res.json({ ok: true, grants: state.supportAccessGrants || [] });
  });

  app.post(
    '/api/v1/developer/institutions/:institutionId/support-access/request',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { purpose, scope, durationMinutes } = req.body || {};
        const validScopes = new Set(['READ_DIAGNOSTICS', 'READ_CONFIGURATION', 'READ_AUDIT']);
        const resolvedScope = validScopes.has(scope) ? scope : 'READ_DIAGNOSTICS';
        const { result: grant } = await repository.executeTransaction(
          'DEV_REQUEST_SUPPORT_ACCESS',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = draftState.tenants.find(
              (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
            );
            if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
            return requestDeveloperSupportAccess(
              draftState,
              tenant.tenantId,
              { userId: auth.user.id, name: auth.user.name },
              {
                purpose: String(purpose || ''),
                scope: resolvedScope,
                durationMinutes: Number(durationMinutes) || 60,
              }
            );
          }
        );
        res.status(201).json({ ok: true, grant });
      } catch (err) {
        next(err);
      }
    }
  );

  // Developer Technical Diagnostics Using an Approved, Non-Expired Support Grant (Privacy-Preserving)
  app.get(
    '/api/v1/developer/institutions/:institutionId/support-diagnostics',
    requirePlatformDeveloperSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = state.tenants.find(
          (t) => t.tenantId === req.params.institutionId || t.slug === req.params.institutionId
        );
        if (!tenant) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Institution not found.', 404);
        const grant = assertActiveSupportAccessGrant(
          state,
          tenant.tenantId,
          auth.user.id,
          'READ_DIAGNOSTICS'
        );
        res.json({
          ok: true,
          grantId: grant.id,
          expiresAt: grant.expiresAt,
          diagnostics: {
            tenantId: tenant.tenantId,
            lifecycleState: tenant.lifecycleState,
            handoverStatus: tenant.handoverStatus || 'HANDED_OVER',
            enabledModules: tenant.enabledModules,
            buildingCount: state.buildings.filter((b) => b.tenantId === tenant.tenantId).length,
            activeCycleCount: state.cycles.filter((c) => c.tenantId === tenant.tenantId && c.status === 'ACTIVE').length,
            policyNodeCount: (state.policyNodes || []).filter((p) => p.tenantId === tenant.tenantId).length,
            // Zero private student PII or private document contents ever returned
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Platform-Wide or Targeted Technical Notification (Separated from Institutional Operational Channel)
  app.post(
    '/api/v1/developer/notifications',
    requirePlatformDeveloperSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { tenantId, title, message } = req.body || {};
        if (!title || !message) {
          throw new DomainRuleError('INVALID_NOTIFICATION', 'title and message are required.', 400);
        }
        const targetTenantId = tenantId ? String(tenantId).trim() : PLATFORM_TENANT_ID;
        const { result: notification } = await repository.executeTransaction(
          'DEV_SEND_PLATFORM_NOTIFICATION',
          { requireAcidTransactions: true },
          (draftState) => {
            if (targetTenantId !== PLATFORM_TENANT_ID) {
              const exists = draftState.tenants.some((t) => t.tenantId === targetTenantId);
              if (!exists) throw new DomainRuleError('INSTITUTION_NOT_FOUND', 'Target institution not found.', 404);
            }
            return sendSeparatedNotification(draftState, {
              tenantId: targetTenantId,
              channelBoundary: 'PLATFORM_DEVELOPER_NOTICE',
              sentByBoundary: 'PLATFORM_DEVELOPER',
              actorUserId: auth.user.id,
              actorName: auth.user.name,
              actorRole: 'DEVELOPER_OBSERVER',
              actingAuthority: 'PLATFORM_DEVELOPER',
              recipientRole: 'CHIEF_WARDEN',
              title: String(title),
              message: String(message),
            });
          }
        );
        res.status(201).json({ ok: true, notification });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // B. INSTITUTIONAL HANDOVER ACCEPTANCE & SUPPORT ACCESS DECISIONS
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/handover',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId, true);
        const readiness = evaluateHandoverReadiness(state, tenant.tenantId);
        res.json({
          ok: true,
          lifecycleState: tenant.lifecycleState,
          handoverStatus: tenant.handoverStatus || 'HANDED_OVER',
          checklist: readiness.checklist,
          handoverHistory: tenant.handoverHistory || [],
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/handover/accept',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const notes = String(req.body?.notes || '').trim();
        const { result: handover } = await repository.executeTransaction(
          'INSTITUTION_ACCEPT_HANDOVER',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId, true);
            return acceptInstitutionHandover(draftState, tenant.tenantId, auth.user, notes);
          }
        );
        res.json({ ok: true, handover });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/support-access',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        if (auth.user.canonicalRole !== 'CHIEF_WARDEN') {
          throw new DomainRuleError('CHIEF_WARDEN_REQUIRED', 'Only the Chief Warden may inspect support access grants.', 403);
        }
        res.json({
          ok: true,
          grants: (state.supportAccessGrants || []).filter((g) => g.tenantId === tenant.tenantId),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/support-access/:grantId/decide',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { decision, notes, durationMinutes } = req.body || {};
        if (decision !== 'APPROVED' && decision !== 'REJECTED' && decision !== 'REVOKED') {
          throw new DomainRuleError('INVALID_DECISION', 'Decision must be APPROVED, REJECTED, or REVOKED.', 400);
        }
        const { result: grant } = await repository.executeTransaction(
          'INSTITUTION_DECIDE_SUPPORT_ACCESS',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return decideSupportAccessGrant(
              draftState,
              tenant.tenantId,
              req.params.grantId,
              auth.user,
              decision,
              String(notes || ''),
              durationMinutes ? Number(durationMinutes) : undefined
            );
          }
        );
        res.json({ ok: true, grant });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // C. RESOURCE OWNERSHIP, VISIBILITY, ACCESS, AVAILABILITY, RESERVATION & SHARING
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/resources/:resourceType/:resourceId/governance',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const resourceType = String(req.params.resourceType || '').toUpperCase() as ResourceTargetType;
        if (!VALID_RESOURCE_TYPES.has(resourceType)) {
          throw new DomainRuleError('INVALID_RESOURCE_TYPE', `Invalid resource type '${resourceType}'.`, 400);
        }
        const resourceId = req.params.resourceId;
        // Locate authoritative owner tenant for this resource (supports explicit cross-tenant sharing checks)
        let ownerTenantId: string | null = null;
        if (resourceType === 'BUILDING') {
          ownerTenantId = state.buildings.find((x) => x.id === resourceId)?.tenantId ?? null;
        } else if (resourceType === 'FLOOR') {
          ownerTenantId = state.floors.find((x) => x.id === resourceId)?.tenantId ?? null;
        } else if (resourceType === 'ROOM') {
          ownerTenantId = state.rooms.find((x) => x.id === resourceId)?.tenantId ?? null;
        } else if (resourceType === 'SEAT') {
          ownerTenantId = state.seats.find((x) => x.id === resourceId)?.tenantId ?? null;
        } else if (resourceType === 'FACILITY') {
          const ownFac = (state.resourceGovernance || []).find(
            (rg) => rg.resourceType === 'FACILITY' && rg.resourceId === resourceId
          );
          ownerTenantId = ownFac ? ownFac.tenantId : tenant.tenantId;
        }

        if (!ownerTenantId) {
          throw new DomainRuleError(
            'RESOURCE_ACCESS_DENIED',
            'Access denied or resource is not accessible within your institutional boundary.',
            403
          );
        }

        const accessCheck = canUserAccessResource(
          state,
          auth.user,
          resourceType,
          resourceId,
          ownerTenantId,
          Date.now(),
          'VIEW'
        );
        if (!accessCheck.allowed) {
          throw new DomainRuleError(
            'RESOURCE_ACCESS_DENIED',
            'Access denied or resource is not accessible within your institutional boundary.',
            403
          );
        }

        const governance = getResourceGovernance(state, ownerTenantId, resourceType, resourceId);
        res.json({
          ok: true,
          access: accessCheck,
          governance,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.put(
    '/api/v1/institutions/:institutionId/resources/:resourceType/:resourceId/governance',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const resourceType = String(req.params.resourceType || '').toUpperCase() as ResourceTargetType;
        if (!VALID_RESOURCE_TYPES.has(resourceType)) {
          throw new DomainRuleError('INVALID_RESOURCE_TYPE', `Invalid resource type '${resourceType}'.`, 400);
        }
        const { result: governance } = await repository.executeTransaction(
          'INSTITUTION_UPSERT_RESOURCE_GOVERNANCE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return upsertResourceGovernance(draftState, tenant.tenantId, auth.user, {
              resourceType,
              resourceId: req.params.resourceId,
              expectedVersion:
                typeof req.body?.expectedVersion === 'number' ? req.body.expectedVersion : undefined,
              ownership: req.body?.ownership,
              visibility: req.body?.visibility,
              access: req.body?.access,
              availability: req.body?.availability,
              reservation: req.body?.reservation,
              exclusivity: req.body?.exclusivity,
            });
          }
        );
        res.json({ ok: true, governance });
      } catch (err) {
        next(err);
      }
    }
  );

  // Resource Deactivation Impact & Building Lifecycle Transitions
  app.get(
    '/api/v1/institutions/:institutionId/resources/:resourceType/:resourceId/impact',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        if (auth.user.canonicalRole === 'STUDENT') {
          throw new DomainRuleError('STAFF_ROLE_REQUIRED', 'Staff authorization required.', 403);
        }
        const resourceType = String(req.params.resourceType || '').toUpperCase() as ResourceTargetType;
        if (!VALID_RESOURCE_TYPES.has(resourceType)) {
          throw new DomainRuleError('INVALID_RESOURCE_TYPE', `Invalid resource type '${resourceType}'.`, 400);
        }
        const impact = analyzeResourceDeactivationImpact(
          state,
          tenant.tenantId,
          resourceType,
          req.params.resourceId
        );
        res.json({ ok: true, impact });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/buildings/:buildingId/lifecycle',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const targetState = String(req.body?.targetState || '').toUpperCase() as BuildingLifecycleState;
        const reason = String(req.body?.reason || '').trim();
        const { result } = await repository.executeTransaction(
          'INSTITUTION_TRANSITION_BUILDING_LIFECYCLE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return transitionBuildingLifecycle(
              draftState,
              tenant.tenantId,
              req.params.buildingId,
              targetState,
              auth.user,
              reason
            );
          }
        );
        res.json({ ok: true, ...result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Resource Assignments
  app.get(
    '/api/v1/institutions/:institutionId/assignments',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const list = (state.resourceAssignments || []).filter((ra) => {
          if (ra.tenantId !== tenant.tenantId) return false;
          if (auth.user.canonicalRole === 'CHIEF_WARDEN' || auth.user.canonicalRole === 'HOSTEL_OFFICE') return true;
          return ra.receivingEntityType === 'USER' && ra.receivingEntityId === auth.user.id;
        });
        res.json({ ok: true, assignments: list });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/assignments',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: assignment } = await repository.executeTransaction(
          'INSTITUTION_CREATE_RESOURCE_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return createResourceAssignment(draftState, tenant.tenantId, auth.user, {
              resourceType: req.body?.resourceType,
              resourceId: String(req.body?.resourceId || ''),
              receivingEntityType: req.body?.receivingEntityType,
              receivingEntityId: String(req.body?.receivingEntityId || ''),
              receivingEntityName: String(req.body?.receivingEntityName || ''),
              effectiveStart: req.body?.effectiveStart,
              effectiveEnd: req.body?.effectiveEnd || null,
              grantedPermissions: Array.isArray(req.body?.grantedPermissions) ? req.body.grantedPermissions : [],
              requiresApproval: Boolean(req.body?.requiresApproval),
              notes: String(req.body?.notes || ''),
            });
          }
        );
        res.status(201).json({ ok: true, assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/assignments/:assignmentId/revoke',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: assignment } = await repository.executeTransaction(
          'INSTITUTION_REVOKE_RESOURCE_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return revokeResourceAssignment(
              draftState,
              tenant.tenantId,
              req.params.assignmentId,
              auth.user,
              String(req.body?.reason || '')
            );
          }
        );
        res.json({ ok: true, assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  // Inter-Institutional Resource Sharing Agreements
  app.get(
    '/api/v1/institutions/:institutionId/sharing-agreements',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const agreements = (state.resourceSharingAgreements || []).filter(
          (ag) => ag.ownerTenantId === tenant.tenantId || ag.receivingTenantId === tenant.tenantId
        );
        res.json({ ok: true, agreements });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/sharing-agreements',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: agreement } = await repository.executeTransaction(
          'INSTITUTION_CREATE_SHARING_AGREEMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return createResourceSharingAgreement(draftState, tenant.tenantId, auth.user, {
              receivingTenantId: String(req.body?.receivingTenantId || ''),
              resourceType: req.body?.resourceType || 'BUILDING',
              resourceId: String(req.body?.resourceId || ''),
              agreementTitle: String(req.body?.agreementTitle || ''),
              purpose: String(req.body?.purpose || ''),
              allowedOperations: Array.isArray(req.body?.allowedOperations) ? req.body.allowedOperations : ['VIEW'],
              effectiveStart: req.body?.effectiveStart,
              effectiveEnd: req.body?.effectiveEnd || null,
              activateImmediately: Boolean(req.body?.activateImmediately),
            });
          }
        );
        res.status(201).json({ ok: true, agreement });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/sharing-agreements/:agreementId/revoke',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: agreement } = await repository.executeTransaction(
          'INSTITUTION_REVOKE_SHARING_AGREEMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return revokeResourceSharingAgreement(
              draftState,
              tenant.tenantId,
              req.params.agreementId,
              auth.user,
              String(req.body?.reason || '')
            );
          }
        );
        res.json({ ok: true, agreement });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // D. HIERARCHICAL POLICY INHERITANCE & OVERRIDES
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/policies',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        res.json({
          ok: true,
          platformInvariants: PLATFORM_SECURITY_INVARIANTS,
          policies: (state.policyNodes || []).filter((p) => p.tenantId === tenant.tenantId),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.put(
    '/api/v1/institutions/:institutionId/policies',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: policy } = await repository.executeTransaction(
          'INSTITUTION_UPSERT_POLICY',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return upsertPolicyNode(draftState, tenant.tenantId, auth.user, {
              scopeLevel: req.body?.scopeLevel as PolicyScopeLevel,
              targetId: String(req.body?.targetId || tenant.tenantId),
              policyKey: String(req.body?.policyKey || ''),
              value: req.body?.value,
              inheritable: req.body?.inheritable,
              overridable: req.body?.overridable,
              allowedOverrideRoles: req.body?.allowedOverrideRoles,
              requiresApproval: req.body?.requiresApproval,
              conflictResolution: req.body?.conflictResolution,
              expectedVersion:
                typeof req.body?.expectedVersion === 'number' ? req.body.expectedVersion : undefined,
            });
          }
        );
        res.json({ ok: true, policy });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/policies/resolve',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const chain = Array.isArray(req.body?.chain) ? req.body.chain : [];
        const effectivePolicies = resolveEffectivePolicies(state, tenant.tenantId, chain);
        res.json({ ok: true, effectivePolicies });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // E. TEMPORARY AUTHORITY DELEGATIONS, MULTI-ROLE ASSIGNMENTS & HIERARCHY
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/hierarchy-schema',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const schema = getOrInitTenantHierarchySchema(state, tenant.tenantId);
        res.json({ ok: true, schema });
      } catch (err) {
        next(err);
      }
    }
  );

  app.put(
    '/api/v1/institutions/:institutionId/hierarchy-schema',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: schema } = await repository.executeTransaction(
          'INSTITUTION_UPDATE_HIERARCHY_SCHEMA',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return configureHierarchySchema(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              levels: Array.isArray(req.body?.levels) ? req.body.levels : [],
            });
          }
        );
        res.json({ ok: true, schema });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/campuses',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const campuses = (state.campuses || []).filter((c) => c.tenantId === tenant.tenantId);
        res.json({ ok: true, campuses });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/campuses',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: campus } = await repository.executeTransaction(
          'INSTITUTION_UPSERT_CAMPUS',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return upsertCampusNode(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              campusId: req.body?.campusId,
              code: String(req.body?.code || ''),
              name: String(req.body?.name || ''),
              orgUnitId: req.body?.orgUnitId,
              active: req.body?.active,
            });
          }
        );
        res.status(201).json({ ok: true, campus });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/org-units',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: orgUnit } = await repository.executeTransaction(
          'INSTITUTION_UPSERT_ORG_UNIT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return upsertOrgUnitNode(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              orgUnitId: req.body?.orgUnitId,
              unitType: String(req.body?.unitType || ''),
              name: String(req.body?.name || ''),
              code: String(req.body?.code || ''),
              parentId: req.body?.parentId ?? null,
              linkedPhysicalTargetId: req.body?.linkedPhysicalTargetId ?? null,
              active: req.body?.active,
            });
          }
        );
        res.status(201).json({ ok: true, orgUnit });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/buildings/:buildingId/link-hierarchy',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        await repository.executeTransaction(
          'INSTITUTION_LINK_BUILDING_HIERARCHY',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            linkBuildingToHierarchy(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              buildingId: req.params.buildingId,
              campusId: req.body?.campusId,
              orgUnitId: req.body?.orgUnitId,
            });
          }
        );
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/roles',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const roles = state.roles.filter(
          (r) => (!r.tenantId || r.tenantId === tenant.tenantId) && r.canonicalKey !== 'DEVELOPER_OBSERVER'
        );
        res.json({ ok: true, roles });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/roles',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: role } = await repository.executeTransaction(
          'INSTITUTION_UPSERT_CUSTOM_ROLE',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return upsertCustomInstitutionalRole(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              internalRoleId: req.body?.internalRoleId,
              displayName: String(req.body?.displayName || ''),
              description: String(req.body?.description || ''),
              scopeLevel: req.body?.scopeLevel || 'BUILDING',
              permissions: Array.isArray(req.body?.permissions) ? req.body.permissions : [],
            });
          }
        );
        res.status(201).json({ ok: true, role });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/authority-assignments',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const list = (state.authorityEdges || []).filter((e) => {
          if (e.tenantId !== tenant.tenantId) return false;
          if (auth.effectivePermissions.includes('tenant:manage_roles')) return true;
          return e.principalUserId === auth.user.id;
        });
        res.json({ ok: true, authorityAssignments: list });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/authority-assignments',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: assignment } = await repository.executeTransaction(
          'INSTITUTION_GRANT_AUTHORITY_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return grantAuthorityAssignment(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              principalUserId: String(req.body?.principalUserId || ''),
              internalRoleId: String(req.body?.internalRoleId || ''),
              scopeType: req.body?.scopeType || 'BUILDING',
              scopeTargetId: String(req.body?.scopeTargetId || tenant.tenantId),
              effectiveStart: req.body?.effectiveStart,
              effectiveEnd: req.body?.effectiveEnd || null,
              requiresApproval: Boolean(req.body?.requiresApproval),
            });
          }
        );
        res.status(201).json({ ok: true, assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/authority-assignments/:assignmentId/decide',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: assignment } = await repository.executeTransaction(
          'INSTITUTION_APPROVE_AUTHORITY_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return approveAuthorityAssignment(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              assignmentId: req.params.assignmentId,
              approve: Boolean(req.body?.approve),
              reason: String(req.body?.reason || ''),
            });
          }
        );
        res.json({ ok: true, assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/authority-assignments/:assignmentId/revoke',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: assignment } = await repository.executeTransaction(
          'INSTITUTION_REVOKE_AUTHORITY_ASSIGNMENT',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return revokeAuthorityAssignment(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              assignmentId: req.params.assignmentId,
              reason: String(req.body?.reason || 'Revoked by institutional administrator.'),
            });
          }
        );
        res.json({ ok: true, assignment });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/delegations',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const list = (state.temporaryDelegations || []).filter((d) => {
          if (d.tenantId !== tenant.tenantId) return false;
          if (auth.user.canonicalRole === 'CHIEF_WARDEN' || auth.user.canonicalRole === 'HOSTEL_OFFICE') return true;
          return d.delegatorUserId === auth.user.id || d.delegateUserId === auth.user.id;
        });
        res.json({ ok: true, delegations: list });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/delegations',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: delegation } = await repository.executeTransaction(
          'INSTITUTION_CREATE_TEMPORARY_DELEGATION',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return createScopedTemporaryDelegation(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              delegateUserId: String(req.body?.delegateUserId || ''),
              grantedPermissions: Array.isArray(req.body?.grantedPermissions) ? req.body.grantedPermissions : [],
              scopeType: req.body?.scopeType || 'BUILDING',
              scopeTargetId: String(req.body?.scopeTargetId || auth.user.assignedBuildingId || tenant.tenantId),
              reason: String(req.body?.reason || ''),
              effectiveStart: req.body?.effectiveStart,
              effectiveEnd: String(req.body?.effectiveEnd || ''),
              requiresApproval: Boolean(req.body?.requiresApproval),
            });
          }
        );
        res.status(201).json({ ok: true, delegation });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/delegations/:delegationId/decide',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: delegation } = await repository.executeTransaction(
          'INSTITUTION_DECIDE_TEMPORARY_DELEGATION',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return approveTemporaryDelegation(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              delegationId: req.params.delegationId,
              approve: Boolean(req.body?.approve),
              reason: String(req.body?.reason || ''),
            });
          }
        );
        res.json({ ok: true, delegation });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/delegations/:delegationId/revoke',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: delegation } = await repository.executeTransaction(
          'INSTITUTION_REVOKE_TEMPORARY_DELEGATION',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return revokeScopedTemporaryDelegation(draftState, auth.user.id, {
              tenantId: tenant.tenantId,
              delegationId: req.params.delegationId,
              reason: String(req.body?.reason || 'Revoked immediately.'),
            });
          }
        );
        res.json({ ok: true, delegation });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/audit/verify',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        const tenant = resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        authorizeMultiRoleOperation(state, auth.user.id, 'audit:read_institutional', {
          targetTenantId: tenant.tenantId,
        });
        const verification = verifyAuditChain(state.auditTrail, tenant.tenantId);
        res.json({ ok: true, tenantId: tenant.tenantId, verification });
      } catch (err) {
        next(err);
      }
    }
  );

  // ============================================================================
  // F. REUSABLE ALLOWLISTED FILTERING, AUTHORIZED EXPORT & NAMED VIEWS
  // ============================================================================

  app.get(
    '/api/v1/institutions/:institutionId/query/schema',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        res.json({ ok: true, entities: FILTER_ENTITY_ALLOWLISTS });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/query',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const result = executeAuthorizedFilterQuery(state, auth.user, req.body);
        if (req.query.format === 'csv') {
          const csv = exportFilteredQueryToCsv(result);
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="dormex-${result.entityType.toLowerCase()}.csv"`
          );
          return res.send(csv);
        }
        res.json({ ok: true, result });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/v1/institutions/:institutionId/views',
    requireAuthenticatedSession,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const state = repository.getStateSnapshot();
        resolveInstitutionalTenantStrict(state, auth, req.params.institutionId);
        const entityType = req.query.entityType
          ? (String(req.query.entityType).toUpperCase() as FilterEntityType)
          : undefined;
        res.json({ ok: true, views: listAuthorizedSavedViews(state, auth.user, entityType) });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/v1/institutions/:institutionId/views',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: view } = await repository.executeTransaction(
          'INSTITUTION_CREATE_SAVED_VIEW',
          { requireAcidTransactions: true },
          (draftState) => {
            resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return createSavedFilterView(draftState, auth.user, {
              name: String(req.body?.name || ''),
              description: String(req.body?.description || ''),
              scope: req.body?.scope || 'PERSONAL',
              targetRole: req.body?.targetRole || null,
              query: req.body?.query,
            });
          }
        );
        res.status(201).json({ ok: true, view });
      } catch (err) {
        next(err);
      }
    }
  );

  app.patch(
    '/api/v1/institutions/:institutionId/views/:viewId',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        const { result: view } = await repository.executeTransaction(
          'INSTITUTION_UPDATE_SAVED_VIEW',
          { requireAcidTransactions: true },
          (draftState) => {
            resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return updateSavedFilterView(draftState, auth.user, req.params.viewId, {
              name: req.body?.name,
              description: req.body?.description,
              scope: req.body?.scope,
              query: req.body?.query,
              expectedVersion:
                typeof req.body?.expectedVersion === 'number' ? req.body.expectedVersion : undefined,
            });
          }
        );
        res.json({ ok: true, view });
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    '/api/v1/institutions/:institutionId/views/:viewId',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        await repository.executeTransaction(
          'INSTITUTION_DELETE_SAVED_VIEW',
          { requireAcidTransactions: true },
          (draftState) => {
            resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            deleteSavedFilterView(draftState, auth.user, req.params.viewId);
          }
        );
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );

  // Separated Institutional Operational Notification Channel
  app.post(
    '/api/v1/institutions/:institutionId/notifications/operational',
    requireAuthenticatedSession,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = (req as AuthedRequest).authSession!;
        if (auth.user.canonicalRole !== 'CHIEF_WARDEN' && auth.user.canonicalRole !== 'HOSTEL_OFFICE') {
          throw new DomainRuleError('STAFF_ROLE_REQUIRED', 'Only authorized institutional staff may broadcast operational notifications.', 403);
        }
        const { recipientRole, title, message } = req.body || {};
        if (!title || !message) {
          throw new DomainRuleError('INVALID_NOTIFICATION', 'title and message are required.', 400);
        }
        const { result: notification } = await repository.executeTransaction(
          'INSTITUTION_SEND_OPERATIONAL_NOTIFICATION',
          { requireAcidTransactions: true },
          (draftState) => {
            const tenant = resolveInstitutionalTenantStrict(draftState, auth, req.params.institutionId);
            return sendSeparatedNotification(draftState, {
              tenantId: tenant.tenantId,
              channelBoundary: 'INSTITUTIONAL_OPERATIONAL',
              sentByBoundary: 'INSTITUTION',
              actorUserId: auth.user.id,
              actorName: auth.user.name,
              actorRole: auth.user.canonicalRole,
              actingAuthority: 'INSTITUTIONAL_STAFF',
              recipientRole: recipientRole || 'ALL',
              title: String(title),
              message: String(message),
            });
          }
        );
        res.status(201).json({ ok: true, notification });
      } catch (err) {
        next(err);
      }
    }
  );
}
