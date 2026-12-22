import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Node } from '@babel/types';
import { AUTHORITATIVE_ENV_REGISTRY } from '../../src/domain/envConfig';
import { parseSourceAst, walkAst } from './astUtils';
import { runConfigAndApiIntegrityGate } from './run-config-api-integrity-gate';
import type { AllowlistEntry, IntegrityFinding, RemediationClassification } from './types';

export type SensitivityClass = 'SECRET' | 'NON_SENSITIVE_CONFIG' | 'PUBLIC_BUILD_VAR';

export interface RemediationItem {
  file: string;
  line: number;
  column: number;
  ruleId: string;
  classification: RemediationClassification;
  sensitivity: SensitivityClass;
  targetEnvVar: string | null;
  status: 'AUTO_REMEDIATED' | 'PENDING_APPLY' | 'AMBIGUOUS_MANUAL_REVIEW';
  summary: string;
  ownerActionNotice?: string;
}

export interface RemediationReport {
  ok: boolean;
  applied: boolean;
  rootDir: string;
  totalFindingsBefore: number;
  totalErrorsAfter: number;
  autoRemediatedCount: number;
  manualReviewCount: number;
  envExampleUpdated: boolean;
  items: RemediationItem[];
  ownerGuidance: string[];
}

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

function classifySensitivity(
  classification: RemediationClassification,
  isSecret?: boolean
): SensitivityClass {
  if (
    isSecret ||
    classification === 'DATABASE_CONNECTION_STRING' ||
    classification === 'API_KEY' ||
    classification === 'AUTH_SECRET' ||
    classification === 'OAUTH_CREDENTIAL' ||
    classification === 'THIRD_PARTY_CREDENTIAL'
  ) {
    return 'SECRET';
  }
  if (classification === 'PUBLIC_FRONTEND_CONFIG' || classification === 'WEBSOCKET_ENDPOINT') {
    return 'PUBLIC_BUILD_VAR';
  }
  return 'NON_SENSITIVE_CONFIG';
}

function isFrontendRelPath(relPath: string): boolean {
  return (
    relPath === 'src/App.tsx' ||
    relPath === 'src/main.tsx' ||
    relPath.startsWith('src/components/') ||
    relPath.startsWith('src/lib/')
  );
}

function computeRelativeApiClientImport(fromRel: string): string {
  const fromDir = path.posix.dirname(fromRel);
  const rel = path.posix.relative(fromDir, 'src/lib/apiClient');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function applyTextEdits(source: string, edits: TextEdit[]): string {
  if (edits.length === 0) return source;
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = source;
  let lastStart = Infinity;
  for (const edit of sorted) {
    if (edit.end > lastStart) continue; // skip overlapping edits defensively
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
    lastStart = edit.start;
  }
  return out;
}

function ensureNamedImport(code: string, importPath: string, namedSymbol: string): string {
  const existingImportRe = new RegExp(
    `import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${importPath.replaceAll('.', '\\.')}['"]`
  );
  const match = code.match(existingImportRe);
  if (match) {
    const names = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.includes(namedSymbol)) {
      const updated = `import { ${[...names, namedSymbol].join(', ')} } from '${importPath}'`;
      return code.replace(existingImportRe, updated);
    }
    return code;
  }
  return `import { ${namedSymbol} } from '${importPath}';\n${code}`;
}

function ensureEnvExamplePlaceholder(rootDir: string, varName: string): boolean {
  const envExamplePath = path.join(rootDir, '.env.example');
  if (!fs.existsSync(envExamplePath)) {
    fs.writeFileSync(
      envExamplePath,
      `# Auto-added environment placeholder (never place secrets here)\n${varName}=\n`,
      'utf8'
    );
    return true;
  }
  const current = fs.readFileSync(envExamplePath, 'utf8');
  const existingLineRe = new RegExp(`^\\s*${varName}=`, 'm');
  if (existingLineRe.test(current)) return false;
  const suffix = current.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(envExamplePath, `${current}${suffix}${varName}=\n`, 'utf8');
  return true;
}

export function remediateConfigurationFindings(
  rootDir: string,
  options: {
    apply?: boolean;
    allowlist?: readonly AllowlistEntry[];
    skipEnvDocsCheck?: boolean;
  } = {}
): RemediationReport {
  const apply = Boolean(options.apply);
  const initialGate = runConfigAndApiIntegrityGate(rootDir, {
    allowlist: options.allowlist,
    skipEnvDocsCheck: options.skipEnvDocsCheck,
  });

  const errorFindings = initialGate.findings.filter((f) => f.severity === 'ERROR');
  const items: RemediationItem[] = [];
  const findingsByFile = new Map<string, IntegrityFinding[]>();
  for (const f of errorFindings) {
    const list = findingsByFile.get(f.file) || [];
    list.push(f);
    findingsByFile.set(f.file, list);
  }

  let envExampleUpdated = false;
  const varsNeedingExample = new Set<string>();
  const registryNames = new Set(AUTHORITATIVE_ENV_REGISTRY.map((d) => d.name));

  for (const [rel, fileFindings] of findingsByFile.entries()) {
    if (rel === '.env.example') {
      for (const f of fileFindings) {
        if (f.ruleId === 'MISSING_ENV_EXAMPLE_DECLARATION' && f.suggestedEnvVar) {
          varsNeedingExample.add(f.suggestedEnvVar);
          items.push({
            file: rel,
            line: f.line,
            column: f.column,
            ruleId: f.ruleId,
            classification: 'ENVIRONMENT_CONFIG',
            sensitivity: 'NON_SENSITIVE_CONFIG',
            targetEnvVar: f.suggestedEnvVar,
            status: apply ? 'AUTO_REMEDIATED' : 'PENDING_APPLY',
            summary: f.message,
            ownerActionNotice: `Added empty ${f.suggestedEnvVar}= placeholder in .env.example without secret values.`,
          });
        } else {
          items.push({
            file: rel,
            line: f.line,
            column: f.column,
            ruleId: f.ruleId,
            classification: 'ENVIRONMENT_CONFIG',
            sensitivity: f.isSecret ? 'SECRET' : 'NON_SENSITIVE_CONFIG',
            targetEnvVar: f.suggestedEnvVar || null,
            status: 'AMBIGUOUS_MANUAL_REVIEW',
            summary: f.message,
          });
        }
      }
      continue;
    }

    const fullPath = path.join(rootDir, rel);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      for (const f of fileFindings) {
        const classification = f.classification || 'AMBIGUOUS_MANUAL_REVIEW';
        items.push({
          file: rel,
          line: f.line,
          column: f.column,
          ruleId: f.ruleId,
          classification,
          sensitivity: classifySensitivity(classification, f.isSecret),
          targetEnvVar: f.suggestedEnvVar || null,
          status: 'AMBIGUOUS_MANUAL_REVIEW',
          summary: f.message,
        });
      }
      continue;
    }

    const code = fs.readFileSync(fullPath, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;

    const edits: TextEdit[] = [];
    const importsNeeded = new Set<'apiFetch' | 'resolveWebSocketUrl'>();
    const matchedIndices = new Set<number>();

    const recordRemediation = (
      idx: number,
      classification: RemediationClassification,
      targetEnvVar: string | null,
      ownerActionNotice?: string
    ) => {
      matchedIndices.add(idx);
      const f = fileFindings[idx];
      if (targetEnvVar && registryNames.has(targetEnvVar)) {
        varsNeedingExample.add(targetEnvVar);
      }
      items.push({
        file: rel,
        line: f.line,
        column: f.column,
        ruleId: f.ruleId,
        classification,
        sensitivity: classifySensitivity(classification, f.isSecret),
        targetEnvVar,
        status: apply ? 'AUTO_REMEDIATED' : 'PENDING_APPLY',
        summary: f.message,
        ownerActionNotice,
      });
    };

    const isFrontend = isFrontendRelPath(rel);

    walkAst(ast, (node: Node) => {
      const nodeLine = node.loc?.start.line || -1;
      if (nodeLine <= 0) return;

      // 1. Unambiguous hardcoded MongoDB URI literal
      if (node.type === 'StringLiteral' && /^mongodb(?:\+srv)?:\/\//i.test(node.value)) {
        const fIdx = fileFindings.findIndex(
          (f, idx) =>
            !matchedIndices.has(idx) && f.ruleId === 'EXPOSED_MONGO_URI' && f.line === nodeLine
        );
        if (fIdx >= 0 && typeof node.start === 'number' && typeof node.end === 'number') {
          const targetVar = isFrontend ? null : 'MONGODB_URI';
          if (targetVar) {
            edits.push({
              start: node.start,
              end: node.end,
              replacement: `process.env.${targetVar}`,
            });
            recordRemediation(
              fIdx,
              'DATABASE_CONNECTION_STRING',
              targetVar,
              'Detected hardcoded MongoDB connection string. Classification: SECRET. Required environment variable: MONGODB_URI. Action: Configure MONGODB_URI in the protected deployment environment and rotate the previously exposed credential immediately.'
            );
          }
        }
      }

      // 2. Unambiguous frontend WebSocket URL literal -> resolveWebSocketUrl('/path')
      if (
        isFrontend &&
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'WebSocket' &&
        node.arguments[0]?.type === 'StringLiteral'
      ) {
        const arg0 = node.arguments[0];
        if (/^wss?:\/\//i.test(arg0.value)) {
          const matchingWsIndices = fileFindings
            .map((f, idx) => ({ f, idx }))
            .filter(
              ({ f, idx }) =>
                !matchedIndices.has(idx) &&
                (f.ruleId === 'DIRECT_WEBSOCKET_LITERAL' ||
                  f.ruleId === 'HARDCODED_WEBSOCKET_URL') &&
                Math.abs(f.line - nodeLine) <= 1
            );
          if (
            matchingWsIndices.length > 0 &&
            typeof arg0.start === 'number' &&
            typeof arg0.end === 'number'
          ) {
            try {
              const parsed = new URL(arg0.value);
              const wsPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '/ws';
              edits.push({
                start: arg0.start,
                end: arg0.end,
                replacement: `resolveWebSocketUrl('${wsPath}')`,
              });
              importsNeeded.add('resolveWebSocketUrl');
              for (const { idx } of matchingWsIndices) {
                recordRemediation(
                  idx,
                  'WEBSOCKET_ENDPOINT',
                  'VITE_API_BASE_URL',
                  'Replaced hardcoded WebSocket URL with centralized resolveWebSocketUrl() governed by VITE_API_BASE_URL.'
                );
              }
            } catch {
              // Fall back to manual review if URL parsing fails
            }
          }
        }
      }

      // 3. Unambiguous frontend direct fetch('https://.../api/...') or fetch('/api/...') -> apiFetch('/api/...')
      const isDirectFetchCall =
        node.type === 'CallExpression' &&
        ((node.callee.type === 'Identifier' && node.callee.name === 'fetch') ||
          (node.callee.type === 'MemberExpression' &&
            node.callee.object.type === 'Identifier' &&
            node.callee.object.name === 'window' &&
            node.callee.property.type === 'Identifier' &&
            node.callee.property.name === 'fetch'));

      if (isFrontend && isDirectFetchCall && node.arguments[0]?.type === 'StringLiteral') {
        const arg0 = node.arguments[0];
        const rawUrl = arg0.value.trim();
        let relativeApiPath: string | null = null;
        if (rawUrl.startsWith('/api/')) {
          relativeApiPath = rawUrl;
        } else if (/^https?:\/\/[^/]+\/api\//i.test(rawUrl)) {
          try {
            const parsed = new URL(rawUrl);
            relativeApiPath = `${parsed.pathname}${parsed.search}`;
          } catch {
            relativeApiPath = null;
          }
        }

        if (
          relativeApiPath &&
          typeof node.callee.start === 'number' &&
          typeof node.callee.end === 'number'
        ) {
          const matchingIndices = fileFindings
            .map((f, idx) => ({ f, idx }))
            .filter(
              ({ f, idx }) =>
                !matchedIndices.has(idx) &&
                Math.abs(f.line - nodeLine) <= 1 &&
                (f.ruleId === 'UNAPPROVED_DIRECT_FETCH' ||
                  f.ruleId === 'API_BOUNDARY_DIRECT_FETCH' ||
                  f.ruleId === 'HARDCODED_API_BASE_URL' ||
                  f.ruleId === 'HARDCODED_LOCALHOST_URL')
            );

          if (
            matchingIndices.length > 0 &&
            typeof arg0.start === 'number' &&
            typeof arg0.end === 'number'
          ) {
            edits.push({
              start: node.callee.start,
              end: node.callee.end,
              replacement: 'apiFetch',
            });
            if (relativeApiPath !== rawUrl) {
              edits.push({
                start: arg0.start,
                end: arg0.end,
                replacement: `'${relativeApiPath}'`,
              });
            }
            importsNeeded.add('apiFetch');
            for (const { idx, f } of matchingIndices) {
              recordRemediation(
                idx,
                f.classification || 'PUBLIC_FRONTEND_CONFIG',
                'VITE_API_BASE_URL',
                'Replaced direct fetch() / hardcoded API URL with centralized apiFetch() backed by VITE_API_BASE_URL.'
              );
            }
          }
        }
      }
    });

    if (apply && edits.length > 0) {
      let updatedCode = applyTextEdits(code, edits);
      const importRel = computeRelativeApiClientImport(rel);
      for (const sym of importsNeeded) {
        updatedCode = ensureNamedImport(updatedCode, importRel, sym);
      }
      fs.writeFileSync(fullPath, updatedCode, 'utf8');
    }

    // Remaining findings in this file require developer review (ambiguous external endpoints, unknown secrets, debug artifacts)
    fileFindings.forEach((f, idx) => {
      if (matchedIndices.has(idx)) return;
      const classification = f.classification || 'AMBIGUOUS_MANUAL_REVIEW';
      const sensitivity = classifySensitivity(classification, f.isSecret);
      if (f.suggestedEnvVar && registryNames.has(f.suggestedEnvVar)) {
        varsNeedingExample.add(f.suggestedEnvVar);
      }
      items.push({
        file: rel,
        line: f.line,
        column: f.column,
        ruleId: f.ruleId,
        classification,
        sensitivity,
        targetEnvVar: f.suggestedEnvVar || null,
        status: 'AMBIGUOUS_MANUAL_REVIEW',
        summary: f.message,
        ownerActionNotice:
          sensitivity === 'SECRET'
            ? `Detected exposed secret (${f.ruleId}) in ${rel}:${f.line}. Classification: SECRET. Remove literal, configure ${f.suggestedEnvVar || 'a dedicated protected environment secret'}, rotate exposed credential immediately, and verify Git history cleanup if already pushed.`
            : `Developer review required for ${f.ruleId} at ${rel}:${f.line}. Either parameterize via environment configuration or document an approved exception in scripts/ci/allowlist.ts.`,
      });
    });
  }

  if (apply) {
    for (const varName of varsNeedingExample) {
      if (ensureEnvExamplePlaceholder(rootDir, varName)) {
        envExampleUpdated = true;
      }
    }
  }

  const finalGate = apply
    ? runConfigAndApiIntegrityGate(rootDir, {
        allowlist: options.allowlist,
        skipEnvDocsCheck: options.skipEnvDocsCheck,
      })
    : initialGate;

  const hasSecretFindings = items.some((i) => i.sensitivity === 'SECRET');
  const ownerGuidance: string[] = [
    'CI workflows never hold broad administrative credentials to create cloud/provider secrets autonomously; only repository/platform owners may create and inject protected secrets.',
    'Keep .env and all real secret values excluded from Git, logs, CI artifacts, and VITE_* browser variables.',
  ];
  if (hasSecretFindings) {
    ownerGuidance.push(
      'CRITICAL CREDENTIAL ROTATION: Any credential committed to source control or visible in a PR diff must be treated as compromised. Rotate immediately in MongoDB Atlas / GitHub App / Cloud Storage / IdP, and purge commit history with git filter-repo before merging.'
    );
    ownerGuidance.push(
      'Hosting Setup: Configure private secrets in GitHub Environment Secrets, Render Environment Secrets, Fly.io (`fly secrets set`), or Railway Variables, and re-run deploy/CI.'
    );
  }

  const autoRemediatedCount = items.filter((i) => i.status === 'AUTO_REMEDIATED').length;
  const manualReviewCount = items.filter((i) => i.status === 'AMBIGUOUS_MANUAL_REVIEW').length;

  return {
    ok: finalGate.ok,
    applied: apply,
    rootDir,
    totalFindingsBefore: errorFindings.length,
    totalErrorsAfter: finalGate.totalErrors,
    autoRemediatedCount,
    manualReviewCount,
    envExampleUpdated,
    items,
    ownerGuidance,
  };
}

function parseArgs(argv: string[]): { rootDir: string; apply: boolean } {
  let rootDir = process.cwd();
  let apply = false;
  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg.startsWith('--target-dir='))
      rootDir = path.resolve(arg.slice('--target-dir='.length));
  }
  return { rootDir, apply };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = parseArgs(process.argv.slice(2));
  const report = remediateConfigurationFindings(args.rootDir, { apply: args.apply });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok && args.apply) {
    process.exit(1);
  }
}
