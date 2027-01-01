/** Local graveyard: calendars this device deleted. Kept in localStorage so a fresh v5 DB
 *  (IndexedDB recovery / origin reset) can never resurrect them from stale relay rows. */
const KEY = 'daybook5:deletedCals';

function readMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch { return {}; }
}

function writeMap(map: Record<string, number>): void {
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch { /* ignore */ }
}

export function deletedCalendarIds(): string[] {
  return Object.keys(readMap());
}

export function isCalendarDeleted(cal: string): boolean {
  return Boolean(cal && readMap()[cal]);
}

export function deletedCalendarEntries(): [string, number][] {
  return Object.entries(readMap());
}

export function mergeDeletedCalendar(cal: string, at: number): boolean {
  if (!cal || !Number.isFinite(at) || at <= 0) return false;
  const map = readMap();
  if (map[cal] && map[cal] >= at) return false;
  map[cal] = at;
  writeMap(map);
  return true;
}

export function deletedCalendarAt(cal: string): number {
  return (cal && readMap()[cal]) || 0;
}

export function markCalendarDeleted(cal: string): void {
  if (!cal) return;
  const map = readMap();
  map[cal] = Date.now();
  const keys = Object.keys(map);
  if (keys.length > 200) {
    keys.sort((a, b) => map[a]! - map[b]!);
    for (const k of keys.slice(0, keys.length - 200)) delete map[k];
  }
  writeMap(map);
}

export function unmarkCalendarDeleted(cal: string): void {
  if (!cal) return;
  const map = readMap();
  if (!map[cal]) return;
  delete map[cal];
  writeMap(map);
}

export function clearDeletedCalendars(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
