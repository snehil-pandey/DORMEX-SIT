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

> **Scope Note**: Workspace verification does not include GitHub Repository Admin API access. Repository owners must configure the following settings directly in GitHub **Settings -> Branches / Rulesets / Environments / Code security**. See **`/docs/BRANCH_PROTECTION.md`** for the complete Repository Ruleset specification and `gh api` setup command.

### Branch Protection Rules (`main` and `staging`)
- [ ] **Require a pull request before merging** (`main`: min 1 approval; dismiss stale reviews on new commits).
- [ ] **Require conversation resolution before merging**.
- [ ] **Require linear history** (squash/rebase merge preferred; prevent force pushes and branch deletions).
- [ ] **Require status checks to pass before merging** + **Require branches to be up to date before merging**:
  - Required check 1: **`CI Gate`** (from `.github/workflows/ci.yml`)
  - Required check 2: **`CodeQL SAST (javascript-typescript)`** (from `.github/workflows/security.yml`)
- [ ] **Do not allow bypassing the above settings** (enforce on admins).

### GitHub Environments (`staging` and `production`)
- **`staging` Environment**:
  - Deployment branches: `staging`
  - Secrets: `STAGING_MONGODB_URI`, `STAGING_DEPLOY_WEBHOOK_URL`
  - Variables: `STAGING_APP_URL`
- **`production` Environment**:
  - Required reviewers: Platform Owner / designated release approvers
  - Deployment branches: `main` only
  - Wait timer: optional 5 minutes for production soak confirmation
  - Secrets: `PROD_MONGODB_URI`, `PROD_DEPLOY_WEBHOOK_URL`
  - Variables: `PROD_APP_URL`

### GitHub Security Settings
- [ ] Enable **Dependabot alerts** and **Dependabot security updates** (`.github/dependabot.yml` already configured).
- [ ] Enable **Secret scanning** + **Push protection** in repository security settings.

---

## 4. Debugging Failures & Artifacts
1. **Playwright E2E Failure**: Download `playwright-failure-artifacts-<run_id>` (retained 7 days) and inspect `e2e-failure.png` + `npx playwright show-trace e2e-failure-trace.zip`.
2. **Test Failures**: Download `core-test-reports-<run_id>` (`core-junit.xml`) or `mongo-test-reports-<run_id>`.
3. **Lockfile Sync & Cross-Platform Optional Dependency Failure**: Never regenerate `package-lock.json` on top of a single-OS `node_modules/` directory. Generate cleanly from `package.json` alone (e.g., inside a temp dir with `cp package.json /tmp/lockgen && cd /tmp/lockgen && npm install --package-lock-only --no-audit --no-fund`), copy the regenerated `package-lock.json` back, and verify with `npm run check:ci-config && npm ci`.
