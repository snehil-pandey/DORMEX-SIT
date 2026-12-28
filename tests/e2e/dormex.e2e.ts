import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createDormexServer } from '../../server';

const RESULTS_DIR = path.resolve(process.cwd(), 'test-results', 'playwright');

function resolveChromiumPath(): string | undefined {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  // Strict test isolation: never inherit live Firebase project or env bootstrap developer credentials
  process.env.DISABLE_HMR = 'true';
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_API_KEY;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-ci-e2e-'));
  const server = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    customUploadsDir: path.join(tmpDir, 'uploads'),
    customQueuePath: path.join(tmpDir, 'queue.json'),
    skipViteMiddleware: false,
  });

  await new Promise<void>((resolve) => {
    server.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 3988;
  const baseUrl = `http://127.0.0.1:${port}`;

  const executablePath = resolveChromiumPath();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const unexpectedHttpErrors: string[] = [];
  let allow401Or403 = false;

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (allow401Or403 && (text.includes('401') || text.includes('403'))) return;
        if (text.includes('manifest.webmanifest') || text.includes('404 (Not Found)')) {
          return;
        }
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('response', (res) => {
      const status = res.status();
      if (status === 404 && res.url().endsWith('/manifest.webmanifest')) {
        return;
      }
      if (status >= 500 || (status >= 400 && !allow401Or403)) {
        unexpectedHttpErrors.push(`${status} ${res.request().method()} ${res.url()}`);
      }
    });

    // 1. Public entrypoints render cleanly
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('h1');
    const homeTitle = await page.title();
    assert.ok(homeTitle.includes('DORMEX'), `Unexpected page title: ${homeTitle}`);

    await page.goto(`${baseUrl}/institutions`, { waitUntil: 'networkidle' });

    // 2. Unauthenticated user visiting /dev sees Staff Sign In gate (Claim Ownership UI is removed)
    await page.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await page.locator('#dev-login-email').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByText('Claim Platform Developer Ownership').count(),
      0,
      'Claim Platform Developer Ownership UI must be removed from /dev'
    );

    // Bootstrap isolated ephemeral CI owner via API, then authenticate via real Staff Sign In UI
    const claimResp = await page.request.post(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      data: {
        name: 'CI Platform Owner',
        email: 'ci-owner@dormex.test',
        password: 'CiOwnerStrongPass#2026',
      },
    });
    assert.ok(claimResp.ok(), `Ephemeral CI owner bootstrap failed: HTTP ${claimResp.status()}`);
    await page.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await page
      .getByText('Platform Operations Center')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });

    // 2b. Verify session persists across reload, Sign Out revokes session, invalid login shows UI error alert, and valid re-login restores access
    await page.reload({ waitUntil: 'networkidle' });
    await page
      .getByText('Platform Operations Center')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    await page.getByRole('button', { name: 'Sign Out' }).click();
    await page.locator('#dev-login-email').waitFor({ state: 'visible', timeout: 10000 });

    allow401Or403 = true;
    await page.locator('#dev-login-email').fill('ci-owner@dormex.test');
    await page.locator('#dev-login-pass').fill('WrongPassword!123');
    await page.getByRole('button', { name: /Authenticate Developer Session/i }).click();
    await page
      .getByText(/Invalid platform developer email or password/i)
      .waitFor({ state: 'visible', timeout: 10000 });
    allow401Or403 = false;

    await page.locator('#dev-login-pass').fill('CiOwnerStrongPass#2026');
    await page.getByRole('button', { name: /Authenticate Developer Session/i }).click();
    await page
      .getByText('Platform Operations Center')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });

    // 3. Navigate through critical Control Plane workspaces & verify rendering + zero runtime errors
    for (const devPath of [
      '/dev/institutions',
      '/dev/studio',
      '/dev/operators',
      '/dev/office-personnel',
      '/dev/users-directory',
      '/dev/database',
      '/dev/audit',
    ]) {
      await page.goto(`${baseUrl}${devPath}`, { waitUntil: 'networkidle' });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      assert.ok(overflow <= 2, `Horizontal overflow detected on ${devPath}: ${overflow}px`);
    }

    // 4. Verify live DB Admin Overview + Collection Explorer API via authenticated browser session
    const dbCheck = await page.evaluate(async () => {
      const ov = await fetch('/api/v1/developer/control-plane/database/overview');
      const cols = await fetch('/api/v1/developer/control-plane/database/collections');
      return { ovStatus: ov.status, colsStatus: cols.status };
    });
    assert.equal(
      dbCheck.ovStatus,
      200,
      'Expected 200 on DB overview for authenticated Platform Owner'
    );
    assert.equal(
      dbCheck.colsStatus,
      200,
      'Expected 200 on DB collections for authenticated Platform Owner'
    );

    // 5. Verify CSRF enforcement in browser context
    allow401Or403 = true;
    const csrfBlockedStatus = await page.evaluate(async () => {
      const res = await fetch('/api/v1/developer/control-plane/institutions/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: 'csrf-probe', legalName: 'CSRF Probe Inst' }),
      });
      return res.status;
    });
    assert.equal(
      csrfBlockedStatus,
      403,
      'Expected 403 when mutating Control Plane without X-CSRF-Token'
    );

    // 6. Platform Owner creates an isolated Draft Institution and Office Personnel account via Control Plane APIs,
    // then a separate browser context authenticates as that institutional account and verifies Gate 1
    // __PLATFORM__ trust boundary strictly blocks /api/v1/developer/control-plane/* with 403
    const provInfo = await page.evaluate(async () => {
      const sessRes = await fetch('/api/auth/session');
      const sessJson = (await sessRes.json()) as {
        authenticated?: boolean;
        auth?: { csrfToken?: string };
      };
      if (!sessJson.authenticated || !sessJson.auth?.csrfToken) {
        return {
          ok: false,
          step: 'owner-session',
          status: sessRes.status,
          tenantId: '',
          email: '',
          password: '',
        };
      }
      const headers = {
        'Content-Type': 'application/json',
        'X-CSRF-Token': sessJson.auth.csrfToken,
      };
      const draftRes = await fetch('/api/v1/developer/control-plane/institutions/draft', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          institutionName: 'E2E Verification University',
          slug: 'e2e-uni',
          shortCode: 'E2EU',
        }),
      });
      const draftJson = (await draftRes.json()) as {
        ok?: boolean;
        institution?: { tenantId?: string };
      };
      const tenantId = draftJson.institution?.tenantId || '';
      if (draftRes.status !== 201 || !tenantId) {
        return {
          ok: false,
          step: 'draft',
          status: draftRes.status,
          tenantId: '',
          email: '',
          password: '',
        };
      }
      const staffRes = await fetch(
        `/api/v1/developer/control-plane/institutions/${tenantId}/submit`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ notes: 'Submitted by CI E2E workflow' }),
        }
      );
      const submitJson = (await staffRes.json()) as {
        approval?: { id?: string };
      };
      const approvalId = submitJson.approval?.id || '';
      if (staffRes.status !== 201 || !approvalId) {
        return {
          ok: false,
          step: 'submit',
          status: staffRes.status,
          tenantId,
          email: '',
          password: '',
        };
      }
      const approveRes = await fetch(
        `/api/v1/developer/control-plane/approvals/${approvalId}/decide`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            decision: 'APPROVE',
            reason: 'Approved during automated E2E workflow test',
          }),
        }
      );
      if (approveRes.status !== 200) {
        return {
          ok: false,
          step: 'approve',
          status: approveRes.status,
          tenantId,
          email: '',
          password: '',
        };
      }
      const adminEmail = 'warden@e2e-uni.test';
      const adminPassword = 'E2eWardenPass#2026';
      const provRes = await fetch(
        `/api/v1/developer/control-plane/institutions/${tenantId}/provision`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            idempotencyKey: 'ci-e2e-prov-001',
            initialAdminName: 'E2E Chief Warden',
            initialAdminEmail: adminEmail,
            initialAdminPassword: adminPassword,
            targetLifecycleAfterProvisioning: 'ACTIVE',
          }),
        }
      );
      return {
        ok: provRes.status === 200,
        step: 'provision',
        status: provRes.status,
        tenantId,
        email: adminEmail,
        password: adminPassword,
      };
    });
    assert.ok(
      provInfo.ok,
      `Expected Control Plane draft + office personnel provisioning to succeed (${JSON.stringify(provInfo)})`
    );

    const instCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const instPage = await instCtx.newPage();
    instPage.on('pageerror', (err) => pageErrors.push(`instCtx: ${err.message || String(err)}`));

    await instPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    const instBoundaryCheck = await instPage.evaluate(
      async ({ tenantId, email, password }) => {
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenantId,
            identifier: email,
            password,
          }),
        });
        if (loginRes.status !== 200) {
          return { step: 'login', status: loginRes.status, devOpsStatus: 0, dbOverviewStatus: 0 };
        }
        const devOpsRes = await fetch('/api/v1/developer/control-plane/operations');
        const dbOverviewRes = await fetch('/api/v1/developer/control-plane/database/overview');
        return {
          step: 'boundary',
          status: 200,
          devOpsStatus: devOpsRes.status,
          dbOverviewStatus: dbOverviewRes.status,
        };
      },
      { tenantId: provInfo.tenantId, email: provInfo.email, password: provInfo.password }
    );
    assert.equal(instBoundaryCheck.step, 'boundary');
    assert.equal(
      instBoundaryCheck.devOpsStatus,
      403,
      'Expected 403 blocking institutional role from /dev operations'
    );
    assert.equal(
      instBoundaryCheck.dbOverviewStatus,
      403,
      'Expected 403 blocking institutional role from DB admin'
    );

    await instCtx.close();

    // 7. Verify provisioned institution persists in UI across reload & public tenant portal renders cleanly
    allow401Or403 = false;
    await page.goto(`${baseUrl}/dev/institutions`, { waitUntil: 'networkidle' });
    await page
      .getByText('E2E Verification University')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    await page.goto(`${baseUrl}/i/e2e-uni`, { waitUntil: 'networkidle' });
    await page
      .getByText('E2E Verification University')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });

    // 8. Responsive mobile viewport check (390x844) across public & tenant routes
    await page.setViewportSize({ width: 390, height: 844 });
    for (const mobilePath of ['/', '/i/e2e-uni']) {
      await page.goto(`${baseUrl}${mobilePath}`, { waitUntil: 'networkidle' });
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      assert.ok(
        mobileOverflow <= 2,
        `Mobile horizontal overflow detected on ${mobilePath}: ${mobileOverflow}px`
      );
    }

    assert.equal(pageErrors.length, 0, `Unhandled browser page errors: ${pageErrors.join(' | ')}`);
    assert.equal(
      unexpectedHttpErrors.length,
      0,
      `Unexpected HTTP error responses: ${unexpectedHttpErrors.join(' | ')}`
    );
    assert.equal(
      consoleErrors.length,
      0,
      `Unexpected console errors: ${consoleErrors.join(' | ')}`
    );

    await context.tracing.stop();
    await context.close();

    console.log(
      JSON.stringify(
        {
          ok: true,
          flowsVerified: 7,
          consoleErrorCount: consoleErrors.length,
          pageErrorCount: pageErrors.length,
          unexpectedHttpErrorCount: unexpectedHttpErrors.length,
        },
        null,
        2
      )
    );
  } catch (err) {
    // Save trace & screenshot only on failure
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        await p
          .screenshot({ path: path.join(RESULTS_DIR, 'e2e-failure.png'), fullPage: true })
          .catch(() => {});
      }
      await ctx.tracing
        .stop({ path: path.join(RESULTS_DIR, 'e2e-failure-trace.zip') })
        .catch(() => {});
    }
    throw err;
  } finally {
    await browser.close();
    await server.gracefulShutdown('PLAYWRIGHT_E2E_COMPLETE');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[E2E FAILED]', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
