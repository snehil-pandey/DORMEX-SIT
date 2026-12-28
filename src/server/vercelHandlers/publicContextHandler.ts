/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handler: GET /api/auth/public-context
 * Returns safe public platform identity metadata (zero institutional PII, zero secrets).
 */

import {
  applyCorsAndCheckOrigin,
  describeSafeServerError,
  getFirebaseAdminEnvConfig,
  resolveCanonicalAppUrl,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../firebaseAdminAllocation.js';
import { handlePreflight } from './routeUtils.js';

const DEFAULT_PUBLIC_IDENTITY = {
  internalPlatformId: 'platform_core_accomm_v1',
  productName: 'DORMEX',
  productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
  logoMonogram: 'DX',
};

export async function handlePublicContext(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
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
    } catch (err) {
      const safe = describeSafeServerError(err);
      console.error('[public-context]', safe.name, safe.code || '', safe.message);
      // Keep zero count cleanly if Firestore is temporarily unreachable
    }
  }

  sendJson(res, 200, {
    ok: true,
    platformIdentity: DEFAULT_PUBLIC_IDENTITY,
    canonicalAppUrl: resolveCanonicalAppUrl(),
    activeStorageProvider: 'firebase_firestore',
    activeInstitutionCount,
    websocketEnabled: false,
    realtimeTransport: 'none',
  });
}
