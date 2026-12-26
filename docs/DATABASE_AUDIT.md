# Database Audit

**Firebase Project:** `dormex-sit`  
**Realtime Database URL:** `https://dormex-sit-default-rtdb.firebaseio.com`  
**Firestore Config:** `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `firebase-blueprint.json`

## 1. Firestore Schema & Rules Summary (`firestore.rules`)

Default posture: `match /{document=**} { allow read, write: if false; }` (fail closed).

| Path Pattern | Read Access | Write Access | Key Constraints |
| --- | --- | --- | --- |
| `/platform/{doc=**}` | `PLATFORM_STAFF` (`tenantId == '__PLATFORM__'`) | Denied (server only) | Strictly isolated control plane |
| `/tenants/{tenantId}` | Same tenant or `PLATFORM_STAFF` | Denied | Tenant-bound |
| `/tenants/{tenantId}/students/{studentId}` | Self (`ORDINARY_USER` + matching `studentId` claim) or office staff | Self-update only on `wishlistRoomNumbers`, `invitedRoommateStudentId`, `preferredPool` | Eligibility, priority rank, quota, allocated seat, and status remain immutable to clients |
| `/tenants/{tenantId}/buildings, floors, rooms, seats, allocationCycles, allocationPools` | Same tenant | Denied (server only) | Prevents double-booking and unauthorized mutations |
| `/tenants/{tenantId}/waitingRoom/{entryId}` | Office staff or owning student | Denied (server only) | Server-authoritative queue |
| `/tenants/{tenantId}/allocationDecisions/{id}` | Office staff | Denied (server only) | Protected decision record |
| `/tenants/{tenantId}/penaltyCases/{id}` | Office staff or owning student | Denied (server only) | Due-process protected |
| `/tenants/{tenantId}/complaints/{id}` | Office staff or owning student | Create only by owning student with `status == 'OPEN'` | Strict `hasAll`/`hasOnly` keys, bounded `id`, `category` (2..60), `title` (3..140), `description` (5..2000), `createdAt` (10..40) |
| `/tenants/{tenantId}/auditEvents/{seq}` & `auditMeta/{docId}` | Chief Warden or permitted `PLATFORM_STAFF` | Denied (server only) | Immutable hash-chained audit ledger |
| `/tenants/{tenantId}/users/{uid}` & `roles/{id}` | Scoped self/office staff | Denied (server only) | Authority graph protection |
| `/tenants/{tenantId}/notifications/{id}` | Office staff or recipient student | Recipient may toggle `read` (bool) only | No client create/delete |

## 2. Realtime Database Schema & Rules Summary (`database.rules.json`)

Default posture: `.read: false`, `.write: false`.

| Path Pattern | Read Access | Write Access | Validation |
| --- | --- | --- | --- |
| `livePools/$tenantId/$poolId` | Same tenant | `false` (server only) | Read-only live counters |
| `liveSeats/$tenantId/$buildingId` | Same tenant | `false` (server only) | Read-only seat status feed |
| `presence/$tenantId/$scope/$uid` | Same tenant `OFFICE_PERSONNEL` | Same tenant, same `$uid`, `OFFICE_PERSONNEL` | Requires `displayName` (string 1..120), `updatedAt == now`, rejects extra keys via `"$other": { ".validate": false }` |
| `userSignals/$tenantId/$uid` | Same tenant, same `$uid` | `false` (server only) | Scoped client refresh signals |

## 3. Rules Hardening Applied in This Audit

- Added `"$other": { ".validate": false }` and child field validators to RTDB `presence/$tenantId/$scope/$uid`.
- Added `isBoundedString` checks for optional `id` (1..128) and `category` (2..60) on Firestore `complaints` creation.
- Documented CEL limitation in `firestore.rules` `isValidStringList` (checks list size and first item only; server-side validation enforces all array elements).

## 4. Live Database Inspection Status

Direct read/write inspection of live `dormex-sit` Firestore and RTDB instances was **blocked** in this workspace due to missing Firebase Admin service-account credentials. Existing live record counts must be verified from a credentialed operator shell or Firebase Console.
