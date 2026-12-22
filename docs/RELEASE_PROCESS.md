# DORMEX — Release & Continuous Delivery Process

## 1. Branch & Promotion Flow

```
PR + CI Gate + CodeQL ──> staging (Vercel Preview) ──> PR to main + CI Gate + CodeQL ──> main (Vercel Production)
```

- **Pull Requests (`main`, `staging`)**:
  - Must pass `.github/workflows/ci.yml` (`CI Gate`), `.github/workflows/security.yml` (`CodeQL SAST (javascript-typescript)`), and `.github/workflows/deploy-preview.yml` (isolated Docker + ephemeral `mongo:8` container smoke verification for same-repo PRs).
- **Staging Delivery (`staging`)**:
  - Pushing/merging into `staging` runs `CI` and triggers Vercel's native Git integration for Preview deployment.
- **Production Delivery (`main`)**:
  - Pushing/merging into `main` runs `CI` and triggers Vercel's native Git integration for Production deployment.
  - Controlled backend migrations (`npm run migrate:status` -> `npm run migrate:prod`) execute on the backend hosting release hook (`render.yaml` `preDeployCommand`, `fly.toml` `release_command`) or manually by an authorized maintainer against Atlas—never from ordinary PR CI.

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
