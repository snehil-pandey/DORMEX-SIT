# DORMEX Enterprise Security & Authorization Model

## 1. Zero-Trust Server-Managed Session Authentication
- **No Hardcoded Credentials or Demo Persona Switchers**:
  - Zero passwords or static tokens exist in source code or frontend bundles.
  - All client-side role switchers and student profile switchers are prohibited in authenticated workspaces.
- **Controlled Runtime Evaluation Credential Provisioning**:
  - `POST /api/auth/provision-evaluation-credential` generates an ephemeral 128-bit cryptographically random password at runtime, salts and hashes it with `crypto.scryptSync` (`N=16384, r=8, p=1, keylen=64`), persists only the hash to `.data/dormex-credentials.json`, and logs an audit event.
  - Password verification uses `crypto.timingSafeEqual` and enforces per-principal brute-force rate limiting (`429 AUTH_RATE_LIMITED`).
- **HttpOnly Session Cookies & Session-Bound CSRF Protection**:
  - Successful authentication (`POST /api/auth/login`) issues a 256-bit cryptographically random session token in an `HttpOnly; SameSite=Lax` cookie (`dormex_session`) and a distinct 256-bit `csrfToken`.
  - Every mutating request (`POST`, `PUT`, `PATCH`, `DELETE`) requires a matching `X-CSRF-Token` header verified with `crypto.timingSafeEqual`.
  - Every protected endpoint resolves `auth.user.id` and `auth.user.tenantId` exclusively from the validated server session, ignoring any client-supplied `actorUserId`.
- **Immediate Revocation Enforcement**:
  - On every HTTP request and WebSocket frame, `validateRequestSession` inspects the authoritative database:
    1. If `user.active === false` or `session.userSessionVersion !== user.sessionVersion`, the session is immediately revoked (`401 ACCOUNT_OR_ROLE_REVOKED`).
    2. If `user.canonicalRole === 'DEPUTY_WARDEN'` and their `supervisingWardenId` is inactive, the Deputy's session is immediately terminated (`401 SUPERVISORY_AUTHORITY_REVOKED`).

---

## 2. Canonical Role & Scope Matrix (RBAC + ABAC + Relationship Checks)

| Canonical Role Key | Scope Level | Permitted Capabilities | Prohibited Capabilities (Enforced Server-Side) |
| :--- | :--- | :--- | :--- |
| `STUDENT` | `SELF` (`user.studentId === targetStudentId`) | View own lifecycle, upload documents, enter waiting room, select & claim available seat on active turn, file complaints, request room change. | Cannot view or mutate another student's records (`403 SELF_SCOPE_VIOLATION`), verify documents, or edit floor plans. |
| `HOSTEL_OFFICE` | `INSTITUTION` (Operational) | Propose buildings (`PROPOSED -> SUBMITTED`), draft & submit floor plan and hierarchy revisions, verify student documents, record fees, dispatch keys, issue clearance certificates. | Cannot approve/activate buildings (`403 INSUFFICIENT_ROLE_CAPABILITY`), publish revisions, or appoint Wardens. |
| `DEPUTY_WARDEN` | `BUILDING` (Delegated under active Warden) | Inspect assigned building rooms, place temporary maintenance holds, update assigned building complaints. | Cannot act on other buildings (`403 BUILDING_SCOPE_VIOLATION`), appoint deputies, or act after supervising Warden is revoked. |
| `WARDEN` | `BUILDING` (`user.assignedBuildingId === targetBuildingId`) | Govern assigned building occupancy, draft/submit floor plan revisions for assigned building, appoint & supervise Deputy Warden, override Deputy actions while preserving original audit record, approve room changes within building. | Cannot act on unassigned buildings (`403 BUILDING_SCOPE_VIOLATION`), approve building proposals, or modify 20/15/5 cycle limits. |
| `CHIEF_WARDEN` | `INSTITUTION` (`SUPER_ADMIN`) | Sole institutional `SUPER_ADMIN`: approve/activate buildings, approve & atomically publish floor plan and hierarchy revisions, toggle 20/15/5 priority window, appoint/revoke Wardens (with Deputy cascade), configure white-label identity. | Cannot bypass 20-admission cycle ceiling or erase append-only audit history. |
| `DEVELOPER_OBSERVER` | `PLATFORM` (Technical Control Plane) | Inspect correlation-traced telemetry, run storage adapter capability & JSON portability dry-runs, manage GitHub App branch/PR workflows. | Zero silent institutional business authority; all actions logged under `DEVELOPER_ACTIVITY`. |

---

## 3. Input Validation, Upload Hardening & Untrusted SVG Sanitization
- **Document Upload Guard**: Rejects executable extensions (`.exe`, `.sh`, `.bat`, `.js`, `.html`, `.php`) and non-allowlisted MIME types (`400 UNSAFE_FILE_REJECTED`) and logs a `SECURITY_EVENT`.
- **Untrusted SVG Sanitizer (`sanitizeImportedSvg`)**: Strips `<script>`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, inline `on*=` event attributes, and `javascript:`/`data:text/html` URIs before any imported SVG is stored or rendered.
- **Audit Redaction (`redactSensitivePayload`)**: Automatically scrubs keys matching `password|secret|token|authorization|cookie|private_key|api_key|credential` before appending to the audit ledger.

---

## 4. Platform Control Plane Governance & Isolation Boundaries
- **`__PLATFORM__` Trust Boundary**: All `/api/v1/developer/control-plane/*` routes require `requirePlatformDeveloperSession` (`HttpOnly` session cookie + `X-CSRF-Token` on mutations + verified `__PLATFORM__` principal). Unauthenticated requests fail closed with `401`, and institutional accounts receive `403`.
- **Cross-Tenant & Hierarchy Isolation**: Tenant state responses strip control-plane collections via `filterStateForTenantScope`. Organizational unit updates enforce cycle detection (`422`), invalid parent checks (`404`), and cross-tenant parent rejection (`403`).
- **Separation of Duties & Last-Owner Protection**: Sensitive platform approvals with `requiresDistinctApprover: true` reject self-approval (`403 SELF_APPROVAL_FORBIDDEN`). Suspending or revoking the last active `PLATFORM_OWNER` is rejected (`409 LAST_PLATFORM_OWNER_PROTECTED`).
- **Scoped Support Grants**: Developer inspection of institutional diagnostics, configuration, or audit logs requires an active, non-expired `SupportAccessGrant` (`READ_DIAGNOSTICS`, `READ_CONFIGURATION`, or `READ_AUDIT`). Revocation takes effect immediately (`403`), and every inspection appends linked entries to both `__PLATFORM__` and institutional audit trails.
- **Audit Immutability Boundary**: Application-layer append-only writes + per-tenant SHA-256 hash chaining (`GET /api/v1/developer/control-plane/audit/verify-chain`) provide tamper detection; strict write-once database immutability in production additionally requires restricting the MongoDB application role to insert/read-only on `dormex_audit_events`.

