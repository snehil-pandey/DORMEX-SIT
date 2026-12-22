# DORMEX Product & Engineering Roadmap

## Phase 1: Forensic Foundation, Zero-Trust Auth & Transactional Persistence (COMPLETED)
- **Repository & Capability Layer**: `DurableTransactionalRepository` with explicit adapter capability detection (`supportsAcidTransactions`, `supportsConcurrentProductionAllocation`, `supportsAtomicRevisionPublishing`, `supportsReversibleMigrations`), atomic rollback, and restart-safe disk persistence (`.data/dormex-authoritative-db.json`).
- **Strict Server-Managed Session Authentication**: `HttpOnly; SameSite=Lax` 256-bit cookie sessions (`dormex_session`), 256-bit `X-CSRF-Token` validation, brute-force rate limiting, live revocation checks, and controlled runtime evaluation credential provisioning (`/api/auth/provision-evaluation-credential`).
- **20 / 15 / 5 Allocation Engine & Waiting Rooms**: Deterministic `GENERAL` and `MERIT` queues, priority reservation protection, priority window release, idempotent atomic seat claiming, and automatic Rolling Refill.

## Phase 2: Visual Governance — Interactive SVG Floor Plan Editor & 5-Graph Hierarchy Builder (COMPLETED)
- **Transactional Revision Workflow**: Full state machine (`DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED` + `REJECTED`/`WITHDRAWN` + forward-only rollback revisions).
- **Allocation & Occupancy Protection**: Automatic detection of displaced students when room capacity is reduced or occupied rooms are removed, requiring authorized `REASSIGN_TO_SEAT` resolutions executed atomically at publication time.
- **Explicit 5-Graph Separation**: Separate graph models and visual lenses for Physical Containment, Organizational Membership, Reporting Relationships, Authority & Permission Scopes, and Resource Occupancy.
- **Real-Time Collaboration & Optimistic Concurrency**: Active editor presence (`/api/collaboration/presence`), `409 REVISION_CONFLICT` detection, and tenant-scoped WebSocket publication broadcasts.

## Phase 3: External Infrastructure Connectors & Enterprise Scale (NEXT HORIZON)
- **External OIDC / SAML 2.0 Identity Federation**: Connect `InstitutionalAuthService` to institutional Shibboleth, Azure Entra ID, and Google Workspace SAML providers alongside runtime evaluation provisioning.
- **Distributed PostgreSQL Row-Level Locking & Read Replicas**: Bind `PlatformRepository` to multi-node PostgreSQL clusters using `SELECT ... FOR UPDATE SKIP LOCKED` for high-throughput concurrent admission cycles across 50,000+ students.
- **Automated CAD/DXF Vector Ingestion Pipeline**: Convert architectural AutoCAD `.dxf` floor layouts directly into sanitized `FloorPlanRevision` draft room/seat geometries.
