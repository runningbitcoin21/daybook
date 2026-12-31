// Copy-paste debug ring: one line per event (wrap decrypt results, round summary, signer calls, tick errors).
// Stored in localStorage so it survives reloads; shown/copied from Settings -> Sync & data -> Diagnose.
const KEY = 'daybook5:debug';
const MAX = 300;

let buf: string[] | null = null;
function load(): string[] {
  if (buf) return buf;
  try { const raw = localStorage.getItem(KEY); buf = raw ? (JSON.parse(raw) as string[]) : []; } catch { buf = []; }
  return buf;
}
function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify((buf ?? []).slice(-MAX))); } catch { /* ignore */ }
}
export function dlog(scope: string, msg: string): void {
  const d = new Date();
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  const line = `${t} ${scope}: ${msg}`;
  const b = load();
  b.push(line);
  if (b.length > MAX) b.splice(0, b.length - MAX);
  save();
  if (typeof console !== 'undefined') console.debug('[daybook]', line);
  // ship critical sync alerts to the server log so the daily/weekly cron can see phone-side events
  if (typeof window !== 'undefined' && typeof fetch === 'function' && /key-gap|skip partial|skip ack|locked-stale|self revoked|owner pinned/.test(msg)) {
    try {
      const bk = 'daybook5:beaconAt';
      const last = JSON.parse(localStorage.getItem(bk) ?? '{}') as Record<string, number>;
      const tag = `${scope}:${msg.slice(0, 24)}`;
      const now = Date.now();
      if (!last[tag] || now - last[tag] > 300_000) {
        last[tag] = now;
        localStorage.setItem(bk, JSON.stringify(last));
        // The beacon must ride the /sync/v4/ prefix: the public sidecar proxies only /sync/ + /debug-log
        // (a bare /client-alert is 405 at nginx, and Capacitor's origin is https://localhost).
        const alertPath = '/sync/v4/client-alert';
        const endpoint = typeof location !== 'undefined' && location.protocol.startsWith('http') && location.hostname.includes('.')
          ? `${location.origin}${alertPath}`
          : `https://daybook.srv1804058.hstgr.cloud${alertPath}`;
        void fetch(endpoint, {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ step: `alert:${scope}`, msg, build: (window as unknown as { __daybookVersion?: string }).__daybookVersion ?? '' }),
        }).catch(() => undefined);
      }
    } catch { /* diagnostics must never break sync */ }
  }
}
export function dlogLines(limit = 120): string[] {
  return load().slice(-limit);
}
export function clearDlog(): void {
  buf = [];
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
export function short(s: string | undefined | null): string {
  return (s ?? '').slice(0, 8);
}
