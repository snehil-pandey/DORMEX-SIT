/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handlers (Authenticated ACID Allocation Boundary):
 * - POST /api/allocation/waiting-room
 * - POST /api/allocation/confirm
 */

import {
  applyCorsAndCheckOrigin,
  extractBearerToken,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  authenticateBearerActor,
  cancelWaitingRoomEntryAuthoritative,
  closePriorityWindowAuthoritative,
  confirmSeatAllocationAuthoritative,
  getFirebaseAdminRuntime,
  joinWaitingRoomAuthoritative,
  reconcilePoolTurnInTx,
} from '../firebaseAdminAllocation.js';
import { handlePreflight } from './routeUtils.js';

export async function handleAllocationWaitingRoom(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  if (!applyCorsAndCheckOrigin(req, res)) {
    sendJson(res, 403, { ok: false, error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Untrusted request origin.' } });
    return;
  }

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
    if (actor.accountCategory !== 'PLATFORM_STAFF' && actor.tenantId !== tenantId) {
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
}

export async function handleAllocationConfirm(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
    return;
  }
  if (!applyCorsAndCheckOrigin(req, res)) {
    sendJson(res, 403, { ok: false, error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Untrusted request origin.' } });
    return;
  }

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
}
