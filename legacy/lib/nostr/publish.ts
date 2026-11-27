// Publish path: try the relays, else park the draft in the outbox.
//
// Nothing here blocks a UI action. Callers hand over an already encrypted,
// still unsigned draft; `publishDraft` resolves with what happened and the
// caller only uses it for the status line.
import * as db from '../db';
import type { NostrEvent } from '@nostrify/nostrify';
import { Outbox, describeQueue, type FlushResult, type OutboxEntry } from './outbox';
import type { EventDraft } from './nip52';

/**
 * Signs and publishes one draft; resolves with the published event id when the
 * transport knows it. Installed by the sync engine while a user is logged in.
 */
export type Sender = (draft: EventDraft) => Promise<string | void>;

/** Publishes an already signed event (gift wraps). */
export type SignedSender = (event: NostrEvent) => Promise<void>;

let sender: Sender | null = null;
let signedSender: SignedSender | null = null;
let outbox: Outbox | null = null;

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function outboxInstance(): Outbox {
  if (!outbox) {
    outbox = new Outbox({
      load: db.loadOutbox,
      save: db.saveOutboxEntry,
      remove: db.deleteOutboxEntry,
    });
  }
  return outbox;
}

/** Installs (or clears at logout) the senders. */
export function setSender(next: Sender | null): void {
  sender = next;
  notify();
}

/** Installs the publisher for already signed events (login only). */
export function setSignedSender(next: SignedSender | null): void {
  signedSender = next;
  notify();
}

export function hasSender(): boolean {
  return sender !== null;
}

export type PublishOutcome = 'sent' | 'queued' | 'local-only';

export interface PublishResult {
  outcome: PublishOutcome;
  /** The published event id, when the transport returned one. */
  eventId?: string;
}

/**
 * Publishes a draft, or queues it when the relays/signer fail. Without a sender
 * (logged out) the draft is local-only and is not queued — local calendars keep
 * working exactly as before.
 */
export async function publishDraft(draft: EventDraft): Promise<PublishResult> {
  if (!sender) return { outcome: 'local-only' };
  try {
    const eventId = await sender(draft);
    notify();
    return { outcome: 'sent', eventId: typeof eventId === 'string' ? eventId : undefined };
  } catch {
    await outboxInstance().add(draft);
    notify();
    return { outcome: 'queued' };
  }
}

/** Publishes a signed event, or queues it (same contract as `publishDraft`). */
export async function publishSigned(event: NostrEvent): Promise<PublishResult> {
  if (!signedSender) return { outcome: 'local-only' };
  try {
    await signedSender(event);
    notify();
    return { outcome: 'sent', eventId: event.id };
  } catch {
    await outboxInstance().addSigned(event);
    notify();
    return { outcome: 'queued' };
  }
}

/**
 * Drops queued drafts for the given relay addresses.
 *
 * A reset retries a rejected publish itself; the copy `publishDraft` parked in
 * the outbox is then dead weight and would keep the "waiting for connection"
 * status alive for minutes after the run finished.
 */
export async function dropQueuedFor(addresses: Set<string>): Promise<number> {
  if (addresses.size === 0) return 0;
  const dropped = await outboxInstance().dropWhere((entry) => {
    const d = entry.tags.find(([name]) => name === 'd')?.[1];
    return Boolean(d && addresses.has(d) && (entry.kind === 31922 || entry.kind === 31923));
  });
  if (dropped > 0) notify();
  return dropped;
}

/** Retries everything currently due. Returns null while logged out.
 *
 * Re-entry guard: since the verified send reads every event back (round 36),
 * one pass can take seconds per entry — the 20 s retry interval, the login
 * flush and the manual retry must not stack concurrent passes over the same
 * queue. A second caller joins the running pass instead of starting its own.
 */
let flushInFlight: Promise<FlushResult | null> | null = null;

export function flushOutbox(): Promise<FlushResult | null> {
  if (!sender) return Promise.resolve(null);
  if (flushInFlight) return flushInFlight;
  const active: Sender = sender;
  const activeSigned = signedSender ?? undefined;
  flushInFlight = outboxInstance()
    .flush(active, activeSigned)
    .then((result) => {
      notify();
      return result;
    })
    .finally(() => {
      flushInFlight = null;
    });
  return flushInFlight;
}

export async function retryOutboxNow(): Promise<void> {
  await outboxInstance().retryNow();
  notify();
}

export async function pendingEntries(): Promise<OutboxEntry[]> {
  return outboxInstance().pending();
}

export async function pendingSummary(): Promise<string | null> {
  return describeQueue(await pendingEntries());
}

export async function nextDueAt(): Promise<number | null> {
  return outboxInstance().nextAttemptAt(await pendingEntries());
}
