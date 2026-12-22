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
  // Ensure package-lock.json includes cross-platform optional native binaries (Linux x64, Windows x64, macOS arm64)
  const lockPkgKeys = new Set(Object.keys(lock.packages || {}));
  const requiredCrossPlatformNativePackages = [
    'node_modules/@tailwindcss/oxide-linux-x64-gnu',
    'node_modules/@tailwindcss/oxide-win32-x64-msvc',
    'node_modules/@tailwindcss/oxide-darwin-arm64',
    'node_modules/@esbuild/linux-x64',
    'node_modules/@esbuild/win32-x64',
    'node_modules/@esbuild/darwin-arm64',
    'node_modules/lightningcss-linux-x64-gnu',
    'node_modules/lightningcss-win32-x64-msvc',
    'node_modules/lightningcss-darwin-arm64',
    'node_modules/@oxlint/binding-linux-x64-gnu',
    'node_modules/@oxlint/binding-win32-x64-msvc',
    'node_modules/@oxlint/binding-darwin-arm64',
    'node_modules/@rolldown/binding-linux-x64-gnu',
    'node_modules/@rolldown/binding-win32-x64-msvc',
    'node_modules/@rolldown/binding-darwin-arm64',
    'node_modules/@rollup/rollup-linux-x64-gnu',
    'node_modules/@rollup/rollup-win32-x64-msvc',
    'node_modules/@rollup/rollup-darwin-arm64',
    'node_modules/@typescript/typescript-linux-x64',
    'node_modules/@typescript/typescript-win32-x64',
    'node_modules/@typescript/typescript-darwin-arm64',
  ];
  for (const nativePkg of requiredCrossPlatformNativePackages) {
    if (!lockPkgKeys.has(nativePkg)) {
      fail(
        `package-lock.json is missing cross-platform optional dependency "${nativePkg}". Regenerate lockfile cleanly without an existing single-OS node_modules directory.`
      );
    }
  }
  for (const requiredScript of [
    'build',
    'build:frontend',
    'build:server',
    'lint',
    'test',
    'test:all',
    'test:firebase-rules',
    'test:allocation-bench',
    'check:integrity',
    'check:integrity:bundle',
    'remediate:config',
    'test:integrity',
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
    if (
      def.name === 'SESSION_SECRET' ||
      def.name === 'DISABLE_HMR' ||
      def.name === 'NODE_ENV' ||
      def.name === 'PORT'
    ) {
      continue;
    }
    if (!declaredVars.has(def.name)) {
      fail(`.env.example is missing authoritative registry variable: ${def.name}`);
    }
  }
  if (/\b(DATABASE_URL|MONGODB_URI|MONGODB_TEST_URI)\b/i.test(envExample)) {
    fail('.env.example references retired variable DATABASE_URL or MONGODB_URI');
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

// 4. Verify Firebase + Vercel configs exist and contain zero retired DATABASE_URL / MONGODB_URI references
for (const cfgFile of ['vercel.json', 'firebase.json', 'firestore.rules', 'database.rules.json']) {
  const body = readText(cfgFile);
  if (/\b(DATABASE_URL|MONGODB_URI|MONGODB_TEST_URI)\b/.test(body)) {
    fail(`${cfgFile} still references retired DATABASE_URL or MONGODB_URI`);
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
    if (/\b(STAGING_|PROD_)?(DATABASE_URL|MONGODB_URI|MONGODB_TEST_URI)\b/.test(raw)) {
      fail(`${rel} references retired DATABASE_URL or MONGODB_URI`);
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
          'config-api-integrity',
          'unit-and-security-tests',
          'firebase-emulator-and-rules',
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

// 6. Validate .github/dependabot.yml against Dependabot v2 schema
const dependabotRaw = readText('.github/dependabot.yml');
if (dependabotRaw) {
  try {
    const depDoc = yaml.load(dependabotRaw) as Record<string, unknown>;
    if (!depDoc || typeof depDoc !== 'object' || depDoc.version !== 2) {
      fail('.github/dependabot.yml must specify version: 2');
    } else if (!Array.isArray(depDoc.updates) || depDoc.updates.length === 0) {
      fail('.github/dependabot.yml must specify a non-empty updates array');
    } else {
      const validEcosystems = new Set([
        'npm',
        'github-actions',
        'docker',
        'docker-compose',
        'bundler',
        'cargo',
        'composer',
        'gomod',
        'gradle',
        'maven',
        'nuget',
        'pip',
        'terraform',
      ]);
      const validIntervals = new Set(['daily', 'weekly', 'monthly']);
      const validGroupUpdateTypes = new Set(['major', 'minor', 'patch']);
      const validIgnoreUpdateTypes = new Set([
        'version-update:semver-major',
        'version-update:semver-minor',
        'version-update:semver-patch',
      ]);

      for (const [idx, entry] of (depDoc.updates as Array<Record<string, unknown>>).entries()) {
        const eco = String(entry['package-ecosystem'] || '');
        if (!validEcosystems.has(eco)) {
          fail(`.github/dependabot.yml updates[${idx}] has invalid package-ecosystem "${eco}"`);
        }
        if (!entry.directory || typeof entry.directory !== 'string') {
          fail(`.github/dependabot.yml updates[${idx}] is missing directory`);
        }
        const sched = entry.schedule as Record<string, unknown> | undefined;
        if (!sched || !validIntervals.has(String(sched.interval || ''))) {
          fail(`.github/dependabot.yml updates[${idx}] has invalid schedule.interval`);
        }
        const groups = entry.groups as Record<string, Record<string, unknown>> | undefined;
        if (groups) {
          for (const [groupName, groupDef] of Object.entries(groups)) {
            const types = Array.isArray(groupDef['update-types']) ? groupDef['update-types'] : [];
            for (const t of types) {
              if (!validGroupUpdateTypes.has(String(t))) {
                fail(
                  `.github/dependabot.yml updates[${idx}].groups.${groupName} has invalid update-type "${String(t)}"`
                );
              }
            }
          }
        }
        const ignores = Array.isArray(entry.ignore)
          ? (entry.ignore as Array<Record<string, unknown>>)
          : [];
        for (const ign of ignores) {
          const types = Array.isArray(ign['update-types']) ? ign['update-types'] : [];
          for (const t of types) {
            if (!validIgnoreUpdateTypes.has(String(t))) {
              fail(
                `.github/dependabot.yml updates[${idx}].ignore has invalid update-type "${String(t)}" (expected version-update:semver-major|semver-minor|semver-patch)`
              );
            }
          }
        }
      }
    }
  } catch (err) {
    fail(
      `.github/dependabot.yml invalid YAML: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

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
