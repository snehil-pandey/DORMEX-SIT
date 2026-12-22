# API Reference Overview

Dormex exposes **326 Express route registrations** organized across the root server and five modular routers, plus one authenticated WebSocket endpoint (`/ws`).

For the full per-endpoint catalog and implementation verification legend, see [Route & Endpoint Catalog](architecture/ROUTE_AND_ENDPOINT_CATALOG.md) and [Experience, Route & API Matrix](architecture/EXPERIENCE_ROUTE_AND_API_MATRIX.md).

---

## 1. Conventions & Security Headers

| Concern | Contract |
| :--- | :--- |
| **Base URL** | Same-origin `/api/*` by default, or `VITE_API_BASE_URL` via `src/lib/apiClient.ts` for split-origin deployments. |
| **Session Auth** | `HttpOnly; SameSite=Lax` cookie `dormex_session` (`credentials: 'include'`). Server derives actor identity & tenant exclusively from the validated session — never `req.body.actorUserId`. |
| **CSRF Header** | Required on all mutating HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`): `X-CSRF-Token: <auth.csrfToken>`. |
| **Response Format** | JSON `{ ok: true, ... }` on success; `{ ok: false, error: { code, message } }` with appropriate HTTP status (`400`, `401`, `403`, `404`, `409`, `422`, `429`, `500`, `503`) on failure. |
| **Health Probes** | `GET /healthz` (liveness, `200` / `503`) · `GET /readyz` (readiness with DB ping & `appliedMigrationsCount`). |
| **WebSocket** | `GET /ws` (cookie-authenticated, tenant-scoped state broadcasts & `session:revoked` push events). |

---

## 2. Router Breakdown (`326` Total Registrations)

| Source File | Registrations | Domain Scope |
| :--- | ---: | :--- |
| `server.ts` | **77** | Health probes, public context, auth/session/credential rotation, allocation cycles & waiting rooms, building lifecycle, floor-plan & hierarchy revisions, collaboration presence, governance appointments, hostel office operations, student uploads/complaints/transfers, developer storage & config endpoints. |
| `src/server/v1Routes.ts` | **109** | Versioned `/api/v1/*` REST API covering public directory, onboarding access requests, auth & password recovery, institutions, students, staff, buildings/floors, hierarchy, and platform requests. |
| `src/server/platformControlPlaneRoutes.ts` | **55** | `/api/v1/developer/control-plane/*` (strict `__PLATFORM__` boundary): institution drafts, 10-step provisioning, lifecycle control, approvals, feature flags, platform staff, office personnel, bulk user imports, support access grants, audit chain verification. |
| `src/server/governanceRoutes.ts` | **52** | Multi-role assignments, temporary delegations, resource visibility/sharing, saved filter views, handover workflows, and institutional audit trails. |
| `src/server/databaseAdminRoutes.ts` | **19** | `/api/v1/developer/control-plane/database/*`: overview, collection catalog, redacted explorer, safe query & aggregate workbench, integrity/index checks, export/import, SHA-256 verified safeguard snapshots & restore. |
| `src/server/policyRoutes.ts` | **14** | Versioned institutional allocation & disciplinary policies, read-only simulations, approval & activation. |

---

## 3. Common Domain Error Codes

| HTTP | Code | Meaning |
| ---: | :--- | :--- |
| `401` | `UNAUTHENTICATED` / `ACCOUNT_OR_ROLE_REVOKED` / `SUPERVISORY_AUTHORITY_REVOKED` | Missing, expired, or revoked session (including revoked supervising Warden). |
| `403` | `CSRF_INVALID` / `TENANT_BOUNDARY_VIOLATION` / `INSUFFICIENT_PERMISSIONS` | Missing/invalid CSRF token, cross-tenant attempt, or missing registry permission. |
| `403` | `PROTECTED_LEDGER_IMMUTABLE` | Attempted direct write/delete on protected security or audit collections in Database Admin Center. |
| `403` | `DEVELOPER_POST_HANDOVER_LOCKED` | Platform staff attempted mutation on a handed-over tenant without an active approved support grant. |
| `409` | `ACTIVE_OCCUPANCY_CONFLICT` / `LAST_PLATFORM_OWNER_PROTECTED` | Blocked reduction/deletion of occupied room/cot or suspension of the final active `PLATFORM_OWNER`. |
| `429` | `AUTH_RATE_LIMITED` | Too many failed login attempts inside the active window. |
