/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: POST /api/allocation/confirm
 * Authoritative atomic seat confirmation enforcing 20/15/5 capacity, priority window protection,
 * eligibility, active-turn ownership, lazy expiration, and idempotency.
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
  authenticateBearerActor,
  confirmSeatAllocationAuthoritative,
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

    const tenantId = String(body.tenantId || '').trim();
    const cycleId = String(body.cycleId || '').trim();
    const poolId = String(body.poolId || '').trim();
    const studentId = String(body.studentId || '').trim();
    const seatId = String(body.seatId || '').trim();
    const headerIdem = String(req.headers['x-idempotency-key'] || '').trim();
    const idempotencyKey = String(body.idempotencyKey || headerIdem || '').trim() || undefined;

    if (!tenantId || !cycleId || !poolId || !studentId || !seatId) {
      throw new ServerlessHttpError(
        'INVALID_INPUT',
        'tenantId, cycleId, poolId, studentId, and seatId are required.',
        400
      );
    }

    const result = await confirmSeatAllocationAuthoritative(store, actor, {
      tenantId,
      cycleId,
      poolId,
      studentId,
      seatId,
      idempotencyKey,
    });
    sendJson(res, result.idempotentReplay ? 200 : 201, { ok: true, ...result });
  } catch (err) {
    handleServerlessError(res, err);
  }
}
