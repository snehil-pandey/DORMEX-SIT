/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: POST /api/admin/governance
 * Authoritative penalty enforcement and privileged governance actions.
 */

import {
  applyCorsAndCheckOrigin,
  extractBearerToken,
  handleServerlessError,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../src/server/vercelAuthAndHttp.js';
import {
  applyPenaltyAuthoritative,
  authenticateBearerActor,
  getFirebaseAdminRuntime,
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
    const action = String(body.action || '').trim();

    if (action === 'apply-penalty') {
      const tenantId = String(body.tenantId || '').trim();
      const studentId = String(body.studentId || '').trim();
      const severity = String(body.severity || '').trim() as
        | 'WARNING'
        | 'QUEUE_SKIP'
        | 'ALLOCATION_BLOCK';
      const reason = String(body.reason || '').trim();
      if (!tenantId || !studentId || !['WARNING', 'QUEUE_SKIP', 'ALLOCATION_BLOCK'].includes(severity)) {
        throw new ServerlessHttpError(
          'INVALID_INPUT',
          'tenantId, studentId, and valid severity (WARNING|QUEUE_SKIP|ALLOCATION_BLOCK) are required.',
          400
        );
      }
      const result = await applyPenaltyAuthoritative(store, actor, {
        tenantId,
        studentId,
        poolId: typeof body.poolId === 'string' && body.poolId.trim() ? body.poolId.trim() : undefined,
        severity,
        reason,
      });
      sendJson(res, 201, { ok: true, ...result });
      return;
    }

    throw new ServerlessHttpError('UNKNOWN_ACTION', 'Supported actions: apply-penalty.', 400);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
