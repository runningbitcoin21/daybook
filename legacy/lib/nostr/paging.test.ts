import { describe, it, expect } from 'vitest';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { queryAllHistory, HISTORY_PAGE } from './paging';

function event(id: number, createdAt: number): NostrEvent {
  return {
    id: `e${id}`,
    pubkey: 'pk',
    created_at: createdAt,
    kind: 31923,
    tags: [],
    content: '',
    sig: 'sig',
  };
}

/**
 * Fake-Relay: haelt die Events, sortiert neueste zuerst, beachtet `limit`
 * und `until` — wie ein echter Relay. `honourUntil=false` simuliert einen
 * Relay, der `until` ignoriert (darf die Schleife nicht endlos machen).
 */
function poolOf(events: NostrEvent[], opts: { honourUntil?: boolean } = {}): NPool & { calls: number } {
  const honourUntil = opts.honourUntil ?? true;
  const fake = {
    calls: 0,
    async query(filters: unknown): Promise<NostrEvent[]> {
      fake.calls += 1;
      const f = (Array.isArray(filters) ? filters[0] : filters) as {
        limit?: number;
        until?: number;
      };
      const sorted = [...events].sort((a, b) => b.created_at - a.created_at);
      const limited = honourUntil && typeof f.until === 'number'
        ? sorted.filter((e) => e.created_at <= f.until!)
        : sorted;
      return limited.slice(0, f.limit ?? 500);
    },
  };
  return fake as unknown as NPool & { calls: number };
}

describe('queryAllHistory', () => {
  it('liest mehr als eine Relay-Seite vollstaendig', async () => {
    const events = Array.from({ length: 1200 }, (_, i) => event(i, 10_000 - i));
    const pool = poolOf(events);

    const found = await queryAllHistory(pool, { kinds: [31923], authors: ['pk'] });

    expect(found).toHaveLength(1200);
    // 1200 Eintraege à 500 pro Seite brauchen drei Anlaeufe.
    expect(pool.calls).toBe(3);
  });

  it('beendet sich bei einer unvollstaendigen Seite', async () => {
    const events = Array.from({ length: 120 }, (_, i) => event(i, 10_000 - i));
    const pool = poolOf(events);

    const found = await queryAllHistory(pool, { kinds: [31923], authors: ['pk'] });

    expect(found).toHaveLength(120);
    expect(pool.calls).toBe(1);
  });

  it('entfernt Duplikate ueber Seitengrenzen', async () => {
    // Dieselbe Id taucht zweimal auf (z. B. weil der Relay sie auf beiden
    // Seiten liefert) — sie darf nur einmal im Ergebnis stehen.
    const events = [
      ...Array.from({ length: HISTORY_PAGE }, (_, i) => event(i, 10_000 - i)),
      event(0, 10_000),
    ];
    const pool = poolOf(events);

    const found = await queryAllHistory(pool, { kinds: [31923], authors: ['pk'] });

    expect(found.length).toBe(HISTORY_PAGE);
    expect(new Set(found.map((e) => e.id)).size).toBe(found.length);
  });

  it('haengt nicht, wenn der Relay `until` ignoriert', async () => {
    const events = Array.from({ length: HISTORY_PAGE }, (_, i) => event(i, 10_000 - i));
    const pool = poolOf(events, { honourUntil: false });

    const found = await queryAllHistory(pool, { kinds: [31923], authors: ['pk'] });

    expect(found).toHaveLength(HISTORY_PAGE);
    // Eine volle Seite ohne neue Treffer: ein zweiter Versuch, dann Abbruch.
    expect(pool.calls).toBeLessThanOrEqual(3);
  });

  it('liefert bei leerem Relay nichts', async () => {
    const pool = poolOf([]);
    const found = await queryAllHistory(pool, { kinds: [31923], authors: ['pk'] });
    expect(found).toHaveLength(0);
    expect(pool.calls).toBe(1);
  });
});
