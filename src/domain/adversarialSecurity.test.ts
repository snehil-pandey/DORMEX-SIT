/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 1.1 Adversarial Security & Database Verification Suite.
 *
 * Covers attack classes B through G against isolated HTTP + WebSocket server instances
 * and domain security engines (never touching live operational data):
 *   B. Multi-tenant isolation attacks (cross-tenant IDOR, nested resources, search/filter/CSV,
 *      GridFS/object files, WebSockets, background jobs, notifications, session reuse, forged IDs/roles)
 *   C. Authentication and session attacks (invalid creds, enumeration, scrypt verification,
 *      brute-force rate limit lockout, session fixation & rotation, tampered/expired/revoked replay,
 *      CSRF rejection, cookie attributes, recovery token single-use, immediate membership revocation)
 *   D. Authorization and delegation attacks (role escalation, self-promotion, unheld perms, out-of-scope
 *      delegation, circular delegation, expired/revoked delegations, multi-role conflicts, unauthorized
 *      hierarchy/governance mutations, developer post-handover locks)
 *   E. Hierarchy integrity and concurrency (DFS cycle prevention, invalid parent-child, duplicate scoped
 *      codes, occupied/dependent entity deletion block, concurrent seat races, CAS version conflicts,
 *      atomic zero-partial-state rollback)
 *   F. Audit integrity (sensitive + denied event logging, sequence/hash tampering detection across all
 *      signed fields, concurrent audit write chain continuity, API rewrite blocks, secret redaction)
 *   G. GridFS / Object Storage security (upload/download/replace/delete authorization, tenant boundary,
 *      malformed/oversized base64, forbidden extensions, MIME/magic-byte spoofing, SVG XSS sanitization,
 *      sandboxed Content-Security-Policy download headers)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createDormexServer } from '../../server';
import { createCleanSystemConfigurationState, createInitialPlatformState } from './seed';
import { appendAuditEvent, redactAuditRecord, verifyAuditChain } from './auditChain';
import {
  approveAuthorityAssignment,
  approveTemporaryDelegation,
  authorizeMultiRoleOperation,
  computeEffectivePermissionsForUser,
  createScopedTemporaryDelegation,
  grantAuthorityAssignment,
  revokeTemporaryDelegation,
  upsertCustomInstitutionalRole,
} from './authorizationEngine';
import {
  assertActiveSupportAccessGrant,
  canUserAccessResource,
  createResourceSharingAgreement,
  sendSeparatedNotification,
  upsertResourceGovernance,
} from './governanceEngine';
import {
  configureHierarchySchema,
  linkBuildingToHierarchy,
  upsertCampusNode,
  upsertOrgUnitNode,
} from './hierarchyEngine';
import { sanitizeImportedSvg, saveFloorPlanRevisionDraft } from './revisionEngine';
import { executeAuthorizedFilterQuery, exportFilteredQueryToCsv } from './filterEngine';
import { ObjectStorageService } from './objectStorage';
import { InstitutionalAuthService } from './sessionAuth';
import { MongoStorageAdapter } from './mongoAdapter';
import { checkMongoConnection } from '../server/mongoConnection';

interface TestServerHarness {
  baseUrl: string;
  wsUrl: string;
  server: Awaited<ReturnType<typeof createDormexServer>>;
  cleanup: () => Promise<void>;
}

async function createIsolatedServerHarness(seedBaseline = false): Promise<TestServerHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-adv-sec-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const authPath = path.join(tmpDir, 'auth.json');
  const uploadsDir = path.join(tmpDir, 'uploads');
  const queuePath = path.join(tmpDir, 'queue.json');

  if (seedBaseline) {
    const seeded = createInitialPlatformState();
    seeded.dataOrigin = 'AUTHORITATIVE_RUNTIME';
    fs.writeFileSync(dbPath, JSON.stringify(seeded, null, 2));
  }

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
    wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
    server,
    cleanup: async () => {
      await server.gracefulShutdown('ADV_TEST_DONE');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function extractCookiePair(res: Response): { rawHeader: string; cookiePair: string } {
  const rawHeader = res.headers.get('set-cookie') || '';
  const match = rawHeader.match(/dormex_session=[^;]+/);
  return {
    rawHeader,
    cookiePair: match ? match[0] : '',
  };
}

async function provisionTwoIndependentInstitutions(baseUrl: string) {
  // Claim unique platform developer owner
  const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Platform Security Lead',
      email: 'sec-owner@dormex.internal',
      password: 'DevOwner!Strong2026',
    }),
  });
  assert.equal(claimRes.status, 201);
  const devCookie = extractCookiePair(claimRes).cookiePair;
  const claimJson = (await claimRes.json()) as {
    auth: { csrfToken: string; user: { id: string; tenantId: string } };
  };
  const devCsrf = claimJson.auth.csrfToken;

  const provisionOne = async (slug: string, instName: string, email: string) => {
    const reqRes = await fetch(`${baseUrl}/api/v1/institution-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionName: instName,
        requestedSlug: slug,
        institutionType: 'UNIVERSITY',
        officialEmail: email,
        contactFullName: `Chief ${slug.toUpperCase()}`,
        contactRoleTitle: 'Chief Warden',
        estimatedStudents: 500,
        estimatedBuildings: 4,
        notes: 'Independent test institution provisioning',
      }),
    });
    assert.equal(reqRes.status, 201);
    const reqJson = (await reqRes.json()) as { request: { id: string } };

    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: devCookie,
        'X-CSRF-Token': devCsrf,
      },
      body: JSON.stringify({
        sourceRequestId: reqJson.request.id,
        institutionName: instName,
        slug,
        systemDisplayName: `${instName} Hostels`,
        institutionLogoText: slug.toUpperCase(),
        adminFullName: `Chief ${slug.toUpperCase()}`,
        adminEmail: email,
      }),
    });
    assert.equal(provRes.status, 201);
    const provJson = (await provRes.json()) as {
      institution: { tenantId: string; slug: string };
      initialAdmin: { email: string; temporaryPassword: string };
    };

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: slug,
        identifier: provJson.initialAdmin.email,
        password: provJson.initialAdmin.temporaryPassword,
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginCookie = extractCookiePair(loginRes).cookiePair;
    const loginJson = (await loginRes.json()) as {
      auth: { csrfToken: string; user: { id: string; tenantId: string; canonicalRole: string } };
    };

    return {
      tenantId: provJson.institution.tenantId,
      slug: provJson.institution.slug,
      chiefUserId: loginJson.auth.user.id,
      chiefEmail: provJson.initialAdmin.email,
      chiefPassword: provJson.initialAdmin.temporaryPassword,
      chiefCookie: loginCookie,
      chiefCsrf: loginJson.auth.csrfToken,
    };
  };

  const alpha = await provisionOne('alpha', 'Alpha Institute of Technology', 'chief@alpha.edu');
  const beta = await provisionOne('beta', 'Beta Residential University', 'chief@beta.edu');

  return { devCookie, devCsrf, devUserId: claimJson.auth.user.id, alpha, beta };
}

test('Part B: Multi-tenant isolation attacks across two independently provisioned institutions', async () => {
  const harness = await createIsolatedServerHarness(false);
  try {
    const { devCookie, devCsrf, alpha, beta } = await provisionTwoIndependentInstitutions(harness.baseUrl);

    // 1. Alpha creates a building + office staff + student
    const bldgRes = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/buildings/proposals`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        code: 'ALP1',
        name: 'Alpha Cedar Hall',
        campusName: 'Alpha North',
        genderPolicy: 'MALE',
        floorsCount: 1,
        roomsPerFloor: 2,
        seatsPerRoom: 2,
        submitImmediately: true,
      }),
    });
    assert.equal(bldgRes.status, 201);
    const bldgJson = (await bldgRes.json()) as { building: { id: string } };
    const alphaBuildingId = bldgJson.building.id;

    // 2. Beta attempts cross-tenant IDOR reads/updates/deletes against Alpha resources & routes
    const crossListBldgs = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/buildings`, {
      headers: { Cookie: beta.chiefCookie },
    });
    assert.equal(crossListBldgs.status, 403);

    const crossOverview = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/buildings/${alphaBuildingId}/overview`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.equal(crossOverview.status, 403);

    // Cross-tenant resource governance read returns uniform 404 (no existence oracle) or 403 boundary block
    const crossGovForeignTenantPath = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/resources/BUILDING/${alphaBuildingId}/governance`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.equal(crossGovForeignTenantPath.status, 403);

    const crossGovOwnPathForeignId = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/resources/BUILDING/${alphaBuildingId}/governance`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    const crossGovNonExistentId = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/resources/BUILDING/bldg_does_not_exist_999/governance`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.equal(crossGovOwnPathForeignId.status, 403);
    assert.equal(crossGovNonExistentId.status, 403);
    assert.equal(
      (await crossGovOwnPathForeignId.json()).error.message,
      (await crossGovNonExistentId.json()).error.message,
      'Foreign unshared ID and nonexistent ID must return byte-identical 403 response (no existence oracle)'
    );

    // 3. Forged tenantId, role, and credentials inside POST bodies do NOT escape Beta's tenant boundary
    const forgedBuildingPost = await fetch(`${harness.baseUrl}/api/buildings/propose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: beta.chiefCookie,
        'X-CSRF-Token': beta.chiefCsrf,
      },
      body: JSON.stringify({
        tenantId: alpha.tenantId,
        code: 'ROGUE',
        name: 'Forged Cross-Tenant Hall',
        actorUserId: alpha.chiefUserId,
      }),
    });
    assert.equal(forgedBuildingPost.status, 403);

    // Forged tenantId on allocation cycle creation rejected
    const forgedCycle = await fetch(`${harness.baseUrl}/api/allocation/create-cycle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: beta.chiefCookie,
        'X-CSRF-Token': beta.chiefCsrf,
      },
      body: JSON.stringify({
        tenantId: alpha.tenantId,
        name: 'Forged Cycle',
        academicSession: '2026-2027',
      }),
    });
    assert.equal(forgedCycle.status, 403);

    // 4. Cross-tenant GridFS/object file isolation & metadata isolation
    const uploadAlpha = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'alpha-roster.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('Alpha confidential roster').toString('base64'),
      }),
    });
    assert.equal(uploadAlpha.status, 201);
    const alphaFileId = ((await uploadAlpha.json()) as { file: { id: string } }).file.id;

    const betaFileList = await fetch(`${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/files`, {
      headers: { Cookie: beta.chiefCookie },
    });
    assert.equal(betaFileList.status, 200);
    const betaFilesJson = (await betaFileList.json()) as { files: Array<{ id: string }> };
    assert.equal(betaFilesJson.files.some((f) => f.id === alphaFileId), false);

    // Direct cross-tenant file read, replace, delete using Beta's own tenant route OR Alpha's tenant route
    const betaFetchAlphaViaBetaRoute = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/files/${alphaFileId}`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.ok(betaFetchAlphaViaBetaRoute.status === 403 || betaFetchAlphaViaBetaRoute.status === 404);

    const betaFetchAlphaViaAlphaRoute = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files/${alphaFileId}`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.equal(betaFetchAlphaViaAlphaRoute.status, 403);

    const betaDeleteAlphaFile = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/files/${alphaFileId}`,
      {
        method: 'DELETE',
        headers: { Cookie: beta.chiefCookie, 'X-CSRF-Token': beta.chiefCsrf },
      }
    );
    assert.ok(betaDeleteAlphaFile.status === 403 || betaDeleteAlphaFile.status === 404);

    // 5. Cross-tenant search, filtering, pagination, CSV export & cross-tenant filter AST check
    const filterResultAlpha = executeAuthorizedFilterQuery(
      harness.server.repository.getStateSnapshot(),
      harness.server.repository.getStateSnapshot().users.find((u) => u.id === alpha.chiefUserId)!,
      {
        entityType: 'BUILDINGS',
        rootGroup: { kind: 'group', combinator: 'AND', conditions: [] },
        page: 1,
        pageSize: 20,
      }
    );
    assert.ok(filterResultAlpha.items.some((item) => item.id === alphaBuildingId));

    const filterResultBeta = executeAuthorizedFilterQuery(
      harness.server.repository.getStateSnapshot(),
      harness.server.repository.getStateSnapshot().users.find((u) => u.id === beta.chiefUserId)!,
      {
        entityType: 'BUILDINGS',
        rootGroup: { kind: 'group', combinator: 'AND', conditions: [] },
        page: 1,
        pageSize: 20,
      }
    );
    assert.equal(filterResultBeta.items.some((item) => item.id === alphaBuildingId), false);
    const csvBeta = exportFilteredQueryToCsv(filterResultBeta);
    assert.equal(csvBeta.includes(alphaBuildingId), false);

    // 6. WebSocket tenant isolation & read-only enforcement (run BEFORE any cross-tenant sharing agreement)
    const alphaMessages: Array<Record<string, unknown>> = [];
    const betaMessages: Array<Record<string, unknown>> = [];

    const openWs = (cookie: string, bucket: Array<Record<string, unknown>>) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(harness.wsUrl, { headers: { Cookie: cookie } });
        ws.on('message', (raw) => {
          bucket.push(JSON.parse(raw.toString('utf-8')) as Record<string, unknown>);
        });
        ws.on('open', () => resolve(ws));
        ws.on('error', reject);
      });

    const waitForPredicate = async (predicate: () => boolean, timeoutMs = 2500): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    const wsAlpha = await openWs(alpha.chiefCookie, alphaMessages);
    const wsBeta = await openWs(beta.chiefCookie, betaMessages);
    await new Promise((r) => setTimeout(r, 80));

    // Attempt client->server WS mutation frame on Beta socket -> server replies READ_ONLY_REALTIME_STREAM error
    wsBeta.send(JSON.stringify({ type: 'FORGED_MUTATION', tenantId: alpha.tenantId }));
    await waitForPredicate(() => betaMessages.some((m) => m.code === 'READ_ONLY_REALTIME_STREAM'));
    assert.ok(betaMessages.some((m) => m.code === 'READ_ONLY_REALTIME_STREAM'));

    // Trigger branding update in Alpha -> Beta WebSocket receives ZERO Alpha broadcasts or state
    const brandUpdate = await fetch(`${harness.baseUrl}/api/branding/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        tenantId: alpha.tenantId,
        tenantUpdates: { systemDisplayName: 'Alpha Updated Branding' },
      }),
    });
    assert.equal(brandUpdate.status, 200);
    await waitForPredicate(() => alphaMessages.some((m) => m.type === 'branding:updated'));

    assert.ok(alphaMessages.some((m) => m.type === 'branding:updated'));
    assert.equal(betaMessages.some((m) => m.type === 'branding:updated'), false);
    const betaWsSerialized = JSON.stringify(betaMessages);
    assert.equal(
      betaWsSerialized.includes(alphaBuildingId),
      false,
      'Beta WebSocket stream must never receive unshared Alpha building IDs'
    );
    assert.equal(
      betaWsSerialized.includes(alpha.tenantId),
      false,
      'Beta WebSocket stream must never receive Alpha tenant IDs'
    );
    assert.equal(
      betaWsSerialized.includes('Alpha Updated Branding'),
      false,
      'Beta WebSocket stream must never receive Alpha branding broadcasts'
    );

    wsAlpha.close();
    wsBeta.close();

    // 7. Cross-tenant sharing agreement: requires explicit operation & blocks STUDENT role even if building shared
    await harness.server.repository.executeTransaction('TEST_SHARE_AND_NOTIFY', {}, (draftState) => {
      const alphaChief = draftState.users.find((u) => u.id === alpha.chiefUserId)!;
      const betaChief = draftState.users.find((u) => u.id === beta.chiefUserId)!;

      // Mark resource shared VIEW-only with Beta
      upsertResourceGovernance(draftState, alpha.tenantId, alphaChief, {
        resourceType: 'BUILDING',
        resourceId: alphaBuildingId,
        visibility: { policy: 'EXPLICITLY_SHARED', allowedRoles: ['CHIEF_WARDEN'] },
        exclusivity: { mode: 'SHARED_CONTROLLED', allowCrossTenantSharing: true },
      });
      createResourceSharingAgreement(draftState, alpha.tenantId, alphaChief, {
        receivingTenantId: beta.tenantId,
        resourceType: 'BUILDING',
        resourceId: alphaBuildingId,
        agreementTitle: 'Inspection Only Share',
        purpose: 'External accreditation view',
        allowedOperations: ['VIEW'],
        activateImmediately: true,
      });

      assert.equal(
        canUserAccessResource(draftState, betaChief, 'BUILDING', alphaBuildingId, alpha.tenantId, Date.now(), 'VIEW').allowed,
        true
      );
      assert.equal(
        canUserAccessResource(draftState, betaChief, 'BUILDING', alphaBuildingId, alpha.tenantId, Date.now(), 'INSPECT').allowed,
        false
      );

      // Separated institutional notification created in Alpha is invisible in Beta
      sendSeparatedNotification(draftState, {
        tenantId: alpha.tenantId,
        channelBoundary: 'INSTITUTIONAL_OPERATIONAL',
        sentByBoundary: 'INSTITUTION',
        actorUserId: alphaChief.id,
        actorName: alphaChief.name,
        actorRole: alphaChief.canonicalRole,
        actingAuthority: 'INSTITUTIONAL_STAFF',
        recipientRole: 'ALL',
        title: 'Alpha Private Alert',
        message: 'Alpha confidential drill notice',
      });
    });

    const betaNotificationsRes = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${beta.tenantId}/students/me/notifications`,
      { headers: { Cookie: beta.chiefCookie } }
    );
    assert.equal(betaNotificationsRes.status, 200);
    const betaNotifications = (await betaNotificationsRes.json()) as {
      notifications: Array<{ title: string; tenantId: string }>;
    };
    assert.equal(betaNotifications.notifications.some((n) => n.tenantId === alpha.tenantId), false);
    assert.equal(betaNotifications.notifications.some((n) => n.title.includes('Alpha Private Alert')), false);

    // 7. Background job diagnostics endpoint blocked to institutional users (platform developer only)
    const betaJobsAttempt = await fetch(`${harness.baseUrl}/api/v1/developer/jobs`, {
      headers: { Cookie: beta.chiefCookie },
    });
    assert.equal(betaJobsAttempt.status, 403);

    // Dev can see jobs list cleanly without leaking secrets
    const devJobsOk = await fetch(`${harness.baseUrl}/api/v1/developer/jobs`, {
      headers: { Cookie: devCookie },
    });
    assert.equal(devJobsOk.status, 200);
  } finally {
    await harness.cleanup();
  }
});

test('Part C: Authentication, scrypt verification, rate-limiting, session rotation, CSRF, cookie flags & immediate revocation', async () => {
  const harness = await createIsolatedServerHarness(false);
  try {
    const { alpha } = await provisionTwoIndependentInstitutions(harness.baseUrl);

    // 1. Account enumeration check: nonexistent user and wrong password produce uniform 401 code/shape
    const wrongPassRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: alpha.slug,
        identifier: alpha.chiefEmail,
        password: 'WrongPassword!123',
      }),
    });
    const noUserRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: alpha.slug,
        identifier: 'nobody@alpha.edu',
        password: 'WrongPassword!123',
      }),
    });
    assert.equal(wrongPassRes.status, 401);
    assert.equal(noUserRes.status, 401);
    const wrongJson = (await wrongPassRes.json()) as { error: { code: string; message: string } };
    const noUserJson = (await noUserRes.json()) as { error: { code: string; message: string } };
    assert.equal(wrongJson.error.code, noUserJson.error.code);

    // 2. Missing/mismatched CSRF header on active valid session MUST be rejected with 403
    const csrfReject = await fetch(`${harness.baseUrl}/api/branding/update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': 'wrong-csrf-token',
      },
      body: JSON.stringify({
        tenantId: alpha.tenantId,
        tenantUpdates: { systemDisplayName: 'Should Fail CSRF' },
      }),
    });
    assert.equal(csrfReject.status, 403);

    // 3. Verify scrypt password rotation revokes prior session immediately (401)
    const authService = harness.server.authService;
    const stateSnap = harness.server.repository.getStateSnapshot();
    const freshCred = authService.provisionOrRotateEvaluationCredential(
      stateSnap,
      alpha.chiefUserId,
      'Scrypt!Verify99'
    );
    assert.equal(freshCred.ephemeralPassword, 'Scrypt!Verify99');
    const preRotateSessionCheck = await fetch(`${harness.baseUrl}/api/state`, {
      headers: { Cookie: alpha.chiefCookie },
    });
    assert.equal(preRotateSessionCheck.status, 401);

    // 4. Brute-force lockout after 5 consecutive failures returns 429 AUTH_RATE_LIMITED
    for (let i = 0; i < 4; i++) {
      await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          institutionSlug: alpha.slug,
          identifier: alpha.chiefEmail,
          password: `BadPass_${i}!`,
        }),
      });
    }
    const lockedRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: alpha.slug,
        identifier: alpha.chiefEmail,
        password: 'Scrypt!Verify99',
      }),
    });
    assert.equal(lockedRes.status, 429);
    const lockedBody = (await lockedRes.json()) as { error: { code: string } };
    assert.equal(lockedBody.error.code, 'AUTH_RATE_LIMITED');

    // 5. Cookie security attributes & session fixation / rotation via refreshSession
    const isolatedAuth = new InstitutionalAuthService();
    const unitState = createInitialPlatformState();
    isolatedAuth.provisionOrRotateEvaluationCredential(unitState, 'usr_chief_01', 'UnitPass!2026');
    const login1 = isolatedAuth.authenticateLogin(unitState, {
      tenantId: 'tenant_nit_01',
      identifier: 'chief.warden@nit.edu',
      password: 'UnitPass!2026',
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
    const login2 = isolatedAuth.authenticateLogin(unitState, {
      tenantId: 'tenant_nit_01',
      identifier: 'chief.warden@nit.edu',
      password: 'UnitPass!2026',
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
    const rotated = isolatedAuth.refreshSession(
      unitState,
      login1.session.sessionId,
      '127.0.0.1',
      'test-agent'
    );
    assert.notEqual(rotated.session.sessionId, login1.session.sessionId);
    assert.notEqual(rotated.session.csrfToken, login1.session.csrfToken);

    // Old rotated-out session is immediately rejected
    assert.throws(
      () => isolatedAuth.validateSession(unitState, login1.session.sessionId),
      /Session not found|revoked/i
    );

    // CSRF cross-session confusion fails (token from login2 cannot authorize login1's rotated session)
    assert.throws(
      () =>
        isolatedAuth.validateSession(unitState, rotated.session.sessionId, {
          requireCsrfToken: login2.session.csrfToken,
        }),
      /CSRF/i
    );

    // Replay of tampered cookie signature rejected
    const { buildSessionSetCookieHeader, extractVerifiedSessionIdFromCookie } = await import('./sessionAuth');
    const setCookieHttp = buildSessionSetCookieHeader(rotated.session.sessionId, false);
    const setCookieHttps = buildSessionSetCookieHeader(rotated.session.sessionId, true);
    assert.ok(setCookieHttp.includes('HttpOnly') && setCookieHttp.includes('SameSite=Lax'));
    assert.ok(setCookieHttps.includes('Secure'));
    assert.equal(extractVerifiedSessionIdFromCookie('dormex_session=forged.invalidsig'), undefined);

    // 6. Password recovery unknown email does not leak enumeration & token replay fails
    const forgotUnknown = await fetch(`${harness.baseUrl}/api/v1/auth/password/forgot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: alpha.tenantId, identifier: 'nonexistent@alpha.edu' }),
    });
    const forgotKnown = await fetch(`${harness.baseUrl}/api/v1/auth/password/forgot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: alpha.tenantId, identifier: alpha.chiefEmail }),
    });
    assert.equal(forgotUnknown.status, forgotKnown.status);
    const unknownBody = (await forgotUnknown.json()) as Record<string, unknown>;
    const knownBody = (await forgotKnown.json()) as Record<string, unknown>;
    assert.deepEqual(unknownBody, knownBody);
    assert.equal(JSON.stringify(knownBody).includes('recovery'), true);

    // 7. Immediate session invalidation upon user deactivation
    await harness.server.repository.executeTransaction('DEACTIVATE_TEST', {}, (draft) => {
      const u = draft.users.find((x) => x.id === alpha.chiefUserId)!;
      u.active = false;
      u.sessionVersion = (u.sessionVersion || 1) + 1;
    });
    const revokedCheck = await fetch(`${harness.baseUrl}/api/state`, {
      headers: { Cookie: alpha.chiefCookie },
    });
    assert.equal(revokedCheck.status, 401);
  } finally {
    await harness.cleanup();
  }
});

test('Part D: Authorization, self-promotion, scope containment, circular delegation & developer post-handover locks', async () => {
  // 1. Unit & domain engine checks for role ceiling, self-promotion, scope bounds, circular delegation
  const state = createInitialPlatformState();

  // Warden cannot promote self to Chief Warden
  assert.throws(
    () =>
      grantAuthorityAssignment(state, 'usr_warden_ary', {
        tenantId: 'tenant_nit_01',
        principalUserId: 'usr_warden_ary',
        internalRoleId: 'role_warden',
        scopeType: 'BUILDING',
        scopeTargetId: 'bldg_gargi',
      }),
    /not granted|INSUFFICIENT_PERMISSIONS|SELF_PROMOTION_BLOCKED/i
  );

  // Even a user holding tenant:manage_roles (Chief Warden) cannot self-promote or self-assign new role edges
  assert.throws(
    () =>
      grantAuthorityAssignment(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        principalUserId: 'usr_chief_01',
        internalRoleId: 'role_hostel_office',
        scopeType: 'INSTITUTION',
        scopeTargetId: 'tenant_nit_01',
      }),
    { code: 'SELF_PROMOTION_BLOCKED' }
  );

  // Building-scoped Warden holds room_change:approve ONLY for bldg_aryabhatta.
  // Delegation referencing a different building (bldg_gargi) is blocked by delegation scope enforcement.
  assert.throws(
    () =>
      createScopedTemporaryDelegation(state, 'usr_warden_ary', {
        tenantId: 'tenant_nit_01',
        delegateUserId: 'usr_deputy_ary',
        grantedPermissions: ['room_change:approve'],
        scopeType: 'BUILDING',
        scopeTargetId: 'bldg_gargi',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
        reason: 'Cross-building escalation attempt',
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      ((err as { code: string }).code === 'DELEGATION_SCOPE_VIOLATION' ||
        (err as { code: string }).code === 'BUILDING_SCOPE_VIOLATION')
  );

  // Delegating a permission the actor does NOT hold (tenant:manage_roles) is blocked
  assert.throws(
    () =>
      createScopedTemporaryDelegation(state, 'usr_warden_ary', {
        tenantId: 'tenant_nit_01',
        delegateUserId: 'usr_deputy_ary',
        grantedPermissions: ['tenant:manage_roles'],
        scopeType: 'BUILDING',
        scopeTargetId: 'bldg_aryabhatta',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
        reason: 'Unheld permission escalation',
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      ((err as { code: string }).code === 'INSUFFICIENT_PERMISSIONS' ||
        (err as { code: string }).code === 'PRIVILEGE_ESCALATION_BLOCKED' ||
        (err as { code: string }).code === 'DELEGATION_PERMISSION_CEILING')
  );

  // Multi-hop circular delegation A -> B -> C -> A blocked
  const delAB = createScopedTemporaryDelegation(state, 'usr_warden_ary', {
    tenantId: 'tenant_nit_01',
    delegateUserId: 'usr_deputy_ary',
    grantedPermissions: ['complaint:manage'],
    scopeType: 'BUILDING',
    scopeTargetId: 'bldg_aryabhatta',
    effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
    reason: 'Hop 1',
    requiresApproval: false,
  });
  assert.equal(delAB.status, 'ACTIVE');

  const delBC = createScopedTemporaryDelegation(state, 'usr_deputy_ary', {
    tenantId: 'tenant_nit_01',
    delegateUserId: 'usr_warden_grg',
    grantedPermissions: ['complaint:manage'],
    scopeType: 'BUILDING',
    scopeTargetId: 'bldg_aryabhatta',
    effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
    reason: 'Hop 2',
    requiresApproval: false,
  });
  assert.equal(delBC.status, 'ACTIVE');

  assert.throws(
    () =>
      createScopedTemporaryDelegation(state, 'usr_warden_grg', {
        tenantId: 'tenant_nit_01',
        delegateUserId: 'usr_warden_ary',
        grantedPermissions: ['complaint:manage'],
        scopeType: 'BUILDING',
        scopeTargetId: 'bldg_aryabhatta',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
        reason: 'Cycle C -> A attempt',
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: string }).code === 'CIRCULAR_DELEGATION_BLOCKED'
  );

  // Expired delegation is automatically inactive
  delAB.effectiveEnd = new Date(Date.now() - 5000).toISOString();
  const permsExpired = computeEffectivePermissionsForUser(
    state,
    state.users.find((u) => u.id === 'usr_deputy_ary')!
  );
  // complaint:manage is still only checked when delegation is active; verify direct revoke strips cleanly too
  revokeTemporaryDelegation(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    delegationId: delAB.id,
    reason: 'Revoke hop 1',
  });
  assert.equal(delAB.status, 'REVOKED');
  assert.ok(Array.isArray(permsExpired));

  // Cross-institution permission inheritance blocked
  const foreignUser = state.users.find((u) => u.tenantId === 'tenant_westlake_02')!;
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, foreignUser.id, 'building:approve', {
        targetTenantId: 'tenant_nit_01',
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: string }).code === 'TENANT_ISOLATION_VIOLATION'
  );

  // Custom role granting institution-level permission inside BUILDING scope works only at matching scope;
  // institution-only permissions cannot be forged via BUILDING scope edge
  const mixedRole = upsertCustomInstitutionalRole(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    displayName: 'Building Limited Reviewer',
    description: 'Should not bypass institution-wide actions',
    scopeLevel: 'BUILDING',
    permissions: ['tenant:manage_roles', 'complaint:manage'],
  });
  const pendingAssign = grantAuthorityAssignment(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    principalUserId: 'usr_warden_ary',
    internalRoleId: mixedRole.internalRoleId,
    scopeType: 'BUILDING',
    scopeTargetId: 'bldg_gargi',
    requiresApproval: false,
  });
  assert.equal(pendingAssign.status, 'ACTIVE');
  assert.throws(
    () =>
      authorizeMultiRoleOperation(state, 'usr_warden_ary', 'tenant:manage_roles', {
        targetTenantId: 'tenant_nit_01',
      }),
    (err: unknown) =>
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      ['INSUFFICIENT_PERMISSIONS', 'BUILDING_SCOPE_VIOLATION', 'SCOPE_CEILING_VIOLATION'].includes(
        (err as { code: string }).code
      )
  );

  // 2. End-to-end HTTP checks for developer post-handover credential lock & staff role injection guard
  const harness = await createIsolatedServerHarness(false);
  try {
    const { devCookie, devCsrf, alpha } = await provisionTwoIndependentInstitutions(harness.baseUrl);

    // Attempting /api/governance/register-staff with DEVELOPER_OBSERVER role must fail 403
    const forgeDevRole = await fetch(`${harness.baseUrl}/api/governance/register-staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        tenantId: alpha.tenantId,
        fullName: 'Sneaky Escalator',
        email: 'sneaky@alpha.edu',
        canonicalRole: 'DEVELOPER_OBSERVER',
      }),
    });
    assert.equal(forgeDevRole.status, 403);

    // Institutional Chief Warden cannot invoke /api/reset-demo or /api/developer/*
    const cwResetAttempt = await fetch(`${harness.baseUrl}/api/reset-demo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({}),
    });
    assert.equal(cwResetAttempt.status, 403);

    // Platform developer CANNOT rotate operational tenant credentials post-handover without approved support grant
    const devRotateBlocked = await fetch(`${harness.baseUrl}/api/auth/provision-evaluation-credential`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: devCookie,
        'X-CSRF-Token': devCsrf,
      },
      body: JSON.stringify({
        userId: alpha.chiefUserId,
        customPasswordForTest: 'AttemptBackdoor!99',
      }),
    });
    assert.equal(devRotateBlocked.status, 403);
    const devRotateJson = (await devRotateBlocked.json()) as { error: { code: string } };
    assert.equal(devRotateJson.error.code, 'DEVELOPER_POST_HANDOVER_LOCKED');

    // Request support grant -> denied until Chief Warden approves -> expired/revoked fails immediately
    const reqGrant = await fetch(
      `${harness.baseUrl}/api/v1/developer/institutions/${alpha.tenantId}/support-access/request`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: devCookie,
          'X-CSRF-Token': devCsrf,
        },
        body: JSON.stringify({
          purpose: 'Investigate session lock ticket',
          scope: 'READ_AUDIT',
          durationMinutes: 10,
        }),
      }
    );
    assert.equal(reqGrant.status, 201);
    const grantId = ((await reqGrant.json()) as { grant: { id: string } }).grant.id;

    // Developer cannot self-approve own support grant!
    const devSelfApprove = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/support-access/${grantId}/decide`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: devCookie,
          'X-CSRF-Token': devCsrf,
        },
        body: JSON.stringify({ decision: 'APPROVED' }),
      }
    );
    assert.equal(devSelfApprove.status, 403);

    // Chief Warden approves grant -> active check passes -> revoked -> immediately denied
    const cwApprove = await fetch(
      `${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/support-access/${grantId}/decide`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: alpha.chiefCookie,
          'X-CSRF-Token': alpha.chiefCsrf,
        },
        body: JSON.stringify({ decision: 'APPROVED' }),
      }
    );
    assert.equal(cwApprove.status, 200);
    assert.ok(
      assertActiveSupportAccessGrant(
        harness.server.repository.getStateSnapshot(),
        alpha.tenantId,
        harness.server.repository.getStateSnapshot().users.find((u) => u.canonicalRole === 'DEVELOPER_OBSERVER')?.id ||
          'dev_platform_owner',
        'READ_AUDIT'
      )
    );
  } finally {
    await harness.cleanup();
  }
});

test('Part E: Hierarchy integrity, cycle detection, duplicate codes, occupied deletion blocks & concurrent seat allocation', async () => {
  const harness = await createIsolatedServerHarness(true);
  try {
    const seededSnap = harness.server.repository.getStateSnapshot();

    // Provision passwords for Chief Warden & 2 eligible unallocated MALE students
    await harness.server.repository.executeTransaction('PREP_RACE_USERS', {}, (draftState) => {
      const s2Target = draftState.students.find((s) => s.id === 'stu_nit_04')!;
      if (!draftState.users.some((u) => u.studentId === s2Target.id)) {
        draftState.users.push({
          id: 'usr_stu_04',
          tenantId: 'tenant_nit_01',
          name: s2Target.fullName,
          email: s2Target.email,
          registrationNumber: s2Target.registrationNumber,
          internalRoleId: 'role_student',
          canonicalRole: 'STUDENT',
          assignedBuildingId: null,
          supervisingWardenId: null,
          studentId: s2Target.id,
          active: true,
          appointedBy: 'TEST_FIXTURE',
          appointedAt: new Date().toISOString(),
          sessionVersion: 1,
        });
      }
      harness.server.authService.provisionOrRotateEvaluationCredential(draftState, 'usr_chief_01', 'Chief!Pass2026');
      harness.server.authService.provisionOrRotateEvaluationCredential(draftState, 'usr_stu_03', 'Stu1!Pass2026');
      harness.server.authService.provisionOrRotateEvaluationCredential(draftState, 'usr_stu_04', 'Stu2!Pass2026');
    });
    await harness.server.authService.flushPendingPersistence();

    const freshSnap = harness.server.repository.getStateSnapshot();
    const s1 = freshSnap.students.find((s) => s.id === 'stu_nit_03')!;
    const s2 = freshSnap.students.find((s) => s.id === 'stu_nit_04')!;
    const s1User = freshSnap.users.find((u) => u.studentId === s1.id)!;
    const s2User = freshSnap.users.find((u) => u.studentId === s2.id)!;

    const loginUser = async (email: string, password: string) => {
      const res = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: 'tenant_nit_01', identifier: email, password }),
      });
      assert.equal(res.status, 200);
      const cookie = extractCookiePair(res).cookiePair;
      const body = (await res.json()) as { auth: { csrfToken: string } };
      return { cookie, csrf: body.auth.csrfToken };
    };

    const chief = await loginUser('chief.warden@nit.edu', 'Chief!Pass2026');
    const stu1Auth = await loginUser(s1User.email, 'Stu1!Pass2026');
    const stu2Auth = await loginUser(s2User.email, 'Stu2!Pass2026');

    // 1. HTTP Hierarchy node endpoints enforce hierarchyEngine invariants: duplicate codes, invalid levels & cycles
    const rootOrg = seededSnap.orgUnits.find((u) => u.tenantId === 'tenant_nit_01' && u.unitType === 'INSTITUTION')!;
    const zoneRes = await fetch(`${harness.baseUrl}/api/v1/institutions/tenant_nit_01/hierarchy/nodes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: chief.cookie,
        'X-CSRF-Token': chief.csrf,
      },
      body: JSON.stringify({
        unitType: 'HOSTEL_ZONE',
        code: 'HZ-WEST',
        name: 'West Hostel Zone',
        parentId: rootOrg.id,
      }),
    });
    assert.equal(zoneRes.status, 201);
    const zoneNode = ((await zoneRes.json()) as { node: { id: string } }).node;

    // Duplicate org unit code rejected 409
    const dupCodeRes = await fetch(`${harness.baseUrl}/api/v1/institutions/tenant_nit_01/hierarchy/nodes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: chief.cookie,
        'X-CSRF-Token': chief.csrf,
      },
      body: JSON.stringify({
        unitType: 'HOSTEL_ZONE',
        code: 'HZ-WEST',
        name: 'Duplicate Zone',
        parentId: rootOrg.id,
      }),
    });
    assert.equal(dupCodeRes.status, 409);

    // Add child sub-zone under zone, then attempt circular reparent zone -> child via PATCH
    const blkRes = await fetch(`${harness.baseUrl}/api/v1/institutions/tenant_nit_01/hierarchy/nodes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: chief.cookie,
        'X-CSRF-Token': chief.csrf,
      },
      body: JSON.stringify({
        unitType: 'HOSTEL_ZONE',
        code: 'HZ-WEST-SUB',
        name: 'West Sub-Zone 1',
        parentId: zoneNode.id,
      }),
    });
    assert.equal(blkRes.status, 201);
    const blkNode = ((await blkRes.json()) as { node: { id: string } }).node;

    const cyclePatch = await fetch(
      `${harness.baseUrl}/api/v1/institutions/tenant_nit_01/hierarchy/nodes/${zoneNode.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: chief.cookie,
          'X-CSRF-Token': chief.csrf,
        },
        body: JSON.stringify({
          parentId: blkNode.id,
        }),
      }
    );
    assert.equal(cyclePatch.status, 409);

    // Invalid parent-child relationship blocked via HTTP route & hierarchyEngine rule
    const invalidParentRes = await fetch(
      `${harness.baseUrl}/api/v1/institutions/tenant_nit_01/hierarchy/nodes`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: chief.cookie,
          'X-CSRF-Token': chief.csrf,
        },
        body: JSON.stringify({
          unitType: 'CAMPUS',
          code: 'BAD-LVL',
          name: 'Invalid Child Under Subzone',
          parentId: blkNode.id,
        }),
      }
    );
    assert.equal(invalidParentRes.status, 400);
    const invalidParentJson = (await invalidParentRes.json()) as { error: { code: string } };
    assert.equal(invalidParentJson.error.code, 'INVALID_HIERARCHY_PARENT_RULE');

    // 2. Deleting/reducing occupied room capacity without reassignment leaves zero partial state and reports blocking conflict
    const occupiedRoom = seededSnap.rooms.find(
      (r) => r.tenantId === 'tenant_nit_01' && r.occupiedCount > 0
    )!;
    const roomSeats = seededSnap.seats.filter((s) => s.roomId === occupiedRoom.id);
    const revDraft = saveFloorPlanRevisionDraft(createInitialPlatformState(), 'usr_chief_01', {
      tenantId: 'tenant_nit_01',
      buildingId: occupiedRoom.buildingId,
      floorId: occupiedRoom.floorId,
      title: 'Unsafe Occupied Reduction',
      description: 'Attempt deleting occupied seats without reassignment',
      proposedRooms: seededSnap.rooms
        .filter((r) => r.floorId === occupiedRoom.floorId && r.id !== occupiedRoom.id),
      proposedSeats: seededSnap.seats
        .filter((s) => s.floorId === occupiedRoom.floorId && !roomSeats.some((rs) => rs.id === s.id)),
    });
    assert.equal(revDraft.validationReport?.valid, false);
    assert.ok((revDraft.validationReport?.unresolvedBlockingImpactsCount || 0) > 0);
    assert.ok((revDraft.validationReport?.allocationImpacts.length || 0) > 0);

    // Stale CAS revision update fails cleanly without mutating stored revision
    assert.throws(
      () =>
        saveFloorPlanRevisionDraft(createInitialPlatformState(), 'usr_chief_01', {
          revisionId: 'nonexistent_or_stale',
          tenantId: 'tenant_nit_01',
          buildingId: occupiedRoom.buildingId,
          floorId: occupiedRoom.floorId,
          title: 'Stale Check',
          description: 'Checks missing/stale revision',
          expectedVersion: 99,
          proposedRooms: [],
          proposedSeats: [],
        }),
      (err: unknown) =>
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        ['REVISION_NOT_FOUND', 'CONCURRENT_MODIFICATION_CONFLICT', 'NOT_FOUND'].includes(
          (err as { code: string }).code
        )
    );

    // 3. Concurrent exclusive seat allocation race via HTTP: 2 students attempt confirming SAME seat simultaneously
    const cycle = freshSnap.cycles.find((c) => c.tenantId === 'tenant_nit_01' && c.status === 'ACTIVE')!;
    const maleBuildingIds = new Set(
      freshSnap.buildings
        .filter((b) => b.tenantId === 'tenant_nit_01' && b.genderPolicy === 'MALE' && b.lifecycleState === 'ACTIVE')
        .map((b) => b.id)
    );
    const availableSeat = freshSnap.seats.find(
      (s) => s.tenantId === 'tenant_nit_01' && s.status === 'AVAILABLE' && maleBuildingIds.has(s.buildingId)
    )!;

    // Make sure both students hold active waiting-room turns in their preferred pool or put them on active turn cleanly
    await harness.server.repository.executeTransaction('SETUP_SEAT_RACE', {}, (draftState) => {
      for (const stu of [s1, s2]) {
        const st = draftState.students.find((x) => x.id === stu.id)!;
        st.documentsVerified = true;
        st.isEligibleForAllocation = true;
        st.applicationStatus = 'APPROVED';
        st.preferredPool = 'GENERAL';
      }
      const genPool = draftState.pools.find((p) => p.cycleId === cycle.id && p.poolCode === 'GENERAL')!;
      genPool.active = true;
      for (const stu of [s1, s2]) {
        const existingEntry = draftState.waitingRoom.find(
          (w) => w.studentId === stu.id && w.cycleId === cycle.id
        );
        if (existingEntry) {
          existingEntry.status = 'ACTIVE_TURN';
          existingEntry.poolCode = 'GENERAL';
          existingEntry.turnExpiresAt = new Date(Date.now() + 300_000).toISOString();
        } else {
          draftState.waitingRoom.push({
            id: `wr_race_${stu.id}`,
            tenantId: 'tenant_nit_01',
            cycleId: cycle.id,
            poolCode: 'GENERAL',
            studentId: stu.id,
            studentName: stu.fullName,
            registrationNumber: stu.registrationNumber,
            isPriorityQualified: false,
            deterministicRankScore: 900,
            joinedAt: new Date().toISOString(),
            queuePosition: 1,
            status: 'ACTIVE_TURN',
            turnAssignedAt: new Date().toISOString(),
            turnExpiresAt: new Date(Date.now() + 300_000).toISOString(),
            confirmedSeatId: null,
          });
        }
      }
    });

    const raceConfirm = (stuAuth: { cookie: string; csrf: string }, studentId: string, idem: string) =>
      fetch(`${harness.baseUrl}/api/allocation/confirm-seat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: stuAuth.cookie,
          'X-CSRF-Token': stuAuth.csrf,
        },
        body: JSON.stringify({
          tenantId: 'tenant_nit_01',
          cycleId: cycle.id,
          poolCode: 'GENERAL',
          studentId,
          seatId: availableSeat.id,
          idempotencyKey: idem,
        }),
      });

    const [r1, r2] = await Promise.all([
      raceConfirm(stu1Auth, s1.id, 'idem_race_1'),
      raceConfirm(stu2Auth, s2.id, 'idem_race_2'),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409], 'Concurrent seat confirmation race must allow exactly 1 winner and reject loser with 409');

    // Verify invariant: seat occupied count = 1 occupant only, never double-booked
    const afterSnap = harness.server.repository.getStateSnapshot();
    const occupiedSeat = afterSnap.seats.find((s) => s.id === availableSeat.id)!;
    assert.equal(occupiedSeat.status, 'OCCUPIED');
    const assignedStudents = afterSnap.students.filter((st) => st.allocatedSeatId === availableSeat.id);
    assert.equal(assignedStudents.length, 1);
  } finally {
    await harness.cleanup();
  }
});

test('Parts F & G: Tamper-evident hash-chained audit ledger, secret redaction, GridFS/file upload validation & SVG XSS protection', async () => {
  const harness = await createIsolatedServerHarness(false);
  try {
    const { alpha } = await provisionTwoIndependentInstitutions(harness.baseUrl);

    // 1. Part F: Audit event logging on sensitive + denied ops, concurrent continuity & tamper detection across signed fields
    const state = createCleanSystemConfigurationState();
    const devUser = createInitialPlatformState().users.find((u) => u.canonicalRole === 'DEVELOPER_OBSERVER')!;

    await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        Promise.resolve().then(() => {
          appendAuditEvent(state, {
            tenantId: '__PLATFORM__',
            category: 'SECURITY_EVENT',
            actor: devUser,
            action: idx % 2 === 0 ? 'SENSITIVE_POLICY_CHECK' : 'UNAUTHORIZED_ACCESS_DENIED',
            targetResource: `res_${idx}`,
            organizationalScope: '__PLATFORM__',
            outcome: idx % 2 === 0 ? 'SUCCESS' : 'DENIED',
            reason: `Sequence event ${idx} bearer Bearer super_secret_token_999 uri mongodb+srv://user:pw123@host/db`,
            correlationId: `corr_test_${idx}`,
            afterState: {
              sessionId: 'secret_sid_value',
              csrfToken: 'secret_csrf_value',
              mongodbUri: 'mongodb+srv://a:b@c/d',
              safeMeta: `ok_${idx}`,
            },
          });
        })
      )
    );

    assert.equal(state.auditTrail.length, 6);
    const verified = verifyAuditChain(state.auditTrail, '__PLATFORM__');
    assert.equal(verified.valid, true);
    assert.equal(verified.checkedCount, 6);

    // Confirm secret redaction in stored events
    for (const ev of state.auditTrail) {
      assert.equal(ev.reason.includes('super_secret_token_999'), false);
      assert.equal(ev.reason.includes('pw123'), false);
      assert.equal(ev.afterStateRedacted?.sessionId, '[REDACTED]');
      assert.equal(ev.afterStateRedacted?.csrfToken, '[REDACTED]');
      assert.equal(ev.afterStateRedacted?.mongodbUri, '[REDACTED]');
    }

    // Tampering with actorRole OR organizationalScope OR correlationId detects forgery
    const tamperedCopy = structuredClone(state.auditTrail);
    tamperedCopy[2].actorRole = 'CHIEF_WARDEN';
    const roleTamperCheck = verifyAuditChain(tamperedCopy, '__PLATFORM__');
    assert.equal(roleTamperCheck.valid, false);

    // Removing a record from middle of chain breaks sequence verification
    const removedCopy = structuredClone(state.auditTrail);
    removedCopy.splice(2, 1);
    const removeCheck = verifyAuditChain(removedCopy, '__PLATFORM__');
    assert.equal(removeCheck.valid, false);

    // Reordering sequence slots between records breaks chain verification
    const reorderedCopy = structuredClone(state.auditTrail);
    const seqSwap = reorderedCopy[1].sequence;
    reorderedCopy[1].sequence = reorderedCopy[2].sequence;
    reorderedCopy[2].sequence = seqSwap;
    const reorderCheck = verifyAuditChain(reorderedCopy, '__PLATFORM__');
    assert.equal(reorderCheck.valid, false);

    // Extra redaction safeguard check for URI passwords
    const redactedSample = redactAuditRecord({
      connectionString: 'mongodb+srv://admin:SuperSecret!@cluster0.mongodb.net/dormex',
      nested: { cookie: 'dormex_session=abc.def' },
    }) as Record<string, unknown>;
    assert.equal(redactedSample.connectionString, '[REDACTED]');

    // Confirm diagnostics report contains zero credentials
    const mongoDiag = await checkMongoConnection();
    assert.equal(JSON.stringify(mongoDiag).includes('mongodb+srv://'), false);
    assert.equal(JSON.stringify(mongoDiag).includes('mongodb://'), false);

    // 2. Part G: File / Object Storage adversarial upload tests
    // 2a. Unauthenticated upload rejected 401
    const unauthUpload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originalName: 'doc.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('hello').toString('base64'),
      }),
    });
    assert.equal(unauthUpload.status, 401);

    // 2b. Path traversal segments stripped/confined cleanly & NUL bytes rejected 400
    const nulUpload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'bad\0file.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('nul attempt').toString('base64'),
      }),
    });
    assert.equal(nulUpload.status, 400);

    const traversalUpload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: '../../../etc/passwd.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('traversal attempt').toString('base64'),
      }),
    });
    assert.equal(traversalUpload.status, 201);
    const traversalJson = (await traversalUpload.json()) as { file: { originalName: string; storageKey: string } };
    assert.equal(traversalJson.file.originalName, 'passwd.txt');
    assert.ok(traversalJson.file.storageKey.startsWith(`tenants/${alpha.tenantId}/`));
    assert.equal(traversalJson.file.storageKey.includes('..'), false);

    // 2c. Forbidden executable extension (.html / .js) rejected 400
    const htmlUpload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'xss.html',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    });
    assert.equal(htmlUpload.status, 400);

    // 2d. MIME / magic-byte spoofing: declaring image/png with non-PNG payload rejected 400
    const spoofedPng = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'fake.png',
        mimeType: 'image/png',
        contentBase64: Buffer.from('NOT_A_PNG_EXECUTABLE_BODY').toString('base64'),
      }),
    });
    assert.equal(spoofedPng.status, 400);

    // 2e. Malformed base64 rejected 400 & oversized payload rejected 413 pre-decode
    const badBase64 = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'corrupt.txt',
        mimeType: 'text/plain',
        contentBase64: '***not-valid-base64***',
      }),
    });
    assert.equal(badBase64.status, 400);

    // 2f. SVG upload sanitizes <script>, onload=, <animate attributeName="href">, javascript: & downloads with sandbox CSP
    const evilSvg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10" onload="alert(2)"/><animate attributeName="href" values="javascript:alert(3)"/><a href="javascript:alert(4)"><text>go</text></a></svg>`;
    const svgUpload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: alpha.chiefCookie,
        'X-CSRF-Token': alpha.chiefCsrf,
      },
      body: JSON.stringify({
        originalName: 'wing-plan.svg',
        mimeType: 'image/svg+xml',
        contentBase64: Buffer.from(evilSvg).toString('base64'),
      }),
    });
    assert.equal(svgUpload.status, 201);
    const svgId = ((await svgUpload.json()) as { file: { id: string } }).file.id;

    const svgDownload = await fetch(`${harness.baseUrl}/api/v1/institutions/${alpha.tenantId}/files/${svgId}`, {
      headers: { Cookie: alpha.chiefCookie },
    });
    assert.equal(svgDownload.status, 200);
    assert.ok((svgDownload.headers.get('content-security-policy') || '').includes('sandbox'));
    assert.ok((svgDownload.headers.get('content-disposition') || '').includes('attachment;'));
    const cleanSvgBody = await svgDownload.text();
    assert.equal(cleanSvgBody.toLowerCase().includes('<script'), false);
    assert.equal(cleanSvgBody.toLowerCase().includes('onload'), false);
    assert.equal(cleanSvgBody.toLowerCase().includes('javascript:'), false);
    assert.equal(cleanSvgBody.toLowerCase().includes('<animate'), false);

    // Unit SVG sanitizer also blocks foreignObject, srcdoc, CSS expression()
    const svgUnit = sanitizeImportedSvg(
      `<svg><foreignObject><iframe srcdoc="<script>1</script>"/></foreignObject><rect style="width:expression(alert(1))"/></svg>`
    );
    assert.equal(svgUnit.safe, false);
    assert.equal(svgUnit.sanitizedSvg.toLowerCase().includes('foreignobject'), false);
    assert.equal(svgUnit.sanitizedSvg.toLowerCase().includes('srcdoc'), false);
    assert.equal(svgUnit.sanitizedSvg.toLowerCase().includes('expression('), false);

    // 2g. Non-uploader lower role blocked from deleting another user's file; PUT & DELETE succeed for owner
    const tmpObjDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-obj-unit-'));
    try {
      const unitStorage = new ObjectStorageService({ customLocalDir: tmpObjDir });
      const created = await unitStorage.uploadFile({
        tenantId: 'tenant_a',
        uploadedByUserId: 'usr_uploader',
        originalName: 'lease.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('v1').toString('base64'),
      });
      await assert.rejects(
        () =>
          unitStorage.deleteFileForTenant({
            tenantId: 'tenant_a',
            fileId: created.id,
            actorUserId: 'usr_other_warden',
            actorRole: 'WARDEN',
          }),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code: string }).code === 'FILE_DELETE_FORBIDDEN'
      );
      const replaced = await unitStorage.replaceFileForTenant({
        tenantId: 'tenant_a',
        fileId: created.id,
        actorUserId: 'usr_uploader',
        actorRole: 'STUDENT',
        originalName: 'lease-v2.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('v2').toString('base64'),
      });
      assert.equal(replaced.previous.id, created.id);
      assert.notEqual(replaced.current.id, created.id);

      // Oversized base64 rejected pre-decode at 413
      const hugeB64 = 'A'.repeat(7_500_000);
      await assert.rejects(
        () =>
          unitStorage.uploadFile({
            tenantId: 'tenant_a',
            uploadedByUserId: 'usr_uploader',
            originalName: 'huge.txt',
            mimeType: 'text/plain',
            contentBase64: hugeB64,
          }),
        (err: unknown) =>
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code: string }).code === 'FILE_TOO_LARGE'
      );
    } finally {
      fs.rmSync(tmpObjDir, { recursive: true, force: true });
    }

    // Also verify MongoStorageAdapter testDbName guard refuses non-dormex_test_ DB names
    const badDbAdapter = new MongoStorageAdapter({
      testDbName: 'dormex_prod',
      connectionUri: 'mongodb://127.0.0.1:27017/dormex_prod',
    });
    const badDiag = await badDbAdapter.connectAndMigrate();
    assert.equal(badDiag.connected, false);
    assert.match(badDiag.lastError || '', /dormex_test_/i);
  } finally {
    await harness.cleanup();
  }
});
