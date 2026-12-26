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

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'ServerlessHttpError';
    this.code = code;
    this.status = status;
  }
}

function stripWrappingQuotes(value: string): string {
  let cleaned = value.trim();
  if (cleaned.endsWith(',')) {
    cleaned = cleaned.slice(0, -1).trim();
  }
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function getFirebaseAdminEnvConfig(): {
  configured: boolean;
  projectId: string | null;
  clientEmail: string | null;
  privateKey: string | null;
  databaseURL: string | null;
  missingFields: string[];
  privateKeyIssue: string | null;
  databaseURLInvalid: boolean;
} {
  const projectId = stripWrappingQuotes(process.env.FIREBASE_ADMIN_PROJECT_ID || '') || null;
  const clientEmail = stripWrappingQuotes(process.env.FIREBASE_ADMIN_CLIENT_EMAIL || '') || null;
  const rawKey = stripWrappingQuotes(process.env.FIREBASE_ADMIN_PRIVATE_KEY || '');
  const normalizedKey = rawKey
    ? rawKey
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\\\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .trim()
    : null;

  let privateKey: string | null = null;
  let privateKeyIssue: string | null = null;
  if (!normalizedKey) {
    privateKeyIssue = 'MISSING';
  } else if (normalizedKey.startsWith('{')) {
    privateKeyIssue = 'JSON_OBJECT_INSTEAD_OF_PEM';
  } else if (
    !normalizedKey.includes('-----BEGIN') ||
    !normalizedKey.includes('-----END') ||
    !normalizedKey.includes('PRIVATE KEY')
  ) {
    privateKeyIssue = 'INVALID_PEM_BOUNDARIES';
  } else {
    privateKey = normalizedKey;
  }

  const rawDbUrl = stripWrappingQuotes(process.env.FIREBASE_ADMIN_DATABASE_URL || '');
  const databaseURLInvalid =
    Boolean(rawDbUrl) && !/^https?:\/\/\S+$/i.test(rawDbUrl);
  const databaseURL = rawDbUrl && !databaseURLInvalid ? rawDbUrl : null;

  const missingFields: string[] = [];
  if (!projectId) missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
  if (!clientEmail) missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
  if (!privateKey) missingFields.push('FIREBASE_ADMIN_PRIVATE_KEY');

  return {
    configured: missingFields.length === 0,
    projectId,
    clientEmail,
    privateKey,
    databaseURL,
    missingFields,
    privateKeyIssue,
    databaseURLInvalid,
  };
}

/**
 * Reads public Firebase Web SDK identifiers strictly from server-side non-VITE_*
 * environment variables so zero VITE_* variables are required in Vercel or builds.
 * Never returns private keys, service-account emails, or CRON_SECRET.
 */
export function getPublicFirebaseWebEnvConfig(
  envOverride?: Record<string, string | undefined>
): {
  configured: boolean;
  useEmulators: boolean;
  emulatorHost: string;
  missingFields: string[];
  config: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    appId: string;
    databaseURL: string;
  } | null;
} {
  const apiKey = (
    (envOverride ? envOverride.FIREBASE_API_KEY : process.env.FIREBASE_API_KEY) || ''
  ).trim();
  const projectId = (
    (envOverride
      ? envOverride.FIREBASE_PROJECT_ID || envOverride.FIREBASE_ADMIN_PROJECT_ID
      : process.env.FIREBASE_PROJECT_ID || process.env.FIREBASE_ADMIN_PROJECT_ID) || ''
  ).trim();
  const appId = (
    (envOverride ? envOverride.FIREBASE_APP_ID : process.env.FIREBASE_APP_ID) || ''
  ).trim();
  const databaseURL = (
    (envOverride
      ? envOverride.FIREBASE_DATABASE_URL || envOverride.FIREBASE_ADMIN_DATABASE_URL
      : process.env.FIREBASE_DATABASE_URL || process.env.FIREBASE_ADMIN_DATABASE_URL) || ''
  ).trim();
  const isProd =
    ((envOverride ? envOverride.NODE_ENV : process.env.NODE_ENV) || '')
      .trim()
      .toLowerCase() === 'production';
  const useEmulators =
    !isProd &&
    ((envOverride ? envOverride.USE_FIREBASE_EMULATORS : process.env.USE_FIREBASE_EMULATORS) || '')
      .trim()
      .toLowerCase() === 'true';
  const emulatorHost =
    ((envOverride ? envOverride.FIREBASE_EMULATOR_HOST : process.env.FIREBASE_EMULATOR_HOST) || '')
      .trim() || '127.0.0.1';

  const isPlaceholder = (v: string) => !v || /^your[-_]/i.test(v);

  if (useEmulators && !isPlaceholder(projectId)) {
    return {
      configured: true,
      useEmulators: true,
      emulatorHost,
      missingFields: [],
      config: {
        apiKey: apiKey || 'demo-emulator-api-key',
        authDomain: `${projectId}.firebaseapp.com`,
        projectId,
        appId: appId || `1:000000000000:web:${projectId}`,
        databaseURL: databaseURL || `http://${emulatorHost}:9000?ns=${projectId}-default-rtdb`,
      },
    };
  }

  const missingFields: string[] = [];
  if (isPlaceholder(apiKey)) missingFields.push('FIREBASE_API_KEY');
  if (isPlaceholder(projectId)) missingFields.push('FIREBASE_PROJECT_ID');
  if (isPlaceholder(appId)) missingFields.push('FIREBASE_APP_ID');

  if (missingFields.length > 0) {
    return {
      configured: false,
      useEmulators: false,
      emulatorHost,
      missingFields,
      config: null,
    };
  }

  return {
    configured: true,
    useEmulators: false,
    emulatorHost,
    missingFields: [],
    config: {
      apiKey,
      authDomain: `${projectId}.firebaseapp.com`,
      projectId,
      appId,
      databaseURL,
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

export function buildAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const raw = (process.env.APP_URL || '').trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entry
    }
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

export function extractBearerToken(req: VercelLikeRequest): string | null {
  const header = String(req.headers?.authorization || '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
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

export async function readRawRequestBody(
  req: VercelLikeRequest,
  maxBytes = 1024 * 1024
): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) {
      throw new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    return req.body;
  }
  if (typeof req.body === 'string') {
    const buf = Buffer.from(req.body, 'utf8');
    if (buf.length > maxBytes) {
      throw new ServerlessHttpError('PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    return buf;
  }
  if (req.body && typeof req.body === 'object') {
    const buf = Buffer.from(JSON.stringify(req.body), 'utf8');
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
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as T;
  }
  const raw = await readRawRequestBody(req, maxBytes);
  if (raw.length === 0) return {} as T;
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    throw new ServerlessHttpError('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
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

export function handleServerlessError(res: VercelLikeResponse, err: unknown): void {
  if (err instanceof ServerlessHttpError) {
    sendJson(res, err.status, {
      ok: false,
      error: { code: err.code, message: err.message },
    });
    return;
  }
  const safe = describeSafeServerError(err);
  console.error('[vercel-api]', safe.name, safe.code || '', safe.message);
  sendJson(res, 500, {
    ok: false,
    error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected server error occurred.' },
  });
}
