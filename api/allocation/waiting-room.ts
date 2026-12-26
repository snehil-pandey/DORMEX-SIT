/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: POST /api/allocation/waiting-room
 * Actions: join | cancel | close-priority-window | reconcile-expired
 *
 * Executes strictly inside Firebase Admin Firestore ACID transactions.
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
  cancelWaitingRoomEntryAuthoritative,
  closePriorityWindowAuthoritative,
  getFirebaseAdminRuntime,
  joinWaitingRoomAuthoritative,
  reconcilePoolTurnInTx,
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
    const tenantId = String(body.tenantId || '').trim();
    const poolId = String(body.poolId || '').trim();

    if (!tenantId || !poolId) {
      throw new ServerlessHttpError('INVALID_INPUT', 'tenantId and poolId are required.', 400);
    }

    if (action === 'join') {
      const cycleId = String(body.cycleId || '').trim();
      const studentId = String(body.studentId || '').trim();
      if (!cycleId || !studentId) {
        throw new ServerlessHttpError('INVALID_INPUT', 'cycleId and studentId are required.', 400);
      }
      const result = await joinWaitingRoomAuthoritative(store, actor, {
        tenantId,
        cycleId,
        poolId,
        studentId,
      });
      sendJson(res, 201, { ok: true, ...result });
      return;
    }

    if (action === 'cancel') {
      const studentId = String(body.studentId || '').trim();
      if (!studentId) {
        throw new ServerlessHttpError('INVALID_INPUT', 'studentId is required.', 400);
      }
      const result = await cancelWaitingRoomEntryAuthoritative(store, actor, {
        tenantId,
        poolId,
        studentId,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (action === 'close-priority-window') {
      const result = await closePriorityWindowAuthoritative(store, actor, {
        tenantId,
        poolId,
        reason: String(body.reason || ''),
      });
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (action === 'reconcile-expired') {
      if (actor.accountCategory === 'ORDINARY_USER' && actor.tenantId !== tenantId) {
        throw new ServerlessHttpError('CROSS_TENANT_FORBIDDEN', 'Cross-tenant access denied.', 403);
      }
      const result = await store.runTransaction(async (tx) =>
        reconcilePoolTurnInTx(tx, tenantId, poolId, Date.now(), actor.uid, actor.canonicalRole)
      );
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    throw new ServerlessHttpError(
      'UNKNOWN_ACTION',
      'Supported actions: join, cancel, close-priority-window, reconcile-expired.',
      400
    );
  } catch (err) {
    handleServerlessError(res, err);
  }
}
