/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Complete Institution Lifecycle & Safe 10-Step Provisioning Panel (/dev/institutions).
 *
 * Enforces:
 * - Explicit multi-stage lifecycle: DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PROVISIONING -> ACTIVE
 * - Separate approval and provisioning stages (submitting a form never auto-activates an institution).
 * - Branding, domain, contact, module enablement, readiness checks, suspend/restore, and institution audit trail.
 * - Idempotent 10-step provisioning with interruption recovery and initial/additional admin invitation.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  UserPlus,
} from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface InstitutionLifecyclePanelProps {
  csrfToken: string;
  institutions: (TenantBrandingConfig & { stats?: any })[];
  accessRequests: any[];
  onRefreshParent: () => Promise<void>;
  onNavigate: (path: string) => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onReviewPublicAccessRequest: (id: string, decision: 'APPROVED' | 'REJECTED') => Promise<void>;
}

const ALL_MODULES = [
  'allocationEngine',
  'waitingRoom',
  'floorPlanVisualizer',
  'wishlistInvitations',
  'roomChangeTransfers',
  'feeLifecycle',
  'documentVerification',
  'keyDispatchClearance',
  'complaintsMaintenance',
];

export const InstitutionLifecyclePanel: React.FC<InstitutionLifecyclePanelProps> = ({
  csrfToken,
  institutions,
  accessRequests,
  onRefreshParent,
  onNavigate,
  onNotify,
  onReviewPublicAccessRequest,
}) => {
  const [selectedTenantId, setSelectedTenantId] = useState<string>(institutions[0]?.tenantId || '');
  const [directorySearch, setDirectorySearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<string>('ALL');
  const [showDraftWizard, setShowDraftWizard] = useState(false);

  // Draft Creation Form State
  const [draftName, setDraftName] = useState('');
  const [draftSlug, setDraftSlug] = useState('');
  const [draftInstitutionType, setDraftInstitutionType] = useState('University');
  const [draftDisplayName, setDraftDisplayName] = useState('');
  const [draftLogoText, setDraftLogoText] = useState('');
  const [draftDomain, setDraftDomain] = useState('');
  const [draftEmail, setDraftEmail] = useState('');
  const [draftPhone, setDraftPhone] = useState('');
  const [draftAddress, setDraftAddress] = useState('');
  const [draftModules, setDraftModules] = useState<string[]>([
    'allocationEngine',
    'waitingRoom',
    'floorPlanVisualizer',
    'feeLifecycle',
    'documentVerification',
  ]);
  const [creatingDraft, setCreatingDraft] = useState(false);

  // Selected Institution Deep State
  const [readiness, setReadiness] = useState<any>(null);
  const [instAudit, setInstAudit] = useState<any[]>([]);
  const [provRuns, setProvRuns] = useState<any[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  // Profile Edit State
  const [editingProfile, setEditingProfile] = useState(false);
  const [editInstName, setEditInstName] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editDomain, setEditDomain] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editPrimaryColor, setEditPrimaryColor] = useState('#1d4ed8');
  const [editModules, setEditModules] = useState<string[]>([]);

  // 10-Step Provisioning Form
  const [provAdminName, setProvAdminName] = useState('');
  const [provAdminEmail, setProvAdminEmail] = useState('');
  const [provAdminPassword, setProvAdminPassword] = useState('');
  const [provCampusName, setProvCampusName] = useState('Main Campus');
  const [provSessionCode, setProvSessionCode] = useState('2026-27');
  const [provRunning, setProvRunning] = useState(false);

  // Admin Invitation Form
  const [invName, setInvName] = useState('');
  const [invEmail, setInvEmail] = useState('');
  const [invRole, setInvRole] = useState<'CHIEF_WARDEN' | 'INSTITUTION_ADMIN' | 'INSTITUTION_OWNER'>('CHIEF_WARDEN');
  const [invPassword, setInvPassword] = useState('');
  const [issuedAdminCred, setIssuedAdminCred] = useState<any>(null);

  // Lifecycle Transition Note
  const [lifecycleReason, setLifecycleReason] = useState('');

  useEffect(() => {
    if (!selectedTenantId && institutions.length > 0) {
      setSelectedTenantId(institutions[0].tenantId);
    }
  }, [institutions, selectedTenantId]);

  const selectedTenant = institutions.find((i) => i.tenantId === selectedTenantId) || null;

  const parseJsonSafe = async (res: Response): Promise<Record<string, any> | null> => {
    const raw = await res.text();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Record<string, any>;
    } catch {
      return null;
    }
  };

  const loadSelectedDetails = useCallback(async (tid: string) => {
    if (!tid) return;
    setDetailLoading(true);
    try {
      const [rdRaw, auRaw, prRaw] = await Promise.all([
        fetch(`/api/v1/developer/control-plane/institutions/${encodeURIComponent(tid)}/readiness`, {
          credentials: 'include',
        }),
        fetch(`/api/v1/developer/control-plane/institutions/${encodeURIComponent(tid)}/audit?limit=40`, {
          credentials: 'include',
        }),
        fetch(`/api/v1/developer/control-plane/provisioning-runs?tenantId=${encodeURIComponent(tid)}`, {
          credentials: 'include',
        }),
      ]);
      const [rdRes, auRes, prRes] = await Promise.all([
        parseJsonSafe(rdRaw),
        parseJsonSafe(auRaw),
        parseJsonSafe(prRaw),
      ]);
      if (rdRaw.ok && rdRes?.ok) setReadiness(rdRes.readiness);
      if (auRaw.ok && auRes?.ok) setInstAudit(auRes.auditTrail || []);
      if (prRaw.ok && prRes?.ok) setProvRuns(prRes.provisioningRuns || []);
    } catch {
      // handled cleanly by empty state
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedTenant) {
      setEditInstName(selectedTenant.institutionName || '');
      setEditDisplayName(selectedTenant.systemDisplayName || '');
      setEditDomain(selectedTenant.customDomain || '');
      setEditEmail(selectedTenant.contactEmail || '');
      setEditPhone(selectedTenant.contactPhone || '');
      setEditAddress('');
      setEditPrimaryColor(selectedTenant.primaryColorHex || '#1d4ed8');
      const activeMods = selectedTenant.enabledModules
        ? Object.entries(selectedTenant.enabledModules)
            .filter(([, enabled]) => Boolean(enabled))
            .map(([k]) => k)
        : [];
      setEditModules(activeMods);
      void loadSelectedDetails(selectedTenant.tenantId);
    }
  }, [selectedTenant, loadSelectedDetails]);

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
    if (!data) {
      throw new Error(`Endpoint returned non-JSON response (HTTP ${res.status}).`);
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error?.message || `Request failed (${res.status}).`);
    }
    return data;
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingDraft(true);
    try {
      const data = await postJson('/api/v1/developer/control-plane/institutions/draft', {
        institutionName: draftName,
        slug: draftSlug,
        institutionType: draftInstitutionType,
        systemDisplayName: draftDisplayName || `${draftName} Residence Portal`,
        institutionLogoText: draftLogoText || draftSlug.slice(0, 4).toUpperCase(),
        customDomain: draftDomain,
        contactEmail: draftEmail,
        contactPhone: draftPhone,
        address: draftAddress,
        enabledModules: Object.fromEntries(ALL_MODULES.map((m) => [m, draftModules.includes(m)])),
      });
      onNotify(
        'ok',
        `Draft institution '${data.institution.institutionName}' created in DRAFT state with zero auto-populated student records. Submit it for approval before provisioning.`
      );
      setShowDraftWizard(false);
      setDraftName('');
      setDraftSlug('');
      setDraftInstitutionType('University');
      setDraftDisplayName('');
      setDraftLogoText('');
      setDraftDomain('');
      setDraftEmail('');
      setDraftPhone('');
      setDraftAddress('');
      await onRefreshParent();
      setSelectedTenantId(data.institution.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setCreatingDraft(false);
    }
  };

  const handleSubmitForApproval = async () => {
    if (!selectedTenant) return;
    try {
      const data = await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenant.tenantId)}/submit`,
        { notes: lifecycleReason || 'Submitted from Institution Lifecycle Workspace for formal approval.' }
      );
      onNotify(
        'ok',
        `Institution submitted for review. Approval record ${data.approval?.id} created in Approval Center.`
      );
      setLifecycleReason('');
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleTransitionLifecycle = async (targetState: string) => {
    if (!selectedTenant) return;
    const reason =
      lifecycleReason.trim() ||
      `Platform operator lifecycle transition to ${targetState} for ${selectedTenant.institutionName}.`;
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenant.tenantId)}/lifecycle`,
        { targetState, reason }
      );
      onNotify('ok', `Institution transitioned to ${targetState}.`);
      setLifecycleReason('');
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant) return;
    try {
      await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenant.tenantId)}/profile`,
        {
          institutionName: editInstName,
          systemDisplayName: editDisplayName,
          customDomain: editDomain,
          contactEmail: editEmail,
          contactPhone: editPhone,
          primaryColorHex: editPrimaryColor,
          enabledModules: Object.fromEntries(ALL_MODULES.map((m) => [m, editModules.includes(m)])),
        },
        'PATCH'
      );
      onNotify('ok', 'Institution branding, domain, contact, and module configuration saved.');
      setEditingProfile(false);
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleExecute10StepProvisioning = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant) return;
    setProvRunning(true);
    try {
      const data = await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenant.tenantId)}/provision`,
        {
          initialAdminName: provAdminName || undefined,
          initialAdminEmail: provAdminEmail || undefined,
          initialAdminPassword: provAdminPassword || undefined,
          defaultCampusName: provCampusName || 'Main Campus',
          defaultAcademicSessionCode: provSessionCode || '2026-27',
          initializeDefaultAcademicYears: true,
          targetLifecycleAfterProvisioning: 'ACTIVE',
        }
      );
      if (data.initialAdminCredentials) {
        setIssuedAdminCred({
          ...data.initialAdminCredentials,
          institutionName: selectedTenant.institutionName,
          loginPath: `/i/${selectedTenant.slug}/login`,
        });
      }
      onNotify(
        'ok',
        `10-step provisioning completed (${data.run?.status}). Institution lifecycle is now ${data.institution?.lifecycleState}.`
      );
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setProvRunning(false);
    }
  };

  const handleRetryProvisioningRun = async (runId: string) => {
    if (!selectedTenant) return;
    setProvRunning(true);
    try {
      const data = await postJson(
        `/api/v1/developer/control-plane/provisioning-runs/${encodeURIComponent(runId)}/retry`,
        {}
      );
      onNotify('ok', `Provisioning run resumed cleanly (${data.run?.status}).`);
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setProvRunning(false);
    }
  };

  const handleInviteAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenant) return;
    try {
      const data = await postJson(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(selectedTenant.tenantId)}/invite-admin`,
        {
          fullName: invName,
          email: invEmail,
          canonicalRole: invRole,
          password: invPassword || undefined,
        }
      );
      setIssuedAdminCred({
        institutionName: selectedTenant.institutionName,
        email: data.invitedAdmin.email,
        temporaryPassword: data.invitedAdmin.temporaryPassword,
        loginPath: data.invitedAdmin.loginPath,
        canonicalRole: data.invitedAdmin.canonicalRole,
      });
      setInvName('');
      setInvEmail('');
      setInvPassword('');
      onNotify('ok', `Institutional administrator ${data.invitedAdmin.email} provisioned.`);
      await onRefreshParent();
      await loadSelectedDetails(selectedTenant.tenantId);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const toggleModule = (list: string[], mod: string, setter: (v: string[]) => void) => {
    if (list.includes(mod)) setter(list.filter((m) => m !== mod));
    else setter([...list, mod]);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Institution Lifecycle &amp; 10-Step Provisioning
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Enforced stages: DRAFT → SUBMITTED → APPROVED → PROVISIONING (10 steps) → ACTIVE, with audited suspend/restore.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowDraftWizard((v) => !v)}
          className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{showDraftWizard ? 'Close Creation Wizard' : 'New Institution Draft'}</span>
        </button>
      </div>

      {/* Issued Admin Credentials Banner (One-Time Display) */}
      {issuedAdminCred && (
        <div className="border border-emerald-400 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 text-xs space-y-2">
          <div className="flex items-center justify-between gap-2 font-mono font-bold text-emerald-900 dark:text-emerald-300 uppercase">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              <span>Institutional Administrator Credentials Provisioned (One-Time Display)</span>
            </span>
            <button
              type="button"
              onClick={() => setIssuedAdminCred(null)}
              className="text-[10px] underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 font-mono">
            <div>
              <div className="text-[10px] text-slate-500">INSTITUTION</div>
              <div className="font-semibold">{issuedAdminCred.institutionName}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">LOGIN URL</div>
              <div className="font-semibold text-blue-700 dark:text-blue-400">{issuedAdminCred.loginPath}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">EMAIL</div>
              <div className="font-semibold select-all">{issuedAdminCred.email}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">TEMPORARY PASSWORD</div>
              <div className="font-semibold select-all">{issuedAdminCred.temporaryPassword}</div>
            </div>
          </div>
        </div>
      )}

      {/* Guided Draft Creation Wizard */}
      {showDraftWizard && (
        <form
          onSubmit={handleCreateDraft}
          className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4 text-xs"
        >
          <div className="border-b border-slate-200 dark:border-slate-800 pb-2.5 flex items-center justify-between">
            <span className="font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
              Step 1: Create Institution Draft (Will NOT Auto-Activate)
            </span>
            <span className="font-mono text-[10px] text-slate-500">INITIAL STATE: DRAFT</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Institution Name *
              </label>
              <input
                type="text"
                required
                value={draftName}
                onChange={(e) => {
                  setDraftName(e.target.value);
                  if (!draftSlug) {
                    setDraftSlug(
                      e.target.value
                        .toLowerCase()
                        .replace(/[^a-z0-9]+/g, '-')
                        .replace(/^-|-$/g, '')
                        .slice(0, 32)
                    );
                  }
                }}
                placeholder="Example Institute of Technology"
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                URL Slug *
              </label>
              <input
                type="text"
                required
                value={draftSlug}
                onChange={(e) => setDraftSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                placeholder="example-college"
                className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Institution Type
              </label>
              <select
                value={draftInstitutionType}
                onChange={(e) => setDraftInstitutionType(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="University">University</option>
                <option value="Engineering College">Engineering College</option>
                <option value="Medical / Health College">Medical / Health College</option>
                <option value="Residential School">Residential School</option>
                <option value="Polytechnic / Institute">Polytechnic / Institute</option>
                <option value="Other Residential Institution">Other Residential Institution</option>
              </select>
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Portal Display Name
              </label>
              <input
                type="text"
                value={draftDisplayName}
                onChange={(e) => setDraftDisplayName(e.target.value)}
                placeholder="Campus Residence Portal"
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Primary Domain
              </label>
              <input
                type="text"
                value={draftDomain}
                onChange={(e) => setDraftDomain(e.target.value)}
                placeholder="institution.edu"
                className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Official Contact Email
              </label>
              <input
                type="email"
                value={draftEmail}
                onChange={(e) => setDraftEmail(e.target.value)}
                placeholder="admin@institution.edu"
                className="w-full px-3 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Contact Phone &amp; Logo Monogram
              </label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={draftPhone}
                  onChange={(e) => setDraftPhone(e.target.value)}
                  placeholder="+91-80-..."
                  className="w-full px-2.5 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="text"
                  value={draftLogoText}
                  onChange={(e) => setDraftLogoText(e.target.value.toUpperCase().slice(0, 8))}
                  placeholder="VIT"
                  className="w-full px-2.5 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>
          </div>
          <div>
            <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
              Campus Address
            </label>
            <input
              type="text"
              value={draftAddress}
              onChange={(e) => setDraftAddress(e.target.value)}
              placeholder="Academic Boulevard, Bengaluru"
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <div className="font-mono text-[10px] uppercase text-slate-500 mb-1.5">Enabled Modules</div>
            <div className="flex flex-wrap gap-2">
              {ALL_MODULES.map((m) => (
                <label
                  key={m}
                  className="flex items-center gap-1.5 px-2.5 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={draftModules.includes(m)}
                    onChange={() => toggleModule(draftModules, m, setDraftModules)}
                  />
                  <span>{m}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowDraftWizard(false)}
              className="px-3 py-2 border border-slate-300 dark:border-slate-700 text-xs cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingDraft}
              className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              {creatingDraft ? 'Saving Draft...' : 'Save Institution Draft'}
            </button>
          </div>
        </form>
      )}

      {/* Main Master-Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Institution Directory List */}
        <div className="lg:col-span-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
            <span>Registered Institutions ({institutions.length})</span>
            <Building2 className="w-3.5 h-3.5" />
          </div>
          <div className="p-3 space-y-2 bg-slate-50/40 dark:bg-slate-900/30">
            <input
              type="text"
              value={directorySearch}
              onChange={(e) => setDirectorySearch(e.target.value)}
              placeholder="Search by name or slug..."
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <select
              value={lifecycleFilter}
              onChange={(e) => setLifecycleFilter(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="ALL">All lifecycle states</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="DRAFT">DRAFT</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="APPROVED">APPROVED</option>
              <option value="PROVISIONING">PROVISIONING</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </select>
          </div>
          {(() => {
            const q = directorySearch.trim().toLowerCase();
            const filtered = institutions.filter((inst) => {
              if (lifecycleFilter !== 'ALL' && inst.lifecycleState !== lifecycleFilter) return false;
              if (!q) return true;
              return (
                inst.institutionName.toLowerCase().includes(q) ||
                inst.slug.toLowerCase().includes(q) ||
                inst.tenantId.toLowerCase().includes(q)
              );
            });
            if (filtered.length === 0) {
              return (
                <div className="p-5 text-xs text-slate-500">
                  {institutions.length === 0
                    ? 'No institutions exist yet. Create a draft institution above to begin. Creating an institution never auto-populates students or demo data.'
                    : 'No institutions match your current search or lifecycle filter.'}
                </div>
              );
            }
            return filtered.map((inst) => (
              <button
                key={inst.tenantId}
                type="button"
                onClick={() => setSelectedTenantId(inst.tenantId)}
                className={`w-full text-left p-4 text-xs transition-colors cursor-pointer ${
                  selectedTenantId === inst.tenantId
                    ? 'bg-blue-50/70 dark:bg-blue-950/30 border-l-2 border-l-blue-700'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-950 dark:text-white truncate">
                    {inst.institutionName}
                  </span>
                  <span className="font-mono text-[10px] font-semibold shrink-0">
                    {inst.lifecycleState}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-slate-500 mt-1">
                  /i/{inst.slug} · {inst.stats?.usersCount ?? 0} users · {inst.stats?.studentsCount ?? 0} students
                </div>
              </button>
            ));
          })()}
        </div>

        {/* Selected Institution Lifecycle Workspace */}
        <div className="lg:col-span-8 space-y-5">
          {!selectedTenant ? (
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 text-xs text-slate-500">
              Select an institution to inspect lifecycle state, readiness, provisioning steps, and governance controls.
            </div>
          ) : (
            <>
              {/* Overview & Lifecycle Transition Bar */}
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
                        {selectedTenant.institutionName}
                      </h3>
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                        {selectedTenant.lifecycleState}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 mt-1">
                      ID: {selectedTenant.tenantId} · Slug: /i/{selectedTenant.slug} · Domain:{' '}
                      {selectedTenant.customDomain || 'Not set'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/i/${selectedTenant.slug}`)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                    >
                      Public Portal
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate(`/i/${selectedTenant.slug}/login`)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                    >
                      Login URL
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingProfile((v) => !v)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{editingProfile ? 'Close Editor' : 'Edit Profile'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('/dev/hierarchy')}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-[11px] cursor-pointer"
                    >
                      Hierarchy →
                    </button>
                  </div>
                </div>

                {/* Lifecycle Actions */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={lifecycleReason}
                      onChange={(e) => setLifecycleReason(e.target.value)}
                      placeholder="Audit reason / review notes for lifecycle action..."
                      className="flex-1 min-w-[220px] px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    {['DRAFT', 'INFO_REQUESTED'].includes(selectedTenant.lifecycleState) && (
                      <button
                        type="button"
                        onClick={() => void handleSubmitForApproval()}
                        className="px-3 py-1.5 bg-blue-700 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Submit for Approval</span>
                      </button>
                    )}
                    {['SUBMITTED', 'UNDER_REVIEW'].includes(selectedTenant.lifecycleState) && (
                      <button
                        type="button"
                        onClick={() => onNavigate('/dev/approvals')}
                        className="px-3 py-1.5 bg-blue-700 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <ClipboardCheck className="w-3.5 h-3.5" />
                        <span>Review in Approval Center</span>
                      </button>
                    )}
                    {['ACTIVE', 'READY_FOR_HANDOVER', 'PROVISIONED'].includes(selectedTenant.lifecycleState) && (
                      <button
                        type="button"
                        onClick={() => void handleTransitionLifecycle('SUSPENDED')}
                        className="px-3 py-1.5 border border-amber-500 text-amber-800 dark:text-amber-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <PauseCircle className="w-3.5 h-3.5" />
                        <span>Suspend Institution</span>
                      </button>
                    )}
                    {selectedTenant.lifecycleState === 'SUSPENDED' && (
                      <button
                        type="button"
                        onClick={() => void handleTransitionLifecycle('ACTIVE')}
                        className="px-3 py-1.5 bg-emerald-700 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <PlayCircle className="w-3.5 h-3.5" />
                        <span>Restore to ACTIVE</span>
                      </button>
                    )}
                    {selectedTenant.lifecycleState === 'SUSPENDED' && (
                      <button
                        type="button"
                        onClick={() => void handleTransitionLifecycle('ARCHIVED')}
                        className="px-3 py-1.5 border border-rose-400 text-rose-700 font-semibold cursor-pointer"
                      >
                        Archive
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline Branding/Profile Editor */}
                {editingProfile && (
                  <form
                    onSubmit={handleSaveProfile}
                    className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Institution Name
                        </label>
                        <input
                          type="text"
                          value={editInstName}
                          onChange={(e) => setEditInstName(e.target.value)}
                          className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Portal Display Name
                        </label>
                        <input
                          type="text"
                          value={editDisplayName}
                          onChange={(e) => setEditDisplayName(e.target.value)}
                          className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">Domain</label>
                        <input
                          type="text"
                          value={editDomain}
                          onChange={(e) => setEditDomain(e.target.value)}
                          className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Contact Email
                        </label>
                        <input
                          type="email"
                          value={editEmail}
                          onChange={(e) => setEditEmail(e.target.value)}
                          className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Contact Phone
                        </label>
                        <input
                          type="text"
                          value={editPhone}
                          onChange={(e) => setEditPhone(e.target.value)}
                          className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Primary Brand Color
                        </label>
                        <input
                          type="text"
                          value={editPrimaryColor}
                          onChange={(e) => setEditPrimaryColor(e.target.value)}
                          className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">Address</label>
                      <input
                        type="text"
                        value={editAddress}
                        onChange={(e) => setEditAddress(e.target.value)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {ALL_MODULES.map((m) => (
                        <label
                          key={m}
                          className="flex items-center gap-1 px-2 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[10px] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={editModules.includes(m)}
                            onChange={() => toggleModule(editModules, m, setEditModules)}
                          />
                          <span>{m}</span>
                        </label>
                      ))}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
                      >
                        Persist Profile Changes
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* 10-Step Safe Provisioning Workflow */}
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4 text-xs">
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
                  <div>
                    <h4 className="font-mono font-bold uppercase text-slate-900 dark:text-white">
                      10-Step Repeatable &amp; Idempotent Provisioning Engine
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Available once institution is APPROVED, PROVISIONING, or ACTIVE (idempotent verification).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSelectedDetails(selectedTenant.tenantId)}
                    className="p-1.5 border border-slate-300 dark:border-slate-700 cursor-pointer"
                    title="Reload provisioning history"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${detailLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {['APPROVED', 'PROVISIONING', 'READY_FOR_HANDOVER', 'ACTIVE'].includes(
                  selectedTenant.lifecycleState
                ) ? (
                  <form onSubmit={handleExecute10StepProvisioning} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      value={provAdminName}
                      onChange={(e) => setProvAdminName(e.target.value)}
                      placeholder="Initial Admin Full Name (optional)"
                      className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="email"
                      value={provAdminEmail}
                      onChange={(e) => setProvAdminEmail(e.target.value)}
                      placeholder="Initial Admin Email (optional)"
                      className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="password"
                      value={provAdminPassword}
                      onChange={(e) => setProvAdminPassword(e.target.value)}
                      placeholder="Initial Password (auto if blank)"
                      className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="text"
                      value={provCampusName}
                      onChange={(e) => setProvCampusName(e.target.value)}
                      placeholder="Default Campus Name"
                      className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <input
                      type="text"
                      value={provSessionCode}
                      onChange={(e) => setProvSessionCode(e.target.value)}
                      placeholder="Academic Session (2026-27)"
                      className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <button
                      type="submit"
                      disabled={provRunning}
                      className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                    >
                      {provRunning ? 'Running 10 Steps...' : 'Run 10-Step Provisioning'}
                    </button>
                  </form>
                ) : (
                  <div className="p-3 border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    <span>
                      Institution is currently in <strong>{selectedTenant.lifecycleState}</strong>. Approval is required
                      before provisioning can execute.
                    </span>
                  </div>
                )}

                {/* Step-by-Step Provisioning Runs */}
                {provRuns.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {provRuns.slice(0, 2).map((run) => (
                      <div key={run.id} className="border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="font-bold">
                            {run.id} · {run.status} (Retries: {run.retryCount ?? 0})
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="text-slate-500">
                              {run.startedAt ? new Date(run.startedAt).toLocaleString() : ''}
                            </span>
                            {['FAILED', 'INTERRUPTED'].includes(run.status) && (
                              <button
                                type="button"
                                disabled={provRunning}
                                onClick={() => void handleRetryProvisioningRun(run.id)}
                                className="px-2 py-1 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-[10px] flex items-center gap-1 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Resume Safely</span>
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[10px]">
                          {(run.steps || []).map((step: any, idx: number) => (
                            <div
                              key={step.key || idx}
                              className="px-2 py-1.5 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                            >
                              <span className="truncate">
                                {idx + 1}. {step.label}
                              </span>
                              <span
                                className={
                                  step.status === 'COMPLETED'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                                    : step.status === 'FAILED'
                                      ? 'text-rose-700 font-bold'
                                      : 'text-slate-500'
                                }
                              >
                                {step.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Operational Readiness + Invite Institutional Admin */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between font-mono text-[11px] font-bold uppercase">
                    <span>Operational Readiness</span>
                    <span className="tabular-nums text-blue-700 dark:text-blue-400">
                      {readiness?.readinessScorePercent ?? 0}%
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {(readiness?.checks || []).map((c: any) => (
                      <div
                        key={c.key}
                        className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-1"
                      >
                        <span className="text-slate-700 dark:text-slate-300">{c.label}</span>
                        <span
                          className={`font-mono text-[10px] font-semibold ${
                            c.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700'
                          }`}
                        >
                          {c.passed ? 'PASS' : 'PENDING'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <form
                  onSubmit={handleInviteAdmin}
                  className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5 text-xs"
                >
                  <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase">
                    <UserPlus className="w-3.5 h-3.5 text-blue-700" />
                    <span>Invite Institutional Administrator</span>
                  </div>
                  <input
                    type="text"
                    required
                    value={invName}
                    onChange={(e) => setInvName(e.target.value)}
                    placeholder="Administrator Full Name *"
                    className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <input
                    type="email"
                    required
                    value={invEmail}
                    onChange={(e) => setInvEmail(e.target.value)}
                    placeholder="admin@institution.edu *"
                    className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={invRole}
                      onChange={(e) => setInvRole(e.target.value as any)}
                      className="px-2 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="CHIEF_WARDEN">CHIEF_WARDEN</option>
                      <option value="INSTITUTION_ADMIN">INSTITUTION_ADMIN</option>
                      <option value="INSTITUTION_OWNER">INSTITUTION_OWNER</option>
                    </select>
                    <input
                      type="password"
                      value={invPassword}
                      onChange={(e) => setInvPassword(e.target.value)}
                      placeholder="Password (8+ or auto)"
                      className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
                  >
                    Provision Admin Credential
                  </button>
                </form>
              </div>

              {/* Institution-Specific Audit Trail */}
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500">
                  Institution Audit History ({instAudit.length})
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-56 overflow-y-auto text-xs">
                  {instAudit.length === 0 ? (
                    <div className="p-4 text-slate-500">No audit records scoped to this institution yet.</div>
                  ) : (
                    instAudit.slice(0, 20).map((ev) => (
                      <div key={ev.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold text-[11px]">{ev.action}</span>{' '}
                          <span className="font-mono text-[10px] text-slate-500">({ev.outcome})</span>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400">{ev.reason}</div>
                        </div>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {new Date(ev.timestamp).toLocaleString()}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Incoming Public Onboarding Applications */}
      {accessRequests.length > 0 && (
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <span>Public Institution Onboarding Applications ({accessRequests.length})</span>
            <button
              type="button"
              onClick={() => onNavigate('/dev/approvals')}
              className="text-blue-700 dark:text-blue-400 hover:underline font-semibold cursor-pointer"
            >
              Open Approval Center →
            </button>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {accessRequests.map((req) => {
              const reviewable = ['REQUESTED', 'PENDING_REVIEW', 'SUBMITTED', 'UNDER_REVIEW'].includes(
                String(req.status || '').toUpperCase()
              );
              return (
                <div key={req.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold">
                      {req.institutionName}{' '}
                      <span className="font-mono text-[10px] text-slate-500">({req.requestRef})</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                      /i/{req.requestedSlug} · {req.officialEmail} · Status:{' '}
                      <strong className="text-slate-800 dark:text-slate-200">{req.status}</strong>
                    </div>
                  </div>
                  {reviewable ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void onReviewPublicAccessRequest(req.id, 'APPROVED')}
                        className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                      >
                        Approve &amp; Create Institution
                      </button>
                      <button
                        type="button"
                        onClick={() => void onReviewPublicAccessRequest(req.id, 'REJECTED')}
                        className="px-3 py-1.5 border border-rose-400 text-rose-700 font-semibold cursor-pointer"
                      >
                        Reject
                      </button>
                    </div>
                  ) : req.status === 'APPROVED' && req.provisionedTenantId ? (
                    <button
                      type="button"
                      onClick={() => setSelectedTenantId(req.provisionedTenantId)}
                      className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                    >
                      Open in Provisioning →
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
