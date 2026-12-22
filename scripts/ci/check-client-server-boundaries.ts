import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectProjectFiles, parseSourceAst, walkAst } from './astUtils';
import type { IntegrityFinding, ScannerReport } from './types';

const NODE_BUILTINS = new Set([
  'fs',
  'path',
  'os',
  'crypto',
  'http',
  'https',
  'net',
  'tls',
  'child_process',
  'worker_threads',
  'cluster',
  'zlib',
  'stream',
  'dns',
]);

const SERVER_ONLY_PACKAGES = new Set([
  'mongodb',
  'pg',
  'express',
  'ws',
  'dotenv',
  'firebase-admin',
]);

const SERVER_ONLY_LOCAL_MODULE_PATTERNS = [
  /^server$/,
  /^api\//,
  /^src\/server\//,
  /^src\/migrate$/,
  /^src\/worker$/,
  /^src\/cron$/,
  /^src\/domain\/mongoAdapter$/,
  /^src\/domain\/sessionAuth$/,
  /^src\/domain\/objectStorage$/,
  /^src\/domain\/githubIntegration$/,
  /^src\/domain\/jobQueue$/,
  /^src\/domain\/repository$/,
  /^src\/domain\/databaseAdminEngine$/,
  /^src\/domain\/liveMongoSuiteRunner$/,
  /^src\/domain\/envConfig$/,
  /^src\/domain\/seed$/,
];

function isBrowserFile(rel: string): boolean {
  return (
    rel === 'src/main.tsx' ||
    rel === 'src/App.tsx' ||
    rel.startsWith('src/components/') ||
    rel.startsWith('src/lib/') ||
    rel.startsWith('src/design-system/')
  );
}

function resolveRelativeImport(rootDir: string, fromRel: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.dirname(path.join(rootDir, fromRel));
  const candidate = path.resolve(baseDir, specifier);
  const candidates = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.js`,
    `${candidate}.jsx`,
    path.join(candidate, 'index.ts'),
    path.join(candidate, 'index.tsx'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return path
        .relative(rootDir, c)
        .replaceAll('\\', '/')
        .replace(/\.(?:tsx?|jsx?|mjs)$/, '');
    }
  }
  return path
    .relative(rootDir, candidate)
    .replaceAll('\\', '/')
    .replace(/\.(?:tsx?|jsx?|mjs)$/, '');
}

export function runClientServerBoundariesCheck(rootDir: string): ScannerReport {
  const files = collectProjectFiles(rootDir, { includeTests: false, includeScripts: false });
  const browserFiles = files.filter(isBrowserFile);
  const findings: IntegrityFinding[] = [];

  for (const rel of browserFiles) {
    const full = path.join(rootDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const ast = parseSourceAst(code, rel);
    if (!ast) continue;

    walkAst(ast, (node) => {
      // 1. Check browser module imports for Node built-ins, DB drivers, or server-only modules
      if (node.type === 'ImportDeclaration') {
        // Type-only imports (`import type ...`) compile away at build time
        if (node.importKind === 'type') return;

        const spec = node.source.value.trim();
        const line = node.loc?.start.line || 1;
        const column = (node.loc?.start.column || 0) + 1;

        if (spec.startsWith('node:') || NODE_BUILTINS.has(spec)) {
          findings.push({
            ruleId: 'NODE_BUILTIN_IN_BROWSER',
            severity: 'ERROR',
            category: 'CLIENT_SERVER_BOUNDARY',
            file: rel,
            line,
            column,
            message: `Browser module "${rel}" imports Node.js built-in "${spec}".`,
            remediationHint:
              'Move Node.js operations behind backend Express APIs under server.ts / src/server/.',
          });
          return;
        }

        const rootPkg = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        if (SERVER_ONLY_PACKAGES.has(rootPkg)) {
          findings.push({
            ruleId: 'SERVER_PACKAGE_IN_BROWSER',
            severity: 'ERROR',
            category: 'CLIENT_SERVER_BOUNDARY',
            file: rel,
            line,
            column,
            message: `Browser module "${rel}" imports server-only package "${spec}".`,
            remediationHint:
              'Communicate with backend services strictly through src/lib/apiClient.ts.',
          });
          return;
        }

        if (spec.startsWith('.')) {
          const resolved = resolveRelativeImport(rootDir, rel, spec);
          if (resolved && SERVER_ONLY_LOCAL_MODULE_PATTERNS.some((re) => re.test(resolved))) {
            findings.push({
              ruleId: 'SERVER_MODULE_IMPORTED_BY_FRONTEND',
              severity: 'ERROR',
              category: 'CLIENT_SERVER_BOUNDARY',
              file: rel,
              line,
              column,
              message: `Browser module "${rel}" imports server-only module "${resolved}" (${spec}).`,
              remediationHint:
                'Use shared pure types (`import type ...`) or fetch state over authenticated /api/* endpoints.',
            });
          }
        }
      }

      // 2. Forbid process.env reads inside browser code (must use import.meta.env.VITE_*)
      if (
        node.type === 'MemberExpression' &&
        node.object.type === 'Identifier' &&
        node.object.name === 'process' &&
        node.property.type === 'Identifier' &&
        node.property.name === 'env'
      ) {
        findings.push({
          ruleId: 'PROCESS_ENV_IN_BROWSER',
          severity: 'ERROR',
          category: 'CLIENT_SERVER_BOUNDARY',
          file: rel,
          line: node.loc?.start.line || 1,
          column: (node.loc?.start.column || 0) + 1,
          message: `Browser module "${rel}" reads \`process.env\`, risking server configuration leakage.`,
          remediationHint:
            'Read only public build-time configuration through src/lib/apiClient.ts.',
          isSecret: true,
        });
      }
    });
  }

  const errorCount = findings.filter((f) => f.severity === 'ERROR').length;
  const warningCount = findings.filter((f) => f.severity === 'WARNING').length;
  return {
    ok: errorCount === 0,
    scanner: 'check-client-server-boundaries',
    scannedFilesCount: browserFiles.length,
    errorCount,
    warningCount,
    findings,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const report = runClientServerBoundariesCheck(process.cwd());
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
