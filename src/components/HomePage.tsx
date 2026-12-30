/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * DORMEX Public Platform Homepage (/)
 *
 * Audience: Students, parents, institutional staff, leadership, and prospective campuses.
 * Design: Editorial institutional monograph (archival alabaster, Fraunces display serif,
 * Plus Jakarta Sans prose, 3-zone top bar, bespoke architectural photography).
 * Strict Separation: Zero developer diagnostics, zero database/GitHub/webhook/env details,
 * zero developer portal links, zero fabricated testimonials or invented statistics.
 */

import React, { useEffect, useState } from 'react';
import { CanonicalRoleKey, PlatformIdentityConfig } from '../domain/types';
import { ArrowRight, Search } from 'lucide-react';
import { getPublicPlatformNavLinks } from '../navigation/routeRegistry';
import { PublicFooter } from './PublicChrome';
import { PublicTopBar } from './ui/DormexUI';

interface PublicInstitutionSummary {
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

interface HomePageProps {
  platformIdentity: PlatformIdentityConfig;
  isAuthenticated: boolean;
  authenticatedRole?: CanonicalRoleKey;
  authenticatedUserName?: string;
  authenticatedTenantSlug?: string;
  isDeveloperSession?: boolean;
  onNavigate: (path: string) => void;
  onEnterWorkspace: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
}

const HERO_IMAGE_PATH = '/src/assets/images/hero_campus_residence_1796554440138.jpg';
const STUDY_COMMON_IMAGE_PATH = '/src/assets/images/editorial_study_common_1796554440493.jpg';

const AUDIENCE_JOURNEYS = [
  {
    index: '01',
    audience: 'Students & Families',
    title: 'Clear housing applications from offer to move-in',
    description:
      'Submit residence documents online, follow verification progress step by step, participate in fair allocation rounds, and raise maintenance or transfer requests from one place.',
  },
  {
    index: '02',
    audience: 'Hostel Office',
    title: 'Orderly verification, fees, keys, and clearance',
    description:
      'Review applicant eligibility, record residential fee status, coordinate key handovers, and issue official departure clearances without losing records across paper registers.',
  },
  {
    index: '03',
    audience: 'Wardens & Deputies',
    title: 'Focused building oversight with clear accountability',
    description:
      'Supervise residential wings, respond to resident issues, conduct room inspections, and maintain a clear chain of responsibility between Wardens and Deputy Wardens.',
  },
  {
    index: '04',
    audience: 'Chief Wardens & Leadership',
    title: 'Institution-wide policy, floor plans, and governance',
    description:
      'Configure allocation rounds, review proposed building layout updates before they affect residents, and manage official campus roles under institutional terminology.',
  },
];

const PRIVACY_PRINCIPLES = [
  {
    title: 'Independent institutional spaces',
    detail:
      'Every university, college, or residential school operates inside its own dedicated portal. Student records, notices, and staff operations never cross institutional boundaries.',
  },
  {
    title: 'Role-appropriate access',
    detail:
      'Students only see their own housing profile and applications. Staff and wardens only view the buildings and responsibilities formally assigned to them.',
  },
  {
    title: 'Protected resident placements',
    detail:
      'Proposed changes to building layouts or room capacities are reviewed before publication so occupied student rooms are never unintentionally disrupted.',
  },
  {
    title: 'Clear, accountable history',
    detail:
      'Important decisions—including allocation confirmations, room transfers, and supervisory approvals—are recorded accurately for institutional transparency.',
  },
];

export const HomePage: React.FC<HomePageProps> = ({
  platformIdentity,
  isAuthenticated,
  authenticatedUserName,
  isDeveloperSession,
  onNavigate,
  onEnterWorkspace,
  canInstallPwa,
  onInstallPwa,
}) => {
  const [institutions, setInstitutions] = useState<PublicInstitutionSummary[]>([]);
  const [loadingInstitutions, setLoadingInstitutions] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [studyImgFailed, setStudyImgFailed] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetch('/api/v1/public/institutions')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (mounted && data?.ok && Array.isArray(data.institutions)) {
          setInstitutions(data.institutions);
        }
      })
      .catch(() => {
        // Keep empty list when offline
      })
      .finally(() => {
        if (mounted) setLoadingInstitutions(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const filteredInstitutions = institutions.filter((inst) => {
    const q = searchQuery.trim().toLowerCase();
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
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-[#1C1917] dark:text-stone-100 selection:bg-[#1E3A8A] selection:text-white">
      {/* Authoritative Three-Zone Public Top Bar */}
      <PublicTopBar
        brandName={platformIdentity.productName}
        brandPath="/"
        navLinks={getPublicPlatformNavLinks('/')}
        primaryActionLabel={primaryActionLabel}
        onPrimaryAction={() => (isAuthenticated ? onEnterWorkspace() : onNavigate('/login'))}
        onNavigate={onNavigate}
      />

      {/* Section 1: Editorial Hero */}
      <main>
      <section className="border-b border-stone-200 dark:border-slate-800">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-14 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-stretch">
            <div className="lg:col-span-5 flex flex-col justify-between space-y-10">
              <div className="space-y-6">
                <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
                  Institutional Residential Life Platform
                </p>

                <h1 className="font-serif text-4xl sm:text-5xl lg:text-[3.35rem] font-normal leading-[1.08] tracking-tight text-stone-950 dark:text-white [text-wrap:balance]">
                  Calm, accountable accommodation management for modern campuses.
                </h1>

                <p className="text-base leading-relaxed text-stone-600 dark:text-stone-300 max-w-prose">
                  {platformIdentity.productName} helps universities, colleges, and residential schools manage student housing with clarity—bringing together admissions, room allocation, building floor plans, and institutional governance in one dedicated portal for each campus.
                </p>

                <div className="flex flex-wrap items-center gap-4 pt-2">
                  {isAuthenticated ? (
                    <button
                      type="button"
                      onClick={onEnterWorkspace}
                      className="max-w-full px-5 sm:px-6 py-3 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium inline-flex items-center gap-2 transition-colors min-w-0 cursor-pointer"
                    >
                      <span className="truncate">Continue as {authenticatedUserName}</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onNavigate('/institutions')}
                        className="px-6 py-3 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <span>Find Your Institution</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('/request-access')}
                        className="px-5 py-3 border border-stone-300 dark:border-slate-700 hover:border-stone-900 dark:hover:border-stone-300 text-stone-900 dark:text-stone-100 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Onboard Your Campus
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="pt-8 border-t border-stone-200 dark:border-slate-800 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-stone-500 dark:text-stone-400">
                <span>
                  {loadingInstitutions
                    ? 'Checking active campus portals'
                    : `${institutions.length} active institutional ${institutions.length === 1 ? 'portal' : 'portals'}`}
                </span>
                <span aria-hidden="true">·</span>
                <span>Dedicated campus portals</span>
                {canInstallPwa && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={onInstallPwa}
                      className="text-stone-900 dark:text-stone-200 underline underline-offset-4 hover:text-[#1E3A8A] cursor-pointer"
                    >
                      Install web app
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 flex flex-col">
              <div className="relative flex-1 min-h-[300px] lg:min-h-[460px] bg-stone-200 dark:bg-slate-900 overflow-hidden border border-stone-200 dark:border-slate-800">
                {!heroImgFailed ? (
                  <img
                    src={HERO_IMAGE_PATH}
                    alt="Modern collegiate residential courtyard bathed in morning light"
                    referrerPolicy="no-referrer"
                    fetchPriority="high"
                    decoding="async"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center p-10 bg-stone-100 dark:bg-slate-900 text-center">
                    <p className="font-serif text-2xl text-stone-500">
                      Collegiate Residential Architecture
                    </p>
                  </div>
                )}
              </div>
              <p className="text-xs font-serif italic text-stone-500 dark:text-stone-400 mt-3">
                Designed for universities, colleges, and residential schools where fair placement and campus care matter equally.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Institution Discovery & Quick Portal Entry */}
      <section className="border-b border-stone-200 dark:border-slate-800 bg-[#F5F1E9]/65 dark:bg-slate-950/60">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-16 lg:py-20">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 mb-10">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
                Institution Directory
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-normal text-stone-950 dark:text-white [text-wrap:balance]">
                Enter your campus residence portal.
              </h2>
              <p className="text-sm sm:text-base text-stone-600 dark:text-stone-300 leading-relaxed">
                Students, parents, and staff access public notices, residence information, and sign-in directly through their institution’s dedicated space.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto">
              <div className="relative flex-1 sm:w-72">
                <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search institution name or code"
                  aria-label="Search institutions"
                  className="w-full pl-10 pr-4 py-2.5 text-sm bg-white dark:bg-slate-900 border border-stone-300 dark:border-slate-700 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/institutions')}
                className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-stone-900 dark:hover:border-stone-300 text-sm font-medium text-stone-900 dark:text-stone-100 whitespace-nowrap cursor-pointer"
              >
                View All Institutions
              </button>
            </div>
          </div>

          {loadingInstitutions ? (
            <div className="py-10 text-sm text-stone-500">Loading verified campus portals...</div>
          ) : filteredInstitutions.length === 0 ? (
            <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-8 sm:p-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
              <div className="space-y-2 max-w-xl">
                <h3 className="font-serif text-2xl text-stone-950 dark:text-white">
                  {institutions.length === 0
                    ? 'No institutional portals are published yet.'
                    : 'No institutions matched your search.'}
                </h3>
                <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                  {institutions.length === 0
                    ? `Institutions join ${platformIdentity.productName} through verified onboarding. Once your university or college is activated, its public portal and sign-in page will appear here.`
                    : 'Try searching by the full institution name, or check your onboarding request status.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate('/request-access')}
                  className="px-5 py-2.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium whitespace-nowrap cursor-pointer"
                >
                  Request Institutional Access
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/request-status')}
                  className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-sm font-medium text-stone-800 dark:text-stone-200 whitespace-nowrap cursor-pointer"
                >
                  Check Request Status
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredInstitutions.slice(0, 6).map((inst) => (
                <article
                  key={inst.tenantId}
                  className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 flex flex-col justify-between gap-6"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <span
                        className="inline-flex items-center justify-center h-9 w-9 text-xs font-semibold text-white shrink-0"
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
                    <div>
                      <h3 className="font-serif text-xl text-stone-950 dark:text-white leading-snug">
                        {inst.institutionName}
                      </h3>
                      <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
                        {inst.systemDisplayName}
                      </p>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-stone-200 dark:border-slate-800 flex items-center justify-between gap-4 text-sm">
                    <button
                      type="button"
                      onClick={() => onNavigate(inst.portalPath)}
                      className="text-stone-700 dark:text-stone-200 hover:text-stone-950 dark:hover:text-white font-medium cursor-pointer"
                    >
                      Visit Portal
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate(inst.loginPath)}
                      className="text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>Sign In</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 3: What DORMEX Helps Institutions Manage (4 Audience Perspectives) */}
      <section className="border-b border-stone-200 dark:border-slate-800">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-16 lg:py-24">
          <div className="max-w-2xl space-y-3 mb-14">
            <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
              Campus Operations
            </p>
            <h2 className="font-serif text-3xl sm:text-4xl font-normal text-stone-950 dark:text-white [text-wrap:balance]">
              Purpose-built workspaces for every role in residential life.
            </h2>
            <p className="text-sm sm:text-base text-stone-600 dark:text-stone-300 leading-relaxed">
              Instead of forcing students, hostel staff, and university administrators into a single crowded dashboard, {platformIdentity.productName} provides focused workspaces tailored to each person’s real responsibilities.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-px bg-stone-200 dark:bg-slate-800 border border-stone-200 dark:border-slate-800">
            {AUDIENCE_JOURNEYS.map((item) => (
              <div
                key={item.index}
                className="bg-[#FBF9F5] dark:bg-[#0B1120] p-7 flex flex-col justify-between gap-6"
              >
                <div className="space-y-4">
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    {item.index} · {item.audience}
                  </div>
                  <h3 className="font-serif text-xl text-stone-950 dark:text-white leading-snug">
                    {item.title}
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 4: Accommodation, Floor Plans & Governance Storytelling */}
      <section className="border-b border-stone-200 dark:border-slate-800">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-16 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center">
            <div className="lg:col-span-6">
              <div className="aspect-[4/3] bg-stone-200 dark:bg-slate-900 border border-stone-200 dark:border-slate-800 overflow-hidden">
                {!studyImgFailed ? (
                  <img
                    src={STUDY_COMMON_IMAGE_PATH}
                    alt="Sunlit residential hall common gallery and reading room"
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    onError={() => setStudyImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center p-8 text-stone-500 font-serif text-xl">
                    Residential Hall Commons
                  </div>
                )}
              </div>
              <p className="text-xs font-serif italic text-stone-500 dark:text-stone-400 mt-3">
                Structured floor plans and transparent queues keep residential life predictable across every academic session.
              </p>
            </div>

            <div className="lg:col-span-6 space-y-8">
              <div className="space-y-3">
                <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
                  Accommodation &amp; Governance
                </p>
                <h2 className="font-serif text-3xl sm:text-4xl font-normal text-stone-950 dark:text-white [text-wrap:balance]">
                  Every room, building policy, and supervisory duty stays in alignment.
                </h2>
              </div>

              <div className="divide-y divide-stone-200 dark:divide-slate-800 border-t border-b border-stone-200 dark:border-slate-800">
                <div className="py-5 space-y-1.5">
                  <h3 className="text-base font-semibold text-stone-950 dark:text-white">
                    Fair, rule-guided room allocation
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    Institutions run transparent admission cycles with dedicated priority windows and orderly waiting rooms, ensuring every qualified resident receives fair consideration.
                  </p>
                </div>
                <div className="py-5 space-y-1.5">
                  <h3 className="text-base font-semibold text-stone-950 dark:text-white">
                    Living building and floor-plan records
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    Hostel offices can propose room and wing updates visually while leadership reviews the impact on current residents before any change goes live.
                  </p>
                </div>
                <div className="py-5 space-y-1.5">
                  <h3 className="text-base font-semibold text-stone-950 dark:text-white">
                    Your institution’s own names and structure
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    Whether your campus uses Hostels, Houses, or Halls—and Wardens, Deans, or Housefellows—each portal reflects your official institutional language and reporting hierarchy.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 5: Security & Privacy Principles in Plain Language */}
      <section className="border-b border-stone-200 dark:border-slate-800 bg-[#F5F1E9]/50 dark:bg-slate-950/50">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-16 lg:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start">
            <div className="lg:col-span-4 space-y-4">
              <p className="text-xs uppercase tracking-[0.16em] text-stone-500 dark:text-stone-400">
                Trust &amp; Privacy
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-normal text-stone-950 dark:text-white [text-wrap:balance]">
                Designed around student privacy and institutional accountability.
              </h2>
              <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                Residential records belong to the institution and its community. Access is always verified on the server against official institutional roles.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/security')}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A8A] dark:text-blue-400 hover:underline pt-2 cursor-pointer"
              >
                <span>Read our privacy &amp; security principles</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-8">
              {PRIVACY_PRINCIPLES.map((principle) => (
                <div
                  key={principle.title}
                  className="pt-5 border-t border-stone-300 dark:border-slate-700 space-y-2"
                >
                  <h3 className="text-base font-semibold text-stone-950 dark:text-white">
                    {principle.title}
                  </h3>
                  <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
                    {principle.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Section 6: Clean Onboarding & Sign-In Call to Action */}
      <section className="border-b border-stone-200 dark:border-slate-800">
        <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-16 lg:py-20 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
          <div className="max-w-2xl space-y-3">
            <h2 className="font-serif text-3xl sm:text-4xl font-normal text-stone-950 dark:text-white [text-wrap:balance]">
              Bringing residential operations onto {platformIdentity.productName}?
            </h2>
            <p className="text-sm sm:text-base text-stone-600 dark:text-stone-300 leading-relaxed">
              Submit an institutional onboarding request for verified setup, or sign in directly if your campus portal is already active.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('/request-access')}
              className="px-6 py-3 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-sm font-medium whitespace-nowrap cursor-pointer"
            >
              Request Institutional Access
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="px-5 py-3 border border-stone-300 dark:border-slate-700 hover:border-stone-900 dark:hover:border-stone-300 text-sm font-medium text-stone-900 dark:text-stone-100 whitespace-nowrap cursor-pointer"
            >
              Sign In to Portal
            </button>
          </div>
        </div>
      </section>

      </main>

      {/* Quiet Editorial Footer (Zero Technical Status Bars or Developer Links) */}
      <PublicFooter platformIdentity={platformIdentity} onNavigate={onNavigate} />
    </div>
  );
};
