/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Centralized Platform Approval & Application Management Center (/dev/approvals).
 *
 * Features:
 * - Unified queue for Institution Applications, Activation Requests, Hierarchy Changes,
 *   Support Access Grants, Governance/Ownership Changes, and Policy Exceptions.
 * - Full immutable review history, optimistic concurrency (`expectedVersion`),
 *   separation-of-duties notice, Reassign Reviewer, and Escalate to Platform Owner.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { PlatformApprovalRecord, TenantBrandingConfig } from '../../domain/types';

interface ApprovalCenterPanelProps {
  csrfToken: string;
  currentUserId: string;
  institutions: TenantBrandingConfig[];
  onRefreshParent: () => Promise<void>;
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

const APPROVAL_TYPES = [
  'INSTITUTION_APPLICATION',
  'INSTITUTION_ACTIVATION',
  'HIERARCHY_CHANGE',
  'SUPPORT_ACCESS',
  'OWNERSHIP_GOVERNANCE',
  'POLICY_EXCEPTION',
];

export const ApprovalCenterPanel: React.FC<ApprovalCenterPanelProps> = ({
  csrfToken,
  currentUserId,
  institutions,
  onRefreshParent,
  onNotify,
}) => {
  const [approvals, setApprovals] = useState<PlatformApprovalRecord[]>([]);
  const [operators, setOperators] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Decision Controls
  const [decisionReason, setDecisionReason] = useState('');
  const [reassignTargetId, setReassignTargetId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // New Approval Request Form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newType, setNewType] = useState('POLICY_EXCEPTION');
  const [newTenantId, setNewTenantId] = useState(institutions[0]?.tenantId || '__PLATFORM__');
  const [newTitle, setNewTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newPriority, setNewPriority] = useState('NORMAL');
  const [newRequireDistinct, setNewRequireDistinct] = useState(false);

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
      const [apRaw, opRaw] = await Promise.all([
        fetch('/api/v1/developer/control-plane/approvals', { credentials: 'include' }),
        fetch('/api/v1/developer/control-plane/operators', { credentials: 'include' }),
      ]);
      const [apRes, opRes] = await Promise.all([parseJsonSafe(apRaw), parseJsonSafe(opRaw)]);
      if (apRaw.ok && apRes?.ok) {
        const list = (apRes.approvals || []) as PlatformApprovalRecord[];
        setApprovals(list);
        setSelectedId((prev) => prev || list[0]?.id || null);
      } else {
        onNotify(
          'err',
          apRes?.error?.message || `Unable to load approvals queue (HTTP ${apRaw.status}).`
        );
      }
      if (opRaw.ok && opRes?.ok) {
        setOperators(opRes.operators || []);
      } else {
        onNotify(
          'err',
          opRes?.error?.message || `Unable to load platform operators (HTTP ${opRaw.status}).`
        );
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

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
    if (!data) {
      throw new Error(`Endpoint returned non-JSON response (HTTP ${res.status}).`);
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error?.message || `Action failed (${res.status}).`);
    }
    return data;
  };

  const handleCreateApproval = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const tenant = institutions.find((t) => t.tenantId === newTenantId);
      const data = await postJson('/api/v1/developer/control-plane/approvals', {
        approvalType: newType,
        tenantId: newTenantId || '__PLATFORM__',
        institutionName: tenant?.institutionName || 'Platform Control Plane',
        requestedAction: newType,
        title: newTitle,
        summary: newSummary,
        priority: newPriority,
        requiresDistinctApprover: newRequireDistinct,
      });
      onNotify('ok', `Approval request ${data.approval.id} created.`);
      setShowCreateForm(false);
      setNewTitle('');
      setNewSummary('');
      await loadData();
      setSelectedId(data.approval.id);
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecide = async (
    approval: PlatformApprovalRecord,
    decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES'
  ) => {
    setSubmitting(true);
    try {
      await postJson(`/api/v1/developer/control-plane/approvals/${encodeURIComponent(approval.id)}/decide`, {
        decision,
        reason: decisionReason.trim() || `Decision '${decision}' recorded by platform reviewer.`,
        expectedVersion: approval.version,
      });
      onNotify('ok', `Approval ${approval.id} marked ${decision}.`);
      setDecisionReason('');
      await loadData();
      await onRefreshParent();
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReassign = async (approval: PlatformApprovalRecord) => {
    if (!reassignTargetId) return;
    setSubmitting(true);
    try {
      await postJson(`/api/v1/developer/control-plane/approvals/${encodeURIComponent(approval.id)}/reassign`, {
        targetReviewerId: reassignTargetId,
        reason: decisionReason.trim() || 'Reassigned reviewer in Approval Center.',
      });
      onNotify('ok', `Approval ${approval.id} reassigned.`);
      setDecisionReason('');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEscalate = async (approval: PlatformApprovalRecord) => {
    setSubmitting(true);
    try {
      await postJson(`/api/v1/developer/control-plane/approvals/${encodeURIComponent(approval.id)}/escalate`, {
        reason: decisionReason.trim() || 'Escalated to Platform Owner for executive review.',
      });
      onNotify('ok', `Approval ${approval.id} escalated to Platform Owner.`);
      setDecisionReason('');
      await loadData();
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const filtered = approvals.filter((a) => {
    const matchStatus = statusFilter === 'ALL' || a.status === statusFilter;
    const matchType = typeFilter === 'ALL' || a.approvalType === typeFilter;
    return matchStatus && matchType;
  });

  const selected = approvals.find((a) => a.id === selectedId) || filtered[0] || null;
  const isTerminal = selected && ['APPROVED', 'REJECTED', 'WITHDRAWN'].includes(selected.status);
  const selfApprovalBlocked =
    selected && selected.requiresDistinctApprover && selected.requesterUserId === currentUserId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Platform Approval &amp; Governance Center
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Unified review queue with separation-of-duties enforcement, optimistic version checks, escalation, and immutable decision logs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="p-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showCreateForm ? 'Close Form' : 'New Governance Request'}</span>
          </button>
        </div>
      </div>

      {showCreateForm && (
        <form
          onSubmit={handleCreateApproval}
          className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-3 text-xs"
        >
          <div className="font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
            Create Platform Approval Request
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value)}
              className="px-2.5 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {APPROVAL_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              value={newTenantId}
              onChange={(e) => setNewTenantId(e.target.value)}
              className="px-2.5 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="__PLATFORM__">Platform Scope (__PLATFORM__)</option>
              {institutions.map((i) => (
                <option key={i.tenantId} value={i.tenantId}>
                  {i.institutionName} ({i.slug})
                </option>
              ))}
            </select>
            <select
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value)}
              className="px-2.5 py-2 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="NORMAL">PRIORITY: NORMAL</option>
              <option value="HIGH">PRIORITY: HIGH</option>
              <option value="URGENT">PRIORITY: URGENT</option>
            </select>
          </div>
          <input
            type="text"
            required
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Request Title *"
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
          <textarea
            required
            rows={2}
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="Operational justification and supporting details *"
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={newRequireDistinct}
                onChange={(e) => setNewRequireDistinct(e.target.checked)}
              />
              <span>Enforce Separation of Duties (Block Self-Approval)</span>
            </label>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Submit Approval Request
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        >
          <option value="ALL">ALL STATUSES ({approvals.length})</option>
          <option value="SUBMITTED">SUBMITTED</option>
          <option value="UNDER_REVIEW">UNDER_REVIEW</option>
          <option value="CHANGES_REQUESTED">CHANGES_REQUESTED</option>
          <option value="ESCALATED">ESCALATED</option>
          <option value="APPROVED">APPROVED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        >
          <option value="ALL">ALL TYPES</option>
          {APPROVAL_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      {/* Master-Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">No approval records match the selected filters.</div>
          ) : (
            filtered.map((ap) => (
              <button
                key={ap.id}
                type="button"
                onClick={() => setSelectedId(ap.id)}
                className={`w-full text-left p-4 text-xs cursor-pointer ${
                  selected?.id === ap.id
                    ? 'bg-blue-50/70 dark:bg-blue-950/30 border-l-2 border-l-blue-700'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400 font-semibold">
                    {ap.approvalType}
                  </span>
                  <span className="font-mono text-[10px] font-bold">{ap.status}</span>
                </div>
                <div className="font-semibold text-slate-950 dark:text-white mt-1">{ap.title}</div>
                <div className="font-mono text-[10px] text-slate-500 mt-1">
                  {ap.institutionName} · v{ap.version} · {new Date(ap.submittedAt).toLocaleDateString()}
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-7">
          {!selected ? (
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 text-xs text-slate-500">
              Select an approval record to review supporting data, history, and take action.
            </div>
          ) : (
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-5 text-xs">
              <div className="border-b border-slate-200 dark:border-slate-800 pb-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-bold text-blue-700 dark:text-blue-400">
                    {selected.id} · {selected.approvalType}
                  </span>
                  <span className="font-mono text-[11px] font-bold px-2 py-0.5 border border-slate-300 dark:border-slate-700">
                    {selected.status} (v{selected.version})
                  </span>
                </div>
                <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
                  {selected.title}
                </h3>
                <p className="text-slate-600 dark:text-slate-400">{selected.summary}</p>
              </div>

              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-[11px]">
                <div>
                  <dt className="text-[10px] text-slate-500">INSTITUTION</dt>
                  <dd className="font-semibold mt-0.5">{selected.institutionName}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-slate-500">REQUESTED BY</dt>
                  <dd className="font-semibold mt-0.5">{selected.requesterName}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-slate-500">ASSIGNED REVIEWER</dt>
                  <dd className="font-semibold mt-0.5">{selected.assignedReviewerName || 'Unassigned'}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-slate-500">SEPARATION OF DUTIES</dt>
                  <dd className="font-semibold mt-0.5">
                    {selected.requiresDistinctApprover ? 'REQUIRED' : 'STANDARD'}
                  </dd>
                </div>
              </dl>

              {selfApprovalBlocked && !isTerminal && (
                <div className="p-3 border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>
                    Separation of duties active: the requester cannot approve this request. Reassign to another platform
                    operator or reject.
                  </span>
                </div>
              )}

              {!isTerminal && (
                <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                  <textarea
                    rows={2}
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                    placeholder="Decision rationale / review comments (recorded in immutable review history)..."
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDecide(selected, 'APPROVE')}
                      className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDecide(selected, 'REQUEST_CHANGES')}
                      className="px-3.5 py-1.5 border border-amber-500 text-amber-800 dark:text-amber-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" />
                      <span>Request Changes</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleDecide(selected, 'REJECT')}
                      className="px-3.5 py-1.5 border border-rose-500 text-rose-700 font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleEscalate(selected)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" />
                      <span>Escalate</span>
                    </button>
                  </div>

                  {/* Reassign Reviewer Row */}
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <select
                      value={reassignTargetId}
                      onChange={(e) => setReassignTargetId(e.target.value)}
                      className="px-2.5 py-1.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">Reassign to Platform Operator...</option>
                      {operators
                        .filter((o) => o.status === 'ACTIVE')
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({o.platformRole})
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!reassignTargetId || submitting}
                      onClick={() => void handleReassign(selected)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>Reassign Reviewer</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Immutable Review History */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
                <div className="font-mono text-[10px] uppercase text-slate-500 font-bold">
                  Immutable Review History ({selected.history?.length ?? 0})
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800">
                  {(selected.history || []).map((entry) => (
                    <div key={entry.id} className="p-3 flex items-start justify-between gap-3">
                      <div>
                        <span className="font-mono font-bold text-[11px]">{entry.action}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-500">by {entry.actorName}</span>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">{entry.reason}</div>
                      </div>
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {new Date(entry.timestamp).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
