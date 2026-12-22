/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Portable Frontend API Client Helper.
 *
 * Supports both:
 * 1. Same-origin deployments (Render/Railway/Fly/Docker serving dist/ + /api/*):
 *    VITE_API_BASE_URL is blank -> uses relative `/api/...` URLs.
 * 2. Split-origin deployments (Vercel hosting static SPA + Render/Railway/Fly hosting API):
 *    VITE_API_BASE_URL is set to the public API origin (e.g. https://api.dormex.example.edu).
 *
 * Security Invariant:
 * - Only non-secret public API origin is read via `import.meta.env.VITE_API_BASE_URL`.
 * - Zero server secrets are ever exposed to the frontend bundle.
 */

export function getApiBaseUrl(): string {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_API_BASE_URL || '').trim()
      : '';
  return raw.replace(/\/+$/, '');
}

export function resolveApiUrl(apiPath: string): string {
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function resolveWebSocketUrl(wsPath = '/ws'): string {
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  const base = getApiBaseUrl();
  if (base) {
    const parsed = new URL(base);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}${normalizedPath}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${normalizedPath}`;
}

let splitOriginInstalled = false;

/**
 * When VITE_API_BASE_URL is configured (split-origin hosting such as Vercel SPA + Render/Railway API),
 * transparently prefixes relative `/api/*` fetch calls with the configured backend origin and ensures
 * HttpOnly session cookies are included (`credentials: 'include'`).
 * Zero-op when VITE_API_BASE_URL is blank (same-origin deployments).
 */
export function installSplitOriginFetchAdapter(): void {
  if (splitOriginInstalled || typeof window === 'undefined') return;
  const base = getApiBaseUrl();
  if (!base) return;
  splitOriginInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (typeof input === 'string' && input.startsWith('/api/')) {
      return nativeFetch(`${base}${input}`, {
        credentials: 'include',
        ...init,
      });
    }
    return nativeFetch(input, init);
  };
}
