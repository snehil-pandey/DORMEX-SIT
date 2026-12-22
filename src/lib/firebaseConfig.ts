/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Centralized Public Firebase Web Configuration Loader & Validator.
 *
 * Security Invariants:
 * - Reads ONLY public `VITE_FIREBASE_*` client identifiers from `import.meta.env`.
 * - NEVER accepts or exposes service-account JSON, private keys, or Admin SDK secrets.
 * - Fails safely to `configured: false` when running in isolated local dev/test mode
 *   without live Firebase credentials.
 */

export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  appId: string;
}

export interface FirebaseConfigStatus {
  configured: boolean;
  useEmulators: boolean;
  emulatorHost: string;
  missingFields: string[];
  config: FirebasePublicConfig | null;
}

export function getFirebaseConfigStatus(): FirebaseConfigStatus {
  const hasMetaEnv = typeof import.meta !== 'undefined' && Boolean(import.meta.env);
  const apiKey = String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_API_KEY || '' : '').trim();
  const authDomain = String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '' : '').trim();
  const databaseURL = String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_DATABASE_URL || '' : '').trim();
  const projectId = String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_PROJECT_ID || '' : '').trim();
  const appId = String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_APP_ID || '' : '').trim();

  const useEmulators =
    String(hasMetaEnv ? import.meta.env.VITE_USE_FIREBASE_EMULATORS || '' : '')
      .trim()
      .toLowerCase() === 'true';
  const emulatorHost =
    String(hasMetaEnv ? import.meta.env.VITE_FIREBASE_EMULATOR_HOST || '' : '').trim() ||
    '127.0.0.1';

  const requiredEntries: Array<[string, string]> = [
    ['VITE_FIREBASE_API_KEY', apiKey],
    ['VITE_FIREBASE_AUTH_DOMAIN', authDomain],
    ['VITE_FIREBASE_PROJECT_ID', projectId],
    ['VITE_FIREBASE_APP_ID', appId],
  ];

  // Realtime Database URL is strongly recommended for live waiting-room feeds
  const missingFields = requiredEntries
    .filter(([, value]) => !value || /^your[-_]/i.test(value))
    .map(([name]) => name);

  if (useEmulators && projectId && !/^your[-_]/i.test(projectId)) {
    return {
      configured: true,
      useEmulators: true,
      emulatorHost,
      missingFields: [],
      config: {
        apiKey: apiKey || 'demo-emulator-api-key',
        authDomain: authDomain || `${projectId}.firebaseapp.com`,
        databaseURL: databaseURL || `http://${emulatorHost}:9000?ns=${projectId}-default-rtdb`,
        projectId,
        appId: appId || `1:000000000000:web:${projectId}`,
      },
    };
  }

  if (missingFields.length > 0) {
    return {
      configured: false,
      useEmulators,
      emulatorHost,
      missingFields,
      config: null,
    };
  }

  return {
    configured: true,
    useEmulators: false,
    emulatorHost,
    missingFields: [],
    config: {
      apiKey,
      authDomain,
      databaseURL,
      projectId,
      appId,
    },
  };
}
