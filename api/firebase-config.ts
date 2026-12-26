/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/firebase-config
 *
 * Serves ONLY public Firebase Web SDK identifiers at runtime from non-VITE_*
 * server environment variables so Vercel requires zero VITE_* variables.
 * NEVER exposes FIREBASE_ADMIN_PRIVATE_KEY, FIREBASE_ADMIN_CLIENT_EMAIL, or CRON_SECRET.
 */

import {
  applyCorsAndCheckOrigin,
  getPublicFirebaseWebEnvConfig,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';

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
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const publicCfg = getPublicFirebaseWebEnvConfig();

  sendJson(res, 200, {
    ok: true,
    configured: publicCfg.configured,
    useEmulators: publicCfg.useEmulators,
    emulatorHost: publicCfg.emulatorHost,
    missingFields: publicCfg.missingFields,
    config: publicCfg.config,
  });
}
