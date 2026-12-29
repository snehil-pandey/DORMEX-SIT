/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handlers:
 * - GET /api/v1/public/institutions
 * - GET /api/v1/public/institutions/:slug
 */

import {
  applyCorsAndCheckOrigin,
  describeSafeServerError,
  getFirebaseAdminEnvConfig,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import { getFirebaseAdminRuntime } from '../firebaseAdminAllocation.js';
import { extractQueryParam, handlePreflight } from './routeUtils.js';

const DEFAULT_PUBLIC_IDENTITY = {
  productName: 'DORMEX',
  productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
  logoMonogram: 'DX',
};

const VALID_PUBLIC_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,40}$/;

function isPublicActiveLifecycle(stateRaw: unknown): boolean {
  const s = String(stateRaw || '').toUpperCase();
  return s === 'ACTIVE' || s === 'ACTIVE_INSTITUTION' || s === 'HANDOVER_PENDING';
}

export async function handlePublicInstitutionsList(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const institutions: Array<Record<string, unknown>> = [];

  if (getFirebaseAdminEnvConfig().configured) {
    try {
      const { store } = await getFirebaseAdminRuntime();
      const allTenants = await store.runTransaction((tx) => tx.list('tenants'));
      const activeTenants = allTenants.filter(
        (entry) =>
          entry.id !== '__PLATFORM__' &&
          entry.id !== 'platform_system' &&
          isPublicActiveLifecycle(entry.data.lifecycleState)
      );

      for (const entry of activeTenants) {
        const t = entry.data;
        const slug = String(t.slug || entry.id).trim().toLowerCase();
        institutions.push({
          tenantId: String(t.tenantId || entry.id),
          slug,
          lifecycleState: String(t.lifecycleState || 'ACTIVE').toUpperCase(),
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
    } catch (err) {
      const safe = describeSafeServerError(err);
      console.error('[public-institutions:list]', safe.name, safe.code || '', safe.message);
      // Return empty directory cleanly when Firestore is temporarily unavailable
    }
  }

  sendJson(res, 200, {
    ok: true,
    platformIdentity: DEFAULT_PUBLIC_IDENTITY,
    institutions,
    totalActive: institutions.length,
  });
}

export async function handlePublicInstitutionBySlug(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  explicitSlug?: string
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const urlPath = (req.url || '').split('?')[0].replace(/\/+$/, '');
  const parts = urlPath.split('/').filter(Boolean);
  const slug = (explicitSlug || extractQueryParam(req, 'slug') || parts[parts.length - 1] || '')
    .trim()
    .toLowerCase();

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

  const adminCfg = getFirebaseAdminEnvConfig();
  if (!adminCfg.configured) {
    const issueSummary = adminCfg.issues
      .filter((i) => i.variable !== 'FIREBASE_ADMIN_DATABASE_URL')
      .map((i) => `${i.variable} (${i.code})`)
      .join(', ');
    sendJson(res, 503, {
      ok: false,
      error: {
        code: 'FIREBASE_ADMIN_UNCONFIGURED',
        message: `Public institution lookup requires valid Firebase Admin credentials on the server: ${issueSummary || adminCfg.missingFields.join(', ')}.`,
      },
    });
    return;
  }

  try {
    const { store } = await getFirebaseAdminRuntime();
    const matches = await store.runTransaction((tx) =>
      tx.list('tenants', [{ field: 'slug', op: '==', value: slug }])
    );

    const activeEntry = matches.find((entry) =>
      isPublicActiveLifecycle(entry.data.lifecycleState)
    );

    if (!activeEntry) {
      if (matches.length > 0) {
        const matchedState = String(matches[0].data.lifecycleState || 'DRAFT').toUpperCase();
        if (matchedState === 'SUSPENDED' || matchedState === 'ARCHIVED') {
          sendJson(res, 403, {
            ok: false,
            error: {
              code: 'INSTITUTION_SUSPENDED',
              lifecycleState: matchedState,
              message: `The portal for '${slug}' is currently ${matchedState} and login is disabled. Contact the Platform Owner to restore access.`,
            },
          });
          return;
        }
        sendJson(res, 403, {
          ok: false,
          error: {
            code: 'INSTITUTION_INACTIVE',
            lifecycleState: matchedState,
            message: `The portal for '${slug}' exists with status ${matchedState}, so it is not ready for login yet. Complete Run 10-Step Provisioning in /dev/institutions to activate it.`,
          },
        });
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: {
          code: 'INSTITUTION_NOT_FOUND',
          message: `No active institutional portal found for '${slug}'. Confirm the exact slug in /institutions or check /request-status.`,
        },
      });
      return;
    }

    const t = activeEntry.data;
    const resolvedSlug = String(t.slug || activeEntry.id).trim().toLowerCase();
    const lifecycleState = String(t.lifecycleState || 'ACTIVE').toUpperCase();
    sendJson(res, 200, {
      ok: true,
      institution: {
        tenantId: String(t.tenantId || activeEntry.id),
        slug: resolvedSlug,
        lifecycleState,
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
  } catch (err) {
    const safe = describeSafeServerError(err);
    console.error('[public-institutions:slug]', safe.name, safe.code || '', safe.message);
    sendJson(res, 503, {
      ok: false,
      error: {
        code: 'INSTITUTION_LOOKUP_UNAVAILABLE',
        message: 'Unable to resolve institution metadata right now.',
      },
    });
  }
}
