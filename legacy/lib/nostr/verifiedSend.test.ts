// Verified send: "abgeschickt" ist erst "angekommen", wenn der Relay das
// Event zurueckzeigt.
//
// Runde 36 (FIX A): der Feldbefund — Kalender-Zeilen vom 4./6.11. erreichten
// die Relays, die zugehoerigen Termine und Einladungs-Wraps desselben Tages
// kamen nirgends an, und keinem Geraet ist es aufgefallen. `pool.event`
// loest beim ersten OK auf; ob der Relay das Event wirklich haelt, sieht
// keiner. Dieses Modul schickt, liest zurueck und meldet erst "sichtbar",
// wenn ein bestaetigender Relay das Event (oder eine neuere Fassung derselben
// Adresse) auch wirklich ausliefert.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import * as db from '../db';
import {
  publishVerified,
  verifiedRetryDelayMs,
  verifiedSendTiming,
  visibilityFilter,
  isVisible,
  type VerifiedSendDeps,
} from './verifiedSend';
import { flushOutbox, pendingEntries, publishDraft, setSender } from './publish';
import type { PublishReport } from './relayReport';

const SK = generateSecretKey();
const PUBKEY = getPublicKey(SK);

function signed(kind: number, tags: string[][], created = 1732000000): NostrEvent {
  return finalizeEvent({ kind, tags, content: 'x', created_at: created }, SK);
}

function reportOf(overrides: Partial<PublishReport>): PublishReport {
  return {
    status: 'confirmed',
    outcomes: [],
    confirmedRelays: ['wss://a'],
    rejectedRelays: [],
    timedOutRelays: [],
    quorumMet: true,
    summary: '1/1 Relays bestätigt',
    ...overrides,
  };
}

/** Deps-Bausatz: publish zaehlt mit, readBack bedient aus einem Speicher. */
function harness(store: Map<string, NostrEvent[]>, opts: { failSends?: boolean } = {}) {
  const publishes: number[] = [];
  const steps: string[] = [];
  const sleeps: number[] = [];
  const deps: VerifiedSendDeps = {
    publish: async () => {
      publishes.push(publishes.length + 1);
      if (opts.failSends) return reportOf({ status: 'failed', confirmedRelays: [], summary: '0/1 Relays bestätigt', quorumMet: false });
      return reportOf({});
    },
    readBack: async (report, filters) => {
      const filter = filters[0];
      const key = JSON.stringify(filter);
      const events = store.get(key) ?? [];
      return report.confirmedRelays.map((url) => ({ url, events }));
    },
    sleep: async (ms) => { sleeps.push(ms); },
    onStep: (step) => steps.push(`${step.phase}:${step.attempt}${step.round ? `.${step.round}` : ''}`),
  };
  return { deps, publishes, steps, sleeps };
}

beforeEach(() => {
  verifiedSendTiming.attempts = 2;
  verifiedSendTiming.verifyRounds = 2;
  verifiedSendTiming.verifyDelayMs = 1;
  verifiedSendTiming.retryBaseMs = 10;
  verifiedSendTiming.retryMaxMs = 40;
});

afterEach(() => {
  setSender(null);
  vi.restoreAllMocks();
});

describe('visibilityFilter', () => {
  it('adressierbare Events werden ueber ihre Adresse gelesen (kind, autor, d)', () => {
    const event = signed(31922, [['d', 'cal|x#2026-11-02']]);
    expect(visibilityFilter(event)).toEqual([{ kinds: [31922], authors: [PUBKEY], '#d': ['cal|x#2026-11-02'], limit: 1 }]);
  });

  it('regulaere Events (kind 5, 1059) werden per id gelesen', () => {
    const del = signed(5, [['e', 'abc']]);
    expect(visibilityFilter(del)).toEqual([{ ids: [del.id] }]);
    const wrap = signed(1059, [['p', 'irgendwer']]);
    expect(visibilityFilter(wrap)).toEqual([{ ids: [wrap.id] }]);
  });
});

describe('isVisible', () => {
  const event = signed(31922, [['d', 'cal|x#2026-11-02']], 1000);

  it('die eigene Fassung an der Adresse zaehlt', () => {
    expect(isVisible(event, [{ ...event, id: 'andere-id', created_at: 1000 }])).toBe(true);
  });

  it('eine neuere Fassung an der Adresse zaehlt (anderes Geraet war schneller)', () => {
    expect(isVisible(event, [{ ...event, id: 'andere-id', created_at: 1005 }])).toBe(true);
  });

  it('eine aeltere Fassung an der Adresse zaehlt NICHT — unser Event fehlt', () => {
    expect(isVisible(event, [{ ...event, id: 'andere-id', created_at: 990 }])).toBe(false);
  });

  it('regulaere Events brauchen ihre eigene id', () => {
    const del = signed(5, []);
    expect(isVisible(del, [del])).toBe(true);
    expect(isVisible(del, [{ ...del, id: 'fremd' }])).toBe(false);
  });
});

describe('publishVerified', () => {
  it('bestaetigt, wenn der Relay das Event zurueckzeigt', async () => {
    const event = signed(31922, [['d', 'cal|x#1']]);
    const store = new Map([[JSON.stringify(visibilityFilter(event)[0]), [event]]]);
    const { deps, publishes, steps } = harness(store);
    const result = await publishVerified(event, deps);
    expect(result.visible).toBe(true);
    expect(result.visibleOn).toBe('wss://a');
    expect(result.attempts).toBe(1);
    expect(publishes).toHaveLength(1);
    expect(steps).toContain('confirmed:1.1');
  });

  it('UNBESTAETIGT, wenn der Relay OK sagt, das Event aber nie ausliefert', async () => {
    const event = signed(31922, [['d', 'cal|x#2']]);
    const { deps, publishes, steps } = harness(new Map());
    const result = await publishVerified(event, deps);
    expect(result.visible).toBe(false);
    // Jeder Versuch wird neu gesendet und jede Lesegrunde gezaehlt.
    expect(publishes).toHaveLength(2);
    expect(steps.filter((s) => s.startsWith('verify:')).length).toBeGreaterThanOrEqual(4);
    expect(steps).toContain('unconfirmed:2');
  });

  it('die zweite Lesegrunde schafft es noch', async () => {
    const event = signed(31922, [['d', 'cal|x#3']]);
    let rounds = 0;
    const deps: VerifiedSendDeps = {
      publish: async () => reportOf({}),
      readBack: async (report) => {
        rounds += 1;
        const events = rounds >= 2 ? [event] : [];
        return report.confirmedRelays.map((url) => ({ url, events }));
      },
    };
    const result = await publishVerified(event, deps);
    expect(result.visible).toBe(true);
    expect(result.attempts).toBe(1);
    expect(rounds).toBe(2);
  });

  it('gescheiterte Sends werden mit Backoff wiederholt, ohne Lesegrunde', async () => {
    const event = signed(31922, [['d', 'cal|x#4']]);
    const { deps, publishes, steps, sleeps } = harness(new Map(), { failSends: true });
    const result = await publishVerified(event, deps);
    expect(result.visible).toBe(false);
    expect(publishes).toHaveLength(2);
    expect(steps.filter((s) => s.startsWith('verify:'))).toHaveLength(0);
    expect(sleeps.length).toBeGreaterThanOrEqual(1); // Backoff zwischen den Versuchen
  });

  it('sichtbar auf dem zweiten Relay: visibleOn nennt ihn', async () => {
    const event = signed(31922, [['d', 'cal|x#5']]);
    const deps: VerifiedSendDeps = {
      publish: async () => reportOf({ confirmedRelays: ['wss://a', 'wss://b'] }),
      readBack: async (report) =>
        report.confirmedRelays.map((url) => ({ url, events: url === 'wss://b' ? [event] : [] })),
    };
    const result = await publishVerified(event, deps);
    expect(result.visible).toBe(true);
    expect(result.visibleOn).toBe('wss://b');
  });
});

describe('verifiedRetryDelayMs', () => {
  it('waechst und kapiert', () => {
    expect(verifiedRetryDelayMs(1)).toBeGreaterThanOrEqual(10);
    expect(verifiedRetryDelayMs(2)).toBeGreaterThanOrEqual(20);
    expect(verifiedRetryDelayMs(9)).toBeLessThanOrEqual(40 + 40);
  });
});

describe('Integration: Sender mit Ruecklesen — publishDraft und Outbox', () => {
  it('ein OK ohne Ruecksicht landet in der Outbox ("Aenderungen warten")', async () => {
    for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
    // Genau der Sender aus useSyncEngine: signen, senden, zuruecklesen, sonst werfen.
    setSender(async (draft) => {
      const ev = finalizeEvent(draft, SK);
      const result = await publishVerified(ev, {
        publish: async () => reportOf({}),
        readBack: async (report) => report.confirmedRelays.map((url) => ({ url, events: [] })),
      });
      if (!result.visible) throw new Error('nicht bestätigt');
      return ev.id;
    });
    const result = await publishDraft({ kind: 31922, tags: [['d', 'cal|x#6']], content: 'x', created_at: 1 });
    expect(result.outcome).toBe('queued');
    expect(await pendingEntries()).toHaveLength(1);
  });

  it('nach der Bestaetigung ist die Warteschlange leer', async () => {
    for (const entry of await db.loadOutbox()) await db.deleteOutboxEntry(entry.id);
    let calls = 0;
    setSender(async (draft) => {
      calls += 1;
      const ev = finalizeEvent(draft, SK);
      const result = await publishVerified(ev, {
        publish: async () => reportOf({}),
        readBack: async (report) => {
          // Erster Aufruf (publishDraft): Relay zeigt nichts.
          // Ab dem zweiten (flushOutbox): Relay dient.
          const events = calls >= 2 ? [ev] : [];
          return report.confirmedRelays.map((url) => ({ url, events }));
        },
      });
      if (!result.visible) throw new Error('nicht bestätigt');
      return ev.id;
    });
    // Erste Runde: Relay zeigt nichts → wartet in der Outbox.
    await publishDraft({ kind: 31922, tags: [['d', 'cal|x#7']], content: 'x', created_at: 2 });
    expect(await pendingEntries()).toHaveLength(1);
    // Der Relay dient jetzt — der naechste Versuch bestaetigt und leert die Queue.
    const flushed = await flushOutbox();
    expect(flushed?.sent).toBe(1);
    expect(await pendingEntries()).toHaveLength(0);
  });
});
