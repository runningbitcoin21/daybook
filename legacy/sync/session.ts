// Sync v2 — die Runde. Reihenfolge ist Vertrag:
//   1. Pull seit Cursor  → 2. anwenden → 3. Cursor speichern
//   4. Outbox pushen → 5. nur `applied` aus der Outbox nehmen
//   6. Freigaben nachziehen (angenommene Streams ACL-geprüft lesen)
// Fehler ändern nichts an dieser Ordnung: 409 → Voll-Resync, 429/Netz →
// Backoff, 507 → Quota-Meldung. Single-flight, kein zweiter Lauf parallel.
import { createTransport, SyncHttpError, type Change, type StreamName, type Transport } from './transport';
import {
  dequeue,
  demandResync,
  getBackoff,
  getCursor,
  getOutbox,
  setBackoff,
  setCursor,
} from './store';

export interface RoundDeps {
  pubkey: string;
  signer: Parameters<typeof createTransport>[0];
  /** Wendet Server-Änderungen an; Rückgabe = Anzahl. */
  apply: (changes: Change[], origin?: 'own' | 'shared') => Promise<number>;
  /** Was raus muss (dirty-Zeilen + Grabsteine). */
  collect: () => Promise<Partial<Record<StreamName, Change[]>>>;
  /** Geteilte Streams, die dieses Gerät lesen darf (owner+stream). */
  shares?: () => Promise<{ owner: string; stream: string }[]>;
  transport?: Transport;
  /** Für Tests: Backoff-Verzögerung überspringen. */
  sleep?: (ms: number) => Promise<void>;
  /** Fehler bei geteilten Zügen (Diagnose). */
  onSharedError?: (message: string) => void;
  /** Bestätigte Änderungen (Stream + Id) — der Aufrufer merkt sie als gesendet. */
  onApplied?: (applied: { id: string; stream: StreamName; updatedAt: number }[]) => void;
}

export interface RoundResult {
  pulled: number;
  pushed: number;
  rev: number;
  quota: boolean;
}

const sleepReal = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runRound(deps: RoundDeps): Promise<RoundResult> {
  const transport = deps.transport ?? createTransport(deps.signer);
  const wait = deps.sleep ?? sleepReal;

  const backoff = getBackoff(deps.pubkey);
  if (backoff > 0) await wait(Math.min(backoff, 5000));

  try {
    // 1–3: Pull zuerst anwenden, dann Cursor setzen.
    let cursor = getCursor(deps.pubkey);
    let pulled: Awaited<ReturnType<Transport['pull']>>;
    try {
      pulled = await transport.pull(cursor);
    } catch (err) {
      if (err instanceof SyncHttpError && err.status === 409) {
        demandResync(deps.pubkey);
        cursor = 0;
        pulled = await transport.pull(0);
      } else {
        throw err;
      }
    }
    const appliedIncoming = await deps.apply(pulled.changes, 'own');
    setCursor(deps.pubkey, pulled.rev);

    // 6: Freigaben — nur angenommene, ACL-geprüft, je Stream eigener Cursor.
    let sharedApplied = 0;
    if (deps.shares) {
      const list = await deps.shares().catch(() => []);
      for (const { owner, stream } of list) {
        const cursorKey = `shared:${owner}:${stream}`;
        const since = Number(localStorage.getItem(`daybook-v2:${cursorKey}:${deps.pubkey}`) ?? 0);
        try {
          const shared = await transport.pullShared(owner, stream, since);
          const appliedShared = await deps.apply(shared.changes, 'shared');
          sharedApplied += appliedShared;
          // Cursor nur setzen, wenn alles anwendbar war — sonst blieben
          // übersprungene Zeilen (fehlender Schlüssel) für immer liegen.
          if (appliedShared >= shared.changes.length) {
            localStorage.setItem(`daybook-v2:${cursorKey}:${deps.pubkey}`, String(shared.rev));
          }
        } catch (err) {
          if (err instanceof SyncHttpError && err.status === 409) {
            localStorage.setItem(`daybook-v2:${cursorKey}:${deps.pubkey}`, '0');
          }
          (deps.onSharedError ??= undefined)?.(String(err));
          console.warn('daybook: geteilter Zug fehlgeschlagen', owner.slice(0, 8), stream, err);
        }
      }
    }

    // 4–5: Outbox pushen, nur Bestätigtes entfernen.
    const collected = await deps.collect();
    const outbox = getOutbox(deps.pubkey);
    for (const stone of outbox) {
      (collected[stone.stream] ??= []).push(stone);
    }
    let pushed = 0;
    let quota = false;
    const hasChanges = Object.values(collected).some((list) => list && list.length > 0);
    if (hasChanges) {
      const result = await transport.push(pulled.rev, collected);
      pushed = result.applied.length;
      const kept = result.kept ?? [];
      quota = result.quota === true;
      const confirmed: { id: string; stream: StreamName; updatedAt: number }[] = [];
      for (const id of [...result.applied, ...kept]) {
        const hit = Object.entries(collected).find(([, list]) => list?.some((c) => c.id === id));
        const change = hit?.[1]?.find((c) => c.id === id);
        if (hit && change) {
          dequeue(deps.pubkey, hit[0] as StreamName, id);
          confirmed.push({ id, stream: hit[0] as StreamName, updatedAt: change.updatedAt });
        }
      }
      deps.onApplied?.(confirmed);
    }

    setBackoff(deps.pubkey, 0);
    return { pulled: appliedIncoming + sharedApplied, pushed, rev: pulled.rev, quota };
  } catch (err) {
    const status = err instanceof SyncHttpError ? err.status : 0;
    // 401/403 sind nicht durch Warten zu heilen, 429/Netz/5xx schon.
    if (status === 0 || status === 429 || status >= 500) {
      setBackoff(deps.pubkey, Math.min(Math.max(backoff * 2, 1000), 5 * 60_000));
    }
    throw err;
  }
}

/** Single-flight-Wächter für den Aufrufer (Hook). */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T | undefined> {
  let running = false;
  return async () => {
    if (running) return undefined;
    running = true;
    try {
      return await fn();
    } finally {
      running = false;
    }
  };
}
