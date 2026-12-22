# DORMEX Database Operations Runbook (`/dev/database`)

## 1. Purpose & Trust Boundary
The **Database Administration Center** (`/dev/database`, backed by `src/domain/databaseAdminEngine.ts` and `src/server/databaseAdminRoutes.ts`) exposes operational inspection, safe document lifecycle management, index management, integrity verification, controlled slice import/export, and SHA-256 verified application snapshots exclusively to authenticated `PLATFORM_STAFF` sessions inside the `__PLATFORM__` boundary.

## 2. Granular RBAC Permission Keys
Every endpoint enforces both `requirePlatformDeveloperSession` and `requirePlatformPermission(...)`:
- `platform.database.overview.read` — Cluster health, pool utilization, stats, migrations (`20261207_001`–`20261207_008`), GridFS summary, and 39 cataloged collections.
- `platform.database.documents.read` — Redacted collection browsing & single-document inspection.
- `platform.database.documents.create` / `.update` / `.delete` — Audited document CRUD with mandatory reason (`min 5 chars`).
- `platform.database.query.execute` / `platform.database.aggregate.execute` — Structured condition builder and read-only allowlisted aggregation pipeline (`$match`, `$project`, `$sort`, `$group`, `$count`, `$limit`; capped at 8 stages and 200 rows).
- `platform.database.integrity.read` — Referential integrity and uniqueness anomaly scanner.
- `platform.database.indexes.manage` — Safe single-field index creation on non-ledger collections.
- `platform.database.maintenance.execute` — Controlled stale-editor pruning and collection `$jsonSchema` validator reconciliation.
- `platform.database.export.execute` / `platform.database.import.execute` — Scoped JSON/CSV slice export and two-step preview -> validated execute import.
- `platform.database.backup.create` / `platform.database.restore.execute` — Application-level verified snapshot creation, diff preview, and `"CONFIRM_RESTORE"` safeguarded restore.

## 3. Immutable Safeguards & Redaction
1. **Zero Secret Exposure**: `passwordSaltHex`, `passwordHashHex`, `sessionId`, `csrfToken`, `tokenHashHex`, and `rateKey` are strictly stripped to `"[REDACTED]"` or `null` in all explorer, query, aggregation, and export responses. Connection strings (`MONGODB_URI`) are never returned.
2. **Protected Security & Audit Ledgers**: `dormex_audit_events`, `dormex_migrations`, `dormex_user_credentials`, `dormex_sessions`, `dormex_developer_principals`, `dormex_password_recovery_tokens`, and `dormex_auth_rate_limits` are read-only (`mutable: false`, HTTP `403 PROTECTED_LEDGER_IMMUTABLE`).
3. **Active Occupancy & Owner Protection**:
   - Deleting an `OCCUPIED` seat, room with occupied seats, or building with occupied seats returns `409 ACTIVE_OCCUPANCY_CONFLICT`.
   - Deleting `PLATFORM_OWNER` returns `403 LAST_OWNER_PROTECTED`.
   - Mutating `tenantId` on an existing document returns `403 CROSS_TENANT_MOVE_FORBIDDEN`.
4. **NoSQL Injection Prevention**: `rejectNoSqlInjectionMiddleware` rejects `$`-prefixed keys, dotted keys, and prototype keys across `/api/*`; `database/aggregate` only permits `body.pipeline` to pass into strict stage allowlisting where `$where`, `$function`, `$accumulator`, `$expr`, `$jsonSchema`, `$out`, `$merge`, `$lookup`, and `$unionWith` return `403 UNSAFE_AGGREGATION_STAGE`.

## 4. Application Snapshots vs. Atlas PITR
- **Cluster-Level Point-In-Time Recovery (PITR)** and continuous oplog backups live exclusively in **MongoDB Atlas Cloud Backup** infrastructure.
- **Application Verified Snapshots** (`dormex_snapshots` / `state.dbSnapshots`) capture consistent domain collections with SHA-256 verification checksums. Restoring a snapshot requires:
  1. `POST /database/snapshots/:id/restore-preview` (verifies SHA-256 checksum and prints collection delta).
  2. Automatic creation of a `snap_safeguard_*` checkpoint of current live state before applying snapshot documents.
  3. Explicit `"CONFIRM_RESTORE"` confirmation token and audit reason.
