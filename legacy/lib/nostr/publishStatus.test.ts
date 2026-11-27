import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  recordPublishReport,
  getPublishStatus,
  clearPublishStatus,
  subscribePublishStatus,
  describePublishStatus,
  needsAuth,
} from './publishStatus';
import type { PublishReport } from './relayReport';

function report(overrides: Partial<PublishReport> = {}): PublishReport {
  return {
    status: 'confirmed',
    outcomes: [
      { url: 'wss://a', status: 'confirmed' },
      { url: 'wss://b', status: 'confirmed' },
    ],
    confirmedRelays: ['wss://a', 'wss://b'],
    rejectedRelays: [],
    timedOutRelays: [],
    quorumMet: true,
    summary: '2/2 Relays bestätigt',
    ...overrides,
  };
}

describe('publishStatus', () => {
  beforeEach(() => clearPublishStatus());

  it('speichert den letzten Report samt Event-Id', () => {
    recordPublishReport(report(), 'abc');
    const snapshot = getPublishStatus();
    expect(snapshot?.eventId).toBe('abc');
    expect(snapshot?.report.summary).toBe('2/2 Relays bestätigt');
    expect(typeof snapshot?.at).toBe('number');
  });

  it('benachrichtigt Abonnenten', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePublishStatus(listener);
    recordPublishReport(report());
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    recordPublishReport(report());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('meldet ohne Versuch nichts', () => {
    expect(getPublishStatus()).toBeNull();
    expect(describePublishStatus(null)).toBeNull();
  });

  it('nennt den Grund der ersten Ablehnung', () => {
    recordPublishReport(
      report({
        status: 'partial',
        outcomes: [
          { url: 'wss://a', status: 'confirmed' },
          { url: 'wss://b', status: 'rejected', reason: 'blocked: not allowed' },
        ],
        rejectedRelays: ['wss://b'],
        summary: '1/2 Relays bestätigt',
      }),
    );
    expect(describePublishStatus(getPublishStatus())).toBe(
      '1/2 Relays bestätigt · abgelehnt: blocked: not allowed',
    );
  });

  it('nennt einen Timeout beim Namen', () => {
    recordPublishReport(
      report({
        status: 'partial',
        outcomes: [
          { url: 'wss://a', status: 'confirmed' },
          { url: 'wss://tot', status: 'timeout' },
        ],
        timedOutRelays: ['wss://tot'],
        summary: '1/2 Relays bestätigt',
      }),
    );
    expect(describePublishStatus(getPublishStatus())).toContain('Zeitüberschreitung bei wss://tot');
  });

  it('gibt bei voller Bestaetigung nur die Kurzfassung', () => {
    recordPublishReport(report());
    expect(describePublishStatus(getPublishStatus())).toBe('2/2 Relays bestätigt');
  });

  it('benennt eine fehlende NIP-42-Anmeldung als solche', () => {
    recordPublishReport(
      report({
        status: 'failed',
        outcomes: [{ url: 'wss://a', status: 'rejected', reason: 'auth-required: we can\'t serve this' }],
        confirmedRelays: [],
        rejectedRelays: ['wss://a'],
        quorumMet: false,
        summary: '0/1 Relays bestätigt',
      }),
    );
    expect(describePublishStatus(getPublishStatus())).toBe(
      '0/1 Relays bestätigt · Relay verlangt Anmeldung (NIP-42)',
    );
  });

  it('erkennt die gaengigen AUTH-Formulierungen', () => {
    expect(needsAuth('auth-required: please authenticate')).toBe(true);
    expect(needsAuth('not authenticated')).toBe(true);
    expect(needsAuth('unauthorized')).toBe(true);
    expect(needsAuth('blocked: not allowed')).toBe(false);
    expect(needsAuth('rate-limited')).toBe(false);
  });
});
