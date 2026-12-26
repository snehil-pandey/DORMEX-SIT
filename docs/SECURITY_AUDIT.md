# Security Audit

## 1. Authentication & Authorization Controls

- **Trusted Custom Claims Only:** Both `firestore.rules` and `database.rules.json` derive `tenantId`, `accountCategory`, `canonicalRole`, `studentId`, and `permissions` exclusively from server-issued Firebase Auth custom claims (`request.auth.token.*`).
- **Three-Tier Identity Separation:** `PLATFORM_STAFF`, `OFFICE_PERSONNEL`, and `ORDINARY_USER` categories cannot escalate privileges via client writes.
- **No Hardcoded Credentials or Client Role Switchers:** Public web config is served dynamically via `GET /api/firebase-config` reading server-side environment variables; zero `VITE_*` variables remain in the codebase.
- **Server-Only Secrets:** `FIREBASE_ADMIN_PRIVATE_KEY`, `FIREBASE_ADMIN_CLIENT_EMAIL`, and `CRON_SECRET` never enter `dist/` (verified continuously by `npm run check:integrity:bundle`).

## 2. Hardening Fixes Completed

1. **RTDB Presence Schema Lockdown (`database.rules.json`):** Added `"$other": { ".validate": false }` to block unexpected injected fields inside `presence/$tenantId/$scope/$uid`.
2. **Firestore Complaint Input Bounds (`firestore.rules`):** Added bounded string checks for optional `id` (1..128) and `category` (2..60) on complaint creation.
3. **Live Emulator Test Alignment (`src/firebase/firebaseSecurityRules.test.ts`):** Fixed `studentUserId` → `studentId`, added `createdAt` and Auth custom claims (`canonicalRole`, `studentId`), and added assertions rejecting oversized `category`, extra Firestore fields, and injected RTDB properties.
4. **CI/CD Workflow Least Privilege (`.github/workflows/deploy-firebase-hosting.yml`):** Uses `permissions: {}` at top level, pinned 40-char SHAs, `contents: read` at job level, fork-PR guard (`head.repo.full_name == github.repository`), zero `pull_request_target`, zero `continue-on-error: true`, and temporary `chmod 600` credential file cleaned up via `trap`.

## 3. Known Security Notes & External Risks

- **Firestore `isValidStringList` CEL Limitation:** Firestore Security Rules lack arbitrary loops; `isValidStringList` checks total list length (`<= 20`) and index `0`. Server-side validation remains authoritative for full array validation.
- **Dependency Audit Status:** `npm run check:security` reports 0 critical, 0 high, and 4 moderate advisories. Do not blindly downgrade `firebase@13.5.1` or `firebase-admin@14.7.0`.
- **Missing Vercel Runtime Env Var:** `FIREBASE_API_KEY` must be configured in Vercel Production so `GET /api/firebase-config` can serve complete web SDK config.
- **GitHub Secret Required for Automated Hosting Deploys:** `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` must be created in GitHub repository secrets with least-privilege Firebase Hosting deployment IAM role (never committed to Git).
