# DORMEX — Minimal Environment Configuration Reference

This document mirrors `AUTHORITATIVE_ENV_REGISTRY` in `src/domain/envConfig.ts` and `.env.example`.

Optional external integrations (GitHub App issue sync, GitHub webhooks, external S3-compatible object storage, legacy Cloud Run flags, redundant origin/API aliases, and env-based developer bootstrap passwords) were removed to keep deployment configuration minimal and auditable.

---

## 1. Required Vercel Environment Variables (Production & Preview)

Use separate Firebase projects and secrets between **Preview** and **Production**.

### Public Frontend (`VITE_*`, embedded into `dist/`)

| Variable | Scope | Format | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_FIREBASE_API_KEY` | Public | Firebase Web API key | Client SDK initialization (enforced by Firebase Auth & Security Rules). |
| `VITE_FIREBASE_AUTH_DOMAIN` | Public | `<project-id>.firebaseapp.com` | Firebase Authentication domain. |
| `VITE_FIREBASE_PROJECT_ID` | Public | Lowercase project slug | Shared project ID for Auth, Firestore, and Realtime Database. |
| `VITE_FIREBASE_APP_ID` | Public | `1:<num>:web:<hex>` | Registered Firebase Web App ID. |
| `VITE_FIREBASE_DATABASE_URL` | Public | `https://<project>-default-rtdb.firebaseio.com` | Realtime Database URL for live pool and seat snapshots (required for RTDB listeners). |

### Private Server-Side (`api/*` Vercel Functions — NEVER prefix with `VITE_*`)

| Variable | Scope | Format | Purpose |
| :--- | :--- | :--- | :--- |
| `FIREBASE_ADMIN_PROJECT_ID` | Server config | Firebase project ID | Admin SDK project ID for atomic Firestore transactions. |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | Server config | `firebase-adminsdk-*@*.iam.gserviceaccount.com` | Admin SDK service-account email. |
| `FIREBASE_ADMIN_PRIVATE_KEY` | **Secret** | PEM private key (`\n`-escaped ok) | Admin SDK signing key (never exposed to browser bundles). |
| `FIREBASE_ADMIN_DATABASE_URL` | Server config | `https://<project>-default-rtdb.firebaseio.com` | Optional RTDB mirror URL for pushing live pool/seat updates after Firestore commits. |
| `APP_URL` | Server config | `https://your-app.vercel.app` | Canonical origin for exact CORS and Origin CSRF checks. |
| `CRON_SECRET` | **Secret** | Random string (`>= 16` chars) | Constant-time bearer secret authenticating `/api/cron/expire-turns`. |

---

## 2. Local Development Variables (`.env`)

For isolated local Express development (`npm run dev`), **no variables are strictly required** (`NODE_ENV` defaults to `development`, `PORT` defaults to `3000`, and `SESSION_SECRET` generates an ephemeral in-memory key).

| Variable | Scope | Format | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_USE_FIREBASE_EMULATORS` | Local/CI only | `true` \| `false` | Connects Auth (`9099`), Firestore (`8080`), and RTDB (`9000`) to local emulators. Keep unset/`false` in Vercel. |
| `VITE_FIREBASE_EMULATOR_HOST` | Local/CI only | Loopback/hostname (default `127.0.0.1`) | Host interface for local Firebase emulators. |

---

## 3. Runtime-Managed Internal Variables (Not Required in `.env.example` or Vercel)

| Variable | Scope | Default / Behavior |
| :--- | :--- | :--- |
| `NODE_ENV` | Runtime | Auto-set by Node/Vite/Vercel (`development` \| `test` \| `production`). |
| `PORT` | Local Express | Defaults to `3000`. |
| `SESSION_SECRET` | Express prod only (`>= 32` chars) | Signs Express `dormex_session` cookies and derives CSRF subkey. Auto-generates ephemeral key in dev/test; **not used by Vercel Functions**. |
| `DISABLE_HMR` | Container/E2E only | Disables Vite HMR and file watching when `true`. |

---

## 4. Removed / Obsolete Variables

The following variables are no longer read by DORMEX and can be safely removed from any local or hosting environment:

- **MongoDB / PostgreSQL / Cloud Run**: `DATABASE_URL`, `MONGODB_URI`, `MONGODB_TEST_URI`, `AUTO_MIGRATE_ON_STARTUP`, `K_SERVICE`, `PROD_APP_URL`.
- **GitHub App & Webhooks**: `GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_TOKEN`, `GITHUB_TOKEN`, `GITHUB_BASE_BRANCH`, `GITHUB_BRANCH`.
- **External Object Storage**: `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `VITE_FIREBASE_STORAGE_BUCKET`.
- **Redundant / Unused**: `FRONTEND_URL`, `ADDITIONAL_ALLOWED_ORIGINS`, `APP_BASE_URL`, `APP_ENV`, `VITE_API_BASE_URL`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `CSRF_SECRET`, `DEVELOPER_ADMIN_EMAIL`, `DEVELOPER_ADMIN_PASSWORD`.
