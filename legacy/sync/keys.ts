// Sync v2 — Schlüsselverwaltung. Der Konto-Master liegt verschlüsselt beim
// Signer (nie im Klartext auf dem Server), Kalender-Schlüssel hängen an
// Envelopes im `keys`-Stream. Alles lokal im localStorage zwischengespeichert.
import type { Transport } from './transport';
import { isKey, newKey, open, seal, unwrapKey, wrapKeyFor, type KeyWrapSigner } from './crypto';
import type { Envelope } from './crypto';

const acctSlot = (pubkey: string) => `daybook-v2:acctkey:${pubkey}`;
const calSlot = (pubkey: string, calendarId: string) => `daybook-v2:calkey:${pubkey}:${calendarId}`;

function readLocal(slot: string): string | null {
  try {
    const value = localStorage.getItem(slot);
    return isKey(value) ? value : null;
  } catch {
    return null;
  }
}

function writeLocal(slot: string, value: string): void {
  try {
    localStorage.setItem(slot, value);
  } catch {
    /* voller Speicher: der nächste Start holt neu */
  }
}

/** Konto-Master: lokal, sonst Envelope vom Server (Signer öffnet), sonst neu. */
export async function ensureAccountKey(
  pubkey: string,
  signer: KeyWrapSigner & Parameters<typeof wrapKeyFor>[0],
  transport: Transport,
  pullKeys: () => Promise<{ id: string; env: Envelope }[]>,
): Promise<string> {
  const local = readLocal(acctSlot(pubkey));
  if (local) return local;

  const existing = (await pullKeys()).find((r) => r.id === 'acct');
  if (existing) {
    // Der acct-Envelope ist direkt ein NIP-44-Wrap an den eigenen Signer.
    const key = await unwrapKey(signer, pubkey, existing.env.ct);
    if (key) {
      writeLocal(acctSlot(pubkey), key);
      return key;
    }
  }

  const fresh = newKey();
  const wrap = await wrapKeyFor(signer, pubkey, fresh);
  await transport.push(0, {
    keys: [{ id: 'acct', stream: 'keys', ref: '', updatedAt: Date.now(), env: { v: 2, f: 'r', ct: wrap } }],
  });
  writeLocal(acctSlot(pubkey), fresh);
  return fresh;
}

/** Kalender-Schlüssel: lokal, sonst Envelope (Konto-Schlüssel öffnet), sonst neu. */
export async function ensureCalendarKey(
  pubkey: string,
  calendarId: string,
  accountKey: string,
  transport: Transport,
  pullKeys: () => Promise<{ id: string; env: Envelope }[]>,
  push = true,
): Promise<string> {
  const local = readLocal(calSlot(pubkey, calendarId));
  if (local) return local;
  const existing = (await pullKeys()).find((r) => r.id === `cal:${calendarId}`);
  if (existing) {
    const row = await open<{ key?: string }>(accountKey, existing.env);
    if (row?.key && isKey(row.key)) {
      writeLocal(calSlot(pubkey, calendarId), row.key);
      return row.key;
    }
  }
  const fresh = newKey();
  writeLocal(calSlot(pubkey, calendarId), fresh);
  if (push) {
    const env = await seal(accountKey, { key: fresh, calendarId });
    await transport.push(0, {
      keys: [{ id: `cal:${calendarId}`, stream: 'keys', ref: calendarId, updatedAt: Date.now(), env }],
    });
  }
  return fresh;
}

/** Kalender-Schlüssel, den ein Mitglied aus der Freigabe bekommt. */
export async function acceptCalendarKey(
  pubkey: string,
  calendarId: string,
  signer: KeyWrapSigner,
  owner: string,
  wrap: string,
): Promise<string | null> {
  const key = await unwrapKey(signer, owner, wrap);
  if (key) writeLocal(calSlot(pubkey, calendarId), key);
  return key;
}

export function cachedCalendarKey(pubkey: string, calendarId: string): string | null {
  return readLocal(calSlot(pubkey, calendarId));
}

export function rememberCalendarKey(pubkey: string, calendarId: string, key: string): void {
  if (isKey(key)) writeLocal(calSlot(pubkey, calendarId), key);
}
