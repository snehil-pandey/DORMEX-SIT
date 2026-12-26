/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Platform Pages:
 * /about, /platform, /security, /contact, /request-access, /institution-request, /request-status, /privacy, /terms
 *
 * Enforces:
 * - Zero direct institution creation, role assignment, or operational admin controls.
 * - Real backend-backed Institution Access Request submission (POST /api/v1/institution-requests)
 *   and status verification (GET /api/v1/institution-requests/:requestId?accessCode=...).
 * - Never links /devographics in public navigation or footer.
 */

import React, { useState } from 'react';
import { PlatformIdentityConfig } from '../domain/types';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  KeyRound,
  Lock,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { getPublicPlatformNavLinks, PublicRouteKey } from '../navigation/routeRegistry';
import { PublicFooter } from './PublicChrome';
import { PublicTopBar } from './ui/DormexUI';

export type { PublicRouteKey };

interface PublicPagesProps {
  route: PublicRouteKey;
  platformIdentity: PlatformIdentityConfig;
  isAuthenticated?: boolean;
  isDeveloperSession?: boolean;
  onEnterWorkspace?: () => void;
  onNavigate: (path: string) => void;
}

const AVAILABLE_MODULES = [
  { id: 'ALLOCATION_20_15_5', label: '20/15/5 Allocation & Waiting Room Engine' },
  { id: 'FLOOR_PLAN_EDITOR', label: 'Transactional Visual Floor Plan Editor' },
  { id: 'HIERARCHY_BUILDER', label: 'Five-Graph Organizational Hierarchy Builder' },
  { id: 'DOCUMENT_VERIFICATION', label: 'Document Quarantine, Verification & Fees Desk' },
  { id: 'COMPLAINTS_TRANSFERS', label: 'Complaints, Inspections & Room Transfers' },
  { id: 'SUPPORT_REQUEST_DESK', label: 'Institutional Platform Change Request Desk' },
];

export const PublicPages: React.FC<PublicPagesProps> = ({
  route,
  platformIdentity,
  isAuthenticated = false,
  isDeveloperSession = false,
  onEnterWorkspace,
  onNavigate,
}) => {
  // Institution Access Request form state
  const [institutionName, setInstitutionName] = useState('');
  const [requestedSlug, setRequestedSlug] = useState('');
  const [institutionType, setInstitutionType] = useState('UNIVERSITY');
  const [officialEmail, setOfficialEmail] = useState('');
  const [contactFullName, setContactFullName] = useState('');
  const [contactRoleTitle, setContactRoleTitle] = useState('');
  const [officialDomain, setOfficialDomain] = useState('');
  const [estimatedStudents, setEstimatedStudents] = useState('400');
  const [estimatedBuildings, setEstimatedBuildings] = useState('4');
  const [selectedModules, setSelectedModules] = useState<string[]>([
    'ALLOCATION_20_15_5',
    'FLOOR_PLAN_EDITOR',
    'HIERARCHY_BUILDER',
  ]);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    requestRef: string;
    accessCode: string;
    institutionName: string;
    requestedSlug: string;
    status: string;
  } | null>(null);

  // Request Status Lookup state
  const [lookupRef, setLookupRef] = useState('');
  const [lookupCode, setLookupCode] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<{
    requestRef: string;
    institutionName: string;
    requestedSlug: string;
    status: string;
    submittedAt: string;
    updatedAt: string;
    reviewDecisionNotes: string | null;
    provisionedSlug: string | null;
    portalLoginPath: string | null;
  } | null>(null);

  const toggleModule = (modId: string) => {
    setSelectedModules((prev) =>
      prev.includes(modId) ? prev.filter((m) => m !== modId) : [...prev, modId]
    );
  };

  const parseJsonSafe = async (res: Response) => {
    const raw = await res.text();
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/institution-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          institutionName,
          requestedSlug: requestedSlug || undefined,
          institutionType,
          officialEmail,
          contactFullName,
          contactRoleTitle,
          officialDomain: officialDomain || undefined,
          estimatedStudents: Number(estimatedStudents) || 100,
          estimatedBuildings: Number(estimatedBuildings) || 1,
          desiredModules: selectedModules,
          notes,
        }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data?.ok) {
        setSubmitError(
          data?.error?.message ||
            `Service unavailable (HTTP ${res.status}). Ensure backend API endpoints and Firebase Admin credentials are deployed.`
        );
      } else {
        setSubmittedResult({
          requestRef: data.request.requestRef,
          accessCode: data.accessCode,
          institutionName: data.request.institutionName,
          requestedSlug: data.request.requestedSlug,
          status: data.request.status,
        });
      }
    } catch (err) {
      setSubmitError((err as Error).message || 'Network error contacting backend.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setLookupResult(null);
    setLookupLoading(true);
    try {
      const url = `/api/v1/institution-requests/${encodeURIComponent(lookupRef.trim())}?accessCode=${encodeURIComponent(lookupCode.trim())}`;
      const res = await fetch(url);
      const data = await parseJsonSafe(res);
      if (!res.ok || !data?.ok) {
        setLookupError(
          data?.error?.message ||
            `Unable to check request status (HTTP ${res.status}). Ensure backend API endpoints and Firebase Admin credentials are deployed.`
        );
      } else {
        setLookupResult(data.request);
      }
    } catch (err) {
      setLookupError((err as Error).message || 'Network error contacting backend.');
    } finally {
      setLookupLoading(false);
    }
  };

  const isRequestForm = route === '/request-access' || route === '/institution-request';
  const primaryActionLabel = isAuthenticated
    ? isDeveloperSession
      ? 'Open Developer Console'
      : 'Open Workspace'
    : 'Sign In';

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100 flex flex-col">
      {/* Authoritative Three-Zone Public Top Bar */}
      <PublicTopBar
        brandName={platformIdentity.productName}
        brandPath="/"
        navLinks={getPublicPlatformNavLinks(route)}
        primaryActionLabel={primaryActionLabel}
        onPrimaryAction={() =>
          isAuthenticated && onEnterWorkspace ? onEnterWorkspace() : onNavigate('/login')
        }
        onNavigate={onNavigate}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-5 sm:px-8 lg:px-10 py-12 sm:py-16">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-500 hover:text-slate-900 dark:hover:text-white mb-8 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to {platformIdentity.productName} Home</span>
        </button>

        {isRequestForm && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-4 space-y-5">
              <div className="font-mono text-[11px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
                Controlled Institutional Onboarding
              </div>
              <h1 className="font-serif text-3xl sm:text-4xl text-slate-950 dark:text-white leading-tight">
                Request institutional access to {platformIdentity.productName}.
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Submit your institution details for platform team review. Upon approval, our platform engineering team provisions your isolated tenant, dedicated URL slug, enabled modules, and founding Chief Warden credentials.
              </p>
              <div className="p-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs space-y-2">
                <div className="font-mono font-semibold text-slate-900 dark:text-white uppercase">
                  Onboarding Lifecycle
                </div>
                <ol className="space-y-1.5 text-slate-600 dark:text-slate-400 list-decimal list-inside">
                  <li>Submit request &amp; receive tracking reference + access code.</li>
                  <li>Platform team verifies institutional authority and domain.</li>
                  <li>Tenant provisioned at <code className="font-mono">/i/&lt;slug&gt;/login</code> with initial admin credentials.</li>
                </ol>
              </div>
            </div>

            <div className="lg:col-span-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
              {submittedResult ? (
                <div className="p-8 space-y-6">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                        Institutional Access Request Recorded
                      </h2>
                      <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                        Your request for <strong>{submittedResult.institutionName}</strong> is now in <code className="font-mono font-semibold">{submittedResult.status}</code> status. Save the verification credentials below—the access code is shown once.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-5 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">Request Reference</div>
                      <div className="font-mono text-base font-bold text-slate-950 dark:text-white mt-1 select-all">
                        {submittedResult.requestRef}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">Verification Access Code</div>
                      <div className="font-mono text-base font-bold text-blue-700 dark:text-blue-400 mt-1 select-all">
                        {submittedResult.accessCode}
                      </div>
                    </div>
                    <div className="sm:col-span-2 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 font-mono">
                      Proposed Portal Sign-In Path: /i/{submittedResult.requestedSlug}/login
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setLookupRef(submittedResult.requestRef);
                        setLookupCode(submittedResult.accessCode);
                        onNavigate('/request-status');
                      }}
                      className="px-5 py-2.5 bg-slate-950 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <ClipboardCheck className="w-4 h-4" />
                      <span>Verify Status on Request Tracker</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubmittedResult(null)}
                      className="px-4 py-2.5 border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      Submit Another Request
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleRequestSubmit} className="p-6 sm:p-8 space-y-6">
                  <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                      Institution Access Application
                    </h2>
                    <p className="text-xs text-slate-500 mt-1">
                      All fields are persisted to the authoritative backend for platform developer review.
                    </p>
                  </div>

                  {submitError && (
                    <div role="alert" className="p-3.5 border border-rose-300 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 font-medium">
                      {submitError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="req-inst-name" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Official Institution Name *
                      </label>
                      <input
                        id="req-inst-name"
                        type="text"
                        required
                        value={institutionName}
                        onChange={(e) => setInstitutionName(e.target.value)}
                        placeholder="e.g. Siddaganga Institute of Technology"
                        className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="req-slug" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Preferred Portal URL Slug
                      </label>
                      <input
                        id="req-slug"
                        type="text"
                        value={requestedSlug}
                        onChange={(e) => setRequestedSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                        placeholder="e.g. sit"
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="req-type" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Institution Type
                      </label>
                      <select
                        id="req-type"
                        value={institutionType}
                        onChange={(e) => setInstitutionType(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      >
                        <option value="UNIVERSITY">University</option>
                        <option value="COLLEGE">College</option>
                        <option value="SCHOOL">Residential School</option>
                        <option value="POLYTECHNIC">Polytechnic</option>
                        <option value="RESEARCH_INSTITUTE">Research Institute</option>
                        <option value="OTHER">Other Institution</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="req-students" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Estimated Residents
                      </label>
                      <input
                        id="req-students"
                        type="number"
                        min={1}
                        value={estimatedStudents}
                        onChange={(e) => setEstimatedStudents(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="req-buildings" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Hostel Buildings
                      </label>
                      <input
                        id="req-buildings"
                        type="number"
                        min={1}
                        value={estimatedBuildings}
                        onChange={(e) => setEstimatedBuildings(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label htmlFor="req-contact-name" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Primary Contact Name *
                      </label>
                      <input
                        id="req-contact-name"
                        type="text"
                        required
                        value={contactFullName}
                        onChange={(e) => setContactFullName(e.target.value)}
                        placeholder="Dr. Rajesh Kulkarni"
                        className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="req-contact-role" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Official Title
                      </label>
                      <input
                        id="req-contact-role"
                        type="text"
                        value={contactRoleTitle}
                        onChange={(e) => setContactRoleTitle(e.target.value)}
                        placeholder="Chief Warden / Dean"
                        className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="req-email" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                        Official Institutional Email *
                      </label>
                      <input
                        id="req-email"
                        type="email"
                        required
                        value={officialEmail}
                        onChange={(e) => setOfficialEmail(e.target.value)}
                        placeholder="chief.warden@sit.ac.in"
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="req-domain" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Official Institution Domain (Optional)
                    </label>
                    <input
                      id="req-domain"
                      type="text"
                      value={officialDomain}
                      onChange={(e) => setOfficialDomain(e.target.value)}
                      placeholder="e.g. sit.ac.in"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div>
                    <div className="font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-2">
                      Requested Platform Modules
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {AVAILABLE_MODULES.map((mod) => (
                        <label
                          key={mod.id}
                          className="flex items-center gap-2.5 p-2.5 border border-slate-200 dark:border-slate-800 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900"
                        >
                          <input
                            type="checkbox"
                            checked={selectedModules.includes(mod.id)}
                            onChange={() => toggleModule(mod.id)}
                            className="accent-blue-700"
                          />
                          <span>{mod.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="req-notes" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Governance &amp; Deployment Notes
                    </label>
                    <textarea
                      id="req-notes"
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Describe hostel structure, custom hierarchy terminology, or target academic cycle start date."
                      className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-6 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold text-xs uppercase tracking-wider font-mono flex items-center gap-2 cursor-pointer"
                    >
                      <span>{submitting ? 'Submitting Request...' : 'Submit Access Request'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {route === '/request-status' && (
          <div className="max-w-2xl mx-auto space-y-8">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold mb-2">
                Onboarding Verification
              </div>
              <h1 className="font-serif text-3xl sm:text-4xl text-slate-950 dark:text-white">
                Track Institutional Access Request
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">
                Enter your Request Reference and Verification Access Code to check live review and provisioning status.
              </p>
            </div>

            <form
              onSubmit={handleStatusLookup}
              className="p-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-4"
            >
              {lookupError && (
                <div role="alert" className="p-3 border border-rose-300 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
                  {lookupError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="status-ref" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                    Request Reference *
                  </label>
                  <input
                    id="status-ref"
                    type="text"
                    required
                    value={lookupRef}
                    onChange={(e) => setLookupRef(e.target.value)}
                    placeholder="DORMEX-REQ-2026-0001"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="status-code" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                    Verification Access Code *
                  </label>
                  <input
                    id="status-code"
                    type="text"
                    required
                    value={lookupCode}
                    onChange={(e) => setLookupCode(e.target.value)}
                    placeholder="DXR-XXXXXXXX"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={lookupLoading}
                className="px-5 py-2.5 bg-slate-950 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{lookupLoading ? 'Checking Status...' : 'Check Status'}</span>
              </button>
            </form>

            {lookupResult && (
              <div className="p-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
                  <div>
                    <div className="font-mono text-xs text-slate-500">{lookupResult.requestRef}</div>
                    <h2 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                      {lookupResult.institutionName}
                    </h2>
                  </div>
                  <span className="px-3 py-1 font-mono text-xs font-bold border border-blue-700 text-blue-700 dark:text-blue-400">
                    {lookupResult.status}
                  </span>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="font-mono text-slate-500 uppercase">Requested Slug</dt>
                    <dd className="font-mono font-semibold mt-0.5">/{lookupResult.requestedSlug}</dd>
                  </div>
                  <div>
                    <dt className="font-mono text-slate-500 uppercase">Last Updated</dt>
                    <dd className="font-mono mt-0.5">{new Date(lookupResult.updatedAt).toLocaleString()}</dd>
                  </div>
                  {lookupResult.reviewDecisionNotes && (
                    <div className="sm:col-span-2">
                      <dt className="font-mono text-slate-500 uppercase">Review Notes</dt>
                      <dd className="mt-0.5 text-slate-700 dark:text-slate-300">{lookupResult.reviewDecisionNotes}</dd>
                    </div>
                  )}
                </dl>
                {lookupResult.portalLoginPath && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => onNavigate(lookupResult.portalLoginPath!)}
                      className="px-5 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>Open Provisioned Portal ({lookupResult.portalLoginPath})</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {(route === '/platform' || route === '/about') && (
          <div className="max-w-4xl space-y-8">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold mb-2">
                {route === '/about' ? 'About the Platform' : 'Platform Architecture'}
              </div>
              <h1 className="font-serif text-4xl text-slate-950 dark:text-white leading-tight">
                Engineered for institutional accountability, spatial precision, and multi-tenant isolation.
              </h1>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y md:divide-y-0 md:divide-x divide-slate-300 dark:divide-slate-800">
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-2">20 / 15 / 5 Allocation Engine</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Deterministic waiting room queues enforce 15 standard admissions and 5 protected priority places per cycle, decoupling physical building capacity from admission windows.
                </p>
              </div>
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-2">Transactional CAD Floor Plans</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Every spatial layout edit progresses through Draft, Validation, Approval, and Atomic Publication while protecting occupied student beds from destructive capacity reductions.
                </p>
              </div>
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-2">Five Separate Authority Graphs</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Physical containment, organizational membership, reporting lines, authority scopes, and occupancy remain strictly separated to prevent unintended privilege escalation.
                </p>
              </div>
            </div>
          </div>
        )}

        {route === '/security' && (
          <div className="max-w-4xl space-y-8">
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>Security &amp; Trust Boundary Architecture</span>
            </div>
            <h1 className="font-serif text-4xl text-slate-950 dark:text-white leading-tight">
              Three strict trust boundaries enforced on the server.
            </h1>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800 text-sm">
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-1">1. Public Platform Boundary</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Rate-limited institutional access requests and status verification only. Zero direct institution provisioning, zero institutional data exposure, and zero operational endpoints.
                </p>
              </div>
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-1">2. Institution Tenant Boundary (/i/&lt;slug&gt; &amp; /app/*)</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Server-managed HttpOnly cookie sessions, salted scrypt credentials, CSRF tokens on every mutation, and live per-request tenant, role, and building scope authorization.
                </p>
              </div>
              <div className="p-6">
                <h2 className="font-display font-bold text-base mb-1">3. Platform Operations Boundary (/dev/*)</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Completely segregated from institutional Chief Wardens and Super Admins. Institutional accounts receive 403 Forbidden on platform-level operations.
                </p>
              </div>
            </div>
          </div>
        )}

        {route === '/contact' && (
          <div className="max-w-3xl space-y-6">
            <div className="font-mono text-[11px] uppercase tracking-widest text-blue-700 dark:text-blue-400 font-semibold">
              Platform Engineering &amp; Onboarding
            </div>
            <h1 className="font-serif text-4xl text-slate-950 dark:text-white">
              Contact the {platformIdentity.productName} Platform Team
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              For new campus onboarding, submit a structured Institutional Access Request so our engineering team can track your provisioning lifecycle end-to-end. Already provisioned institutions can submit change requests directly from their institutional support desk at <code className="font-mono">/app/platform-requests</code>.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('/request-access')}
                className="px-5 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold cursor-pointer"
              >
                Submit Institutional Access Request
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/request-status')}
                className="px-5 py-2.5 border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
              >
                Track Existing Request
              </button>
            </div>
          </div>
        )}

        {(route === '/privacy' || route === '/terms') && (
          <div className="max-w-3xl space-y-6">
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-slate-500 font-semibold">
              <Lock className="w-3.5 h-3.5" />
              <span>{route === '/privacy' ? 'Privacy & Data Isolation Policy' : 'Platform Terms of Institutional Governance'}</span>
            </div>
            <h1 className="font-serif text-3xl text-slate-950 dark:text-white">
              {route === '/privacy'
                ? 'Institutional Data Minimization & Isolation'
                : 'Institutional Governance & Operational Terms'}
            </h1>
            <div className="p-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <p>
                Each provisioned institution retains exclusive logical isolation over its resident rosters, allocation queues, floor-plan revisions, financial fee ledgers, and operational audit logs.
              </p>
              <p>
                Platform developers never expose student PII, credentials, or sensitive institutional secrets to external issue trackers. Security-sensitive reports remain restricted inside the platform database and are never automatically published externally.
              </p>
            </div>
          </div>
        )}
      </main>

      <PublicFooter platformIdentity={platformIdentity} onNavigate={onNavigate} />
    </div>
  );
};
