/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Platform Configuration Studio (/dev/studio).
 *
 * Persisted, backend-effective configuration modules:
 * 1. Roles & Permissions (all 10 canonical templates + custom role creation/duplication)
 * 2. Platform Feature Flags & per-institution rollout overrides
 * 3. Academic Configuration (sessions, years, departments, student categories)
 * 4. Custom Field Definitions (per institution)
 * 5. Onboarding Templates & Policy Versions overview
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Flag, Layers, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface PlatformConfigStudioPanelProps {
  csrfToken: string;
  institutions: TenantBrandingConfig[];
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

type StudioSubTab = 'roles' | 'flags' | 'academic' | 'fields' | 'templates';

async function parseJsonSafe(res: Response): Promise<any> {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const PlatformConfigStudioPanel: React.FC<PlatformConfigStudioPanelProps> = ({
  csrfToken,
  institutions,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<StudioSubTab>('roles');
  const [selectedTenantId, setSelectedTenantId] = useState<string>(institutions[0]?.tenantId || '');
  const [studio, setStudio] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // 3-Namespace Role Studio State
  const [roleNamespaceFilter, setRoleNamespaceFilter] = useState<
    'ALL' | 'PLATFORM_ROLE' | 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY'
  >('ALL');
  const [permRegistry, setPermRegistry] = useState<any>(null);
  const [studioRoles, setStudioRoles] = useState<any[]>([]);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [roleNamespace, setRoleNamespace] = useState<
    'PLATFORM_ROLE' | 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY'
  >('INSTITUTIONAL_ROLE');
  const [roleName, setRoleName] = useState('');
  const [roleDescription, setRoleDescription] = useState('');
  const [roleScopeTenantId, setRoleScopeTenantId] = useState<string>('');
  const [roleSourceId, setRoleSourceId] = useState<string>('');
  const [rolePermissions, setRolePermissions] = useState<string[]>([]);
  const [policyRequireReason, setPolicyRequireReason] = useState<boolean>(false);
  const [policyDisableSelfApproval, setPolicyDisableSelfApproval] = useState<boolean>(false);
  const [policySodRolesText, setPolicySodRolesText] = useState<string>('');

  // Create Feature Flag State
  const [flagKey, setFlagKey] = useState('');
  const [flagLabel, setFlagLabel] = useState('');
  const [flagDescription, setFlagDescription] = useState('');
  const [flagDefaultEnabled, setFlagDefaultEnabled] = useState(true);

  // Academic Config State
  const [acadSessionCode, setAcadSessionCode] = useState('2026-27');
  const [acadYearCode, setAcadYearCode] = useState('');
  const [acadYearLabel, setAcadYearLabel] = useState('');
  const [acadYearNum, setAcadYearNum] = useState(1);
  const [acadDeptName, setAcadDeptName] = useState('');
  const [acadDeptCode, setAcadDeptCode] = useState('');
  const [acadCatName, setAcadCatName] = useState('');
  const [acadCatCode, setAcadCatCode] = useState('');

  // Custom Field State
  const [fieldKey, setFieldKey] = useState('');
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldEntityType, setFieldEntityType] = useState('STUDENTS');
  const [fieldDataType, setFieldDataType] = useState('TEXT');
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldValidationRegex, setFieldValidationRegex] = useState('');
  const [fieldOptionsText, setFieldOptionsText] = useState('');

  // Onboarding Template State
  const [tplName, setTplName] = useState('');
  const [tplType, setTplType] = useState('UNIVERSITY');

  useEffect(() => {
    if (!selectedTenantId && institutions.length > 0) {
      setSelectedTenantId(institutions[0].tenantId);
      setRoleScopeTenantId(institutions[0].tenantId);
    }
  }, [institutions, selectedTenantId]);

  const loadStudio = useCallback(async () => {
    setLoading(true);
    try {
      const qs = selectedTenantId ? `?tenantId=${encodeURIComponent(selectedTenantId)}` : '';
      const roleQs =
        roleNamespaceFilter === 'ALL'
          ? '?includeArchived=true'
          : `?roleNamespace=${encodeURIComponent(roleNamespaceFilter)}&includeArchived=true`;
      const [studioRes, regRes, rolesRes] = await Promise.all([
        fetch(`/api/v1/developer/control-plane/studio${qs}`, { credentials: 'include' }),
        fetch('/api/v1/developer/control-plane/permission-registry', { credentials: 'include' }),
        fetch(`/api/v1/developer/control-plane/roles${roleQs}`, { credentials: 'include' }),
      ]);
      const [data, regData, rolesData] = await Promise.all([
        parseJsonSafe(studioRes),
        parseJsonSafe(regRes),
        parseJsonSafe(rolesRes),
      ]);
      if (!studioRes.ok || !data?.ok) {
        onNotify(
          'err',
          data?.error?.message || `Failed to load platform studio (HTTP ${studioRes.status}).`
        );
      } else {
        setStudio(data.studio);
      }
      if (!regRes.ok || !regData?.ok) {
        onNotify(
          'err',
          regData?.error?.message || `Failed to load permission registry (HTTP ${regRes.status}).`
        );
      } else {
        setPermRegistry(regData.registry);
      }
      if (!rolesRes.ok || !rolesData?.ok) {
        onNotify(
          'err',
          rolesData?.error?.message || `Failed to load roles directory (HTTP ${rolesRes.status}).`
        );
      } else {
        setStudioRoles(rolesData.roles || []);
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [selectedTenantId, roleNamespaceFilter, onNotify]);

  useEffect(() => {
    void loadStudio();
  }, [loadStudio]);

  const postJson = async (url: string, body: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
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

  const patchJson = async (url: string, body: unknown) => {
    const res = await fetch(url, {
      method: 'PATCH',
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

  const resetRoleForm = () => {
    setEditingRoleId(null);
    setRoleName('');
    setRoleDescription('');
    setRoleSourceId('');
    setRolePermissions([]);
    setPolicyRequireReason(false);
    setPolicyDisableSelfApproval(false);
    setPolicySodRolesText('');
  };

  const handleCreateCustomRole = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const sodIds = policySodRolesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const policyRules =
        policyRequireReason || policyDisableSelfApproval || sodIds.length > 0
          ? {
              requireReasonForSensitive: policyRequireReason,
              disableSelfApproval: policyDisableSelfApproval,
              separationOfDutiesWithRoleIds: sodIds.length > 0 ? sodIds : undefined,
            }
          : undefined;

      const payload = {
        roleNamespace,
        displayName: roleName,
        description: roleDescription,
        tenantId: roleNamespace === 'PLATFORM_ROLE' ? null : roleScopeTenantId || null,
        duplicateFromRoleId: roleSourceId || undefined,
        permissions: rolePermissions.length > 0 ? rolePermissions : undefined,
        policyRules,
      };

      if (editingRoleId) {
        await patchJson(`/api/v1/developer/control-plane/roles/${encodeURIComponent(editingRoleId)}`, payload);
        onNotify('ok', `Updated ${roleNamespace} definition '${roleName}'.`);
      } else {
        await postJson('/api/v1/developer/control-plane/roles', payload);
        onNotify('ok', `Persisted ${roleNamespace} template '${roleName}' to Firestore.`);
      }
      resetRoleForm();
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleSetRoleStatus = async (roleId: string, status: 'ACTIVE' | 'DISABLED' | 'ARCHIVED') => {
    try {
      await patchJson(`/api/v1/developer/control-plane/roles/${encodeURIComponent(roleId)}/status`, {
        status,
        reason: `Role Studio transition to ${status}.`,
      });
      onNotify('ok', `Role '${roleId}' status transitioned to ${status}.`);
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleCreateFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson('/api/v1/developer/control-plane/feature-flags', {
        featureKey: flagKey,
        label: flagLabel,
        description: flagDescription,
        globalState: flagDefaultEnabled ? 'ENABLED' : 'DISABLED',
      });
      setFlagKey('');
      setFlagLabel('');
      setFlagDescription('');
      onNotify('ok', 'Platform feature flag persisted.');
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleToggleFlagOverride = async (flagKeyToToggle: string, currentEffective: boolean) => {
    if (!selectedTenantId) return;
    try {
      await postJson(
        `/api/v1/developer/control-plane/feature-flags/${encodeURIComponent(flagKeyToToggle)}/override`,
        {
          institutionId: selectedTenantId,
          enabled: !currentEffective,
        }
      );
      onNotify('ok', `Feature flag '${flagKeyToToggle}' override updated for selected institution.`);
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleUpdateGlobalFlagState = async (
    flagKeyToUpdate: string,
    nextGlobalState: 'ENABLED' | 'ROLLOUT' | 'DISABLED'
  ) => {
    try {
      await postJson('/api/v1/developer/control-plane/feature-flags', {
        featureKey: flagKeyToUpdate,
        globalState: nextGlobalState,
      });
      onNotify('ok', `Feature '${flagKeyToUpdate}' global rollout state set to ${nextGlobalState}.`);
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleSaveAcademic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/academic-setup`,
        {
          session: acadSessionCode
            ? {
                sessionCode: acadSessionCode,
                label: `Academic Session ${acadSessionCode}`,
                startDate: '2026-08-01',
                endDate: '2027-05-31',
                isCurrent: true,
              }
            : undefined,
          academicYear:
            acadYearCode && acadYearLabel
              ? { code: acadYearCode, label: acadYearLabel, yearNumber: Number(acadYearNum) || 1 }
              : undefined,
          department:
            acadDeptName && acadDeptCode
              ? { code: acadDeptCode, name: acadDeptName }
              : undefined,
          studentCategory:
            acadCatName && acadCatCode
              ? { code: acadCatCode, label: acadCatName, priorityEligible: false }
              : undefined,
        }
      );
      setAcadYearCode('');
      setAcadYearLabel('');
      setAcadDeptName('');
      setAcadDeptCode('');
      setAcadCatName('');
      setAcadCatCode('');
      onNotify('ok', 'Academic session/year/department/category configuration persisted.');
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAddCustomField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    try {
      const parsedOptions = fieldOptionsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/custom-fields`,
        {
          fieldKey,
          label: fieldLabel,
          entityType: fieldEntityType,
          dataType: fieldDataType,
          required: fieldRequired,
          validationRegex: fieldValidationRegex.trim() || undefined,
          options: parsedOptions.length > 0 ? parsedOptions : undefined,
        }
      );
      setFieldKey('');
      setFieldLabel('');
      setFieldValidationRegex('');
      setFieldOptionsText('');
      onNotify('ok', 'Custom field definition persisted.');
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAddTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await postJson('/api/v1/developer/templates', {
        name: tplName,
        institutionType: tplType,
        enabledModules: ['accommodation', 'floor_plans', 'policy_engine', 'disciplinary'],
      });
      setTplName('');
      onNotify('ok', 'Onboarding template saved.');
      await loadStudio();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const togglePerm = (p: string) => {
    if (rolePermissions.includes(p)) setRolePermissions(rolePermissions.filter((x) => x !== p));
    else setRolePermissions([...rolePermissions, p]);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Platform Configuration Studio
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Database-persisted templates, canonical &amp; custom roles, academic schemas, custom fields, and feature flag rollouts.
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
                Tenant Context: {inst.institutionName}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadStudio()}
            className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Studio Sub-Navigation */}
      <div className="flex flex-wrap border-b border-slate-300 dark:border-slate-800 text-xs font-mono">
        {[
          { id: 'roles', label: `Roles & Permissions (${studio?.roles?.length ?? 0})` },
          { id: 'flags', label: `Feature Flags (${studio?.featureFlags?.length ?? 0})` },
          { id: 'academic', label: 'Academic Config' },
          { id: 'fields', label: `Custom Fields (${studio?.fieldDefinitions?.length ?? 0})` },
          { id: 'templates', label: `Templates & Policies (${studio?.templates?.length ?? 0})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id as StudioSubTab)}
            className={`px-4 py-2.5 border-b-2 transition-colors cursor-pointer ${
              subTab === tab.id
                ? 'border-blue-700 text-blue-700 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* SUB-TAB 1: 3-NAMESPACE ROLE & PERMISSION STUDIO */}
      {subTab === 'roles' && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-2.5">
            <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              Three-Namespace Authority Studio · Registry Keys: {permRegistry?.total ?? 0} (No Billing Permissions)
            </div>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
              {(['ALL', 'PLATFORM_ROLE', 'INSTITUTIONAL_ROLE', 'USER_CATEGORY'] as const).map((ns) => (
                <button
                  key={ns}
                  type="button"
                  onClick={() => setRoleNamespaceFilter(ns)}
                  className={`px-2.5 py-1 border cursor-pointer ${
                    roleNamespaceFilter === ns
                      ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 font-bold'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {ns}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
                <span>
                  Role Definitions ({(studioRoles.length > 0 ? studioRoles : studio?.roles || []).length})
                </span>
                <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
              </div>
              {(studioRoles.length > 0 ? studioRoles : studio?.roles || []).map((r: any) => {
                const ns =
                  r.roleNamespace ||
                  (r.canonicalKey === 'DEVELOPER_OBSERVER'
                    ? 'PLATFORM_ROLE'
                    : r.canonicalKey === 'STUDENT'
                      ? 'USER_CATEGORY'
                      : 'INSTITUTIONAL_ROLE');
                return (
                  <div key={`${r.tenantId || 'global'}_${r.internalRoleId}`} className="p-3.5 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-950 dark:text-white">{r.displayName}</span>{' '}
                        <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400">
                          {r.internalRoleId}
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-slate-500">
                        {ns} · {r.status || 'ACTIVE'} · {r.tenantId ? r.tenantId : 'GLOBAL'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">{r.description}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      Permissions ({r.permissions?.length ?? 0}): {(r.permissions || []).slice(0, 6).join(', ')}
                      {(r.permissions || []).length > 6 ? ' ...' : ''}
                    </div>
                    {r.policyRules && (
                      <div className="font-mono text-[10px] text-amber-800 dark:text-amber-300">
                        Rules:{' '}
                        {[
                          r.policyRules.requireReasonForSensitive ? 'Reason Required' : '',
                          r.policyRules.disableSelfApproval ? 'No Self-Approval' : '',
                          r.policyRules.separationOfDutiesWithRoleIds?.length
                            ? `SoD(${r.policyRules.separationOfDutiesWithRoleIds.join(',')})`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1 font-mono text-[10px]">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingRoleId(null);
                          setRoleNamespace(ns);
                          setRoleName(`${r.displayName} Copy`);
                          setRoleDescription(r.description || '');
                          setRoleScopeTenantId(r.tenantId || '');
                          setRoleSourceId(r.internalRoleId);
                          setRolePermissions([...(r.permissions || [])]);
                        }}
                        className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Duplicate
                      </button>
                      {!r.isSystemProtected && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRoleId(r.internalRoleId);
                              setRoleNamespace(ns);
                              setRoleName(r.displayName);
                              setRoleDescription(r.description || '');
                              setRoleScopeTenantId(r.tenantId || '');
                              setRoleSourceId('');
                              setRolePermissions([...(r.permissions || [])]);
                              setPolicyRequireReason(Boolean(r.policyRules?.requireReasonForSensitive));
                              setPolicyDisableSelfApproval(Boolean(r.policyRules?.disableSelfApproval));
                              setPolicySodRolesText((r.policyRules?.separationOfDutiesWithRoleIds || []).join(', '));
                            }}
                            className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                          {r.status !== 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() => void handleSetRoleStatus(r.internalRoleId, 'ACTIVE')}
                              className="text-emerald-700 hover:underline cursor-pointer"
                            >
                              Activate
                            </button>
                          )}
                          {r.status !== 'DISABLED' && (
                            <button
                              type="button"
                              onClick={() => void handleSetRoleStatus(r.internalRoleId, 'DISABLED')}
                              className="text-amber-700 hover:underline cursor-pointer"
                            >
                              Disable
                            </button>
                          )}
                          {r.status !== 'ARCHIVED' && (
                            <button
                              type="button"
                              onClick={() => void handleSetRoleStatus(r.internalRoleId, 'ARCHIVED')}
                              className="text-rose-700 hover:underline cursor-pointer"
                            >
                              Archive
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={handleCreateCustomRole}
              className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
            >
              <div className="flex items-center justify-between font-mono font-bold uppercase text-[11px]">
                <span className="flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-blue-700" />
                  <span>{editingRoleId ? `Edit Role (${editingRoleId})` : 'Create / Configure Role'}</span>
                </span>
                {editingRoleId && (
                  <button
                    type="button"
                    onClick={resetRoleForm}
                    className="text-[10px] underline font-normal cursor-pointer"
                  >
                    New Role
                  </button>
                )}
              </div>

              <select
                value={roleNamespace}
                disabled={Boolean(editingRoleId)}
                onChange={(e) => {
                  const nextNs = e.target.value as 'PLATFORM_ROLE' | 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY';
                  setRoleNamespace(nextNs);
                  setRolePermissions([]);
                }}
                className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="PLATFORM_ROLE">Namespace 1: PLATFORM_ROLE (Platform Staff)</option>
                <option value="INSTITUTIONAL_ROLE">Namespace 2: INSTITUTIONAL_ROLE (Office Personnel)</option>
                <option value="USER_CATEGORY">Namespace 3: USER_CATEGORY (Ordinary Users)</option>
              </select>

              <input
                type="text"
                required
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder="Role Display Name *"
                className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={roleDescription}
                onChange={(e) => setRoleDescription(e.target.value)}
                placeholder="Role scope description"
                className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />

              {roleNamespace !== 'PLATFORM_ROLE' && (
                <select
                  value={roleScopeTenantId}
                  onChange={(e) => setRoleScopeTenantId(e.target.value)}
                  className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">Global Template (All Institutions)</option>
                  {institutions.map((i) => (
                    <option key={i.tenantId} value={i.tenantId}>
                      Institution-Specific: {i.institutionName}
                    </option>
                  ))}
                </select>
              )}

              <div>
                <div className="font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Allowed Permissions for {roleNamespace} ({rolePermissions.length} selected)
                </div>
                <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 p-2 space-y-1 font-mono text-[10px]">
                  {(
                    permRegistry?.byRoleNamespace?.[roleNamespace] ||
                    (studio?.availablePermissions || []).map((k: string) => ({
                      key: k,
                      module: 'General',
                      label: k,
                      sensitive: false,
                    }))
                  ).map((p: any) => (
                    <label key={p.key} className="flex items-start gap-1.5 cursor-pointer py-0.5">
                      <input
                        type="checkbox"
                        checked={rolePermissions.includes(p.key)}
                        onChange={() => togglePerm(p.key)}
                        className="mt-0.5"
                      />
                      <span>
                        <strong>{p.key}</strong> · {p.label}{' '}
                        {p.sensitive ? <span className="text-amber-700">[SENSITIVE]</span> : null}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-2 space-y-1.5 font-mono text-[10px]">
                <div className="uppercase text-slate-500">Governance Policy Rules</div>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={policyRequireReason}
                    onChange={(e) => setPolicyRequireReason(e.target.checked)}
                  />
                  <span>Require reason on sensitive actions</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={policyDisableSelfApproval}
                    onChange={(e) => setPolicyDisableSelfApproval(e.target.checked)}
                  />
                  <span>Disable self-approval</span>
                </label>
                <input
                  type="text"
                  value={policySodRolesText}
                  onChange={(e) => setPolicySodRolesText(e.target.value)}
                  placeholder="SoD conflicting role IDs (csv, e.g. role_warden)"
                  className="w-full px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>

              <button
                type="submit"
                className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer"
              >
                {editingRoleId ? 'Save Role Changes' : 'Persist Role Template'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: FEATURE FLAGS */}
      {subTab === 'flags' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
              <span>Platform Feature Flags &amp; Per-Institution Rollout</span>
              <Flag className="w-3.5 h-3.5 text-blue-700" />
            </div>
            {(studio?.featureFlags || []).map((flag: any) => {
              const hasOverride =
                selectedTenantId &&
                flag.institutionOverrides &&
                Object.prototype.hasOwnProperty.call(flag.institutionOverrides, selectedTenantId);
              const effectiveForSelected = hasOverride
                ? Boolean(flag.institutionOverrides[selectedTenantId])
                : flag.globalState === 'ENABLED';
              return (
                <div key={flag.featureKey} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-950 dark:text-white">
                      {flag.label}{' '}
                      <span className="font-mono text-[10px] text-slate-500">({flag.featureKey})</span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">{flag.description}</div>
                    <div className="font-mono text-[10px] text-slate-500 mt-1">
                      Global State: {flag.globalState} · Category: {flag.category} · Min v{flag.minCompatibleVersion || '1.0.0'}
                      {hasOverride ? ' · TENANT OVERRIDE ACTIVE' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={flag.globalState}
                      onChange={(e) =>
                        void handleUpdateGlobalFlagState(
                          flag.featureKey,
                          e.target.value as 'ENABLED' | 'ROLLOUT' | 'DISABLED'
                        )
                      }
                      className="px-2 py-1.5 font-mono text-[10px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="ENABLED">Global: ENABLED</option>
                      <option value="ROLLOUT">Global: ROLLOUT</option>
                      <option value="DISABLED">Global: DISABLED</option>
                    </select>
                    {selectedTenantId && (
                      <button
                        type="button"
                        onClick={() => void handleToggleFlagOverride(flag.featureKey, effectiveForSelected)}
                        className={`px-3 py-1.5 font-mono text-[11px] font-semibold border cursor-pointer ${
                          effectiveForSelected
                            ? 'border-emerald-500 text-emerald-700 dark:text-emerald-400'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600'
                        }`}
                      >
                        Tenant: {effectiveForSelected ? 'ENABLED' : 'DISABLED'} (Toggle)
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleCreateFlag}
            className="lg:col-span-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px]">Define Feature Flag</div>
            <input
              type="text"
              required
              value={flagKey}
              onChange={(e) => setFlagKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder="flag_key (e.g. razorpay_adapter)"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="text"
              required
              value={flagLabel}
              onChange={(e) => setFlagLabel(e.target.value)}
              placeholder="Display Label *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <textarea
              rows={2}
              value={flagDescription}
              onChange={(e) => setFlagDescription(e.target.value)}
              placeholder="Feature rollout description"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={flagDefaultEnabled}
                onChange={(e) => setFlagDefaultEnabled(e.target.checked)}
              />
              <span>Enabled globally by default</span>
            </label>
            <button
              type="submit"
              className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Save Feature Flag
            </button>
          </form>
        </div>
      )}

      {/* SUB-TAB 3: ACADEMIC CONFIGURATION */}
      {subTab === 'academic' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2">
              <div className="font-mono text-[10px] uppercase text-slate-500 font-bold">
                Academic Sessions ({studio?.academicSessions?.length ?? 0})
              </div>
              {(studio?.academicSessions || []).map((s: any) => (
                <div key={s.id} className="font-mono text-[11px] flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1">
                  <span>{s.displayName} ({s.sessionCode})</span>
                  <span>{s.status}</span>
                </div>
              ))}
            </div>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2">
              <div className="font-mono text-[10px] uppercase text-slate-500 font-bold">
                Departments ({studio?.academicDepartments?.length ?? 0}) &amp; Student Categories ({studio?.studentCategories?.length ?? 0})
              </div>
              {(studio?.academicDepartments || []).map((d: any) => (
                <div key={d.id} className="font-mono text-[11px] flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1">
                  <span>[DEPT] {d.name} ({d.code})</span>
                  <span>{d.active ? 'ACTIVE' : 'INACTIVE'}</span>
                </div>
              ))}
              {(studio?.studentCategories || []).map((c: any) => (
                <div key={c.id} className="font-mono text-[11px] flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1">
                  <span>[CAT] {c.label} ({c.code})</span>
                  <span>{c.reservedQuotaEligible ? 'PRIORITY' : 'STANDARD'}</span>
                </div>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleSaveAcademic}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px]">
              Add Academic Session / Department / Category
            </div>
            <input
              type="text"
              value={acadSessionCode}
              onChange={(e) => setAcadSessionCode(e.target.value)}
              placeholder="Academic Session Code (e.g. 2027-28)"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={acadYearCode}
                onChange={(e) => setAcadYearCode(e.target.value.toUpperCase())}
                placeholder="Year Code (YR1)"
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={acadYearLabel}
                onChange={(e) => setAcadYearLabel(e.target.value)}
                placeholder="Year Label"
                className="px-2 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="number"
                min={1}
                max={8}
                value={acadYearNum}
                onChange={(e) => setAcadYearNum(Number(e.target.value))}
                placeholder="Order"
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={acadDeptName}
                onChange={(e) => setAcadDeptName(e.target.value)}
                placeholder="Department Name"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={acadDeptCode}
                onChange={(e) => setAcadDeptCode(e.target.value.toUpperCase())}
                placeholder="Dept Code"
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={acadCatName}
                onChange={(e) => setAcadCatName(e.target.value)}
                placeholder="Student Category Name"
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="text"
                value={acadCatCode}
                onChange={(e) => setAcadCatCode(e.target.value.toUpperCase())}
                placeholder="Category Code"
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer"
            >
              Save Academic Configuration
            </button>
          </form>
        </div>
      )}

      {/* SUB-TAB 4: CUSTOM FIELDS */}
      {subTab === 'fields' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500">
              Institution Custom Field Definitions ({studio?.fieldDefinitions?.length ?? 0})
            </div>
            {(studio?.fieldDefinitions || []).length === 0 ? (
              <div className="p-4 text-slate-500">No custom fields defined for the selected institution.</div>
            ) : (
              (studio?.fieldDefinitions || []).map((f: any) => (
                <div key={f.id} className="p-3.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">
                      {f.displayLabel} <span className="font-mono text-[10px] text-slate-500">({f.fieldKey})</span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {f.entityType} · {f.dataType} · {f.required ? 'REQUIRED' : 'OPTIONAL'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          <form
            onSubmit={handleAddCustomField}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px]">Add Custom Field</div>
            <input
              type="text"
              required
              value={fieldKey}
              onChange={(e) => setFieldKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder="field_key (e.g. guardian_phone) *"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="text"
              required
              value={fieldLabel}
              onChange={(e) => setFieldLabel(e.target.value)}
              placeholder="Field Label *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={fieldEntityType}
                onChange={(e) => setFieldEntityType(e.target.value)}
                className="px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="STUDENTS">STUDENTS</option>
                <option value="STAFF">STAFF</option>
                <option value="APPLICATIONS">APPLICATIONS</option>
                <option value="HOSTELS">HOSTELS</option>
                <option value="BUILDINGS">BUILDINGS</option>
                <option value="ROOMS">ROOMS</option>
              </select>
              <select
                value={fieldDataType}
                onChange={(e) => setFieldDataType(e.target.value)}
                className="px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="TEXT">TEXT</option>
                <option value="LONG_TEXT">LONG_TEXT</option>
                <option value="INTEGER">INTEGER</option>
                <option value="DECIMAL">DECIMAL</option>
                <option value="BOOLEAN">BOOLEAN</option>
                <option value="DATE">DATE</option>
                <option value="DATETIME">DATETIME</option>
                <option value="SINGLE_SELECT">SINGLE_SELECT</option>
                <option value="MULTI_SELECT">MULTI_SELECT</option>
              </select>
            </div>
            {(fieldDataType === 'SINGLE_SELECT' || fieldDataType === 'MULTI_SELECT') && (
              <input
                type="text"
                value={fieldOptionsText}
                onChange={(e) => setFieldOptionsText(e.target.value)}
                placeholder="Allowed Options (comma-separated, e.g. A+, B+, O+)"
                className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            )}
            <input
              type="text"
              value={fieldValidationRegex}
              onChange={(e) => setFieldValidationRegex(e.target.value)}
              placeholder="Optional Safe Validation Regex (e.g. ^[0-9]{10}$)"
              className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={fieldRequired}
                onChange={(e) => setFieldRequired(e.target.checked)}
              />
              <span>Required on submission</span>
            </label>
            <button
              type="submit"
              className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Persist Custom Field
            </button>
          </form>
        </div>
      )}

      {/* SUB-TAB 5: TEMPLATES & POLICY VERSIONS */}
      {subTab === 'templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-blue-700" />
                <span>Onboarding Templates ({studio?.templates?.length ?? 0})</span>
              </div>
              {(studio?.templates || []).map((t: any) => (
                <div key={t.id} className="p-3.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">{t.name}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {t.institutionType} · {(t.enabledModules || []).join(', ')}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500">
                Institutional Policy Versions ({studio?.policyVersions?.length ?? 0})
              </div>
              {(studio?.policyVersions || []).length === 0 ? (
                <div className="p-4 text-slate-500">No policy versions for selected institution yet.</div>
              ) : (
                (studio?.policyVersions || []).map((pv: any) => (
                  <div key={pv.id} className="p-3.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold">{pv.label}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        v{pv.versionNumber} · {pv.status}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <form
            onSubmit={handleAddTemplate}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px]">Create Onboarding Template</div>
            <input
              type="text"
              required
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              placeholder="Template Name (e.g. Engineering Campus Preset) *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <select
              value={tplType}
              onChange={(e) => setTplType(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="UNIVERSITY">UNIVERSITY</option>
              <option value="COLLEGE">COLLEGE</option>
              <option value="SCHOOL">SCHOOL</option>
              <option value="PRIVATE_HOSTEL">PRIVATE_HOSTEL</option>
            </select>
            <button
              type="submit"
              className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer"
            >
              Save Template
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
