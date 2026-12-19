import type { Event as NostrEvent } from 'nostr-tools';
import { isNewerEvent, parseItemEvent, type ParsedItem } from './codec';
import { addressFor, KINDS, type ItemType } from './kinds';

export interface StoredItem extends ParsedItem {
  /** Decrypted/parsed item body or null for tombstone. */
  payload: Record<string, unknown> | null;
}

/**
 * In-memory read model: one logical row per (type, d) regardless of author.
 * Shared calendars have one addressable event per author; the newest event
 * across authors (incl. tombstones) wins.
 */
export class MemoryItemStore {
  private rows = new Map<string, StoredItem>();
  private raw = new Map<string, NostrEvent>();

  /** Returns true if the event replaced/added the current row. */
  ingest(ev: NostrEvent): boolean {
    const item = parseItemEvent(ev);
    if (!item) return false;
    const key = `${item.type}:${item.d}`;
    const cur = this.raw.get(key);
    if (cur && !isNewerEvent(ev, cur)) return false;
    this.raw.set(key, ev);
    this.rows.set(key, { ...item, payload: item.body });
    return true;
  }

  get(type: ItemType, id: string, iso?: string): StoredItem | null {
    return this.rows.get(`${type}:${addressFor(type, id, iso)}`) ?? null;
  }

  list(type?: ItemType, cal?: string): StoredItem[] {
    const out: StoredItem[] = [];
    for (const row of this.rows.values()) {
      if (type && row.type !== type) continue;
      if (cal !== undefined && row.cal !== cal) continue;
      out.push(row);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || a.d.localeCompare(b.d));
  }

  /** Live (non-tombstone) rows. */
  live(type?: ItemType, cal?: string): StoredItem[] {
    return this.list(type, cal).filter((r) => !r.deleted);
  }

  remove(type: ItemType, id: string, iso?: string): void {
    const key = `${type}:${addressFor(type, id, iso)}`;
    this.raw.delete(key);
    this.rows.delete(key);
  }

  size(): number {
    return this.rows.size;
  }
}

export const NOSTR_ITEM_KINDS = [KINDS.calendar, KINDS.event, KINDS.task, KINDS.note, KINDS.habit, KINDS.habitLog, KINDS.goal];
