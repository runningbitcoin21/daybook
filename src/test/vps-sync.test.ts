// Runde 39: Der VPS-Sync-Client. Die Merge-Semantik ist der Kern — sie
// entscheidet, ob Daten verlieren oder Duplikate entstehen. Der Test hält
// fest: LWW je Datensatz, Tombstones löschen lokal, unentschlüsselbare
// Datensätze überspringen (nie die lokale Zeile zerstören), und der Token
// ist ein signiertes kind-27235-Event mit dem sync-Scope.
import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  mergeServerRecords,
  vpsAuthToken,
  type VpsRecord,
} from '@/lib/vpsSync';

interface Row {
  id: string;
  updatedAt: number;
  title: string;
}

function serverRecord(id: string, updatedAt: number, title: string, deleted = false): VpsRecord {
  return { id, ref: 'cal-1', ct: `ct-${title}`, updatedAt, ...(deleted ? { deleted: true } : {}) };
}

function decode(record: VpsRecord): Row | null {
  if (record.ct === 'undecryptable') return null;
  return { id: record.id, updatedAt: record.updatedAt, title: record.ct.replace('ct-', '') };
}

describe('mergeServerRecords: Last-Writer-Wins', () => {
  it('Neue Server-Zeilen werden übernommen', () => {
    const out = mergeServerRecords([serverRecord('e1', 100, 'Server')], [], decode);
    expect(out.upserts).toEqual([{ id: 'e1', updatedAt: 100, title: 'Server' }]);
    expect(out.deletions).toEqual([]);
  });

  it('Der Server gewinnt nur bei streng neuerer updatedAt', () => {
    const local: Row[] = [{ id: 'e1', updatedAt: 500, title: 'Lokal' }];
    const out = mergeServerRecords([serverRecord('e1', 400, 'Alt')], local, decode);
    expect(out.upserts).toEqual([]); // lokal gewinnt
    const out2 = mergeServerRecords([serverRecord('e1', 600, 'Neu')], local, decode);
    expect(out2.upserts).toEqual([{ id: 'e1', updatedAt: 600, title: 'Neu' }]);
  });

  it('Gleiche updatedAt: die lokale Zeile bleibt (kein Ping-Pong)', () => {
    const local: Row[] = [{ id: 'e1', updatedAt: 500, title: 'Lokal' }];
    const out = mergeServerRecords([serverRecord('e1', 500, 'Server')], local, decode);
    expect(out.upserts).toEqual([]);
  });

  it('Tombstones löschen nur lokal vorhandene Zeilen', () => {
    const local: Row[] = [
      { id: 'e1', updatedAt: 100, title: 'Weg damit' },
      { id: 'e2', updatedAt: 100, title: 'Bleibt' },
    ];
    const out = mergeServerRecords([serverRecord('e1', 200, 'x', true)], local, decode);
    expect(out.deletions).toEqual(['e1']);
    expect(out.upserts).toEqual([]);
  });

  it('Unentschlüsselbare Datensätze überspringen — die lokale Zeile überlebt', () => {
    const local: Row[] = [{ id: 'e1', updatedAt: 100, title: 'Lokal' }];
    const out = mergeServerRecords(
      [
        { id: 'e1', ref: 'cal-1', ct: 'undecryptable', updatedAt: 900 },
        serverRecord('e9', 900, 'y'),
      ],
      local,
      (record) => (record.ct === 'undecryptable' ? null : decode(record)),
    );
    // e1's neueres, unlesbares Server-Format überspringt (lokal bleibt);
    // e9 ist mit 'ct-...' lesbar und kommt als Upsert durch.
    expect(out.deletions).toEqual([]);
    expect(out.upserts).toEqual([{ id: 'e9', updatedAt: 900, title: 'y' }]);
  });

  it('Leere/fehlende Server-Listen ändern nichts', () => {
    expect(mergeServerRecords(undefined, [], decode)).toEqual({ upserts: [], deletions: [] });
    expect(mergeServerRecords([], [{ id: 'e1', updatedAt: 1, title: 'x' }], decode)).toEqual({ upserts: [], deletions: [] });
  });
});

describe('vpsAuthToken', () => {
  it('Ist ein Nostr-Token über einem signierten kind-27235-Event mit sync-Scope', async () => {
    const sk = generateSecretKey();
    const signer = {
      getPublicKey: async () => getPublicKey(sk),
      signEvent: async (draft: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(draft, sk),
    } as never;
    const token = await vpsAuthToken(signer);
    expect(token.startsWith('Nostr ')).toBe(true);
    const json = JSON.parse(atob(token.slice(6).replace(/-/g, '+').replace(/_/g, '/')));
    expect(json.kind).toBe(27235);
    expect(json.tags).toContainEqual(['u', 'sync']);
    expect(json.pubkey).toBe(getPublicKey(sk));
    expect(json.sig).toBeTruthy();
  });
});
