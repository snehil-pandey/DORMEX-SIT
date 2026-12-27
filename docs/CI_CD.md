# CI/CD Workflows & Governance

All GitHub Actions workflows live in `.github/workflows/` and strictly comply with `scripts/ci/validate-repo-config.ts`:
- Top-level `permissions: {}` with explicit job-level least privilege.
- All third-party actions pinned to immutable 40-character commit SHAs.
- Zero `pull_request_target` triggers and zero `continue-on-error: true`.
- Zero retired `DATABASE_URL` / `MONGODB_URI` references.

## 1. Active Workflows

| Workflow File | Purpose | Triggers |
| --- | --- | --- |
| `ci.yml` | 9-job Firebase-independent gate: repo validation, static quality, config/API integrity, core tests (including `sitSeedAndRules.test.ts` & static rules checks), migration checks, secret scan/audit, production build + bundle smoke, Playwright E2E, `ci-gate` (zero Firebase secrets or Emulator Suite required) | PRs & pushes to `main` / `staging` |
| `deploy-firebase-hosting.yml` | Builds `dist/`, runs SIT seed dry-run + QA + static rules tests + bundle secret check; deploys PR preview channel (`pr-<num>`, 7-day expiry) or production (`dormex-sit.web.app`) when `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` is configured | PRs to `main`, pushes to `main`, `workflow_dispatch` |
| `deploy-docs.yml` | Validates and builds MkDocs Material docs site and deploys ONLY to GitHub Pages (`/docs/`) | Docs changes on `main`/PRs, `workflow_dispatch` |
| `security.yml` | CodeQL SAST (`javascript-typescript`) with `security-extended,security-and-quality` | PRs, pushes, weekly cron |
| `scheduled-turns.yml` | Manual-only turn expiration sweep (automatic schedule disabled until a production backend URL — not Vercel staging — and `CRON_SECRET` are configured) | `workflow_dispatch` only |
| `scheduled-maintenance.yml` | Scheduled repository maintenance | Scheduled / manual |

## 2. Required Repository Secrets

| Secret Name | Used By | Scope / Purpose |
| --- | --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` | `deploy-firebase-hosting.yml` | Service-account JSON granted least-privilege Firebase Hosting deployment IAM role (deployment only — not used by CI tests). Never committed to Git; written to a temporary `chmod 600` file and deleted via `trap`. |
| `CRON_SECRET` *(deferred / optional)* | `scheduled-turns.yml` | Only required if you re-enable the scheduled sweep against a confirmed production backend URL. |

> **Verification Trade-off:** Firebase Emulator Suite has been removed from this repository. CI statically validates `firestore.rules` and `database.rules.json` structure and invariants (`npm run test:firebase-rules`), which cannot prove live runtime authorization enforcement. Manually verify role-based rule assertions against an isolated non-production Firebase test project (such as the AI Studio project `spheric-freehold-9drm3`) with deployed rules whenever changing security rules.

## 3. Firebase Hosting Preview vs. Production Safety

- Preview deployments run **only** for same-repo pull requests (`github.event.pull_request.head.repo.full_name == github.repository`) into unique channels `pr-<number>` with `--expires 7d`. They **never** overwrite the live production channel.
- Production deployments run **only** on push to `main` or explicit `workflow_dispatch` with `channel: live`, followed by an automated HTTP status smoke check against `https://dormex-sit.web.app`.
- When `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` is absent, build and QA checks still execute strictly and report a clear notice in `$GITHUB_STEP_SUMMARY`.
