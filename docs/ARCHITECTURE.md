# DORMEX Enterprise System Architecture

## 1. Governing Architectural Principle
> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

---

## 2. Layered Domain & Persistence Architecture

```text
+-----------------------------------------------------------------------------------+
| Presentation Layer (React 19 + Vite 8 + Tailwind CSS 4 + PWA)                     |
| - HomePage.tsx | InstitutionPublicSite.tsx | InstitutionalLoginPortal.tsx         |
| - FloorPlanVisualizer.tsx (SVG CAD) | HierarchyAndRoleBuilder.tsx (5-Graph)       |
| - DeveloperControlPlane.tsx | DatabaseAdminPanel.tsx                              |
+-----------------------------------------------------------------------------------+
                         |                                  |
        HTTPS / JSON (/api/*)                    Firebase Auth + Rules
                         v                                  v
+----------------------------------------+  +---------------------------------------+
| Trusted Backend Layer                  |  | Firebase Managed Platform             |
| - Vercel Functions (api/**/*.ts)       |  | - Cloud Firestore (authoritative)     |
|   with isolated api/tsconfig.json      |  | - Realtime DB (live state & presence) |
| - Express + WebSocket (server.ts)      |  | - Firebase Auth (identity)            |
|   for local dev & automated tests      |  | - Deny-by-default security rules      |
+----------------------------------------+  +---------------------------------------+
                         |
                         v
+-----------------------------------------------------------------------------------+
| Authoritative Domain Engines (src/domain/*)                                       |
| - RBAC + ABAC + Relationship Authorization (permissionRegistry.ts)                |
| - 20 / 15 / 5 Allocation Cycle Engine & Concurrent Waiting Room Pools             |
| - Transactional Floor Plan Revision Engine & SVG Sanitizer                        |
| - 5-Graph Hierarchy & Role Revision Engine with Cycle & Escalation Detection      |
| - Three-Tier Identity, Import Hardening & Database Admin Safeguards               |
+-----------------------------------------------------------------------------------+
```

---

## 3. Explicit Separation of the Five Relationship Models
Rather than forcing physical buildings, staff reporting lines, and student beds into a single conflated parent-child tree, DORMEX models five distinct relationship graphs in `PlatformStateSnapshot`:

1. **Physical Containment Graph (`physicalContainmentEdges`)**:
   - `CAMPUS -> BUILDING -> FLOOR -> ROOM -> SEAT`
2. **Organizational Membership Graph (`orgUnits`, `orgMembershipEdges`)**:
   - `INSTITUTION -> CAMPUS / DEPARTMENT / OFFICE -> USER / STUDENT`
3. **Reporting Relationship Graph (`reportingEdges`)**:
   - `USER (Deputy Warden) --[SUPERVISED_BY]--> USER (Warden) --[REPORTS_TO]--> USER (Chief Warden)`
   - Validated against directed cycles (`detectReportingGraphCycles`).
4. **Authority & Permission Scope Graph (`authorityEdges`)**:
   - `USER --[Role + CanonicalPermissions]--> INSTITUTION | BUILDING | SELF`
5. **Resource Occupancy & Assignment Graph (`occupancyEdges`)**:
   - `STUDENT --[OCCUPIED_BY (AllocationId)]--> SEAT`

---

## 4. TypeScript Compilation Boundaries

To prevent frontend-only Vite/PWA ambient types from leaking into serverless Node functions (avoiding `TS2688` resolution errors during Vercel deployments):

- **`src/vite-env.d.ts`**: Declares `/// <reference types="vite/client" />` and `/// <reference types="vite-plugin-pwa/client" />` exclusively within frontend source scope.
- **`tsconfig.json`**: Root configuration without global frontend `"types"` overrides; excludes `dist` and `dist-server`.
- **`api/tsconfig.json`**: Isolated Node-focused configuration (`"lib": ["ES2022"]`, omitting `"types"` so Vercel's native TypeScript 7.1.2 transpiler does not emit `TS2688` while `@types/node` still resolves from module imports) for Vercel serverless functions under `api/**/*.ts`.
- **`npm run lint`**: Executes `tsc --noEmit && tsc -p api/tsconfig.json --noEmit` in CI so genuine type errors fail builds cleanly.
