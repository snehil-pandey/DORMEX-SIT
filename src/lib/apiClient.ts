/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative Frontend API Client & Configuration System for DORMEX.
 *
 * Centralizes:
 * - Same-origin `/api/*` and WebSocket endpoint resolution
 * - Request timeouts, idempotent GET retry policy, and consistent error normalization
 * - Session cookie credentials (`credentials: 'include'`) and CSRF header forwarding
 *
 * Security Invariant:
 * - Zero server secrets or unnecessary env vars are read in browser bundles.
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
  public readonly contentType?: string;
  public readonly format?: ApiResponseFormat;
  public readonly localRefId?: string;
  public readonly safeSnippet?: string;
  public readonly endpoint?: string;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      correlationId?: string;
      contentType?: string;
      format?: ApiResponseFormat;
      localRefId?: string;
      safeSnippet?: string;
      endpoint?: string;
    }
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = options.status;
    this.code = options.code || 'API_REQUEST_FAILED';
    this.correlationId = options.correlationId;
    this.contentType = options.contentType;
    this.format = options.format;
    this.localRefId = options.localRefId;
    this.safeSnippet = options.safeSnippet;
    this.endpoint = options.endpoint;
  }
}

export function getApiBaseUrl(): string {
  return '';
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

export type ApiResponseFormat = 'json' | 'html' | 'text' | 'empty' | 'invalid-json';

export interface SafeParsedApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string;
  format: ApiResponseFormat;
  data: T | null;
  errorCode?: string;
  errorMessage?: string;
  correlationId?: string;
  localRefId?: string;
  safeSnippet?: string;
  rawTextLength: number;
  isHtmlFallback: boolean;
  url?: string;
}

export interface ApiFailureDetails {
  message: string;
  code: string;
  status: number;
  contentType?: string;
  format?: ApiResponseFormat;
  correlationId?: string;
  localRefId: string;
  safeSnippet?: string;
  isNetworkError?: boolean;
  isTimeoutError?: boolean;
  endpoint?: string;
}

const SENSITIVE_SNIPPET_PATTERNS: RegExp[] = [
  /bearer\s+[a-z0-9._-]+/gi,
  /eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]*/g,
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /"?(?:password|secret|private_?key|api_?key|csrfToken|idToken|sessionToken|cookie|authorization)"?\s*[:=]\s*"?[^"\s,}]+"?/gi,
];

export function generateLocalRefId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const stamp = Date.now().toString(36).slice(-4);
  return `client_${stamp}${rand}`;
}

export function sanitizeResponseSnippet(rawText: string, maxLength = 220): string {
  if (!rawText) return '';
  const stripped = rawText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let redacted = stripped;
  for (const pattern of SENSITIVE_SNIPPET_PATTERNS) {
    redacted = redacted.replace(pattern, '[REDACTED]');
  }
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}...` : redacted;
}

function classifyResponseFormat(contentType: string, bodyText: string): {
  format: ApiResponseFormat;
  isHtmlFallback: boolean;
} {
  const ct = contentType.toLowerCase();
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return { format: 'empty', isHtmlFallback: false };
  }
  const looksLikeHtml =
    ct.includes('text/html') ||
    /^<!doctype html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed);
  if (looksLikeHtml) {
    return { format: 'html', isHtmlFallback: true };
  }
  if (ct.includes('application/json') || ct.includes('+json')) {
    return { format: 'json', isHtmlFallback: false };
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return { format: 'json', isHtmlFallback: false };
  }
  return { format: 'text', isHtmlFallback: false };
}

/**
 * Safely parses any HTTP Response without ever throwing a raw JSON SyntaxError
 * (e.g. `Unexpected token 'T', "The page c"... is not valid JSON`).
 * Inspects HTTP status, `Content-Type`, and body shape before decoding.
 */
export async function safeParseApiResponse<T = Record<string, unknown>>(
  res: Response
): Promise<SafeParsedApiResponse<T>> {
  const contentType = res.headers?.get?.('content-type') || '';
  const headerCorrelationId =
    res.headers?.get?.('x-request-id') ||
    res.headers?.get?.('x-correlation-id') ||
    undefined;

  let bodyText = '';
  try {
    bodyText = await res.text();
  } catch {
    const localRefId = generateLocalRefId();
    return {
      ok: false,
      status: res.status,
      statusText: res.statusText || '',
      contentType,
      format: 'empty',
      data: null,
      errorCode: 'RESPONSE_READ_FAILED',
      errorMessage: 'The server response stream could not be read cleanly.',
      correlationId: headerCorrelationId,
      localRefId,
      rawTextLength: 0,
      isHtmlFallback: false,
      url: res.url || undefined,
    };
  }

  const classified = classifyResponseFormat(contentType, bodyText);
  let parsedData: T | null = null;
  let format: ApiResponseFormat = classified.format;

  if (classified.format === 'json') {
    try {
      parsedData = JSON.parse(bodyText) as T;
    } catch {
      format = 'invalid-json';
    }
  }

  const record =
    parsedData && typeof parsedData === 'object'
      ? (parsedData as Record<string, unknown>)
      : null;
  const errField =
    record?.error && typeof record.error === 'object'
      ? (record.error as { code?: unknown; message?: unknown; requestId?: unknown })
      : null;
  const bodyCorrelationId =
    (typeof record?.correlationId === 'string' && record.correlationId) ||
    (typeof record?.requestId === 'string' && record.requestId) ||
    (typeof errField?.requestId === 'string' && errField.requestId) ||
    undefined;
  const correlationId = bodyCorrelationId || headerCorrelationId;

  const explicitOkFalse = record?.ok === false;
  const isSuccess = res.ok && !explicitOkFalse && format !== 'invalid-json' && !classified.isHtmlFallback;

  let errorCode: string | undefined;
  let errorMessage: string | undefined;
  const safeSnippet = !isSuccess ? sanitizeResponseSnippet(bodyText) : undefined;

  if (!isSuccess) {
    if (typeof errField?.code === 'string') {
      errorCode = errField.code;
    } else if (typeof record?.code === 'string') {
      errorCode = record.code;
    } else if (classified.isHtmlFallback) {
      errorCode = 'UNEXPECTED_HTML_RESPONSE';
    } else if (format === 'invalid-json') {
      errorCode = 'INVALID_JSON_RESPONSE';
    } else if (format === 'text') {
      errorCode = res.status === 404 ? 'ROUTE_NOT_FOUND_TEXT' : 'UNEXPECTED_TEXT_RESPONSE';
    } else if (format === 'empty') {
      errorCode = res.status >= 400 ? `HTTP_${res.status}` : 'EMPTY_RESPONSE';
    } else {
      errorCode = res.status >= 400 ? `HTTP_${res.status}` : 'API_REQUEST_FAILED';
    }

    if (typeof errField?.message === 'string' && errField.message.trim()) {
      errorMessage = errField.message.trim();
    } else if (typeof record?.error === 'string' && record.error.trim()) {
      errorMessage = record.error.trim();
    } else if (typeof record?.message === 'string' && record.message.trim()) {
      errorMessage = record.message.trim();
    } else if (classified.isHtmlFallback) {
      errorMessage = `The server returned an HTML page instead of structured JSON data (HTTP ${res.status || 0}).`;
    } else if (format === 'invalid-json') {
      errorMessage = `The server returned malformed JSON that could not be parsed (HTTP ${res.status || 0}).`;
    } else if (format === 'text') {
      errorMessage =
        safeSnippet && safeSnippet.length <= 160
          ? `The server returned plain text instead of JSON (HTTP ${res.status || 0}): "${safeSnippet}"`
          : `The server returned an unexpected plain-text response (HTTP ${res.status || 0}).`;
    } else if (format === 'empty') {
      errorMessage =
        res.status >= 400
          ? `The server returned an empty error response (HTTP ${res.status}).`
          : 'The server returned an empty response with no data.';
    } else {
      errorMessage = `API request failed with HTTP ${res.status}.`;
    }
  }

  return {
    ok: isSuccess,
    status: res.status,
    statusText: res.statusText || '',
    contentType,
    format,
    data: parsedData,
    errorCode,
    errorMessage,
    correlationId,
    localRefId: isSuccess ? undefined : correlationId || generateLocalRefId(),
    safeSnippet,
    rawTextLength: bodyText.length,
    isHtmlFallback: classified.isHtmlFallback,
    url: res.url || undefined,
  };
}

export function normalizeApiFailure(err: unknown, endpoint?: string): ApiFailureDetails {
  if (err instanceof ApiClientError) {
    return {
      message: err.message,
      code: err.code,
      status: err.status,
      contentType: err.contentType,
      format: err.format,
      correlationId: err.correlationId,
      localRefId: err.localRefId || err.correlationId || generateLocalRefId(),
      safeSnippet: err.safeSnippet,
      endpoint: endpoint || err.endpoint,
    };
  }
  const msg = err instanceof Error ? err.message : String(err || 'Unexpected network error.');
  const isTimeout =
    (err instanceof Error && err.name === 'AbortError') || /aborted|timeout/i.test(msg);
  const isNetwork =
    isTimeout ||
    /failed to fetch|networkerror|load failed|err_network|enotfound|econnrefused/i.test(msg);
  const isJsonParse = /unexpected token.*json|is not valid json|json\.parse/i.test(msg);
  return {
    message: isTimeout
      ? 'The request timed out before the server responded.'
      : isNetwork
        ? 'Unable to reach the server. Check your internet connection or deployment address.'
        : isJsonParse
          ? 'The server returned a non-JSON response that could not be parsed.'
          : msg,
    code: isTimeout
      ? 'REQUEST_TIMEOUT'
      : isNetwork
        ? 'NETWORK_ERROR'
        : isJsonParse
          ? 'INVALID_JSON_RESPONSE'
          : 'CLIENT_ERROR',
    status: 0,
    isNetworkError: isNetwork,
    isTimeoutError: isTimeout,
    localRefId: generateLocalRefId(),
    endpoint,
  };
}

export async function apiJson<T = unknown>(
  apiPath: string,
  init?: RequestInit & { csrfToken?: string; timeoutMs?: number }
): Promise<T> {
  const res = await apiFetch(apiPath, init);
  const parsed = await safeParseApiResponse<T>(res);
  if (!parsed.ok) {
    throw new ApiClientError(
      parsed.errorMessage || `API request failed with HTTP ${parsed.status}`,
      {
        status: parsed.status,
        code: parsed.errorCode,
        correlationId: parsed.correlationId,
        contentType: parsed.contentType,
        format: parsed.format,
        localRefId: parsed.localRefId,
        safeSnippet: parsed.safeSnippet,
        endpoint: apiPath,
      }
    );
  }
  return (parsed.data ?? {}) as T;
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
 * Installs DORMEX's centralized API fetch adapter across browser runtimes for
 * same-origin `/api/*` requests, enforcing consistent credentials, timeout
 * protection, and transient GET retries.
 */
export function installGovernedApiFetchAdapter(): void {
  if (adapterInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  adapterInstalled = true;
  nativeFetchRef = window.fetch.bind(window);

  const wrappedFetch: typeof fetch = (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if (typeof input === 'string' && input.startsWith('/api/')) {
      return fetchWithPolicy(input, init);
    }
    return nativeFetchRef!(input, init);
  };

  try {
    const ownDescriptor = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (ownDescriptor?.writable) {
      window.fetch = wrappedFetch;
      return;
    }
    if (!ownDescriptor || ownDescriptor.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: ownDescriptor?.enumerable ?? true,
      });
    }
  } catch {
    // Host environment locks window.fetch as getter-only; skip global monkey-patching
    // rather than crashing bootstrap. Governed helpers (apiFetch / apiJson) remain active.
  }
}

/**
 * Backward-compatible export preserving existing `src/main.tsx` bootstrap contract.
 */
export function installSplitOriginFetchAdapter(): void {
  installGovernedApiFetchAdapter();
}
