import { describe, it, expect } from 'vitest';
import { publishToRelays, type RelaySender } from "./relayReport";

const event = { id: 'abc', kind: 30078 } as const;

/** Baut einen Sender, der pro Relay ein vorgegebenes Verhalten zeigt. */
function senderFrom(behaviour: Record<string, 'ok' | 'reject' | 'hang' | 'throw-sync'>): RelaySender<typeof event> & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string, _ev: unknown, options: { signal: AbortSignal }) => {
    calls.push(url);
    const mode = behaviour[url] ?? 'ok';
    if (mode === 'reject') throw new Error('blocked: not allowed');
    if (mode === 'throw-sync') throw new TypeError('boom');
    if (mode === 'hang') {
      await new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
      return;
    }
    return;
  }) as RelaySender<typeof event> & { calls: string[] };
  fn.calls = calls;
  return fn;
}

describe('publishToRelays', () => {
  it('meldet confirmed, wenn alle Relays zustimmen', async () => {
    const send = senderFrom({ 'wss://a': 'ok', 'wss://b': 'ok' });
    const report = await publishToRelays(send, ['wss://a', 'wss://b'], event);

    expect(report.status).toBe('confirmed');
    expect(report.confirmedRelays).toEqual(['wss://a', 'wss://b']);
    expect(report.quorumMet).toBe(true);
    expect(report.summary).toBe('2/2 Relays bestätigt');
  });

  it('meldet partial, wenn nur ein Relay bestaetigt', async () => {
    const send = senderFrom({ 'wss://a': 'ok', 'wss://b': 'reject' });
    const report = await publishToRelays(send, ['wss://a', 'wss://b'], event);

    expect(report.status).toBe('partial');
    expect(report.confirmedRelays).toEqual(['wss://a']);
    expect(report.rejectedRelays).toEqual(['wss://b']);
    expect(report.quorumMet).toBe(true);
  });

  it('meldet failed, wenn kein Relay bestaetigt - ohne zu werfen', async () => {
    const send = senderFrom({ 'wss://a': 'reject', 'wss://b': 'throw-sync' });
    const report = await publishToRelays(send, ['wss://a', 'wss://b'], event);

    expect(report.status).toBe('failed');
    expect(report.confirmedRelays).toEqual([]);
    expect(report.quorumMet).toBe(false);
    const reasons = report.outcomes.map((o) => (o.status === 'rejected' ? o.reason : o.status));
    expect(reasons).toEqual(['blocked: not allowed', 'boom']);
  });

  it('erkennt Timeouts getrennt von Ablehnungen', async () => {
    const send = senderFrom({ 'wss://a': 'ok', 'wss://dead': 'hang' });
    const report = await publishToRelays(send, ['wss://a', 'wss://dead'], event, {
      timeoutMs: 20,
    });

    expect(report.status).toBe('partial');
    expect(report.timedOutRelays).toEqual(['wss://dead']);
    expect(report.rejectedRelays).toEqual([]);
  });

  it('respektiert ein Quorum von 2', async () => {
    const send = senderFrom({ 'wss://a': 'ok', 'wss://b': 'reject' });
    const report = await publishToRelays(send, ['wss://a', 'wss://b'], event, { quorum: 2 });

    expect(report.status).toBe('partial');
    expect(report.quorumMet).toBe(false);
  });

  it('entfernt Duplikate und ignoriert leere Eintraege', async () => {
    const send = senderFrom({ 'wss://a': 'ok' });
    const report = await publishToRelays(send, ['wss://a', 'wss://a', ''], event);

    expect(send.calls).toEqual(['wss://a']);
    expect(report.status).toBe('confirmed');
  });

  it('meldet ohne Relays sauber failed, statt zu werfen', async () => {
    const send = senderFrom({});
    const report = await publishToRelays(send, [], event);

    expect(report.status).toBe('failed');
    expect(report.summary).toBe('kein Relay konfiguriert');
    expect(report.quorumMet).toBe(false);
  });
});
