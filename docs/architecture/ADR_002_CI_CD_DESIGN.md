# ADR-002: Production-Grade CI/CD Architecture & Enforcement Design

- **Status**: Accepted
- **Date**: 2026-12-22
- **Applies To**: Repository `.github/workflows/*`, `package.json`, `scripts/ci/*`, `tests/e2e/*`, hosting blueprints (`render.yaml`, `fly.toml`, `Dockerfile`).

---

## 1. Context

Phase 1 auditing (`docs/CI_CD_AUDIT.md`) revealed critical gaps in DORMEX's original `.github/workflows/ci-cd.yml`:
1. `npm ci` failed unconditionally because `package-lock.json` was missing and `esbuild@^0.25.0` conflicted with `vite@8.4.1`'s `peerOptional esbuild@^0.27.0 || ^0.28.0`.
2. CI ran `npm test`, which executed only 1 of 7 test suites (`engine.test.ts`), bypassing security, RBAC/3-tier authority, Database Admin, SIT Tumkur, navigation, and MongoDB tests.
3. Retired PostgreSQL / `DATABASE_URL` configuration persisted across CI, Render, Fly.io, and deployment guides despite MongoDB Atlas (`MONGODB_URI`) being the sole authoritative operational database (`src/domain/envConfig.ts`).
4. CD rebuilt code twice and lacked isolated MongoDB replica-set testing, Playwright UI E2E checks, Dependabot, CodeQL, secret scanning, and pinned action SHAs.

---

## 2. Key Architectural Decisions

### Decision 1: Authoritative `npm` + `package-lock.json` + Aligned `esbuild@^0.28.0`
- **Choice**: Commit deterministic `package-lock.json`, align `esbuild@^0.28.0`, and use `npm ci` across GitHub Actions, `Dockerfile`, `render.yaml`, `railway.json`, and `vercel.json`.
- **Rationale**: Standard Node.js 22 runners, Vercel, Render, and Railway natively support `npm ci` and `npm audit` without extra Bun installation steps, while eliminating peer dependency resolution errors.

### Decision 2: `tsc --noEmit` + `oxlint` + `prettier` Over `typescript-eslint`
- **Choice**: Use `tsc --noEmit` (TypeScript `7.0.2`), `oxlint`, and `prettier`.
- **Rationale**: Current `@typescript-eslint/*` packages specify `typescript <6.1.0`, causing `ERESOLVE` failures with `typescript@^7.0.2`. `oxlint` provides fast, zero-conflict AST correctness/security/React linting in ~50ms alongside `tsc --noEmit` strict typechecking.

### Decision 3: Ephemeral Single-Node `mongo:8` Replica Set (`rs0`) in CI
- **Choice**: Run isolated MongoDB tests (`mongoIntegration.test.ts` + `migrate.ts`) against an isolated `mongo:8` container configured as a single-node replica set (`--replSet rs0`) inside CI rather than connecting PR CI to production/staging Atlas.
- **Rationale**: `MongoStorageAdapter` uses ACID multi-document transactions (`ReadConcern`, `WriteConcern`, sessions) which MongoDB requires replica-set topology to execute. An isolated ephemeral `rs0` container tests real ACID rollbacks, migrations, GridFS, and `$jsonSchema` validators safely with zero live Atlas blast radius.

### Decision 4: Pinned Action Commit SHAs, Minimal Per-Job Permissions & Same-Repo Preview Isolation
- **Choice**: Pin every `uses:` action to full 40-char commit SHAs, declare `permissions: {}` or least-privilege read/check scopes per job, ban `pull_request_target` on untrusted PR code, and gate preview deploys to non-fork same-repo PRs (`github.event.pull_request.head.repo.full_name == github.repository`).
- **Rationale**: Prevents tag-mutability supply chain attacks and prevents fork PRs from accessing secrets or workflow tokens.

### Decision 5: Single Aggregate `CI Gate` + Immutable Build Promotion
- **Choice**: Aggregate all mandatory CI checks under a single `CI Gate` job (`ci-gate`) that checks `needs.*.result` explicitly (`if: always()`), and reuse uploaded `dist/` + `dist-server/` build artifacts for release promotion.
- **Rationale**: Simplifies GitHub Branch Protection rules while preventing job-skip bypasses or divergent post-CI rebuilds.

---

## 3. Consequences

- **Positive**: Every PR runs all 7 test suites, isolated MongoDB replica-set tests, Playwright browser E2E, CodeQL, `npm audit` gating, migration verification, and strict `NODE_ENV=production` fail-fast validation before merge.
- **Tradeoff / Operational Requirement**: Repository maintainers must enable GitHub Branch Protection on `main` and `staging` requiring `CI Gate`, configure `staging`/`production` GitHub Environments with secrets/reviewers, and keep `package-lock.json` synced on dependency edits.
