/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/v1/public/institutions
 * Returns active public institution directory metadata from Firestore when configured.
 * Zero mock data, zero PII, zero developer internals.
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  handleServerlessError,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../../src/server/vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../../../src/server/firebaseAdminAllocation.js';

const DEFAULT_PUBLIC_IDENTITY = {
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
    const institutions: Array<Record<string, unknown>> = [];

    if (getFirebaseAdminEnvConfig().configured) {
      try {
        const { store } = await getFirebaseAdminRuntime();
        const activeTenants = await store.runTransaction((tx) =>
          tx.list('tenants', [{ field: 'lifecycleState', op: '==', value: 'ACTIVE' }])
        );

        for (const entry of activeTenants) {
          const t = entry.data;
          const slug = String(t.slug || entry.id).trim();
          institutions.push({
            tenantId: String(t.tenantId || entry.id),
            slug,
            institutionName: String(t.institutionName || slug),
            systemDisplayName: String(t.systemDisplayName || t.institutionName || slug),
            institutionLogoText: String(t.institutionLogoText || slug.slice(0, 3).toUpperCase()),
            accentColorHex: String(t.accentColorHex || '#2563EB'),
            loginPageSubtitle: String(t.loginPageSubtitle || ''),
            terminology: t.terminology && typeof t.terminology === 'object' ? t.terminology : {},
            activeBuildingCount: Number(t.activeBuildingCount || 0),
            openCycleCount: Number(t.openCycleCount || 0),
            portalPath: `/i/${slug}`,
            loginPath: `/i/${slug}/login`,
          });
        }
      } catch {
        // Return empty directory cleanly when Firestore is temporarily unavailable
      }
    }

    sendJson(res, 200, {
      ok: true,
      platformIdentity: DEFAULT_PUBLIC_IDENTITY,
      institutions,
      totalActive: institutions.length,
    });
  } catch (err) {
    handleServerlessError(res, err);
  }
}
