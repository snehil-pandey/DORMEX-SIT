/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for Institutional & Session Authentication:
 * - POST /api/v1/auth/login   (slug-scoped institutional sign-in against server-only scrypt hashes)
 * - GET  /api/v1/auth/session (supports Firebase platform Bearer AND signed institutional cookie)
 *
 * Security Invariants:
 * - Password hashes (`tenants/{tenantId}/adminInvites/*`, `tenants/{tenantId}/users/*`) are verified
 *   strictly server-side via `crypto.scryptSync` + `crypto.timingSafeEqual`. Never exposed to clients.
 * - Institutional cookies (`dormex_inst_session`) are strictly isolated from platform cookies
 *   (`dormex_fb_session`) and signed via HMAC-SHA256 using `SESSION_SECRET`.
 * - Firestore rules remain deny-by-default; login does NOT require opening client Firestore rules.
 */

import crypto from 'node:crypto';
import {
  applyCorsAndCheckOrigin,
  describeSafeServerError,
  getFirebaseAdminEnvConfig,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  timingSafeEqualString,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  authenticateBearerActor,
  getFirebaseAdminRuntime,
  type DocRecord,
} from '../firebaseAdminAllocation.js';
import { handlePreflight } from './routeUtils.js';

export const INST_SESSION_COOKIE_NAME = 'dormex_inst_session';
const INST_CSRF_COOKIE_NAME = 'dormex_inst_csrf';
const INST_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

let ephemeralFallbackKey: Buffer | null = null;
let warnedMissingSecret = false;

function isProductionRuntime(): boolean {
  const vercelEnv = (process.env.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'production') return true;
  if (vercelEnv === 'preview' || vercelEnv === 'development') return false;
  return (process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

function getInstitutionalSigningKey(): Buffer {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured.length >= 32) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (isProductionRuntime()) {
    throw new ServerlessHttpError(
      'SESSION_SECRET_NOT_CONFIGURED',
      'SESSION_SECRET must be set to a random value (>= 32 characters) in Vercel Production environment variables.',
      503
    );
  }
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      '[inst-auth] SESSION_SECRET is not set (or shorter than 32 chars). Using an ephemeral per-process signing key for non-production development only.'
    );
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return ephemeralFallbackKey;
}

interface InstitutionalSessionPayload {
  v: 1;
  uid: string;
  accountSource?: 'users' | 'adminInvites';
  sessionVersion?: number;
  tenantId: string;
  slug: string;
  email: string;
  name: string;
  canonicalRole: string;
  accountCategory: 'OFFICE_PERSONNEL' | 'ORDINARY_USER';
  studentId: string | null;
  csrfToken: string;
  iat: number;
  exp: number;
}

function signSessionPayload(payload: InstitutionalSessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getInstitutionalSigningKey())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string): InstitutionalSessionPayload | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;
  const expected = crypto
    .createHmac('sha256', getInstitutionalSigningKey())
    .update(encoded)
    .digest('base64url');
  if (!timingSafeEqualString(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as InstitutionalSessionPayload;
    if (
      !parsed ||
      parsed.v !== 1 ||
      !parsed.uid ||
      !parsed.tenantId ||
      parsed.tenantId === '__PLATFORM__' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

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

export function clearInstitutionalCookies(req: VercelLikeRequest, res: VercelLikeResponse): void {
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';
  appendSetCookie(
    res,
    `${INST_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`
  );
  appendSetCookie(
    res,
    `${INST_CSRF_COOKIE_NAME}=; SameSite=Lax; Path=/; Max-Age=0${secureAttr}`
  );
}

function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  if (!password || typeof storedHash !== 'string' || !storedHash.startsWith('scrypt:')) {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(hexDigest, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  } catch {
    return false;
  }
}

function isLoginEligibleLifecycle(stateRaw: unknown): boolean {
  const s = String(stateRaw || '').toUpperCase();
  return s === 'ACTIVE' || s === 'ACTIVE_INSTITUTION' || s === 'HANDOVER_PENDING';
}

function buildTenantSummary(tenantId: string, slug: string, tenantDoc: DocRecord) {
  return {
    tenantId,
    slug,
    institutionName: String(tenantDoc.institutionName || slug.toUpperCase()),
    systemDisplayName: String(tenantDoc.systemDisplayName || `${tenantDoc.institutionName || slug} Portal`),
    institutionLogoText: String(tenantDoc.institutionLogoText || slug.slice(0, 3).toUpperCase()),
    lifecycleState: String(tenantDoc.lifecycleState || 'ACTIVE'),
    accentColorHex: String(tenantDoc.accentColorHex || '#0F4C81'),
    primaryColorHex: String(tenantDoc.primaryColorHex || '#0F172A'),
    loginPageSubtitle: String(tenantDoc.loginPageSubtitle || ''),
    roleLabels:
      tenantDoc.roleLabels && typeof tenantDoc.roleLabels === 'object'
        ? (tenantDoc.roleLabels as Record<string, string>)
        : {
            CHIEF_WARDEN: 'Chief Warden',
            INSTITUTION_ADMIN: 'Institution Admin',
            INSTITUTION_OWNER: 'Institution Owner',
            HOSTEL_OFFICE: 'Hostel Office',
            WARDEN: 'Warden',
            DEPUTY_WARDEN: 'Deputy Warden',
            STUDENT: 'Student Resident',
          },
    terminology:
      tenantDoc.terminology && typeof tenantDoc.terminology === 'object'
        ? (tenantDoc.terminology as Record<string, string>)
        : {
            buildingSingular: 'Hostel',
            buildingPlural: 'Hostels',
            roomSingular: 'Room',
            roomPlural: 'Rooms',
            seatSingular: 'Cot',
            seatPlural: 'Cots',
          },
    enabledModules:
      tenantDoc.enabledModules && typeof tenantDoc.enabledModules === 'object'
        ? tenantDoc.enabledModules
        : {
            allocationEngine: true,
            floorPlanCad: true,
            complaintsAndMaintenance: true,
            policyEngine: true,
          },
  };
}

function buildInstitutionalAuthPayload(
  payload: InstitutionalSessionPayload,
  tenantSummary: ReturnType<typeof buildTenantSummary>
) {
  return {
    sessionId: `inst_${payload.uid.slice(0, 12)}`,
    csrfToken: payload.csrfToken,
    user: {
      id: payload.uid,
      tenantId: payload.tenantId,
      canonicalRole: payload.canonicalRole,
      accountCategory: payload.accountCategory,
      name: payload.name,
      email: payload.email,
      studentId: payload.studentId,
      active: true,
      sessionVersion: 1,
    },
    tenant: tenantSummary,
    effectivePermissions:
      payload.canonicalRole === 'STUDENT'
        ? ['complaint:submit', 'allocation:join_queue']
        : ['tenant:read', 'allocation:configure_cycle', 'building:propose'],
    issuedAt: new Date(payload.iat).toISOString(),
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

function buildMinimalScopedState(
  tenantSummary: ReturnType<typeof buildTenantSummary>,
  payload: InstitutionalSessionPayload,
  extras?: {
    buildings?: DocRecord[];
    cycles?: DocRecord[];
    students?: DocRecord[];
    complaints?: DocRecord[];
  }
) {
  const userRecord = {
    id: payload.uid,
    tenantId: payload.tenantId,
    name: payload.name,
    email: payload.email,
    internalRoleId: `role_${payload.canonicalRole.toLowerCase()}`,
    canonicalRole: payload.canonicalRole,
    accountCategory: payload.accountCategory,
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: payload.studentId,
    active: true,
    appointedBy: 'system',
    appointedAt: new Date(payload.iat).toISOString(),
    sessionVersion: 1,
  };
  return {
    schemaVersion: 2,
    platformIdentity: {
      platformId: 'platform_core_accomm_v1',
      productName: 'DORMEX',
      productTagline: 'Institutional Accommodation & Spatial Governance Platform',
      supportEmail: 'support@dormex.local',
      brandAccentHex: '#0F4C81',
    },
    tenants: [tenantSummary],
    users: [userRecord],
    roles: [],
    orgUnits: [],
    buildings: extras?.buildings || [],
    floors: [],
    rooms: [],
    seats: [],
    cycles: extras?.cycles || [],
    pools: [],
    waitingRoom: [],
    students: extras?.students || [],
    complaints: extras?.complaints || [],
    roomChangeRequests: [],
    deputyActions: [],
    auditEvents: [],
    floorPlanRevisions: [],
    hierarchyRevisions: [],
    policies: [],
    notifications: [],
    physicalContainmentEdges: [],
    orgMembershipEdges: [],
    reportingEdges: [],
    authorityEdges: [],
    occupancyEdges: [],
  };
}

export async function handleInstitutionalLogin(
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
  const rawSlug = String(body.institutionSlug || '').trim().toLowerCase();
  const rawTenantId = String(body.tenantId || '').trim();
  const identifier = String(body.identifier || body.email || '').trim().toLowerCase();
  const password = String(body.password || '');

  if (!rawSlug && !rawTenantId) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'Institution portal slug (for example, sit) is required.',
      400
    );
  }
  if (!identifier || !password) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'Institutional email or registration number and password are required.',
      400
    );
  }

  if (!getFirebaseAdminEnvConfig().configured) {
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_NOT_CONFIGURED',
      'Server authentication is not configured yet in this environment. Verify Firebase Admin environment variables on Vercel.',
      503
    );
  }

  const { store } = await getFirebaseAdminRuntime();
  const lookup = await store.runTransaction(async (tx) => {
    let tenantId = rawTenantId;
    let tenantDoc: DocRecord | null = null;

    if (tenantId) {
      tenantDoc = await tx.get(`tenants/${tenantId}`);
    } else {
      const matched = await tx.list('tenants', [{ field: 'slug', op: '==', value: rawSlug }]);
      if (matched.length > 0) {
        tenantId = matched[0].id;
        tenantDoc = matched[0].data;
      }
    }

    if (!tenantDoc || !tenantId) {
      return { status: 'TENANT_NOT_FOUND' as const };
    }
    if (!isLoginEligibleLifecycle(tenantDoc.lifecycleState)) {
      return {
        status: 'TENANT_NOT_ACTIVE' as const,
        lifecycleState: String(tenantDoc.lifecycleState || 'DRAFT'),
        slug: String(tenantDoc.slug || rawSlug),
      };
    }

    // Check server-only provisioned admin invites & institutional user records
    const [adminInvites, users, buildings, cycles] = await Promise.all([
      tx.list(`tenants/${tenantId}/adminInvites`, [{ field: 'email', op: '==', value: identifier }]),
      tx.list(`tenants/${tenantId}/users`, [{ field: 'email', op: '==', value: identifier }]),
      tx.list(`tenants/${tenantId}/buildings`, []),
      tx.list(`tenants/${tenantId}/allocationCycles`, []),
    ]);

    let accountDoc: DocRecord | null = null;
    let accountId = '';
    let accountSource: 'users' | 'adminInvites' = 'users';

    for (const row of users) {
      const hash = typeof row.data.passwordHash === 'string' ? row.data.passwordHash : '';
      if (hash && verifyPasswordScrypt(password, hash)) {
        if (row.data.active === false || row.data.activationStatus === 'SUSPENDED') {
          return { status: 'ACCOUNT_DISABLED' as const };
        }
        accountDoc = row.data;
        accountId = row.id;
        accountSource = 'users';
        break;
      }
    }

    if (!accountDoc) {
      for (const row of adminInvites) {
        const hash = typeof row.data.passwordHash === 'string' ? row.data.passwordHash : '';
        if (hash && verifyPasswordScrypt(password, hash)) {
          if (row.data.active === false || row.data.activationStatus === 'SUSPENDED') {
            return { status: 'ACCOUNT_DISABLED' as const };
          }
          accountDoc = row.data;
          accountId = row.id;
          accountSource = 'adminInvites';
          break;
        }
      }
    }

    // Support student registration number login if present
    if (!accountDoc && !identifier.includes('@')) {
      const regMatches = await tx.list(`tenants/${tenantId}/users`, [
        { field: 'registrationNumber', op: '==', value: identifier.toUpperCase() },
      ]);
      for (const row of regMatches) {
        const hash = typeof row.data.passwordHash === 'string' ? row.data.passwordHash : '';
        if (hash && verifyPasswordScrypt(password, hash)) {
          if (row.data.active === false || row.data.activationStatus === 'SUSPENDED') {
            return { status: 'ACCOUNT_DISABLED' as const };
          }
          accountDoc = row.data;
          accountId = row.id;
          accountSource = 'users';
          break;
        }
      }
    }

    if (!accountDoc) {
      return { status: 'INVALID_CREDENTIALS' as const };
    }

    return {
      status: 'OK' as const,
      tenantId,
      tenantDoc,
      accountId,
      accountSource,
      accountDoc,
      buildings: buildings.map((b) => ({ id: b.id, ...b.data })),
      cycles: cycles.map((c) => ({ id: c.id, ...c.data })),
    };
  });

  if (lookup.status === 'TENANT_NOT_FOUND') {
    throw new ServerlessHttpError(
      'INSTITUTION_NOT_FOUND',
      `No active institutional portal exists for slug '${rawSlug || rawTenantId}'. Check /institutions for the exact slug.`,
      404
    );
  }
  if (lookup.status === 'TENANT_NOT_ACTIVE') {
    const stateUpper = lookup.lifecycleState.toUpperCase();
    if (stateUpper === 'SUSPENDED' || stateUpper === 'ARCHIVED') {
      throw new ServerlessHttpError(
        'INSTITUTION_SUSPENDED',
        `Portal '/i/${lookup.slug}' is currently ${stateUpper}. Sign-in is temporarily disabled. Contact the Platform Owner to restore access.`,
        403
      );
    }
    throw new ServerlessHttpError(
      'INSTITUTION_INACTIVE',
      `Portal '/i/${lookup.slug}' is currently ${stateUpper}. Complete 10-Step Provisioning in /dev/institutions before signing in.`,
      403
    );
  }
  if (lookup.status === 'ACCOUNT_DISABLED') {
    throw new ServerlessHttpError(
      'ACCOUNT_DISABLED',
      'This institutional account is currently inactive or suspended.',
      403
    );
  }
  if (lookup.status !== 'OK') {
    throw new ServerlessHttpError(
      'INVALID_CREDENTIALS',
      'Invalid institutional email, registration number, or password.',
      401
    );
  }

  const slug = String(lookup.tenantDoc.slug || rawSlug);
  const canonicalRole = String(lookup.accountDoc.canonicalRole || 'CHIEF_WARDEN').toUpperCase();
  const accountCategory: 'OFFICE_PERSONNEL' | 'ORDINARY_USER' =
    canonicalRole === 'STUDENT' || lookup.accountDoc.accountCategory === 'ORDINARY_USER'
      ? 'ORDINARY_USER'
      : 'OFFICE_PERSONNEL';

  const nowMs = Date.now();
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const payload: InstitutionalSessionPayload = {
    v: 1,
    uid: lookup.accountId,
    accountSource: lookup.accountSource,
    sessionVersion: Number(lookup.accountDoc.sessionVersion || 1),
    tenantId: lookup.tenantId,
    slug,
    email: String(lookup.accountDoc.email || identifier),
    name: String(lookup.accountDoc.fullName || lookup.accountDoc.name || identifier),
    canonicalRole,
    accountCategory,
    studentId:
      typeof lookup.accountDoc.studentId === 'string' && lookup.accountDoc.studentId
        ? lookup.accountDoc.studentId
        : null,
    csrfToken,
    iat: nowMs,
    exp: nowMs + INST_SESSION_TTL_MS,
  };

  const signed = signSessionPayload(payload);
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';
  const maxAgeSec = Math.floor(INST_SESSION_TTL_MS / 1000);
  appendSetCookie(
    res,
    `${INST_SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secureAttr}`
  );
  appendSetCookie(
    res,
    `${INST_CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secureAttr}`
  );

  const tenantSummary = buildTenantSummary(lookup.tenantId, slug, lookup.tenantDoc);
  const authPayload = buildInstitutionalAuthPayload(payload, tenantSummary);
  const scopedState = buildMinimalScopedState(tenantSummary, payload, {
    buildings: lookup.buildings,
    cycles: lookup.cycles,
  });

  const redirectPath =
    canonicalRole === 'STUDENT'
      ? `/app/student`
      : canonicalRole === 'HOSTEL_OFFICE'
        ? `/app/hostel-office`
        : canonicalRole === 'WARDEN'
          ? `/app/warden`
          : canonicalRole === 'DEPUTY_WARDEN'
            ? `/app/deputy-warden`
            : `/app/chief-warden`;

  sendJson(res, 200, {
    ok: true,
    trustBoundary: 'INSTITUTIONAL_TENANT',
    auth: authPayload,
    state: scopedState,
    redirectPath,
  });
}

export async function handleAuthSession(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);

  // 1. Check Bearer Firebase ID token (Platform Staff / Firebase Auth clients)
  const rawAuth = req.headers?.authorization;
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  const match = typeof authHeader === 'string' ? /^Bearer\s+(.+)$/i.exec(authHeader.trim()) : null;
  const token = match ? match[1].trim() : null;

  if (token && getFirebaseAdminEnvConfig().configured) {
    try {
      const { auth } = await getFirebaseAdminRuntime();
      const actor = await authenticateBearerActor(auth, token);
      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        trustBoundary:
          actor.accountCategory === 'PLATFORM_STAFF'
            ? 'PLATFORM_DEVELOPER'
            : 'INSTITUTIONAL_TENANT',
        actor: {
          uid: actor.uid,
          tenantId: actor.tenantId,
          accountCategory: actor.accountCategory,
          canonicalRole: actor.canonicalRole,
          studentId: actor.studentId,
        },
      });
      return;
    } catch (err) {
      const safe = describeSafeServerError(err);
      console.error('[auth-session]', safe.name, safe.code || '', safe.message);
      sendJson(res, 200, { ok: true, authenticated: false });
      return;
    }
  }

  // 2. Check signed institutional session cookie (`dormex_inst_session`)
  const cookies = parseCookies(req);
  const instCookie = cookies[INST_SESSION_COOKIE_NAME];
  if (instCookie) {
    let payload: InstitutionalSessionPayload | null = null;
    try {
      payload = verifySessionToken(instCookie);
    } catch (err) {
      if (err instanceof ServerlessHttpError) throw err;
      payload = null;
    }
    if (payload && getFirebaseAdminEnvConfig().configured) {
      try {
        const { store } = await getFirebaseAdminRuntime();
        const details = await store.runTransaction(async (tx) => {
          const accountReadPromise = payload.accountSource
            ? tx.get(`tenants/${payload.tenantId}/${payload.accountSource}/${payload.uid}`)
            : Promise.all([
                tx.get(`tenants/${payload.tenantId}/users/${payload.uid}`),
                tx.get(`tenants/${payload.tenantId}/adminInvites/${payload.uid}`),
              ]).then(([u, a]) => u || a);
          const [tenantDoc, accountDoc, buildings, cycles] = await Promise.all([
            tx.get(`tenants/${payload.tenantId}`),
            accountReadPromise,
            tx.list(`tenants/${payload.tenantId}/buildings`, []),
            tx.list(`tenants/${payload.tenantId}/allocationCycles`, []),
          ]);
          if (!tenantDoc || !isLoginEligibleLifecycle(tenantDoc.lifecycleState)) return null;
          if (
            !accountDoc ||
            accountDoc.active === false ||
            accountDoc.activationStatus === 'SUSPENDED'
          ) {
            return null;
          }
          const expectedSessionVersion = Number(accountDoc.sessionVersion || 1);
          if (
            typeof payload.sessionVersion === 'number' &&
            payload.sessionVersion !== expectedSessionVersion
          ) {
            return null;
          }
          return {
            tenantDoc,
            buildings: buildings.map((b) => ({ id: b.id, ...b.data })),
            cycles: cycles.map((c) => ({ id: c.id, ...c.data })),
          };
        });
        if (details) {
          const tenantSummary = buildTenantSummary(payload.tenantId, payload.slug, details.tenantDoc);
          sendJson(res, 200, {
            ok: true,
            authenticated: true,
            trustBoundary: 'INSTITUTIONAL_TENANT',
            auth: buildInstitutionalAuthPayload(payload, tenantSummary),
            state: buildMinimalScopedState(tenantSummary, payload, {
              buildings: details.buildings,
              cycles: details.cycles,
            }),
          });
          return;
        }
        clearInstitutionalCookies(req, res);
      } catch (err) {
        const safe = describeSafeServerError(err);
        console.error('[auth-session:inst]', safe.name, safe.code || '', safe.message);
      }
    }
  }

  sendJson(res, 200, { ok: true, authenticated: false });
}
