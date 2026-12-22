# DORMEX — Release & Manual Promotion Process

## 1. Two-Branch Release Workflow (`staging` & `main`)

```
feature/* ─(PR + CI Gate + CodeQL)─> staging ─(Vercel Preview + Manual QA)─> PR(staging -> main) + CI Gate + Explicit Approval ─> main (Vercel Production)
```

1. **Create Temporary Feature Branch**: Branch off up-to-date `staging` (delete feature branch after merge).
2. **Open PR -> `staging`**: Complete PR checks locally (`npm run ci:verify`), open PR targeting `staging`.
3. **CI & Security Enforcement**: `.github/workflows/ci.yml` (`CI Gate`), `.github/workflows/security.yml` (`CodeQL SAST (javascript-typescript)`), and `.github/workflows/container-smoke.yml` (`Container Build & Ephemeral Smoke Verification` on same-repo PRs) run against isolated ephemeral containers (`mongo:8` `rs0`).
4. **Merge to `staging`**: Once required checks are green, merge into `staging`.
5. **Vercel Preview + Staging Backend**: Vercel automatically deploys `staging` (`VERCEL_ENV=preview`), enforcing `VITE_API_BASE_URL` targets the staging backend (never production).
6. **Manual Staging QA**: Verify the live Vercel Preview + staging backend + isolated staging MongoDB database against every check in Section 2 below.
7. **Open Promotion PR (`staging -> main`)**: Open a PR from `staging` into `main` and complete the **Manual Staging QA Sign-Off** checklist in `.github/PULL_REQUEST_TEMPLATE.md`. **Never use auto-merge or automatic promotion.**
8. **Backend Migration & Promotion Approval**: Run pre-deploy migrations on the target backend only if schema changes exist (`npm run migrate:status` -> `npm run migrate:prod` against production Atlas after verifying Atlas backup/PITR). Once `CI Gate` + `CodeQL SAST (javascript-typescript)` pass and manual approval is granted, merge into `main`.
9. **Production Verification**: Vercel native Git integration deploys `main` to `https://dormex-sit-five.vercel.app/`. Confirm `/healthz`, `/readyz` (`appliedMigrationsCount`), login flow, and error logs on the production backend.

---

## 2. Manual Staging QA Release Checklist (Required Before `staging -> main` Approval)

Every promotion PR into `main` must confirm all 9 items via `.github/PULL_REQUEST_TEMPLATE.md`:

- [ ] **Staging Frontend (Vercel Preview)** renders cleanly from the `staging` Preview deployment URL.
- [ ] **API Origin Isolation**: Inspect network requests/build config to confirm `VITE_API_BASE_URL` targets the **staging backend** only (never production backend).
- [ ] **Authentication & CSRF Flow**: Sign in, mutate state (verifying `HttpOnly` cookie `dormex_session` + `X-CSRF-Token`), reload session, and sign out cleanly.
- [ ] **Core User & Admin Workflows**: Exercise public catalog/registration, institutional console flows, and `/dev` Control Plane endpoints affected by the release.
- [ ] **Database Isolation & Persistence**: Reads/writes succeed against the **staging MongoDB database only** (zero production data modification).
- [ ] **Browser Console Cleanliness**: DevTools console and network tabs report zero uncaught React errors, zero CORS failures, and zero unexpected `5xx` responses.
- [ ] **Staging Backend Health & Logs**: `/healthz` and `/readyz` return HTTP `200`, startup `assertValidStartupConfiguration()` (`APP_ENV=staging`) succeeded, and backend logs show no unhandled exceptions.
- [ ] **CI Gate & CodeQL Green**: `CI Gate` and `CodeQL SAST (javascript-typescript)` passed on the exact promotion PR head commit.
- [ ] **Explicit Human Approval**: PR checklist reviewed and approved manually (`main` merge clicked intentionally by maintainer/reviewer).

---

## 3. Release Artifact Traceability

Every CI `production-build` run emits `app-bundle-<github.sha>` containing `dist/`, `dist-server/{server,worker,cron,migrate}.mjs`, and `dist-server/build-manifest.json` (`commitSha`, `ref`, `runId`, `nodeVersion`, `builtAt`, `migrationHead`). Vercel builds only `dist/` (`vercel.json`: `npm ci` -> `npm run build:frontend`).

---

## 4. Rollback & Incident Recovery

1. **Frontend Rollback (Vercel)**: Promote the previous known-good Vercel Production deployment immediately via the Vercel dashboard (zero Git revert wait), then follow up with a revert PR (`revert -> staging -> QA -> main`).
2. **Backend Application Rollback**: Re-deploy the previous known-good backend release/image on your Node/container hosting platform and verify `/readyz`.
3. **Database Schema Rollback Policy**:
   - Production migrations are **strictly forward-only** (additive expand-and-contract).
   - Never run `migrate:rollback` in production unless recovering from an aborted initial rollout **after** verifying an Atlas Cloud Backup snapshot and explicitly passing `--confirm-destructive-rollback`.
   - For operational data recovery, use **MongoDB Atlas Point-In-Time Recovery (PITR)** or `/dev/database` SHA-256 verified safeguard snapshots.
