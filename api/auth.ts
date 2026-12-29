/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Function #2 (Identity & Session Verification Boundary):
 * - GET  /api/v1/auth/session
 * - GET  /api/v1/developer/auth/status
 * - POST /api/v1/developer/auth/claim-owner
 * - POST /api/v1/developer/auth/login
 * - POST /api/v1/developer/auth/logout
 */

import {
  handleServerlessError,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../src/server/vercelAuthAndHttp.js';
import { resolveApiPathname, sendNotFoundApi } from '../src/server/vercelHandlers/routeUtils.js';
import {
  clearInstitutionalCookies,
  handleAuthSession,
  handleInstitutionalLogin,
} from '../src/server/vercelHandlers/authSessionHandler.js';
import {
  handleDeveloperAuthClaimOwner,
  handleDeveloperAuthLogin,
  handleDeveloperAuthLogout,
  handleDeveloperAuthStatus,
} from '../src/server/vercelHandlers/developerAuthHandler.js';

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  try {
    const pathname = resolveApiPathname(req);

    if (pathname === '/api/v1/auth/login') {
      await handleInstitutionalLogin(req, res);
      return;
    }
    if (pathname === '/api/v1/auth/session') {
      await handleAuthSession(req, res);
      return;
    }
    if (pathname === '/api/v1/auth/logout') {
      clearInstitutionalCookies(req, res);
      await handleDeveloperAuthLogout(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/auth/status') {
      await handleDeveloperAuthStatus(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/auth/claim-owner') {
      await handleDeveloperAuthClaimOwner(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/auth/login') {
      await handleDeveloperAuthLogin(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/auth/logout') {
      await handleDeveloperAuthLogout(req, res);
      return;
    }
    if (pathname === '/api/v1/developer/auth/accept-invite') {
      sendJson(res, 400, {
        ok: false,
        error: {
          code: 'FIREBASE_AUTH_REQUIRED',
          message:
            'Platform developer invitations are activated through verified Firebase Authentication. Ask the Platform Owner to provision your Firebase Auth email account and sign in on the Developer Login tab.',
        },
      });
      return;
    }

    sendNotFoundApi(res, pathname);
  } catch (err) {
    handleServerlessError(res, err);
  }
}
