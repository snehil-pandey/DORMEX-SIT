# DORMEX — Functional Test Matrix

**Date:** 2026-12-30  
**Legend:** `PASS` = executed and verified · `FAIL` = reproduced failure · `PARTIAL` = verified in unit/API or partial role scope only · `NOT_TESTED` = requires live credentials, external service, or unexecuted flow.

---

## 1. Public Website & Discovery

| Feature / Route | Verification Method | Status | Evidence |
| :--- | :--- | :--- | :--- |
| `/` Homepage | Chromium (1440, 1280, 1024, 768, 390, 375, 320) | PASS | HTTP 200, 0px overflow, `<main>` present, `h1=1`, optimized imagery |
| `/institutions` Directory | Chromium + API `/api/v1/public/institutions` | PASS | HTTP 200, 0px overflow, `h1=1` |
| `/platform`, `/security`, `/about`, `/contact` | Chromium | PASS | All HTTP 200, 0px overflow |
| `/request-access` Empty Submit Validation | Chromium click test | PASS | Stays on `/request-access`, does not navigate away |
| `/request-status`, `/privacy`, `/terms` | Chromium | PASS | All HTTP 200, 0px overflow |
| `/help` Help Center | Chromium + search/tab checks | PASS | HTTP 200, 0px overflow, search input labeled, clean heading hierarchy |
| `/login` Global Sign-In | Chromium | PASS | HTTP 200, 0px overflow |
| `/nonexistent-page-404` | Chromium | PASS | Renders clean 404 Route Not Found view |
| `/i/does-not-exist-uni` & `/login` | Chromium | PASS | Shows clear unknown-institution / not-found message |
| Browser Back / Forward (`/` → `/platform`) | Chromium `goBack()` / `goForward()` | PASS | Restores `/` and `/platform` accurately |
| `/i/:slug` mobile header with long campus name | `tests/e2e/dormex.e2e.ts` | PASS | Caught `165px` regression during audit, fixed & re-verified `0px` |

---

## 2. Platform Developer Control Plane (`/dev/*`)

| Feature / Route | Verification Method | Status | Evidence |
| :--- | :--- | :--- | :--- |
| Owner claim (`/api/v1/developer/auth/claim-owner`) | Isolated Express + Chromium | PASS | HTTP 201, issues `HttpOnly` `dormex_session` cookie |
| All 18 `/dev/*` routes | Chromium | PASS | All 18 render with 0px overflow at 1440px |
| Unknown `/dev/nonexistent-section-xyz` | Chromium | PASS | Renders clean embedded 404 via `<Suspense>` + `ChunkErrorBoundary` |
| `GET /api/v1/developer/control-plane/platform-identity` | Express parity regression test + browser | PASS | 401 unauth, 200 authed (fixed missing Express route) |
| `PATCH /api/v1/developer/control-plane/platform-identity` | Express parity regression test | PASS | Rejects unknown key (`400`), short reason (`400`), stale version (`409`); valid update increments version (`200`) |
| `GET /api/v1/developer/control-plane/operations` | Chromium API probe | PASS | HTTP 200 in 7 ms |
| `GET /api/v1/developer/control-plane/database/overview` | Chromium API probe | PASS | HTTP 200 in 6 ms |
| `GET /api/v1/developer/control-plane/database/collections` | Chromium API probe | PASS | HTTP 200 in 10 ms |
| `GET /api/v1/developer/control-plane/audit/verify-chain` | Chromium API probe | PASS | HTTP 200 in 8 ms |
| Non-owner Platform Developer invite & login | API probe | PARTIAL | Invite call returned `400` in probe script due to missing required invite field/validation; domain rules covered by `platformControlPlane.test.ts` |
| Owner transfer / immutability guards | `test:core` + Chief Warden probe | PASS | Chief Warden blocked (`403`) on `/ownership/transfer`; unit tests cover immutability |

---

## 3. Institution Provisioning & Role Isolation

| Feature / Journey | Verification Method | Status | Evidence |
| :--- | :--- | :--- | :--- |
| Institution draft → submit → approve → provision | Isolated Express API + Chromium | PASS | Provisioned `audit-it` (`tenant_audit_it_1b9b2a18`) cleanly |
| Create Hostel Office (`role_hostel_office`) | Isolated Express API | PASS | HTTP 201 |
| Create Warden (`role_warden`) | Isolated Express API | PASS | HTTP 201 |
| Create Deputy Warden without supervisor | Isolated Express API | PASS | Correctly blocked HTTP 400 (`DEPUTY_MISSING_SUPERVISOR`) |
| Create Student (`student1@audit-it.test`) | Isolated Express API | PASS | HTTP 201 |
| Chief Warden login + 11 `/app/*` routes | Chromium (1440×900) | PASS | Login 200, 11/11 routes render |
| Chief Warden → `/dev/*` API escalation attempts | Chromium fetch | PASS | `operations: 403`, `database/overview: 403`, `ownership/transfer: 403` |
| Student login + 7 `/app/*` routes (mobile 390×844) | Chromium (390×844) | PASS | Login 200, 7/7 routes 0px overflow |
| Student → `/dev/*` & cross-tenant student read | Chromium fetch | PASS | `devOps: 403`, `devUsers: 403`, `otherTenantStudents: 403` |
| Hostel Office, Warden, Deputy Warden UI walkthroughs | Not executed in Chromium this pass | NOT_TESTED | Accounts created (Office/Warden); full browser click-through pending |

---

## 4. Core Domain & Platform Verification Suites

| Suite | Result | Scope |
| :--- | :--- | :--- |
| `npm run test:core` | 99 / 99 PASS | Allocation 20/15/5 invariant, revision lifecycle, RBAC, adversarial security, simulated Firestore/RTDB rules, Vercel handlers |
| `src/server/expressParityAndRecovery.test.ts` | PASS (3 tests) | `isChunkLoadError`, `dist/assets/aistudio` exclusion, Express `platform-identity` GET/PATCH parity |
| `npm run test:e2e` | 7 / 7 PASS | End-to-end Playwright journeys, 0 console/page/HTTP errors |
| `npm run check:assets` | PASS (0 warnings) | `dist/index.html`, manifest, CSS refs, SW precache rules, `dist/assets/aistudio` exclusion |
| `npm run check:assets:live` | PASS (4 warnings) | Read-only live Vercel check; warns 4 deep routes await redeploy for `no-store` |
| `npm run smoke:prod` | PASS | Fail-fast production startup checks & compiled bundle smoke |
| `npm run lint:static` | PASS (0 errors/warnings) | 133 files, 97 rules |
| `npm run format:check` | PASS | Prettier clean |
| `npm run check:ci-config` | PASS | 0 errors, 0 warnings |
| `npm run check:migrations` | PASS | 5 migrations, 61 cataloged collections |
| Live Firebase Emulator rules tests | NOT_TESTED | `test:firebase-rules` uses local rule evaluator; real Firebase Emulator Suite execution recommended before launch |
| Live Vercel `SESSION_SECRET` & real user login matrix | NOT_TESTED | Requires production deployment + real account verification |
