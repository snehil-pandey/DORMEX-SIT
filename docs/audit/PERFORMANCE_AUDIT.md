# DORMEX — Performance Audit

**Date:** 2026-12-30  
**Methodology:** Navigation timing, Paint Timing (`FCP`), Layout Shift (`CLS`), transfer/decoded bytes, and JS heap measurements captured in Headless Chromium `155.0.8059.12` (local isolated Express serving compiled `dist/`, plus read-only live Vercel baseline).

---

## 1. Image Optimization Impact (Executed & Verified)

Both editorial JPEGs bundled on `/` were losslessly stripped of metadata and re-encoded as progressive JPEGs at quality `78` with identical pixel dimensions:

| Asset | Dimensions | Before | After | Reduction |
| :--- | :--- | :--- | :--- | :--- |
| `hero_campus_residence_1796554440138.jpg` | `1376×768` | `944,587 B` (923 KB) | `206,118 B` (201 KB) | **-78.2%** |
| `editorial_study_common_1796554440493.jpg` | `1200×896` | `880,384 B` (860 KB) | `185,346 B` (181 KB) | **-78.9%** |
| **Combined Imagery** | — | **`1,824,971 B` (1.74 MB)** | **`391,464 B` (382 KB)** | **-78.6% (-1.37 MB)** |

Loading hints added in `src/components/HomePage.tsx`:
- Hero image: `fetchPriority="high"` and `decoding="async"`.
- Below-the-fold study image: `loading="lazy"` and `decoding="async"`.

---

## 2. Page Load & Web Vitals Measurements (Local Isolated `dist/`)

| Route | TTFB (ms) | FCP (ms) | Load (ms) | CLS | Transfer Bytes | Decoded Bytes | JS Heap (MB) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `/` (cold load, post-fix) | 31 | 460 | 235 | **0** | **1,748,328** | 1,764,444 | 9.54 |
| `/institutions` (warm cache) | 7 | 196 | 128 | **0** | 300 | 1,353,394 | 9.54 |
| `/request-access` (warm cache) | 6 | 140 | 78 | **0** | 300 | 1,479,351 | 9.54 |
| `/help` (warm cache) | 7 | 108 | 92 | **0** | 300 | 1,544,864 | 9.54 |
| `/login` (warm cache) | 7 | 116 | 81 | **0** | 300 | 1,479,351 | 9.54 |
| `/dev` (warm cache) | 7 | 124 | 100 | **0** | 300 | 2,566,564 | 9.54 |
| `/app/chief-warden` (warm cache) | 6 | 128 | 113 | **0** | 300 | 1,389,869 | 9.54 |

*Comparison on `/` local cold load:*
- Baseline transfer: **`3,180,939 B`**
- Post-fix transfer: **`1,748,328 B`** (**-1,432,611 B / -45.0%**)
- Live Vercel baseline (`https://dormex-sit-five.vercel.app/`, pre-redeploy): `TTFB 19 ms`, `FCP 400 ms`, `Load 248 ms`, `CLS 0`, `2,065,955 B` transferred (`2,808,648 B` decoded, gzip/brotli applied by edge CDN). Note: once today's image compression is deployed to Vercel, live `/` transfer should fall substantially further.

---

## 3. Production Bundle Composition (`vite build`)

| Chunk | Raw Size | Gzip Size | Notes |
| :--- | :--- | :--- | :--- |
| `dist/assets/index-*.js` | `1,268.13 kB` | `304.28 kB` | Main application bundle (> 500 kB Vite warning) |
| `dist/assets/DeveloperControlPlane-*.js` | `1,009.12 kB` | `250.04 kB` | Lazy-loaded `/dev/*` chunk (> 500 kB Vite warning) |
| `dist/assets/HelpCenter-*.js` | `65.25 kB` | `13.15 kB` | Lazy-loaded `/help` chunk |
| `dist/assets/index-*.css` | `84.12 kB` | `14.09 kB` | Tailwind v4 stylesheet |
| `dist/assets/shield-*.js` | `0.26 kB` | `0.22 kB` | Tiny icon chunk |
| `dist/sw.js` | `2.5 kB` (precache 11 entries, 12.18 KiB) | — | No HTML precache; runtime `NetworkFirst` for navigation |

---

## 4. API Latency Baseline (Local Isolated JSON Repository)

All 12 probed endpoints returned HTTP `200` in **4–10 ms**:
- `/api/health`: 6 ms (364 B)
- `/api/auth/public-context`: 6 ms (918 B)
- `/api/v1/public/institutions`: 4 ms (203 B)
- `/api/v1/developer/overview`: 5 ms (2,503 B)
- `/api/v1/developer/control-plane/operations`: 7 ms (3,157 B)
- `/api/v1/developer/control-plane/database/overview`: 6 ms (17,749 B)
- `/api/v1/developer/control-plane/database/collections`: 10 ms (26,452 B)
- `/api/v1/developer/control-plane/approvals`: 7 ms (26 B)
- `/api/v1/developer/control-plane/studio`: 8 ms (15,590 B)
- `/api/v1/developer/control-plane/operators`: 7 ms (2,426 B)
- `/api/v1/developer/control-plane/audit/verify-chain`: 8 ms (414 B)
- `/api/v1/developer/health`: 5 ms (4,895 B)

*Caveat:* These numbers reflect an in-process local repository with minimal test records. Production Firestore round-trip latency and cold-start overhead on Vercel serverless functions will be higher and should be benchmarked on staging with realistic dataset sizes.

---

## 5. Top Follow-Up Performance Opportunities (Advisory)

1. **Code-split large chunks:** Convert heavy sub-panels (`DatabaseAdminPanel`, `RoleWorkspaces`, floor-plan editor) to lazy imports and evaluate `manualChunks` so `index-*.js` drops below 500 kB raw.
2. **Modern image formats (WebP/AVIF):** Add `<picture>` sources with WebP fallback for the two editorial photos (can save another ~30–40% over progressive JPEG).
3. **Measure real LCP on deployed production:** Chromium reported `lcpMs: null` in the short scripted load window; run Lighthouse / PageSpeed Insights after redeploying to Vercel to capture field-like LCP/INP.
