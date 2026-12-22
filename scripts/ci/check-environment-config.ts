import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AUTHORITATIVE_ENV_REGISTRY,
  validateStartupConfiguration,
} from '../../src/domain/envConfig';
import { collectProjectFiles, parseSourceAst, walkAst } from './astUtils';
import type { IntegrityFinding, ScannerReport } from './types';

const RUNTIME_AMBIENT_ENV_NAMES = new Set([
  'GITHUB_ACTIONS',
  'NODE_TEST_CONTEXT',
  'ALLOW_MONGODB_URI_TEST_FALLBACK',
  'VERCEL',
  'VERCEL_ENV',
  'MODE',
  'DEV',
  'PROD',
  'BASE_URL',
  'SSR',
]);

export function runEnvironmentConfigCheck(rootDir: string): ScannerReport {
  const files = collectProjectFiles(rootDir, { includeTests: true, includeScripts: false });
  const findings: IntegrityFinding[] = [];

  const registryMap = new Map(AUTHORITATIVE_ENV_REGISTRY.map((d) => [d.name, d]));
  const consumedVars = new Set<string>();

  for (const rel of files) {
    const isTestFile = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(rel);
    const full = path.join(rootDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;

    walkAst(ast, (node) => {
      // Detect process.env.<NAME>
      if (
        node.type === 'MemberExpression' &&
        node.object.type === 'MemberExpression' &&
        node.object.object.type === 'Identifier' &&
        node.object.object.name === 'process' &&
        node.object.property.type === 'Identifier' &&
        node.object.property.name === 'env' &&
        node.property.type === 'Identifier' &&
        !node.computed
      ) {
        const varName = node.property.name;
        consumedVars.add(varName);
        if (
          !isTestFile &&
          rel !== 'src/domain/envConfig.ts' &&
          !registryMap.has(varName) &&
          !RUNTIME_AMBIENT_ENV_NAMES.has(varName)
        ) {
          findings.push({
            ruleId: 'UNREGISTERED_ENV_VARIABLE',
            severity: 'ERROR',
            category: 'ENVIRONMENT_CONFIG',
            file: rel,
            line: node.loc?.start.line || 1,
            column: (node.loc?.start.column || 0) + 1,
            message: `Environment variable "process.env.${varName}" is consumed without declaration in AUTHORITATIVE_ENV_REGISTRY.`,
            remediationHint:
              'Declare every valid variable in src/domain/envConfig.ts, .env.example, and docs/ENVIRONMENT_CONFIGURATION.md.',
            classification: 'ENVIRONMENT_CONFIG',
            suggestedEnvVar: varName,
          });
        }
      }

      // Detect import.meta.env.<NAME>
      if (
        !isTestFile &&
        node.type === 'MemberExpression' &&
        node.object.type === 'MemberExpression' &&
        node.object.object.type === 'MetaProperty' &&
        node.object.property.type === 'Identifier' &&
        node.object.property.name === 'env' &&
        node.property.type === 'Identifier' &&
        !node.computed
      ) {
        const varName = node.property.name;
        consumedVars.add(varName);
        if (!RUNTIME_AMBIENT_ENV_NAMES.has(varName)) {
          const def = registryMap.get(varName);
          if (!def) {
            findings.push({
              ruleId: 'UNREGISTERED_FRONTEND_ENV_VAR',
              severity: 'ERROR',
              category: 'ENVIRONMENT_CONFIG',
              file: rel,
              line: node.loc?.start.line || 1,
              column: (node.loc?.start.column || 0) + 1,
              message: `Frontend variable "import.meta.env.${varName}" is not registered in AUTHORITATIVE_ENV_REGISTRY.`,
              remediationHint:
                'Only non-secret PUBLIC_FRONTEND VITE_* vars declared in envConfig.ts may be read.',
              classification: 'PUBLIC_FRONTEND_CONFIG',
              suggestedEnvVar: varName,
            });
          } else if (
            def.isSecret ||
            def.scope !== 'PUBLIC_FRONTEND' ||
            !varName.startsWith('VITE_')
          ) {
            findings.push({
              ruleId: 'SERVER_VAR_IN_FRONTEND_IMPORT_META',
              severity: 'ERROR',
              category: 'ENVIRONMENT_CONFIG',
              file: rel,
              line: node.loc?.start.line || 1,
              column: (node.loc?.start.column || 0) + 1,
              message: `Non-public/secret variable "${varName}" accessed via import.meta.env.`,
              remediationHint:
                'Move usage to server-side modules; never expose secrets via import.meta.env.',
              isSecret: def.isSecret,
              suggestedEnvVar: varName,
            });
          }
        }
      }
    });
  }

  // Ensure every registry var has an active runtime consumer
  for (const def of AUTHORITATIVE_ENV_REGISTRY) {
    if (!consumedVars.has(def.name)) {
      findings.push({
        ruleId: 'UNUSED_REGISTERED_ENV_VAR',
        severity: 'ERROR',
        category: 'ENVIRONMENT_CONFIG',
        file: 'src/domain/envConfig.ts',
        line: 1,
        column: 1,
        message: `Registered env variable "${def.name}" has no AST runtime consumer in server/client source.`,
        remediationHint:
          'Remove dead variables from AUTHORITATIVE_ENV_REGISTRY or wire runtime consumer.',
        suggestedEnvVar: def.name,
      });
    }
    if ((def.isSecret || def.scope !== 'PUBLIC_FRONTEND') && def.name.startsWith('VITE_')) {
      findings.push({
        ruleId: 'VITE_PREFIX_ON_SERVER_VAR',
        severity: 'ERROR',
        category: 'ENVIRONMENT_CONFIG',
        file: 'src/domain/envConfig.ts',
        line: 1,
        column: 1,
        message: `Server/secret variable "${def.name}" uses forbidden public "VITE_" prefix.`,
        remediationHint:
          'Remove VITE_ prefix so Vite never embeds server configuration into dist/.',
        isSecret: def.isSecret,
        suggestedEnvVar: def.name,
      });
    }
  }

  // Validate .env.example alignment & empty placeholders
  const envExamplePath = path.join(rootDir, '.env.example');
  if (!fs.existsSync(envExamplePath)) {
    findings.push({
      ruleId: 'MISSING_ENV_EXAMPLE',
      severity: 'ERROR',
      category: 'ENVIRONMENT_CONFIG',
      file: '.env.example',
      line: 1,
      column: 1,
      message: 'Missing .env.example template file.',
      remediationHint:
        'Maintain .env.example with empty declarations for environment configuration.',
    });
  } else {
    const envLines = fs
      .readFileSync(envExamplePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='));
    const exampleVars = new Map<string, string>();
    for (const line of envLines) {
      const idx = line.indexOf('=');
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      exampleVars.set(k, v);
      if (v.length > 0) {
        findings.push({
          ruleId: 'NON_EMPTY_ENV_EXAMPLE_VALUE',
          severity: 'ERROR',
          category: 'ENVIRONMENT_CONFIG',
          file: '.env.example',
          line: 1,
          column: 1,
          message: `.env.example entry "${k}" must not contain non-empty default/secret values.`,
          remediationHint: `Set "${k}=" in .env.example with empty value only.`,
        });
      }
      if (!registryMap.has(k)) {
        findings.push({
          ruleId: 'UNDOCUMENTED_ENV_EXAMPLE_VAR',
          severity: 'ERROR',
          category: 'ENVIRONMENT_CONFIG',
          file: '.env.example',
          line: 1,
          column: 1,
          message: `.env.example declares unregistered variable "${k}".`,
          remediationHint: 'Align .env.example strictly with AUTHORITATIVE_ENV_REGISTRY.',
        });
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
      if (!exampleVars.has(def.name)) {
        findings.push({
          ruleId: 'MISSING_ENV_EXAMPLE_DECLARATION',
          severity: 'ERROR',
          category: 'ENVIRONMENT_CONFIG',
          file: '.env.example',
          line: 1,
          column: 1,
          message: `.env.example is missing authoritative variable "${def.name}".`,
          remediationHint: `Add "${def.name}=" to .env.example.`,
          suggestedEnvVar: def.name,
        });
      }
    }
  }

  // Validate authoritative docs alignment
  for (const docRel of [
    'docs/ENVIRONMENT_CONFIGURATION.md',
    'docs/architecture/ENVIRONMENT_CONFIGURATION.md',
  ]) {
    const docFull = path.join(rootDir, docRel);
    if (!fs.existsSync(docFull)) {
      findings.push({
        ruleId: 'MISSING_ENV_DOCUMENTATION',
        severity: 'ERROR',
        category: 'ENVIRONMENT_CONFIG',
        file: docRel,
        line: 1,
        column: 1,
        message: `Missing required environment documentation file "${docRel}".`,
        remediationHint: `Generate and maintain ${docRel} with every variable in AUTHORITATIVE_ENV_REGISTRY.`,
      });
      continue;
    }
    const docBody = fs.readFileSync(docFull, 'utf8');
    for (const def of AUTHORITATIVE_ENV_REGISTRY) {
      if (!docBody.includes(def.name)) {
        findings.push({
          ruleId: 'UNDOCUMENTED_ENV_VARIABLE',
          severity: 'ERROR',
          category: 'ENVIRONMENT_CONFIG',
          file: docRel,
          line: 1,
          column: 1,
          message: `Variable "${def.name}" is missing from "${docRel}".`,
          remediationHint: `Document "${def.name}" (purpose, scope, requirement, placeholder, environments) in ${docRel}.`,
          suggestedEnvVar: def.name,
        });
      }
    }
    if (
      /mongodb(?:\+srv)?:\/\/[^:\s'"`]+:(?!pass\b|password\b|<)[A-Za-z0-9!@#$%^&*_-]{10,}@/i.test(
        docBody
      )
    ) {
      findings.push({
        ruleId: 'CREDENTIALS_IN_DOCUMENTATION',
        severity: 'ERROR',
        category: 'ENVIRONMENT_CONFIG',
        file: docRel,
        line: 1,
        column: 1,
        message: `Documentation file "${docRel}" appears to contain non-placeholder credentials.`,
        remediationHint: 'Use strictly synthetic placeholders in documentation.',
        isSecret: true,
      });
    }
  }

  // Verify strict production startup fail-fast validation
  const prodCheck = validateStartupConfiguration({ NODE_ENV: 'production' });
  if (prodCheck.valid) {
    findings.push({
      ruleId: 'PROD_MISSING_FAIL_FAST',
      severity: 'ERROR',
      category: 'ENVIRONMENT_CONFIG',
      file: 'src/domain/envConfig.ts',
      line: 1,
      column: 1,
      message: 'Production startup validation must fail when mandatory variables are missing.',
      remediationHint:
        'Enforce VITE_FIREBASE_*, SESSION_SECRET, and APP_URL requirements in NODE_ENV=production.',
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-environment-config',
    scannedFilesCount: files.length,
    errorCount,
    warningCount,
    findings,
    metadata: {
      registeredCount: AUTHORITATIVE_ENV_REGISTRY.length,
      consumedVarsCount: consumedVars.size,
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const report = runEnvironmentConfigCheck(process.cwd());
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
