/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Central Frontend Canonical Public URL Configuration for DORMEX.
 *
 * Guarantees:
 * - Zero hardcoded production hostnames scattered across UI components.
 * - Hydrated at runtime from `GET /api/auth/public-context` (`APP_URL`).
 * - Never treats Vercel deployment-specific preview hostnames
 *   (e.g. `<project>-<hash>-<team>.vercel.app`) as canonical production URLs.
 * - Preserves relative internal navigation and same-origin `/api/*` requests.
 */

let runtimeCanonicalAppUrl: string | null = null;

/**
 * Matches deployment-specific Vercel preview URLs such as:
 * `dormex-cz2raj2yy-snehil-pandeys-projects.vercel.app`
 */
export function isDeploymentPreviewHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower.endsWith('.vercel.app')) return false;
  const sub = lower.slice(0, -'.vercel.app'.length);
  // Vercel deployment-specific URLs always contain a generated hash segment
  return /-[a-z0-9]{8,}-/.test(sub);
}

export function normalizeCanonicalUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function setCanonicalAppUrl(raw: string | null | undefined): void {
  runtimeCanonicalAppUrl = normalizeCanonicalUrl(raw);
}

export function getCanonicalAppUrl(): string | null {
  return runtimeCanonicalAppUrl;
}

export function getCanonicalHost(): string {
  if (runtimeCanonicalAppUrl) {
    try {
      return new URL(runtimeCanonicalAppUrl).host;
    } catch {
      return '';
    }
  }
  if (typeof window !== 'undefined' && window.location?.host) {
    if (!isDeploymentPreviewHost(window.location.hostname || '')) {
      return window.location.host;
    }
  }
  return '';
}

/**
 * Constructs an absolute public URL for user-facing links (emails, shareable URLs,
 * canonical references) without leaking deployment-specific Vercel hostnames.
 * Falls back to a relative path when `APP_URL` is unconfigured.
 */
export function buildCanonicalPublicUrl(path = '/'): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (runtimeCanonicalAppUrl) {
    return `${runtimeCanonicalAppUrl}${normalizedPath}`;
  }
  return normalizedPath;
}
