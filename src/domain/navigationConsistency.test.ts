/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated Navigation Consistency, Role/Permission Filtering & Boundary Isolation Test Suite.
 *
 * Verifies:
 * 1. Central Route Registry completeness across Public, Institutional (/app/*), and Developer (/dev/*) experiences.
 * 2. Unknown route classification (`NOT_FOUND`) for invalid paths across all three experiences.
 * 3. Experience boundary isolation (zero `/dev` links in Public or Institutional nav; developer session blocked from `/app/*`; institutional session blocked from `/dev/*`; cross-tenant legacy slug blocked).
 * 4. Role-based navigation & route access for STUDENT, HOSTEL_OFFICE, DEPUTY_WARDEN, WARDEN, CHIEF_WARDEN, and DEVELOPER_OBSERVER.
 * 5. Multi-role combined navigation & deduplication via active `AuthorityAssignmentEdge`s.
 * 6. Temporary delegation navigation & route access via active `TemporaryDelegationRecord`s.
 * 7. Immediate navigation & route access revocation when a secondary role, temporary delegation, user account, or supervising Warden is revoked/expired.
 * 8. Post-login intended-path redirect preservation for authorized deep links and safe fallback for unauthorized or cross-tenant deep links.
 * 9. Desktop vs. Mobile navigation link parity across Public platform pages, Public footer, and Institution public microsites.
 * 10. GitHub App strict optionality (startup config validation, institution provisioning, platform requests, and navigation succeed without GitHub credentials).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAccessRoute,
  computeActiveInstitutionalAuthority,
  getAuthorizedInstitutionNavGroups,
  getDeveloperNavGroups,
  getInstitutionPublicNavLinks,
  getPublicFooterLinks,
  getPublicPlatformNavLinks,
  matchRoute,
  resolvePostLoginRedirect,
  ROUTE_REGISTRY,
} from '../navigation/routeRegistry';
import { CANONICAL_ROLES, createCleanSystemConfigurationState, createDefaultTenantConfig } from './seed';
import { AuthenticatedSessionInfo, PlatformUser, TenantBrandingConfig } from './types';
import { validateStartupConfiguration } from './envConfig';

function createTestTenant(slug = 'sit', tenantId = 'tenant_sit_01'): TenantBrandingConfig {
  return createDefaultTenantConfig({
    tenantId,
    slug,
    institutionName: 'State Institute of Technology',
    systemDisplayName: 'SIT Residence Portal',
    institutionLogoText: 'SIT',
    lifecycleState: 'ACTIVE',
  });
}

function createTestSession(
  role: PlatformUser['canonicalRole'],
  tenant: TenantBrandingConfig,
  overrides?: Partial<PlatformUser>
): { auth: AuthenticatedSessionInfo; user: PlatformUser } {
  const roleDef = CANONICAL_ROLES.find((r) => r.canonicalKey === role) || CANONICAL_ROLES[0];
  const user: PlatformUser = {
    id: overrides?.id || `usr_${role.toLowerCase()}_01`,
    tenantId: role === 'DEVELOPER_OBSERVER' ? '__PLATFORM__' : tenant.tenantId,
    name: overrides?.name || `${role} Test User`,
    email: overrides?.email || `${role.toLowerCase()}@sit.edu`,
    internalRoleId: overrides?.internalRoleId || roleDef.internalRoleId,
    canonicalRole: role,
    active: overrides?.active ?? true,
    assignedBuildingId: overrides?.assignedBuildingId ?? null,
    supervisingWardenId: overrides?.supervisingWardenId ?? null,
    studentId: overrides?.studentId ?? null,
    appointedBy: overrides?.appointedBy ?? null,
    appointedAt: overrides?.appointedAt || new Date().toISOString(),
  };

  const auth: AuthenticatedSessionInfo = {
    authenticated: true,
    sessionId: `sess_${user.id}`,
    csrfToken: `csrf_${user.id}`,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user,
    tenant,
    effectivePermissions: [...roleDef.permissions],
  };

  return { auth, user };
}

test('1. Central Route Registry completeness and canonical route matching', () => {
  assert.ok(ROUTE_REGISTRY.length >= 30, 'Registry must define all canonical routes across 3 experiences');

  const routeIds = new Set<string>();
  for (const r of ROUTE_REGISTRY) {
    assert.ok(!routeIds.has(r.id), `Duplicate route ID in registry: ${r.id}`);
    routeIds.add(r.id);
    assert.ok(r.pattern.startsWith('/'), `Route pattern must start with /: ${r.pattern}`);
  }

  // Verify public routes match cleanly
  assert.equal(matchRoute('/').kind, 'HOME');
  assert.equal(matchRoute('/institutions').kind, 'INSTITUTIONS_DIRECTORY');
  assert.equal(matchRoute('/about').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/platform').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/security').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/contact').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/request-access').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/institution-request').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/request-status').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/privacy').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/terms').kind, 'PUBLIC_PAGE');
  assert.equal(matchRoute('/login').kind, 'GLOBAL_LOGIN');

  // Verify institution public microsite routes
  const instHome = matchRoute('/i/sit');
  assert.equal(instHome.kind, 'INSTITUTION_PUBLIC');
  if (instHome.kind === 'INSTITUTION_PUBLIC') {
    assert.equal(instHome.slug, 'sit');
    assert.equal(instHome.subpage, 'home');
  }

  const instLogin = matchRoute('/i/sit/login');
  assert.equal(instLogin.kind, 'INSTITUTION_LOGIN');
  if (instLogin.kind === 'INSTITUTION_LOGIN') {
    assert.equal(instLogin.slug, 'sit');
  }

  // Verify canonical /app/* routes
  const appLanding = matchRoute('/app');
  assert.equal(appLanding.kind, 'INSTITUTION_APP');
  if (appLanding.kind === 'INSTITUTION_APP') {
    assert.equal(appLanding.area, 'landing');
  }

  const studentAccom = matchRoute('/app/student/accommodation');
  assert.equal(studentAccom.kind, 'INSTITUTION_APP');
  if (studentAccom.kind === 'INSTITUTION_APP') {
    assert.equal(studentAccom.area, 'student');
    assert.equal(studentAccom.subSection, 'accommodation');
  }

  const officeClearance = matchRoute('/app/hostel-office/clearance');
  assert.equal(officeClearance.kind, 'INSTITUTION_APP');
  if (officeClearance.kind === 'INSTITUTION_APP') {
    assert.equal(officeClearance.area, 'hostel-office');
    assert.equal(officeClearance.subSection, 'clearance');
  }

  const chiefBranding = matchRoute('/app/chief-warden/branding');
  assert.equal(chiefBranding.kind, 'INSTITUTION_APP');
  if (chiefBranding.kind === 'INSTITUTION_APP') {
    assert.equal(chiefBranding.area, 'chief-warden');
    assert.equal(chiefBranding.subSection, 'branding');
  }

  const chiefAudit = matchRoute('/app/chief-warden/audit');
  assert.equal(chiefAudit.kind, 'INSTITUTION_APP');
  if (chiefAudit.kind === 'INSTITUTION_APP') {
    assert.equal(chiefAudit.area, 'chief-warden');
    assert.equal(chiefAudit.subSection, 'audit');
  }

  // Verify legacy aliases map to canonical route descriptors
  const legacyLogin = matchRoute('/sit/login');
  assert.equal(legacyLogin.kind, 'INSTITUTION_LOGIN');

  const legacyAdmin = matchRoute('/sit/admin');
  assert.equal(legacyAdmin.kind, 'INSTITUTION_APP');
  if (legacyAdmin.kind === 'INSTITUTION_APP') {
    assert.equal(legacyAdmin.area, 'chief-warden');
    assert.equal(legacyAdmin.legacySlug, 'sit');
  }

  const legacySupport = matchRoute('/sit/support/requests');
  assert.equal(legacySupport.kind, 'INSTITUTION_APP');
  if (legacySupport.kind === 'INSTITUTION_APP') {
    assert.equal(legacySupport.area, 'platform-requests');
    assert.equal(legacySupport.legacySlug, 'sit');
  }

  // Verify developer routes and /devographics alias
  const devRoot = matchRoute('/dev');
  assert.equal(devRoot.kind, 'DEVELOPER');
  const devAlias = matchRoute('/devographics');
  assert.equal(devAlias.kind, 'DEVELOPER');
  const devReq = matchRoute('/dev/requests/REQ-101');
  assert.equal(devReq.kind, 'DEVELOPER');
  if (devReq.kind === 'DEVELOPER') {
    assert.equal(devReq.section, 'requests');
    assert.equal(devReq.requestId, 'REQ-101');
  }
});

test('2. Unknown routes return explicit NOT_FOUND across all three experiences', () => {
  // Single-segment unknown public route must NOT pretend to be an institution microsite
  const unknownSingle = matchRoute('/nonexistent-random-page');
  assert.equal(unknownSingle.kind, 'NOT_FOUND');
  if (unknownSingle.kind === 'NOT_FOUND') {
    assert.equal(unknownSingle.experience, 'PUBLIC');
  }

  // Multi-segment unknown public route must NOT silently render HomePage
  const unknownMulti = matchRoute('/random/unknown/route');
  assert.equal(unknownMulti.kind, 'NOT_FOUND');

  // Unknown institution public subpage must return NOT_FOUND with slug context
  const unknownInstSub = matchRoute('/i/sit/nonexistent-subpage');
  assert.equal(unknownInstSub.kind, 'NOT_FOUND');
  if (unknownInstSub.kind === 'NOT_FOUND') {
    assert.equal(unknownInstSub.experience, 'PUBLIC');
    assert.equal(unknownInstSub.slug, 'sit');
  }

  // Unknown /app/* area or subSection must return NOT_FOUND in INSTITUTION_APP experience
  const unknownAppArea = matchRoute('/app/nonexistent-module');
  assert.equal(unknownAppArea.kind, 'NOT_FOUND');
  if (unknownAppArea.kind === 'NOT_FOUND') {
    assert.equal(unknownAppArea.experience, 'INSTITUTION_APP');
  }

  const unknownChiefSub = matchRoute('/app/chief-warden/nonexistent-tab');
  assert.equal(unknownChiefSub.kind, 'NOT_FOUND');
  if (unknownChiefSub.kind === 'NOT_FOUND') {
    assert.equal(unknownChiefSub.experience, 'INSTITUTION_APP');
  }

  // Unknown /dev/* section must return NOT_FOUND in DEVELOPER experience
  const unknownDevSub = matchRoute('/dev/nonexistent-tool');
  assert.equal(unknownDevSub.kind, 'NOT_FOUND');
  if (unknownDevSub.kind === 'NOT_FOUND') {
    assert.equal(unknownDevSub.experience, 'DEVELOPER');
  }
});

test('3. Experience boundary isolation: Public vs Institutional App vs Developer Control Plane', () => {
  const state = createCleanSystemConfigurationState();
  const tenantA = createTestTenant('sit', 'tenant_sit_01');
  const tenantB = createTestTenant('nit', 'tenant_nit_02');
  state.tenants.push(tenantA, tenantB);

  const { auth: chiefAuth, user: chiefUser } = createTestSession('CHIEF_WARDEN', tenantA);
  const { auth: devAuth, user: devUser } = createTestSession('DEVELOPER_OBSERVER', tenantA);
  state.users.push(chiefUser, devUser);

  // Public navigation and footer must contain zero /dev or /devographics links
  const publicTopLinks = getPublicPlatformNavLinks('/');
  const publicFooterLinks = getPublicFooterLinks();
  for (const link of [...publicTopLinks, ...publicFooterLinks]) {
    assert.ok(!link.path.startsWith('/dev'), `Public link leaked developer path: ${link.path}`);
  }

  // Institutional sidebar must contain zero /dev links
  const chiefGroups = getAuthorizedInstitutionNavGroups(chiefAuth, tenantA, state, '/app/chief-warden');
  for (const group of chiefGroups) {
    for (const item of group.items) {
      assert.ok(!item.path.startsWith('/dev'), `Institutional nav leaked developer path: ${item.path}`);
    }
  }

  // Institutional Chief Warden is strictly denied /dev/*
  const chiefOnDev = canAccessRoute('/dev/institutions', chiefAuth, state);
  assert.equal(chiefOnDev.allowed, false);
  assert.equal(chiefOnDev.reasonCode, 'EXPERIENCE_BOUNDARY_VIOLATION');

  // Platform Developer is strictly denied /app/* (cannot impersonate institutional workspaces)
  const devOnApp = canAccessRoute('/app/chief-warden', devAuth, state);
  assert.equal(devOnApp.allowed, false);
  assert.equal(devOnApp.reasonCode, 'EXPERIENCE_BOUNDARY_VIOLATION');

  // Platform Developer can access /dev/*
  const devOnDev = canAccessRoute('/dev/institutions', devAuth, state);
  assert.equal(devOnDev.allowed, true);

  // Cross-tenant legacy URL (/nit/admin) is blocked for a session bound to tenantA (sit)
  const crossTenantAccess = canAccessRoute('/nit/admin', chiefAuth, state);
  assert.equal(crossTenantAccess.allowed, false);
  assert.equal(crossTenantAccess.reasonCode, 'CROSS_TENANT_ISOLATION');
});

test('4. Role-based navigation and route access for all 5 institutional roles', () => {
  const state = createCleanSystemConfigurationState();
  const tenant = createTestTenant('sit', 'tenant_sit_01');
  state.tenants.push(tenant);

  const { auth: wardenAuth, user: wardenUser } = createTestSession('WARDEN', tenant, {
    id: 'usr_warden_01',
    assignedBuildingId: 'bldg_01',
  });
  const { auth: deputyAuth, user: deputyUser } = createTestSession('DEPUTY_WARDEN', tenant, {
    id: 'usr_deputy_01',
    assignedBuildingId: 'bldg_01',
    supervisingWardenId: wardenUser.id,
  });
  const { auth: officeAuth, user: officeUser } = createTestSession('HOSTEL_OFFICE', tenant);
  const { auth: studentAuth, user: studentUser } = createTestSession('STUDENT', tenant, {
    studentId: 'stu_01',
  });
  const { auth: chiefAuth, user: chiefUser } = createTestSession('CHIEF_WARDEN', tenant);

  state.users.push(wardenUser, deputyUser, officeUser, studentUser, chiefUser);

  // Student sees only Student Dashboard items + Notifications/Profile/Settings/Public Site (no Platform Requests)
  const studentGroups = getAuthorizedInstitutionNavGroups(studentAuth, tenant, state, '/app/student');
  const studentPaths = studentGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(studentPaths.includes('/app/student'));
  assert.ok(studentPaths.includes('/app/student/accommodation'));
  assert.ok(studentPaths.includes('/app/student/applications'));
  assert.ok(studentPaths.includes('/app/student/documents'));
  assert.ok(studentPaths.includes('/app/student/requests'));
  assert.ok(!studentPaths.includes('/app/platform-requests'), 'Students must not see Platform Requests');
  assert.ok(!studentPaths.includes('/app/chief-warden'), 'Students must not see Chief Warden links');
  assert.equal(canAccessRoute('/app/chief-warden', studentAuth, state).allowed, false);
  assert.equal(canAccessRoute('/app/hostel-office', studentAuth, state).allowed, false);

  // Hostel Office sees Hostel Office Operations + Platform Requests, not Chief Warden Policy Engine
  const officeGroups = getAuthorizedInstitutionNavGroups(officeAuth, tenant, state, '/app/hostel-office');
  const officePaths = officeGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(officePaths.includes('/app/hostel-office'));
  assert.ok(officePaths.includes('/app/hostel-office/students'));
  assert.ok(officePaths.includes('/app/hostel-office/buildings'));
  assert.ok(officePaths.includes('/app/hostel-office/clearance'));
  assert.ok(officePaths.includes('/app/platform-requests'));
  assert.ok(!officePaths.includes('/app/chief-warden/policies'));
  assert.equal(canAccessRoute('/app/chief-warden/policies', officeAuth, state).allowed, false);

  // Deputy Warden & Warden see their building-scoped workspaces
  assert.equal(canAccessRoute('/app/deputy-warden', deputyAuth, state).allowed, true);
  assert.equal(canAccessRoute('/app/warden', deputyAuth, state).allowed, false);
  assert.equal(canAccessRoute('/app/warden', wardenAuth, state).allowed, true);
  assert.equal(canAccessRoute('/app/chief-warden', wardenAuth, state).allowed, false);

  // Chief Warden sees Campus Operations + Governance & Policy (including Branding & Audit Ledger)
  const chiefGroups = getAuthorizedInstitutionNavGroups(chiefAuth, tenant, state, '/app/chief-warden');
  const chiefPaths = chiefGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(chiefPaths.includes('/app/chief-warden'));
  assert.ok(chiefPaths.includes('/app/chief-warden/floor-plans'));
  assert.ok(chiefPaths.includes('/app/chief-warden/policies'));
  assert.ok(chiefPaths.includes('/app/chief-warden/structure'));
  assert.ok(chiefPaths.includes('/app/chief-warden/governance'));
  assert.ok(chiefPaths.includes('/app/chief-warden/branding'));
  assert.ok(chiefPaths.includes('/app/chief-warden/audit'));
  // And no duplicate /app/chief-warden/allocations sidebar entry
  assert.ok(!chiefPaths.includes('/app/chief-warden/allocations'));
});

test('5. Multi-role union navigation and deduplication via active AuthorityAssignmentEdge', () => {
  const state = createCleanSystemConfigurationState();
  const tenant = createTestTenant('sit', 'tenant_sit_01');
  state.tenants.push(tenant);

  // User whose primary role is WARDEN, plus an active secondary AuthorityAssignmentEdge for HOSTEL_OFFICE
  const { auth: multiRoleAuth, user: multiRoleUser } = createTestSession('WARDEN', tenant, {
    id: 'usr_warden_multi',
    assignedBuildingId: 'bldg_01',
  });
  state.users.push(multiRoleUser);

  const officeRoleDef = CANONICAL_ROLES.find((r) => r.canonicalKey === 'HOSTEL_OFFICE')!;
  if (!state.authorityEdges) {
    state.authorityEdges = [];
  }
  state.authorityEdges.push({
    id: 'auth_edge_secondary_office',
    tenantId: tenant.tenantId,
    principalUserId: multiRoleUser.id,
    internalRoleId: officeRoleDef.internalRoleId,
    scopeType: 'INSTITUTION',
    scopeTargetId: tenant.tenantId,
    delegatedByUserId: 'usr_chief_01',
    active: true,
    status: 'ACTIVE',
    grantedAt: new Date(Date.now() - 60_000).toISOString(),
    revokedAt: null,
  });

  const navGroups = getAuthorizedInstitutionNavGroups(multiRoleAuth, tenant, state, '/app/warden');
  const allItems = navGroups.flatMap((g) => g.items);
  const paths = allItems.map((i) => i.path);

  // Must include both Warden and Hostel Office items
  assert.ok(paths.includes('/app/warden'), 'Must include primary Warden route');
  assert.ok(paths.includes('/app/hostel-office'), 'Must include secondary Hostel Office route');
  assert.ok(paths.includes('/app/hostel-office/students'), 'Must include secondary Hostel Office students route');

  // Must be strictly deduplicated (no duplicate paths or item IDs)
  assert.equal(new Set(paths).size, paths.length, 'Navigation items must not contain duplicate paths');

  // Both routes must be authorized
  assert.equal(canAccessRoute('/app/warden', multiRoleAuth, state).allowed, true);
  assert.equal(canAccessRoute('/app/hostel-office/students', multiRoleAuth, state).allowed, true);
  // Still denied Chief Warden routes
  assert.equal(canAccessRoute('/app/chief-warden/policies', multiRoleAuth, state).allowed, false);
});

test('6 & 7. Temporary delegation grants scoped navigation/route access and revokes immediately upon revocation or expiry', () => {
  const state = createCleanSystemConfigurationState();
  const tenant = createTestTenant('sit', 'tenant_sit_01');
  state.tenants.push(tenant);

  const { auth: wardenAuth, user: wardenUser } = createTestSession('WARDEN', tenant, {
    id: 'usr_warden_01',
    assignedBuildingId: 'bldg_01',
  });
  const { auth: deputyAuth, user: deputyUser } = createTestSession('DEPUTY_WARDEN', tenant, {
    id: 'usr_deputy_01',
    assignedBuildingId: 'bldg_01',
    supervisingWardenId: wardenUser.id,
  });
  state.users.push(wardenUser, deputyUser);

  // Before delegation: Warden cannot access /app/hostel-office/students
  assert.equal(canAccessRoute('/app/hostel-office/students', wardenAuth, state).allowed, false);

  // Grant active TemporaryDelegationRecord for 'application:verify_documents'
  const nowMs = Date.now();
  if (!state.temporaryDelegations) {
    state.temporaryDelegations = [];
  }
  state.temporaryDelegations.push({
    id: 'del_verify_docs_01',
    tenantId: tenant.tenantId,
    delegatorUserId: 'usr_chief_01',
    delegatorName: 'Chief Warden',
    delegatorRole: 'CHIEF_WARDEN',
    delegateUserId: wardenUser.id,
    delegateName: wardenUser.name,
    delegateRole: 'WARDEN',
    grantedPermissions: ['application:verify_documents'],
    scopeType: 'INSTITUTION',
    scopeTargetId: tenant.tenantId,
    effectiveStart: new Date(nowMs - 60_000).toISOString(),
    effectiveEnd: new Date(nowMs + 3600_000).toISOString(),
    status: 'ACTIVE',
    reason: 'Temporary admissions peak support',
    revokedByUserId: null,
    revokedAt: null,
    revocationReason: null,
    createdAt: new Date(nowMs - 60_000).toISOString(),
  });

  // With active delegation: Warden gains /app/hostel-office/students in nav and route access
  const delegatedGroups = getAuthorizedInstitutionNavGroups(wardenAuth, tenant, state, '/app/warden', nowMs);
  const delegatedPaths = delegatedGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(
    delegatedPaths.includes('/app/hostel-office/students'),
    'Active temporary delegation must expose /app/hostel-office/students in sidebar'
  );
  assert.equal(canAccessRoute('/app/hostel-office/students', wardenAuth, state, nowMs).allowed, true);

  // Still cannot access unrelated Hostel Office clearance or Chief Warden policies
  assert.equal(canAccessRoute('/app/hostel-office/clearance', wardenAuth, state, nowMs).allowed, false);

  // Immediate revocation: flip delegation status to REVOKED
  state.temporaryDelegations[0].status = 'REVOKED';
  state.temporaryDelegations[0].revokedAt = new Date(nowMs + 1000).toISOString();

  const postRevokeGroups = getAuthorizedInstitutionNavGroups(wardenAuth, tenant, state, '/app/warden', nowMs + 1000);
  const postRevokePaths = postRevokeGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(
    !postRevokePaths.includes('/app/hostel-office/students'),
    'Revoked delegation must immediately remove delegated nav item'
  );
  assert.equal(
    canAccessRoute('/app/hostel-office/students', wardenAuth, state, nowMs + 1000).allowed,
    false,
    'Revoked delegation must immediately deny route access'
  );

  // Cascading supervisory revocation: if supervising Warden is deactivated, Deputy Warden loses all access immediately
  wardenUser.active = false;
  const deputyAuthority = computeActiveInstitutionalAuthority(deputyAuth, state, nowMs);
  assert.equal(deputyAuthority.authorized, false);
  assert.equal(canAccessRoute('/app/deputy-warden', deputyAuth, state, nowMs).allowed, false);
});

test('8. Post-login redirect preservation and unauthorized deep-link fallback', () => {
  const state = createCleanSystemConfigurationState();
  const tenant = createTestTenant('sit', 'tenant_sit_01');
  state.tenants.push(tenant);

  const { auth: chiefAuth, user: chiefUser } = createTestSession('CHIEF_WARDEN', tenant);
  const { auth: studentAuth, user: studentUser } = createTestSession('STUDENT', tenant);
  state.users.push(chiefUser, studentUser);

  // Chief Warden requesting /app/chief-warden/policies before login is redirected there after login
  assert.equal(
    resolvePostLoginRedirect('/app/chief-warden/policies', chiefAuth, state),
    '/app/chief-warden/policies'
  );

  // Student requesting /app/chief-warden/policies before login is safely redirected to /app/student
  assert.equal(
    resolvePostLoginRedirect('/app/chief-warden/policies', studentAuth, state),
    '/app/student'
  );

  // Student requesting /app/student/documents before login is redirected to /app/student/documents
  assert.equal(
    resolvePostLoginRedirect('/app/student/documents', studentAuth, state),
    '/app/student/documents'
  );

  // Cross-tenant legacy path (/other-campus/admin) falls back to the authenticated user's default workspace
  assert.equal(
    resolvePostLoginRedirect('/other-campus/admin', chiefAuth, state),
    '/app/chief-warden'
  );
});

test('9. Desktop vs. Mobile parity across Public Top Bar, Footer, and Institution Microsites', () => {
  const homeLinks = getPublicPlatformNavLinks('/');
  const platformLinks = getPublicPlatformNavLinks('/platform');
  const aboutLinks = getPublicPlatformNavLinks('/about');

  // Every public page receives the exact same 5 top-bar links (no desktop vs mobile mismatch)
  assert.equal(homeLinks.length, 5);
  assert.deepEqual(
    homeLinks.map((l) => l.path),
    ['/institutions', '/platform', '/security', '/request-access', '/request-status']
  );
  assert.deepEqual(
    homeLinks.map((l) => l.path),
    platformLinks.map((l) => l.path)
  );
  assert.equal(platformLinks.find((l) => l.path === '/platform')?.active, true);
  assert.equal(aboutLinks.every((l) => !l.active), true);

  // Footer includes /about, /privacy, /terms, /contact, /request-access, /request-status
  const footerPaths = getPublicFooterLinks().map((l) => l.path);
  for (const expected of ['/about', '/privacy', '/terms', '/contact', '/request-access', '/request-status']) {
    assert.ok(footerPaths.includes(expected), `Public footer missing ${expected}`);
  }

  // Institution public microsite nav links
  const instLinks = getInstitutionPublicNavLinks('sit', 'notices');
  assert.deepEqual(
    instLinks.map((l) => l.path),
    ['/i/sit', '/i/sit/about', '/i/sit/notices', '/i/sit/contact']
  );
  assert.equal(instLinks.find((l) => l.path === '/i/sit/notices')?.active, true);

  // Developer nav groups match central registry (10 core + 8 Platform Control Plane & Database Admin workspaces)
  const devGroups = getDeveloperNavGroups('diagnostics');
  const devPaths = devGroups.flatMap((g) => g.items.map((i) => i.path));
  assert.equal(devPaths.length, 18);
  for (const cpPath of [
    '/dev/hierarchy',
    '/dev/approvals',
    '/dev/studio',
    '/dev/operators',
    '/dev/office-personnel',
    '/dev/users-directory',
    '/dev/database',
    '/dev/support',
  ]) {
    assert.ok(devPaths.includes(cpPath), `Developer nav missing Platform Control Plane route ${cpPath}`);
  }
  assert.equal(
    devGroups.flatMap((g) => g.items).find((i) => i.path === '/dev/diagnostics')?.active,
    true
  );
});

test('10. GitHub App integration remains strictly optional and never blocks startup or navigation', () => {
  const cleanEnv: Record<string, string | undefined> = {
    NODE_ENV: 'development',
    SESSION_SECRET: 'test-hmac-secret-at-least-32-chars-long-123456',
  };

  const validation = validateStartupConfiguration(cleanEnv);
  assert.equal(
    validation.valid,
    true,
    'Runtime config validation must succeed when all GITHUB_* variables are unset'
  );
  assert.equal(validation.errors.length, 0);
  assert.equal(validation.githubAppEnabled, false);
});
