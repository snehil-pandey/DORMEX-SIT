# ADR-001: Control Plane, Three-Tier Identity & Database Administration Architecture

## Status
Accepted and Implemented (`2026-12-07`, Schema `20261207_008_three_tier_identity_and_db_admin`)

## Context
DORMEX previously modeled roles mainly inside institutional tenants while treating developer access as a single coarse `DEVELOPER_OBSERVER` boundary and lacked a first-class database administration interface or self-contained onboarding policies for institutions. To operate DORMEX as a multi-institution platform without editing source code for routine administration, the system needed:
1. Strict account-category separation across Platform Staff, Institutional Office Personnel, and Ordinary Users.
2. Configurable, namespace-isolated roles backed by a single canonical permission registry.
3. Database-backed onboarding policies and bulk/single user provisioning.
4. A secure, audited Database Administration Center wired to MongoDB Atlas.

## Decisions
1. **Three-Tier Account Categories (`PLATFORM_STAFF`, `OFFICE_PERSONNEL`, `ORDINARY_USER`)**:
   - Every user and role explicitly declares an `accountCategory` validated at both domain and route layers (`src/domain/threeTierIdentityEngine.ts`).
   - `ORDINARY_USER` accounts can never access `/dev/*`, office workflows, or hold administrative permissions.
2. **3-Namespace Role Studio (`PLATFORM_ROLE`, `INSTITUTIONAL_ROLE`, `USER_CATEGORY`)**:
   - All permissions must exist in `PERMISSION_REGISTRY` (`src/domain/permissionRegistry.ts`), which explicitly excludes billing, pricing, and subscription permissions.
   - `USER_CATEGORY` roles accept only `ORDINARY_USER` self-scoped permissions; `INSTITUTIONAL_ROLE` roles accept only `OFFICE_PERSONNEL` permissions; `PLATFORM_ROLE` roles accept only `PLATFORM_STAFF` permissions.
   - Disabling or archiving a role immediately bumps `sessionVersion` on assigned users to invalidate active sessions (`401`).
3. **Granular Platform Staff RBAC & Single-Use Invite Activation**:
   - Built-in platform roles (`PLATFORM_OWNER`, `PLATFORM_ADMIN`, `PLATFORM_APPROVER`, `PLATFORM_ONBOARDING_OFFICER`, `PLATFORM_ACCOUNTS_OFFICER`, `PLATFORM_SUPPORT`, `PLATFORM_SUPPORT_OFFICER`, `PLATFORM_OPERATIONS_OFFICER`, `PLATFORM_AUDITOR`, `PLATFORM_SECURITY_OFFICER`) plus custom `PLATFORM_ROLE` records are enforced via `requirePlatformPermission(...)`.
   - Invited operators redeem single-use SHA-256 invite tokens at `POST /api/v1/developer/auth/accept-invite`, storing salted `scrypt` credentials isolated in `__PLATFORM__`.
4. **First-Class Database Administration Center (`/dev/database`)**:
   - Implemented 39 cataloged collections, automatic field redaction (`passwordHashHex`, `sessionId`, `csrfToken`, etc.), immutable audit/security ledgers, active-occupancy deletion blocks (`409`), safe query & read-only aggregation workbench, integrity checks, and SHA-256 verified pre-restore safeguard snapshots (`src/domain/databaseAdminEngine.ts`).

## Consequences
- Zero hardcoded credentials or billing modules remain in the control plane.
- Routine multi-institution governance, user onboarding, role customization, and MongoDB Atlas diagnostics/maintenance operate end-to-end inside `/dev/*` while keeping tenant isolation and developer security invariants intact.
