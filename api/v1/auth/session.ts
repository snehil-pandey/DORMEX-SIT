/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/v1/auth/session
 * Returns `{ ok: true, authenticated: false }` cleanly when no trusted Bearer
 * Firebase ID token is supplied (eliminates 404 during SPA bootstrap on Vercel).
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  handleServerlessError,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../../src/server/vercelAuthAndHttp.js';
import {
  authenticateBearerActor,
  getFirebaseAdminRuntime,
} from '../../../src/server/firebaseAdminAllocation.js';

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
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return;
    }

    applyCorsAndCheckOrigin(req, res);
    const rawAuth = req.headers?.authorization;
    const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    const match = typeof authHeader === 'string' ? /^Bearer\s+(.+)$/i.exec(authHeader.trim()) : null;
    const token = match ? match[1].trim() : null;

    if (!token || !getFirebaseAdminEnvConfig().configured) {
      sendJson(res, 200, { ok: true, authenticated: false });
      return;
    }

    try {
      const { auth } = await getFirebaseAdminRuntime();
      const actor = await authenticateBearerActor(auth, token);
      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        trustBoundary:
          actor.accountCategory === 'PLATFORM_STAFF'
            ? 'PLATFORM_DEVELOPER'
            : 'INSTITUTIONAL_TENANT',
        actor: {
          uid: actor.uid,
          tenantId: actor.tenantId,
          accountCategory: actor.accountCategory,
          canonicalRole: actor.canonicalRole,
          studentId: actor.studentId,
        },
      });
    } catch {
      sendJson(res, 200, { ok: true, authenticated: false });
    }
  } catch (err) {
    handleServerlessError(res, err);
  }
}
