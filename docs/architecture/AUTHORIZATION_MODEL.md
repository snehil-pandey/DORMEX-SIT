# DORMEX — Authorization Model

## 1. Core Security Principles
1. **Routes are never permission grants**: Accessing `/<slug>/admin`, `/<slug>/staff`, or `/devographics` never elevates privileges. All access decisions are derived server-side from the active `HttpOnly` session and live authoritative state.
2. **Never trust client actor fields**: `req.body.actorUserId` is ignored on all authenticated endpoints; actor identity comes exclusively from `InstitutionalAuthService.validateSession`.
3. **CSRF Enforcement**: All mutating HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) require a session-bound 256-bit `X-CSRF-Token` header verified via constant-time comparison.

## 2. Role Hierarchy & Trust Boundaries

| Role / Boundary | Scope | Permitted Capabilities | Explicitly Blocked |
|---|---|---|---|
| Public Anonymous | Public | View public pages, submit rate-limited institution access requests, check status with access code | Direct institution creation (`403`), operational endpoints (`401`), developer endpoints (`401`) |
| `STUDENT` | Self (`studentId`) inside own tenant | Submit application, upload validated documents, join queue, confirm seat, submit complaints/room changes | Staff endpoints (`403`), Admin endpoints (`403`), other students' records (`403`), `/devographics` (`403`) |
| `DEPUTY_WARDEN` | Assigned `buildingId` under active supervising Warden | Building complaints, maintenance holds, room transfers in assigned building, submit platform requests | Other buildings (`403`), appointing staff (`403`), approving buildings/revisions (`403`); immediately revoked if supervising Warden is revoked |
| `WARDEN` | Assigned `buildingId` | Appoint/revoke Deputy Wardens, override Deputy actions, manage building complaints/transfers, submit platform requests | Other buildings (`403`), approving buildings (`403`), Chief Warden governance (`403`) |
| `HOSTEL_OFFICE` | Institution operational | Verify student documents, manage fees/keys/clearance, propose buildings & draft floor plans, submit platform requests | Self-approving building proposals or floor-plan publications (`403`), `/devographics` (`403`) |
| `CHIEF_WARDEN` | Institution executive (`SUPER_ADMIN`) | Approve/activate buildings, publish floor-plan & hierarchy revisions, appoint/revoke Wardens, configure tenant branding, submit platform requests | Cross-tenant access (`403`), **ALL `/dev` / `/devographics` and `/api/v1/developer/*` endpoints (`403 DEVELOPER_TRUST_BOUNDARY_REQUIRED`)** |
| `PLATFORM_STAFF` (`dev_platform_owner`, `PLATFORM_ADMIN`, `PLATFORM_APPROVER`, `PLATFORM_ONBOARDING_OFFICER`, `PLATFORM_ACCOUNTS_OFFICER`, `PLATFORM_SUPPORT`, `PLATFORM_SUPPORT_OFFICER`, `PLATFORM_OPERATIONS_OFFICER`, `PLATFORM_AUDITOR`, `PLATFORM_SECURITY_OFFICER`, or custom `PLATFORM_ROLE`) | `__PLATFORM__` | Granular permission-checked operations across Platform Operations, Institution Provisioning, Approvals, Role Studio, Office Personnel / Ordinary User Governance, and Database Administration (`requirePlatformPermission`) | Direct operational impersonation of institutional tenant workspaces without an approved `SupportAccessGrant` (`403`) |

---

## 3. Three-Tier Account Categories & 3-Namespace Role Studio

| Account Category | Role Namespace | Scope Rules | Security Invariants |
|---|---|---|---|
| `PLATFORM_STAFF` | `PLATFORM_ROLE` | Bound strictly to `__PLATFORM__` | Cannot access tenant operational portals directly; permissions validated against `PLATFORM_STAFF` entries in `PERMISSION_REGISTRY`; invite activation uses single-use SHA-256 tokens |
| `OFFICE_PERSONNEL` | `INSTITUTIONAL_ROLE` | Bound strictly to single `tenantId` (`INSTITUTION`, `CAMPUS`, `ORG_UNIT`, `HOSTEL`, `BUILDING`) | Cannot contain `PLATFORM_STAFF` permissions (`403 PRIVILEGE_ESCALATION_BLOCKED`); cannot access `/dev/*` or `/api/v1/developer/*` |
| `ORDINARY_USER` | `USER_CATEGORY` | Bound strictly to self (`SELF`) inside single `tenantId` | Cannot contain any `PLATFORM_STAFF` or `OFFICE_PERSONNEL` permissions (`403 USER_CATEGORY_PRIVILEGE_ESCALATION_BLOCKED`); self-signup governed by `TenantUserOnboardingPolicy` |

- Disabling or archiving any role immediately increments `sessionVersion` on assigned principals, revoking active sessions server-side (`401`).
- No billing, pricing, or subscription permissions exist in `PERMISSION_REGISTRY`.

