import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateAllowlistIntegrity, INTEGRITY_ALLOWLIST } from './allowlist';
import { runApiBoundariesCheck } from './check-api-boundaries';
import { runClientServerBoundariesCheck } from './check-client-server-boundaries';
import { runDebugArtifactsCheck } from './check-debug-artifacts';
import { runEnvironmentConfigCheck } from './check-environment-config';
import { runHardcodedUrlsCheck } from './check-hardcoded-urls';
import { runSecretExposureCheck } from './check-secret-exposure';
import type { AllowlistEntry, IntegrityFinding, ScannerReport } from './types';

export interface IntegrityGateResult {
  ok: boolean;
  rootDir: string;
  checkedBuiltBundle: boolean;
  allowlistEntriesCount: number;
  totalErrors: number;
  totalWarnings: number;
  scanners: ScannerReport[];
  findings: IntegrityFinding[];
}

export function runConfigAndApiIntegrityGate(
  rootDir: string,
  options: {
    requireDist?: boolean;
    allowlist?: readonly AllowlistEntry[];
    skipEnvDocsCheck?: boolean;
  } = {}
): IntegrityGateResult {
  const allowlist = options.allowlist || INTEGRITY_ALLOWLIST;
  const allowlistFindings = validateAllowlistIntegrity(rootDir, allowlist);
  const allowlistReport: ScannerReport = {
    ok: allowlistFindings.filter((f) => f.severity === 'ERROR').length === 0,
    scanner: 'allowlist-policy',
    scannedFilesCount: allowlist.length,
    errorCount: allowlistFindings.filter((f) => f.severity === 'ERROR').length,
    warningCount: allowlistFindings.filter((f) => f.severity === 'WARNING').length,
    findings: allowlistFindings,
  };

  const reports: ScannerReport[] = [
    allowlistReport,
    runHardcodedUrlsCheck(rootDir, { allowlist }),
    runApiBoundariesCheck(rootDir, { allowlist }),
    runEnvironmentConfigCheck(rootDir),
    runSecretExposureCheck(rootDir, { checkBuiltBundle: Boolean(options.requireDist) }),
    runDebugArtifactsCheck(rootDir),
    runClientServerBoundariesCheck(rootDir),
  ];

  // Filter out doc/env.example noise only if explicitly requested by isolated partial micro-fixture tests
  if (options.skipEnvDocsCheck) {
    for (const r of reports) {
      if (r.scanner === 'check-environment-config') {
        r.findings = r.findings.filter(
          (f) =>
            f.ruleId !== 'MISSING_ENV_DOCUMENTATION' &&
            f.ruleId !== 'UNDOCUMENTED_ENV_VARIABLE' &&
            f.ruleId !== 'UNUSED_REGISTERED_ENV_VAR'
        );
        r.errorCount = r.findings.filter((f) => f.severity === 'ERROR').length;
        r.warningCount = r.findings.filter((f) => f.severity === 'WARNING').length;
        r.ok = r.errorCount === 0;
      }
    }
  }

  const allFindings = reports.flatMap((r) => r.findings);
  const totalErrors = reports.reduce((acc, r) => acc + r.errorCount, 0);
  const totalWarnings = reports.reduce((acc, r) => acc + r.warningCount, 0);

  return {
    ok: totalErrors === 0,
    rootDir,
    checkedBuiltBundle: Boolean(options.requireDist),
    allowlistEntriesCount: allowlist.length,
    totalErrors,
    totalWarnings,
    scanners: reports,
    findings: allFindings,
  };
}

function parseCliArgs(argv: string[]): { rootDir: string; requireDist: boolean; json: boolean } {
  let rootDir = process.cwd();
  let requireDist = false;
  let json = false;
  for (const arg of argv) {
    if (arg === '--require-dist') requireDist = true;
    else if (arg === '--json') json = true;
    else if (arg.startsWith('--root=')) rootDir = path.resolve(arg.slice('--root='.length));
  }
  return { rootDir, requireDist, json };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = parseCliArgs(process.argv.slice(2));
  const result = runConfigAndApiIntegrityGate(args.rootDir, { requireDist: args.requireDist });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      JSON.stringify(
        {
          gate: 'Configuration & API Integrity Gate',
          ok: result.ok,
          checkedBuiltBundle: result.checkedBuiltBundle,
          allowlistEntriesCount: result.allowlistEntriesCount,
          totalErrors: result.totalErrors,
          totalWarnings: result.totalWarnings,
          scanners: result.scanners.map((s) => ({
            scanner: s.scanner,
            ok: s.ok,
            scannedFilesCount: s.scannedFilesCount,
            errorCount: s.errorCount,
            warningCount: s.warningCount,
            metadata: s.metadata,
          })),
          findings: result.findings.map((f) => ({
            ruleId: f.ruleId,
            severity: f.severity,
            category: f.category,
            file: f.file,
            line: f.line,
            column: f.column,
            classification: f.classification,
            isSecret: Boolean(f.isSecret),
            suggestedEnvVar: f.suggestedEnvVar,
            message: f.message,
            remediationHint: f.remediationHint,
          })),
        },
        null,
        2
      )
    );
  }

  if (!result.ok) {
    process.exit(1);
  }
}
