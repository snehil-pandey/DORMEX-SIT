import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isAllowlistedFinding, INTEGRITY_ALLOWLIST } from './allowlist';
import {
  collectProjectFiles,
  extractTemplateOrStringText,
  parseSourceAst,
  walkAst,
} from './astUtils';
import type { AllowlistEntry, IntegrityFinding, ScannerReport } from './types';

const COMPETING_HTTP_LIBS = new Set([
  'axios',
  'ky',
  'got',
  'superagent',
  'node-fetch',
  'undici',
  'request',
]);

function isFrontendModule(relPath: string): boolean {
  return (
    relPath === 'src/App.tsx' ||
    relPath === 'src/main.tsx' ||
    relPath.startsWith('src/components/') ||
    relPath.startsWith('src/lib/')
  );
}

export function runApiBoundariesCheck(
  rootDir: string,
  options: { allowlist?: readonly AllowlistEntry[] } = {}
): ScannerReport {
  const allowlist = options.allowlist || INTEGRITY_ALLOWLIST;
  const files = collectProjectFiles(rootDir, { includeTests: false, includeScripts: false });
  const findings: IntegrityFinding[] = [];

  for (const rel of files) {
    const full = path.join(rootDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;

    walkAst(ast, (node) => {
      // 1. Disallow competing HTTP client libraries
      if (node.type === 'ImportDeclaration') {
        const sourceVal = node.source.value.trim();
        const pkgName = sourceVal.startsWith('@')
          ? sourceVal.split('/').slice(0, 2).join('/')
          : sourceVal.split('/')[0];
        if (COMPETING_HTTP_LIBS.has(pkgName)) {
          findings.push({
            ruleId: 'COMPETING_HTTP_CLIENT_IMPORT',
            severity: 'ERROR',
            category: 'API_BOUNDARY',
            file: rel,
            line: node.loc?.start.line || 1,
            column: (node.loc?.start.column || 0) + 1,
            message: `Competing HTTP client library "${sourceVal}" imported. Use Dormex's single centralized apiClient.`,
            remediationHint:
              'Replace third-party HTTP clients with apiFetch/apiClient from src/lib/apiClient.ts.',
            classification: 'PUBLIC_FRONTEND_CONFIG',
            isSecret: false,
          });
        }
      }

      // 2. Prevent duplicate VITE_API_BASE_URL resolution outside src/lib/apiClient.ts & envConfig
      if (
        node.type === 'MemberExpression' &&
        node.object.type === 'MemberExpression' &&
        node.object.object.type === 'MetaProperty' &&
        node.object.property.type === 'Identifier' &&
        node.object.property.name === 'env' &&
        node.property.type === 'Identifier' &&
        node.property.name === 'VITE_API_BASE_URL'
      ) {
        if (rel !== 'src/lib/apiClient.ts') {
          findings.push({
            ruleId: 'DUPLICATE_API_BASE_URL_READ',
            severity: 'ERROR',
            category: 'API_BOUNDARY',
            file: rel,
            line: node.loc?.start.line || 1,
            column: (node.loc?.start.column || 0) + 1,
            message:
              'Duplicate import.meta.env.VITE_API_BASE_URL access outside src/lib/apiClient.ts.',
            remediationHint: 'Import getApiBaseUrl() or resolveApiUrl() from src/lib/apiClient.ts.',
            classification: 'PUBLIC_FRONTEND_CONFIG',
            isSecret: false,
            suggestedEnvVar: 'VITE_API_BASE_URL',
          });
        }
      }

      // 3. Detect XMLHttpRequest usage
      if (
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'XMLHttpRequest'
      ) {
        findings.push({
          ruleId: 'DIRECT_XHR_FORBIDDEN',
          severity: 'ERROR',
          category: 'API_BOUNDARY',
          file: rel,
          line: node.loc?.start.line || 1,
          column: (node.loc?.start.column || 0) + 1,
          message: 'Direct XMLHttpRequest bypasses centralized API client governance.',
          remediationHint: 'Use apiFetch/apiClient from src/lib/apiClient.ts.',
        });
      }

      // 4. Enforce centralized WebSocket URL resolution in frontend
      if (
        isFrontendModule(rel) &&
        node.type === 'NewExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'WebSocket'
      ) {
        const arg0 = node.arguments[0];
        const info = extractTemplateOrStringText(arg0 as never);
        if (info.kind !== 'none' && /^wss?:\/\//i.test(info.staticText)) {
          findings.push({
            ruleId: 'DIRECT_WEBSOCKET_LITERAL',
            severity: 'ERROR',
            category: 'API_BOUNDARY',
            file: rel,
            line: node.loc?.start.line || 1,
            column: (node.loc?.start.column || 0) + 1,
            message:
              'Direct WebSocket literal bypasses resolveWebSocketUrl() in src/lib/apiClient.ts.',
            remediationHint: 'Resolve WebSocket endpoints using resolveWebSocketUrl("/ws").',
            classification: 'WEBSOCKET_ENDPOINT',
            suggestedEnvVar: 'VITE_API_BASE_URL',
          });
        }
      }

      // 5. Inspect direct fetch(...) calls across application code
      const isGlobalFetch =
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'fetch';
      const isWindowFetch =
        node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        node.callee.object.type === 'Identifier' &&
        node.callee.object.name === 'window' &&
        node.callee.property.type === 'Identifier' &&
        node.callee.property.name === 'fetch';

      if (isGlobalFetch || isWindowFetch) {
        if (rel === 'src/lib/apiClient.ts') return;

        const arg0 = node.arguments[0];
        const info = extractTemplateOrStringText(arg0 as never);
        const targetPreview = info.staticText;
        const line = node.loc?.start.line || 1;
        const column = (node.loc?.start.column || 0) + 1;

        const isExternalHttpUrl = /^https?:\/\//i.test(targetPreview);
        const isRelativeApiCall = info.kind !== 'none' ? targetPreview.startsWith('/api/') : true; // dynamic `url` variable that must be validated against relative allowlist

        if (isExternalHttpUrl) {
          if (
            !isAllowlistedFinding({ ruleId: 'API_BOUNDARY_DIRECT_FETCH', file: rel }, allowlist)
          ) {
            findings.push({
              ruleId: 'API_BOUNDARY_DIRECT_FETCH',
              severity: 'ERROR',
              category: 'API_BOUNDARY',
              file: rel,
              line,
              column,
              message: `Direct external fetch("${targetPreview}") bypasses approved API/infrastructure modules.`,
              remediationHint: isFrontendModule(rel)
                ? 'Route frontend requests through src/lib/apiClient.ts using relative /api/* paths.'
                : 'Move external HTTP calls into a governed server service or document an approved exception.',
              classification: isFrontendModule(rel) ? 'PUBLIC_FRONTEND_CONFIG' : 'BACKEND_API_URL',
              suggestedEnvVar: isFrontendModule(rel) ? 'VITE_API_BASE_URL' : 'APP_URL',
            });
          }
          return;
        }

        if (isFrontendModule(rel)) {
          if (!isRelativeApiCall) {
            findings.push({
              ruleId: 'UNAPPROVED_DIRECT_FETCH_PATH',
              severity: 'ERROR',
              category: 'API_BOUNDARY',
              file: rel,
              line,
              column,
              message: `Direct fetch("${targetPreview}") targets non-/api/ path outside src/lib/apiClient.ts.`,
              remediationHint: 'Use apiClient/apiFetch from src/lib/apiClient.ts.',
              classification: 'PUBLIC_FRONTEND_CONFIG',
            });
            return;
          }

          if (
            !isAllowlistedFinding(
              { ruleId: 'API_BOUNDARY_RELATIVE_ADAPTER_FETCH', file: rel },
              allowlist
            )
          ) {
            findings.push({
              ruleId: 'UNAPPROVED_DIRECT_FETCH',
              severity: 'ERROR',
              category: 'API_BOUNDARY',
              file: rel,
              line,
              column,
              message: `Direct fetch() call in "${rel}" bypasses apiClient/apiFetch in src/lib/apiClient.ts.`,
              remediationHint: 'Import apiClient or apiFetch from src/lib/apiClient.ts.',
              classification: 'PUBLIC_FRONTEND_CONFIG',
            });
          }
        } else if (
          !isAllowlistedFinding({ ruleId: 'API_BOUNDARY_DIRECT_FETCH', file: rel }, allowlist)
        ) {
          findings.push({
            ruleId: 'API_BOUNDARY_DIRECT_FETCH',
            severity: 'ERROR',
            category: 'API_BOUNDARY',
            file: rel,
            line,
            column,
            message: `Direct fetch() usage in "${rel}" outside approved infrastructure modules.`,
            remediationHint:
              'Encapsulate external HTTP calls inside an approved integration module.',
            classification: 'INTERNAL_SERVICE_ENDPOINT',
          });
        }
      }
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-api-boundaries',
    scannedFilesCount: files.length,
    errorCount,
    warningCount,
    findings,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const report = runApiBoundariesCheck(process.cwd());
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
