/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Institutional Support & Platform Change Request Desk (/<slug>/support/requests).
 *
 * Allows authorized institutional staff and administrators to submit structured
 * platform change requests, track lifecycle status, view GitHub sync status
 * (only showing issue URLs explicitly marked publicly visible), and exchange
 * clarifications with the platform engineering team.
 * Never exposes internal developer notes or other institutions' requests.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AuthenticatedSessionInfo,
  PlatformChangeRequest,
  PlatformRequestCategory,
  TenantBrandingConfig,
} from '../domain/types';
import {
  ExternalLink,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';

interface InstitutionalSupportRequestsProps {
  auth: AuthenticatedSessionInfo;
  tenant: TenantBrandingConfig;
}

const CATEGORIES: { value: PlatformRequestCategory; label: string }[] = [
  { value: 'BUG_REPORT', label: 'Bug Report' },
  { value: 'FEATURE_REQUEST', label: 'Feature Request' },
  { value: 'CONFIGURATION_CHANGE', label: 'Configuration Change' },
  { value: 'MODULE_ACTIVATION', label: 'Module Activation' },
  { value: 'INTEGRATION_REQUEST', label: 'Integration Request' },
  { value: 'SECURITY_ISSUE', label: 'Security Issue (Restricted)' },
  { value: 'DATA_EXPORT_MIGRATION', label: 'Data Export / Migration' },
  { value: 'UI_UX_IMPROVEMENT', label: 'UI / UX Improvement' },
];

export const InstitutionalSupportRequests: React.FC<InstitutionalSupportRequestsProps> = ({
  auth,
  tenant,
}) => {
  const [requests, setRequests] = useState<PlatformChangeRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);

  // Submission form state
  const [category, setCategory] = useState<PlatformRequestCategory>('FEATURE_REQUEST');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [problemStatement, setProblemStatement] = useState('');
  const [desiredOutcome, setDesiredOutcome] = useState('');
  const [businessJustification, setBusinessJustification] = useState('');
  const [affectedModules, setAffectedModules] = useState('Allocation Engine, Floor Plan Editor');
  const [affectedRoles, setAffectedRoles] = useState('CHIEF_WARDEN, HOSTEL_OFFICE');
  const [expectedBehavior, setExpectedBehavior] = useState('');
  const [constraints, setConstraints] = useState('');
  const [impactUrgency, setImpactUrgency] = useState('');
  const [reproductionSteps, setReproductionSteps] = useState('');
  const [sanitizedErrorInfo, setSanitizedErrorInfo] = useState('');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formBanner, setFormBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Clarification comment state
  const [commentBody, setCommentBody] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/platform-requests`,
        { credentials: 'same-origin' }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error?.message || 'Failed to load institutional platform requests.');
      } else {
        setRequests(data.requests || []);
        if (!selectedId && data.requests?.length > 0) {
          setSelectedId(data.requests[0].id);
        }
      }
    } catch (err) {
      setError((err as Error).message || 'Network error loading requests.');
    } finally {
      setLoading(false);
    }
  }, [tenant.tenantId, selectedId]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFormBanner(null);
    try {
      const res = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/platform-requests`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': auth.csrfToken,
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            category,
            priority,
            title,
            summary,
            problemStatement,
            desiredOutcome,
            businessJustification,
            affectedModules: affectedModules
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            affectedRoles: affectedRoles
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            expectedBehavior,
            constraints,
            impactUrgency,
            reproductionSteps: reproductionSteps || undefined,
            sanitizedErrorInfo: sanitizedErrorInfo || undefined,
            acceptanceCriteria,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFormBanner({ type: 'err', text: data.error?.message || 'Unable to submit request.' });
      } else {
        setFormBanner({
          type: 'ok',
          text: `Request ${data.request.requestRef} submitted and logged for platform engineering review.`,
        });
        setTitle('');
        setSummary('');
        setProblemStatement('');
        setDesiredOutcome('');
        setBusinessJustification('');
        setExpectedBehavior('');
        setConstraints('');
        setImpactUrgency('');
        setReproductionSteps('');
        setSanitizedErrorInfo('');
        setAcceptanceCriteria('');
        setShowNewForm(false);
        setSelectedId(data.request.id);
        await loadRequests();
      }
    } catch (err) {
      setFormBanner({ type: 'err', text: (err as Error).message || 'Network error.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !commentBody.trim()) return;
    setCommentBusy(true);
    try {
      const res = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenant.tenantId)}/platform-requests/${encodeURIComponent(selectedId)}/comments`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': auth.csrfToken,
          },
          credentials: 'same-origin',
          body: JSON.stringify({ body: commentBody }),
        }
      );
      const data = await res.json();
      if (res.ok && data.ok) {
        setCommentBody('');
        await loadRequests();
      }
    } finally {
      setCommentBusy(false);
    }
  };

  const selectedRequest = requests.find((r) => r.id === selectedId) || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-wider text-blue-700 dark:text-blue-400 font-semibold">
            /app/platform-requests · {tenant.institutionName}
          </div>
          <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white mt-0.5">
            Institutional Platform Change Requests
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Submit structured feature requests, configuration updates, bug reports, or restricted security issues to the platform engineering team.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadRequests()}
            className="px-3 py-2 border border-slate-300 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showNewForm ? 'Close Form' : 'New Platform Request'}</span>
          </button>
        </div>
      </div>

      {formBanner && (
        <div
          role="status"
          className={`p-3.5 border text-xs font-medium ${
            formBanner.type === 'ok'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
          }`}
        >
          {formBanner.text}
        </div>
      )}

      {showNewForm && (
        <form
          onSubmit={handleSubmitRequest}
          className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 className="font-display font-bold text-base text-slate-950 dark:text-white">
              Submit New Institutional Change Request
            </h3>
            {category === 'SECURITY_ISSUE' && (
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-amber-700 dark:text-amber-400">
                <ShieldAlert className="w-4 h-4" />
                <span>Restricted Local Intake (Never Auto-Published to External Issue Trackers)</span>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="pr-cat" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Category *
              </label>
              <select
                id="pr-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as PlatformRequestCategory)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="pr-priority" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Priority *
              </label>
              <select
                id="pr-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL')}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
            <div>
              <label htmlFor="pr-urgency" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Impact &amp; Urgency
              </label>
              <input
                id="pr-urgency"
                type="text"
                value={impactUrgency}
                onChange={(e) => setImpactUrgency(e.target.value)}
                placeholder="e.g. Required before next semester intake"
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div>
            <label htmlFor="pr-title" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
              Request Title *
            </label>
            <input
              id="pr-title"
              type="text"
              required
              minLength={5}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Concise summary of the requested change or defect"
              className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pr-summary" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Executive Summary *
              </label>
              <textarea
                id="pr-summary"
                rows={3}
                required
                minLength={10}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="High-level summary of what is needed and why."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="pr-problem" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Problem Statement *
              </label>
              <textarea
                id="pr-problem"
                rows={3}
                required
                minLength={10}
                value={problemStatement}
                onChange={(e) => setProblemStatement(e.target.value)}
                placeholder="Describe current limitation, operational bottleneck, or defect."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pr-outcome" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Desired Outcome &amp; Expected Behavior
              </label>
              <textarea
                id="pr-outcome"
                rows={2}
                value={desiredOutcome}
                onChange={(e) => setDesiredOutcome(e.target.value)}
                placeholder="Describe expected system behavior after implementation."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="pr-justification" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Institutional Justification &amp; Constraints
              </label>
              <textarea
                id="pr-justification"
                rows={2}
                value={businessJustification}
                onChange={(e) => setBusinessJustification(e.target.value)}
                placeholder="Operational rationale, compliance constraints, or policy requirements."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pr-modules" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Affected Modules (comma-separated)
              </label>
              <input
                id="pr-modules"
                type="text"
                value={affectedModules}
                onChange={(e) => setAffectedModules(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="pr-roles" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Affected Roles (comma-separated)
              </label>
              <input
                id="pr-roles"
                type="text"
                value={affectedRoles}
                onChange={(e) => setAffectedRoles(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="pr-repro" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Reproduction Steps (if Bug Report)
              </label>
              <textarea
                id="pr-repro"
                rows={2}
                value={reproductionSteps}
                onChange={(e) => setReproductionSteps(e.target.value)}
                placeholder="1. Navigate to ... 2. Click ..."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="pr-accept" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                Acceptance Criteria
              </label>
              <textarea
                id="pr-accept"
                rows={2}
                value={acceptanceCriteria}
                onChange={(e) => setAcceptanceCriteria(e.target.value)}
                placeholder="Measurable criteria to verify completion."
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'Submitting...' : 'Submit Platform Request'}</span>
            </button>
          </div>
        </form>
      )}

      {error && (
        <div role="alert" className="p-4 border border-rose-300 bg-rose-50 text-xs text-rose-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
          <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] uppercase text-slate-500 flex items-center justify-between">
            <span>Submitted Requests ({requests.length})</span>
            <span>{tenant.slug}</span>
          </div>
          {loading ? (
            <div className="p-6 text-xs text-slate-500 font-mono">Loading institutional requests...</div>
          ) : requests.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              No platform change requests submitted by {tenant.institutionName} yet. Click “New Platform Request” to create one.
            </div>
          ) : (
            requests.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedId(r.id)}
                className={`w-full text-left p-4 transition-colors cursor-pointer ${
                  selectedId === r.id
                    ? 'bg-blue-50/70 dark:bg-blue-950/30 border-l-2 border-l-blue-700'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="font-semibold text-blue-700 dark:text-blue-400">{r.requestRef}</span>
                  <span className="text-slate-600 dark:text-slate-400">{r.lifecycleState}</span>
                </div>
                <div className="font-semibold text-sm text-slate-950 dark:text-white mt-1 line-clamp-1">
                  {r.title}
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1.5 font-mono">
                  <span>{r.category}</span>
                  <span>{r.priority}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          {!selectedRequest ? (
            <div className="p-8 text-xs text-slate-500 font-mono">
              Select a platform request on the left to inspect its lifecycle timeline, GitHub issue linkage, and developer responses.
            </div>
          ) : (
            <div className="p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="font-mono text-xs text-blue-700 dark:text-blue-400 font-semibold">
                    {selectedRequest.requestRef} · {selectedRequest.category} · Priority {selectedRequest.priority}
                  </div>
                  <h3 className="font-display text-lg font-bold text-slate-950 dark:text-white mt-1">
                    {selectedRequest.title}
                  </h3>
                  <div className="text-[11px] text-slate-500 mt-1">
                    Submitted by {selectedRequest.submittedByName} on {new Date(selectedRequest.createdAt).toLocaleString()}
                  </div>
                </div>
                <span className="px-3 py-1 font-mono text-xs font-bold border border-slate-300 dark:border-slate-700">
                  {selectedRequest.lifecycleState}
                </span>
              </div>

              <div className="space-y-3 text-xs text-slate-700 dark:text-slate-300">
                <div>
                  <div className="font-mono text-[10px] uppercase text-slate-500 mb-0.5">Summary</div>
                  <p>{selectedRequest.summary}</p>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase text-slate-500 mb-0.5">Problem Statement</div>
                  <p className="whitespace-pre-wrap">{selectedRequest.problemStatement}</p>
                </div>
                {selectedRequest.desiredOutcome && (
                  <div>
                    <div className="font-mono text-[10px] uppercase text-slate-500 mb-0.5">Desired Outcome</div>
                    <p>{selectedRequest.desiredOutcome}</p>
                  </div>
                )}
              </div>

              {selectedRequest.githubIssue && (
                <div className="p-3.5 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono">
                    Engineering Sync Status: <strong>{selectedRequest.githubIssue.syncStatus}</strong>
                    {selectedRequest.githubIssue.issueNumber ? ` (Issue #${selectedRequest.githubIssue.issueNumber})` : ''}
                  </div>
                  {selectedRequest.githubIssue.issueUrl && (
                    <a
                      href={selectedRequest.githubIssue.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 font-semibold hover:underline"
                    >
                      <span>View Issue</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase text-slate-500 font-semibold">
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Clarifications &amp; Platform Team Responses ({selectedRequest.comments.length})</span>
                </div>

                {selectedRequest.comments.length === 0 ? (
                  <p className="text-xs text-slate-500">No responses or clarifications recorded yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {selectedRequest.comments.map((c) => (
                      <div
                        key={c.id}
                        className={`p-3 border text-xs ${
                          c.authorBoundary === 'PLATFORM_DEVELOPER'
                            ? 'border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/30'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-slate-500 mb-1">
                          <span className="font-semibold text-slate-900 dark:text-white">{c.authorName}</span>
                          <span>{new Date(c.createdAt).toLocaleString()}</span>
                        </div>
                        <p className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{c.body}</p>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handlePostComment} className="flex gap-2 pt-2">
                  <input
                    type="text"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder="Post a clarification or additional detail for the platform team..."
                    className="flex-1 px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={commentBusy || !commentBody.trim()}
                    className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    Post
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
