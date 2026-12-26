/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared path resolution & method dispatch helpers for consolidated Vercel Function routers.
 * Supports both Vercel `vercel.json` rewrites (`?__route=...`) and direct test invocations (`req.url`).
 */

import {
  applyCorsAndCheckOrigin,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';

export function resolveApiPathname(req: VercelLikeRequest): string {
  const fromQuery = req.query?.__route;
  const rawRoute =
    typeof fromQuery === 'string' && fromQuery.trim()
      ? fromQuery.trim()
      : Array.isArray(fromQuery) && fromQuery[0]
        ? String(fromQuery[0]).trim()
        : (req.url || '/').split('?')[0];

  const normalized = rawRoute.replace(/\/+$/, '');
  return normalized || '/';
}

export function extractQueryParam(req: VercelLikeRequest, key: string): string {
  const val = req.query?.[key];
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val) && val[0]) return String(val[0]).trim();
  return '';
}

export function safeDecodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function handlePreflight(req: VercelLikeRequest, res: VercelLikeResponse): boolean {
  if (req.method === 'OPTIONS') {
    applyCorsAndCheckOrigin(req, res);
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

export function sendNotFoundApi(res: VercelLikeResponse, pathname: string): void {
  sendJson(res, 404, {
    ok: false,
    error: {
      code: 'API_ENDPOINT_NOT_FOUND',
      message: `No API handler registered for '${pathname}'.`,
    },
  });
}
