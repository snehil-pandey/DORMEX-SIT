/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Organization & Hierarchy Builder Panel (/dev/hierarchy).
 *
 * Dynamic, non-hardcoded builder for any institution:
 * - Campuses, Schools/Faculties, Departments, Divisions, Hostels/Buildings (with floor/room/seat inventory)
 * - Visual indented tree of Org Units + parent reassignment (server enforces cycle & cross-tenant rejection)
 * - Reporting lines & Scoped Authority Assignments
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Network, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface OrganizationHierarchyPanelProps {
  csrfToken: string;
  institutions: TenantBrandingConfig[];
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

async function parseJsonSafe(res: Response): Promise<any> {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const ORG_UNIT_TYPES = [
  'CAMPUS',
  'SCHOOL',
  'FACULTY',
  'DEPARTMENT',
  'DIVISION',
  'HOSTEL_WING',
  'CUSTOM_UNIT',
];

export const OrganizationHierarchyPanel: React.FC<OrganizationHierarchyPanelProps> = ({
  csrfToken,
  institutions,
  onNotify,
}) => {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(institutions[0]?.tenantId || '');
  const [hierarchy, setHierarchy] = useState<any>(null);
  const [roles, setRoles] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  // Add Campus Form
  const [campusName, setCampusName] = useState('');
  const [campusCode, setCampusCode] = useState('');
  const [campusCity, setCampusCity] = useState('');

  // Add Org Unit Form
  const [unitName, setUnitName] = useState('');
  const [unitCode, setUnitCode] = useState('');
  const [unitType, setUnitType] = useState('DEPARTMENT');
  const [unitParentId, setUnitParentId] = useState('');
  const [unitLeadTitle, setUnitLeadTitle] = useState('');

  // Inline Edit / Move Org Unit State
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [editUnitName, setEditUnitName] = useState('');
  const [editUnitParentId, setEditUnitParentId] = useState('');

  // Add Building/Hostel Form
  const [bldgName, setBldgName] = useState('');
  const [bldgCode, setBldgCode] = useState('');
  const [bldgGender, setBldgGender] = useState('COED');
  const [bldgFloors, setBldgFloors] = useState(2);
  const [bldgRoomsPerFloor, setBldgRoomsPerFloor] = useState(4);
  const [bldgBedsPerRoom, setBldgBedsPerRoom] = useState(2);
  const [bldgCampusId, setBldgCampusId] = useState('');

  // Authority Assignment Form
  const [authUserId, setAuthUserId] = useState('');
  const [authRoleId, setAuthRoleId] = useState('');
  const [authScopeType, setAuthScopeType] = useState('INSTITUTION');
  const [authScopeTargetId, setAuthScopeTargetId] = useState('');

  // Reporting Edge Form
  const [repSubordinateId, setRepSubordinateId] = useState('');
  const [repSupervisorId, setRepSupervisorId] = useState('');

  useEffect(() => {
    if (!selectedTenantId && institutions.length > 0) {
      setSelectedTenantId(institutions[0].tenantId);
    }
  }, [institutions, selectedTenantId]);

  const loadHierarchy = useCallback(async (tid: string) => {
    if (!tid) return;
    setLoading(true);
    try {
      const [hResp, sResp] = await Promise.all([
        fetch(`/api/v1/developer/control-plane/institutions/${encodeURIComponent(tid)}/hierarchy`, {
          credentials: 'include',
        }),
        fetch(`/api/v1/developer/control-plane/studio?tenantId=${encodeURIComponent(tid)}`, {
          credentials: 'include',
        }),
      ]);
      const [hRes, sRes] = await Promise.all([parseJsonSafe(hResp), parseJsonSafe(sResp)]);
      if (!hResp.ok || !hRes?.ok) {
        onNotify(
          'err',
          hRes?.error?.message || `Failed to load institution hierarchy (HTTP ${hResp.status}).`
        );
      } else {
        setHierarchy(hRes.hierarchy);
        const rootUnit = hRes.hierarchy?.orgUnits?.find((u: any) => !u.parentId && !u.parentUnitId);
        if (rootUnit) setUnitParentId((prev) => prev || rootUnit.id);
        if (hRes.hierarchy?.campuses?.[0]) setBldgCampusId((prev) => prev || hRes.hierarchy.campuses[0].id);
        if (hRes.hierarchy?.users?.[0]) {
          setAuthUserId((prev) => prev || hRes.hierarchy.users[0].id);
        }
      }
      if (!sResp.ok || !sRes?.ok) {
        onNotify(
          'err',
          sRes?.error?.message || `Failed to load studio roles (HTTP ${sResp.status}).`
        );
      } else {
        const eligibleRoles = (sRes.studio?.roles || []).filter(
          (r: any) => (!r.tenantId || r.tenantId === tid) && r.canonicalKey !== 'DEVELOPER_OBSERVER'
        );
        setRoles(eligibleRoles);
        if (eligibleRoles[0]) setAuthRoleId((prev) => prev || eligibleRoles[0].internalRoleId);
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (selectedTenantId) {
      setUnitParentId('');
      setBldgCampusId('');
      setAuthUserId('');
      setAuthScopeTargetId(selectedTenantId);
      void loadHierarchy(selectedTenantId);
    }
  }, [selectedTenantId, loadHierarchy]);

  const postJson = async (url: string, body: unknown, method: 'POST' | 'PATCH' = 'POST') => {
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error?.message || `Request failed (HTTP ${res.status}).`);
    }
    return data;
  };

  const handleAddCampus = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/campuses`,
        { name: campusName, code: campusCode, city: campusCity }
      );
      setCampusName('');
      setCampusCode('');
      setCampusCity('');
      onNotify('ok', 'Campus and linked campus org unit persisted.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAddOrgUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/org-units`,
        {
          name: unitName,
          code: unitCode,
          unitType,
          parentId: unitParentId || null,
          leadTitle: unitLeadTitle || undefined,
        }
      );
      setUnitName('');
      setUnitCode('');
      setUnitLeadTitle('');
      onNotify('ok', 'Organizational unit created in hierarchy graph.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleToggleUnitActive = async (unit: any) => {
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/org-units/${encodeURIComponent(unit.id)}`,
        { active: !unit.active },
        'PATCH'
      );
      onNotify('ok', `Organizational unit '${unit.name}' ${unit.active ? 'deactivated' : 'reactivated'}.`);
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleStartEditUnit = (unit: any) => {
    setEditingUnitId(unit.id);
    setEditUnitName(unit.name || '');
    setEditUnitParentId(unit.parentId || unit.parentUnitId || '');
  };

  const handleSaveUnitEdit = async (unitId: string) => {
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/org-units/${encodeURIComponent(unitId)}`,
        { name: editUnitName, parentId: editUnitParentId || null },
        'PATCH'
      );
      setEditingUnitId(null);
      onNotify('ok', 'Organizational unit updated and cycle-validated.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAddBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/buildings`,
        {
          name: bldgName,
          code: bldgCode,
          campusId: bldgCampusId || undefined,
          floorsCount: Number(bldgFloors),
          roomsPerFloor: Number(bldgRoomsPerFloor),
          bedsPerRoom: Number(bldgBedsPerRoom),
        }
      );
      setBldgName('');
      setBldgCode('');
      onNotify('ok', 'Hostel/Building and physical floor/room/seat inventory created.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleGrantAuthority = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/authority-assignments`,
        {
          principalUserId: authUserId,
          internalRoleId: authRoleId,
          scopeType: authScopeType,
          scopeTargetId: authScopeTargetId || selectedTenantId,
        }
      );
      onNotify('ok', 'Scoped institutional authority assignment persisted.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAddReportingEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/reporting-edges`,
        {
          subordinateUserId: repSubordinateId,
          supervisorUserId: repSupervisorId,
        }
      );
      onNotify('ok', 'Reporting relationship edge saved.');
      await loadHierarchy(selectedTenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Recursive visual tree renderer for organizational units
  const orgUnits: any[] = hierarchy?.orgUnits || [];
  const renderOrgTree = (parentId: string | null, depth = 0): React.ReactNode => {
    const children = orgUnits.filter((u) => (u.parentId || u.parentUnitId || null) === parentId);
    if (children.length === 0) return null;
    return children.map((unit) => (
      <React.Fragment key={unit.id}>
        <div
          className="py-2 px-3 border-b border-slate-100 dark:border-slate-800 text-xs space-y-2"
          style={{ paddingLeft: `${12 + depth * 20}px` }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400 mr-2">
                [{unit.unitType}]
              </span>
              <span className={`font-semibold ${!unit.active ? 'line-through text-slate-400' : ''}`}>
                {unit.name}
              </span>
              <span className="font-mono text-[10px] text-slate-500 ml-2">{unit.code}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  editingUnitId === unit.id ? setEditingUnitId(null) : handleStartEditUnit(unit)
                }
                className="font-mono text-[10px] px-2 py-0.5 border border-blue-400 text-blue-700 dark:text-blue-300 cursor-pointer"
              >
                {editingUnitId === unit.id ? 'Cancel' : 'Edit / Move'}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleUnitActive(unit)}
                className="font-mono text-[10px] px-2 py-0.5 border border-slate-300 dark:border-slate-700 cursor-pointer"
              >
                {unit.active ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          </div>
          {editingUnitId === unit.id && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
              <input
                type="text"
                value={editUnitName}
                onChange={(e) => setEditUnitName(e.target.value)}
                placeholder="Unit Name"
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <select
                value={editUnitParentId}
                onChange={(e) => setEditUnitParentId(e.target.value)}
                className="px-2 py-1 font-mono text-[10px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">-- Root Level --</option>
                {orgUnits
                  .filter((candidate) => candidate.id !== unit.id)
                  .map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      Move under: {candidate.name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={() => void handleSaveUnitEdit(unit.id)}
                className="px-2.5 py-1 bg-blue-700 text-white font-semibold cursor-pointer"
              >
                Save &amp; Validate
              </button>
            </div>
          )}
        </div>
        {renderOrgTree(unit.id, depth + 1)}
      </React.Fragment>
    ));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Organization &amp; Hierarchy Builder
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure arbitrary campuses, organizational trees, residential buildings, reporting lines, and scoped authority for any institution.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            className="px-3 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            {institutions.map((inst) => (
              <option key={inst.tenantId} value={inst.tenantId}>
                {inst.institutionName} ({inst.slug})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadHierarchy(selectedTenantId)}
            className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Summary Counts */}
      {hierarchy && (
        <div className="grid grid-cols-2 sm:grid-cols-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
          <div className="p-3.5">
            <div className="font-mono text-[10px] text-slate-500 uppercase">Campuses</div>
            <div className="font-mono text-lg font-bold tabular-nums">{hierarchy.campuses?.length ?? 0}</div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] text-slate-500 uppercase">Org Units</div>
            <div className="font-mono text-lg font-bold tabular-nums">{hierarchy.orgUnits?.length ?? 0}</div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] text-slate-500 uppercase">Buildings / Floors</div>
            <div className="font-mono text-lg font-bold tabular-nums">
              {hierarchy.buildings?.length ?? 0} / {hierarchy.floors?.length ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] text-slate-500 uppercase">Rooms / Seats</div>
            <div className="font-mono text-lg font-bold tabular-nums">
              {hierarchy.roomsCount ?? 0} / {hierarchy.seatsCount ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="font-mono text-[10px] text-slate-500 uppercase">Authority Edges</div>
            <div className="font-mono text-lg font-bold tabular-nums">{hierarchy.authorityEdges?.length ?? 0}</div>
          </div>
        </div>
      )}

      {/* Visual Tree + Builders */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Hierarchy Tree & Buildings */}
        <div className="lg:col-span-6 space-y-5">
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[11px] font-bold uppercase flex items-center gap-2">
              <Network className="w-3.5 h-3.5 text-blue-700" />
              <span>Organizational Hierarchy Tree</span>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {orgUnits.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No organizational units defined yet.</div>
              ) : (
                renderOrgTree(null, 0)
              )}
            </div>
          </div>

          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[11px] font-bold uppercase flex items-center gap-2">
              <Building2 className="w-3.5 h-3.5 text-blue-700" />
              <span>Residential Buildings &amp; Hostels ({hierarchy?.buildings?.length ?? 0})</span>
            </div>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs max-h-60 overflow-y-auto">
              {(hierarchy?.buildings || []).length === 0 ? (
                <div className="p-4 text-slate-500">No buildings configured yet.</div>
              ) : (
                (hierarchy?.buildings || []).map((b: any) => (
                  <div key={b.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">{b.name}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {b.code} · {b.genderPolicy} · {b.totalPhysicalSeats} physical seats
                      </div>
                    </div>
                    <span className="font-mono text-[10px] text-slate-500">{b.id}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right: Structured Mutation Forms */}
        <div className="lg:col-span-6 space-y-5 text-xs">
          {/* Add Campus */}
          <form
            onSubmit={handleAddCampus}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-blue-700" />
              <span>Add Campus</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={campusName}
                onChange={(e) => setCampusName(e.target.value)}
                placeholder="Campus Name *"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={campusCode}
                onChange={(e) => setCampusCode(e.target.value.toUpperCase())}
                placeholder="Code (e.g. NORTH)"
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={campusCity}
                onChange={(e) => setCampusCity(e.target.value)}
                placeholder="City"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Add Campus
            </button>
          </form>

          {/* Add Org Unit */}
          <form
            onSubmit={handleAddOrgUnit}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-blue-700" />
              <span>Add Organizational Unit (Cycle &amp; Cross-Tenant Protected)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                required
                value={unitName}
                onChange={(e) => setUnitName(e.target.value)}
                placeholder="Unit Name (e.g. Computer Science) *"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={unitCode}
                onChange={(e) => setUnitCode(e.target.value.toUpperCase())}
                placeholder="Unit Code (e.g. CSE)"
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={unitType}
                onChange={(e) => setUnitType(e.target.value)}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {ORG_UNIT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                value={unitParentId}
                onChange={(e) => setUnitParentId(e.target.value)}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">-- Root Level --</option>
                {orgUnits.map((u) => (
                  <option key={u.id} value={u.id}>
                    Parent: {u.name} ({u.unitType})
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              value={unitLeadTitle}
              onChange={(e) => setUnitLeadTitle(e.target.value)}
              placeholder="Unit Head Title (optional, e.g. Head of Department)"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="submit"
              className="px-3 py-1.5 bg-blue-700 text-white font-semibold cursor-pointer"
            >
              Add Organizational Unit
            </button>
          </form>

          {/* Add Building / Hostel */}
          <form
            onSubmit={handleAddBuilding}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-blue-700" />
              <span>Add Building / Hostel with Physical Inventory</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={bldgName}
                onChange={(e) => setBldgName(e.target.value)}
                placeholder="Building Name *"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={bldgCode}
                onChange={(e) => setBldgCode(e.target.value.toUpperCase())}
                placeholder="Code (e.g. H-01)"
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={bldgGender}
                onChange={(e) => setBldgGender(e.target.value)}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="COED">COED</option>
                <option value="MALE">MALE</option>
                <option value="FEMALE">FEMALE</option>
              </select>
              <div>
                <label className="block font-mono text-[10px] text-slate-500">Floors</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={bldgFloors}
                  onChange={(e) => setBldgFloors(Number(e.target.value))}
                  className="w-full px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] text-slate-500">Rooms / Floor</label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={bldgRoomsPerFloor}
                  onChange={(e) => setBldgRoomsPerFloor(Number(e.target.value))}
                  className="w-full px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block font-mono text-[10px] text-slate-500">Beds / Room</label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={bldgBedsPerRoom}
                  onChange={(e) => setBldgBedsPerRoom(Number(e.target.value))}
                  className="w-full px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Create Building Inventory
            </button>
          </form>

          {/* Scoped Authority & Reporting Assignment */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form
              onSubmit={handleGrantAuthority}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5"
            >
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
                <span>Assign Scoped Authority</span>
              </div>
              <select
                required
                value={authUserId}
                onChange={(e) => setAuthUserId(e.target.value)}
                className="w-full px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Select Institutional User...</option>
                {(hierarchy?.users || []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.canonicalRole})
                  </option>
                ))}
              </select>
              <select
                required
                value={authRoleId}
                onChange={(e) => setAuthRoleId(e.target.value)}
                className="w-full px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {roles.map((r) => (
                  <option key={r.internalRoleId} value={r.internalRoleId}>
                    {r.displayName} ({r.canonicalKey})
                  </option>
                ))}
              </select>
              <select
                value={authScopeType}
                onChange={(e) => setAuthScopeType(e.target.value)}
                className="w-full px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="INSTITUTION">INSTITUTION</option>
                <option value="CAMPUS">CAMPUS</option>
                <option value="ORG_UNIT">ORG_UNIT</option>
                <option value="BUILDING">BUILDING</option>
              </select>
              <button
                type="submit"
                className="w-full py-1.5 bg-blue-700 text-white font-semibold cursor-pointer"
              >
                Grant Authority Edge
              </button>
            </form>

            <form
              onSubmit={handleAddReportingEdge}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5"
            >
              <div className="font-mono font-bold uppercase text-[11px]">
                Add Reporting Relationship
              </div>
              <select
                required
                value={repSubordinateId}
                onChange={(e) => setRepSubordinateId(e.target.value)}
                className="w-full px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Subordinate User...</option>
                {(hierarchy?.users || []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.canonicalRole})
                  </option>
                ))}
              </select>
              <select
                required
                value={repSupervisorId}
                onChange={(e) => setRepSupervisorId(e.target.value)}
                className="w-full px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Reports To (Supervisor)...</option>
                {(hierarchy?.users || []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.canonicalRole})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="w-full py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
              >
                Save Reporting Line
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};
