/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/auth/public-context
 * Returns safe public platform identity metadata (zero institutional PII, zero secrets).
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  handleServerlessError,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../src/server/vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../../src/server/firebaseAdminAllocation.js';

const DEFAULT_PUBLIC_IDENTITY = {
  internalPlatformId: 'platform_core_accomm_v1',
  productName: 'DORMEX',
  productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
  logoMonogram: 'DX',
};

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
    let activeInstitutionCount = 0;

    if (getFirebaseAdminEnvConfig().configured) {
      try {
        const { store } = await getFirebaseAdminRuntime();
        const activeTenants = await store.runTransaction((tx) =>
          tx.list('tenants', [{ field: 'lifecycleState', op: '==', value: 'ACTIVE' }])
        );
        activeInstitutionCount = activeTenants.length;
      } catch {
        // Keep zero count cleanly if Firestore is temporarily unreachable
      }
    }

    sendJson(res, 200, {
      ok: true,
      platformIdentity: DEFAULT_PUBLIC_IDENTITY,
      activeStorageProvider: 'firebase_firestore',
      activeInstitutionCount,
    });
  } catch (err) {
    handleServerlessError(res, err);
  }
}
