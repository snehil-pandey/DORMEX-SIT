/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Runtime Public Firebase Web Configuration Loader & Validator.
 *
 * Zero VITE_* Policy:
 * - Reads zero VITE_* build-time variables from `import.meta.env`.
 * - Fetches ONLY public Firebase Web SDK identifiers at runtime from `/api/firebase-config`
 *   (backed by server-side non-VITE_* env vars).
 * - NEVER accepts or exposes service-account JSON, private keys, or Admin SDK secrets.
 * - Fails safely to `configured: false` when running in isolated local dev/test mode.
 */

export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  appId: string;
  firestoreDatabaseId?: string;
}

export type FirebaseClientEnvironmentMode =
  | 'explicit_env'
  | 'aistudio_applet_config'
  | 'unconfigured';

export interface FirebaseConfigStatus {
  configured: boolean;
  environmentMode: FirebaseClientEnvironmentMode;
  rtdbConfigured: boolean;
  missingFields: string[];
  projectMismatch: { clientProjectId: string; adminProjectId: string } | null;
  config: FirebasePublicConfig | null;
}

const DEFAULT_UNCONFIGURED_STATUS: FirebaseConfigStatus = {
  configured: false,
  environmentMode: 'unconfigured',
  rtdbConfigured: false,
  missingFields: ['FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID'],
  projectMismatch: null,
  config: null,
};

let runtimeStatus: FirebaseConfigStatus | null = null;
let pendingLoad: Promise<FirebaseConfigStatus> | null = null;

export function setRuntimeFirebaseConfig(status: FirebaseConfigStatus | null): void {
  runtimeStatus = status;
  pendingLoad = null;
}

export function getFirebaseConfigStatus(): FirebaseConfigStatus {
  return runtimeStatus ?? DEFAULT_UNCONFIGURED_STATUS;
}

export async function loadRuntimeFirebaseConfig(
  fetchImpl: typeof fetch = fetch
): Promise<FirebaseConfigStatus> {
  if (runtimeStatus) return runtimeStatus;
  if (pendingLoad) return pendingLoad;

  pendingLoad = (async () => {
    try {
      const response = await fetchImpl('/api/firebase-config', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) {
        runtimeStatus = DEFAULT_UNCONFIGURED_STATUS;
        return runtimeStatus;
      }
      const payload = (await response.json()) as Partial<FirebaseConfigStatus>;
      const envMode: FirebaseClientEnvironmentMode =
        payload.environmentMode === 'explicit_env' ||
        payload.environmentMode === 'aistudio_applet_config'
          ? payload.environmentMode
          : 'unconfigured';
      const mismatch =
        payload.projectMismatch &&
        typeof payload.projectMismatch.clientProjectId === 'string' &&
        typeof payload.projectMismatch.adminProjectId === 'string'
          ? payload.projectMismatch
          : null;

      if (
        !mismatch &&
        payload.configured &&
        payload.config?.apiKey &&
        payload.config?.projectId &&
        payload.config?.appId
      ) {
        const databaseURL = payload.config.databaseURL || '';
        const firestoreDatabaseId =
          typeof payload.config.firestoreDatabaseId === 'string' &&
          payload.config.firestoreDatabaseId.trim()
            ? payload.config.firestoreDatabaseId.trim()
            : '(default)';
        runtimeStatus = {
          configured: true,
          environmentMode: envMode === 'unconfigured' ? 'explicit_env' : envMode,
          rtdbConfigured: Boolean(databaseURL),
          missingFields: [],
          projectMismatch: null,
          config: {
            apiKey: payload.config.apiKey,
            authDomain: payload.config.authDomain || `${payload.config.projectId}.firebaseapp.com`,
            databaseURL,
            projectId: payload.config.projectId,
            appId: payload.config.appId,
            firestoreDatabaseId,
          },
        };
      } else {
        runtimeStatus = {
          configured: false,
          environmentMode: envMode,
          rtdbConfigured: false,
          missingFields: Array.isArray(payload.missingFields)
            ? payload.missingFields
            : mismatch
              ? []
              : DEFAULT_UNCONFIGURED_STATUS.missingFields,
          projectMismatch: mismatch,
          config: null,
        };
      }
      return runtimeStatus;
    } catch {
      runtimeStatus = DEFAULT_UNCONFIGURED_STATUS;
      return runtimeStatus;
    } finally {
      pendingLoad = null;
    }
  })();

  return pendingLoad;
}
