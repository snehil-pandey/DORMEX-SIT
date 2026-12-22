# DORMEX — Database Migration Pipeline (`MONGO_MIGRATIONS`)

## 1. Authoritative Migration Registry
All database schema changes live in `MONGO_MIGRATIONS` inside `src/domain/mongoAdapter.ts` (`20261207_001` through `20261207_008`), covering 69 cataloged identifiers / 39 operational collections, `$jsonSchema` validators, partial unique indexes, TTL indexes, GridFS buckets, canonical role synchronization, and Three-Tier/Database Admin schemas.

---

## 2. CI & CD Migration Lifecycle

### Stage 1: Static & Contract Compatibility (`check:migrations`)
Runs on every PR via `db-compatibility` job (`scripts/ci/validate-migrations.ts`):
- Enforces `MONGO_MIGRATIONS.length >= 8` and strict `YYYYMMDD_NNN_slug` naming.
- Blocks duplicate migration versions and non-monotonic version ordering.
- Verifies executable `up()`, `down()`, descriptive metadata, and explicit `destructiveDown` boolean.
- Verifies `src/migrate.ts` preserves the `--confirm-destructive-rollback` safeguard.
- Verifies `NODE_ENV=production` fails fast on missing `MONGODB_URI`, `SESSION_SECRET`, `APP_URL`, or retired `DATABASE_URL`.

### Stage 2: Ephemeral Replica Set Idempotency (`mongo-integration` CI Job)
Runs on every PR against an isolated single-node **`mongo:8` replica set (`rs0`)** — **never live Atlas**:
1. Executes `npm run migrate` (applies `20261207_001` -> latest from empty DB).
2. Executes `npm run migrate` a **second time** (proves 100% idempotency).
3. Executes `npm run migrate:status` and confirms all 8 migrations report `applied: true`.
4. Runs `src/domain/mongoIntegration.test.ts` validating ACID multi-document transaction rollbacks, GridFS storage, `$jsonSchema` rejection, and `IXSCAN` index query plans.

### Stage 3: Controlled Backend Pre-Deploy / Operator Migration
Backend hosting release commands (`render.yaml` `preDeployCommand: npm run migrate:prod`, `fly.toml` `release_command`) or authorized maintainer runs execute `npm run migrate:status && npm run migrate:prod` before serving traffic. Ordinary GitHub Actions CI never accesses production Atlas credentials.

---

## 3. Expand-and-Contract Engineering Rules
1. **Never rename or delete existing applied migrations (`20261207_001`–`20261207_008`)** — existing Atlas clusters store SHA-256 checksums in `dormex_migrations`.
2. **All new migrations must be additive & idempotent** (`createIndex` safely handles existing identical specs, `updateMany` filters `{ field: { $exists: false } }`, `ensureCollectionWithSchema` runs `collMod` cleanly).
3. **Never drop populated collections or weaken `$jsonSchema` security constraints** without a multi-release deprecation window.
4. **Never pass production credentials to PR CI**: Pull Requests run exclusively against ephemeral CI containers.
