/** Client-side "access revoked" marks: set when a calendar's manifest advertises a higher epoch
 *  that we cannot decrypt (owner rotated the key and did not wrap it to us). */
const KEY = 'daybook5:revokedCals';

function read(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch { return {}; }
}
function write(map: Record<string, number>): void {
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch { /* ignore */ }
}

export function revokedCalEpoch(cal: string): number | null {
  const v = read()[cal];
  return typeof v === 'number' && v > 0 ? v : null;
}
export function getRevokedCals(): Record<string, number> { return read(); }
export function isRevokedCal(cal: string): boolean { return revokedCalEpoch(cal) !== null; }
/** Returns true when this is a new mark (state changed). */
export function markCalRevoked(cal: string, epoch: number): boolean {
  const map = read();
  if ((map[cal] ?? 0) >= epoch) return false;
  map[cal] = epoch;
  write(map);
  return true;
}
export function clearCalRevoked(cal: string): void {
  const map = read();
  if (!(cal in map)) return;
  delete map[cal];
  write(map);
}
/** We got a usable key at `epoch`: clears the notice once we caught up. */
export function resolveCalRevoked(cal: string, epoch: number): void {
  const map = read();
  if (!(cal in map)) return;
  if (epoch >= (map[cal] ?? 0)) { delete map[cal]; write(map); }
}
