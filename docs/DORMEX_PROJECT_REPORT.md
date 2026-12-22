# DORMEX — Technical Project Report

## 1. Executive Summary

**DORMEX** is a multi-tenant, policy-governed institutional accommodation, spatial floor-plan governance, and platform operations system designed for universities, colleges, and residential schools.

Its governing architectural invariant is:

> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

Every route, visual action, role assignment, allocation claim, floor-plan revision, and database administrative operation is enforced server-side with `HttpOnly` sessions, session-bound CSRF validation, RBAC + ABAC + relationship-graph checks, and append-only SHA-256 hash-chained audit ledgers.

---

## 2. Intended Users & Three-Tier Identity Model

DORMEX strictly isolates three account categories (`src/domain/threeTierIdentityEngine.ts`) across **3 permission namespaces** and **84 registry keys** (`src/domain/permissionRegistry.ts`, zero billing/pricing/subscription keys):

| Account Category | Role Namespace | Canonical Role(s) | Scope | Primary Responsibility |
|---|---|---|---|---|
| `PLATFORM_STAFF` | `PLATFORM_ROLE` | `DEVELOPER_OBSERVER` (`PLATFORM_OWNER` authority) | `__PLATFORM__` | Institution onboarding, 10-step provisioning, approvals, config studio, database administration, support grants, technical audits. Zero direct access to tenant workspaces. |
| `OFFICE_PERSONNEL` | `INSTITUTIONAL_ROLE` | `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `CHIEF_WARDEN`, `ALLOCATION_OFFICER`, `INSTITUTIONAL_AUDITOR`, `HOSTEL_OFFICE`, `WARDEN`, `DEPUTY_WARDEN` | Institution or assigned Building | Governance, policy simulation, 20/15/5 allocation cycles, floor-plan revisions, student verification, fee clearance, key dispatch, supervision & audits. |
| `ORDINARY_USER` | `USER_CATEGORY` | `STUDENT` | `SELF` (`user.studentId`) | Document upload, waiting-room turns, interactive cot booking, fee tracking, complaints, room transfers. Never granted admin routes or privileges. |

---

## 3. Major Modules & Subsystems

1. **Public Discovery & Tenant White-Label Portals** (`HomePage.tsx`, `InstitutionPublicSite.tsx`, `PublicPages.tsx`): Zero hardcoded institution identity; resolves active campuses live from `/api/v1/public/institutions`.
2. **20 / 15 / 5 Allocation & Waiting Room Engine** (`src/domain/engine.ts`): Total cycle cap `20` = `15` Standard (`75%`) + `5` Priority (`25%`). Standard claims cannot consume protected priority places while `priorityWindowOpen === true`. Decouples physical cot counts from cycle admission limits.
3. **Transactional SVG Floor-Plan CAD Studio** (`FloorPlanVisualizer.tsx`, `src/domain/revisionEngine.ts`): Three-pane spatial editor with rulers, minimap, map/list modes, SVG sanitizer, and draft-to-publish revision lifecycle (`DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED`) with active-occupancy protection (`REASSIGN_TO_SEAT`).
4. **Five-Graph Organizational Hierarchy & Role Builder** (`HierarchyAndRoleBuilder.tsx`, `src/domain/hierarchyEngine.ts`): Separates physical containment, org membership, reporting lines, authority scopes, and occupancy edges with cycle & escalation detection.
5. **Configurable Policy Engine** (`PolicyEngineWorkspace.tsx`, `src/domain/policyEngine.ts`): Versioned allocation & disciplinary policies with read-only simulations that preserve existing confirmed allocations on activation.
6. **Institutional Governance, Sharing & Handover** (`GovernanceWorkspace.tsx`, `src/domain/governanceEngine.ts`): Multi-role assignments, expiring temporary delegations, resource visibility, handover records, and support grants.
7. **Platform Control Plane** (`DeveloperControlPlane.tsx`, `src/components/control-plane/*`): 18 dedicated `/dev/*` operations workspaces including 10-step idempotent tenant provisioning, separation-of-duties approval center, 3-namespace role studio, feature flags, three-tier account directories, and scoped support grants.
8. **Database Administration Center** (`DatabaseAdminPanel.tsx`, `src/domain/databaseAdminEngine.ts`): Cluster stats, 39 cataloged collections, paginated explorer with credential redaction, safe query/aggregate workbench, integrity & index checks, export/import, and SHA-256 verified safeguard snapshots. Protected ledgers reject direct mutation (`403 PROTECTED_LEDGER_IMMUTABLE`).

---

## 4. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript 7, Vite 8, Tailwind CSS 4, `lucide-react`, `vite-plugin-pwa`, native `fetch` via `src/lib/apiClient.ts` |
| **Backend** | Node.js 22, Express 4, `ws` (WebSocket), `esbuild` production bundles (`dist-server/{server,worker,cron,migrate}.mjs`) |
| **Database & Storage** | MongoDB Atlas (`mongodb` v7 driver, replica set ACID transactions, `$jsonSchema` validators), MongoDB GridFS (`dormex_files`), optional S3-compatible object storage, `local_transactional` isolated dev/test adapter |
| **Security & Auth** | `crypto.scryptSync` password hashing, `crypto.timingSafeEqual`, 256-bit `HttpOnly; SameSite=Lax` sessions, session-bound `X-CSRF-Token`, SHA-256 audit hash chaining, SVG sanitization |
| **Quality & CI** | `tsc --noEmit`, `oxlint`, Prettier, Node built-in test runner (`tsx --test`), AST-based Config & API Integrity Gate, `playwright-core` E2E, GitHub Actions + CodeQL |

---

## 5. High-Level Architecture & Database Design

```mermaid
flowchart TB
    UI["React 19 SPA (57 Canonical Routes)"] -->|"HTTP + Cookie + CSRF / WS"| Express["Express API (326 Endpoints) + WebSocket Hub"]
    Express --> Auth["Session Auth & Live Revocation Gate"]
    Express --> Domain["Domain Engines (Allocation, Revision, Hierarchy, Policy, Governance, Control Plane, DB Admin)"]
    Domain --> Repo["Repository Capability Layer (src/domain/repository.ts)"]
    Repo --> Mongo["MongoDB Atlas (MONGODB_URI)"]
    Repo --> GridFS["GridFS / S3 Object Storage"]
    Worker["Background Worker & Cron"] --> Mongo
```

- **Schema Migrations**: `8` monotonic, idempotent migrations applied (`20261207_001` through `20261207_008_three_tier_identity_and_db_admin`), confirmed live via `GET /readyz` (`appliedMigrationsCount: 8`).
- **Collection Catalog**: `39` collections cataloged in the Database Admin Center (`dormex_institutions`, `dormex_users`, `dormex_roles`, `dormex_buildings`, `dormex_rooms`, `dormex_seats`, `dormex_students`, `dormex_allocation_cycles`, `dormex_audit_events`, `dormex_sessions`, `dormex_db_snapshots`, etc.).
- **Five Separate Relationship Graphs**:
  1. `physicalContainmentEdges` (`Campus -> Building -> Floor -> Room -> Seat`)
  2. `orgMembershipEdges` (`Institution -> Campus/Department -> Member`)
  3. `reportingEdges` (`Deputy Warden -> Warden -> Chief Warden`)
  4. `authorityEdges` (`Principal -> Role -> Scope`)
  5. `occupancyEdges` (`Student -> Seat Allocation`)

---

## 6. Authentication, Authorization & Security Controls

- **Zero hardcoded passwords or client-side persona switchers**: Runtime credential rotation requires an authenticated Chief Warden or authorized Platform Developer (`POST /api/auth/provision-evaluation-credential`).
- **Fail-closed session & revocation checks**: Every HTTP request and WebSocket frame validates active status, `sessionVersion`, and (for `DEPUTY_WARDEN`) active supervising `Warden`.
- **Cross-experience & cross-tenant isolation**: `__PLATFORM__` sessions are blocked from `/app/*` workspaces; institutional sessions are blocked from `/api/v1/developer/control-plane/*` (`403`).
- **Audit immutability**: Application appends SHA-256 hash-chained records with secret-key redaction (`redactSensitivePayload`). Production write-once enforcement additionally requires restricting MongoDB application credentials to insert/read-only on `dormex_audit_events`.

---

## 7. UI Showcase Highlights

Full interactive documentation and all **75 captured screenshots** (68 desktop `1440×900`, 7 mobile `390×844`, 0 errors, 0px overflow) live in [`docs/UI_SHOWCASE.md`](UI_SHOWCASE.md). Representative highlights:

- Public gateway & directory: [`home-desktop.png`](screenshots/public/home-desktop.png), [`institution-sit-home.png`](screenshots/public/institution-sit-home.png)
- Developer Control Plane: [`dev-overview.png`](screenshots/admin/dev-overview.png), [`dev-database-overview.png`](screenshots/admin/dev-database-overview.png), [`dev-studio-roles.png`](screenshots/admin/dev-studio-roles.png)
- Institutional workspaces: [`chief-warden-allocations.png`](screenshots/dashboard/chief-warden-allocations.png), [`chief-warden-floor-plans.png`](screenshots/workflows/chief-warden-floor-plans.png), [`warden-workspace.png`](screenshots/dashboard/warden-workspace.png), [`student-dashboard.png`](screenshots/dashboard/student-dashboard.png)

---

## 8. Testing, Verification & CI/CD

### Verification Suites (`package.json`)
- **Static & Governance**: `npm run lint` (`tsc --noEmit`), `npm run lint:static` (`oxlint`), `npm run format:check` (`prettier`), `npm run check:ci-config`, `npm run check:integrity` (AST Config & API Integrity Gate), `npm run test:integrity`, `npm run check:migrations`, `npm run check:security`.
- **Core Domain & Security Suites**: `npm run test:core` (engine, platform control plane, database admin & authority, SIT Tumkur foundation, navigation consistency, adversarial security).
- **Database Integration**: `npm run test:mongo` (isolated MongoDB 8 replica set `rs0` + GridFS).
- **Production Bundle & E2E**: `npm run build`, `npm run check:integrity:bundle`, `npm run smoke:prod`, `npm run test:e2e` (`playwright-core`).

### CI/CD Architecture (`.github/workflows/`)
- **`ci.yml`**: Runs on PRs and pushes to `staging` and `main`, producing the single required **`CI Gate`** check.
- **`security.yml`**: CodeQL SAST (`javascript-typescript`).
- **`container-smoke.yml`**: Same-repo PR Docker image build & ephemeral health/migration smoke verification.
- **`scheduled-maintenance.yml`**: Weekly lockfile, audit drift, migration, and optional live health probe checks.
- **`.github/dependabot.yml`**: Targets `staging`, groups `github/codeql-action*`, ignores breaking `semver-major` bumps for `typescript`, `@types/node`, `express`, and `@types/express`.

---

## 9. Deployment Architecture & Current Status

| Capability / Area | Status | Evidence / Reality |
|---|---|---|
| Core SPA + Express API + WebSocket + MongoDB Atlas + GridFS | **Verified Working** | Running live on port `3000` inside AI Studio Cloud Run (`GET /readyz` -> `200`, `appliedMigrationsCount: 8`, `2` active institutions). |
| Public websites, auth gates, all 5 institutional role workspaces, all 18 `/dev/*` Control Plane views | **Verified Working** | 75 genuine Playwright screenshots captured with `0` errors and `0px` overflow. |
| GitHub Actions CI/CD, Dependabot v2 & Config/API Integrity Gate | **Implemented Locally** | Verified via `check:ci-config`, `format:check`, `tsc`, and `compile_applet`; requires push to GitHub and Repository Ruleset activation by maintainer. |
| Vercel Production Frontend (`https://dormex-sit-five.vercel.app/`) | **Static Only (Partial)** | Serves static `dist/` bundle with empty `VITE_API_BASE_URL`; not connected to a separate independent backend host yet. |
| Independent Backend Hosting (`render.yaml`, `railway.json`, `fly.toml`, `Dockerfile`) | **Prepared / Planned** | Config manifests exist in repo; `render.yaml` requires minor updates before production cutover (see Section 10). |
| Optional GitHub App Integration (`/dev/repository`) | **Optional / Unconfigured** | Adapter code exists; no GitHub App credentials configured in this runtime. |

---

## 10. Known Limitations & Unfinished Items

1. **Vercel ↔ Backend Split**: The Vercel deployment currently serves static files only while the live database-connected backend runs in Google AI Studio's Cloud Run runtime.
2. **Legacy `render.yaml` Adjustments Needed**: Before migrating to Render, update `preDeployCommand` build ordering, dev-dependency install flags if needed, and multi-origin `FRONTEND_URL`/CORS handling.
3. **Express 5 Major Upgrade Blocked**: `server.ts` uses Express 4 wildcard routing (`app.get('*', ...)`) and `@types/express` v4 `req.params` typing; upgrading to Express 5 requires a dedicated migration PR (currently blocked via `.github/dependabot.yml`).
4. **MongoDB Atlas Audit Immutability Role**: Application-layer hash chaining is enforced; strict database-level write-once immutability requires configuring a dedicated insert/read-only MongoDB Atlas role for `dormex_audit_events`.
5. **Minor Mobile / Modal UI Polish**: Narrow mobile (`390×844`) Cycle ID header wrapping on `/app/chief-warden` and tight bottom spacing inside the Branding Configuration Modal at `900px` height (documented in `docs/UI_SHOWCASE.md`).
6. **External GitHub Admin Tasks**: Pushing updated `.github/dependabot.yml` to `main`/`staging`, closing/rebasing Dependabot PRs, and applying GitHub Branch Rulesets remain manual maintainer actions.

---

## 11. Future Improvements

- Complete independent persistent backend hosting migration (Render, Railway, or Fly.io) and wire Vercel `VITE_API_BASE_URL` for clean `staging` Preview and `main` Production parity.
- Perform a coordinated Express 5 + Node 26 upgrade in a dedicated migration branch.
- Tighten mobile header stacking on `/app/chief-warden` and modal footer padding inside `BrandingAndIdentityModal`.
- Expand Playwright screenshot coverage to include populated `/dev/requests/:id`, MongoDB Atlas-connected `/dev/database` query/aggregate outputs, and remaining Config Studio sub-tabs once a dedicated non-production Atlas staging database is attached.
- Configure Atlas Cloud Backup / PITR alerts and dedicated insert-only DB privileges on `dormex_audit_events`.
