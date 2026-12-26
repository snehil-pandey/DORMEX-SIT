# Database Seeding — SIT 300-Student Synthetic Dataset

Reproducible, idempotent, safe synthetic data generator and CLI for **Siddaganga Institute of Technology (SIT), Tumakuru, Karnataka, India**.

> **Synthetic Data Disclaimer:** All students, staff, hostels (`DEMO-N`, `DEMO-C`, `DEMO-E`), blocks, floors, rooms, notices, complaints, and allocations are strictly synthetic demo records (`isSyntheticDemo: true`). They do **not** represent real SIT students, staff, phone numbers, email addresses, hostel names, or capacities.

## 1. Official SIT Department Distribution (Exact 300 Students)

USN format: `1SI23<CODE><SEQ>` (zero-padded 3-digit sequential per department, zero duplicates).

| Code | Official Department Name | Synthetic Students |
| --- | --- | ---: |
| `CS` | Computer Science and Engineering | 36 |
| `CI` | Computer Science and Engineering (AI & ML) | 24 |
| `AD` | Artificial Intelligence and Data Science | 24 |
| `IS` | Information Science and Engineering | 30 |
| `EC` | Electronics and Communication Engineering | 30 |
| `EE` | Electrical and Electronics Engineering | 20 |
| `EI` | Electronics and Instrumentation Engineering | 16 |
| `ET` | Electronics and Telecommunication Engineering | 16 |
| `CV` | Civil Engineering | 24 |
| `ME` | Mechanical Engineering | 28 |
| `CH` | Chemical Engineering | 18 |
| `BT` | Biotechnology | 16 |
| `IM` | Industrial Engineering and Management | 18 |
| **Total** | **13 Official Departments** | **300** |

## 2. Generated Collections & Synthetic Edge Cases

- **Synthetic PII Safety:** Emails strictly match `@synthetic.sit-demo.dormex.local`; phones strictly match reserved `+91-00000-XXXXX`.
- **Infrastructure:** 3 labeled `DEMO / SYNTHETIC` hostels, 6 blocks, 18 floors, 90 rooms (capacities 1/2/3/4 across `AVAILABLE`, `PARTIALLY_OCCUPIED`, `OCCUPIED`, and `MAINTENANCE`), and individual seat records reconciled 1:1 with allocations.
- **Workflow Records:** Staff/wardens, allocations, public & hostel notices (`PUBLISHED`, `DRAFT`, `EXPIRED`), maintenance requests (`OPEN`, `IN_PROGRESS`, `RESOLVED`, `CLOSED`, `REJECTED`), complaints (`OPEN`, `UNDER_REVIEW`, `RESOLVED`, `DISMISSED`), student requests (`PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`), notifications, activity history, and SHA-256 hash-chained audit records.
- **Isolated Negative Fixtures:** `generateNegativeTestFixtures()` exports 9 malformed records (invalid USN, unknown dept, real-domain email, missing fields, duplicate USN, double-booking, maintenance room, oversized payload, invalid transition) completely separated from valid seed data.

## 3. CLI Commands (`scripts/seed/sit-seed.ts`)

| Command | Effect |
| --- | --- |
| `npm run seed:dry-run` | Generates dataset in memory, runs full validation, prints SHA-256 checksum and counts. Zero writes. |
| `npm run seed:test` | Writes idempotently to isolated artifact `.seed-artifacts/demo_sit_v1.json`. Re-runs report `inserted: 0`, `skipped: <total>`. |
| `npm run seed:verify` | Validates materialized artifact (or in-memory dataset) against all invariants: 300 students, 13 depts, 1:1 seat occupancy, hash-chain integrity. |
| `npm run seed:cleanup` | Deletes **only** the `demo_sit_v1` manifest artifact; refuses mismatched namespaces and never touches unrelated records. |

## 4. Live Firebase Write Safeguards

The CLI refuses live writes when `NODE_ENV=production`, without explicit `--backup-confirmed`, or without valid Firebase Admin credentials (`FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`). Note: the existing `src/domain/sitTumkurSeed.ts` foundation seed (`tenant_sit_tumkur_demo`) remains untouched for backward compatibility with `test:sit-tumkur`.
