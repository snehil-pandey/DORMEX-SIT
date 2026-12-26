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
}

export interface FirebaseConfigStatus {
  configured: boolean;
  useEmulators: boolean;
  emulatorHost: string;
  missingFields: string[];
  config: FirebasePublicConfig | null;
}

const DEFAULT_UNCONFIGURED_STATUS: FirebaseConfigStatus = {
  configured: false,
  useEmulators: false,
  emulatorHost: '127.0.0.1',
  missingFields: ['FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_APP_ID'],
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
      if (payload.configured && payload.config?.apiKey && payload.config?.projectId && payload.config?.appId) {
        runtimeStatus = {
          configured: true,
          useEmulators: Boolean(payload.useEmulators),
          emulatorHost: payload.emulatorHost || '127.0.0.1',
          missingFields: [],
          config: {
            apiKey: payload.config.apiKey,
            authDomain: payload.config.authDomain || `${payload.config.projectId}.firebaseapp.com`,
            databaseURL: payload.config.databaseURL || '',
            projectId: payload.config.projectId,
            appId: payload.config.appId,
          },
        };
      } else {
        runtimeStatus = {
          configured: false,
          useEmulators: Boolean(payload.useEmulators),
          emulatorHost: payload.emulatorHost || '127.0.0.1',
          missingFields: Array.isArray(payload.missingFields)
            ? payload.missingFields
            : DEFAULT_UNCONFIGURED_STATUS.missingFields,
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
