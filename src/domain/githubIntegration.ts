/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-Side GitHub App Authentication (RS256 JWT -> Short-Lived Installation Access Tokens),
 * Idempotent Issue Synchronization, Redaction & Signed Webhook Verification.
 *
 * Security & Governance Invariants:
 * - Exclusive Auth Mode: GitHub App private-key RS256 JWT (`GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`,
 *   `GITHUB_APP_INSTALLATION_ID`) exchanged dynamically for short-lived installation access tokens,
 *   cached in memory ONLY for their valid lifetime (with a 60s safety refresh window).
 * - Static installation tokens or personal access tokens are intentionally NOT supported.
 * - Minimum Required GitHub App Permissions for Issue Intake:
 *   Repository Metadata (Read), Issues (Read & Write).
 * - Issue creation never references a repository branch; no branch env var is maintained.
 * - `SECURITY_ISSUE` disclosures remain restricted locally and never publish to GitHub.
 * - Tokens, credentials, email addresses, and sensitive numeric IDs are redacted prior to outbound issue creation.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  GitHubIssueLinkRecord,
  PlatformChangeRequest,
  PlatformRequestCategory,
  TenantBrandingConfig,
} from './types';

export type GitHubAuthMode = 'GITHUB_APP_INSTALLATION_JWT' | 'UNCONFIGURED';

export interface GitHubIntegrationStatus {
  configured: boolean;
  authMode: GitHubAuthMode;
  repository: string | null;
  appIdConfigured: boolean;
  privateKeyConfigured: boolean;
  appInstallationId: string | null;
  webhookSecretConfigured: boolean;
  installationTokenCached: boolean;
  installationTokenExpiresAt: string | null;
  requiredAppPermissions: {
    issueIntake: string[];
  };
  mode: 'LIVE_GITHUB_API' | 'LOCAL_QUEUE_PENDING_CONFIG';
}

interface CachedInstallationToken {
  appId: string;
  installationId: string;
  token: string;
  expiresAtMs: number;
}

const TOKEN_REFRESH_SAFETY_WINDOW_MS = 60_000;

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version && parsed.version !== '0.0.0' ? parsed.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

const DORMEX_APP_VERSION = readPackageVersion();

let cachedInstallationToken: CachedInstallationToken | null = null;

export function clearGitHubInstallationTokenCache(): void {
  cachedInstallationToken = null;
}

/**
 * Normalizes PEM private keys stored in environment variables (handling escaped `\n` sequences).
 */
export function normalizePemPrivateKey(rawKey: string | undefined): string | null {
  if (!rawKey) return null;
  const trimmed = rawKey.trim().replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
  if (!trimmed.includes('BEGIN') || !trimmed.includes('PRIVATE KEY')) {
    return null;
  }
  return trimmed;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Generates a short-lived RS256 GitHub App JWT (`iss = GITHUB_APP_ID`, max 9 min expiry)
 * using Node's built-in `crypto.createSign('RSA-SHA256')`.
 */
export function createGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowEpochSeconds = Math.floor(Date.now() / 1000)
): string {
  const cleanAppId = String(appId || '').trim();
  const normalizedPem = normalizePemPrivateKey(privateKeyPem);
  if (!cleanAppId || !normalizedPem) {
    throw new Error('GITHUB_APP_ID and a valid PEM GITHUB_PRIVATE_KEY are required to sign a GitHub App JWT.');
  }

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: nowEpochSeconds - 60,
      exp: nowEpochSeconds + 540, // 9 minutes (GitHub allows max 10 min)
      iss: cleanAppId,
    })
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(normalizedPem));

  return `${signingInput}.${signature}`;
}

export function getGitHubIntegrationStatus(): GitHubIntegrationStatus {
  const repository = (process.env.GITHUB_REPOSITORY || '').trim() || null;
  const appId = (process.env.GITHUB_APP_ID || '').trim() || null;
  const normalizedKey = normalizePemPrivateKey(process.env.GITHUB_PRIVATE_KEY);
  const appInstallationId = (process.env.GITHUB_APP_INSTALLATION_ID || '').trim() || null;
  const webhookSecretConfigured = Boolean((process.env.GITHUB_WEBHOOK_SECRET || '').trim());

  const validRepoFormat = Boolean(repository && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository));
  const hasAppJwtConfig = Boolean(appId && normalizedKey && appInstallationId);

  const authMode: GitHubAuthMode = hasAppJwtConfig ? 'GITHUB_APP_INSTALLATION_JWT' : 'UNCONFIGURED';
  const configured = Boolean(validRepoFormat && authMode === 'GITHUB_APP_INSTALLATION_JWT');
  const nowMs = Date.now();
  const tokenValid = Boolean(
    cachedInstallationToken && cachedInstallationToken.expiresAtMs - TOKEN_REFRESH_SAFETY_WINDOW_MS > nowMs
  );

  return {
    configured,
    authMode,
    repository: validRepoFormat ? repository : null,
    appIdConfigured: Boolean(appId),
    privateKeyConfigured: Boolean(normalizedKey),
    appInstallationId,
    webhookSecretConfigured,
    installationTokenCached: tokenValid,
    installationTokenExpiresAt: tokenValid && cachedInstallationToken
      ? new Date(cachedInstallationToken.expiresAtMs).toISOString()
      : null,
    requiredAppPermissions: {
      issueIntake: ['Repository metadata: Read', 'Issues: Read and write'],
    },
    mode: configured ? 'LIVE_GITHUB_API' : 'LOCAL_QUEUE_PENDING_CONFIG',
  };
}

/**
 * Resolves a short-lived GitHub Installation Access Token dynamically by signing a GitHub App
 * RS256 JWT and calling POST /app/installations/:installationId/access_tokens, caching in memory
 * only until 60 seconds prior to expiry.
 */
export async function resolveGitHubAuthToken(options?: {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ token: string; authMode: Exclude<GitHubAuthMode, 'UNCONFIGURED'> } | null> {
  const fetchFn = options?.fetchImpl || fetch;
  const appId = (process.env.GITHUB_APP_ID || '').trim();
  const normalizedKey = normalizePemPrivateKey(process.env.GITHUB_PRIVATE_KEY);
  const installationId = (process.env.GITHUB_APP_INSTALLATION_ID || '').trim();

  if (appId && normalizedKey && installationId) {
    const nowMs = Date.now();
    if (
      !options?.forceRefresh &&
      cachedInstallationToken &&
      cachedInstallationToken.appId === appId &&
      cachedInstallationToken.installationId === installationId &&
      cachedInstallationToken.expiresAtMs - TOKEN_REFRESH_SAFETY_WINDOW_MS > nowMs
    ) {
      return {
        token: cachedInstallationToken.token,
        authMode: 'GITHUB_APP_INSTALLATION_JWT',
      };
    }

    const appJwt = createGitHubAppJwt(appId, normalizedKey);
    const tokenEndpoint = `https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`;
    const res = await fetchFn(tokenEndpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${appJwt}`,
        'User-Agent': 'DORMEX-Governance-Backend/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        permissions: {
          issues: 'write',
          metadata: 'read',
        },
      }),
    });

    if (!res.ok) {
      const errSnippet = (await res.text().catch(() => '')).slice(0, 180);
      throw new Error(`GitHub App installation token exchange failed (HTTP ${res.status}): ${errSnippet}`);
    }

    const data = (await res.json()) as { token?: string; expires_at?: string };
    if (!data.token) {
      throw new Error('GitHub App installation token response did not include a token.');
    }

    const parsedExpiry = data.expires_at ? Date.parse(data.expires_at) : NaN;
    const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : nowMs + 55 * 60 * 1000;

    cachedInstallationToken = {
      appId,
      installationId,
      token: data.token,
      expiresAtMs,
    };

    return {
      token: data.token,
      authMode: 'GITHUB_APP_INSTALLATION_JWT',
    };
  }

  return null;
}

/**
 * Redacts credentials, tokens, email addresses, password-like fields, and long numeric IDs
 * prior to constructing any outbound GitHub issue body.
 */
export function redactSensitiveTextForGitHub(input: string): string {
  if (!input) return '';
  return input
    .replace(/(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, '[REDACTED_API_KEY]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{12,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/(password|secret|token|csrf|cookie|private_key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\b\d{10,16}\b/g, '[REDACTED_NUMERIC_ID]');
}

const CATEGORY_LABELS: Record<PlatformRequestCategory, string> = {
  BUG_REPORT: 'Bug Report',
  FEATURE_REQUEST: 'Feature Request',
  CONFIGURATION_CHANGE: 'Configuration Change',
  MODULE_ACTIVATION: 'Module Activation',
  INTEGRATION_REQUEST: 'Integration Request',
  SECURITY_ISSUE: 'Security Disclosure',
  DATA_EXPORT_MIGRATION: 'Data Export / Migration',
  UI_UX_IMPROVEMENT: 'UI / UX Improvement',
};

/**
 * Constructs the canonical DORMEX GitHub Issue title, Markdown body, and labels.
 * Does NOT include any branch parameter (issues are repository-scoped, not branch-scoped).
 */
export function buildGitHubIssuePayload(
  request: PlatformChangeRequest,
  tenant: TenantBrandingConfig | undefined
): { title: string; body: string; labels: string[] } {
  const categoryLabel = CATEGORY_LABELS[request.category] || request.category;
  const cleanShortTitle = redactSensitiveTextForGitHub(request.title).slice(0, 120);
  const title = `[Institution Request] [${categoryLabel}] ${cleanShortTitle}`;
  const runtimeEnv = (process.env.NODE_ENV || 'development').trim();

  const safe = (val: string | undefined, fallback = 'Not specified') => {
    const cleaned = redactSensitiveTextForGitHub(String(val || '').trim());
    return cleaned.length > 0 ? cleaned : fallback;
  };

  const attachmentsList =
    request.attachments && request.attachments.length > 0
      ? request.attachments
          .map((a) => `- \`${safe(a.fileName)}\` (${a.mimeType}, ${a.fileSizeBytes} bytes)`)
          .join('\n')
      : '- None attached';

  const body = [
    `## Institutional Platform Request`,
    ``,
    `| Field | Value |`,
    `|---|---|`,
    `| **Request ID / Reference** | \`${request.id}\` (\`${request.requestRef}\`) |`,
    `| **Institution Display Name** | ${safe(request.institutionName)} |`,
    `| **Stable Institution ID** | \`${request.tenantId}\` (\`/${tenant?.slug || request.institutionSlug || 'unknown'}\`) |`,
    `| **Request Category** | ${categoryLabel} (\`${request.category}\`) |`,
    `| **Priority / Severity** | \`${request.priority}\` |`,
    `| **Application Version & Environment** | \`v${DORMEX_APP_VERSION}\` (\`${runtimeEnv}\`) |`,
    `| **Follow-Up Role Reference** | \`${request.submittedByRole}\` (internal ref \`${request.submittedByUserId}\`, non-PII) |`,
    `| **Submission Timestamp** | ${request.createdAt} |`,
    `| **Current Request Status** | \`${request.lifecycleState}\` |`,
    `| **Correlation ID** | \`${request.correlationId}\` |`,
    ``,
    `### Affected Feature / Modules`,
    request.affectedModules.length > 0 ? request.affectedModules.map((m) => `- ${safe(m)}`).join('\n') : '- Not specified',
    ``,
    `### Affected User Roles`,
    request.affectedRoles.length > 0 ? request.affectedRoles.map((r) => `- ${safe(r)}`).join('\n') : '- Not specified',
    ``,
    `### Summary & Problem Description`,
    safe(request.summary),
    ``,
    safe(request.problemStatement),
    ``,
    `### Expected Behavior & Desired Outcome`,
    safe(request.expectedBehavior || request.desiredOutcome),
    ``,
    `### Actual Behavior / Sanitized Error Information`,
    '```text',
    safe(request.sanitizedErrorInfo, 'No runtime error details provided'),
    '```',
    ``,
    `### Reproduction Steps`,
    safe(request.reproductionSteps, 'Not applicable'),
    ``,
    `### Business Justification & Constraints`,
    safe(request.businessJustification),
    request.constraints ? `\n**Constraints:** ${safe(request.constraints)}` : '',
    ``,
    `### Impact & Urgency`,
    safe(request.impactUrgency),
    ``,
    `### Attachments (Metadata Only — No Student Documents Exported)`,
    attachmentsList,
    ``,
    `### Acceptance Criteria`,
    safe(request.acceptanceCriteria),
    ``,
    `---`,
    `_Synchronized by DORMEX Governance Engine. Student PII, credentials, and private documents are redacted. Issue intake does not create branches, commits, or pull requests._`,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const labels = [
    'institution-request',
    `category:${request.category.toLowerCase().replace(/_/g, '-')}`,
    `priority:${request.priority.toLowerCase()}`,
  ];

  return { title, body, labels };
}

/**
 * Attempts real server-side GitHub issue creation for a persisted PlatformChangeRequest.
 * - Uses GitHub App RS256 JWT -> short-lived installation token (with automatic 401 refresh retry),
 *   or static token fallback if App credentials are absent.
 * - Never fabricates issue numbers or URLs when GitHub is unconfigured or unavailable;
 *   leaves request in `PENDING_SYNC` or `SYNC_FAILED` for safe idempotent developer retry.
 * - Does NOT touch or modify any Git branch.
 */
export async function syncPlatformRequestToGitHub(
  request: PlatformChangeRequest,
  tenant: TenantBrandingConfig | undefined,
  options?: { fetchImpl?: typeof fetch }
): Promise<GitHubIssueLinkRecord> {
  const fetchFn = options?.fetchImpl || fetch;
  const prevAttempts = request.githubIssue?.syncAttempts || 0;
  const nowIso = new Date().toISOString();

  // Restricted security disclosures never publish to ordinary GitHub issue queues
  if (request.category === 'SECURITY_ISSUE') {
    return {
      repository: 'restricted-security-inbox',
      issueNumber: null,
      issueUrl: null,
      issueState: null,
      isPubliclyVisible: false,
      syncStatus: 'RESTRICTED_LOCAL_ONLY',
      syncAttempts: prevAttempts + 1,
      lastSyncAttemptAt: nowIso,
      lastSyncError: 'Restricted security disclosure retained inside developer control plane.',
    };
  }

  // Idempotency guard: never create a duplicate issue if already linked
  if (request.githubIssue?.issueNumber && request.githubIssue?.issueUrl) {
    return {
      ...request.githubIssue,
      syncStatus: 'SYNCED',
      lastSyncError: null,
    };
  }

  const status = getGitHubIntegrationStatus();
  if (!status.configured || !status.repository) {
    return {
      repository: status.repository || 'unconfigured',
      issueNumber: null,
      issueUrl: null,
      issueState: null,
      isPubliclyVisible: false,
      syncStatus: 'PENDING_SYNC',
      syncAttempts: prevAttempts + 1,
      lastSyncAttemptAt: nowIso,
      lastSyncError:
        'Server-side GitHub App integration is not configured (set GITHUB_REPOSITORY plus GITHUB_APP_ID, GITHUB_PRIVATE_KEY, and GITHUB_APP_INSTALLATION_ID). Request persisted safely in PENDING_SYNC state.',
    };
  }

  const payload = buildGitHubIssuePayload(request, tenant);

  const sendCreateIssue = async (bearerToken: string) => {
    return fetchFn(`https://api.github.com/repos/${status.repository}/issues`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${bearerToken}`,
        'User-Agent': 'DORMEX-Governance-Backend/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      // Strictly issue-only payload (no branch/ref modifications)
      body: JSON.stringify({
        title: payload.title,
        body: payload.body,
        labels: payload.labels,
      }),
    });
  };

  try {
    let authResult = await resolveGitHubAuthToken({ fetchImpl: fetchFn });
    if (!authResult) {
      return {
        repository: status.repository,
        issueNumber: null,
        issueUrl: null,
        issueState: null,
        isPubliclyVisible: false,
        syncStatus: 'PENDING_SYNC',
        syncAttempts: prevAttempts + 1,
        lastSyncAttemptAt: nowIso,
        lastSyncError: 'No GitHub authentication credentials available.',
      };
    }

    let response = await sendCreateIssue(authResult.token);

    // If installation token expired mid-flight, force-refresh once and retry
    if (response.status === 401 && authResult.authMode === 'GITHUB_APP_INSTALLATION_JWT') {
      authResult = await resolveGitHubAuthToken({ forceRefresh: true, fetchImpl: fetchFn });
      if (authResult) {
        response = await sendCreateIssue(authResult.token);
      }
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return {
        repository: status.repository,
        issueNumber: null,
        issueUrl: null,
        issueState: null,
        isPubliclyVisible: false,
        syncStatus: 'SYNC_FAILED',
        syncAttempts: prevAttempts + 1,
        lastSyncAttemptAt: nowIso,
        lastSyncError: `GitHub API returned HTTP ${response.status}: ${errText.slice(0, 180)}`,
      };
    }

    const created = (await response.json()) as { number?: number; html_url?: string };
    return {
      repository: status.repository,
      issueNumber: typeof created.number === 'number' ? created.number : null,
      issueUrl: typeof created.html_url === 'string' ? created.html_url : null,
      issueState: 'open',
      isPubliclyVisible: false,
      syncStatus: 'SYNCED',
      syncAttempts: prevAttempts + 1,
      lastSyncAttemptAt: nowIso,
      lastSyncError: null,
    };
  } catch (err) {
    return {
      repository: status.repository,
      issueNumber: null,
      issueUrl: null,
      issueState: null,
      isPubliclyVisible: false,
      syncStatus: 'SYNC_FAILED',
      syncAttempts: prevAttempts + 1,
      lastSyncAttemptAt: nowIso,
      lastSyncError: `GitHub sync error: ${(err as Error).message}`,
    };
  }
}

/**
 * Verifies GitHub webhook HMAC-SHA256 signatures using constant-time comparison.
 */
export function verifyGitHubWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secretOverride?: string
): { valid: boolean; reason: string } {
  const secret = (secretOverride ?? process.env.GITHUB_WEBHOOK_SECRET ?? '').trim();
  if (!secret) {
    return {
      valid: false,
      reason: 'GITHUB_WEBHOOK_SECRET is not configured on the server.',
    };
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return {
      valid: false,
      reason: 'Missing or malformed X-Hub-Signature-256 header.',
    };
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  const expectedBuf = Buffer.from(`sha256=${expectedHex}`, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      valid: false,
      reason: 'Webhook HMAC-SHA256 signature verification failed.',
    };
  }
  return { valid: true, reason: 'Signature verified.' };
}
