# DORMEX — Phase 1 CI/CD Audit Report

**Audit Scope**: Full repository inspection across build tooling, workflows, package/lockfile integrity, automated test suites, MongoDB Atlas migrations, environment configuration, security controls, and hosting deployments.  
**Governing Baseline Preserved**: Live MongoDB Atlas operational runtime, migration `20261207_008`, `dev_platform_owner` (`__PLATFORM__`), and demo tenants (`sit-tumkur`, `vanguard-demo`).

---

## 1. Executive Summary of Audited Findings

The baseline application runtime and domain tests are healthy locally, but the pre-existing CI/CD configuration (`.github/workflows/ci-cd.yml` and legacy hosting manifests) contains **high-severity pipeline defects** that would either fail on a clean GitHub Actions runner or silently let unverified, insecure, or broken code ship:

| Severity | Finding | Evidence & Impact | Remediation Plan |
|---|---|---|---|
| **Critical** | **Missing `package-lock.json` & `esbuild` Peer Conflict on `npm ci`** | Workspace had `bun.lock` only; zero `package-lock.json`, AND `package.json` specified `esbuild@^0.25.0` alongside `vite@8.4.1` (`peerOptional esbuild@^0.27.0 || ^0.28.0`), causing `npm install --package-lock-only` to abort with `ERESOLVE` and `npm audit` with `ENOLOCK`. | Align `esbuild@^0.28.0`, generate/commit deterministic `package-lock.json`, enforce `npm ci` + `npm audit --audit-level=high` (baseline: `0` critical, `0` high, `4` moderate build-time `vite-plugin-pwa` transitive advisories). |
| **Critical** | **6 of 7 Automated Test Suites Skipped in CI** | `package.json` `"test"` ran ONLY `engine.test.ts` (21 tests). CI completely skipped security (`adversarialSecurity.test.ts`), navigation (`navigationConsistency.test.ts`), control plane (`platformControlPlane.test.ts`), DB admin & authority (`databaseAdminAndAuthority.test.ts`), SIT Tumkur foundation (`sitTumkurFoundation.test.ts`), and MongoDB integration (`mongoIntegration.test.ts`). | Classify and wire ALL test suites into parallel CI jobs with strict non-zero exit enforcement and isolated MongoDB replica-set testing. |
| **Critical** | **Retired `DATABASE_URL` / PostgreSQL Legacy Configs** | `src/domain/envConfig.ts` retired `DATABASE_URL` (emitting `OBSOLETE_OR_UNIMPLEMENTED_VAR`) and made MongoDB Atlas (`MONGODB_URI`) the sole database, with zero `pg` imports in `src/` or `server.ts`. Yet `.github/workflows/ci-cd.yml`, `render.yaml`, `fly.toml`, and `docs/deployment/HOSTING_AND_DEPLOYMENT.md` still provisioned/passed PostgreSQL `DATABASE_URL`. | Update CI/CD workflows, `render.yaml`, `fly.toml`, and deployment docs to `MONGODB_URI`; enforce zero retired variable references in `repo-validation`. |
| **High** | **Duplicate Unverified Rebuilds in CD Jobs** | Old `ci-cd.yml` built once in `verify` and ran `npm ci && npm run build` again in `deploy-staging` and `deploy-production`, breaking artifact immutability (`dist/` & `dist-server/` traceability). | Upload immutable build artifacts (`dist/` + `dist-server/`) from CI with commit SHA metadata and reuse/promote verified artifacts in CD. |
| **High** | **Weak Smoke Test Masking Production Failures** | Old `ci-cd.yml` ran `dist-server/server.mjs` under `NODE_ENV: development`, bypassing production startup validation in `envConfig.ts`. It never checked `worker.mjs`, `cron.mjs`, UI serving, or security headers. | Execute production fail-fast assertions, isolated `NODE_ENV=production` boot against isolated CI MongoDB, Playwright UI E2E, and worker/cron entrypoint verification. |
| **High** | **No Static Linter, Formatting Gate, Secret Scan, or CodeQL/Dependabot** | `npm run lint` executed `tsc --noEmit` only. No AST linter (`oxlint`/ESLint), formatter check (`prettier`), CodeQL workflow, secret scanner, vulnerability gate, or `.github/dependabot.yml` existed. | Add `oxlint` + `prettier` CI checks, custom repository/secret/architecture validator, CodeQL workflow, `npm audit` policy gate, and Dependabot configuration. |
| **High** | **No Isolated MongoDB Replica Set Service in CI** | `mongoIntegration.test.ts` fails cleanly when `MONGODB_TEST_URI` is unset unless loopback port `3000` is active. Live Atlas must NEVER receive PR CI traffic. | Provision an ephemeral `mongo:8` single-node replica-set (`rs0`) container in GitHub Actions CI so ACID transactions, GridFS, migrations, and isolated tests execute cleanly without live Atlas. |
| **Medium** | **Unpinned GitHub Actions & Missing Concurrency/Permissions** | `ci-cd.yml` used mutable `@v4` tags, lacked per-job minimal `permissions:`, lacked `concurrency:` cancellation, and lacked a single aggregate `CI Gate` for branch protection. | Pin every third-party action to full 40-char commit SHA, grant minimal per-job permissions, configure concurrency groups, and expose a single mandatory `CI Gate` status check. |

---

## 2. Detailed Inventory by Subsystem

### 2.1 Existing Workflows & GitHub Integration (`.github/`)
- **Found**: Only `.github/workflows/ci-cd.yml` (143 lines), combining `verify`, `deploy-staging`, and `deploy-production` in one file.
- **Gaps**:
  - No `.github/dependabot.yml`
  - No `.github/PULL_REQUEST_TEMPLATE.md`
  - No separate security/CodeQL workflow, preview deploy + smoke workflow, controlled migration pipeline, or scheduled drift/security maintenance workflow.
  - Existing `workflow_dispatch` on `ci-cd.yml` allowed triggering `deploy-production` without release tag / `main` provenance checks.

### 2.2 Package Manager, Dependencies & Build System (`package.json`, `tsconfig.json`, `vite.config.ts`)
- **Node/npm baseline**: Node `v22.24.0`, npm `10.9.9` (`Dockerfile` uses `node:22-alpine`, CI uses Node `22`).
- **Build pipeline**:
  - `npm run build:frontend` -> `vite build` -> outputs `dist/` (PWA assets + manifest + hashed JS/CSS bundles).
  - `npm run build:server` -> `esbuild server=server.ts worker=src/worker.ts cron=src/cron.ts migrate=src/migrate.ts --bundle --platform=node --format=esm --target=node20 --packages=external --outdir=dist-server --out-extension:.js=.mjs`.
  - TypeScript: `"typescript": "^7.0.2"`, `npm run lint` -> `tsc --noEmit` (`tsconfig.json` has `allowJs: true`, `moduleResolution: bundler`, `noEmit: true`, `exclude: ["dist"]`).
  - Note on linter choice: `typescript-eslint` currently specifies peer dependency `typescript >=4.8.4 <6.1.0`, which conflicts with `typescript@^7.0.2`. Installing `oxlint` + `prettier` avoids `ERESOLVE` peer conflicts while enforcing real static AST rules and formatting hygiene.
- **Dead dependency note**: `pg` and `@types/pg` remain in `package.json` dependencies despite zero runtime imports (`grep` across `src/` and `server.ts` returns zero `pg` imports). Documented for safe cleanup without breaking existing scripts.

### 2.3 Automated Test Suite Inventory (`src/domain/*.test.ts`)
Inspection verified **7 test suites** totaling **57 top-level `test(...)` definitions** (plus nested subtests via `node:test` / `tsx --test`):
1. `src/domain/engine.test.ts` (21 tests): Core 20/15/5 allocation, waiting rooms, rolling refill, CAD/SVG floor plan revisions & sanitization, 5-graph hierarchy cycles, escalation protection, CSRF/session auth, revocation.
2. `src/domain/platformControlPlane.test.ts` (8 tests): Institution draft/submit/lifecycle/SoD approval, 10-step idempotent provisioning + retry, hierarchy builder, 10-role studio, platform operators, last-owner protection, support grant scoping/revocation.
3. `src/domain/navigationConsistency.test.ts` (9 tests): Route manifests, sidebar groups, active route checks, permission gating, zero billing leakage.
4. `src/domain/sitTumkurFoundation.test.ts` (6 tests, 11 subtests in spec run): Schema-driven custom fields, identifier validation (`4SI...`, `1SI...`), academic years/departments, year-wise hostel allocation, simulation vs execution, caching, audit redaction.
5. `src/domain/adversarialSecurity.test.ts` (5 tests): Cross-tenant isolation, role privilege escalation, brute-force lockouts, NoSQL injection / prototype key guards, fail-closed trust boundaries.
6. `src/domain/databaseAdminAndAuthority.test.ts` (3 tests): Three-tier identity (`PLATFORM_STAFF`, `OFFICE_PERSONNEL`, `ORDINARY_USER`), 3-namespace role studio, Database Admin redaction/protected-ledger immutability/occupied deletion protection/safeguard snapshot restore.
7. `src/domain/mongoIntegration.test.ts` (5 tests): Isolated `dormex_test_*` schema creation, 8 migrations idempotency, transactional atomicity, GridFS persistence, IXSCAN index plans, and `POST /api/dev/test/run-isolated-mongo-suite`.

**Isolation Guarantee**: `src/server/loadEnv.ts` automatically skips loading `.env` whenever `NODE_ENV=test` or `--test` / `*.test.ts` is active, ensuring unit/security tests never inherit live Atlas credentials from local developer `.env`.

### 2.4 Database Architecture & Migration Pipeline (`src/migrate.ts`, `src/domain/mongoAdapter.ts`)
- Authoritative DB: MongoDB Atlas via `mongodb@^7.10.0`.
- Migration registry: `MONGO_MIGRATIONS` array in `src/domain/mongoAdapter.ts`, versions `20261207_001` through `20261207_008` (8 migrations covering 39 cataloged collections, `$jsonSchema` validators, partial unique indexes, TTL indexes, GridFS buckets, roles, and Three-Tier/DB Admin collections).
- Safeguards built into `src/migrate.ts`:
  - `up`, `status`, `rollback` subcommands.
  - `rollback` blocks destructive rollbacks unless `--confirm-destructive-rollback` is passed.
  - Gap before CI/CD overhaul: no automated static validator checking `MONGO_MIGRATIONS` for out-of-order versions, duplicate versions, missing descriptions/handlers, or destructive flag compliance prior to build/deploy.

### 2.5 Browser E2E Infrastructure
- **Found**: `playwright-core` + headless Chromium (`/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell`) is available in the container runtime, and temporary scratch scripts existed in `scripts/visual-qa/`, but **no CI-integrated Playwright E2E test suite** existed in `package.json` or `.github/workflows/`.
- **Action**: Replace scratch QA artifacts with a deterministic, isolated, self-contained `tests/e2e/dormex.e2e.ts` CI E2E suite (launching an isolated ephemeral `createDormexServer` instance on port `0` with temporary data directories and real browser interactions, console/pageerror/5xx assertions, and failure screenshots/traces).

### 2.6 Hosting & Deployment Configs
- **`Dockerfile`**: Clean multi-stage `node:22-alpine`, non-root `USER node`, exposes `3000`, `HEALTHCHECK` on `/healthz`, supports `server.mjs`, `worker.mjs`, `cron.mjs`, `migrate.mjs`. Note `.dockerignore` excludes `.env*`, `.data`, `.git`, `node_modules`, `dist`, `dist-server` (should also exclude `test-results` and `artifacts`).
- **`render.yaml` & `fly.toml`**: Outdated — referenced PostgreSQL (`dormex-postgres` & `DATABASE_URL`) instead of `MONGODB_URI`.
- **`railway.json` & `vercel.json`**: Structurally compatible once `package-lock.json` is present for `npm ci`.
- **Health probes**: `GET /healthz` (liveness, `503` on shutdown drain) and `GET /readyz` (readiness, verifies MongoDB/persistence reachability and drain state without leaking secrets).
