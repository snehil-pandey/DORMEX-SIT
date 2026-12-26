# API Reference Overview

Dormex separates its HTTP interface across two runtimes:

1. **Vercel Serverless Functions (`api/**/*.ts`)** — Production trusted backend endpoints using the Firebase Admin SDK (typechecked independently via `api/tsconfig.json`).
2. **Express + WebSocket Server (`server.ts`)** — Local full-stack server (`npm run dev`, port 3000) and comprehensive domain/security test harness.

For detailed Express route registrations, see [Route & Endpoint Catalog](architecture/ROUTE_AND_ENDPOINT_CATALOG.md) and [Experience, Route & API Matrix](architecture/EXPERIENCE_ROUTE_AND_API_MATRIX.md).

---

## 1. Vercel Serverless Endpoints (`api/**/*.ts`)

| Endpoint | Method(s) | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Lightweight health status endpoint. |
| `/api/firebase-config` | `GET` | Returns public Firebase web configuration read from server environment variables (never returns secrets or Admin credentials). |
| `/api/auth/public-context` | `GET` | Public authentication context for sign-in views. |
| `/api/v1/public/institutions` | `GET` | Lists active institutions from Cloud Firestore. |
| `/api/v1/public/institutions/[slug]` | `GET` | Dynamic lookup of a single active institution by slug (`400` invalid slug, `404` missing/inactive, `503` if Firebase Admin env is unset). |
| `/api/v1/auth/session` | `GET`, `POST`, `DELETE` | Session inspection/lifecycle endpoint. |
| `/api/allocation/waiting-room` | `POST` | Trusted waiting-room queue operations. |
| `/api/allocation/confirm` | `POST` | Trusted atomic seat confirmation endpoint. |
| `/api/admin/claims` | `POST` | Privileged Firebase Custom Claims management. |
| `/api/admin/governance` | `POST` | Privileged governance operations. |
| `/api/cron/expire-turns` | `POST` / `GET` | Turn expiration sweep protected by `Bearer CRON_SECRET`. |

---

## 2. Express Security & Request Conventions (`server.ts`)

| Concern | Contract |
| :--- | :--- |
| **Base URL** | Same-origin `/api/*` via `src/lib/apiClient.ts` (zero `VITE_*` build-time variables required). |
| **Session Auth** | `HttpOnly; SameSite=Lax` cookie `dormex_session` (`credentials: 'include'`). Server derives actor identity & tenant exclusively from the validated session — never `req.body.actorUserId`. |
| **CSRF Header** | Required on all mutating HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`): `X-CSRF-Token: <auth.csrfToken>`. |
| **Security Headers** | `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`. |
| **Response Format** | JSON `{ ok: true, ... }` on success; `{ ok: false, error: { code, message } }` on failure (`400` invalid JSON/input, `401`, `403`, `404` unknown `/api/*`, `409`, `413` oversized payload, `422`, `429`, `500`, `503`). |
| **Health Probes** | `GET /healthz` (liveness) · `GET /readyz` (readiness). |
| **WebSocket** | `GET /ws` (cookie-authenticated, tenant-scoped state broadcasts & `session:revoked` push events). |

---

## 3. Express Router Breakdown

| Source File | Domain Scope |
| :--- | :--- |
| `server.ts` | Health probes, auth/session/credential rotation, allocation cycles & waiting rooms, building lifecycle, floor-plan & hierarchy revisions, collaboration presence, hostel office operations, student uploads/complaints/transfers, JSON `404` fallback for `/api/*`. |
| `src/server/v1Routes.ts` | Versioned `/api/v1/*` REST API covering public directory, onboarding requests, developer owner claim status, auth & password recovery, institutions, students, staff, buildings/floors, hierarchy, and formula-safe `GET /api/v1/institutions/:institutionId/import-templates`. |
| `src/server/platformControlPlaneRoutes.ts` | `/api/v1/developer/control-plane/*` (strict `__PLATFORM__` boundary with granular `requirePlatformPermission(...)` guards): drafts, 10-step provisioning, lifecycle, approvals, feature flags, platform operators, `invite-admin` (`OFFICE_PERSONNEL` boundary + owner/staff collision check), support grants, audit chain verification. |
| `src/server/governanceRoutes.ts` | Multi-role assignments, temporary delegations, resource visibility/sharing, saved filter views, handover workflows, and institutional audit trails. |
| `src/server/databaseAdminRoutes.ts` | `/api/v1/developer/control-plane/database/*`: overview, collection catalog, redacted explorer, safe query workbench, integrity checks, export/import, SHA-256 verified safeguard snapshots & restore. |
| `src/server/policyRoutes.ts` | Versioned institutional allocation & disciplinary policies, read-only simulations, approval & activation. |

---

## 4. Common Domain Error Codes

| HTTP | Code | Meaning |
| ---: | :--- | :--- |
| `400` | `INVALID_JSON` / `INVALID_INSTITUTION_SLUG` / `INVALID_IMPORT_PAYLOAD` | Malformed JSON body, invalid slug pattern, or disallowed keys/formula payload in import. |
| `401` | `UNAUTHENTICATED` / `ACCOUNT_OR_ROLE_REVOKED` / `SUPERVISORY_AUTHORITY_REVOKED` | Missing, expired, or revoked session (including revoked supervising Warden). |
| `403` | `CSRF_INVALID` / `TENANT_BOUNDARY_VIOLATION` / `INSUFFICIENT_PERMISSIONS` | Missing/invalid CSRF token, cross-tenant attempt, or missing registry permission. |
| `403` | `PROTECTED_LEDGER_IMMUTABLE` | Attempted direct write/delete on protected security or audit collections in Database Admin Center. |
| `404` | `API_ENDPOINT_NOT_FOUND` / `INSTITUTION_NOT_FOUND` | Unknown `/api/*` route or missing/inactive institution slug. |
| `409` | `ACTIVE_OCCUPANCY_CONFLICT` / `CROSS_BOUNDARY_IDENTITY_CONFLICT` / `LAST_PLATFORM_OWNER_PROTECTED` | Blocked occupied room/cot deletion, platform/institution email collision, or final owner suspension. |
| `413` | `PAYLOAD_TOO_LARGE` | Request or bulk import payload exceeds maximum allowed size (1 MB for bulk imports). |
| `429` | `AUTH_RATE_LIMITED` | Too many failed login attempts inside the active window. |
| `503` | `FIREBASE_ADMIN_UNCONFIGURED` | Required Firebase Admin environment variables are not configured on the server. |
