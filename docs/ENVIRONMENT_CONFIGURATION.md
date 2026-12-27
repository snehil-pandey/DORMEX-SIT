# DORMEX — Minimal Environment Configuration Reference

This document mirrors `AUTHORITATIVE_ENV_REGISTRY` in `src/domain/envConfig.ts` and `.env.example`.

**Zero `VITE_*` variables are required.** Public Firebase Web SDK identifiers are read on the server from non-`VITE_*` variables and served at runtime via `GET /api/firebase-config` (never exposing private keys, service-account emails, or `CRON_SECRET`).

---

## 1. Vercel Environment Variables (Production & Preview — Zero `VITE_*`)

Use separate Firebase projects and secrets between **Preview** and **Production**.

### Web Client Config (Server-served via `GET /api/firebase-config`)

| Variable | Format | Purpose |
| :--- | :--- | :--- |
| `FIREBASE_API_KEY` | Firebase Web API key | Public Firebase Web SDK API key (required). |
| `FIREBASE_PROJECT_ID` | Lowercase project slug | Shared project ID (`authDomain` derived automatically as `<project-id>.firebaseapp.com`; falls back to `FIREBASE_ADMIN_PROJECT_ID`). |
| `FIREBASE_APP_ID` | `1:<num>:web:<hex>` | Registered Firebase Web App ID (required). |
| `FIREBASE_DATABASE_URL` | `https://<project>-default-rtdb.firebaseio.com` | Realtime Database URL for live pool and seat snapshots (falls back to `FIREBASE_ADMIN_DATABASE_URL`). |

### Private Server-Side (`api/*` Vercel Functions)

| Variable | Scope | Format | Purpose |
| :--- | :--- | :--- | :--- |
| `FIREBASE_ADMIN_PROJECT_ID` | Server config | Lowercase Firebase project ID (no quotes/comma) | Admin SDK project ID for atomic Firestore transactions. |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | Server config | `firebase-adminsdk-*@*.iam.gserviceaccount.com` | Admin SDK service-account email. |
| `FIREBASE_ADMIN_PRIVATE_KEY` | **Secret** | **PEM private key** (either multiline LF/CRLF PEM with real line breaks or single-line PEM with literal `\n` escapes; standard PKCS#8 PEM BEGIN and END header lines; **no** outer quotes, **no** trailing comma, **no** mixed real+escaped newlines, **not** the full JSON file) | Admin SDK signing key (normalized via `\n` escape conversion and `.trim()` in `getFirebaseAdminEnvConfig()`, validated via `crypto.createPrivateKey()`, never exposed to browser bundles, logs, or API responses). |
| `FIREBASE_ADMIN_DATABASE_URL` | Server config (optional for Firestore-only routes) | `https://<project>-default-rtdb.firebaseio.com` (or regional `*.firebasedatabase.app`) | RTDB mirror URL for pushing live pool/seat updates after Firestore commits. |
| `APP_URL` | Server config | `https://dormex-sit-five.vercel.app` | Canonical origin for exact CORS, Origin CSRF checks, email verification links, and absolute URLs. |
| `CRON_SECRET` | **Secret** | Random string (`>= 16` chars) | Constant-time bearer secret authenticating `/api/cron/expire-turns`. |
| `PLATFORM_OWNER_EMAIL` | Server config (optional) | Lowercase email address | Restricts one-time `/devographics` Platform Owner claim to a single verified Firebase Auth email address. |
| `PLATFORM_OWNER_BOOTSTRAP_SECRET` | **Secret** (optional) | Random string (`>= 16` chars) | Optional one-time bootstrap secret required alongside Firebase Auth to complete the initial `/devographics` Platform Owner claim. |

### Vercel Setup & Key Rotation Procedure for Firebase Admin

1. **If any previous key was exposed**, revoke/delete it immediately in Firebase Console → **Project Settings → Service accounts** (and Google Cloud IAM → Service Accounts → Keys). Do not reuse a compromised key.
2. Generate a replacement service-account private key JSON for your target project (use separate keys for Preview and Production).
3. In Vercel → **Project → Settings → Environment Variables**, update:
   - `FIREBASE_ADMIN_PROJECT_ID`: copy the `project_id` value without quotes or trailing comma.
   - `FIREBASE_ADMIN_CLIENT_EMAIL`: copy the `client_email` value without quotes or trailing comma.
   - `FIREBASE_ADMIN_PRIVATE_KEY`: paste the replacement `private_key` value without surrounding quotes, without trailing comma, and without the surrounding JSON object. Both real multiline PEM (LF or CRLF) and literal `\n`-escaped single-line PEM are normalized safely at runtime; mark it **Sensitive / Server-only**.
   - `FIREBASE_ADMIN_DATABASE_URL` *(update if using RTDB mirroring)*: copy the exact Realtime Database root URL (`https://...`) from Firebase Console → Realtime Database.
4. Trigger a fresh **Redeploy** (Environment Variables apply only to new deployments).
5. Open `GET /api/health` on your deployed URL and verify:
   - `firebaseAdminConfigured: true`
   - `firebaseAdminPrivateKeyFormat`: `"MULTILINE_PEM"` or `"ESCAPED_NEWLINE_PEM"`
   - `firebaseAdminConfigIssues: []`
   - `firebaseAdminDatabaseUrlInvalid: false`
6. Test a real Firestore-backed endpoint (such as `POST /api/v1/institution-requests` or an authenticated admin/allocation route) before treating production as restored.
7. If any endpoint still fails, inspect Vercel **Logs** for `[firebase-admin]` — logs report only the stage (`ENV_VALIDATION`, `SDK_IMPORT`, `CERT_PARSE`, `APP_INIT`, `FIRESTORE_INIT`, `AUTH_INIT`, `RTDB_INIT`) and safe error code, never credential contents.

---

## 2. AI Studio Development Preview vs. Local Express

- **AI Studio development preview (`NODE_ENV=development`, non-Vercel):** Automatically reads the applet-bound `firebase-applet-config.json` (`spheric-freehold-9drm3`, Firestore DB `ai-studio-dormexconfigurab-c97f4991-af8a-43f8-a8d6-39864ec4c929`) when explicit `FIREBASE_*` env vars are unset. No emulator variables or production Admin credentials are required to start the preview.
- **Vercel production (`NODE_ENV=production`):** Never reads `firebase-applet-config.json`. Requires explicit `FIREBASE_*` and `FIREBASE_ADMIN_*` variables targeting `dormex-sit`, and rejects any mismatch between `FIREBASE_PROJECT_ID` and `FIREBASE_ADMIN_PROJECT_ID`.

---

## 3. Runtime-Managed Internal Variables (Not Required in `.env.example` or Vercel)

| Variable | Scope | Default / Behavior |
| :--- | :--- | :--- |
| `NODE_ENV` | Runtime | Auto-set by Node/Vite/Vercel (`development` \| `test` \| `production`). |
| `PORT` | Local Express | Defaults to `3000`. |
| `SESSION_SECRET` | Express prod only (`>= 32` chars) | Signs Express `dormex_session` cookies and derives CSRF subkey. Auto-generates ephemeral key in dev/test; **not used by Vercel Functions**. |
| `DISABLE_HMR` | Container/E2E only | Disables Vite HMR and file watching when `true`. |

---

## 4. Removed / Replaced Variables

- **Removed Firebase Emulator Suite vars**: `USE_FIREBASE_EMULATORS`, `FIREBASE_EMULATOR_HOST`, `VITE_USE_FIREBASE_EMULATORS`, `VITE_FIREBASE_EMULATOR_HOST`.
- **Replaced by non-`VITE_*` runtime config**: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_DATABASE_URL`.
- **Auto-derived / unused**: `VITE_FIREBASE_AUTH_DOMAIN`, `FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_API_BASE_URL`.
- **MongoDB / PostgreSQL / Cloud Run**: `DATABASE_URL`, `MONGODB_URI`, `MONGODB_TEST_URI`, `AUTO_MIGRATE_ON_STARTUP`, `K_SERVICE`, `PROD_APP_URL`.
- **GitHub App & Webhooks**: `GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_TOKEN`, `GITHUB_TOKEN`, `GITHUB_BASE_BRANCH`, `GITHUB_BRANCH`.
- **External Object Storage**: `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `VITE_FIREBASE_STORAGE_BUCKET`.
- **Redundant / Unused**: `FRONTEND_URL`, `ADDITIONAL_ALLOWED_ORIGINS`, `APP_BASE_URL`, `APP_ENV`, `CSRF_SECRET`, `DEVELOPER_ADMIN_EMAIL`, `DEVELOPER_ADMIN_PASSWORD`.
