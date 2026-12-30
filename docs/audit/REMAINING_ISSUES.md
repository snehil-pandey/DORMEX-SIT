# DORMEX — Remaining Issues

**Date:** 2026-12-30  
**Policy:** Every known unresolved issue, unverified live step, and deferred polish item is listed honestly below.

---

## P1 — Release-Blocking Before Full Production Sign-Off

| ID | Issue | Why It Matters | Next Action |
| :--- | :--- | :--- | :--- |
| **REM-1** | **Audit fixes are not yet pushed / redeployed to live `https://dormex-sit-five.vercel.app`** | Live production still serves the older bundle (2.07 MB `/`) and pre-fix `vercel.json` cache headers (4 warnings from `check:assets:live`). | Push commits, trigger Vercel production deploy, and re-run `npm run check:assets:live`. |
| **REM-2** | **Production `SESSION_SECRET` & persistent session verification not demonstrated live** | Local tests cannot verify Vercel Production environment variables or cross-instance cookie continuity. | Confirm `SESSION_SECRET` (>= 32 random bytes) in Vercel Production and test real login/refresh across routes. |
| **REM-3** | **Real production login matrix & role tests pending** | Active/inactive/suspended/unknown slug responses, cross-tenant denial, and session expiry need live verification on `dormex-sit`. | Execute the non-destructive login test matrix on production after redeploying. |

---

## P2 — Important Verification & Hardening Follow-Ups

| ID | Issue | Evidence | Next Action |
| :--- | :--- | :--- | :--- |
| **REM-4** | **Live Firebase Emulator Suite rules test not run** | `npm run test:firebase-rules` passed against the local rule evaluator, not the official Firebase Emulator runtime. | Run rules assertions in CI or locally with `firebase emulators:exec`. |
| **REM-5** | **12 moderate transitive npm advisories** | `npm audit --omit=dev` (0 critical, 0 high, 12 moderate in `firebase-admin@13.10.0` & `vite-plugin-pwa@2.0.0` sub-deps). | Monitor upstream minor/major releases; avoid destructive forced overrides. |
| **REM-6** | **Firestore `isValidStringList` checks only element `0`** | `firestore.rules:97-100` (CEL lacks arbitrary loops). | Keep trusted server/Admin SDK validation authoritative for multi-element string lists. |
| **REM-7** | **Full browser UI click-throughs for Hostel Office, Warden, Deputy Warden, and non-owner Developer pending** | API account creation worked (`office: 201`, `warden: 201`, `deputy` guard `400`); owner invite call in audit script returned `400`. | Fix invite test payload fields and add Playwright journeys for each remaining role. |
| **REM-8** | **Bundle size > 500 kB Vite warning (`index` 1.27 MB, `DeveloperControlPlane` 1.01 MB)** | Reported by `vite build`. | Track lazy sub-panel splitting per `SCALABILITY_ROADMAP.md`. |

---

## P3 — Minor Quality & Accessibility Polish

| ID | Issue | Evidence | Next Action |
| :--- | :--- | :--- | :--- |
| **REM-9** | **One React `unique "key"` warning logged during public sweep** | Observed once in Chromium production bundle (`Check the render method of sH`); non-fatal. | Reproduce in `npm run dev` (unminified React component stack) to pinpoint and add missing `key`. |
| **REM-10** | **One `h1->h3` heading jump on `/app/chief-warden`** | Automated a11y probe on empty-cycle state. | Inspect rendered `h3` nodes under `/app/chief-warden` and normalize to `h2`. |
| **REM-11** | **Inline link & checkbox target sizes `< 24×24 px`** | 5–17 small targets per audited route (footer links at `16px` height, native `13×13` checkboxes on `/request-access`). | Increase vertical padding on inline nav/footer links and enlarge checkbox hit boxes. |
| **REM-12** | **`tests/e2e/dormex.e2e.ts:13` references older Chromium shell path** | Container has `chromium_headless_shell-1247`; fallback worked so E2E passes. | Prefer auto-discovery or env var without hardcoded build revision. |
| **REM-13** | **Manual screen-reader & Safari/Firefox cross-browser testing pending** | Audit ran on Headless Chromium `155.0.8059.12` only. | Run smoke checks on real iOS Safari, Android Chrome, and Firefox before broad launch. |
