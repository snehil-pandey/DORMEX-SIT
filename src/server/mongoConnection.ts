/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Minimal Server-Side MongoDB Pooled Connection Module.
 *
 * Security & Architectural Invariants:
 * - Reads MONGODB_URI exclusively from server-side `process.env.MONGODB_URI`.
 * - Never exposes the URI, credentials, hostnames, or raw driver messages in
 *   return payloads, logs, or thrown errors.
 * - Maintains a reusable pooled MongoClient singleton across HTTP requests.
 * - Never creates collections, documents, users, or fallback storage.
 */

import crypto from 'crypto';
import { MongoClient } from 'mongodb';

export type MongoErrorCategory =
  | 'MISSING_MONGODB_URI'
  | 'INVALID_CONNECTION_URI'
  | 'AUTHENTICATION_FAILED'
  | 'DNS_SRV_RESOLUTION_FAILED'
  | 'ATLAS_IP_ALLOWLIST_OR_TLS_ALERT'
  | 'TLS_CERTIFICATE_ERROR'
  | 'TLS_HANDSHAKE_ERROR'
  | 'NETWORK_OR_ATLAS_IP_ALLOWLIST'
  | 'SERVER_SELECTION_TIMEOUT'
  | 'UNKNOWN_CONNECTION_ERROR';

export interface MongoDiagnosticResult {
  ok: boolean;
  configured: boolean;
  connected: boolean;
  reusedPooledClient: boolean;
  status: 'CONNECTED' | 'NOT_CONFIGURED' | 'CONNECTION_FAILED';
  errorCategory: MongoErrorCategory | null;
  latencyMs: number | null;
}

let cachedClient: MongoClient | null = null;
let connectPromise: Promise<MongoClient> | null = null;
let activeUriFingerprint: string | null = null;

function isValidMongoConnectionUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    return false;
  }
  if (trimmed.includes('<db_password>') || trimmed.includes('<password>')) {
    return false;
  }
  try {
    const normalized = trimmed
      .replace(/^mongodb\+srv:\/\//, 'https://')
      .replace(/^mongodb:\/\//, 'http://');
    const parsed = new URL(normalized);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function fingerprintUri(uri: string): string {
  return crypto.createHash('sha256').update(uri).digest('hex');
}

function classifyMongoError(err: unknown): MongoErrorCategory {
  if (!err || typeof err !== 'object') {
    return 'UNKNOWN_CONNECTION_ERROR';
  }

  const record = err as {
    code?: number | string;
    codeName?: string;
    name?: string;
    message?: string;
    cause?: unknown;
  };
  const message = String(record.message || '');
  const causeMsg =
    record.cause && typeof record.cause === 'object'
      ? String((record.cause as { message?: string }).message || '')
      : '';
  const combined = `${record.name || ''} ${record.codeName || ''} ${message} ${causeMsg}`;

  if (
    record.code === 18 ||
    record.code === 8000 ||
    record.codeName === 'AuthenticationFailed' ||
    /auth(entication)? failed|bad auth|scram/i.test(combined)
  ) {
    return 'AUTHENTICATION_FAILED';
  }

  if (/querySrv|ENOTFOUND|ESERVFAIL|EAI_AGAIN|ENODATA/i.test(combined)) {
    return 'DNS_SRV_RESOLUTION_FAILED';
  }

  if (/tlsv1 alert internal error|ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR/i.test(combined)) {
    return 'ATLAS_IP_ALLOWLIST_OR_TLS_ALERT';
  }

  if (/certificate|self-signed|CERT_|unable to verify/i.test(combined)) {
    return 'TLS_CERTIFICATE_ERROR';
  }

  if (/tls|ssl|ERR_SSL|alert handshake/i.test(combined)) {
    return 'TLS_HANDSHAKE_ERROR';
  }

  if (
    /whitelist|allowlist|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|MongoNetworkError/i.test(
      combined
    )
  ) {
    return 'NETWORK_OR_ATLAS_IP_ALLOWLIST';
  }

  if (
    record.name === 'MongoServerSelectionError' ||
    /Server selection timed out|ReplicaSetNoPrimary|timed out/i.test(combined)
  ) {
    return 'SERVER_SELECTION_TIMEOUT';
  }

  return 'UNKNOWN_CONNECTION_ERROR';
}

/**
 * Returns the pooled singleton MongoClient connected via `process.env.MONGODB_URI`.
 * Reuses the established client and its internal driver connection pool across requests.
 */
export async function getMongoClient(): Promise<{
  client: MongoClient;
  reusedPooledClient: boolean;
}> {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    throw new Error('MISSING_MONGODB_URI');
  }
  if (!isValidMongoConnectionUri(uri)) {
    throw new Error('INVALID_CONNECTION_URI');
  }

  const nextFingerprint = fingerprintUri(uri);
  if (cachedClient && activeUriFingerprint === nextFingerprint) {
    return { client: cachedClient, reusedPooledClient: true };
  }

  if (cachedClient && activeUriFingerprint !== nextFingerprint) {
    await closeMongoConnection();
  }

  if (!connectPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 5000,
      socketTimeoutMS: 10000,
      retryWrites: true,
      appName: 'dormex-backend',
    });

    connectPromise = client
      .connect()
      .then((connectedClient) => {
        cachedClient = connectedClient;
        activeUriFingerprint = nextFingerprint;
        connectPromise = null;
        return connectedClient;
      })
      .catch(async (err) => {
        connectPromise = null;
        cachedClient = null;
        activeUriFingerprint = null;
        try {
          await client.close();
        } catch {
          // Ignore cleanup errors after failed connection attempt
        }
        throw err;
      });
  }

  const client = await connectPromise;
  return { client, reusedPooledClient: false };
}

/**
 * Safely checks whether MongoDB is reachable using a read-only ping command.
 * Never creates collections/documents/users and never exposes credentials or URIs.
 */
export async function checkMongoConnection(): Promise<MongoDiagnosticResult> {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    return {
      ok: false,
      configured: false,
      connected: false,
      reusedPooledClient: false,
      status: 'NOT_CONFIGURED',
      errorCategory: 'MISSING_MONGODB_URI',
      latencyMs: null,
    };
  }

  if (!isValidMongoConnectionUri(uri)) {
    return {
      ok: false,
      configured: true,
      connected: false,
      reusedPooledClient: false,
      status: 'CONNECTION_FAILED',
      errorCategory: 'INVALID_CONNECTION_URI',
      latencyMs: null,
    };
  }

  const startedAt = Date.now();
  try {
    const { client, reusedPooledClient } = await getMongoClient();
    await client.db().command({ ping: 1 });
    return {
      ok: true,
      configured: true,
      connected: true,
      reusedPooledClient,
      status: 'CONNECTED',
      errorCategory: null,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    // Drop cached client if ping fails so next request can re-establish cleanly
    await closeMongoConnection();
    return {
      ok: false,
      configured: true,
      connected: false,
      reusedPooledClient: false,
      status: 'CONNECTION_FAILED',
      errorCategory: classifyMongoError(err),
      latencyMs: Date.now() - startedAt,
    };
  }
}

/**
 * Cleanly drains and closes the pooled MongoClient on server shutdown.
 */
export async function closeMongoConnection(): Promise<void> {
  const clientToClose = cachedClient;
  cachedClient = null;
  connectPromise = null;
  activeUriFingerprint = null;
  if (clientToClose) {
    try {
      await clientToClose.close();
    } catch {
      // Ignore shutdown close errors
    }
  }
}
