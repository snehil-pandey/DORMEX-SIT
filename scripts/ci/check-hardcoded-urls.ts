import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Node } from '@babel/types';
import { isAllowlistedFinding, INTEGRITY_ALLOWLIST } from './allowlist';
import { collectProjectFiles, parseSourceAst, walkAst } from './astUtils';
import type { AllowlistEntry, IntegrityFinding, ScannerReport } from './types';

const W3C_STANDARD_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/xlink',
  'http://schemas.openxmlformats.org/',
]);

const RFC_DOCUMENTATION_DOMAINS = /(?:^|\.)example\.(?:com|org|net|edu)$/i;
const LOCALHOST_RE =
  /\b(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?:\/[^\s'"`]*)?/i;
const HOST_PORT_LOCAL_RE = /^localhost:\d+$/i;
const PRIVATE_IP_RE =
  /\b(?:https?|wss?):\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.169\.254)(?::\d+)?(?:\/[^\s'"`]*)?/i;
const GENERIC_HTTP_URL_RE =
  /\b(?:https?|wss?):\/\/([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?::\d+)?([^\s'"`]*)/i;
const WS_URL_RE = /\bwss?:\/\/[^\s'"`]+/i;

function shouldIgnoreLiteralContext(
  parent: Node | null,
  parentKey: string | null,
  value: string
): boolean {
  for (const ns of W3C_STANDARD_NAMESPACES) {
    if (value === ns || value.startsWith(ns)) return true;
  }
  // Ignore URL regex validator checks like startsWith('https://') or protocol === 'http://'
  if (/^https?:\/\/$|^wss?:\/\/$/i.test(value.trim())) return true;
  // Ignore JSX placeholder/example copy when clearly documentation or non-network SVG/CSS strings
  if (parent && parent.type === 'JSXAttribute' && parent.name?.type === 'JSXIdentifier') {
    const attrName = parent.name.name;
    if (attrName === 'xmlns' || attrName === 'xmlnsXlink') return true;
  }
  // Ignore RegExp sanitization patterns or replace strings
  if (
    parent &&
    parent.type === 'BinaryExpression' &&
    (parent.operator === '===' || parent.operator === '!==')
  ) {
    if (/^https?:\/\/$/i.test(value.trim())) return true;
  }
  if (parentKey === 'test' && value.length < 15) return true;
  return false;
}

export function runHardcodedUrlsCheck(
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

    walkAst(ast, (node, parent, parentKey) => {
      // 1. Detect wildcard CORS in backend headers or cors config
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
        const propName =
          node.callee.property.type === 'Identifier' ? node.callee.property.name : '';
        if (propName === 'setHeader' && node.arguments.length >= 2) {
          const headerArg = node.arguments[0];
          const valArg = node.arguments[1];
          if (
            headerArg.type === 'StringLiteral' &&
            headerArg.value.toLowerCase() === 'access-control-allow-origin' &&
            valArg.type === 'StringLiteral' &&
            valArg.value.trim() === '*'
          ) {
            findings.push({
              ruleId: 'WILDCARD_CORS_ORIGIN',
              severity: 'ERROR',
              category: 'HARDCODED_URL',
              file: rel,
              line: node.loc?.start.line || 1,
              column: (node.loc?.start.column || 0) + 1,
              message:
                'Wildcard Access-Control-Allow-Origin: "*" is disallowed in application code.',
              remediationHint: 'Validate origins against APP_URL and FRONTEND_URL allowlist.',
              classification: 'ENVIRONMENT_CONFIG',
              isSecret: false,
              suggestedEnvVar: 'FRONTEND_URL',
            });
          }
        }
        // Detect unvalidated res.redirect(req.query...)
        if (propName === 'redirect' && node.arguments.length >= 1) {
          const targetArg = node.arguments[0];
          if (targetArg.type === 'MemberExpression' || targetArg.type === 'Identifier') {
            const snippet = code.slice(targetArg.start || 0, targetArg.end || 0);
            if (/req\.(query|body|params)\./.test(snippet)) {
              findings.push({
                ruleId: 'UNVALIDATED_REDIRECT_TARGET',
                severity: 'ERROR',
                category: 'HARDCODED_URL',
                file: rel,
                line: node.loc?.start.line || 1,
                column: (node.loc?.start.column || 0) + 1,
                message:
                  'Potential open redirect: res.redirect() receives unvalidated request input.',
                remediationHint:
                  'Allow only validated relative paths or trusted APP_URL/FRONTEND_URL origins.',
                classification: 'AMBIGUOUS_MANUAL_REVIEW',
                isSecret: false,
              });
            }
          }
        }
      }

      // 2. Inspect string literals & template literals via AST
      let literalText = '';
      if (node.type === 'StringLiteral') {
        literalText = node.value;
      } else if (node.type === 'TemplateLiteral') {
        literalText = node.quasis.map((q) => q.value.cooked ?? q.value.raw ?? '').join('${expr}');
      } else if (node.type === 'RegExpLiteral') {
        literalText = node.pattern;
      } else {
        return;
      }

      if (!literalText || shouldIgnoreLiteralContext(parent, parentKey, literalText)) {
        return;
      }

      // Skip harmless TypeScript error/doc prose containing multiple sentences unless it's a direct endpoint/IP
      const line = node.loc?.start.line || 1;
      const column = (node.loc?.start.column || 0) + 1;

      if (WS_URL_RE.test(literalText)) {
        const matched = literalText.match(WS_URL_RE)?.[0] || literalText;
        if (
          !isAllowlistedFinding(
            { ruleId: 'HARDCODED_WEBSOCKET_URL', file: rel, matchedText: matched },
            allowlist
          )
        ) {
          findings.push({
            ruleId: 'HARDCODED_WEBSOCKET_URL',
            severity: 'ERROR',
            category: 'HARDCODED_URL',
            file: rel,
            line,
            column,
            message: `Hardcoded WebSocket endpoint detected (${matched}).`,
            remediationHint:
              'Use resolveWebSocketUrl("/ws") backed by VITE_API_BASE_URL / window.location.',
            classification: 'WEBSOCKET_ENDPOINT',
            isSecret: false,
            suggestedEnvVar: 'VITE_API_BASE_URL',
          });
        }
        return;
      }

      if (PRIVATE_IP_RE.test(literalText)) {
        const matched = literalText.match(PRIVATE_IP_RE)?.[0] || literalText;
        if (
          !isAllowlistedFinding(
            { ruleId: 'HARDCODED_PRIVATE_NETWORK_URL', file: rel, matchedText: matched },
            allowlist
          )
        ) {
          findings.push({
            ruleId: 'HARDCODED_PRIVATE_NETWORK_URL',
            severity: 'ERROR',
            category: 'HARDCODED_URL',
            file: rel,
            line,
            column,
            message: `Hardcoded private-network IP service endpoint detected (${matched}).`,
            remediationHint:
              'Move internal/external service endpoint configuration into server environment configuration.',
            classification: 'INTERNAL_SERVICE_ENDPOINT',
            isSecret: false,
            suggestedEnvVar: 'APP_URL',
          });
        }
        return;
      }

      // Skip prose documentation descriptions inside envConfig.ts & apiClient.ts metadata/comments
      if (rel === 'src/domain/envConfig.ts' || rel === 'src/lib/apiClient.ts') return;

      if (LOCALHOST_RE.test(literalText) || HOST_PORT_LOCAL_RE.test(literalText.trim())) {
        const matched = literalText.match(LOCALHOST_RE)?.[0] || literalText.trim();
        if (
          !isAllowlistedFinding(
            { ruleId: 'HARDCODED_LOCALHOST_URL', file: rel, matchedText: matched },
            allowlist
          )
        ) {
          findings.push({
            ruleId: 'HARDCODED_LOCALHOST_URL',
            severity: 'ERROR',
            category: 'HARDCODED_URL',
            file: rel,
            line,
            column,
            message: `Hardcoded localhost/loopback URL detected (${matched}).`,
            remediationHint:
              rel.startsWith('src/components/') || rel === 'src/App.tsx'
                ? 'Use relative /api/* paths via src/lib/apiClient.ts instead of localhost URLs.'
                : 'Read host origin from APP_URL / FRONTEND_URL or guard non-production fallback explicitly.',
            classification: rel.startsWith('src/components/')
              ? 'PUBLIC_FRONTEND_CONFIG'
              : 'BACKEND_API_URL',
            isSecret: false,
            suggestedEnvVar: rel.startsWith('src/components/') ? 'VITE_API_BASE_URL' : 'APP_URL',
          });
        }
        return;
      }

      const urlMatch = literalText.match(GENERIC_HTTP_URL_RE);
      if (urlMatch) {
        const hostname = urlMatch[1] || '';
        const matchedUrl = urlMatch[0] || '';
        if (RFC_DOCUMENTATION_DOMAINS.test(hostname)) return;

        if (
          !isAllowlistedFinding(
            { ruleId: 'HARDCODED_EXTERNAL_URL', file: rel, matchedText: matchedUrl },
            allowlist
          )
        ) {
          const isApiEndpoint =
            /\/api\b|api\.|\.run\.app|\.onrender\.com|\.vercel\.app|\.railway\.app|\.fly\.dev/i.test(
              matchedUrl
            );
          findings.push({
            ruleId: isApiEndpoint ? 'HARDCODED_API_BASE_URL' : 'HARDCODED_EXTERNAL_URL',
            severity: 'ERROR',
            category: 'HARDCODED_URL',
            file: rel,
            line,
            column,
            message: `Hardcoded URL detected (${matchedUrl}) without centralized configuration or approved exception.`,
            remediationHint: isApiEndpoint
              ? 'Route API calls through src/lib/apiClient.ts and VITE_API_BASE_URL / APP_URL instead of hardcoded hosts.'
              : 'External URLs must be environment-configured or documented in scripts/ci/allowlist.ts.',
            classification: isApiEndpoint
              ? rel.startsWith('src/components/') || rel === 'src/App.tsx'
                ? 'PUBLIC_FRONTEND_CONFIG'
                : 'BACKEND_API_URL'
              : 'AMBIGUOUS_MANUAL_REVIEW',
            isSecret: false,
            suggestedEnvVar: isApiEndpoint
              ? rel.startsWith('src/components/') || rel === 'src/App.tsx'
                ? 'VITE_API_BASE_URL'
                : 'APP_URL'
              : undefined,
          });
        }
      }
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-hardcoded-urls',
    scannedFilesCount: files.length,
    errorCount,
    warningCount,
    findings,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const report = runHardcodedUrlsCheck(process.cwd());
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
