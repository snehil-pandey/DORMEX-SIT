# DORMEX — Data Portability & Allocation Engine Specification

## 1. Allocation Capacity Policy (20 / 15 / 5 Rule)
- **Maximum Cycle Admissions**: `20` total places.
- **Standard Places**: `15` (75%).
- **Protected Priority Places**: `5` (25%).
- **While Priority Window is Open**: Standard admissions are capped at `15`, protecting the `5` priority places for priority-qualified candidates ranked by deterministic score.
- **After Priority Window Closes**: Unused reserved priority capacity is released to the general pool while maintaining the `20` total admission cap.
- **Physical vs. Policy Capacity**: Physical building bed capacity (e.g., 44 cots across halls) is tracked independently from cycle-authorized admission capacity (20 admissions).
- **Pool Isolation & Rolling Refill**: Separate pools (`GENERAL`, `MERIT`) run isolated waiting rooms and active turns. When an active turn expires or a seat is confirmed, `runRollingRefillForPool` automatically advances the next ranked eligible candidate in that pool.

## 2. Storage Adapter Capability Contracts
- **PostgreSQL (`postgres`)**: Primary relational adapter supporting ACID transactions, row-level locking, and concurrent production seat allocation.
- **MongoDB (`mongodb`)**: Replica-set document adapter supporting multi-document ACID transactions and atomic seat claiming.
- **Portable JSON (`json`)**: Versioned data interchange format (`dormex-portable-v2.4.0`) for PII-redacted export, dry-run import validation, and local development fixtures. Because flat JSON storage lacks multi-user concurrent locking, `confirmSeatAllocation` refuses production concurrent seat claims when `DATABASE_PROVIDER=json` is active.

## 3. MongoDB Atlas Schema v`20261207_007` & Control-Plane Collections
Additive migration `20261207_007_platform_control_plane_and_role_sync` (7 migrations total) establishes the Platform Control Plane schema while preserving all existing institutional data:

| Collection | Purpose | Schema Validation & Key Indexes |
| :--- | :--- | :--- |
| `dormex_platform_approvals` | Multi-type approval requests (`INSTITUTION_APPLICATION`, `INSTITUTION_ACTIVATION`, `HIERARCHY_CHANGE`, `SUPPORT_ACCESS`, `OWNERSHIP_GOVERNANCE`, `POLICY_EXCEPTION`) | Strict `$jsonSchema`, unique `id` & `requestRef`, partial unique active `dedupeKey`, status/timestamp index |
| `dormex_provisioning_runs` | Step-tracked, idempotent 10-stage institution onboarding & recovery ledger | Strict `$jsonSchema`, unique `id`, unique `idempotencyKey`, partial unique active run per `tenantId` |
| `dormex_platform_operators` | `__PLATFORM__` operator directory, roles, status, and expiring delegations | Strict `$jsonSchema`, unique `id`, unique `email` |
| `dormex_platform_feature_flags` | Platform-wide feature flags with per-institution override maps (`institutionOverrides`) | Strict `$jsonSchema`, unique `key` (9 default flags seeded) |
| `dormex_roles` (synced) | All 10 canonical role templates synchronized alongside custom tenant-scoped roles | Strict `$jsonSchema`, unique `(scope, id)` |

