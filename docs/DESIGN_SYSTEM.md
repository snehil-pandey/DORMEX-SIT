# DORMEX Authoritative Design System & UI Governance

> Single source of truth for visual tokens, navigation architecture, shared component primitives, and interface cohesion across the DORMEX public web layer, authenticated institutional software, and platform developer console.

## 1. Two Cohesive Visual Layers

DORMEX intentionally maintains two distinct, clearly related visual personalities sharing one token contract (`src/design-system/tokens.ts` and `src/index.css`):

1. **Public Editorial Layer** (`/`, `/institutions`, `/i/:slug`, `/product`, `/security`, `/architecture`, `/for-institutions`, `/for-students`, `/contact`)
   - Warm architectural ivory canvas (`--dormex-editorial-bg: #FBF9F5`) paired with deep midnight slate ink (`--dormex-editorial-ink: #0B1120`) and crisp hairline borders (`--dormex-editorial-border: #E5E7EB`).
   - Display serif headings (`Newsreader` / `--dormex-font-serif`) paired with geometric body copy (`Plus Jakarta Sans` / `--dormex-font-sans`).
   - Governed exclusively by `PublicTopBar` (strict 3-zone header: Brand Lockup | Primary Navigation Links | Sign-In & Primary CTA, fixed `64px` height, responsive mobile drawer).
2. **Internal Precision Software Layer** (`/app/*` and `/dev/*`)
   - Clean neutral workspace canvas (`--dormex-surface-canvas: #F8FAFC` / dark `#090D16`), elevated card/surface white (`--dormex-surface-card: #FFFFFF` / dark `#0F1623`), subtle 1px structural borders (`#E2E8F0` / dark `#1E293B`), and a single primary institutional accent (`#1D4ED8` / blue-700).
   - High-legibility `Plus Jakarta Sans` UI copy and `JetBrains Mono` (`tabular-nums`) for codes, IDs, coordinates, scores, and audit digests.
   - Governed exclusively by `AppShell` (stable `256px` desktop sidebar, collapsible navigation groups, sticky `56px` top bar with `Breadcrumbs`, `Ctrl+K` quick-jump command palette, theme toggle, and responsive mobile drawer).

## 2. Authoritative Design Token Contract

All shared dimensions, typography, surfaces, and semantic states are defined in `src/design-system/tokens.ts` and mirrored as CSS custom properties in `src/index.css`:

| Category | Token / CSS Variable | Light Value | Dark Value | Usage |
| :--- | :--- | :--- | :--- | :--- |
| **Layout** | `DORMEX_TOKENS.layout.publicHeaderHeightPx` | `64px` | `64px` | `PublicTopBar` height across all public routes |
| **Layout** | `DORMEX_TOKENS.layout.appTopBarHeightPx` | `56px` | `56px` | Sticky top bar inside `AppShell` |
| **Layout** | `DORMEX_TOKENS.layout.appSidebarWidthPx` | `256px` | `256px` | Stable desktop sidebar across `/app/*` and `/dev/*` |
| **Surface** | `--dormex-editorial-bg` | `#FBF9F5` | `#0B1120` | Public editorial canvas |
| **Surface** | `--dormex-surface-canvas` | `#F8FAFC` | `#090D16` | Authenticated app & developer workspace canvas |
| **Surface** | `--dormex-surface-card` | `#FFFFFF` | `#0F1623` | Structural panels, tables, drawers |
| **Border** | `--dormex-border-subtle` | `#E2E8F0` | `#1E293B` | Hairline 1px section dividers & table borders |
| **Accent** | `--dormex-accent-primary` | `#1D4ED8` | `#3B82F6` | Primary actions, active nav states, focus rings |
| **Semantic** | `STATUS_TONE_CLASSES` | `neutral`, `info`, `success`, `warning`, `danger` | Dark-safe contrast | Icon + text status indicators (zero decorative pills) |

## 3. Shared Component Inventory (`src/components/ui/DormexUI.tsx`)

New pages and modules **must** compose from `DormexUI` instead of recreating headers, tables, drawers, or tab strips:

- **`PublicTopBar`**: Strict 3-zone public navigation bar with active link highlighting and mobile drawer.
- **`AppShell`**: Unified authenticated shell shared by the Institutional Application (`/app/*`) and Developer Control Plane (`/dev/*`) with collapsible `AppNavGroup` sections, `Breadcrumbs`, `Ctrl+K` Command Palette, and mobile slide-over drawer.
- **`PageHeader`**: Standardized workspace header with title, concise subtitle, metadata slot, and right-aligned action bar.
- **`SegmentedTabs`**: Keyboard-accessible (`ArrowLeft`/`ArrowRight`) view switcher for secondary workspace modes.
- **`StatusLabel`**: Zero-pill semantic state indicator combining a crisp `lucide-react` icon with tabular text.
- **`DataTable`**: Responsive tabular data grid with horizontal scroll protection, `tabular-nums`, empty/loading states, and row click support.
- **`Drawer`**: Right-hand contextual slide-over inspection/editing drawer with Escape dismissal and backdrop focus containment.
- **`FormField`**, **`SectionAccordion`**, **`ActionMenu`**: Standardized form labeling/validation hints, collapsible sections, and contextual menus.
- **`EmptyState`**, **`ErrorState`**, **`PermissionDeniedState`**, **`LoadingSkeleton`**: Uniform zero-data, error-recovery, access-boundary, and loading states.

## 4. Spatial & Floor-Plan Interaction Standards (`FloorPlanVisualizer.tsx`)

- Floor plans operate as a synchronized **Map + List** spatial studio (`Map + List`, `Map`, or `List` modes).
- Supports bounding-box **Fit** calculation, mouse-wheel zoom, `Shift+Click` / checkbox **multi-room selection**, and automatic **Level-of-Detail (LOD)** overview rendering when zoomed below 75% or displaying >24 rooms.
- Clicking or checking any room in the room/occupancy list synchronizes immediately with the SVG canvas selection and inspection panel.
- All occupancy, availability, reservation, and restriction indicators come directly from persisted institutional records (zero fabricated counts).

## 5. Responsive Breakpoints & Density Rules

- **Mobile (`< 768px`)**: Sidebar collapses into an accessible slide-over drawer; `PublicTopBar` links collapse into a mobile sheet; tables scroll horizontally inside bordered containers.
- **Tablet (`768px – 1023px`)**: Compact single-column stacks for drawers and split canvases.
- **Desktop (`>= 1024px`)**: Persistent `256px` sidebar, `1280px` max content container (`max-w-7xl`), and side-by-side spatial Map + List / detail inspector layouts.
- **Zero-Pill Metadata Discipline**: Do not scatter rounded status badges across cards or tables. Use `StatusLabel` (icon + text) or clean tabular typography.

## 6. Governance Checklist for All Future UI Changes

Before merging any new page, workspace, or component:
1. Does it read brand names and terminology dynamically from `platformIdentity` / `activeTenant` (zero hardcoded `DORMEX` strings in tenant views)?
2. Does it wrap inside `PublicTopBar` (public) or `AppShell` (internal/dev) without creating a bespoke navigation bar?
3. Are all colors, spacing, radii, and fonts sourced from `src/design-system/tokens.ts` and `src/index.css`?
4. Are tables, drawers, tabs, empty states, and permission denials built with `DormexUI` primitives?
5. Are numeric columns, scores, and counts rendered with `tabular-nums`?
6. Is every interactive element keyboard-accessible with visible `:focus-visible` outlines?
7. Does it separate Public, Institutional, and Developer experiences strictly (no developer diagnostics on public pages; no operational staff controls in the developer console)?
8. Are all displayed counts and records sourced strictly from authoritative backend APIs with zero dummy fallbacks?
