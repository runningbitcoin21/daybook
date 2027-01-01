import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { exportMaster, type Identity } from '@/lib/crypto';
import {updateV5Relays, configureV5, isV5Enabled, setV5Enabled} from './v5db';
import { CalendarKeyring, bytesToB64url, calendarKeyBytes, type SharePayload } from './sharing';
import { dlog, short } from './debugLog';
import { BunkerNostrSigner, deriveLegacyNostrKeyFromIdentity, type NostrSigner } from './signer';

export const RELAY_KEY = 'daybook5:relays';
export const KEYRING_KEY = 'daybook5:keyring';
export const NPUB_KEY = 'daybook5:npub';
export const ACTIVE_PUB_KEY = 'daybook5:activePub';
export const SIGNER_KIND_KEY = 'daybook5:signerKind';
export type SignerKind = 'local' | 'amber' | 'bunker' | 'nip07';
export const keysafeKey = (pub: string) => `daybook5:keysafe:${pub}`;
const keyringKey = (pub?: string) => (pub ? `${KEYRING_KEY}:${pub}` : KEYRING_KEY);
let remoteCtx: { signer: NostrSigner; pub: string } | null = null;
function activePub(): string { try { return localStorage.getItem(ACTIVE_PUB_KEY) ?? ''; } catch { return ''; } }
function setActivePub(pub: string): void { try { if (pub) localStorage.setItem(ACTIVE_PUB_KEY, pub); } catch { /* ignore */ } }

let lastKeysafe = '';
let pendingKeysafe = '';
let keysafeTimer: ReturnType<typeof setTimeout> | null = null;
let keysafeBusy = false;
function scheduleKeysafe(json: string, delay: number): void {
  if (!remoteCtx || json === lastKeysafe) return;
  pendingKeysafe = json;
  if (keysafeTimer || keysafeBusy) return;
  keysafeTimer = setTimeout(() => { keysafeTimer = null; void flushKeysafe(); }, delay);
}
async function flushKeysafe(): Promise<void> {
  if (!remoteCtx || keysafeBusy || !pendingKeysafe) return;
  const json = pendingKeysafe;
  pendingKeysafe = '';
  keysafeBusy = true;
  try {
    const ct = await remoteCtx.signer.nip44Encrypt(remoteCtx.pub, json);
    localStorage.setItem(keysafeKey(remoteCtx.pub), JSON.stringify({ enc: 'nip44', v: 1, ct }));
    lastKeysafe = json;
    dlog('keysafe', `saved bytes=${ct.length}`);
  } catch (e) {
    dlog('keysafe', `save FAIL ${e instanceof Error ? e.message : String(e)}`);
    // signer throttled/offline: retry once after a pause with the same JSON
    if (!pendingKeysafe) pendingKeysafe = json;
    setTimeout(() => { if (!keysafeBusy) { void flushKeysafe(); } }, 2000);
  } finally {
    keysafeBusy = false;
    if (pendingKeysafe) scheduleKeysafe(pendingKeysafe, 300);
  }
}
async function saveKeysafe(json: string): Promise<void> {
  // Amber throttles per package: coalesce saves + never re-encrypt an unchanged keyring.
  scheduleKeysafe(json, 1500);
}


/** Public fallback relays; the family relay can be added above/below them. */
export const DEFAULT_RELAYS = ['wss://relay.daybook.srv1804058.hstgr.cloud', 'wss://relay.primal.net'];
const OLD_DEFAULT_RELAY = 'wss://relay.primal.net';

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
        if (clean.length > 0) {
          // Migration: old builds defaulted to Primal only (slow, drops snapshot chunks) -> add the family relay.
          if (clean.length === 1 && clean[0] === OLD_DEFAULT_RELAY) {
            try { localStorage.setItem(RELAY_KEY, JSON.stringify(DEFAULT_RELAYS)); } catch { /* ignore */ }
            return [...DEFAULT_RELAYS];
          }
          return clean;
        }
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
      kr.add({
        v: 5, cal: p.cal, epoch: p.epoch, key: p.key, role: p.role === 'read' ? 'read' : 'write',
        ...(Array.isArray(p.alts) ? { alts: p.alts } : {}),
        ...(p.name ? { name: p.name } : {}), ...(p.color ? { color: p.color } : {}),
      });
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

/** Decode a stored keyring value: plaintext JSON array or AES-GCM box (`{enc:1,iv,ct}`). */
export async function decodeKeyringRaw(raw: string): Promise<unknown[]> {
  if (raw.startsWith('{') && keyCrypt) {
    try {
      const box = JSON.parse(raw) as { enc?: number; iv?: string; ct?: string };
      if (box.enc === 1 && box.iv && box.ct) {
        const plain = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, keyCrypt, unb64(box.ct)));
        const arr = JSON.parse(plain) as unknown;
        return Array.isArray(arr) ? arr : [];
      }
    } catch { /* fall through */ }
  }
  try { const arr = JSON.parse(raw) as unknown; return Array.isArray(arr) ? arr : []; } catch { return []; }
}

/** Async load: decrypts encrypted keyring, migrates legacy plaintext to encrypted. */
export async function loadKeyringSecure(): Promise<CalendarKeyring> {
  try {
    if (remoteCtx && !keyCrypt) {
      const rawSafe = localStorage.getItem(keysafeKey(remoteCtx.pub));
      if (rawSafe) {
        const box = JSON.parse(rawSafe) as { enc?: string; ct?: string };
        if (box.enc === 'nip44' && box.ct) {
          try {
            const plain = await remoteCtx.signer.nip44Decrypt(remoteCtx.pub, box.ct);
            const kr = parseKeyringList(plain);
            dlog('keysafe', `load ok keys=${kr.all().length}`);
            return kr;
          } catch (e) {
            dlog('keysafe', `load FAIL ${e instanceof Error ? e.message : String(e)}`);
            return new CalendarKeyring();
          }
        }
      }
      dlog('keysafe', 'none -> empty keyring');
      return new CalendarKeyring();
    }
    const pk = activePub();
    let raw = pk ? localStorage.getItem(keyringKey(pk)) : localStorage.getItem(KEYRING_KEY);
    if (!raw && pk) {
      // migrate legacy unscoped keyring to the active pub
      const legacy = localStorage.getItem(KEYRING_KEY);
      if (legacy) { try { localStorage.setItem(keyringKey(pk), legacy); localStorage.removeItem(KEYRING_KEY); } catch { /* ignore */ } raw = legacy; }
    }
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
    const pk = activePub();
    const raw = localStorage.getItem(keyringKey(pk || undefined)) ?? localStorage.getItem(KEYRING_KEY);
    if (!raw) return kr;
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return kr;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Partial<SharePayload>;
      if (p.v !== 5 || typeof p.cal !== 'string' || typeof p.epoch !== 'number' || typeof p.key !== 'string') continue;
      try { calendarKeyBytes(p.key); } catch { continue; }
      kr.add({
        v: 5, cal: p.cal, epoch: p.epoch, key: p.key, role: p.role === 'read' ? 'read' : 'write',
        ...(Array.isArray(p.alts) ? { alts: p.alts } : {}),
        ...(p.name ? { name: p.name } : {}), ...(p.color ? { color: p.color } : {}),
      });
    }
  } catch { /* corrupt -> empty */ }
  return kr;
}

export function saveKeyring(kr: CalendarKeyring): void {
  const json = JSON.stringify(kr.all());
  if (remoteCtx) { void saveKeysafe(json); return; }
  const storeKey = keyringKey(activePub() || undefined);
  if (!keyCrypt) {
    try { localStorage.setItem(storeKey, json); } catch { /* ignore */ }
    return;
  }
  const cryptoKey = keyCrypt;
  void (async () => {
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, enc.encode(json)));
      localStorage.setItem(storeKey, JSON.stringify({ enc: 1, v: 1, iv: b64(iv), ct: b64(ct) }));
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
  remoteCtx = null;
  setActivePub(pubkey);
  try { localStorage.setItem(SIGNER_KIND_KEY, 'local'); } catch { /* ignore */ }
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

async function remoteMasterKey(signer: NostrSigner, pub: string): Promise<{ key: string; epoch: number }> {
  // Portable account master for Amber/Bunker: derived deterministically from a fixed signer
  // signature (BIP-340 is deterministic), so a reinstall / "Neues Konto" wipe can re-derive it
  // and decrypt the encrypted Blossom backup (which carries the keyring).
  const k = `daybook5:master:${pub}`;
  try {
    const raw = localStorage.getItem(k);
    if (raw) {
      const box = JSON.parse(raw) as { ct?: string; key?: string };
      if (box.key) return { key: box.key, epoch: 0 };
      if (box.ct) return { key: (await signer.nip44Decrypt(pub, box.ct)).trim(), epoch: 0 };
    }
  } catch { /* derive below */ }
  const template = {
    kind: 30078,
    created_at: 1_700_000_000,
    tags: [['d', 'daybook:master']],
    content: 'Daybook account master v1',
  };
  try {
    const sig = (await signer.signEvent(template)).sig;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`daybook-master-v1|${pub}|${sig}`));
    const key = bytesToB64url(new Uint8Array(digest));
    try { localStorage.setItem(k, JSON.stringify({ v: 2, key })); } catch { /* ignore */ }
    return { key, epoch: 0 };
  } catch {
    // signer offline: ephemeral for this session (no backup decrypt until next login)
    return { key: bytesToB64url(crypto.getRandomValues(new Uint8Array(32))), epoch: 0 };
  }
}
/** Remote signer login (Amber NIP-55 / Bunker NIP-46 / NIP-07): uses the signer's pubkey,
 *  NIP-44-self keyring safe, no passphrase. Items are signed by the remote signer;
 *  snapshots/aks use the local per-calendar agent key (1 remote sign per edit). */
export async function bootstrapV5Remote(signer: NostrSigner, kind: SignerKind): Promise<V5Session> {
  const pubkey = await signer.getPublicKey();
  remoteCtx = { signer, pub: pubkey };
  keyCrypt = null;
  setActivePub(pubkey);
  try { localStorage.setItem(SIGNER_KIND_KEY, kind); } catch { /* ignore */ }
  const keyring = await loadKeyringSecure();
  const relays = getRelays();
  const npub = nip19.npubEncode(pubkey);
  dlog('login', `remote kind=${kind} pub=${short(pubkey)} keys=${keyring.all().length} relays=${relays.length}`);
  const masterKey = await remoteMasterKey(signer, pubkey);
  const enabled = isV5Enabled();
  if (enabled) {
    setV5Enabled(true);
    configureV5({ signer, keyring, masterKey, relays });
    try { localStorage.setItem(NPUB_KEY, npub); } catch { /* ignore */ }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event('daybook5:ready'));
  }
  return { signer, pubkey, npub, masterKey, keyring, relays, enabled };
}

export async function loginWithAmber(): Promise<V5Session> {
  const bridge = (window as unknown as { DaybookAmber?: import('./signer').Nip55Bridge }).DaybookAmber;
  if (!bridge) throw new Error('Amber nicht gefunden');
  const { AmberSigner } = await import('./signer');
  const pub = await new AmberSigner(bridge).getPublicKey();
  return bootstrapV5Remote(new AmberSigner(bridge, pub), 'amber');
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

export async function loginWithBunker(bunkerUrl: string, onAuth?: (url: string) => void): Promise<{ session: V5Session; close: () => void }> {
  const { connectBunker } = await import('./signer');
  const url = bunkerUrl.trim();
  let clientSecretKey: Uint8Array | undefined;
  try {
    const raw = localStorage.getItem('daybook5:bunkerSession');
    if (raw) {
      const s = JSON.parse(raw) as { sk?: string; url?: string };
      if (s.url === url && s.sk && /^[0-9a-f]{64}$/i.test(s.sk)) clientSecretKey = unhex(s.sk);
    }
  } catch { /* ignore */ }
  if (!clientSecretKey) clientSecretKey = generateSecretKey();
  try { localStorage.setItem('daybook5:bunkerSession', JSON.stringify({ sk: hex(clientSecretKey), url })); } catch { /* ignore */ }
  const signer = await connectBunker(url, { clientSecretKey, onAuth: (u) => onAuth?.(u) });
  const session = await bootstrapV5Remote(signer, 'bunker');
  return { session, close: () => { try { signer.close(); } catch { /* ignore */ } } };
}

/** Client-initiated bunker login (nostrconnect QR): URL to show + promise resolving once signer approves. */
export function createNostrConnect(relaysIn?: string[]): { url: string; connect: (onAuth?: (u: string) => void) => Promise<{ session: V5Session; close: () => void }> } {
  const sk = generateSecretKey();
  const clientPub = getPublicKey(sk);
  const relays = (relaysIn ?? getRelays()).filter((r) => /^wss?:\/\//.test(r));
  const secret = hex(crypto.getRandomValues(new Uint8Array(16)));
  const q = new URLSearchParams();
  for (const r of relays) q.append('relay', r);
  q.set('secret', secret);
  q.set('name', 'Daybook');
  q.set('perms', 'get_public_key,sign_event:30300,sign_event:30301,sign_event:30302,sign_event:30303,sign_event:30304,sign_event:30305,sign_event:30306,sign_event:30307,sign_event:30310,sign_event:30311,sign_event:30312,sign_event:30313,nip44_encrypt,nip44_decrypt');
  const url = `nostrconnect://${clientPub}?${q.toString()}`;
  return {
    url,
    connect: async (onAuth?: (u: string) => void) => {
      const { BunkerSigner } = await import('nostr-tools/nip46');
      const { SimplePool } = await import('nostr-tools/pool');
      const inner = await BunkerSigner.fromURI(sk, url, { pool: new SimplePool(), onauth: onAuth });
      const signer = new BunkerNostrSigner(inner);
      const session = await bootstrapV5Remote(signer, 'bunker');
      return { session, close: () => { try { signer.close(); } catch { /* ignore */ } } };
    },
  };
}

export function storedSignerKind(): SignerKind {
  try {
    const k = localStorage.getItem(SIGNER_KIND_KEY);
    return k === 'amber' || k === 'bunker' || k === 'nip07' ? k : 'local';
  } catch { return 'local'; }
}

export function teardownV5(): void {
  configureV5(null);
  keyCrypt = null;
  remoteCtx = null;
  lastKeysafe = '';
  pendingKeysafe = '';
  if (keysafeTimer) { clearTimeout(keysafeTimer); keysafeTimer = null; }
  keysafeBusy = false;
  try { localStorage.removeItem(NPUB_KEY); } catch { /* ignore */ }
}

export function v5Npub(): string {
  try { return localStorage.getItem(NPUB_KEY) ?? ''; } catch { return ''; }
}
