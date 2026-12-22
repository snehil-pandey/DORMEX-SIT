# DORMEX — Production Failure Diagnosis & Troubleshooting

All findings below distinguish **verified defects** (proven via live HTTP probe, deployed JS bundle inspection, or source-code inspection) from **potential causes / dashboard items requiring manual verification**.

---

## 1. Failure Matrix

| # | Problem | Classification | Evidence | Root Cause | Required Fix | Platform |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **All `/api/*` requests fail with `404 NOT_FOUND` in production** | **VERIFIED DEFECT** | `GET https://dormex-sit-five.vercel.app/api/health` returned `HTTP/2 404` (`x-vercel-error: NOT_FOUND`, `server: Vercel`). Live bundle `/assets/index-CM9tzmd3.js` compiled `getApiBaseUrl()` as `function S(){return"".replace(/\/+$/,"")}`. | `VITE_API_BASE_URL` was unset during the Vercel Production build, so the SPA calls relative `/api/*` against Vercel static hosting, which has no backend. | Deploy persistent backend (`dormex-api`) on Render, set `VITE_API_BASE_URL=[RENDER_PRODUCTION_URL]` in Vercel Production, and **redeploy** Vercel. | **Render + Vercel** |
| 2 | **Vercel Production builds silently succeed without `VITE_API_BASE_URL`** | **VERIFIED DEFECT** | `vite.config.ts:9-25` enforces `VITE_API_BASE_URL` only when `VERCEL_ENV === 'preview'`, not `VERCEL_ENV === 'production'`. | Missing production guard allowed an unconfigured split-origin build to ship live. | After configuring `VITE_API_BASE_URL`, consider extending the guard in `vite.config.ts` to also fail `VERCEL_ENV === 'production'` (code change — requires approval). | **Repo / Vercel** |
| 3 | **WebSocket `/ws` fails in production** | **VERIFIED DEFECT** | `src/lib/apiClient.ts:57-67` derives `wsUrl` from `VITE_API_BASE_URL`, falling back to `window.location.host` (`wss://dormex-sit-five.vercel.app/ws`). Vercel static hosting does not run WebSockets. | Same root cause as #1: empty `VITE_API_BASE_URL`. | Setting `VITE_API_BASE_URL=[RENDER_PRODUCTION_URL]` switches `resolveWebSocketUrl('/ws')` to `wss://[RENDER_PRODUCTION_HOST]/ws`. | **Vercel + Render** |
| 4 | **79 `fetch()` calls override `credentials: 'include'` with `'same-origin'`** | **VERIFIED DEFECT** *(latent — breaks immediately once split-origin is enabled!)* | `src/lib/apiClient.ts:106-109` spreads `...init` *after* `credentials: init.credentials || 'include'`. Grep found **79** explicit `credentials: 'same-origin'` calls across 12 components (`DeveloperControlPlane.tsx`: 18, `GovernanceWorkspace.tsx`: 17, `DatabaseAdminPanel.tsx`: 7, `ReusableFilterBar.tsx`: 6, `ThreeTierAccountsPanel.tsx`: 6, `PlatformConfigStudioPanel.tsx`: 5, `OperatorsAndSupportPanel.tsx`: 5, `InstitutionLifecyclePanel.tsx`: 4, `InstitutionalSupportRequests.tsx`: 3, `OrganizationHierarchyPanel.tsx`: 3, `ApprovalCenterPanel.tsx`: 3, `OperationsCenterPanel.tsx`: 2). | In same-origin AI Studio dev, `'same-origin'` sends cookies. Across Vercel → Render split origins, `'same-origin'` **strips `dormex_session` cookies**, causing `401 Unauthorized` on Developer Control Plane, Governance, DB Admin, and Support panels even after env vars are fixed! | Replace those 79 `credentials: 'same-origin'` overrides with `'include'` (or omit them) — **code change, awaiting explicit approval**. | **Frontend codebase** |
| 5 | **`GET /healthz` returns HTML instead of JSON on Vercel** | **VERIFIED** | `GET https://dormex-sit-five.vercel.app/healthz` returned `200 text/html; charset=utf-8`. | `vercel.json` rewrites non-`/api/` paths to `/index.html`. Expected for static SPA hosting — health probes must target the **backend** URL, not Vercel. | Probe `[RENDER_PRODUCTION_URL]/healthz` and `/readyz` (and set GitHub variable `PROD_APP_URL`). | **Monitoring / GitHub** |
| 6 | **`render.yaml` worker/cron services crash on mismatched `SESSION_SECRET` / missing `APP_URL`** | **VERIFIED DEFECT** | `render.yaml:23-24` generates `SESSION_SECRET` only on `dormex-api`; lines 45-46 & 61-62 mark it `sync: false` on worker/cron, and `src/worker.ts:17` & `src/cron.ts:17` call `assertValidStartupConfiguration()`, which requires `SESSION_SECRET`, `APP_URL`, and `MONGODB_URI`. | Blueprint does not use `fromService` or clear grouping for shared secrets, and sets `APP_URL` as `sync: false` independently on all 3 services. | Either copy exact `SESSION_SECRET` + `APP_URL` + `MONGODB_URI` to all services in the same env, or simplify initial deployment to `dormex-api` + optional `dormex-scheduler` / HTTP cron (`CRON_SECRET`). | **Render** |
| 7 | **Cross-site cookies (`Partitioned` / CHIPS) & browser compatibility** | **VERIFIED DESIGN RISK** | `src/domain/sessionAuth.ts:1590` sets `SameSite=None; Secure; Partitioned` on HTTPS. | Vercel (`dormex-sit-five.vercel.app`) and Render (`*.onrender.com`) are different eTLD+1 sites. Chrome supports CHIPS, but some Safari/privacy browsers may restrict cross-site `fetch`/WebSocket cookies. | Verify login + `/ws` in both Chrome and Safari after deploying. Long-term best practice: attach custom subdomains under the **same domain** (e.g. `app.example.edu` + `api.example.edu`). | **DNS / Vercel / Render** |
| 8 | **WebSocket upgrade handler lacks `Origin` validation** | **VERIFIED SECURITY HARDENING GAP** | `server.ts:175-190` upgrades `/ws` without checking `req.headers.origin` against `trustedOrigins`. | Potential Cross-Site WebSocket Hijacking (CSWSH) surface if cookies are sent from an untrusted site (mitigated partially by `Partitioned` CHIPS cookies, read-only WS channel). | Add Origin allowlist validation in `httpServer.on('upgrade')` in a follow-up PR (awaiting approval). | **Backend codebase** |
| 9 | **CORS / `FRONTEND_URL` blocks ephemeral Vercel Preview URLs** | **VERIFIED CONSTRAINT** | `server.ts:342-375` checks exact origins in `FRONTEND_URL` and `APP_URL` (no wildcard matching). | Every new PR Preview URL on Vercel differs from a single static `FRONTEND_URL`, causing CORS failures and `403 UNTRUSTED_ORIGIN` on cookie-bearing mutations. | Pin a stable staging alias/domain in Vercel for `staging` branch and match it exactly in Render Staging's `FRONTEND_URL`. | **Vercel + Render** |
| 10 | **GitHub Pages documentation returns `404`** | **VERIFIED** | `GET https://snehil-pandey.github.io/DORMEX-SIT/docs/` returned `HTTP 404`. | Prior PR hit MkDocs strict-mode `README.md` vs `index.md` collision (fixed locally in `docs/DOCS_GUIDE.md` + `mkdocs.yml`, not yet pushed/merged) and GitHub Pages (`Source: GitHub Actions`) may not be enabled yet. | Push & merge docs fix to `main`, enable GitHub Pages (`Source: GitHub Actions`). | **GitHub** |
| 11 | **Backend existence / Atlas IP allowlist / Atlas DB isolation** | **UNKNOWN (requires dashboard check)** | Cannot inspect private Render, Vercel, or MongoDB Atlas dashboards from this workspace. | Unverified external dashboard state. | Manually check each item in Section 2 below. | **Dashboards** |

---

## 2. What to Inspect in Each Dashboard (Before Changing Anything)

1. **Vercel (`DORMEX-SIT → Settings → Environment Variables` & `Deployments`)**:
   - Confirm whether `VITE_API_BASE_URL` exists under **Production** and **Preview**.
   - Check the latest **Production** build log to verify `npm run build:frontend` ran against the `main` branch.
2. **Render Dashboard**:
   - Confirm whether `dormex-api` (or any staging service) actually exists and is running (or suspended/never created).
   - If it exists, inspect **Logs** for `DORMEX startup configuration validation failed` or `MONGODB_URI` errors, and record the exact `https://*.onrender.com` URL.
3. **MongoDB Atlas (`Database Access`, `Network Access`, `Collections`)**:
   - Confirm which database name(s) exist (`dormex_prod`, `dormex_staging`, or `test`).
   - Confirm whether Render's outbound IPs (or temporary `0.0.0.0/0`) are allowed under **Network Access**.
4. **Google AI Studio**:
   - Confirm whether the AI Studio `MONGODB_URI` currently points to a dev database or the same database you intend for production (do **not** let dev share production!).

---

## 3. Fast Diagnostic Command Sequence (Run After Backend Is Deployed)

Replace `[RENDER_PRODUCTION_URL]` with your actual Render backend origin:

```bash
# 1. Backend liveness (expect 200 {"status":"ALIVE"})
curl -i [RENDER_PRODUCTION_URL]/healthz

# 2. Backend readiness & MongoDB migration count (expect 200 {"readiness":"READY"})
curl -i [RENDER_PRODUCTION_URL]/readyz

# 3. Safe MongoDB diagnostic (expect 200 {"connected":true})
curl -i [RENDER_PRODUCTION_URL]/api/diagnostics/mongodb

# 4. CORS preflight check from Vercel Production (expect Access-Control-Allow-Origin: https://dormex-sit-five.vercel.app)
curl -i -X OPTIONS [RENDER_PRODUCTION_URL]/api/auth/login \
  -H "Origin: https://dormex-sit-five.vercel.app" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type"

# 5. Auth boundary probe (expect 401, NOT 404 or 500)
curl -i [RENDER_PRODUCTION_URL]/api/v1/developer/control-plane/operations
```
