# Database Architecture & Persistence Guide

DORMEX uses a **dual-database Firebase architecture** in production alongside an isolated **local transactional adapter** for development and automated testing:

- **Cloud Firestore (`firestore.rules`, `firestore.indexes.json`)**: Authoritative operational application records (institutions, users, roles, buildings, rooms, seats, students, allocation cycles, policies, complaints, audit logs).
- **Firebase Realtime Database (`database.rules.json`)**: Low-latency live state only — `livePools`, `liveSeats`, `presence`, and `userSignals`. Never used to replace Firestore as the primary database.
- **Firebase Authentication**: User identity, tokens, and session integration.

> **Do Not Migrate or Mix Responsibilities**: Application records remain in Cloud Firestore; Realtime Database is strictly limited to live state and presence.

For deeper specifications, see:
- [Data Architecture & 20/15/5 Policy](DATA_ARCHITECTURE.md)
- [Data Model](architecture/DATA_MODEL.md)
- [Database Seeding (SIT 300-Student Synthetic Dataset)](DATABASE_SEEDING.md)
- [Database Operations Runbook](architecture/DATABASE_OPERATIONS_RUNBOOK.md) *(contains historical notes)*

---

## 1. Storage Layers & Security Boundaries

| Layer | Purpose | Client Access Rule | Production Allowed? |
| :--- | :--- | :--- | :---: |
| **Cloud Firestore** | Authoritative tenant & platform records | Deny-by-default (`firestore.rules`); privileged writes restricted to trusted backend (Admin SDK) | **Yes** |
| **Firebase Realtime Database** | Live pools, seats, presence, user signals | Deny-by-default (`database.rules.json`); strict field/type/length/timestamp/UID validation; read-only authoritative live state | **Yes** |
| **Local Transactional (`local_transactional`)** | Express local dev & isolated automated tests (`os.tmpdir()`) | Mutex-serialized ACID snapshots with rollback | **No** (dev/test only) |
| **Portable JSON (`json`)** | Redacted backup, dry-run validation, interchange | N/A | **No** |

---

## 2. Five Separated Relationship Graphs

```mermaid
flowchart LR
    G1["1. Physical Containment: Campus -> Building -> Floor -> Room -> Seat"]
    G2["2. Org Membership: Institution -> Unit -> User / Student"]
    G3["3. Reporting: Deputy Warden -> Warden -> Chief Warden"]
    G4["4. Authority Scope: Principal -> Role -> Scope Target"]
    G5["5. Occupancy: Student -> Allocation -> Seat"]
```

All five graphs remain separated so structural floor-plan edits, staff re-assignments, and student allocations never conflate or corrupt each other.

---

## 3. Protected Security & Audit Ledgers

The **Database Admin Center** (`/dev/database`, `src/domain/databaseAdminEngine.ts`) enforces:

- Granular `platform.database.*` permissions for every action.
- Automatic redaction of credentials, password hashes, tokens, and session secrets.
- Immutable protection (`403 PROTECTED_LEDGER_IMMUTABLE`) on audit logs, snapshots, schema metadata, credential records, sessions, recovery tokens, and rate-limit tables.
- Active occupancy protection (`409 ACTIVE_OCCUPANCY_CONFLICT`) blocking deletions of occupied rooms, seats, or buildings.
- Mandatory audit reasons and SHA-256 verified pre-restore safeguard checkpoints.

---

## 4. Historical Migration Reference

Earlier versions of DORMEX targeted MongoDB Atlas (`MONGODB_URI`) and GridFS. Those providers are **not** part of the active Firebase + Vercel architecture. Historical schema/migration notes in [`DATABASE_MIGRATION_PIPELINE.md`](DATABASE_MIGRATION_PIPELINE.md) and [`DATABASE_AUDIT.md`](DATABASE_AUDIT.md) are preserved for repository history only.
