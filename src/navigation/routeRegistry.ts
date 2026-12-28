/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Central Route & Navigation Registry for DORMEX Platform.
 *
 * Single source of truth for:
 * - All route paths, patterns, and backward-compatible aliases across all 3 experiences:
 *   1. PUBLIC (Platform & Institution public websites and sign-in portals)
 *   2. INSTITUTION_APP (Authenticated institutional workspaces under /app/* and legacy /:slug/*)
 *   3. DEVELOPER (Restricted Platform Developer Control Plane under /dev/* and /devographics)
 * - Experience boundary classification and 404 Not Found detection
 * - Multi-role & temporary delegation authorization and combined deduplicated navigation
 * - Live authority/session revocation detection
 * - Post-login intended destination resolution
 * - Breadcrumbs, top-bar links, and footer links
 */

import { CANONICAL_ROLES } from '../domain/seed';
import {
  AuthenticatedSessionInfo,
  AuthorityAssignmentEdge,
  CanonicalRoleKey,
  PermissionKey,
  PlatformStateSnapshot,
  TenantBrandingConfig,
} from '../domain/types';

export type ExperienceType = 'PUBLIC' | 'INSTITUTION_APP' | 'DEVELOPER';

export type NavIconKey =
  | 'dashboard'
  | 'building'
  | 'clipboard'
  | 'file'
  | 'lifebuoy'
  | 'users'
  | 'layers'
  | 'key'
  | 'scale'
  | 'network'
  | 'shield'
  | 'bell'
  | 'user'
  | 'settings'
  | 'sliders'
  | 'home'
  | 'activity'
  | 'inbox'
  | 'git'
  | 'server'
  | 'database'
  | 'boxes'
  | 'terminal'
  | 'lock';

export type AppWorkspaceArea =
  | 'landing'
  | 'student'
  | 'hostel-office'
  | 'deputy-warden'
  | 'warden'
  | 'chief-warden'
  | 'platform-requests'
  | 'notifications'
  | 'profile'
  | 'settings';

export type DevRouteSection =
  | 'overview'
  | 'institutions'
  | 'hierarchy'
  | 'approvals'
  | 'studio'
  | 'operators'
  | 'office-personnel'
  | 'users-directory'
  | 'database'
  | 'support'
  | 'requests'
  | 'repository'
  | 'deployments'
  | 'diagnostics'
  | 'modules'
  | 'audit'
  | 'configuration'
  | 'security';

export type InstitutionPublicSubpage = 'home' | 'about' | 'notices' | 'contact';

export type PublicRouteKey =
  | '/about'
  | '/platform'
  | '/security'
  | '/contact'
  | '/request-access'
  | '/institution-request'
  | '/request-status'
  | '/privacy'
  | '/terms'
  | '/help';

export interface RouteDefinition {
  id: string;
  canonicalPath: string;
  pattern: string;
  aliases: string[];
  experience: ExperienceType;
  label: string;
  description: string;
  iconKey?: NavIconKey;
  navGroupId?: string;
  navGroupLabel?: string;
  showInSidebar?: boolean;
  showInPublicTopBar?: boolean;
  showInPublicFooter?: boolean;
  requiresAuth: boolean;
  allowedRoles?: CanonicalRoleKey[];
  /**
   * Specific operational permissions that unlock this route & nav item
   * when granted via a TemporaryDelegationRecord or CUSTOM_ROLE AuthorityAssignmentEdge.
   */
  delegablePermissions?: PermissionKey[];
  workspaceArea?: AppWorkspaceArea;
  workspaceSubSection?: string;
  devSection?: DevRouteSection;
  keywords?: string[];
}

export type ParsedAppRoute =
  | { kind: 'HOME'; path: string; experience: 'PUBLIC'; routeId: string }
  | { kind: 'INSTITUTIONS_DIRECTORY'; path: string; experience: 'PUBLIC'; routeId: string }
  | {
      kind: 'INSTITUTION_PUBLIC';
      path: string;
      experience: 'PUBLIC';
      routeId: string;
      slug: string;
      subpage: InstitutionPublicSubpage;
    }
  | {
      kind: 'PUBLIC_PAGE';
      path: string;
      experience: 'PUBLIC';
      routeId: string;
      route: PublicRouteKey;
    }
  | { kind: 'GLOBAL_LOGIN'; path: string; experience: 'PUBLIC'; routeId: string }
  | {
      kind: 'INSTITUTION_LOGIN';
      path: string;
      experience: 'PUBLIC';
      routeId: string;
      slug: string;
    }
  | {
      kind: 'DEVELOPER';
      path: string;
      experience: 'DEVELOPER';
      routeId: string;
      section: DevRouteSection;
      requestId?: string;
    }
  | {
      kind: 'INSTITUTION_APP';
      path: string;
      experience: 'INSTITUTION_APP';
      routeId: string;
      area: AppWorkspaceArea;
      subSection?: string;
      legacySlug?: string;
    }
  | {
      kind: 'NOT_FOUND';
      path: string;
      experience: ExperienceType;
      attemptedSubpath?: string;
      slug?: string;
    };

export interface ResolvedNavItem {
  id: string;
  routeId: string;
  label: string;
  path: string;
  iconKey: NavIconKey;
  active: boolean;
  keywords?: string[];
}

export interface ResolvedNavGroup {
  id: string;
  label: string;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  items: ResolvedNavItem[];
}

export interface ActiveInstitutionalAuthority {
  authorized: boolean;
  revokedReason?: string;
  primaryRole: CanonicalRoleKey;
  activeRoles: CanonicalRoleKey[];
  effectivePermissions: PermissionKey[];
  delegatedPermissions: PermissionKey[];
}

// ============================================================================
// AUTHORITATIVE ROUTE REGISTRY TABLE
// ============================================================================

export const ROUTE_REGISTRY: readonly RouteDefinition[] = [
  // --------------------------------------------------------------------------
  // 1. PUBLIC PLATFORM & INSTITUTION WEBSITES
  // --------------------------------------------------------------------------
  {
    id: 'public.home',
    canonicalPath: '/',
    pattern: '/',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Home',
    description: 'Public platform overview and institution discovery gateway.',
    iconKey: 'home',
    requiresAuth: false,
  },
  {
    id: 'public.institutions',
    canonicalPath: '/institutions',
    pattern: '/institutions',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Institutions',
    description: 'Directory of participating universities, colleges, and residential schools.',
    showInPublicTopBar: true,
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.platform',
    canonicalPath: '/platform',
    pattern: '/platform',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Platform',
    description: 'Platform architecture, allocation engine, and spatial CAD studio overview.',
    showInPublicTopBar: true,
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.security',
    canonicalPath: '/security',
    pattern: '/security',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Security',
    description: 'Server-enforced trust boundaries, tenant isolation, and privacy safeguards.',
    showInPublicTopBar: true,
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.about',
    canonicalPath: '/about',
    pattern: '/about',
    aliases: [],
    experience: 'PUBLIC',
    label: 'About',
    description: 'About the institutional residential governance platform.',
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.request-access',
    canonicalPath: '/request-access',
    pattern: '/request-access',
    aliases: ['/institution-request'],
    experience: 'PUBLIC',
    label: 'Request Access',
    description: 'Controlled institutional onboarding application.',
    showInPublicTopBar: true,
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.request-status',
    canonicalPath: '/request-status',
    pattern: '/request-status',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Request Status',
    description: 'Live onboarding request tracker using reference and verification code.',
    showInPublicTopBar: true,
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.contact',
    canonicalPath: '/contact',
    pattern: '/contact',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Contact',
    description: 'Contact the platform onboarding and engineering team.',
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.privacy',
    canonicalPath: '/privacy',
    pattern: '/privacy',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Privacy',
    description: 'Institutional data minimization and tenant isolation policy.',
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.terms',
    canonicalPath: '/terms',
    pattern: '/terms',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Terms',
    description: 'Institutional governance and operational terms of service.',
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.help',
    canonicalPath: '/help',
    pattern: '/help',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Help & Docs',
    description: 'In-app help center, interactive demos, glossary, and troubleshooting assistant.',
    showInPublicFooter: true,
    requiresAuth: false,
  },
  {
    id: 'public.login',
    canonicalPath: '/login',
    pattern: '/login',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Sign In',
    description: 'Global institutional sign-in portal.',
    iconKey: 'lock',
    requiresAuth: false,
  },
  {
    id: 'public.institution.home',
    canonicalPath: '/i/:slug',
    pattern: '/i/:slug',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Overview',
    description: 'Institution-specific public residence portal home.',
    requiresAuth: false,
  },
  {
    id: 'public.institution.about',
    canonicalPath: '/i/:slug/about',
    pattern: '/i/:slug/about',
    aliases: [],
    experience: 'PUBLIC',
    label: 'About',
    description: 'Institution residential governance and terminology overview.',
    requiresAuth: false,
  },
  {
    id: 'public.institution.notices',
    canonicalPath: '/i/:slug/notices',
    pattern: '/i/:slug/notices',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Notices',
    description: 'Official public allocation and residential notices for the campus.',
    requiresAuth: false,
  },
  {
    id: 'public.institution.contact',
    canonicalPath: '/i/:slug/contact',
    pattern: '/i/:slug/contact',
    aliases: [],
    experience: 'PUBLIC',
    label: 'Contact',
    description: 'Campus hostel office contact and resident support guidance.',
    requiresAuth: false,
  },
  {
    id: 'public.institution.login',
    canonicalPath: '/i/:slug/login',
    pattern: '/i/:slug/login',
    aliases: ['/:slug/login'],
    experience: 'PUBLIC',
    label: 'Institution Sign In',
    description: 'Institution-branded sign-in portal.',
    iconKey: 'lock',
    requiresAuth: false,
  },

  // --------------------------------------------------------------------------
  // 2. AUTHENTICATED INSTITUTIONAL APPLICATION (/app/*)
  // --------------------------------------------------------------------------
  {
    id: 'app.landing',
    canonicalPath: '/app',
    pattern: '/app',
    aliases: ['/:slug/staff'],
    experience: 'INSTITUTION_APP',
    label: 'Workspace Landing',
    description: 'Server-resolved redirect to the authenticated user’s default workspace.',
    requiresAuth: true,
    allowedRoles: [
      'STUDENT',
      'HOSTEL_OFFICE',
      'DEPUTY_WARDEN',
      'WARDEN',
      'CHIEF_WARDEN',
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'ALLOCATION_OFFICER',
      'INSTITUTIONAL_AUDITOR',
    ],
    workspaceArea: 'landing',
  },

  // Student Workspace Routes
  {
    id: 'app.student.dashboard',
    canonicalPath: '/app/student',
    pattern: '/app/student',
    aliases: ['/:slug/student'],
    experience: 'INSTITUTION_APP',
    label: 'Student Dashboard',
    description: 'Resident eligibility summary, application status, and fee ledger.',
    iconKey: 'dashboard',
    navGroupId: 'student-core',
    navGroupLabel: 'My Residence',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['STUDENT'],
    workspaceArea: 'student',
    keywords: ['home', 'status', 'eligibility', 'fees'],
  },
  {
    id: 'app.student.accommodation',
    canonicalPath: '/app/student/accommodation',
    pattern: '/app/student/accommodation',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Accommodation',
    description: 'Current room and bed assignment, check-in status, and placement history.',
    iconKey: 'building',
    navGroupId: 'student-core',
    navGroupLabel: 'My Residence',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['STUDENT'],
    workspaceArea: 'student',
    workspaceSubSection: 'accommodation',
    keywords: ['room', 'seat', 'bed', 'cot', 'history', 'key'],
  },
  {
    id: 'app.student.applications',
    canonicalPath: '/app/student/applications',
    pattern: '/app/student/applications',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Applications & Allocation',
    description: 'Waiting room queue position and interactive floor-plan cot booking.',
    iconKey: 'clipboard',
    navGroupId: 'student-core',
    navGroupLabel: 'My Residence',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['STUDENT'],
    workspaceArea: 'student',
    workspaceSubSection: 'applications',
    keywords: ['waiting room', 'queue', 'pool', 'book', 'confirm'],
  },
  {
    id: 'app.student.documents',
    canonicalPath: '/app/student/documents',
    pattern: '/app/student/documents',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Documents & Verification',
    description: 'Quarantined document upload and Hostel Office verification status.',
    iconKey: 'file',
    navGroupId: 'student-core',
    navGroupLabel: 'My Residence',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['STUDENT'],
    workspaceArea: 'student',
    workspaceSubSection: 'documents',
    keywords: ['upload', 'pdf', 'certificate', 'proof', 'id'],
  },
  {
    id: 'app.student.requests',
    canonicalPath: '/app/student/requests',
    pattern: '/app/student/requests',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Complaints & Requests',
    description: 'Submit and track residential maintenance complaints and room transfer requests.',
    iconKey: 'lifebuoy',
    navGroupId: 'student-core',
    navGroupLabel: 'My Residence',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['STUDENT'],
    workspaceArea: 'student',
    workspaceSubSection: 'requests',
    keywords: ['maintenance', 'repair', 'transfer', 'room change'],
  },

  // Hostel Office Workspace Routes
  {
    id: 'app.office.overview',
    canonicalPath: '/app/hostel-office',
    pattern: '/app/hostel-office',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Operations & Pool Queues',
    description: 'Waiting room pool queues, rolling refill execution, and office overview.',
    iconKey: 'dashboard',
    navGroupId: 'office-ops',
    navGroupLabel: 'Hostel Office Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['HOSTEL_OFFICE'],
    delegablePermissions: ['allocation:manage_pools'],
    workspaceArea: 'hostel-office',
    keywords: ['waiting room', 'pools', 'refill', 'queues'],
  },
  {
    id: 'app.office.students',
    canonicalPath: '/app/hostel-office/students',
    pattern: '/app/hostel-office/students',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Student Verification',
    description: 'Student registration, quarantined document verification, and eligibility approval.',
    iconKey: 'users',
    navGroupId: 'office-ops',
    navGroupLabel: 'Hostel Office Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['HOSTEL_OFFICE'],
    delegablePermissions: ['application:verify_documents', 'application:decide_eligibility'],
    workspaceArea: 'hostel-office',
    workspaceSubSection: 'students',
    keywords: ['applicants', 'register', 'documents', 'verify'],
  },
  {
    id: 'app.office.buildings',
    canonicalPath: '/app/hostel-office/buildings',
    pattern: '/app/hostel-office/buildings',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Buildings & Floor Plans',
    description: 'Submit building proposals and draft spatial floor-plan revisions.',
    iconKey: 'layers',
    navGroupId: 'office-ops',
    navGroupLabel: 'Hostel Office Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['HOSTEL_OFFICE'],
    delegablePermissions: ['building:propose', 'floorplan:edit_draft', 'floorplan:submit_proposal'],
    workspaceArea: 'hostel-office',
    workspaceSubSection: 'buildings',
    keywords: ['cad', 'propose', 'rooms', 'floors'],
  },
  {
    id: 'app.office.clearance',
    canonicalPath: '/app/hostel-office/clearance',
    pattern: '/app/hostel-office/clearance',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Clearance & Keys',
    description: 'Fee ledger settlement, physical key handover, and departure clearance certificates.',
    iconKey: 'key',
    navGroupId: 'office-ops',
    navGroupLabel: 'Hostel Office Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['HOSTEL_OFFICE'],
    delegablePermissions: ['fee:record_payment', 'fee:grant_clearance', 'key:dispatch', 'clearance:issue_certificate'],
    workspaceArea: 'hostel-office',
    workspaceSubSection: 'clearance',
    keywords: ['fees', 'payment', 'keys', 'certificate'],
  },

  // Deputy Warden Workspace Route
  {
    id: 'app.deputy.home',
    canonicalPath: '/app/deputy-warden',
    pattern: '/app/deputy-warden',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Deputy Warden Workspace',
    description: 'Dependent building inspection and maintenance operations under supervising Warden.',
    iconKey: 'dashboard',
    navGroupId: 'deputy-ops',
    navGroupLabel: 'Building Supervision',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEPUTY_WARDEN'],
    delegablePermissions: ['deputy:act'],
    workspaceArea: 'deputy-warden',
    keywords: ['inspection', 'hold', 'subordinate'],
  },

  // Warden Workspace Route
  {
    id: 'app.warden.home',
    canonicalPath: '/app/warden',
    pattern: '/app/warden',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Warden Workspace',
    description: 'Building-scoped administration, Deputy appointments, overrides, and room transfers.',
    iconKey: 'dashboard',
    navGroupId: 'warden-ops',
    navGroupLabel: 'Building Administration',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['WARDEN'],
    delegablePermissions: ['deputy:appoint', 'deputy:revoke', 'deputy:override', 'room_change:approve'],
    workspaceArea: 'warden',
    keywords: ['building', 'deputy', 'override', 'transfer'],
  },

  // Chief Warden & Executive Institutional Governance Workspace Routes
  {
    id: 'app.chief.overview',
    canonicalPath: '/app/chief-warden',
    pattern: '/app/chief-warden',
    aliases: ['/app/chief-warden/allocations', '/:slug/admin'],
    experience: 'INSTITUTION_APP',
    label: 'Allocations & Cycles',
    description: 'Executive command centre and 20/15/5 allocation cycle management.',
    iconKey: 'dashboard',
    navGroupId: 'chief-operations',
    navGroupLabel: 'Campus Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'ALLOCATION_OFFICER'],
    delegablePermissions: ['allocation:configure_cycle'],
    workspaceArea: 'chief-warden',
    keywords: ['command', 'cycle', '20/15/5', 'priority window', 'allocations'],
  },
  {
    id: 'app.chief.floor-plans',
    canonicalPath: '/app/chief-warden/floor-plans',
    pattern: '/app/chief-warden/floor-plans',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Floor-Plan Studio',
    description: 'Building lifecycle approval, activation, and transactional 3-pane CAD studio.',
    iconKey: 'layers',
    navGroupId: 'chief-operations',
    navGroupLabel: 'Campus Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN'],
    delegablePermissions: ['building:approve', 'building:activate', 'floorplan:approve_publish'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'floor-plans',
    keywords: ['cad', 'map', 'rooms', 'seats', 'spatial', 'publish'],
  },
  {
    id: 'app.chief.policies',
    canonicalPath: '/app/chief-warden/policies',
    pattern: '/app/chief-warden/policies',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Policy Engine & Simulation',
    description: 'Versioned allocation & disciplinary policies, read-only simulation, and safeguards.',
    iconKey: 'scale',
    navGroupId: 'chief-governance',
    navGroupLabel: 'Governance & Policy',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'ALLOCATION_OFFICER'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'policies',
    keywords: ['allocation', 'penalty', 'rules', 'simulate', 'scoring', 'workflow'],
  },
  {
    id: 'app.chief.structure',
    canonicalPath: '/app/chief-warden/structure',
    pattern: '/app/chief-warden/structure',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Org Hierarchy & Staff',
    description: 'Warden appointments, staff registration, and 5-graph organizational hierarchy studio.',
    iconKey: 'network',
    navGroupId: 'chief-governance',
    navGroupLabel: 'Governance & Policy',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN'],
    delegablePermissions: ['tenant:configure_hierarchy', 'tenant:approve_hierarchy', 'warden:appoint', 'warden:revoke'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'structure',
    keywords: ['roles', 'reporting', 'graph', 'wardens', 'staff'],
  },
  {
    id: 'app.chief.governance',
    canonicalPath: '/app/chief-warden/governance',
    pattern: '/app/chief-warden/governance',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Ownership, Sharing & Views',
    description: 'Resource visibility, multi-role assignments, temporary delegations, and handover.',
    iconKey: 'shield',
    navGroupId: 'chief-governance',
    navGroupLabel: 'Governance & Policy',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN'],
    delegablePermissions: ['tenant:manage_roles'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'governance',
    keywords: ['handover', 'support', 'delegation', 'filter', 'sharing'],
  },
  {
    id: 'app.chief.branding',
    canonicalPath: '/app/chief-warden/branding',
    pattern: '/app/chief-warden/branding',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Branding & Terminology',
    description: 'Institutional white-label identity, role labels, and vocabulary dictionary.',
    iconKey: 'sliders',
    navGroupId: 'chief-governance',
    navGroupLabel: 'Governance & Policy',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN'],
    delegablePermissions: ['tenant:configure_branding'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'branding',
    keywords: ['white-label', 'vocabulary', 'terminology', 'theme'],
  },
  {
    id: 'app.chief.audit',
    canonicalPath: '/app/chief-warden/audit',
    pattern: '/app/chief-warden/audit',
    aliases: [],
    experience: 'INSTITUTION_APP',
    label: 'Audit Ledger',
    description: 'Append-only hash-chained institutional forensic audit trail.',
    iconKey: 'terminal',
    navGroupId: 'chief-governance',
    navGroupLabel: 'Governance & Policy',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['CHIEF_WARDEN', 'INSTITUTION_OWNER', 'INSTITUTION_ADMIN', 'INSTITUTIONAL_AUDITOR'],
    delegablePermissions: ['audit:read_institutional'],
    workspaceArea: 'chief-warden',
    workspaceSubSection: 'audit',
    keywords: ['logs', 'forensic', 'history', 'events'],
  },

  // Shared Account & Institutional Portal Routes
  {
    id: 'app.platform-requests',
    canonicalPath: '/app/platform-requests',
    pattern: '/app/platform-requests',
    aliases: ['/:slug/support', '/:slug/support/requests'],
    experience: 'INSTITUTION_APP',
    label: 'Platform Requests',
    description: 'Submit and track structured institutional change requests to the platform team.',
    iconKey: 'lifebuoy',
    navGroupId: 'account-support',
    navGroupLabel: 'Account & Portal',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: [
      'HOSTEL_OFFICE',
      'DEPUTY_WARDEN',
      'WARDEN',
      'CHIEF_WARDEN',
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'ALLOCATION_OFFICER',
      'INSTITUTIONAL_AUDITOR',
    ],
    workspaceArea: 'platform-requests',
    keywords: ['support', 'bug', 'feature', 'change request'],
  },
  {
    id: 'app.notifications',
    canonicalPath: '/app/notifications',
    pattern: '/app/notifications',
    aliases: ['/:slug/notifications'],
    experience: 'INSTITUTION_APP',
    label: 'Notifications',
    description: 'Institutional operational notifications and platform notices.',
    iconKey: 'bell',
    navGroupId: 'account-support',
    navGroupLabel: 'Account & Portal',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: [
      'STUDENT',
      'HOSTEL_OFFICE',
      'DEPUTY_WARDEN',
      'WARDEN',
      'CHIEF_WARDEN',
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'ALLOCATION_OFFICER',
      'INSTITUTIONAL_AUDITOR',
    ],
    workspaceArea: 'notifications',
  },
  {
    id: 'app.profile',
    canonicalPath: '/app/profile',
    pattern: '/app/profile',
    aliases: ['/:slug/profile'],
    experience: 'INSTITUTION_APP',
    label: 'Profile',
    description: 'Authenticated institutional identity, active roles, and session scope.',
    iconKey: 'user',
    navGroupId: 'account-support',
    navGroupLabel: 'Account & Portal',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: [
      'STUDENT',
      'HOSTEL_OFFICE',
      'DEPUTY_WARDEN',
      'WARDEN',
      'CHIEF_WARDEN',
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'ALLOCATION_OFFICER',
      'INSTITUTIONAL_AUDITOR',
    ],
    workspaceArea: 'profile',
  },
  {
    id: 'app.settings',
    canonicalPath: '/app/settings',
    pattern: '/app/settings',
    aliases: ['/:slug/settings'],
    experience: 'INSTITUTION_APP',
    label: 'Settings',
    description: 'Institutional module status and session settings.',
    iconKey: 'settings',
    navGroupId: 'account-support',
    navGroupLabel: 'Account & Portal',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: [
      'STUDENT',
      'HOSTEL_OFFICE',
      'DEPUTY_WARDEN',
      'WARDEN',
      'CHIEF_WARDEN',
      'INSTITUTION_OWNER',
      'INSTITUTION_ADMIN',
      'ALLOCATION_OFFICER',
      'INSTITUTIONAL_AUDITOR',
    ],
    workspaceArea: 'settings',
  },

  // --------------------------------------------------------------------------
  // 3. SEPARATE DEVELOPER CONTROL PLANE (/dev/* and /devographics)
  // --------------------------------------------------------------------------
  {
    id: 'dev.overview',
    canonicalPath: '/dev',
    pattern: '/dev',
    aliases: ['/devographics'],
    experience: 'DEVELOPER',
    label: 'Overview & Highlights',
    description: 'Platform runtime health, tenant counts, and engineering highlights.',
    iconKey: 'activity',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'overview',
  },
  {
    id: 'dev.institutions',
    canonicalPath: '/dev/institutions',
    pattern: '/dev/institutions',
    aliases: ['/devographics/institutions'],
    experience: 'DEVELOPER',
    label: 'Institutions & Lifecycle',
    description: 'Guided institution creation, 10-step provisioning, branding, readiness, and lifecycle control.',
    iconKey: 'building',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'institutions',
    keywords: ['tenants', 'provisioning', 'lifecycle', 'onboarding'],
  },
  {
    id: 'dev.hierarchy',
    canonicalPath: '/dev/hierarchy',
    pattern: '/dev/hierarchy',
    aliases: ['/devographics/hierarchy'],
    experience: 'DEVELOPER',
    label: 'Org & Hierarchy',
    description: 'Configure campuses, organizational units, hostels, reporting lines, and scoped authority.',
    iconKey: 'network',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'hierarchy',
    keywords: ['campus', 'departments', 'hostels', 'authority', 'tree'],
  },
  {
    id: 'dev.approvals',
    canonicalPath: '/dev/approvals',
    pattern: '/dev/approvals',
    aliases: ['/devographics/approvals'],
    experience: 'DEVELOPER',
    label: 'Approval Center',
    description: 'Centralized platform approval workflows with separation-of-duties and immutable history.',
    iconKey: 'clipboard',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'approvals',
    keywords: ['review', 'approve', 'escalate', 'governance'],
  },
  {
    id: 'dev.studio',
    canonicalPath: '/dev/studio',
    pattern: '/dev/studio',
    aliases: ['/devographics/studio'],
    experience: 'DEVELOPER',
    label: 'Configuration Studio',
    description: 'Onboarding templates, roles & permissions, academic setup, custom fields, and feature flags.',
    iconKey: 'layers',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'studio',
    keywords: ['roles', 'templates', 'academic', 'flags', 'fields'],
  },
  {
    id: 'dev.operators',
    canonicalPath: '/dev/operators',
    pattern: '/dev/operators',
    aliases: ['/devographics/operators'],
    experience: 'DEVELOPER',
    label: 'Platform Staff',
    description: 'Platform personnel, custom platform roles, delegations, last-owner protection, and ownership transfer.',
    iconKey: 'users',
    navGroupId: 'dev-people',
    navGroupLabel: 'People & Authority',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'operators',
    keywords: ['personnel', 'staff', 'delegation', 'owner', 'authority'],
  },
  {
    id: 'dev.office-personnel',
    canonicalPath: '/dev/office-personnel',
    pattern: '/dev/office-personnel',
    aliases: ['/devographics/office-personnel'],
    experience: 'DEVELOPER',
    label: 'Office Personnel',
    description: 'Institution administrators, wardens, office staff, role assignments, and session revocations.',
    iconKey: 'shield',
    navGroupId: 'dev-people',
    navGroupLabel: 'People & Authority',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'office-personnel',
    keywords: ['office', 'wardens', 'administrators', 'roles', 'staff'],
  },
  {
    id: 'dev.users-directory',
    canonicalPath: '/dev/users-directory',
    pattern: '/dev/users-directory',
    aliases: ['/devographics/users-directory'],
    experience: 'DEVELOPER',
    label: 'Users & Bulk Import',
    description: 'Ordinary institutional users, onboarding policies, pre-registration, and CSV/JSON bulk imports.',
    iconKey: 'users',
    navGroupId: 'dev-people',
    navGroupLabel: 'People & Authority',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'users-directory',
    keywords: ['users', 'students', 'import', 'csv', 'onboarding'],
  },
  {
    id: 'dev.database',
    canonicalPath: '/dev/database',
    pattern: '/dev/database',
    aliases: ['/devographics/database'],
    experience: 'DEVELOPER',
    label: 'Database Admin Center',
    description: 'Authoritative database overview, collection explorer, safe query workbench, integrity checks, and snapshots.',
    iconKey: 'database',
    navGroupId: 'dev-database',
    navGroupLabel: 'Database Administration',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'database',
    keywords: ['firebase', 'firestore', 'rtdb', 'collections', 'query', 'snapshots', 'backup', 'restore'],
  },
  {
    id: 'dev.support',
    canonicalPath: '/dev/support',
    pattern: '/dev/support',
    aliases: ['/devographics/support'],
    experience: 'DEVELOPER',
    label: 'Support & Assistance',
    description: 'Scoped, time-limited, immediately revocable institutional support grants and audited inspection.',
    iconKey: 'lifebuoy',
    navGroupId: 'dev-security',
    navGroupLabel: 'Security & Governance',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'support',
    keywords: ['support', 'grants', 'inspect', 'assistance'],
  },
  {
    id: 'dev.requests',
    canonicalPath: '/dev/requests',
    pattern: '/dev/requests',
    aliases: ['/dev/requests/:id', '/devographics/requests', '/devographics/requests/:id'],
    experience: 'DEVELOPER',
    label: 'Requests & Issues',
    description: 'Triage institutional platform change requests and optional issue sync.',
    iconKey: 'inbox',
    navGroupId: 'dev-operations',
    navGroupLabel: 'Platform Operations',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'requests',
    keywords: ['triage', 'inbox', 'support'],
  },
  {
    id: 'dev.repository',
    canonicalPath: '/dev/repository',
    pattern: '/dev/repository',
    aliases: ['/devographics/repository'],
    experience: 'DEVELOPER',
    label: 'GitHub App (Optional)',
    description: 'Optional GitHub App repository and issue synchronization adapter.',
    iconKey: 'git',
    navGroupId: 'dev-infrastructure',
    navGroupLabel: 'Infrastructure & Delivery',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'repository',
  },
  {
    id: 'dev.deployments',
    canonicalPath: '/dev/deployments',
    pattern: '/dev/deployments',
    aliases: ['/devographics/deployments'],
    experience: 'DEVELOPER',
    label: 'Deployments',
    description: 'Runtime environment, server uptime, and deployment telemetry.',
    iconKey: 'server',
    navGroupId: 'dev-infrastructure',
    navGroupLabel: 'Infrastructure & Delivery',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'deployments',
  },
  {
    id: 'dev.diagnostics',
    canonicalPath: '/dev/diagnostics',
    pattern: '/dev/diagnostics',
    aliases: ['/devographics/diagnostics'],
    experience: 'DEVELOPER',
    label: 'Storage Diagnostics',
    description: 'Storage adapter capabilities, runtime telemetry, and redacted portable JSON exports.',
    iconKey: 'activity',
    navGroupId: 'dev-infrastructure',
    navGroupLabel: 'Infrastructure & Delivery',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'diagnostics',
  },
  {
    id: 'dev.modules',
    canonicalPath: '/dev/modules',
    pattern: '/dev/modules',
    aliases: ['/devographics/modules'],
    experience: 'DEVELOPER',
    label: 'Modules Catalog',
    description: 'Platform module registry and institutional adoption counts.',
    iconKey: 'boxes',
    navGroupId: 'dev-infrastructure',
    navGroupLabel: 'Infrastructure & Delivery',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'modules',
  },
  {
    id: 'dev.audit',
    canonicalPath: '/dev/audit',
    pattern: '/dev/audit',
    aliases: ['/devographics/audit'],
    experience: 'DEVELOPER',
    label: 'Technical Audit',
    description: 'Platform developer and cross-boundary technical audit ledger.',
    iconKey: 'terminal',
    navGroupId: 'dev-security',
    navGroupLabel: 'Security & Governance',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'audit',
  },
  {
    id: 'dev.configuration',
    canonicalPath: '/dev/configuration',
    pattern: '/dev/configuration',
    aliases: ['/devographics/configuration'],
    experience: 'DEVELOPER',
    label: 'Configuration',
    description: 'Non-secret runtime environment variable validation.',
    iconKey: 'sliders',
    navGroupId: 'dev-security',
    navGroupLabel: 'Security & Governance',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'configuration',
  },
  {
    id: 'dev.security',
    canonicalPath: '/dev/security',
    pattern: '/dev/security',
    aliases: ['/devographics/security'],
    experience: 'DEVELOPER',
    label: 'Security & Controls',
    description: 'Session signing, CSRF key derivation, and security event ledger.',
    iconKey: 'lock',
    navGroupId: 'dev-security',
    navGroupLabel: 'Security & Governance',
    showInSidebar: true,
    requiresAuth: true,
    allowedRoles: ['DEVELOPER_OBSERVER'],
    devSection: 'security',
  },
];

const PUBLIC_INFO_ROUTE_TO_ID: Record<PublicRouteKey, string> = {
  '/about': 'public.about',
  '/platform': 'public.platform',
  '/security': 'public.security',
  '/contact': 'public.contact',
  '/request-access': 'public.request-access',
  '/institution-request': 'public.request-access',
  '/request-status': 'public.request-status',
  '/privacy': 'public.privacy',
  '/terms': 'public.terms',
  '/help': 'public.help',
};

const RESERVED_NON_SLUG_HEADS = new Set<string>([
  'api',
  'assets',
  'src',
  'public',
  'static',
  'i',
  'app',
  'dev',
  'devographics',
  'institutions',
  'login',
  'about',
  'platform',
  'security',
  'contact',
  'request-access',
  'institution-request',
  'request-status',
  'privacy',
  'terms',
  'help',
]);

const VALID_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,40}$/;

const VALID_STUDENT_SUBSECTIONS = new Set<string>([
  'accommodation',
  'applications',
  'documents',
  'requests',
]);

const VALID_OFFICE_SUBSECTIONS = new Set<string>(['students', 'buildings', 'clearance']);

const VALID_CHIEF_SUBSECTIONS = new Set<string>([
  'allocations',
  'floor-plans',
  'policies',
  'structure',
  'governance',
  'branding',
  'audit',
]);

const VALID_DEV_SECTIONS = new Set<DevRouteSection>([
  'overview',
  'institutions',
  'hierarchy',
  'approvals',
  'studio',
  'operators',
  'office-personnel',
  'users-directory',
  'database',
  'support',
  'requests',
  'repository',
  'deployments',
  'diagnostics',
  'modules',
  'audit',
  'configuration',
  'security',
]);

/**
 * Matches any URL pathname against the central route registry.
 * Never silently maps unknown paths to unrelated screens: unknown paths return `{ kind: 'NOT_FOUND' }`
 * classified into the appropriate experience (`PUBLIC`, `INSTITUTION_APP`, or `DEVELOPER`).
 */
export function matchRoute(rawPathname: string): ParsedAppRoute {
  const withoutQuery = (rawPathname || '/').split('?')[0].split('#')[0];
  const clean = withoutQuery.replace(/\/+$/, '') || '/';

  if (clean === '/') {
    return { kind: 'HOME', path: '/', experience: 'PUBLIC', routeId: 'public.home' };
  }
  if (clean === '/institutions') {
    return {
      kind: 'INSTITUTIONS_DIRECTORY',
      path: '/institutions',
      experience: 'PUBLIC',
      routeId: 'public.institutions',
    };
  }
  if (clean === '/login') {
    return { kind: 'GLOBAL_LOGIN', path: '/login', experience: 'PUBLIC', routeId: 'public.login' };
  }
  if (clean in PUBLIC_INFO_ROUTE_TO_ID) {
    const key = clean as PublicRouteKey;
    return {
      kind: 'PUBLIC_PAGE',
      path: clean,
      experience: 'PUBLIC',
      routeId: PUBLIC_INFO_ROUTE_TO_ID[key],
      route: key,
    };
  }

  const parts = clean.split('/').filter(Boolean);
  const head = (parts[0] || '').toLowerCase();

  // --------------------------------------------------------------------------
  // Experience 3: Developer Control Plane (/dev/* and /devographics/*)
  // --------------------------------------------------------------------------
  if (head === 'dev' || head === 'devographics') {
    if (parts.length === 1) {
      return {
        kind: 'DEVELOPER',
        path: clean,
        experience: 'DEVELOPER',
        routeId: 'dev.overview',
        section: 'overview',
      };
    }
    const sub = (parts[1] || '').toLowerCase() as DevRouteSection;
    if (sub === 'requests' && (parts.length === 2 || parts.length === 3)) {
      return {
        kind: 'DEVELOPER',
        path: clean,
        experience: 'DEVELOPER',
        routeId: 'dev.requests',
        section: 'requests',
        requestId: parts[2] ? decodeURIComponent(parts[2]) : undefined,
      };
    }
    if (parts.length === 2 && VALID_DEV_SECTIONS.has(sub) && sub !== 'overview') {
      return {
        kind: 'DEVELOPER',
        path: clean,
        experience: 'DEVELOPER',
        routeId: `dev.${sub}`,
        section: sub,
      };
    }
    return {
      kind: 'NOT_FOUND',
      path: clean,
      experience: 'DEVELOPER',
      attemptedSubpath: parts.slice(1).join('/'),
    };
  }

  // --------------------------------------------------------------------------
  // Experience 1 (Institution-Scoped Public Website): /i/:slug/*
  // --------------------------------------------------------------------------
  if (head === 'i') {
    if (parts.length < 2 || !VALID_SLUG_REGEX.test(parts[1].toLowerCase())) {
      return {
        kind: 'NOT_FOUND',
        path: clean,
        experience: 'PUBLIC',
        attemptedSubpath: parts.slice(1).join('/'),
      };
    }
    const slug = parts[1].toLowerCase();
    if (parts.length === 2) {
      return {
        kind: 'INSTITUTION_PUBLIC',
        path: clean,
        experience: 'PUBLIC',
        routeId: 'public.institution.home',
        slug,
        subpage: 'home',
      };
    }
    if (parts.length === 3) {
      const sub = parts[2].toLowerCase();
      if (sub === 'login') {
        return {
          kind: 'INSTITUTION_LOGIN',
          path: clean,
          experience: 'PUBLIC',
          routeId: 'public.institution.login',
          slug,
        };
      }
      if (sub === 'about' || sub === 'notices' || sub === 'contact') {
        return {
          kind: 'INSTITUTION_PUBLIC',
          path: clean,
          experience: 'PUBLIC',
          routeId: `public.institution.${sub}`,
          slug,
          subpage: sub,
        };
      }
    }
    return {
      kind: 'NOT_FOUND',
      path: clean,
      experience: 'PUBLIC',
      slug,
      attemptedSubpath: parts.slice(2).join('/'),
    };
  }

  // --------------------------------------------------------------------------
  // Experience 2: Authenticated Institutional Application (/app/*)
  // --------------------------------------------------------------------------
  if (head === 'app') {
    if (parts.length === 1) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.landing',
        area: 'landing',
      };
    }
    const area = (parts[1] || '').toLowerCase();
    const sub = parts[2] ? parts[2].toLowerCase() : undefined;

    if (area === 'student') {
      if (parts.length === 2) {
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId: 'app.student.dashboard',
          area: 'student',
        };
      }
      if (parts.length === 3 && sub && VALID_STUDENT_SUBSECTIONS.has(sub)) {
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId: `app.student.${sub}`,
          area: 'student',
          subSection: sub,
        };
      }
    } else if (area === 'hostel-office') {
      if (parts.length === 2) {
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId: 'app.office.overview',
          area: 'hostel-office',
        };
      }
      if (parts.length === 3 && sub && VALID_OFFICE_SUBSECTIONS.has(sub)) {
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId: `app.office.${sub}`,
          area: 'hostel-office',
          subSection: sub,
        };
      }
    } else if (area === 'deputy-warden' && parts.length === 2) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.deputy.home',
        area: 'deputy-warden',
      };
    } else if (area === 'warden' && parts.length === 2) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.warden.home',
        area: 'warden',
      };
    } else if (area === 'chief-warden') {
      if (parts.length === 2) {
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId: 'app.chief.overview',
          area: 'chief-warden',
        };
      }
      if (parts.length === 3 && sub && VALID_CHIEF_SUBSECTIONS.has(sub)) {
        const routeId = sub === 'allocations' ? 'app.chief.overview' : `app.chief.${sub}`;
        return {
          kind: 'INSTITUTION_APP',
          path: clean,
          experience: 'INSTITUTION_APP',
          routeId,
          area: 'chief-warden',
          subSection: sub === 'allocations' ? undefined : sub,
        };
      }
    } else if (
      parts.length === 2 &&
      (area === 'platform-requests' ||
        area === 'notifications' ||
        area === 'profile' ||
        area === 'settings')
    ) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: `app.${area}`,
        area: area as AppWorkspaceArea,
      };
    }

    return {
      kind: 'NOT_FOUND',
      path: clean,
      experience: 'INSTITUTION_APP',
      attemptedSubpath: parts.slice(1).join('/'),
    };
  }

  // --------------------------------------------------------------------------
  // Backward-Compatible Legacy Institutional Slug Routes (/:slug/login, /:slug/admin, etc.)
  // --------------------------------------------------------------------------
  if (
    parts.length >= 2 &&
    !RESERVED_NON_SLUG_HEADS.has(head) &&
    VALID_SLUG_REGEX.test(head)
  ) {
    const slug = head;
    const sub = parts[1].toLowerCase();
    if (parts.length === 2 && sub === 'login') {
      return {
        kind: 'INSTITUTION_LOGIN',
        path: clean,
        experience: 'PUBLIC',
        routeId: 'public.institution.login',
        slug,
      };
    }
    if (parts.length === 2 && sub === 'student') {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.student.dashboard',
        area: 'student',
        legacySlug: slug,
      };
    }
    if (parts.length === 2 && sub === 'admin') {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.chief.overview',
        area: 'chief-warden',
        legacySlug: slug,
      };
    }
    if (parts.length === 2 && sub === 'staff') {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.landing',
        area: 'landing',
        legacySlug: slug,
      };
    }
    if (
      (parts.length === 2 && sub === 'support') ||
      (parts.length === 3 && sub === 'support' && parts[2].toLowerCase() === 'requests')
    ) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: 'app.platform-requests',
        area: 'platform-requests',
        legacySlug: slug,
      };
    }
    if (
      parts.length === 2 &&
      (sub === 'profile' || sub === 'notifications' || sub === 'settings')
    ) {
      return {
        kind: 'INSTITUTION_APP',
        path: clean,
        experience: 'INSTITUTION_APP',
        routeId: `app.${sub}`,
        area: sub as AppWorkspaceArea,
        legacySlug: slug,
      };
    }
  }

  return {
    kind: 'NOT_FOUND',
    path: clean,
    experience: 'PUBLIC',
    attemptedSubpath: clean,
  };
}

// ============================================================================
// MULTI-ROLE, TEMPORARY DELEGATION & LIVE REVOCATION AUTHORITY RESOLVER
// ============================================================================

function isWithinWindow(
  effectiveStart?: string | null,
  effectiveEnd?: string | null,
  nowMs: number = Date.now()
): boolean {
  if (effectiveStart) {
    const startMs = new Date(effectiveStart).getTime();
    if (Number.isNaN(startMs) || nowMs < startMs) return false;
  }
  if (effectiveEnd) {
    const endMs = new Date(effectiveEnd).getTime();
    if (Number.isNaN(endMs) || nowMs >= endMs) return false;
  }
  return true;
}

function isEdgeActive(edge: AuthorityAssignmentEdge, nowMs: number = Date.now()): boolean {
  if (!edge.active || edge.revokedAt) return false;
  if (edge.status && edge.status !== 'ACTIVE') return false;
  return isWithinWindow(edge.effectiveStart, edge.effectiveEnd, nowMs);
}

/**
 * Evaluates the live authority of an authenticated session against the latest
 * `PlatformStateSnapshot`, combining:
 * 1. Primary canonical role (unless deactivated or revoked)
 * 2. Active multi-role `authorityEdges` (`AuthorityAssignmentEdge`)
 * 3. Active, non-expired, non-revoked `temporaryDelegations` (`TemporaryDelegationRecord`)
 */
export function computeActiveInstitutionalAuthority(
  auth: AuthenticatedSessionInfo | null,
  state?: PlatformStateSnapshot | null,
  nowMs: number = Date.now()
): ActiveInstitutionalAuthority {
  if (!auth || !auth.authenticated) {
    return {
      authorized: false,
      revokedReason: 'UNAUTHENTICATED',
      primaryRole: 'STUDENT',
      activeRoles: [],
      effectivePermissions: [],
      delegatedPermissions: [],
    };
  }

  const sessionUser = auth.user;
  if (sessionUser.tenantId === '__PLATFORM__') {
    return {
      authorized: sessionUser.active && sessionUser.canonicalRole === 'DEVELOPER_OBSERVER',
      primaryRole: sessionUser.canonicalRole,
      activeRoles: sessionUser.active ? [sessionUser.canonicalRole] : [],
      effectivePermissions: auth.effectivePermissions || [],
      delegatedPermissions: [],
    };
  }

  const liveUser =
    state?.users && state.users.length > 0
      ? state.users.find((u) => u.id === sessionUser.id && u.tenantId === sessionUser.tenantId)
      : sessionUser;

  if (!liveUser || !liveUser.active) {
    return {
      authorized: false,
      revokedReason: 'USER_AUTHORITY_REVOKED',
      primaryRole: sessionUser.canonicalRole,
      activeRoles: [],
      effectivePermissions: [],
      delegatedPermissions: [],
    };
  }

  const targetTenantId = liveUser.tenantId;
  const allRoles = state?.roles && state.roles.length > 0 ? state.roles : CANONICAL_ROLES;
  const rolesById = new Map(
    allRoles
      .filter((r) => !r.tenantId || r.tenantId === targetTenantId)
      .map((r) => [r.internalRoleId, r])
  );

  const activeRolesSet = new Set<CanonicalRoleKey>();
  const effectivePermsSet = new Set<PermissionKey>();
  const delegatedPermsSet = new Set<PermissionKey>();

  const userEdges = (state?.authorityEdges || []).filter(
    (e) => e.tenantId === targetTenantId && e.principalUserId === liveUser.id
  );
  const edgesForPrimaryRole = userEdges.filter((e) => e.internalRoleId === liveUser.internalRoleId);
  const primaryExplicitlyManaged = edgesForPrimaryRole.length > 0;
  const activePrimaryEdgeExists = edgesForPrimaryRole.some((e) => isEdgeActive(e, nowMs));

  // Verify Deputy Warden supervision chain if state has users loaded
  let deputySupervisorValid = true;
  if (liveUser.canonicalRole === 'DEPUTY_WARDEN' && state?.users && state.users.length > 0) {
    if (!liveUser.supervisingWardenId) {
      deputySupervisorValid = false;
    } else {
      const sup = state.users.find((u) => u.id === liveUser.supervisingWardenId);
      if (sup && (!sup.active || sup.assignedBuildingId !== liveUser.assignedBuildingId)) {
        deputySupervisorValid = false;
      }
    }
  }

  if ((!primaryExplicitlyManaged || activePrimaryEdgeExists) && deputySupervisorValid) {
    activeRolesSet.add(liveUser.canonicalRole);
    const primaryRoleDef =
      rolesById.get(liveUser.internalRoleId) ||
      CANONICAL_ROLES.find((r) => r.canonicalKey === liveUser.canonicalRole);
    if (primaryRoleDef) {
      for (const p of primaryRoleDef.permissions) {
        effectivePermsSet.add(p);
      }
    }
  }

  // Add all active secondary/scoped authority assignments
  for (const edge of userEdges) {
    if (!isEdgeActive(edge, nowMs)) continue;
    const roleDef = rolesById.get(edge.internalRoleId);
    if (!roleDef || roleDef.canonicalKey === 'DEVELOPER_OBSERVER') continue;
    activeRolesSet.add(roleDef.canonicalKey);
    for (const p of roleDef.permissions) {
      effectivePermsSet.add(p);
      if (roleDef.canonicalKey === 'CUSTOM_ROLE') {
        delegatedPermsSet.add(p);
      }
    }
  }

  // Add all active, non-expired, non-revoked temporary delegations
  for (const del of state?.temporaryDelegations || []) {
    if (
      del.tenantId !== targetTenantId ||
      del.delegateUserId !== liveUser.id ||
      del.status !== 'ACTIVE' ||
      Boolean(del.revokedAt) ||
      !isWithinWindow(del.effectiveStart, del.effectiveEnd, nowMs)
    ) {
      continue;
    }

    // Verify delegator is still active if state.users is populated
    if (state?.users && state.users.length > 0) {
      const delegator = state.users.find(
        (u) => u.id === del.delegatorUserId && u.tenantId === targetTenantId
      );
      if (delegator && !delegator.active) continue;
    }

    for (const p of del.grantedPermissions) {
      if (p !== 'platform:configure_identity' && p !== 'developer:observe_control_plane') {
        effectivePermsSet.add(p);
        delegatedPermsSet.add(p);
      }
    }
  }

  // If no state was provided yet, also preserve server-issued effectivePermissions from session
  if (!state || (!state.authorityEdges?.length && !state.temporaryDelegations?.length)) {
    for (const p of auth.effectivePermissions || []) {
      effectivePermsSet.add(p);
    }
  }

  const activeRoles = Array.from(activeRolesSet);
  if (activeRoles.length === 0 && delegatedPermsSet.size === 0) {
    return {
      authorized: false,
      revokedReason: 'ALL_ROLES_REVOKED',
      primaryRole: liveUser.canonicalRole,
      activeRoles: [],
      effectivePermissions: [],
      delegatedPermissions: [],
    };
  }

  return {
    authorized: true,
    primaryRole: liveUser.canonicalRole,
    activeRoles,
    effectivePermissions: Array.from(effectivePermsSet),
    delegatedPermissions: Array.from(delegatedPermsSet),
  };
}

/**
 * Determines whether the current session is authorized to view a specific route.
 * Enforces:
 * - Experience isolation (Platform developer stays in `/dev/*`, institutional users stay in `/app/*`)
 * - Cross-tenant isolation (legacy slug must match authenticated tenant slug)
 * - Multi-role & temporary delegation union authorization
 * - Live revocation enforcement
 */
export function canAccessRoute(
  parsedOrPath: ParsedAppRoute | string,
  auth: AuthenticatedSessionInfo | null,
  state?: PlatformStateSnapshot | null,
  nowMs: number = Date.now()
): {
  allowed: boolean;
  reasonCode?:
    | 'NOT_FOUND'
    | 'UNAUTHENTICATED'
    | 'AUTHORITY_REVOKED'
    | 'EXPERIENCE_BOUNDARY_VIOLATION'
    | 'CROSS_TENANT_ISOLATION'
    | 'ROLE_OR_PERMISSION_DENIED';
} {
  const parsed = typeof parsedOrPath === 'string' ? matchRoute(parsedOrPath) : parsedOrPath;

  if (parsed.kind === 'NOT_FOUND') {
    return { allowed: false, reasonCode: 'NOT_FOUND' };
  }

  if (parsed.experience === 'PUBLIC') {
    return { allowed: true };
  }

  if (!auth || !auth.authenticated) {
    return { allowed: false, reasonCode: 'UNAUTHENTICATED' };
  }

  if (parsed.experience === 'DEVELOPER') {
    if (
      auth.user.tenantId === '__PLATFORM__' &&
      auth.user.canonicalRole === 'DEVELOPER_OBSERVER' &&
      auth.user.active
    ) {
      return { allowed: true };
    }
    return { allowed: false, reasonCode: 'EXPERIENCE_BOUNDARY_VIOLATION' };
  }

  // parsed.experience === 'INSTITUTION_APP'
  if (auth.user.tenantId === '__PLATFORM__') {
    return { allowed: false, reasonCode: 'EXPERIENCE_BOUNDARY_VIOLATION' };
  }

  const activeTenantSlug =
    state?.tenants?.find((t) => t.tenantId === auth.user.tenantId)?.slug || auth.tenant?.slug;

  if (
    parsed.kind === 'INSTITUTION_APP' &&
    parsed.legacySlug &&
    activeTenantSlug &&
    parsed.legacySlug.toLowerCase() !== activeTenantSlug.toLowerCase()
  ) {
    return { allowed: false, reasonCode: 'CROSS_TENANT_ISOLATION' };
  }

  const authority = computeActiveInstitutionalAuthority(auth, state, nowMs);
  if (!authority.authorized) {
    return { allowed: false, reasonCode: 'AUTHORITY_REVOKED' };
  }

  if (parsed.kind === 'INSTITUTION_APP' && parsed.area === 'landing') {
    return { allowed: true };
  }

  const routeDef = ROUTE_REGISTRY.find((r) => r.id === parsed.routeId);
  if (!routeDef) {
    return { allowed: false, reasonCode: 'NOT_FOUND' };
  }

  // Check if user holds any of the route's allowedRoles
  const hasAllowedRole = (routeDef.allowedRoles || []).some((role) =>
    authority.activeRoles.includes(role)
  );
  if (hasAllowedRole) {
    return { allowed: true };
  }

  // Check if user holds a scoped delegated permission that unlocks this specific route
  const hasDelegatedPermission = (routeDef.delegablePermissions || []).some((perm) =>
    authority.delegatedPermissions.includes(perm)
  );
  if (hasDelegatedPermission) {
    return { allowed: true };
  }

  return { allowed: false, reasonCode: 'ROLE_OR_PERMISSION_DENIED' };
}

/**
 * Resolves the server-determined default workspace path for an authenticated session.
 */
export function getDefaultWorkspacePath(
  auth: AuthenticatedSessionInfo | null,
  state?: PlatformStateSnapshot | null
): string {
  if (!auth) return '/login';
  if (auth.user.tenantId === '__PLATFORM__') return '/dev';

  const authority = computeActiveInstitutionalAuthority(auth, state);
  const roleOrder: CanonicalRoleKey[] = [
    auth.user.canonicalRole,
    'INSTITUTION_OWNER',
    'INSTITUTION_ADMIN',
    'CHIEF_WARDEN',
    'ALLOCATION_OFFICER',
    'INSTITUTIONAL_AUDITOR',
    'WARDEN',
    'DEPUTY_WARDEN',
    'HOSTEL_OFFICE',
    'STUDENT',
  ];

  for (const candidate of roleOrder) {
    if (!authority.activeRoles.includes(candidate)) continue;
    switch (candidate) {
      case 'INSTITUTION_OWNER':
      case 'INSTITUTION_ADMIN':
      case 'CHIEF_WARDEN':
      case 'ALLOCATION_OFFICER':
        return '/app/chief-warden';
      case 'INSTITUTIONAL_AUDITOR':
        return '/app/chief-warden/audit';
      case 'WARDEN':
        return '/app/warden';
      case 'DEPUTY_WARDEN':
        return '/app/deputy-warden';
      case 'HOSTEL_OFFICE':
        return '/app/hostel-office';
      case 'STUDENT':
        return '/app/student';
    }
  }

  return '/app/profile';
}

/**
 * Preserves an intended protected route after sign-in if and only if
 * the newly authenticated user is authorized for that route and tenant.
 * Otherwise falls back safely to their default workspace.
 */
export function resolvePostLoginRedirect(
  intendedPath: string | null | undefined,
  auth: AuthenticatedSessionInfo,
  state?: PlatformStateSnapshot | null
): string {
  const fallback = getDefaultWorkspacePath(auth, state);
  if (!intendedPath) return fallback;

  const parsed = matchRoute(intendedPath);
  if (parsed.kind !== 'INSTITUTION_APP' || parsed.area === 'landing') {
    return fallback;
  }

  const access = canAccessRoute(parsed, auth, state);
  if (!access.allowed) {
    return fallback;
  }

  // Canonicalize legacy slug routes to /app/* after login
  const routeDef = ROUTE_REGISTRY.find((r) => r.id === parsed.routeId);
  return routeDef ? routeDef.canonicalPath : parsed.path;
}

// ============================================================================
// NAVIGATION BUILDERS (PUBLIC TOP BAR, FOOTER, INSTITUTION APP, DEVELOPER)
// ============================================================================

export function getPublicPlatformNavLinks(currentPathname: string): Array<{
  label: string;
  path: string;
  active: boolean;
}> {
  const parsed = matchRoute(currentPathname);
  return ROUTE_REGISTRY.filter((r) => r.experience === 'PUBLIC' && r.showInPublicTopBar).map(
    (route) => ({
      label: route.label,
      path: route.canonicalPath,
      active: parsed.kind !== 'NOT_FOUND' && parsed.routeId === route.id,
    })
  );
}

export function getPublicFooterLinks(): Array<{
  label: string;
  path: string;
}> {
  return ROUTE_REGISTRY.filter((r) => r.experience === 'PUBLIC' && r.showInPublicFooter).map(
    (route) => ({
      label: route.label,
      path: route.canonicalPath,
    })
  );
}

export function getInstitutionPublicNavLinks(
  slug: string,
  subpage: InstitutionPublicSubpage
): Array<{
  label: string;
  path: string;
  active: boolean;
}> {
  const basePath = `/i/${slug}`;
  return [
    { label: 'Overview', path: basePath, active: subpage === 'home' },
    { label: 'About', path: `${basePath}/about`, active: subpage === 'about' },
    { label: 'Notices', path: `${basePath}/notices`, active: subpage === 'notices' },
    { label: 'Contact', path: `${basePath}/contact`, active: subpage === 'contact' },
  ];
}

/**
 * Builds combined, deduplicated, role- and delegation-authorized navigation groups
 * for the Authenticated Institutional Application (`/app/*`).
 * Strictly excludes all Developer Control Plane routes.
 */
export function getAuthorizedInstitutionNavGroups(
  auth: AuthenticatedSessionInfo,
  tenant: TenantBrandingConfig,
  state: PlatformStateSnapshot | null | undefined,
  currentPathnameOrParsed: string | ParsedAppRoute,
  nowMs: number = Date.now()
): ResolvedNavGroup[] {
  const parsed =
    typeof currentPathnameOrParsed === 'string'
      ? matchRoute(currentPathnameOrParsed)
      : currentPathnameOrParsed;
  const authority = computeActiveInstitutionalAuthority(auth, state, nowMs);
  if (!authority.authorized) return [];

  const groupsMap = new Map<string, ResolvedNavGroup>();
  const seenItemPaths = new Set<string>();

  const candidateRoutes = ROUTE_REGISTRY.filter(
    (r) => r.experience === 'INSTITUTION_APP' && r.showInSidebar
  );

  for (const route of candidateRoutes) {
    const hasRole = (route.allowedRoles || []).some((role) =>
      authority.activeRoles.includes(role)
    );
    const hasDelegation = (route.delegablePermissions || []).some((perm) =>
      authority.delegatedPermissions.includes(perm)
    );
    if (!hasRole && !hasDelegation) continue;
    if (seenItemPaths.has(route.canonicalPath)) continue;
    seenItemPaths.add(route.canonicalPath);

    const groupId = route.navGroupId || 'workspace';
    const groupLabel = route.navGroupLabel || 'Workspace';
    if (!groupsMap.has(groupId)) {
      groupsMap.set(groupId, {
        id: groupId,
        label: groupLabel,
        collapsible: groupId === 'chief-governance' || groupId === 'account-support',
        items: [],
      });
    }

    let displayLabel = route.label;
    if (route.id === 'app.deputy.home') {
      displayLabel = tenant.roleLabels?.DEPUTY_WARDEN || route.label;
    } else if (route.id === 'app.warden.home') {
      displayLabel = tenant.roleLabels?.WARDEN || route.label;
    }

    const isActive = parsed.kind === 'INSTITUTION_APP' && parsed.routeId === route.id;

    groupsMap.get(groupId)!.items.push({
      id: route.id,
      routeId: route.id,
      label: displayLabel,
      path: route.canonicalPath,
      iconKey: route.iconKey || 'dashboard',
      active: isActive,
      keywords: route.keywords,
    });
  }

  // Append Campus Public Site link inside Account & Portal group
  const accountGroup = groupsMap.get('account-support');
  if (accountGroup && tenant.slug) {
    const publicPortalPath = `/i/${tenant.slug}`;
    if (!seenItemPaths.has(publicPortalPath)) {
      accountGroup.items.push({
        id: 'nav-public-site',
        routeId: 'public.institution.home',
        label: 'Campus Public Site',
        path: publicPortalPath,
        iconKey: 'home',
        active: false,
      });
    }
  }

  // Order groups so the user's primary role group appears first, followed by any secondary/delegated groups, and Account & Portal last
  const primaryGroupPriority: Record<CanonicalRoleKey, string[]> = {
    INSTITUTION_OWNER: ['chief-operations', 'chief-governance'],
    INSTITUTION_ADMIN: ['chief-operations', 'chief-governance'],
    CHIEF_WARDEN: ['chief-operations', 'chief-governance'],
    ALLOCATION_OFFICER: ['chief-operations', 'chief-governance'],
    INSTITUTIONAL_AUDITOR: ['chief-governance'],
    WARDEN: ['warden-ops'],
    DEPUTY_WARDEN: ['deputy-ops'],
    HOSTEL_OFFICE: ['office-ops'],
    STUDENT: ['student-core'],
    DEVELOPER_OBSERVER: [],
    CUSTOM_ROLE: [],
  };

  const preferredFirst = primaryGroupPriority[authority.primaryRole] || [];
  const allGroups = Array.from(groupsMap.values());

  allGroups.sort((a, b) => {
    if (a.id === 'account-support') return 1;
    if (b.id === 'account-support') return -1;
    const aPref = preferredFirst.indexOf(a.id);
    const bPref = preferredFirst.indexOf(b.id);
    if (aPref !== -1 && bPref !== -1) return aPref - bPref;
    if (aPref !== -1) return -1;
    if (bPref !== -1) return 1;
    return 0;
  });

  return allGroups;
}

/**
 * Builds navigation groups for the Developer Control Plane (`/dev/*`).
 * Strictly isolated from institutional tenant navigation.
 */
export function getDeveloperNavGroups(activeSection: DevRouteSection): ResolvedNavGroup[] {
  const groupsMap = new Map<string, ResolvedNavGroup>();
  const devRoutes = ROUTE_REGISTRY.filter(
    (r) => r.experience === 'DEVELOPER' && r.showInSidebar
  );

  for (const route of devRoutes) {
    const groupId = route.navGroupId || 'dev-operations';
    const groupLabel = route.navGroupLabel || 'Platform Operations';
    if (!groupsMap.has(groupId)) {
      groupsMap.set(groupId, {
        id: groupId,
        label: groupLabel,
        collapsible: groupId === 'dev-infrastructure' || groupId === 'dev-security',
        items: [],
      });
    }
    groupsMap.get(groupId)!.items.push({
      id: route.id,
      routeId: route.id,
      label: route.label,
      path: route.canonicalPath,
      iconKey: route.iconKey || 'activity',
      active: route.devSection === activeSection,
      keywords: route.keywords,
    });
  }

  const orderedIds = ['dev-operations', 'dev-people', 'dev-database', 'dev-infrastructure', 'dev-security'];
  const groups = Array.from(groupsMap.values());
  groups.sort((a, b) => {
    const ai = orderedIds.indexOf(a.id);
    const bi = orderedIds.indexOf(b.id);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  return groups;
}
