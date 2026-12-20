// Fetch wrapper: bearer access token in memory, refresh via HttpOnly cookie + CSRF header,
// one in-flight refresh at a time, and a normalized ApiError for every failure.
export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '');

const CSRF_STORAGE = 'eventflow.csrf';
let accessToken = null;
let refreshing = null;
const listeners = new Set();

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code || 'UNKNOWN';
    this.details = body?.error?.details;
    this.requestId = body?.error?.request_id;
  }
}

export const getAccessToken = () => accessToken;
export function setSession(session) {
  accessToken = session?.access_token || null;
  if (session?.csrf_token) localStorage.setItem(CSRF_STORAGE, session.csrf_token);
  if (!session) localStorage.removeItem(CSRF_STORAGE);
  listeners.forEach((fn) => fn(accessToken));
}
export const onSessionChange = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

async function parse(res) {
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  return type.includes('application/json') ? res.json() : res.text();
}

/** Rotates the refresh session. Concurrent callers share one request (avoids false reuse detection). */
export function refreshSession() {
  if (!refreshing) {
    refreshing = fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-CSRF-Token': localStorage.getItem(CSRF_STORAGE) || '' },
    })
      .then(async (res) => {
        const body = await parse(res);
        if (!res.ok) {
          setSession(null);
          throw new ApiError(res.status, body);
        }
        setSession(body);
        return body;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

export async function api(path, { method = 'GET', body, headers = {}, raw = false, retry = true } = {}) {
  const init = {
    method,
    credentials: path.startsWith('/auth/') ? 'include' : 'omit',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch {
    throw new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check your connection and retry.' } });
  }
  if (res.status === 401 && retry && accessToken && !path.startsWith('/auth/')) {
    try {
      await refreshSession();
      return api(path, { method, body, headers, raw, retry: false });
    } catch {
      /* fall through to the original 401 */
    }
  }
  if (raw && res.ok) return res;
  const data = await parse(res);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Stable key per user intent; regenerate only after the intent completes. */
export const newIdempotencyKey = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
