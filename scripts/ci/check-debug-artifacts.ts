import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  collectProjectFiles,
  extractTemplateOrStringText,
  parseSourceAst,
  walkAst,
} from './astUtils';
import type { IntegrityFinding, ScannerReport } from './types';

const DEBUG_ROUTE_RE = /^\/(?:__debug|debug|test-auth|dev-bypass|mock-[a-z0-9-]+)(?:\/|$)/i;
const AUTH_BYPASS_IDENTIFIERS = new Set([
  'skipAuth',
  'bypassAuth',
  'disableAuth',
  'DISABLE_AUTH',
  'BYPASS_RBAC',
  'mockAdminMode',
]);
const SENSITIVE_LOG_KEY_RE =
  /^(?:password|newPassword|token|csrfToken|sessionId|mongodbUri|secret|authorization|cookie|privateKey)$/i;

export function runDebugArtifactsCheck(rootDir: string): ScannerReport {
  const files = collectProjectFiles(rootDir, { includeTests: false, includeScripts: false });
  const findings: IntegrityFinding[] = [];

  for (const rel of files) {
    const full = path.join(rootDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;

    walkAst(ast, (node) => {
      const line = node.loc?.start.line || 1;
      const column = (node.loc?.start.column || 0) + 1;

      if (node.type === 'DebuggerStatement') {
        findings.push({
          ruleId: 'DEBUGGER_STATEMENT',
          severity: 'ERROR',
          category: 'DEBUG_ARTIFACT',
          file: rel,
          line,
          column,
          message: 'Leftover `debugger;` statement found in application source.',
          remediationHint: 'Remove debugger statements before committing.',
        });
      }

      if (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'eval'
      ) {
        findings.push({
          ruleId: 'UNSAFE_EVAL',
          severity: 'ERROR',
          category: 'DEBUG_ARTIFACT',
          file: rel,
          line,
          column,
          message: 'Dynamic `eval()` call is forbidden.',
          remediationHint: 'Replace eval() with safe explicit logic.',
        });
      }

      if (node.type === 'Identifier' && AUTH_BYPASS_IDENTIFIERS.has(node.name)) {
        findings.push({
          ruleId: 'AUTH_BYPASS_ARTIFACT',
          severity: 'ERROR',
          category: 'DEBUG_ARTIFACT',
          file: rel,
          line,
          column,
          message: `Auth/security bypass identifier "${node.name}" detected in runtime code.`,
          remediationHint: 'Remove development authentication bypasses from runtime modules.',
        });
      }

      // Check Express debug routes: app.get('/debug', ...) or router.post('/__debug', ...)
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
        const propName =
          node.callee.property.type === 'Identifier' ? node.callee.property.name : '';
        if (
          ['get', 'post', 'put', 'patch', 'delete', 'use'].includes(propName) &&
          node.arguments.length >= 2
        ) {
          const routeInfo = extractTemplateOrStringText(node.arguments[0] as never);
          if (routeInfo.kind !== 'none' && DEBUG_ROUTE_RE.test(routeInfo.staticText)) {
            findings.push({
              ruleId: 'DEBUG_ROUTE_EXPOSED',
              severity: 'ERROR',
              category: 'DEBUG_ARTIFACT',
              file: rel,
              line,
              column,
              message: `Debug/bypass route "${routeInfo.staticText}" exposed in Express router.`,
              remediationHint:
                'Remove debug routes or keep strictly inside isolated test harnesses.',
            });
          }
        }

        // Check console.* logging sensitive identifiers or secret variables
        if (
          node.callee.object.type === 'Identifier' &&
          node.callee.object.name === 'console' &&
          ['log', 'info', 'warn', 'error', 'debug'].includes(propName)
        ) {
          for (const arg of node.arguments) {
            walkAst(arg, (inner) => {
              if (inner.type === 'Identifier' && SENSITIVE_LOG_KEY_RE.test(inner.name)) {
                findings.push({
                  ruleId: 'SENSITIVE_CONSOLE_LOG',
                  severity: 'ERROR',
                  category: 'DEBUG_ARTIFACT',
                  file: rel,
                  line: inner.loc?.start.line || line,
                  column: (inner.loc?.start.column || 0) + 1,
                  message: `console.${propName}() references potentially sensitive identifier "${inner.name}".`,
                  remediationHint:
                    'Never log passwords, tokens, session IDs, private keys, or MongoDB URIs.',
                  isSecret: true,
                });
              }
            });
          }
        }
      }
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-debug-artifacts',
    scannedFilesCount: files.length,
    errorCount,
    warningCount,
    findings,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const report = runDebugArtifactsCheck(process.cwd());
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
