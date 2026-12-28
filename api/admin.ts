/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #4 (Privileged Admin & Governance Boundary):
 * - POST /api/admin/claims
 * - POST /api/admin/governance
 * - GET  /api/v1/developer/institution-requests
 * - POST /api/v1/developer/institution-requests/:requestId/review
 * - GET  /api/v1/developer/overview
 * - GET  /api/v1/developer/health
 * - GET  /api/v1/developer/institutions
 * - GET  /api/v1/developer/requests
 * - GET  /api/v1/developer/modules
 * - GET  /api/v1/developer/audit
 * - GET  /api/v1/developer/control-plane/operations
 * - *    /api/v1/developer/control-plane/* (authenticated JSON fallback)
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
import {
  handleAdminClaims,
  handleAdminGovernance,
} from '../src/server/vercelHandlers/adminHandlers.js';
import {
  handleDeveloperAuditList,
  handleDeveloperHealth,
  handleDeveloperInstitutionRequestReview,
  handleDeveloperInstitutionRequestsList,
  handleDeveloperInstitutionsList,
  handleDeveloperModulesList,
  handleDeveloperOverview,
  handleDeveloperPlatformRequestsList,
} from '../src/server/vercelHandlers/developerAuthHandler.js';
import {
  handleDeveloperAuditVerifyChain,
  handleDeveloperControlPlaneDatabase,
  handleDeveloperControlPlaneNotImplemented,
  handleDeveloperControlPlaneOperations,
} from '../src/server/vercelHandlers/developerControlPlaneHandler.js';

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
    if (pathname === '/api/v1/developer/institution-requests') {
      await handleDeveloperInstitutionRequestsList(req, res);
      return;
    }
    const reviewMatch = /^\/api\/v1\/developer\/institution-requests\/([^/]+)\/review$/.exec(
      pathname
    );
    if (reviewMatch) {
      await handleDeveloperInstitutionRequestReview(req, res, safeDecodePathSegment(reviewMatch[1]));
      return;
    }
    if (pathname === '/api/v1/developer/overview') {
      await handleDeveloperOverview(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/health') {
      await handleDeveloperHealth(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/institutions') {
      await handleDeveloperInstitutionsList(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/requests') {
      await handleDeveloperPlatformRequestsList(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/modules') {
      await handleDeveloperModulesList(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/audit') {
      await handleDeveloperAuditList(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/control-plane/operations') {
      await handleDeveloperControlPlaneOperations(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/control-plane/audit/verify-chain') {
      await handleDeveloperAuditVerifyChain(req, res);
      return;
    }
    if (
      pathname === '/api/v1/developer/control-plane/database' ||
      pathname.startsWith('/api/v1/developer/control-plane/database/')
    ) {
      await handleDeveloperControlPlaneDatabase(req, res, pathname);
      return;
    }
    if (pathname.startsWith('/api/v1/developer/control-plane/')) {
      await handleDeveloperControlPlaneNotImplemented(req, res, pathname);
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
