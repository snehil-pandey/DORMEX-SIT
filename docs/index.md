# DORMEX Documentation

Welcome to the official **DORMEX** documentation hub — independently built and published via **GitHub Actions → GitHub Pages** under `/docs/`, completely isolated from the Dormex application deployment on Vercel.

> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

---

## Project Overview

**DORMEX** is a multi-tenant, policy-governed institutional accommodation, spatial floor-plan governance, and platform operations platform built for universities, colleges, and residential schools.

It separates campus operations into **three strictly isolated web experiences**:

| Experience | Routes | Audience | Purpose |
| :--- | :--- | :--- | :--- |
| **Public Platform & Tenant Portals** | `/`, `/institutions`, `/i/:slug/*`, `/request-access`, `/request-status` | Visitors, applicants, parents | Institution discovery, white-label portals, notices, onboarding requests, branded sign-in. |
| **Institutional Application** | `/app/*` (plus legacy `/:slug/*`) | Chief Warden, Owners/Admins, Hostel Office, Warden, Deputy Warden, Students | 20/15/5 allocation cycles, SVG floor-plan CAD studio, 5-graph hierarchy, policies, verification, fees, keys, complaints, audits. |
| **Developer Control Plane** | `/dev/*` (`devographics/*`) | `__PLATFORM__` staff only | 10-step idempotent tenant provisioning, approvals, 3-namespace role studio, feature flags, Database Admin Center, support grants. |

---

## Quick Navigation

<div class="grid cards" markdown>

-   **Visual Showcase & UI Guide**

    ---

    Complete documentation of all **57 canonical routes**, **75 genuine Playwright screenshots** (desktop + mobile), and **6 Mermaid workflow diagrams**.

    [:octicons-arrow-right-24: Open UI Showcase](UI_SHOWCASE.md)

-   **Project Technical Report**

    ---

    Full executive & technical overview, implementation status matrix, verified limitations, and roadmap.

    [:octicons-arrow-right-24: Open Project Report](DORMEX_PROJECT_REPORT.md)

-   **Architecture & Security**

    ---

    Layered architecture, 5 relationship graphs, server-managed `HttpOnly` sessions, CSRF, and 3-tier RBAC.

    [:octicons-arrow-right-24: Architecture](ARCHITECTURE.md) · [:octicons-arrow-right-24: Authentication](AUTHENTICATION.md)

-   **Database & API Reference**

    ---

    MongoDB Atlas schema, 8 migrations, 39 cataloged collections, GridFS, and 326 Express endpoints.

    [:octicons-arrow-right-24: Database](DATABASE.md) · [:octicons-arrow-right-24: API Reference](API_REFERENCE.md)

-   **Testing & CI/CD**

    ---

    AST Configuration & API Integrity Gate, unit/security/Mongo/E2E suites, and GitHub Actions DAG.

    [:octicons-arrow-right-24: Testing](TESTING.md) · [:octicons-arrow-right-24: CI/CD Architecture](CI_CD_ARCHITECTURE.md)

-   **Deployment & Hosting**

    ---

    Documentation-only GitHub Pages hosting vs. Vercel frontend vs. planned persistent backend hosts.

    [:octicons-arrow-right-24: Deployment Guide](DEPLOYMENT.md)

</div>

---

## Architecture Overview

```mermaid
flowchart TB
    Browser["Browser SPA (React 19 + Vite 8 + Tailwind CSS 4 + PWA)"] -->|"HTTPS + HttpOnly Cookie + X-CSRF-Token"| API["Express 4 API (326 Endpoints)"]
    Browser <-->|"WebSocket /ws"| WS["Real-Time Sync & Revocation Hub"]
    API --> Auth["InstitutionalAuthService (scrypt, CSRF, Revocation)"]
    API --> Domain["Domain Engines (Allocation, CAD Revisions, 5-Graph Hierarchy, Policy, DB Admin)"]
    Domain --> Mongo["MongoDB Atlas (MONGODB_URI, 8 Migrations, 39 Cataloged Collections)"]
    Domain --> GridFS["MongoDB GridFS / Optional S3 Storage"]
    Worker["Background Worker & Cron"] --> Mongo
```

---

## Representative UI Screenshot Gallery

| Public Gateway (`/`) | Tenant Public Portal (`/i/sit-tumkur`) |
| :---: | :---: |
| ![Platform Home Gateway](screenshots/public/home-desktop.png) | ![SIT Tumkur Public Portal](screenshots/public/institution-sit-home.png) |

| Chief Warden — 20/15/5 Cycles (`/app/chief-warden`) | Floor-Plan CAD Studio (`/app/chief-warden/floor-plans`) |
| :---: | :---: |
| ![Chief Warden Allocations](screenshots/dashboard/chief-warden-allocations.png) | ![Floor-Plan CAD Studio](screenshots/workflows/chief-warden-floor-plans.png) |

| Developer Control Plane (`/dev`) | Database Admin Center (`/dev/database`) |
| :---: | :---: |
| ![Developer Operations Center](screenshots/admin/dev-overview.png) | ![Database Admin Center](screenshots/admin/dev-database-overview.png) |

Browse all **75 screenshots** (including Hostel Office, Warden, Deputy Warden, Student, Dark Mode, 403/404 states, and 7 mobile `390×844` captures) in **[UI Showcase](UI_SHOWCASE.md)**.

---

## Core Operational Workflow

```mermaid
flowchart LR
    Onboarding["Public /request-access -> /dev/approvals -> 10-Step Provisioning"] --> Setup["Active Institution + Building Lifecycle + 20/15/5 Cycle"]
    Setup --> Student["Upload Docs -> Verify -> Waiting Pool -> Atomic Cot Claim"]
    Student --> Residence["Fee Settlement -> Key Dispatch -> Transfers -> Departure Clearance"]
    Setup --> Revisions["Floor-Plan & Hierarchy Draft -> Validate Occupancy -> Approve -> Publish"]
```

---

## Technology Stack

- **Frontend**: React 19, TypeScript 7, Vite 8, Tailwind CSS 4, `lucide-react`, `vite-plugin-pwa`, centralized `src/lib/apiClient.ts`
- **Backend**: Node.js 22, Express 4, `ws`, `esbuild` production bundles (`dist-server/{server,worker,cron,migrate}.mjs`)
- **Database & Storage**: MongoDB Atlas (`mongodb` v7, replica-set ACID transactions, `$jsonSchema` validators), GridFS (`dormex_files`), optional S3-compatible object storage
- **Security**: `crypto.scryptSync`, `crypto.timingSafeEqual`, 256-bit `HttpOnly; SameSite=Lax` sessions, session-bound `X-CSRF-Token`, SHA-256 hash-chained audit logs, SVG sanitizer
- **Docs Hosting**: MkDocs + Material for MkDocs, deployed strictly via GitHub Actions to **GitHub Pages** (`/docs/`)

---

## Current Implementation Status

| Subsystem | Status | Notes |
| :--- | :--- | :--- |
| Core SPA, Express API, WebSocket, MongoDB Atlas + GridFS | **Verified Working** | Live in AI Studio Cloud Run (`GET /readyz` -> `200`, `8` migrations, `2` active institutions). |
| Public Portals, Auth Gates, 5 Institutional Roles, 18 `/dev/*` Views | **Verified Working** | `75/75` genuine Playwright captures, `0` errors, `0px` horizontal overflow. |
| GitHub Actions CI/CD & Config/API Integrity Gate | **Implemented Locally** | 4 workflows + Dependabot v2 verified locally; GitHub Rulesets require remote admin setup. |
| Documentation Website (GitHub Pages `/docs/`) | **Ready to Publish** | Configured via `mkdocs.yml` + `.github/workflows/deploy-docs.yml`; requires Pages source set to **GitHub Actions** on GitHub. |
| Vercel Production Frontend (`dormex-sit-five.vercel.app`) | **Static Only** | Serves `dist/` frontend only; independent backend migration (`render.yaml`, `railway.json`, `fly.toml`) is planned. |

See the full readiness matrix in [Implementation Status](IMPLEMENTATION_STATUS.md) and [Project Technical Report](DORMEX_PROJECT_REPORT.md).
