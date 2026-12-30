/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Central In-App Help, Documentation, Live Demo & Troubleshooting Center.
 * Works identically as a full standalone `/help` page or inside an AppShell Drawer
 * across Public, Institutional, and Developer experiences.
 */

import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Compass,
  Flag,
  HelpCircle,
  Play,
  Search,
  Wrench,
} from 'lucide-react';
import { PlatformIdentityConfig } from '../../domain/types';
import {
  canRoleViewHelp,
  HELP_ROLE_LABELS,
  HelpArticle,
  HelpAudienceRole,
  searchHelpContent,
} from '../../help/helpDocs';
import {
  ERROR_CATEGORY_LABELS,
  ErrorCategory,
  searchErrorCatalog,
} from '../../help/errorCatalog';
import {
  GLOSSARY_CATEGORY_LABELS,
  GlossaryCategory,
  searchGlossary,
} from '../../help/glossary';
import {
  buildSafeIssueReport,
  formatIssueReportText,
  getEscalationDestination,
} from '../../help/issueReport';
import { PublicTopBar } from '../ui/DormexUI';
import { PublicFooter } from '../PublicChrome';
import { getPublicPlatformNavLinks } from '../../navigation/routeRegistry';
import { ErrorExplanationCard } from './ErrorExplanationCard';
import { RoleWalkthroughCard } from './ContextualHelp';
import { InteractiveDemos } from './InteractiveDemos';
import { DiagnosticAssistant } from './DiagnosticAssistant';

export type HelpCenterTab =
  | 'start'
  | 'guides'
  | 'errors'
  | 'demos'
  | 'glossary'
  | 'assistant'
  | 'status'
  | 'report';

export interface HelpCenterProps {
  platformIdentity: PlatformIdentityConfig;
  viewerRole: HelpAudienceRole;
  isAuthenticated?: boolean;
  isDeveloperSession?: boolean;
  defaultWorkspacePath?: string;
  initialTab?: HelpCenterTab;
  initialSearch?: string;
  onNavigate: (path: string) => void;
  embedded?: boolean;
}

const ArticleCard: React.FC<{
  article: HelpArticle;
  onNavigate: (path: string) => void;
  onSelectGlossary: (termId: string) => void;
}> = ({ article, onNavigate, onSelectGlossary }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <article className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full text-left p-5 flex items-start justify-between gap-4 hover:bg-[#FBF9F5] dark:hover:bg-slate-800/40 cursor-pointer"
      >
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-stone-500">
            <span>{article.difficulty}</span>
            <span aria-hidden="true">·</span>
            <span>{article.category.replace(/_/g, ' ')}</span>
          </div>
          <h3 className="font-serif text-xl text-stone-950 dark:text-white">{article.title}</h3>
          <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">{article.summary}</p>
        </div>
        <span className="text-xs font-medium text-[#1E3A8A] dark:text-blue-400 shrink-0 pt-1">
          {expanded ? 'Collapse' : 'Read guide'}
        </span>
      </button>

      {expanded && (
        <div className="px-5 pb-5 pt-2 border-t border-stone-200 dark:border-slate-800 space-y-5 text-sm">
          {article.sections.map((section, idx) => (
            <div key={idx} className="space-y-2.5">
              <h4 className="font-semibold text-stone-950 dark:text-white">{section.heading}</h4>
              {section.paragraphs?.map((p, pi) => (
                <p key={pi} className="text-stone-700 dark:text-stone-300 leading-relaxed">
                  {p}
                </p>
              ))}
              {section.steps && (
                <ol className="list-decimal list-inside space-y-1.5 text-stone-700 dark:text-stone-300 leading-relaxed">
                  {section.steps.map((s, si) => (
                    <li key={si}>{s}</li>
                  ))}
                </ol>
              )}
              {section.bullets && (
                <ul className="list-disc list-inside space-y-1.5 text-stone-700 dark:text-stone-300 leading-relaxed">
                  {section.bullets.map((b, bi) => (
                    <li key={bi}>{b}</li>
                  ))}
                </ul>
              )}
              {section.table && (
                <div className="overflow-x-auto border border-stone-200 dark:border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-50 dark:bg-slate-950 border-b border-stone-200 dark:border-slate-800">
                      <tr>
                        {section.table.headers.map((h) => (
                          <th key={h} className="px-3 py-2 font-mono uppercase text-[10px] text-stone-500">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200 dark:divide-slate-800">
                      {section.table.rows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td key={ci} className="px-3 py-2 text-stone-700 dark:text-stone-300">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {section.callout && (
                <div
                  className={`border-l-2 p-3 text-xs space-y-1 ${
                    section.callout.tone === 'CRITICAL'
                      ? 'border-red-600 bg-red-50/70 dark:bg-red-950/25 text-red-950 dark:text-red-100'
                      : section.callout.tone === 'WARNING'
                        ? 'border-amber-600 bg-amber-50/70 dark:bg-amber-950/25 text-amber-950 dark:text-amber-100'
                        : 'border-[#1E3A8A] bg-[#EEF2FA]/60 dark:bg-blue-950/25 text-stone-900 dark:text-stone-100'
                  }`}
                >
                  <p className="font-semibold">{section.callout.title}</p>
                  <p className="leading-relaxed">{section.callout.body}</p>
                </div>
              )}
            </div>
          ))}

          {(article.routeLinks.length > 0 || article.relatedGlossaryIds.length > 0) && (
            <div className="pt-4 border-t border-stone-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
              {article.routeLinks.map((link) => (
                <button
                  key={link.path}
                  type="button"
                  onClick={() => onNavigate(link.path)}
                  className="px-3 py-1.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>{link.label}</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              ))}
              {article.relatedGlossaryIds.slice(0, 4).map((tid) => (
                <button
                  key={tid}
                  type="button"
                  onClick={() => onSelectGlossary(tid)}
                  className="px-2.5 py-1.5 border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300 hover:border-[#1E3A8A] cursor-pointer"
                >
                  Glossary: {tid.replace(/-/g, ' ')}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
};

export const HelpCenter: React.FC<HelpCenterProps> = ({
  platformIdentity,
  viewerRole,
  isAuthenticated = false,
  isDeveloperSession = false,
  defaultWorkspacePath = '/app',
  initialTab = 'start',
  initialSearch = '',
  onNavigate,
  embedded = false,
}) => {
  const [activeTab, setActiveTab] = useState<HelpCenterTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [previewRole, setPreviewRole] = useState<HelpAudienceRole>(viewerRole);
  const [errorCategoryFilter, setErrorCategoryFilter] = useState<ErrorCategory | 'ALL'>('ALL');
  const [glossaryCategoryFilter, setGlossaryCategoryFilter] = useState<GlossaryCategory | 'ALL'>('ALL');
  const [reportTitle, setReportTitle] = useState('');
  const [reportDesc, setReportDesc] = useState('');
  const [reportSteps, setReportSteps] = useState('');
  const [copiedReport, setCopiedReport] = useState(false);

  // Enforce permission-respecting preview: a user can only preview roles at or below their own level
  const allowedRoleOptions = (Object.keys(HELP_ROLE_LABELS) as HelpAudienceRole[]).filter((r) =>
    canRoleViewHelp(viewerRole, [r])
  );
  const effectiveRole = canRoleViewHelp(viewerRole, [previewRole]) ? previewRole : viewerRole;

  const { articles, faqs } = useMemo(
    () => searchHelpContent(searchQuery, effectiveRole),
    [searchQuery, effectiveRole]
  );

  const filteredErrors = useMemo(() => {
    const matches = searchErrorCatalog(searchQuery);
    return errorCategoryFilter === 'ALL'
      ? matches
      : matches.filter((e) => e.category === errorCategoryFilter);
  }, [searchQuery, errorCategoryFilter]);

  const filteredGlossary = useMemo(() => {
    const matches = searchGlossary(searchQuery);
    return glossaryCategoryFilter === 'ALL'
      ? matches
      : matches.filter((t) => t.category === glossaryCategoryFilter);
  }, [searchQuery, glossaryCategoryFilter]);

  const escalation = getEscalationDestination(viewerRole);
  const customReport = useMemo(
    () =>
      buildSafeIssueReport({
        title: reportTitle || 'Help Center Issue Summary',
        userDescription: reportDesc,
        stepsToReproduce: reportSteps,
        routePath: typeof window !== 'undefined' ? window.location.pathname : '/help',
        userRole: viewerRole,
      }),
    [reportTitle, reportDesc, reportSteps, viewerRole]
  );

  const tabs: Array<{ id: HelpCenterTab; label: string; Icon: React.FC<{ className?: string }> }> = [
    { id: 'start', label: 'Getting Started', Icon: Compass },
    { id: 'guides', label: 'Guides & FAQ', Icon: BookOpen },
    { id: 'errors', label: 'Errors Explained', Icon: AlertTriangle },
    { id: 'demos', label: 'Live Demos', Icon: Play },
    { id: 'glossary', label: 'Glossary', Icon: HelpCircle },
    { id: 'assistant', label: 'Troubleshooter', Icon: Wrench },
    { id: 'status', label: 'System Status', Icon: Activity },
    { id: 'report', label: 'Report Issue', Icon: Flag },
  ];

  const handleCopyCustomReport = async () => {
    try {
      await navigator.clipboard.writeText(formatIssueReportText(customReport));
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2500);
    } catch {
      setCopiedReport(false);
    }
  };

  const content = (
    <div className={embedded ? 'space-y-6' : 'max-w-[1360px] mx-auto px-6 sm:px-10 py-10 space-y-8'}>
      {/* Header */}
      <div className="border-b border-stone-200 dark:border-slate-800 pb-6 flex flex-col lg:flex-row lg:items-end justify-between gap-5">
        <div className="space-y-2 max-w-3xl">
          <p className="font-mono text-xs uppercase tracking-widest text-[#1E3A8A] dark:text-blue-400">
            Help · Documentation · Safe Live Demos · Diagnostics
          </p>
          <h1 className={`font-serif ${embedded ? 'text-2xl sm:text-3xl' : 'text-3xl sm:text-5xl'} text-stone-950 dark:text-white leading-tight`}>
            {platformIdentity.productName} Help &amp; Guidance Center
          </h1>
          <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
            Clear explanations verified against the real platform, safe simulated demos with zero database writes, and honest read-only diagnostics.
          </p>
        </div>

        {/* Role filter (capped at caller's real permission level) */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {allowedRoleOptions.length > 1 && (
            <label className="text-xs space-y-1">
              <span className="block font-mono text-[10px] uppercase tracking-wider text-stone-500">
                Guidance Perspective
              </span>
              <select
                value={effectiveRole}
                onChange={(e) => setPreviewRole(e.target.value as HelpAudienceRole)}
                className="px-3 py-2 border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-900 dark:text-white text-xs"
              >
                {allowedRoleOptions.map((r) => (
                  <option key={r} value={r}>
                    {HELP_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {/* Global Search */}
      <div className="relative max-w-2xl">
        <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="search"
          aria-label="Search guides, FAQs, errors, and glossary"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder='Search guides, FAQs, errors (e.g. "demo", "JSON", "CSV", "20/15/5", "500"), or glossary...'
          className="w-full pl-10 pr-4 py-2.5 text-sm border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-900 dark:text-white"
        />
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-stone-200 dark:border-slate-800 pb-3" role="tablist">
        {tabs.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(id)}
              className={`px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
                isActive
                  ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                  : 'border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-stone-700 dark:text-stone-300 hover:border-stone-400'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'start' && (
        <div className="space-y-6">
          <RoleWalkthroughCard role={effectiveRole} onNavigate={onNavigate} forceExpanded />

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('errors')}
              className="text-left border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-[#1E3A8A] space-y-2 cursor-pointer"
            >
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400" />
              <h3 className="font-serif text-lg text-stone-950 dark:text-white">
                Understand an Error
              </h3>
              <p className="text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
                Plain-language explanations for “demo portal not found”, JSON/HTML errors, HTTP 401/403/404/500, and allocation conflicts.
              </p>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('demos')}
              className="text-left border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-[#1E3A8A] space-y-2 cursor-pointer"
            >
              <Play className="w-5 h-5 text-[#1E3A8A] dark:text-blue-400" />
              <h3 className="font-serif text-lg text-stone-950 dark:text-white">
                Try Safe Live Demos
              </h3>
              <p className="text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
                Practice onboarding, 20 / 15 / 5 allocation rules, CSV checks, student requests, and API errors with synthetic data only.
              </p>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('assistant')}
              className="text-left border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-[#1E3A8A] space-y-2 cursor-pointer"
            >
              <Wrench className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
              <h3 className="font-serif text-lg text-stone-950 dark:text-white">
                Run Troubleshooter
              </h3>
              <p className="text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
                Paste any error message and run safe read-only checks on live platform endpoints to verify current health.
              </p>
            </button>
          </div>
        </div>
      )}

      {activeTab === 'guides' && (
        <div className="space-y-8">
          <div className="space-y-3">
            <h2 className="font-serif text-2xl text-stone-950 dark:text-white">
              Verified Guides ({articles.length})
            </h2>
            {articles.length === 0 ? (
              <p className="text-sm text-stone-500">
                No guides matched “{searchQuery}”. Try clearing the search box or checking Errors Explained.
              </p>
            ) : (
              <div className="space-y-3">
                {articles.map((article) => (
                  <ArticleCard
                    key={article.id}
                    article={article}
                    onNavigate={onNavigate}
                    onSelectGlossary={(termId) => {
                      setSearchQuery(termId.replace(/-/g, ' '));
                      setActiveTab('glossary');
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <h2 className="font-serif text-2xl text-stone-950 dark:text-white">
              Frequently Asked Questions ({faqs.length})
            </h2>
            <div className="divide-y divide-stone-200 dark:divide-slate-800 border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              {faqs.map((faq) => (
                <div key={faq.id} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-stone-500">
                    <span>{HELP_ROLE_LABELS[faq.role]}</span>
                  </div>
                  <h3 className="text-sm font-semibold text-stone-950 dark:text-white">
                    {faq.question}
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    {faq.answer}
                  </p>
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                    {faq.routeLink && (
                      <button
                        type="button"
                        onClick={() => onNavigate(faq.routeLink!.path)}
                        className="text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>{faq.routeLink.label}</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                    {faq.relatedErrorId && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery(faq.relatedErrorId!.replace(/-/g, ' '));
                          setActiveTab('errors');
                        }}
                        className="text-stone-600 dark:text-stone-400 hover:text-stone-950 dark:hover:text-white underline cursor-pointer"
                      >
                        See full error explanation
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'errors' && (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setErrorCategoryFilter('ALL')}
              className={`px-3 py-1.5 text-xs border cursor-pointer ${
                errorCategoryFilter === 'ALL'
                  ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                  : 'border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300'
              }`}
            >
              All Categories
            </button>
            {(Object.keys(ERROR_CATEGORY_LABELS) as ErrorCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setErrorCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs border cursor-pointer ${
                  errorCategoryFilter === cat
                    ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                    : 'border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300'
                }`}
              >
                {ERROR_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>

          <div className="space-y-4">
            {filteredErrors.length === 0 ? (
              <p className="text-sm text-stone-500">
                No catalog entries matched “{searchQuery}”. Use the Troubleshooter tab to inspect any raw message.
              </p>
            ) : (
              filteredErrors.map((entry) => (
                <ErrorExplanationCard
                  key={entry.id}
                  error={{
                    message: entry.patterns[0] || entry.title,
                    code: entry.errorCodes?.[0],
                    httpStatus: entry.httpStatuses?.[0],
                  }}
                  role={effectiveRole}
                  onNavigate={onNavigate}
                  onOpenHelpTopic={(topicId, tab) => {
                    if (tab === 'glossary') {
                      setSearchQuery(topicId.replace(/-/g, ' '));
                      setActiveTab('glossary');
                    }
                  }}
                  compact
                />
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'demos' && <InteractiveDemos />}

      {activeTab === 'glossary' && (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setGlossaryCategoryFilter('ALL')}
              className={`px-3 py-1.5 text-xs border cursor-pointer ${
                glossaryCategoryFilter === 'ALL'
                  ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                  : 'border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300'
              }`}
            >
              All Terms ({filteredGlossary.length})
            </button>
            {(Object.keys(GLOSSARY_CATEGORY_LABELS) as GlossaryCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setGlossaryCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs border cursor-pointer ${
                  glossaryCategoryFilter === cat
                    ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                    : 'border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-300'
                }`}
              >
                {GLOSSARY_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredGlossary.map((entry) => (
              <div
                key={entry.id}
                className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-serif text-xl text-stone-950 dark:text-white">{entry.term}</h3>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-stone-500">
                    {GLOSSARY_CATEGORY_LABELS[entry.category]}
                  </span>
                </div>
                <p className="text-sm text-stone-800 dark:text-stone-200 leading-relaxed">
                  {entry.simpleDefinition}
                </p>
                <div className="border-l-2 border-[#1E3A8A] pl-3 text-stone-600 dark:text-stone-300 space-y-1">
                  <p className="font-mono text-[10px] uppercase text-stone-500">Why it matters here</p>
                  <p className="leading-relaxed">{entry.whyItMattersInDormex}</p>
                </div>
                <p className="text-stone-500 dark:text-stone-400">
                  <strong>Example:</strong> {entry.example}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'assistant' && (
        <DiagnosticAssistant role={effectiveRole} onNavigate={onNavigate} mode="assistant" />
      )}

      {activeTab === 'status' && (
        <DiagnosticAssistant role={effectiveRole} onNavigate={onNavigate} mode="status" />
      )}

      {activeTab === 'report' && (
        <div className="max-w-3xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="font-serif text-2xl text-stone-950 dark:text-white">
            Prepare a Safe Issue &amp; Escalation Report
          </h2>
          <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
            {escalation.honestNote} Passwords, tokens, cookies, API keys, and private keys are automatically redacted before copying.
          </p>
          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="font-mono uppercase tracking-wider text-stone-500">Issue Title</span>
              <input
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder="e.g. Unable to load campus portal"
                className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono uppercase tracking-wider text-stone-500">Description</span>
              <textarea
                value={reportDesc}
                onChange={(e) => setReportDesc(e.target.value)}
                rows={3}
                placeholder="Explain what happened and any reference ID shown (never include passwords)..."
                className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono uppercase tracking-wider text-stone-500">Steps to Reproduce</span>
              <textarea
                value={reportSteps}
                onChange={(e) => setReportSteps(e.target.value)}
                rows={3}
                placeholder="1. Opened... 2. Clicked..."
                className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
              />
            </label>
          </div>
          {customReport.redactionApplied && (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Sensitive-looking values were detected and redacted automatically.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={handleCopyCustomReport}
              className="px-4 py-2 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium cursor-pointer"
            >
              {copiedReport ? 'Copied Safe Summary' : 'Copy Redacted Summary'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate(escalation.path)}
              className="px-4 py-2 border border-stone-300 dark:border-slate-700 text-xs font-medium text-stone-800 dark:text-stone-200 hover:border-stone-900 cursor-pointer"
            >
              {escalation.label}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (embedded) return content;

  const primaryActionLabel = isAuthenticated
    ? isDeveloperSession
      ? 'Open Developer Console'
      : 'Open Workspace'
    : 'Sign In';

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100 flex flex-col">
      <PublicTopBar
        brandName={platformIdentity.productName}
        brandPath="/"
        navLinks={getPublicPlatformNavLinks('/help')}
        primaryActionLabel={primaryActionLabel}
        onPrimaryAction={() =>
          onNavigate(
            isAuthenticated ? (isDeveloperSession ? '/dev' : defaultWorkspacePath) : '/login'
          )
        }
        onNavigate={onNavigate}
      />
      <main className="flex-1">{content}</main>
      <PublicFooter platformIdentity={platformIdentity} onNavigate={onNavigate} />
    </div>
  );
};
