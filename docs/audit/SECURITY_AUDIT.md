# DORMEX — Security Audit

**Date:** 2026-12-30  
**Scope:** Authentication, session & CSRF enforcement, three-tier RBAC, tenant isolation, Firestore/RTDB security rules, API hardening, build-output exposure, and production dependency advisories.  
**Handling Guarantee:** Zero real secrets, tokens, session cookies, API keys, or personal data are included in this report.

---

## 1. Confirmed & Remediated Security Findings

### 1.1 Workspace Prompt Attachments Exposed in Production Build (`dist/assets/aistudio/`) — FIXED
- **Risk:** Pasted prompt attachments located under `public/assets/aistudio/` (10 files, ~356 KB) were copied verbatim into `dist/assets/aistudio/` by Vite and served with HTTP `200` on the Express static server.
- **Remediation:** Added cleanup inside `vite.config.ts` (`closeBundle`) to delete `dist/assets/aistudio/` on every production build without altering workspace source files, and added a blocking assertion in `scripts/ci/verify-asset-integrity.ts` (`npm run check:assets`).
- **Verification:** Confirmed `dist/assets/aistudio` no longer exists after `npm run build` and verified by `src/server/expressParityAndRecovery.test.ts` and `npm run check:assets` (`PASSED`, 0 warnings).

### 1.2 Missing Express Handler Parity for `platform-identity` — FIXED
- **Risk:** Divergent security logic between serverless (`api/admin.ts`) and Express (`server.ts`) can lead to inconsistent authorization or validation.
- **Remediation:** Added `GET` and `PATCH /api/v1/developer/control-plane/platform-identity` in `src/server/platformControlPlaneRoutes.ts` enforcing `requirePlatformDeveloperSession`, `requirePlatformPermission(['platform:configure_identity'], repository, 'ANY')`, strict key allowlisting (`UNKNOWN_CONFIG_KEY` `400`), mandatory audit reason (`>= 5` chars), optimistic `expectedVersion` conflict checks (`409`), transactional persistence, and audit logging.
- **Verification:** Verified `401` unauthenticated, `400` unknown key, `400` short reason, `200` valid update, and `409` stale version conflict via `src/server/expressParityAndRecovery.test.ts`.

### 1.3 Production Static Handler Returning HTML for Missing Assets — FIXED
- **Risk:** Serving `200 text/html` for missing `/assets/*` enables MIME confusion and breaks browser script/style failure detection.
- **Remediation:** Hardened `server.ts` production static serving (`fallthrough: false` on `/assets`, explicit `404 text/plain` for missing `/assets/*`, `/.vite/*`, `/api/*`, and static file extensions, plus strict `Cache-Control` separation).

---

## 2. Verified Access Control & Tenant Isolation Checks

Tested in Headless Chromium against the isolated Express server:

- **Chief Warden → Platform Control Plane:**
  - `GET /api/v1/developer/control-plane/operations` → **`403`**
  - `GET /api/v1/developer/control-plane/database/overview` → **`403`**
  - `POST /api/v1/developer/control-plane/ownership/transfer` → **`403`**
- **Student → Platform Control Plane & Cross-Tenant Read:**
  - `GET /api/v1/developer/control-plane/operations` → **`403`**
  - `GET /api/v1/developer/control-plane/users` → **`403`**
  - Cross-tenant `tenant_nit_01/students` read → **`403`**
- **Unauthenticated → Platform Identity Config:**
  - `GET /api/v1/developer/control-plane/platform-identity` → **`401`**
- **Organizational Invariant:**
  - Creating a `role_deputy_warden` without an active supervising Warden → **`400 DEPUTY_MISSING_SUPERVISOR`**
- **Production Startup Fail-Fast:**
  - Verified `dist-server/server.mjs` refuses to start in `NODE_ENV=production` when `FIREBASE_APP_ID`, `FIREBASE_ADMIN_PROJECT_ID`, or a valid PEM `FIREBASE_ADMIN_PRIVATE_KEY` is missing or malformed.

---

## 3. Dependency & Secret Scan Summary

- **`npm audit --omit=dev`:** **0 critical, 0 high, 12 moderate, 0 low.**
  - Moderate advisories sit in transitive packages under `firebase-admin@13.10.0` (`@google-cloud/firestore`, `@google-cloud/storage`, `google-gax`, `gaxios`, `retry-request`, `teeny-request`, `uuid`) and `vite-plugin-pwa@2.0.0` (`workbox-build`, `glob`, `minimatch`). Track upstream upgrades rather than forcing breaking major overrides.
- **`npm run check:security`:** Flagged 13 pattern matches — 1 public Firebase web config key (`firebase-applet-config.json`, expected browser-side identifier restricted by Firebase Security Rules) and 12 synthetic PEM test fixtures inside `*.test.ts` files. No production private keys or session secrets were found in application source.

---

## 4. Residual Risks Requiring Manual / Production Verification

1. **Firestore Rules `isValidStringList` Partial Validation (`firestore.rules:97-100`):** CEL rules lack arbitrary-length loops, so `isValidStringList` checks list length and `val[0]` only (subsequent elements are not inspected by rules alone). Mitigation: enforce full list element validation on the trusted server/Admin SDK write path; client writes remain heavily restricted.
2. **Firebase Emulator Suite Verification:** `npm run test:firebase-rules` passes against the local rule evaluator; live assertions against the Firebase Emulator Suite should be run before major rules changes.
3. **Production `SESSION_SECRET` & Persistent Session Store:** Confirm `SESSION_SECRET` (`>= 32` random bytes) is configured in Vercel Production and verify live cross-instance cookie continuity on `https://dormex-sit-five.vercel.app`.
4. **Live Non-Owner Developer & Cross-Institution Tests:** Execute live sign-in tests for valid active tenant, inactive tenant (`403`), suspended tenant (`403`), unknown slug (`404`), cross-tenant denial, and expired-session re-authentication on production after redeploy.
