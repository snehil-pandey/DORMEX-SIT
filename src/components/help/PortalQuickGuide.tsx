/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Clear, plain-language orientation guides embedded directly in:
 * - Developer Control Plane (`/dev/*`)
 * - Institution Public Portal (`/i/:slug`) & Sign-In (`/i/:slug/login`)
 *
 * Keeps onboarding obvious without cluttering workspace screens or adding fake data.
 */

import React, { useState } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, Compass, HelpCircle, Lock, ShieldCheck } from 'lucide-react';

interface DevControlPlaneGuideProps {
  onNavigate: (path: string) => void;
  activeSection: string;
}

export const DevControlPlaneGuide: React.FC<DevControlPlaneGuideProps> = ({
  onNavigate,
  activeSection,
}) => {
  const [expanded, setExpanded] = useState<boolean>(
    activeSection === 'overview' || activeSection === 'institutions' || activeSection === 'approvals'
  );

  return (
    <section
      aria-label="How the Developer Control Plane works"
      className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-950"
    >
      <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Compass className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-stone-950 dark:text-white">
              How /dev Works — From Approved Slug to Live Campus Portal
            </h2>
            {!expanded && (
              <p className="text-xs text-stone-500 dark:text-slate-400">
                1. Approve slug · 2. Run 10-Step Provisioning · 3. Share Chief Warden login · 4. Sign in at /i/&lt;slug&gt;/login
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/help')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Open Help</span>
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-stone-300 dark:border-slate-700 text-xs font-medium text-stone-700 dark:text-slate-200 cursor-pointer"
          >
            <span>{expanded ? 'Hide guide' : 'Show guide'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="px-5 pb-5 pt-2 border-t border-stone-200 dark:border-slate-800 space-y-4 text-xs text-stone-600 dark:text-slate-300">
          <p className="leading-relaxed">
            <strong>/dev is only for platform setup and governance</strong> — day-to-day hostels, rooms, students, and
            allocations live inside each campus&apos;s own portal (<code>/i/&lt;slug&gt;/login</code>). Approving a slug
            does <strong>not</strong> make the portal live yet; complete Step 2 below to activate it.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3 border border-stone-200 dark:border-slate-800 space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-wider text-stone-500">Step 1 · Approve</div>
              <div className="font-semibold text-stone-950 dark:text-white">Approve the campus request</div>
              <p className="leading-relaxed">
                Review incoming requests and approve the slug. Status becomes <code>APPROVED</code>.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/dev/approvals')}
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>Approval Center</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="p-3 border border-stone-200 dark:border-slate-800 space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-wider text-stone-500">Step 2 · Provision</div>
              <div className="font-semibold text-stone-950 dark:text-white">Run 10-Step Provisioning</div>
              <p className="leading-relaxed">
                Select the institution, enter the Chief Warden&apos;s name/email/password, and click <strong>Run 10-Step Provisioning</strong> to set status to <code>ACTIVE</code>.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/dev/institutions')}
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>Institutions &amp; Lifecycle</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="p-3 border border-stone-200 dark:border-slate-800 space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-wider text-stone-500">Step 3 · Credentials</div>
              <div className="font-semibold text-stone-950 dark:text-white">Save or invite campus admin</div>
              <p className="leading-relaxed">
                Save the temporary password shown after provisioning, or add another admin anytime under <strong>Invite Institutional Administrator</strong>.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/dev/office-personnel')}
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>Office Personnel</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="p-3 border border-stone-200 dark:border-slate-800 space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-wider text-stone-500">Step 4 · Hand Over</div>
              <div className="font-semibold text-stone-950 dark:text-white">Sign in on the campus portal</div>
              <p className="leading-relaxed">
                Open <code>/i/&lt;slug&gt;/login</code> with the Chief Warden email &amp; password (not your <code>/dev</code> account) to add buildings, cycles, staff, and students.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/institutions')}
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>Active Portals</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-start gap-2 pt-1 text-[11px] text-stone-600 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              <strong>Platform Owner Protection:</strong> The primary <code>PLATFORM_OWNER</code> account cannot be
              suspended, revoked, demoted, deleted, or given delegations by any other role or raw database edit. Only
              the active Platform Owner can initiate an audited ownership transfer.
            </span>
          </div>
        </div>
      )}
    </section>
  );
};

interface InstitutionPortalGuideProps {
  slug: string;
  institutionName: string;
  lifecycleState?: string;
  variant: 'public' | 'login';
  onNavigate: (path: string) => void;
}

export const InstitutionPortalGuide: React.FC<InstitutionPortalGuideProps> = ({
  slug,
  institutionName,
  lifecycleState,
  variant,
  onNavigate,
}) => {
  const isActive =
    !lifecycleState ||
    lifecycleState === 'ACTIVE' ||
    lifecycleState === 'ACTIVE_INSTITUTION' ||
    lifecycleState === 'HANDOVER_PENDING';

  return (
    <aside
      aria-label="How this institution portal works"
      className="border border-stone-200 dark:border-slate-800 bg-stone-50/70 dark:bg-slate-900/50 p-4 space-y-2 text-xs text-stone-600 dark:text-slate-300"
    >
      <div className="flex items-center gap-2 font-semibold text-stone-900 dark:text-white">
        <Lock className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
        <span>
          {variant === 'login'
            ? `Who signs in at /i/${slug}/login`
            : `How the ${institutionName} Portal works`}
        </span>
      </div>

      {!isActive && (
        <p className="text-amber-800 dark:text-amber-300 leading-relaxed">
          This portal is currently <strong>{lifecycleState}</strong>. Complete <strong>Run 10-Step Provisioning</strong>{' '}
          inside <code>/dev/institutions</code> before institutional staff or students can sign in.
        </p>
      )}

      <ul className="space-y-1 leading-relaxed list-disc pl-4">
        <li>
          <strong>Students, Hostel Office, Wardens, and Chief Warden</strong> sign in here using credentials issued
          during <strong>10-Step Provisioning</strong> or by the Hostel Office.
        </li>
        <li>
          <strong>Platform Developer (/dev)</strong> accounts are strictly separated and cannot sign in on campus portals.
        </li>
        <li>
          Sign-in is verified securely through the server API — you do <strong>not</strong> need to relax Firestore
          security rules to enable login.
        </li>
      </ul>

      <div className="pt-1 flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => onNavigate('/help')}
          className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5" />
          <span>Guides, Errors &amp; Troubleshooting</span>
        </button>
        {variant === 'public' && (
          <button
            type="button"
            onClick={() => onNavigate(`/i/${slug}/login`)}
            className="inline-flex items-center gap-1 font-medium text-stone-800 dark:text-slate-200 hover:underline cursor-pointer"
          >
            <span>Go to Sign In</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        )}
      </div>
    </aside>
  );
};

interface DevSectionMeta {
  title: string;
  whatItIs: string;
  whyYouNeedIt: string;
  prerequisites: string;
  afterAction: string;
  commonErrors: string;
  technicalNote: string;
}

const DEV_SECTION_GUIDES: Record<string, DevSectionMeta> = {
  overview: {
    title: 'Platform Overview & Trust Boundaries',
    whatItIs: 'Summary of institutions, pending onboarding requests, and platform health across DORMEX.',
    whyYouNeedIt: 'Platform Owner controls global governance; Platform Developers maintain approved infrastructure; Institution Admins manage their own campus; Staff handle daily hostels; Students use self-service.',
    prerequisites: 'Signed in with a verified Platform Staff account (tenantId: __PLATFORM__).',
    afterAction: 'Counts refresh directly from Firestore and never mix AI Studio test data with Vercel production.',
    commonErrors: 'HTTP 401/403 means your Firebase token expired or belongs to an institutional account rather than /dev.',
    technicalNote: 'Reads GET /api/v1/developer/overview & /api/v1/developer/control-plane/operations with HttpOnly cookie or Bearer token.',
  },
  institutions: {
    title: 'Institutions & 10-Step Provisioning',
    whatItIs: 'Manages every institution tenant, its unique URL slug (/i/<slug>), lifecycle status, and activation.',
    whyYouNeedIt: 'Approving a request reserves the slug as APPROVED, but campus login only opens once 10-Step Provisioning sets it to ACTIVE.',
    prerequisites: 'Approved request or draft institution record, plus Chief Warden name, email, and initial password.',
    afterAction: 'Provisioning creates baseline roles, org hierarchy, and initial admin invite. Suspending blocks login immediately without deleting data.',
    commonErrors: 'INSTITUTION_INACTIVE means provisioning was not completed. INSTITUTION_SUSPENDED means access was intentionally paused.',
    technicalNote: 'Tenant IDs (tenant_*) remain immutable even if display names or branding change. Slugs match ^[a-z0-9][a-z0-9-]{1,40}$.',
  },
  hierarchy: {
    title: 'Organization Hierarchy & Campuses',
    whatItIs: 'Visualizes and manages campuses, blocks, hostels, and reporting structure per institution.',
    whyYouNeedIt: 'Separates physical containment (buildings → floors → rooms → cots) from organizational authority and reporting lines.',
    prerequisites: 'Select an existing provisioned institution.',
    afterAction: 'Hierarchy updates validate against cycles (422) and cross-tenant parents (403) before saving.',
    commonErrors: 'Circular parent error means a unit cannot report to one of its own descendants.',
    technicalNote: 'Maintains separate edge sets for containment, org membership, reporting, authority, and occupancy.',
  },
  approvals: {
    title: 'Approval Center & Access Requests',
    whatItIs: 'Centralized queue for reviewing public institution onboarding requests and platform governance approvals.',
    whyYouNeedIt: 'Prevents duplicate slugs, unreviewed activation, and self-approval without an audit trail.',
    prerequisites: 'Platform Approver, Admin, or Owner permission.',
    afterAction: 'Approving a request creates/updates a tenant record as APPROVED. Next step: open Institutions to run 10-Step Provisioning.',
    commonErrors: '403 Separation of Duties blocks approving your own submitted request. 409 Version Conflict means another reviewer acted first.',
    technicalNote: 'Uses optimistic CAS version checks and records every decision in the hash-chained audit ledger.',
  },
  studio: {
    title: 'Role, Permission & Config Studio',
    whatItIs: 'Configures the 3 separate namespaces (PLATFORM_ROLE, INSTITUTIONAL_ROLE, USER_CATEGORY), feature flags, academic setup, and custom fields.',
    whyYouNeedIt: 'Lets institutions customize roles like Accountant or Hostel Coordinator without ever gaining platform permissions.',
    prerequisites: 'Institution selected for tenant-scoped roles, flags, or fields.',
    afterAction: 'All permission keys are validated against the central registry; unknown or billing keys are rejected immediately.',
    commonErrors: 'NAMESPACE_PERMISSION_FORBIDDEN means an institutional role tried to include a platform-only permission.',
    technicalNote: 'USER_CATEGORY (e.g., Student) can never hold administrative permissions or access /app admin or /dev routes.',
  },
  operators: {
    title: 'Platform Operators & Owner Protection',
    whatItIs: 'Manages invited Platform Staff accounts, temporary expiring delegations, and audited ownership transfer.',
    whyYouNeedIt: 'Keeps developer privileges bounded and protects the single authoritative PLATFORM_OWNER permanently.',
    prerequisites: 'Platform Owner is required to modify owner-adjacent settings or initiate ownership transfer.',
    afterAction: 'Suspending or revoking sessions bumps sessionVersion and invalidates operator access immediately.',
    commonErrors: '403 PLATFORM_OWNER_PROTECTED blocks any other role from suspending, revoking, delegating to, or demoting the Platform Owner.',
    technicalNote: 'platform/owner lock record and Firebase custom claims cannot be altered through /api/admin/claims or raw DB edits.',
  },
  'office-personnel': {
    title: 'Office Personnel & Campus Admin Invites',
    whatItIs: 'Issues and manages Hostel Office, Warden, Deputy Warden, and Chief Warden accounts per institution.',
    whyYouNeedIt: 'Gives campus administrators their own isolated login credentials for /i/<slug>/login.',
    prerequisites: 'Target institution must be provisioned.',
    afterAction: 'Creates a server-side scrypt-hashed credential in the tenant scope; never shares credentials with /dev.',
    commonErrors: 'Cross-boundary identity conflict means that email is already registered on /dev or another boundary.',
    technicalNote: 'Institutional accounts authenticate strictly via POST /api/v1/auth/login using HttpOnly cookies.',
  },
  'users-directory': {
    title: 'Three-Tier Users Directory',
    whatItIs: 'Inspects account categories (PLATFORM_STAFF, OFFICE_PERSONNEL, ORDINARY_USER) across the platform.',
    whyYouNeedIt: 'Verifies tenant isolation and confirms students are never granted staff or developer roles.',
    prerequisites: 'Platform Staff read access.',
    afterAction: 'Read-only directory view; sensitive password hashes and session tokens are always redacted.',
    commonErrors: 'Empty results mean no accounts exist yet in the selected environment database.',
    technicalNote: 'Enforces strict accountCategory separation across auth, middleware, and Firestore rules.',
  },
  database: {
    title: 'Safeguarded Database Administration',
    whatItIs: 'Bounded Firestore collection inspector, integrity checker, and metadata checkpoint tool.',
    whyYouNeedIt: 'Helps diagnose missing slugs, check document schemas, and create pre-change checkpoints safely.',
    prerequisites: 'Granular platform.database.* permissions and mandatory audit reason for any mutation.',
    afterAction: 'Password/secret fields are redacted. Occupied rooms, audit ledgers, and platform/owner cannot be modified or deleted.',
    commonErrors: '403 PLATFORM_OWNER_LOCKED blocks creating, promoting, or editing PLATFORM_OWNER records here.',
    technicalNote: 'Bounded queries respect Firestore Spark read/write budgets (max 50–100 docs per read).',
  },
  support: {
    title: 'Scoped Support Grants',
    whatItIs: 'Time-limited, institution-approved support access requests for troubleshooting.',
    whyYouNeedIt: 'Prevents silent platform staff snooping into campus records; every inspection is logged in both ledgers.',
    prerequisites: 'Active institution and approval workflow.',
    afterAction: 'Revoking a grant immediately blocks further inspection requests (HTTP 403).',
    commonErrors: '403 means no active grant exists or the grant has expired/been revoked.',
    technicalNote: 'Dual-ledger audit logging writes to both tenant and platform auditEvents.',
  },
  requests: {
    title: 'Institution Change Request Desk',
    whatItIs: 'Tracks feature, configuration, and support requests submitted by institutions.',
    whyYouNeedIt: 'Gives campuses transparent triage status without relying on chat messages.',
    prerequisites: 'Platform Staff read/update access.',
    afterAction: 'Status updates and public replies remain linked to the request record and audit trail.',
    commonErrors: 'GitHub sync shows SKIPPED_NOT_CONFIGURED on serverless deployments where the optional GitHub App is disabled.',
    technicalNote: 'Backed by platformRequests collection in Firestore with bounded queries.',
  },
  repository: {
    title: 'Repository & Change Integration',
    whatItIs: 'Displays optional GitHub repository linkage and change governance status.',
    whyYouNeedIt: 'Explains how code deployments relate to runtime platform configuration.',
    prerequisites: 'Optional GitHub App configuration if automated issue syncing is desired.',
    afterAction: 'Routine branding, role, and institution changes do NOT require repository edits or redeploys.',
    commonErrors: 'Unconfigured status is normal when running standalone on Vercel.',
    technicalNote: 'See /dev/configuration for self-service settings that take effect immediately.',
  },
  deployments: {
    title: 'Deployments & Environment Separation',
    whatItIs: 'Shows active runtime environment details (Vercel serverless vs AI Studio dev).',
    whyYouNeedIt: 'Verifies you are connected to dormex-sit (default) in production or the isolated named DB in AI Studio.',
    prerequisites: 'Platform Staff access.',
    afterAction: 'Read-only status view — never exposes secrets or private keys.',
    commonErrors: 'If a campus slug is missing, confirm you are not looking at the isolated dev/test database.',
    technicalNote: 'Enforced in src/server/vercelAuthAndHttp.ts and src/domain/envConfig.ts.',
  },
  diagnostics: {
    title: 'Runtime Diagnostics & Error Triage',
    whatItIs: 'Helps investigate HTTP 500s, non-JSON responses, invalid ID tokens, Firebase permissions, and active DB selection.',
    whyYouNeedIt: 'Pinpoints whether an issue is a missing rewrite, unconfigured env var, expired token, or inactive slug.',
    prerequisites: 'Platform Staff access; copy any correlation ID shown on failed requests.',
    afterAction: 'Read-only checks confirm live health without altering database records.',
    commonErrors: '"Unexpected token T..." means a route returned plain-text 404/HTML instead of JSON. Check vercel.json rewrites.',
    technicalNote: 'Server secrets, private keys, and session tokens are always redacted in diagnostics.',
  },
  modules: {
    title: 'Platform Modules & Storage Capabilities',
    whatItIs: 'Lists enabled DORMEX modules across institutions and active database capabilities.',
    whyYouNeedIt: 'Shows what features are backed by real transactional Firestore storage.',
    prerequisites: 'Platform Staff access.',
    afterAction: 'Read-only overview; adjust per-institution overrides in Config Studio.',
    commonErrors: 'Zero enabled count indicates no active institutions have toggled that module on yet.',
    technicalNote: 'Backed strictly by Firebase Firestore with ACID transaction enforcement.',
  },
  audit: {
    title: 'Immutable Hash-Chained Audit Ledger',
    whatItIs: 'Append-only chronological record of platform approvals, claims, configuration changes, and security events.',
    whyYouNeedIt: 'Provides verifiable accountability if someone asks who changed a role, slug, or setting.',
    prerequisites: 'Platform Auditor, Admin, or Owner access.',
    afterAction: 'Use Verify Chain to confirm no audit entry has been altered or deleted.',
    commonErrors: 'Audit ledger is strictly read-only; entries cannot be edited or deleted even by Platform Owner.',
    technicalNote: 'Each entry chains to the previous SHA-256 hash inside tenants/__PLATFORM__/auditEvents.',
  },
  configuration: {
    title: 'Platform Configuration & Runtime Validation',
    whatItIs: 'Manage live platform branding/defaults (zero redeploy needed) and verify non-secret environment readiness.',
    whyYouNeedIt: 'Eliminates code edits for product name, tagline, monogram, support email, accent color, default page size, and priority share.',
    prerequisites: 'Platform Owner or platform:configure_identity permission + mandatory audit reason.',
    afterAction: 'Changes save to platform/identity in Firestore and apply immediately to GET /api/auth/public-context.',
    commonErrors: 'UNKNOWN_CONFIG_KEY blocks disallowed fields. 409 CONFIG_VERSION_CONFLICT means refresh before saving.',
    technicalNote: 'Raw environment secret values (private keys, session signing key, and scheduled cron key) are never shown or editable here.',
  },
  security: {
    title: 'Security Controls & Rules Architecture',
    whatItIs: 'Summarizes active boundary isolation, cookie signing, CSRF enforcement, and Firestore/RTDB rules posture.',
    whyYouNeedIt: 'Confirms why login works via server APIs without ever weakening Firestore security rules.',
    prerequisites: 'Platform Staff access.',
    afterAction: 'Read-only posture panel. Always keep firestore.rules and database.rules.json deny-by-default.',
    commonErrors: 'If the persistent session signing secret is unset on Vercel, production institutional sign-in fails closed (HTTP 503).',
    technicalNote: 'Platform cookie (dormex_fb_session) and institutional cookie (dormex_inst_session) remain strictly isolated.',
  },
};

export const DevSectionGuide: React.FC<{
  section: string;
  onNavigate?: (path: string) => void;
}> = ({ section, onNavigate }) => {
  const [showDetails, setShowDetails] = useState(false);
  const meta = DEV_SECTION_GUIDES[section];
  if (!meta) return null;

  return (
    <div className="border border-stone-200 dark:border-slate-800 bg-stone-50/70 dark:bg-slate-900/40 px-4 py-3 text-xs space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="font-mono text-[10px] uppercase tracking-wider text-blue-700 dark:text-blue-400">
            Section Guide · /dev/{section === 'overview' ? '' : section}
          </div>
          <div className="font-semibold text-stone-900 dark:text-white">{meta.title}</div>
          <p className="text-stone-600 dark:text-slate-300 leading-relaxed">{meta.whatItIs}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/help')}
              className="text-blue-700 dark:text-blue-400 hover:underline font-medium cursor-pointer"
            >
              Docs
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="px-2 py-0.5 border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-slate-300 cursor-pointer"
          >
            {showDetails ? 'Hide details' : 'Why · Errors · Tech'}
          </button>
        </div>
      </div>

      {showDetails && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-stone-200 dark:border-slate-800 text-stone-600 dark:text-slate-300">
          <div>
            <span className="font-semibold text-stone-900 dark:text-white">Why it exists: </span>
            {meta.whyYouNeedIt}
          </div>
          <div>
            <span className="font-semibold text-stone-900 dark:text-white">Prerequisites: </span>
            {meta.prerequisites}
          </div>
          <div>
            <span className="font-semibold text-stone-900 dark:text-white">After action: </span>
            {meta.afterAction}
          </div>
          <div>
            <span className="font-semibold text-stone-900 dark:text-white">Common errors: </span>
            {meta.commonErrors}
          </div>
          <div className="md:col-span-2 font-mono text-[11px] text-stone-500 dark:text-slate-400 pt-1">
            Technical note: {meta.technicalNote}
          </div>
        </div>
      )}
    </div>
  );
};

export interface InstitutionChecklistProps {
  institutionName: string;
  hasBuildings: boolean;
  hasCycles: boolean;
  hasStaff: boolean;
  hasStudents: boolean;
  hasPolicyOrBrandingReviewed?: boolean;
  onSelectTab: (tab: 'OVERVIEW' | 'BUILDINGS_CAD' | 'POLICY_ENGINE' | 'GOVERNANCE_GRAPH' | 'GOVERNANCE_CONTROLS' | 'BRANDING' | 'AUDIT') => void;
  onNavigate?: (path: string) => void;
}

export const InstitutionOnboardingChecklist: React.FC<InstitutionChecklistProps> = ({
  institutionName,
  hasBuildings,
  hasCycles,
  hasStaff,
  hasStudents,
  onSelectTab,
  onNavigate,
}) => {
  const [open, setOpen] = useState(!(hasBuildings && hasCycles && hasStaff));

  const steps = [
    {
      num: '1',
      label: 'Review institution profile & labels',
      required: false,
      done: true,
      detail: 'Confirm campus name, hostel terminology, and role labels.',
      action: () => onSelectTab('BRANDING'),
      cta: 'Open Profile',
    },
    {
      num: '2',
      label: 'Add hostel buildings, floors & rooms',
      required: true,
      done: hasBuildings,
      detail: 'Define physical capacity (rooms and cots) so students can be allotted.',
      action: () => onSelectTab('BUILDINGS_CAD'),
      cta: 'Hostels & Rooms',
    },
    {
      num: '3',
      label: 'Create a 20 / 15 / 5 allocation cycle',
      required: true,
      done: hasCycles,
      detail: 'Sets admission limits (15 standard + 5 priority protected while window is open).',
      action: () => onSelectTab('OVERVIEW'),
      cta: 'Create Cycle',
    },
    {
      num: '4',
      label: 'Invite Hostel Office staff & Wardens',
      required: true,
      done: hasStaff,
      detail: 'Assign scoped campus roles; institution roles can never access /dev.',
      action: () => onSelectTab('GOVERNANCE_GRAPH'),
      cta: 'Users & Roles',
    },
    {
      num: '5',
      label: 'Register or import student records',
      required: false,
      done: hasStudents,
      detail: 'Hostel Office registers residents, validates documents, and manages queues.',
      action: () => onSelectTab('GOVERNANCE_CONTROLS'),
      cta: 'Operations',
    },
    {
      num: '6',
      label: 'Review policies & audit ledger',
      required: false,
      done: false,
      detail: 'Adjust allocation/disciplinary rules and verify tamper-evident audit records.',
      action: () => onSelectTab('POLICY_ENGINE'),
      cta: 'Policies',
    },
  ];

  const completedRequired = steps.filter((s) => s.required && s.done).length;
  const totalRequired = steps.filter((s) => s.required).length;

  return (
    <section
      aria-label="Institution setup checklist"
      className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-950"
    >
      <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-wider text-blue-700 dark:text-blue-400">
            Guided Setup · {completedRequired}/{totalRequired} required steps complete
          </div>
          <h3 className="text-sm font-semibold text-stone-950 dark:text-white">
            Setting up {institutionName} (no coding needed)
          </h3>
        </div>
        <div className="flex items-center gap-3 text-xs">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/help')}
              className="text-blue-700 dark:text-blue-400 hover:underline font-medium cursor-pointer"
            >
              Help &amp; Demos
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="px-2.5 py-1 border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-slate-200 cursor-pointer"
          >
            {open ? 'Hide checklist' : 'Show checklist'}
          </button>
        </div>
      </div>

      {open && (
        <div className="px-5 pb-4 pt-2 border-t border-stone-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          {steps.map((s) => (
            <div
              key={s.num}
              className="p-3 border border-stone-200 dark:border-slate-800 flex flex-col justify-between gap-2"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase">
                  <span className="text-stone-500">
                    Step {s.num} · {s.required ? 'Required' : 'Optional'}
                  </span>
                  <span className={s.done ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-400'}>
                    {s.done ? 'Done' : 'Pending'}
                  </span>
                </div>
                <div className="font-semibold text-stone-900 dark:text-white">{s.label}</div>
                <p className="text-stone-600 dark:text-slate-300 leading-relaxed">{s.detail}</p>
              </div>
              <button
                type="button"
                onClick={s.action}
                className="self-start inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <span>{s.cta}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

export const WorkspaceSectionGuide: React.FC<{
  roleLabel: string;
  purpose: string;
  whoCanUse: string;
  whatHappensNext: string;
  onNavigate?: (path: string) => void;
}> = ({ roleLabel, purpose, whoCanUse, whatHappensNext, onNavigate }) => (
  <div className="border border-stone-200 dark:border-slate-800 bg-stone-50/70 dark:bg-slate-900/40 px-4 py-3 text-xs text-stone-600 dark:text-slate-300 flex flex-wrap items-start justify-between gap-3">
    <div className="space-y-1 max-w-4xl">
      <div className="font-mono text-[10px] uppercase tracking-wider text-blue-700 dark:text-blue-400">
        {roleLabel} Workspace Guide
      </div>
      <p className="leading-relaxed">
        <strong className="text-stone-900 dark:text-white">Purpose:</strong> {purpose}{' '}
        <strong className="text-stone-900 dark:text-white">Authorized:</strong> {whoCanUse}{' '}
        <strong className="text-stone-900 dark:text-white">After submitting:</strong> {whatHappensNext}
      </p>
    </div>
    {onNavigate && (
      <button
        type="button"
        onClick={() => onNavigate('/help')}
        className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
      >
        <HelpCircle className="w-3.5 h-3.5" />
        <span>Help &amp; FAQ</span>
      </button>
    )}
  </div>
);
