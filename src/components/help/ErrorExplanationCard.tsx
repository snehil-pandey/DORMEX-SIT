/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Intelligent Error Explanation Card & Safe Issue Reporter.
 * Renders all 8 required explanation sections in plain language with
 * role-gated technical diagnostics and copy/download escalation support.
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Flag,
  HelpCircle,
  Info,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  ErrorInput,
  ErrorSeverity,
  explainError,
  HelpAudienceRole,
} from '../../help/errorCatalog';
import {
  buildSafeIssueReport,
  formatIssueReportText,
  getEscalationDestination,
} from '../../help/issueReport';
import { findGlossaryTerm } from '../../help/glossary';

export interface ErrorExplanationCardProps {
  error: ErrorInput;
  role?: HelpAudienceRole;
  routePath?: string;
  institutionSlug?: string;
  onNavigate?: (path: string) => void;
  onOpenHelpTopic?: (topicId: string, tab?: 'guides' | 'glossary' | 'errors' | 'demos') => void;
  compact?: boolean;
  onDismiss?: () => void;
}

const SEVERITY_META: Record<
  ErrorSeverity,
  { label: string; border: string; bg: string; text: string; Icon: React.FC<{ className?: string }> }
> = {
  INFO: {
    label: 'Information',
    border: 'border-[#1E3A8A]/25 dark:border-blue-800/60',
    bg: 'bg-[#EEF2FA]/60 dark:bg-blue-950/25',
    text: 'text-[#1E3A8A] dark:text-blue-300',
    Icon: Info,
  },
  WARNING: {
    label: 'Action Needed',
    border: 'border-amber-300 dark:border-amber-800/70',
    bg: 'bg-amber-50/70 dark:bg-amber-950/25',
    text: 'text-amber-900 dark:text-amber-200',
    Icon: AlertTriangle,
  },
  ERROR: {
    label: 'Error',
    border: 'border-red-300 dark:border-red-900/70',
    bg: 'bg-red-50/70 dark:bg-red-950/25',
    text: 'text-red-900 dark:text-red-200',
    Icon: XCircle,
  },
  CRITICAL: {
    label: 'Critical Issue',
    border: 'border-red-400 dark:border-red-800',
    bg: 'bg-red-50 dark:bg-red-950/35',
    text: 'text-red-950 dark:text-red-100',
    Icon: ShieldAlert,
  },
};

export const ErrorExplanationCard: React.FC<ErrorExplanationCardProps> = ({
  error,
  role = 'PUBLIC',
  routePath = typeof window !== 'undefined' ? window.location.pathname : '/',
  institutionSlug,
  onNavigate,
  onOpenHelpTopic,
  compact = false,
  onDismiss,
}) => {
  const explained = useMemo(
    () => explainError({ ...error, institutionSlug: error.institutionSlug || institutionSlug }, role),
    [error, institutionSlug, role]
  );

  const [showTech, setShowTech] = useState(false);
  const [showReportForm, setShowReportForm] = useState(false);
  const [userDescription, setUserDescription] = useState('');
  const [stepsToReproduce, setStepsToReproduce] = useState('');
  const [copiedState, setCopiedState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [downloaded, setDownloaded] = useState(false);

  const meta = SEVERITY_META[explained.severity];
  const SeverityIcon = meta.Icon;
  const escalation = getEscalationDestination(role);

  const safeReport = useMemo(
    () =>
      buildSafeIssueReport({
        title: explained.title,
        userDescription: userDescription || explained.whatHappened,
        stepsToReproduce,
        routePath,
        userRole: role,
        institutionSlug: error.institutionSlug || institutionSlug,
        errorMessage: error.message,
        errorCode: error.code,
        httpStatus: error.httpStatus,
        contentType: error.contentType,
        correlationId: error.correlationId,
        localRefId: error.localRefId,
        endpoint: error.endpoint,
        safeSnippet: error.safeSnippet,
      }),
    [
      explained.title,
      explained.whatHappened,
      userDescription,
      stepsToReproduce,
      routePath,
      role,
      error,
      institutionSlug,
    ]
  );

  const handleCopyReport = async () => {
    const text = formatIssueReportText(safeReport);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedState('copied');
      setTimeout(() => setCopiedState('idle'), 2500);
    } catch {
      setCopiedState('failed');
      setTimeout(() => setCopiedState('idle'), 2500);
    }
  };

  const handleDownloadReport = () => {
    const text = JSON.stringify(safeReport, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `issue-summary-${(error.correlationId || error.localRefId || 'report').replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 2500);
  };

  const refId = explained.technicalDetails?.correlationId || explained.technicalDetails?.localRefId;

  return (
    <div
      role="alert"
      className={`border ${meta.border} bg-white dark:bg-slate-900 text-stone-900 dark:text-stone-100`}
    >
      {/* Header */}
      <div className={`px-5 py-4 border-b ${meta.border} ${meta.bg} flex items-start justify-between gap-4`}>
        <div className="space-y-1">
          <div className={`flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-wider ${meta.text}`}>
            <SeverityIcon className="w-3.5 h-3.5 shrink-0" />
            <span>{meta.label}</span>
            <span aria-hidden="true">·</span>
            <span>{explained.categoryLabel}</span>
            {refId && (
              <>
                <span aria-hidden="true">·</span>
                <span>Ref: {refId}</span>
              </>
            )}
          </div>
          <h3 className="font-serif text-xl leading-snug text-stone-950 dark:text-white">
            {explained.title}
          </h3>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="text-xs text-stone-600 dark:text-stone-400 hover:text-stone-950 dark:hover:text-white underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        )}
      </div>

      {/* Body */}
      <div className={`p-5 ${compact ? 'space-y-4' : 'space-y-5'} text-sm`}>
        {/* 1. What happened + 2. Simple meaning */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border-l-2 border-stone-300 dark:border-slate-700 pl-3.5 space-y-1">
            <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-slate-400">
              What happened
            </p>
            <p className="text-stone-800 dark:text-stone-200 leading-relaxed">
              {explained.whatHappened}
            </p>
          </div>
          <div className="border-l-2 border-[#1E3A8A] dark:border-blue-500 pl-3.5 space-y-1">
            <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-slate-400">
              In simple language
            </p>
            <p className="text-stone-800 dark:text-stone-200 leading-relaxed">
              {explained.simpleMeaning}
            </p>
          </div>
        </div>

        {/* 3. Possible causes & 5. Who can fix */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-slate-400">
              Why this may have happened
            </p>
            <ul className="space-y-1.5 text-stone-700 dark:text-stone-300 list-disc list-inside leading-relaxed">
              {explained.possibleCauses.map((cause, i) => (
                <li key={i}>{cause}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-slate-400">
              Who can fix it
            </p>
            <ul className="space-y-1.5 text-stone-700 dark:text-stone-300 list-disc list-inside leading-relaxed">
              {explained.whoCanFix.map((owner, i) => (
                <li key={i}>{owner}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* 6. What to do next */}
        <div className="border border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-slate-950/60 p-4 space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-wider text-stone-600 dark:text-slate-400">
            What to do next
          </p>
          <ol className="space-y-1.5 text-stone-800 dark:text-stone-200 list-decimal list-inside leading-relaxed">
            {explained.nextSteps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>

        {/* 7. What to avoid & 8. How to verify */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <p className="text-[11px] font-mono uppercase tracking-wider text-red-800 dark:text-red-300">
              What to avoid
            </p>
            <ul className="space-y-1 text-stone-700 dark:text-stone-300 list-disc list-inside leading-relaxed">
              {explained.whatToAvoid.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>How to verify it is fixed</span>
            </p>
            <ul className="space-y-1 text-stone-700 dark:text-stone-300 list-disc list-inside leading-relaxed">
              {explained.howToVerify.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* Developer-only actionable guidance */}
        {explained.developerSteps && explained.developerSteps.length > 0 && (
          <div className="border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-[#1E3A8A] dark:text-blue-300">
              Developer Troubleshooting Steps
            </p>
            <ol className="space-y-1.5 text-stone-800 dark:text-stone-200 list-decimal list-inside leading-relaxed">
              {explained.developerSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
        )}

        {/* Related glossary & doc links */}
        {(explained.relatedGlossaryIds.length > 0 || explained.relatedDocIds.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs border-t border-stone-200 dark:border-slate-800">
            <span className="text-stone-500 dark:text-slate-400 flex items-center gap-1 mr-1">
              <HelpCircle className="w-3.5 h-3.5" /> Learn more:
            </span>
            {explained.relatedGlossaryIds.slice(0, 4).map((termId) => {
              const term = findGlossaryTerm(termId);
              if (!term) return null;
              return (
                <button
                  key={termId}
                  type="button"
                  onClick={() =>
                    onOpenHelpTopic ? onOpenHelpTopic(termId, 'glossary') : onNavigate?.('/help')
                  }
                  className="px-2 py-0.5 border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300 hover:border-[#1E3A8A] hover:text-[#1E3A8A] dark:hover:text-blue-300 cursor-pointer"
                >
                  {term.term}
                </button>
              );
            })}
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('/help')}
                className="ml-auto text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium cursor-pointer"
              >
                Open Help Center
              </button>
            )}
          </div>
        )}

        {/* Action controls: Technical details + Report Issue */}
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-stone-200 dark:border-slate-800">
          {explained.showTechnicalSection && (
            <button
              type="button"
              onClick={() => setShowTech((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 dark:text-stone-300 hover:text-stone-950 dark:hover:text-white cursor-pointer"
            >
              {showTech ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showTech ? 'Hide technical details' : 'Show technical details'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowReportForm((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E3A8A] dark:text-blue-400 hover:underline cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" />
            <span>{showReportForm ? 'Close report builder' : 'Prepare safe issue report'}</span>
          </button>
        </div>

        {/* Expandable technical details (role-safe) */}
        {showTech && explained.technicalDetails && (
          <div className="border border-stone-200 dark:border-slate-800 bg-stone-50 dark:bg-slate-950 p-4 font-mono text-xs space-y-1.5 text-stone-700 dark:text-stone-300 overflow-x-auto">
            {explained.technicalDetails.httpStatus && (
              <div>
                <span className="text-stone-500">HTTP Status:</span>{' '}
                {explained.technicalDetails.httpStatus}
              </div>
            )}
            {explained.technicalDetails.errorCode && (
              <div>
                <span className="text-stone-500">Error Code:</span>{' '}
                {explained.technicalDetails.errorCode}
              </div>
            )}
            {explained.technicalDetails.correlationId && (
              <div>
                <span className="text-stone-500">Correlation ID:</span>{' '}
                {explained.technicalDetails.correlationId}
              </div>
            )}
            {explained.technicalDetails.localRefId &&
              explained.technicalDetails.localRefId !== explained.technicalDetails.correlationId && (
                <div>
                  <span className="text-stone-500">Browser Reference:</span>{' '}
                  {explained.technicalDetails.localRefId}
                </div>
              )}
            {explained.technicalDetails.endpoint && (
              <div>
                <span className="text-stone-500">Endpoint:</span>{' '}
                {explained.technicalDetails.endpoint}
              </div>
            )}
            {explained.technicalDetails.contentType && (
              <div>
                <span className="text-stone-500">Content-Type:</span>{' '}
                {explained.technicalDetails.contentType}
              </div>
            )}
            {explained.technicalDetails.format && (
              <div>
                <span className="text-stone-500">Detected Format:</span>{' '}
                {explained.technicalDetails.format}
              </div>
            )}
            {explained.technicalDetails.safeSnippet && (
              <div>
                <span className="text-stone-500">Safe Preview:</span>{' '}
                <span className="break-all">{explained.technicalDetails.safeSnippet}</span>
              </div>
            )}
            {explained.technicalDetails.notes && (
              <div className="pt-2 border-t border-stone-200 dark:border-slate-800 font-sans text-stone-600 dark:text-stone-400">
                {explained.technicalDetails.notes}
              </div>
            )}
          </div>
        )}

        {/* Safe Issue Report Builder (no fake backend upload) */}
        {showReportForm && (
          <div className="border border-stone-300 dark:border-slate-700 bg-[#FBF9F5] dark:bg-slate-950/80 p-4 space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-stone-900 dark:text-white">
                Safe Redacted Issue Summary
              </p>
              <p className="text-xs text-stone-600 dark:text-stone-400">
                {escalation.honestNote} Passwords, tokens, cookies, API keys, and query secrets are automatically removed.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-mono uppercase tracking-wider text-stone-500">
                  What were you trying to do?
                </span>
                <textarea
                  value={userDescription}
                  onChange={(e) => setUserDescription(e.target.value)}
                  rows={2}
                  placeholder="Describe briefly (never paste passwords or tokens)..."
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-stone-300 dark:border-slate-700 text-stone-900 dark:text-stone-100"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-mono uppercase tracking-wider text-stone-500">
                  Steps to reproduce (optional)
                </span>
                <textarea
                  value={stepsToReproduce}
                  onChange={(e) => setStepsToReproduce(e.target.value)}
                  rows={2}
                  placeholder="1. Opened page... 2. Clicked button..."
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-stone-300 dark:border-slate-700 text-stone-900 dark:text-stone-100"
                />
              </label>
            </div>
            {safeReport.redactionApplied && (
              <p className="text-[11px] text-amber-800 dark:text-amber-300">
                Sensitive-looking values were automatically redacted from this summary.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyReport}
                className="px-3 py-1.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>
                  {copiedState === 'copied'
                    ? 'Copied summary'
                    : copiedState === 'failed'
                      ? 'Copy blocked — use Download'
                      : 'Copy Safe Summary'}
                </span>
              </button>
              <button
                type="button"
                onClick={handleDownloadReport}
                className="px-3 py-1.5 border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-stone-800 dark:text-stone-200 inline-flex items-center gap-1.5 cursor-pointer hover:border-stone-900"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{downloaded ? 'Downloaded JSON' : 'Download JSON'}</span>
              </button>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate(escalation.path)}
                  className="px-3 py-1.5 border border-stone-300 dark:border-slate-700 text-xs font-medium text-[#1E3A8A] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {escalation.label}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
