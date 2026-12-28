/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Grounded Diagnostic Assistant & Read-Only System Status Panel.
 *
 * Honesty & Grounding Invariants:
 * - Works 100% offline using verified local docs, glossary, and error catalog.
 * - Zero external LLM / AI API calls or fake confidence claims.
 * - Live checks call ONLY real read-only endpoints (`/api/health`, `/api/firebase-config`,
 *   `/api/auth/public-context`) and clearly distinguish:
 *     1. Verified Current Status (live check result)
 *     2. Likely Causes & Suggested Checks (from error catalog)
 *     3. Unknown / Requires Server Logs
 */

import React, { useMemo, useState } from 'react';
import { Activity, CheckCircle2, RefreshCw, Search, ShieldCheck, XCircle } from 'lucide-react';
import { apiFetch, safeParseApiResponse } from '../../lib/apiClient';
import { explainError, HelpAudienceRole } from '../../help/errorCatalog';
import { searchHelpContent } from '../../help/helpDocs';
import { searchGlossary } from '../../help/glossary';
import { ErrorExplanationCard } from './ErrorExplanationCard';

interface LiveCheckResult {
  endpoint: string;
  label: string;
  state: 'IDLE' | 'CHECKING' | 'OK' | 'FAILED';
  httpStatus?: number;
  contentType?: string;
  format?: string;
  summary: string;
  correlationId?: string;
  checkedAt?: string;
}

const INITIAL_CHECKS: LiveCheckResult[] = [
  {
    endpoint: '/api/health',
    label: 'Backend API Health',
    state: 'IDLE',
    summary: 'Not checked yet. Click "Run Read-Only Checks".',
  },
  {
    endpoint: '/api/firebase-config',
    label: 'Public Firebase Config Endpoint',
    state: 'IDLE',
    summary: 'Not checked yet. Checks response status and JSON validity (no secrets exposed).',
  },
  {
    endpoint: '/api/auth/public-context',
    label: 'Public Auth & Institution Context',
    state: 'IDLE',
    summary: 'Not checked yet. Confirms public session context returns structured JSON.',
  },
];

export const DiagnosticAssistant: React.FC<{
  role: HelpAudienceRole;
  onNavigate?: (path: string) => void;
  mode?: 'assistant' | 'status';
}> = ({ role, onNavigate, mode = 'assistant' }) => {
  const [question, setQuestion] = useState('');
  const [submittedQuestion, setSubmittedQuestion] = useState('');
  const [checks, setChecks] = useState<LiveCheckResult[]>(INITIAL_CHECKS);
  const [runningChecks, setRunningChecks] = useState(false);

  const runLiveChecks = async () => {
    setRunningChecks(true);
    setChecks((prev) => prev.map((c) => ({ ...c, state: 'CHECKING', summary: 'Checking...' })));

    const results = await Promise.all(
      INITIAL_CHECKS.map(async (item): Promise<LiveCheckResult> => {
        const checkedAt = new Date().toLocaleTimeString();
        try {
          const res = await apiFetch(item.endpoint, { method: 'GET', timeoutMs: 8000 });
          const parsed = await safeParseApiResponse(res);
          if (parsed.ok) {
            return {
              ...item,
              state: 'OK',
              httpStatus: parsed.status,
              contentType: parsed.contentType || 'unknown',
              format: parsed.format,
              summary: `Reachable and returning valid JSON (HTTP ${parsed.status}).`,
              correlationId: parsed.correlationId,
              checkedAt,
            };
          }
          return {
            ...item,
            state: 'FAILED',
            httpStatus: parsed.status,
            contentType: parsed.contentType || 'unknown',
            format: parsed.format,
            summary: parsed.errorMessage || `Failed with HTTP ${parsed.status}.`,
            correlationId: parsed.correlationId || parsed.localRefId,
            checkedAt,
          };
        } catch (err) {
          return {
            ...item,
            state: 'FAILED',
            httpStatus: 0,
            summary:
              err instanceof Error
                ? `Network error: ${err.message}`
                : 'Unable to reach endpoint from this browser.',
            checkedAt,
          };
        }
      })
    );

    setChecks(results);
    setRunningChecks(false);
  };

  const quickPrompts = [
    "No active institutional portal found for 'demo'.",
    'Unexpected token \'T\', "The page c"... is not valid JSON',
    'How do allocations and the 20 / 15 / 5 rule work?',
    'Refused to apply style because MIME type is text/plain',
    'HTTP 500 unexpected server error',
    'Why cannot I delete an occupied room?',
  ];

  const analysis = useMemo(() => {
    const q = submittedQuestion.trim();
    if (!q) return null;
    const explained = explainError({ message: q }, role);
    const docs = searchHelpContent(q, role);
    const terms = searchGlossary(q).slice(0, 4);
    return { explained, docs, terms };
  }, [submittedQuestion, role]);

  const handleAsk = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedQuestion(question);
  };

  const liveChecksBlock = (
    <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#1E3A8A] dark:text-blue-400" />
            <span>Verified Current Status (Live Read-Only Checks)</span>
          </p>
          <p className="text-xs text-stone-600 dark:text-stone-400 max-w-2xl">
            These checks call safe public GET endpoints directly from your browser. They never expose secrets, never modify data, and never claim private database tables or server logs are healthy unless verified.
          </p>
        </div>
        <button
          type="button"
          onClick={runLiveChecks}
          disabled={runningChecks}
          className="px-4 py-2 bg-[#1E3A8A] hover:bg-[#172D6B] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${runningChecks ? 'animate-spin' : ''}`} />
          <span>{runningChecks ? 'Running checks...' : 'Run Read-Only Checks'}</span>
        </button>
      </div>

      <div className="divide-y divide-stone-200 dark:divide-slate-800 border-t border-stone-200 dark:border-slate-800">
        {checks.map((c) => (
          <div key={c.endpoint} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 font-medium text-stone-900 dark:text-white">
                {c.state === 'OK' && <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />}
                {c.state === 'FAILED' && <XCircle className="w-4 h-4 text-red-700 dark:text-red-400" />}
                {c.state === 'IDLE' && <ShieldCheck className="w-4 h-4 text-stone-400" />}
                {c.state === 'CHECKING' && <RefreshCw className="w-4 h-4 animate-spin text-[#1E3A8A]" />}
                <span>{c.label}</span>
                <code className="font-mono text-[11px] text-stone-500">{c.endpoint}</code>
              </div>
              <p className="text-stone-600 dark:text-stone-300 pl-6">{c.summary}</p>
            </div>
            <div className="pl-6 sm:pl-0 text-[11px] font-mono text-stone-500 shrink-0 text-left sm:text-right">
              {typeof c.httpStatus === 'number' && <div>HTTP {c.httpStatus || 'ERR'}</div>}
              {c.contentType && <div>{c.contentType.split(';')[0]}</div>}
              {c.checkedAt && <div>{c.checkedAt}</div>}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-stone-200 dark:border-slate-800 pt-3 text-[11px] text-stone-500 space-y-1">
        <p>
          <strong>What these checks cannot verify from the browser:</strong> internal Vercel server logs, private Firebase Admin credentials, Firestore/RTDB write quotas, or another institution’s private data.
        </p>
      </div>
    </div>
  );

  if (mode === 'status') {
    return liveChecksBlock;
  }

  return (
    <div className="space-y-5">
      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <h3 className="font-serif text-xl text-stone-950 dark:text-white">
            Guided Troubleshooting Assistant
          </h3>
          <p className="text-xs text-stone-600 dark:text-stone-400">
            Paste any error message, HTTP status, or question below. Works offline using verified DORMEX documentation, error catalog rules, and glossary definitions—zero fake guesses or external AI calls.
          </p>
        </div>

        <form onSubmit={handleAsk} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder='Paste an error (e.g. "No active institutional portal found for demo") or ask a question...'
              className="w-full pl-9 pr-3 py-2.5 text-sm border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-stone-900 dark:text-white"
            />
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium cursor-pointer shrink-0"
          >
            Explain & Check
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {quickPrompts.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                setQuestion(p);
                setSubmittedQuestion(p);
              }}
              className="px-2.5 py-1 text-[11px] border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300 hover:border-[#1E3A8A] hover:text-[#1E3A8A] dark:hover:text-blue-400 cursor-pointer text-left"
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {analysis && (
        <div className="space-y-4">
          {analysis.explained.matchedSpecifically ? (
            <ErrorExplanationCard
              error={{ message: submittedQuestion }}
              role={role}
              onNavigate={onNavigate}
              compact
            />
          ) : (
            <div className="border border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-slate-900/70 p-4 text-xs text-stone-700 dark:text-stone-300">
              No exact error pattern matched <strong>“{submittedQuestion}”</strong>. Showing the closest verified guides and glossary terms below—avoid assuming an unknown cause without checking logs.
            </div>
          )}

          {analysis.docs.faqs.length > 0 && (
            <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500">
                Matching Verified FAQs
              </p>
              <div className="divide-y divide-stone-200 dark:divide-slate-800">
                {analysis.docs.faqs.slice(0, 4).map((faq) => (
                  <div key={faq.id} className="py-2.5 space-y-1 text-xs">
                    <p className="font-semibold text-stone-900 dark:text-white">{faq.question}</p>
                    <p className="text-stone-600 dark:text-stone-300 leading-relaxed">{faq.answer}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {analysis.terms.length > 0 && (
            <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
              <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500">
                Related Glossary Terms
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {analysis.terms.map((t) => (
                  <div key={t.id} className="border border-stone-200 dark:border-slate-800 p-3 text-xs space-y-1">
                    <p className="font-semibold text-stone-900 dark:text-white">{t.term}</p>
                    <p className="text-stone-600 dark:text-stone-300">{t.simpleDefinition}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {liveChecksBlock}
    </div>
  );
};
