# Forensic Product Audit, Requirements Reconstruction & Architectural Verification Report

## 1. Executive Summary
This forensic audit inspected the repository (`src/`, `server.ts`, `src/domain/`, `src/components/`, and `docs/`) against the canonical DORMEX institutional specification and the five mandatory architectural additions.

- **Governing Architectural Principle**: *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*
- **Core Audit Outcome**:
  1. Replaced transient/in-memory assumptions with a modular `PlatformRepository` interface and `DurableTransactionalRepository` (`src/domain/repository.ts`) featuring explicit capability detection, mutex-serialized ACID transactions, mid-transaction atomic rollback, referential integrity checks, and versioned reversible migrations.
  2. Replaced client-side persona switching and `actorUserId` payload trust with `InstitutionalAuthService` (`src/domain/sessionAuth.ts`), delivering server-managed 256-bit `HttpOnly; SameSite=Lax` cookie sessions, session-bound 256-bit `X-CSRF-Token` enforcement, live revocation checks on every HTTP/WebSocket frame, and controlled runtime evaluation credential provisioning using `crypto.scryptSync`.
  3. Implemented the full Transactional Publishing Workflow (`DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED`, plus `REJECTED`, `WITHDRAWN`, and forward-only rollback revisions) for both Floor Plans and Organizational Hierarchy/Roles (`src/domain/revisionEngine.ts`).
  4. Added active allocation protection (`AllocationImpactItem` & `AllocationConflictResolution`) so structural changes cannot orphan occupied student beds or active staff reporting chains.
  5. Separated institutional relationships into five explicit graph collections: Physical Containment, Organizational Membership, Reporting Relationships, Authority & Permission Scopes, and Resource Occupancy.

---

## 2. Reconstructed Product Charter & Domain Model
The platform is a **configurable, white-label, multi-tenant institutional accommodation and hostel operations platform** (`internalPlatformId: platform_core_accomm_v1`).
- **Three-Layer Identity Separation**:
  1. **Internal Technical Identity**: Immutable IDs (`platform_core_accomm_v1`, `tenant_nit_01`, `bldg_aryabhatta`, canonical permission keys).
  2. **Platform Display Identity**: Configurable product name (`DORMEX` by default), monogram, tagline, and support contact.
  3. **Institutional Tenant Identity**: Tenant-specific system display name (e.g., `DORMEX`, `Residence Central`, `Campus Living`), terminology (`Hostel`/`Precinct`, `Room`/`Suite`, `Cot`/`Berth`), role labels, and navigation labels.

---

## 3. Repository Evidence & Feature Status Matrix

| ID | Feature / Invariant | Evidence Location | Status |
| :--- | :--- | :--- | :--- |
| `ARCH-01` | Modular Repository Layer & Capability Contracts | `src/domain/repository.ts` (`DurableTransactionalRepository`, `AdapterCapabilityContract`) | **COMPLETE** |
| `ARCH-02` | Atomic Transaction Rollback & Restart-Safe Persistence | `src/domain/repository.ts` (`executeTransaction`, `.data/dormex-authoritative-db.json`) | **COMPLETE** |
| `SEC-01` | Server-Managed `HttpOnly` Cookie Sessions & `X-CSRF-Token` | `src/domain/sessionAuth.ts`, `server.ts` (`requireAuthenticatedSession`) | **COMPLETE** |
| `SEC-02` | Controlled Runtime Evaluation Credential Provisioning (Zero Hardcoded Passwords) | `src/domain/sessionAuth.ts`, `src/components/InstitutionalLoginPortal.tsx` | **COMPLETE** |
| `SEC-03` | Live Session & Cascading Supervisory Revocation on HTTP + WS | `src/domain/sessionAuth.ts` (`validateRequestSession`), `src/domain/engine.ts` (`revokeWardenAuthority`) | **COMPLETE** |
| `ALLOC-01` | 20 Total Admissions = 15 Standard (75%) + 5 Priority (25%) | `src/domain/engine.ts` (`evaluateCycleCapacity`, `claimSeatAtomically`, `setPriorityWindowState`) | **COMPLETE** |
| `ALLOC-02` | Concurrent Waiting Room Pools (`GENERAL`, `MERIT`) & Rolling Refill | `src/domain/engine.ts` (`enterWaitingRoomQueue`, `triggerRollingRefill`) | **COMPLETE** |
| `REV-01` | Transactional Revision Lifecycle (`DRAFT` to `PUBLISHED` + Forward Rollback) | `src/domain/revisionEngine.ts`, `src/components/FloorPlanVisualizer.tsx`, `src/components/HierarchyAndRoleBuilder.tsx` | **COMPLETE** |
| `REV-02` | Active Allocation Protection During Capacity Reduction / Room Deletion | `src/domain/revisionEngine.ts` (`validateFloorPlanRevision`), `src/domain/engine.ts` (`OCCUPIED_BUILDING_DEACTIVATION_BLOCKED`) | **COMPLETE** |
| `GRAPH-01` | Explicit Separation of 5 Relationship Graphs & Cycle Detection | `src/domain/types.ts`, `src/domain/revisionEngine.ts` (`detectOrgUnitContainmentCycles`, `detectReportingGraphCycles`) | **COMPLETE** |
| `COLLAB-01` | Optimistic Concurrency (`409 REVISION_CONFLICT`) & Active Editor Presence | `src/domain/revisionEngine.ts`, `server.ts` (`/api/collaboration/presence`) | **COMPLETE** |

---

## 4. Prioritized Defect & Risk Remediation Log

1. **[CRITICAL - RESOLVED] Client-Supplied `actorUserId` & Client-Side Persona Switcher**:
   - *Finding*: Early prototype routes accepted `actorUserId` in JSON bodies and exposed a sidebar role switcher.
   - *Remediation*: Removed all client-side role/student switchers from `src/App.tsx` and `src/components/RoleWorkspaces.tsx`. All protected routes in `server.ts` now derive `auth.user.id` and `auth.user.tenantId` exclusively from the server-validated `HttpOnly` session cookie (`dormex_session`) and enforce `X-CSRF-Token`.
2. **[HIGH - RESOLVED] Structural Edits Mutating Live Rooms/Seats Without Allocation Protection**:
   - *Finding*: Direct edits to room capacities or deleting occupied rooms could orphan active student allocations.
   - *Remediation*: Implemented `validateFloorPlanRevision` and `transitionFloorPlanRevision` in `src/domain/revisionEngine.ts`. Any capacity reduction below `occupiedCount` or removal of an occupied seat raises a `BLOCKING` `AllocationImpactItem` until an authorized `REASSIGN_TO_SEAT` resolution is attached and executed atomically upon `PUBLISHED`.
3. **[HIGH - RESOLVED] Untrusted SVG Injection in Floor Plan Editor**:
   - *Finding*: Raw SVG imports could embed `<script>`, `foreignObject`, `on*` attributes, or `javascript:` URIs.
   - *Remediation*: Implemented `sanitizeImportedSvg` (`src/domain/revisionEngine.ts`) and `/api/floorplan/sanitize-svg` to strip executable vectors before saving or rendering.
