# DORMEX — Authoritative Data Model

## 1. Platform & Multi-Tenant Entities
- **`PlatformIdentityConfig`**: Configurable platform product name, tagline, monogram, version, and immutable `internalPlatformId` (`platform_core_accomm_v1`).
- **`TenantBrandingConfig`**: Stable `tenantId`, unique URL `slug`, `lifecycleState` (`REQUESTED | UNDER_REVIEW | APPROVED | PROVISIONING | ACTIVE | REJECTED | SUSPENDED | ARCHIVED`), `enabledModules`, `allowedHierarchyTypes`, `terminology`, `roleLabels`, and immutable `provisioningHistory`.
- **`InstitutionAccessRequest`**: Public onboarding request with `requestRef`, SHA-256 `accessCodeHash` (raw code never stored), requested slug, contact details, capacity estimates, desired modules, review decision notes, and provisioned tenant linkage.
- **`PlatformChangeRequest`**: Institutional platform change request (`requestRef`, `tenantId`, `category`, `priority`, `lifecycleState`, `correlationId`, `githubIssue`, `comments`, `internalDeveloperNotes`, `linkedPullRequests`).
- **`GitHubWebhookDeliveryRecord`**: Deduplicated webhook delivery ledger keyed by `X-GitHub-Delivery`.

## 2. Five Separated Relationship Graphs
1. **Physical Containment Graph (`physicalContainmentEdges`)**: `INSTITUTION -> CAMPUS -> BUILDING -> FLOOR -> ROOM -> SEAT`
2. **Organizational Membership Graph (`orgMembershipEdges`)**: Institutional unit memberships (`FACULTY_STAFF`, `RESIDENT_STUDENT`, `ADMIN_OFFICE`)
3. **Reporting Relationship Graph (`reportingEdges`)**: Supervisory chains (`CHIEF_WARDEN -> WARDEN -> DEPUTY_WARDEN`) with DFS cycle prevention
4. **Authority & Permission Scope Graph (`authorityEdges`)**: Scoped role grants (`INSTITUTION | CAMPUS | BUILDING | FLOOR | DEPARTMENT`) with revocation timestamps
5. **Resource Occupancy Graph (`occupancyEdges`)**: Active student-to-seat assignments protecting occupied beds during structural floor-plan edits

## 3. Transactional Revision & Allocation Entities
- **`FloorPlanRevision` & `HierarchyRevision`**: Optimistic version locking (`version`), lifecycle (`DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED | REJECTED | WITHDRAWN`), validation impact report, conflict resolution plans (`REASSIGN_TO_SEAT`), and forward-only rollback lineage (`rollbackOfRevisionId`).
- **`AllocationCycle`, `AllocationPool`, `WaitingRoomEntry`**: Enforces the 20/15/5 invariant (`maxTotalAdmissions = 20`, `standardCapBeforeRelease = 15`, `reservedPriorityPlaces = 5`) decoupled from physical cot counts.
- **`AuditEventRecord`**: Append-only, secret-redacted institutional, security, and developer audit trail indexed by `correlationId`.
