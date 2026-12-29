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
import {
  prepareAuditHeadTx,
  syncAccessRequestDecisionTx,
  writeAuditTx,
} from './developerLifecycleHandler.js';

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
      'Institutional accounts cannot access /dev (Platform Developer) endpoints.',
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

  const result = await store.runTransaction((tx) =>
    syncAccessRequestDecisionTx(
      tx,
      requestId,
      status as 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED',
      actor,
      decisionNotes
    )
  );

  sendJson(res, 200, {
    ok: true,
    institutionRequest: result.institutionRequest,
    institution: result.tenant,
    approvalId: result.approvalId,
  });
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
    const insts = tenants.filter(
      (t) => t.id !== '__PLATFORM__' && t.id !== PLATFORM_FIRESTORE_TENANT_ID
    );
    const activeInstitutions = insts.filter((t) => t.data.lifecycleState === 'ACTIVE').length;
    const pendingAccessRequests = accessReqs.filter(
      (r) =>
        r.data.status === 'REQUESTED' ||
        r.data.status === 'PENDING_REVIEW' ||
        r.data.status === 'UNDER_REVIEW'
    ).length;
    return {
      institutionsCount: insts.length,
      activeInstitutionsCount: activeInstitutions,
      pendingAccessRequestsCount: pendingAccessRequests,
      totalAccessRequestsCount: accessReqs.length,
      counts: {
        totalInstitutions: insts.length,
        activeInstitutions,
        pendingAccessRequests,
        openPlatformRequests: 0,
        pendingGitHubSync: 0,
      },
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
  const adminCfg = getFirebaseAdminEnvConfig();
  const configuredVariables: string[] = [];
  if (webCfg.configured) configuredVariables.push('FIREBASE_PROJECT_ID', 'FIREBASE_API_KEY', 'FIREBASE_APP_ID');
  if (adminCfg.configured) configuredVariables.push('FIREBASE_ADMIN_PROJECT_ID', 'FIREBASE_ADMIN_CLIENT_EMAIL', 'FIREBASE_ADMIN_PRIVATE_KEY');
  if (webCfg.rtdbConfigured || (process.env.FIREBASE_ADMIN_DATABASE_URL || '').trim()) {
    configuredVariables.push('FIREBASE_DATABASE_URL');
  }
  const sessionSecretConfigured = (process.env.SESSION_SECRET || '').trim().length >= 32;
  if (sessionSecretConfigured) configuredVariables.push('SESSION_SECRET');
  const cronSecretConfigured = Boolean((process.env.CRON_SECRET || '').trim());
  if (cronSecretConfigured) configuredVariables.push('CRON_SECRET');
  const warnings = adminCfg.issues.map((i) => ({
    variable: i.variable,
    message: i.message,
  }));
  sendJson(res, 200, {
    ok: true,
    health: {
      runtime: 'vercel_serverless',
      storage: {
        activeProvider: 'firebase_firestore',
        connectionStatus: adminCfg.configured ? 'CONNECTED' : 'UNCONFIGURED',
        schemaVersion: 'firebase_v1',
      },
      firebase: {
        environmentMode: webCfg.environmentMode,
        projectId: adminCfg.projectId || webCfg.config?.projectId || null,
        firestoreDatabaseId: adminCfg.firestoreDatabaseId || '(default)',
        rtdbConfigured: webCfg.rtdbConfigured,
      },
      configValidation: {
        valid: adminCfg.configured && !webCfg.projectMismatch,
        firebaseConfigured: webCfg.configured,
        firebaseAdminConfigured: adminCfg.configured,
        configuredVariables,
        warnings,
        cronSecretConfigured,
      },
      sessionSecurity: {
        appUrl: resolveCanonicalAppUrl(),
        sessionSecretConfigured,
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

const VALID_DEV_REQUEST_STATES = new Set([
  'SUBMITTED',
  'ISSUE_CREATED',
  'UNDER_REVIEW',
  'ACCEPTED',
  'NEEDS_INFORMATION',
  'REJECTED',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
]);

const PLATFORM_MODULE_DEFINITIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'allocationEngine', label: '20/15/5 Allocation Engine & Waiting Room' },
  { key: 'floorPlanVisualizer', label: 'Interactive Floor Plan & Revision Governance' },
  { key: 'hierarchyAndRoles', label: 'Organization Hierarchy & RBAC Authority Graph' },
  { key: 'policyEngine', label: 'Configurable Allocation & Disciplinary Policy Engine' },
  { key: 'feeLifecycle', label: 'Fee Verification, Key Dispatch & Clearance' },
  { key: 'complaintsAndTransfers', label: 'Complaints, Room Changes & Support Desk' },
  { key: 'brandingStudio', label: 'Tenant Branding & Terminology Studio' },
  { key: 'auditAndCompliance', label: 'Append-Only Hash-Chained Audit Ledger' },
];

const EXPORT_SENSITIVE_KEY_RE =
  /(password|passwd|secret|token|private_?key|csrf|session_?hash|api_?key|credential|salt)/i;

function deepRedactForExport(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => deepRedactForExport(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = EXPORT_SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : deepRedactForExport(v, depth + 1);
    }
    return out;
  }
  return value;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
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
  const { store } = await requirePlatformStaffRequest(req, res);
  const rows = store.listBounded
    ? await store.listBounded('platformRequests', 100)
    : await store.runTransaction(async (tx) => (await tx.list('platformRequests')).slice(0, 100));
  const requests = rows
    .map((r) => ({
      id: r.id,
      ...r.data,
      internalDeveloperNotes: Array.isArray(r.data.internalDeveloperNotes)
        ? r.data.internalDeveloperNotes
        : [],
      publicReplies: Array.isArray(r.data.publicReplies) ? r.data.publicReplies : [],
    }))
    .sort((a, b) =>
      String((b as DocRecord).updatedAt || (b as DocRecord).submittedAt || '').localeCompare(
        String((a as DocRecord).updatedAt || (a as DocRecord).submittedAt || '')
      )
    );
  sendJson(res, 200, { ok: true, requests });
}

export async function handleDeveloperPlatformRequestUpdate(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  requestId: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'PATCH') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
    return;
  }
  const { store, actor } = await requirePlatformStaffRequest(req, res, { isMutation: true });
  const cleanId = requestId.trim();
  if (!cleanId || cleanId.includes('/') || cleanId.length > 160 || /^__.*__$/.test(cleanId)) {
    throw new ServerlessHttpError('INVALID_REQUEST_ID', 'Invalid platform request ID.', 400);
  }
  const body = (await readJsonBody(req)) as Record<string, unknown>;
  const lifecycleState =
    typeof body.lifecycleState === 'string' ? body.lifecycleState.trim().toUpperCase() : '';
  if (lifecycleState && !VALID_DEV_REQUEST_STATES.has(lifecycleState)) {
    throw new ServerlessHttpError(
      'INVALID_LIFECYCLE_STATE',
      `Unsupported request lifecycle state '${lifecycleState}'.`,
      400
    );
  }
  const internalNote =
    typeof body.internalNote === 'string' ? body.internalNote.trim().slice(0, 2000) : '';
  const publicReply =
    typeof body.publicReply === 'string' ? body.publicReply.trim().slice(0, 2000) : '';
  const pullRequestUrl =
    typeof body.pullRequestUrl === 'string' ? body.pullRequestUrl.trim().slice(0, 500) : '';
  if (pullRequestUrl && !isSafeHttpsUrl(pullRequestUrl)) {
    throw new ServerlessHttpError(
      'INVALID_PULL_REQUEST_URL',
      'Pull request URL must be a valid https:// link.',
      400
    );
  }

  const updated = await store.runTransaction(async (tx) => {
    const existing = await tx.get(`platformRequests/${cleanId}`);
    if (!existing) {
      throw new ServerlessHttpError(
        'REQUEST_NOT_FOUND',
        `Platform request '${cleanId}' not found.`,
        404
      );
    }
    const auditCtx = await prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID);
    const now = new Date().toISOString();
    const notes = Array.isArray(existing.internalDeveloperNotes)
      ? [...existing.internalDeveloperNotes]
      : [];
    if (internalNote) {
      notes.push({
        id: `note_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        authorId: actor.uid,
        authorName: actor.email || actor.uid || 'Platform Developer',
        body: internalNote,
        createdAt: now,
      });
    }
    const replies = Array.isArray(existing.publicReplies) ? [...existing.publicReplies] : [];
    if (publicReply) {
      replies.push({
        id: `rep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        authorId: actor.uid,
        authorName: actor.email || actor.uid || 'Platform Support',
        body: publicReply,
        createdAt: now,
      });
    }
    const nextDoc: DocRecord = {
      ...existing,
      id: cleanId,
      lifecycleState: lifecycleState || existing.lifecycleState || 'UNDER_REVIEW',
      internalDeveloperNotes: notes,
      publicReplies: replies,
      ...(pullRequestUrl ? { pullRequestUrl } : {}),
      updatedAt: now,
      updatedByUid: actor.uid,
    };
    tx.set(`platformRequests/${cleanId}`, nextDoc);
    writeAuditTx(tx, auditCtx, {
      actor,
      action: 'PLATFORM_REQUEST_UPDATED',
      outcome: 'SUCCESS',
      category: 'GOVERNANCE',
      targetId: cleanId,
      reason: `Updated platform request ${String(existing.requestRef || cleanId)} to ${String(nextDoc.lifecycleState)}.`,
    });
    return nextDoc;
  });

  sendJson(res, 200, { ok: true, request: updated });
}

export async function handleDeveloperPlatformRequestSyncGitHub(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  requestId: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
  const cleanId = requestId.trim();
  if (!cleanId || cleanId.includes('/') || cleanId.length > 160 || /^__.*__$/.test(cleanId)) {
    throw new ServerlessHttpError('INVALID_REQUEST_ID', 'Invalid platform request ID.', 400);
  }
  const githubSync = await store.runTransaction(async (tx) => {
    const existing = await tx.get(`platformRequests/${cleanId}`);
    if (!existing) {
      throw new ServerlessHttpError(
        'REQUEST_NOT_FOUND',
        `Platform request '${cleanId}' not found.`,
        404
      );
    }
    const existingIssue =
      existing.githubIssue && typeof existing.githubIssue === 'object'
        ? (existing.githubIssue as DocRecord)
        : {};
    const nextSync: DocRecord = {
      ...existingIssue,
      syncStatus: 'SKIPPED_NOT_CONFIGURED',
      lastSyncAttemptAt: new Date().toISOString(),
      lastSyncError:
        'Optional GitHub App integration is not enabled on this serverless deployment. Track triage directly in the internal Request Desk.',
    };
    tx.set(`platformRequests/${cleanId}`, {
      ...existing,
      id: cleanId,
      githubIssue: nextSync,
      updatedAt: new Date().toISOString(),
    });
    return nextSync;
  });
  sendJson(res, 200, { ok: true, githubSync });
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
  const { store } = await requirePlatformStaffRequest(req, res);
  const adminCfg = getFirebaseAdminEnvConfig();
  const tenants = store.listBounded
    ? await store.listBounded('tenants', 100)
    : await store.runTransaction(async (tx) => (await tx.list('tenants')).slice(0, 100));
  const instDocs = tenants
    .filter((t) => t.id !== '__PLATFORM__' && t.id !== PLATFORM_FIRESTORE_TENANT_ID)
    .map((t) => t.data);

  const modules = PLATFORM_MODULE_DEFINITIONS.map((def) => {
    const enabledInstitutionCount = instDocs.filter((doc) => {
      const mods = doc.enabledModules;
      if (Array.isArray(mods)) return mods.includes(def.key);
      if (mods && typeof mods === 'object') return Boolean((mods as DocRecord)[def.key]);
      return false;
    }).length;
    return {
      key: def.key,
      label: def.label,
      enabledInstitutionCount,
    };
  });

  sendJson(res, 200, {
    ok: true,
    storageCapabilities: [
      {
        provider: 'firebase_firestore',
        displayName: 'Firebase Firestore (Serverless)',
        activeReplicaSetOrPool: adminCfg.firestoreDatabaseId,
        connectionStatus: adminCfg.configured ? 'CONNECTED' : 'UNCONFIGURED',
        supportsAcidTransactions: true,
        supportsAtomicRevisionPublishing: true,
        supportsConcurrentProductionAllocation: true,
      },
    ],
    modules,
  });
}

export async function handleDeveloperExportJson(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const collections = [
    { key: 'tenants', path: 'tenants' },
    { key: 'institutionAccessRequests', path: 'institutionAccessRequests' },
    { key: 'platformRequests', path: 'platformRequests' },
    { key: 'platformApprovals', path: 'platformApprovals' },
    { key: 'platformRoles', path: 'platformRoles' },
    { key: 'platformFeatureFlags', path: 'platformFeatureFlags' },
    { key: 'platformTemplates', path: 'platformTemplates' },
    { key: 'auditEvents', path: `tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents` },
  ];
  const entries = await Promise.all(
    collections.map(async (col) => {
      const rows = store.listBounded
        ? await store.listBounded(col.path, 100)
        : await store.runTransaction(async (tx) => (await tx.list(col.path)).slice(0, 100));
      return [
        col.key,
        rows.map((r) => deepRedactForExport({ id: r.id, ...r.data })),
      ] as const;
    })
  );
  const payload: Record<string, unknown> = {
    schemaVersion: 'dormex_portable_export_v1',
    exportedAt: new Date().toISOString(),
    storageProvider: 'firebase_firestore',
    boundedPerCollectionLimit: 100,
    collections: Object.fromEntries(entries),
  };
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, payload);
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
  const events = store.listBounded
    ? await store.listBounded(`tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`, 100)
    : await store.runTransaction((tx) =>
        tx.list(`tenants/${PLATFORM_FIRESTORE_TENANT_ID}/auditEvents`)
      );
  const sorted = events
    .map((e) => ({ id: e.id, ...e.data }))
    .sort((a, b) => Number((b as DocRecord).seq || 0) - Number((a as DocRecord).seq || 0))
    .slice(0, 80);
  sendJson(res, 200, { ok: true, auditTrail: sorted });
}

const PLATFORM_IDENTITY_DEFAULTS = {
  internalPlatformId: 'platform_core_accomm_v1',
  productName: 'DORMEX',
  productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
  logoMonogram: 'DX',
  supportEmail: 'support@dormex.local',
  brandAccentHex: '#0F4C81',
  defaultPageSize: 25,
  defaultPrioritySharePct: 25,
};

const ALLOWED_IDENTITY_KEYS = new Set([
  'productName',
  'productTagline',
  'logoMonogram',
  'supportEmail',
  'brandAccentHex',
  'defaultPageSize',
  'defaultPrioritySharePct',
  'reason',
  'expectedVersion',
]);

export async function handleDeveloperPlatformIdentityGet(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }
  const { store } = await requirePlatformStaffRequest(req, res);
  const saved = await store.runTransaction((tx) => tx.get('platform/identity'));
  sendJson(res, 200, {
    ok: true,
    platformIdentity: {
      ...PLATFORM_IDENTITY_DEFAULTS,
      ...(saved && typeof saved === 'object'
        ? {
            productName: typeof saved.productName === 'string' ? saved.productName : PLATFORM_IDENTITY_DEFAULTS.productName,
            productTagline: typeof saved.productTagline === 'string' ? saved.productTagline : PLATFORM_IDENTITY_DEFAULTS.productTagline,
            logoMonogram: typeof saved.logoMonogram === 'string' ? saved.logoMonogram : PLATFORM_IDENTITY_DEFAULTS.logoMonogram,
            supportEmail: typeof saved.supportEmail === 'string' ? saved.supportEmail : PLATFORM_IDENTITY_DEFAULTS.supportEmail,
            brandAccentHex: typeof saved.brandAccentHex === 'string' ? saved.brandAccentHex : PLATFORM_IDENTITY_DEFAULTS.brandAccentHex,
            defaultPageSize: typeof saved.defaultPageSize === 'number' ? saved.defaultPageSize : PLATFORM_IDENTITY_DEFAULTS.defaultPageSize,
            defaultPrioritySharePct:
              typeof saved.defaultPrioritySharePct === 'number'
                ? saved.defaultPrioritySharePct
                : PLATFORM_IDENTITY_DEFAULTS.defaultPrioritySharePct,
            version: typeof saved.version === 'number' ? saved.version : 1,
            updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
            updatedByEmail: typeof saved.updatedByEmail === 'string' ? saved.updatedByEmail : null,
          }
        : { version: 1, updatedAt: null, updatedByEmail: null }),
    },
    defaults: PLATFORM_IDENTITY_DEFAULTS,
  });
}

export async function handleDeveloperPlatformIdentityUpdate(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'PATCH') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
    return;
  }
  const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
  const allowed =
    actor.canonicalRole === 'PLATFORM_OWNER' ||
    actor.permissions.includes('platform:configure_identity');
  if (!allowed) {
    throw new ServerlessHttpError(
      'INSUFFICIENT_PERMISSION',
      'Only the Platform Owner or staff holding platform:configure_identity can update platform-wide identity and defaults.',
      403
    );
  }

  const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
  for (const key of Object.keys(body)) {
    if (!ALLOWED_IDENTITY_KEYS.has(key)) {
      throw new ServerlessHttpError(
        'UNKNOWN_CONFIG_KEY',
        `Configuration key '${key}' is not allowed or cannot be changed via Platform Identity settings.`,
        400
      );
    }
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5) {
    throw new ServerlessHttpError(
      'REASON_REQUIRED',
      'Enter an audit reason (minimum 5 characters) explaining why you changed platform configuration.',
      400
    );
  }

  const productName =
    body.productName === undefined
      ? undefined
      : typeof body.productName === 'string'
        ? body.productName.trim()
        : null;
  if (productName !== undefined && (!productName || productName.length < 2 || productName.length > 60)) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'productName must be 2–60 characters.', 400);
  }

  const productTagline =
    body.productTagline === undefined
      ? undefined
      : typeof body.productTagline === 'string'
        ? body.productTagline.trim()
        : null;
  if (productTagline !== undefined && (!productTagline || productTagline.length < 4 || productTagline.length > 180)) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'productTagline must be 4–180 characters.', 400);
  }

  const logoMonogram =
    body.logoMonogram === undefined
      ? undefined
      : typeof body.logoMonogram === 'string'
        ? body.logoMonogram.trim().toUpperCase()
        : null;
  if (logoMonogram !== undefined && (!logoMonogram || !/^[A-Z0-9]{1,4}$/.test(logoMonogram))) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'logoMonogram must be 1–4 uppercase letters or digits.', 400);
  }

  const supportEmail =
    body.supportEmail === undefined
      ? undefined
      : typeof body.supportEmail === 'string'
        ? body.supportEmail.trim().toLowerCase()
        : null;
  if (supportEmail !== undefined && (!supportEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail))) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'supportEmail must be a valid email address.', 400);
  }

  const brandAccentHex =
    body.brandAccentHex === undefined
      ? undefined
      : typeof body.brandAccentHex === 'string'
        ? body.brandAccentHex.trim().toUpperCase()
        : null;
  if (brandAccentHex !== undefined && (!brandAccentHex || !/^#[0-9A-F]{6}$/.test(brandAccentHex))) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'brandAccentHex must be a 6-digit hex color like #0F4C81.', 400);
  }

  const defaultPageSize =
    body.defaultPageSize === undefined ? undefined : Number(body.defaultPageSize);
  if (
    defaultPageSize !== undefined &&
    (!Number.isInteger(defaultPageSize) || defaultPageSize < 10 || defaultPageSize > 100)
  ) {
    throw new ServerlessHttpError('VALIDATION_ERROR', 'defaultPageSize must be an integer between 10 and 100.', 400);
  }

  const defaultPrioritySharePct =
    body.defaultPrioritySharePct === undefined ? undefined : Number(body.defaultPrioritySharePct);
  if (
    defaultPrioritySharePct !== undefined &&
    (!Number.isInteger(defaultPrioritySharePct) || defaultPrioritySharePct < 5 || defaultPrioritySharePct > 50)
  ) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'defaultPrioritySharePct must be an integer between 5 and 50 (default 25%).',
      400
    );
  }

  const expectedVersion =
    body.expectedVersion === undefined ? undefined : Number(body.expectedVersion);

  const saved = await store.runTransaction(async (tx) => {
    const existing = (await tx.get('platform/identity')) || {};
    const currentVersion = typeof existing.version === 'number' ? existing.version : 1;
    if (expectedVersion !== undefined && Number.isFinite(expectedVersion) && expectedVersion !== currentVersion) {
      throw new ServerlessHttpError(
        'CONFIG_VERSION_CONFLICT',
        `Configuration was updated by someone else (expected v${expectedVersion}, current v${currentVersion}). Refresh and retry.`,
        409
      );
    }
    const auditCtx = await prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID);
    const nowIso = new Date().toISOString();
    const nextDoc: DocRecord = {
      ...PLATFORM_IDENTITY_DEFAULTS,
      ...existing,
      ...(productName !== undefined ? { productName } : {}),
      ...(productTagline !== undefined ? { productTagline } : {}),
      ...(logoMonogram !== undefined ? { logoMonogram } : {}),
      ...(supportEmail !== undefined ? { supportEmail } : {}),
      ...(brandAccentHex !== undefined ? { brandAccentHex } : {}),
      ...(defaultPageSize !== undefined ? { defaultPageSize } : {}),
      ...(defaultPrioritySharePct !== undefined ? { defaultPrioritySharePct } : {}),
      version: currentVersion + 1,
      updatedAt: nowIso,
      updatedByUid: actor.uid,
      updatedByEmail: actor.email || actor.uid,
    };
    tx.set('platform/identity', nextDoc);
    writeAuditTx(tx, auditCtx, {
      actor,
      action: 'PLATFORM_IDENTITY_CONFIG_UPDATED',
      outcome: 'SUCCESS',
      category: 'GOVERNANCE',
      targetId: 'platform/identity',
      reason: `${reason} [v${nextDoc.version}, product=${nextDoc.productName}, pageSize=${nextDoc.defaultPageSize}, priorityShare=${nextDoc.defaultPrioritySharePct}%]`,
    });
    return nextDoc;
  });

  sendJson(res, 200, { ok: true, platformIdentity: saved });
}
