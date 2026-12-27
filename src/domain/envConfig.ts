/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Single Authoritative Minimal Environment Variable Registry & Startup Validator.
 *
 * Policy Enforced:
 * - Contains ONLY variables genuinely consumed by core DORMEX runtime code.
 * - Optional external integrations (GitHub App, webhooks, S3 object storage,
 *   Cloud Run legacy flags, redundant origin/API aliases, bootstrap passwords)
 *   have been removed to keep configuration minimal and auditable.
 * - Rejects placeholder secret values and partial/malformed configuration at startup.
 * - Never prints or returns raw secret values in errors or diagnostics.
 */

import { validateFirebaseAdminPrivateKey } from '../server/vercelAuthAndHttp';

export interface EnvVarDefinition {
  name: string;
  scope: 'PUBLIC_FRONTEND' | 'SERVER_CONFIG' | 'SERVER_SECRET';
  purpose: string;
  requirement: 'REQUIRED_IN_PRODUCTION' | 'CONDITIONAL_FIREBASE_ADMIN' | 'OPTIONAL';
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
  firebaseConfigured: boolean;
  firebaseAdminConfigured: boolean;
  cronSecretConfigured: boolean;
}

/**
 * Minimal authoritative registry of every environment variable consumed by DORMEX.
 * Mirrors `/docs/ENVIRONMENT_CONFIGURATION.md` and `/docs/architecture/ENVIRONMENT_CONFIGURATION.md`.
 */
export const AUTHORITATIVE_ENV_REGISTRY: readonly EnvVarDefinition[] = [
  {
    name: 'NODE_ENV',
    scope: 'SERVER_CONFIG',
    purpose: 'Selects runtime mode (development, test, or production). Auto-set by Node/Vite/Vercel.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'src/domain/sessionAuth.ts', 'src/domain/objectStorage.ts'],
    isSecret: false,
    expectedFormat: 'development | test | production',
    missingBehavior: 'Defaults to development.',
    requiredEnvironments: 'Auto-set by runtime',
  },
  {
    name: 'PORT',
    scope: 'SERVER_CONFIG',
    purpose: 'TCP listen port for the local Express development server.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts'],
    isSecret: false,
    expectedFormat: 'Integer between 1 and 65535',
    missingBehavior: 'Defaults to 3000.',
    requiredEnvironments: 'Local dev only (default 3000)',
  },
  {
    name: 'APP_URL',
    scope: 'SERVER_CONFIG',
    purpose: 'Canonical public HTTPS URL of the deployed DORMEX app for exact CORS and Origin CSRF checks.',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'server.ts', 'src/domain/sessionAuth.ts'],
    isSecret: false,
    expectedFormat: 'Valid http:// or https:// URL',
    missingBehavior: 'Fails startup in production. Defaults to active request Host in development.',
    requiredEnvironments: 'Vercel Preview/Production',
  },
  {
    name: 'FIREBASE_API_KEY',
    scope: 'SERVER_CONFIG',
    purpose: 'Public Firebase Web API key served at runtime via GET /api/firebase-config (zero VITE_* prefix).',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'src/server/vercelHandlers/firebaseConfigHandler.ts'],
    isSecret: false,
    expectedFormat: 'Firebase Web API key string',
    missingBehavior: 'Firebase client initializes only when FIREBASE_API_KEY, FIREBASE_PROJECT_ID, and FIREBASE_APP_ID are set.',
    requiredEnvironments: 'Vercel Preview/Production and local Firebase dev',
  },
  {
    name: 'FIREBASE_PROJECT_ID',
    scope: 'SERVER_CONFIG',
    purpose: 'Firebase project ID shared by Auth, Cloud Firestore, and RTDB (served via /api/firebase-config; authDomain derived as <project-id>.firebaseapp.com).',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'src/domain/firebaseStorageAdapter.ts'],
    isSecret: false,
    expectedFormat: 'Lowercase Firebase project ID slug',
    missingBehavior: 'Falls back to FIREBASE_ADMIN_PROJECT_ID if set; otherwise runs in isolated local mode.',
    requiredEnvironments: 'Vercel Preview/Production and local Firebase dev',
  },
  {
    name: 'FIREBASE_APP_ID',
    scope: 'SERVER_CONFIG',
    purpose: 'Firebase Web App identifier served at runtime via GET /api/firebase-config (zero VITE_* prefix).',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'src/server/vercelHandlers/firebaseConfigHandler.ts'],
    isSecret: false,
    expectedFormat: '1:<number>:web:<hex>',
    missingBehavior: 'Firebase SDK initialization skipped until configured.',
    requiredEnvironments: 'Vercel Preview/Production and local Firebase dev',
  },
  {
    name: 'FIREBASE_DATABASE_URL',
    scope: 'SERVER_CONFIG',
    purpose: 'Firebase Realtime Database URL served via GET /api/firebase-config for live pool snapshots and presence.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'src/server/vercelHandlers/firebaseConfigHandler.ts'],
    isSecret: false,
    expectedFormat: 'Valid https:// Realtime Database URL',
    missingBehavior: 'Falls back to FIREBASE_ADMIN_DATABASE_URL if set; otherwise RTDB listeners stay disabled.',
    requiredEnvironments: 'Vercel Preview/Production (for live RTDB state)',
  },
  {
    name: 'FIREBASE_ADMIN_PROJECT_ID',
    scope: 'SERVER_CONFIG',
    purpose: 'Firebase project ID consumed strictly by Vercel Serverless Functions (server Admin SDK).',
    requirement: 'CONDITIONAL_FIREBASE_ADMIN',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts'],
    isSecret: false,
    expectedFormat: 'Firebase project ID string',
    missingBehavior: 'Vercel allocation/claims/admin/cron functions fail closed with 503.',
    requiredEnvironments: 'Vercel Preview/Production (server-only)',
  },
  {
    name: 'FIREBASE_ADMIN_CLIENT_EMAIL',
    scope: 'SERVER_CONFIG',
    purpose: 'Firebase service-account email consumed strictly by Vercel Serverless Functions.',
    requirement: 'CONDITIONAL_FIREBASE_ADMIN',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts'],
    isSecret: false,
    expectedFormat: 'firebase-adminsdk-*.iam.gserviceaccount.com',
    missingBehavior: 'Vercel Admin SDK functions fail closed with 503.',
    requiredEnvironments: 'Vercel Preview/Production (server-only)',
  },
  {
    name: 'FIREBASE_ADMIN_PRIVATE_KEY',
    scope: 'SERVER_SECRET',
    purpose: 'PEM private key for Firebase Admin SDK in Vercel Serverless Functions (never VITE_*).',
    requirement: 'CONDITIONAL_FIREBASE_ADMIN',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts'],
    isSecret: true,
    expectedFormat: 'PEM private key (multiline LF/CRLF or escaped \\n newlines; no quotes, no trailing comma, not full JSON)',
    missingBehavior: 'Vercel Admin SDK functions fail closed with 503.',
    requiredEnvironments: 'Vercel Preview/Production (server secret only)',
  },
  {
    name: 'FIREBASE_ADMIN_DATABASE_URL',
    scope: 'SERVER_CONFIG',
    purpose: 'Realtime Database URL for server-side livePools/liveSeats mirroring from Vercel Functions.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts'],
    isSecret: false,
    expectedFormat: 'https://<project-id>-default-rtdb.firebaseio.com',
    missingBehavior: 'RTDB push mirror skipped while Firestore transactions remain authoritative.',
    requiredEnvironments: 'Vercel Preview/Production (for live RTDB mirroring)',
  },
  {
    name: 'CRON_SECRET',
    scope: 'SERVER_SECRET',
    purpose: 'Shared bearer secret protecting /api/cron/expire-turns via timing-safe comparison.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/server/vercelAuthAndHttp.ts', 'src/server/vercelHandlers/healthHandler.ts', 'server.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 16 characters',
    missingBehavior: 'HTTP cron endpoint fails closed with 503; lazy turn expiry remains active.',
    requiredEnvironments: 'Vercel Preview/Production (and optional GitHub Actions sweep)',
  },
  {
    name: 'SESSION_SECRET',
    scope: 'SERVER_SECRET',
    purpose: 'HMAC-SHA256 signing secret for Express dormex_session cookies and derived CSRF subkey (not used by Vercel Functions).',
    requirement: 'REQUIRED_IN_PRODUCTION',
    consumers: ['src/domain/envConfig.ts', 'src/domain/sessionAuth.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 32 characters',
    missingBehavior: 'Auto-generates ephemeral 256-bit secret in dev/test; required only in Express NODE_ENV=production.',
    requiredEnvironments: 'Express production only (NOT required on Vercel)',
  },
  {
    name: 'PLATFORM_OWNER_EMAIL',
    scope: 'SERVER_CONFIG',
    purpose: 'Optional verified Firebase Auth email allowlisted for the one-time Platform Owner claim on Vercel.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/server/firebaseAdminAllocation.ts', 'src/server/vercelHandlers/developerAuthHandler.ts'],
    isSecret: false,
    expectedFormat: 'Valid verified email address',
    missingBehavior: 'If neither PLATFORM_OWNER_EMAIL nor PLATFORM_OWNER_BOOTSTRAP_SECRET is set on Vercel, owner claim fails closed with 503.',
    requiredEnvironments: 'Vercel Production bootstrap only (may be removed after owner claim)',
  },
  {
    name: 'PLATFORM_OWNER_BOOTSTRAP_SECRET',
    scope: 'SERVER_SECRET',
    purpose: 'Optional one-time bootstrap secret (>= 16 chars) authorizing initial Platform Owner claim alongside Firebase Auth verification.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'src/server/firebaseAdminAllocation.ts', 'src/server/vercelHandlers/developerAuthHandler.ts'],
    isSecret: true,
    expectedFormat: 'High-entropy string, minimum 16 characters',
    missingBehavior: 'If neither PLATFORM_OWNER_EMAIL nor PLATFORM_OWNER_BOOTSTRAP_SECRET is set on Vercel, owner claim fails closed with 503.',
    requiredEnvironments: 'Vercel Production bootstrap only (remove after owner claim)',
  },
  {
    name: 'DISABLE_HMR',
    scope: 'SERVER_CONFIG',
    purpose: 'Disables Vite Hot Module Replacement and file watching in non-production container runtimes.',
    requirement: 'OPTIONAL',
    consumers: ['src/domain/envConfig.ts', 'server.ts', 'vite.config.ts'],
    isSecret: false,
    expectedFormat: 'true | false',
    missingBehavior: 'HMR remains enabled in local development.',
    requiredEnvironments: 'Container/E2E runtime only (not required in Vercel)',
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

/**
 * Validates minimal environment configuration at startup without exposing secret values.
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
      message: 'NODE_ENV must be one of "development", "test", or "production".',
    });
  }

  const isProd = environment === 'production';

  const configuredVariables = AUTHORITATIVE_ENV_REGISTRY
    .map((def) => def.name)
    .filter((name) => Boolean((env[name] || '').trim()));

  // 1. PORT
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

  // 2. Firebase Web Client Configuration (served via GET /api/firebase-config; zero VITE_* vars)
  const firebaseApiKey = (env.FIREBASE_API_KEY || '').trim();
  const explicitWebProjectId = (env.FIREBASE_PROJECT_ID || '').trim();
  const firebaseProjectId = (explicitWebProjectId || env.FIREBASE_ADMIN_PROJECT_ID || '').trim();
  const firebaseDatabaseUrl = (env.FIREBASE_DATABASE_URL || env.FIREBASE_ADMIN_DATABASE_URL || '').trim();
  const firebaseAppId = (env.FIREBASE_APP_ID || '').trim();
  const missingFb = [
    !firebaseApiKey ? 'FIREBASE_API_KEY' : null,
    !firebaseProjectId ? 'FIREBASE_PROJECT_ID' : null,
    !firebaseAppId ? 'FIREBASE_APP_ID' : null,
  ].filter(Boolean) as string[];
  const explicitMissingWebFb = [
    !firebaseApiKey ? 'FIREBASE_API_KEY' : null,
    !explicitWebProjectId ? 'FIREBASE_PROJECT_ID' : null,
    !firebaseAppId ? 'FIREBASE_APP_ID' : null,
  ].filter(Boolean) as string[];
  const firebaseConfigured = missingFb.length === 0;

  if (isProd && missingFb.length > 0) {
    errors.push({
      variable: missingFb[0] || 'FIREBASE_PROJECT_ID',
      severity: 'ERROR',
      code: 'MISSING_REQUIRED_PRODUCTION_VAR',
      message: `Firebase web configuration is required in production. Missing: ${missingFb.join(', ')}.`,
    });
  } else if (explicitMissingWebFb.length > 0 && explicitMissingWebFb.length < 3) {
    errors.push({
      variable: explicitMissingWebFb[0],
      severity: 'ERROR',
      code: 'PARTIAL_FIREBASE_CONFIG',
      message: `Firebase web configuration is partially set. Missing: ${explicitMissingWebFb.join(', ')}. Configure FIREBASE_API_KEY, FIREBASE_PROJECT_ID, and FIREBASE_APP_ID or leave all unset.`,
    });
  }

  if (firebaseDatabaseUrl && !isValidHttpUrl(firebaseDatabaseUrl)) {
    errors.push({
      variable: 'FIREBASE_DATABASE_URL',
      severity: 'ERROR',
      code: 'INVALID_URL',
      message: 'FIREBASE_DATABASE_URL must be a valid https:// Realtime Database URL.',
    });
  }

  // 3. Firebase Admin SDK (strict ERROR in production; non-fatal WARNING in development/preview)
  const adminSeverity: 'ERROR' | 'WARNING' = isProd ? 'ERROR' : 'WARNING';
  const adminTarget = isProd ? errors : warnings;
  const adminProjectId = (env.FIREBASE_ADMIN_PROJECT_ID || '').trim();
  const adminClientEmail = (env.FIREBASE_ADMIN_CLIENT_EMAIL || '').trim();
  const rawAdminPrivateKey = env.FIREBASE_ADMIN_PRIVATE_KEY || '';
  const adminPrivateKey = rawAdminPrivateKey.trim();
  const adminDbUrl = (env.FIREBASE_ADMIN_DATABASE_URL || '').trim();
  const missingAdmin = [
    !adminProjectId ? 'FIREBASE_ADMIN_PROJECT_ID' : null,
    !adminClientEmail ? 'FIREBASE_ADMIN_CLIENT_EMAIL' : null,
    !adminPrivateKey ? 'FIREBASE_ADMIN_PRIVATE_KEY' : null,
  ].filter(Boolean) as string[];
  const firebaseAdminConfigured = missingAdmin.length === 0;

  if (missingAdmin.length > 0 && missingAdmin.length < 3) {
    adminTarget.push({
      variable: missingAdmin[0],
      severity: adminSeverity,
      code: 'PARTIAL_FIREBASE_ADMIN_CONFIG',
      message: `Firebase Admin SDK is partially configured. Missing: ${missingAdmin.join(', ')}. Configure all 3 or leave all unset.`,
    });
  }
  if (adminPrivateKey) {
    const keyResult = validateFirebaseAdminPrivateKey(rawAdminPrivateKey);
    if (!keyResult.privateKey) {
      adminTarget.push({
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        severity: adminSeverity,
        code: 'INVALID_FIREBASE_ADMIN_PRIVATE_KEY',
        message:
          keyResult.issue?.message ||
          'FIREBASE_ADMIN_PRIVATE_KEY must be a valid PEM private key.',
      });
    }
  }
  if (adminDbUrl && !isValidHttpUrl(adminDbUrl)) {
    adminTarget.push({
      variable: 'FIREBASE_ADMIN_DATABASE_URL',
      severity: adminSeverity,
      code: 'INVALID_URL',
      message: 'FIREBASE_ADMIN_DATABASE_URL must be a valid https:// URL.',
    });
  }
  if (explicitWebProjectId && adminProjectId && explicitWebProjectId !== adminProjectId) {
    errors.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      severity: 'ERROR',
      code: 'FIREBASE_PROJECT_ID_MISMATCH',
      message:
        'FIREBASE_PROJECT_ID and FIREBASE_ADMIN_PROJECT_ID must reference the same Firebase project. Never mix client and server Firebase environments.',
    });
  }

  // 4. SESSION_SECRET (Express production only)
  const sessionSecret = (env.SESSION_SECRET || '').trim();
  if (isProd && !sessionSecret) {
    errors.push({
      variable: 'SESSION_SECRET',
      severity: 'ERROR',
      code: 'MISSING_REQUIRED_PRODUCTION_VAR',
      message: 'SESSION_SECRET (minimum 32 characters) is required in Express production mode.',
    });
  } else if (sessionSecret) {
    if (isPlaceholderSecretValue(sessionSecret)) {
      errors.push({
        variable: 'SESSION_SECRET',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'SESSION_SECRET contains a placeholder value.',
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

  // 5. APP_URL
  const appUrl = (env.APP_URL || '').trim();
  if (isProd && !appUrl) {
    errors.push({
      variable: 'APP_URL',
      severity: 'ERROR',
      code: 'MISSING_REQUIRED_PRODUCTION_VAR',
      message: 'APP_URL is required in production to establish the canonical trusted origin.',
    });
  } else if (appUrl && !isValidHttpUrl(appUrl)) {
    errors.push({
      variable: 'APP_URL',
      severity: 'ERROR',
      code: 'INVALID_URL',
      message: 'APP_URL must be a valid http:// or https:// URL.',
    });
  }

  // 6. CRON_SECRET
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

  // 6b. Optional Platform Owner Bootstrap configuration (Vercel first-run claim gate)
  const ownerEmail = (env.PLATFORM_OWNER_EMAIL || '').trim();
  if (ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    errors.push({
      variable: 'PLATFORM_OWNER_EMAIL',
      severity: 'ERROR',
      code: 'INVALID_EMAIL',
      message: 'PLATFORM_OWNER_EMAIL must be a valid email address when set.',
    });
  }
  const bootstrapSecret = (env.PLATFORM_OWNER_BOOTSTRAP_SECRET || '').trim();
  if (bootstrapSecret) {
    if (isPlaceholderSecretValue(bootstrapSecret)) {
      errors.push({
        variable: 'PLATFORM_OWNER_BOOTSTRAP_SECRET',
        severity: 'ERROR',
        code: 'PLACEHOLDER_SECRET_REJECTED',
        message: 'PLATFORM_OWNER_BOOTSTRAP_SECRET contains a placeholder value.',
      });
    } else if (bootstrapSecret.length < 16) {
      errors.push({
        variable: 'PLATFORM_OWNER_BOOTSTRAP_SECRET',
        severity: 'ERROR',
        code: 'WEAK_BOOTSTRAP_SECRET',
        message: 'PLATFORM_OWNER_BOOTSTRAP_SECRET must be at least 16 characters long.',
      });
    }
  }

  // 7. DISABLE_HMR
  const disableHmr = (env.DISABLE_HMR || '').trim();
  if (disableHmr && disableHmr !== 'true' && disableHmr !== 'false') {
    errors.push({
      variable: 'DISABLE_HMR',
      severity: 'ERROR',
      code: 'INVALID_BOOLEAN_FLAG',
      message: 'DISABLE_HMR must be "true" or "false" when set.',
    });
  }

  // 8. Warn if any removed/obsolete variables remain set
  const removedObsoleteVars: Record<string, string> = {
    DATABASE_URL: 'Retired — Firebase is the sole data platform.',
    MONGODB_URI: 'Retired — MongoDB has been eliminated.',
    MONGODB_TEST_URI: 'Retired — MongoDB has been eliminated.',
    USE_FIREBASE_EMULATORS: 'Removed — Firebase Emulator Suite infrastructure has been removed.',
    FIREBASE_EMULATOR_HOST: 'Removed — Firebase Emulator Suite infrastructure has been removed.',
    AUTO_MIGRATE_ON_STARTUP: 'Retired — no longer used.',
    APP_BASE_URL: 'Replaced by APP_URL.',
    FRONTEND_URL: 'Removed — consolidated into APP_URL.',
    ADDITIONAL_ALLOWED_ORIGINS: 'Removed — consolidated into APP_URL and same-host origin check.',
    VITE_API_BASE_URL: 'Removed — frontend uses same-origin relative /api/* paths.',
    VITE_FIREBASE_API_KEY: 'Replaced by non-VITE_ FIREBASE_API_KEY served via GET /api/firebase-config.',
    VITE_FIREBASE_AUTH_DOMAIN: 'Removed — derived automatically as <project-id>.firebaseapp.com.',
    VITE_FIREBASE_PROJECT_ID: 'Replaced by non-VITE_ FIREBASE_PROJECT_ID.',
    VITE_FIREBASE_APP_ID: 'Replaced by non-VITE_ FIREBASE_APP_ID.',
    VITE_FIREBASE_DATABASE_URL: 'Replaced by non-VITE_ FIREBASE_DATABASE_URL.',
    VITE_USE_FIREBASE_EMULATORS: 'Removed — Firebase Emulator Suite infrastructure has been removed.',
    VITE_FIREBASE_EMULATOR_HOST: 'Removed — Firebase Emulator Suite infrastructure has been removed.',
    VITE_FIREBASE_MESSAGING_SENDER_ID: 'Removed — unused FCM metadata.',
    VITE_FIREBASE_STORAGE_BUCKET: 'Removed — Firebase Storage requires Blaze billing.',
    FIREBASE_AUTH_DOMAIN: 'Optional/unused — authDomain is derived automatically as <project-id>.firebaseapp.com.',
    APP_ENV: 'Removed — use standard NODE_ENV.',
    K_SERVICE: 'Retired — Google Cloud Run is not used.',
    CSRF_SECRET: 'Removed — derived automatically from SESSION_SECRET.',
    GITHUB_REPOSITORY: 'Removed — optional GitHub App integration removed.',
    GITHUB_APP_ID: 'Removed — optional GitHub App integration removed.',
    GITHUB_PRIVATE_KEY: 'Removed — optional GitHub App integration removed.',
    GITHUB_APP_INSTALLATION_ID: 'Removed — optional GitHub App integration removed.',
    GITHUB_WEBHOOK_SECRET: 'Removed — optional GitHub webhook integration removed.',
    GITHUB_APP_TOKEN: 'Removed — optional GitHub App integration removed.',
    GITHUB_TOKEN: 'Removed — optional GitHub App integration removed.',
    GITHUB_BASE_BRANCH: 'Removed — unimplemented.',
    GITHUB_BRANCH: 'Removed — unimplemented.',
    OBJECT_STORAGE_ENDPOINT: 'Removed — external S3 storage integration removed.',
    OBJECT_STORAGE_BUCKET: 'Removed — external S3 storage integration removed.',
    OBJECT_STORAGE_REGION: 'Removed — external S3 storage integration removed.',
    OBJECT_STORAGE_ACCESS_KEY_ID: 'Removed — external S3 storage integration removed.',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'Removed — external S3 storage integration removed.',
    DEVELOPER_ADMIN_EMAIL: 'Removed — use /devographics Owner Claim or Firebase custom claims.',
    DEVELOPER_ADMIN_PASSWORD: 'Removed — use /devographics Owner Claim or Firebase custom claims.',
  };

  for (const [obsoleteVar, reason] of Object.entries(removedObsoleteVars)) {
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
    firebaseConfigured:
      firebaseConfigured &&
      !errors.some((e) =>
        ['FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID', 'FIREBASE_DATABASE_URL'].includes(
          e.variable
        )
      ),
    firebaseAdminConfigured:
      firebaseAdminConfigured &&
      !errors.some((e) => e.variable.startsWith('FIREBASE_ADMIN_')) &&
      !warnings.some((w) => w.variable.startsWith('FIREBASE_ADMIN_')),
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
        `See /docs/architecture/ENVIRONMENT_CONFIGURATION.md for the minimal environment variable reference.`
    );
  }
  return result;
}

/**
 * Verifies strict separation between Preview/Staging and Production configurations.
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

  const stgUrl = normalizeUrl(stagingEnv.APP_URL);
  const prdUrl = normalizeUrl(productionEnv.APP_URL);
  if (stgUrl && prdUrl && stgUrl === prdUrl) {
    violations.push({
      variable: 'APP_URL',
      severity: 'ERROR',
      code: 'STAGING_PRODUCTION_ORIGIN_COLLISION',
      message: 'Staging APP_URL must not point to the same origin as Production.',
    });
  }

  for (const secretVar of ['FIREBASE_PROJECT_ID', 'FIREBASE_ADMIN_PROJECT_ID', 'SESSION_SECRET', 'CRON_SECRET'] as const) {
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
