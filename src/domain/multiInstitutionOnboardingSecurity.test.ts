/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Focused Security & Multi-Institution Onboarding Tests:
 * - Vercel dynamic institution slug endpoint (/api/v1/public/institutions/[slug])
 * - CSV/JSON bulk import hardening (formula injection, oversized payload, proto pollution,
 *   plaintext password rejection, platform-staff email collision)
 * - Standardized import template catalog (formula-safe headers & examples)
 * - Express unknown /api/* JSON 404, malformed JSON 400, Permissions-Policy header
 * - Control-plane granular RBAC on invite-admin & office-personnel boundary enforcement
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { createDormexServer } from '../../server';
import {
  containsSpreadsheetFormulaRisk,
  getInstitutionalImportTemplates,
  previewBulkOrdinaryUsersImport,
} from './threeTierIdentityEngine';
import { createInitialPlatformState } from './seed';
import publicRouter from '../../api/public';
import authRouter from '../../api/auth';
import allocationRouter from '../../api/allocation';
import adminRouter from '../../api/admin';
import type { VercelLikeRequest, VercelLikeResponse } from '../server/vercelAuthAndHttp';

function makeMockReqRes(method: string, url: string, query: Record<string, string> = {}) {
  const headers: Record<string, string> = {};
  let body = '';
  const req = {
    method,
    url,
    query,
    headers: {},
  } as unknown as VercelLikeRequest;
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    end(chunk?: string) {
      if (chunk) body += String(chunk);
    },
  } as unknown as VercelLikeResponse;
  return {
    req,
    res,
    getJson: () => (body ? JSON.parse(body) : null),
  };
}

test('Vercel dynamic /api/v1/public/institutions/[slug] enforces method, slug format, and 503 when unconfigured', async () => {
  const saved = {
    proj: process.env.FIREBASE_ADMIN_PROJECT_ID,
    email: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    key: process.env.FIREBASE_ADMIN_PRIVATE_KEY,
  };
  delete process.env.FIREBASE_ADMIN_PROJECT_ID;
  delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;

  try {
    // Unsupported method -> 405
    const badMethod = makeMockReqRes('POST', '/api/v1/public/institutions/demo-clg', {
      __route: '/api/v1/public/institutions/demo-clg',
    });
    await publicRouter(badMethod.req, badMethod.res);
    assert.equal(badMethod.res.statusCode, 405);
    assert.equal(badMethod.getJson()?.error?.code, 'METHOD_NOT_ALLOWED');

    // Invalid slug -> 400
    const badSlug = makeMockReqRes('GET', '/api/v1/public/institutions/invalid_slug!', {
      __route: '/api/v1/public/institutions/invalid_slug!',
    });
    await publicRouter(badSlug.req, badSlug.res);
    assert.equal(badSlug.res.statusCode, 400);
    assert.equal(badSlug.getJson()?.error?.code, 'INVALID_INSTITUTION_SLUG');

    // Valid slug without Firebase Admin env -> honest 503
    const unconf = makeMockReqRes('GET', '/api/v1/public/institutions/my-college', {
      __route: '/api/v1/public/institutions/my-college',
    });
    await publicRouter(unconf.req, unconf.res);
    assert.equal(unconf.res.statusCode, 503);
    assert.equal(unconf.getJson()?.error?.code, 'FIREBASE_ADMIN_UNCONFIGURED');

    // Cross-boundary protection: public router strictly rejects admin/allocation/cron paths
    const blockedAdmin = makeMockReqRes('POST', '/api/admin/claims', { __route: '/api/admin/claims' });
    await publicRouter(blockedAdmin.req, blockedAdmin.res);
    assert.equal(blockedAdmin.res.statusCode, 404);
    assert.equal(blockedAdmin.getJson()?.error?.code, 'API_ENDPOINT_NOT_FOUND');

    const blockedAlloc = makeMockReqRes('POST', '/api/allocation/confirm', { __route: '/api/allocation/confirm' });
    await authRouter(blockedAlloc.req, blockedAlloc.res);
    assert.equal(blockedAlloc.res.statusCode, 404);

    // Public health, firebase-config, public-context, and auth/session return 200 JSON without Admin creds
    const health = makeMockReqRes('GET', '/api/health', { __route: '/api/health' });
    await publicRouter(health.req, health.res);
    assert.equal(health.res.statusCode, 200);
    assert.equal(health.getJson()?.ok, true);

    const pubCtx = makeMockReqRes('GET', '/api/auth/public-context', { __route: '/api/auth/public-context' });
    await publicRouter(pubCtx.req, pubCtx.res);
    assert.equal(pubCtx.res.statusCode, 200);
    assert.equal(pubCtx.getJson()?.ok, true);

    const session = makeMockReqRes('GET', '/api/v1/auth/session', { __route: '/api/v1/auth/session' });
    await authRouter(session.req, session.res);
    assert.equal(session.res.statusCode, 200);
    assert.equal(session.getJson()?.authenticated, false);

    // Verify allocation & admin routers reject public routes
    const badAlloc = makeMockReqRes('GET', '/api/health', { __route: '/api/health' });
    await allocationRouter(badAlloc.req, badAlloc.res);
    assert.equal(badAlloc.res.statusCode, 404);

    const badAdmin = makeMockReqRes('GET', '/api/health', { __route: '/api/health' });
    await adminRouter(badAdmin.req, badAdmin.res);
    assert.equal(badAdmin.res.statusCode, 404);
  } finally {
    if (saved.proj !== undefined) process.env.FIREBASE_ADMIN_PROJECT_ID = saved.proj;
    if (saved.email !== undefined) process.env.FIREBASE_ADMIN_CLIENT_EMAIL = saved.email;
    if (saved.key !== undefined) process.env.FIREBASE_ADMIN_PRIVATE_KEY = saved.key;
  }
});

test('Vercel api/ entry points stay strictly under Hobby 12-function limit', () => {
  const apiDir = path.resolve(process.cwd(), 'api');
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts') && !entry.name.startsWith('_')) found.push(full);
    }
  };
  walk(apiDir);
  assert.ok(found.length > 0 && found.length <= 12, `Expected 1..12 Vercel functions, found ${found.length}`);
  assert.equal(found.length, 5);
});

test('Vercel /api/v1/institution-requests and [requestId] validate inputs and return structured JSON 503 when Firebase Admin is unconfigured', async () => {
  const saved = {
    proj: process.env.FIREBASE_ADMIN_PROJECT_ID,
    email: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    key: process.env.FIREBASE_ADMIN_PRIVATE_KEY,
  };
  delete process.env.FIREBASE_ADMIN_PROJECT_ID;
  delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;

  try {
    // POST with invalid email -> 400 JSON
    const badEmail = makeMockReqRes('POST', '/api/v1/institution-requests', {
      __route: '/api/v1/institution-requests',
    });
    (badEmail.req as any).body = {
      institutionName: 'Sample College',
      officialEmail: 'not-an-email',
      contactFullName: 'Admin User',
    };
    await publicRouter(badEmail.req, badEmail.res);
    assert.equal(badEmail.res.statusCode, 400);
    assert.equal(badEmail.getJson()?.error?.code, 'VALIDATION_ERROR');

    // POST with reserved slug -> 422 JSON
    const reserved = makeMockReqRes('POST', '/api/v1/institution-requests', {
      __route: '/api/v1/institution-requests',
    });
    (reserved.req as any).body = {
      institutionName: 'Admin Portal',
      requestedSlug: 'admin',
      officialEmail: 'admin@college.edu',
      contactFullName: 'Admin User',
    };
    await publicRouter(reserved.req, reserved.res);
    assert.equal(reserved.res.statusCode, 422);
    assert.equal(reserved.getJson()?.error?.code, 'INVALID_SLUG');

    // POST valid body without Firebase Admin env -> honest 503 JSON (not plain-text 404)
    const unconfPost = makeMockReqRes('POST', '/api/v1/institution-requests', {
      __route: '/api/v1/institution-requests',
    });
    (unconfPost.req as any).body = {
      institutionName: 'Sample Engineering College',
      requestedSlug: 'sample-eng',
      officialEmail: 'registrar@sample-eng.edu',
      contactFullName: 'Registrar Name',
    };
    await publicRouter(unconfPost.req, unconfPost.res);
    assert.equal(unconfPost.res.statusCode, 503);
    assert.equal(unconfPost.getJson()?.error?.code, 'FIREBASE_ADMIN_UNCONFIGURED');

    // GET status missing accessCode -> 400 JSON
    const missingCode = makeMockReqRes('GET', '/api/v1/institution-requests/DORMEX-REQ-2026-AB12', {
      __route: '/api/v1/institution-requests/DORMEX-REQ-2026-AB12',
    });
    await publicRouter(missingCode.req, missingCode.res);
    assert.equal(missingCode.res.statusCode, 400);
    assert.equal(missingCode.getJson()?.error?.code, 'VERIFICATION_CODE_REQUIRED');

    // GET status without Firebase Admin env -> 503 JSON
    const unconfGet = makeMockReqRes('GET', '/api/v1/institution-requests/DORMEX-REQ-2026-AB12', {
      __route: '/api/v1/institution-requests/DORMEX-REQ-2026-AB12',
      accessCode: 'DXR-12345678',
    });
    await publicRouter(unconfGet.req, unconfGet.res);
    assert.equal(unconfGet.res.statusCode, 503);
    assert.equal(unconfGet.getJson()?.error?.code, 'FIREBASE_ADMIN_UNCONFIGURED');
  } finally {
    if (saved.proj !== undefined) process.env.FIREBASE_ADMIN_PROJECT_ID = saved.proj;
    if (saved.email !== undefined) process.env.FIREBASE_ADMIN_CLIENT_EMAIL = saved.email;
    if (saved.key !== undefined) process.env.FIREBASE_ADMIN_PRIVATE_KEY = saved.key;
  }
});

test('Malformed FIREBASE_ADMIN_PRIVATE_KEY returns structured 503 diagnostics (never opaque 500) and surfaces safe /api/health flags', async () => {
  const saved = {
    proj: process.env.FIREBASE_ADMIN_PROJECT_ID,
    email: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
    key: process.env.FIREBASE_ADMIN_PRIVATE_KEY,
    dbUrl: process.env.FIREBASE_ADMIN_DATABASE_URL,
  };

  try {
    // 1. Pasted JSON service-account object instead of PEM -> flagged safely, 503 UNCONFIGURED
    process.env.FIREBASE_ADMIN_PROJECT_ID = 'demo-proj';
    process.env.FIREBASE_ADMIN_CLIENT_EMAIL = 'svc@demo-proj.iam.gserviceaccount.com';
    process.env.FIREBASE_ADMIN_PRIVATE_KEY = '{"type":"service_account","private_key":"-----BEGIN PRIVATE KEY-----..."}';
    process.env.FIREBASE_ADMIN_DATABASE_URL = 'not-a-valid-url';

    const healthJson = makeMockReqRes('GET', '/api/health', { __route: '/api/health' });
    await publicRouter(healthJson.req, healthJson.res);
    assert.equal(healthJson.res.statusCode, 200);
    const h = healthJson.getJson();
    assert.equal(h.firebaseAdminConfigured, false);
    assert.equal(h.firebaseAdminPrivateKeyFormat, 'JSON_OBJECT');
    assert.equal(h.firebaseAdminPrivateKeyIssue, 'JSON_OBJECT_INSTEAD_OF_PEM');
    assert.equal(h.firebaseAdminDatabaseUrlInvalid, true);
    assert.equal(JSON.stringify(h).includes('service_account'), false);

    // 2. Trailing comma / escaped newlines -> flagged at ENV_VALIDATION as 503 UNCONFIGURED with variable name & code
    process.env.FIREBASE_ADMIN_PRIVATE_KEY =
      '"-----BEGIN PRIVATE KEY-----\\\\nNOT_A_REAL_KEY\\\\n-----END PRIVATE KEY-----\\\\n",';

    const badKeyPost = makeMockReqRes('POST', '/api/v1/institution-requests', {
      __route: '/api/v1/institution-requests',
    });
    (badKeyPost.req as any).body = {
      institutionName: 'Sample Engineering College',
      requestedSlug: 'sample-eng',
      officialEmail: 'registrar@sample-eng.edu',
      contactFullName: 'Registrar Name',
    };
    await publicRouter(badKeyPost.req, badKeyPost.res);
    assert.equal(badKeyPost.res.statusCode, 503);
    assert.equal(badKeyPost.getJson()?.error?.code, 'FIREBASE_ADMIN_UNCONFIGURED');
    assert.match(String(badKeyPost.getJson()?.error?.message), /FIREBASE_ADMIN_PRIVATE_KEY \(TRAILING_COMMA\)/);

    // 3. Valid Format A multiline PEM headers but corrupted key data -> caught safely as INVALID_PEM_KEY_DATA
    process.env.FIREBASE_ADMIN_PRIVATE_KEY = [
      '-----BEGIN PRIVATE KEY-----',
      'NOT_A_REAL_PRIVATE_KEY_BODY',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    const corruptPemPost = makeMockReqRes('POST', '/api/v1/institution-requests', {
      __route: '/api/v1/institution-requests',
    });
    (corruptPemPost.req as any).body = {
      institutionName: 'Sample Engineering College',
      requestedSlug: 'sample-eng',
      officialEmail: 'registrar@sample-eng.edu',
      contactFullName: 'Registrar Name',
    };
    await publicRouter(corruptPemPost.req, corruptPemPost.res);
    assert.equal(corruptPemPost.res.statusCode, 503);
    assert.equal(corruptPemPost.getJson()?.error?.code, 'FIREBASE_ADMIN_UNCONFIGURED');
    assert.match(String(corruptPemPost.getJson()?.error?.message), /INVALID_PEM_KEY_DATA/);
    assert.equal(JSON.stringify(corruptPemPost.getJson()).includes('NOT_A_REAL_PRIVATE_KEY_BODY'), false);

    // Public read endpoints remain 200 JSON even with broken Admin key
    const pubCtx = makeMockReqRes('GET', '/api/auth/public-context', { __route: '/api/auth/public-context' });
    await publicRouter(pubCtx.req, pubCtx.res);
    assert.equal(pubCtx.res.statusCode, 200);

    const pubList = makeMockReqRes('GET', '/api/v1/public/institutions', { __route: '/api/v1/public/institutions' });
    await publicRouter(pubList.req, pubList.res);
    assert.equal(pubList.res.statusCode, 200);

    const session = makeMockReqRes('GET', '/api/v1/auth/session', { __route: '/api/v1/auth/session' });
    await authRouter(session.req, session.res);
    assert.equal(session.res.statusCode, 200);
  } finally {
    if (saved.proj !== undefined) process.env.FIREBASE_ADMIN_PROJECT_ID = saved.proj;
    else delete process.env.FIREBASE_ADMIN_PROJECT_ID;
    if (saved.email !== undefined) process.env.FIREBASE_ADMIN_CLIENT_EMAIL = saved.email;
    else delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
    if (saved.key !== undefined) process.env.FIREBASE_ADMIN_PRIVATE_KEY = saved.key;
    else delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;
    if (saved.dbUrl !== undefined) process.env.FIREBASE_ADMIN_DATABASE_URL = saved.dbUrl;
    else delete process.env.FIREBASE_ADMIN_DATABASE_URL;
  }
});

test('Bulk import rejects formula injection, plaintext passwords, prototype pollution, oversized payloads, and platform-staff email collisions', () => {
  const state = createInitialPlatformState();
  const tenantId = state.tenants[0].tenantId;
  state.platformOperators = [
    {
      id: 'op_sec_test',
      tenantId: '__PLATFORM__',
      accountCategory: 'PLATFORM_STAFF',
      name: 'Platform Owner Test',
      email: 'owner.internal@dormex.test',
      platformRole: 'PLATFORM_OWNER',
      permissions: ['platform:manage_institutions'],
      delegations: [],
      status: 'ACTIVE',
      isLastOwnerProtected: true,
      sessionVersion: 1,
      createdByUserId: 'SYSTEM',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  // Formula detection helper
  assert.equal(containsSpreadsheetFormulaRisk('=CMD|\' /C calc\'!A0'), true);
  assert.equal(containsSpreadsheetFormulaRisk('+1+1'), true);
  assert.equal(containsSpreadsheetFormulaRisk('@SUM(1,2)'), true);
  assert.equal(containsSpreadsheetFormulaRisk('Normal Name'), false);

  // Formula injection, plaintext password & platform email collision flagged in preview
  const preview = previewBulkOrdinaryUsersImport(state, {
    tenantId,
    format: 'JSON',
    content: JSON.stringify([
      {
        name: '=HYPERLINK("http://evil")',
        email: 'bad1@example.edu',
        registrationNumber: '1SI25CS901',
      },
      {
        name: 'Has Password',
        email: 'bad2@example.edu',
        password: 'plain-text-secret',
      },
      {
        name: 'Collides Platform',
        email: 'owner.internal@dormex.test',
      },
      {
        name: 'Valid Student',
        email: 'valid.student@example.edu',
        registrationNumber: '1SI25CS999',
        department: 'CSE',
        yearOfStudy: 1,
        gender: 'MALE',
      },
    ]),
  });

  assert.equal(preview.validCount, 1);
  assert.equal(preview.errorCount, 3);
  assert.ok(preview.rows[0].errors.some((e) => e.includes('formula')));
  assert.ok(preview.rows[1].errors.some((e) => e.includes('password')));
  assert.ok(preview.rows[2].errors.some((e) => e.includes('Platform Staff')));

  // Prototype pollution rejected with 400
  assert.throws(
    () =>
      previewBulkOrdinaryUsersImport(state, {
        tenantId,
        format: 'JSON',
        content: '[{"__proto__":{"isAdmin":true},"name":"Test","email":"x@example.edu"}]',
      }),
    (err: any) => err?.code === 'INVALID_IMPORT_PAYLOAD' && err?.statusCode === 400
  );

  // Oversized payload (> 1 MB) rejected with 413
  const huge = 'a'.repeat(1_050_000);
  assert.throws(
    () => previewBulkOrdinaryUsersImport(state, { tenantId, format: 'CSV', content: huge }),
    (err: any) => err?.code === 'PAYLOAD_TOO_LARGE' && err?.statusCode === 413
  );

  // Standardized CSV templates are complete and formula-safe
  const templates = getInstitutionalImportTemplates();
  const entities = new Set(templates.map((t) => t.entity));
  for (const required of ['departments', 'academic_years', 'buildings', 'floors', 'rooms', 'seats', 'staff', 'students']) {
    assert.ok(entities.has(required), `Missing template for entity ${required}`);
  }
  for (const tpl of templates) {
    assert.ok(!tpl.requiredColumns.includes('password'), `Template ${tpl.entity} must not require password`);
    const lines = tpl.csvHeaderAndExample.split('\n');
    for (const line of lines) {
      for (const cell of line.split(',')) {
        assert.equal(containsSpreadsheetFormulaRisk(cell), false, `Unsafe cell in ${tpl.entity}: ${cell}`);
      }
    }
  }
});

test('Server returns structured JSON 404 for unknown /api/*, 400 for malformed JSON, enforces Permissions-Policy, and enforces granular invite-admin RBAC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-onboard-sec-'));
  const srv = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    customUploadsDir: path.join(tmpDir, 'uploads'),
    customQueuePath: path.join(tmpDir, 'queue.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', () => resolve()));
  const port = ((srv.httpServer as Server).address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Unknown /api/* -> structured JSON 404 + Permissions-Policy header
    const res404 = await fetch(`${base}/api/v1/does-not-exist`);
    assert.equal(res404.status, 404);
    assert.ok(res404.headers.get('permissions-policy'));
    const body404 = await res404.json();
    assert.equal(body404.ok, false);
    assert.equal(body404.error?.code, 'API_ENDPOINT_NOT_FOUND');

    // 2. Malformed JSON -> 400 INVALID_JSON (not 500)
    const resBadJson = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(resBadJson.status, 400);
    const bodyBadJson = await resBadJson.json();
    assert.equal(bodyBadJson.error?.code, 'INVALID_JSON');

    // 3. Claim Platform Owner (first-time one-time setup)
    const claimRes = await fetch(`${base}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Root Owner',
        email: 'root.owner@platform.test',
        password: 'StrongOwnerPassword!2026',
      }),
    });
    assert.equal(claimRes.status, 201);
    const ownerCookie = (claimRes.headers.get('set-cookie') || '').split(';')[0];
    const ownerCsrf = (await claimRes.json()).auth.csrfToken;

    // Second claim must fail with 409
    const claimAgain = await fetch(`${base}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Attacker',
        email: 'attacker@evil.test',
        password: 'AttackerPassword!2026',
      }),
    });
    assert.equal(claimAgain.status, 409);

    // 4. Create institution draft (no auto-populated students)
    const draftRes = await fetch(`${base}/api/v1/developer/control-plane/institutions/draft`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({
        institutionName: 'Sample Multi College',
        slug: 'sample-multi',
        institutionType: 'University',
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftTenantId = (await draftRes.json()).institution.tenantId;
    const snapAfterDraft = srv.repository.getStateSnapshot();
    assert.equal(snapAfterDraft.students.filter((s) => s.tenantId === draftTenantId).length, 0);

    // 5. invite-admin sets accountCategory = OFFICE_PERSONNEL and blocks platform-staff email collision
    const collideRes = await fetch(
      `${base}/api/v1/developer/control-plane/institutions/${encodeURIComponent(draftTenantId)}/invite-admin`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({
          fullName: 'Collision Attempt',
          email: 'root.owner@platform.test',
          canonicalRole: 'INSTITUTION_ADMIN',
        }),
      }
    );
    assert.equal(collideRes.status, 409);
    assert.equal((await collideRes.json()).error?.code, 'CROSS_BOUNDARY_IDENTITY_CONFLICT');

    const okInvite = await fetch(
      `${base}/api/v1/developer/control-plane/institutions/${encodeURIComponent(draftTenantId)}/invite-admin`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({
          fullName: 'College Admin',
          email: 'admin@sample-multi.edu',
          canonicalRole: 'INSTITUTION_ADMIN',
        }),
      }
    );
    assert.equal(okInvite.status, 201);
    const invitedData = await okInvite.json();
    const createdAdmin = srv.repository.getStateSnapshot().users.find((u) => u.id === invitedData.invitedAdmin.userId);
    assert.equal(createdAdmin?.accountCategory, 'OFFICE_PERSONNEL');

    // 6. Auditor platform staff operator cannot invoke invite-admin (403)
    const opInvite = await fetch(`${base}/api/v1/developer/control-plane/operators/invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({
        name: 'Read Only Auditor',
        email: 'auditor@platform.test',
        platformRole: 'PLATFORM_AUDITOR',
      }),
    });
    assert.equal(opInvite.status, 201);
    const { invitationToken } = await opInvite.json();

    const acceptRes = await fetch(`${base}/api/v1/developer/auth/accept-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'auditor@platform.test',
        invitationToken,
        password: 'AuditorPassword!2026',
      }),
    });
    assert.equal(acceptRes.status, 201);
    const auditorCookie = (acceptRes.headers.get('set-cookie') || '').split(';')[0];
    const auditorCsrf = (await acceptRes.json()).auth.csrfToken;

    const blockedInvite = await fetch(
      `${base}/api/v1/developer/control-plane/institutions/${encodeURIComponent(draftTenantId)}/invite-admin`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: auditorCookie,
          'X-CSRF-Token': auditorCsrf,
        },
        body: JSON.stringify({
          fullName: 'Unauthorized Admin',
          email: 'evil@sample-multi.edu',
          canonicalRole: 'INSTITUTION_OWNER',
        }),
      }
    );
    assert.equal(blockedInvite.status, 403);
  } finally {
    await srv.gracefulShutdown('TEST_DONE');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
