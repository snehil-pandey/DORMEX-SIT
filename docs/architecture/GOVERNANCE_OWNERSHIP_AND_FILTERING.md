# Institutional Governance, Ownership, Visibility, Filtering & Handover Architecture

> **Governing Principle:** *"The platform developer builds and maintains DORMEX. Institutional Staff govern their institution. Operational roles perform their assigned work. No administrative layer silently inherits the authority of another."*

---

## 1. Two Strictly Separated Administrative Domains

| Dimension | Platform Developer (`__PLATFORM__`) | Institutional Staff (`tenant_*`) |
| --- | --- | --- |
| **Workspace** | `/dev/*` (`/api/v1/developer/*`) | `/app/chief-warden/*`, `/app/hostel-office/*` (`/api/v1/institutions/:id/*`) |
| **During `PROVISIONING` / `READY_FOR_HANDOVER`** | Configures branding, terminology, initial hierarchy, modules, templates, and receiving admin accounts. | Awaiting handover completion. |
| **After Handover (`ACTIVE_INSTITUTION` / `ACTIVE`)** | Platform-level health, module registry, onboarding templates, institutional change requests, platform notices, and time-limited approved support diagnostics. **Blocked (`403 DEVELOPER_AUTHORITY_REVOKED_POST_HANDOVER`)** from silently mutating institutional config, hierarchy, buildings, or operational records. | Full institutional governance within own tenant boundary: hierarchy, roles, resource ownership/visibility/assignment/sharing, policy inheritance, delegations, named views, allocation cycles, operational notices, and audit review. |
| **Exceptional Support Access** | Must submit a purpose-specific, time-limited `SupportAccessGrant` (`max 240 min`) approved explicitly by the institution's Chief Warden. Automatically expires and can be revoked immediately. | Chief Warden reviews, approves, rejects, or revokes every support access grant. |

---

## 2. Formal 10-Step Handover Lifecycle

Lifecycle implemented in `src/domain/governanceEngine.ts`:

`PROVISIONING → READY_FOR_HANDOVER → HANDOVER_PENDING → ACTIVE_INSTITUTION → SUSPENDED | CLOSED`

1. `POST /api/v1/developer/institutions/:id/handover/validate` runs all 10 readiness checks (`evaluateHandoverReadiness`) covering branding/terminology, active receiving institutional admins, role ownership, active org hierarchy, building/resource categories, enabled modules, attribution, authority transfer target, provisioning-revocation readiness, and immutable history. Failed validation returns `409 HANDOVER_VALIDATION_FAILED` and preserves a `FAILED_VALIDATION` record for recovery.
2. `POST /api/v1/developer/institutions/:id/handover/initiate` transitions `READY_FOR_HANDOVER → HANDOVER_PENDING` and notifies receiving Chief Wardens.
3. `POST /api/v1/institutions/:id/handover/accept` (called by an authenticated receiving Chief Warden) transitions `HANDOVER_PENDING → ACTIVE_INSTITUTION`, sets `handoverStatus = 'HANDED_OVER'`, revokes developer provisioning-only authority, and appends an immutable handover + audit record.
4. `POST /api/v1/developer/institutions/:id/handover/reopen-provisioning` requires an explicit `institutionalApprovalRef` and detailed audit `reason` (never silent).

---

## 3. Independent Resource Governance, Visibility, Assignment & Sharing

Implemented in `src/domain/types.ts` and `src/domain/governanceEngine.ts` (never collapsed into a single visibility flag):

- **Ownership**: authoritative `ownerTenantId`, `EXCLUSIVE | JOINT_AGREEMENT`, `stewardOrgUnitId`.
- **Visibility**: `INSTITUTION_WIDE | CAMPUS_WIDE | ORG_UNIT_ONLY | BUILDING_ASSIGNMENT_ONLY | ROLE_RESTRICTED | EXPLICITLY_SHARED | PRIVATE_ADMINISTRATIVE | PUBLIC_DISCOVERABLE`.
- **Access**: `requiresExplicitScopeMatch`, `allowedUserIds`, `restrictedToStaffOnly`.
- **Availability**: `AVAILABLE | TEMPORARILY_UNAVAILABLE | MAINTENANCE | RESTRICTED | RETIRED` with windows and reason.
- **Reservation**: `reserved`, `eligibleCategories`, `reservedForOrgUnitId`, `reservedUntil`.
- **Exclusivity**: `EXCLUSIVE_INSTITUTION | EXCLUSIVE_UNIT | SHARED_CONTROLLED`, `allowCrossTenantSharing`.
- **Controlled Assignments (`/assignments`)**: effective start/end dates, approval state, prompt revocation invalidating access immediately.
- **Inter-Institutional Sharing (`/sharing-agreements`)**: explicit resource-scoped agreements that expose ONLY the agreed resource without leaking unrelated records from the owning institution, with immediate revocation.
- **Lifecycle Impact Protection (`/resources/:type/:id/impact` & `/buildings/:id/lifecycle`)**: blocks destructive transitions (`INACTIVE`, `RETIRED`, `ARCHIVED`) with `409 RESOURCE_HAS_ACTIVE_DEPENDENCIES` when active occupants, reservations, or sharing agreements exist.

---

## 4. Reusable Allowlisted Filtering & Named Views

Implemented in `src/domain/filterEngine.ts` and `src/components/ReusableFilterBar.tsx`:

- Per-entity strict allowlists (`BUILDINGS`, `ROOMS`, `SEATS`, `STUDENTS`, `USERS`, `AUDIT_EVENTS`, `ASSIGNMENTS`, `REQUESTS`) validate every field, operator, nesting depth (`<= 4`), condition count (`<= 40`), sort column, group column, and pagination cap (`<= 100`).
- **Zero Aggregate-Data Leakage**: Server-derived tenant isolation, visibility/sharing checks (`canUserAccessResource`), and role scope filter the dataset **before** evaluating user predicates and **before** calculating `totalAuthorizedMatches` and `groups`.
- **Named Views (`/views`)**: Supports `PERSONAL`, `INSTITUTION_SHARED`, and `ROLE_DEFAULT` views storing validated ASTs only (never executable code), optimistic concurrency (`expectedVersion` -> `409`), and authorized CSV export (`?format=csv` with spreadsheet formula escaping).

---

## 5. Hierarchical Policy Inheritance, Templates & Temporary Delegations

- **Hierarchical Policy Inheritance (`/policies`, `/policies/resolve`)**: Evaluates `PLATFORM → INSTITUTION → CAMPUS → ORG_UNIT → BUILDING → FLOOR → ROOM` with explicit `overridable`, `allowedOverrideRoles`, `requiresApproval`, and `conflictResolution`. Platform security invariants (`security.*`) are immutable (`403 SECURITY_INVARIANT_IMMUTABLE`).
- **Onboarding Templates (`/api/v1/developer/templates`)**: Versioned starting configurations tracking `appliedTemplateId`, `appliedTemplateVersion`, and `institutionCustomizations`.
- **Temporary Authority Delegations (`/delegations`)**: Subset-bounded against the delegator's active base permissions (`403 DELEGATION_EXCEEDS_AUTHORITY`), circular-delegation protected (`409 CIRCULAR_DELEGATION`), automatically excluded on expiry or delegator deactivation, and immediately revocable.
- **Separated Notifications & Audit Attribution**: Notifications distinguish `INSTITUTIONAL_OPERATIONAL` vs `PLATFORM_DEVELOPER_NOTICE`; audit events record `actingAuthority` (`PLATFORM_DEVELOPER`, `INSTITUTIONAL_STAFF`, `DELEGATED_AUTHORITY`, `APPROVED_SUPPORT_GRANT`, `SYSTEM`).

---

## 6. Verification Evidence & Honest Limitations

- **Verified by Real Persistent-Database Automated Tests (`src/domain/engine.test.ts` Tests 1–16)**:
  - Test 14: Onboarding templates, `PROVISIONING` developer setup, handover validation failure & recovery, formal 10-step acceptance, post-handover developer mutation block (`403`), time-limited support access grant approval/use/revocation, and audited provisioning reopen.
  - Test 15: Independent ownership/visibility/access/availability/reservation/exclusivity, hidden-resource direct ID rejection (`403`), controlled resource assignment & immediate revocation, inter-institutional sharing isolation & revocation, and active-occupant deactivation blocking (`409`).
  - Test 16: Allowlisted filter AST validation (`$where` rejection), shared named-view execution with zero aggregate leakage across roles, CSV export, hierarchical policy inheritance & immutable security invariants, concurrent optimistic-version conflict (`409`), temporary delegation subset/cycle/expiry/revocation, separated notifications, and persistent audit integrity across reload.
- **Current Scope Notes**:
  - Live query execution runs directly over the authoritative transactional state repository (`DurableTransactionalRepository` backed by PostgreSQL or FS WAL) using allowlisted AST evaluation rather than raw dynamic SQL strings.
  - Bulk operations with preview are currently surfaced through individual/filtered resource controls and CSV export; multi-row bulk reassignment UI dialogs can be layered onto the same transactional endpoints if requested.
