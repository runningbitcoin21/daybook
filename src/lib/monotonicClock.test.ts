import { describe, it, expect, beforeEach } from 'vitest';
import { nextCreatedAt, resetCreatedAtClock } from './monotonicClock';

describe('nextCreatedAt', () => {
  beforeEach(() => {
    resetCreatedAtClock();
  });

  it('nutzt die aktuelle Zeit, wenn kein Wunschwert vorliegt', () => {
    expect(nextCreatedAt(undefined, 1_700_000_000)).toBe(1_700_000_000);
  });

  it('ist innerhalb derselben Sekunde streng monoton steigend', () => {
    const a = nextCreatedAt(undefined, 1_700_000_000);
    const b = nextCreatedAt(undefined, 1_700_000_000);
    const c = nextCreatedAt(undefined, 1_700_000_000);

    expect(a).toBe(1_700_000_000);
    expect(b).toBe(a + 1);
    expect(c).toBe(b + 1);
  });

  it('verhindert, dass ein aelterer Wunschwert den Zaehler zuruecksetzt', () => {
    nextCreatedAt(2_000, 2_000);
    // Ein Aufrufer will bewusst 1500 schreiben - darf den Zaehler nicht zurueckdrehen.
    expect(nextCreatedAt(1_500, 1_500)).toBe(2_001);
  });

  it('uebernimmt neuere Wunschwerte unveraendert', () => {
    nextCreatedAt(1_000, 1_000);
    expect(nextCreatedAt(5_000, 5_000)).toBe(5_000);
  });

  it('ist nach einem Neustart (Persistenz) weiter monoton', () => {
    const first = nextCreatedAt(undefined, 10_000);
    // Wert liegt jetzt im localStorage; naechster Aufruf mit gleicher Uhrzeit
    expect(nextCreatedAt(undefined, 10_000)).toBe(first + 1);
  });

  it('funktioniert auch, wenn localStorage nicht verfuegbar ist', () => {
    const original = globalThis.localStorage;
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
    try {
      expect(nextCreatedAt(undefined, 42)).toBe(42);
      expect(nextCreatedAt(undefined, 42)).toBe(42);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  });
});
