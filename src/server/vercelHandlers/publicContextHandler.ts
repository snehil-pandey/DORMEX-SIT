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
  let publicIdentity: Record<string, unknown> = { ...DEFAULT_PUBLIC_IDENTITY };

  if (getFirebaseAdminEnvConfig().configured) {
    try {
      const { store } = await getFirebaseAdminRuntime();
      const { activeTenants, savedIdentity } = await store.runTransaction(async (tx) => {
        const [tenants, identityDoc] = await Promise.all([
          tx.list('tenants'),
          tx.get('platform/identity'),
        ]);
        return {
          activeTenants: tenants.filter((t) => {
            const s = String(t.data.lifecycleState || '').toUpperCase();
            return (
              t.id !== '__PLATFORM__' &&
              t.id !== 'platform_system' &&
              (s === 'ACTIVE' || s === 'ACTIVE_INSTITUTION' || s === 'HANDOVER_PENDING')
            );
          }),
          savedIdentity: identityDoc,
        };
      });
      activeInstitutionCount = activeTenants.length;
      if (savedIdentity) {
        publicIdentity = {
          ...DEFAULT_PUBLIC_IDENTITY,
          ...(typeof savedIdentity.productName === 'string' && savedIdentity.productName.trim()
            ? { productName: savedIdentity.productName.trim().slice(0, 60) }
            : {}),
          ...(typeof savedIdentity.productTagline === 'string' && savedIdentity.productTagline.trim()
            ? { productTagline: savedIdentity.productTagline.trim().slice(0, 180) }
            : {}),
          ...(typeof savedIdentity.logoMonogram === 'string' && savedIdentity.logoMonogram.trim()
            ? { logoMonogram: savedIdentity.logoMonogram.trim().slice(0, 4).toUpperCase() }
            : {}),
          ...(typeof savedIdentity.supportEmail === 'string' && savedIdentity.supportEmail.trim()
            ? { supportEmail: savedIdentity.supportEmail.trim().slice(0, 120) }
            : {}),
          ...(typeof savedIdentity.brandAccentHex === 'string' &&
          /^#[0-9a-fA-F]{6}$/.test(savedIdentity.brandAccentHex.trim())
            ? { brandAccentHex: savedIdentity.brandAccentHex.trim().toUpperCase() }
            : {}),
        };
      }
    } catch (err) {
      const safe = describeSafeServerError(err);
      console.error('[public-context]', safe.name, safe.code || '', safe.message);
      // Keep zero count cleanly if Firestore is temporarily unreachable
    }
  }

  sendJson(res, 200, {
    ok: true,
    platformIdentity: publicIdentity,
    canonicalAppUrl: resolveCanonicalAppUrl(),
    activeStorageProvider: 'firebase_firestore',
    activeInstitutionCount,
    websocketEnabled: false,
    realtimeTransport: 'none',
  });
}
