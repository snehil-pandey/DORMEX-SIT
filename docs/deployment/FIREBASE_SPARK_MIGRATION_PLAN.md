# DORMEX — Complete Firebase Migration Audit, Feasibility & Plan (Spark Plan Only)

> **Status**: Historical Audit & Planning Record. **No billing account has been created, no Blaze upgrade has been activated, no Firebase resources have been provisioned, no production data has been modified or deleted, and no external deployments have occurred.**
>
> **Superseded by Active Implementation (Firebase Spark + Vercel Functions + GitHub)**:
> - Firestore Security Rules: `firestore.rules` (replaces removed `deploy/firebase/firestore.rules.draft`)
> - RTDB Security Rules: `database.rules.json` (replaces removed `deploy/firebase/database.rules.json.draft`)
> - Firebase Project Config: `firebase.json` (replaces removed `deploy/firebase/firebase.json.draft`)
> - Vercel Serverless Trusted Layer: `api/*` and `src/server/*` (replaces removed `deploy/cloud-run/`)
> - Non-Destructive Migration Planner CLI: `scripts/migration/mongo-to-firebase-plan.ts`
> - Automated Concurrency & Load Benchmark: `src/domain/allocationLoadBenchmark.test.ts`

---

## Executive Summary & Spark Plan Feasibility Verdict

**Bottom Line: DORMEX CANNOT run its complete, security-invariant-preserving allocation system *exclusively* on the Firebase Spark plan ($0 / no billing account).**

A **static frontend + basic Auth + read-heavy Firestore/RTDB prototype** can operate on Spark, **but** DORMEX's non-negotiable domain and security invariants require **trusted server-side execution**, **binary object storage**, and **higher live connection concurrency** than Spark provides.

| Verdict Dimension | Status on Firebase Spark ($0, No Card) | Evidence / Reason |
| :--- | :--- | :--- |
| **Frontend SPA Hosting (Vite/React)** | **WORKS ON SPARK** | 10 GB storage, 360 MB/day egress, free SSL + custom domain CDN. |
| **Basic Email/Password + Google Auth** | **PARTIAL (NO ADMIN SDK)** | Works for login/signup (150 password-reset emails/day, 1,000 verification/day). **Phone/SMS requires Blaze.** Minting custom RBAC claims (`tenantId`, `accountCategory`, `canonicalRole`, `permissions[]`) **requires Admin SDK** (unavailable without a trusted server). |
| **Atomic 20 / 15 / 5 Allocation & Seat Claims** | **BLOCKED (TRUST BOUNDARY)** | Direct browser writes cannot be trusted to enforce priority windows, eligibility, cross-pool isolation (`GENERAL` vs `MERIT`), or idempotent capacity counters across multiple documents without server-side validation. |
| **Auto-Expiring Turns & Rolling Queue Refill** | **BLOCKED (NO CLOUD FUNCTIONS)** | Cloud Functions require **Blaze**. No server scheduler exists on Spark to run `WAITLIST_TURN_EXPIRY`, `POLICY_SCHEDULED_ACTIVATION`, `SESSION_CLEANUP`, `GITHUB_REQUEST_SYNC`, or `OPERATIONAL_MAINTENANCE`. |
| **Real-Time Multi-User Sync (Hostel Rush)** | **HARD CAP RISK (100 CONNS)** | RTDB Spark hard-caps **100 simultaneous connections** (cannot be raised without Blaze, which raises it to 200,000). A >100-student allocation rush drops connections. |
| **Firestore Read/Write Budget** | **TIGHT ON SPARK** | Standard Spark: **50k reads/day, 20k writes/day, 20k deletes/day, 1 GiB storage, 10 GiB/mo egress**. Multi-collection fan-out, audit appends, and active presence quickly exhaust 20k writes/day unless presence moves to RTDB. |
| **File Uploads (`MAX_UPLOAD_BYTES = 5 MiB`)** | **BLOCKED ON SPARK** | Cloud Storage for Firebase **requires Blaze** to create/access a default bucket on current projects. Storing 5 MiB PDFs/images as base64 in Firestore violates document limits (1 MiB) and ruins write quotas. |
| **Hash-Chained Audit Ledger & RBAC Studio** | **BLOCKED (NO SERVER)** | `appendAuditEvent`, `scrypt` credential imports, `84` registry-validated permissions across `3` namespaces, and GitHub App RS256 webhook verification (`X-Hub-Signature-256`) require trusted server code. |
| **307 Express API Endpoints** | **~55–65% SERVER-REQUIRED** | Simple tenant-scoped reads and bounded student submissions (e.g., complaints, notification read flag) fit Firestore Rules; multi-entity ACID workflows (CAD floor-plan publish, occupancy blocking, policy activation, provisioning, DB snapshots) **require a server runtime**. |

> **Recommended Honest Options**:
> 1. **Option A — True $0 Spark Scope Reduction (Frontend + Auth + Demo/Read-Only Showcase)**: Host the frontend on Firebase Hosting Spark; remove/disable server-authoritative allocation enforcement, scheduled turn expiry, GitHub webhooks, and 5 MiB binary uploads — *not recommended for real production hostel allocation*.
> 2. **Option B — Firebase Hosting + Firestore/RTDB + Separate Trusted Backend (Blaze OR Existing Cloud Run)**: Keep Firebase Spark Hosting for the UI if desired, and keep **one trusted server runtime** (either Firebase **Blaze** Cloud Functions/Cloud Storage with billing-alert budgets, **or** the hardened Google Cloud Run backend prepared in `deploy/cloud-run/`) to own atomic 20/15/5 allocation, custom claims, cron jobs, audit chaining, and file storage.

---

## 1. Verified Firebase Spark Plan Quotas

Verified against official Firebase documentation (`firebase.google.com/pricing` & product quota docs):

| Firebase Service | Spark Plan Limit (No Billing Account) | Key Operational Impact on DORMEX |
| :--- | :--- | :--- |
| **Firebase Hosting** | 10 GB storage, **360 MB/day** data transfer, SSL + custom domain | Comfortable for hashed Vite/React SPA bundles (`dist/`). Monitor burst downloads on allocation day. Executable uploads (`.exe`, `.apk`, etc.) blocked on newer Spark projects. |
| **Cloud Firestore (Standard)** | **50,000 reads/day**, **20,000 writes/day**, **20,000 deletes/day**, 1 GiB storage, 10 GiB/mo egress | No PITR, no TTL auto-delete, no managed backups (Blaze only). *(Note: AI Studio's internal Enterprise-edition provisioning gives 50k read units / 40k write units / 50k real-time update units per day.)* |
| **Realtime Database (RTDB)** | **100 simultaneous connections (hard cap)**, 1 GB storage, 10 GB/mo (~360 MB/day) download | Blaze raises connections to 200,000. On Spark, **101st open browser tab fails to connect** during allocation rush. |
| **Firebase Authentication** | Email/password, Google/OAuth, anonymous free (3,000 DAU if upgraded to Identity Platform); **150 reset emails/day**, **1,000 verify emails/day**, **5 email-links/day** | Phone/SMS auth **requires Blaze**. Bulk student password-reset onboarding exceeds 150/day without staging cohorts. |
| **Cloud Storage for Firebase** | **Unavailable without Blaze** (no default bucket creation on current projects) | Always-Free quota (`us-central1`, `us-east1`, `us-west1`) activates *only after* linking a billing account on Blaze. |
| **Cloud Functions for Firebase** | **Unavailable without Blaze** | Cannot deploy server-side triggers, callable allocation APIs, webhook receivers, or scheduled cron jobs on Spark. |

---

## 2. Existing Architecture & Dependency Audit

Inventory extracted directly from the repository (`snehil-pandey/DORMEX-SIT`):

| Layer | Current Implementation | Exact Count / Spec | Firebase Replacement | Migration Complexity |
| :--- | :--- | :--- | :--- | :--- |
| **Frontend SPA** | Vite 8 + React 19 + Tailwind CSS 4 | Currently on Vercel (`dormex-sit-five.vercel.app`) | **Firebase Hosting** CDN (`dist/`, SPA rewrite) | **Low** (static build + env vars) |
| **Database** | MongoDB Atlas (`dormex-cluster`) via `src/domain/mongoAdapter.ts` | **69 collections**, **8 monotonic migrations** (`20261207_001`–`008`), **70 indexes** | **60 Firestore** (`48` tenant + `12` platform) + **1 RTDB** + **3 Auth** + **4 Server-Only** + **1 Object Storage** | **High** (multi-doc invariants, denormalization, 1 MiB doc cap) |
| **HTTP API** | Express 4 across `server.ts` (77), `v1Routes.ts` (109), `platformControlPlaneRoutes.ts` (55), `policyRoutes.ts` (14), `governanceRoutes.ts` (52) | **307 routes** | Direct Firestore/RTDB SDK + Rules (~35–45%); **Server Functions / Backend** (~55–65%) | **Very High** (no Functions on Spark) |
| **Auth & Sessions** | `src/domain/sessionAuth.ts` (`scrypt` + 128-bit salt, `HttpOnly` signed cookie `dormex_session`, HMAC `X-CSRF-Token`, 5-attempt/5-min lockout) | **3 tiers** (`PLATFORM_STAFF`, `OFFICE_PERSONNEL`, `ORDINARY_USER`), **84 permission keys** (`30` + `46` + `8`), **0 billing keys** | **Firebase Authentication** + **Custom Claims** (requires Admin SDK to mint!) | **High** (Spark has no Admin SDK) |
| **Real-Time Sync** | `ws` v8 WebSocket upgrade (`/ws`) with `Origin` validation & backoff | **41 broadcast events** + `sync:init`, `sync:public`, `session:revoked` | **RTDB listeners** (presence, active turns, live counts) + **Firestore `onSnapshot`** (tenant docs) | **Medium–High** (100 RTDB conn cap on Spark) |
| **Background Jobs** | `src/domain/jobQueue.ts` + `src/worker.ts` + `src/cron.ts` | **5 job types** (`POLICY_SCHEDULED_ACTIVATION`, `SESSION_CLEANUP`, `WAITLIST_TURN_EXPIRY`, `GITHUB_REQUEST_SYNC`, `OPERATIONAL_MAINTENANCE`) | **Cloud Scheduler + Functions (Blaze)** — **NO Spark equivalent** | **Blocked on Spark** |
| **File Storage** | `src/domain/objectStorage.ts` (MongoDB / GridFS-capable) | `MAX_UPLOAD_BYTES = 5 MiB`; **6 MIME types**: `pdf`, `png`, `jpeg`, `webp`, `svg+xml`, `text/plain` | **Blaze Cloud Storage** or external object store (**NOT** base64 in Firestore) | **Blocked on Spark** |
| **Integrations** | `src/domain/githubIntegration.ts` (RS256 JWT App + HMAC webhook) & `@google/genai` | Server-side secrets only | Must stay on trusted server (never in browser SPA) | **Blocked on Spark** |

### Complete Disposition of the 41 Broadcast WebSocket Events

| Category | Current WS Events | Firebase Target Plane | Notes |
| :--- | :--- | :--- | :--- |
| **Allocation & Queue (5)** | `allocation:cycle_created`, `allocation:priority_window_toggled`, `allocation:queue_joined`, `allocation:rolling_refill`, `allocation:seat_confirmed` | **RTDB** `/livePools/{tenantId}/{poolId}` + **Firestore** `allocationCycles`, `waitingRoom` | Server writes atomic update to Firestore + lightweight delta to RTDB so clients do not re-read full collections. |
| **Collaboration Presence (1)** | `collaboration:presence_updated` | **RTDB** `/presence/{tenantId}/{scope}/{uid}` | Uses `onDisconnect().remove()`; prevents massive Firestore write-quota burn. |
| **Building & Floor Plan (5)** | `building:proposed`, `building:lifecycle_changed`, `floorplan:revision_saved`, `floorplan:revision_transitioned`, `floorplan:rollback_created` | **Firestore** `buildings`, `floorPlanRevisions` (`onSnapshot`) | Low write frequency; scoped to active tenant/editor view. |
| **Hierarchy & Governance (8)** | `hierarchy:revision_saved`, `hierarchy:revision_transitioned`, `governance:deputy_action_logged`, `governance:deputy_action_reviewed`, `governance:deputy_appointed`, `governance:staff_registered`, `governance:warden_appointed`, `governance:warden_revoked` | **Firestore** `hierarchyRevisions`, `deputyActions`, `users` | Staff-only listeners; mutations strictly server-side. |
| **Office & Student Ops (13)** | `office:clearance_issued`, `office:documents_verified`, `office:fee_recorded`, `office:key_updated`, `office:student_registered`, `operations:complaint_updated`, `operations:request_updated`, `operations:room_change_decided`, `student:application_submitted`, `student:complaint_submitted`, `student:document_uploaded`, `student:room_change_requested`, `branding:updated` | **Firestore** tenant subcollections (`onSnapshot`) | Student listens **only** to own `studentId` doc & own notifications/complaints. |
| **Config & Platform (9)** | `config:field_definition_updated`, `config:identifier_profile_updated`, `developer:github_updated`, `developer:storage_switched`, `platform_request:created`, `platform_request:updated`, `session:check`, `state:reset`, `state:updated` | **Firestore** `platform/*` + **RTDB** `/userSignals/{tenantId}/{uid}` | Revocation (`session:revoked`) handled via Auth token refresh / `userSignals`. |

---

## 3. Target Firebase Architecture Diagram (With Trust Boundary)

```mermaid
flowchart TB
  subgraph Client["Browser Client (Firebase Hosting CDN — Spark OK)"]
    UI["React 19 + Vite SPA<br/>(Immutable /assets/* + no-store index.html)"]
    FBAuthSDK["Firebase Auth SDK<br/>(ID Token + Custom Claims)"]
    FSClient["Firestore Client SDK<br/>(Scoped onSnapshot Listeners)"]
    RTDBClient["RTDB Client SDK<br/>(Presence + Live Pool Counters)"]
  end

  subgraph FirebaseSpark["Firebase Services (Spark Quotas Apply)"]
    Auth["Firebase Auth<br/>(Email/Password, Google)<br/>NO Phone SMS on Spark"]
    FS["Cloud Firestore<br/>(60 Mapped Collections)<br/>50k reads / 20k writes/day"]
    RTDB["Realtime Database<br/>(/livePools, /liveSeats, /presence)<br/>HARD CAP: 100 conns on Spark"]
    Rules["Firestore + RTDB<br/>Security Rules (DRAFT)"]
  end

  subgraph TrustBoundary["⚠ TRUSTED SERVER BOUNDARY — NOT AVAILABLE ON SPARK"]
    AdminSDK["Admin SDK / Backend Runtime<br/>(Blaze Cloud Functions OR Cloud Run)"]
    AllocTx["Atomic 20/15/5 Engine<br/>(Seat Claims, Priority Window, Idempotency)"]
    Scheduler["Scheduled Jobs (5 Types)<br/>(Turn Expiry, Refill, Policy Activation)"]
    Claims["Custom Claims Minter<br/>(3 Tiers / 84 Permissions)"]
    Audit["Hash-Chained Audit Ledger<br/>& GitHub Webhook HMAC"]
    ObjStore["5 MiB Object Storage<br/>(Blaze Cloud Storage or R2/External)"]
  end

  UI --> FBAuthSDK --> Auth
  UI --> FSClient --> Rules --> FS
  UI --> RTDBClient --> Rules --> RTDB
  UI -. "REQUIRED for safe allocation,<br/>claims, uploads & webhooks" .-> AdminSDK
  AdminSDK --> AllocTx --> FS
  AdminSDK --> AllocTx --> RTDB
  AdminSDK --> Scheduler --> AllocTx
  AdminSDK --> Claims --> Auth
  AdminSDK --> Audit --> FS
  AdminSDK --> ObjStore

  style TrustBoundary fill:#fff4e6,stroke:#d97706,stroke-width:2px,stroke-dasharray: 5 5
```

---

## 4. MongoDB-to-Firestore & RTDB Schema Mapping (All 69 Collections)

To minimize read amplification, avoid single hot-document contention, and guarantee tenant isolation, every tenant-scoped collection sits under `tenants/{tenantId}/...`. All original domain IDs, `tenantId`, timestamps, statuses, and relationships are preserved.

### 4.1 Summary by Target Plane (`69` Collections Total)

| Target Plane | Count | Exact Mapping Policy |
| :--- | :---: | :--- |
| **Firestore — Tenant-Scoped** | **48** | `tenants/{tenantId}/{collection}/{id}` — rules check `request.auth.token.tenantId == tenantId`. |
| **Firestore — Platform-Scoped** | **12** | `platform/{domain}/{collection}/{id}` (and `tenants/{tenantId}` for `dormex_institutions`). `PLATFORM_STAFF` only. |
| **RTDB — Live State** | **1** | `dormex_active_editors` → `/presence/{tenantId}/{scope}/{uid}` with `onDisconnect()`. |
| **Firebase Auth Only** | **3** | `dormex_user_credentials`, `dormex_sessions`, `dormex_password_recovery_tokens` — **never copied to Firestore**. |
| **Server-Only (Blocked on Spark)** | **4** | `dormex_auth_rate_limits`, `dormex_background_jobs`, `dormex_distributed_locks`, `dormex_github_webhook_events`. |
| **External Object Storage** | **1** | `dormex_stored_files` — metadata pointer only in Firestore; binaries require Blaze Storage or external S3-compatible store. |

### 4.2 High-Contention Hot-Document Avoidance & Required Composite Indexes

- **Never** store an entire tenant's waiting room or all seats inside one document (1 MiB cap + 1 write/sec contention ceiling).
- Store **one document per seat** (`tenants/{tenantId}/seats/{seatId}`), **one per waiting room entry** (`tenants/{tenantId}/waitingRoom/{entryId}`), and **mirror lightweight summary counters** into RTDB (`/livePools/{tenantId}/{poolId}` and `/liveSeats/{tenantId}/{buildingId}`) for fast listener fan-out without burning Firestore reads.
- **Required Composite Indexes** (Firestore):
  1. `waitingRoom`: `(cycleId ASC, poolCode ASC, status ASC, deterministicRankScore DESC, joinedAt ASC)` — queue ordering & rolling refill.
  2. `waitingRoom`: `(status ASC, turnExpiresAt ASC)` — expiry sweep.
  3. `seats`: `(buildingId ASC, status ASC, roomId ASC)` — available seat picker.
  4. `students`: `(tenantId ASC, applicationStatus ASC, documentsVerified ASC, isEligibleForAllocation ASC)` — eligibility queue check.
  5. `students`: `(academicYear ASC, assignedPriorityRank ASC)` — merit/priority views.
  6. `auditEvents`: `(category ASC, sequenceNumber DESC)` — immutable ledger pagination.
  7. `penaltyCases`: `(studentId ASC, status ASC, createdAt DESC)` — disciplinary review.
  8. `notifications`: `(recipientStudentId ASC, read ASC, createdAt DESC)` — unread inbox.

*(Full 69-collection programmatic mapping lives in `scripts/migration/mongo-to-firebase-plan.ts` and can be printed offline via `npx tsx scripts/migration/mongo-to-firebase-plan.ts --dry-run`.)*

---

## 5. Non-Destructive Data Migration & Verification Plan

Run via `scripts/migration/mongo-to-firebase-plan.ts` — **read-only toward MongoDB, never deletes source data**:

1. **Dry-run schema & collection check (offline)**:
   ```bash
   npx tsx scripts/migration/mongo-to-firebase-plan.ts --dry-run
   ```
   Verified output: `69` collections mapped, `5` sensitive collections automatically excluded from client-portable JSON exports (`dormex_user_credentials`, `dormex_sessions`, `dormex_password_recovery_tokens`, `dormex_auth_rate_limits`, `dormex_github_webhook_events`).
2. **Read-only JSON export (only after user supplies approval + `MONGODB_URI`)**:
   ```bash
   MONGODB_URI="<read-only-uri>" npx tsx scripts/migration/mongo-to-firebase-plan.ts --export-json ./tmp-firebase-export
   ```
   Strips BSON `_id` internals, preserves domain `id`/`tenantId`, writes `_migration_manifest.json` with record counts.
3. **Document-size & base64 validation gate**:
   ```bash
   npx tsx scripts/migration/mongo-to-firebase-plan.ts --validate-export ./tmp-firebase-export
   ```
   Fails if any document exceeds `900 KiB` (safety margin under Firestore's `1 MiB` limit) or embeds a `>16 KiB` base64 binary payload.
4. **Idempotent batch import (future phase — requires explicit approval & Admin SDK)**:
   Import in deterministic dependency order (`tenants` → `campuses/orgUnits/buildings/floors/rooms/seats` → `5 graphs` → `roles/users` → `students/cycles/pools/waitingRoom` → `auditEvents` → `policies/revisions`), using domain `id` as the Firestore document key so retries are safely idempotent.
5. **Dual-read parity check & rollback**:
   Compare document counts per collection, cycle admission counters (`total === standard + priority <= 20`), seat occupancy counts, and audit chain head hashes against `_migration_manifest.json`. Keep MongoDB Atlas completely intact until parity passes and cutover is explicitly approved.

---

## 6. Security Rules Design (Draft Reference — NOT Deployed)

Full draft rules are stored at:
- **`deploy/firebase/firestore.rules.draft`**
- **`deploy/firebase/database.rules.json.draft`**

Key security guarantees enforced in the drafts:
- **Deny by default** (`allow read, write: if false;` on root match in both Firestore and RTDB).
- **Strict tenant & tier isolation** via server-issued Auth custom claims (`accountCategory`, `tenantId`, `canonicalRole`, `studentId`, `permissions[]`).
- **Students cannot forge privileges**: direct writes are **blocked** on `seats`, `allocationCycles`, `allocationPools`, `waitingRoom`, `allocationDecisions`, `penaltyCases`, `roles`, `users`, `auditEvents`, and `platform/*`.
- **Self-scoped student updates only**: students may update *only* `['wishlistRoomNumbers', 'invitedRoommateStudentId', 'preferredPool']` on their own `students/{studentId}` doc — rules explicitly verify `isEligibleForAllocation`, `assignedPriorityRank`, `quotaCategory`, `allocatedSeatId`, `documentsVerified`, and `applicationStatus` remain unchanged.
- **Bounded complaint creation**: `status == 'OPEN'`, description string `1..2000` chars, owned by caller's `studentId`.
- **RTDB presence**: only `OFFICE_PERSONNEL` within the matching `tenantId` may write `/presence/{tenantId}/{scope}/{uid}`, validated with `updatedAt == now` server timestamp and `displayName <= 120` chars.

---

## 7. Caching Strategy & Connection Optimization

Draft Hosting headers in `deploy/firebase/firebase.json.draft`:
- `/assets/**` (Vite content-hashed JS/CSS): `Cache-Control: public, max-age=31536000, immutable` — cuts repeated egress sharply on the 360 MB/day Spark Hosting budget.
- `/index.html`: `Cache-Control: no-store, no-cache, must-revalidate` — ensures instant rollouts and prevents stale SPA shell references.
- Static media (`png/jpg/jpeg/webp/svg/ico/woff2`): `Cache-Control: public, max-age=604800`.
- **Live allocation state**: **Never CDN-cached.** Read through real-time listeners scoped strictly to the active `cycleId`/`poolCode`/`studentId`, and disconnect RTDB listeners on backgrounded/completed tabs to stay under Spark's 100 concurrent connection ceiling.

---

## 8. File Storage Evaluation (5 MiB Uploads Without Blaze)

DORMEX currently allows up to **`5 MiB`** per file (`application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`, `text/plain`).

| Option | Requires Billing Card? | Verdict for DORMEX |
| :--- | :---: | :--- |
| **Cloud Storage for Firebase** | **YES (Blaze)** | Best native integration (Security Rules + signed URLs), but **unavailable on Spark without a billing account**. |
| **Base64 inside Firestore docs** | No | **REJECTED.** Exceeds 1 MiB Firestore document cap, burns 20k writes/day, bloats 1 GiB storage. |
| **Cloudflare R2 Free Tier** | **Often requires card verification** | 10 GB storage, zero egress — only suitable if user approves external provider & verification. |
| **Google Drive OAuth (user-owned)** | No | Zero storage cost, but changes UX (files live in uploader's Drive rather than institutional vault). |
| **Defer binary uploads / external vault** | No | Only truly $0 Spark-compatible option if zero billing account anywhere is strictly required. |

---

## 9. Real Automated Allocation Concurrency & Load Test Results

All **12** mandatory scenarios were executed against DORMEX's **real** domain engine (`src/domain/engine.ts` + `src/domain/policyEngine.ts`) and `DurableTransactionalRepository` in an isolated temporary directory (`npx tsx --test src/domain/allocationLoadBenchmark.test.ts`). **Zero production/Atlas data was touched.**

> **Environment Note**: Firebase Local Emulator Suite (`firebase-tools`) is **not installed** in this container and no live Firebase project has been provisioned. These measurements reflect the **exact DORMEX transactional engine baseline** running locally on Node.js (`6/6` suites passed, `0` invariant violations). Firebase Firestore/RTDB end-to-end latencies will additionally include network RTT (~50–250 ms per transaction) plus Firestore optimistic-concurrency retries under hot-seat contention.

### 9.1 Functional Correctness Matrix (All 12 Scenarios)

| # | Scenario | Result | Key Assertion Verified |
| :-: | :--- | :---: | :--- |
| 1 | 20-person cycle limit | **PASS** | `totalAdmittedCount === 20`, `totalRemaining === 0`, no extra active turns |
| 2 | 15 standard + 5 reserved priority protection | **PASS** | 18 standard contenders stop at `15`; `priorityReservedRemaining === 5` |
| 3 | Reserved release on priority-window close | **PASS** | Unused 5 released to standard pool; total cap never exceeds `20` |
| 4 | Simultaneous queue entry requests | **PASS** | 50/100/200 parallel joins completed with `0` errors |
| 5 | Simultaneous seat claims (no double allocation) | **PASS** | **20 contenders racing 1 seat → `1` success, `19` rejected** |
| 6 | Duplicate submissions (idempotency) | **PASS** | Duplicate queue join rejected (`DUPLICATE_QUEUE_ENTRY`); retry returns `idempotentReplay: true` |
| 7 | Turn expiration & auto-advancement | **PASS** | Expired claim rejected (`TURN_EXPIRED`); next candidate promoted automatically |
| 8 | Penalty application due-process workflow | **PASS** | `proposePenaltyCase` (`PENDING_APPROVAL`) → Chief Warden `decidePenaltyCase` (`ACTIVE`) |
| 9 | Cancellation & rolling refill | **PASS** | `WITHDRAWN` active turn triggers `runRollingRefillForPool` promotion |
| 10 | `GENERAL` vs `MERIT` pool isolation | **PASS** | Cross-pool confirmation rejected; separate active turns preserved |
| 11 | Reconnection & stale client conflict | **PASS** | Stale seat view rejected (`no longer available`) |
| 12 | Multi-session shared state consistency | **PASS** | Versioned repository snapshots stay consistent across parallel sessions |

### 9.2 Measured Latency Percentiles, Throughput & Error Rates

| Benchmark Run | Operation | Ops | Total Elapsed | Throughput | **p50** | **p95** | **p99** | Min / Max | Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Seat-Claim Race (20→1)** | 20 parallel claims on 1 seat | 20 | 53.00 ms | **377.4 ops/s** | 29.03 ms | 52.49 ms | 52.51 ms | 8.90 / 52.51 ms | 19 expected rejects, 0 double-allocs |
| **Seat-Claim Race (20→1)** | 50 parallel queue joins | 50 | 305.62 ms | **163.6 ops/s** | 143.16 ms | 294.77 ms | 304.52 ms | 14.24 / 304.52 ms | 0 |
| **50 Contenders** | Parallel queue join | 50 | 261.65 ms | **191.1 ops/s** | 120.53 ms | 253.15 ms | 261.00 ms | 6.59 / 261.00 ms | **0** |
| **50 Contenders** | 20-seat burst confirm | 20 | 216.18 ms | **92.5 ops/s** | 6.08 ms | 20.51 ms | 41.92 ms | 5.38 / 41.92 ms | **0** (`5` pri + `15` std) |
| **100 Contenders** | Parallel queue join | 100 | 769.08 ms | **130.0 ops/s** | 371.94 ms | 729.98 ms | 762.53 ms | 10.07 / 767.86 ms | **0** |
| **100 Contenders** | 20-seat burst confirm | 20 | 234.92 ms | **85.1 ops/s** | 8.55 ms | 10.33 ms | 10.73 ms | 7.91 / 10.73 ms | **0** (`5` pri + `15` std) |
| **200 Contenders** | Parallel queue join | 200 | 2255.16 ms | **88.7 ops/s** | 1008.48 ms | 2115.32 ms | 2231.23 ms | 12.03 / 2253.68 ms | **0** |
| **200 Contenders** | 20-seat burst confirm | 20 | 375.82 ms | **53.2 ops/s** | 13.62 ms | 19.12 ms | 22.67 ms | 12.34 / 22.67 ms | **0** (`5` pri + `15` std) |

---

## 10. Firebase Console Setup Steps (Spark Plan Only — When Approved)

Do **not** execute until you explicitly approve the chosen architecture (Spark-reduced vs. Hybrid Firebase + Server):

1. Open [Firebase Console](https://console.firebase.google.com/) → **Create a project** (keep default **Spark** plan; **do not** click "Upgrade" or attach a billing account).
2. Under **Build → Authentication → Get started**: enable **Email/Password** (and optionally **Google**). Leave **Phone/SMS** disabled (requires Blaze).
3. Under **Build → Firestore Database → Create database**: choose **Production mode** (never test mode) and pick a single region closest to users (e.g., `asia-south1`).
4. Under **Build → Realtime Database → Create database**: start in **Locked mode** (same region if available).
5. Under **Project settings → General → Your apps → Web (`</>`)**: register `dormex-web`, enable **Firebase Hosting**, and copy **only** the public web config values (`VITE_FIREBASE_*`).
6. **Do NOT** enable Cloud Storage or Cloud Functions if strictly avoiding Blaze/billing.
7. Paste `deploy/firebase/firestore.rules.draft` and `deploy/firebase/database.rules.json.draft` into Rules tabs **only after** custom-claims minting is wired.

---

## 11. Environment Variables Matrix

| Variable | Exposure | Required For |
| :--- | :--- | :--- |
| `VITE_FIREBASE_API_KEY` | Public client bundle | Firebase Web SDK init (protected by Security Rules + authorized domains) |
| `VITE_FIREBASE_AUTH_DOMAIN` | Public client bundle | Firebase Auth sign-in |
| `VITE_FIREBASE_PROJECT_ID` | Public client bundle | Firestore / Hosting target project |
| `VITE_FIREBASE_DATABASE_URL` | Public client bundle | Realtime Database client SDK |
| `VITE_FIREBASE_APP_ID` | Public client bundle | Firebase Web App identifier |
| `FIREBASE_ADMIN_CREDENTIALS` | **Server-only secret — NEVER in `VITE_*` or Git** | Future trusted backend / Admin SDK custom claims, atomic allocation & import |
| `MONGODB_URI` | **Server-only secret (temporary during migration)** | Read-only export via `scripts/migration/mongo-to-firebase-plan.ts --export-json` |

---

## 12. Firebase Hosting Deployment Steps (Spark — Post-Migration Only)

```bash
# 1. Build production SPA
npm run build

# 2. Copy reviewed draft config to repo root (only when ready to deploy)
cp deploy/firebase/firebase.json.draft firebase.json

# 3. Authenticate & select your Spark project
npx firebase-tools login
npx firebase-tools use <your-firebase-project-id>

# 4. Deploy static frontend ONLY (does not require Blaze or Cloud Functions)
npx firebase-tools deploy --only hosting
```

---

## 13. Obsolete Files & Dependencies to Remove *ONLY AFTER* Verified Cutover

**Do NOT remove any of these today.** Only delete after full dual-read parity, live cutover verification, and rollback window expiry:

- **MongoDB / Legacy Hosting Configs** (only if completely retiring backend): `render.yaml`, `fly.toml`, `railway.json`, `Dockerfile`, `deploy/cloud-run/*` (keep `deploy/cloud-run/*` if choosing Hybrid Cloud Run + Firebase!).
- **NPM Packages** (post-cutover): `mongodb`, `pg`, `@types/pg`, `ws`, `@types/ws` (keep Express/server deps if retaining trusted backend).
- **Documentation**: Keep GitHub Pages docs (`docs/`, `mkdocs.yml`, `.github/workflows/deploy-docs.yml`) completely independent — never delete or couple to Firebase Hosting.
