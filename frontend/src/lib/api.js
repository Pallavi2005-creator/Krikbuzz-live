/** JSON over fetch, with errors a fan can read. */
import { apiUrl } from './config.js';

export class ApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status; // 0: no answer from the server
    this.data = data;
  }
}

const TIMEOUT_MS = 15_000;

export async function api(path, { method = 'GET', body, token } = {}) {
  let res;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, navigator.onLine === false ? 'You are offline. Connect to the internet and try again.' : 'The server is not answering. Try again in a moment.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  throw new ApiError(res.status, messageFor(res.status, data), data ?? {});
}

function messageFor(status, data) {
  if (status === 401) return data?.error === 'Invalid email or password' ? 'That email and password do not match.' : 'Your session has ended. Log in again.';
  if (status === 403) return 'Your account cannot do that.';
  if (status === 422) return data?.reason ? `Not sent. ${data.reason}.` : 'Not sent: the message was blocked.';
  if (status === 429) return data?.error ?? 'Too many requests. Wait a moment and try again.';
  if (status >= 500 || !data?.error) return 'Something went wrong on the server. Try again in a moment.';
  return data.error;
}
