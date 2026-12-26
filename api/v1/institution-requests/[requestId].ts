/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/v1/institution-requests/:requestId
 * Looks up an institutional onboarding request's safe status metadata using a matching
 * Request Reference (or ID) and verification access code compared in constant time.
 */

import crypto from 'node:crypto';
import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  handleServerlessError,
  sendJson,
  ServerlessHttpError,
  timingSafeEqualString,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../../src/server/vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../../../src/server/firebaseAdminAllocation.js';

function extractRequestId(req: VercelLikeRequest): string {
  const fromQuery = req.query?.requestId;
  if (typeof fromQuery === 'string' && fromQuery.trim()) return fromQuery.trim();
  if (Array.isArray(fromQuery) && fromQuery[0]) return String(fromQuery[0]).trim();
  const urlPath = (req.url || '').split('?')[0].replace(/\/+$/, '');
  const parts = urlPath.split('/').filter(Boolean);
  return decodeURIComponent((parts[parts.length - 1] || '').trim());
}

function extractAccessCode(req: VercelLikeRequest): string {
  const q = req.query?.accessCode;
  if (typeof q === 'string' && q.trim()) return q.trim();
  if (Array.isArray(q) && q[0]) return String(q[0]).trim();
  const h = req.headers?.['x-request-access-code'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  if (Array.isArray(h) && h[0]) return String(h[0]).trim();
  return '';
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
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, {
        ok: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' },
      });
      return;
    }

    applyCorsAndCheckOrigin(req, res);
    const lookupKey = extractRequestId(req);
    const accessCode = extractAccessCode(req);

    if (!lookupKey || !accessCode) {
      throw new ServerlessHttpError(
        'VERIFICATION_CODE_REQUIRED',
        'Both request reference (or ID) and verification access code are required to view request status.',
        400
      );
    }

    if (!getFirebaseAdminEnvConfig().configured) {
      throw new ServerlessHttpError(
        'FIREBASE_ADMIN_UNCONFIGURED',
        'Request status lookup requires Firebase Admin credentials configured on the server.',
        503
      );
    }

    const { store } = await getFirebaseAdminRuntime();
    const match = await store.runTransaction(async (tx) => {
      const byId = await tx.get(`institutionAccessRequests/${lookupKey}`);
      if (byId) return byId;
      const byRef = await tx.list('institutionAccessRequests', [
        { field: 'requestRef', op: '==', value: lookupKey.toUpperCase() },
      ]);
      return byRef[0]?.data || null;
    });

    const presentedHash = crypto.createHash('sha256').update(accessCode).digest('hex');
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
  } catch (err) {
    handleServerlessError(res, err);
  }
}
