/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Verified In-App Documentation, FAQ, and Role-Based Onboarding Walkthroughs.
 *
 * Grounding Invariant:
 * - Every `routeLinks[].path` points ONLY to a real route registered in
 *   `src/navigation/routeRegistry.ts`.
 * - Guides never claim unverified features, auto-creation of institutions,
 *   or direct database edits that bypass domain safeguards.
 */

import { AuthenticatedSessionInfo } from '../domain/types';
import { HelpAudienceRole } from './errorCatalog';

export type { HelpAudienceRole };

export type HelpDocCategory =
  | 'GETTING_STARTED'
  | 'PLATFORM_OWNER'
  | 'INSTITUTION_ADMIN'
  | 'STUDENT_AND_RESIDENT'
  | 'DEVELOPER_AND_OPERATIONS';

export const HELP_ROLE_LABELS: Record<HelpAudienceRole, string> = {
  PUBLIC: 'Public Visitor',
  STUDENT: 'Student / Resident',
  STAFF: 'Hostel Staff / Warden',
  INSTITUTION_ADMIN: 'Institution Admin / Chief Warden',
  PLATFORM_OWNER: 'Platform Owner',
  PLATFORM_DEVELOPER: 'Platform Developer',
};

export interface HelpRouteLink {
  label: string;
  path: string;
  note?: string;
}

export interface HelpSection {
  heading: string;
  paragraphs?: string[];
  steps?: string[];
  bullets?: string[];
  callout?: {
    tone: 'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS';
    title: string;
    body: string;
  };
  table?: {
    headers: string[];
    rows: string[][];
  };
}

export interface HelpArticle {
  id: string;
  title: string;
  summary: string;
  category: HelpDocCategory;
  audienceRoles: HelpAudienceRole[];
  difficulty: 'Beginner' | 'Intermediate' | 'Technical';
  sections: HelpSection[];
  routeLinks: HelpRouteLink[];
  relatedGlossaryIds: string[];
  relatedErrorIds: string[];
  keywords: string[];
}

export interface FaqItem {
  id: string;
  role: HelpAudienceRole;
  question: string;
  answer: string;
  steps?: string[];
  routeLink?: HelpRouteLink;
  relatedDocId?: string;
  relatedErrorId?: string;
  relatedGlossaryIds?: string[];
  keywords: string[];
}

export interface WalkthroughStep {
  id: string;
  title: string;
  description: string;
  actionLabel?: string;
  actionPath?: string;
}

export interface RoleWalkthrough {
  role: HelpAudienceRole;
  title: string;
  subtitle: string;
  steps: WalkthroughStep[];
}

export function resolveHelpRole(
  auth: AuthenticatedSessionInfo | null | undefined,
  options?: { isDeveloperSession?: boolean }
): HelpAudienceRole {
  if (!auth?.authenticated || !auth.user) return 'PUBLIC';
  const user = auth.user;
  if (
    options?.isDeveloperSession ||
    user.tenantId === '__PLATFORM__' ||
    user.accountCategory === 'PLATFORM_STAFF' ||
    user.canonicalRole === 'DEVELOPER_OBSERVER'
  ) {
    return (user.internalRoleId || '').toUpperCase().includes('OWNER') ||
      user.canonicalRole === 'DEVELOPER_OBSERVER'
      ? 'PLATFORM_OWNER'
      : 'PLATFORM_DEVELOPER';
  }
  switch (user.canonicalRole) {
    case 'STUDENT':
      return 'STUDENT';
    case 'CHIEF_WARDEN':
      return 'INSTITUTION_ADMIN';
    case 'HOSTEL_OFFICE':
    case 'DEPUTY_WARDEN':
    case 'WARDEN':
      return 'STAFF';
    default:
      // Graceful fallback for future custom roles
      return user.accountCategory === 'ORDINARY_USER' ? 'STUDENT' : 'STAFF';
  }
}

export const HELP_ROLE_HIERARCHY: Record<HelpAudienceRole, HelpAudienceRole[]> = {
  PUBLIC: ['PUBLIC'],
  STUDENT: ['PUBLIC', 'STUDENT'],
  STAFF: ['PUBLIC', 'STUDENT', 'STAFF'],
  INSTITUTION_ADMIN: ['PUBLIC', 'STUDENT', 'STAFF', 'INSTITUTION_ADMIN'],
  PLATFORM_DEVELOPER: [
    'PUBLIC',
    'STUDENT',
    'STAFF',
    'INSTITUTION_ADMIN',
    'PLATFORM_DEVELOPER',
  ],
  PLATFORM_OWNER: [
    'PUBLIC',
    'STUDENT',
    'STAFF',
    'INSTITUTION_ADMIN',
    'PLATFORM_DEVELOPER',
    'PLATFORM_OWNER',
  ],
};

export function canRoleViewHelp(
  viewerRole: HelpAudienceRole,
  allowedRoles: HelpAudienceRole[]
): boolean {
  const effective = new Set(HELP_ROLE_HIERARCHY[viewerRole] || ['PUBLIC']);
  return allowedRoles.some((r) => effective.has(r));
}

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: 'guide-public-portal',
    title: 'How Institution Portals & Slugs Work',
    summary:
      'Understand the public directory, institution portal addresses (/i/<slug>), and why unknown slugs like "demo" do not open automatically.',
    category: 'GETTING_STARTED',
    audienceRoles: ['PUBLIC', 'STUDENT', 'STAFF', 'INSTITUTION_ADMIN', 'PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Beginner',
    sections: [
      {
        heading: 'Every institution has its own address',
        paragraphs: [
          'This platform hosts multiple independent institutions on a single deployment while keeping each campus’s data strictly isolated.',
          'Each active institution is assigned a lowercase slug (for example, "sit"). Its public site lives at /i/sit and displays only approved public information such as notices and contact details.',
        ],
      },
      {
        heading: 'Why "/i/demo" may show Portal Not Found',
        paragraphs: [
          'Opening /i/demo asks the backend for an active institution whose slug is literally "demo". If no such institution exists or is active in this database environment, the backend intentionally returns "not found" instead of inventing fake data.',
        ],
        callout: {
          tone: 'INFO',
          title: 'Want to explore safely without creating an institution?',
          body: 'Use the Live Demos tab right inside this Help Center. All demos run strictly in your browser with synthetic data and zero database writes.',
        },
      },
      {
        heading: 'Next steps if you are looking for your campus',
        steps: [
          'Browse active campuses on /institutions.',
          'If your campus recently submitted onboarding, check /request-status.',
          'Once you know your slug, click Sign In from the campus portal or go to /login.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Browse Institutions', path: '/institutions' },
      { label: 'Check Request Status', path: '/request-status' },
      { label: 'Request Campus Access', path: '/request-access' },
      { label: 'Sign In', path: '/login' },
    ],
    relatedGlossaryIds: ['institution', 'institution-slug', 'tenant', 'tenant-isolation'],
    relatedErrorIds: ['portal-not-found'],
    keywords: ['slug', 'demo', 'portal', 'directory', 'public', 'not found', 'campus'],
  },
  {
    id: 'guide-auth-login',
    title: 'Signing In, Sessions & Access Levels',
    summary:
      'Learn how institutional login, server-managed HttpOnly sessions, CSRF tokens, and role boundaries keep accounts safe.',
    category: 'GETTING_STARTED',
    audienceRoles: ['PUBLIC', 'STUDENT', 'STAFF', 'INSTITUTION_ADMIN', 'PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Beginner',
    sections: [
      {
        heading: 'How to sign in properly',
        steps: [
          'Open /login (or click Sign In from your institution’s /i/<slug> page).',
          'Enter your institution’s active slug (for example, sit).',
          'Sign in using your registered institutional email or registration number and password.',
          'You will be directed automatically to the workspace authorized for your role.',
        ],
      },
      {
        heading: 'Three separated account tiers',
        table: {
          headers: ['Tier', 'Who belongs here', 'Workspace'],
          rows: [
            ['Ordinary User', 'Students / Residents', '/app/student'],
            ['Office Personnel', 'Hostel Office, Deputy Warden, Warden, Chief Warden', '/app/hostel-office, /app/deputy-warden, /app/warden, /app/chief-warden'],
            ['Platform Staff', 'Platform Owner & Platform Developers', '/dev'],
          ],
        },
      },
      {
        heading: 'Why HTTP 401 and 403 happen',
        bullets: [
          'HTTP 401 (Unauthenticated): your session expired or credentials did not match—sign in again.',
          'HTTP 403 (Forbidden): you are signed in, but your role, tenant, or CSRF token does not allow that action.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Global Sign In', path: '/login' },
      { label: 'Security Overview', path: '/security' },
    ],
    relatedGlossaryIds: ['authentication', 'authorization', 'session', 'id-token', 'tenant-isolation'],
    relatedErrorIds: ['http-401-unauthenticated', 'http-403-forbidden'],
    keywords: ['login', 'sign in', 'session', 'password', 'csrf', '401', '403', 'roles'],
  },
  {
    id: 'guide-owner-create-institution',
    title: 'Platform Owner: Onboarding & Managing Institutions',
    summary:
      'Complete workflow for reviewing onboarding requests, provisioning an active institution, verifying slug availability, and appointing the first admin.',
    category: 'PLATFORM_OWNER',
    audienceRoles: ['PLATFORM_OWNER', 'PLATFORM_DEVELOPER'],
    difficulty: 'Intermediate',
    sections: [
      {
        heading: 'From request to live campus portal',
        steps: [
          'Open /dev/requests or /dev/approvals to inspect submitted onboarding requests.',
          'Verify the institution name, requested lowercase slug (unique across the platform), and official admin contact.',
          'Approve the request with a clear audit reason (or reject/request revision with feedback).',
          'Open /dev/institutions to confirm the created institution’s lifecycle state is Active.',
          'Confirm the first Institution Admin / Chief Warden account is provisioned cleanly without sharing credentials in plain text.',
          'Verify the live public portal at /i/<slug> returns the campus name, not a 404.',
        ],
      },
      {
        heading: 'Key safety checks',
        bullets: [
          'Never rename internal tenant IDs when updating display names or branding.',
          'Confirm you are operating in the intended environment (production vs isolated testing database).',
          'Avoid creating fake placeholder institutions in production—use Help Center Live Demos instead.',
          'Every approval, suspension, and role change requires a factual audit reason.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Institutions Console', path: '/dev/institutions' },
      { label: 'Onboarding Requests', path: '/dev/requests' },
      { label: 'Approvals Queue', path: '/dev/approvals' },
      { label: 'Platform Operators', path: '/dev/operators' },
      { label: 'Audit Ledger', path: '/dev/audit' },
    ],
    relatedGlossaryIds: ['institution', 'tenant', 'institution-slug', 'audit-log'],
    relatedErrorIds: ['portal-not-found', 'institution-suspended', 'workflow-transition-invalid'],
    keywords: ['owner', 'onboard', 'create institution', 'approve', 'suspend', 'slug', 'admin'],
  },
  {
    id: 'guide-admin-hostel-allocation',
    title: 'Institution Admin: Buildings, Floor Plans & the 20 / 15 / 5 Allocation Rule',
    summary:
      'Manage residences safely using transactional revisions, active occupancy protection, and the 20 / 15 / 5 cycle capacity rule.',
    category: 'INSTITUTION_ADMIN',
    audienceRoles: ['INSTITUTION_ADMIN', 'STAFF', 'PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Intermediate',
    sections: [
      {
        heading: 'How floor-plan and hierarchy changes publish safely',
        steps: [
          'Edit structures inside a Draft revision rather than directly mutating live occupied beds.',
          'Run validation to detect any blocking occupancy conflicts.',
          'Submit → Review → Approve → Publish through the revision lifecycle.',
          'If a room has occupied beds and you reduce capacity or delete it, attach an authorized reassignment (`REASSIGN_TO_SEAT`) first.',
        ],
      },
      {
        heading: 'Understanding the 20 / 15 / 5 allocation cycle invariant',
        table: {
          headers: ['Pool', 'Share', 'Limit', 'Rule'],
          rows: [
            ['Standard Admissions', '75%', '15', 'Never consumes priority places while priority window is open.'],
            ['Priority Admissions', '25%', '5', 'Protected until the Chief Warden closes the priority window.'],
            ['Total Cycle Admissions', '100%', '20', 'Never exceeded—even if physical building cot count is higher.'],
          ],
        },
        callout: {
          tone: 'WARNING',
          title: 'Physical seats vs cycle admissions',
          body: 'Physical cot counts inside buildings (`totalPhysicalSeats`) are tracked separately from cycle admission limits (`maxTotalAdmissions`). Closing the priority window releases only unused reserved priority slots into the general pool.',
        },
      },
    ],
    routeLinks: [
      { label: 'Chief Warden Overview', path: '/app/chief-warden' },
      { label: 'Floor Plans Studio', path: '/app/chief-warden/floor-plans' },
      { label: 'Policies Console', path: '/app/chief-warden/policies' },
      { label: 'Buildings (Hostel Office)', path: '/app/hostel-office/buildings' },
    ],
    relatedGlossaryIds: ['audit-log', 'authorization', 'firestore'],
    relatedErrorIds: ['active-occupancy-conflict', 'allocation-priority-window', 'workflow-transition-invalid'],
    keywords: ['hostel', 'building', 'room', 'bed', '20', '15', '5', 'priority', 'allocation', 'floor plan', 'occupied'],
  },
  {
    id: 'guide-admin-csv-import',
    title: 'Preparing & Importing Student or Staff Records Safely',
    summary:
      'Avoid validation errors, duplicates, and broken CSV rows when adding students or staff in bulk.',
    category: 'INSTITUTION_ADMIN',
    audienceRoles: ['INSTITUTION_ADMIN', 'STAFF', 'PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Beginner',
    sections: [
      {
        heading: 'Checklist before uploading',
        steps: [
          'Use UTF-8 CSV or structured JSON with exact expected column headers.',
          'Confirm every row has a unique institutional email and registration/employee identifier.',
          'Remove blank trailing lines and accidental duplicate rows.',
          'Never include plain-text real passwords in shared spreadsheets.',
          'Test with 2–3 rows first, check for validation errors, then import the full batch.',
        ],
      },
      {
        heading: 'Common import rejections',
        bullets: [
          'Missing required column or misspelled header → HTTP 400 / 422 validation error.',
          'Duplicate email or registration ID already present in the institution → HTTP 409 conflict.',
          'Row containing invalid characters in an ID field → rejected to protect database paths.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Hostel Office Students', path: '/app/hostel-office/students' },
      { label: 'Office Personnel Directory (Dev)', path: '/dev/office-personnel' },
      { label: 'Users Directory (Dev)', path: '/dev/users-directory' },
    ],
    relatedGlossaryIds: ['json', 'database-document', 'http-status'],
    relatedErrorIds: ['http-400-422-validation', 'http-409-conflict-generic', 'firestore-invalid-path-or-field'],
    keywords: ['csv', 'import', 'upload', 'students', 'staff', 'duplicate', 'bulk', 'validation'],
  },
  {
    id: 'guide-student-complaints',
    title: 'Student Guide: Room Info, Requests & Complaint Tracking',
    summary:
      'Find your allocated accommodation details, upload required documents, submit requests or complaints, and track updates.',
    category: 'STUDENT_AND_RESIDENT',
    audienceRoles: ['STUDENT', 'STAFF', 'INSTITUTION_ADMIN', 'PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Beginner',
    sections: [
      {
        heading: 'Using your student workspace',
        steps: [
          'Open /app/student to see your overview and notices.',
          'Check /app/student/accommodation to view your allocated hostel, room, and bed status.',
          'Use /app/student/applications to track admission or allotment applications.',
          'Use /app/student/documents for required verification records.',
          'Submit and track room or maintenance requests inside /app/student/requests.',
        ],
      },
      {
        heading: 'What to include when reporting an issue',
        bullets: [
          'Clear category (maintenance, electrical, plumbing, room request, or administrative query).',
          'Exact building, floor, and room number (never include your password).',
          'Any reference ID shown if you hit an error message.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Student Dashboard', path: '/app/student' },
      { label: 'My Accommodation', path: '/app/student/accommodation' },
      { label: 'My Applications', path: '/app/student/applications' },
      { label: 'My Requests', path: '/app/student/requests' },
    ],
    relatedGlossaryIds: ['authentication', 'authorization', 'tenant-isolation'],
    relatedErrorIds: ['http-401-unauthenticated', 'workflow-transition-invalid'],
    keywords: ['student', 'room', 'bed', 'complaint', 'request', 'maintenance', 'track', 'application'],
  },
  {
    id: 'guide-dev-api-errors',
    title: 'Developer Guide: Frontend ↔ Backend Flow & JSON Error Debugging',
    summary:
      'Trace API requests safely, eliminate raw res.json() crashes, interpret HTTP statuses, and diagnose Correlation IDs.',
    category: 'DEVELOPER_AND_OPERATIONS',
    audienceRoles: ['PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Technical',
    sections: [
      {
        heading: 'Why raw res.json() fails in production',
        paragraphs: [
          'When a hosting layer returns a plain-text 404 ("The page could not be found") or an HTML fallback page, calling `await res.json()` throws `Unexpected token \'T\', "The page c"... is not valid JSON` instead of showing the real HTTP status.',
          'All frontend callers should use `safeParseApiResponse(res)` or `apiClient` from `src/lib/apiClient.ts`, which inspects HTTP status, `Content-Type`, and response format before parsing.',
        ],
      },
      {
        heading: 'Debugging checklist',
        steps: [
          'Open DevTools → Network and inspect the failing `/api/*` URL, Status, and `Content-Type`.',
          'Check whether the body is JSON, HTML (`<!doctype html>`), plain text, or empty.',
          'Grab the Correlation ID (`req_...`) and search Vercel/server logs.',
          'Confirm the endpoint is routed inside the consolidated `api/` serverless handlers (`<= 12` functions on Vercel Hobby).',
          'Run the read-only Troubleshooter checks in this Help Center to verify `/api/health`, `/api/firebase-config`, and `/api/auth/public-context`.',
        ],
      },
    ],
    routeLinks: [
      { label: 'System Diagnostics', path: '/dev/diagnostics' },
      { label: 'Deployments', path: '/dev/deployments' },
      { label: 'Repository Console', path: '/dev/repository' },
      { label: 'Developer Audit Log', path: '/dev/audit' },
    ],
    relatedGlossaryIds: ['api', 'endpoint', 'json', 'content-type', 'http-status', 'correlation-id', 'serverless-function'],
    relatedErrorIds: ['json-parse-html-fallback', 'http-500-server', 'http-404-endpoint', 'http-429-rate-limit'],
    keywords: ['api', 'json', 'unexpected token', '500', '404', 'html', 'vercel', 'correlation id', 'debug'],
  },
  {
    id: 'guide-dev-firebase-architecture',
    title: 'Developer Guide: Firestore vs RTDB & Strict Environment Separation',
    summary:
      'Keep production (`dormex-sit`) and development databases strictly separated, and understand when to use Firestore vs RTDB.',
    category: 'DEVELOPER_AND_OPERATIONS',
    audienceRoles: ['PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Technical',
    sections: [
      {
        heading: 'Strict environment isolation',
        table: {
          headers: ['Environment', 'Firebase Project', 'Firestore Database', 'Purpose'],
          rows: [
            ['Production (Vercel)', 'dormex-sit', '(default)', 'Real institutions, students, staff, allocations, audit logs.'],
            ['AI Studio (Dev/Test)', 'spheric-freehold-9drm3', 'ai-studio-dormexconfigurab-c97f4991-af8a-43f8-a8d6-39864ec4c929', 'Synthetic test records only. Never copy live student data.'],
          ],
        },
        callout: {
          tone: 'CRITICAL',
          title: 'Zero cross-project fallback',
          body: 'Never mix ID tokens, service accounts, or database IDs across environments. Never bundle Firebase Admin credentials into client `VITE_*` variables.',
        },
      },
      {
        heading: 'Firestore vs RTDB at a glance',
        bullets: [
          'Firestore: authoritative structured documents, queries, transactions, allocations, revisions, and audit logs.',
          'RTDB: lightweight JSON tree for low-latency live sync / presence signals—configured via its own database URL and `database.rules.json`.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Database Admin Center', path: '/dev/database' },
      { label: 'Security Console', path: '/dev/security' },
      { label: 'Platform Configuration', path: '/dev/configuration' },
    ],
    relatedGlossaryIds: ['firestore', 'rtdb', 'admin-sdk', 'firebase-client-sdk', 'security-rules', 'environment-variable'],
    relatedErrorIds: ['firestore-invalid-path-or-field', 'rtdb-or-firebase-config'],
    keywords: ['firebase', 'firestore', 'rtdb', 'database', 'environment', 'admin sdk', 'isolation', 'rules'],
  },
  {
    id: 'guide-dev-auth',
    title: 'Developer Guide: Firebase ID Tokens, Sessions & Security Rules',
    summary:
      'Verify ownership tokens safely with Firebase Admin SDK, maintain HttpOnly sessions + CSRF, and keep security rules intact.',
    category: 'DEVELOPER_AND_OPERATIONS',
    audienceRoles: ['PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Technical',
    sections: [
      {
        heading: 'Verified token flow rules',
        bullets: [
          'Authenticate on the client via Firebase Authentication, then call `currentUser.getIdToken(true)`.',
          'Submit tokens via `Authorization: Bearer <token>`—never in localStorage, sessionStorage, or console logs.',
          'Backend verifies tokens via Firebase Admin `verifyIdToken()` against the same environment project.',
          'Never trust client-supplied UID, role, tenantId, or owner flags.',
        ],
      },
      {
        heading: 'Database Admin Center safeguards',
        bullets: [
          'Requires granular `platform.database.*` permissions.',
          'Redacts password/session hashes automatically.',
          'Blocks destructive mutations on protected security/audit ledgers and rejects occupied bed/room deletions (`409`).',
        ],
      },
    ],
    routeLinks: [
      { label: 'Security & Governance', path: '/dev/security' },
      { label: 'Operators & Access', path: '/dev/operators' },
      { label: 'Database Admin Center', path: '/dev/database' },
    ],
    relatedGlossaryIds: ['id-token', 'session', 'authentication', 'authorization', 'security-rules'],
    relatedErrorIds: ['http-401-unauthenticated', 'http-403-forbidden', 'ownership-already-claimed'],
    keywords: ['auth', 'token', 'bearer', 'csrf', 'cookie', 'security rules', 'verifyidtoken'],
  },
  {
    id: 'guide-dev-deployment',
    title: 'Developer Guide: Vercel Deployment, Static Assets & Function Limits',
    summary:
      'Prevent CSS text/plain MIME errors, SPA rewrite collisions with `/api/*`, and stay cleanly under Vercel Hobby serverless limits.',
    category: 'DEVELOPER_AND_OPERATIONS',
    audienceRoles: ['PLATFORM_DEVELOPER', 'PLATFORM_OWNER'],
    difficulty: 'Technical',
    sections: [
      {
        heading: 'Routing order invariants',
        steps: [
          'Static built assets under `/assets/*` must be served directly with accurate MIME types (`text/css`, `application/javascript`).',
          'All `/api/*` requests must hit consolidated serverless handlers under `api/` and return JSON—never fall through to `index.html`.',
          'SPA fallback (`index.html`) applies only to frontend client routes.',
        ],
      },
      {
        heading: 'Vercel Hobby free-tier discipline',
        bullets: [
          'Keep total serverless function files inside `api/` at or below 12 (currently consolidated cleanly).',
          'Avoid unbounded Firestore collection reads and raw `/ws` WebSocket connections on serverless deployments.',
          'Verify `npm run build` produces the exact hashed CSS/JS files referenced by `dist/index.html`.',
        ],
      },
    ],
    routeLinks: [
      { label: 'Deployments Console', path: '/dev/deployments' },
      { label: 'System Diagnostics', path: '/dev/diagnostics' },
    ],
    relatedGlossaryIds: ['deployment', 'serverless-function', 'content-type', 'environment-variable'],
    relatedErrorIds: ['css-mime-type', 'json-parse-html-fallback', 'http-502-503-504'],
    keywords: ['vercel', 'deployment', 'css', 'mime', 'assets', 'hobby', '12 functions', 'websocket', 'ws'],
  },
];

export const FAQ_ITEMS: FaqItem[] = [
  // Platform Owner FAQs
  {
    id: 'faq-owner-create-first',
    role: 'PLATFORM_OWNER',
    question: 'How do I create my first institution?',
    answer:
      'Submit or review an institution onboarding request, verify its lowercase slug is unique, approve it with an audit reason, and confirm it appears as Active inside /dev/institutions.',
    routeLink: { label: 'Open Institutions Console', path: '/dev/institutions' },
    relatedDocId: 'guide-owner-create-institution',
    keywords: ['first institution', 'create', 'onboard', 'owner'],
  },
  {
    id: 'faq-owner-slug',
    role: 'PLATFORM_OWNER',
    question: 'What is an institution slug?',
    answer:
      'A short, lowercase, URL-safe identifier (letters, numbers, hyphens) that identifies an institution in URLs like /i/sit and on the sign-in screen.',
    relatedDocId: 'guide-public-portal',
    relatedGlossaryIds: ['institution-slug'],
    keywords: ['slug', 'url', 'identifier'],
  },
  {
    id: 'faq-demo-slug',
    role: 'PLATFORM_OWNER',
    question: 'Why does "demo" not work?',
    answer:
      'Visiting /i/demo searches the database for an active institution whose slug is literally "demo". Because no active demo institution is auto-created in production, the platform rightly returns "not found". Use the Help Center Live Demos tab to explore safely with synthetic data.',
    relatedErrorId: 'portal-not-found',
    relatedDocId: 'guide-public-portal',
    keywords: ['demo', 'not found', 'portal', 'slug'],
  },
  {
    id: 'faq-owner-admin-account',
    role: 'PLATFORM_OWNER',
    question: 'How do I create an institution admin?',
    answer:
      'After activating the institution, provision its Chief Warden / Institution Admin role inside the approved onboarding workflow or platform personnel directory—never share passwords in chat or spreadsheets.',
    routeLink: { label: 'Open Office Personnel', path: '/dev/office-personnel' },
    relatedDocId: 'guide-owner-create-institution',
    keywords: ['institution admin', 'chief warden', 'account'],
  },
  {
    id: 'faq-owner-suspend',
    role: 'PLATFORM_OWNER',
    question: 'How do I safely disable or suspend an institution?',
    answer:
      'Change its lifecycle state inside /dev/institutions with a mandatory audit reason rather than deleting documents. Suspending blocks logins safely while preserving historical and audit records.',
    routeLink: { label: 'Open Institutions Console', path: '/dev/institutions' },
    relatedErrorId: 'institution-suspended',
    keywords: ['disable', 'suspend', 'deactivate', 'archive'],
  },
  {
    id: 'faq-owner-data-safety',
    role: 'PLATFORM_OWNER',
    question: 'What happens to existing data if I edit configuration or branding?',
    answer:
      'Display branding (name, terminology, accent color) is completely decoupled from internal tenant IDs, so updating labels does not move or erase buildings, allocations, or users.',
    relatedDocId: 'guide-owner-create-institution',
    keywords: ['branding', 'edit', 'existing data', 'safe'],
  },

  // Institution Admin FAQs
  {
    id: 'faq-admin-add-hostel',
    role: 'INSTITUTION_ADMIN',
    question: 'How do I add hostels and rooms?',
    answer:
      'Open the Chief Warden Floor Plans console, create or edit a Draft revision, add buildings, wings, floors, rooms, and beds, validate for conflicts, and publish through the approval workflow.',
    routeLink: { label: 'Open Floor Plans', path: '/app/chief-warden/floor-plans' },
    relatedDocId: 'guide-admin-hostel-allocation',
    keywords: ['add hostel', 'rooms', 'beds', 'floor plan'],
  },
  {
    id: 'faq-csv-import',
    role: 'INSTITUTION_ADMIN',
    question: 'How do I import students correctly without errors?',
    answer:
      'Prepare a clean UTF-8 CSV/JSON file with exact required columns, unique emails and registration numbers, and no blank trailing lines. Test with 2–3 rows first before importing the full roster.',
    routeLink: { label: 'Open Hostel Office Students', path: '/app/hostel-office/students' },
    relatedDocId: 'guide-admin-csv-import',
    keywords: ['import', 'csv', 'students', 'format'],
  },
  {
    id: 'faq-20-15-5',
    role: 'INSTITUTION_ADMIN',
    question: 'How do allocations and the 20 / 15 / 5 cycle rule work?',
    answer:
      'Each allocation cycle caps admissions at 20 total: 15 Standard (75%) and 5 Priority (25%). Standard applicants cannot consume priority slots while the priority window is open. Closing the window releases only unused priority slots into the general pool without exceeding 20.',
    routeLink: { label: 'Open Policies Console', path: '/app/chief-warden/policies' },
    relatedDocId: 'guide-admin-hostel-allocation',
    keywords: ['allocation', '20', '15', '5', 'priority', 'standard'],
  },
  {
    id: 'faq-delete-room-occupied',
    role: 'INSTITUTION_ADMIN',
    question: 'Why can’t I delete a room or lower its capacity?',
    answer:
      'If students currently occupy beds in that room, DORMEX blocks the change with ACTIVE_OCCUPANCY_CONFLICT to prevent stranding residents. Reassign or vacate the occupied beds first before publishing the revision.',
    relatedErrorId: 'active-occupancy-conflict',
    relatedDocId: 'guide-admin-hostel-allocation',
    keywords: ['delete room', 'capacity', 'occupied', 'blocked'],
  },
  {
    id: 'faq-admin-complaints',
    role: 'INSTITUTION_ADMIN',
    question: 'How do I handle student complaints and requests?',
    answer:
      'Review incoming requests in your office workspace, verify details, move the item cleanly through its permitted status transitions, and always record a factual resolution note.',
    routeLink: { label: 'Open Hostel Office', path: '/app/hostel-office' },
    relatedErrorId: 'workflow-transition-invalid',
    keywords: ['complaint', 'handle', 'resolve', 'warden'],
  },

  // Student FAQs
  {
    id: 'faq-student-login',
    role: 'STUDENT',
    question: 'How do I log in to my student portal?',
    answer:
      'Open /login (or click Sign In on your institution’s /i/<slug> page), confirm your campus slug, and sign in with your registered email or registration number and password.',
    routeLink: { label: 'Go to Sign In', path: '/login' },
    relatedDocId: 'guide-auth-login',
    keywords: ['login', 'student', 'password', 'slug'],
  },
  {
    id: 'faq-student-room',
    role: 'STUDENT',
    question: 'Where do I see my allotted room?',
    answer:
      'After signing in, open /app/student/accommodation to view your assigned building, room, and bed status (or see if your application is still pending).',
    routeLink: { label: 'Open My Accommodation', path: '/app/student/accommodation' },
    relatedDocId: 'guide-student-complaints',
    keywords: ['room', 'bed', 'allocation', 'allotted', 'where'],
  },
  {
    id: 'faq-student-complaint',
    role: 'STUDENT',
    question: 'How do I raise and track a complaint or request?',
    answer:
      'Open /app/student/requests, submit a clear description with your room/building details, and check the same page to follow status updates from your hostel office.',
    routeLink: { label: 'Open My Requests', path: '/app/student/requests' },
    relatedDocId: 'guide-student-complaints',
    keywords: ['complaint', 'raise', 'submit', 'track'],
  },
  {
    id: 'faq-student-cant-see',
    role: 'STUDENT',
    question: 'Why can’t I see my room or certain buttons?',
    answer:
      'Either your room allotment has not been finalized yet, or that action belongs strictly to hostel staff/wardens. You can check /app/student/applications for status or ask your hostel office.',
    routeLink: { label: 'Open My Applications', path: '/app/student/applications' },
    relatedErrorId: 'http-403-forbidden',
    keywords: ['missing', 'cant see', 'hidden', 'button', 'room'],
  },

  // Developer FAQs
  {
    id: 'faq-json-error',
    role: 'PLATFORM_DEVELOPER',
    question: 'What does "Unexpected token \'T\', \\"The page c\\"... is not valid JSON" mean?',
    answer:
      'The browser tried parsing an API response as JSON, but the server returned plain text (typically a Vercel/router 404 like "The page could not be found") or HTML instead. Check the endpoint URL, HTTP status, Content-Type header, and vercel.json routing rules.',
    relatedErrorId: 'json-parse-html-fallback',
    relatedDocId: 'guide-dev-api-errors',
    relatedGlossaryIds: ['json', 'content-type', 'endpoint'],
    keywords: ['unexpected token', 'the page c', 'not valid json', 'html', '404'],
  },
  {
    id: 'faq-500-error',
    role: 'PLATFORM_DEVELOPER',
    question: 'How do I debug an HTTP 500 with a Reference ID (req_...)?',
    answer:
      'Search server/Vercel function logs for the exact req_... Correlation ID, inspect the failing endpoint, verify Firebase Admin initialization and environment variables, and confirm you are checking the matching environment.',
    relatedErrorId: 'http-500-server',
    relatedDocId: 'guide-dev-api-errors',
    relatedGlossaryIds: ['correlation-id', 'admin-sdk'],
    keywords: ['500', 'reference id', 'req_', 'debug', 'server error'],
  },
  {
    id: 'faq-dev-firestore-rtdb',
    role: 'PLATFORM_DEVELOPER',
    question: 'Which data belongs in Firestore vs RTDB?',
    answer:
      'Store authoritative institutional records (tenants, allocations, policies, revisions, users, audit logs) in Firestore. Reserve RTDB for lightweight, low-latency live sync signals configured with its own URL and database.rules.json.',
    relatedDocId: 'guide-dev-firebase-architecture',
    relatedGlossaryIds: ['firestore', 'rtdb'],
    keywords: ['firestore', 'rtdb', 'difference', 'when to use'],
  },
  {
    id: 'faq-dev-env-separation',
    role: 'PLATFORM_DEVELOPER',
    question: 'How do I verify production and development Firebase projects aren’t mixed?',
    answer:
      'Production Vercel must point exclusively to `dormex-sit` / `(default)`. AI Studio dev points to its isolated named database. Never reuse service-account credentials or ID tokens across projects.',
    relatedDocId: 'guide-dev-firebase-architecture',
    relatedGlossaryIds: ['environment-variable', 'admin-sdk'],
    keywords: ['production', 'development', 'separate', 'mix', 'project'],
  },
  {
    id: 'faq-owner-immutability',
    role: 'PLATFORM_OWNER',
    question: 'Who can modify Platform Owner permissions or lock out the owner?',
    answer:
      'Nobody else. Platform Admins, Developers, Approvers, Auditors, Institution Admins, and Students are blocked at the server API, custom claims, Database Admin, and operator lifecycle layers from suspending, revoking, demoting, deleting, or altering the active Platform Owner.',
    routeLink: { label: 'Open Operators & Access', path: '/dev/operators' },
    relatedErrorId: 'platform-owner-protected',
    relatedDocId: 'guide-dev-auth',
    keywords: ['platform owner', 'modify', 'lock', 'demote', 'suspend', 'permissions'],
  },
  {
    id: 'faq-firestore-rules-login',
    role: 'PLATFORM_DEVELOPER',
    question: 'Why is Firestore denying access — did I forget rules for slug login?',
    answer:
      'No. Keeping firestore.rules and database.rules.json deny-by-default is intentional and secure. Institution slug lookup and login run strictly on the server through Firebase Admin SDK (/api/v1/public/institutions/:slug and /api/v1/auth/login), so you never need to open client Firestore rules to fix login.',
    routeLink: { label: 'Open Security Console', path: '/dev/security' },
    relatedDocId: 'guide-dev-auth',
    keywords: ['firestore', 'rules', 'deny', 'slug', 'login', 'permission'],
  },
  {
    id: 'faq-active-firebase-db',
    role: 'PLATFORM_DEVELOPER',
    question: 'How do I know which Firebase project and Firestore database are active?',
    answer:
      'Open /dev/configuration or /dev/diagnostics. The non-secret Active Firebase Environment Target panel displays the live environmentMode, projectId, firestoreDatabaseId, and whether RTDB is configured—without ever showing private keys or secrets.',
    routeLink: { label: 'Open Configuration', path: '/dev/configuration' },
    relatedDocId: 'guide-dev-firebase-architecture',
    keywords: ['active database', 'firebase project', 'firestore database', 'which database'],
  },
  {
    id: 'faq-slug-not-ready',
    role: 'PLATFORM_OWNER',
    question: 'Why did my slug say the portal exists but is not ready yet?',
    answer:
      'Approving a request reserves the slug in APPROVED status, which is separate from going live. Open /dev/institutions, select that campus, and run 10-Step Provisioning with the Chief Warden details to move it to ACTIVE and open /i/<slug>/login.',
    routeLink: { label: 'Open Institutions Console', path: '/dev/institutions' },
    relatedErrorId: 'institution-inactive',
    relatedDocId: 'guide-owner-create-institution',
    keywords: ['approved', 'slug', 'not ready', 'inactive', 'provisioning', '10-step'],
  },
];

export const ROLE_WALKTHROUGHS: Record<HelpAudienceRole, RoleWalkthrough> = {
  PUBLIC: {
    role: 'PUBLIC',
    title: 'Welcome to the Campus Portal Platform',
    subtitle: 'Find your institution, explore safe demos, or request campus onboarding.',
    steps: [
      {
        id: 'pub-1',
        title: 'Find your active institution',
        description: 'Open /institutions to verify your campus’s exact portal slug (e.g., sit).',
        actionLabel: 'Browse Institutions',
        actionPath: '/institutions',
      },
      {
        id: 'pub-2',
        title: 'Try interactive demos safely',
        description: 'Explore simulated workflows in /help without affecting any live data.',
        actionLabel: 'Open Help Center',
        actionPath: '/help',
      },
      {
        id: 'pub-3',
        title: 'Sign in with your campus slug',
        description: 'Once you know your slug, sign in through /login or your campus portal.',
        actionLabel: 'Go to Sign In',
        actionPath: '/login',
      },
    ],
  },
  STUDENT: {
    role: 'STUDENT',
    title: 'Student Quick Walkthrough',
    subtitle: 'Where to check your room, applications, and submit requests.',
    steps: [
      {
        id: 'stu-1',
        title: 'View your dashboard overview',
        description: 'Check campus announcements and quick account status from /app/student.',
        actionLabel: 'Dashboard',
        actionPath: '/app/student',
      },
      {
        id: 'stu-2',
        title: 'Check your room & bed allocation',
        description: 'Open Accommodation to view your confirmed hostel, room, and cot status.',
        actionLabel: 'My Accommodation',
        actionPath: '/app/student/accommodation',
      },
      {
        id: 'stu-3',
        title: 'Raise or track requests',
        description: 'Submit maintenance or hostel requests and monitor replies in one place.',
        actionLabel: 'My Requests',
        actionPath: '/app/student/requests',
      },
    ],
  },
  STAFF: {
    role: 'STAFF',
    title: 'Hostel Staff Walkthrough',
    subtitle: 'Daily resident records, building occupancy, and workflow approvals.',
    steps: [
      {
        id: 'stf-1',
        title: 'Review student roster',
        description: 'Verify resident details and enrollment records in Hostel Office.',
        actionLabel: 'Student Roster',
        actionPath: '/app/hostel-office/students',
      },
      {
        id: 'stf-2',
        title: 'Monitor buildings & clearance',
        description: 'Inspect live room occupancy before proposing capacity adjustments.',
        actionLabel: 'Buildings',
        actionPath: '/app/hostel-office/buildings',
      },
      {
        id: 'stf-3',
        title: 'Use Help anytime an error occurs',
        description: 'Click Help in the top bar for instant plain-language error explanations.',
      },
    ],
  },
  INSTITUTION_ADMIN: {
    role: 'INSTITUTION_ADMIN',
    title: 'Institution Admin Quick Setup',
    subtitle: 'Configure residences safely, enforce allocation rules, and manage policies.',
    steps: [
      {
        id: 'adm-1',
        title: 'Review residence structure & floor plans',
        description: 'Use draft revisions to add or update buildings without disrupting occupied beds.',
        actionLabel: 'Floor Plans',
        actionPath: '/app/chief-warden/floor-plans',
      },
      {
        id: 'adm-2',
        title: 'Check 20 / 15 / 5 allocation policies',
        description: 'Confirm standard vs priority pool rules before opening an admission cycle.',
        actionLabel: 'Policies Console',
        actionPath: '/app/chief-warden/policies',
      },
      {
        id: 'adm-3',
        title: 'Check audit trail for accountability',
        description: 'Every approval, reassignment, and policy activation is logged cleanly.',
        actionLabel: 'Institution Audit',
        actionPath: '/app/chief-warden/audit',
      },
    ],
  },
  PLATFORM_DEVELOPER: {
    role: 'PLATFORM_DEVELOPER',
    title: 'Platform Developer Diagnostics Tour',
    subtitle: 'Verify health, routing, Firebase isolation, and safe JSON error handling.',
    steps: [
      {
        id: 'dev-1',
        title: 'Check read-only diagnostics',
        description: 'Open /dev/diagnostics or the Help Troubleshooter to check live health endpoints.',
        actionLabel: 'Diagnostics',
        actionPath: '/dev/diagnostics',
      },
      {
        id: 'dev-2',
        title: 'Inspect deployments & routing',
        description: 'Confirm `/assets/*` serves CSS with `text/css` and `/api/*` returns JSON.',
        actionLabel: 'Deployments',
        actionPath: '/dev/deployments',
      },
      {
        id: 'dev-3',
        title: 'Respect safeguarded Database Admin',
        description: 'Always provide an audit reason and keep production and dev DBs strictly isolated.',
        actionLabel: 'Database Admin',
        actionPath: '/dev/database',
      },
    ],
  },
  PLATFORM_OWNER: {
    role: 'PLATFORM_OWNER',
    title: 'Platform Owner Control Plane Tour',
    subtitle: 'Approve institutions, govern platform staff, and monitor system health.',
    steps: [
      {
        id: 'own-1',
        title: 'Review onboarding requests',
        description: 'Inspect pending institution requests and verify unique lowercase slugs.',
        actionLabel: 'Requests Queue',
        actionPath: '/dev/requests',
      },
      {
        id: 'own-2',
        title: 'Manage active institutions',
        description: 'Activate, configure, or safely suspend campuses inside /dev/institutions.',
        actionLabel: 'Institutions',
        actionPath: '/dev/institutions',
      },
      {
        id: 'own-3',
        title: 'Use Help Center Troubleshooter & Demos',
        description: 'Preview any role’s experience safely using synthetic demos—zero DB writes.',
        actionLabel: 'Help Center',
        actionPath: '/help',
      },
    ],
  },
};

export function searchHelpContent(
  query: string,
  viewerRole: HelpAudienceRole
): { articles: HelpArticle[]; faqs: FaqItem[] } {
  const q = query.trim().toLowerCase();
  const visibleArticles = HELP_ARTICLES.filter((a) => canRoleViewHelp(viewerRole, a.audienceRoles));
  const visibleFaqs = FAQ_ITEMS.filter((f) => canRoleViewHelp(viewerRole, [f.role]));

  if (!q) {
    return { articles: visibleArticles, faqs: visibleFaqs };
  }

  const articles = visibleArticles.filter(
    (a) =>
      a.title.toLowerCase().includes(q) ||
      a.summary.toLowerCase().includes(q) ||
      a.keywords.some((k) => k.toLowerCase().includes(q)) ||
      a.sections.some(
        (s) =>
          s.heading.toLowerCase().includes(q) ||
          (s.paragraphs || []).some((p) => p.toLowerCase().includes(q)) ||
          (s.bullets || []).some((b) => b.toLowerCase().includes(q)) ||
          (s.steps || []).some((st) => st.toLowerCase().includes(q))
      )
  );

  const faqs = visibleFaqs.filter(
    (f) =>
      f.question.toLowerCase().includes(q) ||
      f.answer.toLowerCase().includes(q) ||
      f.keywords.some((k) => k.toLowerCase().includes(q))
  );

  return { articles, faqs };
}

export function findHelpArticle(id: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((a) => a.id === id);
}
