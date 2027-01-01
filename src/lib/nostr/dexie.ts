import Dexie, { type Table } from 'dexie';
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools';
import { newerItem, parseItemEvent, type ParsedItem, type ParseItemOptions } from './codec';
import { addressFor, type ItemType } from './kinds';

export interface ItemRow {
  key: string; // `${type}:${d}`
  type: ItemType;
  d: string;
  id: string;
  iso?: string;
  cal: string;
  epoch: number;
  author: string;
  eventId: string;
  createdAt: number;
  rev?: number;
  deleted: boolean;
  /** Raw event content (plain JSON or NIP-44 ciphertext). */
  content: string;
  encrypted: boolean;
  /** Decrypted body when ingest had a decrypt fn; null when still locked. */
  body: Record<string, unknown> | null;
}

export interface OutboxRow {
  eventId: string;
  address: string;
  event: NostrEvent;
  relays: string[];
  acked: Record<string, true>;
  attempts: Record<string, number>;
  nextAt: Record<string, number>;
  dead?: boolean;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/** Separate DB from legacy daybook4 rows so both can coexist during the migration. */
export class NostrDB extends Dexie {
  items!: Table<ItemRow, string>;
  outbox!: Table<OutboxRow, string>;
  meta!: Table<MetaRow, string>;

  constructor(name = 'daybook5-nostr') {
    super(name);
    this.version(1).stores({
      items: 'key, type, cal, createdAt, eventId',
      outbox: 'eventId, address',
      meta: 'key',
    });
  }
}

export class DbTimeoutError extends Error {
  constructor(label: string, ms: number) { super(`idb timeout ${label} (${ms}ms)`); this.name = 'DbTimeoutError'; }
}

export function isDbTimeout(e: unknown): boolean {
  return e instanceof DbTimeoutError || (e instanceof Error && e.name === 'DbTimeoutError');
}

/** Every local IDB op gets a deadline; a wedged connection must never freeze a sync round. */
function guard<T>(p: Promise<T>, label: string, ms = 20000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new DbTimeoutError(label, ms)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

const rowKey = (item: ParsedItem) => `${item.type}:${item.d}`;

export class DexieItemStore {
  constructor(private readonly db: NostrDB) {}

  private rowFromEvent(ev: NostrEvent, opts: ParseItemOptions): ItemRow | null {
    const item = parseItemEvent(ev, opts);
    if (!item) return null;
    return {
      key: rowKey(item),
      type: item.type,
      d: item.d,
      id: item.id,
      iso: item.iso,
      cal: item.cal,
      epoch: item.epoch,
      author: item.author,
      eventId: item.eventId,
      createdAt: item.createdAt,
      rev: item.rev,
      deleted: item.deleted,
      content: item.content,
      encrypted: item.encrypted,
      body: item.body,
    };
  }

  /** Ingest with cross-author LWW; returns true if the row changed. */
  async ingest(ev: NostrEvent, opts: ParseItemOptions = {}): Promise<boolean> {
    // A relay can serve any JSON with an addressable `d` and huge `rev`; a forged
    // tombstone would otherwise clear a whole calendar. Signature is the gate.
    if (!verifyEvent(ev)) return false;
    const next = this.rowFromEvent(ev, opts);
    if (!next) return false;
    const cur = await guard(this.db.items.get(next.key), 'items.get');
    if (cur && !newerItem({ rev: next.rev, created_at: next.createdAt, id: next.eventId }, { rev: cur.rev, created_at: cur.createdAt, id: cur.eventId })) {
      // same event re-delivered with a key we now have -> upgrade a locked row
      if (!(next.body != null && cur.body == null && !cur.deleted)) return false;
    }
    await guard(this.db.items.put(next), 'items.put');
    return true;
  }

  async ingestMany(events: NostrEvent[], opts: ParseItemOptions = {}): Promise<number> {
    return this.ingestEvents(events, () => opts);
  }

  /** Bulk ingest using bulkGet + bulkPut (no long-lived IDB transaction). */
  async ingestEvents(events: NostrEvent[], optsFor: (ev: NostrEvent) => ParseItemOptions): Promise<number> {
    if (events.length === 0) return 0;
    const next: ItemRow[] = [];
    for (const ev of events) {
      if (!verifyEvent(ev)) continue;
      const row = this.rowFromEvent(ev, optsFor(ev));
      if (row) next.push(row);
    }
    if (next.length === 0) return 0;
    const cur = await guard(this.db.items.bulkGet(next.map((r) => r.key)), 'items.bulkGet');
    const out: ItemRow[] = [];
    for (let i = 0; i < next.length; i += 1) {
      const c = cur[i];
      const n = next[i];
      if (c && !newerItem({ rev: n.rev, created_at: n.createdAt, id: n.eventId }, { rev: c.rev, created_at: c.createdAt, id: c.eventId })) {
        if (!(n.body != null && c.body == null && !c.deleted)) continue; // upgrade locked row in place
      }
      out.push(n);
    }
    if (out.length > 0) await guard(this.db.items.bulkPut(out), 'items.bulkPut', 35000);
    return out.length;
  }

  async get(type: ItemType, id: string, iso?: string): Promise<ItemRow | null> {
    return (await guard(this.db.items.get(`${type}:${addressFor(type, id, iso)}`), 'items.get')) ?? null;
  }

  async list(type?: ItemType, cal?: string): Promise<ItemRow[]> {
    let rows = type ? await guard(this.db.items.where('type').equals(type).toArray(), 'items.list') : await guard(this.db.items.toArray(), 'items.list');
    if (cal !== undefined) rows = rows.filter((r) => r.cal === cal);
    return rows.sort((a, b) => a.createdAt - b.createdAt || a.d.localeCompare(b.d));
  }

  async live(type?: ItemType, cal?: string): Promise<ItemRow[]> {
    return (await this.list(type, cal)).filter((r) => !r.deleted);
  }

  async remove(type: ItemType, id: string, iso?: string): Promise<void> {
    await guard(this.db.items.delete(`${type}:${addressFor(type, id, iso)}`), 'items.delete');
  }

  async count(): Promise<number> {
    return guard(this.db.items.count(), 'items.count');
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await guard(this.db.meta.get(key), 'meta.get'))?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await guard(this.db.meta.put({ key, value }), 'meta.put');
  }
}

export class DexieOutbox {
  constructor(private readonly db: NostrDB) {}

  async enqueue(event: NostrEvent, relays: string[], address: string): Promise<void> {
    if (relays.length === 0) return;
    const old = await this.db.outbox.where('address').equals(address).toArray();
    const stale = old.filter((o) => o.event.created_at < event.created_at).map((o) => o.eventId);
    if (stale.length > 0) await this.db.outbox.bulkDelete(stale);
    await this.db.outbox.put({
      eventId: event.id, address, event, relays: [...new Set(relays)], acked: {}, attempts: {}, nextAt: {}, dead: false,
    });
  }

  /** Bulk enqueue in one transaction (migration). Newer event supersedes same address. */
  async enqueueMany(items: { event: NostrEvent; relays: string[]; address: string }[], opts: { force?: boolean } = {}): Promise<void> {
    const valid = items.filter((it) => it.relays.length > 0);
    if (valid.length === 0) return;
    const addresses = [...new Set(valid.map((it) => it.address))];
    const old = await this.db.outbox.where('address').anyOf(addresses).toArray();
    const byAddr = new Map<string, OutboxRow[]>();
    for (const o of old) {
      const list = byAddr.get(o.address) ?? [];
      list.push(o);
      byAddr.set(o.address, list);
    }
    const rows = new Map<string, OutboxRow>();
    const del: string[] = [];
    for (const it of valid) {
      for (const o of byAddr.get(it.address) ?? []) {
        if (opts.force || o.event.created_at < it.event.created_at) { del.push(o.eventId); rows.delete(o.eventId); }
      }
      rows.set(it.event.id, {
        eventId: it.event.id, address: it.address, event: it.event,
        relays: [...new Set(it.relays)], acked: {}, attempts: {}, nextAt: {},
      });
    }
    if (del.length > 0) await this.db.outbox.bulkDelete(del);
    await this.db.outbox.bulkPut([...rows.values()]);
  }

  /** Apply many publish results with bulkGet/bulkPut (no long-lived tx). */
  async applyResults(results: { eventId: string; relay: string; ok: boolean; now: number }[]): Promise<void> {
    if (results.length === 0) return;
    const ids = [...new Set(results.map((r) => r.eventId))];
    const found = await this.db.outbox.bulkGet(ids);
    const rows = new Map<string, OutboxRow>();
    for (const row of found) if (row) rows.set(row.eventId, row);
    const del: string[] = [];
    const put = new Map<string, OutboxRow>();
    for (const r of results) {
      const row = rows.get(r.eventId);
      if (!row) continue;
      if (r.ok) {
        row.acked[r.relay] = true;
        if (row.relays.every((x) => row.acked[x])) { del.push(r.eventId); put.delete(r.eventId); rows.delete(r.eventId); }
        else put.set(r.eventId, row);
      } else {
        const n = (row.attempts[r.relay] ?? 0) + 1;
        row.attempts[r.relay] = n;
        row.nextAt[r.relay] = r.now + Math.min(60000, 2000 * 2 ** (n - 1));
        put.set(r.eventId, row);
      }
    }
    if (del.length > 0) await this.db.outbox.bulkDelete(del);
    if (put.size > 0) await this.db.outbox.bulkPut([...put.values()]);
  }

  /** Mark relays that are no longer configured as done (avoids stuck pending after list edits). */
  async prune(activeRelays: string[], opts: { maxAgeSec?: number; maxAttempts?: number; nowMs?: number } = {}): Promise<void> {
    const rows = await this.db.outbox.toArray();
    const active = new Set(activeRelays);
    const del: string[] = [];
    const put: OutboxRow[] = [];
    const cutoff = Math.floor((opts.nowMs ?? Date.now()) / 1000) - (opts.maxAgeSec ?? 86_400);
    const maxAttempts = opts.maxAttempts ?? 8;
    for (const row of rows) {
      if (row.dead) continue;
      // dead-letter: keep the event (never drop unsent local changes), just stop retrying it
      if (row.event.created_at < cutoff || row.relays.every((r) => (row.attempts[r] ?? 0) >= maxAttempts)) {
        row.dead = true; put.push(row); continue;
      }
      let changed = false;
      for (const r of row.relays) {
        if (!active.has(r) && !row.acked[r]) { row.acked[r] = true; changed = true; }
      }
      if (!changed) continue;
      if (row.relays.every((r) => row.acked[r])) del.push(row.eventId);
      else put.push(row);
    }
    if (del.length > 0) await this.db.outbox.bulkDelete(del);
    if (put.length > 0) await this.db.outbox.bulkPut(put);
  }

  async reviveDead(): Promise<number> {
    const rows = (await this.db.outbox.toArray()).filter((r) => r.dead);
    for (const r of rows) { r.dead = false; r.attempts = {}; r.nextAt = {}; }
    if (rows.length > 0) await this.db.outbox.bulkPut(rows);
    return rows.length;
  }


  async due(relay: string, now = Date.now()): Promise<NostrEvent[]> {
    const rows = await this.db.outbox.toArray();
    return rows
      .filter((r) => !r.dead && r.relays.includes(relay) && !r.acked[relay] && (r.nextAt[relay] ?? 0) <= now)
      .map((r) => r.event);
  }

  async ack(eventId: string, relay: string): Promise<boolean> {
    const row = await this.db.outbox.get(eventId);
    if (!row) return true;
    row.acked[relay] = true;
    if (row.relays.every((r) => row.acked[r])) {
      await this.db.outbox.delete(eventId);
      return true;
    }
    await this.db.outbox.put(row);
    return false;
  }

  async fail(eventId: string, relay: string, now = Date.now(), base = 2000, max = 60000): Promise<void> {
    const row = await this.db.outbox.get(eventId);
    if (!row) return;
    const n = (row.attempts[relay] ?? 0) + 1;
    row.attempts[relay] = n;
    row.nextAt[relay] = now + Math.min(max, base * 2 ** (n - 1));
    await this.db.outbox.put(row);
  }

  async drop(eventId: string): Promise<void> {
    await this.db.outbox.delete(eventId);
  }

  async size(): Promise<number> {
    return this.db.outbox.count();
  }

  async sizeLive(): Promise<number> {
    return (await this.db.outbox.toArray()).filter((r) => !r.dead).length;
  }

  async debugTop(n = 5): Promise<{ live: number; dead: number; top: string[] }> {
    const rows = await this.db.outbox.toArray();
    const dead = rows.filter((r) => r.dead).length;
    const top = rows.filter((r) => !r.dead).sort((a, b) =>
      Math.max(0, ...Object.values(b.attempts)) - Math.max(0, ...Object.values(a.attempts))).slice(0, n)
      .map((r) => `${r.address.slice(0, 10)}:${r.relays.length}r:${Object.values(r.attempts).join('/')}`);
    return { live: rows.length - dead, dead, top };
  }
}
