# DORMEX — CI/CD Engineering Architecture

## 1. Design Principles & Priority Hierarchy

1. **Zero Bypass Enforcement**: Protected branches (`main`, `staging`) require a single aggregate **`CI Gate`** status check covering all mandatory build, static, test, security, database compatibility, and Playwright E2E jobs. Any failure or unexpected cancellation blocks merge.
2. **Test Isolation Guarantees**: Automated tests, CI static checks, and PR previews **never** connect to the live production MongoDB Atlas cluster. Integration tests run either against an ephemeral single-node MongoDB 8 replica set (`rs0`) provisioned inside CI or strict ephemeral test files (`os.tmpdir()`).
3. **Immutable Build Promotion**: Frontend (`dist/`) and backend bundles (`dist-server/{server,worker,cron,migrate}.mjs`) are compiled once during CI, tagged with exact Git commit SHA metadata, uploaded as verified release artifacts, and reused in deployment rather than rebuilt downstream.
4. **Least-Privilege Supply Chain Security**: Every GitHub Actions workflow pins third-party Actions to full 40-character commit SHAs, restricts default `GITHUB_TOKEN` permissions to minimal per-job scopes, bans `pull_request_target` on untrusted PR code, and enforces dependency & secret hygiene.
5. **Expanded Production Verification**: Production readiness checks test compiled `dist-server/*.mjs` bundles strictly under `NODE_ENV=production` fail-fast contracts (`APP_URL`, `MONGODB_URI`, `SESSION_SECRET`) plus live HTTP probes (`/healthz`, `/readyz`), worker startup, and Playwright UI verification.

---

## 2. Pipeline Topology, Branch Model & Workflow Matrix

DORMEX uses **two permanent branches only**: `staging` (integration & manual QA) and `main` (production, `https://dormex-sit-five.vercel.app/`). Development occurs on temporary feature branches merged via PR into `staging`, manually QA-verified on Vercel Preview, and manually promoted via PR into `main` (zero automatic branch promotion or auto-merge). Vercel native Git integration deploys both `staging` (Preview) and `main` (Production); GitHub Actions performs pure CI/security/container validation.

| Workflow File | Trigger Events | Jobs & Responsibilities | Target Guard |
|---|---|---|---|
| **`.github/workflows/ci.yml`** | `pull_request` (`main`, `staging`), `push` (`main`, `staging`), `workflow_dispatch` | `repo-validation` -> parallel [`static-quality`, `config-api-integrity`, `unit-and-security-tests`, `mongo-integration` (`mongo:8` `rs0`), `playwright-e2e`, `security-audit`, `db-compatibility`, `production-build`] -> mandatory aggregate `ci-gate` | Pull requests & branch pushes (cancels superseded runs per ref) |
| **`.github/workflows/security.yml`** | `push` (`main`, `staging`), `pull_request` (`main`, `staging`), weekly `schedule`, `workflow_dispatch` | GitHub CodeQL SAST (`CodeQL SAST (javascript-typescript)` with `security-extended,security-and-quality`). Secret scanning & `npm audit` run inside `ci.yml` (`security-audit`) and `scheduled-maintenance.yml` to eliminate duplicate runs. | Static Application Security Testing |
| **`.github/workflows/container-smoke.yml`** | `pull_request` (`main`, `staging` — **same-repo PRs only**, skips fork PRs) | Builds production Docker image and runs ephemeral container health/migration smoke verification (`mongo:8` `rs0`, `migrate.mjs up`, `/healthz`, `/readyz`, `/api/health`, SPA `/`, `/manifest.webmanifest`, `401` guard) | Isolated container smoke verification (non-deploy validation) |
| **`.github/workflows/scheduled-maintenance.yml`** | `schedule` (weekly UTC), `workflow_dispatch` | Re-runs lockfile sync, security audit drift (`check:security`), migration integrity verification, and optional `PROD_APP_URL` `/healthz` + `/readyz` probe | Weekly drift & advisory detection |

---

## 3. Mandatory CI Stage Architecture (`.github/workflows/ci.yml`)

```
                    +-----------------------+
                    |   1. Repo Validation  |
                    | Lockfile, Env, Docs,  |
                    | Dependabot & Workflows|
                    +-----------+-----------+
                                |
       +------------+-----------+-----------+-------------+------------+------------+
       |            |           |           |             |            |            |
       v            v           v           v             v            v            v
+-------------+ +-------------+ +--------+ +--------------+ +--------+ +----------+ +------------+
| 2. Static   | | 3. Config & | | 4. Core| | 5. Isolated  | | 6. DB  | | 7. Sec   | | 8. Prod    |
| Quality     | | API         | | Domain,| | Mongo 8 rs0  | |Migratn | | Audit &  | | Build &    |
| tsc + oxlint| | Integrity   | | Auth,  | | Integration  | | Compat | | Secret   | | Bundle     |
| + Prettier  | | Gate (AST)  | | Sec/DB | | + GridFS     | | Up/Down| | Scan     | | Smoke      |
+------+------+ +------+------+ +---+----+ +------+-------+ +---+----+ +----+-----+ +-----+------+
       |               |            |             |             |           |             |
       +---------------+------------+-------------+-------------+-----------+-------------+
                                           |
                                           v
                    +---------------------------------------------+
                    |         9. Playwright Browser E2E           |
                    | Chromium Real UI, Console/5xx & Role Checks |
                    +----------------------+----------------------+
                                           |
                                           v
                    +---------------------------------------------+
                    |          10. Mandatory CI Gate              |
                    | Single Branch-Protection Required Check     |
                    +---------------------------------------------+
```

### Why This DAG Works
- **`Repo Validation` fails fast** (in ~15 seconds) if `package-lock.json` is out of sync with `package.json`, `.env.example` drifts from `AUTHORITATIVE_ENV_REGISTRY`, `.github/dependabot.yml` violates Dependabot v2 schema, retired `DATABASE_URL` sneaks back into workflows/hosting manifests, or workflow YAML has unpinned actions.
- **`Configuration & API Integrity Gate` (`config-api-integrity`)** runs AST-based scanners (`scripts/ci/run-config-api-integrity-gate.ts`) enforcing:
  - Zero hardcoded backend URLs, localhost/loopback hosts, private IPs, wildcard CORS, or unvalidated WebSocket endpoints.
  - Strict frontend API routing through `src/lib/apiClient.ts` (`VITE_API_BASE_URL`), zero competing HTTP libraries, and zero client-server boundary leaks (`NODE_BUILTIN_IN_BROWSER`, `PROCESS_ENV_IN_BROWSER`, server module imports).
  - Full alignment between `AUTHORITATIVE_ENV_REGISTRY`, `.env.example`, `/docs/ENVIRONMENT_CONFIGURATION.md`, and `/docs/architecture/ENVIRONMENT_CONFIGURATION.md`.
  - Exact per-file allowlist governance (`scripts/ci/allowlist.ts`, no directory wildcards) and compiled Vite `dist/` bundle inspection (`npm run check:integrity:bundle`).
  - Developer-assisted safe remediation via `npm run remediate:config [-- --apply]`, classifying unambiguous vs manual-review items without writing secrets or mutating cloud provider secret stores automatically.
- **Parallel Verification**: Static analysis, Configuration & API Integrity Gate, unit/auth/control-plane/database-admin/SIT tests, isolated MongoDB 8 replica-set integration tests, migration validation, security audit, and production build execute cleanly in parallel.
- **Compiled E2E Verification**: Playwright E2E boots against isolated runtime (`os.tmpdir()`) and asserts UI flows, HTTP codes, role boundaries, zero React runtime exceptions, zero 5xx network errors, and uploads screenshots/traces on failure.
- **Single Branch Protection Target (`CI Gate`)**: GitHub branch protection checks **only** require `CI Gate` + `CodeQL SAST (javascript-typescript)` while strictly enforcing all 9 upstream jobs. See `/docs/BRANCH_PROTECTION.md` for full Repository Ruleset setup.

---

## 4. Artifact & Release Traceability

- Every CI build emits an `app-bundle-<github.sha>` artifact containing:
  - `dist/` (static Vite SPA + PWA manifest + service worker)
  - `dist-server/{server,worker,cron,migrate}.mjs`
  - `build-manifest.json` (`commitSha`, `ref`, `nodeVersion`, `builtAt`, `migrationHead: "20261207_008_three_tier_identity_and_db_admin"`)
- Retention policy:
  - Build release artifacts: **14 days**
  - JUnit/test logs, integrity gate & audit reports: **14 days**
  - Playwright failure traces & screenshots: **7 days** (uploaded on failure)

---

## 5. Observability & Diagnostics

Each job writes structured Markdown diagnostics to `$GITHUB_STEP_SUMMARY` showing exact counts (TypeScript errors, linter findings, integrity gate scanner findings, passed/failed tests across all suites, migration heads validated, vulnerability counts by severity, bundle sizes, Playwright checks). Failure outputs remain unobstructed (`continue-on-error` is never used to hide broken checks).
