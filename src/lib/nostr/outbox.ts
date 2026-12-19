import type { Event as NostrEvent } from 'nostr-tools';

export interface OutboxEntry {
  event: NostrEvent;
  address: string;
  relays: string[];
  acked: Record<string, true>;
  attempts: Record<string, number>;
  nextAt: Record<string, number>;
}

/** Local publish queue. Survives reloads when backed by Dexie; this is the pure core. */
export class MemoryOutbox {
  private entries = new Map<string, OutboxEntry>();

  /** Queue an event for relays. A newer event for the same address replaces older pending ones. */
  enqueue(event: NostrEvent, relays: string[], address: string): void {
    if (relays.length === 0) return;
    for (const [id, e] of this.entries) {
      if (e.address === address && e.event.created_at < event.created_at) this.entries.delete(id);
    }
    this.entries.set(event.id, {
      event,
      address,
      relays: [...new Set(relays)],
      acked: {},
      attempts: {},
      nextAt: {},
    });
  }

  /** Relays that still need this event (not acked, backoff elapsed). */
  due(relay: string, now = Date.now()): NostrEvent[] {
    const out: NostrEvent[] = [];
    for (const e of this.entries.values()) {
      if (!e.relays.includes(relay) || e.acked[relay]) continue;
      if ((e.nextAt[relay] ?? 0) > now) continue;
      out.push(e.event);
    }
    return out;
  }

  /** Mark relay OK; entry disappears once every target relay acked. */
  ack(eventId: string, relay: string): boolean {
    const e = this.entries.get(eventId);
    if (!e) return true;
    e.acked[relay] = true;
    if (e.relays.every((r) => e.acked[r])) {
      this.entries.delete(eventId);
      return true;
    }
    return false;
  }

  /** Exponential backoff per relay (2s, 4s, 8s… capped 60s). */
  fail(eventId: string, relay: string, now = Date.now(), base = 2000, max = 60000): void {
    const e = this.entries.get(eventId);
    if (!e) return;
    const n = (e.attempts[relay] ?? 0) + 1;
    e.attempts[relay] = n;
    e.nextAt[relay] = now + Math.min(max, base * 2 ** (n - 1));
  }

  /** Drop an entry entirely (e.g. event rejected permanently / superseded). */
  drop(eventId: string): void {
    this.entries.delete(eventId);
  }

  size(): number {
    return this.entries.size;
  }

  relayTargets(eventId: string): string[] {
    const e = this.entries.get(eventId);
    return e ? e.relays.filter((r) => !e.acked[r]) : [];
  }
}
