# DORMEX — Application Quality Audit

**Audit Date:** 2026-12-30  
**Scope:** Full-stack quality, functionality, responsiveness, performance, accessibility, reliability, and security review of the DORMEX multi-tenant institutional accommodation platform.  
**Browser Runtime:** Headless Chromium `155.0.8059.12` (Playwright Core) against the built `dist/` bundle served by Express on an isolated temporary repository (plus read-only checks against `https://dormex-sit-five.vercel.app`).  
**Non-Destructive Guarantee:** No destructive writes were executed against live production (`https://dormex-sit-five.vercel.app`) or live Firebase Firestore/RTDB projects.

---

## Executive Summary

| Dimension | Baseline Run | Post-Fix Verified Status | Confidence Level |
| :--- | :--- | :--- | :--- |
| Public routes (13 routes) | 13 × HTTP 200, 0px overflow at 1440px | 13 × HTTP 200, 0px overflow, clean 404 & history nav | High (real browser) |
| Developer routes (18 `/dev/*` + unknown `/dev/*`) | 18 rendered; `/dev/configuration` hit Express 404 | All 18 render cleanly; Express `platform-identity` parity fixed | High (real browser + API) |
| Responsive viewport matrix (66 checks) | 5 overflow failures (`320px`, `375px`, `768px`) | **0 overflow failures** across all 66 checks | High (real browser) |
| Automated unit/domain/simulated-rules tests | 99 / 99 pass | 99 / 99 pass + 3 new regression tests passing | High (automated) |
| Automated browser E2E (`tests/e2e/dormex.e2e.ts`) | 7 / 7 flows pass | 7 / 7 flows pass (`0` console/page/HTTP errors) | High (real browser) |
| Homepage image & transfer payload | 3,180,939 B local (1.82 MB images) | 1,748,328 B local (**-45.0%**; images **-78.6%**) | High (measured) |
| Accessibility probe (7 key routes) | Missing `<main>`, `/dev` `h1`, 4 unlabeled inputs, 2 skips | `lang`, `h1=1`, `main=1`, `unlabeled=0`, `unnamedBtn=0`, `noAlt=0`; 1 minor `h1->h3` left on `/app/chief-warden` | Medium (automated DOM probe; manual screen-reader test pending) |
| Static asset integrity (`check:assets`) | Exposed `dist/assets/aistudio/` prompt files | Excluded from `dist/`; CI gate fails if re-introduced | High (build + CI check) |
| Live production read-only check | 6 routes 200, 0 errors, 2.07 MB `/` | Still running pre-patch build until pushed & redeployed | Medium (read-only live check) |

---

## Inventory Summary

- **Routes (`src/navigation/routeRegistry.ts`):** 17 public, 22 institutional (`/app/*`), 18 developer (`/dev/*`).
- **Server endpoints:** Express `server.ts` (76 routes) + modular routers (`governanceRoutes.ts`: 52, `platformControlPlaneRoutes.ts`: 55 + 2 added `platform-identity` routes, `databaseAdminRoutes.ts`: 19, `policyRoutes.ts`: 14) + Vercel serverless handlers (`api/public.ts`, `api/auth.ts`, `api/allocation.ts`, `api/admin.ts`, `api/cron/`).
- **Data layer:** 5 monotonic migrations, 61 cataloged collections (`npm run check:migrations`: `ok: true`).

---

## Confirmed Defects Fixed During This Audit

1. **Express `platform-identity` Route Parity (`src/server/platformControlPlaneRoutes.ts`):** `GET` and `PATCH /api/v1/developer/control-plane/platform-identity` existed in Vercel serverless handlers (`api/admin.ts` + `developerAuthHandler.ts`) but returned `404` on Express. Implemented with strict key allowlist, mandatory audit reason (`>= 5` chars), optimistic `expectedVersion` conflict detection (`409`), `platform:configure_identity` permission enforcement, transactional commit, and audit log entry.
2. **Express Production Static Asset Fallback & Cache Headers (`server.ts`):** The production static handler previously served `200 text/html` (`index.html`) for missing `/assets/*` and omitted `Cache-Control` headers. Updated to serve `/assets/*` with `public, max-age=31536000, immutable` and `fallthrough: false`, serve HTML/`sw.js`/`registerSW.js`/`manifest.webmanifest` with `no-cache, no-store, must-revalidate`, and return genuine `404` for missing `/api/*`, `/assets/*`, `/.vite/*`, and static file extensions.
3. **Chunk Recovery `undefined` Module Guard (`src/lib/chunkRecovery.ts`):** After `vite:preloadError` calls `event.preventDefault()`, Vite resolves the dynamic import to `undefined`, triggering React's `TypeError: Cannot use 'in' operator to search for 'default' in undefined`. `lazyWithRetry` now verifies `mod && typeof mod === 'object' && 'default' in mod && mod.default` and throws a descriptive chunk load error caught cleanly by `ChunkErrorBoundary`.
4. **Mobile & Tablet Responsive Overflow (`src/components/ui/DormexUI.tsx`, `src/components/HomePage.tsx`, `src/components/DeveloperControlPlane.tsx`, `src/components/control-plane/DatabaseAdminPanel.tsx`):**
   - Switched `PublicTopBar` desktop nav breakpoint from `md` (`768px`) to `lg` (`1024px`), eliminating the `40px` horizontal clipping at `768×1024`.
   - Kept short brand names like `DORMEX` crisp while restoring safe truncation (`max-w-[165px] sm:max-w-[300px] lg:max-w-none`) so long institution names on `/i/:slug` never overflow mobile screens.
   - Allowed authenticated homepage hero CTA text to truncate cleanly at `320px`, fixing the `1px` overflow.
   - Filtered empty labels and hid parent segments on `<sm` inside `Breadcrumbs`, fixing orphan `> >` chevrons on mobile.
   - Updated `DatabaseAdminPanel` KPI strip to `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4` with `min-w-0`/`break-words`, wrapped collections table in a `w-full max-w-full overflow-x-auto` container, made `/dev` top-bar actions icon-compact on `<sm`, and added `max-w-full overflow-x-clip` to `AppShell`'s main column.
5. **Public Build Exposure of Prompt Attachments (`vite.config.ts`, `scripts/ci/verify-asset-integrity.ts`):** Workspace prompt pastes under `public/assets/aistudio/` were copied into `dist/assets/aistudio/`. Added cleanup in `vite.config.ts` `closeBundle` (leaving source workspace attachments untouched) and enforced absence in `npm run check:assets`.
6. **Accessibility Fixes:**
   - Added semantic `<main>` landmark to `HomePage.tsx`.
   - Promoted `OperationsCenterPanel` and `DatabaseAdminPanel` primary titles to `<h1>`, fixing `h1=0` on `/dev`.
   - Added `aria-label` attributes to `HelpCenter.tsx` global search input and `OperationsCenterPanel.tsx` search and lifecycle filter controls.
   - Associated `<label htmlFor>` with matching `id` on `RoleWorkspaces.tsx` cycle initialization inputs.
   - Fixed heading skips `h1->h4` in `ContextualHelp.tsx` (`RoleWalkthroughCard`) and `h1->h3` in `OperationsCenterPanel.tsx` and `RoleWorkspaces.tsx` active cycle panel.
7. **Image Payload Optimization (`src/assets/images/`):** Compressed both homepage JPEGs progressively at quality 78 while preserving pixel dimensions (`hero_campus_residence_1796554440138.jpg`: 944,587 B → 206,118 B, **-78.2%**; `editorial_study_common_1796554440493.jpg`: 880,384 B → 185,346 B, **-78.9%**). Added `fetchPriority="high"` to the hero image and `loading="lazy" decoding="async"` to the below-the-fold study image.
8. **Firebase Hosting Cache Headers (`firebase.json`):** Added `no-cache, no-store, must-revalidate` for `/`, `/index.html`, `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`.

---

## Overall Verdict

**Conditionally Ready for Staging / Redeploy.**  
All confirmed code-level P1/P2 defects discovered in the local browser audit are fixed and covered by automated checks. **Live production (`https://dormex-sit-five.vercel.app`) is NOT yet updated** with these changes, and live Firebase/Vercel production verifications listed in `RELEASE_READINESS_REPORT.md` remain outstanding.
