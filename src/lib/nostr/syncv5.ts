import type { Event as NostrEvent, Filter } from 'nostr-tools';
import * as v4 from '@/lib/db';
import type { Row } from '@/lib/db';
import { KINDS } from './kinds';
import { getV5Runtime } from './v5db';
import { migrateV4Rows } from './migrate';
import { RelayClient, type RelayReport } from './relay';
import { buildSharePayload, createCalendarKey, unwrapShareInvite, type SharePayload } from './sharing';
import { saveKeyring } from './bootstrap';

export interface V5RoundOptions {
  client?: RelayClient;
  relays?: string[];
  legacyRows?: Row[];
  now?: number;
  /** migrate v4 rows even if v5 already has data (tests/manual) */
  forceMigrate?: boolean;
}

export interface V5RoundResult {
  migrated: number;
  pushed: number;
  pulled: number;
  applied: number;
  wraps: number;
  changed: boolean;
  reports: RelayReport[];
}

const ITEM_KINDS = [KINDS.calendar, KINDS.event, KINDS.task, KINDS.note, KINDS.habit, KINDS.habitLog, KINDS.goal];
const cursorKey = (pub: string) => `v5:cursor:${pub}`;
const membersKey = (pub: string) => `v5:members:${pub}`;
const migratedKey = (pub: string) => `v5:migrated:${pub}`;
const seenWrapsKey = (pub: string) => `v5:wraps:${pub}`;

let cachedClient: RelayClient | null = null;
let cachedKey = '';

export function resetV5RelayClient(): void {
  if (cachedClient) cachedClient.close();
  cachedClient = null;
  cachedKey = '';
}

function clientFor(relays: string[]): RelayClient {
  const key = relays.join('|');
  if (cachedClient && cachedKey === key) return cachedClient;
  if (cachedClient) cachedClient.close();
  cachedClient = new RelayClient(relays);
  cachedKey = key;
  return cachedClient;
}

type Rt = NonNullable<ReturnType<typeof getV5Runtime>>;

/** One-time v4 -> v5 import: create per-calendar keys, convert, ingest, queue. */
export async function migrateLegacyIntoV5(rt: Rt, legacy: Row[], relays: string[]): Promise<number> {
  const kr = rt.cfg.keyring;
  let added = false;
  const ensure = (cal: string) => {
    if (!cal || kr.current(cal)) return;
    kr.add(buildSharePayload({ cal, epoch: 0, key: createCalendarKey(), role: 'write' }));
    added = true;
  };
  for (const row of legacy) {
    if (row.kind === 'calendars') { ensure(row.id); continue; }
    if (row.kind === 'habitLogs') { ensure(row.ref || ''); continue; }
    if (['events', 'tasks', 'notes', 'habits', 'goals'].includes(row.kind)) {
      ensure(row.ref || String(row.data?.calendarId ?? '') || '');
    }
  }
  if (added) saveKeyring(kr);
  const master = rt.cfg.masterKey ?? null;
  const keyFor = (cal: string) => {
    if (!cal) return master ? { key: master.key, epoch: master.epoch } : null;
    const k = kr.current(cal);
    return k ? { key: k.key, epoch: k.epoch } : null;
  };
  const res = await migrateV4Rows(legacy, { signer: rt.cfg.signer, keyFor, account: await rt.cfg.signer.getPublicKey() });
  for (let i = 0; i < res.events.length; i += 1) {
    await rt.repo.ingestEvent(res.events[i]);
    if (relays.length > 0) await rt.outbox.enqueue(res.events[i], relays, res.refs[i].d);
  }
  return res.events.length;
}

export async function v5Round(opts: V5RoundOptions = {}): Promise<V5RoundResult> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const relays = opts.relays ?? rt.cfg.relays ?? [];
  const client = opts.client ?? (relays.length > 0 ? clientFor(relays) : null);
  const pub = await rt.cfg.signer.getPublicKey();
  const result: V5RoundResult = { migrated: 0, pushed: 0, pulled: 0, applied: 0, wraps: 0, changed: false, reports: [] };

  // 1) first run on an empty v5 store: import v4 rows (once per account)
  const hasData = (await rt.store.count()) > 0;
  const migrated = await rt.store.getMeta<string>(migratedKey(pub));
  if (opts.forceMigrate || (!migrated && !hasData)) {
    const legacy = opts.legacyRows ?? (await v4.allRows());
    result.migrated = await migrateLegacyIntoV5(rt, legacy, relays);
    await rt.store.setMeta(migratedKey(pub), String(opts.now ?? Date.now()));
  }

  if (!client) {
    result.changed = result.migrated > 0;
    return result;
  }

  // 2) push outbox
  result.reports = await client.flush(rt.outbox, relays, opts.now);
  result.pushed = result.reports.filter((r) => r.ok).length;

  // 3) giftwrapped share invites (no since — timestamps are fuzzed into the past)
  const seen = new Set((await rt.store.getMeta<string[]>(seenWrapsKey(pub))) ?? []);
  const wraps = await client.query({ kinds: [1059], '#p': [pub] });
  for (const w of wraps) {
    if (seen.has(w.id)) continue;
    try {
      const opened = await unwrapShareInvite(w, rt.cfg.signer);
      await addInvite(rt, pub, opened.payload, opened.sender);
      seen.add(w.id);
      result.wraps += 1;
    } catch {
      // not ours or malformed — ignore
    }
  }
  if (result.wraps > 0) {
    await rt.store.setMeta(seenWrapsKey(pub), [...seen].slice(-200));
  }

  // 4) pull items: own + known members (calendars we hold keys for)
  const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
  const authors = [pub, ...members.filter((m) => m !== pub)];
  const since = await rt.store.getMeta<number>(cursorKey(pub));
  const filter: Filter = {
    kinds: ITEM_KINDS,
    authors,
    ...(since ? { since: Math.max(0, since - 300) } : {}),
  };
  const events: NostrEvent[] = await client.query(filter, relays).catch(() => [] as NostrEvent[]);
  result.pulled = events.length;
  for (const ev of events) {
    if (await rt.repo.ingestEvent(ev)) result.applied += 1;
  }
  if (events.length > 0) await rt.store.setMeta(cursorKey(pub), Math.floor((opts.now ?? Date.now()) / 1000));

  result.changed = result.migrated > 0 || result.pushed > 0 || result.applied > 0 || result.wraps > 0;
  return result;
}

async function addInvite(rt: Rt, pub: string, payload: SharePayload, sender: string): Promise<void> {
  rt.cfg.keyring.add(payload);
  saveKeyring(rt.cfg.keyring);
  const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
  if (sender && !members.includes(sender)) {
    await rt.store.setMeta(membersKey(pub), [...members, sender]);
  }
}

/** Manual/joint join via link data (no giftwrap needed). */
export async function addInviteFromLink(payload: SharePayload, sender = ''): Promise<void> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  await addInvite(rt, pub, payload, sender);
}

export async function v5Members(): Promise<string[]> {
  const rt = getV5Runtime();
  if (!rt) return [];
  const pub = await rt.cfg.signer.getPublicKey();
  return (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
}

export function describeV5Round(r: V5RoundResult): string {
  const bits: string[] = [];
  if (r.migrated) bits.push(`${r.migrated} importiert`);
  if (r.pushed) bits.push(`${r.pushed} gesendet`);
  if (r.applied) bits.push(`${r.applied} empfangen`);
  if (r.wraps) bits.push(`${r.wraps} Einladung`);
  return bits.length ? `v5: ${bits.join(' · ')}` : 'v5: alles aktuell';
}
