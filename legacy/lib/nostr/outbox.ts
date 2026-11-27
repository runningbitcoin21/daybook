// Offline outbox for encrypted publishes.
//
// A publish that fails (relay gone, offline, signer asleep) must not be lost and
// must not block the UI. Failed drafts wait here and are retried with growing
// delays; the views never wait for a relay.
//
// The queue is deliberately pure: storage and clock are injected, so the retry
// logic is testable without IndexedDB or fake sockets.
import type { NostrEvent } from '@nostrify/nostrify';
import type { EventDraft } from './nip52';

export interface OutboxEntry {
  id: string;
  kind: number;
  tags: string[][];
  content: string;
  created_at: number;
  /**
   * Set for already signed events (gift wraps are signed by a throwaway key,
   * so re-signing them with the user's signer would break the wrapper).
   */
  signedEvent?: NostrEvent;
  /** Queue order (ms) — keeps the queue FIFO. */
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
}

export interface OutboxStore {
  load(): Promise<OutboxEntry[]>;
  save(entry: OutboxEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface OutboxOptions {
  now?: () => number;
  /** Delay before the first retry, doubled per attempt. */
  baseDelayMs?: number;
  maxDelayMs?: number;
}

const MAX_ATTEMPTS_REPORTED = 8;

/** Growing delay: 2 s, 4 s, … capped at five minutes (plus a little spread). */
export function backoffMs(attempts: number, baseDelayMs = 2000, maxDelayMs = 300_000): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempts - 1));
  return exponential + Math.floor(Math.random() * 500);
}

export function isReady(entry: OutboxEntry, now: number): boolean {
  return entry.nextAttemptAt <= now;
}

/** Replaceable identity of a draft: kind + `d` tag, or nothing. */
function replaceableKey(draft: EventDraft): string | null {
  const d = draft.tags.find(([name]) => name === 'd')?.[1];
  if (!d) return null;
  // 30078 (tasks) is addressable too: a queued task edit must not queue twice.
  if (draft.kind !== 31922 && draft.kind !== 31923 && draft.kind !== 31924 && draft.kind !== 30078) {
    return null;
  }
  return `${draft.kind}:${d}`;
}

export interface FlushResult {
  sent: number;
  failed: number;
  remaining: number;
}

/**
 * Queued publishes with retry bookkeeping.
 *
 * Kind 31922/31923/31924 drafts are addressable: a newer draft for the same
 * `d` replaces the queued older one, so an edit made offline does not publish
 * a stale version first.
 */
export class Outbox {
  constructor(
    private readonly store: OutboxStore,
    private readonly options: OutboxOptions = {},
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  async add(draft: EventDraft): Promise<OutboxEntry> {
    const key = replaceableKey(draft);
    if (key) {
      const existing = await this.store.load();
      for (const entry of existing) {
        if (replaceableKey(entry) === key) await this.store.remove(entry.id);
      }
    }
    return this.push({ ...draft });
  }

  /** Queues an already signed event (no re-signing on the way out). */
  async addSigned(event: NostrEvent): Promise<OutboxEntry> {
    return this.push({ ...event, signedEvent: event });
  }

  private async push(draft: EventDraft | (EventDraft & { signedEvent: NostrEvent })): Promise<OutboxEntry> {
    const now = this.now();
    const entry: OutboxEntry = {
      ...draft,
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      createdAt: now,
      attempts: 0,
      nextAttemptAt: now,
      lastError: null,
    };
    await this.store.save(entry);
    return entry;
  }

  async pending(): Promise<OutboxEntry[]> {
    const entries = await this.store.load();
    return entries.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Makes every entry due now (manual "Jetzt senden"). */
  async retryNow(): Promise<void> {
    const now = this.now();
    for (const entry of await this.store.load()) {
      if (entry.nextAttemptAt <= now) continue;
      await this.store.save({ ...entry, nextAttemptAt: now });
    }
  }

  /** Removes every entry the predicate matches (returns how many went). */
  async dropWhere(predicate: (entry: OutboxEntry) => boolean): Promise<number> {
    let dropped = 0;
    for (const entry of await this.store.load()) {
      if (!predicate(entry)) continue;
      await this.store.remove(entry.id);
      dropped += 1;
    }
    return dropped;
  }

  /** Next due time, or null when the queue is empty. */
  nextAttemptAt(entries: OutboxEntry[]): number | null {
    if (entries.length === 0) return null;
    return Math.min(...entries.map((entry) => entry.nextAttemptAt));
  }

  async flush(send: (draft: EventDraft) => Promise<unknown>, sendSigned?: (event: NostrEvent) => Promise<unknown>): Promise<FlushResult> {
    const entries = await this.pending();
    let sent = 0;
    let failed = 0;
    for (const entry of entries) {
      if (sent + failed >= 20) break; // one burst per pass
      if (!isReady(entry, this.now())) continue;
      try {
        if (entry.signedEvent && sendSigned) {
          await sendSigned(entry.signedEvent);
        } else {
          // A copy: signers mutate the draft (finalizeEvent writes id/pubkey/sig),
          // which would otherwise overwrite the queue's own id.
          await send({ kind: entry.kind, tags: entry.tags, content: entry.content, created_at: entry.created_at });
        }
        await this.store.remove(entry.id);
        sent += 1;
      } catch (error) {
        failed += 1;
        const attempts = entry.attempts + 1;
        await this.store.save({
          ...entry,
          attempts,
          nextAttemptAt: this.now() + backoffMs(attempts, this.options.baseDelayMs, this.options.maxDelayMs),
          lastError: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { sent, failed, remaining: (await this.pending()).length };
  }
}

/** Human-readable summary for the status line. */
export function describeQueue(entries: OutboxEntry[]): string | null {
  if (entries.length === 0) return null;
  const attempts = Math.max(...entries.map((e) => e.attempts));
  const suffix = attempts > MAX_ATTEMPTS_REPORTED ? ' (weiter versuchen)' : '';
  const one = entries.length === 1;
  return `${entries.length} ${one ? 'Änderung wartet' : 'Änderungen warten'} auf Verbindung${suffix}`;
}
