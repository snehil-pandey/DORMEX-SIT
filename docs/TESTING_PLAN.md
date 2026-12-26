# Testing Plan

Comprehensive multi-layer QA strategy for DORMEX targeting Siddaganga Institute of Technology (SIT), Tumakuru.

## 1. Test Layers & Suites

| Layer | Command | Coverage |
| --- | --- | --- |
| Core Domain & Invariants | `npm run test:core` | 20/15/5 allocation cycles, policy engine, revision lifecycle, DB admin, three-tier identity, navigation consistency, adversarial security, SIT foundation seed, allocation benchmark, Vercel functions |
| SIT 300-Student Seed & QA | `npm run test:sit-qa` | Exact 300 students across 13 official SIT departments, sequential `1SI23<CODE><SEQ>` USNs, zero real PII, negative fixture isolation, dry-run/idempotency/verify/cleanup CLI, rules static hardening, transactional conflict/concurrency harness |
| Firebase Security Rules (Offline) | `npm run test:firebase-rules` | `firebase.json`, `firestore.rules`, `database.rules.json`, `firestore.indexes.json`, `firebase-blueprint.json`, Spark capability guards |
| Firebase Security Rules (Live Emulator) | `firebase emulators:exec --only auth,firestore,database` (CI `firebase-emulator-and-rules` job) | Real `@firebase/rules-unit-testing` enforcement for unauthenticated deny, cross-tenant deny, privileged write blocks, bounded student complaint creation, invalid category/extra fields, RTDB `$other: false` |
| Config & Bundle Integrity | `npm run check:ci-config && npm run check:integrity && npm run test:integrity && npm run check:integrity:bundle` | `.env.example`, zero `VITE_*` leaks, pinned 40-char workflow SHAs, zero secret leaks in `dist/` |
| Static Analysis & Formatting | `npm run lint && npm run lint:static && npm run format:check` | TypeScript strict typecheck, Oxlint static checks, Prettier formatting |
| Security & Migrations | `npm run check:security && npm run check:migrations` | Secret scan, npm audit severity policy (0 critical/high), monotonic migration validation |
| Build & Bundle Smoke | `npm run build && npm run smoke:prod` | Vite frontend + esbuild server bundle + HTTP fail-fast smoke check |
| Browser E2E (CI) | `npm run test:e2e` | Playwright Chromium end-to-end verification |
| Documentation Integrity | `python3 scripts/docs/validate_docs.py` | Broken links, missing `mkdocs.yml` nav entries, Mermaid headers, secret hygiene |

## 2. Conflict & Concurrency Scenarios Covered

- **Double-Booking Race:** Five concurrent claimants target the same available bed; exactly one succeeds, four receive `SEAT_ALREADY_OCCUPIED`.
- **Stale Version Update:** Update with outdated optimistic lock version fails with `STALE_VERSION_CONFLICT`.
- **Maintenance Resource Protection:** Allocation against a `MAINTENANCE` room fails with `RESOURCE_IN_MAINTENANCE`.
- **Partial Multi-Step Failure Rollback:** Failure after step 1 restores both bed state and allocation ledger atomically.
- **Duplicate USN Collision & Audit Hash Tampering:** Detected deterministically by `validateSitDataset()`.

## 3. Isolated Negative Test Fixtures

`generateNegativeTestFixtures()` in `scripts/seed/sitDataset.ts` provides 9 isolated malformed fixtures (never mixed into valid data): invalid USN, unknown department code, non-synthetic email domain, missing required name, duplicate USN, conflicting double-bed allocation, maintenance room allocation, oversized payload, and invalid status transition.
