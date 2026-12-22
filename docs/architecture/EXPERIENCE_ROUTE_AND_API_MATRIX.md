# Three-Experience Route Inventory, API Inventory & Access-Control Matrix

> **Governing Principle:** *"URLs request an interface; server-side authenticated identity, tenant binding, and permission scopes always determine authorization."*
>
> Every route and endpoint listed below is verified directly against `src/App.tsx`, `src/components/DeveloperControlPlane.tsx`, `src/server/v1Routes.ts`, and `server.ts`. No planned or unimplemented routes are claimed.

---

## 1. Verified Frontend Route Inventory

### Experience 1 — Public Institutional Website (No Authentication Required)
Zero developer controls, database status, storage engine details, webhook panels, environment diagnostics, or links to `/dev`.

| Route | Component / Surface | Audience |
| --- | --- | --- |
| `/` | `HomePage` — Editorial platform landing page & live institution search | Visitors, students, parents, staff |
| `/institutions` | `InstitutionDirectoryPage` — Active institution discovery directory | Students, parents, staff |
| `/i/:institution` | `InstitutionPublicSite` (`home`) — Institution-branded public homepage & live notices | Institution students & visitors |
| `/i/:institution/about` | `InstitutionPublicSite` (`about`) — Residence overview & governance terms | Institution visitors |
| `/i/:institution/notices` | `InstitutionPublicSite` (`notices`) — Active accommodation cycle notices | Institution students & parents |
| `/i/:institution/contact` | `InstitutionPublicSite` (`contact`) — Hostel office support & login guidance | Institution visitors |
| `/i/:institution/login` | `InstitutionalLoginPortal` — Institution-scoped sign-in | Students & staff |
| `/login` | `InstitutionalLoginPortal` — Platform-wide sign-in with institution selector | Students & staff |
| `/about`, `/platform`, `/security`, `/contact`, `/privacy`, `/terms` | `PublicPages` — Institutional platform overview & legal pages | General public |
| `/request-access`, `/institution-request` | `PublicPages` — Controlled institutional onboarding application | Prospective institutions |
| `/request-status` | `PublicPages` — Onboarding status lookup (`requestRef` + `accessCode`) | Applicant administrators |

### Experience 2 — Authenticated Institutional Application (`/app/*`)
Dedicated role-scoped workspace navigation. Unauthenticated visits redirect to `/login`; developer sessions redirect to `/dev`; wrong-role visits render an explicit role-mismatch notice with a return link to the user's authorized workspace (and backend APIs enforce `403` regardless of URL).

| Route | Authorized Roles | Workspace Surface |
| --- | --- | --- |
| `/app` | Any institutional user | Server-session role router -> redirects to role's primary `/app/*` path |
| `/app/student` | `STUDENT` | Student overview & active allocation/waiting room |
| `/app/student/accommodation` | `STUDENT` | Confirmed room/cot details & active allocation |
| `/app/student/applications` | `STUDENT` | Accommodation applications & waiting room queue |
| `/app/student/requests` | `STUDENT` | Room-change & maintenance requests |
| `/app/student/documents` | `STUDENT` | Student profile, verification status & receipts |
| `/app/hostel-office` | `HOSTEL_OFFICE_STAFF` | Hostel office overview & operational queues |
| `/app/hostel-office/buildings` | `HOSTEL_OFFICE_STAFF` | Building & cot inventory |
| `/app/hostel-office/students` | `HOSTEL_OFFICE_STAFF` | Student applications & document verification desk |
| `/app/hostel-office/clearance` | `HOSTEL_OFFICE_STAFF` | Fee clearance & allotment checks |
| `/app/deputy-warden` | `DEPUTY_WARDEN` | Floor/wing supervision, complaints & daily notices |
| `/app/warden` | `WARDEN` | Building administration, complaints & draft proposals |
| `/app/chief-warden` | `CHIEF_WARDEN` | Executive institutional accommodation overview |
| `/app/chief-warden/governance` | `CHIEF_WARDEN` | Branding, terminology, roles & delegations |
| `/app/chief-warden/allocations` | `CHIEF_WARDEN` | 20/15/5 allocation cycle administration |
| `/app/chief-warden/structure` | `CHIEF_WARDEN` | Transactional Visual Organizational Hierarchy Builder |
| `/app/chief-warden/floor-plans` | `CHIEF_WARDEN` | Transactional Visual Floor Plan Editor |
| `/app/platform-requests` | Institutional staff & admins | Institutional Platform Support & Change Request Desk |
| `/app/notifications` | Any institutional user | Real audit & notification feed for the active user |
| `/app/profile` | Any institutional user | Signed-in account profile & session verification |
| `/app/settings` | Any institutional user | Personal display preferences & session details |
| `/<slug>/*` | Backward-compatible alias | Maps legacy tenant-prefixed paths (`/login`, `/student`, `/admin`, `/staff`, `/support/requests`) into the same server-authorized workspaces |

### Experience 3 — Separate Developer Control Plane (`/dev/*`)
Strictly separated dark technical console. Never linked from public navigation or institutional workspaces. Houses **Developer Highlights** exclusively inside `/dev`.

| Route | Component Section | Authorized Roles |
| --- | --- | --- |
| `/dev` (and `/devographics` alias) | `overview` — **Developer Highlights**, platform telemetry & pending queue | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/institutions` | `institutions` — Provision, suspend, activate & configure institutions | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/requests` | `requests` — Institutional change requests & GitHub issue queue | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/requests/:id` | `requests` (focused detail) — Direct inspection & GitHub sync for a request | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/repository` | `repository` — GitHub App JWT diagnostics, issue ledger & webhook ledger | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/deployments` | `deployments` — Runtime environment, database adapter & build metadata | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/diagnostics` | `diagnostics` — Transactional storage capabilities & live health probes | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/modules` | `modules` — Platform module registry & per-institution enablement | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/audit` | `audit` — Immutable cross-platform developer & webhook audit log | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/configuration` | `configuration` — Startup environment validation & non-secret config status | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |
| `/dev/security` | `security` — Signed session cookies, derived CSRF keys & trust boundaries | `PLATFORM_OWNER` / `PLATFORM_DEVELOPER` |

---

## 2. Verified Backend API Inventory

### Public Discovery, Onboarding & Session Context
| Method & Endpoint | Auth Requirement | Purpose |
| --- | --- | --- |
| `GET /api/v1/public/institutions` | Public | Lists active provisioned institutions (slug, display name, building count, open cycle count — zero PII or developer internals). |
| `GET /api/v1/public/institutions/:slug` | Public | Returns institution branding, terminology, active building summaries, and public cycle notices. |
| `POST /api/v1/institution-requests` | Public (rate-limited) | Submits a controlled institutional onboarding access request; returns tracking ref + access code. |
| `GET /api/v1/institution-requests/:requestId` | Public (`?accessCode=`) | Verifies onboarding status with matching access code. |
| `GET /api/v1/app/session-context` | Authenticated session | Route-agnostic server-authoritative identity, canonical role, display role label, permissions, and `recommendedPath`. |

### Authentication & Session Lifecycle
| Method & Endpoint | Auth Requirement | Purpose |
| --- | --- | --- |
| `POST /api/v1/auth/login` | Public (rate-limited) | Authenticates institutional user; issues HMAC-signed `HttpOnly` `dormex_session` cookie + derived CSRF token. |
| `POST /api/v1/auth/logout` | Optional session | Revokes session and clears `dormex_session` cookie. |
| `GET /api/v1/auth/session` | Optional session | Returns active authenticated session metadata (or `{ authenticated: false }`). |
| `POST /api/v1/auth/refresh` | Authenticated + CSRF | Extends active session TTL. |
| `POST /api/v1/auth/revoke` | Authenticated + CSRF | Revokes all active sessions for the current user. |
| `POST /api/v1/auth/password/forgot` | Public (rate-limited) | Initiates time-bound password reset token flow. |
| `POST /api/v1/auth/password/reset` | Public (token) | Completes password reset using verified token. |
| `GET /api/v1/developer/auth/status` | Public (non-secret) | Reports whether initial developer owner claim is still available. |
| `POST /api/v1/developer/auth/claim-owner` | Public (one-time bootstrap) | Claims initial Platform Developer owner if none exists. |
| `POST /api/v1/developer/auth/login` | Public (rate-limited) | Authenticates Platform Developer into `/dev`. |

### Authenticated Institutional Operations (`/api/v1/institutions/:institutionId/*`)
All endpoints below require an authenticated institutional session whose server-side `tenantId` matches `:institutionId`, plus role/permission verification and `X-CSRF-Token` on all mutating calls.

- **Institution & Config**: `GET /api/v1/institutions/current`, `GET /api/v1/institutions/:institutionId`, `GET|PATCH /api/v1/institutions/:institutionId/configuration`, `GET /api/v1/institutions/:institutionId/modules`, `GET /api/v1/institutions/:institutionId/branding`.
- **Student Self-Service**: `GET|PATCH /students/me`, `GET /students/me/application`, `POST /applications`, `GET /students/me/allocation`, `GET /students/me/accommodation`, `POST /room-change-requests`, `GET /students/me/notifications`.
- **Staff & Delegations**: `GET /staff/me/workspace`, `GET /buildings/:buildingId/overview`, `GET /students`, `GET /requests`, `PATCH /requests/:requestId`, `POST /documents/:documentId/verification`, `POST /staff/:staffId/delegations`, `DELETE /staff/:staffId/delegations/:delegationId`.
- **Buildings & Floor Plans (Transactional Revisions)**: `GET /buildings`, `POST /buildings/proposals`, `GET /buildings/:buildingId`, `GET /buildings/:buildingId/floors`, `GET /floors/:floorId/floor-plan`, `POST /floors/:floorId/floor-plan/revisions`, `PATCH /floor-plan-revisions/:revisionId`, `POST /floor-plan-revisions/:revisionId/validate`, `POST /floor-plan-revisions/:revisionId/{submit|review|approve|reject|publish|withdraw}`, `GET /floors/:floorId/floor-plan/history`.
- **Hierarchy & Roles**: `GET /hierarchy`, `GET /hierarchy/schema`, `POST /hierarchy/nodes`, `PATCH /hierarchy/nodes/:nodeId`, `POST /hierarchy/changes`, `POST /hierarchy/changes/:changeId/approve`, `GET|POST /roles`, `PATCH /roles/:roleId`, `POST /role-assignments`, `DELETE /role-assignments/:assignmentId`.
- **Allocation (20/15/5 Engine)**: `GET|POST /allocation/cycles`, `GET /allocation/cycles/:cycleId`, `POST /allocation/cycles/:cycleId/open`, `POST /allocation/cycles/:cycleId/close`, `GET /allocation/cycles/:cycleId/queue`, `POST /allocation/entries`, `POST /allocation/sessions/:sessionId/confirm`, `POST /allocation/sessions/:sessionId/cancel`.
- **Institutional Platform Requests**: `GET|POST /api/v1/institutions/:institutionId/platform-requests`, `GET /api/v1/institutions/:institutionId/platform-requests/:requestId`, `POST /api/v1/institutions/:institutionId/platform-requests/:requestId/comments`, plus session-bound aliases `GET|POST /api/institution/requests` and `GET /api/institution/requests/:id`.

### Developer Control Plane & Webhooks
All `/api/v1/developer/*` and `/api/dev/*` endpoints strictly require `PLATFORM_OWNER` or `PLATFORM_DEVELOPER` via `requirePlatformDeveloperSession` (institutional `CHIEF_WARDEN` receives `403 FORBIDDEN`).

- `GET /api/v1/developer/overview`
- `GET /api/v1/developer/institution-requests`, `POST /api/v1/developer/institution-requests/:requestId/review`
- `GET|POST /api/v1/developer/institutions`, `GET|PATCH /api/v1/developer/institutions/:institutionId`, `POST /api/v1/developer/institutions/:institutionId/{suspend|activate}`
- `GET /api/v1/developer/requests`, `GET /api/v1/developer/requests/:requestId`, `PATCH /api/v1/developer/requests/:requestId`, `POST /api/v1/developer/requests/:requestId/sync-github`
- Aliases: `GET /api/dev/requests`, `GET /api/dev/requests/:id`, `POST /api/dev/requests/:id/sync`
- `GET /api/v1/developer/github/issues`, `GET /api/v1/developer/modules`, `GET /api/v1/developer/health`, `GET /api/v1/developer/audit`
- Webhooks (HMAC-SHA256 `X-Hub-Signature-256` verified): `POST /api/v1/webhooks/github`, `POST /api/webhooks/github`

---

## 3. Access-Control Matrix

| Surface / Capability | Public Visitor | Student | Hostel Office | Deputy Warden | Warden | Chief Warden | Platform Developer |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Public Website (`/`, `/institutions`, `/i/:slug/*`) | Allow | Allow | Allow | Allow | Allow | Allow | Allow |
| Student Self-Service (`/app/student/*`) | 401 | Allow (own records) | 403 | 403 | 403 | 403 | 403 |
| Hostel Office Desk (`/app/hostel-office/*`) | 401 | 403 | Allow (own tenant) | 403 | 403 | Read/Supervise | 403 |
| Deputy Warden / Warden (`/app/deputy-warden`, `/app/warden`) | 401 | 403 | 403 | Allow (assigned floor/wing) | Allow (assigned building) | Supervise | 403 |
| Chief Warden Governance, Floor Plans & Hierarchy (`/app/chief-warden/*`) | 401 | 403 | Draft only (where delegated) | 403 | Draft proposals | Allow (own tenant) | 403 |
| Institutional Platform Requests (`/app/platform-requests`, `/api/institution/requests`) | 401 | 403 | Allow (own tenant) | Allow (own tenant) | Allow (own tenant) | Allow (own tenant) | Read via `/dev/requests` |
| Cross-Tenant Data Access | 401 | 403 | 403 | 403 | 403 | 403 | Tenant-scoped via `/api/v1/developer/*` |
| Developer Control Plane (`/dev/*`, `/api/v1/developer/*`, `/api/dev/*`) | 401 | 403 | 403 | 403 | 403 | **403** | **Allow** |

---

## 4. Implementation Status Report

- **Implemented & Verified**:
  - Clean three-experience separation across Public Website, `/app/*` Institutional Application, and `/dev/*` Developer Control Plane.
  - Route-agnostic server-side session authentication (`HttpOnly` signed `dormex_session` cookie + HMAC-derived CSRF token from `SESSION_SECRET`) and `/api/v1/app/session-context`.
  - Real public institution discovery (`/api/v1/public/institutions`) and branded institution portals (`/i/:institution/*`).
  - Complete `/dev/*` control plane with Developer Highlights, live configuration validation, GitHub App RS256 JWT issue creation, PII/secret redaction, and signed webhook sync.
  - Environment Variable & Secret Management Policy enforced at startup (`src/domain/envConfig.ts`) with automated consumer & policy tests.
- **Not Claimed / Out of Scope**:
  - External SMTP email dispatch, Redis session store, MongoDB transactional adapter, and object-storage buckets are intentionally not configured or claimed until implemented.
