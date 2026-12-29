/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Intelligent Error Explanation Catalog & Matcher.
 *
 * Translates raw runtime errors, HTTP status codes, malformed/HTML API responses,
 * Firebase/Firestore/RTDB failures, and domain policy blocks into plain-language,
 * role-aware explanations answering all 8 required questions:
 *   1. What happened
 *   2. What it means in simple language
 *   3. Why it may have happened (possible causes)
 *   4. Severity
 *   5. Who can fix it
 *   6. What to do next
 *   7. What to avoid
 *   8. How to verify it is fixed
 */

export type HelpAudienceRole =
  | 'PUBLIC'
  | 'STUDENT'
  | 'STAFF'
  | 'INSTITUTION_ADMIN'
  | 'PLATFORM_OWNER'
  | 'PLATFORM_DEVELOPER';

export type ErrorCategory =
  | 'AUTHENTICATION'
  | 'INSTITUTION'
  | 'PEOPLE_AND_IMPORTS'
  | 'HOSTEL_AND_ALLOCATION'
  | 'COMPLAINTS_AND_WORKFLOWS'
  | 'BACKEND_AND_INFRASTRUCTURE';

export type ErrorSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export const ERROR_CATEGORY_LABELS: Record<ErrorCategory, string> = {
  AUTHENTICATION: 'Authentication & Access',
  INSTITUTION: 'Institution & Portal Setup',
  PEOPLE_AND_IMPORTS: 'Student, Staff & Imports',
  HOSTEL_AND_ALLOCATION: 'Hostel, Rooms & Allocation',
  COMPLAINTS_AND_WORKFLOWS: 'Complaints & Workflows',
  BACKEND_AND_INFRASTRUCTURE: 'Backend & Infrastructure',
};

export interface ErrorCatalogEntry {
  id: string;
  title: string;
  category: ErrorCategory;
  severity: ErrorSeverity;
  patterns: string[];
  httpStatuses?: number[];
  errorCodes?: string[];
  whatHappened: string;
  simpleMeaning: string;
  possibleCauses: string[];
  whoCanFix: string[];
  nextSteps: string[];
  developerSteps?: string[];
  whatToAvoid: string[];
  howToVerify: string[];
  technicalNotes?: string;
  relatedDocIds?: string[];
  relatedGlossaryIds?: string[];
}

export interface ErrorInput {
  message?: string;
  code?: string;
  httpStatus?: number;
  contentType?: string;
  format?: string;
  endpoint?: string;
  correlationId?: string;
  localRefId?: string;
  safeSnippet?: string;
  institutionSlug?: string;
}

export interface ExplainedError {
  entryId: string;
  title: string;
  category: ErrorCategory;
  categoryLabel: string;
  severity: ErrorSeverity;
  whatHappened: string;
  simpleMeaning: string;
  possibleCauses: string[];
  whoCanFix: string[];
  nextSteps: string[];
  whatToAvoid: string[];
  howToVerify: string[];
  showTechnicalSection: boolean;
  technicalDetails?: {
    httpStatus?: number;
    errorCode?: string;
    contentType?: string;
    format?: string;
    endpoint?: string;
    correlationId?: string;
    localRefId?: string;
    safeSnippet?: string;
    notes?: string;
  };
  developerSteps?: string[];
  relatedDocIds: string[];
  relatedGlossaryIds: string[];
  matchedSpecifically: boolean;
  rawMessage?: string;
}

export const isTechnicalAudience = (role: HelpAudienceRole): boolean =>
  role === 'PLATFORM_OWNER' || role === 'PLATFORM_DEVELOPER';

export const ERROR_CATALOG: ErrorCatalogEntry[] = [
  // ---------------------------------------------------------------------------
  // INSTITUTION & PORTAL ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'portal-not-found',
    title: 'Institution portal not found or inactive',
    category: 'INSTITUTION',
    severity: 'WARNING',
    patterns: [
      'no active institutional portal found',
      'no institutional portal found',
      'institution portal not found',
      'unknown institution slug',
      'portal not found for',
    ],
    errorCodes: ['INSTITUTION_NOT_FOUND', 'TENANT_NOT_FOUND', 'PORTAL_NOT_FOUND'],
    whatHappened:
      'The platform looked up the institution slug from your URL or login form and could not find an active institution portal matching it.',
    simpleMeaning:
      'Every institution gets its own short URL name called a slug (for example, /i/sit uses the slug "sit"). This error means that slug is either misspelled, not yet approved/activated, suspended, or does not exist in this environment—for example, "demo" is not automatically created as a live institution.',
    possibleCauses: [
      'A typo in the institution slug or outdated bookmark (such as /i/demo instead of your real campus slug).',
      'The institution onboarding request has been submitted but has not yet been approved and activated by the Platform Owner.',
      'The institution is currently in Draft, Suspended, or Archived status.',
      'You are viewing a development or testing database that does not contain that production institution (environments are strictly isolated).',
    ],
    whoCanFix: [
      'End user / Student: verify the exact portal link from your hostel office or browse /institutions.',
      'Institution Admin: check your onboarding status at /request-status.',
      'Platform Owner / Developer: approve, activate, or verify the institution slug inside /dev/institutions (never create fake portals automatically).',
    ],
    nextSteps: [
      'Open the Institutions directory (/institutions) to confirm the exact active portal slug.',
      'Double-check spelling: slugs are lowercase letters, numbers, and hyphens with no spaces.',
      'If your institution applied recently, check /request-status using your reference code.',
      'If you expected a sandbox walkthrough without touching live data, use the Help Center Live Demos tab (/help) instead of visiting /i/demo.',
    ],
    developerSteps: [
      'Verify GET /api/v1/public/institutions/<slug> returns JSON with the active tenant record in the current environment database.',
      'Confirm you are pointing at the intended Firebase project and Firestore database (production vs isolated dev database).',
      'Never auto-create an institution from an unknown URL slug.',
    ],
    whatToAvoid: [
      'Do not repeatedly guess random URL slugs or try logging in with another campus’s slug.',
      'Do not ask developers to auto-create a live "demo" institution in production just to silence this message.',
    ],
    howToVerify: [
      'The institution appears as active on /institutions.',
      'Opening /i/<slug> displays the campus name, notices, and sign-in button.',
    ],
    technicalNotes:
      'Triggered when GET /api/v1/public/institutions/:slug returns 404 or ok:false. Expected behavior for nonexistent or inactive slugs.',
    relatedDocIds: ['guide-public-portal', 'guide-owner-create-institution', 'faq-demo-slug'],
    relatedGlossaryIds: ['institution-slug', 'institution', 'tenant', 'tenant-isolation'],
  },
  {
    id: 'institution-suspended',
    title: 'Institution portal is suspended or archived',
    category: 'INSTITUTION',
    severity: 'ERROR',
    patterns: ['suspended', 'archived', 'tenant disabled', 'portal disabled'],
    errorCodes: ['INSTITUTION_SUSPENDED', 'TENANT_SUSPENDED'],
    whatHappened: 'Access to this institution’s workspace and login portal has been paused by the platform.',
    simpleMeaning:
      'The institution record and historical data are safely preserved, but sign-ins and changes are blocked while the portal is suspended or archived.',
    possibleCauses: [
      'Temporary administrative freeze or maintenance by the Platform Owner.',
      'Contractual, security, or compliance review in progress.',
    ],
    whoCanFix: ['Platform Owner or authorized Platform Staff via /dev/institutions.'],
    nextSteps: [
      'Contact your institution administrator or hostel office for status updates.',
      'Platform Owners can review the audit history and re-activate inside /dev/institutions.',
    ],
    developerSteps: [
      'Inspect tenant lifecycleState inside /dev/institutions and review the audit trail before re-activating.',
    ],
    whatToAvoid: ['Do not create duplicate onboarding requests for the same campus.'],
    howToVerify: ['Institution status reads ACTIVE and /i/<slug>/login displays the sign-in form.'],
    relatedDocIds: ['guide-owner-create-institution'],
    relatedGlossaryIds: ['tenant', 'audit-log'],
  },
  {
    id: 'institution-inactive',
    title: 'Institution portal exists but is not ready yet',
    category: 'INSTITUTION',
    severity: 'WARNING',
    patterns: [
      'not yet active',
      'not activated',
      'run 10-step provisioning',
      'institution is inactive',
      'portal not ready',
      'approved but not active',
    ],
    errorCodes: ['INSTITUTION_INACTIVE', 'TENANT_NOT_ACTIVE'],
    whatHappened:
      'The slug exists in this database, but its lifecycle status is still DRAFT, SUBMITTED, UNDER_REVIEW, APPROVED, or PROVISIONING.',
    simpleMeaning:
      'Approving a request reserves the campus slug — it does not open campus login yet. A Platform Developer/Owner must complete 10-Step Provisioning to make it ACTIVE.',
    possibleCauses: [
      'The onboarding request was approved, but 10-Step Provisioning has not been run yet.',
      'Initial Chief Warden credentials and baseline campus roles have not been initialized.',
    ],
    whoCanFix: ['Platform Owner or Platform Developer inside /dev/institutions.'],
    nextSteps: [
      'Open /dev/institutions, select this campus, and click Run 10-Step Provisioning with the Chief Warden details.',
      'Save the generated Chief Warden credentials and share them securely.',
      'Sign in at /i/<slug>/login using the Chief Warden email and password (not your /dev account).',
    ],
    developerSteps: [
      'Verify GET /api/v1/public/institutions/<slug> returns lifecycleState: "ACTIVE" after provisioning completes.',
    ],
    whatToAvoid: ['Do not weaken Firestore security rules — provisioning controls portal readiness.'],
    howToVerify: ['The campus appears on /institutions and /i/<slug>/login enables Sign In.'],
    relatedDocIds: ['guide-owner-create-institution', 'guide-public-portal'],
    relatedGlossaryIds: ['institution-slug', 'tenant'],
  },
  {
    id: 'account-not-in-institution',
    title: 'Account does not belong to this institution portal',
    category: 'AUTHENTICATION',
    severity: 'WARNING',
    patterns: [
      'does not belong to this institution',
      'account not found in this institution',
      'not in institution',
      'wrong institution portal',
    ],
    errorCodes: ['ACCOUNT_NOT_IN_INSTITUTION', 'WRONG_TENANT'],
    whatHappened:
      'The email or registration number you entered is not registered inside this campus slug.',
    simpleMeaning:
      'Each institution has completely isolated accounts. Platform Developer (/dev) accounts and accounts from other campuses cannot sign in here.',
    possibleCauses: [
      'Trying to use a /dev Platform Owner or Developer account on /i/<slug>/login.',
      'Signing in on the wrong campus slug URL.',
      'The Chief Warden or Hostel Office has not created your campus account yet.',
    ],
    whoCanFix: [
      'Check your campus slug URL, or ask your Chief Warden / Hostel Office to confirm your account email.',
    ],
    nextSteps: [
      'If you are a Platform Developer, sign in at /dev instead of /i/<slug>/login.',
      'Otherwise confirm the exact campus slug and registered institutional email with your hostel office.',
    ],
    whatToAvoid: ['Do not reuse platform operator credentials for student or warden accounts.'],
    howToVerify: ['Signing in at the matching portal (/dev or your campus /i/<slug>/login) opens your dashboard.'],
    relatedDocIds: ['guide-auth-login'],
    relatedGlossaryIds: ['tenant-isolation', 'authentication'],
  },
  {
    id: 'platform-owner-locked',
    title: 'Platform Owner role is permanently locked',
    category: 'AUTHENTICATION',
    severity: 'CRITICAL',
    patterns: [
      'platform_owner_locked',
      'cannot assign platform_owner',
      'cannot grant platform_owner',
      'cannot promote to platform_owner',
    ],
    errorCodes: ['PLATFORM_OWNER_LOCKED'],
    whatHappened:
      'An operation attempted to create, promote, or assign the PLATFORM_OWNER role outside the authoritative ownership transfer flow.',
    simpleMeaning:
      'Only one authoritative Platform Owner exists, locked in the platform/owner security record. Roles, custom claims APIs, and Database Admin cannot mint another owner.',
    possibleCauses: [
      'Calling /api/admin/claims with canonicalRole: "PLATFORM_OWNER".',
      'Attempting to edit a user or operator record into PLATFORM_OWNER through Database Admin.',
    ],
    whoCanFix: ['No secondary admin can override this; only the active Platform Owner can initiate an audited transfer.'],
    nextSteps: [
      'Assign a bounded staff role (such as PLATFORM_ADMIN, PLATFORM_APPROVER, or PLATFORM_AUDITOR) instead.',
      'If ownership truly needs to move, the current active Platform Owner must use the audited ownership transfer flow in /dev/operators.',
    ],
    whatToAvoid: ['Never attempt raw Firestore edits to platform/owner to bypass ownership locking.'],
    howToVerify: ['platform/owner remains unchanged and audit logs record the blocked attempt.'],
    relatedDocIds: ['guide-dev-auth'],
    relatedGlossaryIds: ['authorization', 'audit-log'],
  },
  {
    id: 'platform-owner-protected',
    title: 'Platform Owner account is protected from modification',
    category: 'AUTHENTICATION',
    severity: 'CRITICAL',
    patterns: [
      'platform_owner_protected',
      'cannot modify platform owner',
      'cannot suspend platform owner',
      'cannot demote platform owner',
      'protected owner',
    ],
    errorCodes: ['PLATFORM_OWNER_PROTECTED'],
    whatHappened:
      'Another role or admin attempted to suspend, revoke, delete, demote, or alter the permissions/claims of the active Platform Owner.',
    simpleMeaning:
      'This is an intentional security lock. No Platform Admin, Developer, Approver, Auditor, Institution Admin, or Student can lock out or take over the Platform Owner.',
    possibleCauses: [
      'Trying to suspend or remove the Platform Owner from /dev/operators.',
      'Trying to overwrite custom claims for the UID stored in platform/owner.',
    ],
    whoCanFix: ['Intentional protection — no override exists for other roles.'],
    nextSteps: [
      'Manage other operator accounts normally inside /dev/operators.',
      'If the Platform Owner needs to step down, the owner must personally run the audited ownership transfer.',
    ],
    whatToAvoid: ['Do not try lowering security rules or calling claims endpoints to modify the owner UID.'],
    howToVerify: ['The Platform Owner retains full active access and the audit ledger captures the denied request.'],
    relatedDocIds: ['guide-dev-auth'],
    relatedGlossaryIds: ['authorization', 'audit-log'],
  },

  // ---------------------------------------------------------------------------
  // BACKEND, JSON, HTML & INFRASTRUCTURE ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'json-parse-html-fallback',
    title: 'Server returned HTML or plain text instead of JSON',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'ERROR',
    patterns: [
      'unexpected token',
      'is not valid json',
      'unexpected html response',
      'unexpected text response',
      'invalid json response',
      'the page c',
      '<!doctype html',
      'syntaxerror: json',
    ],
    errorCodes: [
      'INVALID_JSON_RESPONSE',
      'UNEXPECTED_HTML_RESPONSE',
      'UNEXPECTED_TEXT_RESPONSE',
      'ROUTE_NOT_FOUND_TEXT',
    ],
    whatHappened:
      'The browser called a backend API endpoint expecting structured JSON data, but received an HTML webpage or plain-text message (such as "The page could not be found") instead.',
    simpleMeaning:
      'Think of asking a kitchen for a printed receipt and getting handed a blank poster instead. The request never reached a working JSON API handler—or the server crashed and returned a generic web/text error page.',
    possibleCauses: [
      'The frontend called an API endpoint path that does not exist or was misspelled on the server.',
      'A hosting rewrite/fallback rule (e.g., vercel.json) sent an /api/* request to the frontend HTML or a plain-text 404 handler.',
      'The deployment is stale or split between a newer frontend and an older backend.',
      'A serverless function threw an unhandled error or timed out before sending JSON.',
    ],
    whoCanFix: [
      'Normal user / Student / Staff: refresh the page once; if it repeats, report the reference ID to your administrator.',
      'Platform Developer / Owner: inspect routing, Vercel rewrites, API handler registration, and serverless logs.',
    ],
    nextSteps: [
      'Wait a few seconds and refresh the page (hard refresh: Ctrl+Shift+R or Cmd+Shift+R) to rule out a stale browser tab.',
      'Copy the safe reference ID and page address shown in the error details.',
      'Open the Help Center System Status / Troubleshooter tab to run a read-only check on /api/health.',
    ],
    developerSteps: [
      'Inspect the failing /api/* URL in browser DevTools → Network and check HTTP Status and Content-Type.',
      'Verify vercel.json routes /api/* to consolidated serverless handlers under api/ before any SPA fallback rewrite.',
      'Confirm the endpoint exists in the deployed Vercel function bundle (and total functions stay <= 12 on Hobby plan).',
      'Check server logs for the Correlation ID or unhandled startup exceptions (missing env vars or Admin init crash).',
    ],
    whatToAvoid: [
      'Do not repeatedly click Save/Submit—you may trigger duplicate actions if the server actually processed the request before failing.',
      'Do not try to "fix" this by disabling JSON validation or adding fake mock responses.',
    ],
    howToVerify: [
      'Opening the API endpoint returns Content-Type: application/json and valid JSON with the expected status code.',
      'The page action completes cleanly without parse errors in the browser console.',
    ],
    technicalNotes:
      'Classic cause of `Unexpected token \'T\', "The page c"... is not valid JSON` when a platform returns plain-text 404 ("The page could not be found") to a raw `res.json()` call.',
    relatedDocIds: ['guide-dev-api-errors', 'faq-json-error'],
    relatedGlossaryIds: ['json', 'content-type', 'api', 'endpoint', 'serverless-function'],
  },
  {
    id: 'css-mime-type',
    title: 'Stylesheet blocked due to wrong MIME type (text/plain)',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'ERROR',
    patterns: [
      'refused to apply style',
      'mime type',
      'text/plain',
      'not a supported stylesheet',
    ],
    whatHappened:
      'The browser requested a compiled CSS file under /assets/*.css, but the server responded with text/plain (often a 404 fallback) instead of text/css.',
    simpleMeaning:
      'The page looks unstyled or broken because the browser refused to load a stylesheet that did not arrive labeled as CSS.',
    possibleCauses: [
      'A deployment updated asset filename hashes while the browser still had an older cached index.html.',
      'A hosting rewrite rule intercepted /assets/* instead of serving built files directly from dist/assets/.',
      'A failed or partial build left HTML referencing a missing CSS asset.',
    ],
    whoCanFix: [
      'End user: perform a hard refresh to fetch the latest page HTML.',
      'Platform Developer: inspect vercel.json rewrites, dist/assets/, and the live deployment response headers.',
    ],
    nextSteps: [
      'Perform a hard refresh (Ctrl+Shift+R on Windows/Linux, Cmd+Shift+R on Mac).',
      'If it still appears, check whether the CSS URL returns 200 with Content-Type: text/css.',
    ],
    developerSteps: [
      'Ensure static /assets/* files are served directly before any SPA rewrite rule in vercel.json.',
      'Verify npm run build outputs the referenced CSS hash into dist/assets/ and matches dist/index.html.',
      'Confirm no Express/API middleware intercepts /assets/* requests.',
    ],
    whatToAvoid: ['Do not disable browser MIME checking or hardcode old hashed asset filenames.'],
    howToVerify: [
      'Network tab shows /assets/index-*.css returning HTTP 200 with Content-Type: text/css.',
    ],
    relatedDocIds: ['guide-dev-deployment'],
    relatedGlossaryIds: ['content-type', 'deployment', 'frontend'],
  },
  {
    id: 'http-500-server',
    title: 'Unexpected server error (HTTP 500)',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'CRITICAL',
    patterns: ['unexpected server error', 'internal server error', 'http 500', 'status 500'],
    httpStatuses: [500],
    errorCodes: ['INTERNAL_SERVER_ERROR', 'HTTP_500'],
    whatHappened:
      'The backend encountered an unexpected problem while handling your request and safely stopped before exposing private details.',
    simpleMeaning:
      'This is a server-side failure—not caused by your password or clicking the wrong button. DORMEX gives you a Reference / Correlation ID so developers can look up the exact cause in logs.',
    possibleCauses: [
      'Unhandled exception inside an API handler or domain transaction.',
      'Missing or invalid server-side environment variable or Firebase Admin credentials.',
      'Database connectivity failure or rejected write inside a transaction.',
      'Code mismatch between frontend payload format and backend expectations.',
    ],
    whoCanFix: [
      'Platform Developer / Owner using server logs and the Correlation ID.',
      'Users can safely retry once after a short pause or report the Correlation ID.',
    ],
    nextSteps: [
      'Record the Correlation ID (e.g., req_...) shown on screen.',
      'Wait briefly and retry once if the action is safe to repeat (reading a page).',
      'Use "Report Issue" to generate a redacted diagnostic summary with the Correlation ID.',
    ],
    developerSteps: [
      'Search server/Vercel logs for the exact Correlation ID (req_...).',
      'Verify GET /api/health and confirm Firebase Admin initializes against the intended environment project.',
      'Confirm required environment variables are configured in Vercel without mixing dev and production configs.',
    ],
    whatToAvoid: [
      'Do not expose raw stack traces, private keys, or database credentials to end users.',
      'Do not blindly retry write operations (allocations, approvals, deletes) until you confirm whether they saved.',
    ],
    howToVerify: [
      'The failing endpoint returns HTTP 200 (or an intentional 4xx validation response) with ok: true/expected JSON.',
    ],
    relatedDocIds: ['guide-dev-api-errors', 'faq-500-error'],
    relatedGlossaryIds: ['correlation-id', 'http-status', 'backend', 'environment-variable'],
  },
  {
    id: 'http-502-503-504',
    title: 'Service temporarily unavailable or timed out (HTTP 502 / 503 / 504)',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'ERROR',
    patterns: [
      'bad gateway',
      'service unavailable',
      'gateway timeout',
      'timed out',
      'request_timeout',
    ],
    httpStatuses: [502, 503, 504],
    errorCodes: ['REQUEST_TIMEOUT', 'HTTP_502', 'HTTP_503', 'HTTP_504'],
    whatHappened:
      'The backend took too long to reply or was temporarily unreachable while starting up.',
    simpleMeaning:
      'Serverless functions occasionally pause briefly during cold starts, traffic spikes, or upstream database delays.',
    possibleCauses: [
      'Serverless function cold start or Vercel execution timeout.',
      'Temporary Firebase/Firestore latency or network interruption.',
      'Deployment currently rolling out.',
    ],
    whoCanFix: ['Usually resolves automatically; Platform Developer investigates if persistent.'],
    nextSteps: [
      'Wait 10–20 seconds and retry the request once.',
      'Check the System Status check in Help Center (/help).',
    ],
    developerSteps: [
      'Check Vercel function duration limits and optimize heavy queries or unbounded collection scans.',
      'Confirm external SDK calls avoid long blocking retries inside serverless requests.',
    ],
    whatToAvoid: ['Do not spam the refresh button or re-submit forms repeatedly.'],
    howToVerify: ['GET /api/health responds cleanly within normal latency.'],
    relatedDocIds: ['guide-dev-deployment'],
    relatedGlossaryIds: ['serverless-function', 'deployment', 'http-status'],
  },
  {
    id: 'http-429-rate-limit',
    title: 'Too many requests (HTTP 429 — Rate Limited)',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'WARNING',
    patterns: ['too many requests', 'rate limit', 'quota exceeded', 'http 429'],
    httpStatuses: [429],
    errorCodes: ['RATE_LIMITED', 'HTTP_429', 'RESOURCE_EXHAUSTED'],
    whatHappened:
      'Too many requests were sent in a short time window, so protection limits temporarily paused additional calls.',
    simpleMeaning:
      'The platform slows down rapid bursts of requests to stay secure and within hosting/database limits.',
    possibleCauses: [
      'Rapid repeated login attempts or form clicks.',
      'A browser tab polling aggressively or a stuck retry loop.',
      'Shared campus Wi-Fi network reaching a burst limit.',
    ],
    whoCanFix: ['Wait briefly for the window to reset; Developers check client polling loops.'],
    nextSteps: [
      'Pause for 30–60 seconds before trying again.',
      'Close duplicate tabs that may be refreshing continuously.',
    ],
    developerSteps: [
      'Audit useEffect hooks for missing dependencies or accidental tight fetch loops.',
      'Verify serverless read counts and Firebase Spark/Vercel free-tier usage.',
    ],
    whatToAvoid: ['Do not refresh repeatedly while rate-limited—that extends the pause.'],
    howToVerify: ['A single request succeeds after waiting briefly.'],
    relatedDocIds: ['guide-dev-api-errors'],
    relatedGlossaryIds: ['rate-limiting', 'http-status'],
  },
  {
    id: 'network-offline',
    title: 'Network error or unable to reach server',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'ERROR',
    patterns: [
      'failed to fetch',
      'networkerror',
      'load failed',
      'unable to reach',
      'unable to load institution details',
      'offline',
      'err_network',
    ],
    errorCodes: ['NETWORK_ERROR'],
    whatHappened:
      'Your browser could not establish a connection to the DORMEX backend.',
    simpleMeaning:
      'The request never received any HTTP reply—either your device lost internet access, a firewall/extension blocked the call, or the deployment URL is unreachable.',
    possibleCauses: [
      'Offline device or unstable campus/mobile Wi-Fi.',
      'Browser privacy extension, VPN, or campus proxy blocking requests.',
      'Incorrect deployment URL or temporarily offline preview environment.',
    ],
    whoCanFix: ['User checks internet/VPN; Developer confirms live deployment URL.'],
    nextSteps: [
      'Verify you can load other websites and check your Wi-Fi or mobile connection.',
      'Confirm the address bar shows the intended portal URL.',
      'Retry once connectivity stabilizes.',
    ],
    whatToAvoid: ['Do not clear your browser cache while offline—you may lose unsaved form entries.'],
    howToVerify: ['Running the System Status check in Help Center confirms /api/health returns OK.'],
    relatedDocIds: ['guide-dev-deployment'],
    relatedGlossaryIds: ['api', 'deployment', 'frontend', 'backend'],
  },
  {
    id: 'firestore-invalid-path-or-field',
    title: 'Firestore rejected an invalid document path or field value',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'ERROR',
    patterns: [
      'firestore rejected an invalid',
      'invalid document path',
      'invalid field value',
      'undefined as a firestore value',
      'odd number of segments',
    ],
    errorCodes: ['FIRESTORE_INVALID_ARGUMENT', 'INVALID_DOCUMENT_PATH'],
    whatHappened:
      'A database write was rejected because a document path or one of its data fields violated Firestore rules.',
    simpleMeaning:
      'Firestore is strict about structure: document paths must alternate collection/document segments, and fields cannot contain `undefined` values or forbidden characters.',
    possibleCauses: [
      'An empty or malformed ID (such as slashes `/` or blank strings) passed into a document path.',
      'An optional form field left as `undefined` instead of omitted or `null`.',
      'Invalid nested array or unsupported data type sent to Firestore.',
    ],
    whoCanFix: ['Platform Developer (input validation & payload sanitization).'],
    nextSteps: [
      'Copy the Reference ID shown with the error.',
      'Check that no form fields contain stray slashes or unexpected symbols, then escalate to your developer.',
    ],
    developerSteps: [
      'Inspect the failing write path to verify even-segment collection/document structure and non-empty IDs.',
      'Strip `undefined` keys before calling Firestore `.set()` / `.update()`, and verify the target Firestore database ID matches the environment.',
    ],
    whatToAvoid: ['Do not bypass server validation or manually patch raw production records without an audit reason.'],
    howToVerify: ['The operation saves cleanly and reads back identically after refreshing.'],
    relatedDocIds: ['guide-dev-firebase-architecture'],
    relatedGlossaryIds: ['firestore', 'database-document', 'collection'],
  },
  {
    id: 'rtdb-or-firebase-config',
    title: 'Firebase / RTDB / Admin SDK initialization issue',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'CRITICAL',
    patterns: [
      'firebase admin',
      'missing environment variable',
      'database url',
      'rtdb',
      'realtime database',
      'project mismatch',
      'wrong firebase project',
      'invalid credential',
    ],
    errorCodes: [
      'FIREBASE_ADMIN_INIT_FAILED',
      'CONFIG_MISSING',
      'PROJECT_MISMATCH',
      'RTDB_UNAVAILABLE',
    ],
    whatHappened:
      'The backend or client could not connect cleanly to the expected Firebase project or database.',
    simpleMeaning:
      'DORMEX keeps production and development environments strictly separated. If required environment variables are missing or mismatched between frontend and backend, Firebase refuses to initialize or reject tokens.',
    possibleCauses: [
      'Missing server-side Firebase Admin credentials or database URL in deployment settings.',
      'Client Firebase project ID does not match the backend Firebase Admin project ID.',
      'RTDB URL missing or security rules blocking the path (separate from Firestore rules).',
    ],
    whoCanFix: ['Platform Developer / Owner with deployment environment access.'],
    nextSteps: [
      'End users: note the reference ID and notify your platform administrator.',
      'Developers: run read-only diagnostics on /api/firebase-config and compare environment variables.',
    ],
    developerSteps: [
      'Confirm production Vercel exclusively targets Firebase project `dormex-sit` and Firestore database `(default)`.',
      'Confirm AI Studio dev uses its isolated applet-bound project and named database—never mix credentials or ID tokens across projects.',
      'Verify server credentials are stored only in server env vars, never in `VITE_*` browser variables.',
      'Check RTDB URL and `database.rules.json` independently from `firestore.rules`.',
    ],
    whatToAvoid: [
      'Never commit private keys or service account JSON files into git or frontend code.',
      'Never silently fall back from a missing production database to a development database.',
    ],
    howToVerify: [
      'Both `/api/health` and `/api/firebase-config` succeed with the expected non-secret project identifier.',
    ],
    relatedDocIds: ['guide-dev-firebase-architecture', 'guide-dev-deployment'],
    relatedGlossaryIds: [
      'environment-variable',
      'admin-sdk',
      'firebase-client-sdk',
      'firestore',
      'rtdb',
    ],
  },
  {
    id: 'http-404-endpoint',
    title: 'Requested page or API endpoint not found (HTTP 404)',
    category: 'BACKEND_AND_INFRASTRUCTURE',
    severity: 'WARNING',
    patterns: ['not found', 'route not found', 'no page exists', 'http 404'],
    httpStatuses: [404],
    errorCodes: ['NOT_FOUND', 'ROUTE_NOT_FOUND', 'HTTP_404'],
    whatHappened: 'The requested page path or API endpoint does not exist on this deployment.',
    simpleMeaning:
      'Think of dialing an extension that is not assigned. Either the link has a typo, the item was removed, or the backend route is not deployed.',
    possibleCauses: [
      'Typo or outdated link in a bookmark.',
      'Item (record, request, or institution slug) does not exist in this environment.',
      'Missing API route handler on the deployed server version.',
    ],
    whoCanFix: ['User checks link; Developer verifies route registry or API endpoint deployment.'],
    nextSteps: [
      'Use the navigation links to return to a verified page (/institutions, /app, or /help).',
      'Confirm the address matches an active route in your role’s workspace.',
    ],
    developerSteps: [
      'Verify the frontend route exists in `src/navigation/routeRegistry.ts` and the API path is wired in the consolidated Vercel handlers.',
    ],
    whatToAvoid: ['Do not ignore repeated 404s on `/api/*` paths—they indicate broken feature wiring.'],
    howToVerify: ['Navigating to the corrected link or endpoint returns HTTP 200.'],
    relatedDocIds: ['guide-dev-api-errors'],
    relatedGlossaryIds: ['endpoint', 'api', 'http-status'],
  },

  // ---------------------------------------------------------------------------
  // AUTHENTICATION & AUTHORIZATION ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'http-401-unauthenticated',
    title: 'Sign-in required or session expired (HTTP 401)',
    category: 'AUTHENTICATION',
    severity: 'WARNING',
    patterns: [
      'unauthorized',
      'authentication required',
      'session expired',
      'not authenticated',
      'invalid credentials',
      'missing or malformed token',
      'invalid id token',
      'verifyidtoken',
      'http 401',
    ],
    httpStatuses: [401],
    errorCodes: [
      'UNAUTHENTICATED',
      'UNAUTHORIZED',
      'SESSION_EXPIRED',
      'INVALID_CREDENTIALS',
      'INVALID_TOKEN',
      'HTTP_401',
    ],
    whatHappened:
      'The server could not verify a valid active session or credential for this request.',
    simpleMeaning:
      'Either you need to sign in again, your session timed out, or the credentials/token provided were incorrect.',
    possibleCauses: [
      'Your sign-in session expired after inactivity or signing out in another tab.',
      'Incorrect institution slug, email/registration number, or password.',
      'Cookies blocked by strict browser privacy settings.',
      'For developer ownership checks: missing or expired Firebase ID token or mismatched Firebase project.',
    ],
    whoCanFix: ['User signs in again; Developer checks cookie/token configuration if sign-in immediately fails.'],
    nextSteps: [
      'Sign in again via /login (or your institution’s /i/<slug> sign-in button).',
      'Verify you selected the correct institution slug and email/registration number.',
      'Ensure cookies are enabled for this site.',
    ],
    developerSteps: [
      'Verify `HttpOnly` session cookie forwarding (`credentials: "include"`).',
      'For Bearer token routes, confirm `currentUser.getIdToken(true)` is issued by the same Firebase project as Firebase Admin SDK.',
    ],
    whatToAvoid: [
      'Do not store ID tokens or passwords in localStorage or share credentials in chat/screenshots.',
    ],
    howToVerify: ['Signing in redirects cleanly into your role workspace and subsequent requests return HTTP 200.'],
    relatedDocIds: ['guide-auth-login', 'guide-dev-auth'],
    relatedGlossaryIds: ['authentication', 'session', 'id-token', 'admin-sdk'],
  },
  {
    id: 'http-403-forbidden',
    title: 'Permission denied or CSRF verification failed (HTTP 403)',
    category: 'AUTHENTICATION',
    severity: 'ERROR',
    patterns: [
      'forbidden',
      'permission denied',
      'access denied',
      'insufficient permission',
      'csrf',
      'tenant isolation',
      'missing-or-insufficient-permissions',
      'http 403',
    ],
    httpStatuses: [403],
    errorCodes: [
      'FORBIDDEN',
      'PERMISSION_DENIED',
      'CSRF_INVALID',
      'TENANT_ISOLATION_VIOLATION',
      'HTTP_403',
    ],
    whatHappened:
      'You are signed in, but your account role, institution scope, or request security token does not permit this action.',
    simpleMeaning:
      'Authentication asks "Who are you?"—you passed that. Authorization asks "Are you allowed to do this?"—the server safely blocked the action.',
    possibleCauses: [
      'Your role does not include permission for this feature (for example, a student opening Chief Warden settings).',
      'Attempting to view or modify a record belonging to a different institution (blocked by tenant isolation).',
      'Outdated CSRF security token after refreshing/signing in from another tab.',
      'Firestore/RTDB security rules denied a direct client read or write.',
    ],
    whoCanFix: [
      'Institution Admin / Chief Warden can verify institutional role assignments.',
      'Platform Owner / Developer can verify platform-level permissions and security rules.',
    ],
    nextSteps: [
      'Refresh the page once if you recently switched tabs or signed in again (refreshes the CSRF token).',
      'Confirm you are signed in to the right account and institution.',
      'If you legitimately need access, ask your Chief Warden or Platform Owner to review your role permissions.',
    ],
    developerSteps: [
      'Check `X-CSRF-Token` header on mutating requests and inspect role permissions in `PERMISSION_REGISTRY`.',
      'Confirm `firestore.rules` / `database.rules.json` rules match the intended tenant scope—never weaken rules to bypass 403s.',
    ],
    whatToAvoid: [
      'Do not weaken security rules, remove permission checks, or give students admin privileges to bypass this error.',
    ],
    howToVerify: [
      'After refreshing or receiving the proper role assignment, the authorized action completes cleanly.',
    ],
    relatedDocIds: ['guide-auth-login', 'guide-dev-auth'],
    relatedGlossaryIds: ['authorization', 'tenant-isolation', 'security-rules'],
  },
  {
    id: 'ownership-already-claimed',
    title: 'Platform ownership already claimed',
    category: 'AUTHENTICATION',
    severity: 'INFO',
    patterns: ['already claimed', 'ownership already', 'bootstrap already completed'],
    errorCodes: ['OWNERSHIP_ALREADY_CLAIMED', 'BOOTSTRAP_LOCKED'],
    whatHappened:
      'One-time Platform Ownership setup has already been completed, so claiming ownership again is permanently blocked.',
    simpleMeaning:
      'This is an intentional security safeguard. Once the Platform Owner account is bound, nobody else can take over the platform through the initial setup screen.',
    possibleCauses: [
      'You or another authorized owner already completed initial setup.',
      'Attempting to revisit an old setup step after ownership succeeded.',
    ],
    whoCanFix: ['Existing Platform Owner signs in normally to /dev.'],
    nextSteps: [
      'Go to the normal Developer Sign-In page (/dev) and sign in with the verified Platform Owner account.',
      'Additional platform staff must be invited/provisioned by the Platform Owner inside /dev/operators.',
    ],
    whatToAvoid: ['Do not try resetting or deleting ownership security ledgers in the database.'],
    howToVerify: ['Signing in with the owner account opens the Developer Control Plane.'],
    relatedDocIds: ['guide-owner-create-institution'],
    relatedGlossaryIds: ['authentication', 'authorization', 'audit-log'],
  },

  // ---------------------------------------------------------------------------
  // PEOPLE, IMPORTS & VALIDATION ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'http-400-422-validation',
    title: 'Invalid or incomplete input (HTTP 400 / 422)',
    category: 'PEOPLE_AND_IMPORTS',
    severity: 'WARNING',
    patterns: [
      'validation',
      'invalid input',
      'required field',
      'missing required',
      'malformed',
      'invalid email',
      'csv',
      'column',
      'header',
      'bad request',
      'unprocessable',
    ],
    httpStatuses: [400, 422],
    errorCodes: ['VALIDATION_ERROR', 'INVALID_INPUT', 'BAD_REQUEST', 'HTTP_400', 'HTTP_422'],
    whatHappened:
      'The server rejected the submission because one or more required fields were missing, formatted incorrectly, or violated domain rules.',
    simpleMeaning:
      'Nothing was damaged—the form or import stopped early so bad or incomplete data would not enter your institution’s records.',
    possibleCauses: [
      'Blank required field (name, institution slug, email, registration number, or reason).',
      'CSV/JSON import missing required columns, containing extra stray commas, or invalid email formats.',
      'Password or code shorter than minimum security length.',
      'Invalid date range or negative seat/capacity number.',
    ],
    whoCanFix: ['The person submitting the form or preparing the import file.'],
    nextSteps: [
      'Read the specific field message and correct the highlighted value.',
      'For student imports, check that every row has valid required fields, no blank lines, and consistent column headers.',
      'Validate a small test batch of 2–3 rows before importing a large roster.',
    ],
    whatToAvoid: [
      'Do not include real passwords in plain spreadsheets unless using the institution’s approved secure provisioning flow.',
    ],
    howToVerify: ['Submitting the corrected data succeeds with a confirmation message.'],
    relatedDocIds: ['guide-admin-csv-import', 'faq-csv-import'],
    relatedGlossaryIds: ['api', 'json', 'http-status'],
  },
  {
    id: 'http-409-conflict-generic',
    title: 'Duplicate or conflicting record (HTTP 409)',
    category: 'PEOPLE_AND_IMPORTS',
    severity: 'WARNING',
    patterns: ['already exists', 'duplicate', 'conflict', 'version mismatch', 'stale revision'],
    httpStatuses: [409],
    errorCodes: ['CONFLICT', 'DUPLICATE_RECORD', 'VERSION_CONFLICT', 'HTTP_409'],
    whatHappened:
      'The change conflicts with existing data—either a matching record already exists or someone else updated it first.',
    simpleMeaning:
      'Think of two people trying to register the same roll number or save two conflicting edits to the same form at once.',
    possibleCauses: [
      'A student, staff member, or institution with that same email, registration number, or slug already exists.',
      'Another admin published or edited the record while your tab was open.',
    ],
    whoCanFix: ['The person submitting the change (refresh or adjust the duplicate value).'],
    nextSteps: [
      'Refresh the table to view the latest saved state.',
      'Search for the existing email, registration number, or slug before creating a new entry.',
    ],
    whatToAvoid: ['Do not ignore duplicate warnings or try creating slightly misspelled duplicate records.'],
    howToVerify: ['Each student, staff member, and institution slug appears exactly once with accurate details.'],
    relatedDocIds: ['guide-admin-csv-import'],
    relatedGlossaryIds: ['database-document', 'collection', 'http-status'],
  },

  // ---------------------------------------------------------------------------
  // HOSTEL, ROOM & ALLOCATION ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'active-occupancy-conflict',
    title: 'Active occupancy protects occupied beds, rooms, or buildings',
    category: 'HOSTEL_AND_ALLOCATION',
    severity: 'ERROR',
    patterns: [
      'active_occupancy_conflict',
      'occupied bed',
      'occupied seat',
      'occupied room',
      'reduce capacity below occupied',
      'cannot delete occupied',
    ],
    errorCodes: ['ACTIVE_OCCUPANCY_CONFLICT', 'CAPACITY_BELOW_OCCUPANCY'],
    whatHappened:
      'You attempted to delete a building/room/seat or lower a room’s capacity below the number of students currently occupying it.',
    simpleMeaning:
      'DORMEX enforces allocation protection so students are never accidentally left without a bed by a floor-plan edit or deletion.',
    possibleCauses: [
      'A room has 3 occupied beds and a draft revision lowers capacity to 2.',
      'Trying to deactivate or remove a room/wing/building while active residents are still assigned.',
    ],
    whoCanFix: ['Chief Warden / Authorized Admin by reassigning affected residents first.'],
    nextSteps: [
      'Inspect which residents are currently assigned to the affected beds/rooms.',
      'Attach an authorized reassignment plan (`REASSIGN_TO_SEAT`) or vacate/transfer those beds before publishing the revision.',
      'Follow the full draft → validate → review → approve → publish lifecycle.',
    ],
    whatToAvoid: ['Do not attempt direct database deletions to bypass occupancy protection.'],
    howToVerify: ['Re-running revision validation shows zero blocking occupancy impacts before publishing.'],
    relatedDocIds: ['guide-admin-hostel-allocation', 'faq-delete-room-occupied'],
    relatedGlossaryIds: ['audit-log', 'authorization', 'firestore'],
  },
  {
    id: 'allocation-priority-window',
    title: 'Allocation cycle 20 / 15 / 5 capacity or priority window limit',
    category: 'HOSTEL_AND_ALLOCATION',
    severity: 'WARNING',
    patterns: [
      'priority window',
      'reserved priority',
      'standard pool',
      'allocation cycle',
      'quota',
      '15',
      'cycle capacity',
    ],
    errorCodes: ['PRIORITY_WINDOW_PROTECTED', 'ALLOCATION_CYCLE_FULL', 'POOL_EXHAUSTED'],
    whatHappened:
      'The allocation request could not proceed because the protected pool or total cycle limit has been reached.',
    simpleMeaning:
      'By rule, an allocation cycle reserves 20 total admissions split into 15 Standard (75%) and 5 Priority (25%). While the priority window is open, standard applicants cannot take the 5 protected priority places.',
    possibleCauses: [
      'All 15 standard places are filled while the priority window is still open.',
      'Total admissions for the cycle already reached 20 (even if the physical building has extra cots).',
    ],
    whoCanFix: ['Chief Warden / Allocation Administrator manages priority window closure and cycle limits.'],
    nextSteps: [
      'Check the current cycle counts (Standard used vs 15, Priority used vs 5, Priority Window Open/Closed).',
      'Only close the priority window once authorized so unused priority places release safely into the general pool without exceeding 20.',
    ],
    whatToAvoid: [
      'Do not confuse total physical cot count in a building with the cycle’s admission limit.',
    ],
    howToVerify: ['Cycle admissions always satisfy: Standard + Priority <= 20, and unused priority slots release only after window closure.'],
    relatedDocIds: ['guide-admin-hostel-allocation', 'faq-20-15-5'],
    relatedGlossaryIds: ['authorization', 'audit-log'],
  },

  // ---------------------------------------------------------------------------
  // COMPLAINTS & WORKFLOW ERRORS
  // ---------------------------------------------------------------------------
  {
    id: 'workflow-transition-invalid',
    title: 'Invalid complaint or approval lifecycle transition',
    category: 'COMPLAINTS_AND_WORKFLOWS',
    severity: 'WARNING',
    patterns: [
      'invalid transition',
      'lifecycle',
      'cannot approve',
      'already published',
      'cannot withdraw',
      'audit reason required',
      'mandatory reason',
      'complaint',
    ],
    errorCodes: ['INVALID_TRANSITION', 'REASON_REQUIRED', 'REVISION_LOCKED'],
    whatHappened:
      'The action was blocked because the item is not in the right workflow stage or is missing a mandatory audit reason.',
    simpleMeaning:
      'Workflows follow ordered steps (for example, Draft → Validating → Submitted → Under Review → Approved → Published). You cannot jump straight from Draft to Published or skip an approval reason.',
    possibleCauses: [
      'Attempting to approve an item that has not been submitted yet.',
      'Leaving the mandatory audit reason box blank during approval, rejection, or sensitive database actions.',
      'Another reviewer already approved, rejected, or closed the request.',
    ],
    whoCanFix: ['Submitter completes the prior step; Reviewer provides a reason and refreshes status.'],
    nextSteps: [
      'Refresh the request/complaint to check its current status.',
      'Enter a clear, factual reason when prompted.',
      'Follow the exact next permitted action button for the current stage.',
    ],
    whatToAvoid: ['Do not enter placeholder text like "asdf" in mandatory audit reasons—audits record them permanently.'],
    howToVerify: ['The status updates to the next stage and an audit log entry records who acted and why.'],
    relatedDocIds: ['guide-student-complaints', 'guide-admin-hostel-allocation'],
    relatedGlossaryIds: ['audit-log', 'authorization'],
  },
];

function scoreEntry(entry: ErrorCatalogEntry, input: ErrorInput): number {
  const combinedText = [input.message || '', input.code || '', input.safeSnippet || '']
    .join(' ')
    .toLowerCase();
  let score = 0;

  // Format-specific direct match for HTML/text/invalid JSON responses
  if (
    entry.id === 'json-parse-html-fallback' &&
    (input.format === 'html' || input.format === 'text' || input.format === 'invalid-json')
  ) {
    score += 45;
  }

  if (input.code && entry.errorCodes?.length) {
    const upperCode = input.code.toUpperCase();
    if (entry.errorCodes.some((c) => c.toUpperCase() === upperCode)) {
      score += 60;
    }
  }

  for (const pat of entry.patterns) {
    const p = pat.toLowerCase();
    if (p.length >= 3 && combinedText.includes(p)) {
      // Longer, more specific patterns score higher
      score += p.length >= 16 ? 40 : p.length >= 8 ? 22 : 8;
    }
  }

  if (input.httpStatus && entry.httpStatuses?.includes(input.httpStatus)) {
    score += 25;
  }

  return score;
}

export function explainError(
  input: ErrorInput,
  role: HelpAudienceRole = 'PUBLIC'
): ExplainedError {
  const tech = isTechnicalAudience(role);

  let bestEntry: ErrorCatalogEntry | null = null;
  let bestScore = 0;
  for (const entry of ERROR_CATALOG) {
    const s = scoreEntry(entry, input);
    if (s > bestScore) {
      bestScore = s;
      bestEntry = entry;
    }
  }

  if (!bestEntry || bestScore < 8) {
    const slugHint = input.institutionSlug ? ` (institution slug: "${input.institutionSlug}")` : '';
    return {
      entryId: 'general-unexpected-error',
      title: input.httpStatus
        ? `Request could not be completed (HTTP ${input.httpStatus})`
        : 'Unexpected application error',
      category: 'BACKEND_AND_INFRASTRUCTURE',
      categoryLabel: ERROR_CATEGORY_LABELS.BACKEND_AND_INFRASTRUCTURE,
      severity: input.httpStatus && input.httpStatus >= 500 ? 'CRITICAL' : 'ERROR',
      whatHappened: input.message
        ? `The action stopped with this message${slugHint}: "${input.message}"`
        : 'An unexpected error interrupted your request.',
      simpleMeaning:
        'This specific message does not match a known quick-fix pattern yet, so we avoided guessing the cause.',
      possibleCauses: [
        'A temporary connection issue or expired sign-in session.',
        'A validation rule or backend condition that needs a closer look.',
        'An unexpected server error that requires checking logs with the reference ID.',
      ],
      whoCanFix: [
        'Retry once if safe; otherwise share the redacted summary with your Institution Admin or Platform Developer.',
      ],
      nextSteps: [
        'Note what action you took right before this error appeared.',
        'Run the System Status check in Help Center (/help) to verify whether the backend is reachable.',
        'If it keeps happening, use "Report Issue" to generate a safe diagnostic summary.',
      ],
      whatToAvoid: [
        'Do not share passwords, verification codes, or browser cookies when asking for help.',
      ],
      howToVerify: [
        'Repeating the action completes normally without showing the error message.',
      ],
      showTechnicalSection: tech || Boolean(input.correlationId || input.localRefId || input.httpStatus),
      technicalDetails: {
        httpStatus: input.httpStatus || undefined,
        errorCode: input.code || undefined,
        contentType: tech ? input.contentType : undefined,
        format: tech ? input.format : undefined,
        endpoint: tech ? input.endpoint : undefined,
        correlationId: input.correlationId,
        localRefId: input.localRefId,
        safeSnippet: tech ? input.safeSnippet : undefined,
      },
      developerSteps: tech
        ? [
            'Check server logs for the Correlation ID or inspect the failing Network request in DevTools.',
            'Verify whether the endpoint returns valid JSON with the expected HTTP status and Content-Type.',
          ]
        : undefined,
      relatedDocIds: ['guide-dev-api-errors'],
      relatedGlossaryIds: ['correlation-id', 'http-status', 'api'],
      matchedSpecifically: false,
      rawMessage: input.message,
    };
  }

  // Personalize slug message when available
  let whatHappened = bestEntry.whatHappened;
  if (bestEntry.id === 'portal-not-found') {
    const quotedSlug =
      input.institutionSlug ||
      input.message?.match(/['"“]([a-z0-9-]+)['"”]/i)?.[1];
    if (quotedSlug) {
      whatHappened = `No active institutional portal was found for the slug "${quotedSlug}".`;
    }
  }

  return {
    entryId: bestEntry.id,
    title: bestEntry.title,
    category: bestEntry.category,
    categoryLabel: ERROR_CATEGORY_LABELS[bestEntry.category],
    severity: bestEntry.severity,
    whatHappened,
    simpleMeaning: bestEntry.simpleMeaning,
    possibleCauses: bestEntry.possibleCauses,
    whoCanFix: bestEntry.whoCanFix,
    nextSteps: bestEntry.nextSteps,
    whatToAvoid: bestEntry.whatToAvoid,
    howToVerify: bestEntry.howToVerify,
    showTechnicalSection:
      tech || Boolean(input.correlationId || input.localRefId || input.httpStatus),
    technicalDetails: {
      httpStatus: input.httpStatus || undefined,
      errorCode: input.code || undefined,
      contentType: tech ? input.contentType : undefined,
      format: tech ? input.format : undefined,
      endpoint: tech ? input.endpoint : undefined,
      correlationId: input.correlationId,
      localRefId: input.localRefId,
      safeSnippet: tech ? input.safeSnippet : undefined,
      notes: tech ? bestEntry.technicalNotes : undefined,
    },
    developerSteps: tech ? bestEntry.developerSteps : undefined,
    relatedDocIds: bestEntry.relatedDocIds || [],
    relatedGlossaryIds: bestEntry.relatedGlossaryIds || [],
    matchedSpecifically: true,
    rawMessage: input.message,
  };
}

export function searchErrorCatalog(query: string): ErrorCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return ERROR_CATALOG;
  return ERROR_CATALOG.filter(
    (entry) =>
      entry.title.toLowerCase().includes(q) ||
      entry.whatHappened.toLowerCase().includes(q) ||
      entry.simpleMeaning.toLowerCase().includes(q) ||
      entry.patterns.some((p) => p.toLowerCase().includes(q)) ||
      (entry.errorCodes || []).some((c) => c.toLowerCase().includes(q)) ||
      (entry.httpStatuses || []).some((s) => String(s).includes(q))
  );
}
