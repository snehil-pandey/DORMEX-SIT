# DORMEX Documentation

Welcome to the official **DORMEX** documentation hub — built with **MkDocs Material** and published via **GitHub Actions → GitHub Pages** under `/docs/`, strictly isolated from application deployments on **Vercel** and **Firebase Hosting**.

> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

---

## Project Overview

**DORMEX** is a multi-tenant, policy-governed institutional accommodation, spatial floor-plan governance, and platform operations platform built for universities, colleges, and residential schools.

It separates campus operations into **three strictly isolated web experiences**:

| Experience | Routes | Audience | Purpose |
| :--- | :--- | :--- | :--- |
| **Public Platform, Help & Tenant Portals** | `/`, `/institutions`, `/help`, `/i/:slug/*`, `/request-access`, `/request-status` | Visitors, applicants, parents | Dynamic institution discovery from Firestore, white-label portals, notices, onboarding requests, branded sign-in, safe live demos, and troubleshooting. |
| **Institutional Application** | `/app/*` (plus legacy `/:slug/*`) | Chief Warden, Owners/Admins, Hostel Office, Warden, Deputy Warden, Students | 20/15/5 allocation cycles, SVG floor-plan CAD studio, 5-graph hierarchy, policies, verification, fees, keys, complaints, audits. |
| **Developer Control Plane** | `/dev/*` (`devographics/*`) | `__PLATFORM__` staff only | Institution lifecycle & 10-step provisioning, approvals, 3-namespace role studio, feature flags, Database Admin Center, support grants. |

---

## Quick Navigation

<div class="grid cards" markdown>

-   **College Administrator Guide**

    ---

    Step-by-step onboarding guide covering campus setup, CSV templates, staff invitations, 20/15/5 cycles, and complaints.

    [:octicons-arrow-right-24: Open Admin Guide](COLLEGE_ADMIN_GUIDE.md)

-   **Visual Showcase & UI Guide**

    ---

    Complete documentation of all **59 canonical routes**, **84 genuine Playwright screenshots** using **Siddaganga Institute of Technology (SIT)** synthetic demo data (desktop + mobile), and **6 Mermaid workflow diagrams**.

    [:octicons-arrow-right-24: Open UI Showcase](UI_SHOWCASE.md)

-   **Architecture & Security**

    ---

    Firebase dual-database architecture (Firestore + RTDB), Vercel serverless APIs, 5 relationship graphs, and 3-tier RBAC.

    [:octicons-arrow-right-24: Architecture](ARCHITECTURE.md) · [:octicons-arrow-right-24: Authentication](AUTHENTICATION.md)

-   **Database & API Reference**

    ---

    Cloud Firestore authoritative records, RTDB live state & presence, security rules, Vercel `/api/*`, and Express local server.

    [:octicons-arrow-right-24: Database](DATABASE.md) · [:octicons-arrow-right-24: API Reference](API_REFERENCE.md)

-   **Testing & CI/CD**

    ---

    AST Configuration & API Integrity Gate, unit/security/rules policy suites, and Firebase-independent GitHub Actions CI.

    [:octicons-arrow-right-24: Testing](TESTING.md) · [:octicons-arrow-right-24: CI/CD Architecture](CI_CD_ARCHITECTURE.md)

-   **Deployment & Hosting**

    ---

    GitHub Pages docs hosting, Vercel full-stack SPA + serverless `/api/*`, Firebase Hosting static deploys, and env setup.

    [:octicons-arrow-right-24: Deployment Guide](DEPLOYMENT.md)

</div>

---

## Architecture Overview

```mermaid
flowchart TB
    Browser["Browser SPA (React 19 + Vite 8 + Tailwind CSS 4 + PWA)"] -->|"HTTPS / JSON"| VercelAPI["Vercel Serverless Functions (/api/*)"]
    Browser -->|"Auth + Security Rules"| FirebaseAuth["Firebase Authentication"]
    Browser <-->|"Live Pools, Seats & Presence"| RTDB["Firebase Realtime Database (database.rules.json)"]
    Browser -->|"Authorized Queries"| Firestore["Cloud Firestore (firestore.rules)"]
    VercelAPI -->|"Firebase Admin SDK"| Firestore
    VercelAPI -->|"Firebase Admin SDK"| RTDB
    DevServer["Local Dev Server (tsx server.ts, port 3000)"] --> Domain["Domain Engines (Allocation, Revisions, 5-Graph, Policy, DB Admin)"]
```

---

## Representative UI Screenshot Gallery

| Public Gateway (`/`) | Tenant Public Portal (`/i/sit`) |
| :---: | :---: |
| ![Platform Home Gateway](screenshots/public/home-desktop.png) | ![Siddaganga Institute of Technology Public Portal](screenshots/public/institution-sit-home.png) |

| Chief Warden — 20/15/5 Cycles (`/app/chief-warden`) | Floor-Plan CAD Studio (`/app/chief-warden/floor-plans`) |
| :---: | :---: |
| ![Chief Warden Allocations](screenshots/dashboard/chief-warden-allocations.png) | ![Floor-Plan CAD Studio](screenshots/workflows/chief-warden-floor-plans.png) |

| Help & Guidance Center (`/help`) | Portal Not Found Card (`/i/demo`) |
| :---: | :---: |
| ![Help & Guidance Center](screenshots/public/help-center.png) | ![Portal Not Found Error Explanation](screenshots/states/portal-not-found-demo.png) |

Browse all **84 screenshots** (including Hostel Office, Warden, Deputy Warden, Student, Developer Control Plane, Dark Mode, Help Drawer, 403/404 states, and 8 mobile `390×844` captures) in **[UI Showcase](UI_SHOWCASE.md)**.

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

- **Frontend**: React 19, TypeScript 7 (`src/vite-env.d.ts` scoped Vite/PWA types), Vite 8, Tailwind CSS 4, `lucide-react`, `vite-plugin-pwa`, centralized `src/lib/apiClient.ts`
- **Data & Realtime**: **Cloud Firestore** (authoritative records, `firestore.rules`, `firestore.indexes.json`) + **Firebase Realtime Database** (live pools, seats, presence, signals, `database.rules.json`) + **Firebase Authentication**
- **Serverless & Local Backend**: **Vercel Functions** (`api/**/*.ts`, isolated `api/tsconfig.json`) for trusted production endpoints + **Express 4 / WebSocket (`server.ts`)** for local development and domain test harness
- **Security**: Deny-by-default Firestore & RTDB rules, `HttpOnly` session cookies + `X-CSRF-Token`, `crypto.scryptSync`, `crypto.timingSafeEqual`, formula-safe CSV imports, SVG sanitization, SHA-256 audit hash chaining
- **Docs & CI**: MkDocs Material (**GitHub Pages `/docs/`**) + Firebase-independent **GitHub Actions** CI/CD

---

## Current Implementation Status

| Subsystem | Status | Notes |
| :--- | :--- | :--- |
| Public Portals, Dynamic Slug Lookup (`/api/v1/public/institutions/[slug]`) | **Implemented** | Resolves active institutions dynamically from Firestore via Firebase Admin SDK. |
| Firebase Security Rules (`firestore.rules` & `database.rules.json`) | **Hardened Locally** | Deny-by-default with strict schema/role/tenant checks; manual deploy/publish required. |
| Vercel Serverless APIs & Isolated `api/tsconfig.json` | **Implemented** | Eliminates root Vite/PWA `TS2688` leakage into API compilation; `npm run lint` checks both configs. |
| Core Domain, RBAC, Policy, Import & Security Test Suites | **Verified Locally** | All local unit, HTTP integration, AST integrity, and production build checks pass. |
| GitHub Actions CI/CD (Firebase-Independent) | **Configured** | No live Firebase credentials required for PR validation; hosting deploy workflow is separate. |
| Documentation Site (GitHub Pages `/docs/`) | **Ready to Publish** | Refreshed theme & architecture docs; requires GitHub Pages source set to **GitHub Actions**. |

See the full readiness matrix in [Implementation Status](IMPLEMENTATION_STATUS.md) and [Project Technical Report](DORMEX_PROJECT_REPORT.md).
