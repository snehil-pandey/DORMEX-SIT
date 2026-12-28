/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Platform Operators & Support Assistance Panels (/dev/operators and /dev/support).
 *
 * - Operators Mode: Platform personnel strictly in __PLATFORM__, invitations, activate/suspend/revoke,
 *   temporary delegations with expiry, last-owner protection, and controlled ownership transfer.
 * - Support Mode: Scoped, time-limited, immediately revocable institutional support grants with
 *   audited inspection (READ_DIAGNOSTICS, READ_CONFIGURATION, READ_AUDIT) logged in both ledgers.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  KeyRound,
  LifeBuoy,
  RefreshCw,
  ShieldAlert,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface OperatorsAndSupportPanelProps {
  mode: 'operators' | 'support';
  csrfToken: string;
  institutions: TenantBrandingConfig[];
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

const PLATFORM_PERMISSION_KEYS = [
  'platform:manage_institutions',
  'platform:approve_requests',
  'platform:run_provisioning',
  'platform:configure_studio',
  'platform:manage_hierarchy',
  'platform:manage_operators',
  'platform.staff.manage',
  'platform.roles.manage',
  'platform:manage_support_access',
  'platform:read_operations',
  'platform:retry_jobs',
  'platform:read_audit',
  'platform.database.overview.read',
  'platform.database.collections.read',
  'platform.database.documents.read',
  'platform.database.query.execute',
  'platform.database.integrity.read',
  'platform.database.backup.create',
];

const BUILTIN_PLATFORM_ROLES = [
  'PLATFORM_ADMIN',
  'PLATFORM_APPROVER',
  'PLATFORM_ONBOARDING_OFFICER',
  'PLATFORM_ACCOUNTS_OFFICER',
  'PLATFORM_SUPPORT',
  'PLATFORM_SUPPORT_OFFICER',
  'PLATFORM_OPERATIONS_OFFICER',
  'PLATFORM_AUDITOR',
  'PLATFORM_SECURITY_OFFICER',
  'CUSTOM_PLATFORM_ROLE',
];

export const OperatorsAndSupportPanel: React.FC<OperatorsAndSupportPanelProps> = ({
  mode,
  csrfToken,
  institutions,
  onNotify,
}) => {
  const [loading, setLoading] = useState(true);
  const [operators, setOperators] = useState<any[]>([]);
  const [customPlatformRoles, setCustomPlatformRoles] = useState<any[]>([]);
  const [supportGrants, setSupportGrants] = useState<any[]>([]);

  // Invite Operator Form
  const [opName, setOpName] = useState('');
  const [opEmail, setOpEmail] = useState('');
  const [opRole, setOpRole] = useState('PLATFORM_APPROVER');
  const [opCustomRoleId, setOpCustomRoleId] = useState('');
  const [issuedInviteToken, setIssuedInviteToken] = useState<string | null>(null);

  // Delegation Form
  const [delOpId, setDelOpId] = useState('');
  const [delPerms, setDelPerms] = useState<string[]>(['platform:approve_requests']);
  const [delMinutes, setDelMinutes] = useState(60);
  const [delReason, setDelReason] = useState('');

  // Ownership Transfer Form
  const [transferTargetId, setTransferTargetId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  // Support Request Creation (Developer-initiated)
  const [supTenantId, setSupTenantId] = useState(institutions[0]?.tenantId || '');
  const [supScope, setSupScope] = useState<'READ_DIAGNOSTICS' | 'READ_CONFIGURATION' | 'READ_AUDIT'>(
    'READ_DIAGNOSTICS'
  );
  const [supPurpose, setSupPurpose] = useState('');
  const [supDuration, setSupDuration] = useState(60);

  // Audited Inspection Output
  const [inspectionResult, setInspectionResult] = useState<any>(null);

  useEffect(() => {
    if (!supTenantId && institutions.length > 0) {
      setSupTenantId(institutions[0].tenantId);
    }
  }, [institutions, supTenantId]);

  const parseJsonSafe = async (res: Response): Promise<Record<string, any> | null> => {
    const raw = await res.text();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Record<string, any>;
    } catch {
      return null;
    }
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      if (mode === 'operators') {
        const [opRes, rolesRes] = await Promise.all([
          fetch('/api/v1/developer/control-plane/operators', { credentials: 'include' }),
          fetch('/api/v1/developer/control-plane/roles?roleNamespace=PLATFORM_ROLE', {
            credentials: 'include',
          }),
        ]);
        const data = await parseJsonSafe(opRes);
        if (opRes.ok && data?.ok) {
          setOperators(data.operators || []);
        } else {
          onNotify(
            'err',
            data?.error?.message || `Unable to load platform operators (HTTP ${opRes.status}).`
          );
        }
        const rolesData = await parseJsonSafe(rolesRes);
        if (rolesRes.ok && rolesData?.ok) {
          setCustomPlatformRoles(
            (rolesData.roles || []).filter((r: any) => !r.isSystemProtected && r.status === 'ACTIVE')
          );
        }
      } else {
        const res = await fetch('/api/v1/developer/support-access', {
          credentials: 'include',
        });
        const data = await parseJsonSafe(res);
        if (res.ok && data?.ok) {
          setSupportGrants(data.grants || data.supportAccessGrants || []);
        } else {
          onNotify(
            'err',
            data?.error?.message || `Unable to load support grants (HTTP ${res.status}).`
          );
        }
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [mode, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const sendJson = async (url: string, body: unknown, method: 'POST' | 'PATCH' = 'POST') => {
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

  // --- OPERATORS HANDLERS ---
  const handleInviteOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await sendJson('/api/v1/developer/control-plane/operators/invite', {
        name: opName,
        email: opEmail,
        platformRole: opRole,
        customRoleId: opRole === 'CUSTOM_PLATFORM_ROLE' && opCustomRoleId ? opCustomRoleId : undefined,
      });
      setIssuedInviteToken(data.invitationToken || null);
      setOpName('');
      setOpEmail('');
      onNotify('ok', `Platform staff '${data.operator.email}' invited in __PLATFORM__ boundary.`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleOperatorStatus = async (operatorId: string, status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED') => {
    try {
      await sendJson(
        `/api/v1/developer/control-plane/operators/${encodeURIComponent(operatorId)}/status`,
        { status, reason: `Platform owner transitioned operator to ${status}.` },
        'PATCH'
      );
      onNotify('ok', `Operator status updated to ${status}.`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleRevokeOperatorSessions = async (operatorId: string) => {
    try {
      const data = await sendJson(
        `/api/v1/developer/control-plane/operators/${encodeURIComponent(operatorId)}/revoke-sessions`,
        { reason: 'Manual session revocation initiated by Platform Owner.' }
      );
      onNotify(
        'ok',
        `Revoked ${data.revokedSessionsCount ?? 0} active session(s) and rotated sessionVersion to v${data.operator?.sessionVersion ?? ''}.`
      );
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleGrantDelegation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!delOpId) return;
    try {
      await sendJson(
        `/api/v1/developer/control-plane/operators/${encodeURIComponent(delOpId)}/delegations`,
        {
          permissions: delPerms,
          durationMinutes: Number(delMinutes),
          reason: delReason || 'Time-limited platform operational delegation.',
        }
      );
      setDelReason('');
      onNotify('ok', 'Temporary platform delegation granted with automatic expiry.');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleRevokeDelegation = async (operatorId: string, delegationId: string) => {
    try {
      await sendJson(
        `/api/v1/developer/control-plane/operators/${encodeURIComponent(operatorId)}/delegations/${encodeURIComponent(delegationId)}/revoke`,
        { reason: 'Revoked from Platform Operators panel.' }
      );
      onNotify('ok', 'Temporary delegation revoked immediately.');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleTransferOwnership = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTargetId) return;
    try {
      await sendJson('/api/v1/developer/control-plane/ownership/transfer', {
        targetOperatorId: transferTargetId,
        reason: transferReason || 'Controlled platform ownership handover.',
        retainCurrentAsAdmin: true,
      });
      setTransferReason('');
      onNotify('ok', 'Platform ownership transfer executed and audited.');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // --- SUPPORT HANDLERS ---
  const handleCreateDevSupportRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supTenantId) return;
    try {
      await sendJson(`/api/v1/developer/institutions/${encodeURIComponent(supTenantId)}/support-access/request`, {
        scope: supScope,
        purpose: supPurpose,
        durationMinutes: Number(supDuration),
      });
      setSupPurpose('');
      onNotify('ok', 'Support access grant request created.');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleDecideSupportGrant = async (grantId: string, action: 'APPROVE' | 'REJECT' | 'REVOKE') => {
    try {
      await sendJson(`/api/v1/developer/control-plane/support-grants/${encodeURIComponent(grantId)}/decide`, {
        action,
        notes: `Platform control plane ${action} on support grant ${grantId}.`,
      });
      onNotify('ok', `Support grant ${grantId} updated (${action}).`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleAuditedInspect = async (tenantId: string, operation: string) => {
    try {
      const res = await fetch(
        `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/support-inspect?operation=${encodeURIComponent(operation)}`,
        { credentials: 'include' }
      );
      const ct = res.headers.get('content-type') || '';
      const data = ct.toLowerCase().includes('application/json')
        ? ((await res.json()) as { ok?: boolean; error?: { message?: string } })
        : null;
      if (!data) {
        throw new Error(`Inspection endpoint returned non-JSON response (HTTP ${res.status}).`);
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error?.message || 'Inspection denied.');
      }
      setInspectionResult(data);
      onNotify('ok', `Scoped support inspection (${operation}) completed and audited in both ledgers.`);
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  if (mode === 'operators') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
              Platform Personnel &amp; Authority Governance
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Strictly isolated within __PLATFORM__. Protects the last active Platform Owner and enforces expiring delegations.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {issuedInviteToken && (
          <div className="p-4 border border-emerald-400 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-mono flex flex-wrap items-center justify-between gap-3">
            <div>
              <strong>One-Time Staff Invitation Token:</strong>{' '}
              <span className="select-all">{issuedInviteToken}</span>
              <div className="text-[10px] text-slate-600 dark:text-slate-400 mt-1">
                Recipient activates via /devographics → "Accept Staff Invitation" with their email, this token, and a new 10+ char password.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIssuedInviteToken(null)}
              className="underline text-[10px] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          {/* Operator Directory */}
          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
              <span>Platform Staff Directory ({operators.length})</span>
              <Users className="w-3.5 h-3.5 text-blue-700" />
            </div>
            {operators.map((op) => (
              <div key={op.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-950 dark:text-white">{op.name}</span>{' '}
                    <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400">
                      {op.platformRole}
                      {op.customRoleId ? ` (${op.customRoleId})` : ''}
                    </span>
                    <div className="font-mono text-[10px] text-slate-500">
                      {op.email} · {op.id} · Status: <strong>{op.status}</strong> · Perms:{' '}
                      {(op.effectivePermissions || []).length}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {op.status !== 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => void handleOperatorStatus(op.id, 'ACTIVE')}
                        className="px-2 py-1 bg-emerald-700 text-white font-mono text-[10px] cursor-pointer"
                      >
                        Activate
                      </button>
                    )}
                    {op.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() => void handleOperatorStatus(op.id, 'SUSPENDED')}
                        className="px-2 py-1 border border-amber-500 text-amber-800 dark:text-amber-300 font-mono text-[10px] cursor-pointer"
                      >
                        Suspend
                      </button>
                    )}
                    {op.status !== 'REVOKED' && (
                      <button
                        type="button"
                        onClick={() => void handleOperatorStatus(op.id, 'REVOKED')}
                        className="px-2 py-1 border border-rose-400 text-rose-700 font-mono text-[10px] cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRevokeOperatorSessions(op.id)}
                      className="px-2 py-1 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-mono text-[10px] cursor-pointer"
                    >
                      Revoke Sessions
                    </button>
                  </div>
                </div>
                {(op.delegations || []).length > 0 && (
                  <div className="pt-1 space-y-1">
                    {op.delegations.map((d: any) => (
                      <div
                        key={d.id}
                        className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-800 font-mono text-[10px] flex items-center justify-between gap-2"
                      >
                        <span>
                          Delegation [{d.permissions.join(', ')}] · Expires {new Date(d.expiresAt).toLocaleString()} ·{' '}
                          {d.revokedAt ? 'REVOKED' : 'ACTIVE'}
                        </span>
                        {!d.revokedAt && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeDelegation(op.id, d.id)}
                            className="text-rose-700 underline cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Action Forms */}
          <div className="lg:col-span-5 space-y-5">
            <form
              onSubmit={handleInviteOperator}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5"
            >
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <UserPlus className="w-3.5 h-3.5 text-blue-700" />
                <span>Invite Platform Operator</span>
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
                placeholder="operator@dormex.app *"
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={opRole}
                onChange={(e) => setOpRole(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {BUILTIN_PLATFORM_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              {opRole === 'CUSTOM_PLATFORM_ROLE' && (
                <select
                  required
                  value={opCustomRoleId}
                  onChange={(e) => setOpCustomRoleId(e.target.value)}
                  className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">Select Custom PLATFORM_ROLE template...</option>
                  {customPlatformRoles.map((r) => (
                    <option key={r.internalRoleId} value={r.internalRoleId}>
                      {r.displayName} ({r.internalRoleId})
                    </option>
                  ))}
                </select>
              )}
              <button
                type="submit"
                className="w-full py-1.5 bg-blue-700 text-white font-semibold cursor-pointer"
              >
                Invite Platform Staff Member
              </button>
            </form>

            <form
              onSubmit={handleGrantDelegation}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5"
            >
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-blue-700" />
                <span>Grant Temporary Delegation</span>
              </div>
              <select
                required
                value={delOpId}
                onChange={(e) => setDelOpId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Select Platform Operator...</option>
                {operators
                  .filter((o) => o.status === 'ACTIVE')
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.platformRole})
                    </option>
                  ))}
              </select>
              <div className="max-h-28 overflow-y-auto border border-slate-200 dark:border-slate-800 p-2 font-mono text-[10px] space-y-1">
                {PLATFORM_PERMISSION_KEYS.map((p) => (
                  <label key={p} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={delPerms.includes(p)}
                      onChange={() =>
                        setDelPerms(delPerms.includes(p) ? delPerms.filter((x) => x !== p) : [...delPerms, p])
                      }
                    />
                    <span>{p}</span>
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={5}
                  max={1440}
                  value={delMinutes}
                  onChange={(e) => setDelMinutes(Number(e.target.value))}
                  placeholder="Minutes"
                  className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="text"
                  value={delReason}
                  onChange={(e) => setDelReason(e.target.value)}
                  placeholder="Reason"
                  className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <button
                type="submit"
                className="w-full py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
              >
                Grant Expiring Delegation
              </button>
            </form>

            <form
              onSubmit={handleTransferOwnership}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2.5"
            >
              <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-600" />
                <span>Controlled Ownership Transfer</span>
              </div>
              <select
                required
                value={transferTargetId}
                onChange={(e) => setTransferTargetId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">Select Active Successor Operator...</option>
                {operators
                  .filter((o) => o.status === 'ACTIVE' && o.platformRole !== 'PLATFORM_OWNER')
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.email})
                    </option>
                  ))}
              </select>
              <input
                type="text"
                required
                value={transferReason}
                onChange={(e) => setTransferReason(e.target.value)}
                placeholder="Formal handover rationale *"
                className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <button
                type="submit"
                className="w-full py-1.5 border border-amber-500 text-amber-800 dark:text-amber-300 font-semibold cursor-pointer"
              >
                Execute Audited Ownership Transfer
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // SUPPORT MODE
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Support &amp; Institutional Assistance
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Scoped, time-limited, immediately revocable institutional support grants. Every inspection is recorded in both platform and institutional audit logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
        <div className="lg:col-span-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
            <span>Scoped Support Access Grants ({supportGrants.length})</span>
            <LifeBuoy className="w-3.5 h-3.5 text-blue-700" />
          </div>
          {supportGrants.length === 0 ? (
            <div className="p-5 text-slate-500">No support access grants recorded yet.</div>
          ) : (
            supportGrants.map((g) => {
              const expired = new Date(g.expiresAt).getTime() <= Date.now();
              const active = g.status === 'APPROVED' && !expired;
              return (
                <div key={g.id} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-[11px]">{g.id}</span>{' '}
                      <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400">
                        {g.scope} · {g.tenantId}
                      </span>
                      <div className="text-slate-700 dark:text-slate-300 mt-0.5">{g.purpose}</div>
                      <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                        Status: <strong>{expired && g.status === 'APPROVED' ? 'EXPIRED' : g.status}</strong> · Initiated
                        by: {g.initiatedBy || 'DEVELOPER'} · Expires: {new Date(g.expiresAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {g.status === 'REQUESTED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleDecideSupportGrant(g.id, 'APPROVE')}
                            className="px-2.5 py-1 bg-emerald-700 text-white font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDecideSupportGrant(g.id, 'REJECT')}
                            className="px-2.5 py-1 border border-rose-400 text-rose-700 font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}
                      {active && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleAuditedInspect(g.tenantId, g.scope)}
                            className="px-2.5 py-1 bg-blue-700 text-white font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Run Audited Inspect</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDecideSupportGrant(g.id, 'REVOKE')}
                            className="px-2.5 py-1 border border-rose-500 text-rose-700 font-semibold cursor-pointer"
                          >
                            Revoke Now
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {(g.actionLog || []).length > 0 && (
                    <div className="border-t border-slate-100 dark:border-slate-800 pt-1.5 font-mono text-[10px] text-slate-500 space-y-0.5">
                      {g.actionLog.slice(0, 5).map((a: any) => (
                        <div key={a.id}>
                          [{new Date(a.timestamp).toLocaleTimeString()}] {a.operation} by {a.actorName} — {a.summary}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="lg:col-span-4 space-y-5">
          <form
            onSubmit={handleCreateDevSupportRequest}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-blue-700" />
              <span>Request Scoped Support Grant</span>
            </div>
            <select
              required
              value={supTenantId}
              onChange={(e) => setSupTenantId(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {institutions.map((i) => (
                <option key={i.tenantId} value={i.tenantId}>
                  {i.institutionName} ({i.slug})
                </option>
              ))}
            </select>
            <select
              value={supScope}
              onChange={(e) => setSupScope(e.target.value as any)}
              className="w-full px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="READ_DIAGNOSTICS">READ_DIAGNOSTICS</option>
              <option value="READ_CONFIGURATION">READ_CONFIGURATION</option>
              <option value="READ_AUDIT">READ_AUDIT</option>
            </select>
            <input
              type="number"
              min={10}
              max={1440}
              value={supDuration}
              onChange={(e) => setSupDuration(Number(e.target.value))}
              placeholder="Duration (minutes)"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <textarea
              required
              rows={2}
              value={supPurpose}
              onChange={(e) => setSupPurpose(e.target.value)}
              placeholder="Operational support reason (min 8 chars) *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button
              type="submit"
              className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Submit Support Grant Request
            </button>
          </form>

          {inspectionResult && (
            <div className="border border-blue-300 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/20 p-4 space-y-2">
              <div className="flex items-center justify-between font-mono text-[11px] font-bold">
                <span>Audited Inspection ({inspectionResult.operation})</span>
                <button
                  type="button"
                  onClick={() => setInspectionResult(null)}
                  className="text-[10px] underline cursor-pointer"
                >
                  Close
                </button>
              </div>
              <pre className="text-[10px] font-mono overflow-x-auto max-h-64 p-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                {JSON.stringify(inspectionResult.inspection, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
