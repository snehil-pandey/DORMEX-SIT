# DORMEX Platform Control Plane & Developer Operations Guide

## 1. Architectural Separation of Concerns
The **Platform Control Plane** (`src/components/DeveloperControlPlane.tsx` + `src/components/control-plane/*`) is a database-backed multi-institution platform management surface isolated in the `__PLATFORM__` control-plane boundary (`/dev/*` and `/devographics/*`).

- **Strict Identity Isolation & Granular Platform Staff RBAC**: Platform operators (`dev_platform_owner`, `PLATFORM_ADMIN`, `PLATFORM_APPROVER`, `PLATFORM_ONBOARDING_OFFICER`, `PLATFORM_ACCOUNTS_OFFICER`, `PLATFORM_SUPPORT`, `PLATFORM_SUPPORT_OFFICER`, `PLATFORM_OPERATIONS_OFFICER`, `PLATFORM_AUDITOR`, `PLATFORM_SECURITY_OFFICER`, or custom `PLATFORM_ROLE` definitions) authenticate exclusively via server-side environment credentials (`DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` hashed with salted `scrypt`), one-time invitation token activation (`POST /api/v1/developer/auth/accept-invite`), or platform-scoped credentials, and are isolated from institutional tenants.
- **Three-Tier Account Governance**: Strictly separates `PLATFORM_STAFF`, institutional `OFFICE_PERSONNEL`, and `ORDINARY_USER` accounts across dedicated Control Plane people directories and APIs without mixing privileges.
- **No Silent Institutional Backdoors**: Accessing institutional diagnostics or configuration requires an explicit, time-bound, approved `SupportAccessGrant`, with every inspection recorded in both `__PLATFORM__` and the target institution's audit ledger.
- **Zero-Code Routine Operations**: Institution creation, review/approval, 10-step onboarding provisioning, dynamic campus/org-unit/building hierarchy building, 3-Namespace Role Studio (`PLATFORM_ROLE`, `INSTITUTIONAL_ROLE`, `USER_CATEGORY`), academic setup, custom fields, feature flag overrides, operator governance, Office Personnel & Ordinary User lifecycle + CSV/JSON bulk imports, First-Class Database Administration Center, and support access are all executed through authenticated APIs backed by MongoDB Atlas. (DORMEX excludes billing, pricing, and subscription subsystems.)

---

## 2. Control Plane Workspaces (`/dev/*` & `/devographics/*`)

| Workspace | Canonical Route | Backend Endpoints (`/api/v1/developer/control-plane/*`) |
| :--- | :--- | :--- |
| **Platform Operations Center** | `/dev` | `GET /operations`, `POST /jobs/:jobId/retry` |
| **Institution Lifecycle & Provisioning** | `/dev/institutions` | `POST /institutions/draft`, `POST /institutions/:id/submit`, `POST /institutions/:id/lifecycle`, `PATCH /institutions/:id/profile`, `GET /institutions/:id/readiness`, `GET /institutions/:id/audit`, `POST /institutions/:id/provision`, `POST /provisioning-runs/:runId/retry`, `POST /institutions/:id/invite-admin` |
| **Organization & Hierarchy Builder** | `/dev/hierarchy` | `GET /institutions/:id/hierarchy`, `POST /institutions/:id/campuses`, `POST /institutions/:id/org-units`, `PATCH /institutions/:id/org-units/:unitId`, `POST /institutions/:id/buildings`, `POST /institutions/:id/reporting-edges` |
| **Platform Approval Center** | `/dev/approvals` | `GET /approvals`, `POST /approvals`, `POST /approvals/:id/decide`, `POST /approvals/:id/reassign`, `POST /approvals/:id/escalate` |
| **Platform Configuration & 3-Namespace Role Studio** | `/dev/studio` | `GET /studio`, `GET /permission-registry`, `GET /roles`, `POST /roles`, `PATCH /roles/:roleId`, `PATCH /roles/:roleId/status`, `POST /feature-flags`, `POST /feature-flags/:key/override`, `POST /institutions/:id/academic-setup`, `POST /institutions/:id/custom-fields`, `POST /institutions/:id/authority-assignments` |
| **Platform Staff & Authority** | `/dev/operators` | `GET /operators`, `POST /operators/invite`, `POST /api/v1/developer/auth/accept-invite`, `PATCH /operators/:id/status`, `POST /operators/:id/delegations`, `POST /operators/:id/delegations/:delId/revoke`, `POST /ownership/transfer` |
| **Office Personnel Governance** | `/dev/office-personnel` | `GET /institutions/:id/office-personnel`, `POST /institutions/:id/office-personnel`, `PATCH /office-personnel/:userId`, `PATCH /office-personnel/:userId/status` |
| **Ordinary Users & Bulk Onboarding** | `/dev/users-directory` | `GET /institutions/:id/users`, `POST /institutions/:id/users`, `POST /institutions/:id/users/import/preview`, `POST /institutions/:id/users/import/execute`, `PATCH /users/:userId/status`, `PATCH /institutions/:id/onboarding-policy`, `POST /api/v1/public/institutions/:slug/activate-user` |
| **Database Administration Center** | `/dev/database` | `GET /database/overview`, `GET /database/collections`, `GET\|POST /database/collections/:name/documents`, `GET\|PATCH\|DELETE /database/collections/:name/documents/:id`, `POST /database/query`, `POST /database/aggregate`, `GET /database/integrity-checks`, `POST /database/collections/:name/indexes`, `POST /database/maintenance`, `POST /database/export`, `POST /database/import/preview`, `POST /database/import/execute`, `GET\|POST /database/snapshots`, `POST /database/snapshots/:id/restore-preview`, `POST /database/snapshots/:id/restore` |
| **Support & Institutional Assistance** | `/dev/support` | `POST /api/v1/institutions/:id/support-access/submit` (institutional), `POST /support-grants/:grantId/decide`, `GET /institutions/:id/support-inspect` |
| **Audit Ledger & Integrity** | `/dev/audit` | `GET /audit/verify-chain` (SHA-256 per-tenant chain verification) |
| **Infrastructure & Portability** | `/dev/storage`, `/dev/backups`, `/dev/jobs`, `/dev/github` | Storage provider capability inspection, versioned JSON portability export/dry-run, MongoDB readiness, and optional GitHub App branch/PR governance |

---

## 3. Institution Lifecycle & 10-Step Provisioning Runbook

### Lifecycle State Machine
`DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PROVISIONING -> ACTIVE` (with `INFO_REQUESTED`, `REJECTED`, `SUSPENDED`, and `ARCHIVED`).
- Creating or submitting an institution **never** auto-activates it; attempting `DRAFT -> ACTIVE` returns `409 INVALID_LIFECYCLE_TRANSITION`.
- Duplicate active submissions for the same institution return `409 DUPLICATE_APPROVAL_REQUEST`.

### 10-Step Idempotent Provisioning Workflow
Executed via `POST /api/v1/developer/control-plane/institutions/:id/provision` with a unique `idempotencyKey`:
1. `VALIDATE_APPROVAL_AND_UNIQUENESS`
2. `CREATE_INSTITUTION_CONFIG`
3. `INITIALIZE_DEFAULT_CAMPUS`
4. `INITIALIZE_HIERARCHY_SCHEMA_AND_ROOT_ORG`
5. `SEED_DEFAULT_ROLES_AND_POLICIES`
6. `INITIALIZE_ACADEMIC_DEFAULTS`
7. `PROVISION_INITIAL_ADMIN_ACCOUNT`
8. `CONFIGURE_DEFAULT_FEATURE_FLAGS`
9. `VERIFY_OPERATIONAL_READINESS`
10. `MARK_READY_AND_HANDOVER`

**Recovery Procedure**: If a run is interrupted mid-flight (`FAILED` or `INTERRUPTED`), invoking `POST /api/v1/developer/control-plane/provisioning-runs/:runId/retry` resumes from the first incomplete step without duplicating campuses, organizational units, roles, policies, or administrator accounts. Newly provisioned admin credentials are flushed immediately to MongoDB `dormex_user_credentials`.

---

## 4. Approval Center & Governance Safeguards
- **Optimistic Concurrency (CAS)**: Decision requests accept `expectedVersion` and reject stale concurrent modifications with `409 CONCURRENT_MODIFICATION_CONFLICT`.
- **Separation of Duties**: High-sensitivity governance approvals (`requiresDistinctApprover: true`, e.g. `OWNERSHIP_GOVERNANCE`, `POLICY_EXCEPTION`) reject self-approval with `403 SELF_APPROVAL_FORBIDDEN` and log a `SECURITY_EVENT`.
- **Last-Owner Protection**: Suspending or revoking the sole active `PLATFORM_OWNER` returns `409 LAST_PLATFORM_OWNER_PROTECTED`.

---

## 5. Audit Trail Integrity Boundary
DORMEX enforces **application-level append-only audit logging with per-tenant SHA-256 hash chaining** (`previousHash -> entryHash`) verified on demand via `GET /api/v1/developer/control-plane/audit/verify-chain`.
- **Important Production Distinction**: Application-level append-only behavior + hash chaining detects tampering, but true database-level write-once immutability requires deploying the application with a MongoDB Atlas database user whose role grants `insert`/`find` only (no `update`/`delete`) on `dormex_audit_events`. The Operations Center surfaces this distinction explicitly.
