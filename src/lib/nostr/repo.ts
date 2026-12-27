import type { Event as NostrEvent, EventTemplate } from 'nostr-tools';
import { addressFor, type ItemType } from './kinds';
import { buildItemDraft, nextCreatedAt, parseItemEvent } from './codec';
import type { DexieItemStore, ItemRow } from './dexie';
import type { DexieOutbox } from './dexie';
import type { CalendarKeyring } from './sharing';
import { decryptBody, encryptWithKey } from './sharing';
import type { NostrSigner } from './signer';
import { loadPending, PendingSignError, queuePending, savePendingList } from './pendingSign';

/** Pubkeys whose access to a calendar was revoked (per calendar, capped).
 *  Their old-epoch rows are dropped on ingest: rotating the key alone left the owner
 *  seeing everything the removed device still wrote into the shared calendar. */
export const REVOKED_KEY = 'daybook5:revoked';
function revokedMap(): Record<string, string[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(REVOKED_KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, string[]>) : {};
  } catch { return {}; }
}
export function markRevoked(cal: string, pub: string): void {
  if (!cal || !/^[0-9a-f]{64}$/i.test(pub)) return;
  try {
    const m = revokedMap();
    const list = m[cal] ?? [];
    if (!list.includes(pub)) localStorage.setItem(REVOKED_KEY, JSON.stringify({ ...m, [cal]: [...list, pub].slice(-50) }));
  } catch { /* ignore */ }
}
export function isRevoked(cal: string, pub: string): boolean {
  return revokedMap()[cal]?.includes(pub) ?? false;
}


export interface ItemRepoOptions {
  store: DexieItemStore;
  outbox?: DexieOutbox;
  signer: NostrSigner;
  keyring: CalendarKeyring;
  /** Key for private/master rows (cal = ''). Optional: plain JSON when absent. */
  masterKey?: { key: string; epoch: number } | null;
  /** Relays the outbox should publish to. */
  relays?: string[];
  now?: () => number; // ms
}

export interface PutItemInput {
  type: ItemType;
  id: string;
  iso?: string;
  cal?: string;
  body: Record<string, unknown> | null; // null = tombstone
  createdAt?: number; // seconds; omit for monotonic now
}

export interface PutItemResult {
  event: NostrEvent;
  row: ItemRow | null;
}

/** High-level local write/read: encrypt with cal key -> sign -> store -> outbox. */
export class ItemRepo {
  private readonly now: () => number;

  constructor(private readonly opts: ItemRepoOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  keyFor(cal: string, epoch?: number): { key: string; epoch: number; role: 'read' | 'write' } | null {
    if (!cal) return this.opts.masterKey ? { ...this.opts.masterKey, role: 'write' } : null;
    const current = this.opts.keyring.current(cal);
    if (epoch != null) {
      const key = this.opts.keyring.keyFor(cal, epoch);
      return key ? { key, epoch, role: current?.role ?? 'write' } : null;
    }
    return current;
  }

  decryptFor(cal: string, epoch?: number): ((ct: string) => string) | undefined {
    const k = this.keyFor(cal, epoch);
    const keys = k ? [...this.opts.keyring.keysFor(cal, k.epoch)] : [];
    // legacy rows (created before the cal got a share key) were encrypted with the account's
    // deterministic master key -> keep it as last-resort fallback when the cal key(s) fail
    const mk = this.opts.masterKey?.key;
    if (mk && !keys.includes(mk)) keys.push(mk);
    if (keys.length === 0) return undefined;
    return (ct) => {
      for (const key of keys) {
        const body = decryptBody(key, ct);
        if (body) return JSON.stringify(body);
      }
      throw new Error('cannot decrypt');
    };
  }

  async put(input: PutItemInput): Promise<PutItemResult> {
    const cal = input.cal ?? '';
    const k = this.keyFor(cal);
    if (cal && k?.role === 'read') throw new Error('calendar is read-only');
    if (!cal && input.body && !k) throw new Error('master key missing — refusing plaintext write');
    const prev = await this.opts.store.get(input.type, input.id, input.iso);
    const prevRev = prev?.rev || (prev?.body && typeof prev.body.rev === 'number' ? prev.body.rev : 0) || (prev ? prev.createdAt * 1000 : 0);
    const base = input.createdAt ?? Math.floor(this.now() / 1000);
    const rev = Math.max(this.now(), prevRev + 1, base * 1000 + 1);
    const bodyWithRev = input.body ? { ...input.body, rev } : null;
    const createdAt = nextCreatedAt(prev?.createdAt, base);
    const deleted = input.body === null;
    const draft = buildItemDraft({
      type: input.type, id: input.id, iso: input.iso, cal,
      body: bodyWithRev, epoch: k?.epoch ?? 0, createdAt, rev,
      encryptedContent: k && !deleted ? encryptWithKey(k.key, JSON.stringify(bodyWithRev)) : undefined,
      deleted,
    });
    const address = addressFor(input.type, input.id, input.iso);
    let event: NostrEvent;
    try {
      event = await this.opts.signer.signEvent(draft as EventTemplate);
    } catch (err) {
      // Remote signer offline/timeout: keep the encrypted draft and retry in flushPending().
      const pendingId = `${input.type}:${input.id}:${input.iso ?? ''}`;
      queuePending({ id: pendingId, draft: draft as EventTemplate, address, relays: this.opts.relays ?? [], cal, epoch: k?.epoch ?? 0, createdAt: this.now() });
      const wrapped = new PendingSignError(pendingId);
      (wrapped as Error & { cause?: unknown }).cause = err;
      throw wrapped;
    }
    await this.opts.store.ingest(event, { decrypt: this.decryptFor(cal, k?.epoch) });
    if (this.opts.outbox && (this.opts.relays?.length ?? 0) > 0) {
      await this.opts.outbox.enqueue(event, this.opts.relays ?? [], address);
    }
    const row = await this.opts.store.get(input.type, input.id, input.iso);
    return { event, row };
  }

  /** Sign + ingest queued drafts (signer back online). Returns how many went through. */
  async flushPending(): Promise<number> {
    const list = loadPending();
    if (list.length === 0) return 0;
    const rest = [];
    let done = 0;
    for (const p of list) {
      try {
        const ev = await this.opts.signer.signEvent(p.draft);
        await this.opts.store.ingest(ev, { decrypt: this.decryptFor(p.cal, p.epoch) });
        if (this.opts.outbox && p.relays.length > 0) await this.opts.outbox.enqueue(ev, p.relays, p.address);
        done += 1;
      } catch { rest.push(p); }
    }
    if (done > 0) savePendingList(rest);
    return done;
  }

  async remove(type: ItemType, id: string, opts: { iso?: string; cal?: string; createdAt?: number } = {}): Promise<PutItemResult> {
    return this.put({ type, id, iso: opts.iso, cal: opts.cal, body: null, createdAt: opts.createdAt });
  }

  /** Decrypt a stored row with its epoch key (falls back to current key for that cal). */
  read(row: ItemRow): Record<string, unknown> | null {
    if (row.deleted) return null;
    if (!row.encrypted) return row.body;
    const fn = this.decryptFor(row.cal, row.epoch) ?? this.decryptFor(row.cal);
    if (fn) { try { return JSON.parse(fn(row.content)) as Record<string, unknown>; } catch { /* fall through */ } }
    const k = this.keyFor(row.cal, row.epoch) ?? this.keyFor(row.cal);
    if (!k) return null;
    return decryptBody(k.key, row.content);
  }

  /** Row from a member we revoked, still written with an old epoch key -> drop it. */
  private staleEpoch(ev: NostrEvent): boolean {
    const raw = parseItemEvent(ev);
    if (!raw || !raw.cal) return false;
    const cur = this.opts.keyring.current(raw.cal);
    if (!cur || raw.epoch >= cur.epoch) return false;
    return isRevoked(raw.cal, ev.pubkey);
  }

  /** Bulk ingest in one Dexie tx (migration / pull). */
  async ingestEvents(events: NostrEvent[]): Promise<number> {
    const fresh = events.filter((ev) => !this.staleEpoch(ev));
    return this.opts.store.ingestEvents(fresh, (ev) => {
      const raw = parseItemEvent(ev);
      if (!raw || !raw.encrypted) return {};
      const fn = this.decryptFor(raw.cal, raw.epoch) ?? this.decryptFor(raw.cal);
      return fn ? { decrypt: fn } : {};
    });
  }

  /** Store an incoming event (LWW) with decryption when we have the key. */
  async ingestEvent(event: NostrEvent): Promise<boolean> {
    if (this.staleEpoch(event)) return false;
    const raw = parseItemEvent(event);
    if (!raw) return false;
    if (!raw.encrypted) return this.opts.store.ingest(event);
    const fn = this.decryptFor(raw.cal, raw.epoch) ?? this.decryptFor(raw.cal);
    return this.opts.store.ingest(event, fn ? { decrypt: fn } : {});
  }

  /** Parse + decrypt an incoming event (returns null if unknown/locked). */
  parse(event: NostrEvent): ReturnType<typeof parseItemEvent> {
    const item = parseItemEvent(event);
    if (!item) return null;
    if (!item.encrypted) return item;
    const k = this.keyFor(item.cal, item.epoch) ?? this.keyFor(item.cal);
    if (!k) return item;
    const fn = this.decryptFor(item.cal, item.epoch) ?? this.decryptFor(item.cal)
      ?? ((ct: string) => { const b = decryptBody(k.key, ct); return JSON.stringify(b); });
    return parseItemEvent(event, { decrypt: fn });
  }
}
