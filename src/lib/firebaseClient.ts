/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Singleton Firebase Client SDK Initializer (Auth, Firestore, Realtime Database).
 *
 * Includes:
 * - Lazy single initialization guarded by `getApps()` to avoid duplicate instances.
 * - Explicit named `firestoreDatabaseId` support (defaults to `(default)` when unset).
 * - Structured `OperationType` + `handleFirestoreError()` context logger.
 * - Explicit startup connectivity check (`testConnection()`).
 */

import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';
import { getDatabase, type Database } from 'firebase/database';
import {
  getFirebaseConfigStatus,
  loadRuntimeFirebaseConfig,
  type FirebaseConfigStatus,
} from './firebaseConfig';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
  };
}

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  rtdb: Database | null;
  projectId: string;
  firestoreDatabaseId: string;
  environmentMode: FirebaseConfigStatus['environmentMode'];
  rtdbConfigured: boolean;
}

let cachedServices: FirebaseServices | null = null;

const PRODUCTION_PROJECT_ID = 'dormex-sit';
const AISTUDIO_DEV_PROJECT_ID = 'spheric-freehold-9drm3';
const AISTUDIO_DEV_DB_ID = 'ai-studio-dormexconfigurab-c97f4991-af8a-43f8-a8d6-39864ec4c929';

function initializeServicesFromStatus(status: FirebaseConfigStatus): FirebaseServices | null {
  if (!status.configured || !status.config || status.projectMismatch) {
    return null;
  }

  const firestoreDatabaseId =
    status.config.firestoreDatabaseId && status.config.firestoreDatabaseId.trim()
      ? status.config.firestoreDatabaseId.trim()
      : '(default)';

  // Enforce strict environment separation on the browser side as defense-in-depth.
  if (
    status.environmentMode === 'aistudio_applet_config' &&
    (status.config.projectId === PRODUCTION_PROJECT_ID || firestoreDatabaseId === '(default)')
  ) {
    console.error(
      'Firebase client initialization blocked: AI Studio development mode must target an isolated named Firestore database, never production.'
    );
    return null;
  }
  if (
    status.environmentMode === 'explicit_env' &&
    (status.config.projectId === AISTUDIO_DEV_PROJECT_ID ||
      firestoreDatabaseId === AISTUDIO_DEV_DB_ID)
  ) {
    console.error(
      'Firebase client initialization blocked: explicit production/deployment environment must not target the AI Studio testing project or database.'
    );
    return null;
  }

  if (cachedServices) {
    if (
      cachedServices.projectId !== status.config.projectId ||
      cachedServices.firestoreDatabaseId !== firestoreDatabaseId
    ) {
      console.error(
        `Firebase client initialization blocked: cached instance targets "${cachedServices.projectId}" / "${cachedServices.firestoreDatabaseId}" instead of "${status.config.projectId}" / "${firestoreDatabaseId}".`
      );
      return null;
    }
    return cachedServices;
  }

  const existingDefault = getApps().find((a) => a.name === '[DEFAULT]');
  if (existingDefault) {
    const existingProjectId =
      existingDefault.options && typeof existingDefault.options.projectId === 'string'
        ? existingDefault.options.projectId.trim()
        : '';
    if (existingProjectId && existingProjectId !== status.config.projectId) {
      console.error(
        `Firebase client initialization blocked: existing app targets "${existingProjectId}" instead of "${status.config.projectId}".`
      );
      return null;
    }
  }

  const app = existingDefault ? getApp() : initializeApp(status.config);
  const auth = getAuth(app);
  const db = getFirestore(app, firestoreDatabaseId);
  const rtdb = status.config.databaseURL ? getDatabase(app, status.config.databaseURL) : null;

  cachedServices = {
    app,
    auth,
    db,
    rtdb,
    projectId: status.config.projectId,
    firestoreDatabaseId,
    environmentMode: status.environmentMode,
    rtdbConfigured: Boolean(rtdb),
  };
  return cachedServices;
}

export function getFirebaseServices(): FirebaseServices | null {
  if (cachedServices) return cachedServices;
  return initializeServicesFromStatus(getFirebaseConfigStatus());
}

export async function ensureFirebaseServices(
  fetchImpl?: typeof fetch
): Promise<FirebaseServices | null> {
  if (cachedServices) return cachedServices;
  const status = await loadRuntimeFirebaseConfig(fetchImpl);
  return initializeServicesFromStatus(status);
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const services = cachedServices;
  const currentUser = services?.auth.currentUser ?? null;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Validates Firestore network reachability without caching stale responses.
 * Intended to run once on startup when Firebase is configured.
 */
export async function testConnection(): Promise<{ ok: boolean; reason?: string }> {
  const services = await ensureFirebaseServices();
  if (!services) {
    return { ok: false, reason: 'FIREBASE_NOT_CONFIGURED' };
  }
  try {
    await getDocFromServer(doc(services.db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline')) {
      return { ok: false, reason: 'CLIENT_OFFLINE_CHECK_FIREBASE_CONFIG' };
    }
    // Permission denied still proves live reachability against Security Rules
    if (/permission[-_ ]denied/i.test(message)) {
      return { ok: true };
    }
    return { ok: false, reason: message };
  }
}
