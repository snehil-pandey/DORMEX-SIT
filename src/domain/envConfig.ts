/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Single Authoritative Environment Variable Registry & Startup Validator.
 *
 * Policy Enforced:
 * - Every environment variable listed here has a verified consumer in the DORMEX codebase.
 * - Zero duplicate aliases (e.g., APP_BASE_URL, GITHUB_APP_TOKEN, GITHUB_TOKEN, CSRF_SECRET removed).
 * - Zero speculative or unimplemented integration variables (no REDIS_URL,
 *   GITHUB_BASE_BRANCH, EMAIL_PROVIDER_API_KEY).
 * - Rejects placeholder secret values and partial/malformed configuration at startup.
 * - Never prints or returns raw secret values in errors or diagnostics.
 */

export interface EnvVarDefinition {
  name: string;
  scope: 'PUBLIC_FRONTEND' | 'SERVER_CONFIG' | 'SERVER_SECRET';
  purpose: string;
  requirement:
    | 'REQUIRED_IN_PRODUCTION'
    | 'CONDITIONAL_GITHUB_APP'
    | 'CONDITIONAL_GITHUB_WEBHOOK'
    | 'CONDITIONAL_OBJECT_STORAGE'
    | 'OPTIONAL';
  consumers: string[];
  isSecret: boolean;
  expectedFormat: string;
  missingBehavior: string;
  requiredEnvironments: string;
}

export interface StartupConfigValidationIssue {
  variable: string;
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
}

export interface StartupConfigValidationResult {
  valid: boolean;
  environment: 'development' | 'test' | 'production';
  errors: StartupConfigValidationIssue[];
  warnings: StartupConfigValidationIssue[];
  configuredVariables: string[];
  githubAppEnabled: boolean;
  githubWebhookEnabled: boolean;
  mongoConfigured: boolean;
  objectStorageConfigured: boolean;
  cronSecretConfigured: boolean;
}

/**
 * Single authoritative registry of every environment variable consumed by DORMEX.
 * Mirrors `/docs/architecture/ENVIRONMENT_CONFIGURATION.md`.
 */
export const AUTHORITATIVE_ENV_REGISTRY: readonly EnvVarDefinition[] = [
  {
    name: 'NODE_ENV',
    scope: 'SERVER_CONFIG',
    purpose:
      'Selects runtime mode (development, test, or production) for static asset serving, strict startup validation, and issue environment metadata.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'src/domain/githubIntegration.ts', 'src/domain/seed.ts'],
    isSecret: false,
    expectedFormat: 'development | test | production',
    missingBehavior: 'Defaults to development.',
    requiredEnvironments: 'Recommended in staging/production (NODE_ENV=production)',
  },
  {
    name: 'APP_ENV',
    scope: 'SERVER_CONFIG',
    purpose:
      'Optional deployment stage identifier (development, test, staging, or production) distinguishing an isolated staging server from production while enforcing production-grade fail-fast guarantees on staging.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/repository.ts', 'src/domain/objectStorage.ts'],
    isSecret: false,
    expectedFormat: 'development | test | staging | production',
    missingBehavior: 'Defaults to active NODE_ENV without altering existing production deployments.',
    requiredEnvironments: 'Recommended on staging backend (APP_ENV=staging)',
  },
  {
    name: 'PORT',
    scope: 'SERVER_CONFIG',
    purpose: 'TCP listen port for the portable HTTP/WebSocket backend server (injected automatically by Render, Railway, Fly.io, Cloud Run, and Docker).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts'],
    isSecret: false,
    expectedFormat: 'Integer between 1 and 65535',
    missingBehavior: 'Defaults to 3000.',
    requiredEnvironments: 'Optional (set automatically by managed hosting providers)',
  },
  {
    name: 'APP_URL',
    scope: 'SERVER_CONFIG',
    purpose:
      'Canonical public URL of the deployed DORMEX application; added to the trusted Origin allowlist for authenticated mutations and runtime host metadata.',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'src/domain/sessionAuth.ts', 'src/domain/seed.ts'],
    isSecret: false,
    expectedFormat: 'Valid http:// or https:// URL (e.g. https://dormex.example.edu)',
    missingBehavior:
      'Fails startup in production. In development/test, trusts active request Host/X-Forwarded-Host and defaults display host to http://localhost:3000.',
    requiredEnvironments: 'staging, production',
  },
  {
    name: 'FRONTEND_URL',
    scope: 'SERVER_CONFIG',
    purpose:
      'Optional secondary trusted Origin strictly for split-origin deployments where the frontend (e.g. Vercel) is hosted separately from the API backend (e.g. Render/Railway/Fly.io).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'src/domain/sessionAuth.ts'],
    isSecret: false,
    expectedFormat: 'Valid http:// or https:// URL',
    missingBehavior: 'Derived automatically from APP_URL (single-origin deployment).',
    requiredEnvironments: 'Split-origin deployments only',
  },
  {
    name: 'ADDITIONAL_ALLOWED_ORIGINS',
    scope: 'SERVER_CONFIG',
    purpose:
      'Optional comma-separated list of additional exact http:// or https:// frontend origins (never wildcards) approved for CORS, mutating CSRF Origin checks, and WebSocket upgrades (e.g. approved Vercel preview aliases).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts'],
    isSecret: false,
    expectedFormat: 'Comma-separated exact http(s):// origins (no wildcards or trailing slashes)',
    missingBehavior: 'Only APP_URL, FRONTEND_URL, and active request Host are trusted.',
    requiredEnvironments: 'Optional (explicitly approved split-origin preview domains)',
  },
  {
    name: 'AUTO_MIGRATE_ON_STARTUP',
    scope: 'SERVER_CONFIG',
    purpose:
      'Controls whether the HTTP server automatically runs pending MongoDB migrations during startup. Set to "false" on Cloud Run HTTP services when migrations are executed separately via the migrate Cloud Run Job (`node dist-server/migrate.mjs up`).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/repository.ts'],
    isSecret: false,
    expectedFormat: 'true | false',
    missingBehavior: 'Defaults to true for local dev and backward compatibility with automated smoke tests.',
    requiredEnvironments: 'Recommended "false" on Cloud Run production HTTP services',
  },
  {
    name: 'VITE_API_BASE_URL',
    scope: 'PUBLIC_FRONTEND',
    purpose:
      'Public build-time API origin embedded into the static frontend bundle strictly for split-origin hosting (e.g. Vercel SPA calling a Render/Railway/Fly API). Never holds secrets.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/lib/apiClient.ts'],
    isSecret: false,
    expectedFormat: 'Valid http:// or https:// URL without trailing slash (or blank for same-origin)',
    missingBehavior: 'Defaults to empty string (same-origin relative /api/* requests).',
    requiredEnvironments: 'Split-origin frontend builds (Vercel)',
  },
  {
    name: 'MONGODB_URI',
    scope: 'SERVER_SECRET',
    purpose:
      'MongoDB Atlas connection string (mongodb+srv://... or mongodb://...) read exclusively server-side as the sole authoritative operational database.',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: [
      'src/domain/envConfig.ts',
      'src/server/mongoConnection.ts',
      'src/domain/mongoAdapter.ts',
      'src/domain/repository.ts',
      'src/migrate.ts',
      'server.ts',
    ],
    isSecret: true,
    expectedFormat: 'mongodb+srv://user:password@cluster.mongodb.net/dormex or mongodb://...',
    missingBehavior:
      'Fails startup in production. Never falls back to PostgreSQL, SQLite, or local disk operational storage in production.',
    requiredEnvironments: 'staging, production (and development runtime)',
  },
  {
    name: 'MONGODB_TEST_URI',
    scope: 'SERVER_SECRET',
    purpose:
      'Dedicated MongoDB Atlas test cluster URI used exclusively by automated integration tests against isolated dormex_test_* databases.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/mongoIntegration.test.ts'],
    isSecret: true,
    expectedFormat: 'mongodb+srv://... or mongodb://...',
    missingBehavior:
      'Integration tests fail loudly with an explicit configuration error if MONGODB_TEST_URI is missing unless ALLOW_MONGODB_URI_TEST_FALLBACK=1 is explicitly provided.',
    requiredEnvironments: 'Automated test environments',
  },
  {
    name: 'SESSION_SECRET',
    scope: 'SERVER_SECRET',
    purpose:
      'Master secret used to HMAC-SHA256 sign dormex_session HttpOnly cookies and derive an independent domain-separated subkey for session-bound CSRF tokens across all instances.',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/domain/sessionAuth.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 32 characters (no placeholder values)',
    missingBehavior:
      'Fails startup in production. In development/test, generates an ephemeral per-process 256-bit secret in memory.',
    requiredEnvironments: 'staging, production',
  },
  {
    name: 'CRON_SECRET',
    scope: 'SERVER_SECRET',
    purpose:
      'Shared bearer/header secret authenticating external platform cron jobs (Render Cron, Railway Cron, Vercel Cron, GitHub Actions) calling POST /api/v1/internal/scheduler/tick.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 16 characters (no placeholder values)',
    missingBehavior:
      'HTTP cron endpoint rejects bearer invocations with 503 unless authenticated as Platform Developer; standalone CLI `npm run cron:tick` continues to work.',
    requiredEnvironments: 'Any environment triggering scheduled tasks over HTTP',
  },
  {
    name: 'OBJECT_STORAGE_ENDPOINT',
    scope: 'SERVER_CONFIG',
    purpose:
      'S3-compatible object storage endpoint URL (AWS S3, Cloudflare R2, DigitalOcean Spaces, MinIO, Backblaze B2) for durable external document and floor-plan uploads.',
    requirement: 'CONDITIONAL_OBJECT_STORAGE',
    consumers: ['src/domain/envConfig.ts', 'src/domain/objectStorage.ts'],
    isSecret: false,
    expectedFormat: 'Valid https:// (or local http://) S3-compatible endpoint URL',
    missingBehavior:
      'When all OBJECT_STORAGE_* vars are unset, uses MongoDB GridFS (dormex_files) when MongoDB is connected in production. Fails startup if partially configured.',
    requiredEnvironments: 'Optional (recommended for large production document uploads)',
  },
  {
    name: 'OBJECT_STORAGE_BUCKET',
    scope: 'SERVER_CONFIG',
    purpose: 'Target bucket name in the S3-compatible object storage provider.',
    requirement: 'CONDITIONAL_OBJECT_STORAGE',
    consumers: ['src/domain/envConfig.ts', 'src/domain/objectStorage.ts'],
    isSecret: false,
    expectedFormat: 'Lowercase bucket identifier (alphanumeric, dots, hyphens)',
    missingBehavior: 'Part of all-or-nothing OBJECT_STORAGE_* group; fails startup if partially configured.',
    requiredEnvironments: 'When OBJECT_STORAGE_ENDPOINT is configured',
  },
  {
    name: 'OBJECT_STORAGE_REGION',
    scope: 'SERVER_CONFIG',
    purpose: 'Region identifier used for AWS Signature V4 signing (e.g. us-east-1, auto for Cloudflare R2).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/objectStorage.ts'],
    isSecret: false,
    expectedFormat: 'Region slug (defaults to "auto")',
    missingBehavior: 'Defaults to "auto".',
    requiredEnvironments: 'Optional when using S3-compatible storage',
  },
  {
    name: 'OBJECT_STORAGE_ACCESS_KEY_ID',
    scope: 'SERVER_SECRET',
    purpose: 'Access Key ID used to sign server-side S3-compatible PUT/GET/DELETE requests.',
    requirement: 'CONDITIONAL_OBJECT_STORAGE',
    consumers: ['src/domain/envConfig.ts', 'src/domain/objectStorage.ts'],
    isSecret: true,
    expectedFormat: 'Non-placeholder S3 access key ID',
    missingBehavior: 'Part of all-or-nothing OBJECT_STORAGE_* group; fails startup if partially configured.',
    requiredEnvironments: 'When OBJECT_STORAGE_ENDPOINT is configured',
  },
  {
    name: 'OBJECT_STORAGE_SECRET_ACCESS_KEY',
    scope: 'SERVER_SECRET',
    purpose: 'Secret Access Key used exclusively server-side for AWS Signature V4 request signing.',
    requirement: 'CONDITIONAL_OBJECT_STORAGE',
    consumers: ['src/domain/envConfig.ts', 'src/domain/objectStorage.ts'],
    isSecret: true,
    expectedFormat: 'Non-placeholder S3 secret access key',
    missingBehavior: 'Part of all-or-nothing OBJECT_STORAGE_* group; fails startup if partially configured.',
    requiredEnvironments: 'When OBJECT_STORAGE_ENDPOINT is configured',
  },
  {
    name: 'GITHUB_REPOSITORY',
    scope: 'SERVER_CONFIG',
    purpose:
      'Target private GitHub repository (owner/repo) for institutional request issue creation and status synchronization.',
    requirement: 'CONDITIONAL_GITHUB_APP',
    consumers: ['src/domain/envConfig.ts', 'src/domain/githubIntegration.ts', 'src/domain/seed.ts', 'server.ts'],
    isSecret: false,
    expectedFormat: 'owner/repo (alphanumeric, dots, underscores, hyphens)',
    missingBehavior:
      'If all GitHub App vars are unset, requests persist locally in PENDING_SYNC. Fails startup if only partially configured.',
    requiredEnvironments: 'Any environment enabling live GitHub issue sync',
  },
  {
    name: 'GITHUB_APP_ID',
    scope: 'SERVER_CONFIG',
    purpose:
      'Numeric GitHub App ID embedded as the iss claim in RS256 App JWTs exchanged for short-lived installation access tokens.',
    requirement: 'CONDITIONAL_GITHUB_APP',
    consumers: ['src/domain/envConfig.ts', 'src/domain/githubIntegration.ts'],
    isSecret: false,
    expectedFormat: 'Numeric string (digits only)',
    missingBehavior: 'If all GitHub App vars are unset, live GitHub sync stays inactive. Fails startup if partially configured.',
    requiredEnvironments: 'Any environment enabling live GitHub issue sync',
  },
  {
    name: 'GITHUB_PRIVATE_KEY',
    scope: 'SERVER_SECRET',
    purpose:
      'RSA PEM private key used server-side to sign short-lived RS256 GitHub App JWTs exchanged for installation access tokens.',
    requirement: 'CONDITIONAL_GITHUB_APP',
    consumers: ['src/domain/envConfig.ts', 'src/domain/githubIntegration.ts'],
    isSecret: true,
    expectedFormat: 'PEM private key (-----BEGIN ... PRIVATE KEY-----), raw multi-line or \\n-escaped',
    missingBehavior:
      'If all GitHub App vars are unset, live GitHub sync stays inactive. Fails startup if partially configured or malformed.',
    requiredEnvironments: 'Any environment enabling live GitHub issue sync',
  },
  {
    name: 'GITHUB_APP_INSTALLATION_ID',
    scope: 'SERVER_CONFIG',
    purpose:
      'GitHub App Installation ID used at POST /app/installations/:id/access_tokens to mint short-lived installation access tokens.',
    requirement: 'CONDITIONAL_GITHUB_APP',
    consumers: ['src/domain/envConfig.ts', 'src/domain/githubIntegration.ts', 'src/domain/seed.ts', 'server.ts'],
    isSecret: false,
    expectedFormat: 'Numeric string (digits only)',
    missingBehavior: 'If all GitHub App vars are unset, live GitHub sync stays inactive. Fails startup if partially configured.',
    requiredEnvironments: 'Any environment enabling live GitHub issue sync',
  },
  {
    name: 'GITHUB_WEBHOOK_SECRET',
    scope: 'SERVER_SECRET',
    purpose:
      'Shared HMAC-SHA256 secret verified with constant-time comparison against X-Hub-Signature-256 on incoming GitHub webhook payloads.',
    requirement: 'CONDITIONAL_GITHUB_WEBHOOK',
    consumers: ['src/domain/envConfig.ts', 'src/domain/githubIntegration.ts', 'src/server/v1Routes.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 16 characters',
    missingBehavior: 'Inbound webhook routes reject deliveries with HTTP 503 WEBHOOK_SECRET_NOT_CONFIGURED.',
    requiredEnvironments: 'Any environment receiving GitHub webhooks',
  },
  {
    name: 'DEVELOPER_ADMIN_EMAIL',
    scope: 'SERVER_CONFIG',
    purpose:
      'Optional env-based Platform Developer bootstrap account email. Prefer leaving unset and completing the one-time /devographics Owner Claim (stored as salted scrypt hash).',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/sessionAuth.ts'],
    isSecret: false,
    expectedFormat: 'Valid email address (must be paired with DEVELOPER_ADMIN_PASSWORD if set)',
    missingBehavior: 'First-run /devographics Owner Claim flow remains available until claimed.',
    requiredEnvironments: 'Optional (bootstrap only)',
  },
  {
    name: 'DEVELOPER_ADMIN_PASSWORD',
    scope: 'SERVER_SECRET',
    purpose:
      'Optional env-based Platform Developer bootstrap password paired with DEVELOPER_ADMIN_EMAIL. Avoid storing permanent plaintext passwords when Owner Claim can be used.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/domain/sessionAuth.ts'],
    isSecret: true,
    expectedFormat: 'Minimum 12 characters, non-placeholder secret (must be paired with DEVELOPER_ADMIN_EMAIL)',
    missingBehavior: 'First-run /devographics Owner Claim flow remains available until claimed.',
    requiredEnvironments: 'Optional (bootstrap only)',
  },
  {
    name: 'DISABLE_HMR',
    scope: 'SERVER_CONFIG',
    purpose: 'Disables Vite Hot Module Replacement and filesystem watching in non-production container runtimes.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'vite.config.ts'],
    isSecret: false,
    expectedFormat: 'true | false',
    missingBehavior: 'HMR remains enabled in local development mode.',
    requiredEnvironments: 'None (injected by container runtime when needed)',
  },
] as const;

const PLACEHOLDER_SECRET_PATTERNS: RegExp[] = [
  /^changeme([_-].*)?$/i,
  /^replace[_-]?me([_-].*)?$/i,
  /^placeholder([_-].*)?$/i,
  /^example([_-].*)?$/i,
  /^your[_-]/i,
  /^todo([_-].*)?$/i,
  /^secret$/i,
  /^password(123)?$/i,
  /^admin(123)?$/i,
  /^test[_-]?secret$/i,
  /^<.+>$/,
];

export function isPlaceholderSecretValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return PLACEHOLDER_SECRET_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidMongoUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    return false;
  }
  try {
    const normalized = trimmed.replace(/^mongodb\+srv:\/\//, 'https://').replace(/^mongodb:\/\//, 'http://');
    const parsed = new URL(normalized);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isValidPemPrivateKey(raw: string): boolean {
  const normalized = raw.trim().replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
  return (
    normalized.includes('-----BEGIN') &&
    normalized.includes('PRIVATE KEY-----') &&
    normalized.includes('-----END')
  );
}

/**
 * Validates all environment configuration at application startup.
 * Fails clearly on missing production essentials, malformed values, placeholder secrets,
 * or incomplete conditional variable sets — without ever exposing secret values.
 */
export function validateStartupConfiguration(
  env: Record<string, string | undefined> = process.env
): StartupConfigValidationResult {
  const rawNodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
  const errors: StartupConfigValidationIssue[] = [];
  const warnings: StartupConfigValidationIssue[] = [];

  let environment: 'development' | 'test' | 'production' = 'development';
  if (rawNodeEnv === 'production' || rawNodeEnv === 'test' || rawNodeEnv === 'development') {
    environment = rawNodeEnv;
  } else {
    errors.push({
      variable: 'NODE_ENV',
      severity: 'ERROR',
      code: 'INVALID_NODE_ENV',
      message: `NODE_ENV must be one of "development", "test", or "production".`,
    });
  }

  const rawAppEnv = (env.APP_ENV || '').trim().toLowerCase();
  if (rawAppEnv && !['development', 'test', 'staging', 'production'].includes(rawAppEnv)) {
    errors.push({
      variable: 'APP_ENV',
      severity: 'ERROR',
      code: 'INVALID_APP_ENV',
      message: 'APP_ENV must be one of "development", "test", "staging", or "production".',
    });
  }

  const isProd = environment === 'production';
  const isStaging = rawAppEnv === 'staging';
  const requiresDeployedSecrets = isProd || isStaging;
  const missingReqCode = isProd ? 'MISSING_REQUIRED_PRODUCTION_VAR' : 'MISSING_REQUIRED_STAGING_VAR';
  const missingScopeLabel = isProd ? 'production' : 'staging';

  const configuredVariables = AUTHORITATIVE_ENV_REGISTRY
    .map((def) => def.name)
    .filter((name) => Boolean((env[name] || '').trim()));

  // 0. PORT
  const rawPort = (env.PORT || '').trim();
  if (rawPort) {
    const parsedPort = Number(rawPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      errors.push({
        variable: 'PORT',
        severity: 'ERROR',
        code: 'INVALID_PORT',
        message: 'PORT must be an integer between 1 and 65535.',
      });
    }
  }

  // 1. MONGODB_URI (Sole authoritative operational database)
  const mongoUri = (env.MONGODB_URI || '').trim();
  const mongoConfigured = Boolean(mongoUri);
  if (requiresDeployedSecrets && !mongoUri) {
    errors.push({
      variable: 'MONGODB_URI',
      severity: 'ERROR',
      code: missingReqCode,
      message: `MONGODB_URI is required in ${missingScopeLabel} for authoritative MongoDB Atlas persistence.`,
    });
  } else if (mongoUri) {
    if (isPlaceholderSecretValue(mongoUri) || mongoUri.includes('<db_password>') || mongoUri.includes('<password>')) {
      errors.push({
        variable: 'MONGODB_URI',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'MONGODB_URI contains a placeholder value. Provide a real MongoDB connection URI.',
      });
    } else if (!isValidMongoUri(mongoUri)) {
      errors.push({
        variable: 'MONGODB_URI',
        severity: 'ERROR',
        code: 'INVALID_MONGODB_URI',
        message: 'MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection URI.',
      });
    } else if (requiresDeployedSecrets) {
      try {
        const parsedMongo = new URL(
          mongoUri.replace(/^mongodb\+srv:\/\//, 'https://').replace(/^mongodb:\/\//, 'http://')
        );
        const dbSegment = parsedMongo.pathname.replace(/^\/+/, '').split('/')[0] || '';
        if (!dbSegment) {
          warnings.push({
            variable: 'MONGODB_URI',
            severity: 'WARNING',
            code: 'MONGODB_URI_MISSING_DB_NAME',
            message:
              'MONGODB_URI does not specify an explicit database name path (/<db_name>). MongoDB defaults to "test" when omitted.',
          });
        }
      } catch {
        // Already covered by isValidMongoUri
      }
    }
  }

  const mongoTestUri = (env.MONGODB_TEST_URI || '').trim();
  if (mongoTestUri && !isValidMongoUri(mongoTestUri)) {
    errors.push({
      variable: 'MONGODB_TEST_URI',
      severity: 'ERROR',
      code: 'INVALID_MONGODB_URI',
      message: 'MONGODB_TEST_URI must be a valid mongodb:// or mongodb+srv:// connection URI.',
    });
  }

  // 2. SESSION_SECRET
  const sessionSecret = (env.SESSION_SECRET || '').trim();
  if (requiresDeployedSecrets && !sessionSecret) {
    errors.push({
      variable: 'SESSION_SECRET',
      severity: 'ERROR',
      code: missingReqCode,
      message:
        `SESSION_SECRET (minimum 32 characters) is required in ${missingScopeLabel} for signed HttpOnly sessions and CSRF tokens.`,
    });
  } else if (sessionSecret) {
    if (isPlaceholderSecretValue(sessionSecret)) {
      errors.push({
        variable: 'SESSION_SECRET',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'SESSION_SECRET contains a placeholder value. Provide a cryptographically random secret.',
      });
    } else if (sessionSecret.length < 32) {
      errors.push({
        variable: 'SESSION_SECRET',
        severity: 'ERROR',
        code: 'WEAK_SESSION_SECRET',
        message: 'SESSION_SECRET must be at least 32 characters long.',
      });
    }
  }

  // 3. APP_URL, optional FRONTEND_URL & public VITE_API_BASE_URL
  const appUrl = (env.APP_URL || '').trim();
  if (requiresDeployedSecrets && !appUrl) {
    errors.push({
      variable: 'APP_URL',
      severity: 'ERROR',
      code: missingReqCode,
      message: `APP_URL is required in ${missingScopeLabel} to establish the canonical trusted origin.`,
    });
  } else if (appUrl && !isValidHttpUrl(appUrl)) {
    errors.push({
      variable: 'APP_URL',
      severity: 'ERROR',
      code: 'INVALID_URL',
      message: 'APP_URL must be a valid http:// or https:// URL.',
    });
  }

  const frontendUrl = (env.FRONTEND_URL || '').trim();
  if (frontendUrl && !isValidHttpUrl(frontendUrl)) {
    errors.push({
      variable: 'FRONTEND_URL',
      severity: 'ERROR',
      code: 'INVALID_URL',
      message: 'FRONTEND_URL must be a valid http:// or https:// URL.',
    });
  }

  const viteApiBaseUrl = (env.VITE_API_BASE_URL || '').trim();
  if (viteApiBaseUrl && !isValidHttpUrl(viteApiBaseUrl)) {
    errors.push({
      variable: 'VITE_API_BASE_URL',
      severity: 'ERROR',
      code: 'INVALID_URL',
      message: 'VITE_API_BASE_URL must be a valid http:// or https:// URL.',
    });
  }

  const additionalAllowedOrigins = (env.ADDITIONAL_ALLOWED_ORIGINS || '').trim();
  if (additionalAllowedOrigins) {
    const entries = additionalAllowedOrigins
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    for (const entry of entries) {
      if (entry.includes('*')) {
        errors.push({
          variable: 'ADDITIONAL_ALLOWED_ORIGINS',
          severity: 'ERROR',
          code: 'WILDCARD_ORIGIN_FORBIDDEN',
          message:
            'ADDITIONAL_ALLOWED_ORIGINS must contain exact http(s):// origins only; wildcards (*) are forbidden.',
        });
        break;
      }
      if (!isValidHttpUrl(entry)) {
        errors.push({
          variable: 'ADDITIONAL_ALLOWED_ORIGINS',
          severity: 'ERROR',
          code: 'INVALID_URL',
          message: `ADDITIONAL_ALLOWED_ORIGINS entry "${entry}" must be a valid http:// or https:// origin URL.`,
        });
        break;
      }
    }
  }

  const autoMigrateFlag = (env.AUTO_MIGRATE_ON_STARTUP || '').trim().toLowerCase();
  if (autoMigrateFlag && autoMigrateFlag !== 'true' && autoMigrateFlag !== 'false') {
    errors.push({
      variable: 'AUTO_MIGRATE_ON_STARTUP',
      severity: 'ERROR',
      code: 'INVALID_BOOLEAN_FLAG',
      message: 'AUTO_MIGRATE_ON_STARTUP must be "true" or "false" when set.',
    });
  }

  // 4. CRON_SECRET
  const cronSecret = (env.CRON_SECRET || '').trim();
  const cronSecretConfigured = Boolean(cronSecret);
  if (cronSecret) {
    if (isPlaceholderSecretValue(cronSecret)) {
      errors.push({
        variable: 'CRON_SECRET',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'CRON_SECRET contains a placeholder value.',
      });
    } else if (cronSecret.length < 16) {
      errors.push({
        variable: 'CRON_SECRET',
        severity: 'ERROR',
        code: 'WEAK_CRON_SECRET',
        message: 'CRON_SECRET must be at least 16 characters long.',
      });
    }
  }

  // 5. Conditional S3-Compatible Object Storage group
  const objEndpoint = (env.OBJECT_STORAGE_ENDPOINT || '').trim();
  const objBucket = (env.OBJECT_STORAGE_BUCKET || '').trim();
  const objAccessKey = (env.OBJECT_STORAGE_ACCESS_KEY_ID || '').trim();
  const objSecretKey = (env.OBJECT_STORAGE_SECRET_ACCESS_KEY || '').trim();

  const objPresent = [
    objEndpoint ? 'OBJECT_STORAGE_ENDPOINT' : null,
    objBucket ? 'OBJECT_STORAGE_BUCKET' : null,
    objAccessKey ? 'OBJECT_STORAGE_ACCESS_KEY_ID' : null,
    objSecretKey ? 'OBJECT_STORAGE_SECRET_ACCESS_KEY' : null,
  ].filter(Boolean) as string[];

  let objectStorageConfigured = false;
  if (objPresent.length > 0) {
    const objMissing = [
      !objEndpoint ? 'OBJECT_STORAGE_ENDPOINT' : null,
      !objBucket ? 'OBJECT_STORAGE_BUCKET' : null,
      !objAccessKey ? 'OBJECT_STORAGE_ACCESS_KEY_ID' : null,
      !objSecretKey ? 'OBJECT_STORAGE_SECRET_ACCESS_KEY' : null,
    ].filter(Boolean) as string[];

    if (objMissing.length > 0) {
      errors.push({
        variable: objMissing[0],
        severity: 'ERROR',
        code: 'PARTIAL_OBJECT_STORAGE_CONFIG',
        message: `S3-compatible object storage is partially configured. Missing: ${objMissing.join(', ')}. Configure all 4 required variables or leave all unset.`,
      });
    } else {
      objectStorageConfigured = true;
    }

    if (objEndpoint && !isValidHttpUrl(objEndpoint)) {
      errors.push({
        variable: 'OBJECT_STORAGE_ENDPOINT',
        severity: 'ERROR',
        code: 'INVALID_URL',
        message: 'OBJECT_STORAGE_ENDPOINT must be a valid http:// or https:// URL.',
      });
    }
    if (objAccessKey && isPlaceholderSecretValue(objAccessKey)) {
      errors.push({
        variable: 'OBJECT_STORAGE_ACCESS_KEY_ID',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'OBJECT_STORAGE_ACCESS_KEY_ID contains a placeholder value.',
      });
    }
    if (objSecretKey && isPlaceholderSecretValue(objSecretKey)) {
      errors.push({
        variable: 'OBJECT_STORAGE_SECRET_ACCESS_KEY',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'OBJECT_STORAGE_SECRET_ACCESS_KEY contains a placeholder value.',
      });
    }
  }

  // 6. GitHub App conditional variable group (all 4 must be present together if any is set).
  // Note: GitHub Actions injects GITHUB_REPOSITORY into every workflow job by default; in
  // non-production CI/test runs where no explicit GITHUB_APP_* credential vars are configured,
  // treat ambient GITHUB_REPOSITORY alone as CI runner metadata rather than a partial GitHub App config.
  const rawGhRepo = (env.GITHUB_REPOSITORY || '').trim();
  const ghAppId = (env.GITHUB_APP_ID || '').trim();
  const ghPrivateKey = (env.GITHUB_PRIVATE_KEY || '').trim();
  const ghInstallId = (env.GITHUB_APP_INSTALLATION_ID || '').trim();
  const isAmbientCiRepoOnly =
    !isProd &&
    env.GITHUB_ACTIONS === 'true' &&
    Boolean(rawGhRepo) &&
    !ghAppId &&
    !ghPrivateKey &&
    !ghInstallId;
  const ghRepo = isAmbientCiRepoOnly ? '' : rawGhRepo;

  const ghVarsPresent = [
    ghRepo ? 'GITHUB_REPOSITORY' : null,
    ghAppId ? 'GITHUB_APP_ID' : null,
    ghPrivateKey ? 'GITHUB_PRIVATE_KEY' : null,
    ghInstallId ? 'GITHUB_APP_INSTALLATION_ID' : null,
  ].filter(Boolean) as string[];

  let githubAppEnabled = false;
  if (ghVarsPresent.length > 0) {
    const ghVarsMissing = [
      !ghRepo ? 'GITHUB_REPOSITORY' : null,
      !ghAppId ? 'GITHUB_APP_ID' : null,
      !ghPrivateKey ? 'GITHUB_PRIVATE_KEY' : null,
      !ghInstallId ? 'GITHUB_APP_INSTALLATION_ID' : null,
    ].filter(Boolean) as string[];

    if (ghVarsMissing.length > 0) {
      errors.push({
        variable: ghVarsMissing[0],
        severity: 'ERROR',
        code: 'PARTIAL_GITHUB_APP_CONFIG',
        message: `GitHub App integration is partially configured. Missing: ${ghVarsMissing.join(', ')}. Configure all 4 variables or leave all unset.`,
      });
    } else {
      githubAppEnabled = true;
    }

    if (ghRepo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ghRepo)) {
      errors.push({
        variable: 'GITHUB_REPOSITORY',
        severity: 'ERROR',
        code: 'INVALID_GITHUB_REPOSITORY',
        message: 'GITHUB_REPOSITORY must match the format "owner/repo".',
      });
    }
    if (ghAppId && !/^\d+$/.test(ghAppId)) {
      errors.push({
        variable: 'GITHUB_APP_ID',
        severity: 'ERROR',
        code: 'INVALID_GITHUB_APP_ID',
        message: 'GITHUB_APP_ID must be a numeric GitHub App ID.',
      });
    }
    if (ghInstallId && !/^\d+$/.test(ghInstallId)) {
      errors.push({
        variable: 'GITHUB_APP_INSTALLATION_ID',
        severity: 'ERROR',
        code: 'INVALID_GITHUB_INSTALLATION_ID',
        message: 'GITHUB_APP_INSTALLATION_ID must be a numeric installation ID.',
      });
    }
    if (ghPrivateKey && !isValidPemPrivateKey(ghPrivateKey)) {
      errors.push({
        variable: 'GITHUB_PRIVATE_KEY',
        severity: 'ERROR',
        code: 'INVALID_GITHUB_PRIVATE_KEY',
        message: 'GITHUB_PRIVATE_KEY must be a valid RSA PEM private key (raw multi-line or \\n-escaped).',
      });
    }
  }

  // 7. GITHUB_WEBHOOK_SECRET
  const ghWebhookSecret = (env.GITHUB_WEBHOOK_SECRET || '').trim();
  const githubWebhookEnabled = Boolean(ghWebhookSecret);
  if (ghWebhookSecret) {
    if (isPlaceholderSecretValue(ghWebhookSecret)) {
      errors.push({
        variable: 'GITHUB_WEBHOOK_SECRET',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'GITHUB_WEBHOOK_SECRET contains a placeholder value. Provide a real webhook signing secret.',
      });
    } else if (ghWebhookSecret.length < 16) {
      errors.push({
        variable: 'GITHUB_WEBHOOK_SECRET',
        severity: 'ERROR',
        code: 'WEAK_WEBHOOK_SECRET',
        message: 'GITHUB_WEBHOOK_SECRET must be at least 16 characters long.',
      });
    }
  } else if (githubAppEnabled) {
    warnings.push({
      variable: 'GITHUB_WEBHOOK_SECRET',
      severity: 'WARNING',
      code: 'WEBHOOK_SYNC_INACTIVE',
      message:
        'GitHub App issue creation is configured, but GITHUB_WEBHOOK_SECRET is unset; inbound webhook status synchronization will reject deliveries.',
    });
  }

  // 8. Optional DEVELOPER_ADMIN_EMAIL / DEVELOPER_ADMIN_PASSWORD bootstrap pair
  const devEmail = (env.DEVELOPER_ADMIN_EMAIL || '').trim();
  const devPassword = (env.DEVELOPER_ADMIN_PASSWORD || '').trim();
  if ((devEmail && !devPassword) || (!devEmail && devPassword)) {
    errors.push({
      variable: devEmail ? 'DEVELOPER_ADMIN_PASSWORD' : 'DEVELOPER_ADMIN_EMAIL',
      severity: 'ERROR',
      code: 'PARTIAL_DEVELOPER_BOOTSTRAP_CONFIG',
      message:
        'DEVELOPER_ADMIN_EMAIL and DEVELOPER_ADMIN_PASSWORD must either both be configured or both omitted (recommended: omit both and claim ownership once at /devographics).',
    });
  } else if (devEmail && devPassword) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(devEmail)) {
      if (isProd) {
        errors.push({
          variable: 'DEVELOPER_ADMIN_EMAIL',
          severity: 'ERROR',
          code: 'INVALID_EMAIL',
          message: 'DEVELOPER_ADMIN_EMAIL must be a valid email address.',
        });
      } else {
        warnings.push({
          variable: 'DEVELOPER_ADMIN_EMAIL',
          severity: 'WARNING',
          code: 'INVALID_EMAIL_IN_DEV',
          message:
            'DEVELOPER_ADMIN_EMAIL is not a standard email address; use a valid email before deploying to production or remove it to use /devographics Owner Claim.',
        });
      }
    }
    const isScryptHash = /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/i.test(devPassword);
    if (isPlaceholderSecretValue(devPassword)) {
      errors.push({
        variable: 'DEVELOPER_ADMIN_PASSWORD',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'DEVELOPER_ADMIN_PASSWORD contains a placeholder value.',
      });
    } else if (!isScryptHash && (devPassword.length < 8 || (isProd && devPassword.length < 12))) {
      errors.push({
        variable: 'DEVELOPER_ADMIN_PASSWORD',
        severity: 'ERROR',
        code: 'WEAK_BOOTSTRAP_PASSWORD',
        message: isProd
          ? 'DEVELOPER_ADMIN_PASSWORD must be at least 12 characters long in production.'
          : 'DEVELOPER_ADMIN_PASSWORD must be at least 8 characters long.',
      });
    } else if (!isScryptHash && devPassword.length < 12) {
      warnings.push({
        variable: 'DEVELOPER_ADMIN_PASSWORD',
        severity: 'WARNING',
        code: 'WEAK_BOOTSTRAP_PASSWORD_IN_DEV',
        message:
          'DEVELOPER_ADMIN_PASSWORD is shorter than 12 characters; increase to at least 12 characters before deploying to production.',
      });
    }
    if (!isScryptHash) {
      warnings.push({
        variable: 'DEVELOPER_ADMIN_PASSWORD',
        severity: 'WARNING',
        code: 'BOOTSTRAP_PASSWORD_ENV_SET',
        message:
          'Using plaintext DEVELOPER_ADMIN_PASSWORD via environment variable. Prefer storing a salted scrypt hash (scrypt:<saltHex>:<hashHex>) or completing /devographics Owner Claim.',
      });
    }
  }

  // 9. DISABLE_HMR
  const disableHmr = (env.DISABLE_HMR || '').trim();
  if (disableHmr && disableHmr !== 'true' && disableHmr !== 'false') {
    errors.push({
      variable: 'DISABLE_HMR',
      severity: 'ERROR',
      code: 'INVALID_BOOLEAN_FLAG',
      message: 'DISABLE_HMR must be "true" or "false" when set.',
    });
  }

  // 10. Detect obsolete / duplicate / unimplemented environment variables if accidentally left set
  const forbiddenObsoleteVars: Record<string, string> = {
    DATABASE_URL: 'Retired — MongoDB Atlas (MONGODB_URI) is the sole authoritative operational database.',
    APP_BASE_URL: 'Replaced by canonical APP_URL (remove duplicate APP_BASE_URL).',
    CSRF_SECRET: 'Removed — CSRF signing subkey is derived automatically from SESSION_SECRET.',
    GITHUB_APP_TOKEN: 'Removed — static tokens are disallowed; use dynamic GitHub App RS256 JWT installation tokens.',
    GITHUB_TOKEN: 'Removed — static tokens are disallowed; use dynamic GitHub App RS256 JWT installation tokens.',
    GITHUB_BASE_BRANCH: 'Removed — branch/PR workflows are not implemented and issue creation never uses a branch.',
    GITHUB_BRANCH: 'Removed — branch/PR workflows are not implemented.',
  };

  for (const [obsoleteVar, reason] of Object.entries(forbiddenObsoleteVars)) {
    if ((env[obsoleteVar] || '').trim()) {
      warnings.push({
        variable: obsoleteVar,
        severity: 'WARNING',
        code: 'OBSOLETE_OR_UNIMPLEMENTED_VAR',
        message: `${obsoleteVar} is set in environment but unused by DORMEX: ${reason}`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    environment,
    errors,
    warnings,
    configuredVariables,
    githubAppEnabled: githubAppEnabled && errors.filter((e) => e.variable.startsWith('GITHUB_')).length === 0,
    githubWebhookEnabled: githubWebhookEnabled && !errors.some((e) => e.variable === 'GITHUB_WEBHOOK_SECRET'),
    mongoConfigured: mongoConfigured && !errors.some((e) => e.variable === 'MONGODB_URI'),
    objectStorageConfigured:
      objectStorageConfigured && !errors.some((e) => e.variable.startsWith('OBJECT_STORAGE_')),
    cronSecretConfigured: cronSecretConfigured && !errors.some((e) => e.variable === 'CRON_SECRET'),
  };
}

/**
 * Throws a clear, non-secret startup error when configuration validation fails.
 */
export function assertValidStartupConfiguration(
  env: Record<string, string | undefined> = process.env
): StartupConfigValidationResult {
  const result = validateStartupConfiguration(env);
  if (!result.valid) {
    const details = result.errors
      .map((err) => `  - [${err.variable}] (${err.code}): ${err.message}`)
      .join('\n');
    throw new Error(
      `DORMEX startup configuration validation failed (NODE_ENV=${result.environment}):\n${details}\n` +
        `See /docs/architecture/ENVIRONMENT_CONFIGURATION.md for the authoritative environment variable reference.`
    );
  }
  return result;
}

/**
 * Verifies strict separation between Staging and Production configurations without logging secret values.
 */
export function validateEnvironmentIsolation(
  stagingEnv: Record<string, string | undefined>,
  productionEnv: Record<string, string | undefined>
): { isolated: boolean; violations: StartupConfigValidationIssue[] } {
  const violations: StartupConfigValidationIssue[] = [];
  const normalizeUrl = (val: string | undefined): string => {
    const trimmed = (val || '').trim();
    if (!trimmed) return '';
    try {
      return new URL(trimmed).origin.toLowerCase();
    } catch {
      return trimmed.replace(/\/+$/, '').toLowerCase();
    }
  };

  for (const urlVar of ['APP_URL', 'FRONTEND_URL', 'VITE_API_BASE_URL'] as const) {
    const stg = normalizeUrl(stagingEnv[urlVar]);
    const prd = normalizeUrl(productionEnv[urlVar]);
    if (stg && prd && stg === prd) {
      violations.push({
        variable: urlVar,
        severity: 'ERROR',
        code: 'STAGING_PRODUCTION_ORIGIN_COLLISION',
        message: `Staging ${urlVar} must not point to the same origin as Production.`,
      });
    }
  }

  for (const secretVar of ['MONGODB_URI', 'SESSION_SECRET', 'GITHUB_WEBHOOK_SECRET', 'CRON_SECRET'] as const) {
    const stg = (stagingEnv[secretVar] || '').trim();
    const prd = (productionEnv[secretVar] || '').trim();
    if (stg && prd && stg === prd) {
      violations.push({
        variable: secretVar,
        severity: 'ERROR',
        code: 'STAGING_PRODUCTION_SECRET_REUSE',
        message: `Staging ${secretVar} must be strictly separate from Production.`,
      });
    }
  }

  return {
    isolated: violations.length === 0,
    violations,
  };
}
