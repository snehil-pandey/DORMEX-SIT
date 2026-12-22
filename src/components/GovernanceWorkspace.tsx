/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Institutional Governance Control Center (Staff-Scoped):
 * 1. Authorized Search & Named Views (ReusableFilterBar)
 * 2. Resource Ownership, Visibility, Availability, Assignments, Sharing & Lifecycle Impact
 * 3. Hierarchical Policy Inheritance & Override Lineage
 * 4. Temporary Authority Delegations (Subset, Non-Circular, Time-Bound)
 * 5. Formal Handover Acceptance, Support Access Approvals & Separated Operational Notices
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  PolicyDefinitionNode,
  PolicyScopeLevel,
  ResourceAssignmentRecord,
  ResourceGovernanceRecord,
  ResourceSharingAgreement,
  ResourceVisibilityPolicy,
  SupportAccessGrant,
  TemporaryDelegationRecord,
  TenantBrandingConfig,
} from '../domain/types';
import { ReusableFilterBar } from './ReusableFilterBar';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  GitBranch,
  KeyRound,
  Lock,
  Search,
  Send,
  ShieldCheck,
  Users,
} from 'lucide-react';

interface GovernanceWorkspaceProps {
  state: PlatformStateSnapshot;
  tenant: TenantBrandingConfig;
  currentUser: PlatformUser;
  csrfToken?: string;
  onRefreshState?: () => Promise<void> | void;
}

interface EffectivePolicyResult {
  policyKey: string;
  effectiveValue: string | number | boolean;
  sourceScopeLevel: PolicyScopeLevel;
  sourceTargetId: string;
  inherited: boolean;
  overridden: boolean;
  immutableSecurityInvariant: boolean;
  conflictResolution: string;
}

const VISIBILITY_OPTIONS: Array<{ value: ResourceVisibilityPolicy; label: string }> = [
  { value: 'INSTITUTION_WIDE', label: 'Institution-wide' },
  { value: 'CAMPUS_WIDE', label: 'Campus-wide' },
  { value: 'ORG_UNIT_ONLY', label: 'Organizational unit only' },
  { value: 'BUILDING_ASSIGNMENT_ONLY', label: 'Building assignment only' },
  { value: 'ROLE_RESTRICTED', label: 'Role-restricted' },
  { value: 'EXPLICITLY_SHARED', label: 'Explicitly shared' },
  { value: 'PRIVATE_ADMINISTRATIVE', label: 'Private administrative' },
  { value: 'PUBLIC_DISCOVERABLE', label: 'Publicly discoverable' },
];

export const GovernanceWorkspace: React.FC<GovernanceWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  csrfToken,
  onRefreshState,
}) => {
  const [section, setSection] = useState<'QUERY' | 'RESOURCES' | 'POLICIES' | 'DELEGATIONS' | 'HANDOVER'>('QUERY');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Resource Governance & Impact state
  const tenantBuildings = state.buildings.filter((b) => b.tenantId === tenant.tenantId);
  const tenantStaff = state.users.filter(
    (u) => u.tenantId === tenant.tenantId && u.active && u.canonicalRole !== 'STUDENT' && u.id !== currentUser.id
  );
  const [selectedBuildingId, setSelectedBuildingId] = useState(tenantBuildings[0]?.id || '');
  const [visPolicy, setVisPolicy] = useState<ResourceVisibilityPolicy>('INSTITUTION_WIDE');
  const [availabilityState, setAvailabilityState] =
    useState<ResourceGovernanceRecord['availability']['state']>('AVAILABLE');
  const [restrictedToStaffOnly, setRestrictedToStaffOnly] = useState(false);
  const [reservedFlag, setReservedFlag] = useState(false);
  const [reservedCategories, setReservedCategories] = useState('');
  const [exclusivityMode, setExclusivityMode] =
    useState<ResourceGovernanceRecord['exclusivity']['mode']>('EXCLUSIVE_INSTITUTION');
  const [currentGovVersion, setCurrentGovVersion] = useState<number | undefined>(undefined);
  const [impactSummary, setImpactSummary] = useState<{
    hasBlockingImpacts: boolean;
    activeOccupants: Array<{ fullName: string; roomNumber: string }>;
    assignedStaff: Array<{ name: string; role: string }>;
    activeSharingAgreementsCount: number;
  } | null>(null);

  // Resource Assignment form
  const [assignments, setAssignments] = useState<ResourceAssignmentRecord[]>([]);
  const [sharingAgreements, setSharingAgreements] = useState<ResourceSharingAgreement[]>([]);
  const [assignTargetUserId, setAssignTargetUserId] = useState(tenantStaff[0]?.id || '');
  const [assignEndDate, setAssignEndDate] = useState('');

  // Policy Inheritance state
  const [policies, setPolicies] = useState<PolicyDefinitionNode[]>([]);
  const [effectivePolicies, setEffectivePolicies] = useState<EffectivePolicyResult[]>([]);
  const [policyScope, setPolicyScope] = useState<PolicyScopeLevel>('INSTITUTION');
  const [policyKey, setPolicyKey] = useState('allocation.quietHoursStart');
  const [policyValue, setPolicyValue] = useState('22:30');
  const [policyOverridable, setPolicyOverridable] = useState(true);

  // Temporary Delegations state
  const [delegations, setDelegations] = useState<TemporaryDelegationRecord[]>([]);
  const [delegateUserId, setDelegateUserId] = useState(tenantStaff[0]?.id || '');
  const [delegatePerm, setDelegatePerm] = useState<PermissionKey>('complaint:manage');
  const [delegateHours, setDelegateHours] = useState(24);
  const [delegateReason, setDelegateReason] = useState('');

  // Handover, Support Access & Operational Notices
  const [supportGrants, setSupportGrants] = useState<SupportAccessGrant[]>([]);
  const [handoverNotes, setHandoverNotes] = useState('');
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeMessage, setNoticeMessage] = useState('');

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    }),
    [csrfToken]
  );

  const loadGovernanceData = useCallback(async () => {
    try {
      const [asgnRes, shareRes, polRes, delRes, supRes] = await Promise.all([
        fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/assignments`, { credentials: 'same-origin' }),
        fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/sharing-agreements`, { credentials: 'same-origin' }),
        fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/policies`, { credentials: 'same-origin' }),
        fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/delegations`, { credentials: 'same-origin' }),
        currentUser.canonicalRole === 'CHIEF_WARDEN'
          ? fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/support-access`, { credentials: 'same-origin' })
          : Promise.resolve(null),
      ]);
      if (asgnRes.ok) {
        const d = (await asgnRes.json()) as { assignments?: ResourceAssignmentRecord[] };
        setAssignments(d.assignments || []);
      }
      if (shareRes.ok) {
        const d = (await shareRes.json()) as { agreements?: ResourceSharingAgreement[] };
        setSharingAgreements(d.agreements || []);
      }
      if (polRes.ok) {
        const d = (await polRes.json()) as { policies?: PolicyDefinitionNode[] };
        setPolicies(d.policies || []);
      }
      if (delRes.ok) {
        const d = (await delRes.json()) as { delegations?: TemporaryDelegationRecord[] };
        setDelegations(d.delegations || []);
      }
      if (supRes && supRes.ok) {
        const d = (await supRes.json()) as { grants?: SupportAccessGrant[] };
        setSupportGrants(d.grants || []);
      }

      // Resolve effective policies for institution (+ selected building if present)
      const chain = selectedBuildingId
        ? [{ scopeLevel: 'BUILDING', targetId: selectedBuildingId }]
        : [];
      const effRes = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/policies/resolve`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: headers(),
          body: JSON.stringify({ chain }),
        }
      );
      if (effRes.ok) {
        const effData = (await effRes.json()) as { effectivePolicies?: EffectivePolicyResult[] };
        setEffectivePolicies(effData.effectivePolicies || []);
      }
    } catch {
      // Handled per action
    }
  }, [tenant.tenantId, currentUser.canonicalRole, selectedBuildingId, headers]);

  useEffect(() => {
    void loadGovernanceData();
  }, [loadGovernanceData]);

  useEffect(() => {
    if (!selectedBuildingId) return;
    const loadSelectedBuildingGov = async () => {
      const [govRes, impRes] = await Promise.all([
        fetch(
          `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/resources/BUILDING/${encodeURIComponent(selectedBuildingId)}/governance`,
          { credentials: 'same-origin' }
        ),
        fetch(
          `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/resources/BUILDING/${encodeURIComponent(selectedBuildingId)}/impact`,
          { credentials: 'same-origin' }
        ),
      ]);
      if (govRes.ok) {
        const d = (await govRes.json()) as { governance?: ResourceGovernanceRecord };
        if (d.governance) {
          setVisPolicy(d.governance.visibility.policy);
          setAvailabilityState(d.governance.availability.state);
          setRestrictedToStaffOnly(d.governance.access.restrictedToStaffOnly);
          setReservedFlag(d.governance.reservation.reserved);
          setReservedCategories(d.governance.reservation.eligibleCategories.join(', '));
          setExclusivityMode(d.governance.exclusivity.mode);
          setCurrentGovVersion(d.governance.version);
        }
      }
      if (impRes.ok) {
        const d = (await impRes.json()) as { impact?: typeof impactSummary };
        setImpactSummary(d.impact || null);
      }
    };
    void loadSelectedBuildingGov();
  }, [selectedBuildingId, tenant.tenantId]);

  const handleSaveResourceGovernance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBuildingId) return;
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/resources/BUILDING/${encodeURIComponent(selectedBuildingId)}/governance`,
      {
        method: 'PUT',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({
          expectedVersion: currentGovVersion,
          visibility: { policy: visPolicy },
          availability: { state: availabilityState },
          access: { restrictedToStaffOnly },
          reservation: {
            reserved: reservedFlag,
            eligibleCategories: reservedCategories
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          },
          exclusivity: {
            mode: exclusivityMode,
            allowCrossTenantSharing: exclusivityMode === 'SHARED_CONTROLLED',
          },
        }),
      }
    );
    const data = (await res.json()) as { governance?: ResourceGovernanceRecord; message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Could not update resource governance.' });
      return;
    }
    setCurrentGovVersion(data.governance?.version);
    setBanner({ type: 'ok', text: `Saved independent governance settings (v${data.governance?.version}).` });
    await onRefreshState?.();
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBuildingId || !assignTargetUserId) return;
    const targetUser = tenantStaff.find((u) => u.id === assignTargetUserId);
    setBanner(null);
    const res = await fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/assignments`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: headers(),
      body: JSON.stringify({
        resourceType: 'BUILDING',
        resourceId: selectedBuildingId,
        receivingEntityType: 'USER',
        receivingEntityId: assignTargetUserId,
        receivingEntityName: targetUser?.name || assignTargetUserId,
        effectiveEnd: assignEndDate ? new Date(assignEndDate).toISOString() : null,
      }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Assignment failed.' });
      return;
    }
    setBanner({ type: 'ok', text: `Assigned resource to ${targetUser?.name || assignTargetUserId}.` });
    await loadGovernanceData();
  };

  const handleRevokeAssignment = async (assignmentId: string) => {
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/assignments/${encodeURIComponent(assignmentId)}/revoke`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({ reason: 'Revoked from Institutional Governance Workspace.' }),
      }
    );
    if (!res.ok) {
      const d = (await res.json()) as { message?: string };
      setBanner({ type: 'err', text: d.message || 'Could not revoke assignment.' });
      return;
    }
    setBanner({ type: 'ok', text: 'Resource assignment revoked and access invalidated immediately.' });
    await loadGovernanceData();
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const targetId = policyScope === 'BUILDING' && selectedBuildingId ? selectedBuildingId : tenant.tenantId;
    const res = await fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/policies`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: headers(),
      body: JSON.stringify({
        scopeLevel: policyScope,
        targetId,
        policyKey,
        value: policyValue,
        overridable: policyOverridable,
      }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Policy update rejected.' });
      return;
    }
    setBanner({ type: 'ok', text: `Saved policy '${policyKey}' at ${policyScope} level.` });
    await loadGovernanceData();
  };

  const handleCreateDelegation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!delegateUserId) return;
    setBanner(null);
    const effectiveEnd = new Date(Date.now() + Math.max(1, delegateHours) * 3600_000).toISOString();
    const res = await fetch(`/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/delegations`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: headers(),
      body: JSON.stringify({
        delegateUserId,
        grantedPermissions: [delegatePerm],
        scopeType: selectedBuildingId ? 'BUILDING' : 'INSTITUTION',
        scopeTargetId: selectedBuildingId || null,
        reason: delegateReason || 'Temporary operational coverage.',
        effectiveEnd,
      }),
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Could not grant temporary delegation.' });
      return;
    }
    setDelegateReason('');
    setBanner({ type: 'ok', text: `Time-limited delegation granted for ${delegateHours} hours.` });
    await loadGovernanceData();
  };

  const handleRevokeDelegation = async (delegationId: string) => {
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/delegations/${encodeURIComponent(delegationId)}/revoke`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({ reason: 'Revoked by administrator.' }),
      }
    );
    if (!res.ok) {
      setBanner({ type: 'err', text: 'Failed to revoke delegation.' });
      return;
    }
    setBanner({ type: 'ok', text: 'Temporary delegation revoked immediately.' });
    await loadGovernanceData();
  };

  const handleAcceptHandover = async () => {
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/handover/accept`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({ notes: handoverNotes }),
      }
    );
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Handover acceptance failed.' });
      return;
    }
    setBanner({
      type: 'ok',
      text: 'Formal handover accepted. Institutional administrative authority is now active and developer provisioning authority is revoked.',
    });
    await onRefreshState?.();
  };

  const handleDecideSupportGrant = async (
    grantId: string,
    decision: 'APPROVED' | 'REJECTED' | 'REVOKED'
  ) => {
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/support-access/${encodeURIComponent(grantId)}/decide`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({ decision, durationMinutes: 60 }),
      }
    );
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setBanner({ type: 'err', text: data.message || 'Support access decision failed.' });
      return;
    }
    setBanner({ type: 'ok', text: `Support access grant marked ${decision}.` });
    await loadGovernanceData();
  };

  const handleSendOperationalNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noticeTitle.trim() || !noticeMessage.trim()) return;
    setBanner(null);
    const res = await fetch(
      `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/notifications/operational`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(),
        body: JSON.stringify({
          recipientRole: 'ALL',
          title: noticeTitle.trim(),
          message: noticeMessage.trim(),
        }),
      }
    );
    if (!res.ok) {
      setBanner({ type: 'err', text: 'Could not dispatch institutional operational notice.' });
      return;
    }
    setNoticeTitle('');
    setNoticeMessage('');
    setBanner({ type: 'ok', text: 'Institutional operational notice dispatched.' });
    await onRefreshState?.();
  };

  return (
    <div className="space-y-5">
      {/* Pending Handover Banner if institution awaits acceptance */}
      {tenant.lifecycleState === 'HANDOVER_PENDING' && (
        <div className="p-4 border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-amber-950 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              <span>Formal Developer-to-Institution Handover Pending Acceptance</span>
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Platform provisioning passed all 10 validation checks. Accepting transfers institutional ownership to your Staff and revokes developer provisioning-only authority.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSection('HANDOVER')}
            className="px-4 py-2 bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            Review &amp; Accept Handover
          </button>
        </div>
      )}

      {/* Clean Segmented Sub-Navigation */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
        {[
          { id: 'QUERY', label: 'Search & Saved Views', icon: Search },
          { id: 'RESOURCES', label: 'Ownership, Visibility & Sharing', icon: Eye },
          { id: 'POLICIES', label: 'Policy Inheritance', icon: GitBranch },
          { id: 'DELEGATIONS', label: 'Temporary Delegations', icon: Clock },
          { id: 'HANDOVER', label: 'Handover & Support Access', icon: ShieldCheck },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id as typeof section)}
              className={`px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-white dark:bg-slate-950 text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {banner && (
        <div
          className={`px-4 py-3 text-xs border ${
            banner.type === 'ok'
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
              : 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* 1. REUSABLE FILTERING & NAMED VIEWS */}
      {section === 'QUERY' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-950 dark:text-white">
                Authorized Resource Search &amp; Saved Views
              </h2>
              <p className="text-xs text-slate-500">
                Server-validated allowlisted filters with tenant and permission boundaries applied before aggregate counts.
              </p>
            </div>
          </div>
          <ReusableFilterBar
            tenantId={tenant.tenantId}
            csrfToken={csrfToken}
            actorRole={currentUser.canonicalRole}
          />
        </div>
      )}

      {/* 2. INDEPENDENT RESOURCE OWNERSHIP, VISIBILITY, ASSIGNMENT & SHARING */}
      {section === 'RESOURCES' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <div className="border-b border-slate-200 dark:border-slate-800 pb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-950 dark:text-white">
                  Independent Resource Governance Controls
                </h3>
                <p className="text-xs text-slate-500">
                  Ownership, visibility, access, availability, reservation, and exclusivity are modeled independently.
                </p>
              </div>
              <select
                value={selectedBuildingId}
                onChange={(e) => setSelectedBuildingId(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {tenantBuildings.length === 0 ? (
                  <option value="">No buildings initialized</option>
                ) : (
                  tenantBuildings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code}) · {b.lifecycleState}
                    </option>
                  ))
                )}
              </select>
            </div>

            {selectedBuildingId ? (
              <form onSubmit={handleSaveResourceGovernance} className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                      Visibility Policy (Discoverability)
                    </label>
                    <select
                      value={visPolicy}
                      onChange={(e) => setVisPolicy(e.target.value as ResourceVisibilityPolicy)}
                      className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      {VISIBILITY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                      Availability State
                    </label>
                    <select
                      value={availabilityState}
                      onChange={(e) =>
                        setAvailabilityState(
                          e.target.value as ResourceGovernanceRecord['availability']['state']
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="AVAILABLE">Available</option>
                      <option value="TEMPORARILY_UNAVAILABLE">Temporarily Unavailable</option>
                      <option value="MAINTENANCE">Under Maintenance</option>
                      <option value="RESTRICTED">Restricted</option>
                      <option value="RETIRED">Retired</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                      Exclusivity &amp; Sharing Mode
                    </label>
                    <select
                      value={exclusivityMode}
                      onChange={(e) =>
                        setExclusivityMode(
                          e.target.value as ResourceGovernanceRecord['exclusivity']['mode']
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="EXCLUSIVE_INSTITUTION">Exclusively Owned by Institution</option>
                      <option value="EXCLUSIVE_UNIT">Exclusive to Organizational Unit</option>
                      <option value="SHARED_CONTROLLED">Controlled Inter-Institutional Sharing</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                      Reservation Eligible Categories (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={reservedCategories}
                      onChange={(e) => setReservedCategories(e.target.value)}
                      placeholder="e.g. ACCESSIBILITY_PRIORITY, INTERNATIONAL"
                      className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-6">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={restrictedToStaffOnly}
                      onChange={(e) => setRestrictedToStaffOnly(e.target.checked)}
                    />
                    <span>Restrict access to authorized Staff only</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reservedFlag}
                      onChange={(e) => setReservedFlag(e.target.checked)}
                    />
                    <span>Mark resource reserved for eligible categories</span>
                  </label>
                </div>

                {impactSummary && (
                  <div className="p-3 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-1">
                    <div className="font-medium text-slate-900 dark:text-white">
                      Deactivation Impact Preview
                    </div>
                    <div className="text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                      Active occupants: {impactSummary.activeOccupants.length} · Assigned staff:{' '}
                      {impactSummary.assignedStaff.length} · Active sharing agreements:{' '}
                      {impactSummary.activeSharingAgreementsCount} ·{' '}
                      {impactSummary.hasBlockingImpacts
                        ? 'Deactivation blocked until active dependencies are resolved'
                        : 'Clear for safe lifecycle transition'}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white font-semibold cursor-pointer"
                >
                  Save Resource Governance
                </button>
              </form>
            ) : (
              <p className="text-xs text-slate-500">
                Create a building in Floor Plans &amp; Buildings first to configure its independent governance dimensions.
              </p>
            )}
          </div>

          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3">
              Controlled Resource Assignments &amp; Sharing
            </h3>

            {tenantStaff.length > 0 && selectedBuildingId && (
              <form onSubmit={handleCreateAssignment} className="space-y-2.5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={assignTargetUserId}
                    onChange={(e) => setAssignTargetUserId(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {tenantStaff.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.canonicalRole})
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={assignEndDate}
                    onChange={(e) => setAssignEndDate(e.target.value)}
                    aria-label="Assignment end date"
                    className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  Assign Selected Building
                </button>
              </form>
            )}

            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {assignments.length === 0 ? (
                <div className="py-4 text-slate-500">No active resource assignments recorded.</div>
              ) : (
                assignments.map((a) => (
                  <div key={a.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-white">
                        {a.receivingEntityName} · {a.resourceType}:{a.resourceId}
                      </div>
                      <div className="text-slate-500 font-mono">
                        Status: {a.status} {a.effectiveEnd ? `· Ends ${new Date(a.effectiveEnd).toLocaleDateString()}` : '· Ongoing'}
                      </div>
                    </div>
                    {a.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => void handleRevokeAssignment(a.id)}
                        className="px-2.5 py-1 text-red-700 dark:text-red-400 border border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            {sharingAgreements.length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="font-medium text-slate-900 dark:text-white">
                  Inter-Institutional Sharing Agreements ({sharingAgreements.length})
                </div>
                {sharingAgreements.map((ag) => (
                  <div key={ag.id} className="p-2.5 border border-slate-200 dark:border-slate-800">
                    <div className="font-medium">{ag.agreementTitle}</div>
                    <div className="text-slate-500 font-mono">
                      {ag.resourceType}:{ag.resourceId} · {ag.status} · Ops: {ag.allowedOperations.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. HIERARCHICAL POLICY INHERITANCE */}
      {section === 'POLICIES' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3">
              Define or Override Hierarchical Policy
            </h3>
            <form onSubmit={handleSavePolicy} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                  Hierarchy Scope Level
                </label>
                <select
                  value={policyScope}
                  onChange={(e) => setPolicyScope(e.target.value as PolicyScopeLevel)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="INSTITUTION">Institution Default</option>
                  <option value="CAMPUS">Campus</option>
                  <option value="ORG_UNIT">Organizational Unit</option>
                  <option value="BUILDING">Building Override</option>
                  <option value="FLOOR">Floor Override</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                  Policy Key (security.* invariants are locked)
                </label>
                <input
                  type="text"
                  required
                  value={policyKey}
                  onChange={(e) => setPolicyKey(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                  Policy Value
                </label>
                <input
                  type="text"
                  required
                  value={policyValue}
                  onChange={(e) => setPolicyValue(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={policyOverridable}
                  onChange={(e) => setPolicyOverridable(e.target.checked)}
                />
                <span>Allow authorized child scopes to override</span>
              </label>
              <div>
                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white font-semibold cursor-pointer"
                >
                  Save Hierarchical Policy
                </button>
              </div>
            </form>
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3">
              Effective Inherited Policies &amp; Lineage ({effectivePolicies.length})
            </h3>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {effectivePolicies.map((ep) => (
                <div key={ep.policyKey} className="py-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-mono font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      {ep.immutableSecurityInvariant && <Lock className="w-3.5 h-3.5 text-slate-500" />}
                      <span>{ep.policyKey}</span>
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      Source: {ep.sourceScopeLevel} ·{' '}
                      {ep.immutableSecurityInvariant
                        ? 'Immutable Platform Security Invariant'
                        : ep.overridden
                          ? 'Overridden at child level'
                          : ep.inherited
                            ? 'Inherited from parent'
                            : 'Defined directly'}
                    </div>
                  </div>
                  <div className="font-mono font-semibold text-slate-900 dark:text-white">
                    {String(ep.effectiveValue)}
                  </div>
                </div>
              ))}
            </div>
            {policies.length > 0 && (
              <div className="text-[11px] text-slate-500 font-mono">
                Institutional policy definitions stored: {policies.length}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. TEMPORARY AUTHORITY DELEGATIONS */}
      {section === 'DELEGATIONS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3 flex items-center gap-2">
              <KeyRound className="w-4 h-4" />
              <span>Grant Time-Bound Delegation</span>
            </h3>
            {tenantStaff.length === 0 ? (
              <p className="text-xs text-slate-500">
                Register additional staff members in Organizational Structure to delegate temporary operational permissions.
              </p>
            ) : (
              <form onSubmit={handleCreateDelegation} className="space-y-3 text-xs">
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                    Receiving Staff Member
                  </label>
                  <select
                    value={delegateUserId}
                    onChange={(e) => setDelegateUserId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {tenantStaff.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.canonicalRole})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                    Delegated Permission (bounded by your own authority)
                  </label>
                  <select
                    value={delegatePerm}
                    onChange={(e) => setDelegatePerm(e.target.value as PermissionKey)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="complaint:manage">complaint:manage</option>
                    <option value="application:verify_documents">application:verify_documents</option>
                    <option value="room_change:approve">room_change:approve</option>
                    <option value="floorplan:edit_draft">floorplan:edit_draft</option>
                    <option value="key:dispatch">key:dispatch</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                    Duration (hours before automatic expiry)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={delegateHours}
                    onChange={(e) => setDelegateHours(Number(e.target.value))}
                    className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 font-medium mb-1">
                    Operational Reason
                  </label>
                  <input
                    type="text"
                    required
                    value={delegateReason}
                    onChange={(e) => setDelegateReason(e.target.value)}
                    placeholder="e.g. Warden leave coverage for North Hall"
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white font-semibold cursor-pointer"
                >
                  Create Time-Limited Delegation
                </button>
              </form>
            )}
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3">
              Active &amp; Historical Delegations ({delegations.length})
            </h3>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {delegations.length === 0 ? (
                <div className="py-4 text-slate-500">No temporary delegations active.</div>
              ) : (
                delegations.map((d) => {
                  const expired = new Date(d.effectiveEnd).getTime() <= Date.now();
                  return (
                    <div key={d.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-medium text-slate-900 dark:text-white">
                          {d.delegatorName} → {d.delegateName}
                        </div>
                        <div className="font-mono text-slate-600 dark:text-slate-400 mt-0.5">
                          [{d.grantedPermissions.join(', ')}] · {expired && d.status === 'ACTIVE' ? 'EXPIRED' : d.status} ·
                          Expires {new Date(d.effectiveEnd).toLocaleString()}
                        </div>
                        <div className="text-slate-500 mt-0.5">{d.reason}</div>
                      </div>
                      {d.status === 'ACTIVE' && !expired && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeDelegation(d.id)}
                          className="px-2.5 py-1 text-red-700 dark:text-red-400 border border-red-300 dark:border-red-800 cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. FORMAL HANDOVER, SUPPORT ACCESS GRANTS & INSTITUTIONAL NOTIFICATIONS */}
      {section === 'HANDOVER' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3">
              Institutional Ownership &amp; Handover Status
            </h3>
            <div className="text-xs space-y-2">
              <div className="font-mono">
                Lifecycle: <strong>{tenant.lifecycleState}</strong> · Handover:{' '}
                <strong>{tenant.handoverStatus || 'HANDED_OVER'}</strong>
              </div>
              {tenant.appliedTemplateId && (
                <div className="font-mono text-slate-500">
                  Initialized from template {tenant.appliedTemplateId} (v{tenant.appliedTemplateVersion || 1})
                </div>
              )}
              {tenant.lifecycleState === 'HANDOVER_PENDING' && (
                <div className="pt-2 space-y-2">
                  <input
                    type="text"
                    value={handoverNotes}
                    onChange={(e) => setHandoverNotes(e.target.value)}
                    placeholder="Acceptance note (optional)"
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAcceptHandover()}
                    className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Accept Handover &amp; Revoke Developer Provisioning Authority</span>
                  </button>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="font-semibold text-slate-900 dark:text-white">
                Developer Support Access Requests ({supportGrants.length})
              </div>
              <p className="text-slate-500">
                Developers cannot inspect institution diagnostics without an explicit, time-limited approval grant from your Staff.
              </p>
              {supportGrants.length === 0 ? (
                <div className="text-slate-500 py-2">No developer support access requests recorded.</div>
              ) : (
                supportGrants.map((g) => (
                  <div key={g.id} className="p-3 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">
                        {g.requestedByDeveloperName} · {g.scope}
                      </span>
                      <span className="font-mono text-slate-500">{g.status}</span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">{g.purpose}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      Expires: {new Date(g.expiresAt).toLocaleString()}
                    </div>
                    <div className="flex items-center gap-2">
                      {g.status === 'REQUESTED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleDecideSupportGrant(g.id, 'APPROVED')}
                            className="px-2.5 py-1 bg-emerald-700 text-white font-medium cursor-pointer"
                          >
                            Approve (60 min)
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDecideSupportGrant(g.id, 'REJECTED')}
                            className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 cursor-pointer"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {g.status === 'APPROVED' && (
                        <button
                          type="button"
                          onClick={() => void handleDecideSupportGrant(g.id, 'REVOKED')}
                          className="px-2.5 py-1 text-red-700 border border-red-300 cursor-pointer"
                        >
                          Revoke Immediately
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-6 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-950 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-3 flex items-center gap-2">
              <Send className="w-4 h-4" />
              <span>Institutional Operational Notification Channel</span>
            </h3>
            <p className="text-xs text-slate-500">
              Operational notices sent here stay strictly inside {tenant.institutionName} and are separated from platform developer notices.
            </p>
            <form onSubmit={handleSendOperationalNotice} className="space-y-3 text-xs">
              <input
                type="text"
                required
                value={noticeTitle}
                onChange={(e) => setNoticeTitle(e.target.value)}
                placeholder="Operational notice headline"
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <textarea
                required
                rows={3}
                value={noticeMessage}
                onChange={(e) => setNoticeMessage(e.target.value)}
                placeholder="Write operational guidance for students and staff..."
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <button
                type="submit"
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white font-semibold cursor-pointer"
              >
                Dispatch Institutional Notice
              </button>
            </form>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                <span>Handover History ({(tenant.handoverHistory || []).length})</span>
              </div>
              {(tenant.handoverHistory || []).length === 0 ? (
                <div className="text-slate-500">Provisioned directly into operational governance.</div>
              ) : (
                (tenant.handoverHistory || []).map((h) => (
                  <div key={h.id} className="p-2.5 border border-slate-200 dark:border-slate-800 font-mono text-[11px]">
                    <div>
                      {h.fromState} → {h.toState} ({h.status})
                    </div>
                    <div className="text-slate-500">{h.notes}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
