/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Centrally Validated Permission Registry & Three-Tier Account Category Policy.
 *
 * Architectural Guarantees:
 * - Zero platform billing / subscription / invoice permissions (DORMEX has no billing system).
 * - Strongly typed permission keys; arbitrary/unknown strings are rejected with 400 UNSUPPORTED_PERMISSION_KEY.
 * - Strict namespace separation:
 *     1. PLATFORM_STAFF -> PLATFORM_ROLE (never assigned to institutional users or students)
 *     2. OFFICE_PERSONNEL -> INSTITUTIONAL_ROLE (never assigned to ORDINARY_USER or cross-tenant)
 *     3. ORDINARY_USER -> USER_CATEGORY (self-scoped only; grants zero administrative/staff privileges)
 */

import { DomainRuleError } from './auditChain';
import {
  AccountCategory,
  AuthorityScopeType,
  CanonicalRoleKey,
  PermissionKey,
  PlatformUser,
  RoleNamespace,
} from './types';

export interface PermissionDefinition {
  key: PermissionKey;
  namespace: AccountCategory;
  module: string;
  label: string;
  description: string;
  scopeableTypes: AuthorityScopeType[];
  sensitive: boolean;
  requiresApprovalByDefault: boolean;
  requiresReasonByDefault: boolean;
}

const ALL_TENANT_SCOPES: AuthorityScopeType[] = [
  'INSTITUTION',
  'CAMPUS',
  'ORG_UNIT',
  'HOSTEL',
  'BUILDING',
  'FLOOR',
  'ROOM',
  'RESOURCE',
  'OPERATION',
];

export const PERMISSION_REGISTRY: PermissionDefinition[] = [
  // ============================================================================
  // 1. PLATFORM STAFF PERMISSIONS (PLATFORM_ROLE namespace, __PLATFORM__ boundary)
  // ============================================================================
  {
    key: 'developer:observe_control_plane',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Core',
    label: 'Access Developer Control Plane',
    description: 'Access platform-level operational overview and diagnostic endpoints.',
    scopeableTypes: ['PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform:configure_identity',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Core',
    label: 'Configure Platform Identity',
    description: 'Modify global product display identity and system-wide studio metadata.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:manage_institutions',
    namespace: 'PLATFORM_STAFF',
    module: 'Institution Lifecycle',
    label: 'Manage Institutions Lifecycle',
    description: 'Create institution drafts, update profiles, and manage institution lifecycle states.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:approve_requests',
    namespace: 'PLATFORM_STAFF',
    module: 'Approval Center',
    label: 'Review & Decide Platform Approvals',
    description: 'Approve, reject, request changes, or escalate platform governance requests.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:run_provisioning',
    namespace: 'PLATFORM_STAFF',
    module: 'Institution Lifecycle',
    label: 'Run 10-Step Provisioning',
    description: 'Execute or resume idempotent institution provisioning runs.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:configure_studio',
    namespace: 'PLATFORM_STAFF',
    module: 'Configuration Studio',
    label: 'Configure Platform Studio',
    description: 'Manage onboarding templates, feature flags, academic catalogs, and custom fields.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform:manage_hierarchy',
    namespace: 'PLATFORM_STAFF',
    module: 'Organization & Hierarchy',
    label: 'Manage Institution Hierarchies',
    description: 'Build campuses, organizational units, reporting lines, and physical inventory pre-handover.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform:manage_operators',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Staff Governance',
    label: 'Manage Platform Staff',
    description: 'Invite, activate, suspend, delegate, or revoke platform staff accounts.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: true,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.staff.manage',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Staff Governance',
    label: 'Manage Three-Tier Platform Staff Directory',
    description: 'Manage platform staff roles, invitations, sessions, and recovery workflows.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.roles.manage',
    namespace: 'PLATFORM_STAFF',
    module: 'Role & Permission Authority',
    label: 'Manage 3-Namespace Role Studio',
    description: 'Create, edit, duplicate, archive, and set policies on platform, institutional, and user category roles.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:manage_support_access',
    namespace: 'PLATFORM_STAFF',
    module: 'Support Governance',
    label: 'Manage Support Access Grants',
    description: 'Request, inspect under approved time-limited support grants, and revoke support grants.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:read_operations',
    namespace: 'PLATFORM_STAFF',
    module: 'Operations Center',
    label: 'Read Platform Operations & Telemetry',
    description: 'View platform health, migrations, background job queues, and readiness checks.',
    scopeableTypes: ['PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform:retry_jobs',
    namespace: 'PLATFORM_STAFF',
    module: 'Operations Center',
    label: 'Retry Failed Background Jobs',
    description: 'Safely re-enqueue failed background worker jobs.',
    scopeableTypes: ['PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform:read_audit',
    namespace: 'PLATFORM_STAFF',
    module: 'Audit & Security',
    label: 'Read & Verify Audit Ledger',
    description: 'Inspect security events and verify SHA-256 hash-chain integrity.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform:transfer_ownership',
    namespace: 'PLATFORM_STAFF',
    module: 'Platform Staff Governance',
    label: 'Transfer Platform Ownership',
    description: 'Execute audited platform ownership handover to another active platform operator.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: true,
    requiresReasonByDefault: true,
  },
  // Database Administration Center Granular Permissions
  {
    key: 'platform.database.overview.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'View Database Overview & Metrics',
    description: 'Inspect Firebase Firestore diagnostics, collection stats, schema migrations, and evidence store summary.',
    scopeableTypes: ['PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.collections.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Browse Collections & Schemas',
    description: 'Inspect normalized Firestore collection inventory, composite indexes, and blueprint schemas.',
    scopeableTypes: ['PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.documents.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Inspect Database Documents',
    description: 'Browse paginated records and redacted single-document details.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.documents.create',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Create Schema-Validated Documents',
    description: 'Insert new documents into mutable non-protected collections with domain validation.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.documents.update',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Update Mutable Documents',
    description: 'Perform invariant-checked, audited edits on mutable non-protected collections.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.documents.delete',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Delete Mutable Documents',
    description: 'Delete non-protected documents after referential integrity and safety checks.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: true,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.query.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Run Safe Restricted Queries',
    description: 'Execute allowlisted structured filter queries without unsafe JavaScript operators.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.aggregate.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Run Read-Only Aggregations',
    description: 'Execute bounded read-only aggregation pipelines ($match/$group/$sort/$limit).',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.indexes.manage',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Verify & Create Collection Indexes',
    description: 'Audit and create safe non-destructive indexes on mutable collections.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.integrity.read',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Run Data Integrity & Orphan Scans',
    description: 'Detect dangling foreign keys, broken parent org links, and duplicate identifiers.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'platform.database.export.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Export Redacted Database Slices',
    description: 'Export collection or tenant-scoped records as redacted JSON or CSV.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.import.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Import Validated Data Packages',
    description: 'Preview and execute validated CSV/JSON imports with duplicate detection and audit trails.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.backup.create',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Create Application Snapshots',
    description: 'Create SHA-256 verified application state snapshots for recovery.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.restore.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Execute Snapshot Restore',
    description: 'Preview and restore verified snapshots with pre-restore safeguard snapshot and confirmation.',
    scopeableTypes: ['PLATFORM', 'INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: true,
    requiresReasonByDefault: true,
  },
  {
    key: 'platform.database.maintenance.execute',
    namespace: 'PLATFORM_STAFF',
    module: 'Database Administration',
    label: 'Run Controlled DB Maintenance',
    description: 'Execute schema validation verification, stale lock cleanup, and repair workflows.',
    scopeableTypes: ['PLATFORM'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },

  // ============================================================================
  // 2. INSTITUTIONAL OFFICE PERSONNEL PERMISSIONS (INSTITUTIONAL_ROLE namespace)
  // ============================================================================
  {
    key: 'tenant:configure_branding',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Configuration',
    label: 'Configure Branding & Portal Copy',
    description: 'Customize institution display name, accent colors, terminology, and role labels.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'tenant:configure_hierarchy',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Configuration',
    label: 'Propose Organization Hierarchy Changes',
    description: 'Draft organizational hierarchy structures and node updates.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'ORG_UNIT'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'tenant:approve_hierarchy',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Governance',
    label: 'Approve Organization Hierarchy',
    description: 'Approve and publish organizational hierarchy revisions.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'tenant:manage_roles',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Roles & Authority',
    label: 'Manage Institutional Roles & Scopes',
    description: 'Define custom institutional roles, assign multi-role authority scopes, and manage delegations.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'tenant:manage_office_personnel',
    namespace: 'OFFICE_PERSONNEL',
    module: 'People & Identity',
    label: 'Manage Institutional Office Personnel',
    description: 'Create, assign scopes to, suspend, and recover institutional staff accounts.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'ORG_UNIT', 'HOSTEL', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'tenant:import_users',
    namespace: 'OFFICE_PERSONNEL',
    module: 'People & Identity',
    label: 'Bulk Import Ordinary Users',
    description: 'Upload and validate CSV/JSON student & ordinary user batches with duplicate checks.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'ORG_UNIT'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'tenant:manage_user_lifecycle',
    namespace: 'OFFICE_PERSONNEL',
    module: 'People & Identity',
    label: 'Manage Ordinary User Lifecycle',
    description: 'Create individual ordinary users, activate pre-registered accounts, suspend, or restore users.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'ORG_UNIT'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'tenant:manage_user_categories',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Roles & Authority',
    label: 'Manage Ordinary User Categories',
    description: 'Configure self-scoped user category classifications (always zero administrative permissions).',
    scopeableTypes: ['INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'tenant:configure_fields',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Configuration',
    label: 'Configure Custom Fields',
    description: 'Manage tenant custom field schemas for students, staff, rooms, and applications.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'tenant:configure_identifiers',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Configuration',
    label: 'Configure Identifier Rules',
    description: 'Manage registration number regexes and identifier uniqueness policies.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'tenant:configure_academic_structure',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Institution Configuration',
    label: 'Configure Academic Structure',
    description: 'Manage academic sessions, year definitions, departments, and student categories.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'building:propose',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Inventory',
    label: 'Propose Buildings',
    description: 'Submit new hostel buildings for governance approval.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'building:approve',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Inventory',
    label: 'Approve Buildings',
    description: 'Approve proposed hostel buildings prior to activation.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'building:activate',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Inventory',
    label: 'Activate & Retire Buildings',
    description: 'Activate approved buildings or manage lifecycle transitions.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'building:manage_inventory',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Inventory',
    label: 'Manage Rooms & Beds',
    description: 'Maintain building room types, bed inventory, and operational statuses.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'floorplan:edit_draft',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Floor Plans',
    label: 'Edit Floor Plan Drafts',
    description: 'Draft room layout and bed count changes without impacting live occupancy.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'floorplan:submit_proposal',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Floor Plans',
    label: 'Submit Floor Plan Revisions',
    description: 'Submit validated floor plan drafts for executive review.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'floorplan:approve_publish',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Floor Plans',
    label: 'Approve & Publish Floor Plans',
    description: 'Atomically publish validated floor plan revisions with active-occupant protection.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'warden:appoint',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Staff Governance',
    label: 'Appoint Wardens',
    description: 'Appoint building wardens and update operational reporting lines.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'HOSTEL', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'warden:revoke',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Staff Governance',
    label: 'Revoke Wardens',
    description: 'Revoke building warden authority with cascading deputy revocation.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS', 'HOSTEL', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'deputy:appoint',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Staff Governance',
    label: 'Appoint Deputy Wardens',
    description: 'Appoint supervised deputy wardens scoped to a building.',
    scopeableTypes: ['INSTITUTION', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'deputy:revoke',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Staff Governance',
    label: 'Revoke Deputy Wardens',
    description: 'Revoke supervised deputy warden authority.',
    scopeableTypes: ['INSTITUTION', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'deputy:act',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Operations',
    label: 'Execute Deputy Warden Actions',
    description: 'Perform building-level inspections and supervised operational logging.',
    scopeableTypes: ['BUILDING', 'FLOOR', 'ROOM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'deputy:override',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Operations',
    label: 'Override Deputy Actions',
    description: 'Review and override deputy warden operational actions.',
    scopeableTypes: ['INSTITUTION', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'allocation:configure_cycle',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocations',
    label: 'Configure Allocation Cycles',
    description: 'Configure admission cycles, capacity caps, and 75%/25% priority windows.',
    scopeableTypes: ['INSTITUTION'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'allocation:manage_pools',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocations',
    label: 'Manage Allocation Pools',
    description: 'Configure priority/standard seat pools and waitlist rules.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'allocation:run_simulation',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocations',
    label: 'Run Allocation Simulations',
    description: 'Execute strictly read-only policy and allocation dry-runs.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'allocation:execute_round',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocations',
    label: 'Execute Allocation Rounds',
    description: 'Commit allocation round assignments across eligible students and vacant beds.',
    scopeableTypes: ['INSTITUTION', 'HOSTEL', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'allocation:approve_exception',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Allocations',
    label: 'Approve Allocation Exceptions',
    description: 'Approve audited medical or cross-year accommodation exceptions.',
    scopeableTypes: ['INSTITUTION', 'HOSTEL', 'BUILDING'],
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'application:verify_documents',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Admissions & Verification',
    label: 'Verify Applicant Documents',
    description: 'Review uploaded verification documents and record verification findings.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'application:decide_eligibility',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Admissions & Verification',
    label: 'Decide Applicant Eligibility',
    description: 'Approve or reject resident eligibility status for accommodation cycles.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'student:read_directory',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Resident Directory',
    label: 'Read Resident Directory',
    description: 'View non-sensitive resident directory records within authorized scope.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'student:manage_records',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Resident Directory',
    label: 'Manage Resident Records',
    description: 'Update resident enrollment metadata and accommodation assignments.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'student:export_records',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Resident Directory',
    label: 'Export Resident Records',
    description: 'Export resident lists within authorized tenant scope.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'student:view_sensitive_fields',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Resident Directory',
    label: 'View Sensitive Resident PII/Medical Fields',
    description: 'View restricted PII or welfare/medical accessibility attributes.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'records:export',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Resident Directory',
    label: 'Export Operational Reports',
    description: 'Export operational reports and compliance rosters.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'fee:grant_clearance',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Clearances',
    label: 'Grant Institutional Fee Clearance',
    description: 'Record institutional hostel fee verification status for room readiness.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'registration:manage_programs',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Registration & Verification',
    label: 'Manage Registration Programs',
    description: 'Configure hostel registration windows, fees/waivers metadata, and verification programs.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'registration:review',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Registration & Verification',
    label: 'Review Hostel Registrations',
    description: 'Review submitted resident registrations and record official outcomes.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'payment:verify',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Registration & Verification',
    label: 'Verify Payment Receipts',
    description: 'Verify submitted institutional payment references and uploaded receipt proofs.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'payment:assign_reviewer',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Registration & Verification',
    label: 'Assign Payment Verification Reviewers',
    description: 'Delegate or assign institutional payment receipt reviews.',
    scopeableTypes: ['INSTITUTION', 'CAMPUS'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'key:dispatch',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Clearances',
    label: 'Dispatch Room Keys',
    description: 'Issue physical hostel room keys upon verified allotment and clearance.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'clearance:issue_certificate',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Clearances',
    label: 'Issue No-Dues Clearance Certificates',
    description: 'Issue official exit/clearance certificates for vacating residents.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'complaint:manage',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Operations',
    label: 'Manage Maintenance Complaints',
    description: 'Triage, assign, and resolve resident maintenance tickets.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'room_change:approve',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Hostel Operations',
    label: 'Approve Room Change Transfers',
    description: 'Approve or decline resident room transfer requests.',
    scopeableTypes: ALL_TENANT_SCOPES,
    sensitive: true,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: true,
  },
  {
    key: 'audit:read_institutional',
    namespace: 'OFFICE_PERSONNEL',
    module: 'Audit & Compliance',
    label: 'Read Institutional Audit Trail',
    description: 'Inspect institutional audit events within tenant boundaries.',
    scopeableTypes: ['INSTITUTION', 'PLATFORM'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },

  // ============================================================================
  // 3. ORDINARY USER SELF-SCOPED PERMISSIONS (USER_CATEGORY namespace)
  // Zero administrative/staff/control-plane privileges ever permitted here.
  // ============================================================================
  {
    key: 'application:submit',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Submit Accommodation Application',
    description: 'Submit and manage own accommodation application.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'registration:submit',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Submit Hostel Registration',
    description: 'Submit personal registration into active institutional programs.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'payment:submit_evidence',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Upload Fee Receipt Evidence',
    description: 'Upload personal fee receipt metadata and proof files for institutional review.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'allocation:join_queue',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Join Waiting Room Queue',
    description: 'Enter active self-service allocation waiting room when eligible.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'allocation:confirm_seat',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Confirm Bed Allotment',
    description: 'Confirm own allotted bed within waiting-room turn window.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'fee:record_payment',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Submit Own Fee Proof',
    description: 'Record own institutional fee reference for office verification.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'complaint:submit',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Submit Maintenance Request',
    description: 'Create maintenance or facility complaint tickets for own room.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
  {
    key: 'room_change:request',
    namespace: 'ORDINARY_USER',
    module: 'Resident Portal',
    label: 'Request Room Change',
    description: 'Submit room transfer request for own occupied seat.',
    scopeableTypes: ['SELF'],
    sensitive: false,
    requiresApprovalByDefault: false,
    requiresReasonByDefault: false,
  },
];

const REGISTRY_BY_KEY = new Map<string, PermissionDefinition>(
  PERMISSION_REGISTRY.map((p) => [p.key, p])
);

export function getPermissionRegistry(): PermissionDefinition[] {
  return [...PERMISSION_REGISTRY];
}

export function getPermissionDefinition(key: string): PermissionDefinition | null {
  return REGISTRY_BY_KEY.get(key) || null;
}

export function isValidRegistryPermission(key: string): key is PermissionKey {
  return REGISTRY_BY_KEY.has(key);
}

export function inferAccountCategoryForRole(
  canonicalRole: CanonicalRoleKey,
  explicitCategory?: AccountCategory | null
): AccountCategory {
  if (explicitCategory === 'PLATFORM_STAFF' || explicitCategory === 'OFFICE_PERSONNEL' || explicitCategory === 'ORDINARY_USER') {
    return explicitCategory;
  }
  if (canonicalRole === 'DEVELOPER_OBSERVER') return 'PLATFORM_STAFF';
  if (canonicalRole === 'STUDENT') return 'ORDINARY_USER';
  return 'OFFICE_PERSONNEL';
}

export function getEffectiveAccountCategory(user: Pick<PlatformUser, 'tenantId' | 'canonicalRole' | 'accountCategory'>): AccountCategory {
  if (user.tenantId === '__PLATFORM__') return 'PLATFORM_STAFF';
  if (user.accountCategory === 'OFFICE_PERSONNEL' || user.accountCategory === 'ORDINARY_USER') {
    return user.accountCategory;
  }
  return inferAccountCategoryForRole(user.canonicalRole);
}

/**
 * Validates that every permission string exists in the central PERMISSION_REGISTRY
 * AND is permissible for the target role namespace.
 *
 * - PLATFORM_ROLE: accepts PLATFORM_STAFF permissions (plus audit:read_institutional read-only inspection)
 * - INSTITUTIONAL_ROLE: accepts OFFICE_PERSONNEL + ORDINARY_USER permissions; STRICTLY REJECTS PLATFORM_STAFF permissions
 * - USER_CATEGORY: accepts ONLY ORDINARY_USER self-scoped permissions; STRICTLY REJECTS OFFICE_PERSONNEL & PLATFORM_STAFF
 */
export function validatePermissionsForNamespace(
  rawPermissions: string[],
  roleNamespace: RoleNamespace
): PermissionKey[] {
  if (!Array.isArray(rawPermissions) || rawPermissions.length === 0) {
    throw new DomainRuleError('VALIDATION_ERROR', 'At least one supported permission key must be selected.', 400);
  }

  const normalized = Array.from(new Set(rawPermissions.map((p) => String(p || '').trim()).filter(Boolean)));
  const unknown = normalized.filter((k) => !REGISTRY_BY_KEY.has(k));
  if (unknown.length > 0) {
    throw new DomainRuleError(
      'UNSUPPORTED_PERMISSION_KEY',
      `Unknown or unsupported permission key(s): ${unknown.join(', ')}. Every permission must belong to the central registry.`,
      400
    );
  }

  if (roleNamespace === 'USER_CATEGORY') {
    const forbidden = normalized.filter((k) => {
      const def = REGISTRY_BY_KEY.get(k)!;
      return def.namespace !== 'ORDINARY_USER';
    });
    if (forbidden.length > 0) {
      throw new DomainRuleError(
        'USER_CATEGORY_PRIVILEGE_ESCALATION_BLOCKED',
        `Ordinary User categories grant zero administrative or staff privileges and cannot contain: ${forbidden.join(', ')}.`,
        403
      );
    }
  } else if (roleNamespace === 'INSTITUTIONAL_ROLE') {
    const forbidden = normalized.filter((k) => {
      const def = REGISTRY_BY_KEY.get(k)!;
      return def.namespace === 'PLATFORM_STAFF';
    });
    if (forbidden.length > 0) {
      throw new DomainRuleError(
        'PRIVILEGE_ESCALATION_BLOCKED',
        `Institutional roles cannot hold platform-staff permissions: ${forbidden.join(', ')}.`,
        403
      );
    }
  } else if (roleNamespace === 'PLATFORM_ROLE') {
    const forbidden = normalized.filter((k) => {
      const def = REGISTRY_BY_KEY.get(k)!;
      return def.namespace !== 'PLATFORM_STAFF' && k !== 'audit:read_institutional';
    });
    if (forbidden.length > 0) {
      throw new DomainRuleError(
        'NAMESPACE_PERMISSION_MISMATCH',
        `Platform roles should only contain platform-level permissions (disallowed: ${forbidden.join(', ')}).`,
        400
      );
    }
  }

  return normalized as PermissionKey[];
}

export function getPermissionsForNamespace(roleNamespace: RoleNamespace): PermissionDefinition[] {
  if (roleNamespace === 'PLATFORM_ROLE') {
    return PERMISSION_REGISTRY.filter((p) => p.namespace === 'PLATFORM_STAFF' || p.key === 'audit:read_institutional');
  }
  if (roleNamespace === 'USER_CATEGORY') {
    return PERMISSION_REGISTRY.filter((p) => p.namespace === 'ORDINARY_USER');
  }
  return PERMISSION_REGISTRY.filter((p) => p.namespace !== 'PLATFORM_STAFF');
}
