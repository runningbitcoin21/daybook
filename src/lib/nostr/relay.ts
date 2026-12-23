import { SimplePool, type Event as NostrEvent, type Filter } from 'nostr-tools';
import { MemoryOutbox } from './outbox';
import { DexieOutbox } from './dexie';

export interface RelayReport {
  relay: string;
  eventId?: string;
  ok: boolean;
  reason?: string;
  ms: number;
}

export interface OutboxLike {
  due(relay: string, now?: number): NostrEvent[] | Promise<NostrEvent[]>;
  ack(eventId: string, relay: string): boolean | Promise<boolean>;
  fail(eventId: string, relay: string, now?: number): void | Promise<void>;
  applyResults?(results: { eventId: string; relay: string; ok: boolean; now: number }[]): Promise<void>;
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
    this.queryTimeoutMs = opts.queryTimeoutMs ?? 12000;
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
        return { relay, eventId: event.id, ok: true, reason: reason || undefined, ms: Date.now() - t0 };
      } catch (err) {
        return { relay, eventId: event.id, ok: false, reason: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 };
      }
    }));
  }

  /** Hot-path publish: cap each relay at ms (default 600) — slow OK never blocks the round. */
  async publishFast(event: NostrEvent, relays: string[] = this.relays, ms = 600): Promise<RelayReport[]> {
    return Promise.all(relays.map(async (relay) => {
      const t0 = Date.now();
      try {
        const r = await this.pool.ensureRelay(relay, { connectionTimeout: Math.min(this.connectTimeoutMs, ms) });
        const reason = await this.withTimeout(r.publish(event), ms, 'publish');
        return { relay, eventId: event.id, ok: true, reason: reason || undefined, ms: Date.now() - t0 };
      } catch (err) {
        return { relay, eventId: event.id, ok: false, reason: err instanceof Error ? err.message : String(err), ms: Date.now() - t0 };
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

  /** Like query() but caps each relay at `ms` (hot-path rounds must not wait 12 s for one slow relay). */
  async queryWithin(filter: Filter, relays: string[] = this.relays, ms = 2500): Promise<NostrEvent[]> {
    const lists = await Promise.all(relays.map(async (relay): Promise<NostrEvent[]> => {
      try {
        const r = await this.pool.ensureRelay(relay, { connectionTimeout: Math.min(this.connectTimeoutMs, ms) });
        const events: NostrEvent[] = [];
        await new Promise<void>((resolve) => {
          const sub = r.subscribe([filter], { onevent: (ev) => { events.push(ev); }, oneose: () => { sub.close(); resolve(); } });
          setTimeout(() => { try { sub.close(); } catch { /* ignore */ } resolve(); }, ms);
        });
        return events;
      } catch { return []; }
    }));
    const seen = new Map<string, NostrEvent>();
    for (const ev of lists.flat()) if (!seen.has(ev.id)) seen.set(ev.id, ev);
    return [...seen.values()];
  }

  /** Hot path: resolve on the FIRST relay that finishes (small merge grace), never wait for a slow relay. */
  async queryFast(filter: Filter, relays: string[] = this.relays, ms = 1500, grace = 120): Promise<NostrEvent[]> {
    return new Promise<NostrEvent[]>((resolve) => {
      const seen = new Map<string, NostrEvent>();
      let finished = false;
      let pending = relays.length;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (finished) return;
        finished = true;
        if (graceTimer) clearTimeout(graceTimer);
        resolve([...seen.values()]);
      };
      const overall = setTimeout(done, ms);
      if (relays.length === 0) { clearTimeout(overall); resolve([]); return; }
      for (const relay of relays) {
        void (async () => {
          try {
            const r = await this.pool.ensureRelay(relay, { connectionTimeout: Math.min(this.connectTimeoutMs, ms) });
            if (finished) return;
            await new Promise<void>((res) => {
              const sub = r.subscribe([filter], {
                onevent: (ev) => { if (!finished) seen.set(ev.id, ev); },
                oneose: () => { try { sub.close(); } catch { /* ignore */ } res(); },
              });
              setTimeout(() => { try { sub.close(); } catch { /* ignore */ } res(); }, ms);
            });
          } catch { /* ignore */ }
          pending -= 1;
          if (finished) return;
          // first relay done (even empty): short merge grace, then resolve — slow relay fills next round
          if (!graceTimer) graceTimer = setTimeout(() => { clearTimeout(overall); done(); }, grace);
        })();
      }
    });
  }

  /** Query with pagination for relays that cap each REQ (e.g. Primal 500): walks `until` backwards. */
  async queryAll(filter: Filter, relays: string[] = this.relays, pageLimit = 500, maxPages = 20, onPage?: (page: number, got: number, total: number) => void): Promise<NostrEvent[]> {
    const seen = new Map<string, NostrEvent>();
    let until = filter.until;
    for (let page = 0; page < maxPages; page += 1) {
      const pageFilter: Filter = { ...filter, limit: pageLimit, ...(until != null ? { until } : {}) };
      const evs = await this.query(pageFilter, relays);
      let added = 0;
      let minTs = until ?? Number.MAX_SAFE_INTEGER;
      for (const ev of evs) {
        if (!seen.has(ev.id)) { seen.set(ev.id, ev); added += 1; }
        if (ev.created_at < minTs) minTs = ev.created_at;
      }
      if (evs.length > 0 || seen.size > 0) onPage?.(page + 1, evs.length, seen.size);
      if (evs.length === 0 || added === 0) break;
      // Never treat a short page as the end: Primal sometimes returns < limit (or our
      // query timeout fires before EOSE). Keep walking until a page adds nothing.
      // inclusive boundary: events sharing the boundary second must not be dropped
      if (until != null && minTs >= until) break;
      until = minTs;
    }
    return [...seen.values()];
  }

  /** Flush due events (bounded batch) with worker pool; results applied in one tx if supported. */
  async flush(outbox: OutboxLike, relays: string[] = this.relays, now = Date.now(), concurrency = 16, maxJobs = 96, onProgress?: (ok: number, done: number, total: number) => void): Promise<RelayReport[]> {
    const jobs: { relay: string; ev: NostrEvent }[] = [];
    for (const relay of relays) {
      for (const ev of await outbox.due(relay, now)) {
        jobs.push({ relay, ev });
        if (jobs.length >= maxJobs) break;
      }
      if (jobs.length >= maxJobs) break;
    }
    const reports: RelayReport[] = [];
    let next = 0;
    let done = 0;
    let okCount = 0;
    const total = jobs.length;
    const worker = async () => {
      while (next < total) {
        const job = jobs[next++] as { relay: string; ev: NostrEvent };
        const [rep] = await this.publish(job.ev, [job.relay]);
        reports.push(rep);
        done += 1;
        if (rep.ok) okCount += 1;
        if (done % 64 === 0 || done === total) onProgress?.(okCount, done, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
    const res = reports
      .filter((r) => r.eventId)
      .map((r) => ({ eventId: r.eventId as string, relay: r.relay, ok: r.ok, now }));
    if (outbox.applyResults) await outbox.applyResults(res);
    else {
      for (const r of res) {
        if (r.ok) await outbox.ack(r.eventId, r.relay);
        else await outbox.fail(r.eventId, r.relay, now);
      }
    }
    return reports;
  }

  close(): void {
    this.pool.close(this.relays);
    this.pool.destroy();
  }
}

export type { MemoryOutbox, DexieOutbox };

/** Quick reachability + latency probe for a relay (WS open + REQ limit 1 + EOSE). */
export function pingRelay(url: string, timeoutMs = 6000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    let done = false;
    let ws: WebSocket | null = null;
    const finish = (ok: boolean, error?: string) => {
      if (done) return;
      done = true;
      try { ws?.close(); } catch { /* ignore */ }
      resolve({ ok, ms: Math.round(performance.now() - t0), error });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    try {
      ws = new WebSocket(url);
      ws.onopen = () => { try { ws?.send(JSON.stringify(['REQ', 'ping', { limit: 1 }])); } catch { finish(false, 'send'); } };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as unknown[];
          if (msg[0] === 'EOSE' || msg[0] === 'EVENT') { clearTimeout(timer); finish(true); }
        } catch { /* ignore */ }
      };
      ws.onerror = () => { clearTimeout(timer); finish(false, 'error'); };
      ws.onclose = () => { clearTimeout(timer); finish(false, 'closed'); };
    } catch {
      clearTimeout(timer); finish(false, 'invalid');
    }
  });
}
