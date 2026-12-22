/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Institutional Policy Engine, Lifecycle, Isolated Pre-Publish Simulation &
 * Disciplinary Safeguards Studio.
 *
 * Composed exclusively from DORMEX authoritative shared UI components (`DormexUI`).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AllocationDecisionRecord,
  AllocationPolicyConfig,
  CapacityResourcePolicyConfig,
  InstitutionalPolicyConfigPayload,
  InstitutionalPolicyDomain,
  PenaltyCaseRecord,
  PenaltyPolicyConfig,
  PlatformStateSnapshot,
  PlatformUser,
  PolicySimulationReport,
  PolicyVersionRecord,
  PrioritizationStrategy,
  TenantBrandingConfig,
  WorkflowPolicyConfig,
} from '../domain/types';
import { DORMEX_TOKENS, SemanticTone } from '../design-system/tokens';
import {
  DataTable,
  Drawer,
  EmptyState,
  ErrorState,
  FormField,
  PageHeader,
  SectionAccordion,
  SegmentedTabs,
  StatusLabel,
} from './ui/DormexUI';
import {
  CheckCircle2,
  FlaskConical,
  Play,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';

interface PolicyEngineWorkspaceProps {
  state: PlatformStateSnapshot;
  tenant: TenantBrandingConfig;
  currentUser: PlatformUser;
  csrfToken?: string;
  onRefreshState?: () => Promise<void>;
}

type StudioSection = 'VERSIONS' | 'SIMULATOR' | 'DECISIONS' | 'PENALTIES';

function lifecycleTone(state: PolicyVersionRecord['lifecycleState']): SemanticTone {
  switch (state) {
    case 'ACTIVE':
      return 'success';
    case 'APPROVED':
    case 'SCHEDULED':
      return 'info';
    case 'VALIDATING':
    case 'PENDING_APPROVAL':
      return 'warning';
    case 'REJECTED':
    case 'RETIRED':
      return 'danger';
    default:
      return 'neutral';
  }
}

function penaltyTone(status: PenaltyCaseRecord['status']): SemanticTone {
  switch (status) {
    case 'ACTIVE':
    case 'REVIEWED_UPHELD':
      return 'danger';
    case 'PENDING_APPROVAL':
    case 'APPEALED':
      return 'warning';
    case 'REVIEWED_OVERTURNED':
    case 'REJECTED':
      return 'success';
    default:
      return 'neutral';
  }
}

export const PolicyEngineWorkspace: React.FC<PolicyEngineWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  csrfToken,
  onRefreshState,
}) => {
  const [section, setSection] = useState<StudioSection>('VERSIONS');
  const [domainFilter, setDomainFilter] = useState<InstitutionalPolicyDomain | 'ALL'>('ALL');
  const [versions, setVersions] = useState<PolicyVersionRecord[]>([]);
  const [decisions, setDecisions] = useState<AllocationDecisionRecord[]>([]);
  const [penalties, setPenalties] = useState<PenaltyCaseRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Create draft drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draftDomain, setDraftDomain] = useState<InstitutionalPolicyDomain>('ALLOCATION_PRIORITY');
  const [draftFamilyKey, setDraftFamilyKey] = useState('primary_allocation_policy');
  const [draftTitle, setDraftTitle] = useState('Academic Term Allocation Policy');
  const [draftDescription, setDraftDescription] = useState(
    'Configurable institutional prioritization, quotas, and eligibility rules.'
  );
  // Allocation builder fields
  const [strategy, setStrategy] = useState<PrioritizationStrategy>('WEIGHTED_SCORING');
  const [maxAdmissions, setMaxAdmissions] = useState(20);
  const [reservedPercent, setReservedPercent] = useState(25);
  const [generalPercent, setGeneralPercent] = useState(75);
  const [academicYearWeight, setAcademicYearWeight] = useState(15);
  const [meritWeight, setMeritWeight] = useState(1);
  const [distanceWeight, setDistanceWeight] = useState(10);
  const [categoryWeight, setCategoryWeight] = useState(1);
  const [requireVerifiedDocs, setRequireVerifiedDocs] = useState(true);
  const [requireFeeClearance, setRequireFeeClearance] = useState(false);
  const [catCode, setCatCode] = useState('DISABILITY_SUPPORT');
  const [catLabel, setCatLabel] = useState('Accessibility & Priority Support');
  const [catQuota, setCatQuota] = useState(5);
  // Penalty builder fields
  const [violationCode, setViolationCode] = useState('CURFEW_VIOLATION');
  const [violationLabel, setViolationLabel] = useState('Repeated Curfew Violation');
  const [violationSeverity, setViolationSeverity] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('HIGH');
  const [fineAmount, setFineAmount] = useState(500);
  const [impactsAllocation, setImpactsAllocation] = useState(true);
  const [appealWindowDays, setAppealWindowDays] = useState(7);

  // Simulation result state
  const [selectedSimPolicyId, setSelectedSimPolicyId] = useState<string>('');
  const [simulationReport, setSimulationReport] = useState<PolicySimulationReport | null>(null);
  const [simulating, setSimulating] = useState(false);

  // New Penalty Case form state
  const [caseStudentId, setCaseStudentId] = useState<string>('');
  const [caseViolationCode, setCaseViolationCode] = useState('CURFEW_VIOLATION');
  const [caseEvidence, setCaseEvidence] = useState('INCIDENT-LOG-2026-01');

  const isChiefWarden = currentUser.canonicalRole === 'CHIEF_WARDEN';

  const authHeaders = useMemo(() => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (csrfToken) h['X-CSRF-Token'] = csrfToken;
    return h;
  }, [csrfToken]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [vRes, dRes, pRes] = await Promise.all([
        fetch(`/api/v1/institutions/${tenant.tenantId}/policies/versions`, { credentials: 'include' }),
        fetch(`/api/v1/institutions/${tenant.tenantId}/policies/decisions`, { credentials: 'include' }),
        fetch(`/api/v1/institutions/${tenant.tenantId}/penalties`, { credentials: 'include' }),
      ]);
      const [vData, dData, pData] = await Promise.all([vRes.json(), dRes.json(), pRes.json()]);
      if (vRes.ok && vData.ok) {
        setVersions(vData.versions || []);
        if (!selectedSimPolicyId && vData.versions?.length) {
          setSelectedSimPolicyId(vData.versions[0].id);
        }
      }
      if (dRes.ok && dData.ok) setDecisions(dData.decisions || []);
      if (pRes.ok && pData.ok) setPenalties(pData.cases || []);
    } catch (err) {
      setErrorMsg((err as Error).message || 'Unable to load institutional policy records.');
    } finally {
      setLoading(false);
    }
  }, [tenant.tenantId, selectedSimPolicyId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const tenantStudents = useMemo(
    () => state.students.filter((s) => s.tenantId === tenant.tenantId),
    [state.students, tenant.tenantId]
  );

  const visibleVersions = useMemo(
    () =>
      domainFilter === 'ALL'
        ? versions
        : versions.filter((v) => v.domain === domainFilter),
    [versions, domainFilter]
  );

  const runAction = async (
    url: string,
    body: Record<string, unknown>,
    successText: string
  ): Promise<boolean> => {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders,
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error?.message || 'Policy operation was rejected by validation rules.');
        return false;
      }
      setNoticeMsg(successText);
      await loadAll();
      if (onRefreshState) await onRefreshState();
      return true;
    } catch (err) {
      setErrorMsg((err as Error).message || 'Network error executing policy action.');
      return false;
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    let config: InstitutionalPolicyConfigPayload;

    if (draftDomain === 'ALLOCATION_PRIORITY') {
      const allocCfg: AllocationPolicyConfig = {
        strategy,
        eligibility: {
          minAcademicYear: 1,
          maxAcademicYear: 5,
          requireVerifiedDocuments: requireVerifiedDocs,
          requireFeeClearance,
          maxActiveBlockingPenalties: 0,
        },
        priorityCategories: [
          {
            code: catCode.trim().toUpperCase(),
            label: catLabel.trim() || catCode,
            rankOrder: 1,
            weightBonus: 50,
            quotaSeats: Number(catQuota) || 0,
          },
        ],
        scoringWeights: {
          academicYearWeight: Number(academicYearWeight) || 0,
          distanceKmWeight: Number(distanceWeight) || 0,
          meritScoreWeight: Number(meritWeight) || 0,
          priorityCategoryWeight: Number(categoryWeight) || 0,
          seniorYearPreferenceBonus: 10,
        },
        lexicographicOrder: [
          'PRIORITY_CATEGORY',
          'ACADEMIC_YEAR',
          'MERIT_SCORE',
          'DISTANCE_KM',
          'SUBMISSION_TIME',
        ],
        capacitySplit: {
          maxCycleAdmissions: Number(maxAdmissions) || 20,
          reservedCapacityPercent: Number(reservedPercent) || 0,
          generalCapacityPercent: Number(generalPercent) || 100,
          waitingRoomBatchSize: 10,
          allowAuthorizedExceptions: true,
        },
        tieBreakChain: ['HIGHER_MERIT_SCORE', 'EARLIEST_SUBMISSION', 'DETERMINISTIC_ID'],
        windows: {
          applicationWindowLabel: 'Current Academic Cycle',
          allocationRound: 1,
          priorityWindowHours: 48,
        },
      };
      config = allocCfg;
    } else if (draftDomain === 'PENALTY_DISCIPLINARY') {
      const penCfg: PenaltyPolicyConfig = {
        rules: [
          {
            violationCode: violationCode.trim().toUpperCase(),
            label: violationLabel.trim() || violationCode,
            severity: violationSeverity,
            monetaryFineAmount: Number(fineAmount) || 0,
            nonMonetaryConsequence: 'Formal written disciplinary review notice',
            evidenceRequired: true,
            minimumEvidenceCount: 1,
            repeatOffenceThreshold: 2,
            repeatEscalatedConsequence: 'Mandatory Warden Committee Hearing',
            requiresApprovalRole: violationSeverity === 'HIGH' || violationSeverity === 'CRITICAL' ? 'CHIEF_WARDEN' : 'WARDEN',
            autoApplyProhibited: true,
            impactsAllocationEligibility: impactsAllocation,
            allocationScorePenalty: 15,
            appealWindowDays: Math.max(1, Number(appealWindowDays) || 7),
            defaultExpiryDays: 90,
          },
        ],
      };
      config = penCfg;
    } else if (draftDomain === 'CAPACITY_RESOURCE') {
      const capCfg: CapacityResourcePolicyConfig = {
        reservedCapacityPercent: Number(reservedPercent) || 25,
        categoryReservations: [{ categoryCode: 'ACCESSIBILITY', minReservedSeats: 2 }],
        accessibilityGroundFloorReservedRooms: 2,
        buildingRestrictions: [],
        maintenanceBufferPercent: 5,
        temporaryCapacityDelta: 0,
        allowSharedRooms: true,
        exclusiveResourceCategories: ['Accessible Suite'],
      };
      config = capCfg;
    } else {
      const wfCfg: WorkflowPolicyConfig = {
        applicationStages: ['Submitted', 'Document Verification', 'Eligibility Check', 'Allocation', 'Key Dispatch'],
        requiredDocuments: ['Institutional ID', 'Admission Proof', 'Residence Declaration'],
        verificationProcedure: 'Hostel Office dual-check verification before waiting-room release',
        approvalChain: ['HOSTEL_OFFICE', 'WARDEN', 'CHIEF_WARDEN'],
        complaintEscalationSlaHours: 24,
        clearancePrerequisites: ['Fee Clearance', 'Room Inspection', 'Key Return'],
        keyDispatchRequiresFeeClearance: true,
        deadlineReminderHoursBefore: 12,
      };
      config = wfCfg;
    }

    const ok = await runAction(
      `/api/v1/institutions/${tenant.tenantId}/policies/versions`,
      {
        policyFamilyKey: draftFamilyKey,
        domain: draftDomain,
        title: draftTitle,
        description: draftDescription,
        config,
      },
      `Created draft policy '${draftTitle}'. Run Validation before submitting for approval.`
    );
    if (ok) setDrawerOpen(false);
  };

  const handleSimulate = async (policyId: string) => {
    if (!policyId) return;
    setSimulating(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await fetch(
        `/api/v1/institutions/${tenant.tenantId}/policies/versions/${policyId}/simulate`,
        {
          method: 'POST',
          credentials: 'include',
          headers: authHeaders,
          body: JSON.stringify({}),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error?.message || 'Unable to run policy simulation.');
      } else {
        setSimulationReport(data.simulation);
        setSelectedSimPolicyId(policyId);
        setSection('SIMULATOR');
        setNoticeMsg('Isolated simulation completed with zero production records mutated.');
      }
    } catch (err) {
      setErrorMsg((err as Error).message || 'Network error during policy simulation.');
    } finally {
      setSimulating(false);
    }
  };

  const handleExecuteActiveAllocation = async () => {
    const ok = await runAction(
      `/api/v1/institutions/${tenant.tenantId}/policies/execute-allocation`,
      {},
      'Executed active institutional Allocation & Priority policy with full recorded explanations.'
    );
    if (ok) setSection('DECISIONS');
  };

  const handleProposePenalty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caseStudentId) {
      setErrorMsg('Select a student before proposing a disciplinary case.');
      return;
    }
    await runAction(
      `/api/v1/institutions/${tenant.tenantId}/penalties`,
      {
        studentId: caseStudentId,
        violationCode: caseViolationCode,
        evidenceRefs: caseEvidence.split(',').map((s) => s.trim()).filter(Boolean),
      },
      'Proposed disciplinary case for human approval review (auto-apply is prohibited).'
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Configurable Institutional Policy Engine"
        description="Author, validate, simulate in isolation, approve, and activate versioned allocation, penalty, capacity, and workflow rules without modifying code or disrupting existing confirmed allocations."
        meta={
          <>
            <span>{tenant.institutionName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{versions.length} Policy Versions</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{decisions.length} Recorded Decisions</span>
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadAll()}
              className={DORMEX_TOKENS.buttons.secondary}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            {isChiefWarden && (
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className={DORMEX_TOKENS.buttons.accent}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Policy Draft</span>
              </button>
            )}
          </>
        }
      />

      {errorMsg && <ErrorState message={errorMsg} onRetry={() => void loadAll()} />}

      {noticeMsg && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 flex items-center gap-2.5 text-xs text-emerald-900 dark:text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{noticeMsg}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<StudioSection>
          ariaLabel="Policy studio views"
          activeId={section}
          onChange={setSection}
          tabs={[
            { id: 'VERSIONS', label: 'Policy Versions & Lifecycle', count: versions.length, icon: <Scale className="h-3.5 w-3.5" /> },
            { id: 'SIMULATOR', label: 'Isolated Simulator', icon: <FlaskConical className="h-3.5 w-3.5" /> },
            { id: 'DECISIONS', label: 'Allocation Explanations', count: decisions.length, icon: <ShieldCheck className="h-3.5 w-3.5" /> },
            { id: 'PENALTIES', label: 'Disciplinary & Appeals', count: penalties.length, icon: <ShieldAlert className="h-3.5 w-3.5" /> },
          ]}
        />

        {section === 'VERSIONS' && (
          <select
            aria-label="Filter policy domain"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value as InstitutionalPolicyDomain | 'ALL')}
            className={DORMEX_TOKENS.inputs.compact}
          >
            <option value="ALL">All Policy Domains</option>
            <option value="ALLOCATION_PRIORITY">Allocation &amp; Priority</option>
            <option value="PENALTY_DISCIPLINARY">Penalty &amp; Disciplinary</option>
            <option value="CAPACITY_RESOURCE">Capacity &amp; Resource</option>
            <option value="WORKFLOW">Workflow</option>
          </select>
        )}
      </div>

      {/* SECTION 1: POLICY VERSIONS & LIFECYCLE */}
      {section === 'VERSIONS' && (
        <div className="space-y-4">
          <DataTable<PolicyVersionRecord>
            loading={loading}
            rows={visibleVersions}
            emptyTitle="No institutional policies configured yet"
            emptyDescription="Create a draft Allocation, Penalty, Capacity, or Workflow policy to validate, simulate in isolation, and activate."
            emptyAction={
              isChiefWarden ? (
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className={DORMEX_TOKENS.buttons.accent}
                >
                  Create First Policy Draft
                </button>
              ) : undefined
            }
            columns={[
              {
                key: 'policy',
                header: 'Policy & Version',
                render: (row) => (
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {row.title}{' '}
                      <span className="font-mono text-slate-500">v{row.version}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {row.domain} · {row.policyFamilyKey}
                    </div>
                  </div>
                ),
              },
              {
                key: 'status',
                header: 'Lifecycle State',
                render: (row) => (
                  <StatusLabel tone={lifecycleTone(row.lifecycleState)} label={row.lifecycleState} />
                ),
              },
              {
                key: 'conflicts',
                header: 'Validation',
                render: (row) => {
                  const blocking = row.conflicts.filter((c) => c.severity === 'BLOCKING').length;
                  if (blocking > 0) {
                    return <StatusLabel tone="danger" label={`${blocking} blocking conflict(s)`} />;
                  }
                  return (
                    <StatusLabel
                      tone={row.validationPassed ? 'success' : 'neutral'}
                      label={row.validationPassed ? 'Validated' : 'Pending validation'}
                    />
                  );
                },
              },
              {
                key: 'actions',
                header: 'Lifecycle Actions',
                align: 'right',
                render: (row) => (
                  <div className="flex items-center justify-end gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => void handleSimulate(row.id)}
                      className={DORMEX_TOKENS.buttons.ghost}
                    >
                      Simulate
                    </button>
                    {isChiefWarden && (row.lifecycleState === 'DRAFT' || row.lifecycleState === 'REJECTED') && (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(
                            `/api/v1/institutions/${tenant.tenantId}/policies/versions/${row.id}/validate`,
                            {},
                            `Validated '${row.title}' v${row.version}.`
                          )
                        }
                        className={DORMEX_TOKENS.buttons.secondary}
                      >
                        Validate
                      </button>
                    )}
                    {isChiefWarden && row.lifecycleState === 'VALIDATING' && row.validationPassed && (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(
                            `/api/v1/institutions/${tenant.tenantId}/policies/versions/${row.id}/submit`,
                            {},
                            `Submitted '${row.title}' v${row.version} for approval.`
                          )
                        }
                        className={DORMEX_TOKENS.buttons.secondary}
                      >
                        Submit
                      </button>
                    )}
                    {isChiefWarden && row.lifecycleState === 'PENDING_APPROVAL' && (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(
                            `/api/v1/institutions/${tenant.tenantId}/policies/versions/${row.id}/approve`,
                            { approve: true },
                            `Approved '${row.title}' v${row.version}.`
                          )
                        }
                        className={DORMEX_TOKENS.buttons.accent}
                      >
                        Approve
                      </button>
                    )}
                    {isChiefWarden &&
                      (row.lifecycleState === 'APPROVED' || row.lifecycleState === 'SCHEDULED') && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/v1/institutions/${tenant.tenantId}/policies/versions/${row.id}/activate`,
                              {},
                              `Activated '${row.title}' v${row.version}. Existing confirmed allocations preserved.`
                            )
                          }
                          className={DORMEX_TOKENS.buttons.primary}
                        >
                          Activate
                        </button>
                      )}
                  </div>
                ),
              },
            ]}
          />

          <SectionAccordion
            title="Developer-Enforced Platform Security Invariants"
            subtitle="Non-overridable boundaries maintained regardless of institutional policy configuration"
          >
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Institutional policies govern operational scoring, quotas, workflows, and reviewed disciplinary rules. Platform invariants — including server authentication, strict tenant isolation, single-seat allocation uniqueness, physical capacity limits, append-only audit logs, and mandatory human approval for high-severity or eligibility-affecting penalties — cannot be weakened by any institutional policy draft.
            </p>
          </SectionAccordion>
        </div>
      )}

      {/* SECTION 2: ISOLATED POLICY SIMULATOR */}
      {section === 'SIMULATOR' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[240px]">
              <FormField
                label="Select Policy Version to Simulate (Read-Only Snapshot)"
                helperText="Simulation clones current applicants, seats, and approved penalties into memory without modifying any production record."
              >
                <select
                  value={selectedSimPolicyId}
                  onChange={(e) => setSelectedSimPolicyId(e.target.value)}
                  className={DORMEX_TOKENS.inputs.base}
                >
                  <option value="">Choose a policy version...</option>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title} (v{v.version} · {v.domain} · {v.lifecycleState})
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!selectedSimPolicyId || simulating}
                onClick={() => void handleSimulate(selectedSimPolicyId)}
                className={DORMEX_TOKENS.buttons.accent}
              >
                <FlaskConical className="h-3.5 w-3.5" />
                <span>{simulating ? 'Simulating...' : 'Run Isolated Simulation'}</span>
              </button>
              {isChiefWarden && (
                <button
                  type="button"
                  onClick={() => void handleExecuteActiveAllocation()}
                  className={DORMEX_TOKENS.buttons.primary}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Execute Active Allocation Policy</span>
                </button>
              )}
            </div>
          </div>

          {!simulationReport ? (
            <EmptyState
              title="No simulation run yet"
              description="Select any draft or active policy version above and run an isolated simulation to preview rankings, quotas, and diff impacts before publishing."
            />
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Applicants Evaluated</div>
                  <div className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {simulationReport.summary.totalApplicants}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Admitted (Reserved / General)</div>
                  <div className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {simulationReport.summary.admittedReservedCount} / {simulationReport.summary.admittedGeneralCount}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Waitlisted / Ineligible</div>
                  <div className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {simulationReport.summary.waitlistedCount} / {simulationReport.summary.ineligibleCount}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                  <div className="text-[11px] text-slate-500">Production Mutated</div>
                  <div className="mt-1">
                    <StatusLabel tone="success" label="No (Isolated Snapshot)" />
                  </div>
                </div>
              </div>

              <DataTable<AllocationDecisionRecord>
                rows={simulationReport.decisions}
                emptyTitle="No applicants in institution yet"
                emptyDescription="Register students or run allocation evaluation against institutional applicant records to view simulated rankings."
                columns={[
                  {
                    key: 'rank',
                    header: 'Rank',
                    numeric: true,
                    render: (r) => (r.rank ? `#${r.rank}` : '—'),
                  },
                  {
                    key: 'student',
                    header: 'Applicant',
                    render: (r) => <span className="font-medium">{r.studentName}</span>,
                  },
                  {
                    key: 'score',
                    header: 'Score',
                    numeric: true,
                    render: (r) => r.score.toFixed(2),
                  },
                  {
                    key: 'outcome',
                    header: 'Simulated Outcome',
                    render: (r) => (
                      <StatusLabel
                        tone={
                          r.outcome === 'ADMITTED_RESERVED' || r.outcome === 'ADMITTED_GENERAL'
                            ? 'success'
                            : r.outcome === 'INELIGIBLE'
                            ? 'danger'
                            : 'warning'
                        }
                        label={r.outcome}
                      />
                    ),
                  },
                  {
                    key: 'reason',
                    header: 'Recorded Explanation',
                    render: (r) => (
                      <span className="text-slate-600 dark:text-slate-300">
                        {r.explanationReasons.join(' ')}
                      </span>
                    ),
                  },
                ]}
              />
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: RECORDED ALLOCATION EXPLANATIONS */}
      {section === 'DECISIONS' && (
        <DataTable<AllocationDecisionRecord>
          loading={loading}
          rows={decisions}
          emptyTitle="No recorded policy allocation runs yet"
          emptyDescription="Activate an Allocation & Priority policy and execute an allocation run to inspect reproducible decisions and policy version lineage."
          columns={[
            {
              key: 'rank',
              header: 'Rank',
              numeric: true,
              render: (r) => (r.rank ? `#${r.rank}` : '—'),
            },
            {
              key: 'student',
              header: 'Student',
              render: (r) => <span className="font-medium">{r.studentName}</span>,
            },
            {
              key: 'policy',
              header: 'Policy Version',
              render: (r) => (
                <span className="font-mono text-[11px]">
                  v{r.policyVersion} · {r.strategy}
                </span>
              ),
            },
            {
              key: 'score',
              header: 'Score',
              numeric: true,
              render: (r) => r.score.toFixed(2),
            },
            {
              key: 'outcome',
              header: 'Outcome',
              render: (r) => (
                <StatusLabel
                  tone={
                    r.outcome === 'ADMITTED_RESERVED' || r.outcome === 'ADMITTED_GENERAL'
                      ? 'success'
                      : r.outcome === 'INELIGIBLE'
                      ? 'danger'
                      : 'warning'
                  }
                  label={r.outcome}
                />
              ),
            },
            {
              key: 'explanation',
              header: 'Explanation',
              render: (r) => (
                <span className="text-slate-600 dark:text-slate-300">
                  {r.explanationReasons.join(' ')}
                </span>
              ),
            },
          ]}
        />
      )}

      {/* SECTION 4: DISCIPLINARY & PENALTY SAFEGUARDS */}
      {section === 'PENALTIES' && (
        <div className="space-y-4">
          <form
            onSubmit={handleProposePenalty}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <FormField label="Student" required>
              <select
                value={caseStudentId}
                onChange={(e) => setCaseStudentId(e.target.value)}
                className={DORMEX_TOKENS.inputs.base}
              >
                <option value="">Select student...</option>
                {tenantStudents.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName} ({s.registrationNumber})
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Violation Code (Active Policy)" required>
              <input
                type="text"
                value={caseViolationCode}
                onChange={(e) => setCaseViolationCode(e.target.value)}
                className={DORMEX_TOKENS.inputs.base}
              />
            </FormField>
            <FormField label="Documented Evidence Reference(s)" required>
              <input
                type="text"
                value={caseEvidence}
                onChange={(e) => setCaseEvidence(e.target.value)}
                placeholder="LOG-2026-01, PHOTO-02"
                className={DORMEX_TOKENS.inputs.base}
              />
            </FormField>
            <button type="submit" className={DORMEX_TOKENS.buttons.primary}>
              Propose for Approval
            </button>
          </form>

          <DataTable<PenaltyCaseRecord>
            loading={loading}
            rows={penalties}
            emptyTitle="No disciplinary cases recorded"
            emptyDescription="Disciplinary actions require an active Penalty Policy, documented evidence, and explicit human approval before taking effect."
            columns={[
              {
                key: 'student',
                header: 'Student & Violation',
                render: (c) => (
                  <div>
                    <div className="font-semibold">{c.studentName}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {c.violationCode} · {c.severity} · Offence #{c.repeatOffenceCount}
                    </div>
                  </div>
                ),
              },
              {
                key: 'fine',
                header: 'Fine',
                numeric: true,
                render: (c) => `${c.monetaryFineAmount}`,
              },
              {
                key: 'status',
                header: 'Status',
                render: (c) => <StatusLabel tone={penaltyTone(c.status)} label={c.status} />,
              },
              {
                key: 'actions',
                header: 'Review & Appeal Actions',
                align: 'right',
                render: (c) => (
                  <div className="flex items-center justify-end gap-1.5 flex-wrap">
                    {isChiefWarden && c.status === 'PENDING_APPROVAL' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/v1/institutions/${tenant.tenantId}/penalties/${c.id}/decide`,
                              { approve: true, notes: 'Approved after evidence review.' },
                              'Approved penalty case.'
                            )
                          }
                          className={DORMEX_TOKENS.buttons.danger}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/v1/institutions/${tenant.tenantId}/penalties/${c.id}/decide`,
                              { approve: false, notes: 'Insufficient grounds.' },
                              'Rejected proposed penalty case.'
                            )
                          }
                          className={DORMEX_TOKENS.buttons.secondary}
                        >
                          Reject
                        </button>
                      </>
                    )}
                    {isChiefWarden && c.status === 'APPEALED' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/v1/institutions/${tenant.tenantId}/penalties/${c.id}/appeal`,
                              { mode: 'RESOLVE_APPEAL', overturn: true, notes: 'Overturned on appeal review.' },
                              'Overturned penalty on appeal.'
                            )
                          }
                          className={DORMEX_TOKENS.buttons.accent}
                        >
                          Overturn
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(
                              `/api/v1/institutions/${tenant.tenantId}/penalties/${c.id}/appeal`,
                              { mode: 'RESOLVE_APPEAL', overturn: false, notes: 'Upheld on appeal review.' },
                              'Upheld penalty on appeal.'
                            )
                          }
                          className={DORMEX_TOKENS.buttons.secondary}
                        >
                          Uphold
                        </button>
                      </>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* CREATE POLICY DRAFT DRAWER */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Create Institutional Policy Draft"
        description="Drafts enter DRAFT state and require validation, approval, and activation before taking effect."
      >
        <form onSubmit={handleCreateDraft} className="space-y-4">
          <FormField label="Policy Domain" required>
            <select
              value={draftDomain}
              onChange={(e) => {
                const next = e.target.value as InstitutionalPolicyDomain;
                setDraftDomain(next);
                setDraftFamilyKey(`${next.toLowerCase()}_primary`);
              }}
              className={DORMEX_TOKENS.inputs.base}
            >
              <option value="ALLOCATION_PRIORITY">Allocation &amp; Priority</option>
              <option value="PENALTY_DISCIPLINARY">Penalty &amp; Disciplinary</option>
              <option value="CAPACITY_RESOURCE">Capacity &amp; Resource</option>
              <option value="WORKFLOW">Workflow</option>
            </select>
          </FormField>

          <FormField label="Policy Family Key" required helperText="Versions in the same family increment automatically (v1, v2, v3...).">
            <input
              type="text"
              required
              value={draftFamilyKey}
              onChange={(e) => setDraftFamilyKey(e.target.value)}
              className={DORMEX_TOKENS.inputs.base}
            />
          </FormField>

          <FormField label="Policy Title" required>
            <input
              type="text"
              required
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              className={DORMEX_TOKENS.inputs.base}
            />
          </FormField>

          <FormField label="Description">
            <textarea
              rows={2}
              value={draftDescription}
              onChange={(e) => setDraftDescription(e.target.value)}
              className={DORMEX_TOKENS.inputs.base}
            />
          </FormField>

          {draftDomain === 'ALLOCATION_PRIORITY' && (
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <FormField label="Prioritization Strategy" required>
                <select
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value as PrioritizationStrategy)}
                  className={DORMEX_TOKENS.inputs.base}
                >
                  <option value="WEIGHTED_SCORING">Weighted Scoring</option>
                  <option value="LEXICOGRAPHIC">Lexicographic</option>
                  <option value="CATEGORY_BASED">Category-Based</option>
                  <option value="RULE_BASED">Rule-Based</option>
                  <option value="HYBRID">Hybrid (Priority Tier + Weighted)</option>
                </select>
              </FormField>

              <div className="grid grid-cols-3 gap-2">
                <FormField label="Max Admissions">
                  <input
                    type="number"
                    min={1}
                    value={maxAdmissions}
                    onChange={(e) => setMaxAdmissions(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Reserved %">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={reservedPercent}
                    onChange={(e) => setReservedPercent(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="General %">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={generalPercent}
                    onChange={(e) => setGeneralPercent(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <FormField label="Academic Year Weight">
                  <input
                    type="number"
                    value={academicYearWeight}
                    onChange={(e) => setAcademicYearWeight(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Merit Score Weight">
                  <input
                    type="number"
                    value={meritWeight}
                    onChange={(e) => setMeritWeight(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Distance (100km) Weight">
                  <input
                    type="number"
                    value={distanceWeight}
                    onChange={(e) => setDistanceWeight(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Priority Category Weight">
                  <input
                    type="number"
                    value={categoryWeight}
                    onChange={(e) => setCategoryWeight(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <FormField label="Priority Cat Code">
                  <input
                    type="text"
                    value={catCode}
                    onChange={(e) => setCatCode(e.target.value)}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Category Label">
                  <input
                    type="text"
                    value={catLabel}
                    onChange={(e) => setCatLabel(e.target.value)}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Quota Seats">
                  <input
                    type="number"
                    min={0}
                    value={catQuota}
                    onChange={(e) => setCatQuota(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
              </div>

              <div className="flex flex-wrap gap-4 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requireVerifiedDocs}
                    onChange={(e) => setRequireVerifiedDocs(e.target.checked)}
                  />
                  <span>Require verified documents</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requireFeeClearance}
                    onChange={(e) => setRequireFeeClearance(e.target.checked)}
                  />
                  <span>Require fee clearance</span>
                </label>
              </div>
            </div>
          )}

          {draftDomain === 'PENALTY_DISCIPLINARY' && (
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="grid grid-cols-2 gap-2">
                <FormField label="Violation Code">
                  <input
                    type="text"
                    value={violationCode}
                    onChange={(e) => setViolationCode(e.target.value)}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Severity">
                  <select
                    value={violationSeverity}
                    onChange={(e) =>
                      setViolationSeverity(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL')
                    }
                    className={DORMEX_TOKENS.inputs.base}
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                    <option value="CRITICAL">Critical</option>
                  </select>
                </FormField>
              </div>
              <FormField label="Violation Description">
                <input
                  type="text"
                  value={violationLabel}
                  onChange={(e) => setViolationLabel(e.target.value)}
                  className={DORMEX_TOKENS.inputs.base}
                />
              </FormField>
              <div className="grid grid-cols-2 gap-2">
                <FormField label="Monetary Fine">
                  <input
                    type="number"
                    min={0}
                    value={fineAmount}
                    onChange={(e) => setFineAmount(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
                <FormField label="Appeal Window (Days)">
                  <input
                    type="number"
                    min={1}
                    value={appealWindowDays}
                    onChange={(e) => setAppealWindowDays(Number(e.target.value))}
                    className={DORMEX_TOKENS.inputs.base}
                  />
                </FormField>
              </div>
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={impactsAllocation}
                  onChange={(e) => setImpactsAllocation(e.target.checked)}
                />
                <span>Impacts allocation eligibility (requires human approval &amp; evidence)</span>
              </label>
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className={DORMEX_TOKENS.buttons.secondary}
            >
              Cancel
            </button>
            <button type="submit" className={DORMEX_TOKENS.buttons.accent}>
              Save Draft Policy
            </button>
          </div>
        </form>
      </Drawer>
    </div>
  );
};
