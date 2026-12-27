import {
  finalizeEvent, generateSecretKey, getEventHash, nip19, nip44,
  type Event as NostrEvent, type EventTemplate, type UnsignedEvent,
} from 'nostr-tools';
import type { NostrSigner } from './signer';
import { KINDS, SCHEMA_TAG } from './kinds';

export type ShareRole = 'read' | 'write';

export interface SharePayload {
  v: 5;
  cal: string;      // calendar id
  epoch: number;    // key generation
  key: string;      // base64url 32-byte calendar key
  role: ShareRole;
  name?: string;
  color?: string;
  /** older keys kept for decrypting legacy items at the same epoch */
  alts?: string[];
  createdAt?: number;
}

export interface InviteLinkData {
  cal: string;
  epoch: number;
  key: string;
  role: ShareRole;
}

// ——— base64url helpers ———

export function bytesToB64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlToBytes(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) throw new Error('invalid base64url');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** 32 random bytes, encoded base64url (43 chars) — safe in links. */
export function createCalendarKey(): string {
  return bytesToB64url(generateSecretKey());
}

export function calendarKeyBytes(payload: Pick<SharePayload, 'key'> | string): Uint8Array {
  const raw = typeof payload === 'string' ? payload : payload.key;
  let bytes: Uint8Array;
  try { bytes = b64urlToBytes(raw); } catch { throw new Error('calendar key must be 32 bytes'); }
  if (bytes.length !== 32) throw new Error('calendar key must be 32 bytes');
  return bytes;
}

// ——— symmetric NIP-44 with the calendar key as conversation key ———

export function encryptWithKey(keyB64: string, plaintext: string): string {
  return nip44.v2.encrypt(plaintext, calendarKeyBytes(keyB64));
}

export function decryptWithKey(keyB64: string, ciphertext: string): string {
  return nip44.v2.decrypt(ciphertext, calendarKeyBytes(keyB64));
}

export function encryptBody(keyB64: string, body: Record<string, unknown>): string {
  return encryptWithKey(keyB64, JSON.stringify(body));
}

export function decryptBody<T = Record<string, unknown>>(keyB64: string, content: string): T | null {
  try {
    const parsed: unknown = JSON.parse(decryptWithKey(keyB64, content));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

// ——— invite payload / link ———

export function buildSharePayload(input: {
  cal: string; epoch: number; key?: string; role?: ShareRole; name?: string; color?: string; createdAt?: number;
}): SharePayload {
  return {
    v: 5,
    cal: input.cal,
    epoch: input.epoch,
    key: input.key ?? createCalendarKey(),
    role: input.role ?? 'write',
    name: input.name,
    color: input.color,
    createdAt: input.createdAt,
  };
}

/** `#i=<cal>:<epoch>:<key>:<role>` — key lives only in the URL fragment. */
export function inviteFragment(p: InviteLinkData): string {
  return `#i=${encodeURIComponent(p.cal)}:${p.epoch}:${p.key}:${p.role}`;
}

export function inviteLink(baseUrl: string, p: InviteLinkData): string {
  return `${baseUrl.replace(/#.*$/, '').replace(/\/+$/, '')}/${inviteFragment(p)}`;
}

export function parseInviteFragment(input: string): InviteLinkData | null {
  const raw = input.includes('#') ? input.slice(input.indexOf('#') + 1) : input.replace(/^#/, '');
  if (!raw.startsWith('i=')) return null;
  const parts = raw.slice(2).split(':');
  if (parts.length < 3 || parts.length > 4) return null;
  const [calEnc, epochRaw, key, roleRaw] = parts;
  let cal: string;
  try { cal = decodeURIComponent(calEnc); } catch { return null; }
  const epoch = Number(epochRaw);
  if (!cal || !Number.isInteger(epoch) || epoch < 0) return null;
  if (key.length < 40 || !/^[A-Za-z0-9_-]+$/.test(key)) return null;
  const role: ShareRole = roleRaw === 'read' ? 'read' : 'write';
  return { cal, epoch, key, role };
}

// ——— compact invite code (works in installed PWA without deep links) ———

const uuidToBytes = (cal: string): Uint8Array | null => {
  const hex = cal.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) return null;
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const bytesToUuid = (b: Uint8Array): string => {
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** `DB5-…`: 54 bytes (v, role, 16B cal UUID, 4B epoch, 32B key) → 72 base64url chars. */
export function encodeInviteCode(p: InviteLinkData): string {
  const cal = uuidToBytes(p.cal);
  const key = calendarKeyBytes(p.key);
  if (!cal || !Number.isInteger(p.epoch) || p.epoch < 0 || p.epoch > 0xffffffff) {
    // fallback for non-UUID ids: base64url JSON
    const json = bytesToB64url(new TextEncoder().encode(JSON.stringify(p)));
    return `DB5J-${json}`;
  }
  const out = new Uint8Array(54);
  out[0] = 5;
  out[1] = p.role === 'read' ? 1 : 0;
  out.set(cal, 2);
  out[18] = (p.epoch >>> 24) & 0xff;
  out[19] = (p.epoch >>> 16) & 0xff;
  out[20] = (p.epoch >>> 8) & 0xff;
  out[21] = p.epoch & 0xff;
  out.set(key, 22);
  return `DB5-${bytesToB64url(out)}`;
}

export function decodeInviteCode(input: string): InviteLinkData | null {
  const t = input.trim().replace(/\s+/g, '');
  if (!t) return null;
  if (/^DB5J-/i.test(t)) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(b64urlToBytes(t.slice(5)))) as InviteLinkData;
      if (!parsed || typeof parsed.cal !== 'string' || !Number.isInteger(parsed.epoch)) return null;
      calendarKeyBytes(parsed.key);
      return { cal: parsed.cal, epoch: parsed.epoch, key: parsed.key, role: parsed.role === 'read' ? 'read' : 'write' };
    } catch { return null; }
  }
  if (!/^DB5-/i.test(t)) return null;
  let b: Uint8Array;
  try { b = b64urlToBytes(t.slice(4)); } catch { return null; }
  if (b.length !== 54 || b[0] !== 5) return null;
  const epoch = ((b[18] << 24) | (b[19] << 16) | (b[20] << 8) | b[21]) >>> 0;
  return {
    cal: bytesToUuid(b.slice(2, 18)),
    epoch,
    key: bytesToB64url(b.slice(22, 54)),
    role: b[1] === 1 ? 'read' : 'write',
  };
}

// ——— gift wrap (NIP-59 over any signer, incl. Amber/Bunker) ———

export interface WrapShareOptions {
  sender: NostrSigner;
  recipients: string[];
  payload: SharePayload;
  /** add the sender's own pubkey as recipient for new-device restore (default true) */
  includeSelf?: boolean;
  now?: number;
  /** randomize seal/wrap timestamps up to 2 days into the past (NIP-59); off in tests */
  randomizeTimestamps?: boolean;
}

const randPast = (nowSec: number, span = 2 * 24 * 3600) => nowSec - Math.floor(Math.random() * span);
const tag = (ev: { tags: string[][] }, name: string) => ev.tags.find((t) => t[0] === name)?.[1];

/** Build the inner `30310` share event, wrap into kind `1059` per recipient. */
export async function wrapShareInvites(opts: WrapShareOptions): Promise<NostrEvent[]> {
  const senderPub = await opts.sender.getPublicKey();
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const randomize = opts.randomizeTimestamps ?? true;
  const recipients = [...new Set(opts.recipients.map((r) => r.trim()))].filter(Boolean);
  if (opts.includeSelf !== false && !recipients.includes(senderPub)) recipients.push(senderPub);
  const wraps: NostrEvent[] = [];

  for (const recipient of recipients) {
    const d = `share:${opts.payload.cal}:${opts.payload.epoch}:${recipient}`;
    const rumor: UnsignedEvent = {
      pubkey: senderPub,
      kind: KINDS.share,
      created_at: now,
      tags: [
        ['d', d],
        ['p', recipient],
        ['v', SCHEMA_TAG],
        ['cal', opts.payload.cal],
        ['epoch', String(opts.payload.epoch)],
        ['role', opts.payload.role],
        ['t', 'daybook-share'],
      ],
      content: JSON.stringify(opts.payload),
    };
    const rumorWithId = { ...rumor, id: getEventHash(rumor) };
    const sealTpl: EventTemplate = {
      kind: 13,
      created_at: randomize ? randPast(now) : now,
      tags: [],
      content: await opts.sender.nip44Encrypt(recipient, JSON.stringify(rumorWithId)),
    };
    const seal = await opts.sender.signEvent(sealTpl);
    const wrapKey = generateSecretKey();
    const wrapTpl: EventTemplate = {
      kind: 1059,
      created_at: randomize ? randPast(now) : now,
      tags: [['p', recipient]],
      content: nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, recipient)),
    };
    wraps.push(finalizeEvent(wrapTpl, wrapKey));
  }
  return wraps;
}

/** Same key payload as `wrapShareInvites`, but as a plain NIP-44-encrypted 30310 event.
 *  Fallback for relays (e.g. strfry) that accept kind 1059 with OK but do not store it. */
export async function sealOpenInvites(opts: WrapShareOptions): Promise<NostrEvent[]> {
  const senderPub = await opts.sender.getPublicKey();
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const recipients = [...new Set(opts.recipients.map((r) => r.trim()))].filter(Boolean);
  if (opts.includeSelf !== false && !recipients.includes(senderPub)) recipients.push(senderPub);
  const out: NostrEvent[] = [];
  for (const recipient of recipients) {
    const cipher = await opts.sender.nip44Encrypt(recipient, JSON.stringify(opts.payload));
    out.push(await opts.sender.signEvent({
      kind: KINDS.share,
      created_at: now,
      tags: [
        ['p', recipient],
        ['t', 'daybook-key'],
        ['cal', opts.payload.cal],
        ['epoch', String(opts.payload.epoch)],
        ['role', opts.payload.role],
        ['from', senderPub],
      ],
      content: cipher,
    }));
  }
  return out;
}

export interface OpenedShare {
  payload: SharePayload;
  sender: string;
  rumor: {
    id?: string; pubkey: string; kind: number; created_at: number; tags: string[][]; content: string;
  };
}

/** Unwrap kind 1059 addressed to us with our signer (Amber/Bunker/local all work). */
export async function unwrapShareInvite(wrap: NostrEvent, recipient: NostrSigner): Promise<OpenedShare> {
  const myPub = await recipient.getPublicKey();
  if (wrap.kind !== 1059) throw new Error('not a gift wrap (kind 1059)');
  const p = tag(wrap, 'p');
  if (p && p !== myPub) throw new Error('wrap is for another recipient');
  const sealJson = await recipient.nip44Decrypt(wrap.pubkey, wrap.content);
  const seal = JSON.parse(sealJson) as NostrEvent;
  if (!seal || seal.kind !== 13) throw new Error('bad seal');
  const rumorJson = await recipient.nip44Decrypt(seal.pubkey, seal.content);
  const rumor = JSON.parse(rumorJson) as OpenedShare['rumor'];
  if (rumor.kind !== KINDS.share) throw new Error('not a share event');
  if (tag(rumor, 'v') !== SCHEMA_TAG) throw new Error('unsupported share schema');
  const payload = JSON.parse(rumor.content) as SharePayload;
  if (payload.v !== 5 || payload.cal !== tag(rumor, 'cal') || String(payload.epoch) !== tag(rumor, 'epoch')) {
    throw new Error('share payload mismatch');
  }
  calendarKeyBytes(payload); // validate key length
  return { payload, sender: seal.pubkey, rumor };
}

/** Rotate: new epoch + fresh key, invite remaining members (and self). */
export async function rotateCalendar(opts: {
  sender: NostrSigner;
  cal: string;
  epoch: number;
  remaining: string[];
  role?: ShareRole;
  name?: string;
  color?: string;
  now?: number;
  randomizeTimestamps?: boolean;
}): Promise<{ epoch: number; key: string; payload: SharePayload; wraps: NostrEvent[] }> {
  const epoch = opts.epoch + 1;
  const payload = buildSharePayload({
    cal: opts.cal, epoch, role: opts.role ?? 'write', name: opts.name, color: opts.color, createdAt: opts.now,
  });
  const wraps = await wrapShareInvites({
    sender: opts.sender, recipients: opts.remaining, payload,
    now: opts.now, randomizeTimestamps: opts.randomizeTimestamps,
  });
  return { epoch, key: payload.key, payload, wraps };
}

// ——— keyring ———

export class CalendarKeyring {
  private byCal = new Map<string, Map<number, { key: string; role: ShareRole }>>();
  private labels = new Map<string, { name?: string; color?: string }>();
  private alts = new Map<string, string[]>();

  /** Remember display name/color per calendar (survives resurrects). */
  setLabel(cal: string, name?: string, color?: string): void {
    const cur = this.labels.get(cal) ?? {};
    if (name) cur.name = name;
    if (color) cur.color = color;
    if (cur.name || cur.color) this.labels.set(cal, cur);
  }

  label(cal: string): { name?: string; color?: string } {
    return this.labels.get(cal) ?? {};
  }

  hasAlts(cal: string): boolean {
    return (this.alts.get(cal)?.length ?? 0) > 0;
  }

  add(payload: SharePayload): void {
    calendarKeyBytes(payload);
    let m = this.byCal.get(payload.cal);
    if (!m) { m = new Map(); this.byCal.set(payload.cal, m); }
    const cur = m.get(payload.epoch);
    if (cur && cur.key !== payload.key) {
      // same epoch, new key (e.g. key was regenerated): keep the old one as decrypt fallback
      const list = this.alts.get(payload.cal) ?? [];
      if (!list.includes(cur.key)) list.push(cur.key);
      for (const a of payload.alts ?? []) if (!list.includes(a)) list.push(a);
      this.alts.set(payload.cal, list);
    }
    for (const a of payload.alts ?? []) {
      if (a === payload.key) continue;
      const list = this.alts.get(payload.cal) ?? [];
      if (!list.includes(a)) list.push(a);
      this.alts.set(payload.cal, list);
    }
    // incoming/write wins for encryption; old keys stay as fallback
    if (!cur || (cur.role === 'read' && payload.role === 'write') || cur.key !== payload.key) m.set(payload.epoch, { key: payload.key, role: payload.role });
    if (payload.name || payload.color) this.setLabel(payload.cal, payload.name, payload.color);
  }

  current(cal: string): { epoch: number; key: string; role: ShareRole } | null {
    const m = this.byCal.get(cal);
    if (!m || m.size === 0) return null;
    const maxEpoch = Math.max(...m.keys());
    const v = m.get(maxEpoch)!;
    return { epoch: maxEpoch, ...v };
  }

  keyFor(cal: string, epoch: number): string | null {
    return this.byCal.get(cal)?.get(epoch)?.key ?? null;
  }

  /** Primary key first, then older keys (best-effort decrypt). */
  keysFor(cal: string, epoch: number): string[] {
    const primary = this.keyFor(cal, epoch);
    const list = this.alts.get(cal) ?? [];
    return primary ? [primary, ...list.filter((k) => k !== primary)] : [...list];
  }

  epochs(cal: string): number[] {
    return [...(this.byCal.get(cal)?.keys() ?? [])].sort((a, b) => a - b);
  }

  remove(cal: string, epoch: number): void {
    this.byCal.get(cal)?.delete(epoch);
  }

  clear(): void {
    this.byCal.clear();
    this.alts.clear();
    this.labels.clear();
  }

  /** All stored keys as share payloads (for persistence/settings export). */
  all(): SharePayload[] {
    const out: SharePayload[] = [];
    for (const [cal, m] of this.byCal) {
      const lb = this.labels.get(cal) ?? {};
      const alt = this.alts.get(cal);
      for (const [epoch, v] of m) out.push({ v: 5, cal, epoch, key: v.key, role: v.role, ...lb, ...(alt && alt.length ? { alts: alt } : {}) });
    }
    return out;
  }
}

/** Parse a share event (already decrypted rumor) without giftwrap, e.g. replayed inner copy. */
export function parseShareRumor(rumor: { kind: number; tags: string[][]; content: string }): SharePayload | null {
  if (rumor.kind !== KINDS.share || tag(rumor, 'v') !== SCHEMA_TAG) return null;
  try {
    const p = JSON.parse(rumor.content) as SharePayload;
    if (p.v !== 5 || p.cal !== tag(rumor, 'cal') || String(p.epoch) !== tag(rumor, 'epoch')) return null;
    calendarKeyBytes(p);
    return p;
  } catch {
    return null;
  }
}

/** Devices (other npubs of mine) that should automatically receive every calendar key. */
export const DEVICES_KEY = 'daybook5:devices';
export function getDevicePubkeys(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(DEVICES_KEY) ?? '[]') as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)) : [];
  } catch { return []; }
}
export function setDevicePubkeys(list: string[]): string[] {
  const clean = [...new Set(list.filter((x) => /^[0-9a-f]{64}$/.test(x)))];
  try { localStorage.setItem(DEVICES_KEY, JSON.stringify(clean)); } catch { /* ignore */ }
  return clean;
}
export function addDeviceAddress(input: string): { ok: boolean; pubkey?: string; error?: string } {
  const a = input.trim();
  let pub: string | null = null;
  if (/^[0-9a-f]{64}$/i.test(a)) pub = a.toLowerCase();
  else {
    try {
      const d = nip19.decode(a);
      if (d.type === 'npub') pub = String(d.data).toLowerCase();
    } catch { /* ignore */ }
  }
  if (!pub) return { ok: false, error: 'Bitte npub1… der Sync-Adresse einfügen' };
  const cur = getDevicePubkeys();
  if (!cur.includes(pub)) setDevicePubkeys([...cur, pub]);
  return { ok: true, pubkey: pub };
}
