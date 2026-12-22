# DORMEX — GitHub Repository Protection & Ruleset Guide (`snehil-pandey/DORMEX-SIT`)

This document specifies the exact GitHub Repository Rulesets, branch model (`staging` + `main`), manual QA gating, and Code Security settings for `snehil-pandey/DORMEX-SIT`.

> **Audit Transparency**: This workspace container does not have `.git` remote credentials, GitHub CLI (`gh`), or GitHub Repository Admin API access. Apply both rulesets below directly in GitHub **Settings -> Rules -> Rulesets** (or via `gh api` from an authenticated maintainer workstation).

---

## 1. Two-Branch Model & No Auto-Promotion

- **`staging`** (Integration & Testing): Receives reviewed PRs from temporary feature branches. Merges trigger Vercel Preview deployment against the isolated staging backend and staging MongoDB database.
- **`main`** (Production): Receives manual promotion PRs **only from verified `staging`** state (`https://dormex-sit-five.vercel.app/`). Never auto-merged or auto-promoted from `staging`.

---

## 2. Repository Ruleset for `staging` (Integration & Testing)

Create a GitHub **Branch Ruleset** (`Settings -> Rules -> Rulesets -> New ruleset -> New branch ruleset`):

| Setting | Recommended Value | Rationale |
|---|---|---|
| **Ruleset Name** | `Protect staging (Integration & QA)` | Identifies staging protection rule |
| **Enforcement status** | **Active** | Enforces PR & CI gates on `staging` |
| **Target branches** | Include by pattern: `refs/heads/staging` | Protects staging branch |
| **Bypass list** | **Empty** | Blocks direct `git push origin staging` |
| **Restrict deletions** | **Enabled** | Prevents deleting permanent `staging` branch |
| **Block force pushes** | **Enabled** | Preserves staging verification history |
| **Require a pull request before merging** | **Enabled** | Forces feature branch -> PR -> `staging` workflow |
| — Required approving reviews | **`0`** (or **`1`** for multi-engineer teams) | Allows fast feature integration into `staging` after CI + CodeQL pass |
| — Dismiss stale pull request approvals when new commits are pushed | **Enabled** | Invalidates stale approvals on force/follow-up pushes |
| — Require conversation resolution before merging | **Enabled** | Blocks merging with unresolved comments |
| — Allowed merge methods | **Squash** | Keeps linear, revertable feature commits on `staging` |
| **Require linear history** | **Enabled** | Clean commit history |
| **Require status checks to pass** | **Enabled** | Blocks failing feature PRs from polluting `staging` |
| — Require branches to be up to date before merging | **Enabled** | Ensures feature PR was tested on latest `staging` |
| — Required Status Check 1 | **`CI Gate`** | `.github/workflows/ci.yml` (`jobs.ci-gate.name`) |
| — Required Status Check 2 | **`CodeQL SAST (javascript-typescript)`** | `.github/workflows/security.yml` (`jobs.codeql.name`) |

---

## 3. Repository Ruleset for `main` (Production)

Create a second GitHub **Branch Ruleset**:

| Setting | Recommended Value | Rationale |
|---|---|---|
| **Ruleset Name** | `Protect main (Production)` | Clear production audit identifier |
| **Enforcement status** | **Active** | Enforces protection on every push and PR |
| **Target branches** | `Include default branch` (`refs/heads/main`) | Protects production branch |
| **Bypass list** | **Empty** *(Solo-maintainer caveat below)* | Prevents accidental unverified pushes to production |
| **Restrict deletions** | **Enabled** | Prevents deleting `main` |
| **Block force pushes** | **Enabled** | Preserves immutable commit & release audit history |
| **Require a pull request before merging** | **Enabled** | Blocks direct `git push origin main` |
| — Required approving reviews | **`1`** (team / two-account review) | Enforces explicit human approval of `staging -> main` promotion |
| — Dismiss stale pull request approvals when new commits are pushed | **Enabled** | Ensures approvals match exact tested commit |
| — Require conversation resolution before merging | **Enabled** | Blocks merging with unresolved review threads |
| — Allowed merge methods | **Merge commit** or **Squash** *(if using Merge commit, disable `Require linear history` so `staging` history aligns with `main`; if `Require linear history` stays enabled, use **Squash** consistently across PRs)* | Prevents `main`/`staging` fast-forward divergence conflicts |
| **Require status checks to pass** | **Enabled** | Enforces CI & SAST before production release |
| — Require branches to be up to date before merging | **Enabled** | Guarantees tests ran against latest `main` head |
| — Required Status Check 1 | **`CI Gate`** | `.github/workflows/ci.yml` (`jobs.ci-gate.name`) |
| — Required Status Check 2 | **`CodeQL SAST (javascript-typescript)`** | `.github/workflows/security.yml` (`jobs.codeql.name`) |

> **Solo-Maintainer GitHub Limitation**: GitHub natively blocks the author of a PR from submitting an `Approve` review on their own PR. If `snehil-pandey` works solo without a second reviewer/approver account, requiring `required_approving_review_count: 1` without a separate reviewer or ruleset bypass will prevent merging a self-authored `staging -> main` PR. In that case, choose one of two options:
> 1. **Two-account sign-off (strictest)**: Have a second reviewer account approve the `staging -> main` PR after completing the **Manual Staging QA Sign-Off** checklist in `.github/PULL_REQUEST_TEMPLATE.md`.
> 2. **Solo PR Gate**: Set `required_approving_review_count: 0` on `main`, disable **Allow auto-merge** in repository settings, and require manual human merge only after ticking all items in `.github/PULL_REQUEST_TEMPLATE.md` and verifying `CI Gate` + `CodeQL SAST (javascript-typescript)` green.

> **Required Check Selection Note**: Require **`CI Gate`** and **`CodeQL SAST (javascript-typescript)`** — do **not** require individual upstream jobs (`repo-validation`, etc.). Keep **`Container Build & Ephemeral Smoke Verification`** (`.github/workflows/container-smoke.yml`) informational if external forks can open PRs because it intentionally skips forked PRs (`if: github.event.pull_request.head.repo.full_name == github.repository`).

---

## 4. `gh api` Provisioning Commands (`staging` & `main`)

Run from an authenticated maintainer workstation after `gh auth login`:

```bash
# 1. Ruleset for staging (Integration & Testing)
gh api --method POST -H "Accept: application/vnd.github+json" /repos/snehil-pandey/DORMEX-SIT/rulesets --input - <<'EOF'
{
  "name": "Protect staging (Integration & QA)",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/staging"],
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
        "required_approving_review_count": 0,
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

# 2. Ruleset for main (Production)
gh api --method POST -H "Accept: application/vnd.github+json" /repos/snehil-pandey/DORMEX-SIT/rulesets --input - <<'EOF'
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

---

## 5. Hosting, GitHub Variables & Repository Security Settings

- **Vercel Native Git Integration** (`vercel.json`):
  - `staging` -> Vercel Preview (`VERCEL_ENV=preview`, `VITE_API_BASE_URL` must point to staging backend; validated at build time in `vite.config.ts`).
  - `main` -> Vercel Production (`https://dormex-sit-five.vercel.app/`).
- **Disable Auto-Merge**: Under **Settings -> General -> Pull Requests**, leave **Allow auto-merge** **Disabled** so promotions to `main` are always deliberate manual clicks after Staging QA.
- **GitHub Environments / Secrets**: None required for CI (`ci.yml`, `security.yml`, `container-smoke.yml` run ephemeral `mongo:8` `rs0` containers with zero Atlas credentials).
- **Optional Repository Variable**: Set `PROD_APP_URL` under **Settings -> Secrets and variables -> Actions -> Variables** only if enabling weekly `/healthz` + `/readyz` checks in `.github/workflows/scheduled-maintenance.yml`.
- **Code Security & Actions General**:
  - Enable **Dependabot alerts** & **Dependabot security updates** (`.github/dependabot.yml` is preconfigured).
  - Enable **Secret scanning** & **Push protection**.
  - Set **Actions -> General -> Workflow permissions** to **Read repository contents and packages permissions**.
  - Keep **Fork pull request workflows** set to **Require approval for first-time contributors** (`container-smoke.yml` also skips fork PRs).
