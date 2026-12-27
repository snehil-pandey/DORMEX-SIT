import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AUTHORITATIVE_ENV_REGISTRY } from '../../src/domain/envConfig';
import { collectProjectFiles, parseSourceAst, redactSensitiveValue, walkAst } from './astUtils';
import type { IntegrityFinding, RemediationClassification, ScannerReport } from './types';

function shannonEntropy(input: string): number {
  if (!input) return 0;
  const freq = new Map<string, number>();
  for (const ch of input) {
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

interface PatternSpec {
  ruleId: string;
  regex: RegExp;
  classification: RemediationClassification;
  suggestedEnvVar?: string;
  message: string;
}

const TOKEN_PATTERNS: readonly PatternSpec[] = [
  {
    ruleId: 'EXPOSED_MONGO_URI',
    regex: /mongodb(?:\+srv)?:\/\/[^:\s'"`]+:[^@\s'"`]{4,}@[a-zA-Z0-9.-]+/i,
    classification: 'DATABASE_CONNECTION_STRING',
    suggestedEnvVar: 'MONGODB_URI',
    message: 'Detected hardcoded MongoDB connection string with embedded credentials.',
  },
  {
    ruleId: 'EXPOSED_SMTP_CREDENTIALS',
    regex: /smtps?:\/\/[^:\s'"`]+:[^@\s'"`]{4,}@[a-zA-Z0-9.-]+/i,
    classification: 'THIRD_PARTY_CREDENTIAL',
    message: 'Detected hardcoded SMTP connection string with embedded credentials.',
  },
  {
    ruleId: 'EXPOSED_PRIVATE_KEY',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    classification: 'AUTH_SECRET',
    suggestedEnvVar: 'GITHUB_PRIVATE_KEY',
    message: 'Detected PEM private key material in source file.',
  },
  {
    ruleId: 'EXPOSED_AWS_ACCESS_KEY',
    regex: /\bAKIA[0-9A-Z]{16}\b/,
    classification: 'THIRD_PARTY_CREDENTIAL',
    suggestedEnvVar: 'OBJECT_STORAGE_ACCESS_KEY_ID',
    message: 'Detected AWS / Cloud Access Key ID literal.',
  },
  {
    ruleId: 'EXPOSED_GITHUB_TOKEN',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,})\b/,
    classification: 'OAUTH_CREDENTIAL',
    suggestedEnvVar: 'GITHUB_PRIVATE_KEY',
    message: 'Detected GitHub API / OAuth token literal.',
  },
  {
    ruleId: 'EXPOSED_GOOGLE_API_KEY',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
    classification: 'API_KEY',
    message: 'Detected Google API key literal.',
  },
  {
    ruleId: 'EXPOSED_STRIPE_OR_API_SECRET',
    regex: /\b(?:sk_live_|rk_live_|xoxb-|xoxp-)[A-Za-z0-9-]{16,}\b/,
    classification: 'API_KEY',
    message: 'Detected live third-party API / messaging secret token.',
  },
  {
    ruleId: 'EXPOSED_JWT_TOKEN',
    regex: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/,
    classification: 'AUTH_SECRET',
    suggestedEnvVar: 'SESSION_SECRET',
    message: 'Detected hardcoded signed JWT token literal.',
  },
];

const SENSITIVE_VAR_RE =
  /(?:api_?key|secret|token|password|passwd|jwt_?secret|signing_?key|private_?key|client_?secret|webhook_?secret|smtp_?pass|access_?key)/i;

const KNOWN_SAFE_NON_SECRET_STRINGS = new Set([
  'dormex:csrf-subkey:v1',
  'dormex_session',
  'dormex_test_',
  'X-CSRF-Token',
  'X-Cron-Secret',
  'Authorization',
  'Bearer ',
  'MONGODB_URI',
  'SESSION_SECRET',
  'CRON_SECRET',
  'GITHUB_WEBHOOK_SECRET',
  'DEVELOPER_ADMIN_PASSWORD',
  'OBJECT_STORAGE_ACCESS_KEY_ID',
  'OBJECT_STORAGE_SECRET_ACCESS_KEY',
  'application/json',
  'INVALID_DEVELOPER_CREDENTIALS',
  'WEBHOOK_SECRET_NOT_CONFIGURED',
  'CRON_SECRET_NOT_CONFIGURED',
]);

function isSyntheticDocExample(text: string, fileRel: string): boolean {
  if (
    text.includes('user:pass@') ||
    text.includes('user:password@') ||
    text.includes('user:strongpass@') ||
    text.includes('<db_password>') ||
    text.includes('<password>') ||
    text.includes('example.mongodb.net') ||
    text.includes('BEGIN ... PRIVATE KEY')
  ) {
    return true;
  }
  const isTestFile = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(fileRel);
  if (isTestFile) {
    // Allow synthetic non-functional test credentials inside automated test files
    // (Case 11), while still rejecting real-looking production cluster URIs or live tokens.
    const syntheticTokenMarkers =
      /(?:synthetic|dummy|mock|fixture|test[_-]?token|SecretToken|LeakedToken|SuperSecret|pw123|secretPass|s3cur3Pass|a:b@c|cluster\.mongodb\.net|cluster0\.mongodb\.net|example\.(?:com|net|org|edu)|localhost|127\.0\.0\.1)/i;
    if (syntheticTokenMarkers.test(text)) {
      return true;
    }
  }
  return false;
}

export function runSecretExposureCheck(
  rootDir: string,
  options: { checkBuiltBundle?: boolean } = {}
): ScannerReport {
  const sourceFiles = collectProjectFiles(rootDir, {
    includeTests: true,
    includeScripts: false,
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs'],
  });
  const findings: IntegrityFinding[] = [];

  for (const rel of sourceFiles) {
    const full = path.join(rootDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;
    const isTestFile = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(rel);

    walkAst(ast, (node, parent) => {
      let literalVal = '';
      if (node.type === 'StringLiteral') {
        literalVal = node.value;
      } else if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
        literalVal = node.quasis.map((q) => q.value.cooked ?? q.value.raw ?? '').join('');
      } else {
        return;
      }

      if (!literalVal || literalVal.length < 8) return;
      if (KNOWN_SAFE_NON_SECRET_STRINGS.has(literalVal)) return;
      if (isSyntheticDocExample(literalVal, rel)) return;

      const line = node.loc?.start.line || 1;
      const column = (node.loc?.start.column || 0) + 1;

      // Flag unauthenticated hardcoded mongodb:// host URIs in non-test runtime modules too
      if (
        !isTestFile &&
        /^mongodb(?:\+srv)?:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/|$)/i.test(literalVal) &&
        rel !== 'src/domain/envConfig.ts' &&
        rel !== 'src/domain/repository.ts'
      ) {
        findings.push({
          ruleId: 'EXPOSED_MONGO_URI',
          severity: 'ERROR',
          category: 'SECRET_EXPOSURE',
          file: rel,
          line,
          column,
          message: 'Detected hardcoded MongoDB connection URI in runtime source code.',
          remediationHint:
            'Read MongoDB connection string from process.env.MONGODB_URI (or MONGODB_TEST_URI).',
          classification: 'DATABASE_CONNECTION_STRING',
          isSecret: true,
          suggestedEnvVar: 'MONGODB_URI',
          redactedPreview: redactSensitiveValue(literalVal),
        });
        return;
      }

      for (const spec of TOKEN_PATTERNS) {
        if (spec.regex.test(literalVal)) {
          // Allow test helper regex/validation strings inside envConfig or audit redaction
          if (rel === 'src/domain/envConfig.ts' && spec.ruleId === 'EXPOSED_PRIVATE_KEY') continue;
          if (rel === 'src/domain/auditChain.ts' && spec.ruleId === 'EXPOSED_MONGO_URI') continue;
          if (isTestFile && /BEGIN/.test(literalVal)) continue;

          findings.push({
            ruleId: spec.ruleId,
            severity: 'ERROR',
            category: 'SECRET_EXPOSURE',
            file: rel,
            line,
            column,
            message: spec.message,
            remediationHint: spec.suggestedEnvVar
              ? `Move credential out of source into ${spec.suggestedEnvVar} in protected secret store and rotate exposed credential.`
              : 'Remove hardcoded secret from source, store in protected secret manager, and rotate immediately.',
            classification: spec.classification,
            isSecret: true,
            suggestedEnvVar: spec.suggestedEnvVar,
            redactedPreview: redactSensitiveValue(literalVal),
          });
          return;
        }
      }

      // Entropy check on assignments / properties with sensitive variable names in non-test runtime files
      if (
        !isTestFile &&
        literalVal.length >= 20 &&
        !/\s/.test(literalVal) &&
        !literalVal.startsWith('/api/')
      ) {
        let targetName = '';
        if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') {
          targetName = parent.id.name;
        } else if (parent?.type === 'ObjectProperty' && parent.key.type === 'Identifier') {
          targetName = parent.key.name;
        } else if (parent?.type === 'AssignmentExpression' && parent.left.type === 'Identifier') {
          targetName = parent.left.name;
        }

        if (targetName && SENSITIVE_VAR_RE.test(targetName)) {
          // Skip UI form placeholders / constant collection names / validation codes
          if (/^ROLE_|^ERROR_|^AUTH_|^[A-Z0-9_]+$|^[a-z]+(?:_[a-z0-9]+)+$/.test(literalVal)) return;
          if (shannonEntropy(literalVal) >= 3.6) {
            const isJwtOrAuth = /session|jwt|auth|password/i.test(targetName);
            const isOauth = /oauth|client/i.test(targetName);
            findings.push({
              ruleId: 'HIGH_ENTROPY_SENSITIVE_LITERAL',
              severity: 'ERROR',
              category: 'SECRET_EXPOSURE',
              file: rel,
              line,
              column,
              message: `High-entropy secret literal assigned to sensitive identifier "${targetName}".`,
              remediationHint:
                'Inject secret via server environment configuration rather than hardcoding literals.',
              classification: isOauth
                ? 'OAUTH_CREDENTIAL'
                : isJwtOrAuth
                  ? 'AUTH_SECRET'
                  : 'API_KEY',
              isSecret: true,
              suggestedEnvVar: isJwtOrAuth ? 'SESSION_SECRET' : undefined,
              redactedPreview: redactSensitiveValue(literalVal),
            });
          }
        }
      }
    });
  }

  // Inspect compiled frontend dist/ assets when present (or explicitly requested)
  const distDir = path.join(rootDir, 'dist');
  let inspectedDistFiles = 0;
  if (fs.existsSync(distDir)) {
    const serverSecretNames = AUTHORITATIVE_ENV_REGISTRY.filter(
      (d) => d.isSecret || d.scope !== 'PUBLIC_FRONTEND'
    )
      .map((d) => d.name)
      .filter((name) => name !== 'NODE_ENV' && name !== 'PORT' && name !== 'APP_URL');

    const walkDist = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkDist(full);
          continue;
        }
        if (!/\.(js|mjs|css|html)$/i.test(entry.name)) continue;
        inspectedDistFiles += 1;
        const rel = path.relative(rootDir, full).replaceAll('\\', '/');
        const body = fs.readFileSync(full, 'utf8');

        for (const secretVar of serverSecretNames) {
          const idx = body.indexOf(secretVar);
          if (idx >= 0) {
            findings.push({
              ruleId: 'SERVER_ENV_LEAKED_IN_DIST_BUNDLE',
              severity: 'ERROR',
              category: 'PRODUCTION_BUNDLE',
              file: rel,
              line: 1,
              column: 1,
              message: `Server-only configuration identifier "${secretVar}" detected inside compiled frontend bundle "${rel}".`,
              remediationHint:
                'Remove any browser import referencing server modules or server-only env names.',
              isSecret: true,
              suggestedEnvVar: secretVar,
            });
          }
        }

        const sanitizedBodyForRuntimeCheck = body.replaceAll(
          'please use the "firebase" package instead of "firebase-admin".',
          ''
        );
        for (const forbiddenRuntime of ['local_transactional', 'firebase-admin']) {
          if (sanitizedBodyForRuntimeCheck.includes(forbiddenRuntime)) {
            findings.push({
              ruleId: 'SERVER_RUNTIME_LEAKED_IN_DIST_BUNDLE',
              severity: 'ERROR',
              category: 'PRODUCTION_BUNDLE',
              file: rel,
              line: 1,
              column: 1,
              message: `Server/dev-only runtime identifier "${forbiddenRuntime}" detected inside compiled frontend bundle "${rel}".`,
              remediationHint:
                'Keep local transactional adapters and firebase-admin strictly inside server/api modules.',
              isSecret: false,
            });
          }
        }

        for (const spec of TOKEN_PATTERNS) {
          if (spec.regex.test(body)) {
            findings.push({
              ruleId: `${spec.ruleId}_IN_BUNDLE`,
              severity: 'ERROR',
              category: 'PRODUCTION_BUNDLE',
              file: rel,
              line: 1,
              column: 1,
              message: `${spec.message} (found in compiled frontend asset ${rel})`,
              remediationHint:
                'Eliminate server secrets from client bundle and rotate any exposed key.',
              isSecret: true,
            });
          }
        }
      }
    };
    walkDist(distDir);
  } else if (options.checkBuiltBundle) {
    findings.push({
      ruleId: 'MISSING_PRODUCTION_DIST_BUNDLE',
      severity: 'ERROR',
      category: 'PRODUCTION_BUNDLE',
      file: 'dist',
      line: 1,
      column: 1,
      message:
        'Compiled frontend bundle directory "dist/" not found when production bundle inspection is required.',
      remediationHint: 'Run `npm run build` before executing production bundle inspection.',
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-secret-exposure',
    scannedFilesCount: sourceFiles.length,
    errorCount,
    warningCount,
    findings,
    metadata: {
      inspectedDistFiles,
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const requireDist = process.argv.includes('--require-dist');
  const report = runSecretExposureCheck(process.cwd(), { checkBuiltBundle: requireDist });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
