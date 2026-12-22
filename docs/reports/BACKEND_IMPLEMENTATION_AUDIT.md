# DORMEX — Backend Implementation Audit Report

## 1. Executive Summary
This audit evaluates the DORMEX backend, routing, multi-tenant isolation, restricted `/devographics` developer portal, institutional request intake, and GitHub issue synchronization against the authoritative architecture specification.

## 2. Trust Boundary Verification Matrix

| Security / Architecture Requirement | Implementation Location | Verification Status |
|---|---|---|
| Homepage free of direct institution creation, role assignment, or building controls | `src/components/HomePage.tsx`, `server.ts` (`403` on `/api/onboarding/bootstrap-institution`) | **Verified** |
| Formal rate-limited Institution Access Requests + hashed verification code lookup | `src/server/v1Routes.ts` (`POST /api/v1/institution-requests`, `GET /api/v1/institution-requests/:id`) | **Verified** |
| Dedicated slug-based institutional portals (`/<slug>/login`, `/student`, `/staff`, `/admin`, `/support/requests`) | `src/App.tsx`, `src/components/InstitutionalLoginPortal.tsx` | **Verified** |
| Strict isolation of `/devographics` and `/api/v1/developer/*` from institutional `CHIEF_WARDEN` (`SUPER_ADMIN`) | `src/domain/sessionAuth.ts` (`PLATFORM_TENANT_ID`), `src/server/v1Routes.ts` (`requirePlatformDeveloperSession`) | **Verified (403 enforced)** |
| One-time atomic first-run Platform Developer Owner Claim + env credential support | `src/domain/sessionAuth.ts`, `src/components/DeveloperControlPlane.tsx` | **Verified** |
| Institutional platform requests persisted DB-first + internal developer notes stripped from institutional views | `src/server/v1Routes.ts`, `src/domain/sessionAuth.ts` (`filterStateForTenantScope`) | **Verified** |
| GitHub Issue sync with secret/PII redaction, idempotency, `PENDING_SYNC` fallback, and `RESTRICTED_LOCAL_ONLY` for `SECURITY_ISSUE` | `src/domain/githubIntegration.ts` | **Verified (local & payload); live GitHub API blocked until `GITHUB_REPOSITORY` & `GITHUB_APP_TOKEN` are set** |
| Signed GitHub webhook (`X-Hub-Signature-256` HMAC-SHA256 + `X-GitHub-Delivery` deduplication) | `src/server/v1Routes.ts`, `src/domain/githubIntegration.ts` | **Verified (HMAC & dedup test); live webhook delivery blocked until `GITHUB_WEBHOOK_SECRET` is set** |
| Zero dummy data / zero exposed evaluation account rosters on public endpoints | `server.ts` (`GET /api/auth/public-context`), `src/domain/seed.ts` | **Verified** |

## 3. External Configuration Dependencies (Honest Status)
- **Live GitHub Issue Creation**: Requires runtime environment variables `GITHUB_REPOSITORY` and `GITHUB_APP_TOKEN` (or `GITHUB_TOKEN`). Without them, requests persist atomically and remain cleanly queued in `PENDING_SYNC` status with zero fabricated issue URLs.
- **Live GitHub Webhook Delivery**: Requires `GITHUB_WEBHOOK_SECRET` and a GitHub repository webhook pointing to `POST /api/v1/webhooks/github`.
- **External Production Databases**: Local persistent transactional WAL repository (`.data/dormex-authoritative-db.json`) is active by default; PostgreSQL (`DATABASE_URL`) and MongoDB (`MONGODB_URI`) require external provisioned database services.
