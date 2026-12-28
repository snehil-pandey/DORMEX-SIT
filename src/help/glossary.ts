/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Technical Glossary for the In-App Help, Documentation & Troubleshooting System.
 * All 29 core concepts explained in plain language with DORMEX-specific context,
 * concrete examples, and cross-references.
 */

export type GlossaryCategory =
  | 'INSTITUTION_MODEL'
  | 'SECURITY_AND_AUTH'
  | 'WEB_AND_API'
  | 'FIREBASE_AND_DATA'
  | 'OPERATIONS';

export interface GlossaryTerm {
  id: string;
  term: string;
  category: GlossaryCategory;
  simpleDefinition: string;
  whyItMattersInDormex: string;
  example: string;
  relatedTerms: string[];
}

export const GLOSSARY_CATEGORY_LABELS: Record<GlossaryCategory, string> = {
  INSTITUTION_MODEL: 'Institutions & Multi-Tenancy',
  SECURITY_AND_AUTH: 'Security & Authentication',
  WEB_AND_API: 'Web & API Basics',
  FIREBASE_AND_DATA: 'Firebase & Data Storage',
  OPERATIONS: 'Operations & Reliability',
};

export const GLOSSARY_TERMS: GlossaryTerm[] = [
  {
    id: 'institution',
    term: 'Institution',
    category: 'INSTITUTION_MODEL',
    simpleDefinition:
      'A college, university, school, or campus organization that manages residences, rooms, students, and staff on this platform.',
    whyItMattersInDormex:
      'Every institution operates its own public portal, terminology, allocation rules, branding, and private workspace without sharing data with other campuses.',
    example: 'Siddaganga Institute of Technology (portal slug: sit) is an onboarded institution.',
    relatedTerms: ['tenant', 'institution-slug', 'tenant-isolation'],
  },
  {
    id: 'tenant',
    term: 'Tenant',
    category: 'INSTITUTION_MODEL',
    simpleDefinition:
      'The technical record representing one independent customer or institution inside a shared software platform.',
    whyItMattersInDormex:
      'Each institution has its own immutable tenantId (for example tenant_nit_01) that separates its buildings, seats, policies, users, and audit records from every other tenant.',
    example: 'Two universities use the same web deployment, but each is stored and checked under its own tenantId.',
    relatedTerms: ['institution', 'tenant-isolation', 'institution-slug'],
  },
  {
    id: 'institution-slug',
    term: 'Institution slug',
    category: 'INSTITUTION_MODEL',
    simpleDefinition:
      'A short, URL-friendly lowercase identifier used in web addresses to point directly to one institution.',
    whyItMattersInDormex:
      'Public portals live at /i/<slug> and institution login portals use that same slug. If someone visits /i/demo and no active institution has slug "demo", the platform correctly shows a portal-not-found explanation.',
    example: 'For portal address /i/sit, the institution slug is "sit".',
    relatedTerms: ['institution', 'tenant', 'endpoint'],
  },
  {
    id: 'tenant-isolation',
    term: 'Tenant isolation',
    category: 'INSTITUTION_MODEL',
    simpleDefinition:
      'Strict rules ensuring users, staff, and queries from one institution can never read or modify another institution’s data.',
    whyItMattersInDormex:
      'Every backend route, session record, Firestore document scope, and security rule validates tenantId so a student or warden at Campus A cannot access Campus B.',
    example: 'A hostel office staff member signed in to campus-a receives HTTP 403 if they request records belonging to campus-b.',
    relatedTerms: ['tenant', 'authorization', 'security-rules'],
  },
  {
    id: 'authentication',
    term: 'Authentication',
    category: 'SECURITY_AND_AUTH',
    simpleDefinition:
      'Proving who you are—typically by signing in with an email, registration number, and password or verified provider.',
    whyItMattersInDormex:
      'Authentication must succeed before accessing any protected institutional workspace (/app/*) or platform developer console (/dev/*).',
    example: 'Entering your campus credentials at /login verifies your identity before opening your dashboard.',
    relatedTerms: ['authorization', 'session', 'id-token'],
  },
  {
    id: 'authorization',
    term: 'Authorization',
    category: 'SECURITY_AND_AUTH',
    simpleDefinition:
      'Checking what an already signed-in person is allowed to view or do.',
    whyItMattersInDormex:
      'Even after signing in, a student cannot edit building floor plans, and an institution admin cannot modify platform-wide database settings. Permissions are checked on the server using role registries.',
    example: 'An authenticated student gets HTTP 403 when attempting an action reserved for the Chief Warden.',
    relatedTerms: ['authentication', 'tenant-isolation', 'security-rules'],
  },
  {
    id: 'session',
    term: 'Session',
    category: 'SECURITY_AND_AUTH',
    simpleDefinition:
      'A temporary server-verified sign-in state that keeps you logged in across page refreshes without re-entering your password.',
    whyItMattersInDormex:
      'DORMEX stores sessions in secure HttpOnly cookies (not exposed to page JavaScript) and pairs state-changing requests with a CSRF protection token.',
    example: 'When your session expires after inactivity, protected endpoints return HTTP 401 and ask you to sign in again.',
    relatedTerms: ['authentication', 'id-token', 'backend'],
  },
  {
    id: 'id-token',
    term: 'ID token',
    category: 'SECURITY_AND_AUTH',
    simpleDefinition:
      'A short-lived, cryptographically signed proof of identity issued by Firebase Authentication after you sign in.',
    whyItMattersInDormex:
      'Sensitive platform flows such as verified ownership actions send the Firebase ID token in the Authorization Bearer header so the server can verify it with Firebase Admin SDK. It is never stored in localStorage.',
    example: 'Authorization: Bearer <signed-token-from-Firebase-Auth> lets the backend verify the caller’s UID and email.',
    relatedTerms: ['authentication', 'firebase-client-sdk', 'admin-sdk'],
  },
  {
    id: 'api',
    term: 'API',
    category: 'WEB_AND_API',
    simpleDefinition:
      'Application Programming Interface—the structured way the browser screen talks to the server to fetch or update real data.',
    whyItMattersInDormex:
      'All authoritative actions—login, allocations, complaints, approvals, and diagnostics—flow through /api/* endpoints rather than trusting browser edits alone.',
    example: 'Submitting a room request calls an API endpoint that checks permissions, capacity limits, and saves the record.',
    relatedTerms: ['endpoint', 'json', 'http-status'],
  },
  {
    id: 'endpoint',
    term: 'Endpoint',
    category: 'WEB_AND_API',
    simpleDefinition:
      'A specific web address inside an API that handles one kind of request.',
    whyItMattersInDormex:
      'Each feature maps to a defined endpoint such as /api/health or /api/v1/public/institutions/:slug. Requesting an endpoint that does not exist returns HTTP 404.',
    example: 'GET /api/v1/public/institutions/sit returns the safe public profile for the "sit" institution.',
    relatedTerms: ['api', 'http-status', 'serverless-function'],
  },
  {
    id: 'http-status',
    term: 'HTTP status',
    category: 'WEB_AND_API',
    simpleDefinition:
      'A three-digit number returned by a server indicating whether a request succeeded or what category of problem occurred.',
    whyItMattersInDormex:
      'Understanding HTTP status codes separates user mistakes (401/403/404/409/422) from server or infrastructure problems (500/502/503/504).',
    example: '200 means OK, 401 means sign in required, 403 means permission denied, 404 means not found, 409 means conflict, 500 means server error.',
    relatedTerms: ['api', 'endpoint', 'content-type'],
  },
  {
    id: 'json',
    term: 'JSON',
    category: 'WEB_AND_API',
    simpleDefinition:
      'JavaScript Object Notation—a lightweight, structured text format for exchanging data between frontend and backend.',
    whyItMattersInDormex:
      'API endpoints normally reply with JSON (starting with "{" or "["). If a server returns an HTML error page or plain text like "The page could not be found" instead, naive JSON parsing crashes with "Unexpected token...".',
    example: '{ "ok": true, "status": "healthy" } is valid JSON; "<!doctype html>..." is HTML, not JSON.',
    relatedTerms: ['content-type', 'api', 'http-status'],
  },
  {
    id: 'content-type',
    term: 'Content-Type',
    category: 'WEB_AND_API',
    simpleDefinition:
      'An HTTP response header that tells the browser what kind of data is inside the response.',
    whyItMattersInDormex:
      'APIs should return application/json, stylesheets must return text/css, and pages return text/html. A CSS file served as text/plain is rejected by browsers for security.',
    example: 'If /api/health returns Content-Type: text/html, a routing rewrite or fallback intercepted the API call.',
    relatedTerms: ['json', 'http-status', 'deployment'],
  },
  {
    id: 'frontend',
    term: 'Frontend',
    category: 'WEB_AND_API',
    simpleDefinition:
      'The visual interface that runs inside your web browser—buttons, forms, navigation, tables, and help screens.',
    whyItMattersInDormex:
      'The frontend proposes actions and displays data, but it is never the security authority. Every sensitive check is re-verified on the backend.',
    example: 'The React + TypeScript interface built with Vite into static JS and CSS files is the frontend.',
    relatedTerms: ['backend', 'api', 'firebase-client-sdk'],
  },
  {
    id: 'backend',
    term: 'Backend',
    category: 'WEB_AND_API',
    simpleDefinition:
      'The server-side code that validates authentication, checks permissions, enforces domain rules, and safely reads or writes databases.',
    whyItMattersInDormex:
      'The backend protects the 20/15/5 allocation rule, active bed occupancy safeguards, tenant isolation, and privileged developer tools.',
    example: 'On Vercel, backend logic runs inside serverless functions under api/.',
    relatedTerms: ['frontend', 'serverless-function', 'admin-sdk'],
  },
  {
    id: 'serverless-function',
    term: 'Serverless function',
    category: 'WEB_AND_API',
    simpleDefinition:
      'A small backend program that starts on demand to handle an API request instead of running a dedicated server 24/7.',
    whyItMattersInDormex:
      'Vercel Hobby deployments allow up to 12 serverless functions, so DORMEX groups related backend endpoints cleanly inside consolidated handlers to stay well under that limit.',
    example: 'Requests to /api/v1/developer/* are routed into consolidated Vercel API handlers.',
    relatedTerms: ['backend', 'deployment', 'endpoint'],
  },
  {
    id: 'deployment',
    term: 'Deployment',
    category: 'OPERATIONS',
    simpleDefinition:
      'A published snapshot of your built frontend and backend running at a live web address.',
    whyItMattersInDormex:
      'If browser tabs hold old cached HTML referencing renamed CSS/JS hashes from a previous deployment, or if Vercel rewrites misroute /assets/* or /api/*, users see MIME errors or 404 plain text.',
    example: 'Production runs on Vercel with the production Firebase project, completely separated from development previews.',
    relatedTerms: ['environment-variable', 'serverless-function', 'content-type'],
  },
  {
    id: 'environment-variable',
    term: 'Environment variable',
    category: 'OPERATIONS',
    simpleDefinition:
      'A configuration value supplied outside the source code so the same app behaves safely in development vs production.',
    whyItMattersInDormex:
      'Environment variables select the exact Firebase project, Firestore database, RTDB URL, and server-side Admin credentials. Private secrets must never be placed in frontend VITE_ variables.',
    example: 'Missing server Firebase credentials in Vercel causes backend startup errors while the public frontend still loads.',
    relatedTerms: ['deployment', 'admin-sdk', 'backend'],
  },
  {
    id: 'firestore',
    term: 'Firestore',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'Google Firebase’s primary document database organized into collections and documents.',
    whyItMattersInDormex:
      'DORMEX keeps authoritative institutional records—tenants, allocations, policies, revisions, users, and audit logs—in Firestore, using strict environment-specific database IDs.',
    example: 'Production uses the (default) Firestore database in dormex-sit; AI Studio uses its separate named testing database.',
    relatedTerms: ['rtdb', 'collection', 'database-document'],
  },
  {
    id: 'rtdb',
    term: 'RTDB',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'Firebase Realtime Database—a low-latency JSON tree database designed for live syncing and ephemeral status updates.',
    whyItMattersInDormex:
      'RTDB is distinct from Firestore and has its own URL and security rules. It is suited for lightweight real-time signals rather than complex transactional allocation ledgers.',
    example: 'If RTDB rules or the database URL are misconfigured, live presence or sync indicators fail even when Firestore works.',
    relatedTerms: ['firestore', 'real-time-listener', 'security-rules'],
  },
  {
    id: 'real-time-listener',
    term: 'Real-time listener',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'A live subscription that automatically pushes database updates to the screen when data changes.',
    whyItMattersInDormex:
      'Listeners avoid manual refreshing, while keeping serverless deployments free of unsupported raw WebSocket servers on /ws.',
    example: 'Notice boards or status feeds can reflect updates without reloading the entire browser tab.',
    relatedTerms: ['rtdb', 'firestore', 'serverless-function'],
  },
  {
    id: 'admin-sdk',
    term: 'Firebase Admin SDK',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'The privileged server-side library that verifies ID tokens and reads/writes Firebase with full backend authority.',
    whyItMattersInDormex:
      'It must ONLY run on the server with secure environment credentials, and it must target the exact same Firebase project as the frontend sending ID tokens.',
    example: 'If the client authenticates with one Firebase project and the Admin SDK verifies against another, token checks fail with 401.',
    relatedTerms: ['firebase-client-sdk', 'id-token', 'environment-variable'],
  },
  {
    id: 'firebase-client-sdk',
    term: 'Firebase client SDK',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'The browser-side library used to sign users in with Firebase Authentication and connect only where security rules allow.',
    whyItMattersInDormex:
      'The client SDK uses public project configuration (never private keys) and relies on Firebase security rules and backend verification to keep data safe.',
    example: 'Signing in with email and password uses the Firebase client SDK to obtain a fresh ID token.',
    relatedTerms: ['admin-sdk', 'security-rules', 'frontend'],
  },
  {
    id: 'security-rules',
    term: 'Security rules',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'Declarative access policies stored in Firebase (firestore.rules and database.rules.json) that allow or deny direct client reads and writes.',
    whyItMattersInDormex:
      'Even if someone tampers with browser code, security rules block unauthorized reads or writes across institutions and protect sensitive collections.',
    example: 'Direct writes to audit logs or other tenants’ records are denied by Firestore security rules.',
    relatedTerms: ['authorization', 'tenant-isolation', 'firestore'],
  },
  {
    id: 'database-document',
    term: 'Database document',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'A single stored record inside a Firestore collection, holding structured key-value fields.',
    whyItMattersInDormex:
      'Invalid characters, undefined field values, or empty segments in a document path cause Firestore to reject writes with a 400 error.',
    example: 'A single hostel building record or a single student’s allocation entry is stored as a document.',
    relatedTerms: ['collection', 'firestore', 'backend'],
  },
  {
    id: 'collection',
    term: 'Collection',
    category: 'FIREBASE_AND_DATA',
    simpleDefinition:
      'A named container in Firestore that groups related database documents together.',
    whyItMattersInDormex:
      'Firestore alternates collections and documents in paths (collection/document/collection/document). Using an odd number of segments for a document write causes an invalid path error.',
    example: 'Tenants, notices, complaints, and audit events are organized into separate collections.',
    relatedTerms: ['database-document', 'firestore', 'security-rules'],
  },
  {
    id: 'audit-log',
    term: 'Audit log',
    category: 'OPERATIONS',
    simpleDefinition:
      'An append-only chronological record of important actions—who did what, when, and why.',
    whyItMattersInDormex:
      'Protected ledgers record approvals, policy activations, allocation changes, and database admin operations. They cannot be silently altered or deleted.',
    example: 'Approving an institutional onboarding request writes an immutable entry with actor, timestamp, and reason.',
    relatedTerms: ['authorization', 'correlation-id', 'tenant-isolation'],
  },
  {
    id: 'correlation-id',
    term: 'Correlation ID',
    category: 'OPERATIONS',
    simpleDefinition:
      'A unique reference code attached to a request so the exact failure can be located in server logs without exposing private details on screen.',
    whyItMattersInDormex:
      'When an unexpected 500 error occurs, DORMEX shows a safe reference like req_abc123 instead of leaking stack traces or credentials.',
    example: 'Share the Correlation ID with your platform developer when reporting an unexpected server error.',
    relatedTerms: ['audit-log', 'http-status', 'backend'],
  },
  {
    id: 'rate-limiting',
    term: 'Rate limiting',
    category: 'OPERATIONS',
    simpleDefinition:
      'A safety limit on how many requests one user or IP address can send within a short window.',
    whyItMattersInDormex:
      'Protects login portals, public lookups, and API endpoints against abuse, accidental loops, or traffic spikes while keeping serverless usage within free-tier quotas.',
    example: 'Exceeding the request cap temporarily returns HTTP 429; waiting briefly allows normal requests to resume.',
    relatedTerms: ['http-status', 'security-rules', 'deployment'],
  },
];

export function findGlossaryTerm(idOrTerm: string): GlossaryTerm | undefined {
  const q = idOrTerm.trim().toLowerCase();
  return GLOSSARY_TERMS.find(
    (entry) => entry.id.toLowerCase() === q || entry.term.toLowerCase() === q
  );
}

export function searchGlossary(query: string): GlossaryTerm[] {
  const q = query.trim().toLowerCase();
  if (!q) return GLOSSARY_TERMS;
  return GLOSSARY_TERMS.filter(
    (entry) =>
      entry.term.toLowerCase().includes(q) ||
      entry.simpleDefinition.toLowerCase().includes(q) ||
      entry.whyItMattersInDormex.toLowerCase().includes(q) ||
      entry.example.toLowerCase().includes(q)
  );
}
