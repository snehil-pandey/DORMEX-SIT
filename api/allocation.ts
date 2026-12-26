/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #3 (Authenticated Allocation Transaction Boundary):
 * - POST /api/allocation/waiting-room
 * - POST /api/allocation/confirm
 */

import {
  handleServerlessError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';
import { resolveApiPathname, sendNotFoundApi } from '../src/server/vercelHandlers/routeUtils.js';
import {
  handleAllocationConfirm,
  handleAllocationWaitingRoom,
} from '../src/server/vercelHandlers/allocationHandlers.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    const pathname = resolveApiPathname(req);

    if (pathname === '/api/allocation/waiting-room') {
      await handleAllocationWaitingRoom(req, res);
      return;
    }
    if (pathname === '/api/allocation/confirm') {
      await handleAllocationConfirm(req, res);
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
