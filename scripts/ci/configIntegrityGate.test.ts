import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { INTEGRITY_ALLOWLIST } from './allowlist';
import { runApiBoundariesCheck } from './check-api-boundaries';
import { runClientServerBoundariesCheck } from './check-client-server-boundaries';
import { runDebugArtifactsCheck } from './check-debug-artifacts';
import { runEnvironmentConfigCheck } from './check-environment-config';
import { runHardcodedUrlsCheck } from './check-hardcoded-urls';
import { runSecretExposureCheck } from './check-secret-exposure';
import { remediateConfigurationFindings } from './remediate-config';
import { runConfigAndApiIntegrityGate } from './run-config-api-integrity-gate';

const REPO_ROOT = process.cwd();

function createTempProject(files: Record<string, string>): {
  rootDir: string;
  cleanup: () => void;
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-integrity-test-'));
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  return {
    rootDir,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  };
}

test('Integrity Gate — Current Dormex repository passes source integrity checks cleanly', () => {
  const result = runConfigAndApiIntegrityGate(REPO_ROOT, { requireDist: false });
  assert.equal(
    result.ok,
    true,
    `Expected clean repository integrity gate result, got findings:\n${JSON.stringify(
      result.findings,
      null,
      2
    )}`
  );
  assert.equal(result.totalErrors, 0);
});

test('Acceptance Matrix Cases 1–7 (Malicious / Hardcoded Fixtures MUST FAIL)', () => {
  // Case 1: Hardcoded production API URL -> FAIL
  {
    const fx = createTempProject({
      'src/components/BadProdClient.tsx': `export async function load() { return fetch('https://dormex-prod.onrender.com/api/health'); }\n`,
    });
    try {
      const report = runHardcodedUrlsCheck(fx.rootDir, { allowlist: [] });
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'HARDCODED_API_BASE_URL'));
    } finally {
      fx.cleanup();
    }
  }

  // Case 2: Hardcoded localhost in runtime code -> FAIL
  {
    const fx = createTempProject({
      'src/server/localCall.ts': `export const BACKEND = 'http://localhost:4000/api/v1/tenants';\n`,
    });
    try {
      const report = runHardcodedUrlsCheck(fx.rootDir, { allowlist: [] });
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'HARDCODED_LOCALHOST_URL'));
    } finally {
      fx.cleanup();
    }
  }

  // Case 3: Hardcoded MongoDB URI -> FAIL
  {
    const fx = createTempProject({
      'src/server/badDb.ts': `export const MONGO = 'mongodb+srv://fxuser:FxPass99NotReal!@cluster-fx.internal.invalid/dormex';\n`,
    });
    try {
      const report = runSecretExposureCheck(fx.rootDir);
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'EXPOSED_MONGO_URI'));
      assert.ok(report.findings.every((f) => !f.message.includes('FxPass99NotReal')));
    } finally {
      fx.cleanup();
    }
  }

  // Case 4: Exposed API token literal -> FAIL
  {
    const syntheticStripeLikeToken = ['sk', 'live', 'SyntheticFixture0011223344'].join('_');
    const fx = createTempProject({
      'src/server/badGateway.ts': `export const PAYMENT_KEY = '${syntheticStripeLikeToken}';\n`,
    });
    try {
      const report = runSecretExposureCheck(fx.rootDir);
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'EXPOSED_STRIPE_OR_API_SECRET'));
    } finally {
      fx.cleanup();
    }
  }

  // Case 5: Server secret / server module imported into frontend -> FAIL
  {
    const fx = createTempProject({
      'src/domain/envConfig.ts': `export function getRuntimeConfig() { return {}; }\n`,
      'src/components/LeakyPanel.tsx': `import { getRuntimeConfig } from '../domain/envConfig';\nexport const X = () => String(getRuntimeConfig()) + process.env.SESSION_SECRET;\n`,
    });
    try {
      const boundaryReport = runClientServerBoundariesCheck(fx.rootDir);
      assert.equal(boundaryReport.ok, false);
      assert.ok(
        boundaryReport.findings.some((f) => f.ruleId === 'SERVER_MODULE_IMPORTED_BY_FRONTEND')
      );
      assert.ok(boundaryReport.findings.some((f) => f.ruleId === 'PROCESS_ENV_IN_BROWSER'));
    } finally {
      fx.cleanup();
    }
  }

  // Case 6: Unapproved direct API request bypassing apiClient -> FAIL
  {
    const fx = createTempProject({
      'src/components/UnapprovedCaller.tsx': `export function callIt() { return fetch('/api/tenants'); }\n`,
    });
    try {
      const report = runApiBoundariesCheck(fx.rootDir, { allowlist: [] });
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'UNAPPROVED_DIRECT_FETCH'));
    } finally {
      fx.cleanup();
    }
  }

  // Case 7: Missing required environment variable declaration -> FAIL
  {
    const fx = createTempProject({
      '.env.example': `NODE_ENV=\nAPP_URL=\n`,
      'src/server/undocumentedEnv.ts': `export const THIRD_PARTY_KEY = process.env.UNDECLARED_CUSTOM_API_KEY;\n`,
    });
    try {
      const report = runEnvironmentConfigCheck(fx.rootDir);
      assert.equal(report.ok, false);
      assert.ok(report.findings.some((f) => f.ruleId === 'UNREGISTERED_ENV_VARIABLE'));
      assert.ok(report.findings.some((f) => f.ruleId === 'MISSING_ENV_EXAMPLE_DECLARATION'));
    } finally {
      fx.cleanup();
    }
  }
});

test('Acceptance Matrix Cases 8–12 (Approved Patterns, Synthetic Docs/Tests & Explicit Allowlist MUST PASS)', () => {
  // Case 8: Approved public OAuth endpoint allowlisted explicitly -> PASS
  {
    const fx = createTempProject({
      'src/domain/oauthProvider.ts': `export const GOOGLE_OIDC = 'https://accounts.google.com/o/oauth2/v2/auth';\n`,
    });
    try {
      const report = runHardcodedUrlsCheck(fx.rootDir, {
        allowlist: [
          {
            id: 'allow-test-oidc',
            ruleId: 'HARDCODED_EXTERNAL_URL',
            file: 'src/domain/oauthProvider.ts',
            pattern: 'https://accounts.google.com/o/oauth2/v2/auth',
            reason: 'Public OIDC authorization endpoint URL (non-secret).',
            approvedOn: '2026-12-22',
          },
        ],
      });
      assert.equal(report.ok, true);
    } finally {
      fx.cleanup();
    }
  }

  // Case 9: Documented RFC test URL (*.example.edu / *.example.com) -> PASS
  {
    const fx = createTempProject({
      'src/components/HelpBanner.tsx': `export const DOC_EXAMPLE = 'https://dormex.example.edu/portal';\n`,
    });
    try {
      const report = runHardcodedUrlsCheck(fx.rootDir, { allowlist: [] });
      assert.equal(report.ok, true);
    } finally {
      fx.cleanup();
    }
  }

  // Case 10: Centralized API configuration (`src/lib/apiClient.ts`) -> PASS
  {
    const fx = createTempProject({
      'src/lib/apiClient.ts': fs.readFileSync(path.join(REPO_ROOT, 'src/lib/apiClient.ts'), 'utf8'),
      'src/components/CleanWidget.tsx': `import { apiFetch } from '../lib/apiClient';\nexport const load = () => apiFetch('/api/health');\n`,
    });
    try {
      const apiReport = runApiBoundariesCheck(fx.rootDir, { allowlist: [] });
      const urlReport = runHardcodedUrlsCheck(fx.rootDir, { allowlist: [] });
      assert.equal(apiReport.ok, true);
      assert.equal(urlReport.ok, true);
    } finally {
      fx.cleanup();
    }
  }

  // Case 11: Synthetic test credential inside `.test.ts` -> PASS
  {
    const fx = createTempProject({
      'src/domain/redaction.test.ts': `export const sample = 'mongodb+srv://user:pw123@cluster.mongodb.net/dormex_test';\nexport const tok = 'ghp_SecretToken1234567890';\n`,
    });
    try {
      const report = runSecretExposureCheck(fx.rootDir);
      assert.equal(report.ok, true);
    } finally {
      fx.cleanup();
    }
  }

  // Case 12: Existing approved exception in allowlist.ts -> PASS (for real file)
  {
    const fx = createTempProject({
      'src/domain/githubIntegration.ts': `export const GH_API = 'https://api.github.com/repos/owner/repo';\n`,
    });
    try {
      const report = runHardcodedUrlsCheck(fx.rootDir, { allowlist: INTEGRITY_ALLOWLIST });
      assert.equal(report.ok, true);
    } finally {
      fx.cleanup();
    }
  }
});

test('Debug artifacts and policy-safety scanner catches debugger, eval, auth bypass, and sensitive logs', () => {
  const fx = createTempProject({
    'src/server/badDebug.ts': `
      export const skipAuth = true;
      export function run(password: string) {
        debugger;
        console.log('leak', password);
      }
    `,
  });
  try {
    const report = runDebugArtifactsCheck(fx.rootDir);
    assert.equal(report.ok, false);
    assert.ok(report.findings.some((f) => f.ruleId === 'AUTH_BYPASS_ARTIFACT'));
    assert.ok(report.findings.some((f) => f.ruleId === 'DEBUGGER_STATEMENT'));
    assert.ok(report.findings.some((f) => f.ruleId === 'SENSITIVE_CONSOLE_LOG'));
  } finally {
    fx.cleanup();
  }
});

test('Automated Remediation Engine fixes unambiguous issues safely and flags ambiguous URLs for developer approval', () => {
  const syntheticMongo = [
    'mongodb+srv://',
    'fxuser:FxSecretPass98@',
    'cluster-fx.internal.invalid/dormex',
  ].join('');
  const fx = createTempProject({
    '.env.example': `NODE_ENV=\nPORT=\nAPP_URL=\nFRONTEND_URL=\nVITE_API_BASE_URL=\nMONGODB_TEST_URI=\nCRON_SECRET=\nOBJECT_STORAGE_ENDPOINT=\nOBJECT_STORAGE_BUCKET=\nOBJECT_STORAGE_REGION=\nOBJECT_STORAGE_ACCESS_KEY_ID=\nOBJECT_STORAGE_SECRET_ACCESS_KEY=\nGITHUB_REPOSITORY=\nGITHUB_APP_ID=\nGITHUB_PRIVATE_KEY=\nGITHUB_APP_INSTALLATION_ID=\nGITHUB_WEBHOOK_SECRET=\nDEVELOPER_ADMIN_EMAIL=\nDEVELOPER_ADMIN_PASSWORD=\n`,
    'src/server/dbConnect.ts': `export const connUri = '${syntheticMongo}';\n`,
    'src/components/RealtimeWidget.tsx': `export function connect() {\n  const sock = new WebSocket('ws://localhost:3000/ws');\n  return fetch('http://localhost:3000/api/health');\n}\n`,
    'src/components/AmbiguousExternal.tsx': `export const PARTNER_PORTAL = 'https://unregistered-vendor-portal.org/status';\n`,
  });
  try {
    const report = remediateConfigurationFindings(fx.rootDir, {
      apply: true,
      allowlist: [],
      skipEnvDocsCheck: true,
    });

    assert.equal(report.autoRemediatedCount >= 3, true);
    assert.equal(report.manualReviewCount, 1);
    assert.equal(report.envExampleUpdated, true);

    const dbUpdated = fs.readFileSync(path.join(fx.rootDir, 'src/server/dbConnect.ts'), 'utf8');
    assert.equal(dbUpdated.includes('process.env.MONGODB_URI'), true);
    assert.equal(dbUpdated.includes('FxSecretPass98'), false);

    const widgetUpdated = fs.readFileSync(
      path.join(fx.rootDir, 'src/components/RealtimeWidget.tsx'),
      'utf8'
    );
    assert.equal(widgetUpdated.includes("resolveWebSocketUrl('/ws')"), true);
    assert.equal(widgetUpdated.includes("apiFetch('/api/health')"), true);
    assert.equal(widgetUpdated.includes('localhost:3000'), false);

    // .env.example updated with empty placeholder only — never secret value
    const envEx = fs.readFileSync(path.join(fx.rootDir, '.env.example'), 'utf8');
    assert.equal(/^MONGODB_URI=$/m.test(envEx), true);
    assert.equal(envEx.includes('FxSecretPass98'), false);

    // Ambiguous vendor URL must remain untouched for developer approval
    const ambiguous = fs.readFileSync(
      path.join(fx.rootDir, 'src/components/AmbiguousExternal.tsx'),
      'utf8'
    );
    assert.equal(ambiguous.includes('https://unregistered-vendor-portal.org/status'), true);
    assert.ok(report.items.some((i) => i.classification === 'AMBIGUOUS_MANUAL_REVIEW'));
    assert.ok(report.ownerGuidance.some((g) => g.includes('CRITICAL CREDENTIAL ROTATION')));
  } finally {
    fx.cleanup();
  }
});

test('Controlled Vite Bundle Inspection Canary Test — built dist/ rejects leaked server env identifier or canary token', () => {
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-vite-canary-'));
  const viteBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'vite');
  const tempConfig = path.join(buildDir, 'vite.config.mjs');
  try {
    const outDir = path.join(buildDir, 'dist');
    const cleanEntry = path.join(buildDir, 'index.html');
    fs.writeFileSync(tempConfig, 'export default {};\n', 'utf8');
    fs.writeFileSync(
      cleanEntry,
      `<!doctype html><html><body><div id="root"></div><script type="module" src="./clean.js"></script></body></html>`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(buildDir, 'clean.js'),
      `console.log('public api base:', import.meta.env.VITE_API_BASE_URL || '/api');\n`,
      'utf8'
    );

    execSync(`"${viteBin}" build --config "${tempConfig}" --outDir "${outDir}"`, {
      cwd: buildDir,
      stdio: 'pipe',
    });
    const cleanBundleReport = runSecretExposureCheck(buildDir, { checkBuiltBundle: true });
    assert.equal(cleanBundleReport.ok, true);

    // Now build a controlled canary fixture containing server-only MONGODB_URI identifier in client JS
    fs.writeFileSync(
      path.join(buildDir, 'clean.js'),
      `window.__DORMEX_CANARY = { env: 'MONGODB_URI', tok: '${['sk', 'live', 'CanaryLeakBuild0011223344'].join('_')}' };\nconsole.log(window.__DORMEX_CANARY.env, window.__DORMEX_CANARY.tok);\n`,
      'utf8'
    );
    execSync(`"${viteBin}" build --config "${tempConfig}" --outDir "${outDir}"`, {
      cwd: buildDir,
      stdio: 'pipe',
    });
    const canaryReport = runSecretExposureCheck(buildDir, { checkBuiltBundle: true });
    assert.equal(canaryReport.ok, false);
    assert.ok(canaryReport.findings.some((f) => f.ruleId === 'SERVER_ENV_LEAKED_IN_DIST_BUNDLE'));
    assert.ok(
      canaryReport.findings.some((f) => f.ruleId === 'EXPOSED_STRIPE_OR_API_SECRET_IN_BUNDLE')
    );
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
});
