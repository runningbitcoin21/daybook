import {
  finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event, type EventTemplate,
} from 'nostr-tools';
import { BunkerSigner, parseBunkerInput, type BunkerPointer } from 'nostr-tools/nip46';
import * as nip49 from 'nostr-tools/nip49';
import { decode } from 'nostr-tools/nip19';
import { SimplePool } from 'nostr-tools';
import { deriveIdentity, exportMaster, type Identity } from '@/lib/crypto';

/** One interface for all signers: local, Amber (NIP-55), Bunker (NIP-46), browser extension (NIP-07). */
export interface NostrSigner {
  readonly kind: 'local' | 'amber' | 'bunker' | 'nip07';
  getPublicKey(): Promise<string>;
  signEvent(template: EventTemplate): Promise<Event>;
  nip44Encrypt(pubkey: string, plaintext: string): Promise<string>;
  nip44Decrypt(pubkey: string, ciphertext: string): Promise<string>;
  close?(): Promise<void>;
}

export class LocalSigner implements NostrSigner {
  readonly kind = 'local' as const;
  private readonly sk: Uint8Array;
  private cached?: string;

  constructor(secretKey: Uint8Array) {
    if (secretKey.length !== 32) throw new Error('secret key must be 32 bytes');
    this.sk = secretKey;
  }

  async getPublicKey(): Promise<string> {
    this.cached ??= getPublicKey(this.sk);
    return this.cached;
  }

  async signEvent(template: EventTemplate): Promise<Event> {
    return finalizeEvent(template, this.sk);
  }

  async nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    const key = nip44.v2.utils.getConversationKey(this.sk, pubkey);
    return nip44.v2.encrypt(plaintext, key);
  }

  async nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    const key = nip44.v2.utils.getConversationKey(this.sk, pubkey);
    return nip44.v2.decrypt(ciphertext, key);
  }

  /** Raw key — only for NIP-49 export/import; never log it. */
  exportSecret(): Uint8Array {
    return this.sk;
  }
}

/** Browser extension signer (NIP-07 / window.nostr). */
export interface Nip07Provider {
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<Event>;
  nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

export class Nip07Signer implements NostrSigner {
  readonly kind = 'nip07' as const;
  constructor(private readonly provider: Nip07Provider) {}

  getPublicKey(): Promise<string> {
    return this.provider.getPublicKey();
  }

  signEvent(template: EventTemplate): Promise<Event> {
    return this.provider.signEvent(template);
  }

  async nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    if (!this.provider.nip44) throw new Error('extension has no NIP-44 support');
    return this.provider.nip44.encrypt(pubkey, plaintext);
  }

  async nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    if (!this.provider.nip44) throw new Error('extension has no NIP-44 support');
    return this.provider.nip44.decrypt(pubkey, ciphertext);
  }
}

/** Android NIP-55 bridge (Amber). Native side returns JSON strings. */
export interface Nip55Bridge {
  getPublicKey(permissions?: unknown): Promise<string>;
  signEvent(eventJson: string, currentUser?: string): Promise<string>;
  nip44Encrypt(pubkey: string, plaintext: string, currentUser?: string): Promise<string>;
  nip44Decrypt(pubkey: string, ciphertext: string, currentUser?: string): Promise<string>;
}

export class AmberSigner implements NostrSigner {
  readonly kind = 'amber' as const;
  constructor(private readonly bridge: Nip55Bridge, private readonly pubkey?: string) {}

  async getPublicKey(): Promise<string> {
    if (this.pubkey) return this.pubkey;
    return this.bridge.getPublicKey();
  }

  async signEvent(template: EventTemplate): Promise<Event> {
    const json = await this.bridge.signEvent(JSON.stringify(template), this.pubkey);
    const ev = JSON.parse(json) as Event;
    if (!ev || typeof ev.id !== 'string' || typeof ev.sig !== 'string') throw new Error('Amber returned no signed event');
    return ev;
  }

  nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    return this.bridge.nip44Encrypt(pubkey, plaintext, this.pubkey);
  }

  nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    return this.bridge.nip44Decrypt(pubkey, ciphertext, this.pubkey);
  }
}

/** NIP-46 remote signer. Keeps the client key on this device. */
export class BunkerNostrSigner implements NostrSigner {
  readonly kind = 'bunker' as const;
  constructor(private readonly inner: BunkerSigner) {}
  getPublicKey() { return this.inner.getPublicKey(); }
  async signEvent(t: EventTemplate) { return (await this.inner.signEvent(t)) as Event; }
  nip44Encrypt(pub: string, text: string) { return this.inner.nip44Encrypt(pub, text); }
  nip44Decrypt(pub: string, text: string) { return this.inner.nip44Decrypt(pub, text); }
  close() { return this.inner.close(); }
}

export interface ConnectBunkerOptions {
  clientSecretKey?: Uint8Array;
  onAuth?: (url: string) => void;
  pool?: SimplePool;
}

export async function connectBunker(bunkerUrl: string, opts: ConnectBunkerOptions = {}): Promise<BunkerNostrSigner> {
  const bp: BunkerPointer | null = await parseBunkerInput(bunkerUrl.trim());
  if (!bp) throw new Error('invalid bunker URL');
  const sk = opts.clientSecretKey ?? generateSecretKey();
  const inner = BunkerSigner.fromBunker(sk, bp, { pool: opts.pool ?? new SimplePool(), onauth: opts.onAuth });
  await inner.getPublicKey(); // handshake (may prompt in signer)
  return new BunkerNostrSigner(inner);
}

// ——— NIP-49 (ncryptsec) ———

export function encryptNsec(secretKey: Uint8Array, password: string, logn = 16): string {
  return nip49.encrypt(secretKey, password, logn);
}

export function decryptNsec(ncryptsec: string, password: string): LocalSigner {
  return new LocalSigner(nip49.decrypt(ncryptsec.trim(), password));
}

// ——— v4 passphrase migration ———

const fromB64 = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toHex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Deterministic secp256k1 key from the v4 passphrase so "same passphrase = same account"
 * keeps working after migration. The v4 master key (PBKDF2, fixed salt) is hashed with a
 * domain separator and reduced into the curve order.
 */
export async function deriveLegacyNostrKey(passphrase: string): Promise<LocalSigner> {
  return deriveLegacyNostrKeyFromIdentity(await deriveIdentity(passphrase));
}

export async function deriveLegacyNostrKeyFromIdentity(id: Identity): Promise<LocalSigner> {
  const masterB64 = await exportMaster(id);
  const raw = fromB64(masterB64);
  for (let i = 0; i < 32; i += 1) {
    const input = new TextEncoder().encode(`daybook-v4-nostr:${toHex(raw)}:${i}`);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
    try {
      getPublicKey(h); // rejects zero/out-of-range scalars (2^-128 chance)
      return new LocalSigner(h);
    } catch {
      // try next counter deterministically
    }
  }
  throw new Error('could not derive key');
}

export function newLocalSigner(): LocalSigner {
  return new LocalSigner(generateSecretKey());
}


/** Wires window.DaybookAmber to the native Capacitor plugin (APK only). Call once at startup. */
export function installAmberBridge(): void {
  const g = globalThis as unknown as { Capacitor?: { Plugins?: { Amber?: Record<string, (o: Record<string, unknown>) => Promise<unknown>> } }; DaybookAmber?: Nip55Bridge };
  const p = g.Capacitor?.Plugins?.Amber;
  if (!p || g.DaybookAmber) return;
  const str = (v: unknown) => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.event === 'string') return o.event;
      if (typeof o.result === 'string') return o.result;
      if (typeof o.value === 'string') return o.value;
    }
    return String(v ?? '');
  };
  // Serialize + pace intents: Amber rejects bursts ("too many requests from <pkg>"). Content-Resolver calls
  // are fast; 700 ms spacing is invisible for one edit and keeps multi-request flows under the limit.
  let chain: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const paced = <T>(fn: () => Promise<T>, label = 'amber'): Promise<T> => {
    const run = async () => {
      const wait = Math.max(0, 700 - (Date.now() - lastAt));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastAt = Date.now();
      const t0 = Date.now();
      try { const r = await fn(); log(`${label}+${Date.now() - t0}ms`); return r; }
      catch (e) { log(`${label} FAIL ${e instanceof Error ? e.message : String(e)}`); throw e; }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => undefined);
    return p;
  };
  const log = (m: string) => {
    try {
      const raw = localStorage.getItem('daybook5:signLog');
      const arr = raw ? (JSON.parse(raw) as { m: string; t: number }[]) : [];
      arr.push({ m, t: Date.now() });
      localStorage.setItem('daybook5:signLog', JSON.stringify(arr.slice(-30)));
    } catch { /* ignore */ }
  };
  g.DaybookAmber = {
    async getPublicKey() {
      const raw = str(await p.getPublicKey({}));
      log('getPublicKey');
      if (raw.startsWith('npub1')) { try { return decode(raw).data as string; } catch { /* keep */ } }
      return raw;
    },
    async signEvent(eventJson: string, currentUser?: string) {
      return paced(async () => str(await p.signEvent({ event: eventJson, currentUser: currentUser ?? '' })), 'sign_event');
    },
    async nip44Encrypt(pubkey: string, plaintext: string, currentUser?: string) {
      return paced(async () => str(await p.nip44Encrypt({ pubkey, plaintext, currentUser: currentUser ?? '' })), 'nip44_encrypt');
    },
    async nip44Decrypt(pubkey: string, ciphertext: string, currentUser?: string) {
      void pubkey;
      return paced(async () => str(await p.nip44Decrypt({ ciphertext, currentUser: currentUser ?? '' })), 'nip44_decrypt');
    },
  };
}
