# Feature Inventory

Source-verified inventory of DORMEX features, backend endpoints, and wiring status.

## 1. Frontend Experiences (`src/App.tsx`, `src/navigation/routeRegistry.ts`)

| Experience | Routes | Status |
| --- | --- | --- |
| Public Platform & Institutional Pages | `/`, `/institutions`, `/i/:institution/*`, `/about`, `/platform`, `/security`, `/contact`, `/request-access`, `/request-status`, `/privacy`, `/terms` | Implemented |
| Authentication Portals | `/login`, `/i/:institution/login` | Implemented (uses server session API in Express mode) |
| Institutional Workspaces | `/app`, `/app/student/*`, `/app/hostel-office/*`, `/app/deputy-warden`, `/app/warden`, `/app/chief-warden/*`, `/app/platform-requests`, `/app/notifications`, `/app/profile`, `/app/settings` | Implemented (API parity gap noted below) |
| Developer Control Plane | `/dev`, `/dev/institutions`, `/dev/requests`, `/dev/repository`, `/dev/deployments`, `/dev/diagnostics`, `/dev/modules`, `/dev/audit`, `/dev/configuration`, `/dev/security` | Implemented |
| PWA Install & Offline Banner | `src/components/PWAInstallControl.tsx`, `vite-plugin-pwa` | Implemented |

## 2. Vercel Serverless Functions (`api/`)

| Endpoint | File | Auth / Guard | Purpose |
| --- | --- | --- | --- |
| `GET /api/health` | `api/health.ts` | Public read-only | Runtime health probe |
| `GET /api/firebase-config` | `api/firebase-config.ts` | Public safe subset only | Delivers runtime Firebase Web config without `VITE_*` build vars |
| `POST /api/allocation/waiting-room` | `api/allocation/waiting-room.ts` | Authenticated server check | Waiting room queue entry management |
| `POST /api/allocation/confirm` | `api/allocation/confirm.ts` | Authenticated Admin transaction | Atomic bed/seat allocation confirmation |
| `POST /api/admin/claims` | `api/admin/claims.ts` | `PLATFORM_STAFF` / trusted admin | Assigns server-issued Auth custom claims |
| `POST /api/admin/governance` | `api/admin/governance.ts` | Privileged staff | Governance mutations |
| `GET/POST /api/cron/expire-turns` | `api/cron/expire-turns.ts` | `CRON_SECRET` Bearer verification | Daily scheduled turn expiration (configured in `vercel.json`) |

## 3. Domain Modules (`src/domain/`)

- **Allocation Cycle Invariant (20/15/5):** Enforces standard/priority pool split and atomic confirmation safeguards.
- **Revision Lifecycle:** `DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED` with active allocation conflict checks.
- **Three-Tier Identity & Permission Registry:** Strictly separates `PLATFORM_STAFF`, `OFFICE_PERSONNEL`, and `ORDINARY_USER` accounts.
- **Policy Engine & Database Admin Center:** Versioned institutional policy lifecycles and safeguarded admin inspection with secret redaction.
- **SIT Tumkur Foundation Seed (`src/domain/sitTumkurSeed.ts`):** Existing configurable demo foundation tenant (`tenant_sit_tumkur_demo`).
- **SIT 300-Student Synthetic Seed CLI (`scripts/seed/sitDataset.ts`, `scripts/seed/sit-seed.ts`):** Deterministic, idempotent 300-student seed covering all 13 official SIT departments plus isolated negative test fixtures.

## 4. Wiring Gaps Requiring Follow-Up

- **Firebase Client SDK Integration:** `src/lib/firebaseClient.ts` is ready and unit-tested, but `src/App.tsx` has not yet been switched from `/api/v1/auth/session` + `/api/state` polling to live Firestore/RTDB listeners.
- **RoleWorkspaces Endpoint Parity:** `src/components/RoleWorkspaces.tsx` still targets Express routes (e.g., `/api/allocation/join-queue`, `/api/allocation/confirm-seat`, `/api/office/*`, `/api/governance/*`) that do not exist as individual Vercel serverless functions.
- **5 MiB Binary File Uploads:** Intentionally marked `REQUIRES_TRUSTED_SERVER` in `src/lib/firebaseSparkGuards.ts` due to Firebase Spark + Vercel 4.5 MB request body limits.
