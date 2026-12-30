/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Regression tests for Express platform-identity parity, chunk recovery guards,
 * and dist/ exclusion of workspace prompt attachments.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isChunkLoadError } from '../lib/chunkRecovery';
import { createDormexServer } from '../../server';

test('isChunkLoadError detects Vite dynamic import and CSS preload failures', () => {
  assert.equal(
    isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/HelpCenter-123.js')),
    true
  );
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/index-abc.css')), true);
  assert.equal(isChunkLoadError(new Error('ChunkLoadError: Loading chunk 42 failed')), true);
  assert.equal(isChunkLoadError(new Error('Regular application validation error')), false);
});

test('Express production build excludes dist/assets/aistudio prompt attachments', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(distDir)) {
    return;
  }
  assert.equal(
    fs.existsSync(path.join(distDir, 'assets', 'aistudio')),
    false,
    'Workspace prompt attachments must never be emitted into dist/assets/aistudio'
  );
});

test('Express platform-identity GET/PATCH parity enforces auth, allowlist, reason, and optimistic version', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-pid-test-'));
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSecret = process.env.SESSION_SECRET;
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'regression_test_session_secret_32_bytes_minimum!';

  const server = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    customUploadsDir: path.join(tmpDir, 'uploads'),
    customQueuePath: path.join(tmpDir, 'queue.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Unauthenticated request must fail closed with 401
    const unauthRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`);
    assert.equal(unauthRes.status, 401);

    // 2. Claim platform owner session
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Regression Owner',
        email: 'reg-owner@dormex.test',
        password: 'RegressionStrong#2026',
      }),
    });
    assert.equal(claimRes.status, 201);
    const cookieHeader = (claimRes.headers.getSetCookie?.() || [])
      .map((c) => c.split(';')[0])
      .join('; ');
    assert.ok(cookieHeader.includes('dormex_session='));

    const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookieHeader },
    });
    const sessionData = (await sessionRes.json()) as { auth?: { csrfToken?: string } };
    const csrfToken = sessionData.auth?.csrfToken || '';
    assert.ok(csrfToken.length > 0);

    // 3. GET returns 200 with defaults and version
    const getRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      platformIdentity: { productName: string; version: number };
    };
    assert.equal(getJson.ok, true);
    assert.equal(typeof getJson.platformIdentity.productName, 'string');
    const initialVersion = getJson.platformIdentity.version;

    // 4. Unknown config key rejected with 400
    const badKeyRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ rogueKey: 'x', reason: 'Valid audit reason check' }),
    });
    assert.equal(badKeyRes.status, 400);

    // 5. Missing/short audit reason rejected with 400
    const shortReasonRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ defaultPageSize: 30, reason: 'ok' }),
    });
    assert.equal(shortReasonRes.status, 400);

    // 6. Valid PATCH increments version and persists
    const patchRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({
        defaultPageSize: 40,
        expectedVersion: initialVersion,
        reason: 'Regression test updating page size default',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      ok: boolean;
      platformIdentity: { defaultPageSize: number; version: number };
    };
    assert.equal(patchJson.platformIdentity.defaultPageSize, 40);
    assert.equal(patchJson.platformIdentity.version, initialVersion + 1);

    // 7. Stale expectedVersion rejected with 409
    const staleRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/platform-identity`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({
        defaultPageSize: 20,
        expectedVersion: initialVersion,
        reason: 'Stale version conflict regression test',
      }),
    });
    assert.equal(staleRes.status, 409);
  } finally {
    await server.gracefulShutdown('TEST_DONE');
    process.env.NODE_ENV = prevNodeEnv;
    process.env.SESSION_SECRET = prevSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
