/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #2 (Identity & Session Verification Boundary):
 * - GET /api/v1/auth/session
 */

import {
  handleServerlessError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';
import { resolveApiPathname, sendNotFoundApi } from '../src/server/vercelHandlers/routeUtils.js';
import { handleAuthSession } from '../src/server/vercelHandlers/authSessionHandler.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    const pathname = resolveApiPathname(req);

    if (pathname === '/api/v1/auth/session') {
      await handleAuthSession(req, res);
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
