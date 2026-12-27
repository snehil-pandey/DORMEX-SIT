# DORMEX — Architecture Environment Configuration

Single authoritative minimal configuration specification matching `src/domain/envConfig.ts` and `.env.example`. **Zero `VITE_*` variables are required.**

## Active Core Variables

### Firebase Web Client Config (Server-served via `GET /api/firebase-config`)
- `FIREBASE_API_KEY` — Public Firebase Web API key.
- `FIREBASE_PROJECT_ID` — Shared Firebase project ID (`authDomain` derived as `<project-id>.firebaseapp.com`; falls back to `FIREBASE_ADMIN_PROJECT_ID`).
- `FIREBASE_APP_ID` — Registered Firebase Web App identifier.
- `FIREBASE_DATABASE_URL` — Realtime Database URL (falls back to `FIREBASE_ADMIN_DATABASE_URL`).

### Server-Side Vercel Functions (`api/*`)
- `FIREBASE_ADMIN_PROJECT_ID` — Service account project ID.
- `FIREBASE_ADMIN_CLIENT_EMAIL` — Service account email.
- `FIREBASE_ADMIN_PRIVATE_KEY` — Service account PEM private key (**secret**, never exposed).
- `FIREBASE_ADMIN_DATABASE_URL` — RTDB mirroring URL.
- `APP_URL` — Canonical deployed origin (`https://dormex-sit-five.vercel.app`) for exact CORS, Origin CSRF validation, and verification links.
- `CRON_SECRET` — Bearer secret (`>= 16` chars) protecting `/api/cron/expire-turns` (**secret**, never exposed).
- `PLATFORM_OWNER_EMAIL` — Optional allowlisted email address authorized to complete the one-time `/devographics` Platform Owner claim after Firebase Auth email verification.
- `PLATFORM_OWNER_BOOTSTRAP_SECRET` — Optional one-time bootstrap secret (`>= 16` chars) required during initial `/devographics` Platform Owner claim (**secret**, never exposed).

### Runtime-Managed Defaults (Not Required on Vercel)
- `NODE_ENV` — Auto-set by runtime (`development` | `test` | `production`).
- `PORT` — Express local dev server port (defaults to `3000`).
- `SESSION_SECRET` — Express `server.ts` cookie/CSRF signing secret (`>= 32` chars; ephemeral in dev/test; **not used by Vercel Functions**).
- `DISABLE_HMR` — Disables Vite HMR in container/E2E runs when `true`.

## Removed / Replaced Variables
Firebase Emulator Suite variables (`USE_FIREBASE_EMULATORS`, `FIREBASE_EMULATOR_HOST`, `VITE_USE_FIREBASE_EMULATORS`, `VITE_FIREBASE_EMULATOR_HOST`), all `VITE_*` Firebase variables (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_DATABASE_URL`), optional `FIREBASE_AUTH_DOMAIN`, retired MongoDB/PostgreSQL/Cloud Run vars (`DATABASE_URL`, `MONGODB_URI`, `MONGODB_TEST_URI`, `AUTO_MIGRATE_ON_STARTUP`, `K_SERVICE`, `PROD_APP_URL`), GitHub App/webhook vars (`GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_TOKEN`, `GITHUB_TOKEN`, `GITHUB_BASE_BRANCH`, `GITHUB_BRANCH`), external object storage vars (`OBJECT_STORAGE_*`, `VITE_FIREBASE_STORAGE_BUCKET`), and redundant/unused vars (`FRONTEND_URL`, `ADDITIONAL_ALLOWED_ORIGINS`, `APP_BASE_URL`, `APP_ENV`, `VITE_API_BASE_URL`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `CSRF_SECRET`, `DEVELOPER_ADMIN_EMAIL`, `DEVELOPER_ADMIN_PASSWORD`) have been removed or replaced.
