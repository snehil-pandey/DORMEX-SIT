# Database Architecture & Persistence Guide

**MongoDB Atlas (`MONGODB_URI`)** is the sole authoritative operational database in staging and production (legacy `DATABASE_URL` / PostgreSQL references are retired). File attachments use **MongoDB GridFS (`dormex_files`)** by default or an optional S3-compatible object store (`OBJECT_STORAGE_*`).

For deeper specifications, see:
- [Data Architecture & 20/15/5 Policy](DATA_ARCHITECTURE.md)
- [Database Migration Pipeline](DATABASE_MIGRATION_PIPELINE.md)
- [Data Model](architecture/DATA_MODEL.md)
- [Database Operations Runbook](architecture/DATABASE_OPERATIONS_RUNBOOK.md)

---

## 1. Storage Adapters & Capability Guarantees

| Adapter | ACID Transactions | Concurrent Seat Locking | Production Allowed? | Notes |
| :--- | :---: | :---: | :---: | :--- |
| **MongoDB Atlas (`mongodb`)** | Yes (replica set) | Yes | **Yes** | Authoritative production & staging database, shared sessions, GridFS, distributed locks. |
| **Local Transactional (`local_transactional`)** | Yes (process mutex) | Dev only | **No** | Ephemeral/local development & isolated CI tests (`os.tmpdir()`). Refused in staging/production. |
| **Portable JSON (`json`)** | No | No | **No** | Redacted backup, dry-run validation, and interchange only. |

---

## 2. Schema Migrations (`8` Applied)

Migrations are monotonic, idempotent, and guarded by a distributed lock (`dormex_schema_migration_lock`):

1. `20261207_001_core_identity_tenants_and_schemas`
2. `20261207_002_configurable_hierarchy_and_five_graphs`
3. `20261207_003_auth_sessions_rate_limits_recovery`
4. `20261207_004_governance_audit_jobs_files_and_ops`
5. `20261207_005_extended_collection_validators`
6. `20261207_006_configurable_institutional_data_foundation`
7. `20261207_007_platform_control_plane_and_role_sync`
8. `20261207_008_three_tier_identity_and_db_admin`

```bash
npm run migrate:status   # Inspect applied vs pending migrations
npm run migrate          # Apply migrations locally
npm run migrate:prod     # Apply migrations using compiled dist-server/migrate.mjs
```

---

## 3. Collection Catalog & Protected Ledgers

The **Database Admin Center** (`/dev/database`, `src/domain/databaseAdminEngine.ts`) catalogs **39 collections** grouped by module:

- **Institutions & Hierarchy**: `dormex_institutions`, `dormex_campuses`, `dormex_org_units`
- **Identity & Authority**: `dormex_users`, `dormex_roles`, `dormex_authority_assignments`, `dormex_temporary_delegations`
- **Accommodations & Allocations**: `dormex_buildings`, `dormex_floors`, `dormex_rooms`, `dormex_seats`, `dormex_occupancy_edges`, `dormex_students`, `dormex_allocation_cycles`, `dormex_allocation_pools`, `dormex_waiting_room_entries`, `dormex_allocation_rounds`, `dormex_allocation_decisions`
- **Registrations & Operations**: `dormex_policy_versions`, `dormex_complaints`, `dormex_room_changes`, `dormex_notifications`, `dormex_stored_files`
- **Platform & Control Plane**: `dormex_platform_operators`, `dormex_platform_approvals`, `dormex_provisioning_runs`, `dormex_platform_feature_flags`, `dormex_institution_access_requests`, `dormex_support_access_grants`, `dormex_background_jobs`
- **Protected Security & Audit Ledgers** (direct mutations blocked with `403 PROTECTED_LEDGER_IMMUTABLE`): `dormex_db_snapshots`, `dormex_audit_events`, `dormex_audit_chain_heads`, `dormex_schema_migrations`, `dormex_user_credentials`, `dormex_sessions`, `dormex_developer_principals`, `dormex_password_recovery_tokens`, `dormex_auth_rate_limits`

> **Production Audit Hardening**: Application-level writes enforce append-only SHA-256 hash chaining. Strict database-level write-once immutability additionally requires restricting the MongoDB Atlas operational user to insert/read-only on `dormex_audit_events`.

---

## 4. Five Separated Relationship Graphs

```mermaid
flowchart LR
    G1["1. Physical Containment: Campus -> Building -> Floor -> Room -> Seat"]
    G2["2. Org Membership: Institution -> Unit -> User / Student"]
    G3["3. Reporting: Deputy Warden -> Warden -> Chief Warden"]
    G4["4. Authority Scope: Principal -> Role -> Scope Target"]
    G5["5. Occupancy: Student -> Allocation -> Seat"]
```

All five graphs live in separate collections so structural floor-plan edits, staff re-assignments, and student allocations never conflate or corrupt each other.
