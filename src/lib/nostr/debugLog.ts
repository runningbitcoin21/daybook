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
