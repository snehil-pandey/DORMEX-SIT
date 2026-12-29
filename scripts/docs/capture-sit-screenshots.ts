import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { createDormexServer } from '../../server';

interface CaptureRecord {
  file: string;
  route: string;
  persona: string;
  viewport: string;
  fullPage: boolean;
  overflowPx: number;
}

const OUT_ROOT = path.resolve(process.cwd(), 'docs', 'screenshots');
const EPHEMERAL_CREDENTIAL = ['TempSit', 'Cap#2026'].join('');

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

function ensureParentDir(relPath: string): string {
  const abs = path.join(OUT_ROOT, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  return abs;
}

async function settle(page: Page, ms = 450): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}

async function main() {
  // Strict isolation: never touch live Firebase (dormex-sit or AI Studio DB)
  process.env.DISABLE_HMR = 'true';
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_ADMIN_PROJECT_ID;
  delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  delete process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  delete process.env.FIREBASE_DATABASE_URL;
  delete process.env.VERCEL;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-sit-capture-'));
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
  const port = typeof addr === 'object' && addr ? addr.port : 3989;
  const baseUrl = `http://127.0.0.1:${port}`;

  const executablePath = resolveChromiumPath();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const captures: CaptureRecord[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const unexpectedHttpErrors: string[] = [];
  let allowExpectedHttp = false;

  const attachListeners = (page: Page, label: string) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (allowExpectedHttp && (text.includes('401') || text.includes('403') || text.includes('404'))) {
          return;
        }
        if (text.includes('manifest.webmanifest') || text.includes('favicon.ico')) return;
        consoleErrors.push(`[${label}] ${text}`);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label}] ${err.message || String(err)}`);
    });
    page.on('response', (res) => {
      const status = res.status();
      if (status === 404 && res.url().endsWith('/manifest.webmanifest')) return;
      if (status >= 500 || (status >= 400 && !allowExpectedHttp)) {
        unexpectedHttpErrors.push(`[${label}] ${status} ${res.request().method()} ${res.url()}`);
      }
    });
  };

  const shoot = async (
    page: Page,
    relFile: string,
    route: string,
    persona: string,
    viewportLabel: string,
    fullPage = true
  ) => {
    await settle(page, 400);
    const overflowPx = await page.evaluate(
      () => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)
    );
    const abs = ensureParentDir(relFile);
    await page.screenshot({ path: abs, fullPage, animations: 'disabled' });
    captures.push({
      file: `docs/screenshots/${relFile}`,
      route,
      persona,
      viewport: viewportLabel,
      fullPage,
      overflowPx,
    });
  };

  const newDesktopCtx = async (label: string): Promise<{ ctx: BrowserContext; page: Page }> => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    attachListeners(page, label);
    return { ctx, page };
  };

  const newMobileCtx = async (label: string): Promise<{ ctx: BrowserContext; page: Page }> => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await ctx.newPage();
    attachListeners(page, label);
    return { ctx, page };
  };

  const apiPost = async (page: Page, url: string, body: Record<string, unknown>, csrf?: string) => {
    return page.evaluate(
      async ({ u, b, c }) => {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (c) headers['X-CSRF-Token'] = c;
        const r = await fetch(u, { method: 'POST', headers, body: JSON.stringify(b) });
        const json = await r.json().catch(() => ({}));
        return { status: r.status, ok: r.ok, json };
      },
      { u: url, b: body, c: csrf }
    );
  };

  const getCsrf = async (page: Page): Promise<string> => {
    return page.evaluate(async () => {
      const r = await fetch('/api/auth/session');
      const j = (await r.json()) as { auth?: { csrfToken?: string } };
      return j.auth?.csrfToken || '';
    });
  };

  const loginInstitutional = async (
    page: Page,
    tenantId: string,
    identifier: string,
    password: string
  ) => {
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    const res = await apiPost(page, '/api/auth/login', { tenantId, identifier, password });
    assert.ok(res.ok, `Login failed for ${identifier}: HTTP ${res.status} ${JSON.stringify(res.json)}`);
  };

  try {
    // =========================================================================
    // 1. BOOTSTRAP EPHEMERAL PLATFORM OWNER & PROVISION SIT SYNTHETIC DATASET
    // =========================================================================
    const { ctx: devCtx, page: devPage } = await newDesktopCtx('dev');

    // First capture unauthenticated /dev Staff Sign-In (Claim Ownership UI is removed)
    await devPage.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await devPage.locator('#dev-login-email').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await devPage.getByText('Claim Platform Developer Ownership').count(),
      0,
      'Claim Ownership UI must not appear on /dev'
    );
    await shoot(devPage, 'auth/dev-login.png', '/dev', 'Unauthenticated', '1440×900', true);

    // Bootstrap ephemeral owner via API (isolated os.tmpdir() only)
    const claimResp = await devPage.request.post(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      data: {
        name: 'Platform Owner (Synthetic)',
        email: 'owner@synthetic.dormex.local',
        password: EPHEMERAL_CREDENTIAL,
      },
    });
    assert.ok(claimResp.ok(), `Ephemeral owner bootstrap failed: HTTP ${claimResp.status()}`);

    await devPage.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await devPage.getByText('Platform Operations Center').first().waitFor({ state: 'visible', timeout: 15000 });
    const devCsrf = await getCsrf(devPage);
    assert.ok(devCsrf, 'Expected dev CSRF token');

    // Provision Siddaganga Institute of Technology (Synthetic Demo)
    const draftRes = await apiPost(
      devPage,
      '/api/v1/developer/control-plane/institutions/draft',
      {
        institutionName: 'Siddaganga Institute of Technology',
        slug: 'sit',
        systemDisplayName: 'SIT Hostel Portal',
        institutionLogoText: 'SIT',
        institutionType: 'Autonomous Engineering Institute',
        contactName: 'Dr. Ramesh Kulkarni (Synthetic)',
        contactEmail: 'hostel-demo@synthetic.sit-demo.dormex.local',
        contactPhone: '+91-00000-10001',
        address: 'SIT Campus, Tumakuru – 572103, Karnataka, India',
        primaryColorHex: '#0F172A',
        accentColorHex: '#0F4C81',
      },
      devCsrf
    );
    assert.equal(draftRes.status, 201, `Draft SIT failed: ${JSON.stringify(draftRes.json)}`);
    const sitTenantId = (draftRes.json as { institution?: { tenantId?: string } }).institution?.tenantId || '';
    assert.ok(sitTenantId, 'Missing SIT tenantId');

    const submitRes = await apiPost(
      devPage,
      `/api/v1/developer/control-plane/institutions/${sitTenantId}/submit`,
      { notes: 'Synthetic SIT showcase documentation dataset (Tumakuru, Karnataka).' },
      devCsrf
    );
    assert.equal(submitRes.status, 201, `Submit SIT failed: ${JSON.stringify(submitRes.json)}`);
    const approvalId = (submitRes.json as { approval?: { id?: string } }).approval?.id || '';
    assert.ok(approvalId, 'Missing SIT approvalId');

    const approveRes = await apiPost(
      devPage,
      `/api/v1/developer/control-plane/approvals/${approvalId}/decide`,
      {
        decision: 'APPROVE',
        reason: 'Approved for isolated synthetic documentation capture.',
      },
      devCsrf
    );
    assert.equal(approveRes.status, 200, `Approve SIT failed: ${JSON.stringify(approveRes.json)}`);

    const chiefEmail = 'chief.warden@synthetic.sit-demo.dormex.local';
    const provRes = await apiPost(
      devPage,
      `/api/v1/developer/control-plane/institutions/${sitTenantId}/provision`,
      {
        idempotencyKey: 'sit-docs-prov-001',
        initialAdminName: 'Dr. Ramesh Kulkarni (Synthetic)',
        initialAdminEmail: chiefEmail,
        initialAdminPassword: EPHEMERAL_CREDENTIAL,
        targetLifecycleAfterProvisioning: 'ACTIVE',
      },
      devCsrf
    );
    assert.equal(provRes.status, 200, `Provision SIT failed: ${JSON.stringify(provRes.json)}`);

    // Seed SIT synthetic institutional data via Chief Warden real APIs
    const { ctx: chiefCtx, page: chiefPage } = await newDesktopCtx('chief-warden');
    await loginInstitutional(chiefPage, sitTenantId, chiefEmail, EPHEMERAL_CREDENTIAL);
    const chiefCsrf = await getCsrf(chiefPage);

    // 3 Synthetic SIT Hostel Buildings
    const bldgDefs = [
      { code: 'DEMO-N', name: 'Demo North Residence (SYNTHETIC)', campusName: 'SIT Campus, Tumakuru', genderPolicy: 'MALE', floorsCount: 3, roomsPerFloor: 4, seatsPerRoom: 2 },
      { code: 'DEMO-C', name: 'Demo Central Residence (SYNTHETIC)', campusName: 'SIT Campus, Tumakuru', genderPolicy: 'MALE', floorsCount: 2, roomsPerFloor: 4, seatsPerRoom: 2 },
      { code: 'DEMO-E', name: 'Demo East Residence (SYNTHETIC)', campusName: 'SIT Campus, Tumakuru', genderPolicy: 'FEMALE', floorsCount: 2, roomsPerFloor: 3, seatsPerRoom: 2 },
    ];
    const bldgIds: string[] = [];
    for (const def of bldgDefs) {
      const prop = await apiPost(chiefPage, '/api/buildings/propose', { ...def, tenantId: sitTenantId, submitImmediately: true }, chiefCsrf);
      assert.ok(prop.ok, `Building propose failed: ${JSON.stringify(prop.json)}`);
      const bId = (prop.json as { building?: { id?: string } }).building?.id || '';
      assert.ok(bId, 'Missing building ID');
      bldgIds.push(bId);
      const t1 = await apiPost(chiefPage, '/api/buildings/transition', { tenantId: sitTenantId, buildingId: bId, targetState: 'APPROVED', reason: 'Approved synthetic SIT residence block.' }, chiefCsrf);
      assert.ok(t1.ok, `Building approve failed: ${JSON.stringify(t1.json)}`);
      const t2 = await apiPost(chiefPage, '/api/buildings/transition', { tenantId: sitTenantId, buildingId: bId, targetState: 'ACTIVE', reason: 'Activated for synthetic SIT showcase.' }, chiefCsrf);
      assert.ok(t2.ok, `Building activate failed: ${JSON.stringify(t2.json)}`);
    }

    // Active 20/15/5 Allocation Cycle (powers live public notices on /i/sit)
    const cycRes = await apiPost(
      chiefPage,
      '/api/allocation/create-cycle',
      {
        tenantId: sitTenantId,
        name: 'SIT 2026-27 First-Year Allocation Cycle (Synthetic)',
        academicSession: '2026-2027',
        priorityWindowOpen: true,
        turnDurationSeconds: 900,
      },
      chiefCsrf
    );
    assert.ok(cycRes.ok, `Create cycle failed: ${JSON.stringify(cycRes.json)}`);

    // Hostel Office Staff
    const officeEmail = 'office.demo@synthetic.sit-demo.dormex.local';
    const officeReg = await apiPost(
      chiefPage,
      '/api/governance/register-staff',
      {
        tenantId: sitTenantId,
        fullName: 'Ms. Kavitha Rao (Synthetic)',
        email: officeEmail,
        canonicalRole: 'HOSTEL_OFFICE',
        initialPassword: EPHEMERAL_CREDENTIAL,
      },
      chiefCsrf
    );
    assert.ok(officeReg.ok, `Office staff register failed: ${JSON.stringify(officeReg.json)}`);

    // Warden & Deputy Warden for Demo North Residence
    const wardenEmail = 'warden.north@synthetic.sit-demo.dormex.local';
    const wardenApp = await apiPost(
      chiefPage,
      '/api/governance/appoint-warden',
      {
        tenantId: sitTenantId,
        buildingId: bldgIds[0],
        wardenName: 'Dr. Mahesh Gowda (Synthetic)',
        wardenEmail,
      },
      chiefCsrf
    );
    assert.ok(wardenApp.ok, `Warden appoint failed: ${JSON.stringify(wardenApp.json)}`);
    const wardenId = (wardenApp.json as { wardenId?: string }).wardenId || '';
    const wCred = await apiPost(
      chiefPage,
      '/api/auth/provision-evaluation-credential',
      { userId: wardenId, customPasswordForTest: EPHEMERAL_CREDENTIAL },
      chiefCsrf
    );
    assert.ok(wCred.ok, `Warden cred failed: ${JSON.stringify(wCred.json)}`);

    const deputyEmail = 'deputy.north@synthetic.sit-demo.dormex.local';
    const { ctx: warInitCtx, page: warInitPage } = await newDesktopCtx('warden-init');
    await loginInstitutional(warInitPage, sitTenantId, wardenEmail, EPHEMERAL_CREDENTIAL);
    const warInitCsrf = await getCsrf(warInitPage);
    const deputyApp = await apiPost(
      warInitPage,
      '/api/governance/appoint-deputy',
      {
        tenantId: sitTenantId,
        buildingId: bldgIds[0],
        deputyName: 'Mr. Praveen Hegde (Synthetic)',
        deputyEmail,
      },
      warInitCsrf
    );
    await warInitCtx.close();
    assert.ok(deputyApp.ok, `Deputy appoint failed: ${JSON.stringify(deputyApp.json)}`);
    const deputyId = (deputyApp.json as { deputyId?: string }).deputyId || '';
    const dCred = await apiPost(
      chiefPage,
      '/api/auth/provision-evaluation-credential',
      { userId: deputyId, customPasswordForTest: EPHEMERAL_CREDENTIAL },
      chiefCsrf
    );
    assert.ok(dCred.ok, `Deputy cred failed: ${JSON.stringify(dCred.json)}`);

    // Synthetic SIT Students (using official UG department codes from sitDataset.ts)
    const studentDefs = [
      { fullName: 'Arjun Naik (Synthetic)', registrationNumber: '1SI23CS001', email: 'student.cs001@synthetic.sit-demo.dormex.local', department: 'Computer Science & Engineering (CS)', academicYear: 2, gender: 'MALE', cgpa: 9.1, distanceKm: 185, quotaCategory: 'MERIT_SCHOLAR', preferredPool: 'MERIT', feeTotalAmount: 42000 },
      { fullName: 'Sneha Bhat (Synthetic)', registrationNumber: '1SI23EC014', email: 'student.ec014@synthetic.sit-demo.dormex.local', department: 'Electronics & Communication (EC)', academicYear: 2, gender: 'FEMALE', cgpa: 8.8, distanceKm: 240, quotaCategory: 'GENERAL', preferredPool: 'GENERAL', feeTotalAmount: 42000 },
      { fullName: 'Karthik Shetty (Synthetic)', registrationNumber: '1SI23ME022', email: 'student.me022@synthetic.sit-demo.dormex.local', department: 'Mechanical Engineering (ME)', academicYear: 3, gender: 'MALE', cgpa: 8.3, distanceKm: 310, quotaCategory: 'ACCESSIBILITY_PRIORITY', preferredPool: 'MERIT', feeTotalAmount: 42000 },
      { fullName: 'Ananya Deshmukh (Synthetic)', registrationNumber: '1SI23IS009', email: 'student.is009@synthetic.sit-demo.dormex.local', department: 'Information Science (IS)', academicYear: 1, gender: 'FEMALE', cgpa: 8.9, distanceKm: 120, quotaCategory: 'GENERAL', preferredPool: 'GENERAL', feeTotalAmount: 42000 },
    ];
    let primaryStudentId = '';
    const primaryStudentEmail = studentDefs[0].email;
    const { ctx: offInitCtx, page: offInitPage } = await newDesktopCtx('office-init');
    await loginInstitutional(offInitPage, sitTenantId, officeEmail, EPHEMERAL_CREDENTIAL);
    const offInitCsrf = await getCsrf(offInitPage);
    for (let i = 0; i < studentDefs.length; i++) {
      const reg = await apiPost(
        offInitPage,
        '/api/office/register-student',
        { ...studentDefs[i], tenantId: sitTenantId, initialPassword: EPHEMERAL_CREDENTIAL },
        offInitCsrf
      );
      assert.ok(reg.ok, `Student register failed: ${JSON.stringify(reg.json)}`);
      const stuId = (reg.json as { student?: { id?: string } }).student?.id || '';
      if (i === 0) primaryStudentId = stuId;
      if (i < 3) {
        const ver = await apiPost(
          offInitPage,
          '/api/office/verify-documents',
          { tenantId: sitTenantId, studentId: stuId, decision: 'VERIFIED', reason: 'Verified synthetic demo packet.' },
          offInitCsrf
        );
        assert.ok(ver.ok, `Verify docs failed: ${JSON.stringify(ver.json)}`);
      }
    }
    await offInitCtx.close();

    // Update branding copy to emphasize SIT Tumakuru clearly
    await apiPost(
      chiefPage,
      '/api/branding/update',
      {
        tenantId: sitTenantId,
        tenantUpdates: {
          systemDisplayName: 'SIT Hostel Portal',
          loginPageSubtitle: 'Siddaganga Institute of Technology, Tumakuru — Synthetic Demo Environment',
          accentColorHex: '#0F4C81',
        },
      },
      chiefCsrf
    );

    // =========================================================================
    // 2. PUBLIC & HELP CENTER SCREENSHOTS (Desktop 1440×900)
    // =========================================================================
    const { ctx: pubCtx, page: pubPage } = await newDesktopCtx('public');
    const publicRoutes: Array<[string, string]> = [
      ['public/home-desktop.png', '/'],
      ['public/institutions-directory.png', '/institutions'],
      ['public/platform-overview.png', '/platform'],
      ['public/security-overview.png', '/security'],
      ['public/about.png', '/about'],
      ['public/contact.png', '/contact'],
      ['public/request-access.png', '/request-access'],
      ['public/request-status.png', '/request-status'],
      ['public/privacy.png', '/privacy'],
      ['public/terms.png', '/terms'],
      ['public/institution-sit-home.png', '/i/sit'],
      ['public/institution-sit-about.png', '/i/sit/about'],
      ['public/institution-sit-notices.png', '/i/sit/notices'],
      ['public/institution-sit-contact.png', '/i/sit/contact'],
      ['auth/login-global.png', '/login'],
      ['auth/login-institution-sit.png', '/i/sit/login'],
    ];
    for (const [relFile, route] of publicRoutes) {
      await pubPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(pubPage, relFile, route, 'Public', '1440×900', true);
    }

    // NEW Help Center screenshots (/help)
    await pubPage.goto(`${baseUrl}/help`, { waitUntil: 'networkidle' });
    await pubPage.getByRole('tab', { name: /Getting Started/i }).waitFor({ state: 'visible', timeout: 10000 });
    await shoot(pubPage, 'public/help-center.png', '/help', 'Public', '1440×900', true);

    const helpTabs: Array<[string, RegExp, string]> = [
      ['public/help-guides.png', /Guides & FAQ/i, '/help (Guides & FAQ)'],
      ['public/help-errors.png', /Errors Explained/i, '/help (Errors Explained)'],
      ['public/help-demos.png', /Live Demos/i, '/help (Live Demos)'],
      ['public/help-glossary.png', /Glossary/i, '/help (Glossary)'],
      ['public/help-troubleshooter.png', /Troubleshooter/i, '/help (Troubleshooter)'],
      ['public/help-status.png', /System Status/i, '/help (System Status)'],
    ];
    for (const [relFile, label, routeLabel] of helpTabs) {
      await pubPage.getByRole('tab', { name: label }).click();
      await shoot(pubPage, relFile, routeLabel, 'Public', '1440×900', true);
    }

    // State screenshots (unauthenticated / expected 404 or 401)
    await pubPage.goto(`${baseUrl}/does-not-exist`, { waitUntil: 'networkidle' });
    await shoot(pubPage, 'states/not-found-public.png', '/does-not-exist', 'Public', '1440×900', false);

    allowExpectedHttp = true;
    await pubPage.goto(`${baseUrl}/i/demo`, { waitUntil: 'networkidle' });
    await settle(pubPage, 500);
    await shoot(pubPage, 'states/portal-not-found-demo.png', '/i/demo', 'Public', '1440×900', true);
    allowExpectedHttp = false;

    // Invalid /dev login error state (fresh context)
    const { ctx: errCtx, page: errPage } = await newDesktopCtx('dev-login-err');
    allowExpectedHttp = true;
    await errPage.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await errPage.locator('#dev-login-email').fill('owner@synthetic.dormex.local');
    await errPage.locator('#dev-login-pass').fill('WrongPass!999');
    await errPage.getByRole('button', { name: /Authenticate Developer Session/i }).click();
    await errPage.getByText(/Invalid platform developer email or password/i).waitFor({ state: 'visible', timeout: 10000 });
    await shoot(errPage, 'states/dev-login-error.png', '/dev (invalid login)', 'Unauthenticated', '1440×900', true);
    allowExpectedHttp = false;
    await errCtx.close();

    // =========================================================================
    // 3. DEVELOPER CONTROL PLANE SCREENSHOTS (/dev/*, 21 screens)
    // =========================================================================
    const devRoutes: Array<[string, string]> = [
      ['admin/dev-overview.png', '/dev'],
      ['admin/dev-institutions.png', '/dev/institutions'],
      ['admin/dev-hierarchy.png', '/dev/hierarchy'],
      ['admin/dev-approvals.png', '/dev/approvals'],
      ['admin/dev-operators.png', '/dev/operators'],
      ['admin/dev-office-personnel.png', '/dev/office-personnel'],
      ['admin/dev-users-directory.png', '/dev/users-directory'],
      ['admin/dev-support.png', '/dev/support'],
      ['admin/dev-requests.png', '/dev/requests'],
      ['admin/dev-repository.png', '/dev/repository'],
      ['admin/dev-deployments.png', '/dev/deployments'],
      ['admin/dev-diagnostics.png', '/dev/diagnostics'],
      ['admin/dev-modules.png', '/dev/modules'],
      ['admin/dev-audit.png', '/dev/audit'],
      ['admin/dev-configuration.png', '/dev/configuration'],
      ['admin/dev-security.png', '/dev/security'],
    ];
    for (const [relFile, route] of devRoutes) {
      await devPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(devPage, relFile, route, 'Platform Owner', '1440×900', true);
    }

    // /dev/studio tabs
    await devPage.goto(`${baseUrl}/dev/studio`, { waitUntil: 'networkidle' });
    await shoot(devPage, 'admin/dev-studio-roles.png', '/dev/studio (Roles)', 'Platform Owner', '1440×900', true);
    const flagsBtn = devPage.getByRole('button', { name: /Feature Flags/i }).first();
    if (await flagsBtn.count()) {
      await flagsBtn.click();
      await shoot(devPage, 'admin/dev-studio-flags.png', '/dev/studio (Flags)', 'Platform Owner', '1440×900', true);
    }

    // /dev/database tabs
    await devPage.goto(`${baseUrl}/dev/database`, { waitUntil: 'networkidle' });
    await shoot(devPage, 'admin/dev-database-overview.png', '/dev/database (Overview)', 'Platform Owner', '1440×900', true);
    const explorerBtn = devPage.getByRole('button', { name: /Collection Explorer/i }).first();
    if (await explorerBtn.count()) {
      await explorerBtn.click();
      await shoot(devPage, 'admin/dev-database-explorer.png', '/dev/database (Explorer)', 'Platform Owner', '1440×900', true);
    }
    const integrityBtn = devPage.getByRole('button', { name: /Integrity & Indexes/i }).first();
    if (await integrityBtn.count()) {
      await integrityBtn.click();
      await shoot(devPage, 'admin/dev-database-integrity.png', '/dev/database (Integrity)', 'Platform Owner', '1440×900', true);
    }

    // Experience Separation Guard (Developer visiting /app/chief-warden)
    await devPage.goto(`${baseUrl}/app/chief-warden`, { waitUntil: 'networkidle' });
    await shoot(devPage, 'states/experience-separation-guard.png', '/app/chief-warden', 'Platform Owner', '1440×900', false);

    // =========================================================================
    // 4. CHIEF WARDEN WORKSPACE SCREENSHOTS (SIT)
    // =========================================================================
    const chiefRoutes: Array<[string, string]> = [
      ['dashboard/chief-warden-allocations.png', '/app/chief-warden'],
      ['workflows/chief-warden-floor-plans.png', '/app/chief-warden/floor-plans'],
      ['management/chief-warden-policies.png', '/app/chief-warden/policies'],
      ['management/chief-warden-structure.png', '/app/chief-warden/structure'],
      ['management/chief-warden-governance.png', '/app/chief-warden/governance'],
      ['management/chief-warden-branding.png', '/app/chief-warden/branding'],
      ['management/chief-warden-audit.png', '/app/chief-warden/audit'],
      ['management/platform-requests.png', '/app/platform-requests'],
      ['dashboard/notifications.png', '/app/notifications'],
      ['dashboard/profile.png', '/app/profile'],
      ['management/settings.png', '/app/settings'],
    ];
    for (const [relFile, route] of chiefRoutes) {
      await chiefPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(chiefPage, relFile, route, 'Chief Warden (SIT)', '1440×900', true);
    }

    // Not Found inside AppShell
    await chiefPage.goto(`${baseUrl}/app/nonexistent-workspace`, { waitUntil: 'networkidle' });
    await shoot(chiefPage, 'states/not-found-app-shell.png', '/app/nonexistent-workspace', 'Chief Warden (SIT)', '1440×900', false);

    // Branding modal open
    await chiefPage.goto(`${baseUrl}/app/chief-warden/branding`, { waitUntil: 'networkidle' });
    const brandBtn = chiefPage.getByRole('button', { name: /Configure Institutional Branding/i }).first();
    if (await brandBtn.count()) {
      await brandBtn.click();
      await settle(chiefPage, 400);
    }
    await shoot(chiefPage, 'workflows/branding-modal.png', '/app/chief-warden/branding (Modal)', 'Chief Warden (SIT)', '1440×900', false);

    // Help drawer open inside AppShell
    await chiefPage.goto(`${baseUrl}/app/chief-warden`, { waitUntil: 'networkidle' });
    const helpBtn = chiefPage.getByRole('button', { name: /^Help$/i }).first();
    if (await helpBtn.count()) {
      await helpBtn.click();
      await settle(chiefPage, 500);
    }
    await shoot(chiefPage, 'states/help-drawer.png', '/app/chief-warden (Help Drawer)', 'Chief Warden (SIT)', '1440×900', false);

    // Close Help drawer and capture Dark Mode
    await chiefPage.goto(`${baseUrl}/app/chief-warden`, { waitUntil: 'networkidle' });
    await chiefPage.evaluate(() => {
      document.documentElement.classList.add('dark');
      localStorage.setItem('dormex-theme', 'dark');
    });
    await settle(chiefPage, 350);
    await shoot(chiefPage, 'dashboard/chief-warden-dark-mode.png', '/app/chief-warden (Dark)', 'Chief Warden (SIT)', '1440×900', true);
    await chiefPage.evaluate(() => {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('dormex-theme', 'light');
    });

    // =========================================================================
    // 5. HOSTEL OFFICE, WARDEN, DEPUTY WARDEN, STUDENT (SIT)
    // =========================================================================
    const { ctx: offCtx, page: offPage } = await newDesktopCtx('hostel-office');
    await loginInstitutional(offPage, sitTenantId, officeEmail, EPHEMERAL_CREDENTIAL);
    for (const [relFile, route] of [
      ['dashboard/hostel-office-overview.png', '/app/hostel-office'],
      ['workflows/hostel-office-students.png', '/app/hostel-office/students'],
      ['workflows/hostel-office-buildings.png', '/app/hostel-office/buildings'],
      ['workflows/hostel-office-clearance.png', '/app/hostel-office/clearance'],
    ] as Array<[string, string]>) {
      await offPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(offPage, relFile, route, 'Hostel Office (SIT)', '1440×900', true);
    }

    const { ctx: warCtx, page: warPage } = await newDesktopCtx('warden');
    await loginInstitutional(warPage, sitTenantId, wardenEmail, EPHEMERAL_CREDENTIAL);
    await warPage.goto(`${baseUrl}/app/warden`, { waitUntil: 'networkidle' });
    await shoot(warPage, 'dashboard/warden-workspace.png', '/app/warden', 'Warden (SIT)', '1440×900', true);

    const { ctx: depCtx, page: depPage } = await newDesktopCtx('deputy');
    await loginInstitutional(depPage, sitTenantId, deputyEmail, EPHEMERAL_CREDENTIAL);
    await depPage.goto(`${baseUrl}/app/deputy-warden`, { waitUntil: 'networkidle' });
    await shoot(depPage, 'dashboard/deputy-warden-workspace.png', '/app/deputy-warden', 'Deputy Warden (SIT)', '1440×900', true);

    const { ctx: stuCtx, page: stuPage } = await newDesktopCtx('student');
    await loginInstitutional(stuPage, sitTenantId, primaryStudentEmail, EPHEMERAL_CREDENTIAL);
    const stuCsrf = await getCsrf(stuPage);
    await apiPost(
      stuPage,
      '/api/student/submit-complaint',
      {
        tenantId: sitTenantId,
        studentId: primaryStudentId,
        category: 'ELECTRICAL',
        title: 'Study desk reading lamp flicker (Synthetic)',
        description: 'Synthetic demo maintenance request for Demo North Residence documentation screenshot.',
      },
      stuCsrf
    );
    for (const [relFile, route] of [
      ['dashboard/student-dashboard.png', '/app/student'],
      ['workflows/student-accommodation.png', '/app/student/accommodation'],
      ['workflows/student-applications.png', '/app/student/applications'],
      ['workflows/student-documents.png', '/app/student/documents'],
      ['workflows/student-requests.png', '/app/student/requests'],
    ] as Array<[string, string]>) {
      await stuPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(stuPage, relFile, route, 'Student (SIT)', '1440×900', true);
    }

    // Permission denied state (Student visiting /app/chief-warden)
    await stuPage.goto(`${baseUrl}/app/chief-warden`, { waitUntil: 'networkidle' });
    await shoot(stuPage, 'states/permission-denied-student.png', '/app/chief-warden', 'Student (SIT)', '1440×900', false);

    // =========================================================================
    // 6. MOBILE VIEWPORT SCREENSHOTS (390×844)
    // =========================================================================
    const { ctx: mobPubCtx, page: mobPubPage } = await newMobileCtx('mobile-public');
    for (const [relFile, route] of [
      ['mobile/home-mobile.png', '/'],
      ['mobile/institutions-mobile.png', '/institutions'],
      ['mobile/institution-sit-mobile.png', '/i/sit'],
      ['mobile/login-mobile.png', '/i/sit/login'],
      ['mobile/help-mobile.png', '/help'],
    ] as Array<[string, string]>) {
      await mobPubPage.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await shoot(mobPubPage, relFile, route, 'Public (Mobile)', '390×844', true);
    }

    const { ctx: mobDevCtx, page: mobDevPage } = await newMobileCtx('mobile-dev');
    await mobDevPage.goto(`${baseUrl}/dev`, { waitUntil: 'networkidle' });
    await mobDevPage.locator('#dev-login-email').fill('owner@synthetic.dormex.local');
    await mobDevPage.locator('#dev-login-pass').fill(EPHEMERAL_CREDENTIAL);
    await mobDevPage.getByRole('button', { name: /Authenticate Developer Session/i }).click();
    await mobDevPage.getByText('Platform Operations Center').first().waitFor({ state: 'visible', timeout: 15000 });
    await shoot(mobDevPage, 'mobile/dev-overview-mobile.png', '/dev', 'Platform Owner (Mobile)', '390×844', true);

    const { ctx: mobChiefCtx, page: mobChiefPage } = await newMobileCtx('mobile-chief');
    await loginInstitutional(mobChiefPage, sitTenantId, chiefEmail, EPHEMERAL_CREDENTIAL);
    await mobChiefPage.goto(`${baseUrl}/app/chief-warden`, { waitUntil: 'networkidle' });
    await shoot(mobChiefPage, 'mobile/chief-warden-mobile.png', '/app/chief-warden', 'Chief Warden (Mobile)', '390×844', true);

    const { ctx: mobStuCtx, page: mobStuPage } = await newMobileCtx('mobile-student');
    await loginInstitutional(mobStuPage, sitTenantId, primaryStudentEmail, EPHEMERAL_CREDENTIAL);
    await mobStuPage.goto(`${baseUrl}/app/student`, { waitUntil: 'networkidle' });
    await shoot(mobStuPage, 'mobile/student-mobile.png', '/app/student', 'Student (Mobile)', '390×844', true);

    await Promise.all([
      pubCtx.close(),
      devCtx.close(),
      chiefCtx.close(),
      offCtx.close(),
      warCtx.close(),
      depCtx.close(),
      stuCtx.close(),
      mobPubCtx.close(),
      mobDevCtx.close(),
      mobChiefCtx.close(),
      mobStuCtx.close(),
    ]);

    const highOverflow = captures.filter((c) => c.overflowPx > 2);
    console.log(
      JSON.stringify(
        {
          ok: consoleErrors.length === 0 && pageErrors.length === 0 && unexpectedHttpErrors.length === 0,
          totalCaptured: captures.length,
          highOverflowCount: highOverflow.length,
          highOverflow,
          consoleErrors,
          pageErrors,
          unexpectedHttpErrors,
          captures,
        },
        null,
        2
      )
    );
  } finally {
    await browser.close();
    await server.gracefulShutdown('SIT_CAPTURE_COMPLETE');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
