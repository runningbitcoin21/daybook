// Receipts: invitation decisions (accepted/declined) persisted on the relays,
// encrypted to the own pubkey — so a decision taken on one device holds on
// every device and every fresh login. Tests run red-first for round 33.
import { describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type EventTemplate } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import {
  RECEIPT_D_PREFIX,
  RECEIPT_KIND,
  fetchReceipts,
  parseReceiptPayload,
  publishReceiptConfirmed,
  receiptDraft,
  receiptIdOf,
  receiptKeyOf,
  receiptPayload,
} from '@/lib/nostr/receipts';

const SK = generateSecretKey();
const PUB = getPublicKey(SK);

function selfEncrypt(plaintext: string): string {
  return nip44.encrypt(plaintext, nip44.getConversationKey(SK, PUB));
}

function selfDecrypt(ciphertext: string): Promise<string | null> {
  return Promise.resolve(nip44.decrypt(ciphertext, nip44.getConversationKey(SK, PUB))).catch(() => null);
}

/** Signs a receipt event exactly as the app transport would. */
function signedReceipt(wrapId: string, decision: 'accepted' | 'declined', createdAt: number): Promise<NostrEvent> {
  return receiptKeyOf(wrapId).then((suffix) =>
    finalizeEvent(
      {
        ...receiptDraft(suffix, selfEncrypt(receiptPayload({ decision, calendar: 'cal-1', wrap: wrapId, decidedAt: 1_700_000_000_000 }))),
        created_at: createdAt,
      } as EventTemplate,
      SK,
    ),
  );
}

describe('receiptKeyOf', () => {
  it('is a stable 64-hex hash of the wrap id', async () => {
    const a = await receiptKeyOf('a'.repeat(64));
    const b = await receiptKeyOf('a'.repeat(64));
    const other = await receiptKeyOf('b'.repeat(64));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(other);
  });
});

describe('payload', () => {
  it('round-trips a decision', async () => {
    const plaintext = receiptPayload({ decision: 'declined', calendar: 'cal-9', wrap: 'w'.repeat(64), decidedAt: 123 });
    expect(parseReceiptPayload(plaintext)).toEqual({ decision: 'declined', calendar: 'cal-9', wrap: 'w'.repeat(64), decidedAt: 123 });
  });

  it.each([
    'not json at all',
    '{"v":1}',
    '{"v":1,"decision":"maybe","calendar":"cal-1"}',
    '{"v":1,"decision":"accepted"}',
    '{"v":1,"decision":"declined","calendar":""}',
  ])('rejects garbage: %s', (input) => {
    expect(parseReceiptPayload(input)).toBeNull();
  });
});

describe('receiptDraft / receiptIdOf', () => {
  it('builds an addressable 30078 event with the daybook-invite prefix', () => {
    const draft = receiptDraft('f'.repeat(64), 'ciphertext');
    expect(draft.kind).toBe(RECEIPT_KIND);
    expect(draft.tags.find(([n]) => n === 'd')?.[1]).toBe(`${RECEIPT_D_PREFIX}${'f'.repeat(64)}`);
    expect(draft.tags.find(([n]) => n === 'client')?.[1]).toBe('daybook');
    expect(draft.tags.some(([n]) => n === 'alt')).toBe(true);
    expect(receiptIdOf(draft)).toBe('f'.repeat(64));
  });

  it('ignores other 30078 residents and other kinds', () => {
    expect(receiptIdOf({ kind: RECEIPT_KIND, tags: [['d', 'daybook-task:1']] })).toBeNull();
    expect(receiptIdOf({ kind: 31922, tags: [['d', `${RECEIPT_D_PREFIX}abc`]] })).toBeNull();
  });
});

describe('fetchReceipts', () => {
  it('returns only our receipts, decrypted, newest per address', async () => {
    const wrapA = '1'.repeat(64);
    const wrapB = '2'.repeat(64);
    const oldA = await signedReceipt(wrapA, 'declined', 1_700_000_000);
    const newA = await signedReceipt(wrapA, 'accepted', 1_700_001_000);
    const b = await signedReceipt(wrapB, 'declined', 1_700_000_500);
    const taskish = finalizeEvent(
      { kind: RECEIPT_KIND, tags: [['d', 'daybook-task:9']], content: selfEncrypt('{}'), created_at: 1_700_000_100 } as EventTemplate,
      SK,
    );
    const garbage = finalizeEvent(
      { kind: RECEIPT_KIND, tags: [['d', `${RECEIPT_D_PREFIX}${'9'.repeat(64)}`]], content: 'unreadable', created_at: 1_700_000_200 } as EventTemplate,
      SK,
    );
    const nostr = {
      query: vi.fn(async () => [oldA, newA, b, taskish, garbage]),
    };
    const receipts = await fetchReceipts(nostr as never, PUB, { decrypt: selfDecrypt });
    const keyA = await receiptKeyOf(wrapA);
    const keyB = await receiptKeyOf(wrapB);
    expect([...receipts.keys()].sort()).toEqual([keyA, keyB].sort());
    // Newest version of the same address wins.
    expect(receipts.get(keyA)?.decision).toBe('accepted');
    expect(receipts.get(keyB)?.decision).toBe('declined');
    expect(receipts.get(keyB)?.calendar).toBe('cal-1');
  });

  it('pages with until until a short page ends the loop', async () => {
    const calls: Record<string, unknown>[] = [];
    // A full first page (undecryptable is fine — paging mechanics only), then nothing.
    const page = Array.from({ length: 500 }, (_, i) => ({
      id: `ev-${i}`,
      kind: RECEIPT_KIND,
      pubkey: PUB,
      created_at: 1_700_000_000 - i,
      tags: [['d', `${RECEIPT_D_PREFIX}${String(i).padStart(4, '0')}`]],
      content: 'x',
      sig: '',
    })) as unknown as NostrEvent[];
    const nostr = {
      query: vi.fn(async (filters: Record<string, unknown>[]) => {
        calls.push(filters[0]);
        return calls.length === 1 ? page : [];
      }),
    };
    const receipts = await fetchReceipts(nostr as never, PUB, { decrypt: selfDecrypt });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls[1]?.until).toBeTypeOf('number');
    expect(receipts.size).toBe(0);
  });
});

describe('publishReceiptConfirmed', () => {
  const draft = receiptDraft('a'.repeat(64), 'ciphertext');
  const sleep = () => Promise.resolve();

  it('confirms when the read-back shows the receipt', async () => {
    const publish = vi.fn(async () => ({ outcome: 'sent' as const, eventId: 'id-1' }));
    const fetchAddress = vi.fn(async () => [{ id: 'id-1' } as NostrEvent]);
    const result = await publishReceiptConfirmed(draft, { publish, fetchAddress, sleep });
    expect(result.confirmed).toBe(true);
    expect(result.eventId).toBe('id-1');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('retries a queued publish with backoff until one is sent', async () => {
    const outcomes = [
      { outcome: 'queued' as const },
      { outcome: 'queued' as const },
      { outcome: 'sent' as const, eventId: 'id-2' },
    ];
    const publish = vi.fn(async () => outcomes.shift() ?? { outcome: 'queued' as const });
    const fetchAddress = vi.fn(async () => [{ id: 'id-2' } as NostrEvent]);
    const result = await publishReceiptConfirmed(draft, { publish, fetchAddress, sleep });
    expect(result.confirmed).toBe(true);
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('re-sends when a sent receipt stays invisible on the relays', async () => {
    const publish = vi.fn(async () => ({ outcome: 'sent' as const, eventId: 'id-3' }));
    let reads = 0;
    const fetchAddress = vi.fn(async () => {
      reads += 1;
      // Visible only once the second publish round reads back.
      return reads > 2 ? ([{ id: 'id-3' }] as NostrEvent[]) : [];
    });
    const result = await publishReceiptConfirmed(draft, { publish, fetchAddress, sleep, attempts: 3, verifyRounds: 2 });
    expect(result.confirmed).toBe(true);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('gives up bounded when nothing confirms', async () => {
    const publish = vi.fn(async () => ({ outcome: 'sent' as const, eventId: 'id-4' }));
    const fetchAddress = vi.fn(async () => [] as NostrEvent[]);
    const result = await publishReceiptConfirmed(draft, { publish, fetchAddress, sleep, attempts: 2, verifyRounds: 2 });
    expect(result.confirmed).toBe(false);
    expect(result.attempts).toBe(2);
    expect(publish).toHaveBeenCalledTimes(2);
  });
});
