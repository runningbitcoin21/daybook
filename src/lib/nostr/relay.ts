import { SimplePool, type Event as NostrEvent, type Filter } from 'nostr-tools';
import { MemoryOutbox } from './outbox';
import { DexieOutbox } from './dexie';

export interface RelayReport {
  relay: string;
  ok: boolean;
  reason?: string;
  ms: number;
}

export interface OutboxLike {
  due(relay: string, now?: number): NostrEvent[] | Promise<NostrEvent[]>;
  ack(eventId: string, relay: string): boolean | Promise<boolean>;
  fail(eventId: string, relay: string, now?: number): void | Promise<void>;
}

export interface RelayClientOptions {
  pool?: SimplePool;
  connectTimeoutMs?: number;
  publishTimeoutMs?: number;
  queryTimeoutMs?: number;
}

/** Relay I/O over nostr-tools SimplePool: per-relay reports, deduped queries. */
export class RelayClient {
  readonly relays: string[];
  private readonly pool: SimplePool;
  private readonly connectTimeoutMs: number;
  private readonly publishTimeoutMs: number;
  private readonly queryTimeoutMs: number;

  constructor(relays: string[], opts: RelayClientOptions = {}) {
    this.relays = [...new Set(relays.map((r) => r.replace(/\/$/, '')))];
    this.pool = opts.pool ?? new SimplePool();
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 5000;
    this.publishTimeoutMs = opts.publishTimeoutMs ?? 6000;
    this.queryTimeoutMs = opts.queryTimeoutMs ?? 4000;
  }

  private async withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    let t: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timeout ${ms}ms`)), ms); }),
      ]);
    } finally {
      if (t) clearTimeout(t);
    }
  }

  /** Publish to each relay; one report per relay, never throws. */
  async publish(event: NostrEvent, relays: string[] = this.relays): Promise<RelayReport[]> {
    return Promise.all(relays.map(async (relay) => {
      const t0 = Date.now();
      try {
        const r = await this.pool.ensureRelay(relay, { connectionTimeout: this.connectTimeoutMs });
        const reason = await this.withTimeout(r.publish(event), this.publishTimeoutMs, 'publish');
        // nostr-tools resolves with the OK reason ("duplicate:", "blocked:", …) — a resolved
        // publish means the relay accepted (rejected events reject the promise).
        return { relay, ok: true, reason: reason || undefined, ms: Date.now() - t0 };
      } catch (err) {
        return { relay, ok: false, reason: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 };
      }
    }));
  }

  /** Query all relays, dedupe by event id. One slow relay never blocks beyond timeout. */
  async query(filter: Filter, relays: string[] = this.relays): Promise<NostrEvent[]> {
    const wanted = filter;
    const lists = await Promise.all(relays.map(async (relay): Promise<NostrEvent[]> => {
      try {
        const r = await this.pool.ensureRelay(relay, { connectionTimeout: this.connectTimeoutMs });
        const events: NostrEvent[] = [];
        await new Promise<void>((resolve) => {
          const sub = r.subscribe([wanted], {
            onevent: (ev) => { events.push(ev); },
            oneose: () => { sub.close(); resolve(); },
          });
          setTimeout(() => { try { sub.close(); } catch { /* ignore */ } resolve(); }, this.queryTimeoutMs);
        });
        return events;
      } catch {
        return [];
      }
    }));
    const seen = new Map<string, NostrEvent>();
    for (const ev of lists.flat()) if (!seen.has(ev.id)) seen.set(ev.id, ev);
    return [...seen.values()];
  }

  /** Flush due events for one relay (or all) through an outbox; returns reports. */
  async flush(outbox: OutboxLike, relays: string[] = this.relays, now = Date.now(), concurrency = 16): Promise<RelayReport[]> {
    const jobs: { relay: string; ev: NostrEvent }[] = [];
    for (const relay of relays) {
      for (const ev of await outbox.due(relay, now)) jobs.push({ relay, ev });
    }
    const reports: RelayReport[] = [];
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++] as { relay: string; ev: NostrEvent };
        const [rep] = await this.publish(job.ev, [job.relay]);
        reports.push(rep);
        if (rep.ok) await outbox.ack(job.ev.id, job.relay);
        else await outbox.fail(job.ev.id, job.relay, now);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    return reports;
  }

  close(): void {
    this.pool.close(this.relays);
    this.pool.destroy();
  }
}

export type { MemoryOutbox, DexieOutbox };
