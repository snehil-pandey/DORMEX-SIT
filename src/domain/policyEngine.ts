/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Institutional Policy Engine, Lifecycle Manager, Isolated Simulator &
 * Disciplinary Safeguard Engine for DORMEX.
 *
 * Architectural Guarantees:
 * 1. Four configurable institutional policy domains:
 *    - ALLOCATION_PRIORITY (RULE_BASED, CATEGORY_BASED, WEIGHTED_SCORING, LEXICOGRAPHIC, HYBRID)
 *    - PENALTY_DISCIPLINARY (evidence requirements, human approval safeguards, repeat-offence escalation, appeals)
 *    - CAPACITY_RESOURCE (reserved quotas, accessibility rooms, maintenance buffers, room restrictions)
 *    - WORKFLOW (application stages, documents, approval chains, complaint escalation SLAs, clearance)
 * 2. Full Consequential Policy Lifecycle:
 *    DRAFT -> VALIDATING -> PENDING_APPROVAL -> APPROVED -> SCHEDULED -> ACTIVE -> SUPERSEDED | RETIRED
 * 3. Isolated Simulation:
 *    Runs on a structuredClone snapshot — guaranteed zero mutation of production allocations or records.
 * 4. Developer-Enforced Security & Integrity Invariants:
 *    Institutional flexibility can never weaken auth, tenant isolation, allocation uniqueness,
 *    physical capacity integrity, audit integrity, or non-arbitrary disciplinary approval safeguards.
 * 5. Existing Allocation Preservation:
 *    Activating a new policy version supersedes the prior version forward-only without mutating
 *    or invalidating existing confirmed student allocations.
 */

import {
  AllocationApplicantProfile,
  AllocationDecisionRecord,
  AllocationExceptionRecord,
  AllocationPolicyConfig,
  AllocationRoundRecord,
  CapacityResourcePolicyConfig,
  HostelEligibilityRuleConfig,
  InstitutionalPolicyConfigPayload,
  InstitutionalPolicyDomain,
  PenaltyCaseRecord,
  PenaltyPolicyConfig,
  PlatformStateSnapshot,
  PlatformUser,
  PolicyConflict,
  PolicySimulationReport,
  PolicyVersionRecord,
  TieBreakRule,
  WorkflowPolicyConfig,
} from './types';
import { appendAuditEvent, DomainRuleError } from './engine';
import { compareIdentifiersSafely } from './configurableSchemaEngine';

function makePolicyId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// Forbidden override keys that institutional policies can NEVER inject
const FORBIDDEN_INVARIANT_KEYS = new Set([
  'disableAuth',
  'bypassAuth',
  'bypassTenantIsolation',
  'allowCrossTenantRead',
  'allowDuplicateSeatAllocation',
  'bypassAllocationUniqueness',
  'overridePhysicalCapacity',
  'disableAuditLog',
  'allowUnapprovedCriticalPenalty',
]);

function containsForbiddenInvariantKey(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenInvariantKey(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_INVARIANT_KEYS.has(key) && nested === true) {
      return key;
    }
    const deep = containsForbiddenInvariantKey(nested);
    if (deep) return deep;
  }
  return null;
}

const POLICY_GOVERNANCE_ROLES = new Set([
  'INSTITUTION_OWNER',
  'INSTITUTION_ADMIN',
  'CHIEF_WARDEN',
  'ALLOCATION_OFFICER',
]);

const POLICY_APPROVAL_ROLES = new Set([
  'INSTITUTION_OWNER',
  'INSTITUTION_ADMIN',
  'CHIEF_WARDEN',
]);

function assertInstitutionalPolicyAuthority(
  actor: PlatformUser,
  tenantId: string,
  requireApprovalAuthority = false
): void {
  if (!actor.active) {
    throw new DomainRuleError('ACTOR_INACTIVE', 'Account is not active.', 403);
  }
  if (actor.tenantId !== tenantId) {
    throw new DomainRuleError(
      'TENANT_ISOLATION_VIOLATION',
      'Policy governance operations are strictly isolated to the authenticated institution.',
      403
    );
  }
  const allowedSet = requireApprovalAuthority ? POLICY_APPROVAL_ROLES : POLICY_GOVERNANCE_ROLES;
  const actorRoles = new Set([actor.canonicalRole, ...(actor.additionalRoles || [])]);
  const hasRole = Array.from(actorRoles).some((r) => allowedSet.has(r));
  if (!hasRole) {
    throw new DomainRuleError(
      'POLICY_AUTHORITY_REQUIRED',
      requireApprovalAuthority
        ? 'Only authorized executive institutional roles (Institution Owner, Institution Admin, Chief Warden) may approve or activate institutional policies.'
        : 'Only authorized institutional policy staff (Institution Owner, Institution Admin, Chief Warden, Allocation Officer) may draft or simulate institutional policies.',
      403
    );
  }
}

export function getActivePolicyForDomain(
  state: PlatformStateSnapshot,
  tenantId: string,
  domain: InstitutionalPolicyDomain,
  policyFamilyKey?: string
): PolicyVersionRecord | null {
  const candidates = (state.policyVersions || []).filter(
    (p) =>
      p.tenantId === tenantId &&
      p.domain === domain &&
      p.lifecycleState === 'ACTIVE' &&
      (!policyFamilyKey || p.policyFamilyKey === policyFamilyKey)
  );
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => b.version - a.version)[0];
}

// ============================================================================
// 1. VALIDATION & CONFLICT DETECTION ENGINE
// ============================================================================

export function evaluatePolicyValidationAndConflicts(
  state: PlatformStateSnapshot,
  policy: PolicyVersionRecord
): { valid: boolean; conflicts: PolicyConflict[] } {
  const conflicts: PolicyConflict[] = [];

  // 1. Developer-enforced platform security invariant guard
  const forbiddenHit = containsForbiddenInvariantKey(policy.config);
  if (forbiddenHit) {
    conflicts.push({
      code: 'PLATFORM_SECURITY_INVARIANT_VIOLATION',
      severity: 'BLOCKING',
      message: `Institutional policy cannot set forbidden security override '${forbiddenHit}'. Authentication, tenant isolation, capacity integrity, allocation uniqueness, and audit integrity are developer-enforced invariants.`,
    });
  }

  // 2. Effective date sanity
  const startMs = new Date(policy.effectiveFrom).getTime();
  const endMs = policy.effectiveUntil ? new Date(policy.effectiveUntil).getTime() : null;
  if (Number.isNaN(startMs)) {
    conflicts.push({
      code: 'INVALID_EFFECTIVE_FROM',
      severity: 'BLOCKING',
      message: 'effectiveFrom must be a valid ISO-8601 timestamp.',
    });
  }
  if (endMs !== null && (Number.isNaN(endMs) || endMs <= startMs)) {
    conflicts.push({
      code: 'INVALID_EFFECTIVE_WINDOW',
      severity: 'BLOCKING',
      message: 'effectiveUntil must be strictly later than effectiveFrom.',
    });
  }

  // 3. Domain-specific validation rules
  if (policy.domain === 'ALLOCATION_PRIORITY') {
    const cfg = policy.config as AllocationPolicyConfig;
    const allowedStrategies = [
      'EXPLICIT_PRIORITY_NUMBER',
      'ORDERED_CATEGORIES',
      'ACADEMIC_YEAR_PRIORITY',
      'RULE_BASED',
      'CATEGORY_BASED',
      'WEIGHTED_SCORING',
      'LEXICOGRAPHIC',
      'CUSTOM_RULE_COMBINATION',
      'HYBRID',
    ];
    if (!allowedStrategies.includes(cfg.strategy)) {
      conflicts.push({
        code: 'INVALID_STRATEGY',
        severity: 'BLOCKING',
        message: `Unsupported allocation strategy '${String(cfg.strategy)}'.`,
      });
    }
    if (cfg.eligibility.minAcademicYear > cfg.eligibility.maxAcademicYear) {
      conflicts.push({
        code: 'CONTRADICTORY_ELIGIBILITY_YEARS',
        severity: 'BLOCKING',
        message: 'Minimum academic year cannot exceed maximum academic year.',
      });
    }
    if (cfg.capacitySplit.maxCycleAdmissions <= 0) {
      conflicts.push({
        code: 'INVALID_CAPACITY_LIMIT',
        severity: 'BLOCKING',
        message: 'maxCycleAdmissions must be greater than zero.',
      });
    }
    const splitSum =
      cfg.capacitySplit.reservedCapacityPercent + cfg.capacitySplit.generalCapacityPercent;
    if (splitSum > 100 || cfg.capacitySplit.reservedCapacityPercent < 0 || cfg.capacitySplit.generalCapacityPercent < 0) {
      conflicts.push({
        code: 'CAPACITY_SPLIT_EXCEEDS_100',
        severity: 'BLOCKING',
        message: `Reserved (${cfg.capacitySplit.reservedCapacityPercent}%) + General (${cfg.capacitySplit.generalCapacityPercent}%) capacity split cannot exceed 100% or be negative.`,
      });
    }
    const totalCategoryQuota = (cfg.priorityCategories || []).reduce(
      (sum, c) => sum + Math.max(0, Number(c.quotaSeats || 0)),
      0
    );
    const maxReservedSeats = Math.round(
      (cfg.capacitySplit.maxCycleAdmissions * cfg.capacitySplit.reservedCapacityPercent) / 100
    );
    if (totalCategoryQuota > cfg.capacitySplit.maxCycleAdmissions) {
      conflicts.push({
        code: 'QUOTA_EXCEEDS_TOTAL_CAPACITY',
        severity: 'BLOCKING',
        message: `Sum of category quotas (${totalCategoryQuota}) exceeds total cycle admission limit (${cfg.capacitySplit.maxCycleAdmissions}).`,
      });
    } else if (totalCategoryQuota > maxReservedSeats && cfg.capacitySplit.reservedCapacityPercent > 0) {
      conflicts.push({
        code: 'QUOTA_EXCEEDS_RESERVED_POOL',
        severity: 'BLOCKING',
        message: `Sum of priority category quotas (${totalCategoryQuota}) exceeds reserved pool capacity (${maxReservedSeats} seats = ${cfg.capacitySplit.reservedCapacityPercent}% of ${cfg.capacitySplit.maxCycleAdmissions}).`,
      });
    }
    const seenCodes = new Set<string>();
    for (const cat of cfg.priorityCategories || []) {
      const code = cat.code.trim().toUpperCase();
      if (seenCodes.has(code)) {
        conflicts.push({
          code: 'DUPLICATE_PRIORITY_CATEGORY',
          severity: 'BLOCKING',
          message: `Duplicate priority category code '${code}'.`,
        });
      }
      seenCodes.add(code);
    }
    for (const hRule of cfg.hostelRules || []) {
      if (hRule.maxTotalCapacity !== undefined && hRule.maxTotalCapacity < 0) {
        conflicts.push({
          code: 'NEGATIVE_HOSTEL_CAPACITY',
          severity: 'BLOCKING',
          message: `Hostel rule for '${hRule.hostelBuildingId}' cannot have negative maxTotalCapacity.`,
        });
      }
    }
    const tenantPhysicalSeats = state.seats.filter((s) => s.tenantId === policy.tenantId).length;
    if (tenantPhysicalSeats > 0 && cfg.capacitySplit.maxCycleAdmissions > tenantPhysicalSeats) {
      conflicts.push({
        code: 'CYCLE_LIMIT_EXCEEDS_PHYSICAL_SEATS',
        severity: 'WARNING',
        message: `Cycle admission limit (${cfg.capacitySplit.maxCycleAdmissions}) exceeds currently registered physical beds (${tenantPhysicalSeats}). Physical capacity integrity will still cap actual seat assignments.`,
      });
    }
  } else if (policy.domain === 'PENALTY_DISCIPLINARY') {
    const cfg = policy.config as PenaltyPolicyConfig;
    if (!Array.isArray(cfg.rules) || cfg.rules.length === 0) {
      conflicts.push({
        code: 'EMPTY_PENALTY_RULES',
        severity: 'BLOCKING',
        message: 'Penalty policy must define at least one violation rule.',
      });
    }
    const seenViolations = new Set<string>();
    for (const rule of cfg.rules || []) {
      if (seenViolations.has(rule.violationCode)) {
        conflicts.push({
          code: 'DUPLICATE_VIOLATION_CODE',
          severity: 'BLOCKING',
          message: `Duplicate violation code '${rule.violationCode}'.`,
        });
      }
      seenViolations.add(rule.violationCode);
      if (rule.monetaryFineAmount < 0) {
        conflicts.push({
          code: 'NEGATIVE_FINE_AMOUNT',
          severity: 'BLOCKING',
          message: `Fine amount for '${rule.violationCode}' cannot be negative.`,
        });
      }
      if (rule.appealWindowDays < 1) {
        conflicts.push({
          code: 'MISSING_APPEAL_WINDOW',
          severity: 'BLOCKING',
          message: `Safeguard violation: '${rule.violationCode}' must provide at least a 1-day review/appeal window.`,
        });
      }
      if (
        (rule.severity === 'HIGH' ||
          rule.severity === 'CRITICAL' ||
          rule.impactsAllocationEligibility) &&
        (!rule.autoApplyProhibited || !rule.evidenceRequired)
      ) {
        conflicts.push({
          code: 'ARBITRARY_PENALTY_SAFEGUARD_VIOLATION',
          severity: 'BLOCKING',
          message: `Safeguard violation on '${rule.violationCode}': HIGH/CRITICAL or allocation-impacting penalties MUST prohibit auto-application (autoApplyProhibited=true) and require documented evidence (evidenceRequired=true).`,
        });
      }
    }
  } else if (policy.domain === 'CAPACITY_RESOURCE') {
    const cfg = policy.config as CapacityResourcePolicyConfig;
    if (cfg.reservedCapacityPercent < 0 || cfg.reservedCapacityPercent > 100) {
      conflicts.push({
        code: 'INVALID_RESERVED_PERCENT',
        severity: 'BLOCKING',
        message: 'reservedCapacityPercent must be between 0 and 100.',
      });
    }
    if (cfg.maintenanceBufferPercent < 0 || cfg.maintenanceBufferPercent > 50) {
      conflicts.push({
        code: 'INVALID_MAINTENANCE_BUFFER',
        severity: 'BLOCKING',
        message: 'maintenanceBufferPercent must be between 0 and 50.',
      });
    }
    const tenantSeats = state.seats.filter((s) => s.tenantId === policy.tenantId);
    const occupiedSeats = tenantSeats.filter((s) => s.status === 'OCCUPIED').length;
    const effectivePhysical = tenantSeats.length + Number(cfg.temporaryCapacityDelta || 0);
    if (tenantSeats.length > 0 && effectivePhysical < occupiedSeats) {
      conflicts.push({
        code: 'CAPACITY_REDUCTION_BELOW_OCCUPIED',
        severity: 'BLOCKING',
        message: `Temporary capacity delta (${cfg.temporaryCapacityDelta}) would reduce effective capacity (${effectivePhysical}) below currently occupied beds (${occupiedSeats}). Existing allocations are protected.`,
      });
    }
  } else if (policy.domain === 'WORKFLOW') {
    const cfg = policy.config as WorkflowPolicyConfig;
    if (!cfg.applicationStages?.length) {
      conflicts.push({
        code: 'EMPTY_WORKFLOW_STAGES',
        severity: 'BLOCKING',
        message: 'Workflow policy must define at least one application stage.',
      });
    }
    if (!cfg.approvalChain?.length) {
      conflicts.push({
        code: 'EMPTY_APPROVAL_CHAIN',
        severity: 'BLOCKING',
        message: 'Workflow policy must define an authorized approval chain.',
      });
    }
    if (cfg.complaintEscalationSlaHours <= 0) {
      conflicts.push({
        code: 'INVALID_SLA_HOURS',
        severity: 'BLOCKING',
        message: 'complaintEscalationSlaHours must be positive.',
      });
    }
  }

  // 4. Cross-version schedule overlap conflict detection within same family
  const siblings = (state.policyVersions || []).filter(
    (other) =>
      other.tenantId === policy.tenantId &&
      other.policyFamilyKey === policy.policyFamilyKey &&
      other.id !== policy.id &&
      (other.lifecycleState === 'SCHEDULED' || other.lifecycleState === 'ACTIVE')
  );
  for (const other of siblings) {
    const otherStart = new Date(other.effectiveFrom).getTime();
    const otherEnd = other.effectiveUntil ? new Date(other.effectiveUntil).getTime() : Number.MAX_SAFE_INTEGER;
    const thisEnd = endMs ?? Number.MAX_SAFE_INTEGER;
    const overlaps = startMs < otherEnd && otherStart < thisEnd;
    if (overlaps && other.lifecycleState === 'SCHEDULED') {
      conflicts.push({
        code: 'SCHEDULED_WINDOW_OVERLAP',
        severity: 'BLOCKING',
        message: `Effective window overlaps already SCHEDULED policy '${other.title}' (v${other.version}). Adjust effective dates or retire the conflicting schedule first.`,
        conflictingPolicyId: other.id,
      });
    } else if (overlaps && other.lifecycleState === 'ACTIVE') {
      conflicts.push({
        code: 'SUPERSEDES_ACTIVE_VERSION',
        severity: 'WARNING',
        message: `Activating this version will supersede currently ACTIVE version v${other.version} ('${other.title}') forward-only while preserving all existing confirmed allocations.`,
        conflictingPolicyId: other.id,
      });
    }
  }

  const hasBlocking = conflicts.some((c) => c.severity === 'BLOCKING');
  return { valid: !hasBlocking, conflicts };
}

// ============================================================================
// 2. POLICY LIFECYCLE OPERATIONS
//    DRAFT -> VALIDATING -> PENDING_APPROVAL -> APPROVED -> SCHEDULED -> ACTIVE -> SUPERSEDED | RETIRED
// ============================================================================

export function createPolicyVersionDraft(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    policyFamilyKey: string;
    domain: InstitutionalPolicyDomain;
    title: string;
    description: string;
    effectiveFrom?: string;
    effectiveUntil?: string | null;
    config: InstitutionalPolicyConfigPayload;
    revisionNotes?: string;
  }
): PolicyVersionRecord {
  assertInstitutionalPolicyAuthority(actor, params.tenantId);
  if (!state.policyVersions) state.policyVersions = [];

  const cleanFamily = params.policyFamilyKey.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (!cleanFamily) {
    throw new DomainRuleError('INVALID_POLICY_FAMILY', 'policyFamilyKey is required.', 400);
  }
  const existingInFamily = state.policyVersions
    .filter((p) => p.tenantId === params.tenantId && p.policyFamilyKey === cleanFamily)
    .sort((a, b) => b.version - a.version);
  const previous = existingInFamily[0] || null;
  const nextVersion = previous ? previous.version + 1 : 1;
  const nowIso = new Date().toISOString();

  const record: PolicyVersionRecord = {
    id: makePolicyId('pol'),
    tenantId: params.tenantId,
    policyFamilyKey: cleanFamily,
    domain: params.domain,
    version: nextVersion,
    title: params.title.trim(),
    description: (params.description || '').trim(),
    lifecycleState: 'DRAFT',
    effectiveFrom: params.effectiveFrom || nowIso,
    effectiveUntil: params.effectiveUntil ?? null,
    previousVersionId: previous?.id || null,
    config: structuredClone(params.config),
    validationPassed: false,
    conflicts: [],
    createdByUserId: actor.id,
    createdAt: nowIso,
    updatedAt: nowIso,
    submittedByUserId: null,
    approvedByUserId: null,
    approvedAt: null,
    activatedAt: null,
    retiredAt: null,
    revisionNotes: (params.revisionNotes || '').trim(),
  };

  state.policyVersions.push(record);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'POLICY_DRAFT_CREATED',
    targetResource: record.id,
    organizationalScope: `TENANT:${params.tenantId}`,
    outcome: 'SUCCESS',
    reason: `Created ${record.domain} policy draft '${record.title}' v${record.version}.`,
    afterState: {
      policyId: record.id,
      policyFamilyKey: record.policyFamilyKey,
      domain: record.domain,
      version: record.version,
      lifecycleState: record.lifecycleState,
    },
  });

  return record;
}

export function validatePolicyVersion(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  policyId: string
): PolicyVersionRecord {
  assertInstitutionalPolicyAuthority(actor, tenantId);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found.', 404);
  }
  if (
    policy.lifecycleState !== 'DRAFT' &&
    policy.lifecycleState !== 'VALIDATING' &&
    policy.lifecycleState !== 'REJECTED'
  ) {
    throw new DomainRuleError(
      'INVALID_POLICY_STATE',
      `Cannot validate policy in state '${policy.lifecycleState}'.`,
      409
    );
  }

  const result = evaluatePolicyValidationAndConflicts(state, policy);
  policy.lifecycleState = 'VALIDATING';
  policy.validationPassed = result.valid;
  policy.conflicts = result.conflicts;
  policy.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'POLICY_VALIDATED',
    targetResource: policy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: result.valid ? 'SUCCESS' : 'CONFLICT',
    reason: result.valid
      ? `Validated policy '${policy.title}' v${policy.version} with 0 blocking conflicts.`
      : `Validation detected ${result.conflicts.filter((c) => c.severity === 'BLOCKING').length} blocking conflict(s).`,
    afterState: {
      validationPassed: result.valid,
      conflictCodes: result.conflicts.map((c) => `${c.severity}:${c.code}`),
    },
  });

  return policy;
}

export function submitPolicyVersion(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  policyId: string
): PolicyVersionRecord {
  assertInstitutionalPolicyAuthority(actor, tenantId);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found.', 404);
  }
  if (policy.lifecycleState !== 'VALIDATING') {
    throw new DomainRuleError(
      'POLICY_MUST_VALIDATE_FIRST',
      'Policy must pass validation before submitting for approval.',
      409
    );
  }
  const recheck = evaluatePolicyValidationAndConflicts(state, policy);
  policy.validationPassed = recheck.valid;
  policy.conflicts = recheck.conflicts;
  if (!recheck.valid) {
    throw new DomainRuleError(
      'POLICY_VALIDATION_BLOCKED',
      `Cannot submit policy with blocking conflicts: ${recheck.conflicts
        .filter((c) => c.severity === 'BLOCKING')
        .map((c) => c.message)
        .join(' | ')}`,
      409
    );
  }

  policy.lifecycleState = 'PENDING_APPROVAL';
  policy.submittedByUserId = actor.id;
  policy.updatedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'POLICY_SUBMITTED_FOR_APPROVAL',
    targetResource: policy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Submitted '${policy.title}' v${policy.version} for institutional approval.`,
  });

  return policy;
}

export function approveOrRejectPolicyVersion(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  policyId: string,
  decision: { approve: boolean; schedule?: boolean; notes?: string }
): PolicyVersionRecord {
  assertInstitutionalPolicyAuthority(actor, tenantId, true);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found.', 404);
  }
  if (policy.lifecycleState !== 'PENDING_APPROVAL') {
    throw new DomainRuleError(
      'INVALID_POLICY_STATE',
      `Policy must be in PENDING_APPROVAL state (current: ${policy.lifecycleState}).`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  if (!decision.approve) {
    policy.lifecycleState = 'REJECTED';
    policy.revisionNotes = decision.notes || 'Rejected during institutional approval review.';
    policy.updatedAt = nowIso;
    appendAuditEvent(state, {
      tenantId,
      category: 'INSTITUTIONAL_AUDIT',
      actor,
      actingAuthority: 'INSTITUTIONAL_STAFF',
      action: 'POLICY_REJECTED',
      targetResource: policy.id,
      organizationalScope: `TENANT:${tenantId}`,
      outcome: 'DENIED',
      reason: policy.revisionNotes,
    });
    return policy;
  }

  const recheck = evaluatePolicyValidationAndConflicts(state, policy);
  if (!recheck.valid) {
    policy.conflicts = recheck.conflicts;
    policy.validationPassed = false;
    throw new DomainRuleError(
      'POLICY_CONFLICT_DETECTED',
      `Approval blocked due to conflicts: ${recheck.conflicts
        .filter((c) => c.severity === 'BLOCKING')
        .map((c) => c.message)
        .join(' | ')}`,
      409
    );
  }

  policy.lifecycleState = decision.schedule ? 'SCHEDULED' : 'APPROVED';
  policy.approvedByUserId = actor.id;
  policy.approvedAt = nowIso;
  policy.updatedAt = nowIso;
  if (decision.notes) policy.revisionNotes = decision.notes;

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: decision.schedule ? 'POLICY_SCHEDULED' : 'POLICY_APPROVED',
    targetResource: policy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Policy '${policy.title}' v${policy.version} transitioned to ${policy.lifecycleState}.`,
  });

  return policy;
}

export function activatePolicyVersion(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  policyId: string
): { activated: PolicyVersionRecord; supersededIds: string[] } {
  assertInstitutionalPolicyAuthority(actor, tenantId, true);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found.', 404);
  }
  if (policy.lifecycleState !== 'APPROVED' && policy.lifecycleState !== 'SCHEDULED') {
    throw new DomainRuleError(
      'POLICY_NOT_APPROVED',
      `Only APPROVED or SCHEDULED policies may be activated (current: ${policy.lifecycleState}).`,
      409
    );
  }

  const recheck = evaluatePolicyValidationAndConflicts(state, policy);
  if (!recheck.valid) {
    throw new DomainRuleError(
      'POLICY_ACTIVATION_BLOCKED',
      `Activation blocked: ${recheck.conflicts
        .filter((c) => c.severity === 'BLOCKING')
        .map((c) => c.message)
        .join(' | ')}`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  const supersededIds: string[] = [];

  for (const other of state.policyVersions || []) {
    if (
      other.tenantId === tenantId &&
      other.policyFamilyKey === policy.policyFamilyKey &&
      other.id !== policy.id &&
      other.lifecycleState === 'ACTIVE'
    ) {
      other.lifecycleState = 'SUPERSEDED';
      other.updatedAt = nowIso;
      supersededIds.push(other.id);
    }
  }

  policy.lifecycleState = 'ACTIVE';
  policy.activatedAt = nowIso;
  policy.updatedAt = nowIso;

  // NOTE: Existing confirmed allocations and active workflows are intentionally untouched (forward-only activation).
  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'POLICY_ACTIVATED',
    targetResource: policy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Activated '${policy.title}' v${policy.version}; superseded [${supersededIds.join(', ') || 'none'}]; existing confirmed allocations preserved.`,
    afterState: {
      policyId: policy.id,
      version: policy.version,
      supersededIds,
      existingAllocationsPreserved: true,
    },
  });

  return { activated: policy, supersededIds };
}

export function retirePolicyVersion(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  policyId: string,
  reason: string
): PolicyVersionRecord {
  assertInstitutionalPolicyAuthority(actor, tenantId, true);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found.', 404);
  }
  const nowIso = new Date().toISOString();
  policy.lifecycleState = 'RETIRED';
  policy.retiredAt = nowIso;
  policy.updatedAt = nowIso;
  policy.revisionNotes = reason || 'Retired by institutional administrator.';

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'POLICY_RETIRED',
    targetResource: policy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: policy.revisionNotes,
  });

  return policy;
}

// ============================================================================
// 3. DETERMINISTIC ALLOCATION & PRIORITY EXECUTION ENGINE (EXPLAINABLE)
// ============================================================================

function getActiveEffectivePenaltiesForStudent(
  penaltyCases: PenaltyCaseRecord[],
  studentId: string,
  nowMs: number
): PenaltyCaseRecord[] {
  return penaltyCases.filter(
    (pc) =>
      pc.studentId === studentId &&
      (pc.status === 'ACTIVE' || pc.status === 'REVIEWED_UPHELD') &&
      new Date(pc.effectiveFrom).getTime() <= nowMs &&
      new Date(pc.expiresAt).getTime() > nowMs
  );
}

export function buildApplicantsFromTenantState(
  state: PlatformStateSnapshot,
  tenantId: string,
  explicitApplicants?: AllocationApplicantProfile[]
): AllocationApplicantProfile[] {
  if (explicitApplicants && explicitApplicants.length > 0) {
    // Hydrate real existing seat occupancy from authoritative state to preserve uniqueness invariant
    return explicitApplicants.map((app) => {
      const existingSeat = state.seats.find(
        (s) =>
          s.tenantId === tenantId &&
          s.status === 'OCCUPIED' &&
          s.occupiedByStudentId === app.studentId
      );
      return {
        ...app,
        alreadyAllocatedSeatId: existingSeat?.id || app.alreadyAllocatedSeatId || null,
      };
    });
  }

  return state.students
    .filter((st) => st.tenantId === tenantId)
    .map((st, idx) => {
      const existingSeat = state.seats.find(
        (s) =>
          s.tenantId === tenantId &&
          s.status === 'OCCUPIED' &&
          s.occupiedByStudentId === st.id
      );
      const categories: string[] = [];
      if (st.quotaCategory && st.quotaCategory !== 'GENERAL') {
        categories.push(st.quotaCategory);
      }
      if (Array.isArray(st.categoryCodes)) {
        for (const c of st.categoryCodes) {
          if (c && !categories.includes(c)) categories.push(c);
        }
      }
      if (st.preferredPool === 'MERIT' && !categories.includes('MERIT_PRIORITY')) {
        categories.push('MERIT_PRIORITY');
      }
      if (st.academicYear >= 4 && !categories.includes('FINAL_YEAR')) {
        categories.push('FINAL_YEAR');
      }

      const preferredHostelIds =
        Array.isArray(st.preferredHostelIds) && st.preferredHostelIds.length > 0
          ? [...st.preferredHostelIds]
          : st.preferredBuildingId
            ? [st.preferredBuildingId]
            : [];

      const approvedException = (state.allocationExceptions || []).find(
        (ex) =>
          ex.tenantId === tenantId &&
          ex.studentId === st.id &&
          ex.status === 'APPROVED' &&
          (!ex.effectiveUntil || new Date(ex.effectiveUntil).getTime() > Date.now())
      );

      return {
        studentId: st.id,
        studentName: st.fullName,
        studentIdentifier: st.registrationNumber,
        department: st.department,
        programme: st.programme || 'B.E.',
        academicYear: st.academicYear,
        academicYearCode: st.academicYearCode || `YEAR_${st.academicYear}`,
        gender: st.gender,
        documentsVerified: st.documentsVerified,
        feeCleared: st.feeCleared,
        meritScore: Number(((st.priorityScore ?? st.cgpa * 10) || 0).toFixed(2)),
        distanceKm: st.distanceKm,
        explicitPriorityRank: st.priorityRank ?? null,
        priorityCategoryCodes: categories,
        preferredHostelIds,
        alternativeHostelIds: Array.isArray(st.alternativeHostelIds)
          ? [...st.alternativeHostelIds]
          : [],
        accessibilityRequired: Boolean(st.accessibilityRequired),
        approvedExceptionId: approvedException?.id || st.approvedExceptionId || null,
        customFields: st.customFields ? { ...st.customFields } : {},
        submittedAt:
          st.allocationConfirmedAt || new Date(Date.UTC(2026, 6, 1, 9, idx)).toISOString(),
        alreadyAllocatedSeatId: existingSeat?.id || st.allocatedSeatId || null,
      };
    });
}

function compareByTieBreak(
  a: AllocationApplicantProfile,
  b: AllocationApplicantProfile,
  rule: TieBreakRule,
  identifierMode: 'LEXICOGRAPHIC_ASCII' | 'CASE_INSENSITIVE_ASCII' | 'PREFIX_AND_PADDED_SEQUENCE' = 'PREFIX_AND_PADDED_SEQUENCE'
): number {
  switch (rule) {
    case 'EXPLICIT_PRIORITY_NUMBER': {
      const rankA =
        typeof a.explicitPriorityRank === 'number' && a.explicitPriorityRank > 0
          ? a.explicitPriorityRank
          : Number.MAX_SAFE_INTEGER;
      const rankB =
        typeof b.explicitPriorityRank === 'number' && b.explicitPriorityRank > 0
          ? b.explicitPriorityRank
          : Number.MAX_SAFE_INTEGER;
      return rankA - rankB;
    }
    case 'EARLIEST_SUBMISSION':
      return new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
    case 'HIGHER_MERIT_SCORE':
      return b.meritScore - a.meritScore;
    case 'HIGHER_ACADEMIC_YEAR':
      return b.academicYear - a.academicYear;
    case 'FURTHER_DISTANCE':
      return b.distanceKm - a.distanceKm;
    case 'IDENTIFIER_ASCENDING': {
      const idA = String(a.studentIdentifier || a.studentId);
      const idB = String(b.studentIdentifier || b.studentId);
      return compareIdentifiersSafely(idA, idB, identifierMode);
    }
    case 'IDENTIFIER_DESCENDING': {
      const idA = String(a.studentIdentifier || a.studentId);
      const idB = String(b.studentIdentifier || b.studentId);
      return compareIdentifiersSafely(idB, idA, identifierMode);
    }
    case 'DETERMINISTIC_ID':
    default:
      return compareIdentifiersSafely(
        String(a.studentIdentifier || a.studentId),
        String(b.studentIdentifier || b.studentId),
        identifierMode
      );
  }
}

export function evaluateAllocationPolicyOnSnapshot(params: {
  tenantId: string;
  policy: PolicyVersionRecord;
  applicants: AllocationApplicantProfile[];
  penaltyCases: PenaltyCaseRecord[];
  physicalAvailableSeatsCount: number;
  allocationExceptions?: AllocationExceptionRecord[];
  hostelNameByBuildingId?: Map<string, string>;
  runId?: string;
}): AllocationDecisionRecord[] {
  const cfg = params.policy.config as AllocationPolicyConfig;
  const runId = params.runId || makePolicyId('run');
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const identifierMode = cfg.identifierComparison?.mode || 'PREFIX_AND_PADDED_SEQUENCE';

  const categoryByCode = new Map(
    (cfg.priorityCategories || []).map((c) => [c.code.toUpperCase(), c])
  );

  const exceptionById = new Map(
    (params.allocationExceptions || [])
      .filter((ex) => ex.tenantId === params.tenantId && ex.status === 'APPROVED')
      .map((ex) => [ex.id, ex])
  );
  const exceptionByStudentId = new Map(
    (params.allocationExceptions || [])
      .filter((ex) => ex.tenantId === params.tenantId && ex.status === 'APPROVED')
      .map((ex) => [ex.studentId, ex])
  );

  interface ScoredCandidate {
    applicant: AllocationApplicantProfile;
    matchedCategory: {
      code: string;
      label: string;
      rankOrder: number;
      weightBonus: number;
      quotaSeats: number;
    } | null;
    approvedException: AllocationExceptionRecord | null;
    score: number;
    scoreBreakdown: Record<string, number>;
    reasons: string[];
    tieBreakUsed: TieBreakRule | null;
  }

  const ineligibleDecisions: AllocationDecisionRecord[] = [];
  const alreadyAllocatedDecisions: AllocationDecisionRecord[] = [];
  const eligibleCandidates: ScoredCandidate[] = [];

  for (const applicant of params.applicants) {
    // Developer-enforced Allocation Uniqueness Invariant: already-seated students cannot be double-allocated
    if (applicant.alreadyAllocatedSeatId) {
      alreadyAllocatedDecisions.push({
        id: makePolicyId('dec'),
        tenantId: params.tenantId,
        runId,
        policyId: params.policy.id,
        policyVersion: params.policy.version,
        strategy: cfg.strategy,
        studentId: applicant.studentId,
        studentName: applicant.studentName,
        studentIdentifier: applicant.studentIdentifier,
        academicYear: applicant.academicYear,
        academicYearCode: applicant.academicYearCode,
        eligible: false,
        ineligibilityReasons: [
          `Allocation uniqueness invariant: student already holds active seat ${applicant.alreadyAllocatedSeatId}.`,
        ],
        rank: null,
        score: 0,
        scoreBreakdown: {},
        assignedBucket: null,
        preferredHostelId: applicant.preferredHostelIds?.[0] || null,
        priorityCategoryMatched: null,
        tieBreakUsed: null,
        explanationReasons: [
          `Preserved existing seat ${applicant.alreadyAllocatedSeatId}; skipped duplicate allocation under policy v${params.policy.version}.`,
        ],
        outcome: 'ALREADY_ALLOCATED',
        decidedAt: nowIso,
      });
      continue;
    }

    const ineligibilityReasons: string[] = [];
    if (
      applicant.academicYear < cfg.eligibility.minAcademicYear ||
      applicant.academicYear > cfg.eligibility.maxAcademicYear
    ) {
      ineligibilityReasons.push(
        `Academic year ${applicant.academicYear} outside allowed range [${cfg.eligibility.minAcademicYear}..${cfg.eligibility.maxAcademicYear}].`
      );
    }
    if (
      cfg.eligibility.allowedAcademicYearCodes &&
      cfg.eligibility.allowedAcademicYearCodes.length > 0 &&
      applicant.academicYearCode &&
      !cfg.eligibility.allowedAcademicYearCodes.includes(applicant.academicYearCode)
    ) {
      ineligibilityReasons.push(
        `Academic year code '${applicant.academicYearCode}' is outside allowed codes [${cfg.eligibility.allowedAcademicYearCodes.join(', ')}].`
      );
    }
    if (
      cfg.eligibility.allowedDepartments &&
      cfg.eligibility.allowedDepartments.length > 0 &&
      applicant.department &&
      !cfg.eligibility.allowedDepartments.includes(applicant.department)
    ) {
      ineligibilityReasons.push(
        `Department '${applicant.department}' is not in policy allowedDepartments.`
      );
    }
    if (
      cfg.eligibility.allowedProgrammes &&
      cfg.eligibility.allowedProgrammes.length > 0 &&
      applicant.programme &&
      !cfg.eligibility.allowedProgrammes.includes(applicant.programme)
    ) {
      ineligibilityReasons.push(
        `Programme '${applicant.programme}' is not in policy allowedProgrammes.`
      );
    }
    if (cfg.eligibility.requireVerifiedDocuments && !applicant.documentsVerified) {
      ineligibilityReasons.push('Required institutional documents are not verified.');
    }
    if (cfg.eligibility.requireFeeClearance && !applicant.feeCleared) {
      ineligibilityReasons.push('Fee clearance is required prior to allocation.');
    }
    if (
      cfg.eligibility.allowedGenders &&
      cfg.eligibility.allowedGenders.length > 0 &&
      !cfg.eligibility.allowedGenders.includes(applicant.gender)
    ) {
      ineligibilityReasons.push(`Gender '${applicant.gender}' is outside policy eligibility.`);
    }

    // Evaluate ONLY active, approved, non-overturned penalties that explicitly impact allocation
    const activePenalties = getActiveEffectivePenaltiesForStudent(
      params.penaltyCases,
      applicant.studentId,
      nowMs
    );
    const blockingPenalties = activePenalties.filter((pc) => pc.impactsAllocationEligibility);
    if (blockingPenalties.length > cfg.eligibility.maxActiveBlockingPenalties) {
      ineligibilityReasons.push(
        `Authorized active disciplinary hold (${blockingPenalties.map((p) => p.violationCode).join(', ')}) exceeds max allowed (${cfg.eligibility.maxActiveBlockingPenalties}).`
      );
    }

    if (ineligibilityReasons.length > 0) {
      ineligibleDecisions.push({
        id: makePolicyId('dec'),
        tenantId: params.tenantId,
        runId,
        policyId: params.policy.id,
        policyVersion: params.policy.version,
        strategy: cfg.strategy,
        studentId: applicant.studentId,
        studentName: applicant.studentName,
        studentIdentifier: applicant.studentIdentifier,
        academicYear: applicant.academicYear,
        academicYearCode: applicant.academicYearCode,
        eligible: false,
        ineligibilityReasons,
        rank: null,
        score: 0,
        scoreBreakdown: {},
        assignedBucket: null,
        preferredHostelId: applicant.preferredHostelIds?.[0] || null,
        priorityCategoryMatched: null,
        tieBreakUsed: null,
        explanationReasons: [
          `Policy '${params.policy.title}' v${params.policy.version} (${cfg.strategy}): ineligible — ${ineligibilityReasons.join(' ')}`,
        ],
        outcome: 'INELIGIBLE',
        decidedAt: nowIso,
      });
      continue;
    }

    // Match highest-ranked priority category for this applicant
    const matchedCategories = (applicant.priorityCategoryCodes || [])
      .map((code) => categoryByCode.get(code.toUpperCase()))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .sort((a, b) => a.rankOrder - b.rankOrder);
    const matchedCategory = matchedCategories[0] || null;

    const approvedException =
      (applicant.approvedExceptionId && exceptionById.get(applicant.approvedExceptionId)) ||
      exceptionByStudentId.get(applicant.studentId) ||
      null;

    // Calculate penalty score deduction (only from approved active non-blocking penalties)
    const penaltyDeduction = activePenalties.reduce(
      (sum, pc) => sum + Math.max(0, Number(pc.allocationScorePenalty || 0)),
      0
    );

    const w = cfg.scoringWeights;
    const yearComponent = Number((applicant.academicYear * w.academicYearWeight).toFixed(2));
    const seniorBonus =
      applicant.academicYear >= 4 ? Number(w.seniorYearPreferenceBonus.toFixed(2)) : 0;
    const distanceComponent = Number(
      ((Math.min(applicant.distanceKm, 2000) / 100) * w.distanceKmWeight).toFixed(2)
    );
    const meritComponent = Number((applicant.meritScore * w.meritScoreWeight).toFixed(2));
    const categoryComponent = matchedCategory
      ? Number((matchedCategory.weightBonus * w.priorityCategoryWeight).toFixed(2))
      : 0;
    const explicitPriorityBonus =
      typeof applicant.explicitPriorityRank === 'number' && applicant.explicitPriorityRank > 0
        ? Number(
            (
              Math.max(0, 1000 - applicant.explicitPriorityRank) *
              (w.explicitPriorityNumberWeight ?? 1)
            ).toFixed(2)
          )
        : 0;

    // Evaluate customDimensionRules if configured
    let customDimensionBonus = 0;
    const matchedCustomDimensionDescriptions: string[] = [];
    for (const cRule of cfg.customDimensionRules || []) {
      const rawVal =
        applicant.customFields?.[cRule.fieldKey] ??
        (applicant as unknown as Record<string, unknown>)[cRule.fieldKey];
      let matched = false;
      if (cRule.operator === 'eq') {
        matched = rawVal === cRule.targetValue;
      } else if (cRule.operator === 'in' && Array.isArray(cRule.targetValue)) {
        matched = cRule.targetValue.includes(rawVal);
      } else if (
        cRule.operator === 'gte' &&
        typeof rawVal === 'number' &&
        typeof cRule.targetValue === 'number'
      ) {
        matched = rawVal >= cRule.targetValue;
      } else if (
        cRule.operator === 'lte' &&
        typeof rawVal === 'number' &&
        typeof cRule.targetValue === 'number'
      ) {
        matched = rawVal <= cRule.targetValue;
      }
      if (matched) {
        customDimensionBonus += Number(cRule.scoreBonus || 0);
        matchedCustomDimensionDescriptions.push(`${cRule.description} (+${cRule.scoreBonus})`);
      }
    }

    let score = 0;
    const scoreBreakdown: Record<string, number> = {};
    const reasons: string[] = [
      `Applied policy '${params.policy.title}' v${params.policy.version} (${cfg.strategy}).`,
    ];

    if (cfg.strategy === 'EXPLICIT_PRIORITY_NUMBER') {
      const rankNum =
        typeof applicant.explicitPriorityRank === 'number' && applicant.explicitPriorityRank > 0
          ? applicant.explicitPriorityRank
          : 9999;
      const baseRankScore = Math.max(0, 10000 - rankNum * 10);
      score = Number((baseRankScore + customDimensionBonus - penaltyDeduction).toFixed(2));
      scoreBreakdown.explicitPriorityNumber = baseRankScore;
      if (customDimensionBonus > 0) scoreBreakdown.customRules = customDimensionBonus;
      if (penaltyDeduction > 0) scoreBreakdown.penaltyDeduction = -penaltyDeduction;
      reasons.push(
        typeof applicant.explicitPriorityRank === 'number'
          ? `Explicit priority number #${applicant.explicitPriorityRank} evaluated.`
          : 'No explicit priority number assigned; evaluated after numbered applicants.'
      );
    } else if (cfg.strategy === 'CATEGORY_BASED' || cfg.strategy === 'ORDERED_CATEGORIES') {
      const catScore = matchedCategory ? Math.max(1, 1000 - matchedCategory.rankOrder * 100) : 0;
      score = Number((catScore + customDimensionBonus - penaltyDeduction).toFixed(2));
      scoreBreakdown.categoryTier = catScore;
      if (customDimensionBonus > 0) scoreBreakdown.customRules = customDimensionBonus;
      if (penaltyDeduction > 0) scoreBreakdown.penaltyDeduction = -penaltyDeduction;
      reasons.push(
        matchedCategory
          ? `Ordered category priority matched '${matchedCategory.label}' (rank #${matchedCategory.rankOrder}).`
          : 'General category applicant (no reserved priority category).'
      );
    } else if (cfg.strategy === 'ACADEMIC_YEAR_PRIORITY') {
      const yearOrder =
        cfg.academicYearPriorityOrder && cfg.academicYearPriorityOrder.length > 0
          ? cfg.academicYearPriorityOrder
          : [4, 3, 2, 1];
      const idx = yearOrder.indexOf(applicant.academicYear);
      const yearTierScore = idx >= 0 ? (yearOrder.length - idx) * 250 : applicant.academicYear * 100;
      score = Number(
        (yearTierScore + meritComponent + customDimensionBonus - penaltyDeduction).toFixed(2)
      );
      scoreBreakdown.academicYearPriority = yearTierScore;
      scoreBreakdown.merit = meritComponent;
      if (customDimensionBonus > 0) scoreBreakdown.customRules = customDimensionBonus;
      if (penaltyDeduction > 0) scoreBreakdown.penaltyDeduction = -penaltyDeduction;
      reasons.push(
        `Academic year priority: Year ${applicant.academicYear} (${applicant.academicYearCode || `YEAR_${applicant.academicYear}`}) tier=${yearTierScore}, merit=${meritComponent}.`
      );
    } else if (cfg.strategy === 'RULE_BASED' || cfg.strategy === 'CUSTOM_RULE_COMBINATION') {
      const rulePoints =
        (matchedCategory ? 100 : 0) +
        (applicant.academicYear >= 4 ? 40 : applicant.academicYear * 10) +
        (applicant.distanceKm >= 250 ? 25 : 0) +
        customDimensionBonus;
      score = Number((rulePoints - penaltyDeduction).toFixed(2));
      scoreBreakdown.ruleQualification = rulePoints;
      if (customDimensionBonus > 0) scoreBreakdown.customRules = customDimensionBonus;
      if (penaltyDeduction > 0) scoreBreakdown.penaltyDeduction = -penaltyDeduction;
      reasons.push(
        `Rule combination evaluation: year=${applicant.academicYear}, distance=${applicant.distanceKm}km${
          matchedCategory ? `, category=${matchedCategory.code}` : ''
        }${
          matchedCustomDimensionDescriptions.length > 0
            ? `, custom=[${matchedCustomDimensionDescriptions.join('; ')}]`
            : ''
        }.`
      );
    } else if (cfg.strategy === 'WEIGHTED_SCORING' || cfg.strategy === 'HYBRID') {
      const baseWeighted =
        yearComponent +
        seniorBonus +
        distanceComponent +
        meritComponent +
        categoryComponent +
        explicitPriorityBonus +
        customDimensionBonus;
      score = Number((baseWeighted - penaltyDeduction).toFixed(2));
      scoreBreakdown.academicYear = yearComponent;
      if (seniorBonus > 0) scoreBreakdown.seniorYearBonus = seniorBonus;
      scoreBreakdown.distance = distanceComponent;
      scoreBreakdown.merit = meritComponent;
      scoreBreakdown.priorityCategory = categoryComponent;
      if (explicitPriorityBonus > 0) scoreBreakdown.explicitPriority = explicitPriorityBonus;
      if (customDimensionBonus > 0) scoreBreakdown.customRules = customDimensionBonus;
      if (penaltyDeduction > 0) scoreBreakdown.penaltyDeduction = -penaltyDeduction;
      reasons.push(
        `Weighted score ${score} (year=${yearComponent}, merit=${meritComponent}, distance=${distanceComponent}, category=${categoryComponent}${
          seniorBonus > 0 ? `, seniorBonus=${seniorBonus}` : ''
        }${customDimensionBonus > 0 ? `, customRules=${customDimensionBonus}` : ''}${
          penaltyDeduction > 0 ? `, penalty=-${penaltyDeduction}` : ''
        }).`
      );
    } else if (cfg.strategy === 'LEXICOGRAPHIC') {
      score = Number(
        (
          (matchedCategory ? 1000 - matchedCategory.rankOrder * 100 : 0) +
          applicant.academicYear * 10 +
          applicant.meritScore / 10 +
          customDimensionBonus -
          penaltyDeduction
        ).toFixed(2)
      );
      scoreBreakdown.lexicographicComposite = score;
      reasons.push(
        `Lexicographic ordering chain: ${(cfg.lexicographicOrder || []).join(' -> ')}.`
      );
    }

    eligibleCandidates.push({
      applicant,
      matchedCategory,
      approvedException,
      score,
      scoreBreakdown,
      reasons,
      tieBreakUsed: null,
    });
  }

  // Deterministic comparator per strategy + tie-break chain
  const tieChain: TieBreakRule[] =
    cfg.tieBreakChain && cfg.tieBreakChain.length > 0
      ? [...cfg.tieBreakChain, 'DETERMINISTIC_ID']
      : ['EARLIEST_SUBMISSION', 'DETERMINISTIC_ID'];

  eligibleCandidates.sort((a, b) => {
    if (cfg.strategy === 'LEXICOGRAPHIC') {
      for (const dim of cfg.lexicographicOrder || ['PRIORITY_CATEGORY', 'MERIT_SCORE']) {
        let diff = 0;
        if (dim === 'APPROVED_EXCEPTION') {
          const exA = a.approvedException ? 0 : 1;
          const exB = b.approvedException ? 0 : 1;
          diff = exA - exB;
        } else if (dim === 'EXPLICIT_PRIORITY_NUMBER') {
          diff = compareByTieBreak(a.applicant, b.applicant, 'EXPLICIT_PRIORITY_NUMBER', identifierMode);
        } else if (dim === 'PRIORITY_CATEGORY') {
          const rankA = a.matchedCategory ? a.matchedCategory.rankOrder : 9999;
          const rankB = b.matchedCategory ? b.matchedCategory.rankOrder : 9999;
          diff = rankA - rankB;
        } else if (dim === 'ACADEMIC_YEAR') {
          diff = b.applicant.academicYear - a.applicant.academicYear;
        } else if (dim === 'MERIT_SCORE') {
          diff = b.applicant.meritScore - a.applicant.meritScore;
        } else if (dim === 'DISTANCE_KM') {
          diff = b.applicant.distanceKm - a.applicant.distanceKm;
        } else if (dim === 'SUBMISSION_TIME') {
          diff =
            new Date(a.applicant.submittedAt).getTime() -
            new Date(b.applicant.submittedAt).getTime();
        } else if (dim === 'STUDENT_IDENTIFIER') {
          diff = compareByTieBreak(a.applicant, b.applicant, 'IDENTIFIER_ASCENDING', identifierMode);
        }
        if (diff !== 0) return diff;
      }
    } else if (cfg.strategy === 'HYBRID') {
      // Hybrid: approved exception or reserved priority category tier first, then weighted score within tier
      const tierA = a.approvedException || a.matchedCategory ? 0 : 1;
      const tierB = b.approvedException || b.matchedCategory ? 0 : 1;
      if (tierA !== tierB) return tierA - tierB;
      if (b.score !== a.score) return b.score - a.score;
    } else {
      if (b.score !== a.score) return b.score - a.score;
    }

    for (const rule of tieChain) {
      const tb = compareByTieBreak(a.applicant, b.applicant, rule, identifierMode);
      if (tb !== 0) {
        a.tieBreakUsed = rule;
        b.tieBreakUsed = rule;
        return tb;
      }
    }
    return 0;
  });

  // Capacity-bounded seat bucket allocation (never exceeding cycle limit OR available physical seats when >0)
  const effectiveTotalCap =
    params.physicalAvailableSeatsCount > 0
      ? Math.min(cfg.capacitySplit.maxCycleAdmissions, params.physicalAvailableSeatsCount)
      : cfg.capacitySplit.maxCycleAdmissions;
  const reservedPoolCap = Math.min(
    effectiveTotalCap,
    Math.round((effectiveTotalCap * cfg.capacitySplit.reservedCapacityPercent) / 100)
  );
  const generalPoolCap = Math.max(0, effectiveTotalCap - reservedPoolCap);

  let usedReserved = 0;
  let usedGeneral = 0;
  const usedByCategory = new Map<string, number>();

  // Hostel-level capacity tracking when hostelRules are configured
  const hostelRules = cfg.hostelRules || [];
  const usedByHostel = new Map<string, number>();
  const usedByHostelYear = new Map<string, number>();

  function trySelectEligibleHostel(
    cand: ScoredCandidate,
    reasons: string[]
  ): {
    hostelId: string | null;
    hostelName: string | null;
    appliedExceptionId: string | null;
    blockedByHostelIneligibility: boolean;
  } {
    if (hostelRules.length === 0) {
      const prefId = cand.applicant.preferredHostelIds?.[0] || null;
      return {
        hostelId: prefId,
        hostelName: (prefId && params.hostelNameByBuildingId?.get(prefId)) || null,
        appliedExceptionId: cand.approvedException?.id || null,
        blockedByHostelIneligibility: false,
      };
    }

    const yearCode = cand.applicant.academicYearCode || `YEAR_${cand.applicant.academicYear}`;

    // 1. Check approved exception override first
    if (cand.approvedException && cfg.capacitySplit.allowAuthorizedExceptions !== false) {
      const targetId = cand.approvedException.targetHostelBuildingId;
      const rule = hostelRules.find((r) => r.hostelBuildingId === targetId);
      if (!rule || rule.allowApprovedExceptionCrossAssignment !== false) {
        const currentUsed = usedByHostel.get(targetId) || 0;
        const maxCap = rule?.maxTotalCapacity ?? Number.MAX_SAFE_INTEGER;
        if (currentUsed < maxCap) {
          usedByHostel.set(targetId, currentUsed + 1);
          const hostelName =
            rule?.hostelName ||
            params.hostelNameByBuildingId?.get(targetId) ||
            cand.approvedException.targetHostelName ||
            targetId;
          reasons.push(
            `Assigned to '${hostelName}' via approved exception ${cand.approvedException.id} (${cand.approvedException.exceptionType}: ${cand.approvedException.reason}).`
          );
          return {
            hostelId: targetId,
            hostelName,
            appliedExceptionId: cand.approvedException.id,
            blockedByHostelIneligibility: false,
          };
        } else {
          reasons.push(
            `Approved exception target hostel '${targetId}' has reached capacity (${currentUsed}/${maxCap}).`
          );
        }
      }
    }

    // 2. Build ordered candidate hostel list: student preferences -> alternatives -> all policy hostels
    const orderedHostelIds: string[] = [];
    for (const hId of cand.applicant.preferredHostelIds || []) {
      if (hId && !orderedHostelIds.includes(hId)) orderedHostelIds.push(hId);
    }
    for (const hId of cand.applicant.alternativeHostelIds || []) {
      if (hId && !orderedHostelIds.includes(hId)) orderedHostelIds.push(hId);
    }
    for (const hr of hostelRules) {
      if (!orderedHostelIds.includes(hr.hostelBuildingId)) {
        orderedHostelIds.push(hr.hostelBuildingId);
      }
    }

    for (const candidateHostelId of orderedHostelIds) {
      const rule = hostelRules.find((r) => r.hostelBuildingId === candidateHostelId);
      if (!rule) continue;
      const hostelLabel =
        rule.hostelName ||
        params.hostelNameByBuildingId?.get(candidateHostelId) ||
        candidateHostelId;
      const isPreferred = (cand.applicant.preferredHostelIds || []).includes(candidateHostelId);

      // Check academic year eligibility
      const yearEligibleByNumber =
        !rule.eligibleAcademicYears ||
        rule.eligibleAcademicYears.length === 0 ||
        rule.eligibleAcademicYears.includes(cand.applicant.academicYear);
      const yearEligibleByCode =
        !rule.eligibleAcademicYearCodes ||
        rule.eligibleAcademicYearCodes.length === 0 ||
        rule.eligibleAcademicYearCodes.includes(yearCode);

      if (!yearEligibleByNumber && !yearEligibleByCode) {
        if (isPreferred) {
          reasons.push(
            `Preferred hostel '${hostelLabel}' does not accept ${yearCode} (Year ${cand.applicant.academicYear}) without an approved cross-hostel exception.`
          );
        }
        continue;
      }

      // Check gender eligibility
      if (
        rule.eligibleGenders &&
        rule.eligibleGenders.length > 0 &&
        !rule.eligibleGenders.includes(cand.applicant.gender)
      ) {
        if (isPreferred) {
          reasons.push(
            `Preferred hostel '${hostelLabel}' does not match applicant gender '${cand.applicant.gender}'.`
          );
        }
        continue;
      }

      // Check hostel total capacity
      const currentUsed = usedByHostel.get(candidateHostelId) || 0;
      const maxCap = rule.maxTotalCapacity ?? Number.MAX_SAFE_INTEGER;
      if (currentUsed >= maxCap) {
        if (isPreferred) {
          reasons.push(
            `Preferred hostel '${hostelLabel}' reached configured capacity (${currentUsed}/${maxCap}).`
          );
        }
        continue;
      }

      // Check year-wise capacity cap inside hostel
      const yearKey = `${candidateHostelId}::${yearCode}`;
      const yearCap =
        rule.yearWiseCapacityCaps?.[yearCode] ??
        rule.yearWiseCapacityCaps?.[String(cand.applicant.academicYear)];
      const currentYearUsed = usedByHostelYear.get(yearKey) || 0;
      if (typeof yearCap === 'number' && currentYearUsed >= yearCap) {
        if (isPreferred) {
          reasons.push(
            `Preferred hostel '${hostelLabel}' reached year-wise capacity cap for ${yearCode} (${currentYearUsed}/${yearCap}).`
          );
        }
        continue;
      }

      usedByHostel.set(candidateHostelId, currentUsed + 1);
      usedByHostelYear.set(yearKey, currentYearUsed + 1);
      reasons.push(
        isPreferred
          ? `Assigned preferred hostel '${hostelLabel}' (eligible for ${yearCode}; hostel occupancy ${currentUsed + 1}${maxCap < Number.MAX_SAFE_INTEGER ? `/${maxCap}` : ''}).`
          : `Assigned eligible hostel '${hostelLabel}' for ${yearCode} (hostel occupancy ${currentUsed + 1}${maxCap < Number.MAX_SAFE_INTEGER ? `/${maxCap}` : ''}).`
      );
      return {
        hostelId: candidateHostelId,
        hostelName: hostelLabel,
        appliedExceptionId: null,
        blockedByHostelIneligibility: false,
      };
    }

    reasons.push(
      `No eligible hostel with remaining capacity found for ${yearCode} (Year ${cand.applicant.academicYear}).`
    );
    return {
      hostelId: null,
      hostelName: null,
      appliedExceptionId: null,
      blockedByHostelIneligibility: true,
    };
  }

  const rankedDecisions: AllocationDecisionRecord[] = eligibleCandidates.map((cand, index) => {
    const rank = index + 1;
    let outcome: AllocationDecisionRecord['outcome'] = 'WAITLISTED';
    let assignedBucket: string | null = 'WAITING_ROOM';
    const reasons = [...cand.reasons];

    if (cand.tieBreakUsed) {
      reasons.push(`Tie resolved via configured rule: ${cand.tieBreakUsed}.`);
    }

    let canAttemptHostel = false;
    let candidateOutcome: AllocationDecisionRecord['outcome'] = 'WAITLISTED';
    let candidateBucket: string | null = 'WAITING_ROOM';

    // Try reserved priority bucket first if applicant matched a category or approved exception with remaining quota
    if ((cand.matchedCategory || cand.approvedException) && usedReserved < reservedPoolCap) {
      const catCode = cand.matchedCategory?.code || 'APPROVED_EXCEPTION';
      const catUsed = usedByCategory.get(catCode) || 0;
      const catCap =
        cand.matchedCategory && cand.matchedCategory.quotaSeats > 0
          ? cand.matchedCategory.quotaSeats
          : reservedPoolCap;
      if (catUsed < catCap) {
        canAttemptHostel = true;
        candidateOutcome = 'ADMITTED_RESERVED';
        candidateBucket = `RESERVED:${catCode}`;
      }
    }

    // Otherwise try general pool
    if (!canAttemptHostel && usedGeneral < generalPoolCap) {
      canAttemptHostel = true;
      candidateOutcome = 'ADMITTED_GENERAL';
      candidateBucket = 'GENERAL';
    }

    let assignedHostelId: string | null = null;
    let assignedHostelName: string | null = null;
    let appliedExceptionId: string | null = null;

    if (canAttemptHostel) {
      const hostelMatch = trySelectEligibleHostel(cand, reasons);
      if (!hostelMatch.blockedByHostelIneligibility) {
        assignedHostelId = hostelMatch.hostelId;
        assignedHostelName = hostelMatch.hostelName;
        appliedExceptionId = hostelMatch.appliedExceptionId;
        outcome = candidateOutcome;
        assignedBucket = candidateBucket;

        if (outcome === 'ADMITTED_RESERVED') {
          const catCode = cand.matchedCategory?.code || 'APPROVED_EXCEPTION';
          const catUsed = (usedByCategory.get(catCode) || 0) + 1;
          usedReserved += 1;
          usedByCategory.set(catCode, catUsed);
          reasons.push(
            `Admitted into reserved pool '${catCode}' (reserved pool ${usedReserved}/${reservedPoolCap}).`
          );
        } else {
          usedGeneral += 1;
          reasons.push(`Admitted into general pool (${usedGeneral}/${generalPoolCap}).`);
        }
      } else {
        outcome = 'WAITLISTED';
        assignedBucket = 'WAITING_ROOM';
        reasons.push(
          `Waitlisted at rank #${rank} because no eligible hostel had remaining capacity for ${cand.applicant.academicYearCode || `YEAR_${cand.applicant.academicYear}`}.`
        );
      }
    } else {
      reasons.push(
        `Placed in waiting room (rank #${rank}; total admission capacity ${effectiveTotalCap} reached).`
      );
    }

    return {
      id: makePolicyId('dec'),
      tenantId: params.tenantId,
      runId,
      policyId: params.policy.id,
      policyVersion: params.policy.version,
      strategy: cfg.strategy,
      studentId: cand.applicant.studentId,
      studentName: cand.applicant.studentName,
      studentIdentifier: cand.applicant.studentIdentifier,
      academicYear: cand.applicant.academicYear,
      academicYearCode: cand.applicant.academicYearCode,
      eligible: true,
      ineligibilityReasons: [],
      rank,
      score: cand.score,
      scoreBreakdown: cand.scoreBreakdown,
      assignedBucket,
      preferredHostelId: cand.applicant.preferredHostelIds?.[0] || null,
      assignedHostelId,
      assignedHostelName,
      appliedExceptionId,
      priorityCategoryMatched: cand.matchedCategory?.code || null,
      tieBreakUsed: cand.tieBreakUsed,
      explanationReasons: reasons,
      outcome,
      decidedAt: nowIso,
    };
  });

  return [...rankedDecisions, ...alreadyAllocatedDecisions, ...ineligibleDecisions];
}

// ============================================================================
// 4. ISOLATED PRE-PUBLISH POLICY SIMULATION (ZERO PRODUCTION MUTATION)
// ============================================================================

export function simulatePolicyVersion(
  state: PlatformStateSnapshot,
  tenantId: string,
  policyId: string,
  explicitApplicants?: AllocationApplicantProfile[]
): PolicySimulationReport {
  // Deep-clone tenant inputs into an isolated sandbox — live state is NEVER written!
  const isolatedSnapshot = structuredClone({
    students: state.students.filter((s) => s.tenantId === tenantId),
    seats: state.seats.filter((s) => s.tenantId === tenantId),
    buildings: state.buildings.filter((b) => b.tenantId === tenantId),
    penaltyCases: (state.penaltyCases || []).filter((p) => p.tenantId === tenantId),
    policyVersions: (state.policyVersions || []).filter((p) => p.tenantId === tenantId),
    allocationExceptions: (state.allocationExceptions || []).filter((e) => e.tenantId === tenantId),
  });

  const candidate = isolatedSnapshot.policyVersions.find((p) => p.id === policyId);
  if (!candidate) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Policy version not found for simulation.', 404);
  }

  const validation = evaluatePolicyValidationAndConflicts(state, candidate);
  const warnings = validation.conflicts.map((c) => `[${c.severity}] ${c.message}`);

  if (candidate.domain !== 'ALLOCATION_PRIORITY') {
    return {
      policyId: candidate.id,
      policyVersion: candidate.version,
      policyTitle: candidate.title,
      domain: candidate.domain,
      simulatedAt: new Date().toISOString(),
      productionMutated: false,
      summary: {
        totalApplicants: isolatedSnapshot.students.length,
        eligibleCount: isolatedSnapshot.students.length,
        ineligibleCount: 0,
        admittedReservedCount: 0,
        admittedGeneralCount: 0,
        waitlistedCount: 0,
        alreadyAllocatedCount: isolatedSnapshot.seats.filter((s) => s.status === 'OCCUPIED').length,
        capacityLimit: isolatedSnapshot.seats.length,
      },
      decisions: [],
      comparisonToActive: {
        activePolicyId:
          isolatedSnapshot.policyVersions.find(
            (p) => p.domain === candidate.domain && p.lifecycleState === 'ACTIVE'
          )?.id || null,
        activePolicyVersion:
          isolatedSnapshot.policyVersions.find(
            (p) => p.domain === candidate.domain && p.lifecycleState === 'ACTIVE'
          )?.version || null,
        newlyAdmittedStudentIds: [],
        newlyWaitlistedStudentIds: [],
        rankShiftCount: 0,
      },
      warnings: [
        ...warnings,
        `Simulated ${candidate.domain} validation & impact against ${isolatedSnapshot.students.length} students and ${isolatedSnapshot.seats.length} beds with zero production mutation.`,
      ],
    };
  }

  const fakeStateForBuilder = {
    ...state,
    students: isolatedSnapshot.students,
    seats: isolatedSnapshot.seats,
    allocationExceptions: isolatedSnapshot.allocationExceptions,
  };
  const applicants = buildApplicantsFromTenantState(
    fakeStateForBuilder,
    tenantId,
    explicitApplicants
  );
  const availableSeatsCount = isolatedSnapshot.seats.filter((s) => s.status === 'AVAILABLE').length;
  const hostelNameByBuildingId = new Map(isolatedSnapshot.buildings.map((b) => [b.id, b.name]));

  const candidateDecisions = evaluateAllocationPolicyOnSnapshot({
    tenantId,
    policy: candidate,
    applicants,
    penaltyCases: isolatedSnapshot.penaltyCases,
    physicalAvailableSeatsCount: availableSeatsCount,
    allocationExceptions: isolatedSnapshot.allocationExceptions,
    hostelNameByBuildingId,
  });

  const activePolicy =
    isolatedSnapshot.policyVersions
      .filter((p) => p.domain === 'ALLOCATION_PRIORITY' && p.lifecycleState === 'ACTIVE')
      .sort((a, b) => b.version - a.version)[0] || null;

  let newlyAdmittedStudentIds: string[] = [];
  let newlyWaitlistedStudentIds: string[] = [];
  let rankShiftCount = 0;

  if (activePolicy && activePolicy.id !== candidate.id) {
    const baselineDecisions = evaluateAllocationPolicyOnSnapshot({
      tenantId,
      policy: activePolicy,
      applicants,
      penaltyCases: isolatedSnapshot.penaltyCases,
      physicalAvailableSeatsCount: availableSeatsCount,
      allocationExceptions: isolatedSnapshot.allocationExceptions,
      hostelNameByBuildingId,
    });
    const baseMap = new Map(baselineDecisions.map((d) => [d.studentId, d]));
    for (const dec of candidateDecisions) {
      const prev = baseMap.get(dec.studentId);
      const isNowAdmitted =
        dec.outcome === 'ADMITTED_RESERVED' || dec.outcome === 'ADMITTED_GENERAL';
      const wasAdmitted =
        prev?.outcome === 'ADMITTED_RESERVED' || prev?.outcome === 'ADMITTED_GENERAL';
      if (isNowAdmitted && !wasAdmitted) newlyAdmittedStudentIds.push(dec.studentId);
      if (!isNowAdmitted && wasAdmitted) newlyWaitlistedStudentIds.push(dec.studentId);
      if (prev && prev.rank !== dec.rank) rankShiftCount += 1;
    }
  }

  const cfg = candidate.config as AllocationPolicyConfig;
  const effectiveCap =
    availableSeatsCount > 0
      ? Math.min(cfg.capacitySplit.maxCycleAdmissions, availableSeatsCount)
      : cfg.capacitySplit.maxCycleAdmissions;

  const hostelBreakdown: Record<
    string,
    { hostelName: string; assignedCount: number; capacityLimit: number }
  > = {};
  for (const hRule of cfg.hostelRules || []) {
    hostelBreakdown[hRule.hostelBuildingId] = {
      hostelName:
        hRule.hostelName ||
        hostelNameByBuildingId.get(hRule.hostelBuildingId) ||
        hRule.hostelBuildingId,
      assignedCount: 0,
      capacityLimit: hRule.maxTotalCapacity ?? effectiveCap,
    };
  }
  for (const dec of candidateDecisions) {
    if (
      dec.assignedHostelId &&
      (dec.outcome === 'ADMITTED_RESERVED' || dec.outcome === 'ADMITTED_GENERAL')
    ) {
      if (!hostelBreakdown[dec.assignedHostelId]) {
        hostelBreakdown[dec.assignedHostelId] = {
          hostelName:
            dec.assignedHostelName ||
            hostelNameByBuildingId.get(dec.assignedHostelId) ||
            dec.assignedHostelId,
          assignedCount: 0,
          capacityLimit: effectiveCap,
        };
      }
      hostelBreakdown[dec.assignedHostelId].assignedCount += 1;
    }
  }

  return {
    policyId: candidate.id,
    policyVersion: candidate.version,
    policyTitle: candidate.title,
    domain: candidate.domain,
    strategy: cfg.strategy,
    simulatedAt: new Date().toISOString(),
    productionMutated: false,
    summary: {
      totalApplicants: applicants.length,
      eligibleCount: candidateDecisions.filter((d) => d.eligible).length,
      ineligibleCount: candidateDecisions.filter((d) => d.outcome === 'INELIGIBLE').length,
      admittedReservedCount: candidateDecisions.filter((d) => d.outcome === 'ADMITTED_RESERVED').length,
      admittedGeneralCount: candidateDecisions.filter((d) => d.outcome === 'ADMITTED_GENERAL').length,
      waitlistedCount: candidateDecisions.filter((d) => d.outcome === 'WAITLISTED').length,
      alreadyAllocatedCount: candidateDecisions.filter((d) => d.outcome === 'ALREADY_ALLOCATED').length,
      capacityLimit: effectiveCap,
      hostelBreakdown,
    },
    decisions: candidateDecisions,
    comparisonToActive: {
      activePolicyId: activePolicy?.id || null,
      activePolicyVersion: activePolicy?.version || null,
      newlyAdmittedStudentIds,
      newlyWaitlistedStudentIds,
      rankShiftCount,
    },
    warnings,
  };
}

export function executeActiveAllocationPolicy(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  explicitApplicants?: AllocationApplicantProfile[]
): { runId: string; policy: PolicyVersionRecord; decisions: AllocationDecisionRecord[] } {
  assertInstitutionalPolicyAuthority(actor, tenantId);
  const activePolicy = getActivePolicyForDomain(state, tenantId, 'ALLOCATION_PRIORITY');
  if (!activePolicy) {
    throw new DomainRuleError(
      'NO_ACTIVE_ALLOCATION_POLICY',
      'No ACTIVE Allocation & Priority policy version is configured for this institution.',
      404
    );
  }

  const applicants = buildApplicantsFromTenantState(state, tenantId, explicitApplicants);
  const availableSeatsCount = state.seats.filter(
    (s) => s.tenantId === tenantId && s.status === 'AVAILABLE'
  ).length;
  const runId = makePolicyId('alloc_run');
  const hostelNameByBuildingId = new Map(
    state.buildings.filter((b) => b.tenantId === tenantId).map((b) => [b.id, b.name])
  );

  const decisions = evaluateAllocationPolicyOnSnapshot({
    tenantId,
    policy: activePolicy,
    applicants,
    penaltyCases: (state.penaltyCases || []).filter((pc) => pc.tenantId === tenantId),
    physicalAvailableSeatsCount: availableSeatsCount,
    allocationExceptions: (state.allocationExceptions || []).filter((e) => e.tenantId === tenantId),
    hostelNameByBuildingId,
    runId,
  });

  if (!state.allocationDecisions) state.allocationDecisions = [];
  state.allocationDecisions = [...decisions, ...state.allocationDecisions];

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'ALLOCATION_POLICY_EXECUTED',
    targetResource: activePolicy.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Executed policy '${activePolicy.title}' v${activePolicy.version} (${(activePolicy.config as AllocationPolicyConfig).strategy}) across ${applicants.length} applicants.`,
    afterState: {
      runId,
      policyId: activePolicy.id,
      policyVersion: activePolicy.version,
      admitted: decisions.filter(
        (d) => d.outcome === 'ADMITTED_RESERVED' || d.outcome === 'ADMITTED_GENERAL'
      ).length,
      waitlisted: decisions.filter((d) => d.outcome === 'WAITLISTED').length,
      ineligible: decisions.filter((d) => d.outcome === 'INELIGIBLE').length,
    },
  });

  return { runId, policy: activePolicy, decisions };
}

// ============================================================================
// 4B. CROSS-HOSTEL & SPECIAL CASE ALLOCATION EXCEPTIONS + ALLOCATION ROUNDS
// ============================================================================

export function createAllocationException(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    id?: string;
    tenantId: string;
    studentId: string;
    targetHostelBuildingId: string;
    exceptionType: AllocationExceptionRecord['exceptionType'];
    reason: string;
    supportingEvidenceRefs?: string[];
    effectiveFrom?: string;
    effectiveUntil?: string | null;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): AllocationExceptionRecord {
  if (!actor.active || actor.tenantId !== params.tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant exception request denied.', 403);
  }
  const allowedRequestRoles = new Set([
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'WARDEN',
    'HOSTEL_OFFICE',
    'ALLOCATION_OFFICER',
  ]);
  const actorRoles = [actor.canonicalRole, ...(actor.additionalRoles || [])];
  if (!actorRoles.some((r) => allowedRequestRoles.has(r))) {
    throw new DomainRuleError(
      'EXCEPTION_REQUEST_DENIED',
      'Only authorized institutional staff may file an allocation exception request.',
      403
    );
  }

  const student = state.students.find(
    (s) => s.id === params.studentId && s.tenantId === params.tenantId
  );
  if (!student) {
    throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found in this institution.', 404);
  }
  const targetBuilding = state.buildings.find(
    (b) => b.id === params.targetHostelBuildingId && b.tenantId === params.tenantId
  );
  if (!targetBuilding) {
    throw new DomainRuleError('HOSTEL_NOT_FOUND', 'Target hostel building not found in this institution.', 404);
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new DomainRuleError('INVALID_EXCEPTION_REASON', 'A documented reason is required for an allocation exception.', 400);
  }

  if (!state.allocationExceptions) state.allocationExceptions = [];
  const activePolicy = getActivePolicyForDomain(state, params.tenantId, 'ALLOCATION_PRIORITY');
  const nowIso = new Date().toISOString();
  const auditRefId = makePolicyId('aud_ex');

  const record: AllocationExceptionRecord = {
    id: params.id || makePolicyId('aex'),
    tenantId: params.tenantId,
    studentId: student.id,
    studentName: student.fullName,
    studentIdentifier: student.registrationNumber,
    academicYearCode: student.academicYearCode || `YEAR_${student.academicYear}`,
    preferredOrDefaultHostelId:
      student.preferredHostelIds?.[0] || student.preferredBuildingId || null,
    targetHostelBuildingId: targetBuilding.id,
    targetHostelName: targetBuilding.name,
    exceptionType: params.exceptionType,
    reason: params.reason.trim(),
    supportingEvidenceRefs: (params.supportingEvidenceRefs || []).map((r) => r.trim()).filter(Boolean),
    requestingStaffUserId: actor.id,
    requestingStaffName: actor.fullName || actor.name,
    approvingAuthorityUserId: null,
    approvingAuthorityName: null,
    status: 'PENDING_APPROVAL',
    effectiveFrom: params.effectiveFrom || nowIso,
    effectiveUntil: params.effectiveUntil ?? null,
    auditReferenceId: auditRefId,
    policyVersionId: activePolicy?.id || 'draft_policy',
    policyVersionNumber: activePolicy?.version || 1,
    resultingAllocationImpact: `Pending approval for cross-hostel / special accommodation in ${targetBuilding.name}.`,
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.allocationExceptions.unshift(record);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'ALLOCATION_EXCEPTION_REQUESTED',
    targetResource: record.id,
    organizationalScope: `BUILDING:${targetBuilding.id}`,
    outcome: 'SUCCESS',
    reason: `Requested ${record.exceptionType} exception for ${student.fullName} (${student.registrationNumber}) -> ${targetBuilding.name}: ${record.reason}`,
    afterState: {
      exceptionId: record.id,
      studentId: student.id,
      targetHostelBuildingId: targetBuilding.id,
      status: record.status,
    },
  });

  return record;
}

export function approveOrRejectAllocationException(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  exceptionId: string,
  decision: { approve: boolean; notes?: string }
): AllocationExceptionRecord {
  assertInstitutionalPolicyAuthority(actor, tenantId, true);
  if (!state.allocationExceptions) state.allocationExceptions = [];
  const record = state.allocationExceptions.find(
    (ex) => ex.id === exceptionId && ex.tenantId === tenantId
  );
  if (!record) {
    throw new DomainRuleError('EXCEPTION_NOT_FOUND', 'Allocation exception record not found.', 404);
  }
  if (record.status !== 'PENDING_APPROVAL') {
    throw new DomainRuleError(
      'INVALID_EXCEPTION_STATE',
      `Exception is in state '${record.status}' and cannot be decided again.`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  record.status = decision.approve ? 'APPROVED' : 'REJECTED';
  record.approvingAuthorityUserId = actor.id;
  record.approvingAuthorityName = actor.fullName || actor.name;
  record.resultingAllocationImpact = decision.approve
    ? `Approved for ${record.targetHostelName} override (${decision.notes || 'Authorized by executive review'}).`
    : `Rejected (${decision.notes || 'Standard year/hostel eligibility enforced'}).`;
  record.version += 1;
  record.updatedAt = nowIso;

  const student = state.students.find((s) => s.id === record.studentId && s.tenantId === tenantId);
  if (student && decision.approve) {
    student.approvedExceptionId = record.id;
  }

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: decision.approve ? 'ALLOCATION_EXCEPTION_APPROVED' : 'ALLOCATION_EXCEPTION_REJECTED',
    targetResource: record.id,
    organizationalScope: `BUILDING:${record.targetHostelBuildingId}`,
    outcome: decision.approve ? 'SUCCESS' : 'DENIED',
    reason: record.resultingAllocationImpact,
    afterState: {
      exceptionId: record.id,
      studentId: record.studentId,
      targetHostelBuildingId: record.targetHostelBuildingId,
      status: record.status,
      approvedByUserId: actor.id,
    },
  });

  return record;
}

export function simulateOrCreateAllocationRound(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    id?: string;
    tenantId: string;
    academicSessionCode: string;
    roundNumber: number;
    name: string;
    policyId: string;
    notes?: string;
    isSyntheticDemo?: boolean;
    seedRunId?: string | null;
  }
): { round: AllocationRoundRecord; decisions: AllocationDecisionRecord[] } {
  assertInstitutionalPolicyAuthority(actor, params.tenantId, false);
  const policy = (state.policyVersions || []).find(
    (p) => p.id === params.policyId && p.tenantId === params.tenantId
  );
  if (!policy || policy.domain !== 'ALLOCATION_PRIORITY') {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Allocation priority policy version not found.', 404);
  }

  const simReport = simulatePolicyVersion(state, params.tenantId, policy.id);
  const nowIso = new Date().toISOString();
  if (!state.allocationRounds) state.allocationRounds = [];

  const roundId = params.id || makePolicyId('rnd');
  const decisionsWithRoundRunId = simReport.decisions.map((d) => ({
    ...d,
    runId: roundId,
  }));

  const round: AllocationRoundRecord = {
    id: roundId,
    tenantId: params.tenantId,
    academicSessionCode: params.academicSessionCode,
    roundNumber: params.roundNumber,
    name: params.name.trim(),
    policyId: policy.id,
    policyVersion: policy.version,
    status: 'SIMULATED',
    summary: {
      totalApplicants: simReport.summary.totalApplicants,
      eligibleCount: simReport.summary.eligibleCount,
      allocatedCount:
        simReport.summary.admittedReservedCount + simReport.summary.admittedGeneralCount,
      waitlistedCount: simReport.summary.waitlistedCount,
      ineligibleCount: simReport.summary.ineligibleCount,
      exceptionsAppliedCount: decisionsWithRoundRunId.filter((d) => Boolean(d.appliedExceptionId))
        .length,
    },
    decisionIds: decisionsWithRoundRunId.map((d) => d.id),
    simulatedByUserId: actor.id,
    simulatedAt: nowIso,
    executedByUserId: null,
    executedAt: null,
    rollbackOfRoundId: null,
    notes: (params.notes || '').trim(),
    isSyntheticDemo: params.isSyntheticDemo,
    seedRunId: params.seedRunId ?? null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const existingIdx = state.allocationRounds.findIndex(
    (r) => r.id === round.id && r.tenantId === params.tenantId
  );
  if (existingIdx >= 0) {
    state.allocationRounds[existingIdx] = round;
  } else {
    state.allocationRounds.unshift(round);
  }

  if (!state.allocationDecisions) state.allocationDecisions = [];
  state.allocationDecisions = [
    ...decisionsWithRoundRunId,
    ...state.allocationDecisions.filter((d) => d.runId !== roundId),
  ];

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'ALLOCATION_ROUND_SIMULATED',
    targetResource: round.id,
    organizationalScope: `TENANT:${params.tenantId}`,
    outcome: 'SUCCESS',
    reason: `Simulated allocation round '${round.name}' (#${round.roundNumber}) under policy '${policy.title}' v${policy.version}.`,
    afterState: {
      roundId: round.id,
      status: round.status,
      summary: round.summary,
    },
  });

  return { round, decisions: decisionsWithRoundRunId };
}

export function executeAllocationRound(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  roundId: string
): { round: AllocationRoundRecord; assignedSeatsCount: number; decisions: AllocationDecisionRecord[] } {
  assertInstitutionalPolicyAuthority(actor, tenantId, false);
  const round = (state.allocationRounds || []).find(
    (r) => r.id === roundId && r.tenantId === tenantId
  );
  if (!round) {
    throw new DomainRuleError('ROUND_NOT_FOUND', 'Allocation round not found.', 404);
  }
  if (round.status === 'EXECUTED') {
    throw new DomainRuleError('ROUND_ALREADY_EXECUTED', 'Allocation round has already been executed.', 409);
  }
  const policy = (state.policyVersions || []).find(
    (p) => p.id === round.policyId && p.tenantId === tenantId
  );
  if (!policy) {
    throw new DomainRuleError('POLICY_NOT_FOUND', 'Associated allocation policy not found.', 404);
  }

  const applicants = buildApplicantsFromTenantState(state, tenantId);
  const availableSeatsCount = state.seats.filter(
    (s) => s.tenantId === tenantId && s.status === 'AVAILABLE'
  ).length;
  const hostelNameByBuildingId = new Map(
    state.buildings.filter((b) => b.tenantId === tenantId).map((b) => [b.id, b.name])
  );

  const decisions = evaluateAllocationPolicyOnSnapshot({
    tenantId,
    policy,
    applicants,
    penaltyCases: (state.penaltyCases || []).filter((pc) => pc.tenantId === tenantId),
    physicalAvailableSeatsCount: availableSeatsCount,
    allocationExceptions: (state.allocationExceptions || []).filter((e) => e.tenantId === tenantId),
    hostelNameByBuildingId,
    runId: round.id,
  });

  const nowIso = new Date().toISOString();
  let assignedSeatsCount = 0;

  for (const dec of decisions) {
    if (dec.outcome !== 'ADMITTED_RESERVED' && dec.outcome !== 'ADMITTED_GENERAL') {
      continue;
    }
    const student = state.students.find((s) => s.id === dec.studentId && s.tenantId === tenantId);
    if (!student) continue;

    // Exclusive occupancy guard: check if student already has an occupied seat
    const existingStudentSeat = state.seats.find(
      (s) => s.tenantId === tenantId && s.status === 'OCCUPIED' && s.occupiedByStudentId === student.id
    );
    if (existingStudentSeat) {
      dec.outcome = 'ALREADY_ALLOCATED';
      dec.assignedSeatId = existingStudentSeat.id;
      dec.explanationReasons.push(
        `Student already holds seat ${existingStudentSeat.id}; duplicate seat assignment prevented.`
      );
      continue;
    }

    // Find an available seat in the assigned hostel (or any active hostel if no specific hostel rule)
    const candidateSeat = state.seats.find(
      (s) =>
        s.tenantId === tenantId &&
        s.status === 'AVAILABLE' &&
        !s.occupiedByStudentId &&
        (!dec.assignedHostelId || s.buildingId === dec.assignedHostelId) &&
        (!student.accessibilityRequired || s.isAccessible)
    ) || state.seats.find(
      (s) =>
        s.tenantId === tenantId &&
        s.status === 'AVAILABLE' &&
        !s.occupiedByStudentId &&
        (!dec.assignedHostelId || s.buildingId === dec.assignedHostelId)
    );

    if (!candidateSeat) {
      dec.outcome = 'WAITLISTED';
      dec.assignedBucket = 'WAITING_ROOM';
      dec.explanationReasons.push(
        `No vacant physical bed available in target hostel '${dec.assignedHostelName || dec.assignedHostelId || 'any'}' at execution time; placed on waitlist.`
      );
      continue;
    }

    // Atomically claim the seat
    const allocId = `alloc_${round.id}_${student.id}`;
    candidateSeat.status = 'OCCUPIED';
    candidateSeat.occupiedByStudentId = student.id;
    candidateSeat.allocationId = allocId;
    candidateSeat.version = (candidateSeat.version || 1) + 1;

    student.workflowStage = 'SEAT_ALLOCATED';
    student.allocatedSeatId = candidateSeat.id;
    student.allocationConfirmedAt = nowIso;

    dec.assignedHostelId = candidateSeat.buildingId;
    dec.assignedHostelName =
      hostelNameByBuildingId.get(candidateSeat.buildingId) || dec.assignedHostelName || null;
    dec.assignedRoomId = candidateSeat.roomId;
    dec.assignedSeatId = candidateSeat.id;
    dec.explanationReasons.push(
      `Committed physical bed ${candidateSeat.seatLabel} in room ${candidateSeat.roomId} (${dec.assignedHostelName || candidateSeat.buildingId}) under round '${round.name}' (policy v${policy.version}).`
    );

    if (!state.occupancyEdges) state.occupancyEdges = [];
    state.occupancyEdges.push({
      id: `occ_${round.id}_${candidateSeat.id}`,
      tenantId,
      studentId: student.id,
      seatId: candidateSeat.id,
      roomId: candidateSeat.roomId,
      floorId: candidateSeat.floorId,
      buildingId: candidateSeat.buildingId,
      cycleId: round.id,
      allocationPool: dec.outcome === 'ADMITTED_RESERVED' ? 'PRIORITY' : 'STANDARD',
      occupancyStatus: 'ACTIVE_OCCUPANT',
      status: 'ACTIVE',
      assignedAt: nowIso,
      allocatedAt: nowIso,
      releasedAt: null,
      vacatedAt: null,
    });

    assignedSeatsCount += 1;
  }

  round.status = 'EXECUTED';
  round.executedByUserId = actor.id;
  round.executedAt = nowIso;
  round.updatedAt = nowIso;
  round.version += 1;
  round.decisionIds = decisions.map((d) => d.id);
  round.summary = {
    totalApplicants: decisions.length,
    eligibleCount: decisions.filter((d) => d.eligible).length,
    allocatedCount: assignedSeatsCount,
    waitlistedCount: decisions.filter((d) => d.outcome === 'WAITLISTED').length,
    ineligibleCount: decisions.filter((d) => d.outcome === 'INELIGIBLE').length,
    exceptionsAppliedCount: decisions.filter((d) => Boolean(d.appliedExceptionId)).length,
  };

  if (!state.allocationDecisions) state.allocationDecisions = [];
  state.allocationDecisions = [
    ...decisions,
    ...state.allocationDecisions.filter((d) => d.runId !== round.id),
  ];

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'ALLOCATION_ROUND_EXECUTED',
    targetResource: round.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'SUCCESS',
    reason: `Executed allocation round '${round.name}' (#${round.roundNumber}): committed ${assignedSeatsCount} exclusive bed assignments under policy v${policy.version}.`,
    afterState: {
      roundId: round.id,
      policyId: policy.id,
      policyVersion: policy.version,
      assignedSeatsCount,
      summary: round.summary,
    },
  });

  return { round, assignedSeatsCount, decisions };
}

export function rollbackAllocationRoundByCorrection(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  roundId: string,
  reason: string
): { originalRound: AllocationRoundRecord; correctiveRound: AllocationRoundRecord; releasedSeatsCount: number } {
  assertInstitutionalPolicyAuthority(actor, tenantId, true);
  const originalRound = (state.allocationRounds || []).find(
    (r) => r.id === roundId && r.tenantId === tenantId
  );
  if (!originalRound) {
    throw new DomainRuleError('ROUND_NOT_FOUND', 'Allocation round not found.', 404);
  }
  if (originalRound.status !== 'EXECUTED' && originalRound.status !== 'RECONCILED') {
    throw new DomainRuleError(
      'INVALID_ROUND_STATE_FOR_ROLLBACK',
      `Only EXECUTED or RECONCILED rounds can be rolled back via corrective record (current: ${originalRound.status}).`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  const roundDecisions = (state.allocationDecisions || []).filter(
    (d) => d.tenantId === tenantId && d.runId === originalRound.id && d.assignedSeatId
  );

  let releasedSeatsCount = 0;
  for (const dec of roundDecisions) {
    const seat = state.seats.find(
      (s) =>
        s.id === dec.assignedSeatId &&
        s.tenantId === tenantId &&
        s.occupiedByStudentId === dec.studentId
    );
    if (seat) {
      seat.status = 'AVAILABLE';
      seat.occupiedByStudentId = null;
      seat.allocationId = null;
      seat.version = (seat.version || 1) + 1;
      releasedSeatsCount += 1;
    }
    const student = state.students.find((st) => st.id === dec.studentId && st.tenantId === tenantId);
    if (student && student.allocatedSeatId === dec.assignedSeatId) {
      student.allocatedSeatId = null;
      student.workflowStage = 'ELIGIBLE_APPROVED';
    }
    for (const edge of state.occupancyEdges || []) {
      if (
        edge.tenantId === tenantId &&
        edge.cycleId === originalRound.id &&
        edge.studentId === dec.studentId &&
        (edge.occupancyStatus === 'ACTIVE_OCCUPANT' || edge.status === 'ACTIVE')
      ) {
        edge.occupancyStatus = 'VACATED';
        edge.status = 'VACATED';
        edge.releasedAt = nowIso;
        edge.vacatedAt = nowIso;
      }
    }
  }

  originalRound.status = 'ROLLED_BACK_BY_CORRECTION';
  originalRound.updatedAt = nowIso;
  originalRound.version += 1;

  const correctiveRound: AllocationRoundRecord = {
    id: makePolicyId('rnd_corr'),
    tenantId,
    academicSessionCode: originalRound.academicSessionCode,
    roundNumber: originalRound.roundNumber,
    name: `Corrective Rollback of ${originalRound.name}`,
    policyId: originalRound.policyId,
    policyVersion: originalRound.policyVersion,
    status: 'RECONCILED',
    summary: {
      totalApplicants: roundDecisions.length,
      eligibleCount: roundDecisions.length,
      allocatedCount: 0,
      waitlistedCount: roundDecisions.length,
      ineligibleCount: 0,
      exceptionsAppliedCount: 0,
    },
    decisionIds: originalRound.decisionIds,
    simulatedByUserId: originalRound.simulatedByUserId,
    simulatedAt: originalRound.simulatedAt,
    executedByUserId: actor.id,
    executedAt: nowIso,
    rollbackOfRoundId: originalRound.id,
    notes: reason.trim() || `Corrective rollback of round ${originalRound.id}.`,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.allocationRounds!.unshift(correctiveRound);

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'ALLOCATION_ROUND_ROLLED_BACK_BY_CORRECTION',
    targetResource: originalRound.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: 'OVERRIDDEN',
    reason: `Corrective rollback of round '${originalRound.name}' (${originalRound.id}) via corrective round ${correctiveRound.id}: released ${releasedSeatsCount} beds; historical decisions preserved.`,
    afterState: {
      originalRoundId: originalRound.id,
      correctiveRoundId: correctiveRound.id,
      releasedSeatsCount,
    },
  });

  return { originalRound, correctiveRound, releasedSeatsCount };
}

// ============================================================================
// 5. DISCIPLINARY & PENALTY WORKFLOW WITH ANTI-ARBITRARY SAFEGUARDS
// ============================================================================

export function proposePenaltyCase(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  params: {
    tenantId: string;
    studentId: string;
    violationCode: string;
    evidenceRefs: string[];
    notes?: string;
  }
): PenaltyCaseRecord {
  if (!actor.active || actor.tenantId !== params.tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant penalty access denied.', 403);
  }
  if (
    actor.canonicalRole !== 'CHIEF_WARDEN' &&
    actor.canonicalRole !== 'WARDEN' &&
    actor.canonicalRole !== 'DEPUTY_WARDEN'
  ) {
    throw new DomainRuleError(
      'PENALTY_PROPOSAL_DENIED',
      'Only authorized institutional staff (Deputy Warden, Warden, or Chief Warden) may propose disciplinary cases.',
      403
    );
  }

  const activePenaltyPolicy = getActivePolicyForDomain(
    state,
    params.tenantId,
    'PENALTY_DISCIPLINARY'
  );
  if (!activePenaltyPolicy) {
    throw new DomainRuleError(
      'NO_ACTIVE_PENALTY_POLICY',
      'No ACTIVE Penalty & Disciplinary policy is configured for this institution.',
      404
    );
  }

  const cfg = activePenaltyPolicy.config as PenaltyPolicyConfig;
  const rule = cfg.rules.find(
    (r) => r.violationCode.toUpperCase() === params.violationCode.trim().toUpperCase()
  );
  if (!rule) {
    throw new DomainRuleError(
      'UNKNOWN_VIOLATION_CODE',
      `Violation code '${params.violationCode}' is not defined in active penalty policy v${activePenaltyPolicy.version}.`,
      400
    );
  }

  const student = state.students.find(
    (s) => s.id === params.studentId && s.tenantId === params.tenantId
  );
  if (!student) {
    throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student not found in this institution.', 404);
  }

  const cleanEvidence = (params.evidenceRefs || []).map((e) => e.trim()).filter(Boolean);
  if (rule.evidenceRequired && cleanEvidence.length < Math.max(1, rule.minimumEvidenceCount)) {
    throw new DomainRuleError(
      'EVIDENCE_REQUIRED',
      `Disciplinary safeguard: '${rule.label}' requires at least ${Math.max(1, rule.minimumEvidenceCount)} documented evidence reference(s) before filing.`,
      400
    );
  }

  if (!state.penaltyCases) state.penaltyCases = [];
  const priorCount = state.penaltyCases.filter(
    (pc) =>
      pc.tenantId === params.tenantId &&
      pc.studentId === student.id &&
      pc.violationCode === rule.violationCode &&
      (pc.status === 'ACTIVE' || pc.status === 'REVIEWED_UPHELD')
  ).length;
  const repeatCount = priorCount + 1;
  const escalated = repeatCount >= rule.repeatOffenceThreshold;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + rule.defaultExpiryDays * 86_400_000).toISOString();

  // Safeguard: NEVER auto-activate punitive decisions; require explicit human approval review.
  const record: PenaltyCaseRecord = {
    id: makePolicyId('pen'),
    tenantId: params.tenantId,
    studentId: student.id,
    studentName: student.fullName,
    policyId: activePenaltyPolicy.id,
    policyVersion: activePenaltyPolicy.version,
    violationCode: rule.violationCode,
    violationLabel: rule.label,
    severity: rule.severity,
    monetaryFineAmount: rule.monetaryFineAmount,
    nonMonetaryConsequence: escalated
      ? `${rule.nonMonetaryConsequence} + Repeat Escalation: ${rule.repeatEscalatedConsequence}`
      : rule.nonMonetaryConsequence,
    repeatOffenceCount: repeatCount,
    evidenceRefs: cleanEvidence,
    status: 'PENDING_APPROVAL',
    impactsAllocationEligibility: rule.impactsAllocationEligibility,
    allocationScorePenalty: rule.allocationScorePenalty,
    requiresApprovalRole: rule.requiresApprovalRole,
    proposedByUserId: actor.id,
    approvedByUserId: null,
    decisionNotes: params.notes || null,
    appealReason: null,
    appealFiledAt: null,
    appealDecidedByUserId: null,
    appealDecisionNotes: null,
    effectiveFrom: now.toISOString(),
    expiresAt,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  state.penaltyCases.unshift(record);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: 'PENALTY_CASE_PROPOSED',
    targetResource: record.id,
    organizationalScope: `TENANT:${params.tenantId}`,
    outcome: 'SUCCESS',
    reason: `Proposed '${rule.violationCode}' case for ${student.fullName} (pending ${rule.requiresApprovalRole} approval; auto-apply prohibited).`,
  });

  return record;
}

export function decidePenaltyCase(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  caseId: string,
  decision: { approve: boolean; notes?: string }
): PenaltyCaseRecord {
  if (!actor.active || actor.tenantId !== tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant penalty decision denied.', 403);
  }
  const penaltyCase = (state.penaltyCases || []).find(
    (pc) => pc.id === caseId && pc.tenantId === tenantId
  );
  if (!penaltyCase) {
    throw new DomainRuleError('PENALTY_CASE_NOT_FOUND', 'Penalty case not found.', 404);
  }
  if (penaltyCase.status !== 'PENDING_APPROVAL') {
    throw new DomainRuleError(
      'INVALID_PENALTY_STATE',
      `Penalty case is in '${penaltyCase.status}' state and cannot be decided again.`,
      409
    );
  }

  const authorized =
    actor.canonicalRole === 'CHIEF_WARDEN' ||
    (penaltyCase.requiresApprovalRole === 'WARDEN' && actor.canonicalRole === 'WARDEN');
  if (!authorized) {
    throw new DomainRuleError(
      'PENALTY_APPROVAL_AUTHORITY_REQUIRED',
      `This penalty requires approval from '${penaltyCase.requiresApprovalRole}' or Chief Warden.`,
      403
    );
  }

  const nowIso = new Date().toISOString();
  penaltyCase.status = decision.approve ? 'ACTIVE' : 'REJECTED';
  penaltyCase.approvedByUserId = actor.id;
  penaltyCase.decisionNotes = decision.notes || null;
  penaltyCase.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: decision.approve ? 'PENALTY_CASE_APPROVED' : 'PENALTY_CASE_REJECTED',
    targetResource: penaltyCase.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: decision.approve ? 'SUCCESS' : 'DENIED',
    reason: decision.notes || `Penalty case ${decision.approve ? 'approved' : 'rejected'} by ${actor.canonicalRole}.`,
  });

  return penaltyCase;
}

export function handlePenaltyAppeal(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  caseId: string,
  payload:
    | { mode: 'FILE_APPEAL'; reason: string }
    | { mode: 'RESOLVE_APPEAL'; overturn: boolean; notes: string }
): PenaltyCaseRecord {
  if (!actor.active || actor.tenantId !== tenantId) {
    throw new DomainRuleError('TENANT_ISOLATION_VIOLATION', 'Cross-tenant appeal access denied.', 403);
  }
  const penaltyCase = (state.penaltyCases || []).find(
    (pc) => pc.id === caseId && pc.tenantId === tenantId
  );
  if (!penaltyCase) {
    throw new DomainRuleError('PENALTY_CASE_NOT_FOUND', 'Penalty case not found.', 404);
  }

  const nowIso = new Date().toISOString();

  if (payload.mode === 'FILE_APPEAL') {
    if (penaltyCase.status !== 'ACTIVE') {
      throw new DomainRuleError('APPEAL_NOT_ALLOWED', 'Only ACTIVE penalty cases can be appealed.', 409);
    }
    const isSubjectStudent = actor.studentId && actor.studentId === penaltyCase.studentId;
    const isStaff = actor.canonicalRole === 'CHIEF_WARDEN' || actor.canonicalRole === 'WARDEN';
    if (!isSubjectStudent && !isStaff) {
      throw new DomainRuleError('APPEAL_FORBIDDEN', 'Only the affected student or authorized staff may file an appeal.', 403);
    }
    penaltyCase.status = 'APPEALED';
    penaltyCase.appealReason = payload.reason.trim();
    penaltyCase.appealFiledAt = nowIso;
    penaltyCase.updatedAt = nowIso;

    appendAuditEvent(state, {
      tenantId,
      category: 'INSTITUTIONAL_AUDIT',
      actor,
      actingAuthority: 'INSTITUTIONAL_STAFF',
      action: 'PENALTY_APPEAL_FILED',
      targetResource: penaltyCase.id,
      organizationalScope: `TENANT:${tenantId}`,
      outcome: 'SUCCESS',
      reason: penaltyCase.appealReason,
    });
    return penaltyCase;
  }

  // RESOLVE_APPEAL
  if (actor.canonicalRole !== 'CHIEF_WARDEN') {
    throw new DomainRuleError(
      'APPEAL_REVIEW_AUTHORITY_REQUIRED',
      'Only Chief Warden may adjudicate disciplinary appeals.',
      403
    );
  }
  if (penaltyCase.status !== 'APPEALED') {
    throw new DomainRuleError('APPEAL_NOT_PENDING', 'Penalty case is not currently under appeal.', 409);
  }

  penaltyCase.status = payload.overturn ? 'REVIEWED_OVERTURNED' : 'REVIEWED_UPHELD';
  penaltyCase.appealDecidedByUserId = actor.id;
  penaltyCase.appealDecisionNotes = payload.notes.trim();
  penaltyCase.updatedAt = nowIso;

  appendAuditEvent(state, {
    tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    actingAuthority: 'INSTITUTIONAL_STAFF',
    action: payload.overturn ? 'PENALTY_APPEAL_OVERTURNED' : 'PENALTY_APPEAL_UPHELD',
    targetResource: penaltyCase.id,
    organizationalScope: `TENANT:${tenantId}`,
    outcome: payload.overturn ? 'OVERRIDDEN' : 'SUCCESS',
    reason: penaltyCase.appealDecisionNotes,
  });

  return penaltyCase;
}
