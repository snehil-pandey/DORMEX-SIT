/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET|POST /api/cron/expire-turns
 * Triggered daily by Vercel Hobby Cron (`0 0 * * *`) and optionally by GitHub Actions
 * `schedule:` workflow using timing-safe `Authorization: Bearer <CRON_SECRET>`.
 *
 * NOTE: Primary turn-expiration guarantees rely on atomic lazy reclamation inside every
 * `/api/allocation/*` call so expired turns are never left blocking the queue between cron runs.
 */

import {
  handleServerlessError,
  sendJson,
  verifyCronBearer,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../src/server/vercelAuthAndHttp.js';
import {
  getFirebaseAdminRuntime,
  runScheduledTurnExpirySweep,
} from '../../src/server/firebaseAdminAllocation.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' } });
    return;
  }

  try {
    verifyCronBearer(req);
    const { store } = await getFirebaseAdminRuntime();
    const summary = await runScheduledTurnExpirySweep(store, { maxPools: 50 });
    sendJson(res, 200, { ok: true, ...summary, executedAt: new Date().toISOString() });
  } catch (err) {
    handleServerlessError(res, err);
  }
}
