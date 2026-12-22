import { finalizeEvent, type EventTemplate } from 'nostr-tools';
import type { Event as NostrEvent } from 'nostr-tools';
import { addressFor, SCHEMA_TAG, typeForKind, kindForType, type ItemType } from './kinds';

export interface ItemInput {
  type: ItemType;
  id: string;
  iso?: string; // required for habitLog
  body: Record<string, unknown> | null; // null = tombstone
  /** Pre-encrypted content (NIP-44 with the calendar key); adds the `enc` tag. */
  encryptedContent?: string;
  cal?: string | null; // calendar id / '' for master
  epoch?: number;
  createdAt?: number; // seconds
  deleted?: boolean;
  extraTags?: string[][];
  /** Logical revision (ms) inside encrypted body + tag; merge uses this, not created_at. */
  rev?: number;
}

export interface ItemDraft {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export interface ParsedItem {
  type: ItemType;
  kind: number;
  d: string;
  id: string;
  iso?: string;
  cal: string;
  epoch: number;
  body: Record<string, unknown> | null;
  deleted: boolean;
  content: string;
  encrypted: boolean;
  createdAt: number;
  author: string;
  eventId: string;
  rev: number;
}

const nowSec = () => Math.floor(Date.now() / 1000);

export function buildItemDraft(input: ItemInput): ItemDraft {
  const d = addressFor(input.type, input.id, input.iso);
  const deleted = input.deleted === true || input.body === null;
  const tags: string[][] = [
    ['d', d],
    ['v', SCHEMA_TAG],
    ['t', 'daybook'],
  ];
  if (input.cal) {
    tags.push(['cal', input.cal]);
    // single-letter tag: relays only index '#'-filters for single-letter tags
    tags.push(['c', input.cal]);
  }
  if (input.epoch != null) tags.push(['epoch', String(input.epoch)]);
  if (input.encryptedContent != null && !deleted) tags.push(['enc', 'nip44']);
  if (input.rev != null) tags.push(['rev', String(input.rev)]);
  if (deleted) tags.push(['deleted', '1']);
  for (const t of input.extraTags ?? []) tags.push(t);
  return {
    kind: kindForType(input.type),
    created_at: input.createdAt ?? nowSec(),
    tags,
    content: deleted ? '' : input.encryptedContent ?? JSON.stringify(input.body ?? {}),
  };
}

export function signItem(secretKey: Uint8Array, input: ItemInput): NostrEvent {
  return finalizeEvent(buildItemDraft(input) as EventTemplate, secretKey);
}

const tag = (ev: { tags: string[][] }, name: string): string | undefined =>
  ev.tags.find((t) => t[0] === name)?.[1];

export interface ParseItemOptions {
  /** Required to read NIP-44-encrypted content; without it `body` stays null. */
  decrypt?: (ciphertext: string) => string;
}

/** Parse an addressable daybook item; returns null for unrelated/invalid events. */
export function parseItemEvent(ev: NostrEvent, opts: ParseItemOptions = {}): ParsedItem | null {
  const type = typeForKind(ev.kind);
  if (!type) return null;
  const d = tag(ev, 'd');
  if (!d) return null;
  if (tag(ev, 'v') !== SCHEMA_TAG) return null;
  const deleted = tag(ev, 'deleted') === '1' || ev.content === '';
  const encrypted = !deleted && tag(ev, 'enc') === 'nip44';
  let body: Record<string, unknown> | null = null;
  if (!deleted) {
    if (encrypted && !opts.decrypt) {
      body = null;
    } else {
      try {
        const plain = encrypted ? opts.decrypt!(ev.content) : ev.content;
        const parsed: unknown = JSON.parse(plain);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        body = parsed as Record<string, unknown>;
      } catch {
        return null;
      }
    }
  }
  let id: string;
  let iso: string | undefined;
  if (type === 'habitLog') {
    const m = /^habit:(.+):(\d{4}-\d{2}-\d{2})$/.exec(d);
    if (!m) return null;
    id = m[1];
    iso = m[2];
  } else {
    id = d.replace(/^[a-z]+:/, '');
    if (!id) return null;
  }
  const epochRaw = Number(tag(ev, 'epoch') ?? '0');
  return {
    type,
    kind: ev.kind,
    d,
    id,
    iso,
    cal: tag(ev, 'cal') || tag(ev, 'c') || '',
    epoch: Number.isFinite(epochRaw) ? epochRaw : 0,
    body,
    deleted,
    content: ev.content,
    encrypted,
    createdAt: ev.created_at,
    author: ev.pubkey,
    eventId: ev.id,
    rev: Number(tag(ev, 'rev') ?? (body && typeof body.rev === 'number' ? body.rev : 0)) || 0,
  };
}

/** LWW by logical rev (fallback created_at, tie id). */
export function newerItem(
  a: { rev?: number; created_at: number; id: string },
  b: { rev?: number; created_at: number; id: string },
): boolean {
  const ra = a.rev ?? 0, rb = b.rev ?? 0;
  if (ra && rb && ra !== rb) return ra > rb;
  return isNewerEvent(a, b);
}

/** Addressable replaceable LWW: newer created_at wins; tie -> lowest id (NIP-01). */
export function isNewerEvent(
  a: { created_at: number; id: string },
  b: { created_at: number; id: string },
): boolean {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id < b.id;
}

/** Next created_at for a local edit: monotonically above what we've seen. */
export function isTimeFuzz(): boolean {
  try { return localStorage.getItem('daybook5:fuzz') === '1'; } catch { return false; }
}

export function nextCreatedAt(seen?: number, now = nowSec()): number {
  if (seen != null && seen >= now) return seen + 1;
  const fuzz = isTimeFuzz() ? Math.floor(Math.random() * 901) : 0;
  return Math.max(1, now - fuzz);
}
