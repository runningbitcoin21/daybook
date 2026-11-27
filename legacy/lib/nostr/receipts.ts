// Invitation receipts: decisions that hold on every device.
//
// An invitation arrives as a gift wrap — and wraps keep arriving: every login,
// every fresh device reads the same mailbox. A decision that only lives in one
// device's local store is therefore worthless cross-device: decline on the
// phone and the tablet offers the same wrap again (the loop of round 33).
//
// The decision is published instead, the same way tasks are synced:
//
// * one addressable event per wrap decision, kind 30078 (NIP-78 app data),
//   `d` = `daybook-invite:<sha256-hex(wrap id)>`. The wrap id is hashed so a
//   relay cannot link the answer to the wrap it answers without already
//   knowing the wrap; the address makes a later decision replace an earlier
//   one instead of piling up copies;
// * the body is NIP-44 self-encrypted to the user's own pubkey — readable by
//   the user's own devices only;
// * publishing is CONFIRMED, not submitted (same rule as the reset publish of
//   round 30): retried with backoff until a relay took it, then read back —
//   only a receipt the relays show counts. An unconfirmed decline would
//   resurrect the invitation everywhere;
// * receipts are read back (paged, like every history) before any wrap is
//   offered: `declined` suppresses the offer on every device, `accepted`
//   adopts the calendar directly — no second invitation dialog.
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { EventDraft } from './nip52';

/** NIP-78: app-specific data, shared address space with the task sync. */
export const RECEIPT_KIND = 30078;
/** `d` prefix — tasks sit under `daybook-task:`, receipts under this one. */
export const RECEIPT_D_PREFIX = 'daybook-invite:';

/**
 * Timing of the confirmed publish. Mutable on purpose: tests shorten it, the
 * app uses the defaults. Bounded — the outbox keeps a queued copy either way,
 * so an unconfirmed receipt is late, not lost.
 */
export const receiptTiming = {
  /** Publish attempts (sent-but-invisible counts as a failed one). */
  attempts: 3,
  /** Read-back rounds after each accepted publish. */
  verifyRounds: 3,
  /** Pause before each read-back; a relay indexes in its own time. */
  verifyDelayMs: 400,
  /** Backoff after a rejected publish: 500 ms, 1 s, … capped at 4 s. */
  retryBaseMs: 500,
  retryMaxMs: 4000,
};

export interface ReceiptDecision {
  decision: 'accepted' | 'declined';
  /** Calendar id the wrap invited to. */
  calendar: string;
  /** Wrap event id this answers (64-hex). */
  wrap: string;
  /** Wall-clock ms of the decision. */
  decidedAt: number;
}

export interface ReceiptRecord extends ReceiptDecision {
  /** `d` suffix — sha256-hex of the wrap id, the map key. */
  hash: string;
}

/** sha256-hex of a wrap id — the receipt's address suffix. */
export async function receiptKeyOf(wrapId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(wrapId));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Decision → plaintext body. Encryption happens in the caller (it has the signer). */
export function receiptPayload(input: ReceiptDecision): string {
  return JSON.stringify({ v: 1, ...input });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Decrypted body → decision. Returns null for anything incomplete, so one
 * damaged event cannot silently unsuppress an invitation.
 */
export function parseReceiptPayload(plaintext: string): ReceiptDecision | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  if (parsed.decision !== 'accepted' && parsed.decision !== 'declined') return null;
  if (typeof parsed.calendar !== 'string' || !parsed.calendar) return null;
  return {
    decision: parsed.decision,
    calendar: parsed.calendar,
    wrap: typeof parsed.wrap === 'string' ? parsed.wrap : '',
    decidedAt: typeof parsed.decidedAt === 'number' && Number.isFinite(parsed.decidedAt) ? parsed.decidedAt : 0,
  };
}

/** Unsigned event for one receipt; `content` is the encrypted payload. */
export function receiptDraft(hash: string, content: string): EventDraft {
  return {
    kind: RECEIPT_KIND,
    tags: [
      ['d', `${RECEIPT_D_PREFIX}${hash}`],
      ['client', 'daybook'],
      ['alt', 'Daybook Einladungs-Antwort'],
    ],
    content,
    created_at: Math.floor(Date.now() / 1000),
  };
}

/** Hash inside a receipt event, or null when the event is not ours. */
export function receiptIdOf(event: { kind: number; tags: string[][] }): string | null {
  if (event.kind !== RECEIPT_KIND) return null;
  const d = event.tags.find(([name]) => name === 'd')?.[1];
  if (!d?.startsWith(RECEIPT_D_PREFIX)) return null;
  const hash = d.slice(RECEIPT_D_PREFIX.length);
  return hash || null;
}

/** `kind:pubkey:d` address of a receipt — what a read-back or deletion points at. */
export function receiptAddress(pubkey: string, hash: string): string {
  return `${RECEIPT_KIND}:${pubkey}:${RECEIPT_D_PREFIX}${hash}`;
}

export interface ReceiptFetchOptions {
  signal?: AbortSignal;
  /** NIP-44 self-decrypt through the user's signer. */
  decrypt: (ciphertext: string) => Promise<string | null>;
}

/** One read page; relays cap a REQ below a full 30078 history. */
const RECEIPT_PAGE = 500;
/** Hard stop for the paging loop (same rule as the other history readers). */
const RECEIPT_MAX_PAGES = 40;

/**
 * All receipts of the account, paged past the relay limits. The kind is
 * shared with the task sync, so the pages carry tasks too — only the
 * `daybook-invite:` prefix is decrypted. Newest event per address wins; a
 * receipt that does not open drops itself, never the round.
 */
export async function fetchReceipts(
  nostr: NPool,
  pubkey: string,
  opts: ReceiptFetchOptions,
): Promise<Map<string, ReceiptRecord>> {
  const seen = new Set<string>();
  const candidates = new Map<string, NostrEvent>();
  let until: number | undefined;

  for (let page = 0; page < RECEIPT_MAX_PAGES; page += 1) {
    const batch = await nostr.query(
      [{ kinds: [RECEIPT_KIND], authors: [pubkey], limit: RECEIPT_PAGE, ...(until !== undefined ? { until } : {}) } as never],
      { signal: opts.signal },
    );
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      fresh += 1;
      const hash = receiptIdOf(ev);
      if (!hash) continue;
      const known = candidates.get(hash);
      if (!known || ev.created_at > known.created_at) candidates.set(hash, ev);
    }
    if (batch.length < RECEIPT_PAGE || !Number.isFinite(oldest)) break;
    if (fresh === 0) {
      if (until === oldest - 1) break;
      until = oldest - 1;
      continue;
    }
    until = oldest;
  }

  const receipts = new Map<string, ReceiptRecord>();
  for (const [hash, event] of candidates) {
    // A decrypt can reject AND throw synchronously (bad payload) — a single
    // unreadable event drops itself, never the round.
    let plaintext: string | null;
    try {
      plaintext = await opts.decrypt(event.content);
    } catch {
      plaintext = null;
    }
    if (!plaintext) continue;
    const decision = parseReceiptPayload(plaintext);
    if (!decision) continue;
    receipts.set(hash, { hash, ...decision });
  }
  return receipts;
}

export interface ReceiptPublishDeps {
  /** Signs and sends one draft (the outbox sits behind it). */
  publish: (draft: EventDraft) => Promise<{ outcome: 'sent' | 'queued' | 'local-only'; eventId?: string } | undefined>;
  /** Reads the receipt's own address back from the relays. */
  fetchAddress: () => Promise<NostrEvent[]>;
  /** Clock and sleep are injected, so retries are testable without waiting. */
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  verifyRounds?: number;
  onStep?: (step: { phase: 'publish' | 'verify' | 'confirmed' | 'unconfirmed'; attempt: number }) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Growing delay with spread, so two devices do not hit the relay in step. */
export function receiptDelayMs(attempt: number): number {
  const base = Math.min(receiptTiming.retryMaxMs, receiptTiming.retryBaseMs * 2 ** Math.max(0, attempt - 1));
  return base + Math.floor(Math.random() * Math.min(200, base));
}

export interface ReceiptPublishResult {
  confirmed: boolean;
  eventId?: string;
  attempts: number;
}

/**
 * Publishes one receipt until the relays really show it. `queued` counts as
 * failed HERE (the outbox copy is harmless, the address is the same) and a
 * `sent` the read-back cannot see is published again — an addressable write
 * can lose to a delete applied in the same second. Bounded: whatever is still
 * off after the attempts rides the outbox and the next sync re-checks.
 */
export async function publishReceiptConfirmed(
  draft: EventDraft,
  deps: ReceiptPublishDeps,
): Promise<ReceiptPublishResult> {
  const sleep = deps.sleep ?? defaultSleep;
  const attempts = deps.attempts ?? receiptTiming.attempts;
  const verifyRounds = deps.verifyRounds ?? receiptTiming.verifyRounds;
  let eventId: string | undefined;
  let tries = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    tries = attempt;
    deps.onStep?.({ phase: 'publish', attempt });
    try {
      const result = await deps.publish(draft);
      if (result?.eventId) eventId = result.eventId;
      if (result?.outcome === 'sent') {
        for (let round = 1; round <= verifyRounds; round += 1) {
          await sleep(receiptTiming.verifyDelayMs);
          deps.onStep?.({ phase: 'verify', attempt: round });
          const shown = await deps.fetchAddress().catch(() => [] as NostrEvent[]);
          if (shown.length > 0) {
            deps.onStep?.({ phase: 'confirmed', attempt });
            return { confirmed: true, eventId, attempts: tries };
          }
        }
        // Sent but invisible: fall through and publish again.
      }
    } catch {
      // Rejected/offline: back off below.
    }
    if (attempt < attempts) await sleep(receiptDelayMs(attempt));
  }

  deps.onStep?.({ phase: 'unconfirmed', attempt: tries });
  return { confirmed: false, eventId, attempts: tries };
}
