/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for Platform Developer Authentication & Control Plane:
 * - GET  /api/v1/developer/auth/status
 * - POST /api/v1/developer/auth/claim-owner
 * - POST /api/v1/developer/auth/login
 * - POST /api/v1/developer/auth/logout
 * - GET  /api/v1/developer/institution-requests
 * - POST /api/v1/developer/institution-requests/:requestId/review
 * - GET  /api/v1/developer/overview
 * - GET  /api/v1/developer/health
 * - GET  /api/v1/developer/institutions
 * - GET  /api/v1/developer/requests
 * - GET  /api/v1/developer/modules
 * - GET  /api/v1/developer/audit
 *
 * Security Invariants:
 * - Uses verified Firebase Auth ID tokens / Firebase session cookies strictly.
 * - Never exposes owner email to unauthenticated callers or secrets in responses.
 * - Fails closed when Firebase Admin or bootstrap policy is unconfigured.
 * - Enforces `accountCategory === 'PLATFORM_STAFF' && tenantId === '__PLATFORM__'`.
 */

import crypto from 'node:crypto';
import {
  applyCorsAndCheckOrigin,
  claimsToActor,
  describeSafeServerError,
  extractBearerToken,
  getFirebaseAdminEnvConfig,
  getPublicFirebaseWebEnvConfig,
  inspectBearerHeader,
  readJsonBody,
  resolveCanonicalAppUrl,
  sendJson,
  ServerlessHttpError,
  timingSafeEqualString,
  type VerifiedActor,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  claimPlatformOwnerAuthoritative,
  getFirebaseAdminRuntime,
  getPlatformOwnerBootstrapPolicy,
  PLATFORM_FIRESTORE_TENANT_ID,
  type AdminAuthAdapter,
  type DocRecord,
} from '../firebaseAdminAllocation.js';
import { handlePreflight } from './routeUtils.js';

const SESSION_COOKIE_NAME = 'dormex_fb_session';
const CSRF_COOKIE_NAME = 'dormex_csrf';
const SESSION_EXPIRES_MS = 5 * 24 * 60 * 60 * 1000; // 5 days

function parseCookies(req: VercelLikeRequest): Record<string, string> {
  const raw = String(req.headers?.cookie || '');
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isSecureRequest(req: VercelLikeRequest): boolean {
  const proto = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase();
  if (proto.includes('https')) return true;
  if ((process.env.NODE_ENV || '').toLowerCase() === 'production') return true;
  return Boolean((process.env.VERCEL || process.env.VERCEL_ENV || '').trim());
}

function appendSetCookie(res: VercelLikeResponse, cookieHeader: string): void {
  const existing = res.getHeader?.('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieHeader);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing.map(String), cookieHeader]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieHeader]);
  }
}

function setDeveloperCookies(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  sessionCookie: string | null,
  csrfToken: string
): void {
  const secure = isSecureRequest(req);
  const maxAgeSec = Math.floor(SESSION_EXPIRES_MS / 1000);
  const secureAttr = secure ? '; Secure' : '';
  if (sessionCookie) {
    appendSetCookie(
      res,
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secureAttr}`
    );
  }
  appendSetCookie(
    res,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secureAttr}`
  );
}

function clearDeveloperCookies(req: VercelLikeRequest, res: VercelLikeResponse): void {
  const secure = isSecureRequest(req);
  const secureAttr = secure ? '; Secure' : '';
  appendSetCookie(
    res,
    `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`
  );
  appendSetCookie(res, `${CSRF_COOKIE_NAME}=; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`);
}

function buildPlatformAuthPayload(
  actor: VerifiedActor,
  csrfToken: string,
  displayName?: string
) {
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + SESSION_EXPIRES_MS).toISOString();
  const name = displayName || actor.email?.split('@')[0] || 'Platform Owner';
  return {
    sessionId: `fb_${actor.uid.slice(0, 12)}`,
    csrfToken,
    user: {
      id: actor.uid,
      tenantId: '__PLATFORM__',
      canonicalRole: actor.canonicalRole,
      accountCategory: 'PLATFORM_STAFF',
      name,
      email: actor.email || '',
      studentId: null,
      active: true,
      sessionVersion: 1,
    },
    tenant: {
      tenantId: '__PLATFORM__',
      slug: '__platform__',
      institutionName: 'Platform Operations',
      systemDisplayName: 'DORMEX Control Plane',
      lifecycleState: 'ACTIVE',
      roleLabels: {},
    },
    effectivePermissions: actor.permissions,
    issuedAt: nowIso,
    expiresAt: expiresIso,
  };
}

async function resolveSessionFromRequest(
  req: VercelLikeRequest,
  auth: AdminAuthAdapter
): Promise<{
  actor: VerifiedActor;
  viaCookie: boolean;
  decoded: Record<string, unknown>;
} | null> {
  const bearer = extractBearerToken(req);
  if (bearer) {
    try {
      const decoded = await auth.verifyIdToken(bearer, true);
      return { actor: claimsToActor(decoded), viaCookie: false, decoded };
    } catch {
      return null;
    }
  }
  const cookies = parseCookies(req);
  const sessionCookie = cookies[SESSION_COOKIE_NAME];
  if (sessionCookie && typeof auth.verifySessionCookie === 'function') {
    try {
      const decoded = await auth.verifySessionCookie(sessionCookie, true);
      return { actor: claimsToActor(decoded), viaCookie: true, decoded };
    } catch {
      return null;
    }
  }
  return null;
}

export async function requirePlatformStaffRequest(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  options?: { isMutation?: boolean }
): Promise<{ actor: VerifiedActor; store: Awaited<ReturnType<typeof getFirebaseAdminRuntime>>['store'] }> {
  if (!applyCorsAndCheckOrigin(req, res)) {
    throw new ServerlessHttpError('ORIGIN_NOT_ALLOWED', 'Cross-origin request rejected.', 403);
  }
  const { store, auth } = await getFirebaseAdminRuntime();
  const resolved = await resolveSessionFromRequest(req, auth);
  if (!resolved) {
    throw new ServerlessHttpError(
      'UNAUTHENTICATED',
      'Valid Platform Developer authentication is required.',
      401
    );
  }
  if (
    resolved.actor.accountCategory !== 'PLATFORM_STAFF' ||
    resolved.actor.tenantId !== '__PLATFORM__'
  ) {
    throw new ServerlessHttpError(
      'FORBIDDEN_TRUST_BOUNDARY',
      'Institutional accounts cannot access /devographics endpoints.',
      403
    );
  }

  if (options?.isMutation && resolved.viaCookie) {
    const cookies = parseCookies(req);
    const cookieCsrf = cookies[CSRF_COOKIE_NAME] || '';
    const headerCsrfRaw = req.headers?.['x-csrf-token'];
    const headerCsrf =
      typeof headerCsrfRaw === 'string'
        ? headerCsrfRaw.trim()
        : Array.isArray(headerCsrfRaw) && headerCsrfRaw[0]
          ? String(headerCsrfRaw[0]).trim()
          : '';
    if (!cookieCsrf || !headerCsrf || !timingSafeEqualString(headerCsrf, cookieCsrf)) {
      throw new ServerlessHttpError('INVALID_CSRF_TOKEN', 'Missing or invalid CSRF token.', 403);
    }
  }

  return { actor: resolved.actor, store };
}

async function signInWithFirebasePasswordServerSide(
  email: string,
  password: string
): Promise<{ idToken: string; localId: string; displayName?: string }> {
  const webCfg = getPublicFirebaseWebEnvConfig();
  if (!webCfg.configured || !webCfg.config?.apiKey) {
    throw new ServerlessHttpError(
      'FIREBASE_WEB_CONFIG_MISSING',
      'FIREBASE_API_KEY, FIREBASE_PROJECT_ID, and FIREBASE_APP_ID must be configured to sign in with email and password.',
      503
    );
  }
  const endpoint = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(webCfg.config.apiKey)}`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
  } catch {
    throw new ServerlessHttpError(
      'FIREBASE_AUTH_UNREACHABLE',
      'Unable to reach Firebase Authentication service right now.',
      503
    );
  }

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || typeof data?.idToken !== 'string') {
    const rawError = data?.error as { message?: unknown } | undefined;
    const errMessage =
      typeof rawError?.message === 'string' ? rawError.message : 'INVALID_LOGIN_CREDENTIALS';
    if (/TOO_MANY_ATTEMPTS/i.test(errMessage)) {
      throw new ServerlessHttpError(
        'RATE_LIMITED',
        'Too many failed sign-in attempts. Please wait and try again.',
        429
      );
    }
    if (/USER_DISABLED/i.test(errMessage)) {
      throw new ServerlessHttpError('ACCOUNT_DISABLED', 'This account has been disabled.', 403);
    }
    throw new ServerlessHttpError(
      'INVALID_CREDENTIALS',
      'Invalid developer email or password.',
      401
    );
  }

  return {
    idToken: data.idToken,
    localId: typeof data.localId === 'string' ? data.localId : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : undefined,
  };
}

export async function handleDeveloperAuthStatus(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const adminCfg = getFirebaseAdminEnvConfig();
  const webCfg = getPublicFirebaseWebEnvConfig();
  const bootstrapPolicy = getPlatformOwnerBootstrapPolicy();
  const canonicalAppUrl = resolveCanonicalAppUrl();

  let ownerConfigured = false;
  let ownerClaimIncomplete = false;
  let authenticated = false;
  let trustBoundary: 'PLATFORM_DEVELOPER' | 'INSTITUTIONAL_TENANT' | null = null;
  let authPayload: ReturnType<typeof buildPlatformAuthPayload> | null = null;
  let statusWarning: string | null = null;

  if (adminCfg.configured && !webCfg.projectMismatch) {
    try {
      const { store, auth } = await getFirebaseAdminRuntime();
      const ownerDoc = await store.runTransaction((tx) => tx.get('platform/owner'));
      ownerConfigured = Boolean(ownerDoc && ownerDoc.claimsMinted !== false);
      ownerClaimIncomplete = Boolean(ownerDoc && ownerDoc.claimsMinted === false);

      const resolved = await resolveSessionFromRequest(req, auth);
      if (resolved) {
        if (
          resolved.actor.accountCategory === 'PLATFORM_STAFF' &&
          resolved.actor.tenantId === '__PLATFORM__'
        ) {
          authenticated = true;
          trustBoundary = 'PLATFORM_DEVELOPER';
          const cookies = parseCookies(req);
          const csrfToken = cookies[CSRF_COOKIE_NAME] || crypto.randomBytes(24).toString('hex');
          authPayload = buildPlatformAuthPayload(
            resolved.actor,
            csrfToken,
            typeof resolved.decoded.name === 'string' ? resolved.decoded.name : undefined
          );
        } else {
          authenticated = true;
          trustBoundary = 'INSTITUTIONAL_TENANT';
        }
      }
    } catch (err) {
      const safe = describeSafeServerError(err);
      console.error('[developer-auth:status]', safe.name, safe.code || '', safe.message);
      statusWarning =
        err instanceof ServerlessHttpError
          ? err.message
          : 'Unable to verify Firebase Admin status right now.';
    }
  } else if (webCfg.projectMismatch) {
    statusWarning =
      'Client FIREBASE_PROJECT_ID and server FIREBASE_ADMIN_PROJECT_ID do not match.';
  } else {
    statusWarning =
      'Firebase Admin credentials are not configured on the server yet.';
  }

  sendJson(res, 200, {
    ok: true,
    authenticated,
    ownerConfigured,
    ownerClaimIncomplete,
    configuredViaEnvironment: bootstrapPolicy.configured,
    bootstrapConfigured: bootstrapPolicy.configured,
    bootstrapMode: bootstrapPolicy.mode,
    requiresFirebaseAuth: true,
    authMode: 'firebase_auth',
    firebaseAdminConfigured: adminCfg.configured,
    firebaseAdminConfigIssues: adminCfg.issues.map((i) => ({
      variable: i.variable,
      code: i.code,
    })),
    projectId: webCfg.config?.projectId || adminCfg.projectId || null,
    canonicalAppUrl,
    trustBoundary,
    warning: statusWarning,
    auth: authPayload,
  });
}

export async function handleDeveloperAuthClaimOwner(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  if (!applyCorsAndCheckOrigin(req, res)) {
    throw new ServerlessHttpError('ORIGIN_NOT_ALLOWED', 'Cross-origin request rejected.', 403);
  }

  const { token: bearerToken, malformed } = inspectBearerHeader(req);
  if (malformed || !bearerToken) {
    throw new ServerlessHttpError(
      'AUTH_REQUIRED',
      malformed
        ? 'Malformed Authorization header. Expected Authorization: Bearer <Firebase ID token>.'
        : 'Sign in with Firebase Authentication and submit a verified ID token to claim Platform Ownership.',
      401,
      { category: 'AUTH_REQUIRED' }
    );
  }

  const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
  const webCfg = getPublicFirebaseWebEnvConfig();
  const adminCfg = getFirebaseAdminEnvConfig();

  if (webCfg.projectMismatch) {
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_CONFIGURATION_ERROR',
      'Client FIREBASE_PROJECT_ID and server FIREBASE_ADMIN_PROJECT_ID do not match.',
      503,
      { category: 'FIREBASE_ADMIN_CONFIGURATION_ERROR' }
    );
  }

  const { store, auth } = await getFirebaseAdminRuntime();

  const claimed = await claimPlatformOwnerAuthoritative(store, auth, {
    idToken: bearerToken,
    displayName: typeof body.name === 'string' ? body.name : undefined,
    bootstrapSecret:
      typeof body.bootstrapSecret === 'string' ? body.bootstrapSecret : undefined,
    projectId: adminCfg.projectId || webCfg.config?.projectId || null,
  });

  const csrfToken = crypto.randomBytes(24).toString('hex');
  // Do NOT mint a session cookie from the pre-claims idToken: the client refreshes
  // getIdToken(true) immediately and exchanges it via POST /api/v1/developer/auth/login
  // so the HttpOnly session cookie carries the newly minted PLATFORM_OWNER claims.
  setDeveloperCookies(req, res, null, csrfToken);

  const actor: VerifiedActor = {
    uid: claimed.ownerUid,
    email: claimed.email,
    accountCategory: 'PLATFORM_STAFF',
    tenantId: '__PLATFORM__',
    canonicalRole: 'PLATFORM_OWNER',
    studentId: null,
    permissions: Array.isArray(claimed.claims.permissions)
      ? (claimed.claims.permissions as string[])
      : [],
  };

  sendJson(res, 201, {
    ok: true,
    trustBoundary: 'PLATFORM_DEVELOPER',
    requiresTokenRefresh: true,
    resumedPartialClaim: claimed.resumedPartialClaim,
    sessionCookieIssued: false,
    auth: buildPlatformAuthPayload(actor, csrfToken, claimed.name),
  });
}

export async function handleDeveloperAuthLogin(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  if (!applyCorsAndCheckOrigin(req, res)) {
    throw new ServerlessHttpError('ORIGIN_NOT_ALLOWED', 'Cross-origin request rejected.', 403);
  }

  const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
  const bearer = extractBearerToken(req);
  const bodyToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';

  let idToken = bearer || bodyToken;
  let fallbackDisplayName: string | undefined;

  if (!idToken) {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ServerlessHttpError(
        'VALIDATION_ERROR',
        'A valid developer email address is required.',
        400
      );
    }
    if (!password) {
      throw new ServerlessHttpError('VALIDATION_ERROR', 'Password is required.', 400);
    }
    const signedIn = await signInWithFirebasePasswordServerSide(email, password);
    idToken = signedIn.idToken;
    fallbackDisplayName = signedIn.displayName;
  }

  const { auth } = await getFirebaseAdminRuntime();
  let decoded: Record<string, unknown>;
  try {
    decoded = await auth.verifyIdToken(idToken, true);
  } catch {
    throw new ServerlessHttpError(
      'INVALID_ID_TOKEN',
      'Firebase ID token is invalid, expired, or revoked.',
      401,
      { category: 'INVALID_ID_TOKEN' }
    );
  }

  const actor = claimsToActor(decoded);
  if (actor.accountCategory !== 'PLATFORM_STAFF' || actor.tenantId !== '__PLATFORM__') {
    throw new ServerlessHttpError(
      'FORBIDDEN_TRUST_BOUNDARY',
      'This account does not hold Platform Developer authorization.',
      403
    );
  }

  const csrfToken = crypto.randomBytes(24).toString('hex');
  let sessionCookie: string | null = null;
  if (typeof auth.createSessionCookie === 'function') {
    try {
      sessionCookie = await auth.createSessionCookie(idToken, { expiresIn: SESSION_EXPIRES_MS });
    } catch {
      sessionCookie = null;
    }
  }
  setDeveloperCookies(req, res, sessionCookie, csrfToken);

  const displayName =
    (typeof decoded.name === 'string' && decoded.name.trim()) || fallbackDisplayName;

  sendJson(res, 200, {
    ok: true,
    trustBoundary: 'PLATFORM_DEVELOPER',
    auth: buildPlatformAuthPayload(actor, csrfToken, displayName),
  });
}

export async function handleDeveloperAuthLogout(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  applyCorsAndCheckOrigin(req, res);
  clearDeveloperCookies(req, res);
  sendJson(res, 200, { ok: true });
}

export async function handleDeveloperInstitutionRequestsList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const rows = await store.runTransaction((tx) => tx.list('institutionAccessRequests'));
  const sanitized = rows
    .map((r) => {
      const { accessCodeHash: _hidden, ...rest } = r.data;
      return { id: r.id, ...rest };
    })
    .sort((a, b) =>
      String((b as DocRecord).submittedAt || '').localeCompare(
        String((a as DocRecord).submittedAt || '')
      )
    );
  sendJson(res, 200, { ok: true, institutionRequests: sanitized });
}

export async function handleDeveloperInstitutionRequestReview(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  requestId: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
  const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
  const status = String(body.status || '').trim().toUpperCase();
  const allowed = new Set(['UNDER_REVIEW', 'APPROVED', 'REJECTED']);
  if (!allowed.has(status)) {
    throw new ServerlessHttpError(
      'INVALID_STATUS',
      'Review status must be UNDER_REVIEW, APPROVED, or REJECTED.',
      400
    );
  }
  const decisionNotes =
    typeof body.decisionNotes === 'string' && body.decisionNotes.trim()
      ? body.decisionNotes.trim().slice(0, 1000)
      : `Marked ${status} by platform developer.`;

  const updated = await store.runTransaction(async (tx) => {
    const existing = await tx.get(`institutionAccessRequests/${requestId}`);
    if (!existing) {
      throw new ServerlessHttpError('REQUEST_NOT_FOUND', 'Institution access request not found.', 404);
    }
    const nowIso = new Date().toISOString();
    const patch = {
      status,
      reviewedByDeveloperId: actor.uid,
      reviewDecisionNotes: decisionNotes,
      updatedAt: nowIso,
    };
    tx.update(`institutionAccessRequests/${requestId}`, patch);
    const merged: DocRecord = { ...existing, ...patch };
    const { accessCodeHash: _hidden, ...rest } = merged;
    return rest;
  });

  sendJson(res, 200, { ok: true, institutionRequest: updated });
}

export async function handleDeveloperOverview(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const summary = await store.runTransaction(async (tx) => {
    const [tenants, accessReqs] = await Promise.all([
      tx.list('tenants'),
      tx.list('institutionAccessRequests'),
    ]);
    return {
      institutionsCount: tenants.filter(
        (t) => t.id !== '__PLATFORM__' && t.id !== PLATFORM_FIRESTORE_TENANT_ID
      ).length,
      activeInstitutionsCount: tenants.filter(
        (t) =>
          t.id !== '__PLATFORM__' &&
          t.id !== PLATFORM_FIRESTORE_TENANT_ID &&
          t.data.lifecycleState === 'ACTIVE'
      ).length,
      pendingAccessRequestsCount: accessReqs.filter(
        (r) => r.data.status === 'REQUESTED' || r.data.status === 'UNDER_REVIEW'
      ).length,
      totalAccessRequestsCount: accessReqs.length,
    };
  });
  sendJson(res, 200, {
    ok: true,
    overview: {
      ...summary,
      canonicalAppUrl: resolveCanonicalAppUrl(),
      runtime: 'vercel_serverless',
    },
  });
}

export async function handleDeveloperHealth(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  await requirePlatformStaffRequest(req, res);
  const webCfg = getPublicFirebaseWebEnvConfig();
  sendJson(res, 200, {
    ok: true,
    health: {
      runtime: 'vercel_serverless',
      storage: {
        activeProvider: 'firebase_firestore',
        connectionStatus: 'CONNECTED',
        schemaVersion: 'firebase_v1',
      },
      firebase: {
        environmentMode: webCfg.environmentMode,
        projectId: webCfg.config?.projectId || null,
        rtdbConfigured: webCfg.rtdbConfigured,
      },
      canonicalAppUrl: resolveCanonicalAppUrl(),
      timestamp: new Date().toISOString(),
    },
  });
}

export async function handleDeveloperInstitutionsList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const tenants = await store.runTransaction((tx) => tx.list('tenants'));
  sendJson(res, 200, {
    ok: true,
    institutions: tenants
      .filter((t) => t.id !== '__PLATFORM__' && t.id !== PLATFORM_FIRESTORE_TENANT_ID)
      .map((t) => ({ tenantId: t.id, ...t.data })),
  });
}

export async function handleDeveloperPlatformRequestsList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  await requirePlatformStaffRequest(req, res);
  sendJson(res, 200, { ok: true, requests: [] });
}

export async function handleDeveloperModulesList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  await requirePlatformStaffRequest(req, res);
  sendJson(res, 200, {
    ok: true,
    storageCapabilities: [],
    modules: [],
  });
}

export async function handleDeveloperAuditList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const events = await store.runTransaction((tx) =>
    tx.list(`tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`)
  );
  const sorted = events
    .map((e) => ({ id: e.id, ...e.data }))
    .sort((a, b) => Number((b as DocRecord).seq || 0) - Number((a as DocRecord).seq || 0))
    .slice(0, 80);
  sendJson(res, 200, { ok: true, auditTrail: sorted });
}
