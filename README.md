# DORMEX — Institutional Accommodation & Spatial Governance Platform

Multi-tenant, policy-governed campus hostel management, priority-aware seat allocation (`20 / 15 / 5`), transactional SVG floor-plan governance, organizational hierarchy modeling, and platform operations control plane.

> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

> **Documentation Website (GitHub Actions → GitHub Pages, separate from Vercel)**:  
> Planned/configured URL once GitHub Pages (**Source: GitHub Actions**) is enabled on `snehil-pandey/DORMEX-SIT`: **`https://snehil-pandey.github.io/DORMEX-SIT/docs/`**  
> Source docs: [`docs/index.md`](docs/index.md) · Admin guide: [`docs/COLLEGE_ADMIN_GUIDE.md`](docs/COLLEGE_ADMIN_GUIDE.md) · Visual showcase: [`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md) · Hosting setup: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)

---

## 1. Project Overview

DORMEX separates residential campus operations into **three strictly isolated web experiences** standardized on **Firebase + Vercel + GitHub**:

- **Public Platform & Institutional Portals** (`/`, `/institutions`, `/i/:slug/*`, `/request-access`, `/request-status`) — Zero hardcoded tenant identity; institutions expose their own white-label public sites, terminology (`Hostel`/`Hall`, `Cot`/`Bed`), notices, and branded sign-in portals.
- **Authenticated Institutional Application** (`/app/*`) — Dedicated workspaces for Chief Wardens / Owners / Admins, Hostel Office staff, Wardens, Deputy Wardens, and Students.
- **Developer Control Plane** (`/dev/*`, `/devographics/*`) — Separate `__PLATFORM__` console for onboarding, 10-step idempotent provisioning, approvals, 3-namespace role studio, feature flags, three-tier account directories, Database Admin Center, and scoped support grants.

---

## 2. Application Architecture

```mermaid
flowchart TB
    Browser["React 19 + Vite 8 + Tailwind CSS 4 + PWA"] -->|"HTTPS /api/*"| Vercel["Vercel Serverless Functions (api/**/*.ts)"]
    Browser -->|"Firebase Auth + Security Rules"| Firebase["Firebase (Cloud Firestore, Realtime Database, Auth)"]
    Vercel -->|"Firebase Admin SDK"| Firebase
    Browser -->|"Local Dev / Verification"| LocalAPI["Local Express Server (tsx server.ts, port 3000)"]
    LocalAPI --> Domain["Domain Engines (Allocation, CAD Revisions, 5-Graph Hierarchy, Policy, DB Admin)"]
```

- **Frontend**: React 19, TypeScript 7 (`src/vite-env.d.ts` scoped Vite/PWA types), Vite 8, Tailwind CSS 4, `lucide-react`, `vite-plugin-pwa`, centralized `src/lib/firebaseClient.ts` + `src/lib/firebaseRealtime.ts` + `src/lib/apiClient.ts`.
- **Data, Realtime & Auth**: **Firebase** (Cloud Firestore, Realtime Database, Firebase Authentication, deny-by-default `firestore.rules` & `database.rules.json`, composite `firestore.indexes.json`). Zero MongoDB, GridFS, Render, Railway, Fly.io, or Cloud Run dependencies.
- **Hosting & CI/CD**: **Vercel** (frontend SPA & serverless `/api/*` with isolated `api/tsconfig.json`) + **Firebase Hosting** (static SPA deploys) + **GitHub Actions** (Firebase-independent CI) + **GitHub Pages** (documentation).
- **Spark Plan Security Boundary**: Direct client writes to privileged allocation/waiting-room/RBAC/audit/platform collections are strictly denied in `firestore.rules` and guarded in `src/lib/firebaseSparkGuards.ts`. Autonomous background cron/webhooks and server-side Custom Claims issuance require a trusted execution layer outside pure Spark static hosting.

---

## 3. Interface Showcase

Explore the complete visual documentation of all **57 canonical routes** and **75 captured screenshots** (desktop `1440×900` + mobile `390×844`, `0px` horizontal overflow) in **[`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md)**.

### Curated Screenshot Gallery

| Public Gateway (`/`) | Tenant Public Portal (`/i/sit-tumkur`) |
| :---: | :---: |
| ![Platform Home Gateway](docs/screenshots/public/home-desktop.png) | ![SIT Tumkur Public Portal](docs/screenshots/public/institution-sit-home.png) |

| Chief Warden — Allocations & 20/15/5 Cycles (`/app/chief-warden`) | Transactional Floor-Plan CAD Studio (`/app/chief-warden/floor-plans`) |
| :---: | :---: |
| ![Chief Warden Allocations](docs/screenshots/dashboard/chief-warden-allocations.png) | ![Floor-Plan CAD Studio](docs/screenshots/workflows/chief-warden-floor-plans.png) |

| Warden Supervision Workspace (`/app/warden`) | Student Residence Dashboard (`/app/student`) |
| :---: | :---: |
| ![Warden Workspace](docs/screenshots/dashboard/warden-workspace.png) | ![Student Dashboard](docs/screenshots/dashboard/student-dashboard.png) |

| Developer Control Plane Overview (`/dev`) | Database Admin Center (`/dev/database`) |
| :---: | :---: |
| ![Developer Operations Center](docs/screenshots/admin/dev-overview.png) | ![Database Admin Center](docs/screenshots/admin/dev-database-overview.png) |

| Role & Permission Studio (`/dev/studio`) | Mobile Responsive Layout (`390×844`) |
| :---: | :---: |
| ![Configuration Studio Roles](docs/screenshots/admin/dev-studio-roles.png) | ![Chief Warden Mobile View](docs/screenshots/mobile/chief-warden-mobile.png) |

> Browse every remaining screenshot (Hostel Office, Deputy Warden, Policy Engine, 5-Graph Hierarchy, Governance, Audit Ledger, Dark Mode, Auth Gates, 403/404 Guards, and all 7 mobile views) in **[`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md)**.

---

## 4. Key User Workflows

```mermaid
flowchart LR
    Onboarding["Public /request-access -> /dev/approvals -> 10-Step Provisioning"] --> Setup["Active Institution + Building Lifecycle + 20/15/5 Cycle"]
    Setup --> Student["Student Upload -> Hostel Office Verify -> Waiting Pool -> Atomic Cot Claim"]
    Student --> Residence["Fee Settlement -> Key Dispatch -> Complaints / Transfers -> Clearance"]
    Setup --> Spatial["Floor-Plan & Hierarchy Draft -> Validate Occupancy -> Approve -> Atomic Publish"]
```

Detailed Mermaid diagrams for architecture, authentication, role navigation, tenant provisioning, core workflows, and CI/CD live in [`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md#3-mermaid-workflow-diagrams).

---

## 5. Role & Permission Overview

Permissions are centralized in `src/domain/permissionRegistry.ts` (**84 keys**, zero billing/subscription keys) across **3 namespaces** and **10 canonical roles**:

| Account Category | Role(s) | Scope | Capabilities |
|---|---|---|---|
| `PLATFORM_STAFF` | `DEVELOPER_OBSERVER` (`PLATFORM_OWNER`) | `__PLATFORM__` | Institution lifecycle, approvals, studio, DB admin, support grants, audits. Blocked from `/app/*`. |
| `OFFICE_PERSONNEL` | `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `CHIEF_WARDEN` | Institution | Full institutional governance, building activation, revision publishing, policies, hierarchy, branding, audits. |
| `OFFICE_PERSONNEL` | `ALLOCATION_OFFICER`, `INSTITUTIONAL_AUDITOR` | Institution | Allocation cycle/round management or read-only audit & reporting access. |
| `OFFICE_PERSONNEL` | `HOSTEL_OFFICE` | Institution | Student verification, waiting pools, fee clearance, key dispatch, departure certificates, draft proposals. |
| `OFFICE_PERSONNEL` | `WARDEN` | Building | Assigned building supervision, Deputy appointments/overrides, room change approvals. |
| `OFFICE_PERSONNEL` | `DEPUTY_WARDEN` | Building (Dependent) | Delegated inspections & holds under an active supervising Warden. |
| `ORDINARY_USER` | `STUDENT` | `SELF` | Document uploads, waiting room turns, cot selection, complaints, room transfer requests. |

---

## 6. Development Setup

```bash
# 1. Install dependencies (Node.js 22+ recommended)
npm ci

# 2. Configure local environment (see .env.example — never commit secrets)
cp .env.example .env

# 3. Start full-stack dev server (Express API + Vite middleware on port 3000)
npm run dev

# 4. Run typecheck (root + Vercel api/tsconfig.json) and production build
npm run lint
npm run build
```

Health & readiness endpoints:
- `GET /healthz` — Liveness probe
- `GET /readyz` — Readiness probe (verifies DB connectivity & applied migration count)

---

## 7. Environment Configuration Overview

All environment variables are authoritatively cataloged in `src/domain/envConfig.ts`, `.env.example`, and [`docs/ENVIRONMENT_CONFIGURATION.md`](docs/ENVIRONMENT_CONFIGURATION.md).

| Variable | Purpose | Scope |
|---|---|---|
| `VITE_FIREBASE_API_KEY` / `AUTH_DOMAIN` / `PROJECT_ID` / `DATABASE_URL` / `APP_ID` | Public Firebase Web SDK identifiers (Firestore, RTDB, Auth) | Frontend (public) |
| `VITE_USE_FIREBASE_EMULATORS` / `VITE_FIREBASE_EMULATOR_HOST` | Optional local Firebase Emulator Suite toggle & host (dev/CI only) | Frontend (public) |
| `VITE_API_BASE_URL` | Optional API origin when pairing the SPA with a local or trusted server | Frontend (public) |
| `SESSION_SECRET` | HMAC session & CSRF signing key (local/trusted server runtime) | Server |
| `APP_URL` / `APP_ENV` | Canonical origin URL and environment marker (`development`, `staging`, `production`) | Server |
| `OBJECT_STORAGE_*` | Optional S3-compatible file store (Firebase Storage requires Blaze billing) | Server |
| `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` | Optional server-side bootstrap owner credentials | Server |

---

## 8. Testing & Verification Commands

```bash
npm run lint              # TypeScript typecheck (tsc --noEmit)
npm run lint:static       # oxlint static analysis
npm run format:check      # Prettier formatting check
npm run check:ci-config   # Validate workflows, Dependabot, lockfile & docs
npm run check:integrity   # AST Configuration & API Integrity Gate
npm run test:integrity    # Integrity gate unit tests
npm run check:migrations  # Migration monotonicity & idempotency check
npm run check:security    # Secret scan & dependency audit
npm run test:core         # Core domain, control plane, DB admin, SIT, nav & security suites
npm run build             # Build dist/ (frontend) + dist-server/*.mjs (backend)
npm run smoke:prod        # Compiled production bundle smoke verification
npm run test:e2e          # Isolated Playwright Chromium E2E suite
npm run ci:verify         # Complete local CI gate
```

---

## 9. Deployment Architecture

- **Branch Strategy**: Two permanent branches — `staging` (integration & manual QA) and `main` (production). Temporary feature branches merge via PR into `staging`, then promote manually via PR to `main` (zero auto-merge).
  - **CI/CD**: GitHub Actions (`.github/workflows/ci.yml`, `security.yml`, `scheduled-maintenance.yml`) validates PRs and pushes using the Firebase Emulator Suite (`auth,firestore,database`) without duplicating Vercel deployments.
- **Hosting Model**:
  - **Documentation Site (`docs/` → GitHub Pages)**: Hosted independently via `.github/workflows/deploy-docs.yml` (MkDocs Material) at `https://snehil-pandey.github.io/DORMEX-SIT/docs/` once GitHub Pages (**Source: GitHub Actions**) is enabled. Completely isolated from Vercel.
  - **Frontend SPA (`dist/`)**: Vercel (`vercel.json`).
  - **Data, Realtime & Auth**: Firebase (Cloud Firestore, Realtime Database, Firebase Authentication, `firestore.rules`, `database.rules.json`, `firestore.indexes.json`) targeting the Spark free tier. MongoDB Atlas, GridFS, Render, Railway, Fly.io, and Cloud Run have been removed.

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md), [`docs/deployment/HOSTING_AND_DEPLOYMENT.md`](docs/deployment/HOSTING_AND_DEPLOYMENT.md), and [`docs/BRANCH_PROTECTION.md`](docs/BRANCH_PROTECTION.md) for setup details.

---

## 10. Documentation Index

| Document | Contents |
|---|---|
| [`docs/index.md`](docs/index.md) | Documentation website homepage (GitHub Pages `/docs/`) |
| [`docs/UI_SHOWCASE.md`](docs/UI_SHOWCASE.md) | Complete visual showcase, all 57 routes, 6 Mermaid workflow diagrams, 75-screenshot index |
| [`docs/DORMEX_PROJECT_REPORT.md`](docs/DORMEX_PROJECT_REPORT.md) | Full technical project report, status matrix, limitations & roadmap |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Layered system design & five relationship graphs |
| [`docs/AUTHENTICATION.md`](docs/AUTHENTICATION.md) | Server-managed sessions, CSRF, scrypt, revocation & 3-tier identity |
| [`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md) | Zero-trust sessions, CSRF, RBAC/ABAC & trust boundaries |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Database model, protected ledgers & migration reference |
| [`docs/DATA_ARCHITECTURE.md`](docs/DATA_ARCHITECTURE.md) | 20/15/5 allocation policy, storage adapters & collection layout |
| [`docs/deployment/FIREBASE_SPARK_MIGRATION_PLAN.md`](docs/deployment/FIREBASE_SPARK_MIGRATION_PLAN.md) | Firebase Spark free-tier migration plan, security rules & trade-offs |
| [`docs/API_REFERENCE.md`](docs/API_REFERENCE.md) | Overview of 326 Express endpoints, auth headers & error codes |
| [`docs/USER_WORKFLOWS.md`](docs/USER_WORKFLOWS.md) | Operational lifecycles & revision workflows |
| [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) | Visual tokens, typography & shared UI primitives |
| [`docs/DEVELOPER_CONTROL_PLANE.md`](docs/DEVELOPER_CONTROL_PLANE.md) | Platform Control Plane architecture & governance |
| [`docs/ENVIRONMENT_CONFIGURATION.md`](docs/ENVIRONMENT_CONFIGURATION.md) | Complete environment-variable registry |
| [`docs/TESTING.md`](docs/TESTING.md) | Unit, security, MongoDB, integrity gate, smoke & E2E testing guide |
| [`docs/CI_CD_ARCHITECTURE.md`](docs/CI_CD_ARCHITECTURE.md) | Pipeline DAG, artifacts & integrity gate design |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Docs-only GitHub Pages vs. Vercel frontend vs. backend hosting |
| [`docs/BRANCH_PROTECTION.md`](docs/BRANCH_PROTECTION.md) | GitHub Rulesets for `staging` and `main` |
| [`docs/deployment/HOSTING_AND_DEPLOYMENT.md`](docs/deployment/HOSTING_AND_DEPLOYMENT.md) | Hosting-independent deployment & operations runbook |
| [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) | Subsystem readiness & test verification ledger |

