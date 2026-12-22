/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Institutional Policy Engine, Lifecycle, Isolated Simulation &
 * Safeguarded Disciplinary/Penalty API Routes.
 *
 * Security Invariants:
 * - Every route requires a server-verified HttpOnly session (`requireAuthenticatedSession`).
 * - Every mutating route requires a valid CSRF token (enforced by session middleware).
 * - Tenant ownership is always derived from the authenticated session — cross-tenant
 *   or platform-developer-post-handover mutations return 403.
 * - Simulation endpoints are strictly read-only and guaranteed never to mutate DB state.
 */

import { Express, NextFunction, Request, Response } from 'express';
import { DomainRuleError } from '../domain/engine';
import {
  activatePolicyVersion,
  approveOrRejectPolicyVersion,
  createPolicyVersionDraft,
  decidePenaltyCase,
  executeActiveAllocationPolicy,
  handlePenaltyAppeal,
  proposePenaltyCase,
  retirePolicyVersion,
  simulatePolicyVersion,
  submitPolicyVersion,
  validatePolicyVersion,
} from '../domain/policyEngine';
import { DurableTransactionalRepository } from '../domain/repository';
import { PLATFORM_TENANT_ID } from '../domain/sessionAuth';
import {
  AllocationApplicantProfile,
  AuthenticatedSessionInfo,
  InstitutionalPolicyConfigPayload,
  InstitutionalPolicyDomain,
  PlatformStateSnapshot,
  PlatformUser,
} from '../domain/types';

type AuthedRequest = Request & {
  authSession?: AuthenticatedSessionInfo;
};

interface PolicyRoutesDeps {
  app: Express;
  repository: DurableTransactionalRepository;
  requireAuthenticatedSession: (req: Request, res: Response, next: NextFunction) => void;
}

const VALID_DOMAINS = new Set<InstitutionalPolicyDomain>([
  'ALLOCATION_PRIORITY',
  'PENALTY_DISCIPLINARY',
  'CAPACITY_RESOURCE',
  'WORKFLOW',
]);

function resolveStrictInstitutionActor(
  state: PlatformStateSnapshot,
  req: AuthedRequest
): { tenantId: string; actor: PlatformUser } {
  const auth = req.authSession;
  if (!auth) {
    throw new DomainRuleError('UNAUTHENTICATED', 'Authentication is required.', 401);
  }
  if (auth.user.tenantId === PLATFORM_TENANT_ID) {
    throw new DomainRuleError(
      'DEVELOPER_OPERATIONAL_BOUNDARY_LOCKED',
      'Platform Developers cannot manage or mutate institutional operational policies. Institutional Staff govern their institution.',
      403
    );
  }
  const paramId = String(req.params.institutionId || '').trim();
  const tenant = state.tenants.find(
    (t) =>
      t.tenantId === auth.user.tenantId &&
      (!paramId || t.tenantId === paramId || t.slug.toLowerCase() === paramId.toLowerCase())
  );
  if (!tenant) {
    throw new DomainRuleError(
      'TENANT_ISOLATION_VIOLATION',
      'Requested institution does not match your authenticated institutional boundary.',
      403
    );
  }
  const actor = state.users.find((u) => u.id === auth.user.id && u.tenantId === tenant.tenantId);
  if (!actor || !actor.active) {
    throw new DomainRuleError('ACTOR_INACTIVE', 'Authenticated institutional user is inactive.', 403);
  }
  return { tenantId: tenant.tenantId, actor };
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof DomainRuleError) {
    res.status(err.statusCode).json({ ok: false, error: { code: err.code, message: err.message } });
    return;
  }
  const message = err instanceof Error ? err.message : 'Unexpected policy engine error.';
  res.status(500).json({ ok: false, error: { code: 'POLICY_ENGINE_ERROR', message } });
}

export function registerPolicyRoutes({
  app,
  repository,
  requireAuthenticatedSession,
}: PolicyRoutesDeps): void {
  // 1. LIST VERSIONED INSTITUTIONAL POLICIES
  app.get(
    '/api/v1/institutions/:institutionId/policies/versions',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const state = repository.getStateSnapshot();
        const { tenantId } = resolveStrictInstitutionActor(state, req);
        const domainFilter = req.query.domain ? String(req.query.domain).toUpperCase() : null;
        const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : null;

        const versions = (state.policyVersions || [])
          .filter((p) => p.tenantId === tenantId)
          .filter((p) => (!domainFilter ? true : p.domain === domainFilter))
          .filter((p) => (!statusFilter ? true : p.lifecycleState === statusFilter))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

        res.json({ ok: true, versions });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 2. CREATE POLICY DRAFT VERSION
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const domain = String(body.domain || '').toUpperCase() as InstitutionalPolicyDomain;
        if (!VALID_DOMAINS.has(domain)) {
          throw new DomainRuleError('INVALID_POLICY_DOMAIN', `Invalid policy domain '${body.domain}'.`, 400);
        }
        const { result } = await repository.executeTransaction(
          'CREATE_POLICY_VERSION_DRAFT',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return createPolicyVersionDraft(state, actor, {
              tenantId,
              policyFamilyKey: String(body.policyFamilyKey || `${domain.toLowerCase()}_default`),
              domain,
              title: String(body.title || ''),
              description: String(body.description || ''),
              effectiveFrom: body.effectiveFrom ? String(body.effectiveFrom) : undefined,
              effectiveUntil: body.effectiveUntil ? String(body.effectiveUntil) : null,
              config: body.config as InstitutionalPolicyConfigPayload,
              revisionNotes: body.revisionNotes ? String(body.revisionNotes) : undefined,
            });
          }
        );
        res.status(201).json({ ok: true, policy: result });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 3. VALIDATE POLICY VERSION & DETECT CONFLICTS (DRAFT -> VALIDATING)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/validate',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const { result: policy } = await repository.executeTransaction(
          'VALIDATE_POLICY_VERSION',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return validatePolicyVersion(state, actor, tenantId, policyId);
          }
        );
        res.json({ ok: true, policy });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 4. SUBMIT FOR APPROVAL (VALIDATING -> PENDING_APPROVAL)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/submit',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const { result: policy } = await repository.executeTransaction(
          'SUBMIT_POLICY_VERSION',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return submitPolicyVersion(state, actor, tenantId, policyId);
          }
        );
        res.json({ ok: true, policy });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 5. APPROVE, SCHEDULE, OR REJECT (PENDING_APPROVAL -> APPROVED | SCHEDULED | REJECTED)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/approve',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const body = req.body || {};
        const { result: policy } = await repository.executeTransaction(
          'DECIDE_POLICY_VERSION',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return approveOrRejectPolicyVersion(state, actor, tenantId, policyId, {
              approve: body.approve !== false,
              schedule: Boolean(body.schedule),
              notes: body.notes ? String(body.notes) : undefined,
            });
          }
        );
        res.json({ ok: true, policy });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 6. ACTIVATE POLICY VERSION (APPROVED | SCHEDULED -> ACTIVE; PRIOR -> SUPERSEDED; PRESERVES EXISTING ALLOCATIONS)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/activate',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const { result } = await repository.executeTransaction(
          'ACTIVATE_POLICY_VERSION',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return activatePolicyVersion(state, actor, tenantId, policyId);
          }
        );
        res.json({ ok: true, policy: result.activated, supersededIds: result.supersededIds });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 7. RETIRE POLICY VERSION (ACTIVE | SCHEDULED | APPROVED -> RETIRED)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/retire',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const reason = String(req.body?.reason || 'Retired by institutional administrator');
        const { result: policy } = await repository.executeTransaction(
          'RETIRE_POLICY_VERSION',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return retirePolicyVersion(state, actor, tenantId, policyId, reason);
          }
        );
        res.json({ ok: true, policy });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 8. ISOLATED PRE-PUBLISH SIMULATION (READ-ONLY — ZERO PRODUCTION MUTATION)
  app.post(
    '/api/v1/institutions/:institutionId/policies/versions/:policyId/simulate',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const policyId = String(req.params.policyId || '');
        const state = repository.getStateSnapshot();
        const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
        if (actor.canonicalRole === 'STUDENT') {
          throw new DomainRuleError(
            'SIMULATION_STAFF_ONLY',
            'Policy simulation is restricted to authorized institutional staff.',
            403
          );
        }
        const applicants = Array.isArray(req.body?.applicants)
          ? (req.body.applicants as AllocationApplicantProfile[])
          : undefined;
        const simulation = simulatePolicyVersion(state, tenantId, policyId, applicants);
        res.json({ ok: true, simulation });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 9. EXECUTE ACTIVE ALLOCATION POLICY (RECORDS EXPLAINABLE DECISIONS WITH POLICY VERSION)
  app.post(
    '/api/v1/institutions/:institutionId/policies/execute-allocation',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const applicants = Array.isArray(req.body?.applicants)
          ? (req.body.applicants as AllocationApplicantProfile[])
          : undefined;
        const { result } = await repository.executeTransaction(
          'EXECUTE_ACTIVE_ALLOCATION_POLICY',
          { requireAcidTransactions: true, requireConcurrentAllocationSafety: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return executeActiveAllocationPolicy(state, actor, tenantId, applicants);
          }
        );
        res.status(201).json({
          ok: true,
          runId: result.runId,
          policyId: result.policy.id,
          policyVersion: result.policy.version,
          decisions: result.decisions,
        });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 10. LIST EXPLAINABLE ALLOCATION DECISIONS
  app.get(
    '/api/v1/institutions/:institutionId/policies/decisions',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const state = repository.getStateSnapshot();
        const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
        let decisions = (state.allocationDecisions || []).filter((d) => d.tenantId === tenantId);
        if (actor.canonicalRole === 'STUDENT') {
          decisions = decisions.filter((d) => d.studentId === actor.studentId);
        }
        res.json({ ok: true, decisions });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 11. LIST PENALTY / DISCIPLINARY CASES
  app.get(
    '/api/v1/institutions/:institutionId/penalties',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const state = repository.getStateSnapshot();
        const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
        let cases = (state.penaltyCases || []).filter((c) => c.tenantId === tenantId);
        if (actor.canonicalRole === 'STUDENT') {
          cases = cases.filter((c) => c.studentId === actor.studentId);
        }
        res.json({ ok: true, cases });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 12. PROPOSE PENALTY CASE (ENFORCES EVIDENCE & HUMAN APPROVAL SAFEGUARDS)
  app.post(
    '/api/v1/institutions/:institutionId/penalties',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const { result: penaltyCase } = await repository.executeTransaction(
          'PROPOSE_PENALTY_CASE',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return proposePenaltyCase(state, actor, {
              tenantId,
              studentId: String(body.studentId || ''),
              violationCode: String(body.violationCode || ''),
              evidenceRefs: Array.isArray(body.evidenceRefs) ? body.evidenceRefs.map(String) : [],
              notes: body.notes ? String(body.notes) : undefined,
            });
          }
        );
        res.status(201).json({ ok: true, penaltyCase });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 13. APPROVE OR REJECT PROPOSED PENALTY CASE
  app.post(
    '/api/v1/institutions/:institutionId/penalties/:caseId/decide',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const caseId = String(req.params.caseId || '');
        const body = req.body || {};
        const { result: penaltyCase } = await repository.executeTransaction(
          'DECIDE_PENALTY_CASE',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            return decidePenaltyCase(state, actor, tenantId, caseId, {
              approve: Boolean(body.approve),
              notes: body.notes ? String(body.notes) : undefined,
            });
          }
        );
        res.json({ ok: true, penaltyCase });
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  // 14. FILE OR RESOLVE DISCIPLINARY APPEAL
  app.post(
    '/api/v1/institutions/:institutionId/penalties/:caseId/appeal',
    requireAuthenticatedSession,
    async (req: AuthedRequest, res: Response) => {
      try {
        const caseId = String(req.params.caseId || '');
        const body = req.body || {};
        const mode = String(body.mode || 'FILE_APPEAL');
        const { result: penaltyCase } = await repository.executeTransaction(
          'HANDLE_PENALTY_APPEAL',
          { requireAcidTransactions: true },
          (state) => {
            const { tenantId, actor } = resolveStrictInstitutionActor(state, req);
            if (mode === 'RESOLVE_APPEAL') {
              return handlePenaltyAppeal(state, actor, tenantId, caseId, {
                mode: 'RESOLVE_APPEAL',
                overturn: Boolean(body.overturn),
                notes: String(body.notes || ''),
              });
            }
            return handlePenaltyAppeal(state, actor, tenantId, caseId, {
              mode: 'FILE_APPEAL',
              reason: String(body.reason || ''),
            });
          }
        );
        res.json({ ok: true, penaltyCase });
      } catch (err) {
        sendError(res, err);
      }
    }
  );
}
