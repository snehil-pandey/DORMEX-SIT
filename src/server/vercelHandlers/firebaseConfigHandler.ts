/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handler: GET /api/firebase-config
 * Serves ONLY public Firebase Web SDK identifiers from server env vars.
 */

import {
  applyCorsAndCheckOrigin,
  getPublicFirebaseWebEnvConfig,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import { handlePreflight } from './routeUtils.js';

export async function handleFirebaseConfig(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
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
