/** Same origin by default. Set VITE_API_URL at build time when the API is on another host. */
const base = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export const apiUrl = (path) => `${base}/api${path}`;

export function socketUrl(matchId, since, origin = base || window.location.origin) {
  const url = new URL('/ws', origin.replace(/^http/, 'ws'));
  url.searchParams.set('matchId', matchId);
  if (since !== null) url.searchParams.set('since', String(since));
  return url.toString();
}
