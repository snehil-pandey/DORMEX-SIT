/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handlers (Privileged Admin & Governance Boundary):
 * - POST /api/admin/claims
 * - POST /api/admin/governance
 */

import {
  applyCorsAndCheckOrigin,
  extractBearerToken,
  readJsonBody,
  sendJson,
  ServerlessHttpError,
  type ThreeTierCategory,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  applyPenaltyAuthoritative,
  authenticateBearerActor,
  getFirebaseAdminRuntime,
  setCustomClaimsAuthoritative,
} from '../firebaseAdminAllocation.js';
import { handlePreflight } from './routeUtils.js';

export async function handleAdminClaims(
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
}

export async function handleAdminGovernance(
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
}
