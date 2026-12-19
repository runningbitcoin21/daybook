import Dexie, { type Table } from 'dexie';
import type { Event as NostrEvent } from 'nostr-tools';
import { isNewerEvent, parseItemEvent, type ParsedItem, type ParseItemOptions } from './codec';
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

const rowKey = (item: ParsedItem) => `${item.type}:${item.d}`;

export class DexieItemStore {
  constructor(private readonly db: NostrDB) {}

  /** Ingest with cross-author LWW; returns true if the row changed. */
  async ingest(ev: NostrEvent, opts: ParseItemOptions = {}): Promise<boolean> {
    const item = parseItemEvent(ev, opts);
    if (!item) return false;
    const key = rowKey(item);
    return this.db.transaction('rw', this.db.items, async () => {
      const cur = await this.db.items.get(key);
      if (cur && !isNewerEvent({ created_at: item.createdAt, id: item.eventId }, { created_at: cur.createdAt, id: cur.eventId })) {
        return false;
      }
      await this.db.items.put({
        key,
        type: item.type,
        d: item.d,
        id: item.id,
        iso: item.iso,
        cal: item.cal,
        epoch: item.epoch,
        author: item.author,
        eventId: item.eventId,
        createdAt: item.createdAt,
        deleted: item.deleted,
        content: item.content,
        encrypted: item.encrypted,
        body: item.body,
      });
      return true;
    });
  }

  async ingestMany(events: NostrEvent[], opts: ParseItemOptions = {}): Promise<number> {
    let n = 0;
    for (const ev of events) if (await this.ingest(ev, opts)) n += 1;
    return n;
  }

  async get(type: ItemType, id: string, iso?: string): Promise<ItemRow | null> {
    return (await this.db.items.get(`${type}:${addressFor(type, id, iso)}`)) ?? null;
  }

  async list(type?: ItemType, cal?: string): Promise<ItemRow[]> {
    let rows = type ? await this.db.items.where('type').equals(type).toArray() : await this.db.items.toArray();
    if (cal !== undefined) rows = rows.filter((r) => r.cal === cal);
    return rows.sort((a, b) => a.createdAt - b.createdAt || a.d.localeCompare(b.d));
  }

  async live(type?: ItemType, cal?: string): Promise<ItemRow[]> {
    return (await this.list(type, cal)).filter((r) => !r.deleted);
  }

  async remove(type: ItemType, id: string, iso?: string): Promise<void> {
    await this.db.items.delete(`${type}:${addressFor(type, id, iso)}`);
  }

  async count(): Promise<number> {
    return this.db.items.count();
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.meta.get(key))?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.db.meta.put({ key, value });
  }
}

export class DexieOutbox {
  constructor(private readonly db: NostrDB) {}

  async enqueue(event: NostrEvent, relays: string[], address: string): Promise<void> {
    if (relays.length === 0) return;
    await this.db.transaction('rw', this.db.outbox, async () => {
      const old = await this.db.outbox.where('address').equals(address).toArray();
      for (const o of old) if (o.event.created_at < event.created_at) await this.db.outbox.delete(o.eventId);
      await this.db.outbox.put({
        eventId: event.id, address, event, relays: [...new Set(relays)], acked: {}, attempts: {}, nextAt: {},
      });
    });
  }

  async due(relay: string, now = Date.now()): Promise<NostrEvent[]> {
    const rows = await this.db.outbox.toArray();
    return rows
      .filter((r) => r.relays.includes(relay) && !r.acked[relay] && (r.nextAt[relay] ?? 0) <= now)
      .map((r) => r.event);
  }

  async ack(eventId: string, relay: string): Promise<boolean> {
    return this.db.transaction('rw', this.db.outbox, async () => {
      const row = await this.db.outbox.get(eventId);
      if (!row) return true;
      row.acked[relay] = true;
      if (row.relays.every((r) => row.acked[r])) {
        await this.db.outbox.delete(eventId);
        return true;
      }
      await this.db.outbox.put(row);
      return false;
    });
  }

  async fail(eventId: string, relay: string, now = Date.now(), base = 2000, max = 60000): Promise<void> {
    await this.db.transaction('rw', this.db.outbox, async () => {
      const row = await this.db.outbox.get(eventId);
      if (!row) return;
      const n = (row.attempts[relay] ?? 0) + 1;
      row.attempts[relay] = n;
      row.nextAt[relay] = now + Math.min(max, base * 2 ** (n - 1));
      await this.db.outbox.put(row);
    });
  }

  async drop(eventId: string): Promise<void> {
    await this.db.outbox.delete(eventId);
  }

  async size(): Promise<number> {
    return this.db.outbox.count();
  }
}
