# DORMEX — Release & Continuous Delivery Process

## 1. Branch & Promotion Flow

```
Feature Branch ──(PR + CI Gate + CodeQL)──> staging ──(CD: staging env)──> PR/Merge to main ──(CD: production approval + Atlas migrate + verify)──> Production
```

- **Pull Requests (`main`, `staging`)**:
  - Must pass `.github/workflows/ci.yml` (`CI Gate`), `.github/workflows/security.yml` (`CodeQL SAST`), and `.github/workflows/deploy-preview.yml` (Docker build + isolated preview smoke verification for same-repo PRs).
- **Staging Delivery (`staging`)**:
  - Triggered via `workflow_run` after `CI` succeeds cleanly on `staging`.
  - Downloads immutable `app-bundle-<sha>` compiled during CI, runs `node dist-server/migrate.mjs status && node dist-server/migrate.mjs up`, triggers staging deployment hook, and verifies `/healthz` + `/readyz`.
- **Production Delivery (`main`)**:
  - Triggered via `workflow_run` ONLY when `CI` succeeds cleanly on `main` (or `workflow_dispatch` restricted strictly to `refs/heads/main`).
  - Pauses on GitHub **`production` Environment** required reviewer approval.
  - Downloads exact CI artifact `app-bundle-<sha>` (verifies `dist-server/build-manifest.json`), executes forward-only production MongoDB Atlas migrations, deploys, and polls `/healthz` & `/readyz`.

---

## 2. Release Artifact Traceability

Every release bundle contains `dist-server/build-manifest.json`:
```json
{
  "commitSha": "<40-char git SHA>",
  "ref": "refs/heads/main",
  "runId": "<GitHub Actions Run ID>",
  "nodeVersion": "v22.x",
  "builtAt": "<ISO-8601 timestamp>"
}
```
CD jobs NEVER re-run Vite/esbuild compilation; they install runtime dependencies (`npm ci --omit=dev`) and promote the exact verified artifact emitted by CI.

---

## 3. Rollback & Incident Recovery

1. **Application Rollback**:
   - Re-deploy the previous known-good release commit via `Continuous Delivery` (`workflow_dispatch` with prior verified `source_run_id`) or provider rollback (Render/Fly/Railway previous image/release).
2. **Database Schema Rollback Policy**:
   - Production migrations are **strictly forward-only** (additive expand-and-contract).
   - Never run `migrate:rollback` in production unless recovering from an aborted initial rollout **after** verifying an Atlas Cloud Backup snapshot and explicitly passing `--confirm-destructive-rollback`.
   - For application state recovery on operational collections, use Atlas Point-In-Time Recovery (PITR) or `/dev/database` SHA-256 verified safeguard snapshots.
