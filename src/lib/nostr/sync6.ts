// Sync v6 helpers: snapshot index (d->rev), cal manifest (epoch/keys), device ack.
// All events encrypted with the calendar key (calendar root row = cal itself).
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools';
import { markCalRevoked, resolveCalRevoked } from './revokedCals';
import { KINDS, type ItemType } from './kinds';
import type { DexieItemStore, ItemRow } from './dexie';
import type { CalendarKeyring, SharePayload } from './sharing';
import { decryptBody, decryptWithKey, encryptWithKey } from './sharing';
import type { NostrSigner } from './signer';
import type { RelayClient } from './relay';
import { agentSigner } from './agent';
import { dlog } from './debugLog';

export const SNAP_CHUNK = 420; // entries per chunk (~20 KB)

export interface Ctx {
  store: DexieItemStore;
  keyring: CalendarKeyring;
  signer: NostrSigner;
  now: () => number;
}

export type Entry = [d: string, rev: number];
export interface SnapHeader { v: 6; rev: number; ts: number; epoch: number; count: number; chunks: string[] }
export interface SnapData { header: SnapHeader; entries: Entry[] }
export interface PeerAck { pub: string; epoch: number; count: number; hash: string; ts: number }

export function fnv(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function rowRev(r: ItemRow): number {
  return r.rev || (r.body && typeof r.body.rev === 'number' ? r.body.rev : 0) || r.createdAt * 1000;
}

export function localEntries(rows: ItemRow[], cal: string): Entry[] {
  return rows.filter((r) => r.cal === cal).map((r) => [r.d, rowRev(r)] as Entry);
}

export function stateHash(entries: Entry[]): string {
  const sorted = [...entries].sort((a, b) => a[0].localeCompare(b[0]));
  return fnv(sorted.map(([d, rev]) => `${d}=${rev}`).join('\n'));
}

function calKey(ctx: Ctx, cal: string): { key: string; epoch: number } | null {
  const cur = ctx.keyring.current(cal);
  return cur ? { key: cur.key, epoch: cur.epoch } : null;
}

export function keyhashOf(key: string, alts?: string[]): string {
  return fnv(`${key}|${(alts ?? []).join(',')}`);
}

async function enc(ctx: Ctx, cal: string, obj: unknown): Promise<{ key: string; epoch: number; content: string } | null> {
  const k = calKey(ctx, cal);
  if (!k) return null;
  return { ...k, content: encryptWithKey(k.key, JSON.stringify(obj)) };
}

function decRaw(ctx: Ctx, cal: string, ct: string): unknown | null {
  for (const k of ctx.keyring.keysFor(cal, ctx.keyring.current(cal)?.epoch ?? 0)) {
    try { return JSON.parse(decryptWithKey(k, ct)) as unknown; } catch { /* next */ }
  }
  const cur = ctx.keyring.current(cal);
  if (!cur) return null;
  try { return JSON.parse(decryptWithKey(cur.key, ct)) as unknown; } catch { return null; }
}

function dec(ctx: Ctx, cal: string, ct: string): Record<string, unknown> | null {
  for (const k of ctx.keyring.keysFor(cal, ctx.keyring.current(cal)?.epoch ?? 0)) {
    const b = decryptBody(k, ct);
    if (b) return b;
  }
  const cur = ctx.keyring.current(cal);
  return cur ? decryptBody(cur.key, ct) : null;
}

/** Snapshot events for a calendar (header + chunks). Deterministic chunking = addressable chunks overwritten in place. */
export async function buildSnapshot(ctx: Ctx, cal: string, pub: string, tsOverride?: number): Promise<{ events: NostrEvent[]; header: SnapHeader; hash: string } | null> {
  const k = calKey(ctx, cal);
  if (!k) return null;
  const ag = agentSigner(cal);
  const agPub = await ag.getPublicKey();
  void pub;
  const rows = await ctx.store.list(undefined, cal);
  const entries = localEntries(rows, cal);
  const header: SnapHeader = {
    v: 6,
    rev: entries.reduce((m, [, r]) => Math.max(m, r), 0),
    ts: tsOverride ?? Math.floor(ctx.now() / 1000),
    epoch: k.epoch,
    count: entries.length,
    chunks: [],
  };
  const events: NostrEvent[] = [];
  for (let i = 0; i * SNAP_CHUNK < Math.max(1, entries.length); i += 1) {
    const part = entries.slice(i * SNAP_CHUNK, (i + 1) * SNAP_CHUNK);
    const json = JSON.stringify(part);
    header.chunks.push(fnv(json));
    events.push(await agentSigner(cal).signEvent({
      kind: KINDS.snapChunk,
      created_at: header.ts,
      tags: [['d', `snap:${cal}:${header.ts}:${agPub.slice(0, 8)}:${i}`], ['c', cal], ['v', 'v6'], ['enc', 'nip44'], ['epoch', String(k.epoch)]],
      content: encryptWithKey(k.key, json),
    }));
  }
  if (entries.length === 0) header.chunks = [fnv('[]')];
  const headerEv = await agentSigner(cal).signEvent({
    kind: KINDS.snap,
    created_at: header.ts,
    tags: [['d', `snap:${cal}`], ['c', cal], ['v', 'v6'], ['enc', 'nip44'], ['epoch', String(k.epoch)], ['rev', String(header.rev)], ['count', String(header.count)]],
    content: encryptWithKey(k.key, JSON.stringify(header)),
  });
  events.push(headerEv);
  const hash = fnv(JSON.stringify(entries));
  return { events, header, hash };
}

/** Read + verify a snapshot from relay events. Returns null if header/chunks corrupt. */
export function parseSnapshot(ctx: Ctx, cal: string, events: NostrEvent[]): SnapData | null {
  const headerEvs = events.filter((e) => e.kind === KINDS.snap && e.tags.some((t) => t[0] === 'd' && t[1] === `snap:${cal}`))
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1));
  for (const he of headerEvs) {
    const body = dec(ctx, cal, he.content) as unknown as SnapHeader | null;
    if (!body || body.v !== 6 || !Array.isArray(body.chunks)) continue;
    const entries: Entry[] = [];
    let ok = true;
    for (let i = 0; i < body.chunks.length; i += 1) {
      const dNew = `snap:${cal}:${body.ts}:${he.pubkey.slice(0, 8)}:${i}`; const dOld = `snap:${cal}:${body.ts}:${i}`; const dOld0 = `snap:${cal}:${i}`;
      const ce = events.filter((e) => e.kind === KINDS.snapChunk && e.tags.some((t) => t[0] === 'd' && (t[1] === dNew || t[1] === dOld || t[1] === dOld0)))
        .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))[0];
      if (!ce) { ok = false; break; }
      const plain = decRaw(ctx, cal, ce.content);
      if (!plain || !Array.isArray(plain)) { ok = false; break; }
      const json = JSON.stringify(plain);
      if (fnv(json) !== body.chunks[i]) { ok = false; break; }
      for (const it of plain as unknown as Entry[]) if (Array.isArray(it) && typeof it[0] === 'string') entries.push([it[0], Number(it[1]) || 0]);
    }
    if (ok && typeof body.count === 'number' && body.count !== entries.length) ok = false;
    if (ok) return { header: body, entries };
  }
  return null;
}

export interface SnapshotFetch { headerEv: NostrEvent; chunkEvs: NostrEvent[]; hash: string }

/** Fetch header, then only the chunks we don't have cached (cached in meta by chunk address+hash). */
const snapMem = new Map<string, { id: string; entries: Entry[]; hash: string }>();

export async function fetchSnapshot(ctx: Ctx, pub: string, cal: string, client: RelayClient, relays: string[], preloaded?: NostrEvent): Promise<{ data: SnapData; hash: string; cached: boolean } | null> {
  const h = preloaded ? [preloaded] : await client.query({ kinds: [KINDS.snap], '#d': [`snap:${cal}`], limit: 5 }, relays).catch(() => [] as NostrEvent[]);
  if (h.length === 0) return null;
  const newest = h.sort((a, b) => b.created_at - a.created_at)[0];
  const body = dec(ctx, cal, newest.content) as unknown as SnapHeader | null;
  if (!body || !Array.isArray(body.chunks)) return null;
  const cacheKey = `v6:snapCache:${pub}`;
  const memKey = `${pub}:${cal}`;
  if (body.count === 0) {
    const data = parseSnapshot(ctx, cal, [newest]);
    return data ? { data, hash: stateHash(data.entries), cached: false } : null;
  }
  const wp = newest.pubkey.slice(0, 8);
  const cacheId = `${body.ts}:${wp}:${body.count}:${body.chunks.length}:${body.chunks[0] ?? ''}`;
  const memHit = snapMem.get(memKey);
  if (memHit && memHit.id === cacheId) return { data: { header: body, entries: memHit.entries }, hash: memHit.hash, cached: true };
  const cache = (await ctx.store.getMeta<Record<string, { ts: number; id?: string; entries: Entry[]; hash: string }>>(cacheKey)) ?? {};
  const hit = cache[cal];
  if (hit && hit.ts === body.ts && (hit as { id?: string }).id === cacheId) {
    snapMem.set(memKey, { id: cacheId, entries: hit.entries, hash: hit.hash });
    return { data: { header: body, entries: hit.entries }, hash: hit.hash, cached: true };
  }
  const dlist = body.chunks.flatMap((_, i) => [`snap:${cal}:${body.ts}:${wp}:${i}`, `snap:${cal}:${body.ts}:${i}`, `snap:${cal}:${i}`]);
  const chunks = await client.queryFast({ kinds: [KINDS.snapChunk], '#d': dlist, limit: 100 }, relays, 2500).catch(() => [] as NostrEvent[]);
  const data = parseSnapshot(ctx, cal, [newest, ...chunks]);
  if (!data) return null;
  const hash = stateHash(data.entries);
  snapMem.set(memKey, { id: cacheId, entries: data.entries, hash });
  cache[cal] = { ts: body.ts, id: cacheId, entries: data.entries, hash };
  await ctx.store.setMeta(cacheKey, cache);
  return { data, hash, cached: false };
}

/** Publish snapshot only if local state hash differs from what we published before. */
export async function publishSnapshotIfChanged(ctx: Ctx, pub: string, cal: string, client: RelayClient, relays: string[]): Promise<{ sent: number; hash: string; count: number } | null> {
  const key = `v6:snapPub:${pub}`;
  const prev = (await ctx.store.getMeta<Record<string, string>>(key)) ?? {};
  const rows = await ctx.store.list(undefined, cal);
  const entries = localEntries(rows, cal);
  const hash = stateHash(entries);
  if (prev[cal] === hash) return { sent: 0, hash, count: entries.length };
  // anti-downgrade: never republish a snapshot that shrank by >50% (partial restore / undecryptable
  // rows / IDB hiccup would otherwise overwrite a good snapshot on relay for every device)
  const cntKey = `v6:snapCount:${pub}`;
  const counts = (await ctx.store.getMeta<Record<string, number>>(cntKey)) ?? {};
  const prevCount = counts[cal] ?? 0;
  const locked = rows.some((r) => !r.deleted && !r.body);
  if (locked || (prevCount >= 20 && entries.length < prevCount * 0.8)) {
    dlog('publish', `skip partial cal=${cal.slice(0, 8)} ${prevCount}->${entries.length} locked=${locked}`);
    return null;
  }

  const tsKey = `v6:snapTs:${pub}`;
  const prevTsMap = (await ctx.store.getMeta<Record<string, number>>(tsKey)) ?? {};
  const tsNow = Math.max(Math.floor(ctx.now() / 1000), (prevTsMap[cal] ?? 0) + 1);
  const built = await buildSnapshot(ctx, cal, pub, tsNow);
  if (!built) return null;
  let sent = 0;
  // publish header+chunks in parallel (one 600 ms relay window instead of N sequential)
  const pubs = await Promise.all(built.events.map((ev) => client.publishFast(ev, relays).catch(() => [])));
  let allOk = true;
  for (const reps of pubs) { if (reps.some((r) => r.ok)) sent += 1; else allOk = false; }
  if (sent > 0 && allOk) {
    prev[cal] = hash;
    await ctx.store.setMeta(key, prev);
    counts[cal] = entries.length;
    await ctx.store.setMeta(cntKey, counts);
    prevTsMap[cal] = tsNow;
    await ctx.store.setMeta(tsKey, prevTsMap);
    // hygiene: delete previous generation's chunk events on relays (NIP-09), keep only current ts
    const idKey = `v6:snapChunkIds:${pub}`;
    const idsMap = (await ctx.store.getMeta<Record<string, string[]>>(idKey)) ?? {};
    const oldIds = idsMap[cal] ?? [];
    const newIds = built.events.filter((e) => e.kind === KINDS.snapChunk).map((e) => e.id);
    if (oldIds.length > 0) {
      const del = await agentSigner(cal).signEvent({
        kind: KINDS.delete,
        created_at: Math.max(tsNow, Math.floor(ctx.now() / 1000)),
        tags: oldIds.map((id) => ['e', id]),
        content: 'snapshot prune',
      });
      await client.publishFast(del, relays).catch(() => []);
    }
    idsMap[cal] = newIds;
    await ctx.store.setMeta(idKey, idsMap);
  }
  return { sent, hash, count: entries.length };
}


// ---------- owner ACL proof (F08): account-signed membership/revocation pin ----------
export interface OwnerProof { v: 6; cal: string; epoch: number; keyhash: string; owner: string; members: string[]; revoked: string[]; ts: number }
const ownerPinKey = (pub: string) => `v6:ownerPin:${pub}`;
const ownerPubKey = (pub: string) => `v6:ownerPub:${pub}`;
export const ownerProofD = (cal: string) => `owner:${cal}`;

export async function pullOwnerProofs(ctx: Ctx, pub: string, cals: string[], client: RelayClient, relays: string[], onSelfRevoked?: (cal: string, epoch: number) => void): Promise<Map<string, OwnerProof>> {
  const out = new Map<string, OwnerProof>();
  if (cals.length === 0) return out;
  const evs = await client.queryFast({ kinds: [KINDS.calManifest], '#d': cals.map(ownerProofD), limit: 200 }, relays, 2000).catch(() => [] as NostrEvent[]);
  const pins = (await ctx.store.getMeta<Record<string, string>>(ownerPinKey(pub))) ?? {};
  let pinsChanged = false;
  const best = new Map<string, { ev: NostrEvent; body: OwnerProof }>();
  for (const ev of evs) {
    const d = ev.tags.find((t) => t[0] === 'd')?.[1] ?? '';
    if (!d.startsWith('owner:')) continue;
    const cal = d.slice(6);
    if (!cals.includes(cal)) continue;
    if (!verifyEvent(ev)) continue;
    let body: OwnerProof;
    try { body = JSON.parse(ev.content) as OwnerProof; } catch { continue; }
    if (!body || body.v !== 6 || body.cal !== cal || body.owner !== ev.pubkey || typeof body.epoch !== 'number') continue;
    const pin = pins[cal];
    if (pin && pin !== ev.pubkey) continue; // only pinned owner's proofs count
    const prev = best.get(cal);
    if (!prev || body.epoch > prev.body.epoch || (body.epoch === prev.body.epoch && (ev.created_at > prev.ev.created_at || (ev.created_at === prev.ev.created_at && ev.id < prev.ev.id)))) {
      best.set(cal, { ev, body });
    }
    if (!pin) { pins[cal] = ev.pubkey; pinsChanged = true; }
  }
  if (pinsChanged) { await ctx.store.setMeta(ownerPinKey(pub), pins); dlog('owner', `pinned ${Object.keys(pins).length} cal owner(s)`); }
  for (const [cal, { body }] of best) {
    out.set(cal, body);
    const cur = ctx.keyring.current(cal);
    if (body.revoked.includes(pub) && (!cur || body.epoch >= cur.epoch)) onSelfRevoked?.(cal, body.epoch);
  }
  return out;
}

export async function publishOwnerProofIfChanged(ctx: Ctx, pub: string, cal: string, acl: { members: string[]; revoked: string[] }, client: RelayClient, relays: string[]): Promise<boolean> {
  const cur = calKey(ctx, cal);
  if (!cur) return false;
  const pins = (await ctx.store.getMeta<Record<string, string>>(ownerPinKey(pub))) ?? {};
  if (pins[cal] && pins[cal] !== pub) return false; // not the owner -> never sign ACLs
  if (!pins[cal]) {
    // founder rule: only the calendar's creator row author may claim ownership (prevents member hijack)
    const row = await ctx.store.get('calendar', cal).catch(() => null);
    if (row?.author && row.author !== pub) return false;
  }
  const all = ctx.keyring.all().find((p) => p.cal === cal && p.epoch === cur.epoch);
  const body: OwnerProof = {
    v: 6, cal, epoch: cur.epoch, keyhash: keyhashOf(cur.key, all?.alts), owner: pub,
    members: [...new Set([pub, ...acl.members])].sort(), revoked: [...new Set(acl.revoked)].sort(), ts: Math.floor(ctx.now() / 1000),
  };
  const stamp = JSON.stringify([body.epoch, body.keyhash, body.members, body.revoked]);
  const key = ownerPubKey(pub);
  const prev = (await ctx.store.getMeta<Record<string, string>>(key)) ?? {};
  if (prev[cal] === stamp) return false;
  const ev = await ctx.signer.signEvent({
    kind: KINDS.calManifest, created_at: body.ts,
    tags: [['d', ownerProofD(cal)], ['c', cal], ['v', 'v6']],
    content: JSON.stringify(body),
  });
  const reps = await client.publishFast(ev, relays).catch(() => []);
  if (!reps.some((r) => r.ok)) return false;
  prev[cal] = stamp; await ctx.store.setMeta(key, prev);
  if (!pins[cal]) { pins[cal] = pub; await ctx.store.setMeta(ownerPinKey(pub), pins); }
  return true;
}

// ---------- calendar manifest (epoch/keys) ----------

export interface ManifestBody { v: 6; cal: string; epoch: number; key: string; alts?: string[]; role: string; name?: string; keyhash: string; ts: number }

export function manifestD(cal: string): string { return `cal:${cal}`; }

export async function publishManifestIfChanged(ctx: Ctx, pub: string, cal: string, clients: { client: RelayClient; relays: string[] }[]): Promise<boolean> {
  const cur = calKey(ctx, cal);
  if (!cur) return false;
  const all = ctx.keyring.all().find((p) => p.cal === cal && p.epoch === cur.epoch);
  const body: ManifestBody = {
    v: 6, cal, epoch: cur.epoch, key: cur.key, alts: all?.alts ?? [], role: all?.role ?? ctx.keyring.current(cal)?.role ?? 'write',
    name: all?.name ?? ctx.keyring.label(cal).name, keyhash: keyhashOf(cur.key, all?.alts), ts: Math.floor(ctx.now() / 1000),
  };
  const key = `v6:manPub:${pub}`;
  const prev = (await ctx.store.getMeta<Record<string, string>>(key)) ?? {};
  const stamp = `${body.epoch}:${body.keyhash}:${(body.alts ?? []).length}`;
  // Check BEFORE signing: remote signers (Amber/Bunker) must never see a manifest prompt for an unchanged calendar.
  if (prev[cal] === stamp) return false;
  const e = await enc(ctx, cal, body);
  if (!e) return false;
  const manTsKey = `v6:manTs:${pub}`;
  const manTsMap = (await ctx.store.getMeta<Record<string, number>>(manTsKey)) ?? {};
  const manTs = Math.max(Math.floor(ctx.now() / 1000), (manTsMap[cal] ?? 0) + 1);
  const ev = await agentSigner(cal).signEvent({
    kind: KINDS.calManifest,
    created_at: manTs,
    tags: [['d', manifestD(cal)], ['c', cal], ['v', 'v6'], ['enc', 'nip44'], ['epoch', String(cur.epoch)], ['kh', body.keyhash]],
    content: e.content,
  });
  let ok = false;
  for (const { client, relays } of clients) {
    const reps = await client.publishFast(ev, relays).catch(() => []);
    if (reps.some((r) => r.ok)) ok = true;
  }
  if (ok) { prev[cal] = stamp; await ctx.store.setMeta(key, prev); manTsMap[cal] = manTs; await ctx.store.setMeta(manTsKey, manTsMap); }
  return ok;
}

/** Pull manifests for our calendars; apply newest epoch/key/alts. Returns calendars whose keyring changed. */
export async function pullManifests(ctx: Ctx, pub: string, cals: string[], client: RelayClient, relays: string[], extra?: (cal: string, p: SharePayload) => Promise<void>, proofs?: Map<string, OwnerProof>): Promise<string[]> {
  if (cals.length === 0) return [];
  const evs = await client.queryFast({ kinds: [KINDS.calManifest], '#d': cals.map(manifestD), limit: 200 }, relays, 2000).catch(() => [] as NostrEvent[]);
  const newest = new Map<string, NostrEvent>();
  const epOf = (ev: NostrEvent): number => Number(ev.tags.find((t) => t[0] === 'epoch')?.[1] ?? NaN);
  for (const ev of evs) {
    const c = ev.tags.find((t) => t[0] === 'c')?.[1] ?? '';
    if (!cals.includes(c)) continue;
    const ep = epOf(ev);
    if (!Number.isFinite(ep)) continue;
    const prev = newest.get(c);
    // Highest epoch wins, then newest timestamp: a member still on an old epoch publishes its own
    // manifest with its own (possibly fast) clock and must never shadow the owner's newer one.
    if (!prev || ep > epOf(prev) || (ep === epOf(prev) && (ev.created_at > prev.created_at || (ev.created_at === prev.created_at && ev.id < prev.id)))) newest.set(c, ev);
  }
  const changed: string[] = [];
  for (const [cal, ev] of newest) {
    const cur = ctx.keyring.current(cal);
    const body = dec(ctx, cal, ev.content) as unknown as ManifestBody | null;
    if (!body) {
      // Higher epoch we cannot decrypt -> owner rotated the key without wrapping it for us.
      if (cur && epOf(ev) > cur.epoch && markCalRevoked(cal, epOf(ev))) changed.push(cal);
      continue;
    }
    if (body.v !== 6 || body.cal !== cal || Number(body.epoch) !== epOf(ev)) continue;
    const proof = proofs?.get(cal);
    if (proof) {
      if (proof.revoked.includes(pub)) continue; // we were removed by the owner
      if (body.epoch !== proof.epoch || body.keyhash !== proof.keyhash) continue; // manifest != owner ACL
    }
    resolveCalRevoked(cal, body.epoch);
    const all = cur ? ctx.keyring.keysFor(cal, cur.epoch) : [];
    const incoming = [body.key, ...(body.alts ?? [])];
    const diff = !cur || cur.key !== body.key || cur.epoch !== body.epoch || incoming.some((k) => !all.includes(k));
    if (!diff) continue;
    const payload: SharePayload = {
      v: 5, cal, epoch: body.epoch, key: body.key, role: body.role === 'read' ? 'read' : 'write',
      name: body.name, alts: body.alts, createdAt: body.ts,
    };
    if (extra) await extra(cal, payload);
    else { ctx.keyring.add(payload); }
    changed.push(cal);
  }
  return changed;
}

// ---------- device ack ----------

export function ackD(cal: string, pub: string): string { return `ack:${cal}:${pub.slice(0, 12)}`; }

export async function publishAck(ctx: Ctx, pub: string, cal: string, client: RelayClient, relays: string[], pre?: { hash: string; count: number }): Promise<void> {
  const cur = calKey(ctx, cal);
  if (!cur) return;
  let hash = pre?.hash ?? '';
  let count = pre?.count ?? -1;
  if (!hash || count < 0) {
    const entries = localEntries(await ctx.store.list(undefined, cal), cal);
    hash = stateHash(entries);
    count = entries.length;
  }
  const ackLastKey = `v6:ackLast:${pub}`;
  const ackLast = (await ctx.store.getMeta<Record<string, string>>(ackLastKey)) ?? {};
  const stampNow = `${cur.epoch}:${count}:${hash}`;
  if (ackLast[cal] === stampNow) return;
  const ackTsKey = `v6:ackTs:${pub}`;
  const ackTsMap = (await ctx.store.getMeta<Record<string, number>>(ackTsKey)) ?? {};
  const ackTs = Math.max(Math.floor(ctx.now() / 1000), (ackTsMap[cal] ?? 0) + 1);
  const body = { v: 6, cal, epoch: cur.epoch, count, hash, ts: ackTs, by: pub };
  const e = await enc(ctx, cal, body);
  if (!e) return;
  const ev = await agentSigner(cal).signEvent({
    kind: KINDS.ack,
    created_at: ackTs,
    tags: [['d', ackD(cal, pub)], ['c', cal], ['v', 'v6'], ['enc', 'nip44'], ['epoch', String(cur.epoch)]],
    content: e.content,
  });
  ackTsMap[cal] = ackTs;
  ackLast[cal] = stampNow;
  await ctx.store.setMeta(ackTsKey, ackTsMap);
  await ctx.store.setMeta(ackLastKey, ackLast);
  void client.publishFast(ev, relays).catch(() => []); // no await: ack is advisory
}

export async function pullAcks(ctx: Ctx, pub: string, cal: string, client: RelayClient, relays: string[]): Promise<PeerAck[]> {
  const evs = await client.query({ kinds: [KINDS.ack], '#c': [cal], limit: 40 }, relays).catch(() => [] as NostrEvent[]);
  const latestBy = new Map<string, PeerAck>();
  for (const ev of evs) {
    const body = dec(ctx, cal, ev.content) as Record<string, unknown> | null;
    if (!body || typeof body.count !== 'number' || typeof body.hash !== 'string') continue;
    const by = typeof body.by === 'string' ? body.by : ev.pubkey;
    if (by === pub) continue;
    const a: PeerAck = { pub: by, epoch: Number(body.epoch) || 0, count: body.count, hash: body.hash, ts: Number(body.ts) || ev.created_at };
    const prev = latestBy.get(by);
    if (!prev || a.ts > prev.ts) latestBy.set(by, a);
  }
  return [...latestBy.values()].sort((a, b) => a.pub.localeCompare(b.pub));
}


/** One REQ for all calendars' acks. */
export async function pullAcksMany(ctx: Ctx, pub: string, cals: string[], client: RelayClient, relays: string[]): Promise<Record<string, PeerAck[]>> {
  if (cals.length === 0) return {};
  const evs = await client.queryFast({ kinds: [KINDS.ack], '#c': cals, limit: 200 }, relays, 2000).catch(() => [] as NostrEvent[]);
  const latest = new Map<string, PeerAck>();
  for (const ev of evs) {
    const cal = ev.tags.find((t) => t[0] === 'c')?.[1] ?? '';
    if (!cals.includes(cal)) continue;
    const body = dec(ctx, cal, ev.content) as Record<string, unknown> | null;
    if (!body || typeof body.count !== 'number' || typeof body.hash !== 'string') continue;
    const by = typeof body.by === 'string' ? body.by : ev.pubkey;
    if (by === pub) continue;
    const a: PeerAck = { pub: by, epoch: Number(body.epoch) || 0, count: body.count, hash: body.hash, ts: Number(body.ts) || ev.created_at };
    const key = `${cal}:${by}`;
    const prev = latest.get(key);
    if (!prev || a.ts > prev.ts) latest.set(key, a);
  }
  const out: Record<string, PeerAck[]> = {};
  for (const [key, a] of latest) {
    const cal = key.slice(0, key.lastIndexOf(':'));
    (out[cal] ??= []).push(a);
  }
  for (const cal of Object.keys(out)) out[cal]!.sort((a, b) => a.pub.localeCompare(b.pub));
  return out;
}

export function itemTypeOf(d: string): ItemType | null {
  const t = d.split(':')[0];
  return (['cal', 'ev', 'task', 'note', 'habit', 'goal', 'contact'] as string[]).includes(t) ? (t === 'cal' ? 'calendar' : t === 'ev' ? 'event' : (t as ItemType)) : null;
}
