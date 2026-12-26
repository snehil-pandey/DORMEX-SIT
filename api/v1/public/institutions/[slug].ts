/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function: GET /api/v1/public/institutions/:slug
 * Dynamically resolves a single ACTIVE institution's safe public metadata from Firestore.
 * Zero hardcoded institutions, zero mock data, zero PII, zero developer internals.
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../../../../src/server/vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../../../../src/server/firebaseAdminAllocation.js';

const VALID_PUBLIC_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,40}$/;

function extractSlug(req: VercelLikeRequest): string {
  const fromQuery = req.query?.slug;
  if (typeof fromQuery === 'string' && fromQuery.trim()) {
    return fromQuery.trim().toLowerCase();
  }
  if (Array.isArray(fromQuery) && fromQuery[0]) {
    return String(fromQuery[0]).trim().toLowerCase();
  }
  const urlPath = (req.url || '').split('?')[0].replace(/\/+$/, '');
  const parts = urlPath.split('/').filter(Boolean);
  return (parts[parts.length - 1] || '').trim().toLowerCase();
}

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
  const slug = extractSlug(req);
  if (!slug || !VALID_PUBLIC_SLUG_REGEX.test(slug)) {
    sendJson(res, 400, {
      ok: false,
      error: {
        code: 'INVALID_INSTITUTION_SLUG',
        message: 'Institution slug must contain only lowercase letters, digits, and hyphens (2-41 chars).',
      },
    });
    return;
  }

  if (!getFirebaseAdminEnvConfig().configured) {
    sendJson(res, 503, {
      ok: false,
      error: {
        code: 'FIREBASE_ADMIN_UNCONFIGURED',
        message: 'Public institution lookup requires Firebase Admin credentials on the server.',
      },
    });
    return;
  }

  try {
    const { store } = await getFirebaseAdminRuntime();
    const matches = await store.runTransaction((tx) =>
      tx.list('tenants', [{ field: 'slug', op: '==', value: slug }])
    );

    const activeEntry = matches.find(
      (entry) => String(entry.data.lifecycleState || '').toUpperCase() === 'ACTIVE'
    );

    if (!activeEntry) {
      sendJson(res, 404, {
        ok: false,
        error: {
          code: 'INSTITUTION_NOT_FOUND',
          message: `No active institutional portal found for '${slug}'.`,
        },
      });
      return;
    }

    const t = activeEntry.data;
    const resolvedSlug = String(t.slug || activeEntry.id).trim().toLowerCase();
    sendJson(res, 200, {
      ok: true,
      institution: {
        tenantId: String(t.tenantId || activeEntry.id),
        slug: resolvedSlug,
        institutionName: String(t.institutionName || resolvedSlug),
        systemDisplayName: String(t.systemDisplayName || t.institutionName || resolvedSlug),
        institutionLogoText: String(t.institutionLogoText || resolvedSlug.slice(0, 3).toUpperCase()),
        institutionType: String(t.institutionType || 'University / Residential Institution'),
        accentColorHex: String(t.accentColorHex || '#2563EB'),
        primaryColorHex: String(t.primaryColorHex || '#0F172A'),
        loginPageSubtitle: String(t.loginPageSubtitle || ''),
        campusAddress: String(t.campusAddress || t.address || ''),
        contactEmail: String(t.contactEmail || ''),
        terminology: t.terminology && typeof t.terminology === 'object' ? t.terminology : {},
        activeBuildingCount: Number(t.activeBuildingCount || 0),
        openCycleCount: Number(t.openCycleCount || 0),
        portalPath: `/i/${resolvedSlug}`,
        loginPath: `/i/${resolvedSlug}/login`,
      },
    });
  } catch {
    sendJson(res, 503, {
      ok: false,
      error: {
        code: 'INSTITUTION_LOOKUP_UNAVAILABLE',
        message: 'Unable to resolve institution metadata right now.',
      },
    });
  }
}
