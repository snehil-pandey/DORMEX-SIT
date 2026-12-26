/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/health
 * Reports Firebase Admin & Spark/Vercel runtime capabilities without exposing secrets.
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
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
  const adminCfg = getFirebaseAdminEnvConfig();

  sendJson(res, 200, {
    ok: true,
    runtime: 'vercel_serverless',
    provider: 'firebase',
    firebaseAdminConfigured: adminCfg.configured,
    missingAdminVariables: adminCfg.missingFields,
    cronSecretConfigured: (process.env.CRON_SECRET || '').trim().length >= 16,
    constraints: {
      maxRequestBodyBytes: 4_500_000,
      vercelHobbyCronInterval: 'daily',
      rtdbSparkMaxConcurrentConnections: 100,
      firestoreSparkDailyReads: 50_000,
      firestoreSparkDailyWrites: 20_000,
      lazyTurnExpiryActive: true,
      firebaseCloudStorageAvailableOnSpark: false,
    },
  });
}
