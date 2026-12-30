# DORMEX — End-to-End Test Report

**Audit Execution:** `2026-12-30T05:59:50.621Z`  
**Browser:** Headless Chromium `155.0.8059.12`  
**Local Runtime:** Isolated Express server serving the real compiled `dist/` bundle (`NODE_ENV=test`, ephemeral `SESSION_SECRET`, temporary JSON DB/auth/uploads/queue, Firebase env cleared).  
**Live Runtime:** Read-only verification against `https://dormex-sit-five.vercel.app`.

---

## 1. Automated End-to-End Suite (`npm run test:e2e`)

Executed against the rebuilt production frontend:

- **Status:** `ok: true`
- **Flows verified:** `7 / 7`
- **Console errors:** `0`
- **Page errors:** `0`
- **Unexpected HTTP errors:** `0`

### Regression Caught & Fixed During Audit
On the first post-fix E2E run, `tests/e2e/dormex.e2e.ts:380` failed with:
> `AssertionError: Mobile horizontal overflow detected on /i/e2e-uni: 165px`

Root cause: removing `truncate max-w-[190px]` from the brand wordmark in `PublicTopBar` caused long campus names on `/i/:slug` to exceed mobile width. Restoring `truncate min-w-0 max-w-[165px] sm:max-w-[300px] lg:max-w-none` kept short names like `DORMEX` untruncated while eliminating overflow for long institution names. Re-running `npm run build:frontend && npm run test:e2e` passed **7 / 7** with zero errors.

---

## 2. Extended Real-Chromium Audit Journeys

| Journey | Result | Details |
| :--- | :--- | :--- |
| Public route sweep (13 routes) | PASS | All returned HTTP 200, `maxOverflow: 0` at `1440×900` |
| Unknown slug (`/i/does-not-exist-uni`, `/login`) | PASS | Clean not-found UX on both public and login routes |
| Browser history (`/` → `/platform` → back → forward) | PASS | Returned `/` then `/platform` accurately |
| Empty `/request-access` submission | PASS | Stayed on `/request-access` with client validation |
| Platform Owner bootstrap + 18 `/dev/*` routes | PASS | Claimed owner (`201`), all 18 routes rendered with `0px` overflow |
| Unknown `/dev/nonexistent-section-xyz` | PASS | Rendered cleanly inside `<Suspense>` + `ChunkErrorBoundary` |
| Express `platform-identity` parity | PASS | `GET 200`, unknown key `400`, short reason `400`, valid `PATCH 200` |
| Full institution lifecycle provisioning (`audit-it`) | PASS | Draft → submit → approve → provision succeeded |
| Chief Warden login + 11 `/app/*` routes | PASS | Login `200`, 11/11 rendered, blocked `403` from all tested dev APIs |
| Student mobile login (390×844) + 7 `/app/*` routes | PASS | Login `200`, 7/7 rendered at `0px` overflow, blocked `403` from dev & cross-tenant APIs |
| Deputy Warden missing-supervisor invariant | PASS | Returned `400 DEPUTY_MISSING_SUPERVISOR` |

---

## 3. Read-Only Live Production Checks (`https://dormex-sit-five.vercel.app`)

| Route | HTTP Status | Overflow (1440×900) | Body Length | Errors |
| :--- | :--- | :--- | :--- | :--- |
| `/` | 200 | 0px | 4,390 | 0 console / 0 page / 0 HTTP |
| `/institutions` | 200 | 0px | 476 | 0 |
| `/login` | 200 | 0px | 813 | 0 |
| `/help` | 200 | 0px | 1,341 | 0 |
| `/dev/configuration` | 200 | 0px | 261 | 0 |
| `/configuration` | 200 | 0px | 457 | 0 |

`npm run check:assets:live` confirmed missing `/assets/*.js` and `/assets/*.css` return genuine `404 text/plain`, immutable caching is active on `/assets/*`, and `no-store` is active on `/`, `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`. Four deep SPA routes still show `public, max-age=0, must-revalidate` until the updated `vercel.json` is redeployed.

---

## 4. Captured Visual Evidence (`docs/audit/screenshots/`)

- `public-home-1440.png` — Editorial homepage desktop view
- `public-login-1440.png` — Global sign-in portal
- `public-help-1440.png` — Help Center desktop view
- `dev-overview-1440.png` — Platform Developer Control Plane overview
- `dev-database-1440.png` — Database Administration Center
- `dev-institutions-1440.png` — Institution lifecycle management
- `inst-slug-login-1440.png` — Tenant-scoped login portal (`/i/audit-it/login`)
- `chief-warden-1440.png` — Chief Warden workspace
- `student-mobile-390.png` — Student mobile workspace (`390×844`, clean breadcrumb confirmed)
- `resp-home-320x568.png` — Small mobile homepage (`320×568`, `DORMEX` crisp & unclipped)
- `resp-dev-375x667.png` — Standard mobile Developer Control Plane (`375×667`)
- `resp-home-768x1024.png` — Tablet homepage (`768×1024`, zero header clipping confirmed)
- `live-prod-home-1440.png` & `live-prod-dev-config-1440.png` — Read-only live Vercel captures

---

## 5. Known Gaps

- One React development/runtime warning (`Each child in a list should have a unique "key" prop`) was observed once during the broad public sweep without a fatal crash; exact route attribution should be checked in a follow-up dev-mode run (non-minified React stack).
- Hostel Office, Warden, Deputy Warden, and non-owner Platform Developer browser UI click-throughs were not executed in Chromium during this run.
- Live authenticated production flows were intentionally NOT executed (read-only production policy).
