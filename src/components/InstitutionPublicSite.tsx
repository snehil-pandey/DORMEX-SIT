/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Public Institution Discovery (/institutions) and Institution-Specific Public Website:
 * - /institutions
 * - /i/:institution
 * - /i/:institution/about
 * - /i/:institution/notices
 * - /i/:institution/contact
 *
 * All institution names, terminology, active buildings, and notices are loaded dynamically
 * from `/api/v1/public/institutions` and `/api/v1/public/institutions/:slug` (zero hardcoded institution identity).
 */

import React, { useEffect, useState } from 'react';
import { PlatformIdentityConfig } from '../domain/types';
import { ArrowLeft, ArrowRight, Building2, Mail, Megaphone, Search } from 'lucide-react';
import {
  getInstitutionPublicNavLinks,
  getPublicPlatformNavLinks,
  InstitutionPublicSubpage,
} from '../navigation/routeRegistry';
import { PublicFooter } from './PublicChrome';
import { PublicTopBar } from './ui/DormexUI';
import { safeParseApiResponse } from '../lib/apiClient';
import { ErrorInput } from '../help/errorCatalog';
import { ErrorExplanationCard } from './help/ErrorExplanationCard';
import { InstitutionPortalGuide } from './help/PortalQuickGuide';

export type { InstitutionPublicSubpage };

interface DirectoryInstitution {
  tenantId: string;
  slug: string;
  institutionName: string;
  systemDisplayName: string;
  institutionLogoText: string;
  accentColorHex: string;
  loginPageSubtitle: string;
  activeBuildingCount: number;
  openCycleCount: number;
  portalPath: string;
  loginPath: string;
}

interface InstitutionPublicProfile {
  tenantId: string;
  slug: string;
  institutionName: string;
  systemDisplayName: string;
  institutionLogoText: string;
  lifecycleState: string;
  loginPageSubtitle: string;
  accentColorHex: string;
  terminology: {
    buildingSingular: string;
    buildingPlural: string;
    floorSingular: string;
    roomSingular: string;
    seatSingular: string;
    studentSingular: string;
    wardensLabel: string;
    hostelOfficeLabel: string;
  };
  roleLabels: Record<string, string>;
  activeBuildings: {
    id: string;
    code: string;
    name: string;
    campus: string;
    genderPolicy: string;
    floorCount: number;
  }[];
  publicNotices: {
    id: string;
    category: string;
    title: string;
    summary: string;
    publishedAt: string;
  }[];
  supportGuidance: string;
}

export const InstitutionDirectoryPage: React.FC<{
  platformIdentity: PlatformIdentityConfig;
  isAuthenticated?: boolean;
  isDeveloperSession?: boolean;
  onEnterWorkspace?: () => void;
  onNavigate: (path: string) => void;
}> = ({
  platformIdentity,
  isAuthenticated = false,
  isDeveloperSession = false,
  onEnterWorkspace,
  onNavigate,
}) => {
  const [institutions, setInstitutions] = useState<DirectoryInstitution[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let mounted = true;
    fetch('/api/v1/public/institutions')
      .then(async (res) => {
        const parsed = await safeParseApiResponse<{ ok?: boolean; institutions?: DirectoryInstitution[] }>(res);
        if (mounted && parsed.ok && parsed.data?.ok && Array.isArray(parsed.data.institutions)) {
          setInstitutions(parsed.data.institutions);
        }
      })
      .catch(() => {
        // Offline
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const filtered = institutions.filter((inst) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      inst.institutionName.toLowerCase().includes(q) ||
      inst.systemDisplayName.toLowerCase().includes(q) ||
      inst.slug.toLowerCase().includes(q)
    );
  });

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
        navLinks={getPublicPlatformNavLinks('/institutions')}
        primaryActionLabel={primaryActionLabel}
        onPrimaryAction={() =>
          isAuthenticated && onEnterWorkspace ? onEnterWorkspace() : onNavigate('/login')
        }
        onNavigate={onNavigate}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 sm:px-10 py-14 space-y-10">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-stone-200 dark:border-slate-800 pb-8">
          <div className="space-y-3 max-w-2xl">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to {platformIdentity.productName}</span>
            </button>
            <h1 className="font-serif text-4xl sm:text-5xl font-normal text-stone-950 dark:text-white">
              Participating Institutions
            </h1>
            <p className="text-base text-stone-600 dark:text-stone-300 leading-relaxed">
              Select your university, college, or residential school to view official residence information, public notices, and institutional sign-in.
            </p>
          </div>

          <div className="relative w-full lg:w-80">
            <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by institution name or slug"
              aria-label="Filter participating institutions"
              className="w-full pl-10 pr-4 py-2.5 text-sm bg-white dark:bg-slate-900 border border-stone-300 dark:border-slate-700 focus:outline-none focus:border-[#1E3A8A]"
            />
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-sm text-stone-500">Loading active institutions...</div>
        ) : filtered.length === 0 ? (
          <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-10 space-y-4 max-w-2xl">
            <h2 className="font-serif text-2xl text-stone-950 dark:text-white">
              {institutions.length === 0
                ? 'No institutions are currently active in the public directory.'
                : 'No institutions matched your filter.'}
            </h2>
            <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
              {institutions.length === 0
                ? 'New campuses are onboarded through institutional verification. Submit an access request to establish your campus portal.'
                : 'Clear your search query or verify the portal slug provided by your campus Hostel Office.'}
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => onNavigate('/request-access')}
                className="px-5 py-2.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium cursor-pointer"
              >
                Request Institutional Access
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/request-status')}
                className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-sm font-medium cursor-pointer"
              >
                Track Onboarding Request
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((inst) => (
              <article
                key={inst.tenantId}
                className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 flex flex-col justify-between gap-6"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className="inline-flex items-center justify-center h-10 w-10 text-xs font-semibold text-white shrink-0"
                      style={{ backgroundColor: inst.accentColorHex || '#1E3A8A' }}
                    >
                      {inst.institutionLogoText}
                    </span>
                    <span className="text-xs text-stone-500 dark:text-stone-400">
                      {inst.activeBuildingCount}{' '}
                      {inst.activeBuildingCount === 1 ? 'residence' : 'residences'}
                      {inst.openCycleCount > 0 ? ` · ${inst.openCycleCount} open cycle` : ''}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <h2 className="font-serif text-2xl text-stone-950 dark:text-white leading-snug">
                      {inst.institutionName}
                    </h2>
                    <p className="text-sm text-stone-500 dark:text-stone-400">
                      {inst.systemDisplayName}
                    </p>
                  </div>
                  {inst.loginPageSubtitle && (
                    <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
                      {inst.loginPageSubtitle}
                    </p>
                  )}
                </div>

                <div className="pt-4 border-t border-stone-200 dark:border-slate-800 flex items-center justify-between gap-4 text-sm">
                  <button
                    type="button"
                    onClick={() => onNavigate(`/i/${inst.slug}`)}
                    className="font-medium text-stone-800 dark:text-stone-200 hover:text-stone-950 dark:hover:text-white cursor-pointer"
                  >
                    Institution Home
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/i/${inst.slug}/login`)}
                    className="font-medium text-[#1E3A8A] dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Sign In</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </main>

      <PublicFooter platformIdentity={platformIdentity} onNavigate={onNavigate} />
    </div>
  );
};

export const InstitutionPublicSite: React.FC<{
  slug: string;
  subpage: InstitutionPublicSubpage;
  platformIdentity: PlatformIdentityConfig;
  isAuthenticated?: boolean;
  authenticatedTenantSlug?: string;
  onEnterWorkspace?: () => void;
  onNavigate: (path: string) => void;
}> = ({
  slug,
  subpage,
  platformIdentity,
  isAuthenticated = false,
  authenticatedTenantSlug,
  onEnterWorkspace,
  onNavigate,
}) => {
  const [institution, setInstitution] = useState<InstitutionPublicProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState<ErrorInput | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setNotFoundError(null);

    fetch(`/api/v1/public/institutions/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        const parsed = await safeParseApiResponse<{
          ok?: boolean;
          institution?: InstitutionPublicProfile;
          error?: { code?: string; message?: string };
        }>(res);
        if (!mounted) return;
        if (!parsed.ok || !parsed.data?.ok || !parsed.data.institution) {
          setNotFoundError({
            message:
              parsed.errorMessage ||
              `No active institutional portal found for '${slug}'.`,
            code: parsed.errorCode || 'INSTITUTION_NOT_FOUND',
            httpStatus: parsed.status,
            contentType: parsed.contentType,
            format: parsed.format,
            correlationId: parsed.correlationId,
            localRefId: parsed.localRefId,
            safeSnippet: parsed.safeSnippet,
            endpoint: `/api/v1/public/institutions/${slug}`,
            institutionSlug: slug,
          });
          setInstitution(null);
        } else {
          setInstitution(parsed.data.institution);
        }
      })
      .catch((err) => {
        if (mounted) {
          setNotFoundError({
            message:
              err instanceof Error
                ? err.message
                : 'Unable to load institution details right now.',
            code: 'NETWORK_ERROR',
            endpoint: `/api/v1/public/institutions/${slug}`,
            institutionSlug: slug,
          });
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [slug]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] flex items-center justify-center text-sm text-stone-500">
        Loading institutional portal...
      </div>
    );
  }

  if (!institution || notFoundError) {
    return (
      <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100 flex items-center justify-center p-6">
        <div className="max-w-3xl w-full space-y-4">
          <ErrorExplanationCard
            error={
              notFoundError || {
                message: `No active institutional portal found for '${slug}'.`,
                code: 'INSTITUTION_NOT_FOUND',
                httpStatus: 404,
                institutionSlug: slug,
              }
            }
            role="PUBLIC"
            institutionSlug={slug}
            routePath={`/i/${slug}`}
            onNavigate={onNavigate}
          />
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => onNavigate('/institutions')}
              className="px-5 py-2.5 bg-[#1E3A8A] text-white text-sm font-medium cursor-pointer"
            >
              Browse Active Institutions
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/help')}
              className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-sm font-medium cursor-pointer"
            >
              Open Safe Live Demos (/help)
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-sm font-medium cursor-pointer"
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const accent = institution.accentColorHex || '#1E3A8A';
  const basePath = `/i/${institution.slug}`;
  const isSameAuthenticatedTenant =
    isAuthenticated &&
    Boolean(authenticatedTenantSlug) &&
    authenticatedTenantSlug?.toLowerCase() === institution.slug.toLowerCase();

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100 flex flex-col">
      {/* Authoritative Institution-Branded Three-Zone Top Bar */}
      <PublicTopBar
        brandName={institution.systemDisplayName}
        brandPath={basePath}
        navLinks={getInstitutionPublicNavLinks(institution.slug, subpage)}
        primaryActionLabel={isSameAuthenticatedTenant ? 'Open Workspace' : 'Sign In'}
        onPrimaryAction={() =>
          isSameAuthenticatedTenant && onEnterWorkspace
            ? onEnterWorkspace()
            : onNavigate(`${basePath}/login`)
        }
        onNavigate={onNavigate}
        accentColorHex={accent}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 sm:px-10 py-14 space-y-12">
        {subpage === 'home' && (
          <>
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 pb-12 border-b border-stone-200 dark:border-slate-800 items-start">
              <div className="lg:col-span-8 space-y-5">
                <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
                  Official Residential Portal · {institution.institutionName}
                </p>
                <h1 className="font-serif text-4xl sm:text-5xl font-normal text-stone-950 dark:text-white leading-[1.1] [text-wrap:balance]">
                  {institution.systemDisplayName}
                </h1>
                <p className="text-base text-stone-600 dark:text-stone-300 leading-relaxed max-w-2xl">
                  {institution.loginPageSubtitle ||
                    `Welcome to the official accommodation portal for ${institution.institutionName}. Residents, applicants, and residential staff can review public notices and sign in to manage housing services.`}
                </p>
                <div className="flex flex-wrap items-center gap-4 pt-2">
                  <button
                    type="button"
                    onClick={() => onNavigate(`${basePath}/login`)}
                    style={{ backgroundColor: accent }}
                    className="px-6 py-3 text-white text-sm font-medium inline-flex items-center gap-2 hover:opacity-90 cursor-pointer"
                  >
                    <span>Sign In to Resident or Staff Portal</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`${basePath}/notices`)}
                    className="px-5 py-3 border border-stone-300 dark:border-slate-700 text-sm font-medium text-stone-900 dark:text-stone-100 cursor-pointer"
                  >
                    View Public Notices
                  </button>
                </div>
              </div>

              <div className="lg:col-span-4 border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4">
                <div className="flex items-center gap-3">
                  <span
                    className="h-10 w-10 flex items-center justify-center text-xs font-bold text-white shrink-0"
                    style={{ backgroundColor: accent }}
                  >
                    {institution.institutionLogoText}
                  </span>
                  <div>
                    <div className="text-sm font-semibold text-stone-950 dark:text-white">
                      {institution.institutionName}
                    </div>
                    <div className="text-xs text-stone-500">
                      Status:{' '}
                      {institution.lifecycleState === 'ACTIVE' ||
                      institution.lifecycleState === 'ACTIVE_INSTITUTION'
                        ? 'Active Portal'
                        : institution.lifecycleState}
                    </div>
                  </div>
                </div>
                <dl className="divide-y divide-stone-200 dark:divide-slate-800 text-sm">
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-stone-500">Active {institution.terminology.buildingPlural}</dt>
                    <dd className="font-medium tabular-nums">{institution.activeBuildings.length}</dd>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-stone-500">Open Notices</dt>
                    <dd className="font-medium tabular-nums">{institution.publicNotices.length}</dd>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-stone-500">Administration</dt>
                    <dd className="font-medium text-right">{institution.terminology.hostelOfficeLabel}</dd>
                  </div>
                </dl>
              </div>
            </section>

            <InstitutionPortalGuide
              slug={institution.slug}
              institutionName={institution.institutionName}
              lifecycleState={institution.lifecycleState}
              variant="public"
              onNavigate={onNavigate}
            />

            <section className="grid grid-cols-1 lg:grid-cols-12 gap-10">
              <div className="lg:col-span-7 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-serif text-2xl text-stone-950 dark:text-white">
                    Active {institution.terminology.buildingPlural}
                  </h2>
                </div>
                {institution.activeBuildings.length === 0 ? (
                  <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 text-sm text-stone-600 dark:text-stone-400">
                    No active residential buildings have been published for public listing yet.
                  </div>
                ) : (
                  <div className="divide-y divide-stone-200 dark:divide-slate-800 border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
                    {institution.activeBuildings.map((bldg) => (
                      <div key={bldg.id} className="p-5 flex items-center justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <Building2 className="w-4 h-4 text-stone-400 mt-1 shrink-0" />
                          <div>
                            <div className="font-medium text-stone-950 dark:text-white">{bldg.name}</div>
                            <div className="text-xs text-stone-500 mt-0.5">
                              {bldg.campus} · {bldg.floorCount} {bldg.floorCount === 1 ? 'floor' : 'floors'} · {bldg.genderPolicy}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs font-mono text-stone-500">{bldg.code}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-serif text-2xl text-stone-950 dark:text-white">Latest Public Notices</h2>
                  <button
                    type="button"
                    onClick={() => onNavigate(`${basePath}/notices`)}
                    className="text-xs font-medium text-[#1E3A8A] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    All notices
                  </button>
                </div>
                {institution.publicNotices.length === 0 ? (
                  <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 text-sm text-stone-600 dark:text-stone-400">
                    There are currently no open public allocation notices published by {institution.institutionName}.
                  </div>
                ) : (
                  <div className="divide-y divide-stone-200 dark:divide-slate-800 border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
                    {institution.publicNotices.map((notice) => (
                      <div key={notice.id} className="p-5 space-y-1.5">
                        <div className="text-xs text-stone-500">
                          {notice.category} · {new Date(notice.publishedAt).toLocaleDateString()}
                        </div>
                        <div className="font-medium text-stone-950 dark:text-white">{notice.title}</div>
                        <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
                          {notice.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        {subpage === 'about' && (
          <section className="max-w-3xl space-y-6">
            <p className="text-xs uppercase tracking-[0.16em] text-stone-500">About</p>
            <h1 className="font-serif text-4xl font-normal text-stone-950 dark:text-white">
              Residential Governance at {institution.institutionName}
            </h1>
            <p className="text-base text-stone-600 dark:text-stone-300 leading-relaxed">
              {institution.institutionName} operates {institution.systemDisplayName} to coordinate student housing applications, transparent room allocation, and building supervision across its {institution.terminology.buildingPlural.toLowerCase()}.
            </p>
            <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4">
              <h2 className="text-sm font-semibold text-stone-950 dark:text-white">
                Official Institutional Roles &amp; Terminology
              </h2>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-xs text-stone-500">Executive Residence Office</dt>
                  <dd className="font-medium mt-0.5">{institution.roleLabels.CHIEF_WARDEN || 'Chief Warden'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-stone-500">Central Administration</dt>
                  <dd className="font-medium mt-0.5">{institution.roleLabels.HOSTEL_OFFICE || institution.terminology.hostelOfficeLabel}</dd>
                </div>
                <div>
                  <dt className="text-xs text-stone-500">Building Supervision</dt>
                  <dd className="font-medium mt-0.5">{institution.roleLabels.WARDEN || institution.terminology.wardensLabel}</dd>
                </div>
                <div>
                  <dt className="text-xs text-stone-500">Resident Unit</dt>
                  <dd className="font-medium mt-0.5">
                    {institution.terminology.buildingSingular} / {institution.terminology.roomSingular} / {institution.terminology.seatSingular}
                  </dd>
                </div>
              </dl>
            </div>
          </section>
        )}

        {subpage === 'notices' && (
          <section className="max-w-3xl space-y-6">
            <div className="flex items-center gap-2 text-xs uppercase tracking-[0.16em] text-stone-500">
              <Megaphone className="w-3.5 h-3.5" />
              <span>Official Notices</span>
            </div>
            <h1 className="font-serif text-4xl font-normal text-stone-950 dark:text-white">
              Public Notices — {institution.institutionName}
            </h1>
            {institution.publicNotices.length === 0 ? (
              <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-8 space-y-2">
                <h2 className="font-serif text-xl text-stone-950 dark:text-white">No active notices right now</h2>
                <p className="text-sm text-stone-600 dark:text-stone-300">
                  Verified allocation announcements and housing schedules published by {institution.terminology.hostelOfficeLabel} will appear here automatically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-stone-200 dark:divide-slate-800 border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
                {institution.publicNotices.map((notice) => (
                  <article key={notice.id} className="p-6 space-y-2">
                    <div className="text-xs text-stone-500">
                      {notice.category} · Published {new Date(notice.publishedAt).toLocaleDateString()}
                    </div>
                    <h2 className="font-serif text-2xl text-stone-950 dark:text-white">{notice.title}</h2>
                    <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">{notice.summary}</p>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {subpage === 'contact' && (
          <section className="max-w-3xl space-y-6">
            <div className="flex items-center gap-2 text-xs uppercase tracking-[0.16em] text-stone-500">
              <Mail className="w-3.5 h-3.5" />
              <span>Contact &amp; Resident Support</span>
            </div>
            <h1 className="font-serif text-4xl font-normal text-stone-950 dark:text-white">
              {institution.terminology.hostelOfficeLabel} Support
            </h1>
            <p className="text-base text-stone-600 dark:text-stone-300 leading-relaxed">
              {institution.supportGuidance}
            </p>
            <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-4 text-sm">
              <div>
                <div className="font-semibold text-stone-950 dark:text-white">For Students &amp; Parents</div>
                <p className="text-stone-600 dark:text-stone-300 mt-1 leading-relaxed">
                  Sign in with your institutional credentials to view application eligibility, upload verification documents, or submit accommodation support requests directly to your {institution.terminology.hostelOfficeLabel}.
                </p>
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate(`${basePath}/login`)}
                  style={{ backgroundColor: accent }}
                  className="px-5 py-2.5 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
                >
                  <span>Go to {institution.institutionName} Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-stone-200 dark:border-slate-800 py-8">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-stone-500">
          <span>
            {institution.institutionName} · Powered by {platformIdentity.productName}
          </span>
          <div className="flex items-center gap-5">
            <button type="button" onClick={() => onNavigate('/institutions')} className="hover:text-stone-900 dark:hover:text-white cursor-pointer">
              All Institutions
            </button>
            <button type="button" onClick={() => onNavigate('/')} className="hover:text-stone-900 dark:hover:text-white cursor-pointer">
              {platformIdentity.productName} Home
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
