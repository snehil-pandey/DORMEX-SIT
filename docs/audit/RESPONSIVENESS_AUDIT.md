# DORMEX — Responsiveness Audit

**Date:** 2026-12-30  
**Browser:** Headless Chromium `155.0.8059.12`  
**Total Viewport Checks:** **66** (across small mobile `320×568`, standard mobile `375×667`, modern mobile `390×844`, tablet `768×1024`, laptop `1024×768` / `1280×800`, and desktop `1440×900`).

---

## 1. Before vs. After Horizontal Overflow Matrix

| Viewport | Route | Baseline Overflow | Post-Fix Overflow | Root Cause & Resolution |
| :--- | :--- | :--- | :--- | :--- |
| `768×1024` (tablet) | `/` | **40 px** (`808 / 768`) | **0 px** | `PublicTopBar` switched to inline desktop nav at `md` (`768px`), clipping left brand and right CTA. Moved breakpoint to `lg` (`1024px`). |
| `768×1024` (tablet) | `/help` | **40 px** (`808 / 768`) | **0 px** | Fixed by the same `PublicTopBar` `lg` breakpoint update. |
| `320×568` (small mobile) | `/` (signed in) | **1 px** (`321 / 320`) | **0 px** | Authenticated hero button `Continue as Audit Platform Owner` used `whitespace-nowrap`. Changed to `max-w-full min-w-0` with inner `truncate`. |
| `320×568` (small mobile) | `/dev/database` | **84 px** (`404 / 320`) | **0 px** | KPI grid used `grid-cols-2` without `min-w-0`, and collections table lacked inner scroll containment. Switched KPI grid to `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`, wrapped table in `overflow-x-auto`, made top-bar actions icon-compact on `<sm`, and added `max-w-full overflow-x-clip` on `AppShell`'s main column. |
| `375×667` (standard mobile) | `/dev/database` | **29 px** (`404 / 375`) | **0 px** | Resolved by the same `DatabaseAdminPanel` and `AppShell` fixes. |
| `390×844` (modern mobile) | `/i/e2e-uni` (E2E) | `0 px` baseline → `165 px` intermediate regression | **0 px** | Caught by re-running `npm run test:e2e`. Restored `truncate min-w-0 max-w-[165px] sm:max-w-[300px] lg:max-w-none` on `PublicTopBar` brand button. |
| All other 60 checks | Public, `/dev/*`, `/app/*` | `0 px` | **0 px** | Verified in Chromium sweep (`66 / 66` pass). |

---

## 2. Visual Polish Improvements Verified by Screenshots

- **`resp-home-768x1024.png`:** `DORMEX` brand on the left, `Open Developer Console` + hamburger drawer button on the right, clean spacing, zero clipping.
- **`resp-home-320x568.png`:** Brand wordmark `DORMEX` renders completely without `"D.."` truncation; hamburger button fits comfortably on one row.
- **`resp-dev-375x667.png`:** Developer Control Plane header and contextual onboarding guide stack cleanly with readable copy.
- **`student-mobile-390.png`:** Breadcrumbs display only the active leaf (`Profile`), removing the orphan `> >` chevrons seen before the fix.

---

## 3. Accessibility Target-Size Observations (Remaining Minor Polish)

Automated DOM probes flagged small interactive targets (`< 24×24 px`, WCAG 2.2 AA recommendation) on several routes:

- `/` (10 targets), `/institutions` (11), `/request-access` (17, including `13×13` checkboxes), `/help` (10), `/login` (5), `/dev` (10), `/app/chief-warden` (9).
- Typical items: inline text links (`16px` line height) in footer/back-links and native `13×13` checkboxes in `/request-access`.

**Recommendation (non-blocking polish):** Increase vertical hit padding (`py-1.5` or `min-h-[24px]`) on footer/back links and use styled/enlarged `h-4 w-4` (`16×16`) checkboxes with full-label click hit areas (`p-2.5` label wrapper already provides generous click target on module cards).

---

## 4. Residual Heading Hierarchy Note

- All 5 audited public routes and `/dev` now have sequential heading hierarchies (`skip: []`), `h1: 1`, `main: 1`, `unlabeledInputs: 0`, `unnamedButtons: 0`, `imgsWithoutAlt: 0`.
- `/app/chief-warden` reported 1 remaining `h1->h3` jump inside a nested workspace card when no cycle is active (minor follow-up).
