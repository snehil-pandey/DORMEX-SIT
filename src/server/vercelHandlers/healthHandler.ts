/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handler: GET /api/health
 */

import {
  applyCorsAndCheckOrigin,
  getFirebaseAdminEnvConfig,
  getPublicFirebaseWebEnvConfig,
  resolveCanonicalAppUrl,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import { handlePreflight } from './routeUtils.js';

export async function handleHealth(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (handlePreflight(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
    return;
  }

  applyCorsAndCheckOrigin(req, res);
  const adminCfg = getFirebaseAdminEnvConfig();
  const webCfg = getPublicFirebaseWebEnvConfig();
  const adminIsolationViolation = adminCfg.issues.some(
    (i) =>
      i.code === 'AISTUDIO_PROJECT_FORBIDDEN_IN_PROD' ||
      i.code === 'AISTUDIO_RTDB_FORBIDDEN_IN_PROD'
  );
  const anyIsolationViolation = Boolean(webCfg.isolationViolation) || adminIsolationViolation;

  sendJson(res, 200, {
    ok: !webCfg.projectMismatch && !anyIsolationViolation,
    runtime: 'vercel_serverless',
    provider: 'firebase',
    canonicalAppUrl: resolveCanonicalAppUrl(),
    firebaseEnvironmentMode: webCfg.environmentMode,
    firestoreDatabaseId: webCfg.config?.firestoreDatabaseId || adminCfg.firestoreDatabaseId,
    firebaseProjectMismatch: Boolean(webCfg.projectMismatch),
    firebaseIsolationViolation: anyIsolationViolation,
    firebaseAdminConfigured: adminCfg.configured,
    missingAdminVariables: adminCfg.missingFields,
    firebaseAdminPrivateKeyFormat: adminCfg.privateKeyFormat,
    firebaseAdminPrivateKeyIssue: adminCfg.privateKeyIssue,
    firebaseAdminDatabaseUrlConfigured: Boolean(adminCfg.databaseURL),
    firebaseAdminDatabaseUrlInvalid: adminCfg.databaseURLInvalid,
    firebaseAdminConfigIssues: adminCfg.issues,
    cronSecretConfigured: (process.env.CRON_SECRET || '').trim().length >= 16,
    constraints: {
      maxRequestBodyBytes: 4_500_000,
      vercelHobbyCronInterval: 'daily',
      rtdbSparkMaxConcurrentConnections: 100,
      firestoreSparkDailyReads: 50_000,
      firestoreSparkDailyWrites: 20_000,
      lazyTurnExpiryActive: true,
      firebaseCloudStorageAvailableOnSpark: false,
    },
  });
}
