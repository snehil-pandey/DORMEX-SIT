/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Canonical Domain Types for DORMEX Platform.
 * Strictly separates Internal Identity (immutable IDs), Display Identity (platform branding),
 * Tenant Identity (institution-specific white-labeling, hierarchy, and terminology),
 * and the Five Explicit Relationship Graphs:
 *   1. Physical Containment Graph
 *   2. Organizational Membership Graph
 *   3. Reporting Relationship Graph
 *   4. Authority & Permission Scope Graph
 *   5. Resource Occupancy & Assignment Graph
 */

export type StorageProviderType = 'postgres' | 'local_transactional' | 'mongodb' | 'json';

export type CanonicalRoleKey =
  | 'INSTITUTION_OWNER'
  | 'INSTITUTION_ADMIN'
  | 'CHIEF_WARDEN'
  | 'WARDEN'
  | 'DEPUTY_WARDEN'
  | 'HOSTEL_OFFICE'
  | 'ALLOCATION_OFFICER'
  | 'INSTITUTIONAL_AUDITOR'
  | 'STUDENT'
  | 'DEVELOPER_OBSERVER'
  | 'CUSTOM_ROLE';

export type AccountCategory = 'PLATFORM_STAFF' | 'OFFICE_PERSONNEL' | 'ORDINARY_USER';

export type RoleNamespace = 'PLATFORM_ROLE' | 'INSTITUTIONAL_ROLE' | 'USER_CATEGORY';

export type AuthorityScopeType =
  | 'PLATFORM'
  | 'INSTITUTION'
  | 'CAMPUS'
  | 'ORG_UNIT'
  | 'HOSTEL'
  | 'BUILDING'
  | 'FLOOR'
  | 'ROOM'
  | 'RESOURCE'
  | 'OPERATION'
  | 'SELF';

export type PermissionKey =
  | 'platform:configure_identity'
  | 'platform:manage_institutions'
  | 'platform:approve_requests'
  | 'platform:run_provisioning'
  | 'platform:configure_studio'
  | 'platform:manage_hierarchy'
  | 'platform:manage_operators'
  | 'platform:manage_support_access'
  | 'platform:read_operations'
  | 'platform:retry_jobs'
  | 'platform:read_audit'
  | 'platform:transfer_ownership'
  | 'platform.database.overview.read'
  | 'platform.database.collections.read'
  | 'platform.database.documents.read'
  | 'platform.database.documents.create'
  | 'platform.database.documents.update'
  | 'platform.database.documents.delete'
  | 'platform.database.query.execute'
  | 'platform.database.aggregate.execute'
  | 'platform.database.indexes.manage'
  | 'platform.database.integrity.read'
  | 'platform.database.export.execute'
  | 'platform.database.import.execute'
  | 'platform.database.backup.create'
  | 'platform.database.restore.execute'
  | 'platform.database.maintenance.execute'
  | 'platform.staff.manage'
  | 'platform.roles.manage'
  | 'tenant:configure_branding'
  | 'tenant:configure_hierarchy'
  | 'tenant:approve_hierarchy'
  | 'tenant:manage_roles'
  | 'tenant:manage_office_personnel'
  | 'tenant:import_users'
  | 'tenant:manage_user_lifecycle'
  | 'tenant:manage_user_categories'
  | 'tenant:configure_fields'
  | 'tenant:configure_identifiers'
  | 'tenant:configure_academic_structure'
  | 'building:propose'
  | 'building:approve'
  | 'building:activate'
  | 'building:manage_inventory'
  | 'floorplan:edit_draft'
  | 'floorplan:submit_proposal'
  | 'floorplan:approve_publish'
  | 'warden:appoint'
  | 'warden:revoke'
  | 'deputy:appoint'
  | 'deputy:revoke'
  | 'deputy:act'
  | 'deputy:override'
  | 'allocation:configure_cycle'
  | 'allocation:manage_pools'
  | 'allocation:run_simulation'
  | 'allocation:execute_round'
  | 'allocation:approve_exception'
  | 'allocation:join_queue'
  | 'allocation:confirm_seat'
  | 'application:submit'
  | 'application:verify_documents'
  | 'application:decide_eligibility'
  | 'student:read_directory'
  | 'student:manage_records'
  | 'student:export_records'
  | 'student:view_sensitive_fields'
  | 'records:export'
  | 'fee:record_payment'
  | 'fee:grant_clearance'
  | 'registration:submit'
  | 'registration:manage_programs'
  | 'registration:review'
  | 'payment:submit_evidence'
  | 'payment:verify'
  | 'payment:assign_reviewer'
  | 'key:dispatch'
  | 'clearance:issue_certificate'
  | 'complaint:submit'
  | 'complaint:manage'
  | 'room_change:request'
  | 'room_change:approve'
  | 'audit:read_institutional'
  | 'developer:observe_control_plane';

export interface PlatformIdentityConfig {
  /** Immutable internal platform identifier */
  internalPlatformId: string;
  /** Configurable platform/product name (default: "DORMEX") */
  productName: string;
  productTagline: string;
  logoMonogram: string;
  faviconUrl: string;
  loginPageTitle: string;
  loginPageSubtitle: string;
  allowInstitutionalLoginBranding: boolean;
  emailSenderName: string;
  emailFooterNotice: string;
  customDomainPrimary: string;
  updatedAt: string;
  updatedBy: string;
  version: number;
}

export interface TerminologyDictionary {
  institutionSingular: string;
  campusSingular: string;
  buildingSingular: string;
  buildingPlural: string;
  floorSingular: string;
  roomSingular: string;
  seatSingular: string;
  seatPlural: string;
  allocationCycleLabel: string;
  waitingRoomLabel: string;
}

export type FieldSensitiveClassification =
  | 'PUBLIC'
  | 'INTERNAL'
  | 'CONFIDENTIAL'
  | 'RESTRICTED_PII'
  | 'RESTRICTED_MEDICAL_OR_WELFARE'
  | 'INTERNAL_STAFF_NOTES';

export interface RoleFieldVisibilityRule {
  hiddenFieldKeys?: string[];
  readOnlyFieldKeys?: string[];
  allowedSensitiveClassifications?: FieldSensitiveClassification[];
  STUDENTS?: {
    visibleFields?: string[];
    editableFields?: string[];
    redactedFields?: string[];
  };
}

export interface RoleCrudCapabilities {
  canCreate: boolean;
  canRead: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canExport: boolean;
  canDelegate: boolean;
}

export interface RolePermissionPolicyRules {
  requireReasonForSensitive?: boolean;
  requireSecondReviewer?: boolean;
  disableSelfApproval?: boolean;
  allowedScopeTypes?: AuthorityScopeType[];
  separationOfDutiesWithRoleIds?: string[];
}

export interface RoleDisplayDefinition {
  /** Stable internal role ID, e.g., "role_chief_warden" */
  internalRoleId: string;
  tenantId?: string | null; // null = global canonical baseline, or tenant-specific custom role
  canonicalKey: CanonicalRoleKey;
  /** Role namespace separating Platform, Institutional Office, and Ordinary User Categories */
  roleNamespace?: RoleNamespace;
  /** Enforced identity tier permitted to hold this role */
  accountCategory?: AccountCategory;
  /** Configurable user-facing role label */
  displayName: string;
  description: string;
  permissions: PermissionKey[];
  scopeLevel: 'PLATFORM' | 'INSTITUTION' | 'CAMPUS' | 'ORG_UNIT' | 'HOSTEL' | 'BUILDING' | 'FLOOR' | 'ROOM' | 'RESOURCE' | 'OPERATION' | 'OPERATIONAL' | 'SELF' | 'TECHNICAL';
  isSystemProtected: boolean;
  status?: 'ACTIVE' | 'DISABLED' | 'ARCHIVED';
  policyRules?: RolePermissionPolicyRules;
  fieldVisibility?: RoleFieldVisibilityRule;
  crudCapabilities?: RoleCrudCapabilities;
  effectiveStart?: string | null;
  effectiveEnd?: string | null;
  createdByUserId?: string;
  updatedAt?: string;
}

export interface NavigationLabelConfig {
  overview: string;
  applications: string;
  allocation: string;
  buildings: string;
  operations: string;
  governance: string;
  requests: string;
  audit: string;
}

// ============================================================================
// THE FIVE EXPLICIT RELATIONSHIP GRAPHS
// ============================================================================

/**
 * Graph 1: Physical Containment Node & Edge
 * Campus -> Building -> Floor -> Room -> Seat/Bed
 */
export interface PhysicalContainmentEdge {
  id: string;
  tenantId: string;
  parentType: 'INSTITUTION' | 'CAMPUS' | 'BUILDING' | 'FLOOR' | 'ROOM';
  parentId: string;
  childType: 'CAMPUS' | 'BUILDING' | 'FLOOR' | 'ROOM' | 'SEAT';
  childId: string;
  active: boolean;
}

/**
 * Graph 2: Organizational Structure & Membership
 * Institution -> Division/Campus/Department/Unit -> Member
 */
export type OrgUnitType =
  | 'INSTITUTION'
  | 'CAMPUS'
  | 'DIVISION'
  | 'DEPARTMENT'
  | 'HOSTEL_ZONE'
  | 'BUILDING'
  | 'BLOCK'
  | (string & {});

export interface OrganizationalUnitNode {
  id: string;
  tenantId: string;
  unitType: OrgUnitType;
  name: string;
  code: string;
  parentId?: string | null;
  parentUnitId?: string | null;
  leadTitle?: string;
  linkedPhysicalTargetId?: string | null;
  active: boolean;
}

export interface OrganizationalMembershipEdge {
  id: string;
  tenantId: string;
  orgUnitId: string;
  memberUserId: string;
  membershipType: 'FACULTY_STAFF' | 'ADMINISTRATIVE_STAFF' | 'ENROLLED_STUDENT';
  active: boolean;
}

/**
 * Graph 3: Reporting Relationship Graph
 * Subordinate (e.g., Deputy Warden) --reportsTo--> Supervisor (e.g., Warden)
 */
export interface ReportingRelationshipEdge {
  id: string;
  tenantId: string;
  subordinateUserId: string;
  supervisorUserId: string;
  relationshipType: 'DIRECT_SUPERVISION' | 'DELEGATED_OVERSIGHT' | 'EXECUTIVE_REPORTING';
  scopeBuildingId: string | null;
  active: boolean;
  establishedAt: string;
}

export interface HierarchyLevelRule {
  levelKey: string;
  displayLabel: string;
  orderIndex: number;
  category: 'ORGANIZATIONAL' | 'PHYSICAL' | 'ADMINISTRATIVE';
  allowedParentLevels: string[];
  allowMultipleRoots?: boolean;
  optional?: boolean;
  requiredAttributes?: string[];
  isAllocatableResource?: boolean;
  capacityBehavior?: 'NONE' | 'AGGREGATE_CHILDREN' | 'FIXED_CAPACITY' | 'EXCLUSIVE_SLOT';
  defaultVisibilityPolicy?: ResourceVisibilityPolicy;
}

export interface HierarchySchemaConfig {
  id: string;
  tenantId: string;
  name: string;
  version: number;
  levels: HierarchyLevelRule[];
  isDefault: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface CampusNode {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  city?: string;
  state?: string;
  orgUnitId?: string | null;
  active: boolean;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Graph 4: Authority & Permission Scope Graph
 * Principal --assignedRole--> RoleDefinition --scopedTo--> Target
 * Supports multiple roles per user, effective windows, approvals, and instant revocation.
 */
export interface AuthorityAssignmentEdge {
  id: string;
  tenantId: string;
  principalUserId: string;
  internalRoleId: string;
  scopeType: AuthorityScopeType;
  scopeTargetId: string;
  delegatedByUserId: string | null;
  active: boolean;
  status?: 'PENDING_APPROVAL' | 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'REJECTED';
  effectiveStart?: string;
  effectiveEnd?: string | null;
  requiresApproval?: boolean;
  approvedByUserId?: string | null;
  approvedAt?: string | null;
  reason?: string | null;
  grantedAt: string;
  revokedAt: string | null;
  revokedByUserId?: string | null;
  revocationReason?: string | null;
}

/**
 * Graph 5: Resource Occupancy & Assignment Graph
 * Student --occupies/holds--> Seat/Bed
 */
export interface ResourceOccupancyEdge {
  id: string;
  tenantId: string;
  studentId: string;
  seatId: string;
  roomId: string;
  floorId?: string;
  buildingId: string;
  cycleId: string;
  allocationPool?: 'PRIORITY' | 'STANDARD' | 'GENERAL' | 'MERIT';
  occupancyStatus: 'ACTIVE_OCCUPANT' | 'RESERVED_HOLD' | 'VACATED';
  status?: 'ACTIVE' | 'VACATED';
  assignedAt: string;
  allocatedAt?: string;
  releasedAt: string | null;
  vacatedAt?: string | null;
}

// ============================================================================
// TRANSACTIONAL PUBLISHING WORKFLOW & REVISION GOVERNANCE
// ============================================================================

export type RevisionLifecycleState =
  | 'DRAFT'
  | 'VALIDATING'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'REJECTED'
  | 'WITHDRAWN';

export interface AllocationImpactItem {
  impactId: string;
  severity: 'BLOCKING' | 'WARNING';
  conflictType:
    | 'CAPACITY_REDUCED_BELOW_OCCUPANCY'
    | 'OCCUPIED_SEAT_REMOVED'
    | 'OCCUPIED_ROOM_REMOVED'
    | 'BUILDING_DEACTIVATED_WITH_OCCUPANTS'
    | 'STAFF_ORPHANED_BY_NODE_CHANGE'
    | 'ACTIVE_PERMISSION_REMOVED';
  roomId?: string;
  roomNumber?: string;
  seatId?: string;
  seatLabel?: string;
  affectedStudentId?: string;
  affectedStudentName?: string;
  affectedRegistrationNumber?: string;
  affectedUserId?: string;
  description: string;
  requiresResolution: boolean;
}

export interface AllocationConflictResolution {
  impactId: string;
  affectedStudentId: string;
  action: 'REASSIGN_TO_SEAT' | 'KEEP_ORIGINAL_CAPACITY';
  targetReplacementSeatId?: string;
  authorizedByUserId: string;
  resolutionNotes: string;
}

export interface RevisionValidationReport {
  valid: boolean;
  validatedAt: string;
  validatedAgainstLiveHash: string;
  geometryErrors: string[];
  overlapConflicts: string[];
  graphCycleErrors: string[];
  privilegeEscalationErrors: string[];
  allocationImpacts: AllocationImpactItem[];
  unresolvedBlockingImpactsCount: number;
}

export interface RevisionHistoryEvent {
  id: string;
  fromState: RevisionLifecycleState | null;
  toState: RevisionLifecycleState;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  reason: string;
  timestamp: string;
}

export interface FloorPlanRevision {
  id: string;
  tenantId: string;
  buildingId: string;
  floorId: string;
  floorNumber: number;
  title: string;
  description: string;
  /** Authoritative live hash this revision was branched from */
  baseLiveHash: string;
  /** Optimistic concurrency version incremented on every draft save */
  version: number;
  lifecycleState: RevisionLifecycleState;
  proposedRooms: RoomRecord[];
  proposedSeats: SeatRecord[];
  conflictResolutions: AllocationConflictResolution[];
  validationReport: RevisionValidationReport | null;
  sanitizedSvgSource?: string | null;
  createdByUserId: string;
  createdByName: string;
  submittedByUserId: string | null;
  reviewedByUserId: string | null;
  approvedByUserId: string | null;
  publishedByUserId: string | null;
  rollbackOfRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  history: RevisionHistoryEvent[];
}

export interface HierarchyRevision {
  id: string;
  tenantId: string;
  title: string;
  description: string;
  baseLiveHash: string;
  version: number;
  lifecycleState: RevisionLifecycleState;
  proposedOrgUnits: OrganizationalUnitNode[];
  proposedRoles: RoleDisplayDefinition[];
  proposedReportingEdges: ReportingRelationshipEdge[];
  proposedAuthorityEdges: AuthorityAssignmentEdge[];
  validationReport: RevisionValidationReport | null;
  createdByUserId: string;
  createdByName: string;
  submittedByUserId: string | null;
  reviewedByUserId: string | null;
  approvedByUserId: string | null;
  publishedByUserId: string | null;
  rollbackOfRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  history: RevisionHistoryEvent[];
}

export interface ActiveEditorPresence {
  sessionId: string;
  userId: string;
  userName: string;
  userRole: CanonicalRoleKey;
  tenantId: string;
  resourceType: 'FLOOR_PLAN' | 'HIERARCHY';
  resourceId: string; // e.g., floorId or tenantId
  revisionId: string | null;
  lastHeartbeatAt: string;
}

// ============================================================================
// TENANT, USER & OPERATIONAL ENTITIES
// ============================================================================

export type InstitutionLifecycleState =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'INFO_REQUESTED'
  | 'REQUESTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'PROVISIONING'
  | 'READY_FOR_HANDOVER'
  | 'HANDOVER_PENDING'
  | 'ACTIVE_INSTITUTION'
  | 'ACTIVE'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'CLOSED'
  | 'ARCHIVED';

export interface InstitutionProvisioningEvent {
  id: string;
  fromState?: InstitutionLifecycleState | null;
  toState?: InstitutionLifecycleState;
  actorDeveloperId?: string;
  reason?: string;
  action?: string;
  actorId?: string;
  actorName?: string;
  timestamp: string;
  notes?: string;
}

export interface HandoverChecklistItem {
  stepNumber: number;
  key: string;
  label: string;
  passed: boolean;
  details: string;
}

export interface InstitutionHandoverRecord {
  id: string;
  tenantId: string;
  initiatedByDeveloperId: string;
  initiatedByDeveloperName: string;
  receivingAdminUserIds: string[];
  acceptedByUserId: string | null;
  acceptedByName: string | null;
  fromState: InstitutionLifecycleState;
  toState: InstitutionLifecycleState;
  status: 'READY_VALIDATED' | 'HANDOVER_PENDING' | 'COMPLETED' | 'FAILED_VALIDATION' | 'REOPENED_PROVISIONING';
  checklist: HandoverChecklistItem[];
  provisioningAuthorityRevoked: boolean;
  notes: string;
  createdAt: string;
  completedAt: string | null;
}

export interface SupportAccessGrant {
  id: string;
  tenantId: string;
  requestedByDeveloperId: string;
  requestedByDeveloperName: string;
  initiatedBy?: 'DEVELOPER' | 'INSTITUTION';
  purpose: string;
  scope: 'READ_DIAGNOSTICS' | 'READ_CONFIGURATION' | 'READ_AUDIT';
  requestedResourceIds?: string[];
  allowedOperations?: string[];
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'REVOKED' | 'EXPIRED';
  approvedByUserId: string | null;
  approvedByName: string | null;
  decisionNotes: string | null;
  requestedAt: string;
  approvedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  revokedByUserId: string | null;
  actionLog?: Array<{
    id: string;
    timestamp: string;
    actorUserId: string;
    operation: string;
    resource: string;
    summary: string;
  }>;
}

export interface TenantBrandingConfig {
  /** Immutable internal tenant identifier, e.g., "tenant_sit_01" */
  tenantId: string;
  /** Unique, stable URL slug for institution-scoped routes, e.g., "sit", "chinmaya-vidyalaya" */
  slug: string;
  /** Controlled lifecycle state */
  lifecycleState: InstitutionLifecycleState;
  /** Formal handover ownership status */
  handoverStatus?: 'IN_PROVISIONING' | 'READY_FOR_HANDOVER' | 'HANDOVER_PENDING' | 'HANDED_OVER';
  /** Configurable institution display name */
  institutionName: string;
  /** Configurable tenant system title */
  systemDisplayName: string;
  /** Optional institution-scoped login page subtitle */
  loginPageSubtitle?: string;
  institutionLogoText: string;
  primaryColorHex: string;
  accentColorHex: string;
  customDomain: string;
  loginMethods: ('EMAIL_PASSWORD' | 'INSTITUTIONAL_SSO' | 'REGISTRATION_NO' | 'INVITATION_ONLY')[];
  selfRegistrationEnabled: boolean;
  terminology: TerminologyDictionary;
  roleLabels: Partial<Record<CanonicalRoleKey, string>> & {
    CHIEF_WARDEN: string;
    WARDEN: string;
    DEPUTY_WARDEN: string;
    HOSTEL_OFFICE: string;
    STUDENT: string;
    DEVELOPER_OBSERVER: string;
    CUSTOM_ROLE: string;
  };
  navigationLabels: NavigationLabelConfig;
  hierarchyTemplate: string[];
  hierarchySchemaId?: string;
  allowedHierarchyTypes?: string[];
  workflowStages: string[];
  resourceCategories?: string[];
  isSyntheticDemo?: boolean;
  syntheticDisclaimer?: string;
  seedRunId?: string | null;
  notificationPolicies?: {
    operationalDigestEnabled: boolean;
    escalationHours: number;
    allowStudentRoomChangeNotices: boolean;
  };
  enabledModules: {
    allocationEngine: boolean;
    waitingRoom: boolean;
    floorPlanVisualizer: boolean;
    wishlistInvitations: boolean;
    roomChangeTransfers: boolean;
    feeLifecycle: boolean;
    documentVerification: boolean;
    keyDispatchClearance: boolean;
    complaintsMaintenance: boolean;
  };
  institutionType?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  academicCalendarConfig?: {
    progressionRule: 'AUTOMATIC_BY_SESSION' | 'MANUAL_PROMOTION_GATE' | 'CREDITS_THRESHOLD';
    graduationTransition: 'ARCHIVE_TO_ALUMNI' | 'RETAIN_READ_ONLY' | 'DEACTIVATE_RESIDENCY';
    calendarLabel: string;
    termStartMonth: number;
    termEndMonth: number;
  };
  userOnboardingPolicy?: {
    allowPublicSelfSignup: boolean;
    requirePreRegistrationMatch: boolean;
    requireEmailVerification: boolean;
    allowedEmailDomains: string[];
    defaultUserCategoryRoleId: string;
  };
  appliedTemplateId?: string | null;
  appliedTemplateVersion?: number | null;
  institutionCustomizations?: string[];
  provisioningHistory?: InstitutionProvisioningEvent[];
  handoverHistory?: InstitutionHandoverRecord[];
  version: number;
  updatedAt: string;
}

// ============================================================================
// PLATFORM CONTROL PLANE ENTITIES (APPROVALS, PROVISIONING, OPERATORS, FLAGS)
// ============================================================================

export type PlatformApprovalType =
  | 'INSTITUTION_APPLICATION'
  | 'INSTITUTION_ACTIVATION'
  | 'HIERARCHY_CHANGE'
  | 'SUPPORT_ACCESS'
  | 'OWNERSHIP_CHANGE'
  | 'POLICY_EXCEPTION'
  | 'PLATFORM_OPERATOR_CHANGE'
  | 'DATABASE_RESTORE'
  | 'DESTRUCTIVE_DB_OPERATION'
  | 'ROLE_POLICY_CHANGE'
  | 'SENSITIVE_DELEGATION';

export type PlatformApprovalStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'CHANGES_REQUESTED'
  | 'ESCALATED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export interface PlatformApprovalHistoryEntry {
  id: string;
  action:
    | 'SUBMITTED'
    | 'UNDER_REVIEW'
    | 'CHANGES_REQUESTED'
    | 'APPROVED'
    | 'REJECTED'
    | 'REASSIGNED'
    | 'ESCALATED'
    | 'CANCELLED';
  actorUserId: string;
  actorName: string;
  actorBoundary: 'PLATFORM_DEVELOPER' | 'INSTITUTIONAL_STAFF' | 'PUBLIC_APPLICANT' | 'SYSTEM';
  fromStatus: PlatformApprovalStatus | null;
  toStatus: PlatformApprovalStatus;
  reason: string;
  assignedReviewerId?: string | null;
  timestamp: string;
}

export interface PlatformApprovalRecord {
  id: string;
  requestRef: string;
  approvalType: PlatformApprovalType;
  tenantId: string; // '__PLATFORM__' or target institution tenantId
  institutionName?: string | null;
  dedupeKey: string;
  requesterUserId: string;
  requesterName: string;
  requesterBoundary: 'PLATFORM_DEVELOPER' | 'INSTITUTIONAL_STAFF' | 'PUBLIC_APPLICANT' | 'SYSTEM';
  requestedAction: string;
  title: string;
  summary: string;
  supportingData: Record<string, unknown>;
  status: PlatformApprovalStatus;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  assignedReviewerId: string | null;
  assignedReviewerName: string | null;
  requiresDistinctApprover: boolean;
  decision: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES' | null;
  decisionReason: string | null;
  decidedByUserId: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  escalatedToUserId?: string | null;
  history: PlatformApprovalHistoryEntry[];
  version: number;
  submittedAt: string;
  updatedAt: string;
}

export type ProvisioningStepKey =
  | 'VALIDATE_CONFIGURATION'
  | 'VALIDATE_HIERARCHY'
  | 'GENERATE_STABLE_IDENTIFIERS'
  | 'CREATE_BASELINE_RECORDS'
  | 'INITIALIZE_ROLES_AND_PERMISSIONS'
  | 'INITIALIZE_ACADEMIC_AND_RESOURCE_CONFIG'
  | 'PROVISION_INITIAL_ADMIN'
  | 'RECORD_PROVISIONING_LEDGER'
  | 'VERIFY_RECORDS_AND_INDEXES'
  | 'MARK_OPERATIONAL';

export interface ProvisioningStepRecord {
  stepNumber: number;
  key: ProvisioningStepKey;
  label: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  startedAt: string | null;
  completedAt: string | null;
  details: string;
  errorMessage?: string | null;
}

export interface ProvisioningRunRecord {
  id: string;
  tenantId: string;
  institutionSlug: string;
  institutionName: string;
  idempotencyKey: string;
  sourceApprovalId: string | null;
  initiatedByUserId: string;
  initiatedByName: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'INTERRUPTED';
  steps: ProvisioningStepRecord[];
  completedStepKeys: ProvisioningStepKey[];
  failedStepKey: ProvisioningStepKey | null;
  lastError: string | null;
  retryCount: number;
  initialAdminUserId: string | null;
  initialAdminEmail: string | null;
  targetLifecycleAfterProvisioning: 'ACTIVE' | 'READY_FOR_HANDOVER';
  version: number;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export type PlatformOperatorRole =
  | 'PLATFORM_OWNER'
  | 'PLATFORM_ADMIN'
  | 'PLATFORM_APPROVER'
  | 'PLATFORM_ONBOARDING_OFFICER'
  | 'PLATFORM_ACCOUNTS_OFFICER'
  | 'PLATFORM_OPERATIONS_OFFICER'
  | 'PLATFORM_SECURITY_OFFICER'
  | 'PLATFORM_SUPPORT'
  | 'PLATFORM_AUDITOR'
  | 'CUSTOM_PLATFORM_ROLE';

export type PlatformOperatorPermission =
  | 'developer:observe_control_plane'
  | 'platform:configure_identity'
  | 'platform:manage_institutions'
  | 'platform:approve_requests'
  | 'platform:run_provisioning'
  | 'platform:configure_studio'
  | 'platform:manage_hierarchy'
  | 'platform:manage_operators'
  | 'platform.staff.manage'
  | 'platform.roles.manage'
  | 'platform:manage_support_access'
  | 'platform:read_operations'
  | 'platform:retry_jobs'
  | 'platform:read_audit'
  | 'platform:transfer_ownership'
  | 'platform.database.overview.read'
  | 'platform.database.collections.read'
  | 'platform.database.documents.read'
  | 'platform.database.documents.create'
  | 'platform.database.documents.update'
  | 'platform.database.documents.delete'
  | 'platform.database.query.execute'
  | 'platform.database.aggregate.execute'
  | 'platform.database.indexes.manage'
  | 'platform.database.integrity.read'
  | 'platform.database.export.execute'
  | 'platform.database.import.execute'
  | 'platform.database.backup.create'
  | 'platform.database.restore.execute'
  | 'platform.database.maintenance.execute'
  | 'audit:read_institutional';

export interface PlatformOperatorDelegation {
  id: string;
  grantedByUserId: string;
  grantedByName: string;
  permissions: PlatformOperatorPermission[];
  reason: string;
  effectiveStart: string;
  expiresAt: string;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  revokedAt?: string | null;
  revokedByUserId?: string | null;
}

export interface PlatformOperatorRecord {
  id: string;
  tenantId: '__PLATFORM__';
  accountCategory?: AccountCategory;
  name: string;
  email: string;
  platformRole: PlatformOperatorRole;
  customRoleId?: string | null;
  permissions: PlatformOperatorPermission[];
  status: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
  isLastOwnerProtected: boolean;
  inviteTokenHash?: string | null;
  inviteExpiresAt?: string | null;
  delegations: PlatformOperatorDelegation[];
  sessionVersion: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformFeatureFlagRecord {
  id: string;
  featureKey: string;
  label: string;
  description: string;
  category: 'CORE_OPERATIONS' | 'GOVERNANCE' | 'CONFIGURATION' | 'INTEGRATION';
  globalState: 'ENABLED' | 'ROLLOUT' | 'DISABLED';
  minCompatibleVersion: string;
  institutionOverrides: Record<string, boolean>;
  updatedByUserId: string;
  updatedAt: string;
  version: number;
}

export interface PlatformUser {
  id: string;
  tenantId: string;
  /** Strictly enforced Three-Tier Account Category boundary */
  accountCategory?: AccountCategory;
  name: string;
  fullName?: string;
  username?: string;
  email: string;
  registrationNumber?: string;
  internalRoleId: string;
  canonicalRole: CanonicalRoleKey;
  additionalRoles?: CanonicalRoleKey[];
  /** Optional assigned USER_CATEGORY template ID for ordinary users (grants zero admin permissions) */
  userCategoryRoleId?: string | null;
  /** Lifecycle & onboarding governance provenance */
  registrationSource?: 'ADMIN_CREATED' | 'BULK_IMPORT' | 'PRE_REGISTERED_ACTIVATION' | 'PROVISIONED' | 'SELF_SERVICE';
  activationStatus?: 'ACTIVE' | 'PENDING_ACTIVATION' | 'SUSPENDED' | 'REVOKED';
  orgUnitId?: string | null;
  campusId?: string | null;
  department?: string | null;
  /** Building assignment for WARDEN and DEPUTY_WARDEN */
  assignedBuildingId: string | null;
  /** Required supervising Warden ID when canonicalRole === 'DEPUTY_WARDEN' */
  supervisingWardenId: string | null;
  /** Associated student record when canonicalRole === 'STUDENT' */
  studentId: string | null;
  active: boolean;
  appointedBy?: string | null;
  appointedAt?: string;
  revokedAt?: string | null;
  updatedAt?: string;
  sessionVersion?: number;
}

export type BuildingLifecycleState =
  | 'PROPOSED'
  | 'DRAFT'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'ACTIVE'
  | 'RESERVED'
  | 'RESTRICTED'
  | 'INACTIVE'
  | 'RETIRED'
  | 'ARCHIVED'
  | 'REJECTED';

export interface SeatRecord {
  id: string;
  tenantId: string;
  buildingId: string;
  floorId: string;
  roomId: string;
  roomNumber: string;
  seatLabel: string; // e.g. "A", "B"
  bedType?: string;
  status: 'AVAILABLE' | 'OCCUPIED' | 'MAINTENANCE' | 'RESERVED_HOLD';
  occupiedByStudentId: string | null;
  allocationId: string | null;
  isAccessible?: boolean;
  features: string[];
  x?: number;
  y?: number;
  version?: number;
  /** Relative coordinates within the room or floor SVG canvas */
  svgOffset?: { dx: number; dy: number };
}

export interface RoomRecord {
  id: string;
  tenantId: string;
  buildingId: string;
  floorId: string;
  floorNumber: number;
  roomNumber: string;
  label?: string;
  capacity: number;
  occupiedCount: number;
  genderRestriction: 'MALE' | 'FEMALE' | 'COED';
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'QUAD' | 'ACCESSIBLE' | 'TRIPLE_SHARED' | 'ACCESSIBLE_SUITE';
  status: 'OPERATIONAL' | 'OUT_OF_SERVICE';
  isAccessible?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  amenities?: string[];
  version?: number;
  svgBounds: { x: number; y: number; width: number; height: number };
  dimensionsMeters?: { widthM: number; lengthM: number };
}

export interface FloorRecord {
  id: string;
  tenantId: string;
  buildingId: string;
  floorNumber: number;
  label: string;
  wing: string;
  totalRooms?: number;
  totalSeats?: number;
  occupiedSeats?: number;
  canvasWidth?: number;
  canvasHeight?: number;
  version?: number;
  liveRevisionHash?: string;
  activePublishedRevisionId?: string | null;
}

export interface HostelBuilding {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  campusId?: string | null;
  orgUnitId?: string | null;
  campusName: string;
  genderPolicy: 'MALE' | 'FEMALE' | 'COED';
  ResourceCategory?: string;
  lifecycleState: BuildingLifecycleState;
  proposedByUserId: string;
  approvedByUserId: string | null;
  decisionReason: string | null;
  assignedWardenId: string | null;
  assignedDeputyWardenId: string | null;
  wardenUserId?: string | null;
  deputyWardenUserIds?: string[];
  totalFloors: number;
  totalRooms: number;
  totalPhysicalSeats: number;
  occupiedSeats: number;
  reservedPriorityPoolRatio?: number;
  allowedYears?: number[];
  curfewTime?: string;
  messFacility?: string;
  floorPlanSvgType: 'COURTYARD_WING' | 'LINEAR_CORRIDOR' | 'TOWER_QUAD';
  hostelProfileId?: string | null;
  eligibleAcademicYearCodes?: string[];
  customFields?: Record<string, unknown>;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export type BuildingRecord = HostelBuilding;

export type ApplicationStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_VERIFICATION'
  | 'APPROVED'
  | 'REJECTED';

export type QuotaCategory =
  | 'GENERAL'
  | 'MERIT_SCHOLAR'
  | 'ACCESSIBILITY_PRIORITY'
  | 'INTERNATIONAL'
  | 'SPORTS_QUOTA'
  | (string & {});

export interface StudentDocument {
  id: string;
  type: 'IDENTITY_CARD' | 'ADMISSION_OFFER' | 'FEE_RECEIPT' | 'MEDICAL_CERTIFICATE' | 'RESIDENCE_PROOF';
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  storageKey: string;
  uploadedAt: string;
  status: 'UPLOADED' | 'VERIFIED' | 'REJECTED';
  verifiedByUserId: string | null;
  rejectionReason: string | null;
}

export interface StudentRecord {
  id: string;
  tenantId: string;
  userId: string;
  registrationNumber: string;
  secondaryIdentifiers?: Record<string, string>;
  fullName: string;
  email: string;
  department: string;
  sectionOrBatch?: string;
  programme?: string;
  academicSessionCode?: string;
  academicYear: number;
  academicYearCode?: string;
  academicYearLabel?: string;
  admissionYear?: number;
  graduationYear?: number;
  academicStatus?: 'ACTIVE' | 'INACTIVE' | 'GRADUATED' | 'ON_LEAVE' | (string & {});
  studentCategoryCode?: string;
  categoryCodes?: string[];
  gender: 'MALE' | 'FEMALE';
  cgpa: number;
  distanceKm: number;
  homeTown?: string;
  quotaCategory: QuotaCategory;
  scholarshipStatus?: string;
  assignedPriorityRank: number | null;
  priorityRank?: number | null;
  numericPriorityScore?: number | null;
  priorityScore?: number | null;
  applicationTimestamp?: string;
  applicationStatus: ApplicationStatus;
  workflowStage?: string;
  documentsVerified: boolean;
  isEligibleForAllocation: boolean;
  eligibilityNotes: string;
  preferredPool: 'GENERAL' | 'MERIT' | 'PRIORITY' | 'STANDARD';
  preferredBuildingId?: string | null;
  preferredHostelIds?: string[];
  alternativeHostelIds?: string[];
  preferredRoomType?: string;
  wishlistBuildingIds?: string[];
  wishlistRoomNumbers: string[];
  invitedRoommateStudentId: string | null;
  accessibilityRequired?: boolean;
  approvedExceptionId?: string | null;
  allocatedSeatId: string | null;
  allocatedRoomId: string | null;
  allocatedBuildingId: string | null;
  previousAllocatedBuildingId?: string | null;
  allocationConfirmedAt: string | null;
  feeTotalAmount: number;
  feePaidAmount: number;
  feeCleared: boolean;
  feeReceiptRef?: string;
  keyStatus: 'NOT_READY' | 'READY' | 'DISPATCHED' | 'RECEIVED' | 'RETURNED';
  keyDispatchedAt?: string | null;
  checkInCompleted: boolean;
  clearanceStatus: 'NONE' | 'PENDING' | 'ISSUED';
  clearanceCertificateId: string | null;
  internalStaffNotes?: string;
  customFields?: Record<string, unknown>;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  documents: StudentDocument[];
  accommodationHistory: {
    id: string;
    action: 'INITIAL_ALLOCATION' | 'ROOM_TRANSFER' | 'DEPARTURE_RELEASE' | 'REVISION_REASSIGNMENT';
    buildingName: string;
    roomNumber: string;
    seatLabel: string;
    timestamp: string;
    notes: string;
  }[];
}

export interface AllocationPoolConfig {
  id: string;
  cycleId: string;
  tenantId: string;
  poolCode: 'GENERAL' | 'MERIT';
  name: string;
  active: boolean;
  activeTurnStudentId: string | null;
  turnStartedAt: string | null;
  turnExpiresAt: string | null;
  turnDurationSeconds: number;
}

export interface AllocationCycle {
  id: string;
  tenantId: string;
  name: string;
  academicSession: string;
  status: 'CONFIGURING' | 'ACTIVE' | 'CLOSED';
  maxTotalAdmissions: number; // default 20
  standardCapBeforeRelease: number; // default 15
  reservedPriorityPlaces: number; // default 5
  priorityWindowOpen: boolean;
  priorityWindowClosesAt: string;
  admittedStandardCount: number;
  admittedPriorityCount: number;
  totalAdmittedCount: number;
}

export interface WaitingRoomEntry {
  id: string;
  tenantId: string;
  cycleId: string;
  poolCode: 'GENERAL' | 'MERIT';
  studentId: string;
  studentName: string;
  registrationNumber: string;
  isPriorityQualified: boolean;
  deterministicRankScore: number;
  queuePosition: number;
  status: 'WAITING' | 'ACTIVE_TURN' | 'CONFIRMED' | 'EXPIRED' | 'WITHDRAWN' | 'CANCELLED';
  joinedAt: string;
  turnAssignedAt: string | null;
  turnExpiresAt: string | null;
  confirmedSeatId: string | null;
  idempotencyKey?: string;
}

export interface HostelComplaintRequest {
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  buildingId: string;
  roomNumber: string;
  category: 'ELECTRICAL' | 'PLUMBING' | 'FURNITURE' | 'WATER' | 'CLEANING' | 'OTHER';
  title: string;
  description: string;
  status: 'SUBMITTED' | 'ACKNOWLEDGED' | 'ASSIGNED' | 'IN_PROGRESS' | 'RESOLVED' | 'DISPUTED';
  assignedToRole: string;
  handledByUserId: string | null;
  resolutionNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoomChangeRequest {
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  currentBuildingId: string;
  currentSeatId: string;
  currentRoomNumber: string;
  targetBuildingId: string;
  targetSeatId: string;
  targetRoomNumber: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewedByUserId: string | null;
  decisionNotes: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface DeputyActionRecord {
  id: string;
  tenantId: string;
  buildingId: string;
  deputyUserId: string;
  deputyName: string;
  supervisingWardenId: string;
  actionType: 'COMPLAINT_RESOLUTION' | 'ROOM_INSPECTION_HOLD' | 'STUDENT_NOTICE';
  targetResourceId: string;
  summary: string;
  originalOutcome: string;
  status: 'ACTIVE' | 'WARDEN_APPROVED' | 'WARDEN_OVERRIDDEN';
  overriddenByWardenId: string | null;
  overrideReason: string | null;
  overrideOutcome: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export type AuditCategory =
  | 'INSTITUTIONAL_AUDIT'
  | 'SECURITY_EVENT'
  | 'TECHNICAL_LOG'
  | 'DEVELOPER_ACTIVITY'
  | 'DATA_GOVERNANCE';

export type ActingAuthorityType =
  | 'PLATFORM_DEVELOPER'
  | 'PLATFORM_DATABASE_ADMIN'
  | 'PLATFORM_RBAC_GUARD'
  | 'INSTITUTIONAL_STAFF'
  | 'DELEGATED_AUTHORITY'
  | 'APPROVED_SUPPORT_GRANT'
  | 'SYSTEM';

export interface AuditEvent {
  id: string;
  tenantId: string;
  sequence?: number;
  prevEventHash?: string;
  eventHash?: string;
  category: AuditCategory;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  actingAuthority?: ActingAuthorityType;
  action: string;
  targetResource: string;
  organizationalScope: string;
  outcome: 'SUCCESS' | 'DENIED' | 'CONFLICT' | 'OVERRIDDEN';
  reason: string;
  correlationId: string;
  beforeStateRedacted: Record<string, unknown> | null;
  afterStateRedacted: Record<string, unknown> | null;
  timestamp: string;
}

export interface NotificationItem {
  id: string;
  tenantId: string;
  recipientUserId?: string | null;
  recipientStudentId: string | null;
  recipientRole: CanonicalRoleKey | 'ALL';
  channelBoundary?: 'INSTITUTIONAL_OPERATIONAL' | 'PLATFORM_DEVELOPER_NOTICE';
  sentByBoundary?: 'INSTITUTION' | 'PLATFORM_DEVELOPER';
  eventType: string;
  title: string;
  message: string;
  linkedResourceId: string;
  relatedEntityType?: 'REGISTRATION' | 'PAYMENT' | 'ROLE' | 'ALLOCATION' | 'SYSTEM';
  relatedEntityId?: string | null;
  actionUrl?: string | null;
  createdAt: string;
  read: boolean;
  readAt?: string | null;
}

// ============================================================================
// REGISTRATION & PROVIDER-INDEPENDENT PAYMENT VERIFICATION WORKFLOWS
// ============================================================================

export type PaymentProviderType =
  | 'MANUAL_BANK_OR_UPI'
  | 'RAZORPAY'
  | 'STRIPE'
  | 'INSTITUTION_COUNTER';

export type PaymentChannelType =
  | 'UPI'
  | 'NEFT'
  | 'RTGS'
  | 'IMPS'
  | 'BANK_CHALLAN'
  | 'DEMAND_DRAFT'
  | 'ONLINE_GATEWAY'
  | 'INSTITUTION_COUNTER';

export type RegistrationProgramStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';

export type RegistrationStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'PAYMENT_SUBMITTED'
  | 'UNDER_REVIEW'
  | 'CLARIFICATION_REQUIRED'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN';

export type PaymentSubmissionStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'CLARIFICATION_REQUIRED'
  | 'VERIFIED'
  | 'REJECTED'
  | 'SUPERSEDED';

export type PaymentDecisionAction =
  | 'ASSIGNED_REVIEWER'
  | 'CLAIMED_REVIEW'
  | 'APPROVE'
  | 'REQUEST_CLARIFICATION'
  | 'REJECT';

export interface RegistrationProgramRecord {
  id: string;
  tenantId: string;
  programCode: string;
  title: string;
  academicSessionId?: string | null;
  buildingId?: string | null;
  feeAmount: number;
  currency: string;
  maxCapacity: number;
  confirmedCount: number;
  allowedProviders: PaymentProviderType[];
  paymentInstructions: string;
  eligibleAcademicYears?: number[];
  status: RegistrationProgramStatus;
  opensAt?: string | null;
  closesAt?: string | null;
  version: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegistrationRecord {
  id: string;
  tenantId: string;
  programId: string;
  studentId: string;
  studentUserId: string;
  studentName: string;
  registrationNumber: string;
  buildingId?: string | null;
  preferredRoomType?: string | null;
  applicantNotes?: string | null;
  status: RegistrationStatus;
  assignedReviewerUserId?: string | null;
  assignedReviewerName?: string | null;
  assignedByUserId?: string | null;
  assignedAt?: string | null;
  latestPaymentSubmissionId?: string | null;
  paymentStatus: 'UNPAID' | 'SUBMITTED' | 'UNDER_REVIEW' | 'CLARIFICATION_REQUIRED' | 'VERIFIED' | 'REJECTED';
  feeAmountDue: number;
  currency: string;
  submittedAt: string;
  decidedAt?: string | null;
  decidedByUserId?: string | null;
  decisionSummary?: string | null;
  version: number;
  updatedAt: string;
}

export interface PaymentSubmissionRecord {
  id: string;
  tenantId: string;
  registrationId: string;
  programId: string;
  studentId: string;
  studentUserId: string;
  studentName: string;
  buildingId?: string | null;
  attemptNumber: number;
  provider: PaymentProviderType;
  paymentChannel: PaymentChannelType;
  amount: number;
  currency: string;
  transactionReference: string;
  normalizedTransactionReference: string;
  payerAccountLabel?: string | null;
  paidAt: string;
  evidenceFileId?: string | null;
  evidenceFileName?: string | null;
  evidenceMimeType?: string | null;
  evidenceSizeBytes?: number | null;
  evidenceSha256?: string | null;
  providerOrderId?: string | null;
  providerPaymentId?: string | null;
  providerMetadata?: Record<string, unknown> | null;
  status: PaymentSubmissionStatus;
  assignedReviewerUserId?: string | null;
  assignedReviewerName?: string | null;
  reviewedByUserId?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  reviewerNotes?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentVerificationDecisionRecord {
  id: string;
  tenantId: string;
  paymentSubmissionId: string;
  registrationId: string;
  action: PaymentDecisionAction;
  fromStatus: PaymentSubmissionStatus;
  toStatus: PaymentSubmissionStatus;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  targetReviewerUserId?: string | null;
  reason: string;
  paymentVersionBefore: number;
  paymentVersionAfter: number;
  createdAt: string;
}

export interface PaymentProviderSubmissionInput {
  tenantId: string;
  registrationId: string;
  amount: number;
  currency: string;
  paymentChannel: PaymentChannelType;
  transactionReference: string;
  payerAccountLabel?: string | null;
  paidAt: string;
  evidenceFileId?: string | null;
  evidenceFileName?: string | null;
  evidenceMimeType?: string | null;
  evidenceSizeBytes?: number | null;
  evidenceSha256?: string | null;
  providerMetadata?: Record<string, unknown> | null;
}

export interface PaymentProviderSubmissionResult {
  provider: PaymentProviderType;
  initialStatus: PaymentSubmissionStatus;
  normalizedTransactionReference: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  providerMetadata: Record<string, unknown> | null;
}

export interface PaymentProviderVerificationInput {
  payment: PaymentSubmissionRecord;
  action: 'APPROVE' | 'REQUEST_CLARIFICATION' | 'REJECT';
  reason: string;
  actorUserId: string;
}

export interface PaymentProviderVerificationResult {
  nextPaymentStatus: PaymentSubmissionStatus;
  nextRegistrationStatus: RegistrationStatus;
  nextRegistrationPaymentStatus: RegistrationRecord['paymentStatus'];
  providerMetadataPatch?: Record<string, unknown>;
}

export interface PaymentProviderAdapter {
  readonly providerType: PaymentProviderType;
  readonly displayName: string;
  readonly requiresManualEvidence: boolean;
  prepareSubmission(input: PaymentProviderSubmissionInput): PaymentProviderSubmissionResult;
  resolveVerificationTransition(input: PaymentProviderVerificationInput): PaymentProviderVerificationResult;
}

export interface StorageCapabilityContract {
  provider: StorageProviderType;
  displayName: string;
  supportsAcidTransactions: boolean;
  supportsRowOrDocLocking: boolean;
  supportsUniqueConstraints: boolean;
  supportsConcurrentProductionAllocation: boolean;
  supportsReversibleMigrations: boolean;
  supportsAtomicRevisionPublishing: boolean;
  connectionStatus: 'CONNECTED' | 'STANDBY_ADAPTER' | 'LOCAL_PORTABLE';
  activeReplicaSetOrPool: string;
  schemaVersion: string;
}

export interface GitHubDevOperationState {
  connectedRepo: string;
  appInstallationId: string;
  activeBranch: string;
  allowedBranches: string[];
  protectedBranches: string[];
  recentCommits: {
    sha: string;
    branch: string;
    message: string;
    author: string;
    timestamp: string;
    ciStatus: 'PASSED' | 'RUNNING' | 'FAILED';
    changedFiles: string[];
  }[];
  pullRequests: {
    number: number;
    title: string;
    sourceBranch: string;
    targetBranch: string;
    status: 'OPEN' | 'APPROVED' | 'MERGED';
    checksStatus: 'PASSED' | 'FAILED';
    migrationImpact: string;
    securityReview: string;
    createdAt: string;
  }[];
  deploymentProfiles: {
    id: string;
    name: string;
    frontendHost: string;
    backendHost: string;
    databaseProvider: string;
    environment: 'LOCAL' | 'STAGING' | 'PRODUCTION';
    healthStatus: 'HEALTHY' | 'DEGRADED';
  }[];
}

export interface ConfigurationDraftValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  impactSummary: {
    affectedUsersCount: number;
    affectedBuildingsCount: number;
    activeAllocationTurnsCount: number;
    requiresExecutiveApproval: boolean;
    preservesInternalIds: boolean;
  };
}

export interface AuthenticatedSessionInfo {
  authenticated: boolean;
  sessionId: string;
  csrfToken: string;
  user: PlatformUser;
  tenant: TenantBrandingConfig;
  effectivePermissions: PermissionKey[];
  expiresAt: string;
}

// ============================================================================
// PUBLIC INSTITUTION ACCESS REQUESTS & INSTITUTIONAL PLATFORM CHANGE REQUESTS
// ============================================================================

export interface InstitutionAccessRequest {
  id: string;
  requestRef: string;
  /** SHA-256 hash of the verification code returned once upon public submission */
  accessCodeHash: string;
  institutionName: string;
  requestedSlug: string;
  institutionType: string;
  officialEmail: string;
  contactFullName: string;
  contactRoleTitle: string;
  contactPhone?: string;
  officialDomain?: string;
  estimatedStudents: number;
  estimatedBuildings: number;
  desiredModules: string[];
  notes: string;
  status: InstitutionLifecycleState;
  submittedAt: string;
  updatedAt: string;
  reviewedByDeveloperId: string | null;
  reviewDecisionNotes: string | null;
  provisionedTenantId: string | null;
  provisionedSlug: string | null;
}

export type PlatformRequestCategory =
  | 'BUG_REPORT'
  | 'FEATURE_REQUEST'
  | 'CONFIGURATION_CHANGE'
  | 'MODULE_ACTIVATION'
  | 'INTEGRATION_REQUEST'
  | 'SECURITY_ISSUE'
  | 'DATA_EXPORT_MIGRATION'
  | 'UI_UX_IMPROVEMENT';

export type PlatformRequestLifecycleState =
  | 'SUBMITTED'
  | 'ISSUE_CREATED'
  | 'UNDER_REVIEW'
  | 'ACCEPTED'
  | 'NEEDS_INFORMATION'
  | 'REJECTED'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'CLOSED';

export type GitHubSyncStatus =
  | 'PENDING_SYNC'
  | 'SYNCED'
  | 'SYNC_FAILED'
  | 'RESTRICTED_LOCAL_ONLY';

export interface PlatformRequestComment {
  id: string;
  authorUserId: string;
  authorName: string;
  authorRole: CanonicalRoleKey;
  authorBoundary: 'INSTITUTION' | 'PLATFORM_DEVELOPER';
  body: string;
  createdAt: string;
}

export interface PlatformRequestInternalNote {
  id: string;
  authorDeveloperId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface GitHubIssueLinkRecord {
  repository: string;
  issueNumber: number | null;
  issueUrl: string | null;
  issueState: 'open' | 'closed' | null;
  isPubliclyVisible: boolean;
  syncStatus: GitHubSyncStatus;
  syncAttempts: number;
  lastSyncAttemptAt: string | null;
  lastSyncError: string | null;
}

export interface PlatformChangeRequest {
  id: string;
  requestRef: string;
  tenantId: string;
  institutionSlug: string;
  institutionName: string;
  submittedByUserId: string;
  submittedByName: string;
  submittedByRole: CanonicalRoleKey;
  category: PlatformRequestCategory;
  title: string;
  summary: string;
  problemStatement: string;
  desiredOutcome: string;
  businessJustification: string;
  affectedModules: string[];
  affectedRoles: string[];
  expectedBehavior: string;
  constraints: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  impactUrgency: string;
  reproductionSteps?: string;
  sanitizedErrorInfo?: string;
  acceptanceCriteria: string;
  attachments: { id: string; fileName: string; mimeType: string; fileSizeBytes: number; uploadedAt: string }[];
  lifecycleState: PlatformRequestLifecycleState;
  correlationId: string;
  githubIssue: GitHubIssueLinkRecord | null;
  comments: PlatformRequestComment[];
  /** Strictly restricted to platform developers; stripped before sending to institutional callers */
  internalDeveloperNotes: PlatformRequestInternalNote[];
  linkedPullRequests: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GitHubWebhookDeliveryRecord {
  deliveryId: string;
  event: string;
  action: string;
  issueNumber?: number;
  processedAt: string;
  outcome: 'PROCESSED' | 'IGNORED';
  linkedRequestId: string | null;
}

// ============================================================================
// RESOURCE OWNERSHIP, VISIBILITY, ASSIGNMENT, SHARING, FILTERING, POLICY & DELEGATION
// ============================================================================

export type ResourceTargetType = 'BUILDING' | 'FLOOR' | 'ROOM' | 'SEAT' | 'FACILITY';

export type ResourceVisibilityPolicy =
  | 'INSTITUTION_WIDE'
  | 'CAMPUS_WIDE'
  | 'ORG_UNIT_ONLY'
  | 'BUILDING_ASSIGNMENT_ONLY'
  | 'ROLE_RESTRICTED'
  | 'EXPLICITLY_SHARED'
  | 'PRIVATE_ADMINISTRATIVE'
  | 'PUBLIC_DISCOVERABLE';

export interface ResourceGovernanceRecord {
  id: string;
  tenantId: string;
  resourceType: ResourceTargetType;
  resourceId: string;
  ownership: {
    ownerTenantId: string;
    ownershipType: 'EXCLUSIVE' | 'JOINT_AGREEMENT';
    stewardOrgUnitId: string | null;
  };
  visibility: {
    policy: ResourceVisibilityPolicy;
    allowedRoles: CanonicalRoleKey[];
    allowedOrgUnitIds: string[];
    allowedBuildingIds: string[];
    discoverableInPublicCatalog: boolean;
  };
  access: {
    requiresExplicitScopeMatch: boolean;
    allowedUserIds: string[];
    restrictedToStaffOnly: boolean;
  };
  availability: {
    state: 'AVAILABLE' | 'TEMPORARILY_UNAVAILABLE' | 'MAINTENANCE' | 'RESTRICTED' | 'RETIRED';
    unavailableReason: string | null;
    availableFrom: string | null;
    availableUntil: string | null;
  };
  reservation: {
    reserved: boolean;
    eligibleCategories: string[];
    reservedForOrgUnitId: string | null;
    reservedUntil: string | null;
    notes: string | null;
  };
  exclusivity: {
    mode: 'EXCLUSIVE_INSTITUTION' | 'EXCLUSIVE_UNIT' | 'SHARED_CONTROLLED';
    allowCrossTenantSharing: boolean;
  };
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export interface ResourceAssignmentRecord {
  id: string;
  tenantId: string;
  resourceType: ResourceTargetType;
  resourceId: string;
  assigningEntityType: 'INSTITUTION' | 'ORG_UNIT' | 'USER';
  assigningEntityId: string;
  receivingEntityType: 'INSTITUTION' | 'ORG_UNIT' | 'USER' | 'ROLE';
  receivingEntityId: string;
  receivingEntityName: string;
  effectiveStart: string;
  effectiveEnd: string | null;
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'REJECTED';
  grantedPermissions: PermissionKey[];
  requiresApproval: boolean;
  approvedByUserId: string | null;
  approvedAt: string | null;
  revokedByUserId: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  notes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceSharingAgreement {
  id: string;
  ownerTenantId: string;
  receivingTenantId: string;
  resourceType: ResourceTargetType;
  resourceId: string;
  agreementTitle: string;
  purpose: string;
  allowedOperations: ('VIEW' | 'ALLOCATE' | 'INSPECT')[];
  effectiveStart: string;
  effectiveEnd: string | null;
  status: 'PROPOSED' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'REJECTED';
  approvedByOwnerUserId: string;
  approvedByReceiverUserId: string | null;
  revokedByUserId: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type FilterEntityType =
  | 'BUILDINGS'
  | 'HOSTELS'
  | 'ROOMS'
  | 'SEATS'
  | 'STUDENTS'
  | 'USERS'
  | 'AUDIT_EVENTS'
  | 'ASSIGNMENTS'
  | 'REQUESTS'
  | 'ALLOCATION_EXCEPTIONS'
  | 'ALLOCATION_ROUNDS';

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'not_contains'
  | 'matches_pattern'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'relative_days_lte'
  | 'relative_days_gte'
  | 'is_null'
  | 'is_not_null';

export interface FilterCondition {
  kind: 'condition';
  field: string;
  operator: FilterOperator;
  value?: unknown;
}

export interface FilterGroup {
  kind: 'group';
  combinator: 'AND' | 'OR';
  conditions: Array<FilterCondition | FilterGroup>;
}

export interface FilterQueryDefinition {
  entityType: FilterEntityType;
  search?: string;
  rootGroup: FilterGroup;
  sort?: Array<{ field: string; direction: 'asc' | 'desc' }>;
  groupBy?: string | null;
  columns?: string[];
  page?: number;
  pageSize?: number;
}

export interface SavedFilterView {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  entityType: FilterEntityType;
  scope: 'PERSONAL' | 'INSTITUTION_SHARED' | 'ROLE_DEFAULT';
  ownerUserId: string;
  targetRole: CanonicalRoleKey | null;
  query: FilterQueryDefinition;
  isTemplatePreset: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type PolicyScopeLevel =
  | 'PLATFORM'
  | 'INSTITUTION'
  | 'CAMPUS'
  | 'ORG_UNIT'
  | 'BUILDING'
  | 'FLOOR'
  | 'ROOM';

export interface PolicyDefinitionNode {
  id: string;
  tenantId: string;
  scopeLevel: PolicyScopeLevel;
  targetId: string;
  policyKey: string;
  value: string | number | boolean;
  inheritable: boolean;
  overridable: boolean;
  immutableSecurityInvariant: boolean;
  allowedOverrideRoles: CanonicalRoleKey[];
  requiresApproval: boolean;
  approvedByUserId: string | null;
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'SUPERSEDED';
  conflictResolution:
    | 'CHILD_WINS_IF_AUTHORIZED'
    | 'MOST_RESTRICTIVE_WINS'
    | 'PLATFORM_INVARIANT_ALWAYS_WINS';
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export interface OnboardingTemplate {
  id: string;
  name: string;
  description: string;
  templateVersion: number;
  isActive: boolean;
  hierarchyTemplate: string[];
  roleLabels: Partial<Record<CanonicalRoleKey, string>> & {
    CHIEF_WARDEN: string;
    WARDEN: string;
    DEPUTY_WARDEN: string;
    HOSTEL_OFFICE: string;
    STUDENT: string;
    DEVELOPER_OBSERVER: string;
    CUSTOM_ROLE: string;
  };
  workflowStages: string[];
  resourceCategories: string[];
  defaultFilterPresets: Array<{
    name: string;
    description: string;
    entityType: FilterEntityType;
    query: FilterQueryDefinition;
  }>;
  dashboardLayout: string[];
  notificationPreferences: {
    operationalDigestEnabled: boolean;
    escalationHours: number;
  };
  brandingDefaults: {
    primaryColorHex: string;
    accentColorHex: string;
    terminology: TerminologyDictionary;
  };
  enabledModules: TenantBrandingConfig['enabledModules'];
  createdByDeveloperId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TemporaryDelegationRecord {
  id: string;
  tenantId: string;
  delegatorUserId: string;
  delegatorName: string;
  delegatorRole: CanonicalRoleKey;
  delegateUserId: string;
  delegateName: string;
  delegateRole: CanonicalRoleKey;
  grantedPermissions: PermissionKey[];
  scopeType: 'INSTITUTION' | 'CAMPUS' | 'ORG_UNIT' | 'BUILDING' | 'FLOOR';
  scopeTargetId: string | null;
  reason: string;
  effectiveStart: string;
  effectiveEnd: string;
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'REJECTED';
  requiresApproval?: boolean;
  approvedByUserId?: string | null;
  approvedAt?: string | null;
  revokedByUserId: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  createdAt: string;
}

export type InstitutionalPolicyDomain =
  | 'ALLOCATION_PRIORITY'
  | 'PENALTY_DISCIPLINARY'
  | 'CAPACITY_RESOURCE'
  | 'WORKFLOW';

export type PolicyVersionLifecycleState =
  | 'DRAFT'
  | 'VALIDATING'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'SCHEDULED'
  | 'ACTIVE'
  | 'SUPERSEDED'
  | 'RETIRED'
  | 'REJECTED';

export type PrioritizationStrategy =
  | 'EXPLICIT_PRIORITY_NUMBER'
  | 'ORDERED_CATEGORIES'
  | 'ACADEMIC_YEAR_PRIORITY'
  | 'RULE_BASED'
  | 'CATEGORY_BASED'
  | 'WEIGHTED_SCORING'
  | 'LEXICOGRAPHIC'
  | 'CUSTOM_RULE_COMBINATION'
  | 'HYBRID';

export type TieBreakRule =
  | 'EXPLICIT_PRIORITY_NUMBER'
  | 'EARLIEST_SUBMISSION'
  | 'HIGHER_MERIT_SCORE'
  | 'HIGHER_ACADEMIC_YEAR'
  | 'FURTHER_DISTANCE'
  | 'IDENTIFIER_ASCENDING'
  | 'IDENTIFIER_DESCENDING'
  | 'DETERMINISTIC_ID';

export type IdentifierComparisonMode =
  | 'LEXICOGRAPHIC_ASCII'
  | 'CASE_INSENSITIVE_ASCII'
  | 'PREFIX_AND_PADDED_SEQUENCE';

export interface PriorityCategoryConfig {
  code: string;
  label: string;
  rankOrder: number;
  weightBonus: number;
  quotaSeats: number;
}

export interface HostelEligibilityRuleConfig {
  hostelBuildingId: string;
  hostelName?: string;
  eligibleAcademicYearCodes: string[];
  eligibleAcademicYears: number[];
  eligibleGenders?: ('MALE' | 'FEMALE' | 'OTHER')[];
  eligibleCategories?: string[];
  excludedCategories?: string[];
  maxTotalCapacity?: number;
  reservedCategorySeats?: Record<string, number>;
  yearWiseCapacityCaps?: Record<string, number>;
  allowApprovedExceptionCrossAssignment: boolean;
  allowOverflowFromOtherYearsIfVacant?: boolean;
}

export interface CustomAllocationDimensionRule {
  fieldKey: string;
  operator: 'eq' | 'in' | 'gte' | 'lte';
  targetValue: unknown;
  scoreBonus: number;
  preferHostelBuildingId?: string;
  description: string;
}

export interface AllocationPolicyConfig {
  strategy: PrioritizationStrategy;
  evaluatedFields?: string[];
  eligibility: {
    minAcademicYear: number;
    maxAcademicYear: number;
    allowedAcademicYearCodes?: string[];
    allowedDepartments?: string[];
    allowedProgrammes?: string[];
    requireVerifiedDocuments: boolean;
    requireFeeClearance: boolean;
    maxActiveBlockingPenalties: number;
    allowedGenders?: ('MALE' | 'FEMALE' | 'OTHER')[];
  };
  priorityCategories: PriorityCategoryConfig[];
  academicYearPriorityOrder?: number[];
  scoringWeights: {
    academicYearWeight: number;
    distanceKmWeight: number;
    meritScoreWeight: number;
    priorityCategoryWeight: number;
    seniorYearPreferenceBonus: number;
    explicitPriorityNumberWeight?: number;
  };
  lexicographicOrder: Array<
    | 'APPROVED_EXCEPTION'
    | 'ACADEMIC_YEAR'
    | 'EXPLICIT_PRIORITY_NUMBER'
    | 'PRIORITY_CATEGORY'
    | 'MERIT_SCORE'
    | 'DISTANCE_KM'
    | 'SUBMISSION_TIME'
    | 'STUDENT_IDENTIFIER'
  >;
  hostelRules?: HostelEligibilityRuleConfig[];
  customDimensionRules?: CustomAllocationDimensionRule[];
  identifierComparison?: {
    fieldKey: string;
    mode: IdentifierComparisonMode;
    preserveLeadingZeros: true;
  };
  capacitySplit: {
    maxCycleAdmissions: number;
    reservedCapacityPercent: number;
    generalCapacityPercent: number;
    waitingRoomBatchSize: number;
    allowAuthorizedExceptions: boolean;
  };
  tieBreakChain: TieBreakRule[];
  windows: {
    applicationWindowLabel: string;
    allocationRound: number;
    priorityWindowHours: number;
  };
}

export interface PenaltyRuleConfig {
  violationCode: string;
  label: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  monetaryFineAmount: number;
  nonMonetaryConsequence: string;
  evidenceRequired: boolean;
  minimumEvidenceCount: number;
  repeatOffenceThreshold: number;
  repeatEscalatedConsequence: string;
  requiresApprovalRole: 'WARDEN' | 'CHIEF_WARDEN';
  autoApplyProhibited: boolean;
  impactsAllocationEligibility: boolean;
  allocationScorePenalty: number;
  appealWindowDays: number;
  defaultExpiryDays: number;
}

export interface PenaltyPolicyConfig {
  rules: PenaltyRuleConfig[];
}

export interface CapacityResourcePolicyConfig {
  reservedCapacityPercent: number;
  categoryReservations: Array<{ categoryCode: string; minReservedSeats: number }>;
  accessibilityGroundFloorReservedRooms: number;
  buildingRestrictions: Array<{
    buildingId?: string;
    allowedAcademicYears: number[];
    genderPolicy: 'MALE' | 'FEMALE' | 'COED';
  }>;
  maintenanceBufferPercent: number;
  temporaryCapacityDelta: number;
  allowSharedRooms: boolean;
  exclusiveResourceCategories: string[];
}

export interface WorkflowPolicyConfig {
  applicationStages: string[];
  requiredDocuments: string[];
  verificationProcedure: string;
  approvalChain: CanonicalRoleKey[];
  complaintEscalationSlaHours: number;
  clearancePrerequisites: string[];
  keyDispatchRequiresFeeClearance: boolean;
  deadlineReminderHoursBefore: number;
}

export type InstitutionalPolicyConfigPayload =
  | AllocationPolicyConfig
  | PenaltyPolicyConfig
  | CapacityResourcePolicyConfig
  | WorkflowPolicyConfig;

export interface PolicyConflict {
  code: string;
  severity: 'BLOCKING' | 'WARNING';
  message: string;
  conflictingPolicyId?: string;
}

export interface PolicyVersionRecord {
  id: string;
  tenantId: string;
  policyFamilyKey: string;
  domain: InstitutionalPolicyDomain;
  version: number;
  title: string;
  description: string;
  lifecycleState: PolicyVersionLifecycleState;
  effectiveFrom: string;
  effectiveUntil: string | null;
  previousVersionId: string | null;
  config: InstitutionalPolicyConfigPayload;
  validationPassed: boolean;
  conflicts: PolicyConflict[];
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  submittedByUserId: string | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  retiredAt: string | null;
  revisionNotes: string;
}

export interface AllocationApplicantProfile {
  studentId: string;
  studentName: string;
  studentIdentifier?: string;
  department?: string;
  programme?: string;
  academicYear: number;
  academicYearCode?: string;
  gender: 'MALE' | 'FEMALE' | 'OTHER';
  documentsVerified: boolean;
  feeCleared: boolean;
  meritScore: number;
  distanceKm: number;
  explicitPriorityRank?: number | null;
  priorityCategoryCodes: string[];
  preferredHostelIds?: string[];
  alternativeHostelIds?: string[];
  accessibilityRequired?: boolean;
  approvedExceptionId?: string | null;
  customFields?: Record<string, unknown>;
  submittedAt: string;
  alreadyAllocatedSeatId: string | null;
}

export interface AllocationDecisionRecord {
  id: string;
  tenantId: string;
  runId: string;
  policyId: string;
  policyVersion: number;
  strategy: PrioritizationStrategy;
  studentId: string;
  studentName: string;
  studentIdentifier?: string;
  academicYear?: number;
  academicYearCode?: string;
  eligible: boolean;
  ineligibilityReasons: string[];
  rank: number | null;
  score: number;
  scoreBreakdown: Record<string, number>;
  assignedBucket: string | null;
  preferredHostelId?: string | null;
  assignedHostelId?: string | null;
  assignedHostelName?: string | null;
  assignedRoomId?: string | null;
  assignedSeatId?: string | null;
  appliedExceptionId?: string | null;
  priorityCategoryMatched: string | null;
  tieBreakUsed: TieBreakRule | null;
  explanationReasons: string[];
  outcome: 'ADMITTED_RESERVED' | 'ADMITTED_GENERAL' | 'WAITLISTED' | 'INELIGIBLE' | 'ALREADY_ALLOCATED';
  decidedAt: string;
}

export interface PolicySimulationReport {
  policyId: string;
  policyVersion: number;
  policyTitle: string;
  domain: InstitutionalPolicyDomain;
  strategy?: PrioritizationStrategy;
  simulatedAt: string;
  productionMutated: false;
  summary: {
    totalApplicants: number;
    eligibleCount: number;
    ineligibleCount: number;
    admittedReservedCount: number;
    admittedGeneralCount: number;
    waitlistedCount: number;
    alreadyAllocatedCount: number;
    capacityLimit: number;
    hostelBreakdown?: Record<string, { hostelName: string; assignedCount: number; capacityLimit: number }>;
  };
  decisions: AllocationDecisionRecord[];
  comparisonToActive: {
    activePolicyId: string | null;
    activePolicyVersion: number | null;
    newlyAdmittedStudentIds: string[];
    newlyWaitlistedStudentIds: string[];
    rankShiftCount: number;
  };
  warnings: string[];
}

export interface PenaltyCaseRecord {
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  policyId: string;
  policyVersion: number;
  violationCode: string;
  violationLabel: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  monetaryFineAmount: number;
  nonMonetaryConsequence: string;
  repeatOffenceCount: number;
  evidenceRefs: string[];
  status:
    | 'PROPOSED'
    | 'PENDING_APPROVAL'
    | 'ACTIVE'
    | 'REJECTED'
    | 'APPEALED'
    | 'REVIEWED_UPHELD'
    | 'REVIEWED_OVERTURNED'
    | 'EXPIRED';
  impactsAllocationEligibility: boolean;
  allocationScorePenalty: number;
  requiresApprovalRole: 'WARDEN' | 'CHIEF_WARDEN';
  proposedByUserId: string;
  approvedByUserId: string | null;
  decisionNotes: string | null;
  appealReason: string | null;
  appealFiledAt: string | null;
  appealDecidedByUserId: string | null;
  appealDecisionNotes: string | null;
  effectiveFrom: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// CONFIGURABLE METADATA-DRIVEN FIELDS, IDENTIFIER PROFILES, ACADEMIC STRUCTURES,
// HOSTEL PROFILES, EXCEPTIONS, ALLOCATION ROUNDS & SAFE SEEDING MANIFESTS
// ============================================================================

export type CustomFieldEntityType =
  | 'STUDENTS'
  | 'STAFF'
  | 'HOSTELS'
  | 'BUILDINGS'
  | 'ROOMS'
  | 'SEATS'
  | 'APPLICATIONS'
  | 'ALLOCATIONS';

export type FieldDataType =
  | 'TEXT'
  | 'LONG_TEXT'
  | 'INTEGER'
  | 'DECIMAL'
  | 'BOOLEAN'
  | 'DATE'
  | 'DATETIME'
  | 'SINGLE_SELECT'
  | 'MULTI_SELECT'
  | 'REFERENCE'
  | 'STRUCTURED_OBJECT';

export interface ControlledObjectPropertySchema {
  key: string;
  label: string;
  type: 'TEXT' | 'INTEGER' | 'DECIMAL' | 'BOOLEAN' | 'DATE';
  required: boolean;
}

export interface FieldValidationRuleSpec {
  minLength?: number;
  maxLength?: number;
  minValue?: number;
  maxValue?: number;
  safeRegexPattern?: string;
  allowedOptions?: string[];
  referenceEntityType?: CustomFieldEntityType;
  controlledObjectSchema?: ControlledObjectPropertySchema[];
}

export interface FieldDefinitionRecord {
  id: string;
  tenantId: string;
  entityType: CustomFieldEntityType;
  fieldKey: string;
  displayLabel: string;
  description: string;
  dataType: FieldDataType;
  required: boolean;
  defaultValue?: unknown;
  validationRules: FieldValidationRuleSpec;
  searchable: boolean;
  filterable: boolean;
  sortable: boolean;
  groupable: boolean;
  exportable: boolean;
  visibleToRoles: CanonicalRoleKey[];
  editableByRoles: CanonicalRoleKey[];
  editableByPermissions: PermissionKey[];
  sensitiveClassification: FieldSensitiveClassification;
  uniquenessScope: 'NONE' | 'TENANT' | 'TENANT_AND_SESSION';
  indexPreference: 'NONE' | 'STANDARD_INDEX' | 'SPARSE_UNIQUE';
  active: boolean;
  displayOrder: number;
  isSystemCore: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface IdentifierValidationProfileRecord {
  id: string;
  tenantId: string;
  targetEntityType: 'STUDENT' | 'STAFF';
  profileKey: string;
  label: string; // e.g., "USN (Synthetic Demo Example)", "Registration Number", "Admission Number"
  description: string;
  isExampleOrSyntheticPattern: boolean;
  prefixPattern: string;
  minLength: number;
  maxLength: number;
  caseSensitivity: 'UPPERCASE' | 'LOWERCASE' | 'CASE_INSENSITIVE' | 'CASE_SENSITIVE';
  allowedCharactersClass: 'ALPHANUMERIC' | 'ALPHANUMERIC_HYPHEN' | 'DIGITS_ONLY' | 'CUSTOM_SAFE_REGEX';
  regexPattern: string;
  comparisonMode: IdentifierComparisonMode;
  preserveLeadingZeros: true;
  uniquenessScope: 'TENANT' | 'TENANT_AND_SESSION';
  mandatory: boolean;
  allowMultipleIdentifiers: boolean;
  secondaryIdentifierLabels?: string[];
  active: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface AcademicSessionRecord {
  id: string;
  tenantId: string;
  sessionCode: string; // e.g., "2026-2027"
  displayName: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  status: 'UPCOMING' | 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicYearDefinitionRecord {
  id: string;
  tenantId: string;
  code: string; // e.g., "YEAR_1", "YEAR_2", "YEAR_3", "YEAR_4"
  label: string; // e.g., "First Year", "Second Year", "Third Year", "Fourth Year"
  numericOrder: number; // 1, 2, 3, 4
  programmeLevel: string; // e.g., "UNDERGRADUATE", "POSTGRADUATE"
  defaultEligibleHostelCodes?: string[];
  active: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicDepartmentRecord {
  id: string;
  tenantId: string;
  code: string; // e.g., "CSE", "ECE", "MECH", "ISE", "CIVIL"
  name: string;
  programme: string; // e.g., "B.E.", "M.Tech"
  active: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudentCategoryRecord {
  id: string;
  tenantId: string;
  code: string;
  label: string;
  description: string;
  defaultPriorityOrder: number;
  reservedQuotaEligible: boolean;
  active: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface HostelProfileRecord {
  id: string;
  tenantId: string;
  buildingId: string;
  code: string; // e.g., "LBS", "BVB", "ALP"
  name: string; // e.g., "LBS Hostel", "BVB Hostel", "ALP Hostel"
  description: string;
  eligibleAcademicYearCodes: string[];
  eligibleGenders: ('MALE' | 'FEMALE' | 'COED')[];
  eligibleCategoryCodes: string[];
  excludedCategoryCodes: string[];
  totalCapacity: number;
  reservedCapacity: number;
  yearWiseCapacityCaps: Record<string, number>;
  categoryCapacityCaps: Record<string, number>;
  temporaryCapacityAdjustment: number;
  supportedRoomTypes: string[];
  allowCrossYearByPolicyOrException: boolean;
  customFields?: Record<string, unknown>;
  active: boolean;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AllocationExceptionRecord {
  id: string;
  tenantId: string;
  studentId: string;
  studentName: string;
  studentIdentifier: string;
  academicYearCode: string;
  preferredOrDefaultHostelId: string | null;
  targetHostelBuildingId: string;
  targetHostelName: string;
  exceptionType:
    | 'MEDICAL_ACCESSIBILITY'
    | 'CROSS_YEAR_ACCOMMODATION'
    | 'SIBLING_OR_GUARDIAN_PROXIMITY'
    | 'ACADEMIC_PROJECT_SCHOLAR'
    | 'CAPACITY_OVERFLOW_RELIEF'
    | 'ADMINISTRATIVE_OVERRIDE';
  reason: string;
  supportingEvidenceRefs: string[];
  requestingStaffUserId: string;
  requestingStaffName: string;
  approvingAuthorityUserId: string | null;
  approvingAuthorityName: string | null;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'REVOKED';
  effectiveFrom: string;
  effectiveUntil: string | null;
  auditReferenceId: string;
  policyVersionId: string;
  policyVersionNumber: number;
  resultingAllocationImpact: string;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AllocationRoundRecord {
  id: string;
  tenantId: string;
  academicSessionCode: string;
  roundNumber: number;
  name: string;
  policyId: string;
  policyVersion: number;
  status:
    | 'DRAFT'
    | 'SIMULATED'
    | 'APPROVED'
    | 'EXECUTING'
    | 'EXECUTED'
    | 'RECONCILED'
    | 'ROLLED_BACK_BY_CORRECTION';
  summary: {
    totalApplicants: number;
    eligibleCount: number;
    allocatedCount: number;
    waitlistedCount: number;
    ineligibleCount: number;
    exceptionsAppliedCount: number;
  };
  decisionIds: string[];
  simulatedByUserId: string | null;
  simulatedAt: string | null;
  executedByUserId: string | null;
  executedAt: string | null;
  rollbackOfRoundId?: string | null;
  notes: string;
  isSyntheticDemo?: boolean;
  seedRunId?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface SeedManifestRecord {
  id: string;
  seedRunId: string;
  seedMode: 'SYNTHETIC_DEMO';
  tenantId: string;
  institutionSlug: string;
  institutionName: string;
  syntheticDisclaimer: string;
  createdAt: string;
  updatedAt: string;
  recordCounts: Record<string, number>;
  seededEntityIdsByCollection: Record<string, string[]>;
  validationReport: {
    valid: boolean;
    checksPassed: string[];
    warnings: string[];
  };
}

export interface DatabaseSnapshotRecord {
  id: string;
  label: string;
  scopeType: 'FULL_PLATFORM' | 'TENANT_SCOPED' | 'COLLECTIONS_SELECTED' | 'PRE_RESTORE_SAFEGUARD';
  targetTenantId?: string | null;
  includedCollections: string[];
  documentCountsByCollection: Record<string, number>;
  totalDocuments: number;
  checksumSha256: string;
  createdByUserId: string;
  createdByName: string;
  reason: string;
  status: 'VERIFIED' | 'RESTORED_FROM' | 'ARCHIVED';
  snapshotPayloadJson: string;
  createdAt: string;
  lastRestoredAt?: string | null;
  lastRestoredByUserId?: string | null;
}

export interface PlatformStateSnapshot {
  platformIdentity: PlatformIdentityConfig;
  activeStorageProvider: StorageProviderType;
  storageCapabilities: StorageCapabilityContract[];
  tenants: TenantBrandingConfig[];
  hierarchySchemas?: HierarchySchemaConfig[];
  campuses?: CampusNode[];
  orgUnits: OrganizationalUnitNode[];
  roles: RoleDisplayDefinition[];
  users: PlatformUser[];
  buildings: HostelBuilding[];
  floors: FloorRecord[];
  rooms: RoomRecord[];
  seats: SeatRecord[];
  students: StudentRecord[];
  cycles: AllocationCycle[];
  pools: AllocationPoolConfig[];
  waitingRoom: WaitingRoomEntry[];
  complaints: HostelComplaintRequest[];
  roomChanges: RoomChangeRequest[];
  deputyActions: DeputyActionRecord[];
  /** Explicit 5-Graph Relationship Collections */
  physicalContainmentEdges?: PhysicalContainmentEdge[];
  orgMembershipEdges?: OrganizationalMembershipEdge[];
  reportingEdges?: ReportingRelationshipEdge[];
  authorityEdges?: AuthorityAssignmentEdge[];
  occupancyEdges?: ResourceOccupancyEdge[];
  /** Transactional Publishing Revisions & Presence */
  floorPlanRevisions?: FloorPlanRevision[];
  hierarchyRevisions?: HierarchyRevision[];
  activeEditors?: ActiveEditorPresence[];
  /** Governed Onboarding Requests & Institutional Developer Requests */
  institutionAccessRequests?: InstitutionAccessRequest[];
  platformRequests?: PlatformChangeRequest[];
  githubWebhookEvents?: GitHubWebhookDeliveryRecord[];
  /** Institutional Governance, Handover, Support Grants, Visibility, Filtering, Policies, Templates & Delegations */
  supportAccessGrants?: SupportAccessGrant[];
  resourceGovernance?: ResourceGovernanceRecord[];
  resourceAssignments?: ResourceAssignmentRecord[];
  resourceSharingAgreements?: ResourceSharingAgreement[];
  savedFilterViews?: SavedFilterView[];
  policyNodes?: PolicyDefinitionNode[];
  onboardingTemplates?: OnboardingTemplate[];
  temporaryDelegations?: TemporaryDelegationRecord[];
  /** Versioned Configurable Institutional Policy Engine, Allocation Explanations & Disciplinary Cases */
  policyVersions?: PolicyVersionRecord[];
  allocationDecisions?: AllocationDecisionRecord[];
  penaltyCases?: PenaltyCaseRecord[];
  /** Configurable Metadata-Driven Fields, Identifier Profiles, Academic Structures, Hostels, Exceptions, Rounds & Seed Manifests */
  fieldDefinitions?: FieldDefinitionRecord[];
  identifierValidationProfiles?: IdentifierValidationProfileRecord[];
  academicSessions?: AcademicSessionRecord[];
  academicYearDefinitions?: AcademicYearDefinitionRecord[];
  academicDepartments?: AcademicDepartmentRecord[];
  studentCategories?: StudentCategoryRecord[];
  hostelProfiles?: HostelProfileRecord[];
  allocationExceptions?: AllocationExceptionRecord[];
  allocationRounds?: AllocationRoundRecord[];
  seedManifests?: SeedManifestRecord[];
  /** Registration, Provider-Independent Payment Verification & Decisions */
  registrationPrograms?: RegistrationProgramRecord[];
  registrations?: RegistrationRecord[];
  paymentSubmissions?: PaymentSubmissionRecord[];
  paymentVerificationDecisions?: PaymentVerificationDecisionRecord[];
  /** Platform Control Plane Governance, Provisioning, Operators & Feature Rollout */
  platformApprovals?: PlatformApprovalRecord[];
  provisioningRuns?: ProvisioningRunRecord[];
  platformOperators?: PlatformOperatorRecord[];
  platformFeatureFlags?: PlatformFeatureFlagRecord[];
  /** Application-Level Database Administration Snapshots */
  dbSnapshots?: DatabaseSnapshotRecord[];
  /** Explicit provenance marker separating authoritative runtime data from isolated test fixtures */
  dataOrigin?: 'AUTHORITATIVE_RUNTIME' | 'TEST_FIXTURE';
  auditTrail: AuditEvent[];
  notifications: NotificationItem[];
  githubControlPlane: GitHubDevOperationState;
}
