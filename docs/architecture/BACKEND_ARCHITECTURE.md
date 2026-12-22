# DORMEX — Backend Architecture

## 1. Governing Principle
> **"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."**

## 2. Three Strict Trust Boundaries
DORMEX enforces three non-overlapping server trust boundaries across HTTP routes, session cookies, and WebSocket streams:

1. **Public Platform Boundary** (`/`, `/about`, `/platform`, `/security`, `/contact`, `/request-access`, `/institution-request`, `/request-status`, `/login`, `/privacy`, `/terms`)
   - Exposes only public platform identity, safe slug login branding (`GET /api/v1/public/institutions/:slug`), and rate-limited Institution Access Requests (`POST /api/v1/institution-requests`, `GET /api/v1/institution-requests/:requestId`).
   - Direct public institution creation (`POST /api/onboarding/bootstrap-institution`) is explicitly disabled (`403 PUBLIC_PROVISIONING_DISABLED`).
2. **Institutional Tenant Boundary** (`/<slug>/*` & `/api/v1/institutions/:institutionId/*`)
   - Strictly isolated per tenant (`tenantId` + unique stable `slug`).
   - Every request resolves identity, institution membership, role, and resource scope from the server-managed `HttpOnly` cookie (`dormex_session`) and requires `X-CSRF-Token` on all mutating HTTP methods.
   - Suspended or archived institutions are immediately blocked at both login and live session validation (`403 INSTITUTION_SUSPENDED`).
3. **Restricted Platform Developer Boundary** (`/devographics` & `/api/v1/developer/*`)
   - Bound exclusively to the isolated platform principal (`tenantId === '__PLATFORM__'`, `canonicalRole === 'DEVELOPER_OBSERVER'`).
   - Institutional Chief Wardens (`SUPER_ADMIN`) and all other institutional roles receive `403 DEVELOPER_TRUST_BOUNDARY_REQUIRED` and generate a `SECURITY_EVENT` audit entry if they attempt to access `/api/v1/developer/*`.

## 3. Core Backend Modules
- `server.ts`: Express + HTTP + WebSocket server (`noServer: true` upgrade router for `/ws` + Vite HMR compatibility), correlation ID middleware, raw body capture for HMAC webhook verification, security headers, and centralized error handler (zero stack traces).
- `src/server/v1Routes.ts`: Versioned `/api/v1/*` REST API covering Sections A–I plus signed GitHub webhooks (`/api/v1/webhooks/github`).
- `src/domain/sessionAuth.ts`: Salted `scrypt` password hashing, `timingSafeEqual` verification, brute-force lockout buckets, 256-bit random `HttpOnly` session cookies (`SameSite=None; Secure; Partitioned` over HTTPS, `SameSite=Lax` locally), CSRF verification, one-time atomic Platform Developer Owner Claim, and tenant state scoping (`filterStateForTenantScope`).
- `src/domain/repository.ts`: Transactional persistence layer (`DurableTransactionalRepository`) with capability enforcement (`requireAcidTransactions`, `requireAtomicRevisionPublishing`, `requireConcurrentAllocationSafety`) and atomic WAL file replacement.
- `src/domain/engine.ts` & `src/domain/revisionEngine.ts`: 20/15/5 allocation engine, five relationship graphs, active allocation protection, and floor-plan / hierarchy revision lifecycles.
- `src/domain/githubIntegration.ts`: Secret/PII redaction, structured GitHub Issue payload generator, idempotent REST synchronization (`PENDING_SYNC` fallback / `RESTRICTED_LOCAL_ONLY` for `SECURITY_ISSUE`), and HMAC-SHA256 webhook signature verification.
