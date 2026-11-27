import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, utils } from 'nostr-tools';
import * as db from '../db';
import { generateCalendarKey } from './nip44';
import { CALENDAR_KIND, calendarToNip52, eventToNip52, type EventDraft } from './nip52';
import {
  flushOutbox,
  hasSender,
  pendingEntries,
  publishDraft,
  retryOutboxNow,
  setSender,
  subscribe,
} from './publish';

const SK = generateSecretKey();
const PUBKEY = getPublicKey(SK);
const KEY = generateCalendarKey();

/** Relay stand-in: signs the draft for real, so ids/signatures are checked. */
function signerRecorder() {
  const seen: string[] = [];
  const sender = vi.fn(async (draft: EventDraft) => {
    const event = finalizeEvent(draft, SK);
    seen.push(event.id);
    return event.id;
  });
  return { sender, seen };
}

async function clearOutbox() {
  for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
}

beforeEach(clearOutbox);
afterEach(() => {
  setSender(null);
  vi.restoreAllMocks();
});

describe('publishDraft', () => {
  it('stays local-only while logged out and does not queue', async () => {
    expect(hasSender()).toBe(false);
    const result = await publishDraft({ kind: 1, tags: [], content: '', created_at: 1 });
    expect(result.outcome).toBe('local-only');
    expect(await pendingEntries()).toHaveLength(0);
  });

  it('sends through the installed sender and reports the event id', async () => {
    const { sender } = signerRecorder();
    setSender(sender);
    const draft = eventToNip52(
      {
        id: 'evt-1',
        calendarId: 'cal-privat',
        title: 'Zahnarzt',
        date: '2026-11-02',
        startTime: '09:00',
        endTime: null,
        allDay: false,
        category: '',
        location: '',
        notes: '',
        createdAt: 1,
        updatedAt: 1,
      },
      KEY,
      PUBKEY,
    );
    const result = await publishDraft(draft);
    expect(result.outcome).toBe('sent');
    expect(result.eventId).toMatch(/^[0-9a-f]{64}$/);
    expect(sender).toHaveBeenCalledTimes(1);
  });

  it('queues the draft when the relay rejects, and retries it later', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('relay weg'));
    setSender(failing);
    const draft: EventDraft = { kind: 1, tags: [], content: 'cipher', created_at: 1 };
    expect((await publishDraft(draft)).outcome).toBe('queued');

    const queued = await pendingEntries();
    expect(queued).toHaveLength(1);
    expect(queued[0].content).toBe('cipher');

    // The entry is due at once, so one more flush retries it — then the
    // backoff holds until retryNow/20 s passed.
    await flushOutbox();
    expect(failing).toHaveBeenCalledTimes(2);
    await flushOutbox();
    expect(failing).toHaveBeenCalledTimes(2);

    await retryOutboxNow();
    const { sender } = signerRecorder();
    setSender(sender);
    const result = await flushOutbox();
    expect(result?.sent).toBe(1);
    expect(await pendingEntries()).toHaveLength(0);
  });

  it('notifies subscribers about queue changes', async () => {
    setSender(vi.fn().mockRejectedValue(new Error('offline')));
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);
    await publishDraft({ kind: 1, tags: [], content: '', created_at: 1 });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    await clearOutbox();
  });

  it('does not flush anything while logged out', async () => {
    await publishDraft({ kind: 1, tags: [], content: '', created_at: 1 });
    expect(await flushOutbox()).toBeNull();
  });
});

describe('kind 31924 calendar publish', () => {
  it('publishes a signed, addressable, encrypted calendar event to the sender', async () => {
    const received: unknown[] = [];
    setSender(async (draft) => {
      const event = finalizeEvent(draft, SK);
      received.push(event);
      const back = utils.hexToBytes(KEY);
      // The body must be NIP-44 ciphertext for the calendar key.
      const { nip44 } = await import('nostr-tools');
      const conversation = nip44.getConversationKey(back, getPublicKey(back));
      // The name lives in the box; the tags carry no title any more.
      expect(JSON.parse(nip44.decrypt(event.content, conversation))).toEqual({
        v: 2,
        name: 'Familie',
      });
      expect(event.tags.some(([n]) => n === 'title')).toBe(false);
      return event.id;
    });

    const draft = calendarToNip52(
      {
        id: 'cal-1',
        name: 'Familie',
        color: 'sky',
        shared: false,
        sharedWith: [],
        visible: true,
        createdAt: 1,
        updatedAt: 1,
      },
      KEY,
      PUBKEY,
    );
    const result = await publishDraft(draft);
    expect(result.outcome).toBe('sent');
    expect(received).toHaveLength(1);
    const event = received[0] as { kind: number; tags: string[][]; pubkey: string };
    expect(event.kind).toBe(CALENDAR_KIND);
    expect(event.tags).toContainEqual(['d', 'cal-1']);
    expect(event.pubkey).toBe(PUBKEY);
  });
});
