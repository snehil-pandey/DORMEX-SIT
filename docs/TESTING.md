# Testing & Verification Guide

All application quality, security, database compatibility, and browser E2E checks can be executed locally without connecting to production infrastructure.

---

## 1. Quick Verification Commands

| Command | Scope |
| :--- | :--- |
| `npm run lint` | TypeScript strict typecheck (`tsc --noEmit`) |
| `npm run lint:static` | Fast static analysis via `oxlint` |
| `npm run format:check` | Prettier verification across scripts, E2E tests, workflows & lint config |
| `npm run check:ci-config` | Validates `package-lock.json` sync, `.env.example`, pinned workflow SHAs, Dependabot v2 & zero retired `DATABASE_URL` |
| `npm run check:integrity` | AST-based **Configuration & API Integrity Gate** (hardcoded URLs, API client boundaries, env registry drift, secret leaks, client/server leaks) |
| `npm run test:integrity` | Unit tests for the Configuration & API Integrity Gate |
| `npm run check:migrations` | Monotonicity & idempotency check for `MONGO_MIGRATIONS` |
| `npm run check:security` | Secret scanning + dependency audit policy checks |
| `npm run test:core` | Core domain, control plane, DB admin & authority, SIT Tumkur, navigation consistency & adversarial security suites |
| `npm run test:mongo` | Isolated MongoDB replica-set (`rs0`) + GridFS integration suite |
| `npm run build` | Builds static frontend (`dist/`) + production backend bundles (`dist-server/*.mjs`) |
| `npm run check:integrity:bundle` | Re-runs Integrity Gate against compiled `dist/` bundle |
| `npm run smoke:prod` | Boots compiled `dist-server/*.mjs` under production fail-fast contracts and probes `/healthz` + `/readyz` |
| `npm run test:e2e` | Isolated Playwright Chromium browser suite (`tests/e2e/dormex.e2e.ts`) |
| `npm run ci:verify` | Runs the complete local CI gate end-to-end |

---

## 2. Documentation-Only Validation

Documentation validation runs in complete isolation from Node/MongoDB using `requirements-docs.txt` and `scripts/docs/validate_docs.py`:

```bash
# Validate links, local screenshot references, mkdocs.yml nav entries, Mermaid syntax & secret hygiene
python3 scripts/docs/validate_docs.py

# Build the MkDocs Material static site strictly (fails on warnings / broken links)
mkdocs build --strict
```

---

## 3. Isolation Guarantees

- `tests/e2e/dormex.e2e.ts` deletes `MONGODB_URI`, `DEVELOPER_ADMIN_EMAIL`, and `DEVELOPER_ADMIN_PASSWORD` and boots against an ephemeral `os.tmpdir()` store.
- `.github/workflows/ci.yml` and `.github/workflows/container-smoke.yml` provision ephemeral `mongo:8` (`rs0`) containers with zero production credentials.
- `.github/workflows/deploy-docs.yml` never executes application tests, builds, or database connections.
