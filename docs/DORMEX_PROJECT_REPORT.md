# DORMEX — Technical Project Report

## 1. Executive Summary

**DORMEX** is a multi-tenant, policy-governed institutional accommodation, spatial floor-plan governance, and platform operations system designed for universities, colleges, and residential schools.

Its governing architectural invariant is:

> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

DORMEX standardizes on **Firebase (Cloud Firestore, Realtime Database, Authentication) + Vercel (SPA & Serverless `/api/*`) + GitHub (Actions CI/CD & Pages Docs)**, alongside an Express/WebSocket server (`server.ts`) for local development and automated domain/security verification.

---

## 2. Intended Users & Three-Tier Identity Model

DORMEX strictly isolates three account categories (`src/domain/threeTierIdentityEngine.ts`) across **3 permission namespaces** and **84 registry keys** (`src/domain/permissionRegistry.ts`, zero billing/pricing/subscription keys):

| Account Category | Role Namespace | Canonical Role(s) | Scope | Primary Responsibility |
|---|---|---|---|---|
| `PLATFORM_STAFF` | `PLATFORM_ROLE` | `PLATFORM_OWNER`, `PLATFORM_ADMIN`, `PLATFORM_OPERATOR`, `PLATFORM_AUDITOR` | `__PLATFORM__` | Institution onboarding, 10-step provisioning, approvals, config studio, database administration, support grants, technical audits. |
| `OFFICE_PERSONNEL` | `INSTITUTIONAL_ROLE` | `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `CHIEF_WARDEN`, `ALLOCATION_OFFICER`, `INSTITUTIONAL_AUDITOR`, `HOSTEL_OFFICE`, `WARDEN`, `DEPUTY_WARDEN` | Institution or assigned Building | Governance, policy simulation, 20/15/5 allocation cycles, floor-plan revisions, student verification, fee clearance, key dispatch, supervision & audits. |
| `ORDINARY_USER` | `USER_CATEGORY` | `STUDENT` | `SELF` (`user.studentId`) | Document upload, waiting-room turns, interactive cot booking, fee tracking, complaints, room transfers. Never granted admin routes or privileges. |

---

## 3. Major Modules & Subsystems

1. **Public Discovery & Tenant White-Label Portals** (`HomePage.tsx`, `InstitutionPublicSite.tsx`, `PublicPages.tsx`): Resolves active institutions dynamically from Firestore via `/api/v1/public/institutions` and `/api/v1/public/institutions/[slug]`.
2. **20 / 15 / 5 Allocation & Waiting Room Engine** (`src/domain/engine.ts`): Total cycle cap `20` = `15` Standard (`75%`) + `5` Priority (`25%`). Standard claims cannot consume protected priority places while `priorityWindowOpen === true`. Decouples physical cot counts from cycle admission limits.
3. **Transactional SVG Floor-Plan CAD Studio** (`FloorPlanVisualizer.tsx`, `src/domain/revisionEngine.ts`): Three-pane spatial editor with SVG sanitizer and draft-to-publish revision lifecycle (`DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED`) with active-occupancy protection (`REASSIGN_TO_SEAT`).
4. **Five-Graph Organizational Hierarchy & Role Builder** (`HierarchyAndRoleBuilder.tsx`, `src/domain/hierarchyEngine.ts`): Separates physical containment, org membership, reporting lines, authority scopes, and occupancy edges with cycle & escalation detection.
5. **Configurable Policy Engine** (`PolicyEngineWorkspace.tsx`, `src/domain/policyEngine.ts`): Versioned allocation & disciplinary policies with read-only simulations that preserve existing confirmed allocations on activation.
6. **Institutional Governance, Sharing & Handover** (`GovernanceWorkspace.tsx`, `src/domain/governanceEngine.ts`): Multi-role assignments, expiring temporary delegations, resource visibility, handover records, and support grants.
7. **Platform Control Plane** (`DeveloperControlPlane.tsx`, `src/components/control-plane/*`): Dedicated `/dev/*` workspaces including lifecycle wizard, 10-step idempotent provisioning, approvals, 3-namespace role studio, feature flags, live non-secret integration checklist, three-tier account directories, and scoped support grants.
8. **Database Administration Center** (`DatabaseAdminPanel.tsx`, `src/domain/databaseAdminEngine.ts`): Cataloged collections, redacted explorer, safe query workbench, integrity checks, export/import, and SHA-256 verified safeguard snapshots. Protected ledgers reject direct mutation (`403 PROTECTED_LEDGER_IMMUTABLE`).

---

## 4. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript 7 (`src/vite-env.d.ts` scoped Vite/PWA types), Vite 8, Tailwind CSS 4, `lucide-react`, `vite-plugin-pwa`, native `fetch` via `src/lib/apiClient.ts` |
| **Serverless Production API** | Vercel Functions (`api/**/*.ts`, isolated `api/tsconfig.json` with Node-only types) using Firebase Admin SDK |
| **Local Full-Stack Server** | Node.js 22, Express 4, `ws` (WebSocket), `esbuild` production bundles (`dist-server/{server,worker,cron}.mjs`) |
| **Database & Realtime** | Cloud Firestore (`firestore.rules`, `firestore.indexes.json`) for authoritative application records; Firebase Realtime Database (`database.rules.json`) for live pools, seats, presence, and signals; `local_transactional` isolated dev/test adapter |
| **Security & Auth** | Firebase Authentication, deny-by-default rules, `crypto.scryptSync`, `crypto.timingSafeEqual`, 256-bit `HttpOnly; SameSite=Lax` sessions, session-bound `X-CSRF-Token`, SHA-256 audit hash chaining, CSV formula-injection & SVG sanitizers |
| **Quality, CI & Docs** | `tsc --noEmit && tsc -p api/tsconfig.json --noEmit`, `oxlint`, Prettier, Node test runner (`tsx --test`), AST Config & API Integrity Gate, `playwright-core` E2E, GitHub Actions, MkDocs Material (GitHub Pages) |

---

## 5. High-Level Architecture

```mermaid
flowchart TB
    UI["React 19 SPA (57 Canonical Routes)"] -->|"HTTPS / JSON"| VercelAPI["Vercel Serverless Functions (/api/*)"]
    UI -->|"Firebase Auth"| Auth["Firebase Authentication"]
    UI <-->|"Live Pools, Seats & Presence"| RTDB["Firebase Realtime Database"]
    UI -->|"Rules-Guarded Access"| Firestore["Cloud Firestore"]
    VercelAPI -->|"Firebase Admin SDK"| Firestore
    VercelAPI -->|"Firebase Admin SDK"| RTDB
    Local["Local Dev & Verification (server.ts)"] --> Domain["Domain Engines & Test Harness"]
```

- **Five Separate Relationship Graphs**:
  1. `physicalContainmentEdges` (`Campus -> Building -> Floor -> Room -> Seat`)
  2. `orgMembershipEdges` (`Institution -> Campus/Department -> Member`)
  3. `reportingEdges` (`Deputy Warden -> Warden -> Chief Warden`)
  4. `authorityEdges` (`Principal -> Role -> Scope`)
  5. `occupancyEdges` (`Student -> Seat Allocation`)

---

## 6. Authentication, Authorization & Security Controls

- **Zero hardcoded passwords, demo institutions, or client-side persona switchers**: Public institution discovery reads live data from Firestore; runtime credential rotation requires authenticated privileged sessions.
- **Fail-closed session & revocation checks**: Express routes verify `dormex_session` + `X-CSRF-Token` + `sessionVersion` + granular `requirePlatformPermission(...)` guards; cross-boundary email collisions between `PLATFORM_STAFF` (including claimed root owner) and `OFFICE_PERSONNEL` / `ORDINARY_USER` are blocked (`409 CROSS_BOUNDARY_IDENTITY_CONFLICT`).
- **Hardened imports & API boundaries**: Bulk imports enforce 1 MB payload limits, reject prototype-pollution keys, flag spreadsheet formula prefixes and plaintext password columns, and expose 8 formula-safe CSV templates. Unknown `/api/*` requests return structured JSON `404`.
- **Note on historical documents**: Earlier repository reports under `docs/reports/` and `docs/deployment/CLOUD_RUN_PRODUCTION_PLAN.md` document pre-migration MongoDB/Cloud Run phases and are retained strictly for historical traceability.

---

## 7. UI Showcase Highlights

Full documentation and **75 captured screenshots** (68 desktop `1440×900`, 7 mobile `390×844`) live in [`docs/UI_SHOWCASE.md`](UI_SHOWCASE.md). Representative highlights:

- Public gateway & directory: [`home-desktop.png`](screenshots/public/home-desktop.png), [`institution-sit-home.png`](screenshots/public/institution-sit-home.png)
- Developer Control Plane: [`dev-overview.png`](screenshots/admin/dev-overview.png), [`dev-database-overview.png`](screenshots/admin/dev-database-overview.png), [`dev-studio-roles.png`](screenshots/admin/dev-studio-roles.png)
- Institutional workspaces: [`chief-warden-allocations.png`](screenshots/dashboard/chief-warden-allocations.png), [`chief-warden-floor-plans.png`](screenshots/workflows/chief-warden-floor-plans.png), [`warden-workspace.png`](screenshots/dashboard/warden-workspace.png), [`student-dashboard.png`](screenshots/dashboard/student-dashboard.png)

---

## 8. Testing, Verification & CI/CD

- **TypeScript & Static Checks**: `npm run lint` (`tsc --noEmit && tsc -p api/tsconfig.json --noEmit`), `npm run lint:static` (`oxlint`), `npm run format:check` (`prettier`), `npm run check:ci-config`, `npm run check:integrity`, `npm run test:integrity`, `npm run check:migrations`, `npm run check:security`.
- **Core Domain, Security & Onboarding Suites**: `npm run test:core` plus `src/domain/multiInstitutionOnboardingSecurity.test.ts`.
- **Frontend & Server Builds**: `npm run build` (`vite build` + `esbuild`), `npm run check:integrity:bundle`.
- **Firebase Rules Verification**: Static rules assertions run in CI without live credentials; live Emulator Suite tests require installing/running Firebase Emulators locally or in a dedicated emulator environment.
