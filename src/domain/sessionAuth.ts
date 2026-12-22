/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Strict Cryptographic Session Authentication, Credential Store & Trust Boundary Isolation.
 *
 * Security Invariants:
 * - Zero hardcoded passwords or demo tokens in source code or frontend bundles.
 * - Passwords hashed with scrypt + 128-bit cryptographic salt and verified with timingSafeEqual.
 * - 256-bit cryptographically random session tokens stored server-side and delivered in HttpOnly cookies.
 * - Session-bound 256-bit CSRF tokens required on all state-changing HTTP methods.
 * - Strict separation between Platform Developer trust boundary ('__PLATFORM__') and Institutional tenants.
 * - Live authority, tenant lifecycle, and revocation validation on every request.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  AuthenticatedSessionInfo,
  PermissionKey,
  PlatformStateSnapshot,
  PlatformUser,
  TenantBrandingConfig,
} from './types';
import { appendAuditEvent, DomainRuleError } from './auditChain';
import { computeEffectivePermissionsForUser } from './authorizationEngine';
import { PERMISSION_REGISTRY } from './permissionRegistry';
import { createDefaultTenantConfig } from './seed';
import type { MongoStorageAdapter } from './mongoAdapter';

export const PLATFORM_TENANT_ID = '__PLATFORM__';
export const PLATFORM_DEVELOPER_USER_ID = 'dev_platform_owner';

const SCRYPT_PASSWORD_HASH_REGEX = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/i;

export function parseScryptPasswordHash(
  value: string
): { saltHex: string; hashHex: string } | null {
  const match = SCRYPT_PASSWORD_HASH_REGEX.exec(String(value || '').trim());
  if (!match) return null;
  return {
    saltHex: match[1].toLowerCase(),
    hashHex: match[2].toLowerCase(),
  };
}

export function formatScryptPasswordHash(cleartext: string): string {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(cleartext, Buffer.from(saltHex, 'hex'), 64).toString('hex');
  return `scrypt:${saltHex}:${hashHex}`;
}

export interface StoredCredentialRecord {
  userId: string;
  tenantId: string;
  identifierEmail: string;
  identifierRegNo?: string;
  passwordSaltHex: string;
  passwordHashHex: string;
  provisionedAt: string;
  rotatedCount: number;
  revoked: boolean;
}

export interface ServerSessionRecord {
  sessionId: string;
  csrfToken: string;
  userId: string;
  tenantId: string;
  userSessionVersion: number;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  lastAccessedAt: string;
  expiresAt: string;
  revoked: boolean;
}

export interface DeveloperProfileRecord {
  userId: string;
  name: string;
  email: string;
  claimedAt: string;
}

interface PasswordResetTokenRecord {
  tokenHashHex: string;
  userId: string;
  tenantId: string;
  expiresAtMs: number;
  used: boolean;
}

interface BruteForceBucket {
  rateKey: string;
  failedCount: number;
  firstFailedAtMs: number;
  lockedUntilMs: number;
}

const SESSION_DURATION_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000; // 15 minutes

// Process-scoped cryptographic fallback when SESSION_SECRET is unset in development/test.
// Never hardcoded, never persisted to disk.
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSigningSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  return configured.length >= 32 ? configured : EPHEMERAL_SESSION_SECRET;
}

/**
 * Derives an independent CSRF HMAC subkey from SESSION_SECRET via domain separation,
 * avoiding redundant CSRF_SECRET configuration while keeping cookie and CSRF keys distinct.
 */
function getCsrfSigningSubkey(): Buffer {
  return crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update('dormex:csrf-subkey:v1')
    .digest();
}

export function getSessionSecurityDiagnostics(): {
  sessionSecretConfigured: boolean;
  csrfKeyDerivation: 'DERIVED_FROM_SESSION_SECRET';
  appUrl: string | null;
  frontendUrl: string | null;
} {
  const appUrl = (process.env.APP_URL || '').trim() || null;
  const frontendUrl = (process.env.FRONTEND_URL || '').trim() || appUrl;
  return {
    sessionSecretConfigured: (process.env.SESSION_SECRET || '').trim().length >= 32,
    csrfKeyDerivation: 'DERIVED_FROM_SESSION_SECRET',
    appUrl,
    frontendUrl,
  };
}

export function generateSessionBoundCsrfToken(sessionId: string): string {
  const nonce = crypto.randomBytes(24).toString('hex');
  const mac = crypto
    .createHmac('sha256', getCsrfSigningSubkey())
    .update(`${sessionId}:${nonce}`)
    .digest('hex');
  return `${nonce}.${mac}`;
}

export function signSessionCookieValue(sessionId: string): string {
  const mac = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(sessionId)
    .digest('hex');
  return `${sessionId}.${mac}`;
}

export function verifySignedSessionCookieValue(cookieValue: string | undefined): string | null {
  if (!cookieValue) return null;
  const dotIdx = cookieValue.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === cookieValue.length - 1) return null;
  const sessionId = cookieValue.slice(0, dotIdx);
  const providedMacHex = cookieValue.slice(dotIdx + 1);
  const expectedMacHex = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(sessionId)
    .digest('hex');

  const providedBuf = Buffer.from(providedMacHex, 'utf-8');
  const expectedBuf = Buffer.from(expectedMacHex, 'utf-8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;
  return sessionId;
}

export function extractVerifiedSessionIdFromCookie(cookieHeader?: string): string | undefined {
  const cookies = parseCookieHeader(cookieHeader);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw) return undefined;
  return verifySignedSessionCookieValue(raw) ?? undefined;
}

export function createPlatformDeveloperUser(
  name: string,
  email: string,
  options?: { userId?: string; sessionVersion?: number }
): PlatformUser {
  return {
    id: options?.userId || PLATFORM_DEVELOPER_USER_ID,
    tenantId: PLATFORM_TENANT_ID,
    accountCategory: 'PLATFORM_STAFF',
    name,
    email: email.toLowerCase(),
    internalRoleId: 'role_developer_observer',
    canonicalRole: 'DEVELOPER_OBSERVER',
    assignedBuildingId: null,
    supervisingWardenId: null,
    studentId: null,
    active: true,
    activationStatus: 'ACTIVE',
    appointedBy: options?.userId && options.userId !== PLATFORM_DEVELOPER_USER_ID ? PLATFORM_DEVELOPER_USER_ID : 'PLATFORM_OWNER_CLAIM',
    appointedAt: new Date().toISOString(),
    sessionVersion: options?.sessionVersion || 1,
  };
}

export function createPlatformVirtualTenant(state: PlatformStateSnapshot): TenantBrandingConfig {
  return createDefaultTenantConfig({
    tenantId: PLATFORM_TENANT_ID,
    slug: 'devographics',
    institutionName: `${state.platformIdentity.productName} Platform Operations`,
    systemDisplayName: state.platformIdentity.productName,
    institutionLogoText: 'DEV',
    lifecycleState: 'ACTIVE',
  });
}

export class InstitutionalAuthService {
  private readonly storePath: string;
  private readonly isIsolatedLocalTestMode: boolean;
  private mongoAdapter: MongoStorageAdapter | null = null;
  private pendingPersistPromise: Promise<void> = Promise.resolve();
  private lastDiskMtimeMs = 0;
  private credentials: Map<string, StoredCredentialRecord> = new Map();
  private sessions: Map<string, ServerSessionRecord> = new Map();
  private rateLimitBuckets: Map<string, BruteForceBucket> = new Map();
  private passwordResetTokens: Map<string, PasswordResetTokenRecord> = new Map();
  private developerProfile: DeveloperProfileRecord | null = null;

  constructor(customStorePath?: string) {
    this.isIsolatedLocalTestMode = Boolean(customStorePath);
    if (customStorePath) {
      const dir = path.dirname(customStorePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.storePath = customStorePath;
      this.loadFromDisk();
    } else {
      this.storePath = path.join(path.resolve(process.cwd(), '.data'), 'dormex-auth-store.json');
    }
  }

  public attachMongoAdapter(adapter: MongoStorageAdapter | null): void {
    this.mongoAdapter = adapter;
  }

  public async flushPendingPersistence(): Promise<void> {
    await this.pendingPersistPromise;
  }

  public async syncFromSharedStore(): Promise<void> {
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      await this.pendingPersistPromise;
      const payload = await this.mongoAdapter.loadAuthCollections();
      if (payload) {
        this.applyAuthPayload(payload);
      } else {
        await this.mongoAdapter.saveAuthCollections(this.exportAuthPayload());
      }
      return;
    }
    this.syncFromDiskIfChanged();
  }

  private applyAuthPayload(raw: {
    credentials?: unknown[];
    sessions?: unknown[];
    rateLimits?: unknown[];
    recoveryTokens?: unknown[];
    developerProfile?: unknown | null;
  }): void {
    this.credentials.clear();
    this.sessions.clear();
    this.rateLimitBuckets.clear();
    this.passwordResetTokens.clear();
    this.developerProfile = null;
    if (Array.isArray(raw.credentials)) {
      for (const c of raw.credentials as StoredCredentialRecord[]) {
        if (c && c.userId) this.credentials.set(c.userId, c);
      }
    }
    if (Array.isArray(raw.sessions)) {
      for (const s of raw.sessions as ServerSessionRecord[]) {
        if (s && s.sessionId) this.sessions.set(s.sessionId, s);
      }
    }
    if (Array.isArray(raw.rateLimits)) {
      for (const rl of raw.rateLimits as BruteForceBucket[]) {
        if (rl && rl.rateKey) this.rateLimitBuckets.set(rl.rateKey, rl);
      }
    }
    if (Array.isArray(raw.recoveryTokens)) {
      for (const rt of raw.recoveryTokens as PasswordResetTokenRecord[]) {
        if (rt && rt.tokenHashHex) this.passwordResetTokens.set(rt.tokenHashHex, rt);
      }
    }
    if (
      raw.developerProfile &&
      typeof (raw.developerProfile as DeveloperProfileRecord).email === 'string'
    ) {
      this.developerProfile = raw.developerProfile as DeveloperProfileRecord;
    }
  }

  private exportAuthPayload(): {
    credentials: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    rateLimits: Array<Record<string, unknown>>;
    recoveryTokens: Array<Record<string, unknown>>;
    developerProfile: Record<string, unknown> | null;
  } {
    return {
      credentials: Array.from(this.credentials.values()) as unknown as Array<Record<string, unknown>>,
      sessions: Array.from(this.sessions.values()) as unknown as Array<Record<string, unknown>>,
      rateLimits: Array.from(this.rateLimitBuckets.values()) as unknown as Array<Record<string, unknown>>,
      recoveryTokens: Array.from(this.passwordResetTokens.values()) as unknown as Array<Record<string, unknown>>,
      developerProfile: this.developerProfile as unknown as Record<string, unknown> | null,
    };
  }

  private syncFromDiskIfChanged(): void {
    if (!this.isIsolatedLocalTestMode) return;
    try {
      if (fs.existsSync(this.storePath)) {
        const stat = fs.statSync(this.storePath);
        if (stat.mtimeMs > this.lastDiskMtimeMs) {
          this.loadFromDisk();
        }
      }
    } catch {
      // Ignore transient stat race
    }
  }

  private loadFromDisk(): void {
    if (!this.isIsolatedLocalTestMode) return;
    if (fs.existsSync(this.storePath)) {
      try {
        const stat = fs.statSync(this.storePath);
        const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf-8'));
        this.applyAuthPayload(raw);
        this.lastDiskMtimeMs = stat.mtimeMs;
      } catch {
        // Initialize empty maps if file cannot be parsed
      }
    }
  }

  private persistToDisk(): void {
    const payload = this.exportAuthPayload();
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const adapter = this.mongoAdapter;
      this.pendingPersistPromise = this.pendingPersistPromise
        .then(() => adapter.saveAuthCollections(payload))
        .catch(() => {});
    }
    if (!this.isIsolatedLocalTestMode) {
      return;
    }
    const tmpPath = `${this.storePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.storePath);
    try {
      this.lastDiskMtimeMs = fs.statSync(this.storePath).mtimeMs;
    } catch {
      // Ignore
    }
  }

  public purgeExpiredSessions(nowMs: number = Date.now()): number {
    this.syncFromDiskIfChanged();
    let purged = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.revoked || nowMs >= new Date(session.expiresAt).getTime()) {
        this.sessions.delete(id);
        purged += 1;
      }
    }
    for (const [key, bucket] of this.rateLimitBuckets.entries()) {
      if (bucket.lockedUntilMs > 0 && nowMs >= bucket.lockedUntilMs + LOCKOUT_WINDOW_MS) {
        this.rateLimitBuckets.delete(key);
        purged += 1;
      }
    }
    for (const [hash, tok] of this.passwordResetTokens.entries()) {
      if (tok.used || nowMs >= tok.expiresAtMs) {
        this.passwordResetTokens.delete(hash);
        purged += 1;
      }
    }
    if (purged > 0) {
      this.persistToDisk();
    }
    return purged;
  }

  private hashPassword(cleartext: string, saltHex: string): string {
    const derived = crypto.scryptSync(cleartext, Buffer.from(saltHex, 'hex'), 64);
    return derived.toString('hex');
  }

  private verifyPasswordConstantTime(cleartext: string, saltHex: string, expectedHashHex: string): boolean {
    const actualHex = this.hashPassword(cleartext, saltHex);
    const actualBuf = Buffer.from(actualHex, 'hex');
    const expectedBuf = Buffer.from(expectedHashHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  }

  private verifyConstantTimeString(a: string, b: string): boolean {
    const ha = crypto.createHash('sha256').update(a).digest();
    const hb = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(ha, hb);
  }

  private getMinDevEnvPasswordLength(): number {
    return (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production' ? 12 : 8;
  }

  private isDeveloperEnvConfigured(envEmail: string, envPassword: string): boolean {
    if (!envEmail || !envPassword) return false;
    if (parseScryptPasswordHash(envPassword)) return true;
    return envPassword.length >= this.getMinDevEnvPasswordLength();
  }

  // ============================================================================
  // PLATFORM DEVELOPER TRUST BOUNDARY (STRICTLY ISOLATED FROM INSTITUTION TENANTS)
  // ============================================================================

  public hasDeveloperOwnerConfigured(): {
    configured: boolean;
    viaEnv: boolean;
    claimedEmail: string | null;
  } {
    this.syncFromDiskIfChanged();
    const envEmail = String(process.env.DEVELOPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const envPassword = String(process.env.DEVELOPER_ADMIN_PASSWORD || '').trim();
    if (this.isDeveloperEnvConfigured(envEmail, envPassword)) {
      return { configured: true, viaEnv: true, claimedEmail: envEmail };
    }
    const cred = this.credentials.get(PLATFORM_DEVELOPER_USER_ID);
    if (cred && !cred.revoked && this.developerProfile) {
      return {
        configured: true,
        viaEnv: false,
        claimedEmail: this.developerProfile.email,
      };
    }
    return { configured: false, viaEnv: false, claimedEmail: null };
  }

  /**
   * One-time atomic first-run Platform Developer Owner Claim.
   * Locks permanently once claimed (or if DEVELOPER_ADMIN_EMAIL/PASSWORD env vars are configured).
   */
  public claimPlatformDeveloperOwner(
    state: PlatformStateSnapshot,
    params: {
      name: string;
      email: string;
      password: string;
      ipAddress: string;
      userAgent: string;
    }
  ): { session: ServerSessionRecord; authInfo: AuthenticatedSessionInfo } {
    const status = this.hasDeveloperOwnerConfigured();
    if (status.configured) {
      throw new DomainRuleError(
        'DEVELOPER_OWNER_ALREADY_CLAIMED',
        'Platform developer ownership is already configured. Sign in using your developer credentials.',
        409
      );
    }

    const cleanName = String(params.name || '').trim();
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const cleanPassword = String(params.password || '');

    if (cleanName.length < 2) {
      throw new DomainRuleError('VALIDATION_ERROR', 'Developer full name must be at least 2 characters.', 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new DomainRuleError('VALIDATION_ERROR', 'A valid developer email address is required.', 400);
    }
    if (cleanPassword.length < 10) {
      throw new DomainRuleError(
        'VALIDATION_ERROR',
        'Platform developer password must be at least 10 characters long.',
        400
      );
    }

    const nowIso = new Date().toISOString();
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = this.hashPassword(cleanPassword, saltHex);

    this.developerProfile = {
      userId: PLATFORM_DEVELOPER_USER_ID,
      name: cleanName,
      email: cleanEmail,
      claimedAt: nowIso,
    };

    this.credentials.set(PLATFORM_DEVELOPER_USER_ID, {
      userId: PLATFORM_DEVELOPER_USER_ID,
      tenantId: PLATFORM_TENANT_ID,
      identifierEmail: cleanEmail,
      passwordSaltHex: saltHex,
      passwordHashHex: hashHex,
      provisionedAt: nowIso,
      rotatedCount: 1,
      revoked: false,
    });

    const devUser = createPlatformDeveloperUser(cleanName, cleanEmail);
    const sessionRecord = this.createSessionRecord(devUser, params.ipAddress, params.userAgent);
    this.sessions.set(sessionRecord.sessionId, sessionRecord);
    this.persistToDisk();

    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'SECURITY_EVENT',
      actor: devUser,
      action: 'PLATFORM_DEVELOPER_OWNER_CLAIMED',
      targetResource: `${PLATFORM_DEVELOPER_USER_ID} (${cleanEmail})`,
      organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
      outcome: 'SUCCESS',
      reason: 'Completed one-time first-run platform developer ownership claim and locked setup flow.',
    });

    const authInfo = this.buildDeveloperAuthenticatedSessionInfo(state, sessionRecord, devUser);
    return { session: sessionRecord, authInfo };
  }

  /**
   * Redeems a single-use Platform Staff invite token, activates the operator,
   * hashes & stores scrypt credentials, and establishes an authenticated session.
   */
  public acceptPlatformOperatorInvite(
    state: PlatformStateSnapshot,
    params: {
      email: string;
      invitationToken: string;
      password: string;
      ipAddress: string;
      userAgent: string;
    }
  ): { session: ServerSessionRecord; authInfo: AuthenticatedSessionInfo } {
    this.syncFromDiskIfChanged();
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const rawToken = String(params.invitationToken || '').trim();
    const cleanPassword = String(params.password || '');

    if (!cleanEmail || !rawToken) {
      throw new DomainRuleError('VALIDATION_ERROR', 'Operator email and invitation token are required.', 400);
    }
    if (cleanPassword.length < 10) {
      throw new DomainRuleError(
        'VALIDATION_ERROR',
        'Platform staff password must be at least 10 characters long.',
        400
      );
    }

    const op = (state.platformOperators || []).find((o) => o.email.toLowerCase() === cleanEmail);
    if (!op || op.status !== 'INVITED' || !op.inviteTokenHash) {
      throw new DomainRuleError('INVALID_INVITE_TOKEN', 'Platform invitation token is invalid or already used.', 400);
    }
    if (op.inviteExpiresAt && Date.now() > new Date(op.inviteExpiresAt).getTime()) {
      throw new DomainRuleError('INVITE_EXPIRED', 'Platform invitation token has expired.', 400);
    }

    const candidateHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    if (!this.verifyConstantTimeString(candidateHash, op.inviteTokenHash)) {
      throw new DomainRuleError('INVALID_INVITE_TOKEN', 'Platform invitation token is invalid.', 400);
    }

    const nowIso = new Date().toISOString();
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = this.hashPassword(cleanPassword, saltHex);

    this.credentials.set(op.id, {
      userId: op.id,
      tenantId: PLATFORM_TENANT_ID,
      identifierEmail: cleanEmail,
      passwordSaltHex: saltHex,
      passwordHashHex: hashHex,
      provisionedAt: nowIso,
      rotatedCount: 1,
      revoked: false,
    });

    op.status = 'ACTIVE';
    op.accountCategory = 'PLATFORM_STAFF';
    op.inviteTokenHash = null;
    op.inviteExpiresAt = null;
    op.updatedAt = nowIso;

    const opUser = createPlatformDeveloperUser(op.name, op.email, {
      userId: op.id,
      sessionVersion: op.sessionVersion || 1,
    });
    const sessionRecord = this.createSessionRecord(opUser, params.ipAddress, params.userAgent);
    this.sessions.set(sessionRecord.sessionId, sessionRecord);
    this.persistToDisk();

    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'SECURITY_EVENT',
      actor: opUser,
      action: 'PLATFORM_OPERATOR_ACTIVATED',
      targetResource: `${op.id} (${op.email})`,
      organizationalScope: 'PLATFORM_CONTROL_PLANE',
      outcome: 'SUCCESS',
      reason: `Invited platform staff '${op.name}' (${op.platformRole}) activated account via scrypt credentials.`,
    });

    const authInfo = this.buildDeveloperAuthenticatedSessionInfo(state, sessionRecord, opUser);
    return { session: sessionRecord, authInfo };
  }

  /**
   * Authenticates a Platform Developer or activated Platform Staff for /dev/* and /api/v1/developer/*.
   * Institutional accounts (including Chief Wardens / Super Admins) cannot authenticate here.
   */
  public authenticateDeveloperLogin(
    state: PlatformStateSnapshot,
    params: {
      email: string;
      password: string;
      ipAddress: string;
      userAgent: string;
    }
  ): { session: ServerSessionRecord; authInfo: AuthenticatedSessionInfo } {
    this.syncFromDiskIfChanged();
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const cleanPassword = String(params.password || '');
    const rateKey = `dev:${params.ipAddress}:${cleanEmail}`;
    const nowMs = Date.now();

    const bucket = this.rateLimitBuckets.get(rateKey);
    if (bucket && bucket.lockedUntilMs > nowMs) {
      const remainingSec = Math.ceil((bucket.lockedUntilMs - nowMs) / 1000);
      throw new DomainRuleError(
        'AUTH_RATE_LIMITED',
        `Too many failed developer authentication attempts. Locked for ${remainingSec} seconds.`,
        429
      );
    }

    const envEmail = String(process.env.DEVELOPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const envPassword = String(process.env.DEVELOPER_ADMIN_PASSWORD || '').trim();

    let authenticatedUser: PlatformUser | null = null;
    let blockedOperatorReason: string | null = null;

    if (this.isDeveloperEnvConfigured(envEmail, envPassword) && this.verifyConstantTimeString(cleanEmail, envEmail)) {
      const parsedHash = parseScryptPasswordHash(envPassword);
      const passOk = parsedHash
        ? this.verifyPasswordConstantTime(cleanPassword, parsedHash.saltHex, parsedHash.hashHex)
        : this.verifyConstantTimeString(cleanPassword, envPassword);
      if (passOk) {
        const ownerOp = (state.platformOperators || []).find((op) => op.id === PLATFORM_DEVELOPER_USER_ID);
        authenticatedUser = createPlatformDeveloperUser('Platform Developer', envEmail, {
          userId: PLATFORM_DEVELOPER_USER_ID,
          sessionVersion: ownerOp?.sessionVersion || 1,
        });
      }
    } else if (!this.isDeveloperEnvConfigured(envEmail, envPassword)) {
      const cred = this.credentials.get(PLATFORM_DEVELOPER_USER_ID);
      if (cred && !cred.revoked && this.developerProfile && cred.identifierEmail === cleanEmail) {
        const passOk = this.verifyPasswordConstantTime(
          cleanPassword,
          cred.passwordSaltHex,
          cred.passwordHashHex
        );
        if (passOk) {
          const ownerOp = (state.platformOperators || []).find((op) => op.id === PLATFORM_DEVELOPER_USER_ID);
          authenticatedUser = createPlatformDeveloperUser(
            this.developerProfile.name,
            this.developerProfile.email,
            { userId: PLATFORM_DEVELOPER_USER_ID, sessionVersion: ownerOp?.sessionVersion || 1 }
          );
        }
      }
    }

    // Check activated non-owner Platform Staff accounts in state.platformOperators
    if (!authenticatedUser) {
      const staffOp = (state.platformOperators || []).find(
        (op) => op.id !== PLATFORM_DEVELOPER_USER_ID && op.email.toLowerCase() === cleanEmail
      );
      const staffCred = staffOp ? this.credentials.get(staffOp.id) : undefined;
      if (staffOp && staffCred && !staffCred.revoked) {
        const passOk = this.verifyPasswordConstantTime(
          cleanPassword,
          staffCred.passwordSaltHex,
          staffCred.passwordHashHex
        );
        if (passOk) {
          if (staffOp.status !== 'ACTIVE') {
            blockedOperatorReason = `Platform staff account '${staffOp.email}' is currently ${staffOp.status}.`;
          } else {
            authenticatedUser = createPlatformDeveloperUser(staffOp.name, staffOp.email, {
              userId: staffOp.id,
              sessionVersion: staffOp.sessionVersion || 1,
            });
          }
        }
      } else {
        // Constant-time mitigation against user enumeration
        this.hashPassword(cleanPassword, crypto.randomBytes(16).toString('hex'));
      }
    }

    if (blockedOperatorReason) {
      throw new DomainRuleError('AUTH_AUTHORITY_REVOKED', blockedOperatorReason, 403);
    }

    if (!authenticatedUser) {
      const currentBucket = bucket || {
        rateKey,
        failedCount: 0,
        firstFailedAtMs: nowMs,
        lockedUntilMs: 0,
      };
      currentBucket.failedCount += 1;
      if (currentBucket.failedCount >= MAX_FAILED_ATTEMPTS) {
        currentBucket.lockedUntilMs = nowMs + LOCKOUT_WINDOW_MS;
      }
      this.rateLimitBuckets.set(rateKey, currentBucket);
      this.persistToDisk();

      appendAuditEvent(state, {
        tenantId: PLATFORM_TENANT_ID,
        category: 'SECURITY_EVENT',
        actor: createPlatformDeveloperUser('Unauthenticated Attempt', cleanEmail || 'unknown'),
        action: 'DEVELOPER_LOGIN_FAILED',
        targetResource: `/devographics:${cleanEmail}`,
        organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
        outcome: 'DENIED',
        reason: `Failed platform developer authentication (attempt #${currentBucket.failedCount}).`,
      });

      throw new DomainRuleError(
        'INVALID_DEVELOPER_CREDENTIALS',
        'Invalid platform developer email or password.',
        401
      );
    }

    this.rateLimitBuckets.delete(rateKey);

    const sessionRecord = this.createSessionRecord(authenticatedUser, params.ipAddress, params.userAgent);
    this.sessions.set(sessionRecord.sessionId, sessionRecord);
    this.persistToDisk();

    appendAuditEvent(state, {
      tenantId: PLATFORM_TENANT_ID,
      category: 'SECURITY_EVENT',
      actor: authenticatedUser,
      action: 'DEVELOPER_LOGIN_SUCCESS',
      targetResource: `session:${sessionRecord.sessionId.slice(0, 10)}...`,
      organizationalScope: 'PLATFORM_DEVELOPER_PORTAL',
      outcome: 'SUCCESS',
      reason: 'Platform staff authenticated via isolated server-managed HttpOnly session.',
    });

    const authInfo = this.buildDeveloperAuthenticatedSessionInfo(state, sessionRecord, authenticatedUser);
    return { session: sessionRecord, authInfo };
  }

  private resolvePlatformDeveloperPrincipal(
    state?: PlatformStateSnapshot,
    userId: string = PLATFORM_DEVELOPER_USER_ID
  ): PlatformUser | null {
    if (userId === PLATFORM_DEVELOPER_USER_ID) {
      const ownerOp = state?.platformOperators?.find((op) => op.id === PLATFORM_DEVELOPER_USER_ID);
      const envEmail = String(process.env.DEVELOPER_ADMIN_EMAIL || '').trim().toLowerCase();
      const envPassword = String(process.env.DEVELOPER_ADMIN_PASSWORD || '').trim();
      if (this.isDeveloperEnvConfigured(envEmail, envPassword)) {
        return createPlatformDeveloperUser('Platform Developer', envEmail, {
          userId: PLATFORM_DEVELOPER_USER_ID,
          sessionVersion: ownerOp?.sessionVersion || 1,
        });
      }
      const cred = this.credentials.get(PLATFORM_DEVELOPER_USER_ID);
      if (cred && !cred.revoked && this.developerProfile) {
        return createPlatformDeveloperUser(this.developerProfile.name, this.developerProfile.email, {
          userId: PLATFORM_DEVELOPER_USER_ID,
          sessionVersion: ownerOp?.sessionVersion || 1,
        });
      }
      return null;
    }

    if (!state) return null;
    const op = (state.platformOperators || []).find((o) => o.id === userId);
    const cred = this.credentials.get(userId);
    if (!op || !cred || cred.revoked || op.status !== 'ACTIVE') {
      return null;
    }
    return createPlatformDeveloperUser(op.name, op.email, {
      userId: op.id,
      sessionVersion: op.sessionVersion || 1,
    });
  }

  private createSessionRecord(
    user: PlatformUser,
    ipAddress: string,
    userAgent: string
  ): ServerSessionRecord {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sessionId = crypto.randomBytes(32).toString('hex');
    return {
      sessionId,
      csrfToken: generateSessionBoundCsrfToken(sessionId),
      userId: user.id,
      tenantId: user.tenantId,
      userSessionVersion: user.sessionVersion || 1,
      ipAddress,
      userAgent,
      createdAt: nowIso,
      lastAccessedAt: nowIso,
      expiresAt: new Date(nowMs + SESSION_DURATION_MS).toISOString(),
      revoked: false,
    };
  }

  // ============================================================================
  // INSTITUTIONAL CREDENTIAL MANAGEMENT & LOGIN
  // ============================================================================

  public listEvaluationAccountStatus(state: PlatformStateSnapshot): {
    userId: string;
    tenantId: string;
    institutionName: string;
    systemDisplayName: string;
    name: string;
    email: string;
    registrationNumber?: string;
    canonicalRole: string;
    roleDisplayLabel: string;
    assignedBuildingName: string | null;
    accountActive: boolean;
    credentialProvisioned: boolean;
    provisionedAt: string | null;
  }[] {
    this.syncFromDiskIfChanged();
    return state.users.map((u) => {
      const tenant = state.tenants.find((t) => t.tenantId === u.tenantId);
      const bldg = u.assignedBuildingId
        ? state.buildings.find((b) => b.id === u.assignedBuildingId)
        : null;
      const cred = this.credentials.get(u.id);
      return {
        userId: u.id,
        tenantId: u.tenantId,
        institutionName: tenant?.institutionName || u.tenantId,
        systemDisplayName: tenant?.systemDisplayName || state.platformIdentity.productName,
        name: u.name,
        email: u.email,
        registrationNumber: u.registrationNumber,
        canonicalRole: u.canonicalRole,
        roleDisplayLabel: tenant?.roleLabels[u.canonicalRole] || u.canonicalRole,
        assignedBuildingName: bldg?.name || null,
        accountActive: u.active,
        credentialProvisioned: Boolean(cred && !cred.revoked),
        provisionedAt: cred && !cred.revoked ? cred.provisionedAt : null,
      };
    });
  }

  public provisionOrRotateEvaluationCredential(
    state: PlatformStateSnapshot,
    targetUserId: string,
    customPasswordForAutomatedTests?: string
  ): {
    userId: string;
    tenantId: string;
    email: string;
    registrationNumber?: string;
    ephemeralPassword: string;
    provisionedAt: string;
  } {
    this.syncFromDiskIfChanged();
    const user = state.users.find((u) => u.id === targetUserId);
    if (!user) {
      throw new DomainRuleError('USER_NOT_FOUND', 'Target institutional account does not exist.', 404);
    }
    if (!user.active) {
      throw new DomainRuleError(
        'ACCOUNT_INACTIVE',
        `Cannot provision credentials for inactive or revoked account '${user.name}'.`,
        403
      );
    }

    const ephemeralPassword =
      customPasswordForAutomatedTests && customPasswordForAutomatedTests.trim().length >= 8
        ? customPasswordForAutomatedTests.trim()
        : `DX-${crypto.randomBytes(9).toString('base64url')}`;

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = this.hashPassword(ephemeralPassword, saltHex);
    const nowIso = new Date().toISOString();

    const existing = this.credentials.get(user.id);
    this.credentials.set(user.id, {
      userId: user.id,
      tenantId: user.tenantId,
      identifierEmail: user.email.toLowerCase(),
      identifierRegNo: user.registrationNumber?.toUpperCase(),
      passwordSaltHex: saltHex,
      passwordHashHex: hashHex,
      provisionedAt: nowIso,
      rotatedCount: (existing?.rotatedCount || 0) + 1,
      revoked: false,
    });

    for (const sess of this.sessions.values()) {
      if (sess.userId === user.id) {
        sess.revoked = true;
      }
    }

    this.persistToDisk();

    appendAuditEvent(state, {
      tenantId: user.tenantId,
      category: 'SECURITY_EVENT',
      actor: user,
      action: 'CREDENTIAL_PROVISIONED_OR_ROTATED',
      targetResource: `${user.id} (${user.email})`,
      organizationalScope: user.tenantId,
      outcome: 'SUCCESS',
      reason: `Runtime scrypt credential provisioned (rotation #${(existing?.rotatedCount || 0) + 1}); prior sessions invalidated.`,
    });

    return {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      registrationNumber: user.registrationNumber,
      ephemeralPassword,
      provisionedAt: nowIso,
    };
  }

  public revokeAccountCredentialAndSessions(state: PlatformStateSnapshot, targetUserId: string): void {
    this.syncFromDiskIfChanged();
    const cred = this.credentials.get(targetUserId);
    if (cred) {
      cred.revoked = true;
    }
    for (const sess of this.sessions.values()) {
      if (sess.userId === targetUserId) {
        sess.revoked = true;
      }
    }
    this.persistToDisk();

    const user = state.users.find((u) => u.id === targetUserId);
    if (user) {
      appendAuditEvent(state, {
        tenantId: user.tenantId,
        category: 'SECURITY_EVENT',
        actor: user,
        action: 'CREDENTIAL_AND_SESSIONS_REVOKED',
        targetResource: `${user.id} (${user.email})`,
        organizationalScope: user.tenantId,
        outcome: 'SUCCESS',
        reason: 'Account credential and all active server sessions revoked.',
      });
    }
  }

  public revokeAllSessionsForUser(state: PlatformStateSnapshot, targetUserId: string): number {
    this.syncFromDiskIfChanged();
    let count = 0;
    for (const sess of this.sessions.values()) {
      if (sess.userId === targetUserId && !sess.revoked) {
        sess.revoked = true;
        count += 1;
      }
    }
    if (count > 0) {
      this.persistToDisk();
      const user =
        targetUserId === PLATFORM_DEVELOPER_USER_ID
          ? this.resolvePlatformDeveloperPrincipal()
          : state.users.find((u) => u.id === targetUserId);
      if (user) {
        appendAuditEvent(state, {
          tenantId: user.tenantId,
          category: 'SECURITY_EVENT',
          actor: user,
          action: 'AUTH_SESSIONS_REVOKED',
          targetResource: user.id,
          organizationalScope: user.tenantId,
          outcome: 'SUCCESS',
          reason: `Revoked ${count} active server session(s).`,
        });
      }
    }
    return count;
  }

  public authenticateLogin(
    state: PlatformStateSnapshot,
    params: {
      tenantId?: string;
      institutionSlug?: string;
      identifier: string; // email or registrationNumber
      password: string;
      ipAddress: string;
      userAgent: string;
    }
  ): { session: ServerSessionRecord; authInfo: AuthenticatedSessionInfo } {
    this.syncFromDiskIfChanged();
    const cleanIdentifier = String(params.identifier || '').trim();
    const rateKey = `${params.ipAddress}:${cleanIdentifier.toLowerCase()}`;
    const nowMs = Date.now();

    // 1. Check brute-force rate limit bucket
    const bucket = this.rateLimitBuckets.get(rateKey);
    if (bucket && bucket.lockedUntilMs > nowMs) {
      const remainingSec = Math.ceil((bucket.lockedUntilMs - nowMs) / 1000);
      throw new DomainRuleError(
        'AUTH_RATE_LIMITED',
        `Too many failed authentication attempts. Account login temporarily locked for ${remainingSec} seconds.`,
        429
      );
    }

    // 2. Resolve tenant by tenantId or institutionSlug
    const slugLower = String(params.institutionSlug || '').trim().toLowerCase();
    const tenant = state.tenants.find(
      (t) =>
        (params.tenantId && t.tenantId === params.tenantId) ||
        (slugLower && t.slug.toLowerCase() === slugLower)
    );

    if (
      tenant &&
      (tenant.lifecycleState === 'SUSPENDED' ||
        tenant.lifecycleState === 'CLOSED' ||
        tenant.lifecycleState === 'ARCHIVED')
    ) {
      throw new DomainRuleError(
        'INSTITUTION_SUSPENDED',
        `Access to '${tenant.institutionName}' is currently ${tenant.lifecycleState.toLowerCase()}. Contact platform administration.`,
        403
      );
    }

    const isLoginAllowedState =
      !tenant ||
      tenant.lifecycleState === 'ACTIVE' ||
      tenant.lifecycleState === 'ACTIVE_INSTITUTION' ||
      tenant.lifecycleState === 'HANDOVER_PENDING';

    if (tenant && !isLoginAllowedState) {
      throw new DomainRuleError(
        'INSTITUTION_NOT_ACTIVE',
        `Institution '${tenant.institutionName}' is still in '${tenant.lifecycleState}' state and not yet active for login.`,
        403
      );
    }

    const resolvedTenantId = tenant ? tenant.tenantId : String(params.tenantId || '');

    // 3. Locate user within the resolved tenant by email or registration number
    const normLower = cleanIdentifier.toLowerCase();
    const normUpper = cleanIdentifier.toUpperCase();
    const user =
      resolvedTenantId && resolvedTenantId !== PLATFORM_TENANT_ID
        ? state.users.find(
            (u) =>
              u.tenantId === resolvedTenantId &&
              (u.email.toLowerCase() === normLower ||
                (u.registrationNumber && u.registrationNumber.toUpperCase() === normUpper))
          )
        : undefined;

    const cred = user ? this.credentials.get(user.id) : undefined;

    // 4. Verify credential in constant time (or run dummy scrypt to prevent timing enumeration)
    let passwordValid = false;
    if (user && cred && !cred.revoked) {
      passwordValid = this.verifyPasswordConstantTime(
        String(params.password || ''),
        cred.passwordSaltHex,
        cred.passwordHashHex
      );
    } else {
      this.hashPassword(String(params.password || ''), crypto.randomBytes(16).toString('hex'));
    }

    if (!tenant || !user || !cred || cred.revoked || !passwordValid) {
      const currentBucket = bucket || {
        rateKey,
        failedCount: 0,
        firstFailedAtMs: nowMs,
        lockedUntilMs: 0,
      };
      currentBucket.failedCount += 1;
      if (currentBucket.failedCount >= MAX_FAILED_ATTEMPTS) {
        currentBucket.lockedUntilMs = nowMs + LOCKOUT_WINDOW_MS;
      }
      this.rateLimitBuckets.set(rateKey, currentBucket);
      this.persistToDisk();

      if (user && tenant) {
        appendAuditEvent(state, {
          tenantId: tenant.tenantId,
          category: 'SECURITY_EVENT',
          actor: user,
          action: 'AUTH_LOGIN_FAILED',
          targetResource: `login:${cleanIdentifier}`,
          organizationalScope: tenant.tenantId,
          outcome: 'DENIED',
          reason: `Invalid institutional credential (attempt #${currentBucket.failedCount}).`,
        });
      }

      throw new DomainRuleError(
        'INVALID_CREDENTIALS',
        'Invalid institutional identifier, institution slug, or password.',
        401
      );
    }

    if (!user.active || user.activationStatus === 'SUSPENDED' || user.activationStatus === 'REVOKED') {
      appendAuditEvent(state, {
        tenantId: tenant.tenantId,
        category: 'SECURITY_EVENT',
        actor: user,
        action: 'AUTH_LOGIN_BLOCKED_REVOKED_USER',
        targetResource: user.id,
        organizationalScope: tenant.tenantId,
        outcome: 'DENIED',
        reason: 'Login rejected because institutional role/account has been revoked or suspended.',
      });
      throw new DomainRuleError(
        'AUTH_AUTHORITY_REVOKED',
        `Access denied: Institutional authority for ${user.name} has been revoked or deactivated.`,
        403
      );
    }
    if (user.activationStatus === 'PENDING_ACTIVATION') {
      throw new DomainRuleError(
        'ACCOUNT_PENDING_ACTIVATION',
        'Your pre-registered institutional account must be activated before signing in.',
        403
      );
    }

    this.rateLimitBuckets.delete(rateKey);

    const sessionRecord = this.createSessionRecord(user, params.ipAddress, params.userAgent);
    this.sessions.set(sessionRecord.sessionId, sessionRecord);
    this.persistToDisk();

    appendAuditEvent(state, {
      tenantId: user.tenantId,
      category: 'SECURITY_EVENT',
      actor: user,
      action: 'AUTH_LOGIN_SUCCESS',
      targetResource: `session:${sessionRecord.sessionId.slice(0, 10)}...`,
      organizationalScope: user.tenantId,
      outcome: 'SUCCESS',
      reason: `Authenticated ${user.name} (${user.canonicalRole}) via server-managed HttpOnly session.`,
    });

    const authInfo = this.buildAuthenticatedSessionInfo(state, sessionRecord, user);
    return { session: sessionRecord, authInfo };
  }

  public validateSession(
    state: PlatformStateSnapshot,
    sessionId: string | undefined | null,
    options?: {
      requireCsrfToken?: string | undefined;
    }
  ): AuthenticatedSessionInfo {
    if (!sessionId) {
      throw new DomainRuleError(
        'AUTH_SESSION_REQUIRED',
        'Authentication required. Please sign in through the institutional portal.',
        401
      );
    }

    this.syncFromDiskIfChanged();
    const session = this.sessions.get(sessionId);
    if (!session || session.revoked) {
      throw new DomainRuleError(
        'AUTH_SESSION_INVALID',
        'Your session is invalid or has been revoked. Please sign in again.',
        401
      );
    }

    if (Date.now() >= new Date(session.expiresAt).getTime()) {
      session.revoked = true;
      this.persistToDisk();
      throw new DomainRuleError('AUTH_SESSION_EXPIRED', 'Your session has expired. Please sign in again.', 401);
    }

    if (options && 'requireCsrfToken' in options) {
      const providedCsrf = String(options.requireCsrfToken || '');
      if (!providedCsrf || !this.verifyConstantTimeString(providedCsrf, session.csrfToken)) {
        throw new DomainRuleError(
          'CSRF_TOKEN_MISMATCH',
          'Security validation failed: Missing or invalid X-CSRF-Token header.',
          403
        );
      }
    }

    // Platform Developer & Staff trust boundary resolution
    if (session.tenantId === PLATFORM_TENANT_ID) {
      const devUser = this.resolvePlatformDeveloperPrincipal(state, session.userId);
      if (!devUser) {
        session.revoked = true;
        this.persistToDisk();
        throw new DomainRuleError('AUTH_DEVELOPER_UNAVAILABLE', 'Platform staff session is no longer valid.', 401);
      }
      if ((devUser.sessionVersion || 1) !== session.userSessionVersion) {
        session.revoked = true;
        this.persistToDisk();
        throw new DomainRuleError(
          'AUTH_AUTHORITY_REVOKED',
          'Session terminated: Platform staff authority or session version was revoked.',
          403
        );
      }
      session.lastAccessedAt = new Date().toISOString();
      return this.buildDeveloperAuthenticatedSessionInfo(state, session, devUser);
    }

    // Institutional trust boundary resolution
    const tenant = state.tenants.find((t) => t.tenantId === session.tenantId);
    if (!tenant) {
      session.revoked = true;
      this.persistToDisk();
      throw new DomainRuleError('AUTH_TENANT_NOT_FOUND', 'Associated institution no longer exists.', 401);
    }
    if (
      tenant.lifecycleState === 'SUSPENDED' ||
      tenant.lifecycleState === 'CLOSED' ||
      tenant.lifecycleState === 'ARCHIVED'
    ) {
      session.revoked = true;
      this.persistToDisk();
      throw new DomainRuleError(
        'INSTITUTION_SUSPENDED',
        `Session terminated: Institution '${tenant.institutionName}' is currently ${tenant.lifecycleState.toLowerCase()}.`,
        403
      );
    }

    const user = state.users.find((u) => u.id === session.userId && u.tenantId === session.tenantId);
    if (!user) {
      session.revoked = true;
      throw new DomainRuleError('AUTH_USER_NOT_FOUND', 'Authenticated user no longer exists.', 401);
    }

    if (
      !user.active ||
      user.activationStatus === 'SUSPENDED' ||
      user.activationStatus === 'REVOKED' ||
      user.activationStatus === 'PENDING_ACTIVATION' ||
      (user.sessionVersion || 1) !== session.userSessionVersion
    ) {
      session.revoked = true;
      this.persistToDisk();
      throw new DomainRuleError(
        'AUTH_AUTHORITY_REVOKED',
        `Session terminated: Institutional authority for ${user.name} was revoked or modified.`,
        403
      );
    }

    if (user.canonicalRole === 'DEPUTY_WARDEN') {
      const sup = user.supervisingWardenId
        ? state.users.find((u) => u.id === user.supervisingWardenId)
        : null;
      if (!sup || !sup.active || sup.assignedBuildingId !== user.assignedBuildingId) {
        session.revoked = true;
        this.persistToDisk();
        throw new DomainRuleError(
          'DEPUTY_SUPERVISOR_REVOKED',
          'Session terminated: Supervising Warden authority is no longer active for your assigned building.',
          403
        );
      }
    }

    session.lastAccessedAt = new Date().toISOString();
    return this.buildAuthenticatedSessionInfo(state, session, user);
  }

  public refreshSession(
    state: PlatformStateSnapshot,
    currentSessionId: string | undefined | null,
    ipAddress: string,
    userAgent: string
  ): { session: ServerSessionRecord; authInfo: AuthenticatedSessionInfo } {
    const auth = this.validateSession(state, currentSessionId);
    const oldSession = this.sessions.get(auth.sessionId);
    if (oldSession) {
      oldSession.revoked = true;
    }
    const freshSession = this.createSessionRecord(auth.user, ipAddress, userAgent);
    this.sessions.set(freshSession.sessionId, freshSession);
    this.persistToDisk();

    const authInfo =
      auth.user.tenantId === PLATFORM_TENANT_ID
        ? this.buildDeveloperAuthenticatedSessionInfo(state, freshSession, auth.user)
        : this.buildAuthenticatedSessionInfo(state, freshSession, auth.user);

    return { session: freshSession, authInfo };
  }

  public initiatePasswordRecovery(
    state: PlatformStateSnapshot,
    params: {
      institutionSlug?: string;
      tenantId?: string;
      identifier: string;
      returnRawTokenForInternalDeliveryOnly?: boolean;
    }
  ): { accepted: true; expiresInSeconds: number; _internalDeliveryToken?: string } {
    const cleanId = String(params.identifier || '').trim().toLowerCase();
    const slug = String(params.institutionSlug || '').trim().toLowerCase();
    const tenant = state.tenants.find(
      (t) => (params.tenantId && t.tenantId === params.tenantId) || (slug && t.slug.toLowerCase() === slug)
    );
    let rawTokenIssued: string | undefined;
    if (tenant) {
      const user = state.users.find(
        (u) =>
          u.tenantId === tenant.tenantId &&
          u.active &&
          (u.email.toLowerCase() === cleanId ||
            (u.registrationNumber && u.registrationNumber.toLowerCase() === cleanId))
      );
      if (user) {
        const rawToken = crypto.randomBytes(24).toString('base64url');
        const tokenHashHex = crypto.createHash('sha256').update(rawToken).digest('hex');
        this.passwordResetTokens.set(tokenHashHex, {
          tokenHashHex,
          userId: user.id,
          tenantId: user.tenantId,
          expiresAtMs: Date.now() + PASSWORD_RESET_TTL_MS,
          used: false,
        });
        this.persistToDisk();
        if (params.returnRawTokenForInternalDeliveryOnly) {
          rawTokenIssued = rawToken;
        }
        appendAuditEvent(state, {
          tenantId: user.tenantId,
          category: 'SECURITY_EVENT',
          actor: user,
          action: 'PASSWORD_RECOVERY_INITIATED',
          targetResource: user.id,
          organizationalScope: user.tenantId,
          outcome: 'SUCCESS',
          reason: 'Issued short-lived SHA-256 hashed password recovery token (15m TTL).',
        });
      }
    }
    // Uniform public response regardless of whether account exists (prevents account enumeration)
    return params.returnRawTokenForInternalDeliveryOnly && rawTokenIssued
      ? {
          accepted: true,
          expiresInSeconds: Math.floor(PASSWORD_RESET_TTL_MS / 1000),
          _internalDeliveryToken: rawTokenIssued,
        }
      : { accepted: true, expiresInSeconds: Math.floor(PASSWORD_RESET_TTL_MS / 1000) };
  }

  public async completePasswordResetAtomic(
    state: PlatformStateSnapshot,
    params: { token: string; newPassword: string }
  ): Promise<void> {
    const rawToken = String(params.token || '').trim();
    const newPassword = String(params.newPassword || '');
    if (!rawToken || newPassword.length < 8) {
      throw new DomainRuleError(
        'INVALID_PASSWORD_RESET',
        'A valid recovery token and a new password of at least 8 characters are required.',
        400
      );
    }
    const tokenHashHex = crypto.createHash('sha256').update(rawToken).digest('hex');
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const atomicClaim = await this.mongoAdapter.consumeRecoveryTokenAtomic(tokenHashHex);
      if (!atomicClaim) {
        throw new DomainRuleError('RESET_TOKEN_INVALID', 'Password recovery token is invalid or expired.', 400);
      }
      const inMem = this.passwordResetTokens.get(tokenHashHex);
      if (inMem) inMem.used = true;
      this.applyPasswordResetRotation(state, atomicClaim.userId, newPassword);
      await this.flushPendingPersistence();
      return;
    }
    this.completePasswordReset(state, params);
  }

  public completePasswordReset(
    state: PlatformStateSnapshot,
    params: { token: string; newPassword: string }
  ): void {
    const rawToken = String(params.token || '').trim();
    const newPassword = String(params.newPassword || '');
    if (!rawToken || newPassword.length < 8) {
      throw new DomainRuleError(
        'INVALID_PASSWORD_RESET',
        'A valid recovery token and a new password of at least 8 characters are required.',
        400
      );
    }
    const tokenHashHex = crypto.createHash('sha256').update(rawToken).digest('hex');
    const rec = this.passwordResetTokens.get(tokenHashHex);
    if (!rec || rec.used || Date.now() > rec.expiresAtMs) {
      throw new DomainRuleError('RESET_TOKEN_INVALID', 'Password recovery token is invalid or expired.', 400);
    }
    rec.used = true;
    this.applyPasswordResetRotation(state, rec.userId, newPassword);
  }

  private applyPasswordResetRotation(
    state: PlatformStateSnapshot,
    targetUserId: string,
    newPassword: string
  ): void {
    const user = state.users.find((u) => u.id === targetUserId);
    if (!user || !user.active) {
      throw new DomainRuleError('ACCOUNT_INACTIVE', 'Target account does not exist or is inactive.', 403);
    }
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    this.provisionOrRotateEvaluationCredential(state, user.id, newPassword);
  }

  public logoutSession(state: PlatformStateSnapshot, sessionId: string | undefined | null): void {
    if (!sessionId) return;
    this.syncFromDiskIfChanged();
    const session = this.sessions.get(sessionId);
    if (session && !session.revoked) {
      session.revoked = true;
      this.persistToDisk();
      const user =
        session.tenantId === PLATFORM_TENANT_ID
          ? this.resolvePlatformDeveloperPrincipal()
          : state.users.find((u) => u.id === session.userId);
      if (user) {
        appendAuditEvent(state, {
          tenantId: user.tenantId,
          category: 'SECURITY_EVENT',
          actor: user,
          action: 'AUTH_LOGOUT',
          targetResource: `session:${sessionId.slice(0, 10)}...`,
          organizationalScope: user.tenantId,
          outcome: 'SUCCESS',
          reason: 'User explicitly logged out and invalidated server session.',
        });
      }
    }
  }

  private buildDeveloperAuthenticatedSessionInfo(
    state: PlatformStateSnapshot,
    session: ServerSessionRecord,
    devUser: PlatformUser
  ): AuthenticatedSessionInfo {
    let effectivePermissions: PermissionKey[];
    if (devUser.id === PLATFORM_DEVELOPER_USER_ID) {
      const registryPlatformPerms = PERMISSION_REGISTRY.filter(
        (p) => p.namespace === 'PLATFORM_STAFF' || p.key === 'audit:read_institutional'
      ).map((p) => p.key);
      effectivePermissions = Array.from(new Set(registryPlatformPerms));
    } else {
      const op = (state.platformOperators || []).find((o) => o.id === devUser.id);
      if (!op || op.status !== 'ACTIVE') {
        effectivePermissions = [];
      } else {
        const permSet = new Set<PermissionKey>(['developer:observe_control_plane']);
        for (const p of op.permissions || []) {
          permSet.add(p as PermissionKey);
        }
        if (op.customRoleId) {
          const customRole = state.roles.find(
            (r) =>
              r.internalRoleId === op.customRoleId &&
              r.roleNamespace === 'PLATFORM_ROLE' &&
              r.status !== 'DISABLED' &&
              r.status !== 'ARCHIVED'
          );
          if (customRole) {
            for (const p of customRole.permissions || []) {
              permSet.add(p);
            }
          }
        }
        const nowMs = Date.now();
        for (const del of op.delegations || []) {
          if (del.status !== 'ACTIVE') continue;
          const startMs = new Date(del.effectiveStart).getTime();
          const endMs = new Date(del.expiresAt).getTime();
          if (Number.isFinite(startMs) && Number.isFinite(endMs) && nowMs >= startMs && nowMs < endMs) {
            for (const p of del.permissions) {
              permSet.add(p as PermissionKey);
            }
          }
        }
        effectivePermissions = Array.from(permSet);
      }
    }

    return {
      authenticated: true,
      sessionId: session.sessionId,
      csrfToken: session.csrfToken,
      user: {
        ...devUser,
        accountCategory: 'PLATFORM_STAFF',
      },
      tenant: createPlatformVirtualTenant(state),
      effectivePermissions,
      expiresAt: session.expiresAt,
    };
  }

  private buildAuthenticatedSessionInfo(
    state: PlatformStateSnapshot,
    session: ServerSessionRecord,
    user: PlatformUser
  ): AuthenticatedSessionInfo {
    const tenant = state.tenants.find((t) => t.tenantId === user.tenantId) || state.tenants[0];
    const effectivePermissions = computeEffectivePermissionsForUser(state, user);

    return {
      authenticated: true,
      sessionId: session.sessionId,
      csrfToken: session.csrfToken,
      user,
      tenant,
      effectivePermissions,
      expiresAt: session.expiresAt,
    };
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = decodeURIComponent(pair.slice(idx + 1).trim());
      result[k] = v;
    }
  }
  return result;
}

export const SESSION_COOKIE_NAME = 'dormex_session';

export function buildSessionSetCookieHeader(sessionId: string, isSecureHttps: boolean): string {
  const signedValue = signSessionCookieValue(sessionId);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedValue)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}`,
  ];
  if (isSecureHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function buildSessionClearCookieHeader(isSecureHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isSecureHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

/**
 * Scopes a PlatformStateSnapshot strictly to the authenticated user's tenant.
 * - Institutional users NEVER receive other tenants' data, public institution access requests,
 *   GitHub webhook deliveries, or internal developer notes on platform requests.
 * - Platform Developers receive platform-wide overview data via dedicated /api/v1/developer/* endpoints.
 */
export function filterStateForTenantScope(
  fullState: PlatformStateSnapshot,
  authenticatedTenantId: string
): PlatformStateSnapshot {
  if (authenticatedTenantId === PLATFORM_TENANT_ID) {
    return {
      ...fullState,
      students: [],
      waitingRoom: [],
      complaints: [],
      roomChanges: [],
      deputyActions: [],
      registrationPrograms: [],
      registrations: [],
      paymentSubmissions: [],
      paymentVerificationDecisions: [],
    };
  }

  const scopedPlatformRequests = (fullState.platformRequests || [])
    .filter((pr) => pr.tenantId === authenticatedTenantId)
    .map((pr) => ({
      ...pr,
      internalDeveloperNotes: [], // Strictly hidden from institutional callers
      githubIssue: pr.githubIssue
        ? {
            ...pr.githubIssue,
            issueUrl: pr.githubIssue.isPubliclyVisible ? pr.githubIssue.issueUrl : null,
            repository: pr.githubIssue.isPubliclyVisible ? pr.githubIssue.repository : 'restricted',
          }
        : null,
    }));

  const nowMs = Date.now();
  const activeSharedBuildingIds = new Set(
    (fullState.resourceSharingAgreements || [])
      .filter(
        (ag) =>
          ag.receivingTenantId === authenticatedTenantId &&
          ag.status === 'ACTIVE' &&
          ag.resourceType === 'BUILDING' &&
          new Date(ag.effectiveStart).getTime() <= nowMs &&
          (!ag.effectiveEnd || new Date(ag.effectiveEnd).getTime() > nowMs)
      )
      .map((ag) => ag.resourceId)
  );

  return {
    ...fullState,
    tenants: fullState.tenants.filter((t) => t.tenantId === authenticatedTenantId),
    hierarchySchemas: (fullState.hierarchySchemas || []).filter((h) => h.tenantId === authenticatedTenantId),
    campuses: (fullState.campuses || []).filter((c) => c.tenantId === authenticatedTenantId),
    orgUnits: fullState.orgUnits.filter((u) => u.tenantId === authenticatedTenantId),
    users: fullState.users.filter((u) => u.tenantId === authenticatedTenantId),
    buildings: fullState.buildings.filter(
      (b) => b.tenantId === authenticatedTenantId || activeSharedBuildingIds.has(b.id)
    ),
    floors: fullState.floors.filter((f) => f.tenantId === authenticatedTenantId),
    rooms: fullState.rooms.filter((r) => r.tenantId === authenticatedTenantId),
    seats: fullState.seats.filter((s) => s.tenantId === authenticatedTenantId),
    students: fullState.students.filter((st) => st.tenantId === authenticatedTenantId),
    cycles: fullState.cycles.filter((c) => c.tenantId === authenticatedTenantId),
    pools: fullState.pools.filter((p) => p.tenantId === authenticatedTenantId),
    waitingRoom: fullState.waitingRoom.filter((w) => w.tenantId === authenticatedTenantId),
    complaints: fullState.complaints.filter((c) => c.tenantId === authenticatedTenantId),
    roomChanges: fullState.roomChanges.filter((rc) => rc.tenantId === authenticatedTenantId),
    deputyActions: fullState.deputyActions.filter((da) => da.tenantId === authenticatedTenantId),
    physicalContainmentEdges: (fullState.physicalContainmentEdges || []).filter((e) => e.tenantId === authenticatedTenantId),
    orgMembershipEdges: (fullState.orgMembershipEdges || []).filter((e) => e.tenantId === authenticatedTenantId),
    reportingEdges: (fullState.reportingEdges || []).filter((e) => e.tenantId === authenticatedTenantId),
    authorityEdges: (fullState.authorityEdges || []).filter((e) => e.tenantId === authenticatedTenantId),
    occupancyEdges: (fullState.occupancyEdges || []).filter((e) => e.tenantId === authenticatedTenantId),
    floorPlanRevisions: (fullState.floorPlanRevisions || []).filter((r) => r.tenantId === authenticatedTenantId),
    hierarchyRevisions: (fullState.hierarchyRevisions || []).filter((r) => r.tenantId === authenticatedTenantId),
    activeEditors: (fullState.activeEditors || []).filter((e) => e.tenantId === authenticatedTenantId),
    supportAccessGrants: (fullState.supportAccessGrants || []).filter((g) => g.tenantId === authenticatedTenantId),
    resourceGovernance: (fullState.resourceGovernance || []).filter((rg) => rg.tenantId === authenticatedTenantId),
    resourceAssignments: (fullState.resourceAssignments || []).filter((ra) => ra.tenantId === authenticatedTenantId),
    resourceSharingAgreements: (fullState.resourceSharingAgreements || []).filter(
      (ag) => ag.ownerTenantId === authenticatedTenantId || ag.receivingTenantId === authenticatedTenantId
    ),
    savedFilterViews: (fullState.savedFilterViews || []).filter((v) => v.tenantId === authenticatedTenantId),
    policyNodes: (fullState.policyNodes || []).filter(
      (p) => p.tenantId === authenticatedTenantId || p.tenantId === PLATFORM_TENANT_ID
    ),
    onboardingTemplates: [],
    temporaryDelegations: (fullState.temporaryDelegations || []).filter((d) => d.tenantId === authenticatedTenantId),
    policyVersions: (fullState.policyVersions || []).filter((pv) => pv.tenantId === authenticatedTenantId),
    allocationDecisions: (fullState.allocationDecisions || []).filter((ad) => ad.tenantId === authenticatedTenantId),
    penaltyCases: (fullState.penaltyCases || []).filter((pc) => pc.tenantId === authenticatedTenantId),
    fieldDefinitions: (fullState.fieldDefinitions || []).filter((fd) => fd.tenantId === authenticatedTenantId),
    identifierValidationProfiles: (fullState.identifierValidationProfiles || []).filter(
      (ip) => ip.tenantId === authenticatedTenantId
    ),
    academicSessions: (fullState.academicSessions || []).filter((as) => as.tenantId === authenticatedTenantId),
    academicYearDefinitions: (fullState.academicYearDefinitions || []).filter(
      (ay) => ay.tenantId === authenticatedTenantId
    ),
    academicDepartments: (fullState.academicDepartments || []).filter(
      (ad) => ad.tenantId === authenticatedTenantId
    ),
    studentCategories: (fullState.studentCategories || []).filter(
      (sc) => sc.tenantId === authenticatedTenantId
    ),
    hostelProfiles: (fullState.hostelProfiles || []).filter((hp) => hp.tenantId === authenticatedTenantId),
    allocationExceptions: (fullState.allocationExceptions || []).filter(
      (ae) => ae.tenantId === authenticatedTenantId
    ),
    allocationRounds: (fullState.allocationRounds || []).filter((ar) => ar.tenantId === authenticatedTenantId),
    seedManifests: (fullState.seedManifests || []).filter((sm) => sm.tenantId === authenticatedTenantId),
    registrationPrograms: (fullState.registrationPrograms || []).filter((rp) => rp.tenantId === authenticatedTenantId),
    registrations: (fullState.registrations || []).filter((reg) => reg.tenantId === authenticatedTenantId),
    paymentSubmissions: (fullState.paymentSubmissions || []).filter((ps) => ps.tenantId === authenticatedTenantId),
    paymentVerificationDecisions: (fullState.paymentVerificationDecisions || []).filter(
      (pd) => pd.tenantId === authenticatedTenantId
    ),
    auditTrail: fullState.auditTrail.filter((a) => a.tenantId === authenticatedTenantId),
    notifications: fullState.notifications.filter(
      (n) => n.tenantId === authenticatedTenantId || n.tenantId === PLATFORM_TENANT_ID
    ),
    institutionAccessRequests: [],
    platformRequests: scopedPlatformRequests,
    githubWebhookEvents: [],
    platformApprovals: [],
    provisioningRuns: [],
    platformOperators: [],
    platformFeatureFlags: [],
  };
}
