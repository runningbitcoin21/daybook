import * as v4 from '@/lib/db';
import type { Kind, Row } from '@/lib/db';
import { saveKeyring } from './bootstrap';
import { DexieItemStore, DexieOutbox, NostrDB, type ItemRow } from './dexie';
import { ItemRepo } from './repo';
import type { CalendarKeyring } from './sharing';
import type { NostrSigner } from './signer';
import type { ItemType } from './kinds';
import { buildSharePayload, createCalendarKey } from './sharing';
import { isCalendarDeleted } from './deletedCals';

export const MEMORY = v4.MEMORY;
export const V5_FLAG = 'daybook5:useV5';
const V5_DB_KEY = 'daybook5:db';

/** Active DB name; switches to a fresh IndexedDB if the old one is wedged (relay has all data). */
export function v5DbName(): string {
  try { return localStorage.getItem(V5_DB_KEY) ?? 'daybook5-nostr'; } catch { return 'daybook5-nostr'; }
}

export function switchV5Db(reason: string): void {
  try { localStorage.setItem(V5_DB_KEY, `daybook5-nostr.r${Date.now().toString(36)}`); } catch { /* ignore */ }
  const old = handle; handle = null;
  if (old) {
    // keep unsent outbox events across the DB switch (they are not on relay yet)
    old.db.outbox.toArray().then((rows) => {
      if (rows.length > 0) try { localStorage.setItem('daybook5:outboxSaved', JSON.stringify(rows)); } catch { /* ignore */ }
    }).catch(() => undefined).finally(() => { try { old.db.close(); } catch { /* ignore */ } });
    setTimeout(() => { try { old.db.close(); } catch { /* ignore */ } }, 900);
  }
  try { console.warn('[daybook] v5 db switched:', reason); } catch { /* ignore */ }
}

/** Swap the runtime keyring (restore / key rescue) without closing the DB. */
export function setV5Keyring(kr: CalendarKeyring): void {
  if (cfg) cfg.keyring = kr;
  if (handle) {
    (handle.repo as unknown as { opts: { keyring: CalendarKeyring } }).opts.keyring = kr;
  }
}

export interface V5Config {
  signer: NostrSigner;
  keyring: CalendarKeyring;
  masterKey?: { key: string; epoch: number } | null;
  relays?: string[];
  now?: () => number;
  dbName?: string;
}

let cfg: V5Config | null = null;
let handle: { db: NostrDB; store: DexieItemStore; outbox: DexieOutbox; repo: ItemRepo } | null = null;

export function configureV5(config: V5Config | null): void {
  cfg = config;
  if (handle) { void handle.db.close(); handle = null; }
}

export function updateV5Relays(relays: string[]): void {
  if (cfg) cfg.relays = [...relays];
}

export function setV5Enabled(on: boolean): void {
  // explicit value: v5 is the default from now on, only an explicit '0' turns it off
  try { localStorage.setItem(V5_FLAG, on ? '1' : '0'); } catch { /* ignore */ }
}

export function isV5Enabled(): boolean {
  try { return localStorage.getItem(V5_FLAG) !== '0'; } catch { return true; }
}


/** Calendars known from the keyring (keys present) — UI fallback if a label row is missing/locked. */
export function v5KeyringCalendars(): { id: string; name: string; color?: string }[] {
  if (!isV5Active() || !cfg) return [];
  const seen = new Set<string>();
  const out: { id: string; name: string; color?: string }[] = [];
  for (const p of cfg.keyring.all()) {
    if (!p.cal || seen.has(p.cal) || isCalendarDeleted(p.cal)) continue;
    seen.add(p.cal);
    const l = cfg.keyring.label(p.cal);
    out.push({ id: p.cal, name: l.name || p.name || 'Kalender', color: l.color || p.color });
  }
  return out;
}

export function isV5Active(): boolean {
  return isV5Enabled() && cfg !== null;
}

function getHandle() {
  if (!cfg) throw new Error('v5 not configured');
  if (!handle) {
    const db = new NostrDB(cfg.dbName ?? v5DbName());
    const store = new DexieItemStore(db);
    const outbox = new DexieOutbox(db);
    const repo = new ItemRepo({
      store, outbox, signer: cfg.signer, keyring: cfg.keyring,
      masterKey: cfg.masterKey ?? null, relays: cfg.relays ?? [], now: cfg.now,
    });
    handle = { db, store, outbox, repo };
    try {
      const raw = localStorage.getItem('daybook5:outboxSaved');
      if (raw) {
        localStorage.removeItem('daybook5:outboxSaved');
        const rows = JSON.parse(raw) as unknown[];
        if (Array.isArray(rows) && rows.length > 0) void outbox.enqueueMany(rows.map((r) => r as { event: never; relays: string[]; address: string }), { force: true }).catch(() => undefined);
      }
    } catch { /* ignore */ }
  }
  return handle;
}

/** Runtime for the sync engine (null when v5 inactive). */
export function getV5Runtime() {
  if (!isV5Active()) return null;
  const h = getHandle();
  return { ...h, cfg: cfg! };
}

/** Test helper: close and drop the in-memory handle (does not delete data). */
export function resetV5Handle(): void {
  if (handle) { void handle.db.close(); handle = null; }
}

const LEGACY_TO_TYPE: Partial<Record<Kind, ItemType>> = {
  calendars: 'calendar', events: 'event', tasks: 'task', notes: 'note', habits: 'habit', goals: 'goal', contacts: 'contact',
};
const TYPE_TO_LEGACY: Record<ItemType, Kind> = {
  calendar: 'calendars', event: 'events', task: 'tasks', note: 'notes', habit: 'habits', goal: 'goals', habitLog: 'habitLogs', contact: 'contacts',
};
const isV5Kind = (kind: Kind) => kind in LEGACY_TO_TYPE || kind === 'habitLogs';

const logItemId = (habitId: string, account: string) => (account ? `${habitId}:${account}` : habitId);

function rowUpdatedAt(row: ItemRow, body: Record<string, unknown> | null): number {
  const fromBody = body && typeof body.updatedAt === 'number' ? body.updatedAt : 0;
  return fromBody > 0 ? fromBody : row.createdAt * 1000;
}

function itemToLegacyRow(h: ReturnType<typeof getHandle>, row: ItemRow): Row | null {
  const body = row.deleted ? null : (row.body ?? h.repo.read(row));
  if (!body) return null;
  const kind = TYPE_TO_LEGACY[row.type];
  // v5 row.cal is the source of truth; old bodies may carry a stale/foreign calendarId
  const data = row.type === 'calendar' || !row.cal ? { ...body } : { ...body, calendarId: row.cal };
  return {
    kind,
    id: row.id,
    ref: row.type === 'calendar' ? '' : row.cal,
    updatedAt: rowUpdatedAt(row, data),
    data,
  };
}

async function habitLogRows(h: ReturnType<typeof getHandle>): Promise<Row[]> {
  const items = await h.store.live('habitLog');
  const groups = new Map<string, { habitId: string; month: string; account: string; ref: string; entries: Record<string, number>; updatedAt: number }>();
  for (const item of items) {
    const body = (item.body ?? h.repo.read(item)) as {
      habitId?: string; month?: string; account?: string; value?: number; logId?: string; updatedAt?: number;
    } | null;
    if (!body || !item.iso) continue;
    const habitId = String(body.habitId ?? item.id.split(':')[0]);
    const account = String(body.account ?? '');
    const month = String(body.month ?? item.iso.slice(0, 7));
    const logId = String(body.logId ?? `${habitId}:${month}:${account}`);
    let g = groups.get(logId);
    if (!g) {
      g = { habitId, month, account, ref: item.cal, entries: {}, updatedAt: 0 };
      groups.set(logId, g);
    }
    g.entries[item.iso] = Number(body.value ?? 0);
    g.updatedAt = Math.max(g.updatedAt, rowUpdatedAt(item, body));
  }
  return [...groups.entries()].map(([id, g]) => ({
    kind: 'habitLogs',
    id,
    ref: g.ref,
    updatedAt: g.updatedAt,
    data: { habitId: g.habitId, month: g.month, account: g.account, entries: g.entries },
  }));
}

/** Encrypted rows we currently cannot decrypt (partial state): blocks publish/backup. */
export async function v5LockedCount(): Promise<number> {
  if (!isV5Active()) return 0;
  const h = getHandle();
  const rows = await h.store.list();
  return rows.filter((r) => !r.deleted && r.encrypted && !r.body).length;
}

export async function allRows(kind?: Kind): Promise<Row[]> {
  if (!isV5Active()) return v4.allRows(kind);
  const h = getHandle();
  const rows: Row[] = [];
  const wantV5 = !kind || isV5Kind(kind);
  if (wantV5) {
    if (!kind || kind === 'habitLogs') rows.push(...(await habitLogRows(h)));
    const types = (kind && LEGACY_TO_TYPE[kind] ? [LEGACY_TO_TYPE[kind]!] : ['calendar', 'event', 'task', 'note', 'habit', 'goal', 'contact'] as ItemType[]);
    for (const type of types) {
      for (const item of await h.store.live(type)) {
        const r = itemToLegacyRow(h, item);
        if (r) rows.push(r);
      }
    }
  }
  // keys stay on the v4 sidecar; contacts are v5 items now (legacy reader migrates once)
  if (!kind || kind === 'keys' || kind === 'contacts') {
    const legacy = await v4.allRows();
    rows.push(...legacy.filter((r) => (kind ? r.kind === kind : r.kind === 'keys' || r.kind === 'contacts')));
  }
  return rows;
}

export async function getRow(kind: Kind, id: string): Promise<Row | undefined> {
  if (!isV5Active()) return v4.getRow(kind, id);
  if (!isV5Kind(kind)) return v4.getRow(kind, id);
  const h = getHandle();
  if (kind === 'habitLogs') return (await habitLogRows(h)).find((r) => r.id === id);
  const type = LEGACY_TO_TYPE[kind]!;
  const item = await h.store.get(type, id);
  if (!item || item.deleted) return undefined;
  return itemToLegacyRow(h, item) ?? undefined;
}

async function putHabitLog(h: ReturnType<typeof getHandle>, row: Row): Promise<void> {
  const d = row.data ?? {};
  const habitId = String(d.habitId ?? '');
  if (!habitId) throw new Error('habitLogs row without habitId');
  const account = String(d.account ?? '');
  const month = String(d.month ?? '');
  const entries = (d.entries && typeof d.entries === 'object' ? d.entries : {}) as Record<string, unknown>;
  const cal = row.ref || '';
  const itemId = logItemId(habitId, account);
  const ts = Math.floor(row.updatedAt / 1000);
  const existing = (await h.store.list('habitLog', cal)).filter((r) => {
    if (r.id !== itemId) return false;
    const b = r.body ?? h.repo.read(r);
    return b && String(b.logId ?? '') === row.id;
  });
  const keep = new Set<string>();
  for (const iso of Object.keys(entries).sort()) {
    const value = Number(entries[iso]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(value)) continue;
    keep.add(iso);
    await h.repo.put({
      type: 'habitLog', id: itemId, iso, cal, createdAt: ts,
      body: { habitId, account, value, month, logId: row.id, updatedAt: row.updatedAt },
    });
  }
  for (const old of existing) {
    if (old.iso && !keep.has(old.iso)) await h.repo.remove('habitLog', itemId, { iso: old.iso, cal });
  }
}

export async function putRow(row: Row): Promise<void> {
  if (!isV5Active() || !isV5Kind(row.kind)) return v4.putRow(row);
  const h = getHandle();
  if (row.kind === 'habitLogs') return putHabitLog(h, row);
  const type = LEGACY_TO_TYPE[row.kind]!;
  const cal = type === 'calendar' ? row.id : (row.ref || String(row.data?.calendarId ?? '') || '');
  if (type === 'calendar' && cfg && !cfg.keyring.current(row.id)) {
    // brand new calendar: give it a key immediately so every item is encrypted + self-backed-up
    cfg.keyring.add(buildSharePayload({ cal: row.id, epoch: 0, key: createCalendarKey(), role: 'write' }));
    saveKeyring(cfg.keyring);
  }
  await h.repo.put({
    type, id: row.id, cal, body: { ...row.data },
    createdAt: Math.floor(row.updatedAt / 1000),
  });
}

export async function putRows(rows: Row[]): Promise<void> {
  if (!isV5Active()) return v4.putRows(rows);
  for (const r of rows) await putRow(r);
}

export async function deleteRow(kind: Kind, id: string): Promise<void> {
  if (!isV5Active() || !isV5Kind(kind)) return v4.deleteRow(kind, id);
  const h = getHandle();
  if (kind === 'habitLogs') {
    const logs = (await habitLogRows(h)).filter((r) => r.id === id);
    if (logs.length === 0) return v4.deleteRow(kind, id);
    // delete all day items of that legacy log row
    for (const item of await h.store.list('habitLog')) {
      const b = item.body ?? h.repo.read(item);
      if (b && String(b.logId ?? '') === id) {
        await h.repo.remove('habitLog', item.id, { iso: item.iso, cal: item.cal });
      }
    }
    return;
  }
  const type = LEGACY_TO_TYPE[kind]!;
  const existing = await h.store.get(type, id);
  const cal = existing?.cal ?? (type === 'calendar' ? id : '');
  await h.repo.remove(type, id, { cal });
}

export async function clearAll(): Promise<void> {
  if (!isV5Active()) return v4.clearAll();
  const h = getHandle();
  await h.db.items.clear();
  await h.db.outbox.clear();
  await h.db.meta.clear();
  await v4.clearAll();
}

export function resetMemory(): void {
  resetV5Handle();
  v4.resetMemory();
}

export const getMeta = v4.getMeta;
export const setMeta = v4.setMeta;
export const deleteMeta = v4.deleteMeta;
