/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #1 (Public Read & Onboarding Boundary):
 * Consolidates unauthenticated public reads and access-request submission/lookup:
 * - GET  /api/health
 * - GET  /api/firebase-config
 * - GET  /api/auth/public-context
 * - GET  /api/v1/public/institutions
 * - GET  /api/v1/public/institutions/:slug
 * - POST /api/v1/institution-requests
 * - GET  /api/v1/institution-requests/:requestId
 *
 * Strictly rejects any non-public path (e.g. /api/admin/*, /api/allocation/*, /api/cron/*).
 */

import {
  handleServerlessError,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';
import {
  resolveApiPathname,
  safeDecodePathSegment,
  sendNotFoundApi,
} from '../src/server/vercelHandlers/routeUtils.js';
import { handleHealth } from '../src/server/vercelHandlers/healthHandler.js';
import { handleFirebaseConfig } from '../src/server/vercelHandlers/firebaseConfigHandler.js';
import { handlePublicContext } from '../src/server/vercelHandlers/publicContextHandler.js';
import {
  handlePublicInstitutionBySlug,
  handlePublicInstitutionsList,
} from '../src/server/vercelHandlers/publicInstitutionsHandler.js';
import {
  handleGetInstitutionRequestStatus,
  handleSubmitInstitutionRequest,
} from '../src/server/vercelHandlers/institutionRequestsHandler.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    const pathname = resolveApiPathname(req);

    if (pathname === '/api/health') {
      await handleHealth(req, res);
      return;
    }
    if (pathname === '/api/firebase-config') {
      await handleFirebaseConfig(req, res);
      return;
    }
    if (pathname === '/api/auth/public-context') {
      await handlePublicContext(req, res);
      return;
    }
    if (pathname === '/api/v1/public/institutions') {
      await handlePublicInstitutionsList(req, res);
      return;
    }

    const slugMatch = /^\/api\/v1\/public\/institutions\/([^/]+)$/.exec(pathname);
    if (slugMatch) {
      await handlePublicInstitutionBySlug(req, res, safeDecodePathSegment(slugMatch[1]));
      return;
    }

    if (pathname === '/api/v1/institution-requests') {
      await handleSubmitInstitutionRequest(req, res);
      return;
    }

    const reqMatch = /^\/api\/v1\/institution-requests\/([^/]+)$/.exec(pathname);
    if (reqMatch) {
      await handleGetInstitutionRequestStatus(req, res, safeDecodePathSegment(reqMatch[1]));
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
