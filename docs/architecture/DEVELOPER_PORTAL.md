# DORMEX — Restricted Developer Portal (`/devographics`)

## 1. Purpose & Trust Boundary Separation
The Developer Portal at `/devographics` is a strictly isolated platform operations console used exclusively by Platform Developers to:
1. Monitor real runtime, storage, and synchronization health (`GET /api/v1/developer/overview`, `GET /api/v1/developer/health`).
2. Review incoming public Institution Access Requests and provision verified institutional tenants with unique slugs, modules, hierarchy schemas, and founding Chief Warden credentials (`POST /api/v1/developer/institutions`).
3. Suspend or reactivate institutional tenants (`POST /api/v1/developer/institutions/:id/suspend|activate`).
4. Triage institutional change requests across tenants, record private internal developer notes, post public institutional replies, link Pull Requests, and trigger idempotent GitHub issue sync (`GET/PATCH /api/v1/developer/requests`, `POST .../sync-github`).
5. Inspect storage adapter capabilities, export redacted JSON archives, and search the forensic audit ledger by correlation ID.

## 2. Zero Linkability & Chief Warden Exclusion
- `/devographics` is **never** linked in public homepage navigation, public footers, or any institutional role sidebar (including Chief Warden).
- Institutional accounts—even `CHIEF_WARDEN` (`SUPER_ADMIN`)—cannot authenticate via `/api/v1/developer/auth/login` and receive `403 DEVELOPER_TRUST_BOUNDARY_REQUIRED` on every `/api/v1/developer/*` and `/api/developer/*` endpoint.

## 3. Authentication & First-Run Owner Claim
Platform Developer authentication supports two secure modes:
1. **Environment Credentials (Recommended for Production)**: Configure `DEVELOPER_ADMIN_EMAIL` and `DEVELOPER_ADMIN_PASSWORD` in server environment variables / Secrets. Verified with constant-time SHA-256 comparison.
2. **One-Time First-Run Platform Owner Claim**: When environment credentials are not set and no developer owner exists yet, `/devographics` presents a one-time atomic claim form (`POST /api/v1/developer/auth/claim-owner`) requiring a 10+ character password hashed with salted `scrypt`. Once claimed, the endpoint permanently locks (`409 DEVELOPER_OWNER_ALREADY_CLAIMED`).
