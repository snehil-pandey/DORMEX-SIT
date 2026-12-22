# DORMEX Enterprise System Architecture

## 1. Governing Architectural Principle
> *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*

---

## 2. Layered Domain & Persistence Architecture

```
+-----------------------------------------------------------------------------------+
| Presentation Layer (React 19 + Tailwind CSS + Interactive SVG CAD Canvas)         |
| - HomePage.tsx | InstitutionalLoginPortal.tsx | RoleWorkspaces.tsx                |
| - FloorPlanVisualizer.tsx (SVG Editor) | HierarchyAndRoleBuilder.tsx (5-Graph)    |
| - BrandingAndIdentityModal.tsx | DeveloperControlPlane.tsx                        |
+-----------------------------------------------------------------------------------+
                                        |
              HTTPS / JSON + HttpOnly Cookie (dormex_session) + X-CSRF-Token
              WebSocket (/ws) with Handshake Cookie Verification & Tenant Scoping
                                        v
+-----------------------------------------------------------------------------------+
| API & Session Boundary Layer (server.ts + src/domain/sessionAuth.ts)              |
| - InstitutionalAuthService: scrypt password verification, 256-bit sessions, CSRF  |
| - Live Revocation Gate: rejects deactivated users or revoked supervising Wardens  |
| - Tenant Scope Filter: filterStateForTenantScope prevents cross-tenant leakage    |
+-----------------------------------------------------------------------------------+
                                        |
                                        v
+-----------------------------------------------------------------------------------+
| Authoritative Domain Engines (src/domain/engine.ts + src/domain/revisionEngine.ts)|
| - RBAC + ABAC + Relationship Authorization (authorizeOperation)                   |
| - 20 / 15 / 5 Allocation Cycle Engine & Concurrent Waiting Room Pools             |
| - Transactional Floor Plan Revision Engine & SVG Sanitizer                        |
| - 5-Graph Hierarchy & Role Revision Engine with Cycle & Escalation Detection      |
+-----------------------------------------------------------------------------------+
                                        |
                                        v
+-----------------------------------------------------------------------------------+
| Modular Repository & Capability Layer (src/domain/repository.ts)                  |
| - PlatformRepository Interface + AdapterCapabilityContract                        |
| - DurableTransactionalRepository: mutex-serialized ACID transactions,             |
|   referential integrity verification, atomic rollback on failure,                 |
|   and write-temp-and-rename persistence (.data/dormex-authoritative-db.json)      |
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

## 4. Storage Adapter Capability Matrix

| Provider Key | ACID Transactions | Concurrent Production Allocation | Atomic Revision Publishing | Reversible Migrations | Intended Use |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `local_transactional` | Yes (Mutex + Snapshot Rollback) | Yes | Yes | Yes | Local development & evaluation with restart-safe durability |
| `postgresql` | Yes (Serializable / Row Locking) | Yes | Yes | Yes | Production authoritative transactional relational database |
| `mongodb` | Replica-Set Dependent | Replica-Set Only | Replica-Set Only | Yes | Document store with explicit capability checks |
| `json` | **No** (`false`) | **No** (`false`) | **No** (`false`) | **No** (`false`) | Versioned backup, export/import validation, and interchange only |
