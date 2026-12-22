/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative Frontend API Client & Configuration System for DORMEX.
 *
 * Centralizes:
 * - Environment-aware API base URL & WebSocket endpoint resolution (`VITE_API_BASE_URL`)
 * - Request timeouts, idempotent GET retry policy, and consistent error normalization
 * - Session cookie credentials (`credentials: 'include'`) and CSRF header forwarding
 * - Unified fetch adapter routing both same-origin and split-origin `/api/*` requests
 *
 * Security Invariant:
 * - Only non-secret public API origin is read via `import.meta.env.VITE_API_BASE_URL`.
 * - Zero server secrets are ever imported or exposed to browser bundles.
 */

export const API_CLIENT_POLICY = {
  defaultTimeoutMs: 15_000,
  maxGetRetries: 1,
  retryBackoffMs: 250,
  defaultCredentials: 'include' as RequestCredentials,
  csrfHeaderName: 'X-CSRF-Token',
} as const;

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly correlationId?: string;

  constructor(
    message: string,
    options: { status: number; code?: string; correlationId?: string }
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code || 'API_REQUEST_FAILED';
    this.correlationId = options.correlationId;
  }
}

export function getApiBaseUrl(): string {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_API_BASE_URL || '').trim()
      : '';
  return raw.replace(/\/+$/, '');
}

export function resolveApiUrl(apiPath: string): string {
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function resolveWebSocketUrl(wsPath = '/ws'): string {
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  const base = getApiBaseUrl();
  if (base) {
    const parsed = new URL(base);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${parsed.host}${normalizedPath}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${normalizedPath}`;
}

let nativeFetchRef: typeof fetch | null = null;
let adapterInstalled = false;

function getUnderlyingFetch(): typeof fetch {
  if (nativeFetchRef) return nativeFetchRef;
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    return window.fetch.bind(window);
  }
  return fetch;
}

function isRetryableMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD';
}

function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function fetchWithPolicy(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = API_CLIENT_POLICY.defaultTimeoutMs
): Promise<Response> {
  const base = getApiBaseUrl();
  const targetInput =
    typeof input === 'string' && input.startsWith('/api/') && base ? `${base}${input}` : input;
  const method = (init.method || 'GET').toUpperCase();
  const maxAttempts = isRetryableMethod(method) ? API_CLIENT_POLICY.maxGetRetries + 1 : 1;
  const runner = getUnderlyingFetch();

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = typeof AbortController !== 'undefined' && !init.signal ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const resolvedCredentials: RequestCredentials =
        base && typeof input === 'string' && input.startsWith('/api/') && init.credentials === 'same-origin'
          ? 'include'
          : init.credentials || API_CLIENT_POLICY.defaultCredentials;
      const response = await runner(targetInput, {
        ...init,
        credentials: resolvedCredentials,
        signal: init.signal || controller?.signal,
      });
      if (isTransientStatus(response.status) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, API_CLIENT_POLICY.retryBackoffMs * attempt));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, API_CLIENT_POLICY.retryBackoffMs * attempt));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('API request failed');
}

export async function apiFetch(
  apiPath: string,
  init?: RequestInit & { csrfToken?: string; timeoutMs?: number }
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.csrfToken && !headers.has(API_CLIENT_POLICY.csrfHeaderName)) {
    headers.set(API_CLIENT_POLICY.csrfHeaderName, init.csrfToken);
  }
  const url = apiPath.startsWith('/api/') ? resolveApiUrl(apiPath) : apiPath;
  return fetchWithPolicy(
    url,
    {
      ...init,
      headers,
      credentials: init?.credentials || API_CLIENT_POLICY.defaultCredentials,
    },
    init?.timeoutMs ?? API_CLIENT_POLICY.defaultTimeoutMs
  );
}

export async function apiJson<T = unknown>(
  apiPath: string,
  init?: RequestInit & { csrfToken?: string; timeoutMs?: number }
): Promise<T> {
  const res = await apiFetch(apiPath, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON body
  }
  if (!res.ok || (data && data.ok === false)) {
    const errObj = (data?.error as { code?: string; message?: string } | undefined) || undefined;
    throw new ApiClientError(
      errObj?.message || `API request failed with HTTP ${res.status}`,
      {
        status: res.status,
        code: errObj?.code,
        correlationId: typeof data?.correlationId === 'string' ? data.correlationId : undefined,
      }
    );
  }
  return (data ?? {}) as T;
}

export const apiClient = {
  fetch: apiFetch,
  json: apiJson,
  get: <T = unknown>(path: string, options?: { timeoutMs?: number }) =>
    apiJson<T>(path, { method: 'GET', ...options }),
  post: <T = unknown>(
    path: string,
    body?: unknown,
    options?: { csrfToken?: string; timeoutMs?: number }
  ) =>
    apiJson<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
    }),
  patch: <T = unknown>(
    path: string,
    body?: unknown,
    options?: { csrfToken?: string; timeoutMs?: number }
  ) =>
    apiJson<T>(path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...options,
    }),
  delete: <T = unknown>(
    path: string,
    options?: { csrfToken?: string; timeoutMs?: number }
  ) =>
    apiJson<T>(path, {
      method: 'DELETE',
      ...options,
    }),
};

/**
 * Installs DORMEX's centralized API fetch adapter across browser runtimes for both
 * same-origin and split-origin (`VITE_API_BASE_URL`) deployments, enforcing consistent
 * credentials, timeout protection, and transient GET retries for all `/api/*` requests.
 */
export function installGovernedApiFetchAdapter(): void {
  if (adapterInstalled || typeof window === 'undefined') return;
  adapterInstalled = true;
  nativeFetchRef = window.fetch.bind(window);

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (typeof input === 'string' && input.startsWith('/api/')) {
      return fetchWithPolicy(input, init);
    }
    return nativeFetchRef!(input, init);
  };
}

/**
 * Backward-compatible export preserving existing `src/main.tsx` bootstrap contract.
 */
export function installSplitOriginFetchAdapter(): void {
  installGovernedApiFetchAdapter();
}
