# Repository Audit

**Project:** DORMEX — Multi-Tenant Institutional Accommodation Platform  
**Target Institution:** Siddaganga Institute of Technology (SIT), Tumakuru, Karnataka  
**Firebase Project:** `dormex-sit`  
**Audit Scope:** Source-code-first inspection (documentation treated as secondary).

## 1. Architecture Summary

| Layer | Actual Implementation | Notes |
| --- | --- | --- |
| Frontend SPA | React 19 + Vite 8 + TypeScript 7 + Tailwind CSS v4 (`src/App.tsx`, `src/components/`) | Built to `dist/`. Zero `VITE_*` env vars; public Firebase web config loaded at runtime from `GET /api/firebase-config`. |
| Express Backend (Local / Full-Stack) | `server.ts`, `src/worker.ts`, `src/cron.ts` | Bundled to `dist-server/*.mjs` via esbuild for Node 20+. Serves `/api/*` and mounts Vite middlewares in dev. |
| Vercel Serverless API | `api/admin/claims.ts`, `api/admin/governance.ts`, `api/allocation/confirm.ts`, `api/allocation/waiting-room.ts`, `api/cron/expire-turns.ts`, `api/firebase-config.ts`, `api/health.ts` | Handles privileged server-only operations (Admin SDK custom claims, allocation confirmation, cron turn expiration, public Firebase web config delivery). |
| Persistence | Firebase Firestore + Realtime Database (`firestore.rules`, `firestore.indexes.json`, `database.rules.json`, `firebase.json`) | Client SDK (`src/lib/firebaseClient.ts`, `src/lib/firebaseConfig.ts`, `src/lib/firebaseRealtime.ts`) and Admin SDK (`src/server/firebaseAdminAllocation.ts`). |
| Domain Engine | `src/domain/` | Allocation cycle invariants (20/15/5), revision lifecycle, policy engine, three-tier identity, DB admin center, permission registry, `sitTumkurSeed.ts`. |
| SIT 300-Student Seed CLI | `scripts/seed/sitDataset.ts`, `scripts/seed/sit-seed.ts` | Deterministic 300-student synthetic generator across all 13 official SIT departments with isolated negative test fixtures. |
| CI/CD | `.github/workflows/ci.yml`, `deploy-firebase-hosting.yml`, `deploy-docs.yml`, `security.yml`, `scheduled-maintenance.yml`, `scheduled-turns.yml` | All actions pinned to 40-char commit SHAs with explicit least-privilege `permissions`. |

## 2. Environment & Hosting Constraints

- **No Git Repository in Workspace:** The AI Studio workspace does not contain `.git` (`fatal: not a git repository`), so creating branches (`feat/comprehensive-qa-sit-seed-cicd`), committing, pushing, and merging must be executed in a connected Git clone.
- **No Java / Firebase Emulator Binary in Workspace:** Live `@firebase/rules-unit-testing` emulator tests execute inside GitHub Actions CI (`firebase-emulator-and-rules` job with Java 21).
- **No Live Firebase / Vercel Credentials in Workspace:** Live database seeding and remote deployments cannot run from this container.
- **Firebase Hosting Spark vs. Vercel API Split:** Firebase Hosting Spark serves static `dist/` assets only and cannot run `/api/*` serverless functions without upgrading to Blaze + Cloud Functions. Vercel (`dormex-sit-five.vercel.app`) hosts the trusted `/api/*` backend routes.

## 3. Environment Variables Registered (Zero `VITE_*`)

Public Firebase web configuration is delivered at runtime by `GET /api/firebase-config` reading server-side env vars: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID` (fallback `FIREBASE_ADMIN_PROJECT_ID`), `FIREBASE_APP_ID`, `FIREBASE_DATABASE_URL` (fallback `FIREBASE_ADMIN_DATABASE_URL`), `USE_FIREBASE_EMULATORS` (disabled in production), and `FIREBASE_EMULATOR_HOST`. Server-only credentials (`FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`, `FIREBASE_ADMIN_DATABASE_URL`, `CRON_SECRET`) are never exposed to the browser bundle.

## 4. Key Gaps Identified During Audit

1. `src/lib/firebaseClient.ts` / `firebaseConfig.ts` / `firebaseRealtime.ts` are implemented and unit-tested, but not yet imported into `src/App.tsx`.
2. `src/components/RoleWorkspaces.tsx` still calls Express-style paths (`/api/allocation/join-queue`, `/api/allocation/confirm-seat`, `/api/office/*`, etc.) rather than the Vercel serverless endpoints (`/api/allocation/waiting-room`, `/api/allocation/confirm`).
3. Live emulator complaint creation test in `src/firebase/firebaseSecurityRules.test.ts` previously sent `studentUserId` and omitted `createdAt`, which would have failed against `firestore.rules`. Fixed in this audit.
4. `database.rules.json` previously allowed arbitrary extra keys inside `presence/$tenantId/$scope/$uid`. Tightened with `"$other": { ".validate": false }`.
5. `firestore.rules` previously skipped type/length validation for optional `category` and `id` fields on complaint creation. Tightened with `isBoundedString`.
