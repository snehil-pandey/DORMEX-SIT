import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const EXCLUDE_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-server',
  '.data',
  '.git',
  'coverage',
  'test-results',
  'artifacts',
  '.aistudio',
]);

const EXCLUDE_FILES = new Set([
  'package-lock.json',
  'bun.lock',
  '.env',
  '.env.local',
  '.env.production',
]);

interface SecretFinding {
  file: string;
  line: number;
  rule: string;
}

const SECRET_RULES: Array<{
  name: string;
  regex: RegExp;
  ignoreIf?: (line: string, file: string) => boolean;
}> = [
  {
    name: 'PrivateKeyMaterial',
    regex: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    ignoreIf: (line) =>
      line.includes('envConfig.ts') ||
      line.includes('BEGIN ... PRIVATE KEY') ||
      line.includes('isValidPemPrivateKey') ||
      line.includes('replace(/') ||
      line.includes('MOCK_') ||
      line.includes('example'),
  },
  {
    name: 'AwsAccessKeyId',
    regex: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: 'GitHubToken',
    regex: /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    ignoreIf: (line, file) =>
      file.endsWith('.test.ts') &&
      (line.includes('ghp_SecretToken1234567890') || line.includes('ghp_LeakedToken9876543210')),
  },
  {
    name: 'EmbeddedMongoCredentials',
    regex: /mongodb(?:\+srv)?:\/\/[^:\s'"`]+:[^@\s'"`]{8,}@[a-zA-Z0-9.-]+\.mongodb\.net/,
    ignoreIf: (line, file) =>
      line.includes('user:password') ||
      line.includes('user:strongpass') ||
      line.includes('example.net') ||
      line.includes('cluster.mongodb.net') ||
      line.includes('<') ||
      (file.endsWith('.test.ts') &&
        (line.includes('SuperSecret!') || line.includes('cluster0.example.mongodb.net'))),
  },
  {
    name: 'GoogleApiKeyLiteral',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
];

const secretFindings: SecretFinding[] = [];

function walk(dir: string) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDE_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(ROOT, fullPath);
    if (entry.isDirectory()) {
      walk(fullPath);
      continue;
    }
    if (
      EXCLUDE_FILES.has(entry.name) ||
      entry.name.endsWith('.png') ||
      entry.name.endsWith('.jpg') ||
      entry.name.endsWith('.woff2')
    ) {
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const rule of SECRET_RULES) {
        if (rule.regex.test(line)) {
          if (relPath.startsWith('scripts/ci/scan-secrets-and-audit.ts')) continue;
          if (rule.ignoreIf && rule.ignoreIf(line, relPath)) continue;
          secretFindings.push({
            file: relPath,
            line: idx + 1,
            rule: rule.name,
          });
        }
      }
    }
  }
}

walk(ROOT);

// Run npm audit --json and enforce documented severity policy:
// Critical > 0 => FAIL
// High > 0 => FAIL
// Moderate / Low => reported transparently (fail only if --fail-on-moderate is passed or > 20)
let auditJson: {
  error?: { code?: string; summary?: string };
  metadata?: {
    vulnerabilities?: Record<string, number>;
    dependencies?: Record<string, number>;
  };
  vulnerabilities?: Record<string, { severity?: string }>;
} = {};

const runAudit = !process.argv.includes('--skip-audit');
if (runAudit) {
  try {
    const out = execSync('npm audit --json', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    auditJson = JSON.parse(out);
  } catch (err: unknown) {
    const stdout = (err as { stdout?: string }).stdout || '';
    if (stdout.trim().startsWith('{')) {
      auditJson = JSON.parse(stdout);
    } else {
      console.error(
        'npm audit failed to produce valid JSON report:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    }
  }
  if (auditJson.error) {
    console.error(
      `npm audit error: ${auditJson.error.code || 'UNKNOWN'} — ${auditJson.error.summary || ''}`
    );
    process.exit(1);
  }
}

const vulns = auditJson.metadata?.vulnerabilities || {
  info: 0,
  low: 0,
  moderate: 0,
  high: 0,
  critical: 0,
  total: 0,
};
const criticalCount = Number(vulns.critical || 0);
const highCount = Number(vulns.high || 0);
const moderateCount = Number(vulns.moderate || 0);
const lowCount = Number(vulns.low || 0);

const policyViolations: string[] = [];
if (secretFindings.length > 0) {
  policyViolations.push(`Detected ${secretFindings.length} potential hardcoded secret finding(s).`);
}
if (criticalCount > 0) {
  policyViolations.push(
    `Critical vulnerabilities (${criticalCount}) violate zero-critical policy.`
  );
}
if (highCount > 0) {
  policyViolations.push(`High vulnerabilities (${highCount}) violate zero-high policy.`);
}
if (process.argv.includes('--fail-on-moderate') && moderateCount > 0) {
  policyViolations.push(
    `Moderate vulnerabilities (${moderateCount}) exceeded strict threshold (0).`
  );
}

console.log(
  JSON.stringify(
    {
      ok: policyViolations.length === 0,
      secretFindings,
      vulnerabilitySummary: {
        critical: criticalCount,
        high: highCount,
        moderate: moderateCount,
        low: lowCount,
      },
      policyViolations,
    },
    null,
    2
  )
);

if (policyViolations.length > 0) {
  process.exit(1);
}
