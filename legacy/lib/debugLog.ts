// Fire-and-forget diagnostics to the app's own server (`/debug-log`).
//
// The route is guarded by a shared secret in the query string, because it is
// reachable without basic auth through the sidecar proxy (see server/serve.mjs
// and server/nginx snippet). Used by the login handshake and by the history
// backfill: a phone-only failure must be readable on the server side.
export const DEBUG_KEY = 'utUfzxUJ4hHdYf79iCzlDxv7';

export function postDebug(info: Record<string, unknown>): void {
  if (typeof fetch !== 'function' || typeof location === 'undefined') return;
  // Absolute URL from the origin: a page opened as `user:pass@host` cannot
  // construct a request from a relative URL ("includes credentials").
  const url = new URL(`/debug-log?key=${DEBUG_KEY}`, location.origin).toString();
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(info),
    keepalive: true,
  }).catch(() => undefined);
}
