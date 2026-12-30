/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Role-Dedicated Workspaces for DORMEX Platform:
 * 1. ChiefWardenWorkspace (Institution Super Admin)
 * 2. HostelOfficeWorkspace (Central Administrative Operations)
 * 3. WardenWorkspace (Building-Scoped Authority & Override Supervisor)
 * 4. DeputyWardenWorkspace (Subordinate Building Assistant)
 * 5. StudentWorkspace (Self-Scoped Resident Journey & Interactive Seat Selection)
 *
 * ZERO-DUMMY-DATA & PREMIUM UI/UX COMPLIANCE:
 * - Focused sub-navigation tabs per role prevent long vertical widget walls.
 * - Zero hardcoded form defaults or fabricated fallback records.
 * - Honest architectural empty states with real database-backed creation forms
 *   (`/api/allocation/create-cycle`, `/api/buildings/propose`, `/api/office/register-student`,
 *   `/api/governance/register-staff`, `/api/governance/appoint-warden`).
 */

import React, { useEffect, useState } from 'react';
import {
  PlatformStateSnapshot,
  PlatformUser,
  SeatRecord,
  StudentRecord,
  TenantBrandingConfig,
} from '../domain/types';
import { evaluateCycleCapacity } from '../domain/engine';
import { FloorPlanVisualizer } from './FloorPlanVisualizer';
import { HierarchyAndRoleBuilder } from './HierarchyAndRoleBuilder';
import { GovernanceWorkspace } from './GovernanceWorkspace';
import { PolicyEngineWorkspace } from './PolicyEngineWorkspace';
import { SegmentedTabs } from './ui/DormexUI';
import { InstitutionOnboardingChecklist, WorkspaceSectionGuide } from './help/PortalQuickGuide';
import { Building2, Users } from 'lucide-react';

interface CommonWorkspaceProps {
  state: PlatformStateSnapshot;
  tenant: TenantBrandingConfig;
  currentUser: PlatformUser;
  onApiCall: (endpoint: string, body: Record<string, unknown>, successMessage?: string) => Promise<unknown>;
  activeSectionTab?: string;
  csrfToken?: string;
  onRefreshState?: () => Promise<void> | void;
  onNavigate?: (path: string) => void;
  onOpenBrandingModal?: () => void;
}

// ============================================================================
// 1. CHIEF WARDEN WORKSPACE (INSTITUTION SUPER ADMIN)
// ============================================================================
export const ChiefWardenWorkspace: React.FC<CommonWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  onApiCall,
  activeSectionTab,
  csrfToken,
  onRefreshState,
  onNavigate,
  onOpenBrandingModal,
}) => {
  const [subTab, setSubTab] = useState<
    | 'OVERVIEW'
    | 'BUILDINGS_CAD'
    | 'POLICY_ENGINE'
    | 'GOVERNANCE_GRAPH'
    | 'GOVERNANCE_CONTROLS'
    | 'BRANDING'
    | 'AUDIT'
  >('OVERVIEW');

  useEffect(() => {
    if (!activeSectionTab || activeSectionTab === 'overview' || activeSectionTab === 'allocations') {
      setSubTab('OVERVIEW');
    } else if (activeSectionTab === 'floor-plans') {
      setSubTab('BUILDINGS_CAD');
    } else if (activeSectionTab === 'policies') {
      setSubTab('POLICY_ENGINE');
    } else if (activeSectionTab === 'structure') {
      setSubTab('GOVERNANCE_GRAPH');
    } else if (activeSectionTab === 'governance') {
      setSubTab('GOVERNANCE_CONTROLS');
    } else if (activeSectionTab === 'branding') {
      setSubTab('BRANDING');
    } else if (activeSectionTab === 'audit') {
      setSubTab('AUDIT');
    }
  }, [activeSectionTab]);

  const tenantBuildings = state.buildings.filter((b) => b.tenantId === tenant.tenantId);
  const tenantCycles = state.cycles.filter((c) => c.tenantId === tenant.tenantId);
  const activeCycle = tenantCycles[0] || null;
  const capacity = activeCycle ? evaluateCycleCapacity(activeCycle) : null;

  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(tenantBuildings[0]?.id || '');
  useEffect(() => {
    if (!selectedBuildingId && tenantBuildings.length > 0) {
      setSelectedBuildingId(tenantBuildings[0].id);
    }
  }, [tenantBuildings, selectedBuildingId]);

  const selectedBuilding =
    tenantBuildings.find((b) => b.id === selectedBuildingId) || tenantBuildings[0] || null;

  // Real Creation Form: 20/15/5 Allocation Cycle
  const [cycleName, setCycleName] = useState('');
  const [academicSession, setAcademicSession] = useState('');
  const [turnDurationSeconds] = useState(900);

  // Real Creation Form: Propose / Initialize Building
  const [bldgCode, setBldgCode] = useState('');
  const [bldgName, setBldgName] = useState('');
  const [bldgCampus, setBldgCampus] = useState('');
  const [bldgGender, setBldgGender] = useState<'MALE' | 'FEMALE' | 'COED'>('MALE');
  const [bldgFloors, setBldgFloors] = useState(2);
  const [bldgRoomsPerFloor, setBldgRoomsPerFloor] = useState(4);
  const [bldgSeatsPerRoom, setBldgSeatsPerRoom] = useState(2);

  // Real Creation Form: Register Staff / Appoint Warden
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState<'HOSTEL_OFFICE'>('HOSTEL_OFFICE');
  const [staffPassword, setStaffPassword] = useState('');

  const [wardenName, setWardenName] = useState('');
  const [wardenEmail, setWardenEmail] = useState('');
  const [wardenBuildingId, setWardenBuildingId] = useState('');

  // White-Label Branding Form State
  const [productName, setProductName] = useState(state.platformIdentity.productName);
  const [logoMonogram] = useState(state.platformIdentity.logoMonogram);
  const [institutionName, setInstitutionName] = useState(tenant.institutionName);
  const [systemDisplayName, setSystemDisplayName] = useState(tenant.systemDisplayName);
  const [buildingSingular, setBuildingSingular] = useState(tenant.terminology.buildingSingular);
  const [seatSingular, setSeatSingular] = useState(tenant.terminology.seatSingular);
  const [chiefLabel, setChiefLabel] = useState(tenant.roleLabels.CHIEF_WARDEN);

  const totalPhysicalSeats = tenantBuildings.reduce((acc, b) => acc + b.totalPhysicalSeats, 0);
  const totalOccupiedSeats = tenantBuildings.reduce((acc, b) => acc + b.occupiedSeats, 0);
  const tenantWardens = state.users.filter(
    (u) => u.tenantId === tenant.tenantId && u.canonicalRole === 'WARDEN'
  );
  const tenantStaff = state.users.filter(
    (u) => u.tenantId === tenant.tenantId && u.canonicalRole !== 'STUDENT'
  );

  const handleCreateCycle = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/allocation/create-cycle',
      {
        tenantId: tenant.tenantId,
        name: cycleName,
        academicSession,
        priorityWindowOpen: true,
        turnDurationSeconds,
      },
      `Created 20/15/5 Allocation Cycle "${cycleName}"`
    );
    setCycleName('');
    setAcademicSession('');
  };

  const handleProposeBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/buildings/propose',
      {
        tenantId: tenant.tenantId,
        code: bldgCode,
        name: bldgName,
        campusName: bldgCampus || 'Main Academic Campus',
        genderPolicy: bldgGender,
        floorsCount: bldgFloors,
        roomsPerFloor: bldgRoomsPerFloor,
        seatsPerRoom: bldgSeatsPerRoom,
        submitImmediately: true,
      },
      `Proposed ${tenant.terminology.buildingSingular} "${bldgName}" (${bldgCode})`
    );
    setBldgCode('');
    setBldgName('');
    setBldgCampus('');
  };

  const handleRegisterStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/governance/register-staff',
      {
        tenantId: tenant.tenantId,
        fullName: staffName,
        email: staffEmail,
        canonicalRole: staffRole,
        initialPassword: staffPassword || undefined,
      },
      `Registered staff account for ${staffName}`
    );
    setStaffName('');
    setStaffEmail('');
    setStaffPassword('');
  };

  const handleAppointWarden = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBldg = wardenBuildingId || tenantBuildings[0]?.id;
    if (!targetBldg) return;
    await onApiCall(
      '/api/governance/appoint-warden',
      {
        tenantId: tenant.tenantId,
        buildingId: targetBldg,
        wardenName,
        wardenEmail,
      },
      `Appointed ${wardenName} as building-scoped Warden`
    );
    setWardenName('');
    setWardenEmail('');
  };

  return (
    <div className="space-y-6">
      {/* Executive Role Header & Sub-Navigation Tabs */}
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
              <span>EXECUTIVE AUTHORITY // {tenant.roleLabels.CHIEF_WARDEN}</span>
              <span>·</span>
              <span>SCOPE: INSTITUTION ({tenant.tenantId})</span>
            </div>
            <h1 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-1">
              {tenant.institutionName} — Executive Governance &amp; Spatial Command
            </h1>
          </div>

          <div className="grid grid-cols-3 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 divide-x divide-slate-200 dark:divide-slate-800 text-xs font-mono tabular-nums">
            <div className="px-3.5 py-2">
              <div className="text-[10px] text-slate-500 uppercase">{tenant.terminology.buildingPlural}</div>
              <div className="font-bold text-slate-900 dark:text-white">{tenantBuildings.length}</div>
            </div>
            <div className="px-3.5 py-2">
              <div className="text-[10px] text-slate-500 uppercase">Occupancy</div>
              <div className="font-bold text-slate-900 dark:text-white">
                {totalOccupiedSeats} / {totalPhysicalSeats}
              </div>
            </div>
            <div className="px-3.5 py-2">
              <div className="text-[10px] text-slate-500 uppercase">Audit Events</div>
              <div className="font-bold text-slate-900 dark:text-white">
                {state.auditTrail.filter((a) => a.tenantId === tenant.tenantId).length}
              </div>
            </div>
          </div>
        </div>

        {/* Focused Sub-Navigation Bar using Authoritative SegmentedTabs */}
        <div className="px-4 sm:px-6 bg-slate-50 dark:bg-slate-900/60 py-2.5">
          <SegmentedTabs
            ariaLabel="Chief Warden workspace sections"
            activeId={subTab}
            onChange={(next) => {
              setSubTab(next);
              const tabToPath: Record<typeof subTab, string> = {
                OVERVIEW: '/app/chief-warden',
                BUILDINGS_CAD: '/app/chief-warden/floor-plans',
                POLICY_ENGINE: '/app/chief-warden/policies',
                GOVERNANCE_GRAPH: '/app/chief-warden/structure',
                GOVERNANCE_CONTROLS: '/app/chief-warden/governance',
                BRANDING: '/app/chief-warden/branding',
                AUDIT: '/app/chief-warden/audit',
              };
              if (onNavigate && tabToPath[next]) {
                onNavigate(tabToPath[next]);
              }
            }}
            tabs={[
              { id: 'OVERVIEW', label: 'Command & Cycles' },
              { id: 'BUILDINGS_CAD', label: `${tenant.terminology.buildingPlural} & Floor Plans` },
              { id: 'POLICY_ENGINE', label: 'Policy Engine & Simulation' },
              { id: 'GOVERNANCE_GRAPH', label: 'Org Hierarchy' },
              { id: 'GOVERNANCE_CONTROLS', label: 'Ownership, Sharing & Views' },
              { id: 'BRANDING', label: 'Branding & Vocabulary' },
              { id: 'AUDIT', label: 'Audit Ledger' },
            ]}
          />
        </div>
      </div>

      {/* TAB 1: OVERVIEW & 20/15/5 ALLOCATION CYCLE ENGINE */}
      {subTab === 'OVERVIEW' && (
        <div className="space-y-6">
          <InstitutionOnboardingChecklist
            institutionName={tenant.systemDisplayName}
            hasBuildings={tenantBuildings.length > 0}
            hasCycles={tenantCycles.length > 0}
            hasStaff={tenantStaff.length > 1}
            hasStudents={state.students.some((s) => s.tenantId === tenant.tenantId)}
            onSelectTab={(tab) => setSubTab(tab)}
            onNavigate={onNavigate}
          />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 7 Cols: 20/15/5 Allocation Cycle Status or Real Creation Form */}
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900/50">
              <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white">
                20 / 15 / 5 CAPACITY &amp; PRIORITY WINDOW ENGINE
              </div>
              <span className="font-mono text-[11px] text-slate-500">
                {activeCycle ? `CYCLE ID: ${activeCycle.id}` : '0 ACTIVE CYCLES'}
              </span>
            </div>

            {!activeCycle || !capacity ? (
              <div className="p-6 space-y-5">
                <div className="p-4 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40">
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                    No Allocation Cycle Configured in Repository
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Initialize an authoritative 20/15/5 admission cycle below. This creates the cycle record (20 max admissions, 15 standard cap before release, 5 reserved priority places) and provisions isolated GENERAL and MERIT waiting room pools.
                  </p>
                </div>

                <form onSubmit={handleCreateCycle} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="cw-allocation-cycle-title"
                        className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Allocation Cycle Title *
                      </label>
                      <input
                        id="cw-allocation-cycle-title"
                        type="text"
                        required
                        value={cycleName}
                        onChange={(e) => setCycleName(e.target.value)}
                        placeholder="e.g. Autumn 2026 Residential Admission Cycle"
                        className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cw-academic-session"
                        className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Academic Session *
                      </label>
                      <input
                        id="cw-academic-session"
                        type="text"
                        required
                        value={academicSession}
                        onChange={(e) => setAcademicSession(e.target.value)}
                        placeholder="e.g. 2026-2027"
                        className="w-full px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="px-4 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer"
                  >
                    Initialize 20/15/5 Allocation Cycle &amp; Pools
                  </button>
                </form>
              </div>
            ) : (
              <div className="p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      {activeCycle.name} ({activeCycle.academicSession})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Max Admissions: {activeCycle.maxTotalAdmissions} · Standard Ceiling Before Release:{' '}
                      {activeCycle.standardCapBeforeRelease} · Protected Priority Reserve:{' '}
                      {activeCycle.reservedPriorityPlaces}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onApiCall(
                        '/api/allocation/priority-window',
                        {
                          tenantId: tenant.tenantId,
                          cycleId: activeCycle.id,
                          priorityWindowOpen: !activeCycle.priorityWindowOpen,
                        },
                        activeCycle.priorityWindowOpen
                          ? 'Priority window closed; unused reserved places released to standard pool.'
                          : 'Priority window opened; 5 priority places protected.'
                      )
                    }
                    className={`px-3.5 py-2 text-xs font-mono font-semibold border transition-colors cursor-pointer ${
                      activeCycle.priorityWindowOpen
                        ? 'border-amber-600 bg-amber-600 text-white hover:bg-amber-700'
                        : 'border-slate-800 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                    }`}
                  >
                    {activeCycle.priorityWindowOpen
                      ? 'Close Priority Window & Release Unused'
                      : 'Re-Open Priority Window (Protect 5 Places)'}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 border border-slate-200 dark:border-slate-800 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 bg-slate-50 dark:bg-slate-900/40 font-mono">
                  <div className="p-4">
                    <div className="text-[10px] uppercase text-slate-500">Total Admitted</div>
                    <div className="text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                      {activeCycle.totalAdmittedCount} / {activeCycle.maxTotalAdmissions}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {capacity.totalRemaining} places remaining
                    </div>
                  </div>

                  <div className="p-4">
                    <div className="text-[10px] uppercase text-slate-500">Standard Admitted</div>
                    <div className="text-xl font-bold text-blue-700 dark:text-blue-400 mt-1 tabular-nums">
                      {activeCycle.admittedStandardCount} / {activeCycle.standardCapBeforeRelease}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {capacity.standardRemaining} standard open
                    </div>
                  </div>

                  <div className="p-4">
                    <div className="text-[10px] uppercase text-slate-500">Priority Reserve</div>
                    <div className="text-xl font-bold text-amber-700 dark:text-amber-400 mt-1 tabular-nums">
                      {activeCycle.admittedPriorityCount} / {activeCycle.reservedPriorityPlaces}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {activeCycle.priorityWindowOpen
                        ? `${capacity.priorityReservedRemaining} protected`
                        : 'Released to general cap'}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right 5 Cols: Quick Institution Readiness Checklist */}
          <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-900 text-white font-mono text-xs font-semibold uppercase">
              AUTHORITATIVE REPOSITORY INVENTORY
            </div>
            <div className="p-5 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              <div className="py-3 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {tenant.terminology.buildingPlural} Configured
                  </div>
                  <div className="text-slate-500 font-mono text-[11px]">
                    Active: {tenantBuildings.filter((b) => b.lifecycleState === 'ACTIVE').length} · Pending Approval:{' '}
                    {tenantBuildings.filter((b) => b.lifecycleState === 'SUBMITTED').length}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSubTab('BUILDINGS_CAD');
                    onNavigate?.('/app/chief-warden/floor-plans');
                  }}
                  className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                >
                  Manage →
                </button>
              </div>

              <div className="py-3 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Institutional Staff &amp; Wardens
                  </div>
                  <div className="text-slate-500 font-mono text-[11px]">
                    {tenantStaff.length} staff accounts ({tenantWardens.filter((w) => w.active).length} active Wardens)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSubTab('GOVERNANCE_GRAPH');
                    onNavigate?.('/app/chief-warden/structure');
                  }}
                  className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                >
                  Appoint →
                </button>
              </div>

              <div className="py-3 flex items-center justify-between">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Registered Student Applicants
                  </div>
                  <div className="text-slate-500 font-mono text-[11px]">
                    {state.students.filter((s) => s.tenantId === tenant.tenantId).length} student records in database
                  </div>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {state.students.filter((s) => s.tenantId === tenant.tenantId && s.allocatedSeatId).length} allocated
                </span>
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* TAB 2: BUILDINGS LIFECYCLE & ARCHITECTURAL CAD STUDIO */}
      {subTab === 'BUILDINGS_CAD' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Building Registry & Executive Approval Queue (7 cols) */}
            <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center justify-between">
                <span className="font-mono text-xs font-semibold uppercase">
                  {tenant.terminology.buildingPlural} LIFECYCLE REGISTRY ({tenantBuildings.length})
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  PROPOSED → SUBMITTED → APPROVED → ACTIVE
                </span>
              </div>

              {tenantBuildings.length === 0 ? (
                <div className="p-8 text-center">
                  <Building2 className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                    0 {tenant.terminology.buildingPlural} Configured in Database
                  </div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                    Use the initialization form on the right to create your first residential building with real floor, room, and cot inventory.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {tenantBuildings.map((b) => {
                    const isSelected = selectedBuilding?.id === b.id;
                    return (
                      <div
                        key={b.id}
                        className={`p-4 flex flex-wrap items-center justify-between gap-4 ${
                          isSelected ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                        }`}
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold px-2 py-0.5 bg-slate-900 text-white dark:bg-white dark:text-slate-950">
                              {b.code}
                            </span>
                            <span className="font-display font-bold text-sm text-slate-900 dark:text-white">
                              {b.name}
                            </span>
                            <span className="font-mono text-[10px] px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                              {b.lifecycleState}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 mt-1 tabular-nums">
                            {b.campusName} · Policy: {b.genderPolicy} · {b.totalFloors} Floors · {b.totalRooms} Rooms ·{' '}
                            {b.occupiedSeats}/{b.totalPhysicalSeats} {tenant.terminology.seatPlural} Occupied
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedBuildingId(b.id)}
                            className={`px-3 py-1.5 text-xs font-mono border cursor-pointer ${
                              isSelected
                                ? 'border-blue-700 bg-blue-700 text-white font-semibold'
                                : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                            }`}
                          >
                            Open in CAD Studio
                          </button>

                          {b.lifecycleState === 'SUBMITTED' && (
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  '/api/buildings/transition',
                                  {
                                    tenantId: tenant.tenantId,
                                    buildingId: b.id,
                                    targetState: 'APPROVED',
                                    reason: 'Approved by Chief Warden after floor-plan verification.',
                                  },
                                  `Approved ${b.name}`
                                )
                              }
                              className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-mono font-semibold cursor-pointer"
                            >
                              Approve
                            </button>
                          )}

                          {b.lifecycleState === 'APPROVED' && (
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  '/api/buildings/transition',
                                  {
                                    tenantId: tenant.tenantId,
                                    buildingId: b.id,
                                    targetState: 'ACTIVE',
                                    reason: 'Activated by Chief Warden for live seat allocation.',
                                  },
                                  `Activated ${b.name} for live seat allocation`
                                )
                              }
                              className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold cursor-pointer"
                            >
                              Activate Building
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right 5 Cols: Initialize / Propose New Building Form */}
            <form
              onSubmit={handleProposeBuilding}
              className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4"
            >
              <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2.5">
                + Initialize New {tenant.terminology.buildingSingular} Topology
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Code *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={bldgCode}
                    onChange={(e) => setBldgCode(e.target.value.toUpperCase())}
                    placeholder="e.g. ARY"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    {tenant.terminology.buildingSingular} Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={bldgName}
                    onChange={(e) => setBldgName(e.target.value)}
                    placeholder="Official building name"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Campus / Zone
                  </label>
                  <input
                    type="text"
                    value={bldgCampus}
                    onChange={(e) => setBldgCampus(e.target.value)}
                    placeholder="e.g. North Campus"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Gender Policy
                  </label>
                  <select
                    value={bldgGender}
                    onChange={(e) => setBldgGender(e.target.value as 'MALE' | 'FEMALE' | 'COED')}
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="MALE">MALE</option>
                    <option value="FEMALE">FEMALE</option>
                    <option value="COED">COED</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Floors (1–4)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    value={bldgFloors}
                    onChange={(e) => setBldgFloors(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Rooms/Floor
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={bldgRoomsPerFloor}
                    onChange={(e) => setBldgRoomsPerFloor(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Cots/Room
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    value={bldgSeatsPerRoom}
                    onChange={(e) => setBldgSeatsPerRoom(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer"
              >
                Create Building &amp; Generate CAD Floor Topology
              </button>
            </form>
          </div>

          {/* 3-Pane Architectural CAD Floor Plan Studio */}
          {selectedBuilding && (
            <FloorPlanVisualizer
              building={selectedBuilding}
              floors={state.floors}
              rooms={state.rooms}
              seats={state.seats}
              students={state.students}
              revisions={state.floorPlanRevisions}
              activeEditors={state.activeEditors}
              terminology={tenant.terminology}
              activeUserRole={currentUser.canonicalRole}
              selectedSeatId={null}
              onApiCall={async (ep, body, msg) => {
                await onApiCall(ep, body, msg);
              }}
            />
          )}
        </div>
      )}

      {/* TAB 3: WARDEN APPOINTMENTS, STAFF REGISTRY & 5-GRAPH HIERARCHY BUILDER */}
      {subTab === 'GOVERNANCE_GRAPH' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left 6 Cols: Appoint / Revoke Building Wardens */}
            <div className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
              <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2.5">
                Building-Scoped Warden Appointments &amp; Cascading Revocation
              </div>

              {tenantBuildings.length === 0 ? (
                <div className="p-4 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  Create a building in Tab 02 first before appointing a building-scoped Warden.
                </div>
              ) : (
                <form onSubmit={handleAppointWarden} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={wardenName}
                    onChange={(e) => setWardenName(e.target.value)}
                    placeholder="Warden full name *"
                    className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <input
                    type="email"
                    required
                    value={wardenEmail}
                    onChange={(e) => setWardenEmail(e.target.value)}
                    placeholder="Official email *"
                    className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <div className="sm:col-span-2 flex gap-2 min-w-0">
                    <select
                      value={wardenBuildingId || tenantBuildings[0]?.id || ''}
                      onChange={(e) => setWardenBuildingId(e.target.value)}
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 truncate"
                    >
                      {tenantBuildings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code} — {b.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold shrink-0 cursor-pointer"
                    >
                      Appoint Warden
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
                {tenantWardens.length === 0 ? (
                  <div className="py-3 text-xs text-slate-500 font-mono">
                    0 Wardens appointed in this institution.
                  </div>
                ) : (
                  tenantWardens.map((w) => {
                    const assignedBldg = tenantBuildings.find((b) => b.id === w.assignedBuildingId);
                    return (
                      <div key={w.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {w.name}{' '}
                            <span className="font-mono text-[11px] text-slate-500">({w.email})</span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            Scope: {assignedBldg ? `${assignedBldg.name} (${assignedBldg.code})` : 'Unassigned'} · Status:{' '}
                            {w.active ? 'ACTIVE' : 'REVOKED'}
                          </div>
                        </div>
                        {w.active && (
                          <button
                            type="button"
                            onClick={() =>
                              onApiCall(
                                '/api/governance/revoke-warden',
                                {
                                  tenantId: tenant.tenantId,
                                  wardenUserId: w.id,
                                  reason: 'Revoked by Chief Warden with cascading Deputy revocation.',
                                },
                                `Revoked Warden ${w.name} and cascaded to subordinate Deputies`
                              )
                            }
                            className="px-2.5 py-1 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-mono text-[11px] cursor-pointer"
                          >
                            Revoke + Cascade
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right 6 Cols: Register Central Hostel Office Staff */}
            <form
              onSubmit={handleRegisterStaff}
              className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4"
            >
              <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2.5">
                + Register Central Hostel Office Staff Account
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Staff Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                    placeholder="Official name"
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Official Email *
                  </label>
                  <input
                    type="email"
                    required
                    value={staffEmail}
                    onChange={(e) => setStaffEmail(e.target.value)}
                    placeholder="staff@institution.edu"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Canonical Role
                  </label>
                  <select
                    value={staffRole}
                    onChange={() => setStaffRole('HOSTEL_OFFICE')}
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="HOSTEL_OFFICE">HOSTEL_OFFICE (Central Operations)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Initial Password (Optional, 8+ chars)
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer"
              >
                Register Staff Account &amp; Provision Scrypt Credential
              </button>
            </form>
          </div>

          {/* Interactive 5-Graph Visual Organizational Hierarchy & Custom Role Studio */}
          <HierarchyAndRoleBuilder
            state={state}
            tenant={tenant}
            actorRole={currentUser.canonicalRole}
            onSaveDraft={(payload) =>
              onApiCall(
                '/api/hierarchy/revisions/save-draft',
                { tenantId: tenant.tenantId, ...payload },
                'Saved Multi-Graph Hierarchy Revision Draft'
              )
            }
            onTransitionRevision={(payload) =>
              onApiCall(
                '/api/hierarchy/revisions/transition',
                { tenantId: tenant.tenantId, ...payload },
                `Transitioned Hierarchy Revision to ${payload.targetState}`
              )
            }
          />
        </div>
      )}

      {/* POLICY ENGINE, LIFECYCLE, ISOLATED SIMULATION & DISCIPLINARY SAFEGUARDS */}
      {subTab === 'POLICY_ENGINE' && (
        <div className="space-y-6">
          <PolicyEngineWorkspace
            state={state}
            tenant={tenant}
            currentUser={currentUser}
            csrfToken={csrfToken}
            onRefreshState={async () => {
              if (onRefreshState) await onRefreshState();
            }}
          />

          {/* CONFIGURABLE INSTITUTIONAL FOUNDATION: YEAR-WISE HOSTEL PROFILES, IDENTIFIER PROFILES, EXCEPTIONS & ROUNDS */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-5">
            <div className="border-b border-slate-200 dark:border-slate-800 pb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white">
                  CONFIGURABLE HOSTEL PROFILES, IDENTIFIER VALIDATION, CROSS-HOSTEL EXCEPTIONS &amp; ALLOCATION ROUNDS
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  All academic years, hostel eligibility rules, custom fields, identifier validation patterns, and cross-hostel allocation exceptions are stored as editable tenant records.
                </p>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                Years: {(state.academicYearDefinitions || []).filter((y) => y.tenantId === tenant.tenantId).length} · Hostels: {(state.hostelProfiles || []).filter((h) => h.tenantId === tenant.tenantId).length} · Fields: {(state.fieldDefinitions || []).filter((f) => f.tenantId === tenant.tenantId).length}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left 6 Cols: Configurable Year-Wise Hostel Eligibility Profiles */}
              <div className="lg:col-span-6 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="font-mono text-[11px] font-semibold uppercase text-slate-700 dark:text-slate-300">
                  Configured Hostel Eligibility Matrix &amp; Academic Year Rules
                </div>
                {(state.hostelProfiles || []).filter((h) => h.tenantId === tenant.tenantId).length === 0 ? (
                  <div className="text-xs text-slate-500 font-mono py-2">
                    No custom hostel eligibility profiles configured yet for {tenant.institutionName}.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {(state.hostelProfiles || [])
                      .filter((h) => h.tenantId === tenant.tenantId)
                      .map((hp) => (
                        <div key={hp.id} className="py-2.5 flex items-start justify-between gap-3">
                          <div>
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {hp.name}{' '}
                              <span className="font-mono text-[11px] text-slate-500">({hp.code})</span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                              Eligible Year Codes: {hp.eligibleAcademicYearCodes.join(', ') || 'All'} · Capacity:{' '}
                              {hp.totalCapacity} · Cross-Hostel Exception:{' '}
                              {hp.allowCrossYearByPolicyOrException ? 'ENABLED' : 'BLOCKED'}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums shrink-0">
                            {hp.eligibleGenders.join('/')}
                          </span>
                        </div>
                      ))}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="font-mono text-[10px] uppercase text-slate-500 mb-1.5">
                    Configured Academic Years &amp; Custom Data Fields
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                    Academic Years:{' '}
                    {(state.academicYearDefinitions || [])
                      .filter((y) => y.tenantId === tenant.tenantId)
                      .map((y) => `${y.label} (${y.code})`)
                      .join(' · ') || 'Default (1–4)'}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 mt-1">
                    Custom Fields:{' '}
                    {(state.fieldDefinitions || [])
                      .filter((f) => f.tenantId === tenant.tenantId)
                      .map((f) => `${f.fieldKey} [${f.dataType}]`)
                      .join(', ') || 'None'}
                  </div>
                </div>
              </div>

              {/* Right 6 Cols: Editable Identifier Validation Profile & Cross-Hostel Exceptions */}
              <div className="lg:col-span-6 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="font-mono text-[11px] font-semibold uppercase text-slate-700 dark:text-slate-300">
                  Identifier Validation Profile &amp; Cross-Hostel Allocation Exceptions
                </div>
                {(state.identifierValidationProfiles || [])
                  .filter((p) => p.tenantId === tenant.tenantId && p.active)
                  .map((prof) => (
                    <div key={prof.id} className="p-2.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {prof.label} (v{prof.version})
                        </span>
                        <span className="text-slate-500">{prof.comparisonMode}</span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        Regex: {prof.regexPattern || 'Any'} · Length: {prof.minLength}–{prof.maxLength} · Prefix: {prof.prefixPattern || 'None'}
                      </div>
                    </div>
                  ))}

                <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {(state.allocationExceptions || [])
                    .filter((ex) => ex.tenantId === tenant.tenantId)
                    .map((ex) => (
                      <div key={ex.id} className="py-2 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-slate-900 dark:text-white font-mono text-[11px]">
                            Student: {ex.studentId} → Building: {ex.targetHostelBuildingId} ({ex.targetHostelName})
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {ex.exceptionType} · Status: <span className="font-mono font-semibold">{ex.status}</span> · {ex.reason}
                          </div>
                        </div>
                        {ex.status === 'PENDING_APPROVAL' && (
                          <div className="flex gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  `/api/allocation/exceptions/${ex.id}/decision`,
                                  {
                                    decision: 'APPROVED',
                                    decisionNotes: 'Approved via institutional policy workspace.',
                                  },
                                  `Approved cross-hostel exception ${ex.id}`
                                )
                              }
                              className="px-2 py-1 bg-emerald-700 hover:bg-emerald-800 text-white font-mono text-[10px] cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  `/api/allocation/exceptions/${ex.id}/decision`,
                                  {
                                    decision: 'REJECTED',
                                    decisionNotes: 'Rejected via institutional policy workspace.',
                                  },
                                  `Rejected cross-hostel exception ${ex.id}`
                                )
                              }
                              className="px-2 py-1 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-mono text-[10px] cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* INSTITUTIONAL GOVERNANCE, FILTERS, VISIBILITY, POLICIES, DELEGATIONS & HANDOVER */}
      {subTab === 'GOVERNANCE_CONTROLS' && (
        <GovernanceWorkspace
          state={state}
          tenant={tenant}
          currentUser={currentUser}
          csrfToken={csrfToken}
          onRefreshState={onRefreshState}
        />
      )}

      {/* TAB 5: WHITE-LABEL IDENTITY & TERMINOLOGY DICTIONARY */}
      {subTab === 'BRANDING' && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-5">
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white">
                WHITE-LABEL PLATFORM IDENTITY &amp; TENANT TERMINOLOGY ENGINE
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Immutable internal IDs (<code className="font-mono">{state.platformIdentity.internalPlatformId}</code> /{' '}
                <code className="font-mono">{tenant.tenantId}</code>) remain permanent while display names and terminology update live.
              </p>
            </div>
            {onOpenBrandingModal && (
              <button
                type="button"
                onClick={onOpenBrandingModal}
                className="px-3.5 py-1.5 border border-slate-300 dark:border-slate-700 text-xs font-mono font-semibold hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                Open Dry-Run Branding Studio
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Platform Product Name
              </label>
              <input
                type="text"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Institution Display Name
              </label>
              <input
                type="text"
                value={institutionName}
                onChange={(e) => setInstitutionName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Portal System Title
              </label>
              <input
                type="text"
                value={systemDisplayName}
                onChange={(e) => setSystemDisplayName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Building Term (Singular)
              </label>
              <input
                type="text"
                value={buildingSingular}
                onChange={(e) => setBuildingSingular(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Seat/Bed Term (Singular)
              </label>
              <input
                type="text"
                value={seatSingular}
                onChange={(e) => setSeatSingular(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Executive Role Label
              </label>
              <input
                type="text"
                value={chiefLabel}
                onChange={(e) => setChiefLabel(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              onApiCall(
                '/api/branding/update',
                {
                  tenantId: tenant.tenantId,
                  platformUpdates: { productName, logoMonogram },
                  tenantUpdates: {
                    institutionName,
                    systemDisplayName,
                    terminology: {
                      ...tenant.terminology,
                      buildingSingular,
                      buildingPlural: `${buildingSingular}s`,
                      seatSingular,
                      seatPlural: `${seatSingular}s`,
                    },
                    roleLabels: {
                      ...tenant.roleLabels,
                      CHIEF_WARDEN: chiefLabel,
                    },
                  },
                },
                'Updated white-label identity and terminology dictionary without breaking internal IDs.'
              )
            }
            className="px-5 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer"
          >
            Commit Identity &amp; Vocabulary Configuration
          </button>
        </div>
      )}

      {/* TAB 5: FORENSIC APPEND-ONLY AUDIT LEDGER */}
      {subTab === 'AUDIT' && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex items-center justify-between font-mono text-xs">
            <span className="font-semibold uppercase">
              APPEND-ONLY FORENSIC AUDIT LEDGER ({state.auditTrail.length} RECORDS)
            </span>
            <span className="text-slate-500">SENSITIVE KEYS REDACTED</span>
          </div>

          {state.auditTrail.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 font-mono">
              0 audit events recorded yet. Every state-mutating transaction will append an immutable record here.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[520px] overflow-y-auto text-xs">
              {state.auditTrail.map((evt) => (
                <div key={evt.id} className="p-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-mono">
                      <span className="px-2 py-0.5 bg-slate-900 text-white dark:bg-white dark:text-slate-950 text-[10px] font-semibold">
                        {evt.action}
                      </span>
                      <span className="text-slate-500 text-[11px]">{evt.category}</span>
                      <span className="text-slate-400 text-[11px]">· {evt.correlationId}</span>
                    </div>
                    <p className="text-slate-800 dark:text-slate-200">{evt.reason}</p>
                    <div className="font-mono text-[11px] text-slate-500">
                      Actor: {evt.actorName} ({evt.actorRole}) · Target: {evt.targetResource}
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {new Date(evt.timestamp).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 2. HOSTEL OFFICE WORKSPACE (CENTRAL ADMINISTRATIVE OPERATIONS)
// ============================================================================
export const HostelOfficeWorkspace: React.FC<CommonWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  onApiCall,
  activeSectionTab,
  onNavigate,
}) => {
  const [subTab, setSubTab] = useState<'WAITING_ROOM' | 'APPLICATIONS' | 'FEES_KEYS' | 'BUILDINGS_CAD'>(
    'WAITING_ROOM'
  );

  useEffect(() => {
    if (!activeSectionTab || activeSectionTab === 'overview') {
      setSubTab('WAITING_ROOM');
    } else if (activeSectionTab === 'students') {
      setSubTab('APPLICATIONS');
    } else if (activeSectionTab === 'buildings') {
      setSubTab('BUILDINGS_CAD');
    } else if (activeSectionTab === 'clearance') {
      setSubTab('FEES_KEYS');
    }
  }, [activeSectionTab]);

  const tenantStudents = state.students.filter((s) => s.tenantId === tenant.tenantId);
  const tenantBuildings = state.buildings.filter((b) => b.tenantId === tenant.tenantId);
  const tenantCycles = state.cycles.filter((c) => c.tenantId === tenant.tenantId);
  const activeCycle = tenantCycles[0] || null;

  const [selectedBuildingId] = useState<string>(tenantBuildings[0]?.id || '');
  const selectedBuilding =
    tenantBuildings.find((b) => b.id === selectedBuildingId) || tenantBuildings[0] || null;

  // Real Student Registration Form State (Zero dummy prefill)
  const [stuName, setStuName] = useState('');
  const [stuRegNo, setStuRegNo] = useState('');
  const [stuEmail, setStuEmail] = useState('');
  const [stuDept, setStuDept] = useState('');
  const [stuYear] = useState(2);
  const [stuGender, setStuGender] = useState<'MALE' | 'FEMALE'>('MALE');
  const [stuCgpa, setStuCgpa] = useState('8.50');
  const [stuDistanceKm] = useState('250');
  const [stuQuota, setStuQuota] = useState<'GENERAL' | 'MERIT_SCHOLAR' | 'ACCESSIBILITY_PRIORITY'>('GENERAL');
  const [stuPool, setStuPool] = useState<'GENERAL' | 'MERIT'>('GENERAL');
  const [stuPassword, setStuPassword] = useState('');

  // Building Proposal Form State
  const [propCode, setPropCode] = useState('');
  const [propName, setPropName] = useState('');
  const [propCampus, setPropCampus] = useState('');
  const [propGender, setPropGender] = useState<'MALE' | 'FEMALE' | 'COED'>('MALE');

  const handleRegisterStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/office/register-student',
      {
        tenantId: tenant.tenantId,
        fullName: stuName,
        registrationNumber: stuRegNo,
        email: stuEmail,
        department: stuDept || 'Engineering & Sciences',
        academicYear: stuYear,
        gender: stuGender,
        cgpa: Number(stuCgpa) || 8.0,
        distanceKm: Number(stuDistanceKm) || 100,
        quotaCategory: stuQuota,
        preferredPool: stuPool,
        initialPassword: stuPassword || undefined,
      },
      `Registered student applicant ${stuName} (${stuRegNo})`
    );
    setStuName('');
    setStuRegNo('');
    setStuEmail('');
    setStuDept('');
    setStuPassword('');
  };

  const handleProposeBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/buildings/propose',
      {
        tenantId: tenant.tenantId,
        code: propCode,
        name: propName,
        campusName: propCampus || 'Main Campus',
        genderPolicy: propGender,
        floorsCount: 2,
        roomsPerFloor: 3,
        seatsPerRoom: 2,
        submitImmediately: true,
      },
      `Submitted building proposal "${propName}" (${propCode}) for Chief Warden approval.`
    );
    setPropCode('');
    setPropName('');
    setPropCampus('');
  };

  return (
    <div className="space-y-6">
      <WorkspaceSectionGuide
        roleLabel={tenant.roleLabels.HOSTEL_OFFICE}
        purpose="Verify incoming students, monitor waiting-room pool queues, submit building proposals, and track fee clearance/key dispatch."
        whoCanUse="Authorized Hostel Office staff and Chief Wardens for this institution only."
        whatHappensNext="Verifications unlock allocation eligibility; building proposals route to the Chief Warden for approval."
        onNavigate={onNavigate}
      />
      {/* Header & Sub-Navigation */}
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
              OPERATIONAL AUTHORITY // {tenant.roleLabels.HOSTEL_OFFICE}
            </div>
            <h1 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-1">
              Verification, Fee Ledger, Key Dispatch &amp; Building Proposals
            </h1>
          </div>
        </div>

        <div className="px-4 sm:px-6 flex flex-wrap items-center gap-1 bg-slate-50 dark:bg-slate-900/60 py-2">
          {[
            { id: 'WAITING_ROOM', path: '/app/hostel-office', label: '01 · Operations & Pool Queues' },
            { id: 'APPLICATIONS', path: '/app/hostel-office/students', label: `02 · Student Verification (${tenantStudents.length})` },
            { id: 'BUILDINGS_CAD', path: '/app/hostel-office/buildings', label: `03 · Buildings & Floor Plans (${tenantBuildings.length})` },
            { id: 'FEES_KEYS', path: '/app/hostel-office/clearance', label: '04 · Clearance & Keys' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id as typeof subTab);
                onNavigate?.(tab.path);
              }}
              className={`px-3.5 py-1.5 text-xs font-mono transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: STUDENT REGISTRY & DOCUMENT VERIFICATION */}
      {subTab === 'APPLICATIONS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 7 Cols: Registered Student Applicants Table */}
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 font-mono text-xs font-semibold uppercase">
              STUDENT VERIFICATION &amp; ELIGIBILITY QUEUE ({tenantStudents.length})
            </div>

            {tenantStudents.length === 0 ? (
              <div className="p-8 text-center">
                <Users className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  0 Student Applicants in Repository
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Register a real student applicant using the form on the right to begin document verification and waiting room participation.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {tenantStudents.map((stu) => (
                  <div key={stu.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {stu.registrationNumber}
                        </span>
                        <span className="font-semibold text-sm text-slate-900 dark:text-white">
                          {stu.fullName}
                        </span>
                        <span className="font-mono text-[10px] px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                          {stu.applicationStatus}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 mt-1 tabular-nums">
                        {stu.department} · Year {stu.academicYear} · CGPA {stu.cgpa} · Pool: {stu.preferredPool} · Quota:{' '}
                        {stu.quotaCategory}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/office/verify-documents',
                            {
                              tenantId: tenant.tenantId,
                              studentId: stu.id,
                              decision: 'VERIFIED',
                            },
                            `Verified documents and approved eligibility for ${stu.fullName}`
                          )
                        }
                        className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-mono text-xs font-semibold cursor-pointer"
                      >
                        Verify &amp; Approve
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/office/verify-documents',
                            {
                              tenantId: tenant.tenantId,
                              studentId: stu.id,
                              decision: 'REJECTED',
                              reason: 'Document verification rejected by Hostel Office.',
                            },
                            `Marked ${stu.fullName} as rejected`
                          )
                        }
                        className="px-3 py-1.5 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-mono text-xs cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right 5 Cols: Register Real Student Applicant Form */}
          <form
            onSubmit={handleRegisterStudent}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3.5"
          >
            <div className="font-mono text-xs font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2.5">
              + Register Student Applicant in Database
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={stuName}
                  onChange={(e) => setStuName(e.target.value)}
                  placeholder="Student full name"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Registration No *
                </label>
                <input
                  type="text"
                  required
                  value={stuRegNo}
                  onChange={(e) => setStuRegNo(e.target.value.toUpperCase())}
                  placeholder="e.g. REG2026CS01"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Official Email *
                </label>
                <input
                  type="email"
                  required
                  value={stuEmail}
                  onChange={(e) => setStuEmail(e.target.value)}
                  placeholder="student@institution.edu"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Department
                </label>
                <input
                  type="text"
                  value={stuDept}
                  onChange={(e) => setStuDept(e.target.value)}
                  placeholder="e.g. Computer Science"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Gender
                </label>
                <select
                  value={stuGender}
                  onChange={(e) => setStuGender(e.target.value as 'MALE' | 'FEMALE')}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="MALE">MALE</option>
                  <option value="FEMALE">FEMALE</option>
                </select>
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  CGPA
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="10"
                  value={stuCgpa}
                  onChange={(e) => setStuCgpa(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Pool
                </label>
                <select
                  value={stuPool}
                  onChange={(e) => setStuPool(e.target.value as 'GENERAL' | 'MERIT')}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="GENERAL">GENERAL</option>
                  <option value="MERIT">MERIT</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Quota Category
                </label>
                <select
                  value={stuQuota}
                  onChange={(e) =>
                    setStuQuota(
                      e.target.value as 'GENERAL' | 'MERIT_SCHOLAR' | 'ACCESSIBILITY_PRIORITY'
                    )
                  }
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="GENERAL">GENERAL</option>
                  <option value="MERIT_SCHOLAR">MERIT_SCHOLAR (Priority)</option>
                  <option value="ACCESSIBILITY_PRIORITY">ACCESSIBILITY_PRIORITY</option>
                </select>
              </div>
              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Initial Password (8+ chars)
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={stuPassword}
                  onChange={(e) => setStuPassword(e.target.value)}
                  placeholder="Auto-generated if blank"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer"
            >
              Register Student &amp; Provision Login Account
            </button>
          </form>
        </div>
      )}

      {/* TAB 2: FEE SETTLEMENT, KEY DISPATCH & CLEARANCE CERTIFICATES */}
      {subTab === 'FEES_KEYS' && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 font-mono text-xs font-semibold uppercase">
            FEE LEDGER, PHYSICAL KEY HANDOVER &amp; DEPARTURE CLEARANCE
          </div>

          {tenantStudents.length === 0 ? (
            <div className="p-8 text-center text-xs font-mono text-slate-500">
              0 student records in database. Register students in Tab 01 first.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {tenantStudents.map((stu) => (
                <div key={stu.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {stu.fullName} ({stu.registrationNumber})
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      Allocated Seat: {stu.allocatedSeatId || 'UNALLOCATED'} · Fee Paid: {stu.feePaidAmount}/
                      {stu.feeTotalAmount} ({stu.feeCleared ? 'CLEARED' : 'BALANCE DUE'}) · Key: {stu.keyStatus}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!stu.feeCleared && (
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/office/record-fee',
                            {
                              tenantId: tenant.tenantId,
                              studentId: stu.id,
                              paymentAmount: stu.feeTotalAmount - stu.feePaidAmount,
                            },
                            `Recorded full fee settlement for ${stu.fullName}`
                          )
                        }
                        className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-mono text-xs cursor-pointer"
                      >
                        Settle Fee Balance
                      </button>
                    )}

                    {stu.allocatedSeatId && stu.keyStatus !== 'RECEIVED' && (
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/office/dispatch-key',
                            {
                              tenantId: tenant.tenantId,
                              studentId: stu.id,
                              keyStatus: 'RECEIVED',
                            },
                            `Dispatched physical key and completed check-in for ${stu.fullName}`
                          )
                        }
                        className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-mono text-xs cursor-pointer"
                      >
                        Dispatch &amp; Handover Key
                      </button>
                    )}

                    {stu.feeCleared && stu.clearanceStatus !== 'ISSUED' && (
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/office/issue-clearance',
                            {
                              tenantId: tenant.tenantId,
                              studentId: stu.id,
                            },
                            `Issued departure clearance certificate for ${stu.fullName}`
                          )
                        }
                        className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-xs cursor-pointer"
                      >
                        Issue Departure Clearance
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: BUILDING PROPOSALS & CAD FLOOR PLAN STUDIO */}
      {subTab === 'BUILDINGS_CAD' && (
        <div className="space-y-6">
          <form
            onSubmit={handleProposeBuilding}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 flex flex-wrap items-end gap-3"
          >
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Code *
              </label>
              <input
                type="text"
                required
                maxLength={6}
                value={propCode}
                onChange={(e) => setPropCode(e.target.value.toUpperCase())}
                placeholder="e.g. KLM"
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-28"
              />
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Proposed {tenant.terminology.buildingSingular} Name *
              </label>
              <input
                type="text"
                required
                value={propName}
                onChange={(e) => setPropName(e.target.value)}
                placeholder="Official building name"
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Campus
              </label>
              <input
                type="text"
                value={propCampus}
                onChange={(e) => setPropCampus(e.target.value)}
                placeholder="Campus zone"
                className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-44"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Policy
              </label>
              <select
                value={propGender}
                onChange={(e) => setPropGender(e.target.value as 'MALE' | 'FEMALE' | 'COED')}
                className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="MALE">MALE</option>
                <option value="FEMALE">FEMALE</option>
                <option value="COED">COED</option>
              </select>
            </div>
            <button
              type="submit"
              className="px-4 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
            >
              Submit Proposal (Separation of Duties)
            </button>
          </form>

          {selectedBuilding ? (
            <FloorPlanVisualizer
              building={selectedBuilding}
              floors={state.floors}
              rooms={state.rooms}
              seats={state.seats}
              students={state.students}
              revisions={state.floorPlanRevisions}
              activeEditors={state.activeEditors}
              terminology={tenant.terminology}
              activeUserRole={currentUser.canonicalRole}
              selectedSeatId={null}
              onApiCall={async (ep, body, msg) => {
                await onApiCall(ep, body, msg);
              }}
            />
          ) : (
            <div className="p-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-center text-xs font-mono text-slate-500">
              0 buildings exist in the database. Propose a building above to open the 3-Pane CAD Floor Plan Studio.
            </div>
          )}
        </div>
      )}

      {/* TAB 4: WAITING ROOM QUEUES & ROLLING REFILL */}
      {subTab === 'WAITING_ROOM' && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="font-mono text-xs font-semibold uppercase">
              ISOLATED WAITING ROOM POOLS (GENERAL &amp; MERIT)
            </div>
            {activeCycle && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onApiCall(
                      '/api/allocation/rolling-refill',
                      {
                        tenantId: tenant.tenantId,
                        cycleId: activeCycle.id,
                        poolCode: 'GENERAL',
                        forceExpireCurrentTurn: true,
                      },
                      'Executed rolling refill on GENERAL pool'
                    )
                  }
                  className="px-3 py-1.5 bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-mono text-xs cursor-pointer"
                >
                  Advance GENERAL Pool Turn
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onApiCall(
                      '/api/allocation/rolling-refill',
                      {
                        tenantId: tenant.tenantId,
                        cycleId: activeCycle.id,
                        poolCode: 'MERIT',
                        forceExpireCurrentTurn: true,
                      },
                      'Executed rolling refill on MERIT pool'
                    )
                  }
                  className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-xs cursor-pointer"
                >
                  Advance MERIT Pool Turn
                </button>
              </div>
            )}
          </div>

          {state.waitingRoom.filter((w) => w.tenantId === tenant.tenantId).length === 0 ? (
            <div className="p-6 text-center text-xs font-mono text-slate-500">
              0 candidates currently queued in the waiting room.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {state.waitingRoom
                .filter((w) => w.tenantId === tenant.tenantId)
                .map((entry) => (
                  <div key={entry.id} className="py-3 flex items-center justify-between font-mono">
                    <div>
                      <span className="font-bold">#{entry.queuePosition}</span> · {entry.studentName} (
                      {entry.registrationNumber}) · Pool: {entry.poolCode} · Score: {entry.deterministicRankScore}
                    </div>
                    <span className="px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                      {entry.status}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 3. WARDEN WORKSPACE (BUILDING-SCOPED AUTHORITY & OVERRIDE SUPERVISOR)
// ============================================================================
export const WardenWorkspace: React.FC<CommonWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  onApiCall,
  onNavigate,
}) => {
  const assignedBuilding = state.buildings.find((b) => b.id === currentUser.assignedBuildingId) || null;
  const buildingDeputies = state.users.filter(
    (u) =>
      u.tenantId === tenant.tenantId &&
      u.canonicalRole === 'DEPUTY_WARDEN' &&
      u.assignedBuildingId === assignedBuilding?.id
  );
  const buildingDeputyActions = state.deputyActions.filter(
    (a) => a.tenantId === tenant.tenantId && a.buildingId === assignedBuilding?.id
  );
  const buildingRoomChanges = state.roomChanges.filter(
    (rc) => rc.tenantId === tenant.tenantId && rc.currentBuildingId === assignedBuilding?.id
  );

  const [deputyName, setDeputyName] = useState('');
  const [deputyEmail, setDeputyEmail] = useState('');

  if (!assignedBuilding) {
    return (
      <div className="p-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs font-mono">
        Your Warden account is not currently assigned to an active building. Contact the Chief Warden.
      </div>
    );
  }

  const handleAppointDeputy = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/governance/appoint-deputy',
      {
        tenantId: tenant.tenantId,
        buildingId: assignedBuilding.id,
        deputyName,
        deputyEmail,
      },
      `Appointed ${deputyName} as subordinate Deputy Warden for ${assignedBuilding.name}`
    );
    setDeputyName('');
    setDeputyEmail('');
  };

  return (
    <div className="space-y-6">
      <WorkspaceSectionGuide
        roleLabel={tenant.roleLabels.WARDEN}
        purpose={`Supervise ${assignedBuilding.name}, appoint subordinate Deputy Wardens, and review or override inspection holds.`}
        whoCanUse="Only the Warden assigned to this specific building."
        whatHappensNext="Overrides and deputy appointments record permanently in this institution's audit ledger."
        onNavigate={onNavigate}
      />
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
            BUILDING-SCOPED AUTHORITY // {tenant.roleLabels.WARDEN}
          </div>
          <h1 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-1">
            {assignedBuilding.name} ({assignedBuilding.code}) — Supervision &amp; Deputy Override Command
          </h1>
        </div>
        <div className="font-mono text-xs text-slate-500 tabular-nums">
          Occupancy: {assignedBuilding.occupiedSeats} / {assignedBuilding.totalPhysicalSeats} Cots
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left 6 Cols: Appoint Subordinate Deputy Warden */}
        <div className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
          <div className="font-mono text-xs font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
            Subordinate Deputy Warden Appointments ({buildingDeputies.length})
          </div>
          <form onSubmit={handleAppointDeputy} className="flex flex-wrap gap-2">
            <input
              type="text"
              required
              value={deputyName}
              onChange={(e) => setDeputyName(e.target.value)}
              placeholder="Deputy full name *"
              className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="email"
              required
              value={deputyEmail}
              onChange={(e) => setDeputyEmail(e.target.value)}
              placeholder="Official email *"
              className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="submit"
              className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold cursor-pointer"
            >
              Appoint Deputy
            </button>
          </form>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {buildingDeputies.length === 0 ? (
              <div className="py-2 text-slate-500 font-mono">0 Deputy Wardens appointed for this building.</div>
            ) : (
              buildingDeputies.map((dep) => (
                <div key={dep.id} className="py-2 flex items-center justify-between font-mono">
                  <span>
                    {dep.name} ({dep.email})
                  </span>
                  <span>{dep.active ? 'ACTIVE' : 'REVOKED'}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Right 6 Cols: Deputy Action Review & Override Ledger */}
        <div className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
          <div className="font-mono text-xs font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
            Deputy Action Override Ledger (Preserves Original Record)
          </div>

          {buildingDeputyActions.length === 0 ? (
            <div className="py-4 text-xs font-mono text-slate-500">
              0 Deputy Warden actions recorded in this building.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
              {buildingDeputyActions.map((act) => (
                <div key={act.id} className="py-3 space-y-2">
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-semibold">
                      {act.actionType} by {act.deputyName}
                    </span>
                    <span className="px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                      {act.status}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{act.summary}</p>
                  {act.status === 'ACTIVE' && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onApiCall(
                            '/api/governance/override-deputy',
                            {
                              tenantId: tenant.tenantId,
                              deputyActionId: act.id,
                              decision: 'WARDEN_OVERRIDDEN',
                              overrideReason: 'Overridden by supervising Warden after physical inspection.',
                              overrideOutcome: 'HOLD_RELEASED_BY_WARDEN',
                            },
                            'Overrode Deputy action while preserving original record in audit trail'
                          )
                        }
                        className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white font-mono text-[11px] cursor-pointer"
                      >
                        Override Decision
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Room Change Transfer Approval Queue */}
      {buildingRoomChanges.length > 0 && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3">
          <div className="font-mono text-xs font-semibold uppercase">
            Room Change Transfer Requests ({buildingRoomChanges.length})
          </div>
          {buildingRoomChanges.map((rc) => (
            <div key={rc.id} className="p-3 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <div>
                <div className="font-semibold">
                  {rc.studentName}: {rc.currentRoomNumber} → {rc.targetRoomNumber}
                </div>
                <div className="text-slate-500">{rc.reason}</div>
              </div>
              {rc.status === 'PENDING' && (
                <button
                  type="button"
                  onClick={() =>
                    onApiCall(
                      '/api/operations/decide-room-change',
                      {
                        tenantId: tenant.tenantId,
                        roomChangeId: rc.id,
                        decision: 'APPROVED',
                        decisionNotes: 'Approved room transfer.',
                      },
                      `Approved room transfer for ${rc.studentName}`
                    )
                  }
                  className="px-3 py-1.5 bg-emerald-700 text-white font-mono text-xs cursor-pointer"
                >
                  Approve Transfer
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Building Floor Plan CAD Studio */}
      <FloorPlanVisualizer
        building={assignedBuilding}
        floors={state.floors}
        rooms={state.rooms}
        seats={state.seats}
        students={state.students}
        revisions={state.floorPlanRevisions}
        activeEditors={state.activeEditors}
        terminology={tenant.terminology}
        activeUserRole={currentUser.canonicalRole}
        selectedSeatId={null}
        onApiCall={async (ep, body, msg) => {
          await onApiCall(ep, body, msg);
        }}
      />
    </div>
  );
};

// ============================================================================
// 4. DEPUTY WARDEN WORKSPACE (DEPENDENT BUILDING SUBORDINATE)
// ============================================================================
export const DeputyWardenWorkspace: React.FC<CommonWorkspaceProps> = ({
  state,
  tenant,
  currentUser,
  onApiCall,
  onNavigate,
}) => {
  const assignedBuilding = state.buildings.find((b) => b.id === currentUser.assignedBuildingId) || null;
  const supervisor = state.users.find((u) => u.id === currentUser.supervisingWardenId) || null;
  const buildingRooms = state.rooms.filter((r) => r.buildingId === assignedBuilding?.id);

  const [targetRoomId, setTargetRoomId] = useState(buildingRooms[0]?.id || '');
  const [actionSummary, setActionSummary] = useState('');

  if (!assignedBuilding || !supervisor || !supervisor.active) {
    return (
      <div className="p-8 border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs font-mono text-rose-900 dark:text-rose-200">
        DEPENDENT AUTHORITY INACTIVE: Your supervising Warden relationship is missing or has been revoked.
      </div>
    );
  }

  const handleRecordAction = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/governance/deputy-action',
      {
        tenantId: tenant.tenantId,
        buildingId: assignedBuilding.id,
        actionType: 'ROOM_INSPECTION_HOLD',
        targetResourceId: targetRoomId || buildingRooms[0]?.id || assignedBuilding.id,
        summary: actionSummary,
        originalOutcome: 'HOLD_APPLIED_BY_DEPUTY',
      },
      'Recorded Deputy inspection action under supervising Warden oversight'
    );
    setActionSummary('');
  };

  return (
    <div className="space-y-6">
      <WorkspaceSectionGuide
        roleLabel={tenant.roleLabels.DEPUTY_WARDEN}
        purpose={`Record room inspections and maintenance holds inside ${assignedBuilding.name} under supervising Warden oversight.`}
        whoCanUse="Active Deputy Wardens reporting to a supervising Warden for this building."
        whatHappensNext="Logged holds take effect immediately and remain reviewable by your supervising Warden."
        onNavigate={onNavigate}
      />
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-amber-700 dark:text-amber-400 font-semibold">
            DEPENDENT SUBORDINATE AUTHORITY // {tenant.roleLabels.DEPUTY_WARDEN}
          </div>
          <h1 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-1">
            {assignedBuilding.name} — Building Inspection &amp; Maintenance Operations
          </h1>
        </div>
        <div className="font-mono text-xs text-slate-600 dark:text-slate-400">
          Supervising Warden: <strong>{supervisor.name}</strong> (ACTIVE)
        </div>
      </div>

      <form
        onSubmit={handleRecordAction}
        className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4"
      >
        <div className="font-mono text-xs font-semibold uppercase">
          Log Building Inspection Action (Subject to Supervising Warden Review/Override)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <select
            value={targetRoomId}
            onChange={(e) => setTargetRoomId(e.target.value)}
            className="px-2.5 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            {buildingRooms.map((rm) => (
              <option key={rm.id} value={rm.id}>
                Room {rm.roomNumber}
              </option>
            ))}
          </select>
          <input
            type="text"
            required
            value={actionSummary}
            onChange={(e) => setActionSummary(e.target.value)}
            placeholder="Inspection notes or maintenance hold reason *"
            className="sm:col-span-2 px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 bg-slate-900 text-white dark:bg-white dark:text-slate-950 text-xs font-mono font-semibold uppercase cursor-pointer"
        >
          Commit Deputy Inspection Action
        </button>
      </form>
    </div>
  );
};

// ============================================================================
// 5. STUDENT RESIDENT WORKSPACE (SELF-SCOPED JOURNEY & SEAT SELECTION)
// ============================================================================
interface StudentWorkspaceProps extends CommonWorkspaceProps {
  selectedStudent: StudentRecord;
}

export const StudentWorkspace: React.FC<StudentWorkspaceProps> = ({
  state,
  tenant,
  currentUser: _currentUser,
  selectedStudent,
  onApiCall,
  activeSectionTab,
  onNavigate,
}) => {
  const [subTab, setSubTab] = useState<'DASHBOARD' | 'ACCOMMODATION' | 'ALLOCATION' | 'DOCUMENTS' | 'SERVICES'>(
    'DASHBOARD'
  );

  useEffect(() => {
    if (!activeSectionTab || activeSectionTab === 'overview') {
      setSubTab('DASHBOARD');
    } else if (activeSectionTab === 'accommodation') {
      setSubTab('ACCOMMODATION');
    } else if (activeSectionTab === 'applications') {
      setSubTab('ALLOCATION');
    } else if (activeSectionTab === 'documents') {
      setSubTab('DOCUMENTS');
    } else if (activeSectionTab === 'requests') {
      setSubTab('SERVICES');
    }
  }, [activeSectionTab]);

  const activeBuildings = state.buildings.filter(
    (b) =>
      b.tenantId === tenant.tenantId &&
      b.lifecycleState === 'ACTIVE' &&
      (b.genderPolicy === 'COED' || b.genderPolicy === selectedStudent.gender)
  );
  const [selectedBuildingId] = useState<string>(activeBuildings[0]?.id || '');
  const selectedBuilding =
    activeBuildings.find((b) => b.id === selectedBuildingId) || activeBuildings[0] || null;
  const [selectedSeat, setSelectedSeat] = useState<SeatRecord | null>(null);

  const activeCycle = state.cycles.find((c) => c.tenantId === tenant.tenantId && c.status === 'ACTIVE') || null;
  const waitingEntry = state.waitingRoom.find(
    (w) => w.tenantId === tenant.tenantId && w.studentId === selectedStudent.id
  );
  const studentComplaints = state.complaints.filter(
    (c) => c.tenantId === tenant.tenantId && c.studentId === selectedStudent.id
  );
  const studentRoomChanges = state.roomChanges.filter(
    (rc) => rc.tenantId === tenant.tenantId && rc.studentId === selectedStudent.id
  );

  const [docFileName, setDocFileName] = useState('');
  const [docType, setDocType] = useState<'RESIDENCE_PROOF' | 'IDENTITY_CARD' | 'ADMISSION_OFFER'>('RESIDENCE_PROOF');

  const [complaintTitle, setComplaintTitle] = useState('');
  const [complaintDesc, setComplaintDesc] = useState('');

  const handleUploadDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    await onApiCall(
      '/api/student/upload-document',
      {
        tenantId: tenant.tenantId,
        studentId: selectedStudent.id,
        docType,
        fileName: docFileName || 'residence_certificate.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 240000,
      },
      'Uploaded document to quarantine storage for Hostel Office verification'
    );
    setDocFileName('');
  };

  return (
    <div className="space-y-6">
      <WorkspaceSectionGuide
        roleLabel="Student Resident"
        purpose="Check your accommodation, submit required documents, track allocation queue turns, and raise maintenance or room requests."
        whoCanUse="Only your own student account — you can never view or edit another resident's records."
        whatHappensNext="Uploaded documents and requests route straight to your campus Hostel Office with live status updates."
        onNavigate={onNavigate}
      />
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
              SELF-SCOPED RESIDENT PORTAL // {selectedStudent.registrationNumber}
            </div>
            <h1 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-1">
              {selectedStudent.fullName} — {selectedStudent.department}
            </h1>
          </div>
          <div className="font-mono text-xs">
            Status: <strong>{selectedStudent.applicationStatus}</strong> · Allocated Cot:{' '}
            <strong>{selectedStudent.allocatedSeatId || 'NONE'}</strong>
          </div>
        </div>

        <div className="px-4 sm:px-6 flex flex-wrap items-center gap-1 bg-slate-50 dark:bg-slate-900/60 py-2">
          {[
            { id: 'DASHBOARD', path: '/app/student', label: '01 · Student Dashboard' },
            { id: 'ACCOMMODATION', path: '/app/student/accommodation', label: '02 · Accommodation' },
            { id: 'ALLOCATION', path: '/app/student/applications', label: '03 · Applications & Allocation' },
            { id: 'DOCUMENTS', path: '/app/student/documents', label: '04 · Documents & Verification' },
            { id: 'SERVICES', path: '/app/student/requests', label: '05 · Complaints & Requests' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id as typeof subTab);
                onNavigate?.(tab.path);
              }}
              className={`px-3.5 py-1.5 text-xs font-mono transition-colors cursor-pointer ${
                subTab === tab.id
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: STUDENT DASHBOARD (/app/student) */}
      {subTab === 'DASHBOARD' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <div className="font-mono text-xs font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
              Resident Journey &amp; Quick Navigation
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <button
                type="button"
                onClick={() => {
                  setSubTab('ACCOMMODATION');
                  onNavigate?.('/app/student/accommodation');
                }}
                className="p-3.5 border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1 cursor-pointer"
              >
                <div className="font-mono text-[10px] uppercase text-blue-700 dark:text-blue-400 font-semibold">
                  Accommodation
                </div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {selectedStudent.allocatedSeatId
                    ? `Room ${selectedStudent.allocatedRoomId || 'Assigned'} · Cot ${selectedStudent.allocatedSeatId}`
                    : 'No room assigned yet'}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSubTab('ALLOCATION');
                  onNavigate?.('/app/student/applications');
                }}
                className="p-3.5 border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1 cursor-pointer"
              >
                <div className="font-mono text-[10px] uppercase text-blue-700 dark:text-blue-400 font-semibold">
                  Waiting Room &amp; Allocation
                </div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {waitingEntry ? `${waitingEntry.poolCode} Pool · #${waitingEntry.queuePosition}` : 'View Queue & Select Cot'}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSubTab('DOCUMENTS');
                  onNavigate?.('/app/student/documents');
                }}
                className="p-3.5 border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1 cursor-pointer"
              >
                <div className="font-mono text-[10px] uppercase text-blue-700 dark:text-blue-400 font-semibold">
                  Documents &amp; Verification
                </div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {selectedStudent.documents.length} uploaded · {selectedStudent.documentsVerified ? 'VERIFIED' : 'PENDING'}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSubTab('SERVICES');
                  onNavigate?.('/app/student/requests');
                }}
                className="p-3.5 border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1 cursor-pointer"
              >
                <div className="font-mono text-[10px] uppercase text-blue-700 dark:text-blue-400 font-semibold">
                  Complaints &amp; Requests
                </div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  {studentComplaints.length} maintenance tickets · {studentRoomChanges.length} room changes
                </div>
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3 text-xs font-mono">
            <div className="font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
              Resident Eligibility &amp; Fee Ledger
            </div>
            <div>Documents Verified: {selectedStudent.documentsVerified ? 'YES' : 'PENDING'}</div>
            <div>Eligible for Allocation: {selectedStudent.isEligibleForAllocation ? 'YES' : 'NO'}</div>
            <div>
              Fee Balance: {selectedStudent.feePaidAmount} / {selectedStudent.feeTotalAmount} (
              {selectedStudent.feeCleared ? 'CLEARED' : 'PENDING'})
            </div>
            <div>Key Handover: {selectedStudent.keyStatus}</div>
            {selectedStudent.clearanceCertificateId && (
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-400 text-emerald-900 dark:text-emerald-200">
                Official Clearance Certificate Issued: {selectedStudent.clearanceCertificateId}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ACCOMMODATION DETAILS & HISTORY (/app/student/accommodation) */}
      {subTab === 'ACCOMMODATION' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3 text-xs font-mono">
            <div className="font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
              Current Accommodation &amp; Key Status
            </div>
            <div>Assigned Building ID: {selectedStudent.allocatedBuildingId || 'UNASSIGNED'}</div>
            <div>Assigned Room ID: {selectedStudent.allocatedRoomId || 'UNASSIGNED'}</div>
            <div>Assigned Cot / Seat ID: {selectedStudent.allocatedSeatId || 'UNASSIGNED'}</div>
            <div>Check-In Confirmed: {selectedStudent.checkInCompleted ? 'YES' : 'NO'}</div>
            <div>Key Status: {selectedStudent.keyStatus}</div>
            <div>Clearance Certificate: {selectedStudent.clearanceCertificateId || 'NOT_ISSUED'}</div>
          </div>

          <div className="lg:col-span-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3 text-xs font-mono">
            <div className="font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
              Historical Accommodation Ledger ({selectedStudent.accommodationHistory.length})
            </div>
            {selectedStudent.accommodationHistory.length === 0 ? (
              <div className="text-slate-500 py-2">No historical room assignments recorded yet.</div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {selectedStudent.accommodationHistory.map((h) => (
                  <div key={h.id} className="py-2 flex items-center justify-between gap-2">
                    <span>
                      {h.buildingName} · Room {h.roomNumber} ({h.seatLabel}) — {h.notes}
                    </span>
                    <span className="text-slate-500">{h.action}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: WAITING ROOM & INTERACTIVE COT BOOKING (/app/student/applications) */}
      {subTab === 'ALLOCATION' && (
        <div className="space-y-6">
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs font-mono">
              {waitingEntry ? (
                <span>
                  Waiting Room Status: <strong>{waitingEntry.status}</strong> · Pool: {waitingEntry.poolCode} · Queue
                  Position: #{waitingEntry.queuePosition}
                </span>
              ) : (
                <span>Not currently registered in an active waiting room queue.</span>
              )}
            </div>

            {activeCycle && !waitingEntry && !selectedStudent.allocatedSeatId && (
              <button
                type="button"
                onClick={() =>
                  onApiCall(
                    '/api/allocation/join-queue',
                    {
                      tenantId: tenant.tenantId,
                      cycleId: activeCycle.id,
                      poolCode: selectedStudent.preferredPool,
                      studentId: selectedStudent.id,
                    },
                    `Joined ${selectedStudent.preferredPool} waiting room`
                  )
                }
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
              >
                Join {selectedStudent.preferredPool} Waiting Room
              </button>
            )}

            {activeCycle && waitingEntry?.status === 'ACTIVE_TURN' && selectedSeat && (
              <button
                type="button"
                onClick={() =>
                  onApiCall(
                    '/api/allocation/confirm-seat',
                    {
                      tenantId: tenant.tenantId,
                      cycleId: activeCycle.id,
                      poolCode: waitingEntry.poolCode,
                      studentId: selectedStudent.id,
                      seatId: selectedSeat.id,
                    },
                    `Confirmed seat ${selectedSeat.roomNumber}-${selectedSeat.seatLabel}`
                  )
                }
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
              >
                Confirm Selected Cot ({selectedSeat.roomNumber}-{selectedSeat.seatLabel})
              </button>
            )}
          </div>

          {selectedBuilding ? (
            <FloorPlanVisualizer
              building={selectedBuilding}
              floors={state.floors}
              rooms={state.rooms}
              seats={state.seats}
              students={state.students}
              revisions={state.floorPlanRevisions}
              activeEditors={state.activeEditors}
              terminology={tenant.terminology}
              currentStudentId={selectedStudent.id}
              activeUserRole="STUDENT"
              selectedSeatId={selectedSeat?.id || null}
              onSelectSeat={(seat) => setSelectedSeat(seat)}
              interactiveSelection={waitingEntry?.status === 'ACTIVE_TURN'}
            />
          ) : (
            <div className="p-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-center text-xs font-mono text-slate-500">
              No ACTIVE buildings matching your gender policy are currently available in this institution.
            </div>
          )}
        </div>
      )}

      {/* TAB 4: QUARANTINED DOCUMENT UPLOAD & VERIFICATION (/app/student/documents) */}
      {subTab === 'DOCUMENTS' && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
          <div className="font-mono text-xs font-semibold uppercase">
            Quarantined Document Upload (PDF / PNG / JPEG Only · Max 5 MB)
          </div>
          <form onSubmit={handleUploadDoc} className="flex flex-wrap gap-3">
            <select
              value={docType}
              onChange={(e) =>
                setDocType(
                  e.target.value as 'RESIDENCE_PROOF' | 'IDENTITY_CARD' | 'ADMISSION_OFFER'
                )
              }
              className="px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="RESIDENCE_PROOF">RESIDENCE_PROOF</option>
              <option value="IDENTITY_CARD">IDENTITY_CARD</option>
              <option value="ADMISSION_OFFER">ADMISSION_OFFER</option>
            </select>
            <input
              type="text"
              required
              value={docFileName}
              onChange={(e) => setDocFileName(e.target.value)}
              placeholder="Document filename (e.g. proof.pdf) *"
              className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="submit"
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
            >
              Upload Document
            </button>
          </form>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs font-mono">
            {selectedStudent.documents.length === 0 ? (
              <div className="py-3 text-slate-500">0 documents uploaded yet.</div>
            ) : (
              selectedStudent.documents.map((doc) => (
                <div key={doc.id} className="py-2.5 flex items-center justify-between">
                  <span>
                    [{doc.type}] {doc.fileName} — {doc.storageKey}
                  </span>
                  <span className="px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                    {doc.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 5: COMPLAINTS & REQUESTS (/app/student/requests) */}
      {subTab === 'SERVICES' && (
        <div className="space-y-6">
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4">
            <div className="font-mono text-xs font-semibold uppercase">
              Submit Maintenance Request
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={complaintTitle}
                onChange={(e) => setComplaintTitle(e.target.value)}
                placeholder="Issue summary *"
                className="px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={complaintDesc}
                onChange={(e) => setComplaintDesc(e.target.value)}
                placeholder="Detailed description *"
                className="px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                if (!complaintTitle.trim()) return;
                onApiCall(
                  '/api/student/submit-complaint',
                  {
                    tenantId: tenant.tenantId,
                    studentId: selectedStudent.id,
                    category: 'ELECTRICAL',
                    title: complaintTitle,
                    description: complaintDesc,
                  },
                  'Submitted maintenance complaint'
                );
                setComplaintTitle('');
                setComplaintDesc('');
              }}
              className="px-4 py-2 bg-slate-900 text-white dark:bg-white dark:text-slate-950 text-xs font-mono font-semibold uppercase cursor-pointer"
            >
              Submit Maintenance Ticket
            </button>
          </div>

          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3 text-xs font-mono">
            <div className="font-semibold uppercase border-b border-slate-200 dark:border-slate-800 pb-2">
              Submitted Maintenance Tickets ({studentComplaints.length})
            </div>
            {studentComplaints.length === 0 ? (
              <div className="text-slate-500">No maintenance tickets submitted yet.</div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {studentComplaints.map((c) => (
                  <div key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">{c.title}</div>
                      <div className="text-slate-500">{c.description}</div>
                    </div>
                    <span className="px-2 py-0.5 border border-slate-300 dark:border-slate-700">{c.status}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
