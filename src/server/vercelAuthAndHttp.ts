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

export function getFirebaseAdminEnvConfig(): {
  configured: boolean;
  projectId: string | null;
  clientEmail: string | null;
  privateKey: string | null;
  databaseURL: string | null;
  missingFields: string[];
} {
  const projectId = (process.env.FIREBASE_ADMIN_PROJECT_ID || '').trim() || null;
  const clientEmail = (process.env.FIREBASE_ADMIN_CLIENT_EMAIL || '').trim() || null;
  const rawKey = (process.env.FIREBASE_ADMIN_PRIVATE_KEY || '').trim();
  const privateKey = rawKey ? rawKey.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n') : null;
  const databaseURL = (process.env.FIREBASE_ADMIN_DATABASE_URL || '').trim() || null;

  const missingFields: string[] = [];
  if (!projectId) missingFields.push('FIREBASE_ADMIN_PROJECT_ID');
  if (!clientEmail) missingFields.push('FIREBASE_ADMIN_CLIENT_EMAIL');
  if (!privateKey || !privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    missingFields.push('FIREBASE_ADMIN_PRIVATE_KEY');
  }

  return {
    configured: missingFields.length === 0,
    projectId,
    clientEmail,
    privateKey: missingFields.includes('FIREBASE_ADMIN_PRIVATE_KEY') ? null : privateKey,
    databaseURL,
    missingFields,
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
  const originHeader = String(req.headers.origin || '').trim();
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

  const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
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
  const header = String(req.headers.authorization || '').trim();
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

export function handleServerlessError(res: VercelLikeResponse, err: unknown): void {
  if (err instanceof ServerlessHttpError) {
    sendJson(res, err.status, {
      ok: false,
      error: { code: err.code, message: err.message },
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  console.error('[vercel-api]', message);
  sendJson(res, 500, {
    ok: false,
    error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected server error occurred.' },
  });
}
