# DORMEX — GitHub Repository Protection & Ruleset Guide (`snehil-pandey/DORMEX-SIT`)

This document specifies the exact GitHub Repository Ruleset, Environment approval, and Code Security settings required to protect `main` (production) and `staging` on `snehil-pandey/DORMEX-SIT`.

> **Audit Transparency**: This workspace container does not have `.git` remote credentials, GitHub CLI (`gh`), or GitHub Repository Admin API access. Apply the ruleset below directly in GitHub **Settings -> Rules -> Rulesets** (or via `gh api` from an authenticated maintainer workstation).

---

## 1. Recommended Repository Ruleset for `main`

Create a GitHub **Branch Ruleset** (`Settings -> Rules -> Rulesets -> New ruleset -> New branch ruleset`):

| Setting | Recommended Value | Rationale |
|---|---|---|
| **Ruleset Name** | `Protect main (Production)` | Clear audit identifier |
| **Enforcement status** | **Active** | Enforces protection on every push and PR |
| **Target branches** | `Include default branch` (`refs/heads/main`) | Protects production branch |
| **Bypass list** | **Empty** (Do **not** grant bypass; optionally add Repository Admin only if solo emergency break-glass is required — prefer PR + CI even for admins) | Prevents accidental unverified pushes to production |
| **Restrict deletions** | **Enabled** | Prevents deleting `main` |
| **Block force pushes** | **Enabled** | Preserves immutable commit & release audit history |
| **Require a pull request before merging** | **Enabled** | Blocks direct `git push origin main` |
| — Required approving reviews | **`1`** (team workflow) or **`0`** (solo maintainer workflow using PR + mandatory CI/CodeQL gates) | Prevents unreviewed merges while matching repo team size |
| — Dismiss stale pull request approvals when new commits are pushed | **Enabled** | Ensures approvals match tested code |
| — Require conversation resolution before merging | **Enabled** | Blocks merging with unresolved review threads |
| — Allowed merge methods | **Squash** (or **Rebase**) | Clean revertable commits (`app-bundle-<sha>`) |
| **Require linear history** | **Enabled** | Avoids tangled merge commits on `main` |
| **Require status checks to pass** | **Enabled** | Enforces CI & SAST before merge |
| — Require branches to be up to date before merging | **Enabled** | Guarantees tests ran against latest `main` head |
| — Required Status Check 1 | **`CI Gate`** | Aggregate gate (`.github/workflows/ci.yml` -> `jobs.ci-gate.name`) covering all 9 upstream jobs |
| — Required Status Check 2 | **`CodeQL SAST (javascript-typescript)`** | Static security analysis (`.github/workflows/security.yml` -> `jobs.codeql.name`) |

> **Important Check-Name Note**: Do **not** mark individual sub-jobs (`repo-validation`, `static-quality`, etc.) as separate required checks if they can change; requiring **`CI Gate`** already blocks merge whenever any of the 9 upstream jobs (`repo-validation`, `static-quality`, `config-api-integrity`, `unit-and-security-tests`, `mongo-integration`, `db-compatibility`, `security-audit`, `production-build`, `playwright-e2e`) fails, errors, or is skipped. Note also that `Container Build & Ephemeral Preview Smoke Verification` in `deploy-preview.yml` skips forked PRs intentionally (`if: github.event.pull_request.head.repo.full_name == github.repository`), so keep it informational rather than required if external forks open PRs.

---

## 2. Optional GitHub CLI (`gh api`) Ruleset Provisioning Command

Run from an authenticated repo-admin shell after `gh auth login`:

```bash
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  /repos/snehil-pandey/DORMEX-SIT/rulesets \
  --input - <<'EOF'
{
  "name": "Protect main (Production)",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "CI Gate" },
          { "context": "CodeQL SAST (javascript-typescript)" }
        ]
      }
    }
  ]
}
EOF
```

*(For a single-maintainer repository without a second reviewer, set `"required_approving_review_count": 0` so PRs are still mandatory and blocked until `CI Gate` and `CodeQL SAST (javascript-typescript)` pass.)*

---

## 3. Protected GitHub Environments (`staging` & `production`)

Configure under **Settings -> Environments**:

1. **`staging` Environment**
   - **Deployment branches**: Selected branch `staging`
   - **Environment Secrets**: `STAGING_MONGODB_URI`, `STAGING_DEPLOY_WEBHOOK_URL`
   - **Environment Variables**: `STAGING_APP_URL`
2. **`production` Environment**
   - **Required reviewers**: Repository owner / release approver (mandatory gate before `deploy-production` runs migrations or deploys)
   - **Deployment branches**: Selected branch `main` only
   - **Environment Secrets**: `PROD_MONGODB_URI`, `PROD_DEPLOY_WEBHOOK_URL`
   - **Environment Variables**: `PROD_APP_URL`

---

## 4. Repository Code Security & Actions Hardening

Under **Settings -> Code security** & **Settings -> Actions -> General**:
- Enable **Dependabot alerts** and **Dependabot security updates** (`.github/dependabot.yml` already configures weekly npm, GitHub Actions, and Docker updates).
- Enable **Secret scanning** and **Push protection** (prevents accidental credential commits).
- Enable **Code scanning** (workflow `.github/workflows/security.yml` already runs CodeQL).
- Under **Actions -> General -> Workflow permissions**: select **Read repository contents and packages permissions** (all workflows declare explicit per-job minimal `permissions:` and `permissions: {}` at workflow top level).
- Under **Actions -> General -> Fork pull request workflows**: keep **Require approval for first-time contributors** enabled (`deploy-preview.yml` already skips fork PRs).
