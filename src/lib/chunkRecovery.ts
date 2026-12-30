import { ComponentType, lazy } from 'react';

const CHUNK_RECOVERY_STORAGE_KEY = 'dormex_chunk_recovery_ts_v1';
const CHUNK_RECOVERY_COOLDOWN_MS = 60_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  /unable to preload css/i,
  /error loading dynamically imported module/i,
];

function extractErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  if (typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message ?? '');
  }
  return String(err);
}

/**
 * Returns true when an error represents a missing/stale lazy-loaded JS or CSS chunk
 * (typically after a new deployment replaces hashed files in /assets/*).
 */
export function isChunkLoadError(err: unknown): boolean {
  const message = extractErrorMessage(err);
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

async function clearStaleRuntimeCaches(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map(async (registration) => {
          try {
            await registration.update();
          } catch {
            // Best-effort update; fall through to unregister if stale.
          }
          try {
            await registration.unregister();
          } catch {
            // Ignore unregister errors in restricted browsers.
          }
        })
      );
    }
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
  } catch {
    // Cache cleanup must never block a recovery reload.
  }
}

/**
 * Attempts at most one automatic page reload within a 60-second window when a stale
 * deployment asset hash is detected. Returns true if a reload was initiated.
 */
export function attemptChunkRecoveryReload(reasonKey: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const lastAttemptRaw = window.sessionStorage.getItem(CHUNK_RECOVERY_STORAGE_KEY);
    const lastAttempt = lastAttemptRaw ? Number(lastAttemptRaw) : 0;
    if (Number.isFinite(lastAttempt) && lastAttempt > 0 && now - lastAttempt < CHUNK_RECOVERY_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RECOVERY_STORAGE_KEY, String(now));
    // Track reason for diagnostics without exposing secrets or breaking storage quotas.
    window.sessionStorage.setItem(`${CHUNK_RECOVERY_STORAGE_KEY}_reason`, reasonKey.slice(0, 120));
  } catch {
    // If sessionStorage is unavailable (e.g., strict privacy mode), avoid reload loops.
    return false;
  }

  void clearStaleRuntimeCaches().finally(() => {
    window.location.reload();
  });
  return true;
}

/**
 * Clears any stale service worker / runtime caches and forces a fresh reload.
 * Intended for explicit user recovery actions inside ChunkErrorBoundary.
 */
export async function forceReloadLatestVersion(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CHUNK_RECOVERY_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
  await clearStaleRuntimeCaches();
  window.location.reload();
}

/**
 * Wraps React.lazy dynamic imports with single-shot recovery reload on stale chunk errors.
 * Non-chunk errors and repeated chunk failures are rethrown to the nearest ChunkErrorBoundary.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  chunkKey: string
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      if (!mod || typeof mod !== 'object' || !('default' in mod) || !mod.default) {
        throw new Error(`Failed to fetch dynamically imported module: ${chunkKey}`);
      }
      return mod;
    } catch (error) {
      if (isChunkLoadError(error)) {
        const reloaded = attemptChunkRecoveryReload(`lazy:${chunkKey}`);
        if (reloaded) {
          // Wait briefly while the browser initiates reload to prevent flashing an error screen.
          await new Promise<never>(() => {});
        }
      }
      throw error;
    }
  });
}

let vitePreloadListenerInstalled = false;

/**
 * Installs Vite's preload error listener so missing CSS/JS chunks during navigation
 * trigger a single safe cache-clearing reload instead of silently failing.
 */
export function installVitePreloadErrorRecovery(): void {
  if (typeof window === 'undefined' || vitePreloadListenerInstalled) return;
  vitePreloadListenerInstalled = true;

  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    if (attemptChunkRecoveryReload(`vite:preloadError:${extractErrorMessage(payload)}`)) {
      event.preventDefault();
    }
  });
}
