# DORMEX Canonical User Workflows & Operational Lifecycles

## 1. Strict Institutional Authentication & Evaluation Credential Workflow
1. **Provisioning (Evaluation Mode)**: An evaluator opens the **Institutional Login Portal**, selects a target tenant (`tenant_nit_01` or `tenant_westlake_02`) and target principal (`STUDENT`, `HOSTEL_OFFICE`, `DEPUTY_WARDEN`, `WARDEN`, `CHIEF_WARDEN`, or `DEVELOPER_OBSERVER`), and invokes `POST /api/auth/provision-evaluation-credential`.
2. **Ephemeral Secret Generation**: The server generates a random 128-bit password, stores only its salted `crypto.scryptSync` hash on disk, records an audit event, and returns the ephemeral password once.
3. **Session Establishment**: The user submits their email and password to `POST /api/auth/login`. The server sets an `HttpOnly; SameSite=Lax` cookie (`dormex_session`) and returns the session-bound `csrfToken`.
4. **Live Revocation**: Logging out (`POST /api/auth/logout`) or having authority revoked by the Chief Warden immediately invalidates the server session and notifies connected WebSockets (`session:revoked`).

---

## 2. Seven-Stage Student Accommodation Lifecycle
1. **Stage 1 — Application & Quota Classification**: Student profile is registered under `STANDARD` or `PRIORITY` quota with verified CGPA and academic year.
2. **Stage 2 — Supporting Document Upload & Verification**: Student uploads PDF/PNG/JPEG documents (`POST /api/student/upload-document`, guarded against executable extensions/MIME types). Hostel Office verifies documents (`POST /api/office/verify-documents`), transitioning student status to `ELIGIBLE`.
3. **Stage 3 — Waiting Room Entry (`GENERAL` / `MERIT`)**: Eligible student enters an isolated waiting pool (`POST /api/allocation/enter-waiting-room`). Deterministic ranking assigns queue position and `ACTIVE_TURN` window.
4. **Stage 4 — Interactive SVG Seat Selection & Atomic Claim**: Student inspects active gender-eligible building floor plans, selects an `AVAILABLE` cot, and confirms (`POST /api/allocation/claim-seat`) with an `idempotencyKey`. Server enforces the **20 / 15 / 5 capacity invariant** atomically.
5. **Stage 5 — Fee Obligation Settlement**: Hostel Office records fee payment (`POST /api/office/record-fee`); full settlement marks `feeCleared = true`.
6. **Stage 6 — Physical Room Key Dispatch & Check-In**: Once allocated and fee-cleared, Hostel Office dispatches and hands over the physical room key (`POST /api/office/dispatch-key`).
7. **Stage 7 — In-Residence Operations & Departure Clearance**: Student submits maintenance complaints or room transfer requests. At term completion, Hostel Office issues an official Departure Clearance Certificate (`POST /api/office/issue-clearance`), atomically releasing the seat back to `AVAILABLE`.

---

## 3. Transactional Floor Plan Revision & Allocation Protection Workflow
1. **Drafting (`DRAFT`)**: Hostel Office, Warden (for assigned building), or Chief Warden opens **Interactive Revision Editor Mode** in `FloorPlanVisualizer`, adds/resizes/relocates rooms or adjusts seat capacity, and saves a draft (`POST /api/floorplan/revisions/save-draft`).
2. **Geometry & Allocation Protection Validation (`VALIDATING`)**:
   - Server checks all rooms on the floor for bounding-box overlap (`GEOMETRY_OVERLAP`) and boundary overflow (`GEOMETRY_OUT_OF_BOUNDS`).
   - Server checks if any occupied room's capacity is reduced below its active occupied bed count or if any occupied seat is removed. If so, it emits a `BLOCKING` `AllocationImpactItem` naming the affected student(s).
3. **Conflict Resolution**: Editor selects an available replacement seat (`REASSIGN_TO_SEAT`) for each affected student.
4. **Submission & Review (`SUBMITTED -> UNDER_REVIEW -> APPROVED`)**: Proposer submits the revision (`POST /api/floorplan/revisions/transition`). Chief Warden reviews the diff and allocation impact report and approves.
5. **Atomic Publication (`PUBLISHED`) & Forward Rollback**: Chief Warden publishes the revision. The server verifies `baseLiveHash === currentLiveHash`, atomically rebinds any reassigned students' allocations and occupancy edges, updates live rooms/seats, recalculates building totals, and broadcasts `floorplan:revision_published`. Historical published revisions can be rolled back forward via `POST /api/floorplan/revisions/rollback`.

---

## 4. Five-Graph Organizational Hierarchy & Role Revision Workflow
1. **Multi-Graph Inspection & Drafting**: Authorized user opens `HierarchyAndRoleBuilder` and switches across the 5 distinct relationship graphs:
   - Graph 1: Physical Containment (`Campus -> Building -> Floor -> Room -> Seat`)
   - Graph 2: Organizational Membership (`Institution -> Campus/Department -> Member`)
   - Graph 3: Reporting Relationships (`Deputy Warden -> reportsTo -> Warden -> Chief Warden`)
   - Graph 4: Authority & Permission Scopes (`Principal -> Role -> Scope Target`)
   - Graph 5: Resource Occupancy (`Student -> Seat Allocation`)
2. **Safety Validation**: Server runs `detectOrgUnitContainmentCycles`, `detectReportingGraphCycles`, privilege escalation guards (preventing non-`SUPER_ADMIN` actors from granting `SUPER_ADMIN` capabilities), and active staff assignment impact checks.
3. **Approval & Atomic Publication**: Chief Warden approves and publishes the hierarchy revision (`POST /api/hierarchy/revisions/transition`), atomically updating custom roles, org nodes, and relationship edges.
