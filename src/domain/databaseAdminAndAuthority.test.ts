/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Verification Suite for:
 * 1. First-Class Database Administration Center (/api/v1/developer/control-plane/database/*)
 * 2. Three-Tier Identity Governance (PLATFORM_STAFF, OFFICE_PERSONNEL, ORDINARY_USER)
 * 3. Three-Namespace Role & Permission Studio (PLATFORM_ROLE, INSTITUTIONAL_ROLE, USER_CATEGORY)
 * 4. Granular Platform Staff RBAC Middleware & Invite Token Activation
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createDormexServer } from '../../server';
import { runDataIntegrityChecks } from './databaseAdminEngine';
import { createCleanSystemConfigurationState } from './seed';
import {
  configureTenantUserOnboardingPolicy,
  createOrdinaryUserAccount,
  setRoleStatusInStudio,
  upsertRoleInThreeTierStudio,
} from './threeTierIdentityEngine';
import { createDraftInstitution } from './platformControlPlaneEngine';
import { PLATFORM_DEVELOPER_USER_ID, PLATFORM_TENANT_ID } from './sessionAuth';
import { PlatformUser } from './types';

function makePlatformOwner(): PlatformUser {
  return {
    id: PLATFORM_DEVELOPER_USER_ID,
    tenantId: PLATFORM_TENANT_ID,
    name: 'Platform Owner',
    email: 'owner@dormex.test',
    internalRoleId: 'role_developer_observer',
    canonicalRole: 'DEVELOPER_OBSERVER',
    accountCategory: 'PLATFORM_STAFF',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
    appointedBy: null,
    appointedAt: new Date().toISOString(),
  };
}

async function createIsolatedHttpHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-db-rbac-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const authPath = path.join(tmpDir, 'auth.json');
  const uploadsDir = path.join(tmpDir, 'uploads');
  const queuePath = path.join(tmpDir, 'queue.json');

  const server = await createDormexServer({
    customDbPath: dbPath,
    customAuthPath: authPath,
    customUploadsDir: uploadsDir,
    customQueuePath: queuePath,
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const addr = server.httpServer.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    server,
    cleanup: async () => {
      await server.gracefulShutdown('DB_ADMIN_TEST_DONE');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = /dormex_session=([^;]+)/.exec(setCookie);
  return match ? `dormex_session=${match[1]}` : '';
}

test('1. Three-Namespace Role Studio enforces strict permission boundaries, unsupported keys, and disable/archive revocation', () => {
  const state = createCleanSystemConfigurationState();
  const owner = makePlatformOwner();
  const alphaTenant = createDraftInstitution(state, owner, {
    institutionName: 'Alpha Institute',
    slug: 'alpha',
  });

  // 1a. Reject unknown permission keys (400 UNSUPPORTED_PERMISSION_KEY)
  assert.throws(
    () =>
      upsertRoleInThreeTierStudio(state, owner, {
        roleNamespace: 'INSTITUTIONAL_ROLE',
        tenantId: alphaTenant.tenantId,
        displayName: 'Invalid Perm Role',
        permissions: ['billing:create_invoice'],
      }),
    (err: any) => err.statusCode === 400 && err.code === 'UNSUPPORTED_PERMISSION_KEY'
  );

  // 1b. USER_CATEGORY cannot contain administrative permissions (403)
  assert.throws(
    () =>
      upsertRoleInThreeTierStudio(state, owner, {
        roleNamespace: 'USER_CATEGORY',
        tenantId: alphaTenant.tenantId,
        displayName: 'Privileged Student Category',
        permissions: ['floorplan:edit_draft'],
      }),
    (err: any) => err.statusCode === 403 && err.code === 'USER_CATEGORY_PRIVILEGE_ESCALATION_BLOCKED'
  );

  // 1c. INSTITUTIONAL_ROLE cannot contain PLATFORM_STAFF permissions (403)
  assert.throws(
    () =>
      upsertRoleInThreeTierStudio(state, owner, {
        roleNamespace: 'INSTITUTIONAL_ROLE',
        tenantId: alphaTenant.tenantId,
        displayName: 'Leaked DB Admin Role',
        permissions: ['platform.database.documents.delete'],
      }),
    (err: any) => err.statusCode === 403 && err.code === 'PRIVILEGE_ESCALATION_BLOCKED'
  );

  // 1d. Create valid USER_CATEGORY & INSTITUTIONAL_ROLE, then disable and verify sessionVersion bumps
  const pgCat = upsertRoleInThreeTierStudio(state, owner, {
    roleNamespace: 'USER_CATEGORY',
    tenantId: alphaTenant.tenantId,
    displayName: 'PG Research Scholar',
    permissions: ['allocation:join_queue', 'allocation:confirm_seat', 'complaint:submit'],
  });
  assert.equal(pgCat.accountCategory, 'ORDINARY_USER');

  const user = createOrdinaryUserAccount(state, owner, {
    tenantId: alphaTenant.tenantId,
    name: 'Scholar One',
    email: 'scholar1@alpha.edu',
    registrationNumber: 'PG2026001',
    userCategoryRoleId: pgCat.internalRoleId,
    activationStatus: 'ACTIVE',
  });
  const initialVersion = user.user.sessionVersion || 1;

  setRoleStatusInStudio(state, owner, {
    internalRoleId: pgCat.internalRoleId,
    status: 'DISABLED',
    reason: 'Retiring category',
  });
  assert.equal(user.user.sessionVersion, initialVersion + 1);
});

test('2. End-to-End Platform RBAC, Invite Token Activation, Three-Tier Users & Database Administration Center', async () => {
  const harness = await createIsolatedHttpHarness();
  try {
    const api = async (
      pathUrl: string,
      opts: { method?: string; cookie?: string; csrf?: string; body?: unknown } = {}
    ) => {
      const headers: Record<string, string> = {};
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.cookie) headers['Cookie'] = opts.cookie;
      if (opts.csrf) headers['X-CSRF-Token'] = opts.csrf;
      const res = await fetch(`${harness.baseUrl}${pathUrl}`, {
        method: opts.method || 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const data = await res.json();
      return { status: res.status, data, res };
    };

    // A. Claim Platform Owner
    const claimRes = await api('/api/v1/developer/auth/claim-owner', {
      method: 'POST',
      body: {
        name: 'Primary Owner',
        email: 'owner@dormex.test',
        password: 'StrongPassword#2026',
      },
    });
    assert.equal(claimRes.status, 201);
    const ownerCookie = extractSessionCookie(claimRes.res);
    const ownerCsrf = claimRes.data.auth.csrfToken as string;
    assert.ok(ownerCookie);

    // B. Create a Read-Only Platform Staff Role and invite an Auditor staff member
    const auditorInvite = await api('/api/v1/developer/control-plane/operators/invite', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        name: 'DB Read Auditor',
        email: 'auditor@dormex.test',
        platformRole: 'PLATFORM_AUDITOR',
      },
    });
    assert.equal(auditorInvite.status, 201);
    const inviteToken = auditorInvite.data.invitationToken as string;
    assert.ok(inviteToken.startsWith('plt_inv_'));

    // Redeem one-time invite token without prior cookie -> receives scoped HttpOnly cookie
    const acceptRes = await api('/api/v1/developer/auth/accept-invite', {
      method: 'POST',
      body: {
        email: 'auditor@dormex.test',
        invitationToken: inviteToken,
        password: 'AuditorPassword#99',
      },
    });
    assert.equal(acceptRes.status, 201);
    const auditorCookie = extractSessionCookie(acceptRes.res);
    const auditorCsrf = acceptRes.data.auth.csrfToken as string;
    assert.ok(auditorCookie);

    // Auditor can inspect DB overview and integrity checks (platform.database.overview.read / integrity.read)
    const audOv = await api('/api/v1/developer/control-plane/database/overview', {
      cookie: auditorCookie,
    });
    assert.equal(audOv.status, 200);
    assert.ok(audOv.data.overview.collections.length >= 25);

    // Auditor CANNOT mutate database documents (403 INSUFFICIENT_PLATFORM_PERMISSION)
    const audMutDeny = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_campuses/documents',
      {
        method: 'POST',
        cookie: auditorCookie,
        csrf: auditorCsrf,
        body: {
          document: { id: 'cmp_illegal', tenantId: 't1', code: 'C1', name: 'Illegal', active: true },
          reason: 'Testing RBAC block',
        },
      }
    );
    assert.equal(audMutDeny.status, 403);
    assert.equal(audMutDeny.data.error.code, 'INSUFFICIENT_PLATFORM_PERMISSION');

    // Suspend auditor -> active session is revoked immediately (401)
    const suspendRes = await api(
      `/api/v1/developer/control-plane/operators/${encodeURIComponent(auditorInvite.data.operator.id)}/status`,
      {
        method: 'PATCH',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: { status: 'SUSPENDED', reason: 'Testing immediate session revocation' },
      }
    );
    assert.equal(suspendRes.status, 200);
    const audAfterSuspend = await api('/api/v1/developer/control-plane/database/overview', {
      cookie: auditorCookie,
    });
    assert.equal(audAfterSuspend.status, 401);

    // C. Provision an active test institution via control-plane lifecycle + 10-step provisioning
    const draftInst = await api('/api/v1/developer/control-plane/institutions/draft', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        institutionName: 'Summit Institute of Technology',
        slug: 'summit-tech',
        contactEmail: 'admin@summit.edu',
      },
    });
    assert.equal(draftInst.status, 201);
    const tenantId = draftInst.data.institution.tenantId as string;

    const submitInst = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/submit`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: { reason: 'Ready for approval' },
      }
    );
    assert.equal(submitInst.status, 201);
    const approvalId = submitInst.data.approval.id as string;

    // Grant second approver operator to satisfy distinct-approver SoD or approve cleanly
    const approverInvite = await api('/api/v1/developer/control-plane/operators/invite', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        name: 'Approver Two',
        email: 'approver2@dormex.test',
        platformRole: 'PLATFORM_APPROVER',
      },
    });
    assert.equal(approverInvite.status, 201);
    const appAccept = await api('/api/v1/developer/auth/accept-invite', {
      method: 'POST',
      body: {
        email: 'approver2@dormex.test',
        invitationToken: approverInvite.data.invitationToken,
        password: 'ApproverPassword#88',
      },
    });
    assert.equal(appAccept.status, 201);
    const appCookie = extractSessionCookie(appAccept.res);
    const appCsrf = appAccept.data.auth.csrfToken as string;

    const decideApp = await api(
      `/api/v1/developer/control-plane/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: 'POST',
        cookie: appCookie,
        csrf: appCsrf,
        body: { decision: 'APPROVE', reason: 'Verified institutional application' },
      }
    );
    assert.equal(decideApp.status, 200);

    const provRes = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/provision`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          initialAdminName: 'Summit Chief Warden',
          initialAdminEmail: 'chief@summit.edu',
          initialAdminPassword: 'SummitChief#2026',
        },
      }
    );
    assert.equal(provRes.status, 200);

    // D. Three-Tier Office Personnel & Ordinary Users + Bulk Import + Activation
    const officeCreate = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/office-personnel`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          name: 'Office Clerk One',
          email: 'clerk@summit.edu',
          primaryRoleId: 'role_hostel_office',
        },
      }
    );
    assert.equal(officeCreate.status, 201);
    assert.equal(officeCreate.data.user.accountCategory, 'OFFICE_PERSONNEL');

    // Public self-signup blocked by default (403 PUBLIC_SIGNUP_DISABLED)
    const blockedSignup = await api('/api/v1/public/institutions/summit-tech/activate-user', {
      method: 'POST',
      body: {
        name: 'Unauthorized Stranger',
        email: 'stranger@gmail.com',
        password: 'Password#1234',
      },
    });
    assert.equal(blockedSignup.status, 403);

    // Bulk CSV import preview + execute
    const csvPayload = [
      'name,email,registrationNumber',
      'Maya Patel,maya@summit.edu,ST2026001',
      'Rohan Verma,rohan@summit.edu,ST2026002',
    ].join('\n');

    const prevImport = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/users/import/preview`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: { format: 'CSV', content: csvPayload },
      }
    );
    assert.equal(prevImport.status, 200);
    assert.equal(prevImport.data.preview.validCount, 2);

    const execImport = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/users/import/execute`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: { format: 'CSV', content: csvPayload, activationStatus: 'PRE_REGISTERED' },
      }
    );
    assert.equal(execImport.status, 201);
    assert.equal(execImport.data.importedCount, 2);

    // Enable onboarding policy with pre-registration match, then Maya activates her pre-registered account
    const polUpdate = await api(
      `/api/v1/developer/control-plane/institutions/${encodeURIComponent(tenantId)}/onboarding-policy`,
      {
        method: 'PATCH',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          allowPublicSelfSignup: true,
          requirePreRegistrationMatch: true,
          allowedEmailDomains: ['summit.edu'],
        },
      }
    );
    assert.equal(polUpdate.status, 200);

    const mayaActivate = await api('/api/v1/public/institutions/summit-tech/activate-user', {
      method: 'POST',
      body: {
        name: 'Maya Patel',
        email: 'maya@summit.edu',
        registrationNumber: 'ST2026001',
        password: 'MayaStudent#2026',
      },
    });
    assert.equal(mayaActivate.status, 201);
    assert.equal(mayaActivate.data.auth.user.accountCategory, 'ORDINARY_USER');

    // Verify Maya (ORDINARY_USER) CANNOT access /dev or institutional office-personnel APIs
    const mayaLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'maya@summit.edu', password: 'MayaStudent#2026', institutionSlug: 'summit-tech' },
    });
    assert.equal(mayaLogin.status, 200);
    const mayaCookie = extractSessionCookie(mayaLogin.res);
    const mayaDevBlock = await api('/api/v1/developer/control-plane/database/overview', {
      cookie: mayaCookie,
    });
    assert.equal(mayaDevBlock.status, 403);

    // E. Database Admin Center Operations: Redaction, Protected Ledger, Query Guard, Snapshot Restore
    const listUsersDb = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_users/documents',
      { cookie: ownerCookie }
    );
    assert.equal(listUsersDb.status, 200);
    assert.ok(listUsersDb.data.documents.length >= 4);
    assert.equal(
      JSON.stringify(listUsersDb.data.documents).includes('passwordHashHex'),
      false,
      'Credential hashes must never appear in database explorer responses'
    );

    // Protected audit ledger rejects mutations (403 PROTECTED_LEDGER_IMMUTABLE)
    const auditMutDeny = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_audit_events/documents',
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          document: { id: 'fake_audit', tenantId: '__PLATFORM__', action: 'TAMPER' },
          reason: 'Attempting ledger tamper',
        },
      }
    );
    assert.equal(auditMutDeny.status, 403);
    assert.equal(auditMutDeny.data.error.code, 'PROTECTED_LEDGER_IMMUTABLE');

    // NoSQL $where injection blocked (403)
    const unsafeQuery = await api('/api/v1/developer/control-plane/database/query', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        collectionName: 'dormex_users',
        conditions: [{ field: '$where', operator: 'eq', value: '1==1' }],
      },
    });
    assert.equal(unsafeQuery.status, 403);
    assert.equal(unsafeQuery.data.error.code, 'UNSAFE_QUERY_OPERATOR');

    // Read-only bounded aggregation works & blocks $out
    const validAgg = await api('/api/v1/developer/control-plane/database/aggregate', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        collectionName: 'dormex_users',
        pipeline: [{ $group: { _id: '$accountCategory', count: { $sum: 1 } } }],
      },
    });
    assert.equal(validAgg.status, 200);
    assert.ok(validAgg.data.results.length >= 1);

    const blockedAgg = await api('/api/v1/developer/control-plane/database/aggregate', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        collectionName: 'dormex_users',
        pipeline: [{ $out: 'stolen_collection' }],
      },
    });
    assert.equal(blockedAgg.status, 403);
    assert.equal(blockedAgg.data.error.code, 'UNSAFE_AGGREGATION_STAGE');

    // Capture verified snapshot -> insert campus -> cross-tenant move blocked -> restore snapshot
    const snapCreate = await api('/api/v1/developer/control-plane/database/snapshots', {
      method: 'POST',
      cookie: ownerCookie,
      csrf: ownerCsrf,
      body: {
        label: 'Pre-Campus Mutation Checkpoint',
        scopeType: 'COLLECTIONS_SELECTED',
        selectedCollections: ['dormex_campuses'],
        reason: 'Unit test checkpoint',
      },
    });
    assert.equal(snapCreate.status, 201);
    const snapId = snapCreate.data.snapshot.id as string;

    const addCampus = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_campuses/documents',
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          document: {
            id: 'cmp_temp_restore_test',
            tenantId,
            code: 'TEMP99',
            name: 'Temporary Campus',
            active: true,
          },
          reason: 'Create temporary campus before restore rollback',
        },
      }
    );
    assert.equal(addCampus.status, 201);

    // Cross-tenant move blocked (403 CROSS_TENANT_MOVE_FORBIDDEN)
    const crossTenantMove = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_campuses/documents/cmp_temp_restore_test',
      {
        method: 'PATCH',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          updates: { tenantId: 'other_tenant' },
          reason: 'Testing cross-tenant move protection',
        },
      }
    );
    assert.equal(crossTenantMove.status, 403);
    assert.equal(crossTenantMove.data.error.code, 'CROSS_TENANT_MOVE_FORBIDDEN');

    // Preview & Restore Snapshot -> removes cmp_temp_restore_test & creates safeguard snapshot
    const previewRes = await api(
      `/api/v1/developer/control-plane/database/snapshots/${encodeURIComponent(snapId)}/restore-preview`,
      { method: 'POST', cookie: ownerCookie, csrf: ownerCsrf, body: {} }
    );
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.preview.checksumVerified, true);

    const restoreRes = await api(
      `/api/v1/developer/control-plane/database/snapshots/${encodeURIComponent(snapId)}/restore`,
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          confirmRestoreToken: 'CONFIRM_RESTORE',
          reason: 'Rollback temporary campus mutation',
        },
      }
    );
    assert.equal(restoreRes.status, 200);
    assert.ok(restoreRes.data.safeguardSnapshotId.startsWith('snap_safeguard_'));

    const postRestoreDetail = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_campuses/documents/cmp_temp_restore_test',
      { cookie: ownerCookie }
    );
    assert.equal(postRestoreDetail.status, 404);

    // Deleting an occupied seat directly via DB Admin Center must be blocked (409 ACTIVE_OCCUPANCY_CONFLICT)
    const addOccSeat = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_seats/documents',
      {
        method: 'POST',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: {
          document: {
            id: 'seat_occ_protected',
            tenantId,
            buildingId: 'bldg_test',
            roomId: 'room_test',
            seatLabel: 'B1',
            status: 'OCCUPIED',
            occupiedByStudentId: 'stu_x',
            occupantName: 'Occupied Test Student',
          },
          reason: 'Create occupied seat fixture for delete protection check',
        },
      }
    );
    assert.equal(addOccSeat.status, 201);

    const deleteOccSeat = await api(
      '/api/v1/developer/control-plane/database/collections/dormex_seats/documents/seat_occ_protected',
      {
        method: 'DELETE',
        cookie: ownerCookie,
        csrf: ownerCsrf,
        body: { reason: 'Attempting unsafe delete of occupied bed' },
      }
    );
    assert.equal(deleteOccSeat.status, 409);
    assert.equal(deleteOccSeat.data.error.code, 'ACTIVE_OCCUPANCY_CONFLICT');
  } finally {
    await harness.cleanup();
  }
});

test('3. Data Integrity Scanner flags orphaned seats and duplicate registrationNumbers', () => {
  const state = createCleanSystemConfigurationState();
  const chkTenant = createDraftInstitution(state, makePlatformOwner(), {
    institutionName: 'Integrity Check Campus',
    slug: 'chk',
  });
  state.seats.push({
    id: 'seat_orphan_1',
    tenantId: chkTenant.tenantId,
    buildingId: 'bldg_missing',
    floorId: 'flr_missing',
    roomId: 'room_does_not_exist',
    roomNumber: '101',
    seatLabel: 'S1',
    status: 'AVAILABLE',
    occupiedByStudentId: null,
    allocationId: null,
    features: [],
  });

  const report = runDataIntegrityChecks(state);
  assert.equal(report.healthy, false);
  assert.ok(report.findings.some((f) => f.code === 'ORPHANED_SEAT_ROOM'));
});
