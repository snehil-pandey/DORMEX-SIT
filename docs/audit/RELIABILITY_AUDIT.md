# DORMEX — Reliability Audit

**Date:** 2026-12-30  
**Scope:** Failure containment, stale-deployment chunk recovery, offline handling, malformed API resilience, static-asset caching, and server startup fail-fast behavior.

---

## 1. Browser Fault-Injection Results (Verified in Chromium)

| Fault Scenario | Expected Behavior | Actual Verified Result | Status |
| :--- | :--- | :--- | :--- |
| Aborted dynamic import (`/assets/HelpCenter-*.js`) | No blank screen; clear recovery UI | Caught by `ChunkErrorBoundary`, displays `"APP UPDATE DETECTED — A newer version of Help Center is available"` | PASS |
| `vite:preloadError` with `event.preventDefault()` | No confusing React `Cannot use 'in' operator... undefined` error | Fixed in `src/lib/chunkRecovery.ts` (`lazyWithRetry` throws clean chunk error caught by boundary) | PASS |
| HTTP `500` HTML returned from `/api/auth/session` | Graceful fallback, no blank crash | App remained interactive (`bodyLength: 813`, 0 uncaught page errors) | PASS |
| Browser `offline` event | Visible connectivity warning | Rendered `OfflineIndicator` immediately | PASS |
| Malformed JSON from `/api/v1/public/institutions` | Graceful empty state, no crash | App rendered cleanly (`bodyLength: 529`, 0 uncaught page errors) | PASS |
| Unknown route (`/nonexistent-page-404`, `/dev/nonexistent-section-xyz`) | Clear 404 recovery view with working navigation | Clean public 404 and embedded `/dev` 404 (`<Suspense>` + `ChunkErrorBoundary`) | PASS |

---

## 2. Deployment & Caching Reliability

| Layer | Configuration | Status |
| :--- | :--- | :--- |
| Vite Service Worker (`vite.config.ts`) | `globPatterns` excludes HTML/JS/CSS; `navigateFallback: null`; `NetworkOnly` for `/api/`; `NetworkFirst` for navigation; `CacheFirst` for `/assets/` | PASS (verified by `check:assets`) |
| Express Production Static (`server.ts`) | `/assets/*` immutable 1-year + `fallthrough: false` (`404 text/plain` when missing); `/`, `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest` set to `no-cache, no-store, must-revalidate` | PASS (implemented & built) |
| Firebase Hosting (`firebase.json`) | Added `no-cache, no-store, must-revalidate` for `/`, `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest` | PASS |
| Vercel (`vercel.json`) | SPA fallback excludes `api/`, `assets/`, `sw.js`, `registerSW.js`, `workbox-*`, `manifest.webmanifest` | PASS locally; live deep routes await redeploy (`check:assets:live`: 4 warnings) |

---

## 3. Server Startup & Shutdown Resilience

- **Production config fail-fast:** Tested booting `dist-server/server.mjs` with `NODE_ENV=production` and incomplete Firebase config; server exited cleanly with explicit variable-level diagnostics (`FIREBASE_APP_ID`, `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_PRIVATE_KEY` PEM check) instead of running half-configured.
- **Graceful shutdown:** `server.gracefulShutdown()` closed WebSocket clients, HTTP server, and repository cleanly in every isolated audit run and regression test.
- **Transactional integrity:** `npm run test:core` passed all 99 tests including concurrent allocation locking, turn expiration/reclamation, and optimistic version conflict protection (`409` verified on `PATCH /platform-identity`).

---

## 4. Remaining Reliability Risks

- **Vercel deep-route cache header drift:** Live `https://dormex-sit-five.vercel.app` currently serves `public, max-age=0, must-revalidate` on `/configuration`, `/dev/configuration`, `/dev/diagnostics`, and `/help` instead of `no-store`. Redeploying the latest commit with updated `vercel.json` clears those 4 warnings.
- **In-memory/single-instance assumptions:** Serverless deployments do not share in-memory WebSocket registries or caches; verify real-time updates rely solely on Firebase/polling when deployed to Vercel.
- **Zero-downtime chunk skew:** Keep `ChunkErrorBoundary` and `lazyWithRetry` active; during a rolling deploy, older tabs may hit a single automatic reload (rate-limited to once per 60s via `sessionStorage`).
