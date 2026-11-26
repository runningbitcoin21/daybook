// Sync v2 — lokaler Zustand: Cursor, Outbox (was noch raus muss), letzte Runde.
// Alles im localStorage, klein und begrenzt; die Outbox wird ausschließlich
// für vom Server BESTÄTIGTE Ids geleert (HTTP 200 + applied-Liste).
import type { Change } from './transport';

const key = (pubkey: string, suffix: string) => `daybook-v2:${suffix}:${pubkey}`;

function read<T>(pubkey: string, suffix: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key(pubkey, suffix));
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(pubkey: string, suffix: string, value: unknown): void {
  try {
    localStorage.setItem(key(pubkey, suffix), JSON.stringify(value));
  } catch {
    /* voller Speicher: die nächste Runde wiederholt */
  }
}

export function getCursor(pubkey: string): number {
  const value = read<number>(pubkey, 'cursor', 0);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Cursor erst NACH dem Anwenden speichern. */
export function setCursor(pubkey: string, rev: number): void {
  write(pubkey, 'cursor', rev);
}

export function getOutbox(pubkey: string): Change[] {
  return read<Change[]>(pubkey, 'outbox', []);
}

export function enqueue(pubkey: string, change: Change): void {
  const list = getOutbox(pubkey).filter((c) => !(c.stream === change.stream && c.id === change.id));
  list.push(change);
  write(pubkey, 'outbox', list.slice(-2000));
}

/** Einen bestätigten Eintrag entfernen (nur nach `applied`). */
export function dequeue(pubkey: string, stream: string, id: string): void {
  write(
    pubkey,
    'outbox',
    getOutbox(pubkey).filter((c) => !(c.stream === stream && c.id === id)),
  );
}

export function clearOutbox(pubkey: string): void {
  write(pubkey, 'outbox', []);
}

export function getBackoff(pubkey: string): number {
  const value = read<number>(pubkey, 'backoff', 0);
  return Number.isFinite(value) ? value : 0;
}

export function setBackoff(pubkey: string, ms: number): void {
  write(pubkey, 'backoff', ms);
}

/** Voll-Resync verlangen (z. B. bei 409): Cursor auf 0, lokale Marks neu setzen. */
export function demandResync(pubkey: string): void {
  setCursor(pubkey, 0);
}
