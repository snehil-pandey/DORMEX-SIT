/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: POST /api/admin/claims
 * Server-minted Firebase Auth custom claims (accountCategory, tenantId, canonicalRole, studentId)
 * with refresh-token revocation and immutable hash-chained audit logging.
 */

import {
  applyCorsAndCheckOrigin,
  extractBearerToken,
  handleServerlessError,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  type ThreeTierCategory,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../src/server/vercelAuthAndHttp.js';
import {
  authenticateBearerActor,
  getFirebaseAdminRuntime,
  setCustomClaimsAuthoritative,
} from '../../src/server/firebaseAdminAllocation.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (req.method === 'OPTIONS') {
    applyCorsAndCheckOrigin(req, res);
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  if (!applyCorsAndCheckOrigin(req, res)) {
    sendJson(res, 403, { ok: false, error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Untrusted request origin.' } });
    return;
  }

  try {
    const { store, auth } = await getFirebaseAdminRuntime();
    const actor = await authenticateBearerActor(auth, extractBearerToken(req));
    const body = await readJsonBody<Record<string, unknown>>(req);

    const targetUid = String(body.targetUid || '').trim();
    const tenantId = String(body.tenantId || '').trim();
    const accountCategory = String(body.accountCategory || '').trim() as ThreeTierCategory;
    const canonicalRole = String(body.canonicalRole || '').trim();
    const reason = String(body.reason || '').trim();

    if (!targetUid || !canonicalRole || !accountCategory) {
      throw new ServerlessHttpError(
        'INVALID_INPUT',
        'targetUid, accountCategory, and canonicalRole are required.',
        400
      );
    }

    if (
      accountCategory !== 'PLATFORM_STAFF' &&
      accountCategory !== 'OFFICE_PERSONNEL' &&
      accountCategory !== 'ORDINARY_USER'
    ) {
      throw new ServerlessHttpError('INVALID_CATEGORY', 'Invalid accountCategory.', 400);
    }

    const result = await setCustomClaimsAuthoritative(store, auth, actor, {
      targetUid,
      tenantId,
      accountCategory,
      canonicalRole,
      studentId: typeof body.studentId === 'string' ? body.studentId.trim() : null,
      permissions: Array.isArray(body.permissions)
        ? body.permissions.filter((p): p is string => typeof p === 'string')
        : undefined,
      reason,
    });
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    handleServerlessError(res, err);
  }
}
