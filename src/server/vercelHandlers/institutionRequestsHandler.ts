/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handlers:
 * - POST /api/v1/institution-requests
 * - GET /api/v1/institution-requests/:requestId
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
import { getFirebaseAdminRuntime } from '../firebaseAdminAllocation.js';
import { createLinkedApprovalForAccessRequestTx } from './developerLifecycleHandler.js';
import { extractQueryParam, handlePreflight, safeDecodePathSegment } from './routeUtils.js';

const RESERVED_SLUGS = new Set([
  'api',
  'app',
  'dev',
  'devographics',
  'admin',
  'auth',
  'login',
  'logout',
  'signup',
  'institutions',
  'institution-request',
  'request-access',
  'request-status',
  'docs',
  'health',
  'healthz',
  'readyz',
  'static',
  'assets',
  'i',
  'platform',
  'system',
  'root',
  'support',
]);

const VALID_INSTITUTION_TYPES = new Set([
  'UNIVERSITY',
  'COLLEGE',
  'SCHOOL',
  'POLYTECHNIC',
  'RESEARCH_INSTITUTE',
  'OTHER',
]);

function slugifyInstitutionName(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export async function handleSubmitInstitutionRequest(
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

  const body = await readJsonBody<Record<string, unknown>>(req, 32 * 1024);
  const cleanName = String(body.institutionName || '').trim().slice(0, 140);
  const cleanEmail = String(body.officialEmail || '').trim().toLowerCase().slice(0, 160);
  const cleanContact = String(body.contactFullName || '').trim().slice(0, 120);
  const cleanRoleTitle = String(body.contactRoleTitle || '').trim().slice(0, 100);
  const cleanType = String(body.institutionType || 'UNIVERSITY').trim().toUpperCase();

  if (cleanName.length < 3) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'Institution name must be at least 3 characters.',
      400
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'A valid official institutional email address is required.',
      400
    );
  }
  if (cleanContact.length < 2) {
    throw new ServerlessHttpError(
      'VALIDATION_ERROR',
      'Primary contact full name is required.',
      400
    );
  }

  const candidateSlug = slugifyInstitutionName(String(body.requestedSlug || cleanName));
  if (candidateSlug.length < 2 || RESERVED_SLUGS.has(candidateSlug)) {
    throw new ServerlessHttpError(
      'INVALID_SLUG',
      `Requested URL slug '${candidateSlug}' is reserved or invalid. Choose a distinct institutional slug.`,
      422
    );
  }

  const adminCfg = getFirebaseAdminEnvConfig();
  if (!adminCfg.configured) {
    const issueSummary = adminCfg.issues
      .filter((i) => i.variable !== 'FIREBASE_ADMIN_DATABASE_URL')
      .map((i) => `${i.variable} (${i.code})`)
      .join(', ');
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_UNCONFIGURED',
      `Institutional access requests require valid Firebase Admin credentials on the server: ${issueSummary || adminCfg.missingFields.join(', ')}.`,
      503
    );
  }

  const rawAccessCode = `DXR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const accessCodeHash = sha256Hex(rawAccessCode);

  let created: Record<string, unknown>;
  try {
    const { store } = await getFirebaseAdminRuntime();
    created = await store.runTransaction(async (tx) => {
      const existingTenants = await tx.list('tenants', [
        { field: 'slug', op: '==', value: candidateSlug },
      ]);
      if (existingTenants.length > 0) {
        throw new ServerlessHttpError(
          'SLUG_ALREADY_TAKEN',
          `The institutional slug '${candidateSlug}' is already registered. Please propose an alternative slug.`,
          409
        );
      }

      const nowIso = new Date().toISOString();
      const randSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
      const reqId = `ireq_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
      const reqRef = `DORMEX-REQ-${new Date().getFullYear()}-${randSuffix}`;

      const desiredModules = Array.isArray(body.desiredModules)
        ? body.desiredModules
            .map((m) => String(m).trim().slice(0, 64))
            .filter(Boolean)
            .slice(0, 20)
        : ['ALLOCATION_20_15_5', 'FLOOR_PLAN_EDITOR', 'HIERARCHY_BUILDER'];

      const record = {
        id: reqId,
        requestRef: reqRef,
        accessCodeHash,
        institutionName: cleanName,
        requestedSlug: candidateSlug,
        institutionType: VALID_INSTITUTION_TYPES.has(cleanType) ? cleanType : 'UNIVERSITY',
        officialEmail: cleanEmail,
        contactFullName: cleanContact,
        contactRoleTitle: cleanRoleTitle || 'Institution Administrator',
        contactPhone: body.contactPhone ? String(body.contactPhone).trim().slice(0, 32) : null,
        officialDomain: body.officialDomain
          ? String(body.officialDomain).trim().toLowerCase().slice(0, 120)
          : null,
        estimatedStudents: Math.max(1, Math.min(200_000, Number(body.estimatedStudents) || 100)),
        estimatedBuildings: Math.max(1, Math.min(500, Number(body.estimatedBuildings) || 1)),
        desiredModules,
        notes: String(body.notes || '').trim().slice(0, 2000),
        status: 'REQUESTED',
        submittedAt: nowIso,
        updatedAt: nowIso,
        reviewedByDeveloperId: null,
        reviewDecisionNotes: null,
        provisionedTenantId: null,
        provisionedSlug: null,
      };

      tx.set(`institutionAccessRequests/${reqId}`, record);
      createLinkedApprovalForAccessRequestTx(tx, record);
      return record;
    });
  } catch (err) {
    if (err instanceof ServerlessHttpError) throw err;
    const safe = describeSafeServerError(err);
    console.error('[institution-requests:submit]', safe.name, safe.code || '', safe.message);
    throw new ServerlessHttpError(
      'FIRESTORE_OPERATION_FAILED',
      'Unable to save the institutional access request right now. Check Firebase Admin credentials and Firestore access in server logs.',
      503
    );
  }

  sendJson(res, 201, {
    ok: true,
    request: {
      id: created.id,
      requestRef: created.requestRef,
      institutionName: created.institutionName,
      requestedSlug: created.requestedSlug,
      status: created.status,
      submittedAt: created.submittedAt,
    },
    accessCode: rawAccessCode,
    statusCheckPath: '/request-status',
    message:
      'Institutional access request received. Save your Request Reference and Verification Code to track approval and provisioning status.',
  });
}

export async function handleGetInstitutionRequestStatus(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  explicitRequestId?: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const urlPath = (req.url || '').split('?')[0].replace(/\/+$/, '');
  const parts = urlPath.split('/').filter(Boolean);
  const lookupKey =
    explicitRequestId ||
    extractQueryParam(req, 'requestId') ||
    safeDecodePathSegment((parts[parts.length - 1] || '').trim());

  const headerCode = req.headers?.['x-request-access-code'];
  const accessCode =
    extractQueryParam(req, 'accessCode') ||
    (typeof headerCode === 'string'
      ? headerCode.trim()
      : Array.isArray(headerCode) && headerCode[0]
        ? String(headerCode[0]).trim()
        : '');

  if (!lookupKey || !accessCode) {
    throw new ServerlessHttpError(
      'VERIFICATION_CODE_REQUIRED',
      'Both request reference (or ID) and verification access code are required to view request status.',
      400
    );
  }

  const adminCfg = getFirebaseAdminEnvConfig();
  if (!adminCfg.configured) {
    const issueSummary = adminCfg.issues
      .filter((i) => i.variable !== 'FIREBASE_ADMIN_DATABASE_URL')
      .map((i) => `${i.variable} (${i.code})`)
      .join(', ');
    throw new ServerlessHttpError(
      'FIREBASE_ADMIN_UNCONFIGURED',
      `Request status lookup requires valid Firebase Admin credentials on the server: ${issueSummary || adminCfg.missingFields.join(', ')}.`,
      503
    );
  }

  let match: Record<string, unknown> | null = null;
  try {
    const { store } = await getFirebaseAdminRuntime();
    match = await store.runTransaction(async (tx) => {
      const byId = await tx.get(`institutionAccessRequests/${lookupKey}`);
      if (byId) return byId;
      const byRef = await tx.list('institutionAccessRequests', [
        { field: 'requestRef', op: '==', value: lookupKey.toUpperCase() },
      ]);
      return byRef[0]?.data || null;
    });
  } catch (err) {
    if (err instanceof ServerlessHttpError) throw err;
    const safe = describeSafeServerError(err);
    console.error('[institution-requests:status]', safe.name, safe.code || '', safe.message);
    throw new ServerlessHttpError(
      'FIRESTORE_OPERATION_FAILED',
      'Unable to check institutional access request status right now. Check Firebase Admin credentials and Firestore access in server logs.',
      503
    );
  }

  const presentedHash = sha256Hex(accessCode);
  const storedHash = match && typeof match.accessCodeHash === 'string' ? match.accessCodeHash : '';

  if (!match || !storedHash || !timingSafeEqualString(presentedHash, storedHash)) {
    throw new ServerlessHttpError(
      'REQUEST_NOT_FOUND_OR_INVALID_CODE',
      'No matching institutional access request was found for that reference and verification code.',
      404
    );
  }

  const provisionedSlug =
    typeof match.provisionedSlug === 'string' && match.provisionedSlug.trim()
      ? match.provisionedSlug.trim()
      : null;

  sendJson(res, 200, {
    ok: true,
    request: {
      id: String(match.id || lookupKey),
      requestRef: String(match.requestRef || lookupKey),
      institutionName: String(match.institutionName || ''),
      requestedSlug: String(match.requestedSlug || ''),
      institutionType: String(match.institutionType || 'UNIVERSITY'),
      status: String(match.status || 'REQUESTED'),
      submittedAt: String(match.submittedAt || ''),
      updatedAt: String(match.updatedAt || ''),
      reviewDecisionNotes:
        typeof match.reviewDecisionNotes === 'string' ? match.reviewDecisionNotes : null,
      provisionedSlug,
      portalLoginPath: provisionedSlug ? `/i/${provisionedSlug}/login` : null,
    },
  });
}
