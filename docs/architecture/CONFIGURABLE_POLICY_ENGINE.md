# DORMEX Configurable Institutional Policy Engine Architecture

## 1. Architectural Mandate

Each institution onboarded to DORMEX governs its own residential allocation, prioritization, capacity, workflow, and disciplinary policies independently—without altering source code and without compromising platform-level security or data integrity invariants.

Core governing boundary:
- **Platform Developer**: Defines platform-wide security invariants (cannot be weakened by any institutional policy) and manages platform infrastructure/provisioning prior to handover. Once an institution is handed over (`ACTIVE_INSTITUTION`), developers cannot mutate operational institutional policies (`403 DEVELOPER_OPERATIONAL_BOUNDARY_LOCKED`).
- **Institutional Administration (Chief Warden / Authorized Governance Staff)**: Authors, validates, simulates, approves, schedules, activates, and retires versioned policies strictly within their own tenant boundary.

## 2. Policy Domains & Versioning Lifecycle

Policies are persisted in `state.policyVersions` (`PolicyVersionRecord[]`) across four domains:
1. `ALLOCATION_PRIORITY` — Prioritization strategy, category quotas, eligibility gates, tie-breaking order, and capacity splits.
2. `PENALTY_DISCIPLINARY` — Violation rules, severity tiers, score deductions, allocation eligibility effects, repeat-offence escalation, evidence requirements, human approval requirements, and appeal windows.
3. `CAPACITY_RESOURCE` — Room/building utilization thresholds and overbooking guardrails (physical capacity ceiling cannot be overridden).
4. `WORKFLOW` — Approval routing and review SLA controls.

### Consequential Version Lifecycle
Every policy version moves through an auditable state machine:

`DRAFT -> VALIDATING -> PENDING_APPROVAL -> APPROVED -> [SCHEDULED] -> ACTIVE -> SUPERSEDED | RETIRED` (or `REJECTED` from `PENDING_APPROVAL`).

- **Activation & Preservation Guarantee**: Activating a new version automatically marks the previously `ACTIVE` version of the same `(tenantId, domain, policyFamilyKey)` as `SUPERSEDED` while **strictly preserving all existing confirmed student seat allocations**.
- **Conflict Detection**: Validation detects and blocks:
  - Overlapping effective windows with another `SCHEDULED` or `ACTIVE` policy in the same family.
  - Allocation category percentage splits exceeding 100%.
  - Missing or invalid tie-break rules or scoring weights.
  - Any attempt to weaken developer-enforced security invariants.

## 3. Supported Prioritization Strategies (`ALLOCATION_PRIORITY`)

Institutional policies configure one of five deterministic, explainable strategies in `src/domain/policyEngine.ts`:
1. **`RULE_BASED`**: Ordered boolean eligibility/priority rules with explicit priority tier bonuses.
2. **`CATEGORY_BASED`**: Explicit category rank order and per-category seat quota percentages.
3. **`WEIGHTED_SCORING`**: Transparent numeric weights across distance, academic merit (CGPA/score), academic seniority, financial need, and priority category bonuses.
4. **`LEXICOGRAPHIC`**: Strict multi-key ordered comparison (e.g., `PRIORITY_CATEGORY -> ACADEMIC_YEAR -> MERIT_SCORE -> DISTANCE_KM`) with zero ambiguity.
5. **`HYBRID`**: Category reservation bands combined with weighted scoring inside each band and deterministic tie-breakers.

Every allocation decision recorded in `state.allocationDecisions` (`AllocationDecisionRecord`) stores:
- `policyId` and `policyVersion`
- `strategy` and computed `score` / `rank`
- Structured `reasons[]` explaining why the student was `ALLOCATED`, `WAITLISTED`, `INELIGIBLE`, or `SKIPPED_ALREADY_ALLOCATED`
- Applied active penalty impacts (if any).

## 4. Developer-Enforced Non-Overridable Invariants

Checked during validation (`validatePolicyVersion`) and execution (`executeActiveAllocationPolicy`):
- **Forbidden Override Flags**: Any config payload containing keys such as `disableAuth`, `bypassTenantIsolation`, `bypassAuditLogging`, `allowDuplicateSeatAllocation`, `overridePhysicalCapacity`, or `autoApplyHighSeverityPenalty` is rejected with `409 DEVELOPER_INVARIANT_VIOLATION`.
- **Single-Seat Uniqueness**: Students with an existing confirmed `allocatedSeatId` are never double-allocated (`SKIPPED_ALREADY_ALLOCATED`).
- **Physical Capacity Ceiling**: Admissions in an allocation execution never exceed actual unoccupied physical beds available in the institution.
- **Disciplinary Due-Process Safeguards**:
  - High/critical penalties or any penalty affecting allocation eligibility **must** have `autoApplyProhibited: true`, `evidenceRequired: true`, `humanApprovalRequired: true`, and `appealWindowDays >= 1` (otherwise rejected with `ARBITRARY_PENALTY_SAFEGUARD_VIOLATION`).
  - Proposing a penalty without evidence references returns `400 EVIDENCE_REQUIRED`.
  - Newly proposed penalties enter `PENDING_APPROVAL` and have **zero effect on allocation** until explicitly approved by an authorized officer (`ACTIVE`).
  - Repeat offences escalate deterministically per configured policy rules.
  - Students may file an appeal (`APPEALED`), and an authorized reviewing officer (Chief Warden) may overturn it (`REVIEWED_OVERTURNED`), immediately restoring allocation eligibility.

## 5. Isolated Pre-Publish Simulation

`POST /api/v1/institutions/:institutionId/policies/versions/:policyId/simulate` runs `simulatePolicyVersion` against a deep read-only snapshot of live institutional applicants/capacities (or custom test applicant cohorts):
- Produces projected allocations, waitlisted/ineligible counts, rank/outcome diffs against the currently active policy version, and category utilization summaries.
- **Strictly read-only**: Never mutates `policyVersions`, `allocationDecisions`, `students`, `seats`, or `auditTrail` in the persistent database.

## 6. Honest Capability Implementation Matrix

| Capability | Status | Details & Evidence |
| :--- | :--- | :--- |
| **Versioned Policy Store & Lifecycle (`DRAFT` through `ACTIVE` / `SUPERSEDED` / `RETIRED`)** | **Implemented & Verified** | Persisted in `DurableTransactionalRepository` (WAL + PostgreSQL JSONB snapshot), exposed via `/api/v1/institutions/:institutionId/policies/versions*`, verified in Test 17. |
| **All 5 Allocation Prioritization Strategies (`RULE_BASED`, `CATEGORY_BASED`, `WEIGHTED_SCORING`, `LEXICOGRAPHIC`, `HYBRID`)** | **Implemented & Verified** | Deterministic evaluation + explainable `AllocationDecisionRecord` with `policyVersion` & reasons; multi-institution divergence verified in Test 17. |
| **Developer-Enforced Security Invariants & Conflict Detection** | **Implemented & Verified** | Blocks forbidden security override flags, split >100%, overlapping scheduled windows, duplicate seat assignment, and post-handover developer mutations (Test 17). |
| **Isolated Zero-Mutation Simulation Engine** | **Implemented & Verified** | Read-only pre-publish simulation with baseline diff metrics; zero DB mutation verified via snapshot assertions in Test 17. |
| **Safeguarded Disciplinary / Penalty Engine & Appeals** | **Implemented & Verified** | Evidence checks, `PENDING_APPROVAL` hold before impact, repeat-offence escalation, allocation eligibility integration, and student appeal + overturn restoration verified in Test 18. |
| **Policy Studio UI (`/app/chief-warden/policies`)** | **Implemented & Verified** | Built with `DormexUI` primitives in `src/components/PolicyEngineWorkspace.tsx` and mounted inside `ChiefWardenWorkspace`. |
| **Scheduled Effective-Date Automatic Background Activation (Cron/Timer)** | **Partially Implemented** | `SCHEDULED` state, effective date windows, overlap conflict detection, and manual activation endpoint are implemented; an unattended background scheduler daemon that flips `SCHEDULED -> ACTIVE` on clock tick without an operator trigger is not yet enabled. |
| **Capacity & Workflow Domain Runtime Enforcement Hooks** | **Partially Implemented** | `CAPACITY_RESOURCE` and `WORKFLOW` policies support full versioning, validation, conflict checks, and activation in the policy store; wiring every downstream maintenance/room-change ticket route to dynamically read custom `WORKFLOW` SLA policies is a planned extension. |
| **Seat-Level Automatic Physical Bed Assignment during Policy Batch Execution** | **Outstanding** | `executeActiveAllocationPolicy` deterministically ranks applicants, enforces available bed count & single-seat uniqueness, and persists auditable `AllocationDecisionRecord` decisions (`ALLOCATED` / `WAITLISTED` / `INELIGIBLE`); binding each batch decision directly to a specific physical `Seat` cot ID in one click (vs. letting allocated students pick beds in the waiting-room floor plan) remains an explicit operational step. |
