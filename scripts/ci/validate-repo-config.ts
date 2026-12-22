import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { AUTHORITATIVE_ENV_REGISTRY } from '../../src/domain/envConfig';

const ROOT = process.cwd();
const errors: string[] = [];
const warnings: string[] = [];

function fail(msg: string) {
  errors.push(msg);
}

function readText(relPath: string): string {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`Missing required file: ${relPath}`);
    return '';
  }
  return fs.readFileSync(full, 'utf8');
}

// 1. Validate package.json + package-lock.json synchronization
const pkgRaw = readText('package.json');
const lockRaw = readText('package-lock.json');
if (pkgRaw && lockRaw) {
  const pkg = JSON.parse(pkgRaw) as {
    name?: string;
    version?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    scripts?: Record<string, string>;
  };
  const lock = JSON.parse(lockRaw) as {
    lockfileVersion?: number;
    packages?: Record<
      string,
      { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    >;
  };
  if (!lock.lockfileVersion || lock.lockfileVersion < 2) {
    fail(
      `package-lock.json must use lockfileVersion >= 2 (found ${lock.lockfileVersion ?? 'none'})`
    );
  }
  const rootPkg = lock.packages?.[''];
  if (!rootPkg) {
    fail('package-lock.json is missing root package entry (packages[""])');
  } else {
    for (const [dep, ver] of Object.entries(pkg.dependencies || {})) {
      if (rootPkg.dependencies?.[dep] !== ver) {
        fail(
          `package-lock.json out of sync for dependency "${dep}": package.json="${ver}" vs lock="${rootPkg.dependencies?.[dep]}"`
        );
      }
    }
    for (const [dep, ver] of Object.entries(pkg.devDependencies || {})) {
      if (rootPkg.devDependencies?.[dep] !== ver) {
        fail(
          `package-lock.json out of sync for devDependency "${dep}": package.json="${ver}" vs lock="${rootPkg.devDependencies?.[dep]}"`
        );
      }
    }
  }
  for (const requiredScript of [
    'build',
    'build:frontend',
    'build:server',
    'lint',
    'test',
    'test:all',
    'migrate',
    'migrate:prod',
    'migrate:status',
    'ci:verify',
  ]) {
    if (!pkg.scripts?.[requiredScript]) {
      fail(`package.json is missing required script "${requiredScript}"`);
    }
  }
}

// 2. Validate .env.example completeness & zero secrets
const envExample = readText('.env.example');
if (envExample) {
  const lines = envExample
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const declaredVars = new Map<string, string>();
  for (const line of lines) {
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    declaredVars.set(key, val);
    if (val.length > 0) {
      fail(
        `.env.example variable "${key}" must have an empty default value (found non-empty template value)`
      );
    }
  }
  for (const def of AUTHORITATIVE_ENV_REGISTRY) {
    if (def.name === 'SESSION_SECRET' || def.name === 'DISABLE_HMR') continue;
    if (!declaredVars.has(def.name)) {
      fail(`.env.example is missing authoritative registry variable: ${def.name}`);
    }
  }
  if (/DATABASE_URL/i.test(envExample)) {
    fail('.env.example references retired variable DATABASE_URL');
  }
}

// 3. Validate metadata.json & index.html alignment
const metadataRaw = readText('metadata.json');
const indexHtml = readText('index.html');
if (metadataRaw && indexHtml) {
  const meta = JSON.parse(metadataRaw) as { name?: string; description?: string };
  const escapedName = (meta.name || '').replaceAll('&', '&amp;');
  if (
    meta.name &&
    !indexHtml.includes(`<title>${meta.name}</title>`) &&
    !indexHtml.includes(`<title>${escapedName}</title>`)
  ) {
    fail('index.html <title> is out of sync with metadata.json name');
  }
}

// 4. Reject retired DATABASE_URL in active hosting & CI configs
for (const cfgFile of ['render.yaml', 'fly.toml', 'railway.json', 'vercel.json', 'Dockerfile']) {
  const body = readText(cfgFile);
  if (/\bDATABASE_URL\b/.test(body)) {
    fail(`${cfgFile} still references retired DATABASE_URL; migrate to MONGODB_URI`);
  }
}

// 5. Validate GitHub workflow files (YAML syntax, pinned SHAs, permissions, concurrency, zero retired vars)
const workflowsDir = path.join(ROOT, '.github', 'workflows');
if (!fs.existsSync(workflowsDir)) {
  fail('Missing .github/workflows directory');
} else {
  const workflowFiles = fs
    .readdirSync(workflowsDir)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .sort();
  if (workflowFiles.length === 0) {
    fail('No workflow files found under .github/workflows/');
  }

  for (const wf of workflowFiles) {
    const rel = `.github/workflows/${wf}`;
    const raw = readText(rel);
    if (/\b(STAGING_|PROD_)?DATABASE_URL\b/.test(raw)) {
      fail(`${rel} references retired DATABASE_URL; use MONGODB_URI`);
    }

    let doc: Record<string, unknown> | null = null;
    try {
      doc = yaml.load(raw) as Record<string, unknown>;
    } catch (err) {
      fail(`${rel} invalid YAML syntax: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!doc || typeof doc !== 'object') {
      fail(`${rel} parsed to non-object YAML`);
      continue;
    }

    const onSection = doc.on as Record<string, unknown> | undefined;
    if (onSection && typeof onSection === 'object' && 'pull_request_target' in onSection) {
      fail(`${rel} uses forbidden trigger pull_request_target (untrusted PR security risk)`);
    }

    if (!doc.concurrency && wf !== 'scheduled-maintenance.yml') {
      warnings.push(`${rel} does not specify top-level concurrency cancellation`);
    }

    const topPerms = doc.permissions;
    const jobs = doc.jobs as Record<string, Record<string, unknown>> | undefined;
    if (!jobs || typeof jobs !== 'object' || Object.keys(jobs).length === 0) {
      fail(`${rel} defines zero jobs`);
      continue;
    }

    for (const [jobId, jobDef] of Object.entries(jobs)) {
      if (!topPerms && !jobDef.permissions) {
        fail(`${rel} job "${jobId}" must declare explicit least-privilege permissions`);
      }
      if (jobDef['continue-on-error'] === true) {
        fail(`${rel} job "${jobId}" sets continue-on-error: true, masking mandatory failures`);
      }
      const steps = Array.isArray(jobDef.steps)
        ? (jobDef.steps as Array<Record<string, unknown>>)
        : [];
      for (const step of steps) {
        if (step['continue-on-error'] === true) {
          fail(
            `${rel} job "${jobId}" step "${String(step.name || step.uses || 'unnamed')}" sets continue-on-error: true`
          );
        }
        const uses = typeof step.uses === 'string' ? step.uses.trim() : '';
        if (uses && !uses.startsWith('./') && !uses.startsWith('docker://')) {
          const atIdx = uses.lastIndexOf('@');
          const ref = atIdx >= 0 ? uses.slice(atIdx + 1) : '';
          if (!/^[0-9a-f]{40}$/.test(ref)) {
            fail(
              `${rel} job "${jobId}" uses unpinned GitHub Action "${uses}" (must pin to 40-char commit SHA)`
            );
          }
        }
      }
    }

    if (wf === 'ci.yml') {
      const ciGate = jobs['ci-gate'];
      if (!ciGate) {
        fail(`${rel} must define mandatory aggregate job "ci-gate"`);
      } else {
        if (ciGate.name !== 'CI Gate') {
          fail(`${rel} job "ci-gate" must have exact display name "CI Gate" for Branch Protection`);
        }
        const needs = Array.isArray(ciGate.needs) ? (ciGate.needs as string[]) : [];
        for (const reqJob of [
          'repo-validation',
          'static-quality',
          'unit-and-security-tests',
          'mongo-integration',
          'db-compatibility',
          'security-audit',
          'production-build',
          'playwright-e2e',
        ]) {
          if (!needs.includes(reqJob)) {
            fail(`${rel} "ci-gate" must depend on mandatory job "${reqJob}"`);
          }
        }
      }
    }
  }
}

// Validate dependabot.yml & PR template exist
readText('.github/dependabot.yml');
readText('.github/PULL_REQUEST_TEMPLATE.md');

const summary = {
  ok: errors.length === 0,
  errorCount: errors.length,
  warningCount: warnings.length,
  errors,
  warnings,
};

console.log(JSON.stringify(summary, null, 2));
if (errors.length > 0) {
  process.exit(1);
}
