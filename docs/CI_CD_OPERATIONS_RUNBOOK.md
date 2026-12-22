# DORMEX — CI/CD Operations Runbook & Branch Protection Guide

## 1. Local Pre-Push Verification Commands

Run the full local CI verification chain before opening or merging any pull request:

```bash
# Run complete local CI suite (config, types, oxlint, prettier, migrations, security, 6 domain suites, build, prod smoke, Playwright E2E)
npm run ci:verify

# Individual gates
npm run check:ci-config      # Lockfile sync, .env.example completeness, metadata alignment, workflow SHA pinning
npm run lint                 # TypeScript strict typecheck (tsc --noEmit)
npm run lint:static          # Oxlint AST correctness & security check
npm run format:check         # Prettier style verification on CI/CD & E2E files
npm run check:migrations     # Migration naming/ordering/uniqueness & NODE_ENV=production fail-fast check
npm run check:security       # Static secret scan + npm audit severity policy (--audit-level=high)
npm run test:core            # All 6 non-external domain, auth, RBAC, SIT, control-plane & DB-admin suites (51 tests)
npm run test:mongo           # Isolated MongoDB integration suite (requires MONGODB_TEST_URI or CI mongo:8 rs0)
npm run build                # Vite SPA (dist/) + esbuild server/worker/cron/migrate bundles (dist-server/*.mjs)
npm run smoke:prod           # Compiled bundle fail-fast, /healthz, /readyz, manifest & SIGTERM drain check
npm run test:e2e             # Isolated Playwright Chromium E2E suite across public & /dev Control Plane flows
```

---

## 2. Vulnerability Severity & Dependency Policy

Enforced automatically by `scripts/ci/scan-secrets-and-audit.ts`:

| Severity | Policy Action | SLA & Handling |
|---|---|---|
| **Critical** | **Fails CI (`exit 1`)** — Merge blocked | Remediate immediately before merge (`npm audit fix` / override / package upgrade + regenerate `package-lock.json`). |
| **High** | **Fails CI (`exit 1`)** — Merge blocked | Remediate before merge; document temporary waiver only via formal Security ADR if zero upstream patch exists. |
| **Moderate** | **Logged in CI Summary** (non-blocking unless strict threshold exceeded) | Baseline: `4` build-time-only transitive advisories in `vite-plugin-pwa` -> `workbox-build` (`glob`, `minimatch`). Triage weekly via Dependabot PRs. |
| **Low / Info** | **Reported in Audit Artifact** | Batch during scheduled weekly maintenance updates. |

---

## 3. GitHub Branch Protection & Environment Checklist (Manual Owner Setup)

> **Scope Note**: Workspace verification does not include GitHub Repository Admin API access or live Vercel/backend dashboard credentials. Repository owners must apply the settings below directly in GitHub **Settings -> Rules -> Rulesets / Actions / Code security**. See **`/docs/BRANCH_PROTECTION.md`** for full ruleset configurations and `gh api` commands for both `staging` and `main`, and **`/docs/RELEASE_PROCESS.md`** for the Manual Staging QA Checklist.

### Dual Branch Rulesets (`staging` and `main`)
- [ ] **`staging` Ruleset**: Require PR (`>= 0` approvals), conversation resolution, linear history, block force pushes & deletions, require **`CI Gate`** + **`CodeQL SAST (javascript-typescript)`** (up-to-date branch required).
- [ ] **`main` Ruleset**: Require PR (`>= 1` approval, or solo PR policy in `docs/BRANCH_PROTECTION.md`), dismiss stale reviews on push, conversation resolution, linear history (or consistent merge strategy), block force pushes & deletions, require **`CI Gate`** + **`CodeQL SAST (javascript-typescript)`**.
- [ ] Disable **Allow auto-merge** under Repository Settings so `staging -> main` promotions remain strictly manual.

### Environment Isolation & GitHub Security Settings
- [ ] **Vercel**: Set `VITE_API_BASE_URL` cleanly per environment (`Preview` for `staging` backend; `Production` for `main` backend). Preview builds fail fast in `vite.config.ts` if `VITE_API_BASE_URL` is missing/invalid.
- [ ] **Backend Hosts**: Set `APP_ENV=staging` + staging `MONGODB_URI`/`SESSION_SECRET`/`APP_URL`/`FRONTEND_URL` on staging backend, separate from production backend. Run `validateEnvironmentIsolation(stagingEnv, prodEnv)` during release audits.
- [ ] Optional: set non-secret repository variable `PROD_APP_URL` if enabling weekly `/healthz` + `/readyz` checks in `.github/workflows/scheduled-maintenance.yml` (`container-smoke.yml` & `ci.yml` require zero Atlas secrets).
- [ ] Enable **Dependabot alerts**, **Dependabot security updates** (`.github/dependabot.yml`), **Secret scanning**, and **Push protection**.

---

## 4. Debugging Failures & Artifacts
1. **Playwright E2E Failure**: Download `playwright-failure-artifacts-<run_id>` (retained 7 days) and inspect `e2e-failure.png` + `npx playwright show-trace e2e-failure-trace.zip`.
2. **Test Failures**: Download `core-test-reports-<run_id>` (`core-junit.xml`) or `mongo-test-reports-<run_id>`.
3. **Lockfile Sync & Cross-Platform Optional Dependency Failure**: Never regenerate `package-lock.json` on top of a single-OS `node_modules/` directory. Generate cleanly from `package.json` alone (e.g., inside a temp dir with `cp package.json /tmp/lockgen && cd /tmp/lockgen && npm install --package-lock-only --no-audit --no-fund`), copy the regenerated `package-lock.json` back, and verify with `npm run check:ci-config && npm ci`.
