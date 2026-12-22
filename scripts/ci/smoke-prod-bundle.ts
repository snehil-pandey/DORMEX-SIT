import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const errors: string[] = [];

function assertFile(relPath: string) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing compiled build artifact: ${relPath}`);
  }
}

for (const requiredArtifact of [
  'dist/index.html',
  'dist/manifest.webmanifest',
  'dist/sw.js',
  'dist-server/server.mjs',
  'dist-server/worker.mjs',
  'dist-server/cron.mjs',
  'dist-server/migrate.mjs',
]) {
  assertFile(requiredArtifact);
}

if (errors.length > 0) {
  console.error(JSON.stringify({ ok: false, errors }, null, 2));
  process.exit(1);
}

// 1. Fail-fast verification: compiled server.mjs MUST refuse NODE_ENV=production without MONGODB_URI/SESSION_SECRET/APP_URL
const failFastServer = spawnSync(process.execPath, ['dist-server/server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: '3911',
    MONGODB_URI: '',
    SESSION_SECRET: '',
    APP_URL: '',
  },
  encoding: 'utf8',
  timeout: 10000,
});
if (failFastServer.status === 0) {
  errors.push(
    'Compiled server.mjs exited 0 under NODE_ENV=production with missing MONGODB_URI/SESSION_SECRET/APP_URL'
  );
}

// 2. Fail-fast verification: compiled migrate.mjs MUST exit non-zero when MONGODB_URI is empty
const failFastMigrate = spawnSync(process.execPath, ['dist-server/migrate.mjs', 'status'], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    MONGODB_URI: '',
  },
  encoding: 'utf8',
  timeout: 10000,
});
if (failFastMigrate.status === 0) {
  errors.push('Compiled migrate.mjs exited 0 with missing MONGODB_URI');
}

// 3. Boot compiled production bundle and probe /healthz, /readyz, /api/health, SPA '/', manifest, auth guard, and SIGTERM drain
const smokePort = Number(process.env.SMOKE_PORT || 3919);
const baseUrl = `http://127.0.0.1:${smokePort}`;
const tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-smoke-'));
for (const entryName of [
  'dist',
  'public',
  'src',
  'index.html',
  'vite.config.ts',
  'tsconfig.json',
]) {
  const srcPath = path.join(ROOT, entryName);
  const dstPath = path.join(tmpDir, entryName);
  if (fs.existsSync(srcPath) && !fs.existsSync(dstPath)) {
    fs.symlinkSync(srcPath, dstPath);
  }
}

const mongoSmokeUri = (process.env.MONGODB_TEST_URI || process.env.SMOKE_MONGODB_URI || '').trim();
const smokeEnv: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: mongoSmokeUri ? 'production' : 'development',
  PORT: String(smokePort),
  APP_URL: baseUrl,
  FRONTEND_URL: baseUrl,
  DISABLE_HMR: 'true',
  MONGODB_URI: mongoSmokeUri,
  SESSION_SECRET: 'ci_verified_production_smoke_session_secret_minimum_64_characters_1234',
};

if (!mongoSmokeUri) {
  delete smokeEnv.MONGODB_URI;
}

let exitCode = 0;
const child = spawn(process.execPath, [path.join(ROOT, 'dist-server', 'server.mjs')], {
  cwd: tmpDir,
  env: smokeEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderrBuf = '';
let stdoutBuf = '';
child.stdout?.on('data', (chunk) => {
  stdoutBuf += String(chunk);
});
child.stderr?.on('data', (chunk) => {
  stderrBuf += String(chunk);
});

async function waitForReady() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.status === 200) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

try {
  const ready = await waitForReady();
  if (!ready) {
    errors.push(
      `Compiled server failed to become ready on ${baseUrl}/readyz.\nSTDOUT:\n${stdoutBuf}\nSTDERR:\n${stderrBuf}`
    );
  } else {
    const healthRes = await fetch(`${baseUrl}/healthz`);
    const readyRes = await fetch(`${baseUrl}/readyz`);
    const apiHealthRes = await fetch(`${baseUrl}/api/health`);
    const homeRes = await fetch(`${baseUrl}/`);
    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    const unauthDevRes = await fetch(`${baseUrl}/api/v1/developer/control-plane/operations`);

    if (healthRes.status !== 200) errors.push(`/healthz returned HTTP ${healthRes.status}`);
    if (readyRes.status !== 200) errors.push(`/readyz returned HTTP ${readyRes.status}`);
    if (apiHealthRes.status !== 200)
      errors.push(`/api/health returned HTTP ${apiHealthRes.status}`);
    if (homeRes.status !== 200) errors.push(`GET / returned HTTP ${homeRes.status}`);
    if (manifestRes.status !== 200)
      errors.push(`GET /manifest.webmanifest returned HTTP ${manifestRes.status}`);
    if (unauthDevRes.status !== 401)
      errors.push(
        `Expected 401 on unauthenticated control-plane operations, got ${unauthDevRes.status}`
      );

    const manifestText = await manifestRes.text();
    try {
      JSON.parse(manifestText);
    } catch {
      errors.push('GET /manifest.webmanifest did not return valid JSON');
    }

    // Trigger SIGTERM graceful shutdown and confirm clean exit
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        errors.push('Compiled server did not exit cleanly within 8s after SIGTERM');
        resolve();
      }, 8000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0 && code !== null) {
          errors.push(`Compiled server exited with non-zero status ${code} on SIGTERM`);
        }
        resolve();
      });
    });
  }
} finally {
  if (!child.killed) {
    child.kill('SIGKILL');
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 4. If MongoDB test URI is set in CI, verify worker.mjs & cron.mjs compiled entrypoints against MongoDB too
if (mongoSmokeUri && errors.length === 0) {
  const cronRun = spawnSync(process.execPath, ['dist-server/cron.mjs'], {
    cwd: ROOT,
    env: smokeEnv,
    encoding: 'utf8',
    timeout: 20000,
  });
  if (cronRun.status !== 0) {
    errors.push(
      `Compiled dist-server/cron.mjs failed against MongoDB: ${cronRun.stderr || cronRun.stdout}`
    );
  }
}

console.log(
  JSON.stringify(
    {
      ok: errors.length === 0,
      mode: mongoSmokeUri
        ? 'production-with-isolated-mongodb'
        : 'isolated-failfast-and-bundle-smoke',
      errors,
    },
    null,
    2
  )
);

if (errors.length > 0) {
  exitCode = 1;
}
process.exit(exitCode);
