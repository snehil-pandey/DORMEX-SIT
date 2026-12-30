# DORMEX — Scalability Roadmap (Advisory Only)

**Date:** 2026-12-30  
**Notice:** This document is **strictly advisory**. None of the infrastructure changes below were implemented during the quality audit. Adopt items only when real usage metrics cross the stated triggers.

---

## Growth Tiers & Recommended Triggers

| Priority | Area | Current Baseline | Upgrade Trigger | Recommended Action | Est. Complexity / Cost |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1 (Near-term)** | Frontend bundle splitting | `index` 1.27 MB raw, `DeveloperControlPlane` 1.01 MB raw | Slow mobile FCP/LCP (> 2.5s on 4G) | Lazy-load `DatabaseAdminPanel`, `RoleWorkspaces`, and floor-plan editor; tune `manualChunks` | Low / $0 |
| **P1 (Near-term)** | Image delivery & formats | Progressive JPEG (382 KB combined on `/`) | Public traffic growth or LCP > 2.0s | Serve WebP/AVIF via `<picture>` + explicit `width`/`height` attributes | Low / $0 |
| **P1 (Near-term)** | Observability & error tracking | Structured logs + correlation IDs | > 1 active campus or unexplained 5xx | Integrate managed error tracking (e.g., Sentry / Cloud Logging alerts) + uptime probes | Low / Low monthly |
| **P2 (Medium-term)** | Firestore query & index tuning | 61 cataloged collections, composite indexes in `firestore.indexes.json` | Collection scans > 50k docs or p95 read > 400ms | Add cursor pagination everywhere, enforce `limit()`, audit hot queries via Firestore metrics | Medium / Low |
| **P2 (Medium-term)** | Caching layer | Browser immutable asset cache + `NetworkOnly` APIs | Repeated read-heavy public directory / branding queries | Add short TTL CDN caching (`s-maxage=60, stale-while-revalidate=300`) on public non-PII endpoints only | Low / $0 |
| **P2 (Medium-term)** | Background jobs & queue durability | `jobQueue` + `/api/cron/*` endpoints | Long imports (> 10s), email bursts, or Vercel timeout risk | Offload bulk CSV imports and mass notifications to managed queue (Cloud Tasks / Pub/Sub) | Medium / Low-Med |
| **P2 (Medium-term)** | File & evidence object storage | Local/Firebase storage abstraction | Growing uploaded student PDFs / inspections | Enforce signed short-lived URLs, max file size caps, virus/MIME scanning, lifecycle retention rules | Medium / Low |
| **P2 (Medium-term)** | Session & rate-limiting store | `HttpOnly` signed session cookie + server checks | High login/allocation burst traffic | Add Redis/Upstash distributed rate limiter for `/api/auth/login` and allocation queue endpoints | Medium / Low |
| **P3 (Growth)** | Allocation peak-traffic engineering | Transactional `20/15/5` engine with optimistic locks | Simultaneous hostel opening (> 1,000 concurrent students) | Use atomic sharded counters / waiting-room admission tokens + load test with k6/Artillery against staging | High / Medium |
| **P3 (Growth)** | Database read/write scaling | Single Firestore DB `(default)` | > 50 active institutions or heavy analytics queries | Export operational metrics to BigQuery / read-optimized projections instead of scanning live OLTP collections | High / Medium |
| **P3 (Growth)** | Multi-tenant isolation at scale | Logical tenant scoping (`tenantId`) + rules + server checks | Enterprise contracts requiring residency/isolation | Evaluate per-region Firebase projects or dedicated enterprise tenant databases | High / High |
| **P3 (Growth)** | Real-time transport | WebSocket (Node) / disabled on Vercel serverless | Live seat availability needed across 1,000+ concurrent clients | Use Firebase RTDB/Firestore listeners scoped to read-only seat availability summaries (never PII) | Medium / Low-Med |
| **P3 (Growth)** | Automated backups & DR drills | Snapshot export + SHA-256 pre-restore safeguards | Regulatory / SLA commitments | Enable scheduled automated Firestore exports to versioned bucket + quarterly restore drill | Low-Med / Low |
| **P3 (Growth)** | Security & compliance posture | SHA-256 audit hash chain + 3-tier RBAC | Multi-institution procurement | External pen test, CSP enforcement report-only → strict, hardware MFA for Platform Owner | Medium / Medium |
| **P4 (Future)** | Multi-region failover & HA | Single-region Vercel + Firestore | Strict 99.95%+ uptime SLA | Multi-region Firestore location + edge caching + documented RPO/RTO runbooks | High / High |
| **P4 (Future)** | CI/CD & release velocity | GitHub Actions checks + manual push | Multiple contributors / weekly releases | Add staging preview environment per PR backed by dedicated test Firebase project + automated Lighthouse budget | Medium / Low |
| **P4 (Future)** | Cost monitoring & quota alerts | Firebase Spark/Blaze usage | Unbounded reads/writes or bot traffic | Configure budget alerts, Firestore daily read/write anomaly thresholds, and CDN egress monitoring | Low / $0 |
| **P4 (Future)** | Internationalization & accessibility | English-only UI, automated DOM a11y checks | Non-English campuses or public-sector accessibility mandates | Extract copy for i18n, add full keyboard/screen-reader audits (NVDA/VoiceOver), enforce WCAG 2.2 AA | Medium / Low |
| **P4 (Future)** | API versioning & integrations | `/api/v1/*` internal routes | SIS/ERP or payment-gateway integrations | Formalize OpenAPI spec, webhook retry/HMAC signing, and scoped API tokens | High / Medium |
| **P4 (Future)** | Feature flags & staged rollouts | Built-in platform feature flag engine | Risky policy/allocation engine upgrades | Canary rollout by tenant slug with automatic rollback metrics | Low / $0 |
