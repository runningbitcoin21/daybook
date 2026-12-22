import { nip19 } from 'nostr-tools';
import { exportMaster, type Identity } from '@/lib/crypto';
import {updateV5Relays, configureV5, isV5Enabled, setV5Enabled} from './v5db';
import { CalendarKeyring, bytesToB64url, calendarKeyBytes, type SharePayload } from './sharing';
import { deriveLegacyNostrKeyFromIdentity, type NostrSigner } from './signer';

export const RELAY_KEY = 'daybook5:relays';
export const KEYRING_KEY = 'daybook5:keyring';
export const NPUB_KEY = 'daybook5:npub';

/** Public fallback relays; the family relay can be added above/below them. */
export const DEFAULT_RELAYS = ['wss://relay.primal.net'];

export function normalizeRelays(input: string | string[]): string[] {
  const parts = (Array.isArray(input) ? input : input.split(/[,\s]+/))
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const out: string[] = [];
  for (const url of parts) {
    if (!/^wss?:\/\/[^\s]+$/i.test(url)) continue;
    if (url.length > 200) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out.slice(0, 8);
}

export function getRelays(): string[] {
  try {
    const raw = localStorage.getItem(RELAY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const clean = normalizeRelays(parsed.filter((x): x is string => typeof x === 'string'));
        if (clean.length > 0) return clean;
      }
    }
  } catch { /* ignore */ }
  return [...DEFAULT_RELAYS];
}

export function setRelays(relays: string | string[]): string[] {
  const clean = normalizeRelays(relays);
  if (clean.length === 0) return getRelays();
  try { localStorage.setItem(RELAY_KEY, JSON.stringify(clean)); } catch { /* ignore */ }
  updateV5Relays(clean);
  return clean;
}

export function clearRelays(): void {
  try { localStorage.removeItem(RELAY_KEY); } catch { /* ignore */ }
}

let keyCrypt: CryptoKey | null = null;
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (x: string) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));

export function parseKeyringList(raw: string): CalendarKeyring {
  const kr = new CalendarKeyring();
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return kr;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Partial<SharePayload>;
      if (p.v !== 5 || typeof p.cal !== 'string' || typeof p.epoch !== 'number' || typeof p.key !== 'string') continue;
      try { calendarKeyBytes(p.key); } catch { continue; }
      kr.add({ v: 5, cal: p.cal, epoch: p.epoch, key: p.key, role: p.role === 'read' ? 'read' : 'write' });
    }
  } catch { /* corrupt -> empty */ }
  return kr;
}

/** Unlock at-rest encryption for the keyring (AES-GCM key from passphrase master). */
export async function initKeyringAtRest(identity: Identity): Promise<void> {
  const keyRaw = `daybook5:keyring:${await exportMaster(identity)}`;
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(keyRaw));
  keyCrypt = await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Async load: decrypts encrypted keyring, migrates legacy plaintext to encrypted. */
export async function loadKeyringSecure(): Promise<CalendarKeyring> {
  try {
    const raw = localStorage.getItem(KEYRING_KEY);
    if (!raw) return new CalendarKeyring();
    if (raw.startsWith('{') && keyCrypt) {
      const box = JSON.parse(raw) as { enc?: number; iv?: string; ct?: string };
      if (box.enc === 1 && box.iv && box.ct) {
        const plain = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, keyCrypt, unb64(box.ct)));
        return parseKeyringList(plain);
      }
    }
    const kr = parseKeyringList(raw);
    saveKeyring(kr); // migrate to encrypted form
    return kr;
  } catch { /* corrupt */ return new CalendarKeyring(); }
}

/** Calendar keys known on this device (legacy plaintext reader; sync tests). */
export function loadKeyring(): CalendarKeyring {
  const kr = new CalendarKeyring();
  try {
    const raw = localStorage.getItem(KEYRING_KEY);
    if (!raw) return kr;
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return kr;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Partial<SharePayload>;
      if (p.v !== 5 || typeof p.cal !== 'string' || typeof p.epoch !== 'number' || typeof p.key !== 'string') continue;
      try { calendarKeyBytes(p.key); } catch { continue; }
      kr.add({ v: 5, cal: p.cal, epoch: p.epoch, key: p.key, role: p.role === 'read' ? 'read' : 'write' });
    }
  } catch { /* corrupt -> empty */ }
  return kr;
}

export function saveKeyring(kr: CalendarKeyring): void {
  const json = JSON.stringify(kr.all());
  if (!keyCrypt) {
    try { localStorage.setItem(KEYRING_KEY, json); } catch { /* ignore */ }
    return;
  }
  const key = keyCrypt;
  void (async () => {
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(json)));
      localStorage.setItem(KEYRING_KEY, JSON.stringify({ enc: 1, v: 1, iv: b64(iv), ct: b64(ct) }));
    } catch { /* ignore */ }
  })();
}

/**
 * Deterministic master key for private rows (cal = ''): same passphrase/master
 * -> same key on every device, domain-separated from the signing key.
 */
export async function deriveMasterKey(identity: Identity): Promise<{ key: string; epoch: number }> {
  const raw = await exportMaster(identity);
  const input = new TextEncoder().encode(`daybook5:master:${raw}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return { key: bytesToB64url(digest), epoch: 0 };
}

export interface V5Session {
  signer: NostrSigner;
  pubkey: string;
  npub: string;
  masterKey: { key: string; epoch: number };
  keyring: CalendarKeyring;
  relays: string[];
  enabled: boolean;
}

/** Derive signer + master key from the unlocked identity and configure the adapter. */
export async function bootstrapV5(identity: Identity, opts: { force?: boolean } = {}): Promise<V5Session> {
  const signer = await deriveLegacyNostrKeyFromIdentity(identity);
  const pubkey = await signer.getPublicKey();
  const masterKey = await deriveMasterKey(identity);
  await initKeyringAtRest(identity);
  const keyring = await loadKeyringSecure();
  const relays = getRelays();
  const npub = nip19.npubEncode(pubkey);
  const enabled = opts.force === true || isV5Enabled();
  if (enabled) {
    setV5Enabled(true);
    configureV5({ signer, keyring, masterKey, relays });
    try { localStorage.setItem(NPUB_KEY, npub); } catch { /* ignore */ }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('daybook5:ready'));
    }
  }
  return { signer, pubkey, npub, masterKey, keyring, relays, enabled };
}

/** Drop the in-memory signer/keyring (lock / logout). Flag stays for next login. */
export function teardownV5(): void {
  configureV5(null);
  keyCrypt = null;
  try { localStorage.removeItem(NPUB_KEY); } catch { /* ignore */ }
}

export function v5Npub(): string {
  try { return localStorage.getItem(NPUB_KEY) ?? ''; } catch { return ''; }
}
