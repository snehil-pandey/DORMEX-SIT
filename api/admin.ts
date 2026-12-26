/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #4 (Privileged Admin & Governance Boundary):
 * - POST /api/admin/claims
 * - POST /api/admin/governance
 */

import {
  handleServerlessError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';
import { resolveApiPathname, sendNotFoundApi } from '../src/server/vercelHandlers/routeUtils.js';
import {
  handleAdminClaims,
  handleAdminGovernance,
} from '../src/server/vercelHandlers/adminHandlers.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    const pathname = resolveApiPathname(req);

    if (pathname === '/api/admin/claims') {
      await handleAdminClaims(req, res);
      return;
    }
    if (pathname === '/api/admin/governance') {
      await handleAdminGovernance(req, res);
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
