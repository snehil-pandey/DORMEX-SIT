/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: POST /api/v1/institution-requests
 * Persists institutional onboarding access requests in Cloud Firestore (`institutionAccessRequests`)
 * using the Firebase Admin SDK. Zero mock data, zero hardcoded tenants, zero plaintext access codes.
 */

import crypto from 'node:crypto';
import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  handleServerlessError,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../src/server/vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../../src/server/firebaseAdminAllocation.js';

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

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    if (req.method === 'OPTIONS') {
      applyCorsAndCheckOrigin(req, res);
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, {
        ok: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' },
      });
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

    if (!getFirebaseAdminEnvConfig().configured) {
      throw new ServerlessHttpError(
        'FIREBASE_ADMIN_UNCONFIGURED',
        'Institutional access requests require Firebase Admin credentials configured on the server.',
        503
      );
    }

    const rawAccessCode = `DXR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const accessCodeHash = sha256Hex(rawAccessCode);
    const { store } = await getFirebaseAdminRuntime();

    const created = await store.runTransaction(async (tx) => {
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
      return record;
    });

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
  } catch (err) {
    handleServerlessError(res, err);
  }
}
