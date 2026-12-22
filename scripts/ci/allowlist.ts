import fs from 'node:fs';
import path from 'node:path';
import type { AllowlistEntry, IntegrityFinding } from './types';

/**
 * Explicit, reviewed exception registry for the Configuration & API Integrity Gate.
 *
 * Governance Rules:
 * - No broad directory-wide exclusions or wildcard file paths (`*`, `**`).
 * - Every exception must name an exact file path, specific ruleId, concrete reason, and review date.
 * - Zero secret values may ever be allowlisted; tests use only synthetic non-functional credentials.
 */
export const INTEGRITY_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: 'allow-github-integration-api',
    ruleId: 'HARDCODED_EXTERNAL_URL',
    file: 'src/domain/githubIntegration.ts',
    pattern: 'https://api.github.com/',
    reason:
      'Official GitHub REST API v3 endpoint governed by GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, and GITHUB_REPOSITORY configuration.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-github-integration-fetch',
    ruleId: 'API_BOUNDARY_DIRECT_FETCH',
    file: 'src/domain/githubIntegration.ts',
    reason:
      'Server-side GitHub App REST client using injectable fetchFn dependency for production calls and isolated unit mocking.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-object-storage-fetch',
    ruleId: 'API_BOUNDARY_DIRECT_FETCH',
    file: 'src/domain/objectStorage.ts',
    reason:
      'Server-side AWS Signature V4 S3-compatible object storage adapter calling configured OBJECT_STORAGE_ENDPOINT via injectable fetchImpl.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-vite-pwa-google-fonts-css',
    ruleId: 'HARDCODED_EXTERNAL_URL',
    file: 'vite.config.ts',
    pattern: 'https:\\/\\/fonts\\.googleapis\\.com',
    reason: 'Workbox PWA runtimeCaching allowlist pattern for Google Fonts stylesheet caching.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-vite-pwa-google-fonts-files',
    ruleId: 'HARDCODED_EXTERNAL_URL',
    file: 'vite.config.ts',
    pattern: 'https:\\/\\/fonts\\.gstatic\\.com',
    reason: 'Workbox PWA runtimeCaching allowlist pattern for Google Fonts font asset caching.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-github-issue-placeholder-hint',
    ruleId: 'HARDCODED_EXTERNAL_URL',
    file: 'src/components/DeveloperControlPlane.tsx',
    pattern: 'https://github.com/org/repo/pull/123',
    reason: 'Static HTML input placeholder example for Pull Request URL input field.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-seed-dev-display-fallback',
    ruleId: 'HARDCODED_LOCALHOST_URL',
    file: 'src/domain/seed.ts',
    pattern: 'localhost:3000',
    reason:
      'Guarded non-production (NODE_ENV !== production) local development host fallback when APP_URL is unset.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-server-dev-origin-loopback',
    ruleId: 'HARDCODED_LOCALHOST_URL',
    file: 'server.ts',
    pattern: 'http://localhost',
    reason:
      'Internal URL constructor fallback base for parsing relative req.url pathnames and localhost dev origin checks.',
    approvedOn: '2026-12-22',
  },
  {
    id: 'allow-server-vite-hmr-stub',
    ruleId: 'HARDCODED_EXTERNAL_URL',
    file: 'server.ts',
    pattern: 'http://vite.dev',
    reason:
      'Non-network relative URL parser base in Vite official @vite/client no-HMR stub served when DISABLE_HMR=true.',
    approvedOn: '2026-12-22',
  },
  // Existing UI callers using relative `/api/...` paths transparently routed through
  // `installGovernedApiFetchAdapter()` in `src/main.tsx` (enforcing VITE_API_BASE_URL,
  // timeout policy, credentials: include, and transient GET retries).
  ...[
    'src/App.tsx',
    'src/components/DeveloperControlPlane.tsx',
    'src/components/GovernanceWorkspace.tsx',
    'src/components/HomePage.tsx',
    'src/components/InstitutionPublicSite.tsx',
    'src/components/InstitutionalLoginPortal.tsx',
    'src/components/InstitutionalSupportRequests.tsx',
    'src/components/PolicyEngineWorkspace.tsx',
    'src/components/PublicPages.tsx',
    'src/components/ReusableFilterBar.tsx',
    'src/components/control-plane/ApprovalCenterPanel.tsx',
    'src/components/control-plane/DatabaseAdminPanel.tsx',
    'src/components/control-plane/InstitutionLifecyclePanel.tsx',
    'src/components/control-plane/OperationsCenterPanel.tsx',
    'src/components/control-plane/OperatorsAndSupportPanel.tsx',
    'src/components/control-plane/OrganizationHierarchyPanel.tsx',
    'src/components/control-plane/PlatformConfigStudioPanel.tsx',
    'src/components/control-plane/ThreeTierAccountsPanel.tsx',
  ].map((file) => ({
    id: `allow-adapter-relative-fetch:${file}`,
    ruleId: 'API_BOUNDARY_RELATIVE_ADAPTER_FETCH',
    file,
    reason:
      'Relative /api/* call transparently intercepted by central installGovernedApiFetchAdapter() in src/main.tsx.',
    approvedOn: '2026-12-22',
  })),
];

export function validateAllowlistIntegrity(
  rootDir: string,
  entries: readonly AllowlistEntry[] = INTEGRITY_ALLOWLIST
): IntegrityFinding[] {
  const findings: IntegrityFinding[] = [];
  const seenIds = new Set<string>();

  for (const entry of entries) {
    if (!entry.id || seenIds.has(entry.id)) {
      findings.push({
        ruleId: 'ALLOWLIST_DUPLICATE_OR_EMPTY_ID',
        severity: 'ERROR',
        category: 'ALLOWLIST_POLICY',
        file: 'scripts/ci/allowlist.ts',
        line: 1,
        column: 1,
        message: `Allowlist entry "${entry.id}" is missing or duplicated.`,
        remediationHint: 'Assign a unique descriptive id to every allowlist entry.',
      });
    }
    seenIds.add(entry.id);

    if (!entry.reason || entry.reason.trim().length < 15) {
      findings.push({
        ruleId: 'ALLOWLIST_MISSING_REASON',
        severity: 'ERROR',
        category: 'ALLOWLIST_POLICY',
        file: 'scripts/ci/allowlist.ts',
        line: 1,
        column: 1,
        message: `Allowlist entry "${entry.id}" must include a concrete justification (>= 15 chars).`,
        remediationHint: 'Document why the exception is required and safe.',
      });
    }

    if (entry.file.includes('*') || entry.file.endsWith('/')) {
      findings.push({
        ruleId: 'ALLOWLIST_BROAD_WILDCARD_FORBIDDEN',
        severity: 'ERROR',
        category: 'ALLOWLIST_POLICY',
        file: 'scripts/ci/allowlist.ts',
        line: 1,
        column: 1,
        message: `Allowlist entry "${entry.id}" uses forbidden wildcard or directory exclusion "${entry.file}".`,
        remediationHint: 'Scope exceptions to exact file paths and specific rules only.',
      });
      continue;
    }

    if (entry.pattern === '*' || entry.pattern === '.*') {
      findings.push({
        ruleId: 'ALLOWLIST_CATCHALL_PATTERN_FORBIDDEN',
        severity: 'ERROR',
        category: 'ALLOWLIST_POLICY',
        file: 'scripts/ci/allowlist.ts',
        line: 1,
        column: 1,
        message: `Allowlist entry "${entry.id}" uses catch-all pattern "${entry.pattern}".`,
        remediationHint: 'Specify the exact approved endpoint or pattern.',
      });
    }

    const fullPath = path.join(rootDir, entry.file);
    if (!fs.existsSync(fullPath)) {
      findings.push({
        ruleId: 'ALLOWLIST_STALE_FILE',
        severity: 'ERROR',
        category: 'ALLOWLIST_POLICY',
        file: 'scripts/ci/allowlist.ts',
        line: 1,
        column: 1,
        message: `Allowlist entry "${entry.id}" targets non-existent file "${entry.file}".`,
        remediationHint:
          'Remove stale exception entries when associated files are deleted or renamed.',
      });
    }
  }

  return findings;
}

export function isAllowlistedFinding(
  finding: { ruleId: string; file: string; matchedText?: string },
  entries: readonly AllowlistEntry[] = INTEGRITY_ALLOWLIST
): boolean {
  const rel = finding.file.replaceAll('\\', '/');
  for (const entry of entries) {
    if (entry.ruleId !== finding.ruleId) continue;
    if (entry.file !== rel) continue;
    if (!entry.pattern) return true;
    if (finding.matchedText && finding.matchedText.includes(entry.pattern)) {
      return true;
    }
  }
  return false;
}
