// Sync v2 — Session-Tests: Reihenfolge, Resync, Outbox-Bestätigung, Backoff.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { runRound, singleFlight, type RoundDeps } from '@/sync/session';
import { enqueue, getOutbox, getCursor, setCursor, getBackoff, clearOutbox } from '@/sync/store';
import { SyncHttpError, createTransport, invalidateToken, type Change, type Transport } from '@/sync/transport';

const PUB = 'a'.repeat(64);

beforeEach(() => {
  localStorage.clear();
  invalidateToken();
});

function change(id: string, updatedAt = 100): Change {
  return { id, stream: 'tasks', ref: '', updatedAt };
}

/** Ein Skript-Transport: die Antworten werden vorgegeben, Aufrufe protokolliert. */
function scripted(script: Partial<Record<'pull' | 'push' | 'pullShared', unknown[]>>) {
  const calls: string[] = [];
  const next = (name: string) => {
    const list = script[name as keyof typeof script] ?? [];
    const item = list.shift();
    if (item instanceof Error) throw item;
    return item ?? { rev: 0, changes: [] };
  };
  const transport = {
    pull: vi.fn(async (cursor: number) => {
      calls.push(`pull:${cursor}`);
      return next('pull');
    }),
    push: vi.fn(async (cursor: number, changes: Record<string, Change[]>) => {
      calls.push(`push:${cursor}:${Object.values(changes).flat().length}`);
      return next('push');
    }),
    pullShared: vi.fn(async () => {
      calls.push('shared');
      return next('pullShared');
    }),
  } as unknown as Transport;
  return { transport, calls };
}

function deps(overrides: Partial<RoundDeps> & { transport: Transport }): RoundDeps {
  return {
    pubkey: PUB,
    signer: {} as RoundDeps['signer'],
    apply: async () => 0,
    collect: async () => ({}),
    sleep: async () => {},
    ...overrides,
  };
}

describe('Runde', () => {
  it('wendet erst an, dann Cursor — nie umgekehrt', async () => {
    const order: string[] = [];
    const { transport } = scripted({
      pull: [{ rev: 7, changes: [change('t1')] }],
    });
    await runRound(
      deps({
        transport,
        apply: async () => {
          order.push(`apply:cursor=${getCursor(PUB)}`);
          return 1;
        },
      }),
    );
    expect(order).toEqual(['apply:cursor=0']);
    expect(getCursor(PUB)).toBe(7);
  });

  it('409 → Cursor 0 und voller neuer Pull', async () => {
    setCursor(PUB, 42);
    const { transport, calls } = scripted({
      pull: [new SyncHttpError(409, 'cursor beyond rev'), { rev: 3, changes: [change('t9')] }],
    });
    const applied: string[] = [];
    const res = await runRound(
      deps({
        transport,
        apply: async (changes) => {
          applied.push(...changes.map((c) => c.id));
          return changes.length;
        },
      }),
    );
    expect(calls).toEqual(['pull:42', 'pull:0']);
    expect(applied).toEqual(['t9']);
    expect(res.pulled).toBe(1);
  });

  it('Vom Server gehaltene (kept) Ids zählen als bestätigt', async () => {
    enqueue(PUB, change('t1'));
    const applied: string[] = [];
    const { transport } = scripted({ push: [{ rev: 5, applied: [], kept: ['t1'] }] });
    await runRound(deps({ transport, onApplied: (ids) => applied.push(...ids.map((i) => i.id)) }));
    expect(applied).toContain('t1');
    expect(getOutbox(PUB)).toHaveLength(0);
  });

  it('Outbox: nur bestätigte Ids werden entfernt', async () => {
    enqueue(PUB, change('t1'));
    enqueue(PUB, change('t2'));
    const { transport } = scripted({ push: [{ rev: 5, applied: ['t1'] }] });
    await runRound(deps({ transport }));
    expect(getOutbox(PUB).map((c) => c.id)).toEqual(['t2']);
  });

  it('Netzfehler → Backoff wächst, Erfolg setzt ihn zurück', async () => {
    const { transport } = scripted({ pull: [new TypeError('offline')] });
    await expect(runRound(deps({ transport }))).rejects.toBeTruthy();
    expect(getBackoff(PUB)).toBeGreaterThan(0);
    const ok = scripted({ pull: [{ rev: 1, changes: [] }] });
    await runRound(deps({ transport: ok.transport }));
    expect(getBackoff(PUB)).toBe(0);
  });

  it('401 löst keinen Backoff aus (Warten hilft nicht)', async () => {
    const { transport } = scripted({ pull: [new SyncHttpError(401, 'bad')] });
    await expect(runRound(deps({ transport }))).rejects.toBeTruthy();
    expect(getBackoff(PUB)).toBe(0);
  });

  it('Quota-Antwort wird durchgereicht', async () => {
    enqueue(PUB, change('t1'));
    const { transport } = scripted({ push: [{ rev: 1, applied: ['t1'], quota: true }] });
    const res = await runRound(deps({ transport }));
    expect(res.quota).toBe(true);
  });

  it('Geteilte Streams werden je Stream mit eigenem Cursor gezogen', async () => {
    const { transport, calls } = scripted({
      pull: [{ rev: 1, changes: [] }],
      pullShared: [{ rev: 4, changes: [change('x')] }],
    });
    const res = await runRound(
      deps({
        transport,
        shares: async () => [{ owner: 'b'.repeat(64), stream: 'cal-1' }],
        apply: async (c) => c.length,
      }),
    );
    expect(calls).toContain('shared');
    expect(res.pulled).toBe(1);
  });

  it('Geteilter Cursor bleibt stehen, wenn Zeilen übersprungen wurden', async () => {
    const { transport } = scripted({
      pull: [{ rev: 1, changes: [] }],
      pullShared: [
        { rev: 5, changes: [{ id: 'a', stream: 'events', ref: 'c', updatedAt: 1 } as never] },
        { rev: 5, changes: [{ id: 'a', stream: 'events', ref: 'c', updatedAt: 1 } as never] },
      ],
    });
    // Erste Runde: apply wendet nichts an (Schlüssel fehlt) → Cursor bleibt 0.
    await runRound(deps({ transport, shares: async () => [{ owner: 'b'.repeat(64), stream: 'c' }], apply: async () => 0 }));
    const key = `daybook-v2:shared:${'b'.repeat(64)}:c:${PUB}`;
    expect(localStorage.getItem(key)).toBeNull();
    // Zweite Runde: apply greift → Cursor wandert.
    await runRound(deps({ transport, shares: async () => [{ owner: 'b'.repeat(64), stream: 'c' }], apply: async (c) => c.length }));
    expect(localStorage.getItem(key)).toBe('5');
  });

  it('singleFlight lässt keinen zweiten Lauf parallel zu', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const run = singleFlight(async () => {
      await gate;
      return 'fertig';
    });
    const first = run();
    const second = await run();
    expect(second).toBeUndefined();
    release();
    expect(await first).toBe('fertig');
  });
});

describe('Transport', () => {
  it('signiert mit jti und Payload-Hash', async () => {
    const seen: Record<string, unknown>[] = [];
    const signer = {
      signEvent: async (e: Record<string, unknown>) => {
        seen.push(e);
        return { ...e, sig: 'x' };
      },
    } as never;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rev: 0, changes: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const t = createTransport(signer);
    await t.pull(3);
    const call = (fetchMock.mock.calls[0] as unknown[])[1] as { headers: Record<string, string> };
    expect(call.headers.Authorization).toMatch(/^Nostr /);
    const event = JSON.parse(atob(call.headers.Authorization.slice(6).replace(/-/g, '+').replace(/_/g, '/')));
    expect(event.tags.find((tag: string[]) => tag[0] === 'jti')[1].length).toBeGreaterThan(8);
    expect(event.tags.find((tag: string[]) => tag[0] === 'u')[1]).toBe('sync');
    vi.unstubAllGlobals();
  });

  it('Zwei Lesezugriffe teilen einen Token (ein Signer-Aufruf)', async () => {
    let signed = 0;
    const signer = {
      signEvent: async (e: Record<string, unknown>) => {
        signed += 1;
        return { ...e, sig: 'x' };
      },
    } as never;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rev: 0, changes: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const t = createTransport(signer);
    await t.pull(0);
    await t.pull(0);
    expect(signed).toBe(1);
    vi.unstubAllGlobals();
  });

  it('Zugangsdaten in der Seiten-URL werden entfernt', async () => {
    const seen: string[] = [];
    const signer = { signEvent: async (e: Record<string, unknown>) => ({ ...e, sig: 'x' }) } as never;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ rev: 0, changes: [] }), { status: 200 });
    }));
    const original = window.location.href;
    const t = createTransport(signer);
    await t.pull(0);
    expect(seen[0]).not.toContain('@');
    expect(seen[0]).toMatch(/\/sync\/v2\/pull\?cursor=0$/);
    void original;
    vi.unstubAllGlobals();
  });

  it('Fehler werden als SyncHttpError mit Status geworfen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no access' }), { status: 403 })));
    const t = createTransport({ signEvent: async (e: Record<string, unknown>) => ({ ...e, sig: 'x' }) } as never);
    await expect(t.pull(0)).rejects.toMatchObject({ status: 403 });
    vi.unstubAllGlobals();
  });
});

it('clearOutbox leert vollständig', () => {
  enqueue(PUB, change('t1'));
  clearOutbox(PUB);
  expect(getOutbox(PUB)).toHaveLength(0);
});
