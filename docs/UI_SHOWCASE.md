# DORMEX — Complete Application UI Showcase & Visual Documentation

> **Audit Transparency & Capture Environment**  
> All **75 screenshots** in `docs/screenshots/` are genuine Playwright Chromium captures of the real running Dormex codebase (`playwright-core`, zero fabricated mockups, zero overlays, **0px horizontal overflow** across every capture):
> - **21 captures (`live-dev-readonly`)**: Captured directly against the running Google AI Studio development server (`http://127.0.0.1:3000`, backed by MongoDB Atlas + GridFS with `appliedMigrationsCount: 8` and `2` active institutions: `SIT Tumkur` and `Vanguard Institute of Technology (Demo)`). Strictly read-only `GET` requests — zero mutations to live data.
> - **54 captures (`isolated-ephemeral`)**: Captured against an isolated ephemeral `local_transactional` Dormex server (`os.tmpdir()`, `MONGODB_URI` unset) provisioned exclusively through the real Control Plane APIs (`draft -> submit -> approve -> provision`) and institutional APIs (`propose`, `transition`, `create-cycle`, `register-staff`, `appoint-warden`, `appoint-deputy`, `register-student`) using synthetic showcase account names (`Apex Institute of Technology` / `/i/apex-tech`). Zero production or live dev MongoDB records were created or modified, and zero authentication or authorization logic was bypassed.

---

## 1. Summary Coverage

| Metric | Count |
|---|---:|
| Canonical route definitions (`src/navigation/routeRegistry.ts`) | **57** (`16` Public · `23` Institutional App · `18` Developer Control Plane) |
| Backward-compatible route aliases | **31** |
| Express API route registrations (`server.ts` + `src/server/*Routes.ts`) | **326** (`77` in `server.ts`, `249` across modular routers) |
| Total screenshots captured | **75** PNG files (`8.4 MB`) |
| Desktop captures (`1440×900`) | **68** |
| Mobile captures (`390×844`) | **7** |
| Capture runtime errors | **0** |
| Horizontal overflow (`scrollWidth - clientWidth`) | **0px** on all 75 captures |

---

## 2. How the Three Experiences Connect

Dormex strictly separates its UI into three distinct experience boundaries enforced both in `src/navigation/routeRegistry.ts` and server-side middleware:

1. **Public Experience (`/`, `/institutions`, `/i/:slug/*`, `/login`, info & onboarding pages)** — Uses `PublicTopBar` and footer chrome. Discoverable without authentication.
2. **Institutional Application (`/app/*`, legacy `/:slug/*` aliases)** — Uses `AppShell` with dynamic multi-role sidebar navigation, breadcrumbs, Quick Jump (`Ctrl+K`), PWA install button, dark-mode toggle, and WebSocket sync status. Requires a tenant-bound `HttpOnly` cookie session (`dormex_session`).
3. **Developer Control Plane (`/dev/*`, `/devographics/*` aliases)** — Separate `AppShell` surface for `__PLATFORM__` staff only. Never impersonates institutional tenant workspaces directly; cross-boundary navigation renders the Experience Separation Guard.

---

## 3. Mermaid Workflow Diagrams

### A. Application Architecture

```mermaid
flowchart TB
    Browser["Browser SPA (React 19 + Vite + Tailwind CSS + PWA)"]
    subgraph Backend["Node.js / Express Server (server.ts + src/server/*Routes.ts)"]
        API["REST API (326 Route Registrations)"]
        WS["WebSocket Hub (/ws, Session Cookie Auth)"]
        Auth["InstitutionalAuthService (scrypt, HttpOnly Cookie, CSRF)"]
        Engines["Domain Engines (Allocation, Revision, Hierarchy, Policy, Governance, DB Admin)"]
    end
    subgraph Workers["Background Processing"]
        Worker["Job Worker (src/worker.ts, Lease-Locked)"]
        Cron["Scheduler Tick (src/cron.ts)"]
    end
    subgraph Persistence["Authoritative Persistence"]
        Mongo["MongoDB Atlas (MONGODB_URI, 8 Migrations, 39 Cataloged Collections)"]
        GridFS["MongoDB GridFS / Optional S3 Object Storage"]
        Local["Local Transactional Store (Dev/Test Ephemeral Fallback Only)"]
    end

    Browser -->|"HTTPS JSON + dormex_session + X-CSRF-Token"| API
    Browser <-->|"WSS Real-Time State & Revocation"| WS
    API --> Auth
    Auth --> Engines
    WS --> Auth
    Engines --> Mongo
    Engines --> GridFS
    Engines -.->|"Dev / Isolated Tests Only"| Local
    Worker --> Mongo
    Cron --> Mongo
```

### B. Authentication & Session Lifecycle Workflow

```mermaid
sequenceDiagram
    participant U as User / Browser
    participant API as Express Auth Routes
    participant Auth as InstitutionalAuthService
    participant DB as Session & User Store
    participant WS as WebSocket Hub (/ws)

    U->>API: GET /api/auth/public-context
    API-->>U: Platform identity & active institution count
    U->>API: POST /api/auth/login (tenantId, identifier, password)
    API->>Auth: Verify rate limit + scrypt hash (timingSafeEqual)
    Auth->>DB: Persist 256-bit session + csrfToken + userSessionVersion
    Auth-->>U: Set-Cookie dormex_session (HttpOnly, SameSite=Lax) + JSON auth.csrfToken
    U->>API: Mutating Request (Cookie + X-CSRF-Token)
    API->>Auth: Validate session, active flag, version, supervising Warden & CSRF
    alt Revoked or Invalid
        API-->>U: 401 ACCOUNT_OR_ROLE_REVOKED / 403 CSRF_INVALID
        WS-->>U: session:revoked event
    else Authorized
        API-->>U: 200 OK + tenant-scoped state snapshot
    end
    U->>API: POST /api/v1/auth/logout (Cookie + X-CSRF-Token)
    API->>DB: Invalidate session record
    API-->>U: Clear cookie + 200 Signed Out
```

### C. User Navigation Workflow Across Roles

```mermaid
flowchart LR
    Home["/ (Public Gateway)"] --> Dir["/institutions"]
    Home --> Req["/request-access"]
    Home --> Login["/login or /i/:slug/login"]
    Home --> DevGate["/dev (Owner Claim / Staff Login)"]
    Dir --> TenantSite["/i/:slug (about, notices, contact)"]
    TenantSite --> Login

    Login --> Resolve{"Server-Verified Role"}
    Resolve -->|"STUDENT"| Stu["/app/student (accommodation, applications, documents, requests)"]
    Resolve -->|"HOSTEL_OFFICE"| HO["/app/hostel-office (students, buildings, clearance)"]
    Resolve -->|"DEPUTY_WARDEN"| DW["/app/deputy-warden"]
    Resolve -->|"WARDEN"| W["/app/warden"]
    Resolve -->|"CHIEF_WARDEN / OWNER / ADMIN / OFFICER / AUDITOR"| CW["/app/chief-warden (floor-plans, policies, structure, governance, branding, audit)"]

    Stu --> Shared["/app/notifications, /app/profile, /app/settings"]
    HO --> SharedPlus["Shared + /app/platform-requests"]
    DW --> SharedPlus
    W --> SharedPlus
    CW --> SharedPlus

    DevGate -->|"PLATFORM_STAFF (__PLATFORM__)"| DevOps["/dev (institutions, hierarchy, approvals, studio, operators, office-personnel, users-directory, database, support, requests, repository, deployments, diagnostics, modules, audit, configuration, security)"]
    DevOps -.->|"Blocked on /app/*"| SepGuard["Experience Separation Guard"]
    Stu -.->|"Blocked on /app/chief-warden"| Denied["403 Permission Denied State"]
```

### D. Institutional / Tenant Onboarding & Provisioning Workflow

```mermaid
flowchart LR
    Public["Public Applicant (/request-access)"] -->|"Submit Intake"| Tracker["Reference Tracker (/request-status)"]
    DevDraft["Platform Staff (/dev/institutions): Create Draft"] --> Submit["Submit for Approval"]
    Public -->|"Review Request"| Submit
    Submit --> Approvals["Approval Center (/dev/approvals, Separation of Duties)"]
    Approvals -->|"REJECT"| Rejected["Rejected (Audited Reason)"]
    Approvals -->|"APPROVE"| Provision["10-Step Idempotent Provisioning Run"]
    Provision --> Active["ACTIVE Tenant (/i/:slug + Initial Admin)"]
    Active --> Handover["Post-Handover Isolation (Support Grant Required for Dev Access)"]
    Active --> Lifecycle["Lifecycle Controls (Suspend / Archive / Restore)"]
```

### E. Core Operational Workflows

```mermaid
flowchart TB
    subgraph StudentCycle["7-Stage Student Accommodation Lifecycle"]
        S1["1. Register Profile (Hostel Office)"] --> S2["2. Upload Docs & Verify (ELIGIBLE)"]
        S2 --> S3["3. Join Waiting Pool (GENERAL / MERIT)"]
        S3 --> S4["4. Atomic Cot Claim (20/15/5 Cap)"]
        S4 --> S5["5. Fee Settlement"]
        S5 --> S6["6. Physical Key Dispatch"]
        S6 --> S7["7. Complaints, Transfers & Departure Clearance"]
    end

    subgraph FloorPlan["Transactional Floor-Plan Revision Lifecycle"]
        F1["DRAFT"] --> F2["VALIDATING (Overlap + Active Occupancy Check)"]
        F2 -->|"Conflict Found"| FBlock["BLOCKING Impact (Attach REASSIGN_TO_SEAT)"]
        FBlock --> F2
        F2 --> F3["SUBMITTED"]
        F3 --> F4["UNDER_REVIEW"]
        F4 --> F5["APPROVED"]
        F5 --> F6["PUBLISHED (Atomic Rebind + Hash Check)"]
        F6 -.->|"Forward-Only"| F7["Rollback Revision"]
    end
```

### F. CI/CD & Release Workflow (Implemented vs. Planned Remote Config)

```mermaid
flowchart LR
    Feat["Temporary Feature Branch"] -->|"Open PR"| CI["GitHub Actions: ci.yml (Repo Validation, Static, Config/API Integrity Gate, Core Tests, Mongo 8 rs0, Migrations, Security Audit, Build, Playwright E2E -> CI Gate)"]
    Feat -->|"Open PR"| CodeQL["security.yml: CodeQL SAST"]
    Feat -->|"Same-Repo PR"| Smoke["container-smoke.yml: Docker Smoke"]
    CI --> MergeStaging["Merge PR into staging"]
    CodeQL --> MergeStaging
    MergeStaging --> Preview["Vercel Preview (Planned Split-Origin Backend URL via VITE_API_BASE_URL)"]
    Preview --> ManualQA["Manual Staging QA (PR Checklist)"]
    ManualQA -->|"Manual Promotion PR + Approval"| MainPR["PR staging -> main"]
    MainPR --> ProdCI["CI Gate + CodeQL Pass"]
    ProdCI -->|"Manual Merge (No Auto-Merge)"| Main["main Branch"]
    Main --> VercelProd["Vercel Production Static Frontend (Current: dormex-sit-five.vercel.app)"]
    Main -.->|"Planned Independent Backend"| Render["Render / Railway / Fly.io API + Worker + Cron -> MongoDB Atlas"]
```

> **Implemented vs. Planned Clarification**: All four GitHub Actions workflows (`ci.yml`, `security.yml`, `container-smoke.yml`, `scheduled-maintenance.yml`), `vercel.json`, `render.yaml`, `railway.json`, `fly.toml`, and `Dockerfile` are implemented in the repository. Currently, the Vercel production deployment serves the static frontend while the database-backed runtime runs inside the Google AI Studio Cloud Run environment; moving the persistent Node.js backend to an independent host (such as Render) and enabling GitHub Repository Rulesets on `staging` and `main` remain maintainer-executed external tasks.

---

## 4. Detailed Interface Documentation

### 4.1 Public Platform & Institutional Websites (`docs/screenshots/public/`)

Shared navigation: `PublicTopBar` (`Institutions`, `Platform`, `Security`, `Request Access`, `Request Status`, `Sign In`) + footer with `About`, `Contact`, `Privacy`, `Terms`. All public pages require no authentication and render cleanly at `1440×900` and `390×844` with `0px` overflow.

| Interface | Route | Role | Key Components & Actions | Screenshot |
|---|---|---|---|---|
| **Platform Home Gateway** | `/` | Public | Editorial hero, live tenant count (`2 active institutional portals`), searchable directory preview cards (`SIT Tumkur`, `Vanguard Institute of Technology (Demo)`), 4-role capability overview, trust & privacy summary, onboarding CTA. | [`home-desktop.png`](screenshots/public/home-desktop.png) |
| **Institutions Directory** | `/institutions` | Public | Live filterable grid backed by `GET /api/v1/public/institutions`, active hostel/cycle counts, links to `/i/:slug` and `/i/:slug/login`. Empty state handles zero active tenants. | [`institutions-directory.png`](screenshots/public/institutions-directory.png) |
| **Platform Overview** | `/platform` | Public | Architecture summary covering allocation cycles, floor-plan CAD studio, multi-tenant governance, and portability. | [`platform-overview.png`](screenshots/public/platform-overview.png) |
| **Security & Trust** | `/security` | Public | Trust boundaries, tenant isolation, server-side authorization, and audit immutability overview. | [`security-overview.png`](screenshots/public/security-overview.png) |
| **About** | `/about` | Public | Platform mission and residential governance principles. | [`about.png`](screenshots/public/about.png) |
| **Contact** | `/contact` | Public | Onboarding and technical team contact details. | [`contact.png`](screenshots/public/contact.png) |
| **Request Access** | `/request-access` (alias `/institution-request`) | Public | Formal institutional onboarding intake form (institution name, domain, contact, residential profile). | [`request-access.png`](screenshots/public/request-access.png) |
| **Request Status** | `/request-status` | Public | Reference & verification-code lookup form (empty state captured). | [`request-status.png`](screenshots/public/request-status.png) |
| **Privacy Policy** | `/privacy` | Public | Data minimization and tenant isolation policy. | [`privacy.png`](screenshots/public/privacy.png) |
| **Terms of Service** | `/terms` | Public | Institutional operational governance terms. | [`terms.png`](screenshots/public/terms.png) |
| **Institution Public Home** | `/i/:slug` | Public | Tenant-branded portal (`SIT Tumkur` captured) using tenant terminology (`Hostel`, `Cot`, `Admission Cycle`) and links to subpages + branded sign-in. | [`institution-sit-home.png`](screenshots/public/institution-sit-home.png) |
| **Institution About** | `/i/:slug/about` | Public | Campus residential governance and custom terminology summary. | [`institution-sit-about.png`](screenshots/public/institution-sit-about.png) |
| **Institution Notices** | `/i/:slug/notices` | Public | Official public residential & allocation notices board. | [`institution-sit-notices.png`](screenshots/public/institution-sit-notices.png) |
| **Institution Contact** | `/i/:slug/contact` | Public | Hostel office contact guidance and support links. | [`institution-sit-contact.png`](screenshots/public/institution-sit-contact.png) |

### 4.2 Authentication & Onboarding Gates (`docs/screenshots/auth/`)

| Interface | Route | Role | Purpose & Key Actions | Screenshot |
|---|---|---|---|---|
| **Global Sign-In Portal** | `/login` | Unauthenticated | Tenant selector + email/identifier + password form issuing `HttpOnly` `dormex_session` cookie. | [`login-global.png`](screenshots/auth/login-global.png) |
| **Institution-Branded Sign-In** | `/i/:slug/login` (alias `/:slug/login`) | Unauthenticated | Resolves safe public tenant branding via `GET /api/v1/public/institutions/:slug`. | [`login-institution-sit.png`](screenshots/auth/login-institution-sit.png) |
| **Platform Owner Claim Gate** | `/dev` (first run) | Unauthenticated | Shown only before any `PLATFORM_OWNER` principal exists; creates the anchored owner via `scrypt` hashing and locks claim setup. | [`dev-claim-owner.png`](screenshots/auth/dev-claim-owner.png) |
| **Developer Control Plane Sign-In** | `/dev` (after claim) | Unauthenticated | Separate credential portal for `__PLATFORM__` staff. Invalid attempts return `401` and render inline error alert. | [`dev-login.png`](screenshots/auth/dev-login.png) |

### 4.3 Institutional Role Dashboards & Shared Account Views (`docs/screenshots/dashboard/`)

All institutional routes render inside `AppShell` with dynamic sidebar navigation derived from `computeActiveInstitutionalAuthority` (primary role + secondary authority edges + active temporary delegations), breadcrumbs, Quick Jump (`Ctrl+K`), PWA install button, dark-mode toggle, and WebSocket sync status (`Live` / `Standard`).

| Interface | Route | Role(s) | Key Components & Actions | Screenshot |
|---|---|---|---|---|
| **Chief Warden Command & Cycles** | `/app/chief-warden` (aliases `/app/chief-warden/allocations`, `/:slug/admin`) | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `ALLOCATION_OFFICER` | 20/15/5 capacity tracker (`0/20`, `0/15` standard, `0/5` priority), priority-window close control, authoritative inventory card. | [`chief-warden-allocations.png`](screenshots/dashboard/chief-warden-allocations.png) |
| **Chief Warden Dark Mode** | `/app/chief-warden` | `CHIEF_WARDEN` | Same workspace with `AppShell` dark theme toggled on. | [`chief-warden-dark-mode.png`](screenshots/dashboard/chief-warden-dark-mode.png) |
| **Hostel Office Overview** | `/app/hostel-office` | `HOSTEL_OFFICE` | Isolated `GENERAL` & `MERIT` waiting-room queues with rolling refill triggers. | [`hostel-office-overview.png`](screenshots/dashboard/hostel-office-overview.png) |
| **Warden Workspace** | `/app/warden` | `WARDEN` | Building-scoped floor plan, subordinate Deputy Warden appointment form (showing active `Kiran Nair`), override ledger preserving original records. | [`warden-workspace.png`](screenshots/dashboard/warden-workspace.png) |
| **Deputy Warden Workspace** | `/app/deputy-warden` | `DEPUTY_WARDEN` | Dependent inspection form tied to active supervising Warden (`Prof. Vikram Rao`). Immediately revoked if supervisor is deactivated. | [`deputy-warden-workspace.png`](screenshots/dashboard/deputy-warden-workspace.png) |
| **Student Residence Dashboard** | `/app/student` (alias `/:slug/student`) | `STUDENT` | Self-scoped eligibility summary, journey cards, fee balance ledger (`0 / 42000 PENDING`), key handover readiness. | [`student-dashboard.png`](screenshots/dashboard/student-dashboard.png) |
| **Notifications** | `/app/notifications` | All authenticated roles | Operational and platform developer notices feed. | [`notifications.png`](screenshots/dashboard/notifications.png) |
| **Profile** | `/app/profile` | All authenticated roles | Server-verified identity, email, active role(s), and institution portal path. | [`profile.png`](screenshots/dashboard/profile.png) |

### 4.4 Institutional Governance, Management & Settings (`docs/screenshots/management/`)

| Interface | Route | Role(s) | Key Components & Actions | Screenshot |
|---|---|---|---|---|
| **Policy Engine & Simulation** | `/app/chief-warden/policies` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `ALLOCATION_OFFICER` | Versioned allocation & disciplinary policies, read-only simulations, invariant safeguards. | [`chief-warden-policies.png`](screenshots/management/chief-warden-policies.png) |
| **Org Hierarchy & Staff** | `/app/chief-warden/structure` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN` | 5-graph hierarchy studio, Warden appointments, staff registration, cycle detection. | [`chief-warden-structure.png`](screenshots/management/chief-warden-structure.png) |
| **Ownership, Sharing & Views** | `/app/chief-warden/governance` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN` | Multi-role assignments, temporary delegations, resource visibility, handover controls. | [`chief-warden-governance.png`](screenshots/management/chief-warden-governance.png) |
| **Branding & Terminology** | `/app/chief-warden/branding` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN` | White-label display names, role label mapping, and terminology dictionary. | [`chief-warden-branding.png`](screenshots/management/chief-warden-branding.png) |
| **Institutional Audit Ledger** | `/app/chief-warden/audit` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `INSTITUTIONAL_AUDITOR` | Append-only SHA-256 hash-chained audit events (redacted payload keys). | [`chief-warden-audit.png`](screenshots/management/chief-warden-audit.png) |
| **Platform Change Requests** | `/app/platform-requests` | All institutional staff roles (not `STUDENT`) | Submit and track structured requests to the platform team. | [`platform-requests.png`](screenshots/management/platform-requests.png) |
| **Settings** | `/app/settings` | All authenticated roles | Active campus modules list and branding configuration modal trigger (Chief Warden+). | [`settings.png`](screenshots/management/settings.png) |

### 4.5 Operational Workflows & Modals (`docs/screenshots/workflows/`)

| Interface | Route | Role(s) | Key Components & Actions | Screenshot |
|---|---|---|---|---|
| **Floor-Plan CAD Studio** | `/app/chief-warden/floor-plans` | `CHIEF_WARDEN`, `INSTITUTION_OWNER`, `INSTITUTION_ADMIN` | Hostel lifecycle registry (`PROPOSED -> SUBMITTED -> APPROVED -> ACTIVE`), building topology generator, 3-pane SVG CAD studio (structure tree, rulers/minimap/map+list canvas, room & cot inspector, Revision Editor mode). | [`chief-warden-floor-plans.png`](screenshots/workflows/chief-warden-floor-plans.png) |
| **Branding Configuration Modal** | `/app/settings` (modal) | `CHIEF_WARDEN` | Quick presets, internal immutable IDs banner, platform vs. tenant display identity, role label remapping, dry-run preview & apply buttons. | [`branding-modal.png`](screenshots/workflows/branding-modal.png) |
| **Student Verification** | `/app/hostel-office/students` | `HOSTEL_OFFICE` | Applicant directory, registration form, quarantined document review, eligibility decisions. | [`hostel-office-students.png`](screenshots/workflows/hostel-office-students.png) |
| **Buildings & Floor Plans (Office)** | `/app/hostel-office/buildings` | `HOSTEL_OFFICE` | Building proposals and draft spatial revisions (approval locked to Chief Warden). | [`hostel-office-buildings.png`](screenshots/workflows/hostel-office-buildings.png) |
| **Clearance & Keys** | `/app/hostel-office/clearance` | `HOSTEL_OFFICE` | Fee payment recording, key dispatch, departure clearance certificate issuance. | [`hostel-office-clearance.png`](screenshots/workflows/hostel-office-clearance.png) |
| **Student Accommodation** | `/app/student/accommodation` | `STUDENT` | Current room/cot status, check-in state, placement history. | [`student-accommodation.png`](screenshots/workflows/student-accommodation.png) |
| **Student Applications & Allocation** | `/app/student/applications` | `STUDENT` | Waiting room queue entry & SVG cot selection (gated behind eligibility). | [`student-applications.png`](screenshots/workflows/student-applications.png) |
| **Student Documents** | `/app/student/documents` | `STUDENT` | Upload portal with executable MIME/extension blocking. | [`student-documents.png`](screenshots/workflows/student-documents.png) |
| **Student Complaints & Requests** | `/app/student/requests` | `STUDENT` | Maintenance ticket submission and room transfer requests. | [`student-requests.png`](screenshots/workflows/student-requests.png) |

### 4.6 Developer Control Plane (`docs/screenshots/admin/`)

All `/dev/*` routes accept `/devographics/*` aliases and require a verified `__PLATFORM__` session (`DEVELOPER_OBSERVER` / `PLATFORM_OWNER`).

| Interface | Route | Notable State / Contents | Screenshot |
|---|---|---|---|
| **Operations Center** | `/dev` | Active tenants (`1/1`), migration ledger (`20261207_001`–`008`), storage/audit immutability panel, readiness table, security alerts, runtime & optional GitHub App cards. | [`dev-overview.png`](screenshots/admin/dev-overview.png) |
| **Institutions & Lifecycle** | `/dev/institutions` | Guided onboarding, 10-step provisioning status, branding, lifecycle transitions (`Apex Institute of Technology` active). | [`dev-institutions.png`](screenshots/admin/dev-institutions.png) |
| **Org & Hierarchy** | `/dev/hierarchy` | Cross-tenant campus, org unit, hostel, reporting & scoped authority editor. | [`dev-hierarchy.png`](screenshots/admin/dev-hierarchy.png) |
| **Approval Center** | `/dev/approvals` | Separation-of-duties approval ledger showing decided onboarding approval. | [`dev-approvals.png`](screenshots/admin/dev-approvals.png) |
| **Configuration Studio — Roles** | `/dev/studio` | 3-namespace role studio (`PLATFORM_ROLE`, `INSTITUTIONAL_ROLE`, `USER_CATEGORY`), **10 canonical roles**, **84 permission registry keys** (zero billing keys). | [`dev-studio-roles.png`](screenshots/admin/dev-studio-roles.png) |
| **Configuration Studio — Feature Flags** | `/dev/studio` (tab) | 9 platform feature flags with per-institution override controls. | [`dev-studio-flags.png`](screenshots/admin/dev-studio-flags.png) |
| **Platform Staff** | `/dev/operators` | Platform personnel directory, delegations, last-owner protection. | [`dev-operators.png`](screenshots/admin/dev-operators.png) |
| **Office Personnel** | `/dev/office-personnel` | Institutional admins, wardens, office staff & session revocation controls. | [`dev-office-personnel.png`](screenshots/admin/dev-office-personnel.png) |
| **Users & Bulk Import** | `/dev/users-directory` | Ordinary users directory, onboarding policies & CSV/JSON bulk import. | [`dev-users-directory.png`](screenshots/admin/dev-users-directory.png) |
| **Database Admin — Overview** | `/dev/database` | **39 cataloged collections** (showing `$jsonSchema` vs `STANDARD` and `PROTECTED LEDGER` locks) + **8 applied migrations**. | [`dev-database-overview.png`](screenshots/admin/dev-database-overview.png) |
| **Database Admin — Explorer** | `/dev/database` (tab) | Paginated collection document inspector with credential redaction. | [`dev-database-explorer.png`](screenshots/admin/dev-database-explorer.png) |
| **Database Admin — Integrity** | `/dev/database` (tab) | Referential integrity, index checks & schema validation report. | [`dev-database-integrity.png`](screenshots/admin/dev-database-integrity.png) |
| **Support & Assistance** | `/dev/support` | Time-limited, immediately revocable scoped support access grants. | [`dev-support.png`](screenshots/admin/dev-support.png) |
| **Requests & Issues** | `/dev/requests` | Triage inbox (empty state captured; also supports `/dev/requests/:id`). | [`dev-requests.png`](screenshots/admin/dev-requests.png) |
| **GitHub App (Optional)** | `/dev/repository` | Optional repo & issue synchronization adapter (unconfigured state). | [`dev-repository.png`](screenshots/admin/dev-repository.png) |
| **Deployments** | `/dev/deployments` | Runtime uptime, environment & deployment telemetry. | [`dev-deployments.png`](screenshots/admin/dev-deployments.png) |
| **Storage Diagnostics** | `/dev/diagnostics` | Adapter capability matrix & redacted JSON export/import validation. | [`dev-diagnostics.png`](screenshots/admin/dev-diagnostics.png) |
| **Modules Catalog** | `/dev/modules` | Platform module registry and tenant adoption counts. | [`dev-modules.png`](screenshots/admin/dev-modules.png) |
| **Technical Audit** | `/dev/audit` | Append-only cross-boundary platform technical audit ledger. | [`dev-audit.png`](screenshots/admin/dev-audit.png) |
| **Configuration** | `/dev/configuration` | Non-secret environment variable validation status. | [`dev-configuration.png`](screenshots/admin/dev-configuration.png) |
| **Security & Controls** | `/dev/security` | Session signing, CSRF derivation, security event ledger. | [`dev-security.png`](screenshots/admin/dev-security.png) |

### 4.7 Error, Empty, Guard & Boundary States (`docs/screenshots/states/`)

| State | Route | Role | Behavior Verified | Screenshot |
|---|---|---|---|---|
| **Public 404 Not Found** | `/nonexistent-route` | Public | Explicit recovery view instead of masquerading as home/tenant. | [`not-found-public.png`](screenshots/states/not-found-public.png) |
| **Developer Invalid Login (401)** | `/dev` | Unauthenticated | Inline error alert after wrong password submission. | [`dev-login-error.png`](screenshots/states/dev-login-error.png) |
| **Experience Separation Guard** | `/app/chief-warden` | Platform Owner (`__PLATFORM__`) | Blocks developer session from entering institutional workspaces. | [`experience-separation-guard.png`](screenshots/states/experience-separation-guard.png) |
| **Authenticated App Shell 404** | `/app/unknown-view` | Chief Warden | 404 recovery rendered cleanly inside `AppShell` preserving nav. | [`not-found-app-shell.png`](screenshots/states/not-found-app-shell.png) |
| **Permission Denied (403 RBAC)** | `/app/chief-warden` | Student (`STUDENT`) | Blocks unauthorized role with safe link back to `/app/student`. | [`permission-denied-student.png`](screenshots/states/permission-denied-student.png) |

### 4.8 Mobile Responsive Views (`docs/screenshots/mobile/`, `390×844`)

| Interface | Route | Role | Overflow | Screenshot |
|---|---|---|---:|---|
| Platform Home | `/` | Public | `0px` | [`home-mobile.png`](screenshots/mobile/home-mobile.png) |
| Institutions Directory | `/institutions` | Public | `0px` | [`institutions-mobile.png`](screenshots/mobile/institutions-mobile.png) |
| Institution Public Portal (`SIT Tumkur`) | `/i/sit-tumkur` | Public | `0px` | [`institution-sit-mobile.png`](screenshots/mobile/institution-sit-mobile.png) |
| Institution Sign-In | `/i/sit-tumkur/login` | Public | `0px` | [`login-mobile.png`](screenshots/mobile/login-mobile.png) |
| Developer Control Plane | `/dev` | Platform Owner | `0px` | [`dev-overview-mobile.png`](screenshots/mobile/dev-overview-mobile.png) |
| Chief Warden Workspace | `/app/chief-warden` | Chief Warden | `0px` | [`chief-warden-mobile.png`](screenshots/mobile/chief-warden-mobile.png) |
| Student Dashboard | `/app/student` | Student | `0px` | [`student-mobile.png`](screenshots/mobile/student-mobile.png) |

---

## 5. Observed Visual & Responsive Findings (Audit Notes)

No application redesign or code changes were made during this audit. Two minor polish opportunities were observed directly in the captures:
1. **Mobile Cycle Header Wrapping (`mobile/chief-warden-mobile.png`)**: At `390×844`, the `20 / 15 / 5 CAPACITY & PRIORITY WINDOW ENGINE` label and long `CYCLE ID` sit side-by-side in a narrow flex row, causing tight wrapping. Stacking vertically below `sm:` would improve readability.
2. **Branding Modal Bottom Padding (`workflows/branding-modal.png`)**: At `1440×900`, the bottom action bar (`Run Impact Preview` / `Apply Identity & Branding Configuration`) sits very close to the bottom edge of the viewport. Adding internal body scrolling with fixed footer padding would improve comfort on smaller laptop screens.

---

## 6. Interfaces & Sub-States Not Captured (and Why)

| Interface / Sub-State | Reason Not Captured |
|---|---|
| Authenticated `/dev/*` & `/app/*` on the **live** Atlas-backed server (`http://127.0.0.1:3000`) | Intentionally skipped to avoid requesting, storing, or exposing real credentials or mutating live development MongoDB records; captured instead on an isolated ephemeral server using the real APIs. |
| Secondary public tenant portal `/i/vanguard-demo/*` | Identical component (`InstitutionPublicSite`) already verified and captured via `/i/sit-tumkur/*` to avoid duplicate captures. |
| `/app` redirect landing | Immediately redirects authenticated users server-side to their role workspace (`/app/student`, `/app/chief-warden`, etc.). |
| `/dev/requests/:id` detail view | No open platform change request existed in the isolated showcase database; empty inbox captured at `/dev/requests`. |
| Role variants `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `ALLOCATION_OFFICER`, `INSTITUTIONAL_AUDITOR` | Share the `ChiefWardenWorkspace` shell with narrowed sidebar groups/permissions verified in `navigationConsistency.test.ts`. |
| Additional sub-tabs (`Query & Aggregate`, `Export & Import`, `Snapshots & Restore` in `/dev/database`; `Academic Config`, `Custom Fields`, `Templates & Policies` in `/dev/studio`) | Primary overview and key secondary tabs were captured; remaining sub-tabs operate inside the same panel views. |
| Live MongoDB Atlas `IXSCAN`/cluster metrics inside `/dev/database` | Because `/dev/database` ran on the isolated ephemeral server (`local_transactional`), Atlas connection correctly displayed `LOCAL / DISCONNECTED` rather than live cluster metrics. |
| GitHub-connected state in `/dev/repository` | Optional GitHub App credentials are not configured in this environment (`UNCONFIGURED` state captured accurately). |

---

## 7. Complete Screenshot Gallery Index (75 Files)

| # | File Path | Route | Role | Viewport | Source |
|---:|---|---|---|---|---|
| 1 | `docs/screenshots/public/home-desktop.png` | `/` | Public | `1440×900` (full) | `live-dev-readonly` |
| 2 | `docs/screenshots/public/institutions-directory.png` | `/institutions` | Public | `1440×900` (full) | `live-dev-readonly` |
| 3 | `docs/screenshots/public/platform-overview.png` | `/platform` | Public | `1440×900` (full) | `live-dev-readonly` |
| 4 | `docs/screenshots/public/security-overview.png` | `/security` | Public | `1440×900` (full) | `live-dev-readonly` |
| 5 | `docs/screenshots/public/about.png` | `/about` | Public | `1440×900` (full) | `live-dev-readonly` |
| 6 | `docs/screenshots/public/contact.png` | `/contact` | Public | `1440×900` (full) | `live-dev-readonly` |
| 7 | `docs/screenshots/public/request-access.png` | `/request-access` | Public | `1440×900` (full) | `live-dev-readonly` |
| 8 | `docs/screenshots/public/request-status.png` | `/request-status` | Public | `1440×900` (full) | `live-dev-readonly` |
| 9 | `docs/screenshots/public/privacy.png` | `/privacy` | Public | `1440×900` | `live-dev-readonly` |
| 10 | `docs/screenshots/public/terms.png` | `/terms` | Public | `1440×900` | `live-dev-readonly` |
| 11 | `docs/screenshots/public/institution-sit-home.png` | `/i/sit-tumkur` | Public | `1440×900` (full) | `live-dev-readonly` |
| 12 | `docs/screenshots/public/institution-sit-about.png` | `/i/sit-tumkur/about` | Public | `1440×900` (full) | `live-dev-readonly` |
| 13 | `docs/screenshots/public/institution-sit-notices.png` | `/i/sit-tumkur/notices` | Public | `1440×900` (full) | `live-dev-readonly` |
| 14 | `docs/screenshots/public/institution-sit-contact.png` | `/i/sit-tumkur/contact` | Public | `1440×900` (full) | `live-dev-readonly` |
| 15 | `docs/screenshots/auth/login-global.png` | `/login` | Public | `1440×900` | `live-dev-readonly` |
| 16 | `docs/screenshots/auth/login-institution-sit.png` | `/i/sit-tumkur/login` | Public | `1440×900` | `live-dev-readonly` |
| 17 | `docs/screenshots/auth/dev-claim-owner.png` | `/dev` | Unauth Owner | `1440×900` | `isolated-ephemeral` |
| 18 | `docs/screenshots/auth/dev-login.png` | `/dev` | Unauth Staff | `1440×900` | `isolated-ephemeral` |
| 19 | `docs/screenshots/states/not-found-public.png` | `/nonexistent-route` | Public | `1440×900` | `live-dev-readonly` |
| 20 | `docs/screenshots/states/dev-login-error.png` | `/dev` | Unauth Staff | `1440×900` | `isolated-ephemeral` |
| 21 | `docs/screenshots/states/experience-separation-guard.png` | `/app/chief-warden` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 22 | `docs/screenshots/states/not-found-app-shell.png` | `/app/unknown-view` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 23 | `docs/screenshots/states/permission-denied-student.png` | `/app/chief-warden` | Student | `1440×900` | `isolated-ephemeral` |
| 24 | `docs/screenshots/admin/dev-overview.png` | `/dev` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 25 | `docs/screenshots/admin/dev-institutions.png` | `/dev/institutions` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 26 | `docs/screenshots/admin/dev-hierarchy.png` | `/dev/hierarchy` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 27 | `docs/screenshots/admin/dev-approvals.png` | `/dev/approvals` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 28 | `docs/screenshots/admin/dev-studio-roles.png` | `/dev/studio` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 29 | `docs/screenshots/admin/dev-studio-flags.png` | `/dev/studio` (tab) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 30 | `docs/screenshots/admin/dev-operators.png` | `/dev/operators` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 31 | `docs/screenshots/admin/dev-office-personnel.png` | `/dev/office-personnel` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 32 | `docs/screenshots/admin/dev-users-directory.png` | `/dev/users-directory` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 33 | `docs/screenshots/admin/dev-database-overview.png` | `/dev/database` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 34 | `docs/screenshots/admin/dev-database-explorer.png` | `/dev/database` (tab) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 35 | `docs/screenshots/admin/dev-database-integrity.png` | `/dev/database` (tab) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 36 | `docs/screenshots/admin/dev-support.png` | `/dev/support` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 37 | `docs/screenshots/admin/dev-requests.png` | `/dev/requests` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 38 | `docs/screenshots/admin/dev-repository.png` | `/dev/repository` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 39 | `docs/screenshots/admin/dev-deployments.png` | `/dev/deployments` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 40 | `docs/screenshots/admin/dev-diagnostics.png` | `/dev/diagnostics` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 41 | `docs/screenshots/admin/dev-modules.png` | `/dev/modules` | Platform Owner | `1440×900` | `isolated-ephemeral` |
| 42 | `docs/screenshots/admin/dev-audit.png` | `/dev/audit` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 43 | `docs/screenshots/admin/dev-configuration.png` | `/dev/configuration` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 44 | `docs/screenshots/admin/dev-security.png` | `/dev/security` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 45 | `docs/screenshots/dashboard/chief-warden-allocations.png` | `/app/chief-warden` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 46 | `docs/screenshots/dashboard/chief-warden-dark-mode.png` | `/app/chief-warden` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 47 | `docs/screenshots/dashboard/hostel-office-overview.png` | `/app/hostel-office` | Hostel Office | `1440×900` (full) | `isolated-ephemeral` |
| 48 | `docs/screenshots/dashboard/warden-workspace.png` | `/app/warden` | Warden | `1440×900` (full) | `isolated-ephemeral` |
| 49 | `docs/screenshots/dashboard/deputy-warden-workspace.png` | `/app/deputy-warden` | Deputy Warden | `1440×900` (full) | `isolated-ephemeral` |
| 50 | `docs/screenshots/dashboard/student-dashboard.png` | `/app/student` | Student | `1440×900` (full) | `isolated-ephemeral` |
| 51 | `docs/screenshots/dashboard/notifications.png` | `/app/notifications` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 52 | `docs/screenshots/dashboard/profile.png` | `/app/profile` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 53 | `docs/screenshots/management/chief-warden-policies.png` | `/app/chief-warden/policies` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 54 | `docs/screenshots/management/chief-warden-structure.png` | `/app/chief-warden/structure` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 55 | `docs/screenshots/management/chief-warden-governance.png` | `/app/chief-warden/governance` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 56 | `docs/screenshots/management/chief-warden-branding.png` | `/app/chief-warden/branding` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 57 | `docs/screenshots/management/chief-warden-audit.png` | `/app/chief-warden/audit` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 58 | `docs/screenshots/management/platform-requests.png` | `/app/platform-requests` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 59 | `docs/screenshots/management/settings.png` | `/app/settings` | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 60 | `docs/screenshots/workflows/chief-warden-floor-plans.png` | `/app/chief-warden/floor-plans` | Chief Warden | `1440×900` (full) | `isolated-ephemeral` |
| 61 | `docs/screenshots/workflows/branding-modal.png` | `/app/settings` (modal) | Chief Warden | `1440×900` | `isolated-ephemeral` |
| 62 | `docs/screenshots/workflows/hostel-office-students.png` | `/app/hostel-office/students` | Hostel Office | `1440×900` (full) | `isolated-ephemeral` |
| 63 | `docs/screenshots/workflows/hostel-office-buildings.png` | `/app/hostel-office/buildings` | Hostel Office | `1440×900` (full) | `isolated-ephemeral` |
| 64 | `docs/screenshots/workflows/hostel-office-clearance.png` | `/app/hostel-office/clearance` | Hostel Office | `1440×900` (full) | `isolated-ephemeral` |
| 65 | `docs/screenshots/workflows/student-accommodation.png` | `/app/student/accommodation` | Student | `1440×900` | `isolated-ephemeral` |
| 66 | `docs/screenshots/workflows/student-applications.png` | `/app/student/applications` | Student | `1440×900` (full) | `isolated-ephemeral` |
| 67 | `docs/screenshots/workflows/student-documents.png` | `/app/student/documents` | Student | `1440×900` | `isolated-ephemeral` |
| 68 | `docs/screenshots/workflows/student-requests.png` | `/app/student/requests` | Student | `1440×900` | `isolated-ephemeral` |
| 69 | `docs/screenshots/mobile/home-mobile.png` | `/` | Public | `390×844` | `live-dev-readonly` |
| 70 | `docs/screenshots/mobile/institutions-mobile.png` | `/institutions` | Public | `390×844` | `live-dev-readonly` |
| 71 | `docs/screenshots/mobile/institution-sit-mobile.png` | `/i/sit-tumkur` | Public | `390×844` | `live-dev-readonly` |
| 72 | `docs/screenshots/mobile/login-mobile.png` | `/i/sit-tumkur/login` | Public | `390×844` | `live-dev-readonly` |
| 73 | `docs/screenshots/mobile/dev-overview-mobile.png` | `/dev` | Platform Owner | `390×844` | `isolated-ephemeral` |
| 74 | `docs/screenshots/mobile/chief-warden-mobile.png` | `/app/chief-warden` | Chief Warden | `390×844` | `isolated-ephemeral` |
| 75 | `docs/screenshots/mobile/student-mobile.png` | `/app/student` | Student | `390×844` | `isolated-ephemeral` |
