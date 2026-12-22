# DORMEX — ZERO DUMMY DATA & REAL-DATA ENFORCEMENT AUDIT REPORT

**Date:** 2026-12-06  
**Kernel Version:** `plat_core_v1`  
**Audit Scope:** Full-stack audit of frontend components, domain engine, seed/configuration baseline, durable transactional repository, authentication service, and developer control plane.

---

## 1. Every Dummy Data Source Discovered

1. **Runtime Repository Initialization (`src/domain/seed.ts` & `.data/dormex-authoritative-db.json`)**:
   - `DurableTransactionalRepository` previously initialized `.data/dormex-authoritative-db.json` from `createInitialPlatformState()`, which pre-populated fabricated institutions, buildings, rooms, occupied cots, staff, students, complaints, audit events, and fake GitHub commits/pull requests.
2. **Client-Side State Initialization & Silent Fallbacks (`src/App.tsx`)**:
   - `App.tsx` previously initialized React state with `createInitialPlatformState()`, hardcoded `activeTenantId = 'tenant_nit_01'` and `selectedStudentId = 'stu_nit_03'`, and exposed a `"Reset Authoritative State"` button calling `/api/reset-demo` to re-populate demo records.
3. **Fabricated Testimonials, Metrics & Client-Only Inquiry Form (`src/components/HomePage.tsx`)**:
   - The previous homepage contained invented customer testimonials (*"Prof. Raghavan Iyer"*, *"Dean Eleanor Vance"*), fabricated operational claims (*"cut check-in clearance time by 68%"*), and a client-only inquiry form (`setInquirySubmitted(true)`) that never persisted data to the backend.
4. **Hardcoded Form Prefills Across Workspaces (`src/components/RoleWorkspaces.tsx`, `src/components/HierarchyAndRoleBuilder.tsx`, `src/components/FloorPlanVisualizer.tsx`, `src/components/DeveloperControlPlane.tsx`)**:
   - Creation forms contained pre-filled dummy values (`'C.V. Raman Scholars Block'`, `'Dr. Aniruddha Bose'`, `'Prof. Kavita Nair'`, `'Senior Fire & Safety Inspector'`, `'East Research Campus Annex'`, `'feat(adapter): verify MongoDB...'`, and a sample `<svg>` string).
5. **Simulated Cloud Storage & GitHub Commits (`server.ts`)**:
   - `/api/student/upload-document` generated fake `s3://dormex-...` strings.
   - `/api/developer/github-commit` fabricated random commit SHAs (`Math.random().toString(16).substring(2, 9)`) and fake `dormex-github-app[bot]` commits even when no GitHub App was configured in `.env`.
   - `storageCapabilities` reported `postgres` (`pg-pool-primary-01`) as `CONNECTED` even when `process.env.DATABASE_URL` was not set.

---

## 2. Every Fabricated Record Removed from Runtime

- **2 Fabricated Tenants Removed:** `tenant_nit_01` (*National Institute of Technology*) and `tenant_westlake_02` (*Westlake Collegiate University*).
- **4 Fabricated Buildings, 8 Floors, 28 Rooms & 56 Cots Removed:** `bldg_aryabhatta`, `bldg_gargi`, `bldg_kalam`, `bldg_westlake_north`, and all pre-occupied beds (`alloc_1001`, `alloc_1002`, `alloc_1005`, `alloc_1006`).
- **9 Fabricated Staff & Student User Accounts Removed:** `usr_chief_01`, `usr_warden_ary`, `usr_deputy_ary`, `usr_warden_grg`, `usr_office_01`, `usr_stu_01`, `usr_stu_03`, `usr_dev_01`, `usr_westlake_chief`.
- **7 Fabricated Student Records Removed:** `stu_nit_01` through `stu_nit_06` and `stu_wl_01`, along with fake `s3://` document attachments.
- **Fabricated Operational Records Removed:** `cyc_nit_2026_autumn`, `wr_nit_01`, `wr_nit_02`, `cmp_nit_01`, `cmp_nit_02`, `rc_nit_01`, `dep_act_01`, pre-seeded relationship graph edges, 3 fake audit events, 2 fake notifications, and simulated GitHub commits (`a84f92c`, `7c19e04`) and pull request (`PR #142`).
- **Non-Destructive Archival of Pre-Audit Disk Snapshot:** When `DurableTransactionalRepository` detects a legacy `.data/dormex-authoritative-db.json` lacking `dataOrigin: 'AUTHORITATIVE_RUNTIME'`, it non-destructively archives that file to `.data/archive-pre-audit-seed-snapshot.json` and initializes a clean runtime database with zero fabricated operational records.

---

## 3. Every Fallback or Simulated Response Eliminated

- Eliminated client-side fallback to `createInitialPlatformState()` in `src/App.tsx`; the client now initializes with `createCleanSystemConfigurationState()` (0 operational records) and synchronizes from `/api/auth/public-context` and `/api/auth/session`.
- Eliminated simulated GitHub commit fabrication in `POST /api/developer/github-commit`: after enforcing the protected branch guard (`PROTECTED_BRANCH_VIOLATION`), the server checks `process.env.GITHUB_APP_INSTALLATION_ID` and `process.env.GITHUB_REPOSITORY` and returns `503 GITHUB_APP_NOT_CONFIGURED` when GitHub credentials are not configured in `.env`.
- Eliminated fake `s3://` storage keys in `POST /api/student/upload-document`, replacing them with honest local quarantine paths (`local-quarantine://.data/uploads/...`).
- Eliminated hardcoded `CONNECTED` status for PostgreSQL/MongoDB adapters; `buildRuntimeStorageCapabilities()` now inspects `Boolean(process.env.DATABASE_URL)` and `Boolean(process.env.MONGODB_URI)` at runtime and marks `local_transactional` (`.data/dormex-authoritative-db.json`) as the active connected WAL engine when external database URIs are not configured.

---

## 4. Every Screen and Component Connected to Real Persistent Data

| Screen / Component | Authoritative Backend Endpoints | Empty-State & Real Creation Workflow |
| :--- | :--- | :--- |
| **Homepage (`src/components/HomePage.tsx`)** | `GET /api/auth/public-context`<br>`POST /api/onboarding/bootstrap-institution` | Displays real configured tenant & building counts (`0 Institutions Configured` on clean boot). Schematic diagrams are explicitly labeled as illustrative architectural diagrams. Section 06 provides the live transactional Institutional Bootstrap form. |
| **Institutional Login Portal (`src/components/InstitutionalLoginPortal.tsx`)** | `GET /api/auth/public-context`<br>`POST /api/auth/login`<br>`POST /api/auth/provision-evaluation-credential` | Displays an honest empty state if 0 tenants exist in the database, with a direct link to the Homepage Bootstrap Console. Once a tenant is bootstrapped, lists real persisted user accounts. |
| **Chief Warden Workspace (`src/components/RoleWorkspaces.tsx`)** | `POST /api/allocation/create-cycle`<br>`POST /api/allocation/priority-window`<br>`POST /api/buildings/propose`<br>`POST /api/buildings/transition`<br>`POST /api/governance/appoint-warden`<br>`POST /api/governance/revoke-warden`<br>`POST /api/governance/register-staff`<br>`POST /api/branding/update` | Shows honest empty states when 0 allocation cycles, 0 buildings, or 0 wardens exist, paired with real database-backed creation forms for initializing 20/15/5 cycles, buildings, staff, and wardens. |
| **Hostel Office Workspace (`src/components/RoleWorkspaces.tsx`)** | `POST /api/office/register-student`<br>`POST /api/office/verify-documents`<br>`POST /api/office/record-fee`<br>`POST /api/office/dispatch-key`<br>`POST /api/office/issue-clearance`<br>`POST /api/buildings/propose`<br>`POST /api/allocation/rolling-refill` | Shows honest empty states when 0 students or 0 buildings exist, paired with a real Student Applicant Registration form and Building Proposal form. |
| **3-Pane CAD Floor Plan Studio (`src/components/FloorPlanVisualizer.tsx`)** | `POST /api/floorplan/validate-preview`<br>`POST /api/floorplan/revisions/save-draft`<br>`POST /api/floorplan/revisions/transition`<br>`POST /api/floorplan/revisions/rollback`<br>`POST /api/floorplan/sanitize-svg` | Renders real floor/room/cot topology from the database, supports pointer drag/resize with 5px grid snapping, live baseline ghosting, and transactional revision publishing. |
| **5-Graph Hierarchy & Role Studio (`src/components/HierarchyAndRoleBuilder.tsx`)** | `POST /api/hierarchy/validate-preview`<br>`POST /api/hierarchy/revisions/save-draft`<br>`POST /api/hierarchy/revisions/transition` | Renders an interactive SVG + HTML Node-and-Connector Graph Canvas across all 5 relationship graphs with honest empty states when 0 nodes/edges exist and zero pre-filled dummy form values. |
| **Developer Control Plane (`src/components/DeveloperControlPlane.tsx`)** | `POST /api/developer/switch-storage`<br>`GET /api/developer/export-json`<br>`POST /api/developer/import-dry-run`<br>`POST /api/developer/github-commit` | Reports actual runtime storage adapter connection status, real applied migrations, PII-redacted JSON exports, and honest GitHub App configuration diagnostics. |

---

## 5. How Initial Onboarding & Empty System Configuration Work Without Dummy Records

1. **System Configuration Baseline (`createCleanSystemConfigurationState()`)**:
   - Contains only canonical system configuration: default `platformIdentity` (`DORMEX`, `internalPlatformId: 'plat_core_v1'`), real runtime `storageCapabilities`, and the 6 system-protected canonical RBAC `roles`.
   - All operational collections (`tenants`, `orgUnits`, `users`, `buildings`, `floors`, `rooms`, `seats`, `students`, `cycles`, `pools`, `waitingRoom`, `complaints`, `roomChanges`, `deputyActions`, all 5 relationship graph edge arrays, `floorPlanRevisions`, `hierarchyRevisions`, `auditTrail`, `notifications`, and `githubControlPlane.recentCommits/pullRequests`) start at `[]` (`0` records).
2. **Real Transactional Institutional Bootstrap (`POST /api/onboarding/bootstrap-institution`)**:
   - An administrator enters their institution name, white-label display title, monogram, custom domain, and founding Chief Warden credentials on the Homepage Bootstrap Console.
   - Inside an atomic `DurableTransactionalRepository` transaction, the server creates the `TenantBrandingConfig`, root `OrganizationalUnitNode`, founding `CHIEF_WARDEN` user, `OrganizationalMembershipEdge`, `AuthorityAssignmentEdge`, and `INSTITUTION_BOOTSTRAPPED` audit event, hashes the Chief Warden's password with salted `scrypt`, sets the `HttpOnly` session cookie, and launches directly into the authenticated Chief Warden workspace.

---

## 6. How Test Fixtures Are Isolated from Runtime and Production

- Synthetic test data is encapsulated in `createIsolatedTestFixtureState()` in `src/domain/seed.ts` and tagged with `dataOrigin: 'TEST_FIXTURE'`.
- `DurableTransactionalRepository` strictly checks `parsed.dataOrigin === 'AUTHORITATIVE_RUNTIME'` when loading `.data/dormex-authoritative-db.json` and calls `createCleanSystemConfigurationState()` (`dataOrigin: 'AUTHORITATIVE_RUNTIME'`) for all runtime initialization.
- `createIsolatedTestFixtureState()` is never imported by `server.ts`, `repository.ts`, `App.tsx`, or any UI component; it is imported solely by the automated test runner (`src/domain/engine.test.ts`).

---

## 7. Verification Tests Proving Empty States & Real Database-Backed Behavior

- Automated test suite `src/domain/engine.test.ts` (9 comprehensive test suites via `node:test`):
  - **Tests 1–8:** Verify 20/15/5 capacity rules, multi-tenant RBAC+ABAC isolation, cascading Warden/Deputy revocation, atomic seat confirmation & idempotency, geometry overlap & active resident allocation protection, 5-graph DFS cycle detection & privilege escalation prevention, atomic repository rollback & restart durability, and salted `scrypt` + `HttpOnly` + `X-CSRF-Token` session security.
  - **Test 9 (`Zero-Dummy-Data Enforcement`):** Explicitly asserts that `createCleanSystemConfigurationState()` starts with `dataOrigin === 'AUTHORITATIVE_RUNTIME'` and `0` records across every operational collection (`tenants`, `orgUnits`, `users`, `buildings`, `floors`, `rooms`, `seats`, `students`, `cycles`, `pools`, `waitingRoom`, `complaints`, `roomChanges`, `deputyActions`, `auditTrail`, `notifications`, `recentCommits`, `pullRequests`), and verifies clean tenant onboarding via `createDefaultTenantConfig()`.
