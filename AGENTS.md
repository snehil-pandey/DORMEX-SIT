# AI Agent & Maintainer Engineering Constitution (`AGENTS.md` / `GEMINI.md` / `CLAUDE.md`)

## 1. Governing Architectural Rule
> **"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."**

## 2. Non-Negotiable Engineering Invariants
1. **Zero Hardcoded Product Identity**:
   - Never hardcode `DORMEX` as an immutable string in UI templates. Always read `state.platformIdentity.productName` for platform-level identity and `activeTenant.systemDisplayName`, `activeTenant.terminology`, and `activeTenant.roleLabels` for tenant-scoped views.
   - Never mutate internal technical IDs (`platform_core_accomm_v1`, `tenant_nit_01`, `bldg_aryabhatta`) when updating display branding.
2. **Strict Server-Managed Session Authentication**:
   - Never reintroduce client-side persona switchers, role dropdowns, or hardcoded demo passwords.
   - All protected endpoints in `server.ts` must authenticate via `InstitutionalAuthService.validateRequestSession` (`HttpOnly` cookie `dormex_session`) and verify `X-CSRF-Token` on all mutating HTTP requests. Never trust `req.body.actorUserId`.
3. **20 / 15 / 5 Allocation Cycle Invariant**:
   - Total cycle capacity (`20`) = `15` Standard (75%) + `5` Priority (25%).
   - Standard admissions must never consume protected priority places while `priorityWindowOpen === true`.
   - Closing the priority window releases only unused reserved priority places to the general pool and never exceeds `20` total admissions.
   - Physical building cot counts (`totalPhysicalSeats`) are decoupled from cycle admission limits (`maxTotalAdmissions`).
4. **Transactional Publishing Lifecycle & Allocation Protection**:
   - Floor plan and hierarchy edits must progress through `DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED` (with `REJECTED`, `WITHDRAWN`, and forward-only rollback revisions).
   - Reducing a room's capacity below its occupied bed count, deleting an occupied room/seat, or deactivating a building with occupied beds must be blocked (`409` / `BLOCKING` impact) unless an authorized `REASSIGN_TO_SEAT` resolution is attached and executed atomically upon publication.
5. **Explicit Separation of the Five Relationship Graphs**:
   - Maintain separate graph collections for Physical Containment (`physicalContainmentEdges`), Organizational Membership (`orgMembershipEdges`), Reporting Relationships (`reportingEdges`), Authority & Permission Scopes (`authorityEdges`), and Resource Occupancy (`occupancyEdges`).
6. **Authoritative Design System & Navigation Cohesion**:
   - Follow `/docs/DESIGN_SYSTEM.md` as the single source of truth for tokens (`src/design-system/tokens.ts`, `src/index.css`) and shared UI primitives (`src/components/ui/DormexUI.tsx`).
   - All public routes must render `PublicTopBar`; all authenticated institutional (`/app/*`) and developer (`/dev/*`) consoles must render `AppShell`. Never introduce bespoke duplicate navigation bars or pill-heavy badge clutter.
7. **Configurable Institutional Policy Engine & Safeguards**:
   - All institutional allocation and disciplinary policy changes must flow through versioned lifecycles in `src/domain/policyEngine.ts` (`/docs/architecture/CONFIGURABLE_POLICY_ENGINE.md`).
   - Simulations must remain strictly read-only, existing confirmed allocations must be preserved on policy activation, and developer-enforced security/due-process invariants must never be weakened by institutional configuration.
8. **Three-Tier Identity, 3-Namespace Authority & Database Administration Center**:
   - Strictly separate `PLATFORM_STAFF`, `OFFICE_PERSONNEL`, and `ORDINARY_USER` account categories (`src/domain/threeTierIdentityEngine.ts`). `ORDINARY_USER` accounts can never access administrative/office routes or hold admin privileges.
   - All role definitions across `PLATFORM_ROLE`, `INSTITUTIONAL_ROLE`, and `USER_CATEGORY` must validate every permission against the central `PERMISSION_REGISTRY` (`src/domain/permissionRegistry.ts`), enforce namespace boundaries, and contain zero billing/pricing/subscription keys.
   - Direct Database Administration Center operations (`/api/v1/developer/control-plane/database/*` via `src/domain/databaseAdminEngine.ts`) must enforce granular `platform.database.*` permissions, redact credential/session hashes, block mutations on protected security/audit ledgers, reject occupied bed/room/building deletions (`409 ACTIVE_OCCUPANCY_CONFLICT`), capture SHA-256 verified pre-restore safeguard checkpoints, and require mandatory audit reasons.


## 3. Verification Commands
- **Run Complete Local CI Gate Verification**:
  ```bash
  npm run ci:verify
  ```
- **Run All Core Domain, Security, Navigation, SIT & DB-Admin Test Suites (51 tests)**:
  ```bash
  npm run test:core
  ```
- **Run Isolated Playwright Browser E2E Suite**:
  ```bash
  npm run test:e2e
  ```
- **Run Isolated MongoDB Replica-Set / Atlas Integration Suite (requires `MONGODB_TEST_URI` or loopback port 3000)**:
  ```bash
  npm run test:mongo
  ```
- **Typecheck, Static Lint, Config, Migration & Security Audits**:
  ```bash
  npm run lint && npm run lint:static && npm run format:check && npm run check:ci-config && npm run check:migrations && npm run check:security
  ```
- **Production Build & Compiled Bundle Smoke Verification**:
  ```bash
  npm run build && npm run smoke:prod
  ```
