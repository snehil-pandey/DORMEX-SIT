/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Security, Origin, Auth & HTTP Helpers for Vercel Serverless Functions (`api/*`).
 *
 * Security Invariants:
 * - Zero dependency on `server.ts` or AI Studio dev server.
 * - Reads Firebase Admin credentials exclusively from split server-only env vars
 *   (`FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`)
 *   to avoid Vercel's 64 KB single-blob environment limit and never leak secrets to `VITE_*`.
 * - Enforces exact Origin allowlisting from `APP_URL` and active request host (never wildcard CORS with credentials).
 * - Uses `crypto.timingSafeEqual` for `CRON_SECRET` verification.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface VercelLikeRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}

export interface VercelLikeResponse extends ServerResponse {
  status?: (code: number) => VercelLikeResponse;
  json?: (payload: unknown) => void;
}

export type ThreeTierCategory = 'PLATFORM_STAFF' | 'OFFICE_PERSONNEL' | 'ORDINARY_USER';

export interface VerifiedActor {
  uid: string;
  email: string | null;
  accountCategory: ThreeTierCategory;
  tenantId: string;
  canonicalRole: string;
  studentId: string | null;
  permissions: string[];
}

export class ServerlessHttpError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly category: string;
  public readonly correlationId?: string;

  constructor(
    code: string,
    message: string,
    status = 400,
    options?: { category?: string; correlationId?: string }
  ) {
    super(message);
    this.name = 'ServerlessHttpError';
    this.code = code;
    this.status = status;
    this.category = options?.category || deriveErrorCategory(code);
    this.correlationId = options?.correlationId;
  }
}

function deriveErrorCategory(code: string): string {
  switch (code) {
    case 'BOOTSTRAP_NOT_CONFIGURED':
      return 'BOOTSTRAP_NOT_CONFIGURED';
    case 'DEVELOPER_OWNER_ALREADY_CLAIMED':
    case 'BOOTSTRAP_ALREADY_CLAIMED':
      return 'BOOTSTRAP_ALREADY_CLAIMED';
    case 'AUTH_REQUIRED':
    case 'FIREBASE_AUTH_REQUIRED':
      return 'AUTH_REQUIRED';
    case 'INVALID_AUTH_TOKEN':
    case 'INVALID_ID_TOKEN':
      return 'INVALID_ID_TOKEN';
    case 'TOKEN_PROJECT_MISMATCH':
      return 'TOKEN_PROJECT_MISMATCH';
    case 'EMAIL_NOT_VERIFIED':
      return 'EMAIL_NOT_VERIFIED';
    case 'OWNER_EMAIL_NOT_AUTHORIZED':
    case 'INVALID_BOOTSTRAP_SECRET':
    case 'FORBIDDEN_TRUST_BOUNDARY':
    case 'UNAUTHORIZED_DEVELOPER':
      return 'UNAUTHORIZED_DEVELOPER';
    case 'FIREBASE_ADMIN_NOT_CONFIGURED':
    case 'FIREBASE_ADMIN_INIT_FAILED':
    case 'FIREBASE_ADMIN_CONFIGURATION_ERROR':
      return 'FIREBASE_ADMIN_CONFIGURATION_ERROR';
    case 'FIREBASE_PROJECT_ID_MISMATCH':
    case 'FIREBASE_PROJECT_MISMATCH':
      return 'FIREBASE_PROJECT_MISMATCH';
    case 'FIRESTORE_PERMISSION_ERROR':
      return 'FIRESTORE_PERMISSION_ERROR';
    case 'CLAIM_CONFLICT':
      return 'CLAIM_CONFLICT';
    case 'INVALID_IDENTITY':
    case 'INVALID_JSON':
    case 'VALIDATION_ERROR':
      return 'VALIDATION_ERROR';
    default:
      return code;
  }
}

export type FirebaseAdminPrivateKeyFormat =
  | 'MISSING'
  | 'MULTILINE_PEM'
  | 'ESCAPED_NEWLINE_PEM'
  | 'JSON_OBJECT'
  | 'WRAPPED_QUOTES'
  | 'TRAILING_COMMA'
  | 'MISSING_NEWLINES'
  | 'MIXED_NEWLINES'
  | 'INVALID_PEM_BOUNDARIES'
  | 'INVALID_PEM_DATA';

export interface FirebaseAdminConfigIssue {
  variable:
    | 'FIREBASE_ADMIN_PROJECT_ID'
    | 'FIREBASE_ADMIN_CLIENT_EMAIL'
    | 'FIREBASE_ADMIN_PRIVATE_KEY'
    | 'FIREBASE_ADMIN_DATABASE_URL';
  code: string;
  message: string;
}

export const DEFAULT_FIRESTORE_DATABASE_ID = '(default)';
export const PRODUCTION_FIREBASE_PROJECT_ID = 'dormex-sit';
export const AISTUDIO_DEV_FIREBASE_PROJECT_ID = 'spheric-freehold-9drm3';
export const AISTUDIO_DEV_FIRESTORE_DATABASE_ID =
  'ai-studio-dormexconfigurab-c97f4991-af8a-43f8-a8d6-39864ec4c929';

export interface FirebaseAdminEnvConfig {
  configured: boolean;
  projectId: string | null;
  firestoreDatabaseId: string;
  clientEmail: string | null;
  privateKey: string | null;
  databaseURL: string | null;
  missingFields: string[];
  privateKeyIssue: string | null;
  privateKeyFormat: FirebaseAdminPrivateKeyFormat;
  databaseURLInvalid: boolean;
  issues: FirebaseAdminConfigIssue[];
}

function hasWrappingQuotes(value: string): boolean {
  return (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  );
}

/**
 * Canonical Firebase Admin PEM private-key normalizer.
 * Converts literal escaped `\n` sequences and CRLF line endings into LF newlines
 * and trims harmless surrounding whitespace without altering cryptographic content.
 */
export function normalizeFirebaseAdminPrivateKey(rawKey: string): string {
  return rawKey
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim();
}

export function validateFirebaseAdminPrivateKey(rawKey: string): {
  privateKey: string | null;
  privateKeyIssue: string | null;
  privateKeyFormat: FirebaseAdminPrivateKeyFormat;
  issue: FirebaseAdminConfigIssue | null;
} {
  const trimmedRaw = rawKey.trim();

  if (!trimmedRaw) {
    return {
      privateKey: null,
      privateKeyIssue: 'MISSING',
      privateKeyFormat: 'MISSING',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'MISSING',
        message: 'FIREBASE_ADMIN_PRIVATE_KEY is not set.',
      },
    };
  }
  if (trimmedRaw.startsWith('{')) {
    return {
      privateKey: null,
      privateKeyIssue: 'JSON_OBJECT_INSTEAD_OF_PEM',
      privateKeyFormat: 'JSON_OBJECT',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'JSON_OBJECT_INSTEAD_OF_PEM',
        message:
          'FIREBASE_ADMIN_PRIVATE_KEY contains a JSON object. Paste only the PEM private_key value (standard PKCS#8 BEGIN/END headers).',
      },
    };
  }
  if (trimmedRaw.endsWith(',')) {
    return {
      privateKey: null,
      privateKeyIssue: 'TRAILING_COMMA',
      privateKeyFormat: 'TRAILING_COMMA',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'TRAILING_COMMA',
        message:
          'Remove the trailing comma copied from JSON at the end of FIREBASE_ADMIN_PRIVATE_KEY.',
      },
    };
  }
  if (hasWrappingQuotes(trimmedRaw)) {
    return {
      privateKey: null,
      privateKeyIssue: 'WRAPPED_IN_QUOTES',
      privateKeyFormat: 'WRAPPED_QUOTES',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'WRAPPED_IN_QUOTES',
        message:
          'Remove surrounding quotes from FIREBASE_ADMIN_PRIVATE_KEY so the value begins directly with the PEM BEGIN header.',
      },
    };
  }

  const hadRealNewlines = rawKey.includes('\n') || rawKey.includes('\r');
  const hadEscapedNewlines = rawKey.includes('\\n');

  if (hadRealNewlines && hadEscapedNewlines) {
    return {
      privateKey: null,
      privateKeyIssue: 'MIXED_NEWLINE_FORMAT',
      privateKeyFormat: 'MIXED_NEWLINES',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'MIXED_NEWLINE_FORMAT',
        message:
          'FIREBASE_ADMIN_PRIVATE_KEY mixes real line breaks with literal \\n text. Re-paste a clean multiline PEM key or a clean escaped-newline PEM key.',
      },
    };
  }

  const normalizedKey = normalizeFirebaseAdminPrivateKey(rawKey);
  if (!normalizedKey.includes('\n') && !normalizedKey.includes('\r')) {
    const hasAnyBegin = /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(normalizedKey);
    const hasAnyEnd = /-----END (?:RSA |EC )?PRIVATE KEY-----/.test(normalizedKey);
    if (hasAnyBegin && hasAnyEnd) {
      return {
        privateKey: null,
        privateKeyIssue: 'MISSING_NEWLINES_IN_PEM',
        privateKeyFormat: 'MISSING_NEWLINES',
        issue: {
          variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
          code: 'MISSING_NEWLINES_IN_PEM',
          message:
            'FIREBASE_ADMIN_PRIVATE_KEY is missing line breaks between PEM header, body, and footer.',
        },
      };
    }
    return {
      privateKey: null,
      privateKeyIssue: 'INVALID_PEM_BOUNDARIES',
      privateKeyFormat: 'INVALID_PEM_BOUNDARIES',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'INVALID_PEM_BOUNDARIES',
        message:
          'FIREBASE_ADMIN_PRIVATE_KEY must begin and end with standard PEM BEGIN and END PRIVATE KEY boundary lines.',
      },
    };
  }

  const hasStrictBegin = /^-----BEGIN (?:RSA |EC )?PRIVATE KEY-----\r?\n/.test(normalizedKey);
  const hasStrictEnd = /\r?\n-----END (?:RSA |EC )?PRIVATE KEY-----$/.test(normalizedKey);

  if (!hasStrictBegin || !hasStrictEnd) {
    return {
      privateKey: null,
      privateKeyIssue: 'INVALID_PEM_BOUNDARIES',
      privateKeyFormat: 'INVALID_PEM_BOUNDARIES',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'INVALID_PEM_BOUNDARIES',
        message:
          'FIREBASE_ADMIN_PRIVATE_KEY must begin and end with standard PEM BEGIN and END PRIVATE KEY boundary lines.',
      },
    };
  }

  // Validate cryptographic integrity without altering internal PEM bytes.
  try {
    crypto.createPrivateKey(normalizedKey);
    return {
      privateKey: normalizedKey,
      privateKeyIssue: null,
      privateKeyFormat: hadEscapedNewlines ? 'ESCAPED_NEWLINE_PEM' : 'MULTILINE_PEM',
      issue: null,
    };
  } catch (err) {
    const errCode =
      err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : 'PARSE_ERROR';
    return {
      privateKey: null,
      privateKeyIssue: `INVALID_PEM_KEY_DATA:${errCode}`,
      privateKeyFormat: 'INVALID_PEM_DATA',
      issue: {
        variable: 'FIREBASE_ADMIN_PRIVATE_KEY',
        code: 'INVALID_PEM_KEY_DATA',
        message: `FIREBASE_ADMIN_PRIVATE_KEY has valid PEM headers but could not be parsed as a private key (${errCode}). Re-copy the full key from the replacement service account file.`,
      },
    };
  }
}

/**
 * Validates split server-only Firebase Admin environment variables, normalizes
 * literal `\n` sequences in FIREBASE_ADMIN_PRIVATE_KEY to real newlines, and
 * never prints or returns credential values.
 */
export function getFirebaseAdminEnvConfig(
  envOverride?: Record<string, string | undefined>
): FirebaseAdminEnvConfig {
  const env = envOverride ?? process.env;
  const issues: FirebaseAdminConfigIssue[] = [];
  const missingFields: string[] = [];

  // 1. FIREBASE_ADMIN_PROJECT_ID
  const rawProjectId = env.FIREBASE_ADMIN_PROJECT_ID ?? '';
  const trimmedProjectId = rawProjectId.trim();
  let projectId: string | null = null;
  if (!trimmedProjectId) {
    missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
    issues.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      code: 'MISSING',
      message: 'FIREBASE_ADMIN_PROJECT_ID is not set.',
    });
  } else if (trimmedProjectId.endsWith(',')) {
    missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
    issues.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      code: 'TRAILING_COMMA',
      message: 'Remove the trailing comma from FIREBASE_ADMIN_PROJECT_ID.',
    });
  } else if (hasWrappingQuotes(trimmedProjectId)) {
    missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
    issues.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      code: 'WRAPPED_IN_QUOTES',
      message: 'Remove surrounding quotes from FIREBASE_ADMIN_PROJECT_ID.',
    });
  } else if (!/^[a-z0-9][a-z0-9-]{3,62}$/.test(trimmedProjectId)) {
    missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
    issues.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      code: 'INVALID_PROJECT_ID_FORMAT',
      message:
        'FIREBASE_ADMIN_PROJECT_ID must be a lowercase Firebase project ID (letters, digits, hyphens; no spaces, URLs, or JSON).',
    });
  } else {
    projectId = trimmedProjectId;
  }

  const isProd = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const isVercel = Boolean((env.VERCEL || env.VERCEL_ENV || '').trim());
  if ((isProd || isVercel) && projectId === AISTUDIO_DEV_FIREBASE_PROJECT_ID) {
    missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
    issues.push({
      variable: 'FIREBASE_ADMIN_PROJECT_ID',
      code: 'AISTUDIO_PROJECT_FORBIDDEN_IN_PROD',
      message:
        'AI Studio testing Firebase project cannot be used in production or Vercel environments.',
    });
    projectId = null;
  }

  // 2. FIREBASE_ADMIN_CLIENT_EMAIL
  const rawClientEmail = env.FIREBASE_ADMIN_CLIENT_EMAIL ?? '';
  const trimmedClientEmail = rawClientEmail.trim();
  let clientEmail: string | null = null;
  if (!trimmedClientEmail) {
    missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
    issues.push({
      variable: 'FIREBASE_ADMIN_CLIENT_EMAIL',
      code: 'MISSING',
      message: 'FIREBASE_ADMIN_CLIENT_EMAIL is not set.',
    });
  } else if (trimmedClientEmail.endsWith(',')) {
    missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
    issues.push({
      variable: 'FIREBASE_ADMIN_CLIENT_EMAIL',
      code: 'TRAILING_COMMA',
      message: 'Remove the trailing comma from FIREBASE_ADMIN_CLIENT_EMAIL.',
    });
  } else if (hasWrappingQuotes(trimmedClientEmail)) {
    missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
    issues.push({
      variable: 'FIREBASE_ADMIN_CLIENT_EMAIL',
      code: 'WRAPPED_IN_QUOTES',
      message: 'Remove surrounding quotes from FIREBASE_ADMIN_CLIENT_EMAIL.',
    });
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedClientEmail)) {
    missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
    issues.push({
      variable: 'FIREBASE_ADMIN_CLIENT_EMAIL',
      code: 'INVALID_EMAIL_FORMAT',
      message: 'FIREBASE_ADMIN_CLIENT_EMAIL must be a valid service-account email address.',
    });
  } else {
    clientEmail = trimmedClientEmail;
  }

  // 3. FIREBASE_ADMIN_PRIVATE_KEY (normalized at the shared loader boundary)
  const keyValidation = validateFirebaseAdminPrivateKey(env.FIREBASE_ADMIN_PRIVATE_KEY ?? '');
  const { privateKey, privateKeyIssue, privateKeyFormat } = keyValidation;
  if (keyValidation.issue) {
    issues.push(keyValidation.issue);
  }
  if (!privateKey) {
    missingFields.push('FIREBASE_ADMIN_PRIVATE_KEY');
  }

  // 4. FIREBASE_ADMIN_DATABASE_URL (optional for Firestore-only routes; validated when set)
  const rawDbUrl = env.FIREBASE_ADMIN_DATABASE_URL ?? '';
  const trimmedDbUrl = rawDbUrl.trim();
  let databaseURL: string | null = null;
  let databaseURLInvalid = false;

  if (trimmedDbUrl) {
    if (trimmedDbUrl.endsWith(',') || hasWrappingQuotes(trimmedDbUrl)) {
      databaseURLInvalid = true;
      issues.push({
        variable: 'FIREBASE_ADMIN_DATABASE_URL',
        code: trimmedDbUrl.endsWith(',') ? 'TRAILING_COMMA' : 'WRAPPED_IN_QUOTES',
        message: 'Remove surrounding quotes or trailing comma from FIREBASE_ADMIN_DATABASE_URL.',
      });
    } else {
      try {
        const parsed = new URL(trimmedDbUrl);
        const allowedProtocol = isProd
          ? parsed.protocol === 'https:'
          : parsed.protocol === 'https:' || parsed.protocol === 'http:';
        if (!allowedProtocol || !parsed.hostname) {
          databaseURLInvalid = true;
          issues.push({
            variable: 'FIREBASE_ADMIN_DATABASE_URL',
            code: 'INVALID_DATABASE_URL',
            message: isProd
              ? 'FIREBASE_ADMIN_DATABASE_URL must be a valid https:// URL in production.'
              : 'FIREBASE_ADMIN_DATABASE_URL must be a valid https:// (or local http://) URL.',
          });
        } else if (
          (isProd || isVercel) &&
          parsed.hostname.toLowerCase().includes(AISTUDIO_DEV_FIREBASE_PROJECT_ID)
        ) {
          databaseURLInvalid = true;
          issues.push({
            variable: 'FIREBASE_ADMIN_DATABASE_URL',
            code: 'AISTUDIO_RTDB_FORBIDDEN_IN_PROD',
            message:
              'AI Studio Realtime Database URL cannot be used in production or Vercel environments.',
          });
        } else {
          databaseURL = trimmedDbUrl;
        }
      } catch {
        databaseURLInvalid = true;
        issues.push({
          variable: 'FIREBASE_ADMIN_DATABASE_URL',
          code: 'INVALID_DATABASE_URL',
          message: 'FIREBASE_ADMIN_DATABASE_URL is not a valid URL.',
        });
      }
    }
  }

  const hasIsolationViolation = issues.some(
    (i) =>
      i.code === 'AISTUDIO_PROJECT_FORBIDDEN_IN_PROD' ||
      i.code === 'AISTUDIO_RTDB_FORBIDDEN_IN_PROD'
  );

  return {
    configured: missingFields.length === 0 && !hasIsolationViolation,
    projectId,
    firestoreDatabaseId: DEFAULT_FIRESTORE_DATABASE_ID,
    clientEmail,
    privateKey,
    databaseURL,
    missingFields,
    privateKeyIssue,
    privateKeyFormat,
    databaseURLInvalid,
    issues,
  };
}

export type FirebaseEnvironmentMode =
  | 'explicit_env'
  | 'aistudio_applet_config'
  | 'unconfigured';

export interface PublicFirebaseWebConfigPayload {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  databaseURL: string;
  firestoreDatabaseId: string;
}

export interface PublicFirebaseWebEnvConfigResult {
  configured: boolean;
  environmentMode: FirebaseEnvironmentMode;
  rtdbConfigured: boolean;
  missingFields: string[];
  projectMismatch: { clientProjectId: string; adminProjectId: string } | null;
  isolationViolation?: string | null;
  config: PublicFirebaseWebConfigPayload | null;
}

const isPlaceholderValue = (v: string): boolean => !v || /^your[-_]/i.test(v);

function loadAiStudioAppletFirebaseConfig(): PublicFirebaseWebConfigPayload | null {
  const candidatePath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  try {
    if (!fs.existsSync(candidatePath)) return null;
    const raw = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as Record<string, unknown>;
    const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
    const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
    const appId = typeof raw.appId === 'string' ? raw.appId.trim() : '';
    const authDomain =
      typeof raw.authDomain === 'string' && raw.authDomain.trim()
        ? raw.authDomain.trim()
        : `${projectId}.firebaseapp.com`;
    const databaseURL = typeof raw.databaseURL === 'string' ? raw.databaseURL.trim() : '';
    const firestoreDatabaseId =
      typeof raw.firestoreDatabaseId === 'string' && raw.firestoreDatabaseId.trim()
        ? raw.firestoreDatabaseId.trim()
        : '(default)';

    if (
      isPlaceholderValue(apiKey) ||
      isPlaceholderValue(projectId) ||
      isPlaceholderValue(appId) ||
      projectId === 'remixed-project-id' ||
      firestoreDatabaseId === 'remixed-firestore-database-id'
    ) {
      return null;
    }

    return {
      apiKey,
      authDomain,
      projectId,
      appId,
      databaseURL,
      firestoreDatabaseId,
    };
  } catch {
    return null;
  }
}

/**
 * Reads public Firebase Web SDK identifiers with strict environment separation:
 * 1. Explicit env vars (`FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`,
 *    optional `FIREBASE_DATABASE_URL`) — always used on Vercel production/preview.
 * 2. Bound AI Studio `firebase-applet-config.json` — ONLY in non-production, non-Vercel
 *    runtimes when no explicit `FIREBASE_*` env vars are set and `envOverride` is omitted.
 *
 * Never falls back between different Firebase projects, never uses `firebase-applet-config.json`
 * in production, and never exposes private keys, service-account emails, or CRON_SECRET.
 */
export function getPublicFirebaseWebEnvConfig(
  envOverride?: Record<string, string | undefined>
): PublicFirebaseWebEnvConfigResult {
  const env = envOverride ?? process.env;
  const apiKey = (env.FIREBASE_API_KEY || '').trim();
  const explicitWebProjectId = (env.FIREBASE_PROJECT_ID || '').trim();
  const explicitAdminProjectId = (env.FIREBASE_ADMIN_PROJECT_ID || '').trim();
  const projectId = explicitWebProjectId || explicitAdminProjectId;
  const appId = (env.FIREBASE_APP_ID || '').trim();
  const databaseURL = (env.FIREBASE_DATABASE_URL || env.FIREBASE_ADMIN_DATABASE_URL || '').trim();
  const isProd = (env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const isVercel = Boolean((env.VERCEL || env.VERCEL_ENV || '').trim());

  // Hard guard: never silently mix distinct client and Admin SDK Firebase projects.
  if (
    !isPlaceholderValue(explicitWebProjectId) &&
    !isPlaceholderValue(explicitAdminProjectId) &&
    explicitWebProjectId !== explicitAdminProjectId
  ) {
    return {
      configured: false,
      environmentMode: 'explicit_env',
      rtdbConfigured: false,
      missingFields: [],
      projectMismatch: {
        clientProjectId: explicitWebProjectId,
        adminProjectId: explicitAdminProjectId,
      },
      config: null,
    };
  }

  const hasAnyExplicitFirebaseEnv = Boolean(
    apiKey || explicitWebProjectId || explicitAdminProjectId || appId || databaseURL
  );

  // AI Studio development binding: ONLY when non-production, non-Vercel, no envOverride,
  // and no explicit FIREBASE_* env vars are overriding the environment.
  if (!envOverride && !isProd && !isVercel && !hasAnyExplicitFirebaseEnv) {
    const appletConfig = loadAiStudioAppletFirebaseConfig();
    if (appletConfig) {
      if (
        appletConfig.projectId === PRODUCTION_FIREBASE_PROJECT_ID ||
        appletConfig.firestoreDatabaseId === DEFAULT_FIRESTORE_DATABASE_ID
      ) {
        return {
          configured: false,
          environmentMode: 'aistudio_applet_config',
          rtdbConfigured: false,
          missingFields: [],
          projectMismatch: null,
          isolationViolation:
            'AI Studio development config must target an isolated named Firestore database, never production.',
          config: null,
        };
      }
      return {
        configured: true,
        environmentMode: 'aistudio_applet_config',
        rtdbConfigured: Boolean(appletConfig.databaseURL),
        missingFields: [],
        projectMismatch: null,
        isolationViolation: null,
        config: appletConfig,
      };
    }
  }

  // Hard guard: production/Vercel must NEVER target AI Studio testing project or RTDB.
  if ((isProd || isVercel) && projectId === AISTUDIO_DEV_FIREBASE_PROJECT_ID) {
    return {
      configured: false,
      environmentMode: 'explicit_env',
      rtdbConfigured: false,
      missingFields: [],
      projectMismatch: null,
      isolationViolation:
        'AI Studio testing Firebase project cannot be used in production or Vercel environments.',
      config: null,
    };
  }
  if (
    (isProd || isVercel) &&
    databaseURL &&
    databaseURL.toLowerCase().includes(AISTUDIO_DEV_FIREBASE_PROJECT_ID)
  ) {
    return {
      configured: false,
      environmentMode: 'explicit_env',
      rtdbConfigured: false,
      missingFields: [],
      projectMismatch: null,
      isolationViolation:
        'AI Studio Realtime Database URL cannot be used in production or Vercel environments.',
      config: null,
    };
  }

  const missingFields: string[] = [];
  if (isPlaceholderValue(apiKey)) missingFields.push('FIREBASE_API_KEY');
  if (isPlaceholderValue(projectId)) missingFields.push('FIREBASE_PROJECT_ID');
  if (isPlaceholderValue(appId)) missingFields.push('FIREBASE_APP_ID');

  if (missingFields.length > 0) {
    return {
      configured: false,
      environmentMode: 'unconfigured',
      rtdbConfigured: false,
      missingFields,
      projectMismatch: null,
      isolationViolation: null,
      config: null,
    };
  }

  return {
    configured: true,
    environmentMode: 'explicit_env',
    rtdbConfigured: Boolean(databaseURL),
    missingFields: [],
    projectMismatch: null,
    isolationViolation: null,
    config: {
      apiKey,
      authDomain: `${projectId}.firebaseapp.com`,
      projectId,
      appId,
      databaseURL,
      firestoreDatabaseId: DEFAULT_FIRESTORE_DATABASE_ID,
    },
  };
}

export function sendJson(
  res: VercelLikeResponse,
  statusCode: number,
  payload: unknown
): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const chain = res.status(statusCode);
    if (typeof chain.json === 'function') {
      chain.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

export function isDeploymentPreviewHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower.endsWith('.vercel.app')) return false;
  const sub = lower.slice(0, -'.vercel.app'.length);
  return /-[a-z0-9]{8,}-/.test(sub);
}

/**
 * Resolves the single canonical public application origin from `APP_URL`.
 * Never derives canonical URLs from `VERCEL_URL`, `VERCEL_BRANCH_URL`, or
 * deployment-specific preview hostnames.
 */
export function resolveCanonicalAppUrl(
  envOverride?: Record<string, string | undefined>
): string | null {
  const env = envOverride ?? process.env;
  const raw = (env.APP_URL || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildCanonicalUrl(
  pathname = '/',
  envOverride?: Record<string, string | undefined>
): string {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const origin = resolveCanonicalAppUrl(envOverride);
  return origin ? `${origin}${normalizedPath}` : normalizedPath;
}

export function buildAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const canonical = resolveCanonicalAppUrl();
  if (canonical) {
    origins.add(canonical.toLowerCase());
  }
  return origins;
}

export function applyCorsAndCheckOrigin(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  options?: { allowServerToServerNoOrigin?: boolean }
): boolean {
  const headers = req.headers || {};
  const originHeader = String(headers.origin || '').trim();
  const allowed = buildAllowedOrigins();

  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, X-Idempotency-Key, X-CSRF-Token'
  );

  if (!originHeader) {
    return options?.allowServerToServerNoOrigin !== false;
  }

  let normalized = '';
  try {
    normalized = new URL(originHeader).origin.toLowerCase();
  } catch {
    return false;
  }

  const requestHost = String(headers['x-forwarded-host'] || headers.host || '').trim();
  const isSameHost =
    Boolean(requestHost) &&
    (normalized === `https://${requestHost.toLowerCase()}` ||
      normalized === `http://${requestHost.toLowerCase()}`);

  if (allowed.has(normalized) || isSameHost) {
    res.setHeader('Access-Control-Allow-Origin', originHeader);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return true;
  }

  return false;
}

export function inspectBearerHeader(req: VercelLikeRequest): {
  token: string | null;
  malformed: boolean;
} {
  const rawHeader = req.headers?.authorization;
  if (rawHeader === undefined || rawHeader === null) {
    return { token: null, malformed: false };
  }
  const header = String(rawHeader).trim();
  if (!header) {
    return { token: null, malformed: false };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match || !match[1]) {
    return { token: null, malformed: true };
  }
  return { token: match[1].trim(), malformed: false };
}

export function extractBearerToken(req: VercelLikeRequest): string | null {
  return inspectBearerHeader(req).token;
}

/**
 * Safely decodes unverified JWT audience/issuer fields strictly for error classification
 * (e.g. distinguishing TOKEN_PROJECT_MISMATCH after verifyIdToken() rejects a token).
 * NEVER use this output for authentication or authorization.
 */
export function extractUnverifiedJwtProjectClaims(
  token: string
): { aud: string | null; iss: string | null } | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const decoded = JSON.parse(
      Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8')
    ) as Record<string, unknown>;
    return {
      aud: typeof decoded.aud === 'string' && decoded.aud.trim() ? decoded.aud.trim() : null,
      iss: typeof decoded.iss === 'string' && decoded.iss.trim() ? decoded.iss.trim() : null,
    };
  } catch {
    return null;
  }
}

export function matchesFirebaseTokenIssuer(iss: string, expectedProjectId: string): boolean {
  try {
    const parsed = new URL(iss);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'securetoken.google.com' &&
      !parsed.port &&
      !parsed.search &&
      !parsed.hash &&
      parsed.pathname === `/${expectedProjectId}`
    );
  } catch {
    return false;
  }
}

export function timingSafeEqualString(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyCronBearer(req: VercelLikeRequest): void {
  const expected = (process.env.CRON_SECRET || '').trim();
  if (expected.length < 16) {
    throw new ServerlessHttpError(
      'CRON_SECRET_NOT_CONFIGURED',
      'CRON_SECRET (>= 16 characters) must be configured in server environment variables.',
      503
    );
  }
  const token = extractBearerToken(req);
  if (!token || !timingSafeEqualString(token, expected)) {
    throw new ServerlessHttpError(
      'UNAUTHORIZED_CRON_REQUEST',
      'Invalid or missing cron bearer authorization.',
      401
    );
  }
}

function safeReadPreparsedBody(req: VercelLikeRequest): unknown {
  try {
    return req.body;
  } catch {
    throw new ServerlessHttpError('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
}

export async function readRawRequestBody(
  req: VercelLikeRequest,
  maxBytes = 1024 * 1024
): Promise<Buffer> {
  const preparsed = safeReadPreparsedBody(req);
  if (Buffer.isBuffer(preparsed)) {
    if (preparsed.length > maxBytes) {
      throw new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    return preparsed;
  }
  if (typeof preparsed === 'string') {
    const buf = Buffer.from(preparsed, 'utf8');
    if (buf.length > maxBytes) {
      throw new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    return buf;
  }
  if (preparsed && typeof preparsed === 'object') {
    const buf = Buffer.from(JSON.stringify(preparsed), 'utf8');
    if (buf.length > maxBytes) {
      throw new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    return buf;
  }

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', (err) => reject(err));
  });
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: VercelLikeRequest,
  maxBytes = 64 * 1024
): Promise<T> {
  const preparsed = safeReadPreparsedBody(req);
  if (preparsed !== undefined) {
    if (preparsed === null || Array.isArray(preparsed)) {
      throw new ServerlessHttpError('INVALID_JSON', 'Request body must be a JSON object.', 400);
    }
    if (typeof preparsed === 'object' && !Buffer.isBuffer(preparsed)) {
      return preparsed as T;
    }
  }
  const raw = await readRawRequestBody(req, maxBytes);
  if (raw.length === 0) return {} as T;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ServerlessHttpError('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ServerlessHttpError('INVALID_JSON', 'Request body must be a JSON object.', 400);
  }
  return parsed as T;
}

export function claimsToActor(decoded: Record<string, unknown>): VerifiedActor {
  const uid = typeof decoded.uid === 'string' ? decoded.uid.trim() : '';
  const accountCategory = decoded.accountCategory;
  const tenantId = typeof decoded.tenantId === 'string' ? decoded.tenantId.trim() : '';
  const canonicalRole =
    typeof decoded.canonicalRole === 'string' ? decoded.canonicalRole.trim() : '';

  if (
    !uid ||
    (accountCategory !== 'PLATFORM_STAFF' &&
      accountCategory !== 'OFFICE_PERSONNEL' &&
      accountCategory !== 'ORDINARY_USER') ||
    !tenantId ||
    !canonicalRole
  ) {
    throw new ServerlessHttpError(
      'MISSING_TRUSTED_CLAIMS',
      'Firebase Auth token lacks required server-minted institutional claims.',
      403
    );
  }

  return {
    uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    accountCategory,
    tenantId,
    canonicalRole,
    studentId: typeof decoded.studentId === 'string' ? decoded.studentId.trim() : null,
    permissions: Array.isArray(decoded.permissions)
      ? decoded.permissions.filter((p): p is string => typeof p === 'string')
      : [],
  };
}

export function describeSafeServerError(err: unknown): {
  name: string;
  code: string | null;
  message: string;
} {
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown; message?: unknown };
    return {
      name: typeof rec.name === 'string' && rec.name ? rec.name : 'Error',
      code:
        typeof rec.code === 'string' || typeof rec.code === 'number'
          ? String(rec.code)
          : null,
      message:
        typeof rec.message === 'string' && rec.message
          ? rec.message.slice(0, 300)
          : 'Unknown error',
    };
  }
  return { name: 'Error', code: null, message: String(err).slice(0, 300) };
}

function redactPotentialSecrets(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PEM]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g, '[REDACTED_JWT]');
}

export function classifyInfrastructureError(
  err: unknown,
  correlationId: string
): ServerlessHttpError | null {
  if (err instanceof ServerlessHttpError) return err;
  const safe = describeSafeServerError(err);
  const codeStr = (safe.code || '').toUpperCase();
  const msg = safe.message;

  if (codeStr === '7' || codeStr === 'PERMISSION_DENIED' || /PERMISSION_DENIED|Missing or insufficient permissions/i.test(msg)) {
    return new ServerlessHttpError(
      'FIRESTORE_PERMISSION_ERROR',
      'Server Firebase service account lacks permission to access Firestore. Grant roles/datastore.user to the service account in Google Cloud IAM.',
      503,
      { category: 'FIRESTORE_PERMISSION_ERROR', correlationId }
    );
  }
  if (
    codeStr === '5' ||
    codeStr === 'NOT_FOUND' ||
    /database \(default\) does not exist|NOT_FOUND.*databases/i.test(msg)
  ) {
    return new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      'Target Firestore database was not found for this Firebase project. Verify the project ID and that Firestore is created.',
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR', correlationId }
    );
  }
  if (codeStr === '10' || codeStr === 'ABORTED' || /too much contention|ABORTED/i.test(msg)) {
    return new ServerlessHttpError(
      'CLAIM_CONFLICT',
      'Concurrent write conflict occurred while processing the request. Please retry.',
      409,
      { category: 'CLAIM_CONFLICT', correlationId }
    );
  }
  if (
    /^AUTH\/(INSUFFICIENT-PERMISSION|INVALID-CREDENTIAL|PROJECT-NOT-FOUND)/i.test(codeStr) ||
    /insufficient permission|credential implementation provided to initializeApp/i.test(msg)
  ) {
    return new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      'Server Firebase service account lacks permission for Firebase Authentication administration. Grant roles/firebaseauth.admin in Google Cloud IAM.',
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR', correlationId }
    );
  }
  if (
    /incorrect ["']?aud["']?|incorrect ["']?iss["']?|wrong audience|wrong issuer/i.test(msg)
  ) {
    return new ServerlessHttpError(
      'TOKEN_PROJECT_MISMATCH',
      'Firebase ID token was issued for a different Firebase project than this server expects.',
      401,
      { category: 'TOKEN_PROJECT_MISMATCH', correlationId }
    );
  }
  if (
    /^AUTH\/(ID-TOKEN-EXPIRED|ID-TOKEN-REVOKED|INVALID-ID-TOKEN|SESSION-COOKIE-EXPIRED|ARGUMENT-ERROR)/i.test(
      codeStr
    ) ||
    /Decoding Firebase ID token failed/i.test(msg)
  ) {
    return new ServerlessHttpError(
      'INVALID_ID_TOKEN',
      'Firebase ID token is invalid, expired, or revoked. Sign in again and retry.',
      401,
      { category: 'INVALID_ID_TOKEN', correlationId }
    );
  }
  if (codeStr === '16' || codeStr === 'UNAUTHENTICATED') {
    return new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      'Server Firebase service account failed authentication. Rotate or verify FIREBASE_ADMIN_PRIVATE_KEY and client email.',
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR', correlationId }
    );
  }
  if (codeStr === '8' || codeStr === 'RESOURCE_EXHAUSTED' || /Quota exceeded/i.test(msg)) {
    return new ServerlessHttpError(
      'QUOTA_EXCEEDED',
      'Firebase quota exceeded for this project. Retry after quota resets.',
      503,
      { category: 'QUOTA_EXCEEDED', correlationId }
    );
  }
  if (codeStr === '9' || codeStr === 'FAILED_PRECONDITION') {
    return new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      'Firestore rejected the operation due to a database precondition or index requirement.',
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR', correlationId }
    );
  }
  if (codeStr === '14' || codeStr === 'UNAVAILABLE' || codeStr === '4' || codeStr === 'DEADLINE_EXCEEDED') {
    return new ServerlessHttpError(
      'SERVICE_UNAVAILABLE',
      'Firebase backend is temporarily unavailable or timed out. Please retry.',
      503,
      { category: 'SERVICE_UNAVAILABLE', correlationId }
    );
  }
  if (codeStr === '3' || codeStr === 'INVALID_ARGUMENT') {
    return new ServerlessHttpError(
      'VALIDATION_ERROR',
      'Firestore rejected an invalid document path or field value.',
      400,
      { category: 'VALIDATION_ERROR', correlationId }
    );
  }
  return null;
}

export function handleServerlessError(res: VercelLikeResponse, err: unknown): void {
  if (err instanceof ServerlessHttpError) {
    const payloadError: Record<string, unknown> = {
      code: err.code,
      category: err.category,
      message: err.message,
    };
    if (err.correlationId) {
      payloadError.correlationId = err.correlationId;
    }
    sendJson(res, err.status, { ok: false, error: payloadError });
    return;
  }

  const correlationId = `req_${crypto.randomBytes(6).toString('hex')}`;
  const safe = describeSafeServerError(err);
  const stack =
    err instanceof Error && typeof err.stack === 'string'
      ? redactPotentialSecrets(err.stack).slice(0, 2000)
      : undefined;

  console.error('[vercel-api]', {
    correlationId,
    name: safe.name,
    code: safe.code || null,
    message: redactPotentialSecrets(safe.message),
    ...(stack ? { stack } : {}),
  });

  const classified = classifyInfrastructureError(err, correlationId);
  if (classified) {
    sendJson(res, classified.status, {
      ok: false,
      error: {
        code: classified.code,
        category: classified.category,
        message: classified.message,
        correlationId,
      },
    });
    return;
  }

  sendJson(res, 500, {
    ok: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      category: 'INTERNAL_SERVER_ERROR',
      message: `An unexpected server error occurred. Reference ID: ${correlationId}.`,
      correlationId,
    },
  });
}
