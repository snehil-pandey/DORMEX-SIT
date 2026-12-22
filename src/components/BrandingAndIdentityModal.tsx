/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Platform Identity & Multi-Tenant White-Label Branding Configuration Studio.
 * Enforces the architectural distinction between:
 *  1. Internal Identity (immutable stable IDs, database keys, audit references)
 *  2. Display Identity (configurable platform name initially "DORMEX", logo monogram, login & email identity)
 *  3. Tenant Identity (institution-specific display name e.g. "Residence Central", "Campus Living",
 *     building/room/seat terminology, role display labels, and navigation labels).
 */

import React, { useState } from 'react';
import { ConfigurationDraftValidation, PlatformStateSnapshot, TenantBrandingConfig } from '../domain/types';
import { CheckCircle2, Lock, Sliders, X, AlertCircle } from 'lucide-react';

interface BrandingAndIdentityModalProps {
  state: PlatformStateSnapshot;
  activeTenant: TenantBrandingConfig;
  onClose: () => void;
  onApplyBranding: (payload: {
    tenantId: string;
    platformUpdates?: Record<string, unknown>;
    tenantUpdates?: Record<string, unknown>;
    dryRunOnly?: boolean;
  }) => Promise<ConfigurationDraftValidation | null>;
}

export const BrandingAndIdentityModal: React.FC<BrandingAndIdentityModalProps> = ({
  state,
  activeTenant,
  onClose,
  onApplyBranding,
}) => {
  // Platform Display Identity State (controlled by Platform Developers / SUPER_ADMIN)
  const [productName, setProductName] = useState(state.platformIdentity.productName);
  const [logoMonogram, setLogoMonogram] = useState(state.platformIdentity.logoMonogram);
  const [loginPageTitle, setLoginPageTitle] = useState(state.platformIdentity.loginPageTitle);
  const [emailSenderName, setEmailSenderName] = useState(state.platformIdentity.emailSenderName);
  const [customDomainPrimary, setCustomDomainPrimary] = useState(state.platformIdentity.customDomainPrimary);

  // Tenant Institutional Identity State (controlled by Authorized Institution Administrators)
  const [institutionName, setInstitutionName] = useState(activeTenant.institutionName);
  const [systemDisplayName, setSystemDisplayName] = useState(activeTenant.systemDisplayName);
  const [customDomain, setCustomDomain] = useState(activeTenant.customDomain);

  // Terminology State
  const [buildingSingular, setBuildingSingular] = useState(activeTenant.terminology.buildingSingular);
  const [buildingPlural, setBuildingPlural] = useState(activeTenant.terminology.buildingPlural);
  const [roomSingular, setRoomSingular] = useState(activeTenant.terminology.roomSingular);
  const [seatSingular, setSeatSingular] = useState(activeTenant.terminology.seatSingular);
  const [waitingRoomLabel, setWaitingRoomLabel] = useState(activeTenant.terminology.waitingRoomLabel);

  // Role Labels State
  const [chiefWardenLabel, setChiefWardenLabel] = useState(activeTenant.roleLabels.CHIEF_WARDEN);
  const [wardenLabel, setWardenLabel] = useState(activeTenant.roleLabels.WARDEN);
  const [deputyLabel, setDeputyLabel] = useState(activeTenant.roleLabels.DEPUTY_WARDEN);
  const [officeLabel, setOfficeLabel] = useState(activeTenant.roleLabels.HOSTEL_OFFICE);
  const [studentLabel, setStudentLabel] = useState(activeTenant.roleLabels.STUDENT);

  const [dryRunResult, setDryRunResult] = useState<ConfigurationDraftValidation | null>(null);
  const [appliedSuccess, setAppliedSuccess] = useState(false);

  const buildPayload = (dryRunOnly: boolean) => ({
    tenantId: activeTenant.tenantId,
    dryRunOnly,
    platformUpdates: {
      productName,
      logoMonogram,
      loginPageTitle,
      emailSenderName,
      customDomainPrimary,
    },
    tenantUpdates: {
      institutionName,
      systemDisplayName,
      customDomain,
      terminology: {
        ...activeTenant.terminology,
        buildingSingular,
        buildingPlural,
        roomSingular,
        seatSingular,
        waitingRoomLabel,
      },
      roleLabels: {
        ...activeTenant.roleLabels,
        CHIEF_WARDEN: chiefWardenLabel,
        WARDEN: wardenLabel,
        DEPUTY_WARDEN: deputyLabel,
        HOSTEL_OFFICE: officeLabel,
        STUDENT: studentLabel,
      },
    },
  });

  const handleDryRun = async () => {
    setAppliedSuccess(false);
    const res = await onApplyBranding(buildPayload(true));
    if (res) setDryRunResult(res);
  };

  const handleCommitBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await onApplyBranding(buildPayload(false));
    if (res) {
      setDryRunResult(res);
      if (res.valid) setAppliedSuccess(true);
    }
  };

  const applyPreset = (preset: 'DORMEX_DEFAULT' | 'RESIDENCE_CENTRAL' | 'CAMPUS_LIVING') => {
    if (preset === 'DORMEX_DEFAULT') {
      setProductName('DORMEX');
      setLogoMonogram('DX');
      setSystemDisplayName('DORMEX');
      setBuildingSingular('Hostel Building');
      setBuildingPlural('Hostel Buildings');
      setRoomSingular('Room');
      setSeatSingular('Seat / Cot');
      setWaitingRoomLabel('Waiting Room');
      setChiefWardenLabel('Chief Warden');
      setWardenLabel('Warden');
      setDeputyLabel('Deputy Warden');
      setOfficeLabel('Hostel Office');
      setStudentLabel('Student Resident');
    } else if (preset === 'RESIDENCE_CENTRAL') {
      setProductName('DORMEX');
      setSystemDisplayName('Residence Central');
      setBuildingSingular('Residence Hall');
      setBuildingPlural('Residence Halls');
      setRoomSingular('Suite');
      setSeatSingular('Bed Space');
      setWaitingRoomLabel('Placement Queue');
      setChiefWardenLabel('Director of Residential Life');
      setWardenLabel('Hall Master');
      setDeputyLabel('Associate Hall Fellow');
      setOfficeLabel('Housing Registry Office');
      setStudentLabel('Residential Scholar');
    } else {
      setProductName('CAMPUS LIVING');
      setLogoMonogram('CL');
      setSystemDisplayName('Campus Living');
      setBuildingSingular('Living Block');
      setBuildingPlural('Living Blocks');
      setRoomSingular('Apartment Unit');
      setSeatSingular('Resident Berth');
      setWaitingRoomLabel('Live Selection Lobby');
      setChiefWardenLabel('Campus Housing Dean');
      setWardenLabel('Block Director');
      setDeputyLabel('Assistant Block Coordinator');
      setOfficeLabel('Accommodation Operations Desk');
      setStudentLabel('Campus Resident');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="branding-studio-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-4xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-2xl my-8 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Platform Identity &amp; Multi-Tenant White-Label Configuration Engine
            </div>
            <h2 id="branding-studio-title" className="mt-1 text-lg font-bold font-display text-slate-900 dark:text-white">
              Configurable Platform Identity, Institutional Branding &amp; Terminology
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Identity & Branding Studio"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Architectural Distinction Matrix */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
              <Lock className="h-3.5 w-3.5 text-slate-500" />
              <span>1. Internal Identity (Immutable)</span>
            </div>
            <div className="mt-1.5 font-mono text-[11px] text-slate-500 space-y-0.5">
              <div>Platform ID: {state.platformIdentity.internalPlatformId}</div>
              <div>Tenant ID: {activeTenant.tenantId}</div>
              <div>Role Keys: CHIEF_WARDEN, WARDEN…</div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
            <div className="font-semibold text-slate-900 dark:text-white">
              2. Display Identity (Platform Developers)
            </div>
            <div className="mt-1.5 text-slate-600 dark:text-slate-400">
              Platform product name (default <strong>DORMEX</strong>), monogram, login identity, and notification sender branding.
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3">
            <div className="font-semibold text-slate-900 dark:text-white">
              3. Tenant Identity (Institution Admins)
            </div>
            <div className="mt-1.5 text-slate-600 dark:text-slate-400">
              Institution display name, system alias (e.g., <em>Residence Central</em>, <em>Campus Living</em>), building/room labels &amp; role terminology.
            </div>
          </div>
        </div>

        {/* One-Click Identity Presets */}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-slate-600 dark:text-slate-400">Load Quick Identity Preset:</span>
          <button
            type="button"
            onClick={() => applyPreset('DORMEX_DEFAULT')}
            className="rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Default: DORMEX Institutional
          </button>
          <button
            type="button"
            onClick={() => applyPreset('RESIDENCE_CENTRAL')}
            className="rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Preset: Residence Central (University Suites)
          </button>
          <button
            type="button"
            onClick={() => applyPreset('CAMPUS_LIVING')}
            className="rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Preset: Campus Living (Modern Blocks)
          </button>
        </div>

        <form onSubmit={handleCommitBranding} className="mt-5 space-y-5">
          {/* Layer A: Platform Developer Identity Settings */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              A. Platform Product Identity (Controlled by Platform Developers)
            </div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="plat-name-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Platform / Product Name
                </label>
                <input
                  id="plat-name-input"
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold"
                />
              </div>
              <div>
                <label htmlFor="plat-mono-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Logo Monogram
                </label>
                <input
                  id="plat-mono-input"
                  type="text"
                  maxLength={3}
                  value={logoMonogram}
                  onChange={(e) => setLogoMonogram(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label htmlFor="plat-email-input" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Notification / Email Branding
                </label>
                <input
                  id="plat-email-input"
                  type="text"
                  value={emailSenderName}
                  onChange={(e) => setEmailSenderName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Layer B: Tenant Institutional Branding & Terminology */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              B. Institution Display Name &amp; Terminology ({activeTenant.tenantId})
            </div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="ten-inst-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Institution Display Name
                </label>
                <input
                  id="ten-inst-name"
                  type="text"
                  value={institutionName}
                  onChange={(e) => setInstitutionName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="ten-sys-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Institution System Name
                </label>
                <input
                  id="ten-sys-name"
                  type="text"
                  value={systemDisplayName}
                  onChange={(e) => setSystemDisplayName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold"
                />
              </div>
              <div>
                <label htmlFor="ten-domain" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Custom Domain Mapping
                </label>
                <input
                  id="ten-domain"
                  type="text"
                  value={customDomain}
                  onChange={(e) => setCustomDomain(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="term-bldg" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Building Label
                </label>
                <input
                  id="term-bldg"
                  type="text"
                  value={buildingSingular}
                  onChange={(e) => setBuildingSingular(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="term-room" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Room Label
                </label>
                <input
                  id="term-room"
                  type="text"
                  value={roomSingular}
                  onChange={(e) => setRoomSingular(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="term-seat" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Seat / Bed Label
                </label>
                <input
                  id="term-seat"
                  type="text"
                  value={seatSingular}
                  onChange={(e) => setSeatSingular(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="term-wr" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Queue / Waiting Room Label
                </label>
                <input
                  id="term-wr"
                  type="text"
                  value={waitingRoomLabel}
                  onChange={(e) => setWaitingRoomLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Layer C: Configurable Role Labels */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              C. Configurable Role Display Names (Mapped to Canonical Permission Sets)
            </div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-5 gap-2.5">
              <div>
                <label htmlFor="rl-chief" className="block text-[11px] font-mono text-slate-500">
                  CHIEF_WARDEN
                </label>
                <input
                  id="rl-chief"
                  type="text"
                  value={chiefWardenLabel}
                  onChange={(e) => setChiefWardenLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="rl-warden" className="block text-[11px] font-mono text-slate-500">
                  WARDEN
                </label>
                <input
                  id="rl-warden"
                  type="text"
                  value={wardenLabel}
                  onChange={(e) => setWardenLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="rl-deputy" className="block text-[11px] font-mono text-slate-500">
                  DEPUTY_WARDEN
                </label>
                <input
                  id="rl-deputy"
                  type="text"
                  value={deputyLabel}
                  onChange={(e) => setDeputyLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="rl-office" className="block text-[11px] font-mono text-slate-500">
                  HOSTEL_OFFICE
                </label>
                <input
                  id="rl-office"
                  type="text"
                  value={officeLabel}
                  onChange={(e) => setOfficeLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label htmlFor="rl-student" className="block text-[11px] font-mono text-slate-500">
                  STUDENT
                </label>
                <input
                  id="rl-student"
                  type="text"
                  value={studentLabel}
                  onChange={(e) => setStudentLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Configuration Change Safety Impact Preview */}
          {dryRunResult && (
            <div
              className={`rounded-xl border p-4 text-xs ${
                dryRunResult.valid
                  ? 'border-emerald-600/40 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-200'
                  : 'border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-900 dark:text-red-200'
              }`}
            >
              <div className="font-semibold flex items-center gap-2">
                {dryRunResult.valid ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
                )}
                <span>
                  {appliedSuccess
                    ? 'Identity & Branding Configuration Applied Live Across Platform'
                    : dryRunResult.valid
                    ? 'Dry-Run Impact Analysis Passed: Safe to Apply'
                    : 'Configuration Validation Failed'}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-[11px]">
                Affected Users: {dryRunResult.impactSummary.affectedUsersCount} · Affected Buildings:{' '}
                {dryRunResult.impactSummary.affectedBuildingsCount} · Active Turns:{' '}
                {dryRunResult.impactSummary.activeAllocationTurnsCount} · Internal IDs Preserved:{' '}
                {dryRunResult.impactSummary.preservesInternalIds ? 'YES (100%)' : 'NO'}
              </div>
              {dryRunResult.errors.length > 0 && (
                <ul className="mt-1 list-disc list-inside">
                  {dryRunResult.errors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={handleDryRun}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Run Impact Preview (Dry-Run)
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
            >
              Apply Identity &amp; Branding Configuration
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
