# DORMEX — Complete UI Showcase & Visual Architecture Guide

This showcase documents **DORMEX** using **84 genuine Playwright screenshots** captured against the current **Firebase + Vercel** architecture (`59` canonical routes across desktop `1440×900` and mobile `390×844` viewports).

> **Capture Provenance & Strict Synthetic Data Honesty**
>
> - All **84 screenshots (`isolated-ephemeral`)** were captured by `scripts/docs/capture-sit-screenshots.ts` against an isolated ephemeral `createDormexServer` instance (`os.tmpdir()`, all `FIREBASE_*` and `VERCEL` environment variables unset). Zero writes were made to production Firebase (`dormex-sit`) or the AI Studio development database (`ai-studio-dormexconfigurab-c97f4991-af8a-43f8-a8d6-39864ec4c929`).
> - Every institutional capture uses **Siddaganga Institute of Technology (SIT), Tumakuru, Karnataka, India** (`/i/sit`, accent `#0F4C81`, `SIT Hostel Portal`) provisioned end-to-end through the real Control Plane APIs (`draft -> submit -> approve -> provision`) and institutional RBAC workflows (`building:propose`, `building:transition`, `allocation:create-cycle`, `tenant:manage_roles`, `warden:appoint`, `deputy:appoint`, `application:verify_documents`, `complaint:submit`).
> - **All hostels, personnel, and student records shown in these screenshots are synthetic demonstration data**: `Demo North Residence (SYNTHETIC)` (`DEMO-N`), `Demo Central Residence (SYNTHETIC)` (`DEMO-C`), `Demo East Residence (SYNTHETIC)` (`DEMO-E`), emails ending in `@synthetic.sit-demo.dormex.local`, synthetic phone numbers `+91-00000-XXXXX`, and sample USNs using official SIT UG department codes (`1SI23CS001`, `1SI23EC014`, `1SI23ME022`, `1SI23IS009`). No real SIT student, staff, or personal records appear anywhere in this repository.
> - **Note on `/dev` Claim Ownership**: The former first-run `Claim Platform Developer Ownership` screen (`dev-claim-owner.png`) has been removed from the `/dev` UI and is no longer part of the product.

---

## 1. Visual System & Capture Summary

| Category | Directory | Screenshots | Viewport(s) |
| --- | --- | ---: | --- |
| Public Platform, SIT Portal & Help Center | `docs/screenshots/public/` | 21 | `1440×900` (full page) |
| Authentication Gates (Global, SIT, `/dev`) | `docs/screenshots/auth/` | 3 | `1440×900` (full page) |
| Role Dashboards, Dark Mode & Profile | `docs/screenshots/dashboard/` | 8 | `1440×900` (full page) |
| Institutional Management & Settings | `docs/screenshots/management/` | 7 | `1440×900` (full page) |
| Spatial, Office & Student Workflows | `docs/screenshots/workflows/` | 9 | `1440×900` (full/viewport) |
| Developer Control Plane (`/dev/*`) | `docs/screenshots/admin/` | 21 | `1440×900` (full page) |
| Error Cards, Guards, Help Drawer & 404s | `docs/screenshots/states/` | 7 | `1440×900` |
| Mobile Responsive (`390×844`) | `docs/screenshots/mobile/` | 8 | `390×844` (full page) |
| **Total Verified Captures** | **`docs/screenshots/`** | **84** | **`0` horizontal overflow (>2px)** |

---

## 2. Experience Separation Overview

| Experience | Entry Routes | Shell | Purpose |
| --- | --- | --- | --- |
| **Public Platform & Help** | `/`, `/institutions`, `/platform`, `/security`, `/about`, `/contact`, `/request-access`, `/request-status`, `/privacy`, `/terms`, `/help`, `/i/:slug/*` | `PublicTopBar` / `InstitutionPublicSite` | Zero-hardcoded-identity discovery, white-label SIT portal, notices, onboarding requests, safe live demos, glossary, and troubleshooting. |
| **Institutional Workspace** | `/app/*` | `AppShell` | Role-scoped workspaces for Chief Warden, Hostel Office, Warden, Deputy Warden, and Students with persistent Help drawer and guided walkthrough cards. |
| **Developer Control Plane** | `/dev/*` (`/devographics/*`) | `AppShell` (`__PLATFORM__`) | Restricted platform staff console for institution lifecycle, 10-step provisioning, approvals, Role & Flag Studio, operators, DB Admin Center, and support grants. |

---

## 3. Mermaid Workflow Diagrams

### 3.1 Runtime Architecture (Firebase + Vercel + Local Dev Harness)

```mermaid
flowchart TB
    Browser["React 19 + Vite 8 + Tailwind CSS 4 + PWA"] -->|"HTTPS /api/*"| Vercel["Vercel Serverless Functions (api/**/*.ts)"]
    Browser -->|"Firebase Auth + Security Rules"| Firebase["Firebase (Firestore + RTDB + Auth)"]
    Vercel -->|"Firebase Admin SDK"| Firebase
    Browser -->|"Local Dev / Verification"| LocalAPI["Express Harness (tsx server.ts, port 3000)"]
    LocalAPI --> Domain["Domain Engines (Allocation, CAD Revisions, 5-Graph, Policy, DB Admin)"]
```

### 3.2 Authentication & Strict Three-Tier Identity

```mermaid
sequenceDiagram
    actor User
    participant UI as "React SPA (/login, /i/sit/login, /dev)"
    participant API as "Auth API (/api/auth/*)"
    participant DB as "Authoritative Store"
    User->>UI: Submit email/USN + password
    UI->>API: POST credentials (never client role picker)
    API->>DB: Verify scrypt hash / Firebase Auth + active sessionVersion
    API-->>UI: Set HttpOnly session cookie + X-CSRF-Token
    UI->>API: Subsequent mutations include X-CSRF-Token
    API-->>UI: 401/403 normalized into ErrorExplanationCard
```

### 3.3 Institution Onboarding & 10-Step Provisioning

```mermaid
flowchart LR
    Draft["POST /institutions/draft (DRAFT)"] --> Submit["Submit Application (SUBMITTED)"]
    Submit --> Approve["Approval Center Decision (APPROVED)"]
    Approve --> Provision["10-Step Idempotent Provisioning Engine"]
    Provision --> Active["ACTIVE Institutional Portal (/i/sit)"]
```

### 3.4 20 / 15 / 5 Allocation Cycle & Priority Reserve

```mermaid
flowchart TB
    Cycle["Cycle Capacity = 20 Total Admissions"] --> Std["Standard Pool Cap: 15 (75%)"]
    Cycle --> Pri["Protected Priority Reserve: 5 (25%)"]
    Pri -->|"Priority Window Closes"| Release["Only Unused Priority Places Released"]
    Std --> Total["Hard Ceiling: Never Exceeds 20 Admissions"]
    Release --> Total
```

### 3.5 Transactional Floor-Plan & Occupancy Protection

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> VALIDATING
    VALIDATING --> SUBMITTED
    SUBMITTED --> UNDER_REVIEW
    UNDER_REVIEW --> APPROVED
    APPROVED --> PUBLISHED
    UNDER_REVIEW --> REJECTED
    SUBMITTED --> WITHDRAWN
    PUBLISHED --> [*]
```

### 3.6 In-App Help, Live Demos & Safe Error Diagnostics

```mermaid
flowchart LR
    Err["API / Route Error (e.g., /i/demo 404 or JSON/HTML)"] --> Card["8-Question ErrorExplanationCard"]
    Card --> Help["/help Center & Contextual Drawer"]
    Help --> Demos["4 Safe Browser-Only Live Demos (0 DB Writes)"]
    Help --> Diag["Read-Only Troubleshooter & Redacted Issue Report"]
```

---

## 4. Public Platform, SIT Portal & Help Center (`21` Screenshots)

| Page | Route | What It Shows | Screenshot |
| --- | --- | --- | --- |
| **Platform Home Gateway** | `/` | Editorial hero, active portal directory preview displaying **Siddaganga Institute of Technology** (`SIT Hostel Portal`), role overview, privacy summary, onboarding CTA, and footer `Help & Docs` link. | [`home-desktop.png`](screenshots/public/home-desktop.png) |
| **Institutions Directory** | `/institutions` | Searchable active portal directory featuring **Siddaganga Institute of Technology** (`/i/sit`). | [`institutions-directory.png`](screenshots/public/institutions-directory.png) |
| **Platform Overview** | `/platform` | Core platform capabilities across allocation, spatial CAD, governance, and isolation. | [`platform-overview.png`](screenshots/public/platform-overview.png) |
| **Security Overview** | `/security` | Security posture, zero-trust session boundaries, CSRF protection, and audit integrity. | [`security-overview.png`](screenshots/public/security-overview.png) |
| **About** | `/about` | Mission, institutional ownership, and architectural invariants. | [`about.png`](screenshots/public/about.png) |
| **Contact** | `/contact` | Official contact guidance for prospective campuses and administrators. | [`contact.png`](screenshots/public/contact.png) |
| **Request Institutional Access** | `/request-access` | Public onboarding request form with client and server validation. | [`request-access.png`](screenshots/public/request-access.png) |
| **Request Status Lookup** | `/request-status` | Reference-code status checker for submitted onboarding requests. | [`request-status.png`](screenshots/public/request-status.png) |
| **Privacy Policy** | `/privacy` | Data handling, tenant isolation, and synthetic demo boundaries. | [`privacy.png`](screenshots/public/privacy.png) |
| **Terms of Use** | `/terms` | Acceptable use and institutional governance responsibilities. | [`terms.png`](screenshots/public/terms.png) |
| **SIT Public Portal Home** | `/i/sit` | White-label **SIT Hostel Portal** for Siddaganga Institute of Technology (`Tumakuru`), 3 active synthetic hostels (`DEMO-N`, `DEMO-C`, `DEMO-E`), and 1 open public allocation notice. | [`institution-sit-home.png`](screenshots/public/institution-sit-home.png) |
| **SIT About Page** | `/i/sit/about` | Campus residential overview under SIT terminology and branding. | [`institution-sit-about.png`](screenshots/public/institution-sit-about.png) |
| **SIT Public Notices** | `/i/sit/notices` | Live public notice generated from the active `SIT 2026-27 First-Year Allocation Cycle (Synthetic)`. | [`institution-sit-notices.png`](screenshots/public/institution-sit-notices.png) |
| **SIT Contact Page** | `/i/sit/contact` | SIT hostel portal contact and sign-in support guidance. | [`institution-sit-contact.png`](screenshots/public/institution-sit-contact.png) |
| **Help Center — Getting Started** | `/help` | Role-aware guided walkthrough, search bar across guides/FAQs/errors/glossary, and quick links to Error Explanations, Live Demos, and Troubleshooter. | [`help-center.png`](screenshots/public/help-center.png) |
| **Help Center — Guides & FAQ** | `/help` (`Guides & FAQ`) | Verified task guides and common questions aligned to real routes. | [`help-guides.png`](screenshots/public/help-guides.png) |
| **Help Center — Errors Explained** | `/help` (`Errors Explained`) | Plain-language catalog of 6 error categories with 8-question resolution cards. | [`help-errors.png`](screenshots/public/help-errors.png) |
| **Help Center — Live Demos** | `/help` (`Live Demos`) | Four safe browser-only simulations (Platform Owner, Institution Admin 20/15/5, Student Portal, Developer Diagnostics) with zero database writes. | [`help-demos.png`](screenshots/public/help-demos.png) |
| **Help Center — Glossary** | `/help` (`Glossary`) | Searchable 29-term plain-language glossary covering slugs, tenancy, 20/15/5, RBAC, and Firebase/Vercel concepts. | [`help-glossary.png`](screenshots/public/help-glossary.png) |
| **Help Center — Troubleshooter** | `/help` (`Troubleshooter`) | Paste-an-error diagnostic matcher and safe read-only endpoint checks. | [`help-troubleshooter.png`](screenshots/public/help-troubleshooter.png) |
| **Help Center — System Status** | `/help` (`System Status`) | Honest read-only health and environment status indicators. | [`help-status.png`](screenshots/public/help-status.png) |

---

## 5. Authentication Gates (`3` Screenshots)

| Gate | Route | Notes | Screenshot |
| --- | --- | --- | --- |
| **Global Institutional Sign-In** | `/login` | Institution selector redirecting to each campus's dedicated login route. | [`login-global.png`](screenshots/auth/login-global.png) |
| **SIT Institutional Sign-In** | `/i/sit/login` | White-label sign-in screen for **Siddaganga Institute of Technology, Tumakuru** with Help link and zero role switchers. | [`login-institution-sit.png`](screenshots/auth/login-institution-sit.png) |
| **Platform Developer Staff Sign-In** | `/dev` | Restricted `__PLATFORM__` login (`Staff Sign In` and `Accept Staff Invitation` tabs; former Claim Ownership UI removed). | [`dev-login.png`](screenshots/auth/dev-login.png) |

---

## 6. Role Dashboards & Personal Views (`8` Screenshots)

| Workspace | Route | Persona | Highlights | Screenshot |
| --- | --- | --- | --- | --- |
| **Chief Warden Command & Cycles** | `/app/chief-warden` | Chief Warden (SIT) | Guided walkthrough card, `3` active hostels, `0 / 52` occupancy, `SIT 2026-27 First-Year Allocation Cycle (Synthetic)`, `20 / 15 / 5` priority window engine. | [`chief-warden-allocations.png`](screenshots/dashboard/chief-warden-allocations.png) |
| **Chief Warden (Dark Mode)** | `/app/chief-warden` | Chief Warden (SIT) | Accessible dark theme applied across `AppShell` and domain cards. | [`chief-warden-dark-mode.png`](screenshots/dashboard/chief-warden-dark-mode.png) |
| **Hostel Office Overview** | `/app/hostel-office` | Hostel Office (SIT) | Verification queue, fee/key operational controls, and synthetic applicant overview. | [`hostel-office-overview.png`](screenshots/dashboard/hostel-office-overview.png) |
| **Warden Supervision Workspace** | `/app/warden` | Warden (SIT) | Building-scoped supervision for `Demo North Residence (SYNTHETIC)` and Deputy oversight. | [`warden-workspace.png`](screenshots/dashboard/warden-workspace.png) |
| **Deputy Warden Workspace** | `/app/deputy-warden` | Deputy Warden (SIT) | Delegated inspection and maintenance workspace under supervising Warden. | [`deputy-warden-workspace.png`](screenshots/dashboard/deputy-warden-workspace.png) |
| **Student Residence Dashboard** | `/app/student` | Student (SIT) | `Arjun Naik (Synthetic)` (`1SI23CS001`, CS), verified documents, eligible status, `1` maintenance ticket. | [`student-dashboard.png`](screenshots/dashboard/student-dashboard.png) |
| **Notifications Center** | `/app/notifications` | Chief Warden (SIT) | Role-scoped operational notifications and alerts. | [`notifications.png`](screenshots/dashboard/notifications.png) |
| **User Profile** | `/app/profile` | Chief Warden (SIT) | Identity, role scope, active institution, and session summary. | [`profile.png`](screenshots/dashboard/profile.png) |

---

## 7. Institutional Management (`7` Screenshots)

| View | Route | Highlights | Screenshot |
| --- | --- | --- | --- |
| **Policy Engine & Simulation** | `/app/chief-warden/policies` | Versioned allocation & disciplinary policy lifecycles with read-only simulation. | [`chief-warden-policies.png`](screenshots/management/chief-warden-policies.png) |
| **Organizational Structure** | `/app/chief-warden/structure` | Five-graph organizational & campus hierarchy explorer for SIT. | [`chief-warden-structure.png`](screenshots/management/chief-warden-structure.png) |
| **Governance & Staff** | `/app/chief-warden/governance` | Hostel Office registration, Warden appointments, and authority scope management. | [`chief-warden-governance.png`](screenshots/management/chief-warden-governance.png) |
| **Branding & Terminology** | `/app/chief-warden/branding` | White-label display name (`SIT Hostel Portal`), accent (`#0F4C81`), and vocabulary controls. | [`chief-warden-branding.png`](screenshots/management/chief-warden-branding.png) |
| **Institutional Audit Ledger** | `/app/chief-warden/audit` | Append-only SHA-256 chained event history for SIT operations. | [`chief-warden-audit.png`](screenshots/management/chief-warden-audit.png) |
| **Platform Support Requests** | `/app/platform-requests` | Institution-initiated support grants and change requests to platform staff. | [`platform-requests.png`](screenshots/management/platform-requests.png) |
| **Workspace Settings** | `/app/settings` | Personal display and preference settings. | [`settings.png`](screenshots/management/settings.png) |

---

## 8. Spatial, Office & Student Workflows (`9` Screenshots)

| Workflow | Route | Persona | Screenshot |
| --- | --- | --- | --- |
| **Floor-Plan CAD Studio** | `/app/chief-warden/floor-plans` | Chief Warden (SIT) | [`chief-warden-floor-plans.png`](screenshots/workflows/chief-warden-floor-plans.png) |
| **Branding Configuration Modal** | `/app/chief-warden/branding` (Modal) | Chief Warden (SIT) | [`branding-modal.png`](screenshots/workflows/branding-modal.png) |
| **Student Verification Queue** | `/app/hostel-office/students` | Hostel Office (SIT) | [`hostel-office-students.png`](screenshots/workflows/hostel-office-students.png) |
| **Building Proposals & Inventory** | `/app/hostel-office/buildings` | Hostel Office (SIT) | [`hostel-office-buildings.png`](screenshots/workflows/hostel-office-buildings.png) |
| **Fees, Keys & Departure Clearance** | `/app/hostel-office/clearance` | Hostel Office (SIT) | [`hostel-office-clearance.png`](screenshots/workflows/hostel-office-clearance.png) |
| **Student Accommodation View** | `/app/student/accommodation` | Student (SIT) | [`student-accommodation.png`](screenshots/workflows/student-accommodation.png) |
| **Student Applications & Waiting Pool** | `/app/student/applications` | Student (SIT) | [`student-applications.png`](screenshots/workflows/student-applications.png) |
| **Student Documents & Verification** | `/app/student/documents` | Student (SIT) | [`student-documents.png`](screenshots/workflows/student-documents.png) |
| **Student Complaints & Room Requests** | `/app/student/requests` | Student (SIT) | [`student-requests.png`](screenshots/workflows/student-requests.png) |

---

## 9. Developer Control Plane (`/dev/*` — `21` Screenshots)

| Console Screen | Route | Highlights | Screenshot |
| --- | --- | --- | --- |
| **Operations Center Overview** | `/dev` | Platform-wide operational summary, health checks, and quick navigation. | [`dev-overview.png`](screenshots/admin/dev-overview.png) |
| **Institutions & 10-Step Provisioning** | `/dev/institutions` | **Siddaganga Institute of Technology** `ACTIVE` with `10/10` provisioning steps `COMPLETED` and `100%` operational readiness. | [`dev-institutions.png`](screenshots/admin/dev-institutions.png) |
| **Global Org & Hierarchy** | `/dev/hierarchy` | Cross-tenant organizational structure and building graph console. | [`dev-hierarchy.png`](screenshots/admin/dev-hierarchy.png) |
| **Approval Center** | `/dev/approvals` | Multi-stage approval queue with mandatory audit reasons. | [`dev-approvals.png`](screenshots/admin/dev-approvals.png) |
| **Configuration Studio — Roles** | `/dev/studio` (Roles) | 3-namespace Role & Permission Studio (`PLATFORM_ROLE`, `INSTITUTIONAL_ROLE`, `USER_CATEGORY`). | [`dev-studio-roles.png`](screenshots/admin/dev-studio-roles.png) |
| **Configuration Studio — Feature Flags** | `/dev/studio` (Feature Flags) | Per-institution rollout controls and template policy defaults. | [`dev-studio-flags.png`](screenshots/admin/dev-studio-flags.png) |
| **Platform Staff & Operators** | `/dev/operators` | Restricted `__PLATFORM__` staff roster and invitations. | [`dev-operators.png`](screenshots/admin/dev-operators.png) |
| **Office Personnel Directory** | `/dev/office-personnel` | Tier-2 institutional office staff directory isolated from platform staff. | [`dev-office-personnel.png`](screenshots/admin/dev-office-personnel.png) |
| **Users & Bulk Import Directory** | `/dev/users-directory` | Ordinary user directory with safe CSV/JSON bulk onboarding tools. | [`dev-users-directory.png`](screenshots/admin/dev-users-directory.png) |
| **Database Admin — Overview** | `/dev/database` (Overview) | Environment-aware database overview (displays isolated local harness state during ephemeral capture). | [`dev-database-overview.png`](screenshots/admin/dev-database-overview.png) |
| **Database Admin — Collection Explorer** | `/dev/database` (Explorer) | Redacted read/query explorer blocking credential hashes and protected ledgers. | [`dev-database-explorer.png`](screenshots/admin/dev-database-explorer.png) |
| **Database Admin — Integrity & Indexes** | `/dev/database` (Integrity) | Referential integrity, occupancy conflict, and ledger verification checks. | [`dev-database-integrity.png`](screenshots/admin/dev-database-integrity.png) |
| **Support & Assistance Grants** | `/dev/support` | Time-bounded, institution-approved support access grants. | [`dev-support.png`](screenshots/admin/dev-support.png) |
| **Requests & Issues Queue** | `/dev/requests` | Incoming onboarding requests and institutional issue tickets. | [`dev-requests.png`](screenshots/admin/dev-requests.png) |
| **Repository & GitHub Integration** | `/dev/repository` | Optional GitHub repository status and webhook metadata. | [`dev-repository.png`](screenshots/admin/dev-repository.png) |
| **Deployments Overview** | `/dev/deployments` | Deployment readiness and release summary. | [`dev-deployments.png`](screenshots/admin/dev-deployments.png) |
| **Storage Diagnostics** | `/dev/diagnostics` | Diagnostic checks and storage health reporting. | [`dev-diagnostics.png`](screenshots/admin/dev-diagnostics.png) |
| **Modules Catalog** | `/dev/modules` | Modular capability registry per institution. | [`dev-modules.png`](screenshots/admin/dev-modules.png) |
| **Platform Audit Ledger** | `/dev/audit` | Tamper-evident audit events across control-plane mutations. | [`dev-audit.png`](screenshots/admin/dev-audit.png) |
| **Platform Configuration** | `/dev/configuration` | Global identity and operational configuration surface. | [`dev-configuration.png`](screenshots/admin/dev-configuration.png) |
| **Security Governance** | `/dev/security` | Security invariants, session revocation posture, and access boundaries. | [`dev-security.png`](screenshots/admin/dev-security.png) |

---

## 10. Error Cards, Guards, Help Drawer & Not-Found States (`7` Screenshots)

| State | Trigger | What It Verifies | Screenshot |
| --- | --- | --- | --- |
| **Public 404 Not Found** | `/does-not-exist` | Clean public 404 page with Help link and recovery navigation. | [`not-found-public.png`](screenshots/states/not-found-public.png) |
| **Institution Portal Not Found (8-Question Card)** | `/i/demo` | Explains why `"demo"` is not automatically created as a live institution, with concrete next steps, links to `/institutions` and `/help`, and a redacted safe issue report trigger. | [`portal-not-found-demo.png`](screenshots/states/portal-not-found-demo.png) |
| **Developer Invalid Login Error** | `/dev` (wrong password) | Server-enforced HTTP `401` surfaced cleanly in UI without leaking account existence details. | [`dev-login-error.png`](screenshots/states/dev-login-error.png) |
| **Experience Separation Guard** | Platform Owner -> `/app/chief-warden` | Strictly prevents `__PLATFORM__` staff from entering institutional `/app/*` consoles. | [`experience-separation-guard.png`](screenshots/states/experience-separation-guard.png) |
| **In-Shell 404** | `/app/nonexistent-workspace` | Unknown `/app/*` routes stay cleanly inside `AppShell`. | [`not-found-app-shell.png`](screenshots/states/not-found-app-shell.png) |
| **Student Permission Denied (403)** | Student -> `/app/chief-warden` | Server and UI enforce strict RBAC blocking `ORDINARY_USER` from admin consoles. | [`permission-denied-student.png`](screenshots/states/permission-denied-student.png) |
| **Contextual Help Drawer** | `/app/chief-warden` -> `Help` | Slide-over Help, Demos & Troubleshooting drawer inside `AppShell` without losing workspace state. | [`help-drawer.png`](screenshots/states/help-drawer.png) |

---

## 11. Mobile Responsive Views (`390×844` — `8` Screenshots)

All 8 mobile captures recorded **`0px` horizontal overflow** (`scrollWidth - clientWidth <= 2`).

| Screen | Route | Overflow | Screenshot |
| --- | --- | ---: | --- |
| Platform Home Gateway | `/` | `0px` | [`home-mobile.png`](screenshots/mobile/home-mobile.png) |
| Institutions Directory | `/institutions` | `0px` | [`institutions-mobile.png`](screenshots/mobile/institutions-mobile.png) |
| SIT Public Portal | `/i/sit` | `0px` | [`institution-sit-mobile.png`](screenshots/mobile/institution-sit-mobile.png) |
| SIT Sign-In | `/i/sit/login` | `0px` | [`login-mobile.png`](screenshots/mobile/login-mobile.png) |
| Help & Guidance Center | `/help` | `0px` | [`help-mobile.png`](screenshots/mobile/help-mobile.png) |
| Developer Overview | `/dev` | `0px` | [`dev-overview-mobile.png`](screenshots/mobile/dev-overview-mobile.png) |
| Chief Warden Workspace | `/app/chief-warden` | `0px` | [`chief-warden-mobile.png`](screenshots/mobile/chief-warden-mobile.png) |
| Student Dashboard | `/app/student` | `0px` | [`student-mobile.png`](screenshots/mobile/student-mobile.png) |

---

## 12. Known Observations & Scope Notes

- **React Key Warning Observed During Capture**: Automated console checks during the 84-screen capture recorded `0` page errors, `0` unexpected HTTP errors, and `1` React warning (`unique "key" prop` inside `DeveloperControlPlane`). It did not affect rendering or functionality.
- **Database Admin Telemetry in Ephemeral Capture**: Because `/dev/database` screenshots were captured against an isolated `os.tmpdir()` harness (zero connection to production `dormex-sit` or AI Studio Firestore), live cloud cluster counters are intentionally absent rather than mocked.
- **Slug Note (`sit` vs `demo-clg`)**: This documentation showcase uses the clean slug `/i/sit` in the isolated ephemeral harness. For one-time AI Studio synthetic testing seeds, refer to [`DATABASE_SEEDING.md`](DATABASE_SEEDING.md) (`scripts/seed/populate-sit-demo-once.ts`).

---

## 13. Complete Screenshot Index (`84` Files)

| # | File | Route | Persona | Viewport | Mode |
| ---: | --- | --- | --- | --- | --- |
| 1 | `docs/screenshots/public/home-desktop.png` | `/` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 2 | `docs/screenshots/public/institutions-directory.png` | `/institutions` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 3 | `docs/screenshots/public/platform-overview.png` | `/platform` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 4 | `docs/screenshots/public/security-overview.png` | `/security` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 5 | `docs/screenshots/public/about.png` | `/about` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 6 | `docs/screenshots/public/contact.png` | `/contact` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 7 | `docs/screenshots/public/request-access.png` | `/request-access` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 8 | `docs/screenshots/public/request-status.png` | `/request-status` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 9 | `docs/screenshots/public/privacy.png` | `/privacy` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 10 | `docs/screenshots/public/terms.png` | `/terms` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 11 | `docs/screenshots/public/institution-sit-home.png` | `/i/sit` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 12 | `docs/screenshots/public/institution-sit-about.png` | `/i/sit/about` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 13 | `docs/screenshots/public/institution-sit-notices.png` | `/i/sit/notices` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 14 | `docs/screenshots/public/institution-sit-contact.png` | `/i/sit/contact` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 15 | `docs/screenshots/public/help-center.png` | `/help` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 16 | `docs/screenshots/public/help-guides.png` | `/help` (Guides & FAQ) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 17 | `docs/screenshots/public/help-errors.png` | `/help` (Errors Explained) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 18 | `docs/screenshots/public/help-demos.png` | `/help` (Live Demos) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 19 | `docs/screenshots/public/help-glossary.png` | `/help` (Glossary) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 20 | `docs/screenshots/public/help-troubleshooter.png` | `/help` (Troubleshooter) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 21 | `docs/screenshots/public/help-status.png` | `/help` (System Status) | Public | `1440×900` (full) | `isolated-ephemeral` |
| 22 | `docs/screenshots/auth/login-global.png` | `/login` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 23 | `docs/screenshots/auth/login-institution-sit.png` | `/i/sit/login` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 24 | `docs/screenshots/auth/dev-login.png` | `/dev` | Unauthenticated | `1440×900` (full) | `isolated-ephemeral` |
| 25 | `docs/screenshots/dashboard/chief-warden-allocations.png` | `/app/chief-warden` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 26 | `docs/screenshots/dashboard/chief-warden-dark-mode.png` | `/app/chief-warden` (Dark) | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 27 | `docs/screenshots/dashboard/hostel-office-overview.png` | `/app/hostel-office` | Hostel Office (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 28 | `docs/screenshots/dashboard/warden-workspace.png` | `/app/warden` | Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 29 | `docs/screenshots/dashboard/deputy-warden-workspace.png` | `/app/deputy-warden` | Deputy Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 30 | `docs/screenshots/dashboard/student-dashboard.png` | `/app/student` | Student (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 31 | `docs/screenshots/dashboard/notifications.png` | `/app/notifications` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 32 | `docs/screenshots/dashboard/profile.png` | `/app/profile` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 33 | `docs/screenshots/management/chief-warden-policies.png` | `/app/chief-warden/policies` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 34 | `docs/screenshots/management/chief-warden-structure.png` | `/app/chief-warden/structure` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 35 | `docs/screenshots/management/chief-warden-governance.png` | `/app/chief-warden/governance` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 36 | `docs/screenshots/management/chief-warden-branding.png` | `/app/chief-warden/branding` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 37 | `docs/screenshots/management/chief-warden-audit.png` | `/app/chief-warden/audit` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 38 | `docs/screenshots/management/platform-requests.png` | `/app/platform-requests` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 39 | `docs/screenshots/management/settings.png` | `/app/settings` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 40 | `docs/screenshots/workflows/chief-warden-floor-plans.png` | `/app/chief-warden/floor-plans` | Chief Warden (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 41 | `docs/screenshots/workflows/branding-modal.png` | `/app/chief-warden/branding` (Modal) | Chief Warden (SIT) | `1440×900` (viewport) | `isolated-ephemeral` |
| 42 | `docs/screenshots/workflows/hostel-office-students.png` | `/app/hostel-office/students` | Hostel Office (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 43 | `docs/screenshots/workflows/hostel-office-buildings.png` | `/app/hostel-office/buildings` | Hostel Office (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 44 | `docs/screenshots/workflows/hostel-office-clearance.png` | `/app/hostel-office/clearance` | Hostel Office (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 45 | `docs/screenshots/workflows/student-accommodation.png` | `/app/student/accommodation` | Student (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 46 | `docs/screenshots/workflows/student-applications.png` | `/app/student/applications` | Student (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 47 | `docs/screenshots/workflows/student-documents.png` | `/app/student/documents` | Student (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 48 | `docs/screenshots/workflows/student-requests.png` | `/app/student/requests` | Student (SIT) | `1440×900` (full) | `isolated-ephemeral` |
| 49 | `docs/screenshots/admin/dev-overview.png` | `/dev` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 50 | `docs/screenshots/admin/dev-institutions.png` | `/dev/institutions` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 51 | `docs/screenshots/admin/dev-hierarchy.png` | `/dev/hierarchy` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 52 | `docs/screenshots/admin/dev-approvals.png` | `/dev/approvals` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 53 | `docs/screenshots/admin/dev-studio-roles.png` | `/dev/studio` (Roles) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 54 | `docs/screenshots/admin/dev-studio-flags.png` | `/dev/studio` (Flags) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 55 | `docs/screenshots/admin/dev-operators.png` | `/dev/operators` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 56 | `docs/screenshots/admin/dev-office-personnel.png` | `/dev/office-personnel` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 57 | `docs/screenshots/admin/dev-users-directory.png` | `/dev/users-directory` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 58 | `docs/screenshots/admin/dev-database-overview.png` | `/dev/database` (Overview) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 59 | `docs/screenshots/admin/dev-database-explorer.png` | `/dev/database` (Explorer) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 60 | `docs/screenshots/admin/dev-database-integrity.png` | `/dev/database` (Integrity) | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 61 | `docs/screenshots/admin/dev-support.png` | `/dev/support` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 62 | `docs/screenshots/admin/dev-requests.png` | `/dev/requests` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 63 | `docs/screenshots/admin/dev-repository.png` | `/dev/repository` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 64 | `docs/screenshots/admin/dev-deployments.png` | `/dev/deployments` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 65 | `docs/screenshots/admin/dev-diagnostics.png` | `/dev/diagnostics` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 66 | `docs/screenshots/admin/dev-modules.png` | `/dev/modules` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 67 | `docs/screenshots/admin/dev-audit.png` | `/dev/audit` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 68 | `docs/screenshots/admin/dev-configuration.png` | `/dev/configuration` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 69 | `docs/screenshots/admin/dev-security.png` | `/dev/security` | Platform Owner | `1440×900` (full) | `isolated-ephemeral` |
| 70 | `docs/screenshots/states/not-found-public.png` | `/does-not-exist` | Public | `1440×900` (viewport) | `isolated-ephemeral` |
| 71 | `docs/screenshots/states/portal-not-found-demo.png` | `/i/demo` | Public | `1440×900` (full) | `isolated-ephemeral` |
| 72 | `docs/screenshots/states/dev-login-error.png` | `/dev` (invalid login) | Unauthenticated | `1440×900` (full) | `isolated-ephemeral` |
| 73 | `docs/screenshots/states/experience-separation-guard.png` | `/app/chief-warden` | Platform Owner | `1440×900` (viewport) | `isolated-ephemeral` |
| 74 | `docs/screenshots/states/not-found-app-shell.png` | `/app/nonexistent-workspace` | Chief Warden (SIT) | `1440×900` (viewport) | `isolated-ephemeral` |
| 75 | `docs/screenshots/states/permission-denied-student.png` | `/app/chief-warden` | Student (SIT) | `1440×900` (viewport) | `isolated-ephemeral` |
| 76 | `docs/screenshots/states/help-drawer.png` | `/app/chief-warden` (Help Drawer) | Chief Warden (SIT) | `1440×900` (viewport) | `isolated-ephemeral` |
| 77 | `docs/screenshots/mobile/home-mobile.png` | `/` | Public (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 78 | `docs/screenshots/mobile/institutions-mobile.png` | `/institutions` | Public (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 79 | `docs/screenshots/mobile/institution-sit-mobile.png` | `/i/sit` | Public (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 80 | `docs/screenshots/mobile/login-mobile.png` | `/i/sit/login` | Public (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 81 | `docs/screenshots/mobile/help-mobile.png` | `/help` | Public (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 82 | `docs/screenshots/mobile/dev-overview-mobile.png` | `/dev` | Platform Owner (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 83 | `docs/screenshots/mobile/chief-warden-mobile.png` | `/app/chief-warden` | Chief Warden (Mobile) | `390×844` (full) | `isolated-ephemeral` |
| 84 | `docs/screenshots/mobile/student-mobile.png` | `/app/student` | Student (Mobile) | `390×844` (full) | `isolated-ephemeral` |
