/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Three-Tier Institutional Identity & Account Governance Panels:
 * - mode="office-personnel" (/dev/office-personnel): Office Personnel accounts (INSTITUTION_OWNER,
 *   INSTITUTION_ADMIN, CHIEF_WARDEN, WARDEN, DEPUTY_WARDEN, HOSTEL_OFFICE, ALLOCATION_OFFICER,
 *   INSTITUTIONAL_AUDITOR, CUSTOM_ROLE), role reassignment, and lifecycle suspension/revocation.
 * - mode="users-directory" (/dev/users-directory): Ordinary Users (students/residents), User Onboarding
 *   Policy (public signup toggle, pre-registration verification, allowed domains), single creation,
 *   and CSV/JSON bulk user import with preview + duplicate/identifier validation + execute.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Shield, Upload, UserPlus, Users } from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface ThreeTierAccountsPanelProps {
  mode: 'office-personnel' | 'users-directory';
  csrfToken: string;
  institutions: TenantBrandingConfig[];
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

const SAMPLE_USERS_CSV = `name,email,registrationNumber,yearNumber,department
Aarav Sharma,aarav.sharma@campus.edu,1SI25CS101,1,Computer Science
Diya Nair,diya.nair@campus.edu,1SI25EC102,1,Electronics`;

async function parseJsonSafe(res: Response): Promise<any> {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const ThreeTierAccountsPanel: React.FC<ThreeTierAccountsPanelProps> = ({
  mode,
  csrfToken,
  institutions,
  onNotify,
}) => {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(institutions[0]?.tenantId || '');
  const [loading, setLoading] = useState(true);
  const [personnel, setPersonnel] = useState<any[]>([]);
  const [ordinaryUsers, setOrdinaryUsers] = useState<any[]>([]);
  const [institutionalRoles, setInstitutionalRoles] = useState<any[]>([]);
  const [userCategoryRoles, setUserCategoryRoles] = useState<any[]>([]);
  const [buildings, setBuildings] = useState<any[]>([]);

  // Office Personnel Create Form
  const [opName, setOpName] = useState('');
  const [opEmail, setOpEmail] = useState('');
  const [opRoleId, setOpRoleId] = useState('role_warden');
  const [opBuildingId, setOpBuildingId] = useState('');
  const [opPassword, setOpPassword] = useState('');
  const [issuedTempCred, setIssuedTempCred] = useState<{ email: string; password: string } | null>(null);

  // Ordinary User Create Form
  const [usrName, setUsrName] = useState('');
  const [usrEmail, setUsrEmail] = useState('');
  const [usrRegNo, setUsrRegNo] = useState('');
  const [usrCatRoleId, setUsrCatRoleId] = useState('role_student');
  const [usrActivation, setUsrActivation] = useState<'ACTIVE' | 'PRE_REGISTERED'>('PRE_REGISTERED');
  const [usrPassword, setUsrPassword] = useState('');

  // Onboarding Policy Form
  const [allowSelfSignup, setAllowSelfSignup] = useState(false);
  const [requirePreRegMatch, setRequirePreRegMatch] = useState(true);
  const [requireEmailVerif, setRequireEmailVerif] = useState(true);
  const [allowedDomainsText, setAllowedDomainsText] = useState('');
  const [defaultUserCatRoleId, setDefaultUserCatRoleId] = useState('role_student');

  // Bulk Import State
  const [importFormat, setImportFormat] = useState<'CSV' | 'JSON'>('CSV');
  const [importContent, setImportContent] = useState<string>(SAMPLE_USERS_CSV);
  const [importActivation, setImportActivation] = useState<'PRE_REGISTERED' | 'ACTIVE'>('PRE_REGISTERED');
  const [importPreview, setImportPreview] = useState<any>(null);

  useEffect(() => {
    if (!selectedTenantId && institutions.length > 0) {
      setSelectedTenantId(institutions[0].tenantId);
    }
  }, [institutions, selectedTenantId]);

  const loadData = useCallback(async () => {
    if (!selectedTenantId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [instRolesRes, catRolesRes] = await Promise.all([
        fetch(
          `/api/v1/developer/control-plane/roles?roleNamespace=INSTITUTIONAL_ROLE&tenantId=${encodeURIComponent(
            selectedTenantId
          )}`,
          { credentials: 'include' }
        ),
        fetch(
          `/api/v1/developer/control-plane/roles?roleNamespace=USER_CATEGORY&tenantId=${encodeURIComponent(
            selectedTenantId
          )}`,
          { credentials: 'include' }
        ),
      ]);
      const [instRolesData, catRolesData] = await Promise.all([
        parseJsonSafe(instRolesRes),
        parseJsonSafe(catRolesRes),
      ]);
      if (!instRolesRes.ok || !instRolesData?.ok) {
        onNotify(
          'err',
          instRolesData?.error?.message ||
            `Failed to load institutional roles (HTTP ${instRolesRes.status}).`
        );
      } else {
        setInstitutionalRoles(instRolesData.roles || []);
      }
      if (!catRolesRes.ok || !catRolesData?.ok) {
        onNotify(
          'err',
          catRolesData?.error?.message ||
            `Failed to load user category roles (HTTP ${catRolesRes.status}).`
        );
      } else {
        setUserCategoryRoles(catRolesData.roles || []);
      }

      if (mode === 'office-personnel') {
        const [perRes, hierRes] = await Promise.all([
          fetch(
            `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/office-personnel`,
            { credentials: 'include' }
          ),
          fetch(
            `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/hierarchy`,
            { credentials: 'include' }
          ),
        ]);
        const [perData, hierData] = await Promise.all([
          parseJsonSafe(perRes),
          parseJsonSafe(hierRes),
        ]);
        if (!perRes.ok || !perData?.ok) {
          onNotify(
            'err',
            perData?.error?.message || `Failed to load office personnel (HTTP ${perRes.status}).`
          );
        } else {
          setPersonnel(perData.officePersonnel || []);
        }
        if (!hierRes.ok || !hierData?.ok) {
          onNotify(
            'err',
            hierData?.error?.message || `Failed to load buildings hierarchy (HTTP ${hierRes.status}).`
          );
        } else {
          setBuildings(hierData.buildings || []);
        }
      } else {
        const usrRes = await fetch(
          `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/users`,
          { credentials: 'include' }
        );
        const usrData = await parseJsonSafe(usrRes);
        if (!usrRes.ok || !usrData?.ok) {
          onNotify(
            'err',
            usrData?.error?.message || `Failed to load ordinary users (HTTP ${usrRes.status}).`
          );
        } else {
          setOrdinaryUsers(usrData.users || []);
          const pol = usrData.onboardingPolicy;
          if (pol) {
            setAllowSelfSignup(Boolean(pol.allowPublicSelfSignup));
            setRequirePreRegMatch(pol.requirePreRegistrationMatch !== false);
            setRequireEmailVerif(pol.requireEmailVerification !== false);
            setAllowedDomainsText((pol.allowedEmailDomains || []).join(', '));
            setDefaultUserCatRoleId(pol.defaultUserCategoryRoleId || 'role_student');
          }
        }
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [selectedTenantId, mode, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sendMutation = async (url: string, method: 'POST' | 'PATCH', body: unknown) => {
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

  // Office Personnel Handlers
  const handleCreateOfficePersonnel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/office-personnel`,
        'POST',
        {
          name: opName,
          email: opEmail,
          primaryRoleId: opRoleId,
          assignedBuildingId: opBuildingId || undefined,
          password: opPassword.trim() || undefined,
        }
      );
      setIssuedTempCred(
        data.temporaryPassword ? { email: data.user.email, password: data.temporaryPassword } : null
      );
      setOpName('');
      setOpEmail('');
      setOpPassword('');
      onNotify('ok', `Office Personnel '${data.user.email}' provisioned inside tenant boundary.`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleUpdateOfficeStatus = async (userId: string, activationStatus: 'ACTIVE' | 'SUSPENDED' | 'REVOKED') => {
    try {
      await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(
          selectedTenantId
        )}/office-personnel/${encodeURIComponent(userId)}`,
        'PATCH',
        { activationStatus, reason: `Lifecycle changed to ${activationStatus} via /dev/office-personnel.` }
      );
      onNotify('ok', `Office Personnel status updated to ${activationStatus} (sessions revoked if suspended/revoked).`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Ordinary Users Handlers
  const handleSaveOnboardingPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const domains = allowedDomainsText
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/onboarding-policy`,
        'PATCH',
        {
          allowPublicSelfSignup: allowSelfSignup,
          requirePreRegistrationMatch: requirePreRegMatch,
          requireEmailVerification: requireEmailVerif,
          allowedEmailDomains: domains,
          defaultUserCategoryRoleId: defaultUserCatRoleId,
        }
      );
      onNotify('ok', 'Institutional user onboarding policy updated.');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleCreateOrdinaryUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/users`,
        'POST',
        {
          name: usrName,
          email: usrEmail,
          registrationNumber: usrRegNo || undefined,
          userCategoryRoleId: usrCatRoleId,
          activationStatus: usrActivation,
          password: usrPassword.trim() || undefined,
        }
      );
      setIssuedTempCred(
        data.temporaryPassword ? { email: data.user.email, password: data.temporaryPassword } : null
      );
      setUsrName('');
      setUsrEmail('');
      setUsrRegNo('');
      setUsrPassword('');
      onNotify('ok', `Ordinary user '${data.user.email}' created (${data.user.activationStatus}).`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handlePreviewUserImport = async () => {
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/users/import/preview`,
        'POST',
        {
          format: importFormat,
          content: importContent,
          defaultUserCategoryRoleId: usrCatRoleId,
        }
      );
      setImportPreview(data.preview);
      onNotify(
        'ok',
        `Previewed ${data.preview.totalRows} row(s): ${data.preview.validCount} ready, ${data.preview.duplicateCount} duplicates, ${data.preview.errorCount} invalid.`
      );
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleExecuteUserImport = async () => {
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenantId)}/users/import/execute`,
        'POST',
        {
          format: importFormat,
          content: importContent,
          activationStatus: importActivation,
          defaultUserCategoryRoleId: usrCatRoleId,
        }
      );
      setImportPreview(null);
      onNotify(
        'ok',
        `Bulk import committed ${data.importedCount} user(s) (${data.skippedCount} skipped/duplicates).`
      );
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleUpdateUserLifecycle = async (
    userId: string,
    activationStatus: 'ACTIVE' | 'SUSPENDED' | 'REVOKED'
  ) => {
    try {
      await sendMutation(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(
          selectedTenantId
        )}/users/${encodeURIComponent(userId)}/lifecycle`,
        'PATCH',
        { activationStatus, reason: `Updated to ${activationStatus} via /dev/users-directory.` }
      );
      onNotify('ok', `User lifecycle updated to ${activationStatus}.`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  return (
    <div className="space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            {mode === 'office-personnel'
              ? 'Tier 2 · Institutional Office Personnel'
              : 'Tier 3 · Ordinary Users & Bulk Import'}
          </h2>
          <p className="text-slate-500 mt-0.5">
            {mode === 'office-personnel'
              ? 'Manage tenant-scoped OFFICE_PERSONNEL accounts (wardens, hostel office, allocation officers, auditors). Assigning roles never crosses accountCategory boundaries.'
              : 'Manage ORDINARY_USER (student/resident) accounts, pre-registration & onboarding policies, and validated CSV/JSON bulk imports.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedTenantId}
            onChange={(e) => setSelectedTenantId(e.target.value)}
            className="px-3 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          >
            {institutions.map((i) => (
              <option key={i.tenantId} value={i.tenantId}>
                {i.institutionName} ({i.slug})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadData()}
            className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {issuedTempCred && (
        <div className="p-3.5 border border-emerald-400 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 font-mono flex items-center justify-between gap-3">
          <span>
            <strong>Provisioned Initial Credential:</strong> {issuedTempCred.email} /{' '}
            <span className="select-all">{issuedTempCred.password}</span>
          </span>
          <button
            type="button"
            onClick={() => setIssuedTempCred(null)}
            className="underline text-[10px] cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {mode === 'office-personnel' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
              <span>Office Personnel Directory ({personnel.length})</span>
              <Shield className="w-3.5 h-3.5 text-blue-700" />
            </div>
            {personnel.length === 0 ? (
              <div className="p-5 text-slate-500">No Office Personnel accounts recorded for this institution.</div>
            ) : (
              personnel.map((p) => (
                <div key={p.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-950 dark:text-white">
                      {p.name}{' '}
                      <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400">
                        {p.canonicalRole} ({p.internalRoleId})
                      </span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {p.email} · Tier: {p.accountCategory || 'OFFICE_PERSONNEL'} · Status:{' '}
                      <strong>{p.activationStatus || (p.active ? 'ACTIVE' : 'SUSPENDED')}</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    {!p.active && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOfficeStatus(p.id, 'ACTIVE')}
                        className="px-2 py-1 bg-emerald-700 text-white cursor-pointer"
                      >
                        Activate
                      </button>
                    )}
                    {p.active && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOfficeStatus(p.id, 'SUSPENDED')}
                        className="px-2 py-1 border border-amber-500 text-amber-800 dark:text-amber-300 cursor-pointer"
                      >
                        Suspend
                      </button>
                    )}
                    {p.activationStatus !== 'REVOKED' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOfficeStatus(p.id, 'REVOKED')}
                        className="px-2 py-1 border border-rose-400 text-rose-700 cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={handleCreateOfficePersonnel}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 text-blue-700" />
              <span>Provision Office Personnel Account</span>
            </div>
            <input
              type="text"
              required
              value={opName}
              onChange={(e) => setOpName(e.target.value)}
              placeholder="Full Name *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <input
              type="email"
              required
              value={opEmail}
              onChange={(e) => setOpEmail(e.target.value)}
              placeholder="staff.member@institution.edu *"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <select
              value={opRoleId}
              onChange={(e) => setOpRoleId(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {institutionalRoles.map((r) => (
                <option key={r.internalRoleId} value={r.internalRoleId}>
                  {r.displayName} ({r.internalRoleId})
                </option>
              ))}
            </select>
            {buildings.length > 0 && (
              <select
                value={opBuildingId}
                onChange={(e) => setOpBuildingId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Institution-Wide / No Specific Hostel</option>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    Building Scope: {b.name} ({b.code})
                  </option>
                ))}
              </select>
            )}
            <input
              type="password"
              value={opPassword}
              onChange={(e) => setOpPassword(e.target.value)}
              placeholder="Optional initial password (auto-generated if blank)"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button type="submit" className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer">
              Create Office Personnel Account
            </button>
          </form>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Onboarding Policy */}
            <form
              onSubmit={handleSaveOnboardingPolicy}
              className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
            >
              <div className="font-mono font-bold uppercase text-[11px]">User Onboarding Policy</div>
              <label className="flex items-center gap-2 font-mono cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowSelfSignup}
                  onChange={(e) => setAllowSelfSignup(e.target.checked)}
                />
                <span>Allow Public Self-Signup / Account Activation</span>
              </label>
              <label className="flex items-center gap-2 font-mono cursor-pointer">
                <input
                  type="checkbox"
                  checked={requirePreRegMatch}
                  onChange={(e) => setRequirePreRegMatch(e.target.checked)}
                />
                <span>Require Pre-Registered Roster Match</span>
              </label>
              <label className="flex items-center gap-2 font-mono cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireEmailVerif}
                  onChange={(e) => setRequireEmailVerif(e.target.checked)}
                />
                <span>Require Email Verification on Activation</span>
              </label>
              <input
                type="text"
                value={allowedDomainsText}
                onChange={(e) => setAllowedDomainsText(e.target.value)}
                placeholder="Allowed email domains (csv, e.g. sit.ac.in)"
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={defaultUserCatRoleId}
                onChange={(e) => setDefaultUserCatRoleId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {userCategoryRoles.map((r) => (
                  <option key={r.internalRoleId} value={r.internalRoleId}>
                    Default Category: {r.displayName}
                  </option>
                ))}
              </select>
              <button type="submit" className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer">
                Save Onboarding Policy
              </button>
            </form>

            {/* Single Ordinary User Create */}
            <form
              onSubmit={handleCreateOrdinaryUser}
              className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
            >
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <UserPlus className="w-3.5 h-3.5 text-blue-700" />
                <span>Create / Pre-Register Ordinary User (Tier 3)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={usrName}
                  onChange={(e) => setUsrName(e.target.value)}
                  placeholder="Full Name *"
                  className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="email"
                  required
                  value={usrEmail}
                  onChange={(e) => setUsrEmail(e.target.value)}
                  placeholder="student@campus.edu *"
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="text"
                  value={usrRegNo}
                  onChange={(e) => setUsrRegNo(e.target.value)}
                  placeholder="Registration Number (optional)"
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <select
                  value={usrCatRoleId}
                  onChange={(e) => setUsrCatRoleId(e.target.value)}
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {userCategoryRoles.map((r) => (
                    <option key={r.internalRoleId} value={r.internalRoleId}>
                      {r.displayName} ({r.internalRoleId})
                    </option>
                  ))}
                </select>
                <select
                  value={usrActivation}
                  onChange={(e) => setUsrActivation(e.target.value as 'ACTIVE' | 'PRE_REGISTERED')}
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="PRE_REGISTERED">PRE_REGISTERED (Awaiting Activation)</option>
                  <option value="ACTIVE">ACTIVE (Immediate Access)</option>
                </select>
                <input
                  type="password"
                  value={usrPassword}
                  onChange={(e) => setUsrPassword(e.target.value)}
                  placeholder="Optional password (if ACTIVE)"
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <button type="submit" className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer">
                Create / Pre-Register Ordinary User
              </button>
            </form>
          </div>

          {/* Bulk Import */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5 text-blue-700" />
                <span>Bulk User Import (CSV / JSON with Identifier &amp; Duplicate Validation)</span>
              </div>
              <div className="flex gap-2">
                <select
                  value={importFormat}
                  onChange={(e) => setImportFormat(e.target.value as 'CSV' | 'JSON')}
                  className="px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="CSV">CSV</option>
                  <option value="JSON">JSON</option>
                </select>
                <select
                  value={importActivation}
                  onChange={(e) => setImportActivation(e.target.value as 'PRE_REGISTERED' | 'ACTIVE')}
                  className="px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="PRE_REGISTERED">Import as PRE_REGISTERED</option>
                  <option value="ACTIVE">Import as ACTIVE</option>
                </select>
              </div>
            </div>
            <textarea
              rows={5}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              className="w-full p-2.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handlePreviewUserImport()}
                className="px-4 py-2 border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
              >
                1. Preview &amp; Validate Batch
              </button>
              <button
                type="button"
                disabled={!importPreview || importPreview.validCount === 0}
                onClick={() => void handleExecuteUserImport()}
                className="px-4 py-2 bg-blue-700 text-white font-semibold disabled:opacity-40 cursor-pointer"
              >
                2. Commit Valid Users ({importPreview?.validCount ?? 0})
              </button>
            </div>
            {importPreview && (
              <div className="p-3 border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1">
                <div>
                  Rows: {importPreview.totalRows} · Valid: {importPreview.validCount} · Duplicates:{' '}
                  {importPreview.duplicateCount} · Errors: {importPreview.errorCount}
                </div>
                {(importPreview.rows || []).slice(0, 8).map((r: any) => (
                  <div key={r.rowNumber} className={r.status === 'VALID' ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700'}>
                    Row {r.rowNumber} [{r.status}] {r.email} ({r.registrationNumber || 'no-reg'}) {r.errors?.join('; ')}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Ordinary Users Directory */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
              <span>Ordinary Users Directory ({ordinaryUsers.length})</span>
              <Users className="w-3.5 h-3.5 text-blue-700" />
            </div>
            {ordinaryUsers.length === 0 ? (
              <div className="p-5 text-slate-500">No ordinary users registered for this institution yet.</div>
            ) : (
              ordinaryUsers.slice(0, 60).map((u) => (
                <div key={u.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-950 dark:text-white">
                      {u.name}{' '}
                      <span className="font-mono text-[10px] text-slate-500">
                        {u.registrationNumber || u.id}
                      </span>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {u.email} · Tier: {u.accountCategory || 'ORDINARY_USER'} · Category: {u.internalRoleId} ·{' '}
                      <strong>{u.activationStatus || (u.active ? 'ACTIVE' : 'SUSPENDED')}</strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    {!u.active && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateUserLifecycle(u.id, 'ACTIVE')}
                        className="px-2 py-1 bg-emerald-700 text-white cursor-pointer"
                      >
                        Activate
                      </button>
                    )}
                    {u.active && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateUserLifecycle(u.id, 'SUSPENDED')}
                        className="px-2 py-1 border border-amber-500 text-amber-800 dark:text-amber-300 cursor-pointer"
                      >
                        Suspend
                      </button>
                    )}
                    {u.activationStatus !== 'REVOKED' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateUserLifecycle(u.id, 'REVOKED')}
                        className="px-2 py-1 border border-rose-400 text-rose-700 cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
