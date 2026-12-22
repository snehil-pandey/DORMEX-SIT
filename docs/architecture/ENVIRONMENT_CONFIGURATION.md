# DORMEX Environment Variable & Secret Management Reference

This document mirrors `/docs/ENVIRONMENT_CONFIGURATION.md` and `AUTHORITATIVE_ENV_REGISTRY` in `src/domain/envConfig.ts`. Both documents and `.env.example` are validated automatically in CI by the **Configuration & API Integrity Gate**.

---

## 1. Configuration Scope Separation

1. **Public Frontend Configuration (`PUBLIC_FRONTEND`)**: Only `VITE_API_BASE_URL` (optional split-origin API origin). No secrets may ever use a `VITE_` prefix.
2. **Non-Sensitive Server Configuration (`SERVER_CONFIG`)**: `NODE_ENV`, `APP_ENV`, `PORT`, `APP_URL`, `FRONTEND_URL`, `ADDITIONAL_ALLOWED_ORIGINS`, `AUTO_MIGRATE_ON_STARTUP`, `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `DEVELOPER_ADMIN_EMAIL`, `DISABLE_HMR`.
3. **Private Server Secrets (`SERVER_SECRET`)**: `MONGODB_URI`, `MONGODB_TEST_URI`, `SESSION_SECRET`, `CRON_SECRET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `DEVELOPER_ADMIN_PASSWORD`.

---

## 2. Authoritative Environment Variable Summary

| Variable | Scope | Requirement | Synthetic Example |
|---|---|---|---|
| `VITE_API_BASE_URL` | Public Frontend | Optional (split-origin builds; **required** on Vercel Preview & Production) | `https://api.dormex.example.edu` |
| `NODE_ENV` | Server Config | Recommended (`production` in staging/prod) | `production` |
| `APP_ENV` | Server Config | Optional (`staging` enforces fail-fast & blocks local disk fallback) | `staging` |
| `PORT` | Server Config | Optional (default `3000`; auto-injected `8080` on Cloud Run) | `3000` |
| `APP_URL` | Server Config | Required in `production` / `APP_ENV=staging` | `https://dormex.example.edu` |
| `FRONTEND_URL` | Server Config | Optional (split-origin CORS origin) | `https://app.dormex.example.edu` |
| `ADDITIONAL_ALLOWED_ORIGINS` | Server Config | Optional (comma-separated exact origins, no wildcards) | `https://staging-app.dormex.example.edu` |
| `AUTO_MIGRATE_ON_STARTUP` | Server Config | Optional (`false` recommended on Cloud Run HTTP services) | `false` |
| `MONGODB_URI` | Server Secret | Required in `production` | `mongodb+srv://user:password@cluster.example.edu/dormex` |
| `MONGODB_TEST_URI` | Test Secret | Dedicated isolated replica set for tests/CI | `mongodb://127.0.0.1:27017/dormex_ci_test?replicaSet=rs0` |
| `SESSION_SECRET` | Server Secret | Required in `production` (>= 32 chars) | `<high-entropy-secret>` |
| `CRON_SECRET` | Server Secret | Optional (>= 16 chars) | `<high-entropy-cron-secret>` |
| `OBJECT_STORAGE_ENDPOINT` | Server Config | Conditional (`OBJECT_STORAGE_*` group) | `https://s3.example.com` |
| `OBJECT_STORAGE_BUCKET` | Server Config | Conditional (`OBJECT_STORAGE_*` group) | `dormex-uploads-example` |
| `OBJECT_STORAGE_REGION` | Server Config | Optional (default `auto`) | `auto` |
| `OBJECT_STORAGE_ACCESS_KEY_ID` | Server Secret | Conditional (`OBJECT_STORAGE_*` group) | `<s3-access-key-id>` |
| `OBJECT_STORAGE_SECRET_ACCESS_KEY` | Server Secret | Conditional (`OBJECT_STORAGE_*` group) | `<s3-secret-access-key>` |
| `GITHUB_REPOSITORY` | Server Config | Conditional (`GITHUB_APP_*` group) | `example-org/dormex-ops` |
| `GITHUB_APP_ID` | Server Config | Conditional (`GITHUB_APP_*` group) | `123456` |
| `GITHUB_PRIVATE_KEY` | Server Secret | Conditional (`GITHUB_APP_*` group) | `<pem-private-key>` |
| `GITHUB_APP_INSTALLATION_ID` | Server Config | Conditional (`GITHUB_APP_*` group) | `98765432` |
| `GITHUB_WEBHOOK_SECRET` | Server Secret | Conditional (webhooks) | `<high-entropy-webhook-secret>` |
| `DEVELOPER_ADMIN_EMAIL` | Server Config | Optional bootstrap account email | `owner@dormex.example.edu` |
| `DEVELOPER_ADMIN_PASSWORD` | Server Secret | Optional bootstrap password / `scrypt:` hash | `scrypt:<saltHex>:<hashHex>` |
| `DISABLE_HMR` | Server Config | Optional (container runtime flag) | `true` |

See `/docs/ENVIRONMENT_CONFIGURATION.md` for full behavioral specifications, production fail-fast rules, and secret rotation procedures.
