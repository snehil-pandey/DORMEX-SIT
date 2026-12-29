/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative Firebase Admin Firestore Transaction Engine for Vercel Serverless Functions.
 *
 * Non-Negotiable Invariants Enforced Inside Every ACID Firestore Transaction:
 * 1. Maximum cycle capacity: 20 = 15 Standard (75%) + 5 Reserved Priority (25%).
 * 2. Standard admissions may NEVER consume protected priority places while `priorityWindowOpen === true`.
 * 3. Closing the priority window releases ONLY unused reserved priority places without exceeding 20.
 * 4. Lazy atomic turn expiration runs inside every join/claim/advance call so expired turns are
 *    reclaimed deterministically even under Vercel Hobby's daily cron ceiling.
 * 5. Zero client authority: seat claims, waiting-room ordering, penalties, custom claims, and
 *    hash-chained audit events execute strictly inside server-side Admin SDK transactions.
 * 6. Zero dependency on `server.ts`, AI Studio dev server, MongoDB, or `local_transactional`.
 */

import crypto from 'node:crypto';
import {
  AISTUDIO_DEV_FIRESTORE_DATABASE_ID,
  classifyInfrastructureError,
  DEFAULT_FIRESTORE_DATABASE_ID,
  describeSafeServerError,
  extractUnverifiedJwtProjectClaims,
  getFirebaseAdminEnvConfig,
  matchesFirebaseTokenIssuer,
  ServerlessHttpError,
  claimsToActor,
  type ThreeTierCategory,
  type VerifiedActor,
} from './vercelAuthAndHttp.js';

export type DocRecord = Record<string, unknown>;

export interface FirestoreQueryFilter {
  field: string;
  op: '==' | '<=' | '<' | '>=' | '>';
  value: unknown;
}

export interface FirestoreTx {
  get(docPath: string): Promise<DocRecord | null>;
  list(collectionPath: string, filters?: FirestoreQueryFilter[]): Promise<Array<{ id: string; data: DocRecord }>>;
  set(docPath: string, data: DocRecord): void;
  update(docPath: string, patch: DocRecord): void;
  delete(docPath: string): void;
}

export interface TransactionalStore {
  runTransaction<T>(fn: (tx: FirestoreTx) => Promise<T>): Promise<T>;
  mirrorLiveState?(paths: Record<string, DocRecord | null>): Promise<void>;
  listBounded?(
    collectionPath: string,
    limitCount: number,
    filters?: FirestoreQueryFilter[]
  ): Promise<Array<{ id: string; data: DocRecord }>>;
  countDocuments?(collectionPath: string): Promise<number>;
}

export interface AdminAuthAdapter {
  verifyIdToken(idToken: string, checkRevoked?: boolean): Promise<Record<string, unknown>>;
  setCustomUserClaims(uid: string, claims: Record<string, unknown>): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
  createSessionCookie?(idToken: string, options: { expiresIn: number }): Promise<string>;
  verifySessionCookie?(sessionCookie: string, checkRevoked?: boolean): Promise<Record<string, unknown>>;
}

export interface AllocationPoolDoc {
  id: string;
  tenantId: string;
  cycleId: string;
  poolCode: 'GENERAL' | 'MERIT';
  maxTotalAdmissions: number;
  standardCapBeforeRelease: number;
  reservedPriorityPlaces: number;
  admittedStandardCount: number;
  admittedPriorityCount: number;
  totalAdmittedCount: number;
  priorityWindowOpen: boolean;
  activeTurnStudentId: string | null;
  activeTurnEntryId: string | null;
  turnExpiresAt: string | null;
  turnDurationSeconds: number;
  updatedAt: number;
}

export interface WaitingRoomDoc {
  id: string;
  tenantId: string;
  cycleId: string;
  poolId: string;
  poolCode: 'GENERAL' | 'MERIT';
  studentId: string;
  quotaCategory: 'STANDARD' | 'PRIORITY';
  priorityRank: number;
  status: 'WAITING' | 'ACTIVE_TURN' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED' | 'PENALIZED';
  joinedAt: string;
  joinedSeq: number;
  activatedAt: string | null;
  turnExpiresAt: string | null;
  confirmedSeatId: string | null;
  idempotencyKey: string | null;
}

const DEFAULT_TURN_DURATION_SECONDS = 300;
const ALLOWED_OFFICE_ROLES = new Set([
  'CHIEF_WARDEN',
  'WARDEN',
  'DEPUTY_WARDEN',
  'HOSTEL_OFFICE',
]);
const ALLOWED_PLATFORM_ROLES = new Set([
  'PLATFORM_OWNER',
  'PLATFORM_ADMIN',
  'PLATFORM_APPROVER',
  'PLATFORM_OPERATOR',
  'PLATFORM_AUDITOR',
]);

export type FirebaseAdminInitStage =
  | 'ENV_VALIDATION'
  | 'SDK_IMPORT'
  | 'CERT_PARSE'
  | 'APP_INIT'
  | 'FIRESTORE_INIT'
  | 'AUTH_INIT'
  | 'RTDB_INIT';

interface CachedAdminBundle {
  projectId: string;
  firestoreDatabaseId: string;
  store: TransactionalStore;
  auth: AdminAuthAdapter;
}

let cachedAdminBundle: CachedAdminBundle | null = null;
let pendingAdminInit: Promise<CachedAdminBundle> | null = null;

/**
 * Resets cached Firebase Admin singleton references. Intended exclusively for isolated unit tests.
 */
export function resetFirebaseAdminCacheForTests(): void {
  cachedAdminBundle = null;
  pendingAdminInit = null;
}

function logAndThrowStageError(stage: FirebaseAdminInitStage, err: unknown): never {
  if (err instanceof ServerlessHttpError) throw err;
  const safe = describeSafeServerError(err);
  console.error('[firebase-admin]', {
    stage,
    name: safe.name,
    code: safe.code,
    message: safe.message,
  });
  const codeTag = safe.code ? ` (${safe.code})` : '';
  throw new ServerlessHttpError(
    'FIREBASE_ADMIN_INIT_FAILED',
    `Firebase Admin initialization failed at stage ${stage}${codeTag}. Check FIREBASE_ADMIN_* formatting and Vercel runtime logs.`,
    503
  );
}

function applyOp(actual: unknown, op: FirestoreQueryFilter['op'], expected: unknown): boolean {
  if (op === '==') return actual === expected;
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (op === '<=') return actual <= expected;
    if (op === '<') return actual < expected;
    if (op === '>=') return actual >= expected;
    if (op === '>') return actual > expected;
  }
  if (typeof actual === 'string' && typeof expected === 'string') {
    if (op === '<=') return actual <= expected;
    if (op === '<') return actual < expected;
    if (op === '>=') return actual >= expected;
    if (op === '>') return actual > expected;
  }
  return false;
}

/**
 * Lazily initializes the official Firebase Admin SDK from split server-only env vars.
 * Uses an in-flight singleton promise so concurrent serverless requests never race initializeApp(),
 * reuses an existing [DEFAULT] app only when its projectId matches, and reports the exact failed
 * initialization stage without exposing credentials.
 */
export async function getFirebaseAdminRuntime(
  envOverride?: Record<string, string | undefined>
): Promise<{
  store: TransactionalStore;
  auth: AdminAuthAdapter;
}> {
  const cfg = getFirebaseAdminEnvConfig(envOverride);
  if (!cfg.configured || !cfg.projectId || !cfg.clientEmail || !cfg.privateKey) {
    const issueSummary = cfg.issues
      .filter((i) => i.variable !== 'FIREBASE_ADMIN_DATABASE_URL')
      .map((i) => `${i.variable} (${i.code})`)
      .join(', ');
    console.error('[firebase-admin]', {
      stage: 'ENV_VALIDATION',
      issues: cfg.issues.map((i) => ({ variable: i.variable, code: i.code })),
    });
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_NOT_CONFIGURED',
      `Server-side Firebase Admin configuration invalid or missing: ${issueSummary || cfg.missingFields.join(', ')}.`,
      503
    );
  }

  const effectiveEnv = envOverride ?? process.env;
  const explicitWebProjectId = (effectiveEnv.FIREBASE_PROJECT_ID || '').trim();
  if (explicitWebProjectId && explicitWebProjectId !== cfg.projectId) {
    console.error('[firebase-admin]', {
      stage: 'ENV_VALIDATION',
      code: 'FIREBASE_PROJECT_ID_MISMATCH',
      message: 'FIREBASE_PROJECT_ID does not match FIREBASE_ADMIN_PROJECT_ID.',
    });
    throw new ServerlessHttpError(
      'FIREBASE_PROJECT_ID_MISMATCH',
      'Client FIREBASE_PROJECT_ID and server FIREBASE_ADMIN_PROJECT_ID must match.',
      503
    );
  }

  const targetDatabaseId = (cfg.firestoreDatabaseId || DEFAULT_FIRESTORE_DATABASE_ID).trim();
  if (targetDatabaseId === AISTUDIO_DEV_FIRESTORE_DATABASE_ID) {
    throw new ServerlessHttpError(
      'FIREBASE_ENVIRONMENT_ISOLATION_VIOLATION',
      'Server-side Firebase Admin must not target the AI Studio named testing database.',
      503
    );
  }

  if (
    cachedAdminBundle &&
    cachedAdminBundle.projectId === cfg.projectId &&
    cachedAdminBundle.firestoreDatabaseId === targetDatabaseId
  ) {
    return { store: cachedAdminBundle.store, auth: cachedAdminBundle.auth };
  }

  if (pendingAdminInit) {
    const resolved = await pendingAdminInit;
    if (
      resolved.projectId !== cfg.projectId ||
      resolved.firestoreDatabaseId !== targetDatabaseId
    ) {
      throw new ServerlessHttpError(
        'FIREBASE_ADMIN_INIT_FAILED',
        'Firebase Admin initialization failed at stage APP_INIT (PROJECT_OR_DB_MISMATCH): active singleton targets a different project or Firestore database.',
        503
      );
    }
    return { store: resolved.store, auth: resolved.auth };
  }

  const targetProjectId = cfg.projectId;
  const targetClientEmail = cfg.clientEmail;
  const targetPrivateKey = cfg.privateKey;
  const targetDatabaseURL = cfg.databaseURL;

  const initPromise = (async (): Promise<CachedAdminBundle> => {
    let appModule: typeof import('firebase-admin/app');
    let firestoreModule: typeof import('firebase-admin/firestore');
    let authModule: typeof import('firebase-admin/auth');

    // Stage 1: Dynamic SDK imports
    try {
      [appModule, firestoreModule, authModule] = await Promise.all([
        import('firebase-admin/app'),
        import('firebase-admin/firestore'),
        import('firebase-admin/auth'),
      ]);
    } catch (err) {
      logAndThrowStageError('SDK_IMPORT', err);
    }

    const { initializeApp, getApps, cert } = appModule;
    const { getFirestore } = firestoreModule;
    const { getAuth } = authModule;

    // Stage 2: Reuse existing [DEFAULT] app safely or parse cert() & initializeApp()
    const defaultApp = getApps().find((a) => a.name === '[DEFAULT]');
    let app: ReturnType<typeof initializeApp>;

    if (defaultApp) {
      const existingProjectId =
        defaultApp.options && typeof defaultApp.options.projectId === 'string'
          ? defaultApp.options.projectId.trim()
          : '';
      if (existingProjectId && existingProjectId !== targetProjectId) {
        console.error('[firebase-admin]', {
          stage: 'APP_INIT',
          code: 'PROJECT_ID_MISMATCH',
          message: 'Existing [DEFAULT] Firebase app projectId does not match FIREBASE_ADMIN_PROJECT_ID.',
        });
        throw new ServerlessHttpError(
          'FIREBASE_ADMIN_INIT_FAILED',
          'Firebase Admin initialization failed at stage APP_INIT (PROJECT_ID_MISMATCH): existing default app targets a different project.',
          503
        );
      }
      app = defaultApp;
    } else {
      let credential: ReturnType<typeof cert>;
      try {
        // targetPrivateKey is the normalized, validated PEM returned by getFirebaseAdminEnvConfig()
        credential = cert({
          projectId: targetProjectId,
          clientEmail: targetClientEmail,
          privateKey: targetPrivateKey,
        });
      } catch (err) {
        logAndThrowStageError('CERT_PARSE', err);
      }

      try {
        app = initializeApp({
          credential,
          projectId: targetProjectId,
          databaseURL: targetDatabaseURL || undefined,
        });
      } catch (err) {
        logAndThrowStageError('APP_INIT', err);
      }
    }

    // Stage 3: Firestore initialization (explicit database ID — never implicit default)
    let db: ReturnType<typeof getFirestore>;
    try {
      db = getFirestore(app, targetDatabaseId);
    } catch (err) {
      logAndThrowStageError('FIRESTORE_INIT', err);
    }

    // Stage 4: Auth initialization
    let adminAuth: ReturnType<typeof getAuth>;
    try {
      adminAuth = getAuth(app);
    } catch (err) {
      logAndThrowStageError('AUTH_INIT', err);
    }

    // Stage 5: Optional RTDB mirror initialization (isolated; never blocks Firestore)
    interface RtdbRef {
      set: (v: unknown) => Promise<void>;
      remove: () => Promise<void>;
    }
    interface RtdbMirror {
      ref: (p: string) => RtdbRef;
    }
    let rtdb: RtdbMirror | null = null;
    if (targetDatabaseURL) {
      try {
        rtdb = (await import('firebase-admin/database')).getDatabase(app) as unknown as RtdbMirror;
      } catch (rtdbErr) {
        const safe = describeSafeServerError(rtdbErr);
        console.warn('[firebase-admin]', {
          stage: 'RTDB_INIT',
          name: safe.name,
          code: safe.code,
          message: safe.message,
        });
        rtdb = null;
      }
    }

    const store: TransactionalStore = {
      async runTransaction<T>(fn: (tx: FirestoreTx) => Promise<T>): Promise<T> {
        return await db.runTransaction(async (rawTx) => {
          const readCache = new Map<string, DocRecord | null>();
          type PendingWrite =
            | { op: 'set'; data: DocRecord }
            | { op: 'update'; patch: DocRecord }
            | { op: 'delete' };
          const pendingWrites = new Map<string, PendingWrite>();

          const readFromRaw = async (docPath: string): Promise<DocRecord | null> => {
            if (readCache.has(docPath)) {
              const cached = readCache.get(docPath) ?? null;
              return cached ? structuredClone(cached) : null;
            }
            const snap = await rawTx.get(db.doc(docPath));
            const data = snap.exists ? (snap.data() as DocRecord) : null;
            readCache.set(docPath, data ? structuredClone(data) : null);
            return data ? structuredClone(data) : null;
          };

          const tx: FirestoreTx = {
            async get(docPath: string) {
              const pending = pendingWrites.get(docPath);
              if (pending) {
                if (pending.op === 'delete') return null;
                if (pending.op === 'set') return structuredClone(pending.data);
                const base = await readFromRaw(docPath);
                if (!base) return null;
                return { ...base, ...structuredClone(pending.patch) };
              }
              return await readFromRaw(docPath);
            },
            async list(collectionPath: string, filters: FirestoreQueryFilter[] = []) {
              let ref: FirebaseFirestore.Query = db.collection(collectionPath);
              for (const f of filters) {
                ref = ref.where(f.field, f.op, f.value);
              }
              const snap = await rawTx.get(ref);
              const prefix = collectionPath.endsWith('/') ? collectionPath : `${collectionPath}/`;
              const byId = new Map<string, DocRecord>();
              for (const d of snap.docs) {
                const data = d.data() as DocRecord;
                readCache.set(`${prefix}${d.id}`, structuredClone(data));
                byId.set(d.id, structuredClone(data));
              }
              // Overlay any staged writes targeting direct children of collectionPath
              for (const [docPath, pending] of pendingWrites.entries()) {
                if (!docPath.startsWith(prefix)) continue;
                const rest = docPath.slice(prefix.length);
                if (!rest || rest.includes('/')) continue;
                if (pending.op === 'delete') {
                  byId.delete(rest);
                } else if (pending.op === 'set') {
                  if (filters.every((f) => applyOp(pending.data[f.field], f.op, f.value))) {
                    byId.set(rest, structuredClone(pending.data));
                  } else {
                    byId.delete(rest);
                  }
                } else {
                  const base = byId.get(rest) ?? (await readFromRaw(docPath));
                  if (!base) {
                    byId.delete(rest);
                    continue;
                  }
                  const merged = { ...base, ...structuredClone(pending.patch) };
                  if (filters.every((f) => applyOp(merged[f.field], f.op, f.value))) {
                    byId.set(rest, merged);
                  } else {
                    byId.delete(rest);
                  }
                }
              }
              return Array.from(byId.entries()).map(([id, data]) => ({ id, data }));
            },
            set(docPath: string, data: DocRecord) {
              pendingWrites.set(docPath, { op: 'set', data: structuredClone(data) });
            },
            update(docPath: string, patch: DocRecord) {
              const prev = pendingWrites.get(docPath);
              const clonedPatch = structuredClone(patch);
              if (prev?.op === 'set') {
                pendingWrites.set(docPath, { op: 'set', data: { ...prev.data, ...clonedPatch } });
              } else if (prev?.op === 'update') {
                pendingWrites.set(docPath, { op: 'update', patch: { ...prev.patch, ...clonedPatch } });
              } else {
                pendingWrites.set(docPath, { op: 'update', patch: clonedPatch });
              }
            },
            delete(docPath: string) {
              pendingWrites.set(docPath, { op: 'delete' });
            },
          };

          // Execute all business logic & reads first; commit writes strictly after all reads finish
          const result = await fn(tx);
          for (const [docPath, pending] of pendingWrites.entries()) {
            const ref = db.doc(docPath);
            if (pending.op === 'set') {
              rawTx.set(ref, pending.data);
            } else if (pending.op === 'update') {
              rawTx.update(ref, pending.patch);
            } else {
              rawTx.delete(ref);
            }
          }
          return result;
        });
      },
      async mirrorLiveState(paths: Record<string, DocRecord | null>) {
        const rtdbMirror = rtdb;
        if (!rtdbMirror) return;
        await Promise.all(
          Object.entries(paths).map(async ([p, value]) => {
            try {
              if (value === null) {
                await rtdbMirror.ref(p).remove();
              } else {
                await rtdbMirror.ref(p).set(value);
              }
            } catch (err) {
              const safe = describeSafeServerError(err);
              console.warn('[rtdb-mirror]', p, safe.code || safe.name, safe.message);
            }
          })
        );
      },
      async listBounded(
        collectionPath: string,
        limitCount: number,
        filters: FirestoreQueryFilter[] = []
      ) {
        const safeLimit = Math.min(100, Math.max(1, Math.floor(limitCount || 20)));
        let ref: FirebaseFirestore.Query = db.collection(collectionPath);
        for (const f of filters) {
          ref = ref.where(f.field, f.op, f.value);
        }
        const snap = await ref.limit(safeLimit).get();
        return snap.docs.map((d) => ({ id: d.id, data: d.data() as DocRecord }));
      },
      async countDocuments(collectionPath: string) {
        const agg = await db.collection(collectionPath).count().get();
        return Number(agg.data().count || 0);
      },
    };

    const auth: AdminAuthAdapter = {
      verifyIdToken: async (idToken: string, checkRevoked = true) =>
        (await adminAuth.verifyIdToken(idToken, checkRevoked)) as unknown as Record<string, unknown>,
      setCustomUserClaims: async (uid: string, claims: Record<string, unknown>) => {
        await adminAuth.setCustomUserClaims(uid, claims);
      },
      revokeRefreshTokens: async (uid: string) => {
        await adminAuth.revokeRefreshTokens(uid);
      },
      createSessionCookie: async (idToken: string, options: { expiresIn: number }) =>
        await adminAuth.createSessionCookie(idToken, options),
      verifySessionCookie: async (sessionCookie: string, checkRevoked = true) =>
        (await adminAuth.verifySessionCookie(sessionCookie, checkRevoked)) as unknown as Record<
          string,
          unknown
        >,
    };

    return {
      projectId: targetProjectId,
      firestoreDatabaseId: targetDatabaseId,
      store,
      auth,
    };
  })();

  pendingAdminInit = initPromise;
  try {
    const bundle = await initPromise;
    cachedAdminBundle = bundle;
    return { store: bundle.store, auth: bundle.auth };
  } finally {
    pendingAdminInit = null;
  }
}

export async function authenticateBearerActor(
  auth: AdminAuthAdapter,
  token: string | null
): Promise<VerifiedActor> {
  if (!token) {
    throw new ServerlessHttpError('UNAUTHENTICATED', 'Missing Firebase ID Bearer token.', 401);
  }
  let decoded: Record<string, unknown>;
  try {
    decoded = await auth.verifyIdToken(token, true);
  } catch {
    throw new ServerlessHttpError('INVALID_ID_TOKEN', 'Firebase ID token is invalid, expired, or revoked.', 401);
  }
  return claimsToActor(decoded);
}

function assertStaffInTenant(actor: VerifiedActor, tenantId: string, chiefOnly = false): void {
  if (actor.accountCategory === 'PLATFORM_STAFF') return;
  if (actor.tenantId !== tenantId) {
    throw new ServerlessHttpError(
      'CROSS_TENANT_FORBIDDEN',
      'Actor cannot access or mutate another institution.',
      403
    );
  }
  if (actor.accountCategory !== 'OFFICE_PERSONNEL') {
    throw new ServerlessHttpError(
      'INSUFFICIENT_PRIVILEGE',
      'Ordinary users cannot perform administrative operations.',
      403
    );
  }
  if (chiefOnly && actor.canonicalRole !== 'CHIEF_WARDEN') {
    throw new ServerlessHttpError(
      'CHIEF_WARDEN_REQUIRED',
      'This action requires Chief Warden or Platform Staff authorization.',
      403
    );
  }
  if (!ALLOWED_OFFICE_ROLES.has(actor.canonicalRole)) {
    throw new ServerlessHttpError(
      'INSUFFICIENT_PRIVILEGE',
      `Role '${actor.canonicalRole}' is not authorized for administrative allocation actions.`,
      403
    );
  }
}

function assertStudentSelfOrStaff(
  actor: VerifiedActor,
  tenantId: string,
  studentId: string
): void {
  if (actor.accountCategory === 'PLATFORM_STAFF') return;
  if (actor.tenantId !== tenantId) {
    throw new ServerlessHttpError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant access denied.', 403);
  }
  if (actor.accountCategory === 'OFFICE_PERSONNEL' && ALLOWED_OFFICE_ROLES.has(actor.canonicalRole)) {
    return;
  }
  if (actor.accountCategory === 'ORDINARY_USER' && actor.studentId === studentId) {
    return;
  }
  throw new ServerlessHttpError(
    'FORBIDDEN_STUDENT_SCOPE',
    'Students may only act on their own allocation record.',
    403
  );
}

function canQuotaClaimSeat(pool: AllocationPoolDoc, quota: 'STANDARD' | 'PRIORITY'): boolean {
  if (pool.totalAdmittedCount >= pool.maxTotalAdmissions) return false;
  if (!pool.priorityWindowOpen) return true;
  if (quota === 'PRIORITY') {
    return pool.admittedPriorityCount < pool.reservedPriorityPlaces;
  }
  return pool.admittedStandardCount < pool.standardCapBeforeRelease;
}

function sortWaitingEntries(entries: WaitingRoomDoc[]): WaitingRoomDoc[] {
  return [...entries].sort((a, b) => {
    // Priority window active: PRIORITY candidates ahead of STANDARD; otherwise pure rank/arrival order
    if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
    if (a.joinedSeq !== b.joinedSeq) return a.joinedSeq - b.joinedSeq;
    return a.joinedAt.localeCompare(b.joinedAt);
  });
}

export const PLATFORM_FIRESTORE_TENANT_ID = 'platform';

/**
 * Maps logical trust-boundary tenant IDs to Firestore-safe document IDs.
 * Cloud Firestore reserves all document/collection IDs matching `__.*__`, so
 * the logical platform claim identifier `'__PLATFORM__'` is persisted under
 * `tenants/platform/...` while custom claims and audit payloads retain `'__PLATFORM__'`.
 */
export function toFirestoreTenantDocId(tenantId: string): string {
  const clean = (tenantId || '').trim();
  if (clean === '__PLATFORM__') return PLATFORM_FIRESTORE_TENANT_ID;
  return clean;
}

function assertValidFirestorePath(p: string, kind: 'doc' | 'collection'): void {
  const trimmed = p.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.endsWith('/')) {
    throw Object.assign(new Error(`Invalid Firestore ${kind} path: "${p}"`), { code: 3 });
  }
  const segments = trimmed.split('/');
  if (kind === 'doc' && segments.length % 2 !== 0) {
    throw Object.assign(new Error(`Firestore document path must have even segment count: "${p}"`), {
      code: 3,
    });
  }
  if (kind === 'collection' && segments.length % 2 !== 1) {
    throw Object.assign(
      new Error(`Firestore collection path must have odd segment count: "${p}"`),
      { code: 3 }
    );
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || /^__.*__$/.test(seg)) {
      throw Object.assign(
        new Error(
          `Invalid Firestore path segment "${seg}" in "${p}" (reserved pattern __.*__ or invalid ID).`
        ),
        { code: 3 }
      );
    }
  }
}

interface AuditHeadSnapshot {
  metaPath: string;
  prevSeq: number;
  prevHash: string;
}

async function readAuditHead(tx: FirestoreTx, tenantId: string): Promise<AuditHeadSnapshot> {
  const storageTenantId = toFirestoreTenantDocId(tenantId);
  const metaPath = `tenants/${storageTenantId}/auditMeta/head`;
  const head = await tx.get(metaPath);
  return {
    metaPath,
    prevSeq: typeof head?.seq === 'number' ? head.seq : 0,
    prevHash: typeof head?.hash === 'string' ? head.hash : 'GENESIS',
  };
}

function writeHashChainedAudit(
  tx: FirestoreTx,
  tenantId: string,
  head: AuditHeadSnapshot,
  payload: {
    action: string;
    actorUid: string;
    actorRole: string;
    resourceType: string;
    resourceId: string;
    reason?: string;
    details?: Record<string, unknown>;
    nowIso: string;
  }
): { seq: number; hash: string } {
  const seq = head.prevSeq + 1;
  const eventData = {
    seq,
    tenantId,
    action: payload.action,
    actorUid: payload.actorUid,
    actorRole: payload.actorRole,
    resourceType: payload.resourceType,
    resourceId: payload.resourceId,
    reason: (payload.reason || '').slice(0, 400),
    details: payload.details || {},
    prevHash: head.prevHash,
    createdAt: payload.nowIso,
  };
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(eventData))
    .digest('hex');

  const storageTenantId = toFirestoreTenantDocId(tenantId);
  tx.set(`tenants/${storageTenantId}/auditEvents/${String(seq).padStart(10, '0')}`, {
    ...eventData,
    hash,
  });
  tx.set(head.metaPath, { seq, hash, updatedAt: payload.nowIso });
  return { seq, hash };
}

async function appendHashChainedAudit(
  tx: FirestoreTx,
  tenantId: string,
  payload: {
    action: string;
    actorUid: string;
    actorRole: string;
    resourceType: string;
    resourceId: string;
    reason?: string;
    details?: Record<string, unknown>;
    nowIso: string;
  }
): Promise<{ seq: number; hash: string }> {
  const head = await readAuditHead(tx, tenantId);
  return writeHashChainedAudit(tx, tenantId, head, payload);
}

function buildLivePoolMirror(
  pool: AllocationPoolDoc,
  waitingCount: number
): DocRecord {
  return {
    cycleId: pool.cycleId,
    poolCode: pool.poolCode,
    maxTotalAdmissions: pool.maxTotalAdmissions,
    standardCapBeforeRelease: pool.standardCapBeforeRelease,
    reservedPriorityPlaces: pool.reservedPriorityPlaces,
    admittedStandardCount: pool.admittedStandardCount,
    admittedPriorityCount: pool.admittedPriorityCount,
    totalAdmittedCount: pool.totalAdmittedCount,
    priorityWindowOpen: pool.priorityWindowOpen,
    activeTurnStudentId: pool.activeTurnStudentId,
    turnExpiresAt: pool.turnExpiresAt,
    waitingCount,
    updatedAt: pool.updatedAt,
  };
}

/**
 * Reclaims any expired active turn and promotes the next eligible candidate respecting 20/15/5.
 * Runs inside the caller's Firestore transaction for atomic lazy recovery.
 */
export async function reconcilePoolTurnInTx(
  tx: FirestoreTx,
  tenantId: string,
  poolId: string,
  nowMs: number,
  actorUid: string,
  actorRole: string
): Promise<{
  pool: AllocationPoolDoc;
  waitingCount: number;
  expiredEntryId: string | null;
  promotedStudentId: string | null;
  changed: boolean;
}> {
  const poolPath = `tenants/${tenantId}/allocationPools/${poolId}`;
  const rawPool = await tx.get(poolPath);
  if (!rawPool) {
    throw new ServerlessHttpError('POOL_NOT_FOUND', `Allocation pool '${poolId}' not found.`, 404);
  }
  const pool = { ...(rawPool as unknown as AllocationPoolDoc) };
  const nowIso = new Date(nowMs).toISOString();
  let expiredEntryId: string | null = null;
  let promotedStudentId: string | null = null;
  let changed = false;

  const poolEntriesRaw = await tx.list(`tenants/${tenantId}/waitingRoom`, [
    { field: 'poolId', op: '==', value: poolId },
  ]);
  const poolEntries = poolEntriesRaw.map((e) => ({
    ...(e.data as unknown as WaitingRoomDoc),
    id: e.id,
  }));

  // 1. Expire current active turn if past deadline
  if (pool.activeTurnEntryId && pool.turnExpiresAt) {
    const expiresMs = Date.parse(pool.turnExpiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      const activeEntry = poolEntries.find((e) => e.id === pool.activeTurnEntryId);
      if (activeEntry && activeEntry.status === 'ACTIVE_TURN') {
        activeEntry.status = 'EXPIRED';
        activeEntry.turnExpiresAt = nowIso;
        tx.update(`tenants/${tenantId}/waitingRoom/${activeEntry.id}`, {
          status: 'EXPIRED',
          turnExpiresAt: nowIso,
        });
        expiredEntryId = activeEntry.id;
        await appendHashChainedAudit(tx, tenantId, {
          action: 'WAITING_ROOM_TURN_EXPIRED',
          actorUid,
          actorRole,
          resourceType: 'waitingRoom',
          resourceId: activeEntry.id,
          reason: 'Turn deadline elapsed and slot was reclaimed atomically.',
          details: { studentId: activeEntry.studentId, poolId },
          nowIso,
        });
      }
      pool.activeTurnEntryId = null;
      pool.activeTurnStudentId = null;
      pool.turnExpiresAt = null;
      changed = true;
    }
  }

  // 2. Promote next eligible waiting student if no active turn holds the pool
  if (!pool.activeTurnEntryId && pool.totalAdmittedCount < pool.maxTotalAdmissions) {
    const waitingCandidates = sortWaitingEntries(
      poolEntries.filter((e) => e.status === 'WAITING')
    );
    for (const candidate of waitingCandidates) {
      if (!canQuotaClaimSeat(pool, candidate.quotaCategory)) {
        continue;
      }
      const student = await tx.get(`tenants/${tenantId}/students/${candidate.studentId}`);
      if (!student || student.isEligibleForAllocation === false || student.penaltyBlocksAllocation === true) {
        continue;
      }
      const turnDurationMs = (pool.turnDurationSeconds || DEFAULT_TURN_DURATION_SECONDS) * 1000;
      const expiresIso = new Date(nowMs + turnDurationMs).toISOString();
      candidate.status = 'ACTIVE_TURN';
      candidate.activatedAt = nowIso;
      candidate.turnExpiresAt = expiresIso;
      tx.update(`tenants/${tenantId}/waitingRoom/${candidate.id}`, {
        status: 'ACTIVE_TURN',
        activatedAt: nowIso,
        turnExpiresAt: expiresIso,
      });
      pool.activeTurnEntryId = candidate.id;
      pool.activeTurnStudentId = candidate.studentId;
      pool.turnExpiresAt = expiresIso;
      promotedStudentId = candidate.studentId;
      changed = true;
      break;
    }
  }

  if (changed) {
    pool.updatedAt = Math.max(nowMs, (pool.updatedAt || 0) + 1);
    tx.set(poolPath, pool as unknown as DocRecord);
  }

  const waitingCount = poolEntries.filter((e) => e.status === 'WAITING').length;
  return { pool, waitingCount, expiredEntryId, promotedStudentId, changed };
}

export async function joinWaitingRoomAuthoritative(
  store: TransactionalStore,
  actor: VerifiedActor,
  params: {
    tenantId: string;
    cycleId: string;
    poolId: string;
    studentId: string;
    nowMs?: number;
  }
): Promise<{
  entryId: string;
  status: WaitingRoomDoc['status'];
  pool: AllocationPoolDoc;
  turnExpiresAt: string | null;
  expiredReclaimedEntryId: string | null;
}> {
  assertStudentSelfOrStaff(actor, params.tenantId, params.studentId);
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const txResult = await store.runTransaction(async (tx) => {
    const studentPath = `tenants/${params.tenantId}/students/${params.studentId}`;
    const student = await tx.get(studentPath);
    if (!student) {
      throw new ServerlessHttpError('STUDENT_NOT_FOUND', 'Student record not found.', 404);
    }
    if (student.isEligibleForAllocation === false || student.documentsVerified === false) {
      throw new ServerlessHttpError(
        'STUDENT_INELIGIBLE',
        'Student is not eligible or lacks verified documents for allocation.',
        403
      );
    }
    if (student.penaltyBlocksAllocation === true) {
      throw new ServerlessHttpError(
        'STUDENT_PENALIZED',
        'Active disciplinary penalty blocks allocation queue entry.',
        403
      );
    }
    if (typeof student.allocatedSeatId === 'string' && student.allocatedSeatId.length > 0) {
      throw new ServerlessHttpError(
        'ALREADY_ALLOCATED',
        'Student already holds a confirmed seat allocation.',
        409
      );
    }

    // Reclaim any expired turn FIRST
    const reconciled = await reconcilePoolTurnInTx(
      tx,
      params.tenantId,
      params.poolId,
      nowMs,
      actor.uid,
      actor.canonicalRole
    );
    const pool = reconciled.pool;

    if (pool.cycleId !== params.cycleId) {
      throw new ServerlessHttpError('CYCLE_POOL_MISMATCH', 'Pool does not belong to specified cycle.', 400);
    }

    // Deterministic entry ID prevents duplicate concurrent queue entries per (pool, student)
    const entryId = `${params.poolId}__${params.studentId}`;
    const existing = await tx.get(`tenants/${params.tenantId}/waitingRoom/${entryId}`);
    if (
      existing &&
      (existing.status === 'WAITING' ||
        existing.status === 'ACTIVE_TURN' ||
        existing.status === 'CONFIRMED')
    ) {
      throw new ServerlessHttpError(
        'DUPLICATE_WAITING_ROOM_ENTRY',
        'Student is already registered in this allocation pool.',
        409
      );
    }

    const quotaCategory: 'STANDARD' | 'PRIORITY' =
      student.quotaCategory === 'PRIORITY' ? 'PRIORITY' : 'STANDARD';
    const baseRank =
      typeof student.assignedPriorityRank === 'number'
        ? student.assignedPriorityRank
        : quotaCategory === 'PRIORITY'
          ? 100
          : 500;
    const effectivePriorityRank = quotaCategory === 'PRIORITY' ? baseRank : baseRank + 1000;

    const existingAll = await tx.list(`tenants/${params.tenantId}/waitingRoom`, [
      { field: 'poolId', op: '==', value: params.poolId },
    ]);
    const nextJoinedSeq = existingAll.length + 1;

    const entry: WaitingRoomDoc = {
      id: entryId,
      tenantId: params.tenantId,
      cycleId: params.cycleId,
      poolId: params.poolId,
      poolCode: pool.poolCode,
      studentId: params.studentId,
      quotaCategory,
      priorityRank: effectivePriorityRank,
      status: 'WAITING',
      joinedAt: nowIso,
      joinedSeq: nextJoinedSeq,
      activatedAt: null,
      turnExpiresAt: null,
      confirmedSeatId: null,
      idempotencyKey: null,
    };

    // Promote immediately if pool has no active turn AND quota permits
    if (!pool.activeTurnEntryId && canQuotaClaimSeat(pool, quotaCategory)) {
      const turnMs = (pool.turnDurationSeconds || DEFAULT_TURN_DURATION_SECONDS) * 1000;
      const expiresIso = new Date(nowMs + turnMs).toISOString();
      entry.status = 'ACTIVE_TURN';
      entry.activatedAt = nowIso;
      entry.turnExpiresAt = expiresIso;
      pool.activeTurnEntryId = entryId;
      pool.activeTurnStudentId = params.studentId;
      pool.turnExpiresAt = expiresIso;
      pool.updatedAt = Math.max(nowMs, (pool.updatedAt || 0) + 1);
      tx.set(`tenants/${params.tenantId}/allocationPools/${params.poolId}`, pool as unknown as DocRecord);
    }

    tx.set(`tenants/${params.tenantId}/waitingRoom/${entryId}`, entry as unknown as DocRecord);
    await appendHashChainedAudit(tx, params.tenantId, {
      action: 'WAITING_ROOM_JOINED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'waitingRoom',
      resourceId: entryId,
      details: {
        studentId: params.studentId,
        quotaCategory,
        assignedStatus: entry.status,
      },
      nowIso,
    });

    const waitingCount =
      reconciled.waitingCount + (entry.status === 'WAITING' ? 1 : 0);

    return {
      entryId,
      status: entry.status,
      pool,
      turnExpiresAt: entry.turnExpiresAt,
      expiredReclaimedEntryId: reconciled.expiredEntryId,
      mirror: {
        [`livePools/${params.tenantId}/${params.poolId}`]: buildLivePoolMirror(pool, waitingCount),
      },
    };
  });

  if (store.mirrorLiveState) {
    await store.mirrorLiveState(txResult.mirror);
  }
  return {
    entryId: txResult.entryId,
    status: txResult.status,
    pool: txResult.pool,
    turnExpiresAt: txResult.turnExpiresAt,
    expiredReclaimedEntryId: txResult.expiredReclaimedEntryId,
  };
}

export async function confirmSeatAllocationAuthoritative(
  store: TransactionalStore,
  actor: VerifiedActor,
  params: {
    tenantId: string;
    cycleId: string;
    poolId: string;
    studentId: string;
    seatId: string;
    idempotencyKey?: string;
    nowMs?: number;
  }
): Promise<{
  allocationId: string;
  seatId: string;
  buildingId: string;
  roomNumber: string;
  idempotentReplay: boolean;
  pool: AllocationPoolDoc;
  nextTurnStudentId: string | null;
}> {
  assertStudentSelfOrStaff(actor, params.tenantId, params.studentId);
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const txResult = await store.runTransaction(async (tx) => {
    const cleanIdemKey = (params.idempotencyKey || '').trim().slice(0, 128);
    if (cleanIdemKey) {
      const priorKey = await tx.get(`tenants/${params.tenantId}/idempotencyKeys/${cleanIdemKey}`);
      if (priorKey && priorKey.status === 'CONFIRMED') {
        const poolNow = (await tx.get(
          `tenants/${params.tenantId}/allocationPools/${params.poolId}`
        )) as unknown as AllocationPoolDoc;
        return {
          expiredCommitted: false as const,
          allocationId: String(priorKey.allocationId),
          seatId: String(priorKey.seatId),
          buildingId: String(priorKey.buildingId || ''),
          roomNumber: String(priorKey.roomNumber || ''),
          idempotentReplay: true,
          pool: poolNow,
          nextTurnStudentId: poolNow?.activeTurnStudentId || null,
          mirror: {} as Record<string, DocRecord | null>,
        };
      }
    }

    // Reclaim expired turns atomically before verifying active turn ownership
    const reconciled = await reconcilePoolTurnInTx(
      tx,
      params.tenantId,
      params.poolId,
      nowMs,
      actor.uid,
      actor.canonicalRole
    );
    const pool = reconciled.pool;

    const entryId = `${params.poolId}__${params.studentId}`;
    const entryRaw = await tx.get(`tenants/${params.tenantId}/waitingRoom/${entryId}`);
    if (!entryRaw) {
      throw new ServerlessHttpError('WAITING_ROOM_ENTRY_NOT_FOUND', 'Student has no waiting-room entry.', 404);
    }
    const entry = entryRaw as unknown as WaitingRoomDoc;

    // Replay check on already-confirmed entry
    if (entry.status === 'CONFIRMED' && entry.confirmedSeatId === params.seatId) {
      const seatDoc = await tx.get(`tenants/${params.tenantId}/seats/${params.seatId}`);
      return {
        expiredCommitted: false as const,
        allocationId: `alloc_${entryId}`,
        seatId: params.seatId,
        buildingId: String(seatDoc?.buildingId || ''),
        roomNumber: String(seatDoc?.roomNumber || ''),
        idempotentReplay: true,
        pool,
        nextTurnStudentId: pool.activeTurnStudentId,
        mirror: {} as Record<string, DocRecord | null>,
      };
    }

    if (
      reconciled.expiredEntryId === entryId ||
      entry.status === 'EXPIRED' ||
      (entry.status === 'ACTIVE_TURN' && pool.activeTurnStudentId !== params.studentId)
    ) {
      // Return normally so Firestore COMMITS the expired-turn reclamation & promotion of next candidate
      return {
        expiredCommitted: true as const,
        allocationId: '',
        seatId: params.seatId,
        buildingId: '',
        roomNumber: '',
        idempotentReplay: false,
        pool,
        nextTurnStudentId: pool.activeTurnStudentId,
        mirror: reconciled.changed
          ? {
              [`livePools/${params.tenantId}/${params.poolId}`]: buildLivePoolMirror(
                pool,
                reconciled.waitingCount
              ),
            }
          : ({} as Record<string, DocRecord | null>),
      };
    }
    if (pool.activeTurnStudentId !== params.studentId || entry.status !== 'ACTIVE_TURN') {
      throw new ServerlessHttpError(
        'NOT_ACTIVE_TURN',
        'Student does not currently hold the active allocation turn.',
        409
      );
    }

    const studentPath = `tenants/${params.tenantId}/students/${params.studentId}`;
    const student = await tx.get(studentPath);
    if (!student || student.isEligibleForAllocation === false || student.penaltyBlocksAllocation === true) {
      throw new ServerlessHttpError(
        'STUDENT_INELIGIBLE',
        'Student is ineligible or blocked by an active penalty.',
        403
      );
    }

    // Authoritative 20 / 15 / 5 capacity invariant
    if (pool.totalAdmittedCount >= pool.maxTotalAdmissions) {
      throw new ServerlessHttpError(
        'CYCLE_CAPACITY_REACHED',
        `Allocation pool reached maximum capacity of ${pool.maxTotalAdmissions}.`,
        409
      );
    }
    const quota: 'STANDARD' | 'PRIORITY' =
      entry.quotaCategory === 'PRIORITY' ? 'PRIORITY' : 'STANDARD';
    if (pool.priorityWindowOpen && quota === 'STANDARD' && pool.admittedStandardCount >= pool.standardCapBeforeRelease) {
      throw new ServerlessHttpError(
        'PRIORITY_WINDOW_PROTECTED',
        `Standard capacity (${pool.standardCapBeforeRelease}) is full while ${pool.reservedPriorityPlaces} priority places remain protected.`,
        409
      );
    }
    if (pool.priorityWindowOpen && quota === 'PRIORITY' && pool.admittedPriorityCount >= pool.reservedPriorityPlaces) {
      throw new ServerlessHttpError(
        'PRIORITY_CAPACITY_REACHED',
        `Reserved priority capacity (${pool.reservedPriorityPlaces}) is full.`,
        409
      );
    }

    // Authoritative seat availability check (no double-allocation possible inside transaction)
    const seatPath = `tenants/${params.tenantId}/seats/${params.seatId}`;
    const seat = await tx.get(seatPath);
    if (!seat || seat.tenantId !== params.tenantId) {
      throw new ServerlessHttpError('SEAT_NOT_FOUND', 'Requested seat not found in institution.', 404);
    }
    if (seat.status !== 'AVAILABLE' || seat.occupiedByStudentId) {
      throw new ServerlessHttpError(
        'SEAT_NOT_AVAILABLE',
        `Seat '${params.seatId}' is already occupied or unavailable.`,
        409
      );
    }

    const buildingId = String(seat.buildingId || 'unknown');
    const roomNumber = String(seat.roomNumber || '');
    const allocationId = `alloc_${entryId}`;

    // Atomic state updates
    tx.update(seatPath, {
      status: 'OCCUPIED',
      occupiedByStudentId: params.studentId,
      allocatedAt: nowIso,
    });
    tx.update(studentPath, {
      allocatedSeatId: params.seatId,
      applicationStatus: 'ALLOCATED',
      updatedAt: nowIso,
    });
    tx.update(`tenants/${params.tenantId}/waitingRoom/${entryId}`, {
      status: 'CONFIRMED',
      confirmedSeatId: params.seatId,
      idempotencyKey: cleanIdemKey || null,
      turnExpiresAt: null,
    });

    if (quota === 'PRIORITY') {
      pool.admittedPriorityCount += 1;
    } else {
      pool.admittedStandardCount += 1;
    }
    pool.totalAdmittedCount += 1;
    pool.activeTurnEntryId = null;
    pool.activeTurnStudentId = null;
    pool.turnExpiresAt = null;
    pool.updatedAt = Math.max(nowMs, (pool.updatedAt || 0) + 1);
    tx.set(`tenants/${params.tenantId}/allocationPools/${params.poolId}`, pool as unknown as DocRecord);

    // Promote next eligible waiting candidate immediately within same transaction
    const poolEntriesRaw = await tx.list(`tenants/${params.tenantId}/waitingRoom`, [
      { field: 'poolId', op: '==', value: params.poolId },
    ]);
    const waitingCandidates = sortWaitingEntries(
      poolEntriesRaw
        .map((e) => ({ ...(e.data as unknown as WaitingRoomDoc), id: e.id }))
        .filter((e) => e.id !== entryId && e.status === 'WAITING')
    );

    let nextTurnStudentId: string | null = null;
    if (pool.totalAdmittedCount < pool.maxTotalAdmissions) {
      for (const cand of waitingCandidates) {
        if (!canQuotaClaimSeat(pool, cand.quotaCategory)) continue;
        const candStu = await tx.get(`tenants/${params.tenantId}/students/${cand.studentId}`);
        if (!candStu || candStu.isEligibleForAllocation === false || candStu.penaltyBlocksAllocation === true) {
          continue;
        }
        const turnMs = (pool.turnDurationSeconds || DEFAULT_TURN_DURATION_SECONDS) * 1000;
        const expiresIso = new Date(nowMs + turnMs).toISOString();
        tx.update(`tenants/${params.tenantId}/waitingRoom/${cand.id}`, {
          status: 'ACTIVE_TURN',
          activatedAt: nowIso,
          turnExpiresAt: expiresIso,
        });
        pool.activeTurnEntryId = cand.id;
        pool.activeTurnStudentId = cand.studentId;
        pool.turnExpiresAt = expiresIso;
        pool.updatedAt = Math.max(nowMs, pool.updatedAt + 1);
        tx.set(`tenants/${params.tenantId}/allocationPools/${params.poolId}`, pool as unknown as DocRecord);
        nextTurnStudentId = cand.studentId;
        break;
      }
    }

    if (cleanIdemKey) {
      tx.set(`tenants/${params.tenantId}/idempotencyKeys/${cleanIdemKey}`, {
        status: 'CONFIRMED',
        allocationId,
        seatId: params.seatId,
        buildingId,
        roomNumber,
        studentId: params.studentId,
        createdAt: nowIso,
      });
    }

    tx.set(`tenants/${params.tenantId}/allocationDecisions/${allocationId}`, {
      id: allocationId,
      tenantId: params.tenantId,
      cycleId: params.cycleId,
      poolId: params.poolId,
      studentId: params.studentId,
      seatId: params.seatId,
      quotaCategory: quota,
      actorUid: actor.uid,
      createdAt: nowIso,
    });

    await appendHashChainedAudit(tx, params.tenantId, {
      action: 'SEAT_ALLOCATION_CONFIRMED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'seat',
      resourceId: params.seatId,
      details: {
        allocationId,
        studentId: params.studentId,
        quotaCategory: quota,
        totalAdmittedCount: pool.totalAdmittedCount,
      },
      nowIso,
    });

    const bldgSeats = await tx.list(`tenants/${params.tenantId}/seats`, [
      { field: 'buildingId', op: '==', value: buildingId },
    ]);
    let availableCount = 0;
    let occupiedCount = 0;
    for (const s of bldgSeats) {
      if (s.id === params.seatId) {
        occupiedCount += 1;
      } else if (s.data.status === 'AVAILABLE') {
        availableCount += 1;
      } else if (s.data.status === 'OCCUPIED') {
        occupiedCount += 1;
      }
    }

    const remainingWaiting = waitingCandidates.length - (nextTurnStudentId ? 1 : 0);
    return {
      expiredCommitted: false as const,
      allocationId,
      seatId: params.seatId,
      buildingId,
      roomNumber,
      idempotentReplay: false,
      pool,
      nextTurnStudentId,
      mirror: {
        [`livePools/${params.tenantId}/${params.poolId}`]: buildLivePoolMirror(pool, Math.max(0, remainingWaiting)),
        [`liveSeats/${params.tenantId}/${buildingId}`]: {
          buildingId,
          availableCount,
          occupiedCount,
          updatedAt: pool.updatedAt,
        },
      },
    };
  });

  if (store.mirrorLiveState && Object.keys(txResult.mirror).length > 0) {
    await store.mirrorLiveState(txResult.mirror);
  }
  if (txResult.expiredCommitted) {
    throw new ServerlessHttpError(
      'TURN_EXPIRED',
      'Allocation turn expired before confirmation; queue has been advanced automatically.',
      409
    );
  }
  return {
    allocationId: txResult.allocationId,
    seatId: txResult.seatId,
    buildingId: txResult.buildingId,
    roomNumber: txResult.roomNumber,
    idempotentReplay: txResult.idempotentReplay,
    pool: txResult.pool,
    nextTurnStudentId: txResult.nextTurnStudentId,
  };
}

export async function closePriorityWindowAuthoritative(
  store: TransactionalStore,
  actor: VerifiedActor,
  params: {
    tenantId: string;
    poolId: string;
    reason: string;
    nowMs?: number;
  }
): Promise<{ pool: AllocationPoolDoc; releasedPlaces: number; nextTurnStudentId: string | null }> {
  assertStaffInTenant(actor, params.tenantId);
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new ServerlessHttpError('REASON_REQUIRED', 'A reason (>= 5 characters) is required to close the priority window.', 400);
  }
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const txResult = await store.runTransaction(async (tx) => {
    const poolPath = `tenants/${params.tenantId}/allocationPools/${params.poolId}`;
    const rawPool = await tx.get(poolPath);
    if (!rawPool) {
      throw new ServerlessHttpError('POOL_NOT_FOUND', `Pool '${params.poolId}' not found.`, 404);
    }
    const pool = { ...(rawPool as unknown as AllocationPoolDoc) };
    const unusedPriority = Math.max(0, pool.reservedPriorityPlaces - pool.admittedPriorityCount);
    const remainingTotal = Math.max(0, pool.maxTotalAdmissions - pool.totalAdmittedCount);
    const releasedPlaces = Math.min(unusedPriority, remainingTotal);

    pool.priorityWindowOpen = false;
    pool.updatedAt = Math.max(nowMs, (pool.updatedAt || 0) + 1);
    tx.set(poolPath, pool as unknown as DocRecord);

    await appendHashChainedAudit(tx, params.tenantId, {
      action: 'PRIORITY_WINDOW_CLOSED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'allocationPool',
      resourceId: params.poolId,
      reason: cleanReason,
      details: { releasedPlaces, totalAdmittedCount: pool.totalAdmittedCount, maxTotalAdmissions: pool.maxTotalAdmissions },
      nowIso,
    });

    const reconciled = await reconcilePoolTurnInTx(
      tx,
      params.tenantId,
      params.poolId,
      nowMs,
      actor.uid,
      actor.canonicalRole
    );

    return {
      pool: reconciled.pool,
      releasedPlaces,
      nextTurnStudentId: reconciled.pool.activeTurnStudentId,
      mirror: {
        [`livePools/${params.tenantId}/${params.poolId}`]: buildLivePoolMirror(
          reconciled.pool,
          reconciled.waitingCount
        ),
      },
    };
  });

  if (store.mirrorLiveState) {
    await store.mirrorLiveState(txResult.mirror);
  }
  return {
    pool: txResult.pool,
    releasedPlaces: txResult.releasedPlaces,
    nextTurnStudentId: txResult.nextTurnStudentId,
  };
}

export async function cancelWaitingRoomEntryAuthoritative(
  store: TransactionalStore,
  actor: VerifiedActor,
  params: {
    tenantId: string;
    poolId: string;
    studentId: string;
    reason?: string;
    nowMs?: number;
  }
): Promise<{ entryId: string; nextTurnStudentId: string | null }> {
  assertStudentSelfOrStaff(actor, params.tenantId, params.studentId);
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const txResult = await store.runTransaction(async (tx) => {
    const entryId = `${params.poolId}__${params.studentId}`;
    const entryPath = `tenants/${params.tenantId}/waitingRoom/${entryId}`;
    const rawEntry = await tx.get(entryPath);
    if (!rawEntry) {
      throw new ServerlessHttpError('WAITING_ROOM_ENTRY_NOT_FOUND', 'Entry not found.', 404);
    }
    if (rawEntry.status === 'CONFIRMED') {
      throw new ServerlessHttpError('CANNOT_CANCEL_CONFIRMED', 'Confirmed seat allocations require formal transfer/revocation.', 409);
    }
    tx.update(entryPath, { status: 'CANCELLED', turnExpiresAt: null });

    const poolPath = `tenants/${params.tenantId}/allocationPools/${params.poolId}`;
    const rawPool = await tx.get(poolPath);
    if (rawPool && rawPool.activeTurnEntryId === entryId) {
      tx.update(poolPath, {
        activeTurnEntryId: null,
        activeTurnStudentId: null,
        turnExpiresAt: null,
        updatedAt: Math.max(nowMs, (Number(rawPool.updatedAt) || 0) + 1),
      });
    }

    await appendHashChainedAudit(tx, params.tenantId, {
      action: 'WAITING_ROOM_CANCELLED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'waitingRoom',
      resourceId: entryId,
      reason: params.reason || 'Cancelled by authorized actor.',
      nowIso,
    });

    const reconciled = await reconcilePoolTurnInTx(
      tx,
      params.tenantId,
      params.poolId,
      nowMs,
      actor.uid,
      actor.canonicalRole
    );
    return {
      entryId,
      nextTurnStudentId: reconciled.pool.activeTurnStudentId,
      mirror: {
        [`livePools/${params.tenantId}/${params.poolId}`]: buildLivePoolMirror(
          reconciled.pool,
          reconciled.waitingCount
        ),
      },
    };
  });

  if (store.mirrorLiveState) {
    await store.mirrorLiveState(txResult.mirror);
  }
  return { entryId: txResult.entryId, nextTurnStudentId: txResult.nextTurnStudentId };
}

export async function applyPenaltyAuthoritative(
  store: TransactionalStore,
  actor: VerifiedActor,
  params: {
    tenantId: string;
    studentId: string;
    poolId?: string;
    severity: 'WARNING' | 'QUEUE_SKIP' | 'ALLOCATION_BLOCK';
    reason: string;
    nowMs?: number;
  }
): Promise<{ penaltyCaseId: string; auditHash: string; nextTurnStudentId: string | null }> {
  assertStaffInTenant(actor, params.tenantId);
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 8) {
    throw new ServerlessHttpError(
      'DUE_PROCESS_REASON_REQUIRED',
      'Penalty enforcement requires a documented reason of at least 8 characters.',
      400
    );
  }
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const txResult = await store.runTransaction(async (tx) => {
    const stuPath = `tenants/${params.tenantId}/students/${params.studentId}`;
    const student = await tx.get(stuPath);
    if (!student) {
      throw new ServerlessHttpError('STUDENT_NOT_FOUND', 'Student not found.', 404);
    }
    const penaltyCaseId = `pen_${crypto.randomBytes(6).toString('hex')}`;
    tx.set(`tenants/${params.tenantId}/penaltyCases/${penaltyCaseId}`, {
      id: penaltyCaseId,
      tenantId: params.tenantId,
      studentId: params.studentId,
      severity: params.severity,
      reason: cleanReason,
      issuedByUid: actor.uid,
      issuedByRole: actor.canonicalRole,
      status: 'ACTIVE',
      createdAt: nowIso,
    });

    if (params.severity === 'ALLOCATION_BLOCK') {
      tx.update(stuPath, {
        penaltyBlocksAllocation: true,
        activePenaltyCaseId: penaltyCaseId,
        updatedAt: nowIso,
      });
    }

    let nextTurnStudentId: string | null = null;
    const mirror: Record<string, DocRecord | null> = {};
    if (params.poolId && (params.severity === 'QUEUE_SKIP' || params.severity === 'ALLOCATION_BLOCK')) {
      const entryId = `${params.poolId}__${params.studentId}`;
      const entry = await tx.get(`tenants/${params.tenantId}/waitingRoom/${entryId}`);
      if (entry && (entry.status === 'WAITING' || entry.status === 'ACTIVE_TURN')) {
        tx.update(`tenants/${params.tenantId}/waitingRoom/${entryId}`, {
          status: 'PENALIZED',
          turnExpiresAt: null,
        });
      }
      const poolPath = `tenants/${params.tenantId}/allocationPools/${params.poolId}`;
      const pool = await tx.get(poolPath);
      if (pool && pool.activeTurnEntryId === entryId) {
        tx.update(poolPath, {
          activeTurnEntryId: null,
          activeTurnStudentId: null,
          turnExpiresAt: null,
          updatedAt: Math.max(nowMs, (Number(pool.updatedAt) || 0) + 1),
        });
      }
      const reconciled = await reconcilePoolTurnInTx(
        tx,
        params.tenantId,
        params.poolId,
        nowMs,
        actor.uid,
        actor.canonicalRole
      );
      nextTurnStudentId = reconciled.pool.activeTurnStudentId;
      mirror[`livePools/${params.tenantId}/${params.poolId}`] = buildLivePoolMirror(
        reconciled.pool,
        reconciled.waitingCount
      );
    }

    const audit = await appendHashChainedAudit(tx, params.tenantId, {
      action: 'PENALTY_APPLIED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'penaltyCase',
      resourceId: penaltyCaseId,
      reason: cleanReason,
      details: { studentId: params.studentId, severity: params.severity },
      nowIso,
    });

    return { penaltyCaseId, auditHash: audit.hash, nextTurnStudentId, mirror };
  });

  if (store.mirrorLiveState && Object.keys(txResult.mirror).length > 0) {
    await store.mirrorLiveState(txResult.mirror);
  }
  return {
    penaltyCaseId: txResult.penaltyCaseId,
    auditHash: txResult.auditHash,
    nextTurnStudentId: txResult.nextTurnStudentId,
  };
}

export async function setCustomClaimsAuthoritative(
  store: TransactionalStore,
  auth: AdminAuthAdapter,
  actor: VerifiedActor,
  params: {
    targetUid: string;
    tenantId: string;
    accountCategory: ThreeTierCategory;
    canonicalRole: string;
    studentId?: string | null;
    permissions?: string[];
    reason: string;
  }
): Promise<{ targetUid: string; claims: Record<string, unknown>; tokensRevoked: boolean }> {
  const cleanReason = (params.reason || '').trim();
  if (cleanReason.length < 5) {
    throw new ServerlessHttpError('REASON_REQUIRED', 'A reason (>= 5 characters) is required to update claims.', 400);
  }

  // Check authoritative ownership lock BEFORE any custom claims write
  const ownerDoc = await store.runTransaction((tx) => tx.get('platform/owner'));
  const protectedOwnerUid = ownerDoc && typeof ownerDoc.ownerUid === 'string' ? ownerDoc.ownerUid : null;

  if (protectedOwnerUid && params.targetUid === protectedOwnerUid) {
    throw new ServerlessHttpError(
      'PLATFORM_OWNER_PROTECTED',
      'The authoritative Platform Owner account claims are permanently locked and cannot be altered through ordinary role management.',
      403
    );
  }

  // Only authorized PLATFORM_STAFF may assign PLATFORM_STAFF or act across tenants
  if (params.accountCategory === 'PLATFORM_STAFF') {
    const canManageStaff =
      actor.accountCategory === 'PLATFORM_STAFF' &&
      actor.tenantId === '__PLATFORM__' &&
      (actor.canonicalRole === 'PLATFORM_OWNER' ||
        actor.permissions.includes('platform:manage_operators') ||
        actor.permissions.includes('platform.staff.manage'));
    if (!canManageStaff) {
      throw new ServerlessHttpError(
        'PRIVILEGE_ESCALATION_BLOCKED',
        'Only the Platform Owner or explicitly authorized operator managers may assign PLATFORM_STAFF custom claims.',
        403
      );
    }
    if (params.canonicalRole === 'PLATFORM_OWNER') {
      throw new ServerlessHttpError(
        'PLATFORM_OWNER_LOCKED',
        'PLATFORM_OWNER claims cannot be granted through /api/admin/claims. Ownership is established strictly by one-time locked bootstrap or audited transfer.',
        403
      );
    }
    if (!ALLOWED_PLATFORM_ROLES.has(params.canonicalRole)) {
      throw new ServerlessHttpError('INVALID_ROLE', `Invalid platform role '${params.canonicalRole}'.`, 400);
    }
  } else {
    assertStaffInTenant(actor, params.tenantId, true);
    if (params.accountCategory === 'OFFICE_PERSONNEL' && !ALLOWED_OFFICE_ROLES.has(params.canonicalRole)) {
      throw new ServerlessHttpError('INVALID_ROLE', `Invalid office role '${params.canonicalRole}'.`, 400);
    }
    if (params.accountCategory === 'ORDINARY_USER' && params.canonicalRole !== 'STUDENT') {
      throw new ServerlessHttpError('INVALID_ROLE', 'Ordinary user role must be STUDENT.', 400);
    }
  }

  const requestedPermissions = Array.isArray(params.permissions)
    ? params.permissions.filter((p) => typeof p === 'string').slice(0, 40)
    : [];
  if (requestedPermissions.includes('platform:transfer_ownership')) {
    throw new ServerlessHttpError(
      'PRIVILEGE_ESCALATION_FORBIDDEN',
      'platform:transfer_ownership cannot be granted via ordinary custom claim updates.',
      403
    );
  }
  if (
    params.accountCategory !== 'PLATFORM_STAFF' &&
    requestedPermissions.some((p) => p.startsWith('platform:') || p.startsWith('platform.') || p.startsWith('developer:'))
  ) {
    throw new ServerlessHttpError(
      'NAMESPACE_PERMISSION_FORBIDDEN',
      'Institutional accounts cannot hold platform-level permissions.',
      403
    );
  }

  const normalizedTenant = params.accountCategory === 'PLATFORM_STAFF' ? '__PLATFORM__' : params.tenantId;
  const claims: Record<string, unknown> = {
    accountCategory: params.accountCategory,
    tenantId: normalizedTenant,
    canonicalRole: params.canonicalRole,
    studentId: params.accountCategory === 'ORDINARY_USER' ? params.studentId || null : null,
    permissions: requestedPermissions,
  };

  await auth.setCustomUserClaims(params.targetUid, claims);
  await auth.revokeRefreshTokens(params.targetUid);

  const nowIso = new Date().toISOString();
  await store.runTransaction(async (tx) => {
    const auditTenant = normalizedTenant === '__PLATFORM__' ? params.tenantId || '__PLATFORM__' : normalizedTenant;
    const storageTenantId = toFirestoreTenantDocId(auditTenant);
    const auditHead = await readAuditHead(tx, auditTenant);
    tx.set(`tenants/${storageTenantId}/users/${params.targetUid}`, {
      uid: params.targetUid,
      ...claims,
      claimsUpdatedAt: nowIso,
      claimsUpdatedBy: actor.uid,
    });
    writeHashChainedAudit(tx, auditTenant, auditHead, {
      action: 'AUTH_CUSTOM_CLAIMS_UPDATED',
      actorUid: actor.uid,
      actorRole: actor.canonicalRole,
      resourceType: 'user',
      resourceId: params.targetUid,
      reason: cleanReason,
      details: {
        accountCategory: claims.accountCategory,
        canonicalRole: claims.canonicalRole,
        tenantId: normalizedTenant,
      },
      nowIso,
    });
  });

  return { targetUid: params.targetUid, claims, tokensRevoked: true };
}

export const PLATFORM_OWNER_DEFAULT_PERMISSIONS = [
  'developer:observe_control_plane',
  'platform:configure_identity',
  'platform:manage_institutions',
  'platform:approve_requests',
  'platform:run_provisioning',
  'platform:configure_studio',
  'platform:manage_hierarchy',
  'platform:manage_operators',
  'platform.staff.manage',
  'platform.roles.manage',
  'platform:manage_support_access',
  'platform:read_operations',
  'platform:read_audit',
  'platform.audit.read',
  'platform:transfer_ownership',
  'platform.database.overview.read',
  'platform.database.collections.read',
] as const;

export type PlatformOwnerBootstrapMode =
  | 'email_and_secret'
  | 'email_only'
  | 'secret_only'
  | 'none';

export function getPlatformOwnerBootstrapPolicy(
  envOverride?: Record<string, string | undefined>
): {
  configured: boolean;
  mode: PlatformOwnerBootstrapMode;
  allowedEmail: string | null;
  hasBootstrapSecret: boolean;
} {
  const env = envOverride ?? process.env;
  const rawEmail = (env.PLATFORM_OWNER_EMAIL || '').trim().toLowerCase();
  const allowedEmail = rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : null;
  const rawSecret = (env.PLATFORM_OWNER_BOOTSTRAP_SECRET || '').trim();
  const hasBootstrapSecret = rawSecret.length >= 16;

  let mode: PlatformOwnerBootstrapMode = 'none';
  if (allowedEmail && hasBootstrapSecret) mode = 'email_and_secret';
  else if (allowedEmail) mode = 'email_only';
  else if (hasBootstrapSecret) mode = 'secret_only';

  return {
    configured: mode !== 'none',
    mode,
    allowedEmail,
    hasBootstrapSecret,
  };
}

/**
 * Atomically claims initial Platform Ownership in Firestore (`platform/owner`) and
 * mints `PLATFORM_STAFF` / `PLATFORM_OWNER` custom claims on the verified Firebase Auth user.
 *
 * Security invariants:
 * - Never grants ownership without a verified Firebase Auth ID token.
 * - Fails closed (503 BOOTSTRAP_NOT_CONFIGURED) if neither PLATFORM_OWNER_EMAIL nor
 *   PLATFORM_OWNER_BOOTSTRAP_SECRET is configured on the server.
 * - Locks permanently once `platform/owner` exists (409 DEVELOPER_OWNER_ALREADY_CLAIMED).
 * - Requires email_verified === true when authorizing via PLATFORM_OWNER_EMAIL.
 * - Uses constant-time comparison for secret and email checks.
 * - Does not revoke the newly promoted owner's own refresh token so the client can
 *   immediately call `user.getIdToken(true)` and retain its session.
 */
export async function claimPlatformOwnerAuthoritative(
  store: TransactionalStore,
  auth: AdminAuthAdapter,
  params: {
    idToken: string;
    displayName?: string;
    bootstrapSecret?: string;
    projectId: string | null;
    envOverride?: Record<string, string | undefined>;
  }
): Promise<{
  ownerUid: string;
  email: string;
  name: string;
  claimedAt: string;
  claims: Record<string, unknown>;
  auditHash: string;
  resumedPartialClaim: boolean;
}> {
  const corrId = `req_${crypto.randomBytes(6).toString('hex')}`;
  const env = params.envOverride ?? process.env;
  const policy = getPlatformOwnerBootstrapPolicy(env);
  if (!policy.configured) {
    throw new ServerlessHttpError(
      'BOOTSTRAP_NOT_CONFIGURED',
      'Platform Owner bootstrap is locked. Configure PLATFORM_OWNER_EMAIL and/or PLATFORM_OWNER_BOOTSTRAP_SECRET before claiming ownership.',
      503,
      { category: 'BOOTSTRAP_NOT_CONFIGURED', correlationId: corrId }
    );
  }

  const cleanToken = (params.idToken || '').trim();
  if (!cleanToken) {
    throw new ServerlessHttpError(
      'AUTH_REQUIRED',
      'Sign in with Firebase Authentication and submit a verified ID token to claim Platform Ownership.',
      401,
      { category: 'AUTH_REQUIRED', correlationId: corrId }
    );
  }

  const expectedProjectId =
    typeof params.projectId === 'string' && params.projectId.trim()
      ? params.projectId.trim()
      : null;

  let decoded: Record<string, unknown>;
  try {
    decoded = await auth.verifyIdToken(cleanToken, true);
  } catch (err) {
    const safe = describeSafeServerError(err);
    const unverified = expectedProjectId ? extractUnverifiedJwtProjectClaims(cleanToken) : null;
    const hasProjectMismatch = Boolean(
      expectedProjectId &&
        unverified &&
        ((unverified.aud && unverified.aud !== expectedProjectId) ||
          (unverified.iss && !matchesFirebaseTokenIssuer(unverified.iss, expectedProjectId)))
    );
    const msgIndicatesProjectMismatch =
      /incorrect ["']?aud["']?|incorrect ["']?iss["']?|wrong audience|wrong issuer/i.test(
        safe.message
      );
    console.warn('[claim-owner:verifyIdToken]', {
      correlationId: corrId,
      code: safe.code,
      expectedProjectId,
      projectMismatch: hasProjectMismatch || msgIndicatesProjectMismatch,
    });
    if (hasProjectMismatch || msgIndicatesProjectMismatch) {
      throw new ServerlessHttpError(
        'TOKEN_PROJECT_MISMATCH',
        'Firebase ID token was issued for a different Firebase project than this server expects.',
        401,
        { category: 'TOKEN_PROJECT_MISMATCH', correlationId: corrId }
      );
    }
    throw new ServerlessHttpError(
      'INVALID_ID_TOKEN',
      'Firebase ID token is invalid, expired, or revoked. Sign in again and retry.',
      401,
      { category: 'INVALID_ID_TOKEN', correlationId: corrId }
    );
  }

  // Defense-in-depth: validate verified token audience and issuer against the expected project.
  if (expectedProjectId) {
    const tokenAud = typeof decoded.aud === 'string' && decoded.aud.trim() ? decoded.aud.trim() : null;
    const tokenIss = typeof decoded.iss === 'string' && decoded.iss.trim() ? decoded.iss.trim() : null;
    const audMismatch = Boolean(tokenAud && tokenAud !== expectedProjectId);
    const issMismatch = Boolean(tokenIss && !matchesFirebaseTokenIssuer(tokenIss, expectedProjectId));
    if (audMismatch || issMismatch) {
      console.warn('[claim-owner:projectMismatch]', {
        correlationId: corrId,
        expectedProjectId,
        tokenAudMatches: tokenAud ? !audMismatch : null,
        tokenIssMatches: tokenIss ? !issMismatch : null,
      });
      throw new ServerlessHttpError(
        'TOKEN_PROJECT_MISMATCH',
        'Firebase ID token was issued for a different Firebase project than this server expects.',
        401,
        { category: 'TOKEN_PROJECT_MISMATCH', correlationId: corrId }
      );
    }
  }

  const uid = typeof decoded.uid === 'string' ? decoded.uid.trim() : '';
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const emailVerified = decoded.email_verified === true;
  if (!uid || !email) {
    throw new ServerlessHttpError(
      'INVALID_ID_TOKEN',
      'Verified Firebase ID token must include a UID and email address.',
      401,
      { category: 'INVALID_ID_TOKEN', correlationId: corrId }
    );
  }

  // Enforce configured bootstrap policy
  if (policy.allowedEmail) {
    const a = Buffer.from(email, 'utf8');
    const b = Buffer.from(policy.allowedEmail, 'utf8');
    const emailMatches = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!emailMatches) {
      throw new ServerlessHttpError(
        'UNAUTHORIZED_DEVELOPER',
        'This Firebase account is not authorized to claim Platform Ownership.',
        403,
        { category: 'UNAUTHORIZED_DEVELOPER', correlationId: corrId }
      );
    }
    if (!emailVerified) {
      throw new ServerlessHttpError(
        'EMAIL_NOT_VERIFIED',
        'Verify your email address in Firebase Authentication before claiming Platform Ownership.',
        403,
        { category: 'EMAIL_NOT_VERIFIED', correlationId: corrId }
      );
    }
  }

  if (policy.hasBootstrapSecret) {
    const expectedSecret = (env.PLATFORM_OWNER_BOOTSTRAP_SECRET || '').trim();
    const providedSecret = (params.bootstrapSecret || '').trim();
    const a = Buffer.from(providedSecret, 'utf8');
    const b = Buffer.from(expectedSecret, 'utf8');
    const secretMatches = providedSecret.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!secretMatches) {
      throw new ServerlessHttpError(
        'UNAUTHORIZED_DEVELOPER',
        'A valid one-time bootstrap secret is required to claim Platform Ownership.',
        403,
        { category: 'UNAUTHORIZED_DEVELOPER', correlationId: corrId }
      );
    }
  }

  const cleanName =
    (params.displayName || '').trim().slice(0, 120) ||
    (typeof decoded.name === 'string' && decoded.name.trim().slice(0, 120)) ||
    email.split('@')[0];

  const nowIso = new Date().toISOString();
  const claims: Record<string, unknown> = {
    accountCategory: 'PLATFORM_STAFF',
    tenantId: '__PLATFORM__',
    canonicalRole: 'PLATFORM_OWNER',
    studentId: null,
    permissions: [...PLATFORM_OWNER_DEFAULT_PERMISSIONS],
  };

  // Atomic check-and-claim inside Firestore transaction to prevent race conditions.
  // All reads execute strictly before any writes to comply with Firestore transaction rules.
  const txResult = await store.runTransaction(async (tx) => {
    const existingOwner = await tx.get('platform/owner');
    const auditHead = await readAuditHead(tx, '__PLATFORM__');

    if (existingOwner) {
      const sameOwner =
        existingOwner.ownerUid === uid &&
        String(existingOwner.email || '').trim().toLowerCase() === email;
      // Allow idempotent recovery ONLY for the exact same verified owner whose custom-claim
      // step previously failed before completing (claimsMinted === false).
      if (sameOwner && existingOwner.claimsMinted === false) {
        return {
          auditHash: String(existingOwner.auditHash || ''),
          claimedAt: String(existingOwner.claimedAt || nowIso),
          resumedPartialClaim: true,
        };
      }
      throw new ServerlessHttpError(
        'BOOTSTRAP_ALREADY_CLAIMED',
        'Platform developer ownership has already been claimed. Sign in with your Platform Owner credentials.',
        409,
        { category: 'BOOTSTRAP_ALREADY_CLAIMED', correlationId: corrId }
      );
    }

    const audit = writeHashChainedAudit(tx, '__PLATFORM__', auditHead, {
      action: 'PLATFORM_DEVELOPER_OWNER_CLAIMED',
      actorUid: uid,
      actorRole: 'PLATFORM_OWNER',
      resourceType: 'platform_owner',
      resourceId: uid,
      reason: 'One-time verified Firebase Auth Platform Owner claim initiated and locked.',
      details: { emailVerified, bootstrapMode: policy.mode },
      nowIso,
    });

    tx.set('platform/owner', {
      ownerUid: uid,
      email,
      name: cleanName,
      canonicalRole: 'PLATFORM_OWNER',
      authProvider: 'firebase_auth',
      projectId: params.projectId,
      claimedAt: nowIso,
      claimsMinted: false,
      auditHash: audit.hash,
      version: 1,
    });

    tx.set(`tenants/${PLATFORM_FIRESTORE_TENANT_ID}/users/${uid}`, {
      uid,
      email,
      name: cleanName,
      ...claims,
      claimsUpdatedAt: nowIso,
      claimsUpdatedBy: uid,
    });

    return { auditHash: audit.hash, claimedAt: nowIso, resumedPartialClaim: false };
  });

  // Mint trusted custom claims after atomic reservation succeeds.
  // If this fails, `platform/owner` remains locked to `uid` with `claimsMinted: false`
  // so the exact same verified owner can safely retry without resetting ownership.
  try {
    await auth.setCustomUserClaims(uid, claims);
  } catch (err) {
    const corrId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const safe = describeSafeServerError(err);
    console.error('[claim-owner:setCustomUserClaims]', {
      correlationId: corrId,
      name: safe.name,
      code: safe.code,
      message: safe.message,
    });
    const classified = classifyInfrastructureError(err, corrId);
    if (classified) throw classified;
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      `Ownership was reserved for your account, but setting Firebase custom claims failed. Verify Firebase Auth Admin IAM permissions and retry. Reference ID: ${corrId}.`,
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR', correlationId: corrId }
    );
  }

  // Mark claim fully completed (claimsMinted: true)
  try {
    const completedAt = new Date().toISOString();
    await store.runTransaction(async (tx) => {
      const current = await tx.get('platform/owner');
      if (current && current.ownerUid === uid) {
        tx.update('platform/owner', {
          claimsMinted: true,
          claimsMintedAt: completedAt,
        });
      }
    });
  } catch (err) {
    const safe = describeSafeServerError(err);
    console.warn('[claim-owner:finalize-flag]', { code: safe.code, message: safe.message });
  }

  return {
    ownerUid: uid,
    email,
    name: cleanName,
    claimedAt: txResult.claimedAt,
    claims,
    auditHash: txResult.auditHash,
    resumedPartialClaim: txResult.resumedPartialClaim,
  };
}

export async function runScheduledTurnExpirySweep(
  store: TransactionalStore,
  params?: { nowMs?: number; maxPools?: number }
): Promise<{ scannedPools: number; expiredTurns: number; promotedTurns: number }> {
  const nowMs = params?.nowMs ?? Date.now();
  const maxPools = Math.min(params?.maxPools ?? 50, 200);
  let scannedPools = 0;
  let expiredTurns = 0;
  let promotedTurns = 0;
  const mirror: Record<string, DocRecord | null> = {};

  await store.runTransaction(async (tx) => {
    const tenants = await tx.list('tenants');
    for (const tenant of tenants) {
      if (scannedPools >= maxPools) break;
      const pools = await tx.list(`tenants/${tenant.id}/allocationPools`);
      for (const p of pools) {
        if (scannedPools >= maxPools) break;
        scannedPools += 1;
        const res = await reconcilePoolTurnInTx(
          tx,
          tenant.id,
          p.id,
          nowMs,
          'system_cron',
          'PLATFORM_OPERATOR'
        );
        if (res.expiredEntryId) expiredTurns += 1;
        if (res.promotedStudentId) promotedTurns += 1;
        if (res.changed) {
          mirror[`livePools/${tenant.id}/${p.id}`] = buildLivePoolMirror(res.pool, res.waitingCount);
        }
      }
    }
  });

  if (store.mirrorLiveState && Object.keys(mirror).length > 0) {
    await store.mirrorLiveState(mirror);
  }
  return { scannedPools, expiredTurns, promotedTurns };
}

export function createInMemoryTransactionalStore(
  initialDocs?: Record<string, DocRecord>,
  options?: { strictReadBeforeWrite?: boolean }
): {
  store: TransactionalStore;
  dump(): Record<string, DocRecord>;
} {
  const docs = new Map<string, DocRecord>();
  if (initialDocs) {
    for (const [k, v] of Object.entries(initialDocs)) {
      docs.set(k, structuredClone(v));
    }
  }
  const strictOrder = Boolean(options?.strictReadBeforeWrite);
  let lock: Promise<void> = Promise.resolve();

  const store: TransactionalStore = {
    async runTransaction<T>(fn: (tx: FirestoreTx) => Promise<T>): Promise<T> {
      let release!: () => void;
      const next = new Promise<void>((r) => {
        release = r;
      });
      const prev = lock;
      lock = prev.then(() => next);
      await prev;

      try {
        const staging = new Map<string, DocRecord | null>();
        let hasWritten = false;
        const assertReadBeforeWrite = () => {
          if (strictOrder && hasWritten) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
        };
        const readDoc = (p: string): DocRecord | null => {
          if (staging.has(p)) {
            const val = staging.get(p)!;
            return val ? structuredClone(val) : null;
          }
          const base = docs.get(p);
          return base ? structuredClone(base) : null;
        };

        const tx: FirestoreTx = {
          async get(p) {
            assertValidFirestorePath(p, 'doc');
            assertReadBeforeWrite();
            return readDoc(p);
          },
          async list(collectionPath, filters = []) {
            assertValidFirestorePath(collectionPath, 'collection');
            assertReadBeforeWrite();
            const prefix = collectionPath.endsWith('/') ? collectionPath : `${collectionPath}/`;
            const keys = new Set<string>();
            for (const k of docs.keys()) {
              if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) keys.add(k);
            }
            for (const k of staging.keys()) {
              if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) keys.add(k);
            }
            const out: Array<{ id: string; data: DocRecord }> = [];
            for (const k of keys) {
              const d = readDoc(k);
              if (!d) continue;
              if (filters.every((f) => applyOp(d[f.field], f.op, f.value))) {
                out.push({ id: k.slice(prefix.length), data: d });
              }
            }
            return out;
          },
          set(p, data) {
            assertValidFirestorePath(p, 'doc');
            hasWritten = true;
            staging.set(p, structuredClone(data));
          },
          update(p, patch) {
            assertValidFirestorePath(p, 'doc');
            const cur = readDoc(p);
            if (!cur) throw new Error(`Document does not exist: ${p}`);
            hasWritten = true;
            staging.set(p, { ...cur, ...structuredClone(patch) });
          },
          delete(p) {
            assertValidFirestorePath(p, 'doc');
            hasWritten = true;
            staging.set(p, null);
          },
        };

        const result = await fn(tx);
        for (const [k, v] of staging.entries()) {
          if (v === null) docs.delete(k);
          else docs.set(k, v);
        }
        return result;
      } finally {
        release();
      }
    },
    async listBounded(
      collectionPath: string,
      limitCount: number,
      filters: FirestoreQueryFilter[] = []
    ) {
      assertValidFirestorePath(collectionPath, 'collection');
      const safeLimit = Math.min(100, Math.max(1, Math.floor(limitCount || 20)));
      const prefix = collectionPath.endsWith('/') ? collectionPath : `${collectionPath}/`;
      const out: Array<{ id: string; data: DocRecord }> = [];
      for (const [k, v] of docs.entries()) {
        if (!k.startsWith(prefix) || k.slice(prefix.length).includes('/')) continue;
        if (filters.every((f) => applyOp(v[f.field], f.op, f.value))) {
          out.push({ id: k.slice(prefix.length), data: structuredClone(v) });
          if (out.length >= safeLimit) break;
        }
      }
      return out;
    },
    async countDocuments(collectionPath: string) {
      assertValidFirestorePath(collectionPath, 'collection');
      const prefix = collectionPath.endsWith('/') ? collectionPath : `${collectionPath}/`;
      let total = 0;
      for (const k of docs.keys()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) total += 1;
      }
      return total;
    },
  };

  return {
    store,
    dump() {
      const obj: Record<string, DocRecord> = {};
      for (const [k, v] of docs.entries()) obj[k] = structuredClone(v);
      return obj;
    },
  };
}
