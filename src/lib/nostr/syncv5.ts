import { dlog, short } from './debugLog';
import { nip19, type Event as NostrEvent, type EventTemplate, type Filter } from 'nostr-tools';
import * as v4 from '@/lib/db';
import type { Row } from '@/lib/db';
import { KINDS, addressFor } from './kinds';
import { buildItemDraft, parseItemEvent } from './codec';
import { getV5Runtime, switchV5Db } from './v5db';
import { isRevoked as isRevokedByPub, markRevoked } from './repo';
import { isDbTimeout } from './dexie';
import { deletedCalendarEntries, isCalendarDeleted, markCalendarDeleted, mergeDeletedCalendar, unmarkCalendarDeleted } from './deletedCals';
import { markCalRevoked, resolveCalRevoked } from './revokedCals';
import type { ItemRow } from './dexie';
import { migrateV4Rows } from './migrate';
import { RelayClient, type RelayReport } from './relay';
import { buildSharePayload, createCalendarKey, decodeInviteCode, decryptBody, encodeInviteCode, encryptWithKey, getDevicePubkeys, inviteFragment, inviteLink, parseInviteFragment, rotateCalendar, sealOpenInvites, unwrapShareInvite, wrapShareInvites, type SharePayload, type ShareRole } from './sharing';
import { fetchSnapshot, localEntries, publishAck, publishManifestIfChanged, publishOwnerProofIfChanged, publishSnapshotIfChanged, pullAcksMany, pullManifests, pullOwnerProofs, rowRev, stateHash, type OwnerProof } from './sync6';
import { saveKeyring } from './bootstrap';
import { recoverKeyringFromBackup } from '@/lib/backup/service';

export interface V5RoundOptions {
  client?: RelayClient;
  relays?: string[];
  legacyRows?: Row[];
  now?: number;
  /** migrate v4 rows even if v5 already has data (tests/manual) */
  forceMigrate?: boolean;
  /** max outbox publish jobs per round (keeps UI responsive) */
  maxFlush?: number;
  onProgress?: (msg: string) => void;
  /** Another tab holds the sync lock: only local repairs (backup key recovery, tombstones purge). */
  localOnly?: boolean;
}

export interface V5RoundResult {
  ms?: number;
  migrated: number;
  pushed: number;
  pulled: number;
  applied: number;
  wraps: number;
  pending: number;
  changed: boolean;
  reports: RelayReport[];
}

const ITEM_KINDS = [KINDS.calendar, KINDS.event, KINDS.task, KINDS.note, KINDS.habit, KINDS.habitLog, KINDS.goal, KINDS.contact];
const cursorKey = (pub: string) => `v5:cursor:${pub}`;
const membersKey = (pub: string) => `v5:members:${pub}`;
const migratedKey = (pub: string) => `v5:migrated:${pub}`;
const seenWrapsKey = (pub: string) => `v5:wraps:${pub}`;
const backfillKey = (pub: string) => `v5:backfill:${pub}`;
const selfWrappedKey = (pub: string) => `v5:selfwrapped:${pub}`;
const relaysKnownKey = (pub: string) => `v5:relaysKnown:${pub}`;
const invitesKey = (pub: string) => `v5:invites:${pub}`;
const schemaTagKey = (pub: string) => `v5:schemaTag:${pub}`;
const contactsMigKey = (pub: string) => `v5:contactsMig:${pub}`;
const calMembersKey = (pub: string) => `v5:calMembers:${pub}`;
const healthKey = (pub: string) => `v5:health:${pub}`;
const ackPullKey = (pub: string) => `v6:ackPullAt:${pub}`;
const tombCalsKey = (pub: string) => `v6:tombCals:${pub}`;
const TOMB_KIND = 30078;
const TOMB_D = 'daybook:tombstones';
/** Remember that this device deleted a calendar (prevents peer-tombstone self-heal from resurrecting it). */
export async function markDeletedCalendar(cal: string): Promise<void> {
  markCalendarDeleted(cal);
  const rt = getV5Runtime();
  if (!rt) return;
  const pub = await rt.cfg.signer.getPublicKey();
  const cur = (await rt.store.getMeta<string[]>(tombCalsKey(pub))) ?? [];
  if (!cur.includes(cal)) await rt.store.setMeta(tombCalsKey(pub), [...cur, cal].slice(-100));
  void publishDeletedCals().catch(() => undefined);
}
/** Publish this device's hard-tombstone list to the relay, encrypted to self (NIP-78 30078,
 *  d=daybook:tombstones). A fresh install/reinstall restores them before any wrap/manifest pull. */
export async function publishDeletedCals(): Promise<number> {
  const rt = getV5Runtime();
  if (!rt) return 0;
  const cals = deletedCalendarEntries();
  if (cals.length === 0) return 0;
  const relays = rt.cfg.relays ?? [];
  if (relays.length === 0) return 0;
  const pub = await rt.cfg.signer.getPublicKey();
  const content = await rt.cfg.signer.nip44Encrypt(pub, JSON.stringify({ v: 1, cals }));
  const ev = await rt.cfg.signer.signEvent({
    kind: TOMB_KIND, created_at: Math.floor(Date.now() / 1000), tags: [['d', TOMB_D]], content,
  });
  const client = clientFor(relays);
  await client.publishFast(ev, relays, 1800);
  await rt.store.setMeta(`v6:tombPubAt:${pub}`, Date.now()).catch(() => undefined);
  dlog('sync', `tombstones published n=${cals.length}`);
  return cals.length;
}

/** Forget queued invites for a calendar the user just deleted (old wraps are stale anyway). */
export async function dropPendingInvitesFor(cal: string): Promise<void> {
  const rt = getV5Runtime();
  if (!rt) return;
  const pub = await rt.cfg.signer.getPublicKey();
  const list = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
  const keep = list.filter((x) => x.cal !== cal);
  if (keep.length !== list.length) await rt.store.setMeta(invitesKey(pub), keep);
}
/** Never publish a snapshot index that we know is incomplete (peer count would shrink). */
export function snapshotPublishAllowed(probeBad: boolean, missing: number | undefined): boolean {
  return !probeBad && !((missing ?? 0) > 0);
}
export interface CalHealth { cal: string; at: number; pages: number; fresh: number; pulled: number; newest: number; error?: string;
  local?: number; snap?: number; missing?: number; stale?: number; peer?: { count: number; diff: boolean }[] }
const lastFullKey = (pub: string) => `v5:lastFull:${pub}`;
const FULL_RECONCILE_MS = 6 * 3600_000; // gapless walk handles gaps; full only as rare repair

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
  await rt.repo.ingestEvents(res.events);
  if (relays.length > 0) {
    await rt.outbox.enqueueMany(res.events.map((event, i) => ({ event, relays, address: res.refs[i].d })));
  }
  return res.events.length;
}

let roundGeneration = 0;
let backupRecoveryTried = false;
let lastBackupTry = 0;

/** IndexedDB wedged mid-round -> fresh DB name, reload once, relay rebuilds. */
function recoverFromDbHang(where: string): void {
  try {
    const n = Number(sessionStorage.getItem('daybook5:idbReload') ?? '0');
    if (n >= 2) {
      // already recovered twice this session: keep the (slow) DB and let the next round retry
      dlog('db', `idb timeout (${where}) — keeping db, retry next round`);
      scheduleV5Round({}, 1500);
      return;
    }
    sessionStorage.setItem('daybook5:idbReload', String(n + 1));
  } catch { /* ignore */ }
  dlog('db', `idb timeout (${where}) -> fresh db`);
  switchV5Db(where);
  setTimeout(() => { try { location.reload(); } catch { /* ignore */ } }, 800);
}


/** Recipients for a calendar: my devices + explicitly added members of THIS calendar only. */
export function calRecipients(calMap: Record<string, string[]>, cal: string, devices: string[] = getDevicePubkeys()): string[] {
  return [...new Set([...devices, ...(calMap[cal] ?? [])])];
}

async function doV5Round(opts: V5RoundOptions = {}): Promise<V5RoundResult> {
  const t0 = Date.now();
  const gen = roundGeneration;
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const relays = opts.relays ?? rt.cfg.relays ?? [];
  const client = opts.localOnly ? null : (opts.client ?? (relays.length > 0 ? clientFor(relays) : null));
  dlog('step', '0:getpub');
  const pub = await rt.cfg.signer.getPublicKey();
  // Restore tombstones from relay (fresh install) and from the local v5 meta before any merge.
  try {
    for (const cal of (await rt.store.getMeta<string[]>(tombCalsKey(pub))) ?? []) {
      if (!isCalendarDeleted(cal)) mergeDeletedCalendar(cal, Date.now());
    }
    const tombPullKey = `v6:tombPullAt:${pub}`;
    const tombPulled = (await rt.store.getMeta<number>(tombPullKey)) ?? 0;
    if (client && Date.now() - tombPulled > 3600_000) {
      await rt.store.setMeta(tombPullKey, Date.now());
      const evs = await client.queryFast({ kinds: [TOMB_KIND], authors: [pub], '#d': [TOMB_D], limit: 5 }, relays, 280);
      const best = evs.sort((a, b) => b.created_at - a.created_at)[0];
      if (best) {
        const plain = await rt.cfg.signer.nip44Decrypt(pub, best.content);
        const box = JSON.parse(plain) as { cals?: [string, number][] };
        let merged = 0;
        for (const [cal, at] of box.cals ?? []) if (mergeDeletedCalendar(cal, at)) merged += 1;
        if (merged > 0) dlog('sync', `tombstones learned +${merged}`);
      }
    }
  } catch { /* tombstone sync is best effort; local list still applies */ }
  // Offline delete retry: if a tombstone is newer than our last publish, push the list again.
  try {
    const entries = deletedCalendarEntries();
    const newest = entries.reduce((m, [, at]) => Math.max(m, at), 0);
    const pubAt = (await rt.store.getMeta<number>(`v6:tombPubAt:${pub}`)) ?? 0;
    if (newest > pubAt) void publishDeletedCals().catch(() => undefined);
  } catch { /* ignore */ }
  // Hard tombstones: a cal deleted on this device must not survive in the keyring after a bad merge.
  {
    let purged = 0;
    for (const p of rt.cfg.keyring.all()) {
      if (isCalendarDeleted(p.cal)) { rt.cfg.keyring.remove(p.cal, p.epoch); purged += 1; }
    }
    if (purged > 0) { saveKeyring(rt.cfg.keyring); dlog('sync', `deleted-keyring purged ${purged}`); }
  }
  dlog('step', '0:pub-ok');
  const nowMs = () => opts.now ?? rt.cfg.now?.() ?? Date.now();
  const sctx = { store: rt.store, keyring: rt.cfg.keyring, signer: rt.cfg.signer, now: nowMs };
  const result: V5RoundResult = { migrated: 0, pushed: 0, pulled: 0, applied: 0, wraps: 0, pending: 0, changed: false, reports: [] };
  const pulledIds = new Set<string>();

  // 0a) pending remote-sign drafts: sign + publish now that the signer may be back
  dlog('step', '0:flush');
  try {
    const flushed = await Promise.race([rt.repo.flushPending(), new Promise<number>((res) => setTimeout(() => res(0), 3000))]);
    if (flushed > 0) { result.changed = true; result.applied += flushed; }
  } catch { /* signer still offline */ }
  dlog('step', '0:flushed');

  // 0) wraps first: a self-backup wrap means this npub already has v5 data -> restore, don't re-import v4
  dlog('step', '0:seen');
  const seenRaw = await Promise.race([
    rt.store.getMeta<string[]>(seenWrapsKey(pub)).then((v) => ({ ok: true as const, v })).catch(() => ({ ok: false as const, v: undefined })),
    new Promise<{ ok: false; v: undefined }>((res) => setTimeout(() => res({ ok: false, v: undefined }), 12000)),
  ]);
  if (!seenRaw.ok) {
    recoverFromDbHang('getMeta seen');
    result.changed = true;
    return result;
  }
  const seen = new Set(seenRaw.v ?? []);
  dlog('step', `0:seen-ok n=${seen.size}`);
  let restored = false;
  let newSeen = 0;
  let wrapFail = false;
  if (client) {
    type Opened = { payload: SharePayload; sender: string };
    // Pending invites are created only after ALL wraps of this round were applied: on a fresh
    // login the own self-wrap often arrives after a partner invite, which made invites flash up
    // for calendars that were about to be restored 1 s later.
    const pendingQueue: { opened: Opened; id: string; createdAt: number }[] = [];
    const applyOpened = async (opened: Opened, id: string, createdAt: number) => {
      if (opened.sender === pub) {
        restored = true;
        // a self-backup wrap is re-published whenever its key fingerprint changes: only a
        // previously UNKNOWN key needs the history walk (addInvite does that via isNew);
        // re-adding it here made every round a full #c walk and killed the snapshot path
        await addInvite(rt, pub, opened.payload, opened.sender, 0);
        try { localStorage.setItem('daybook:onboarded', '1'); } catch { /* ignore */ }
        return;
      }
      const curKey = rt.cfg.keyring.keyFor(opened.payload.cal, opened.payload.epoch);
      if (curKey) {
        // key/alt refresh for a calendar we already have: silent (old keys stay as alts)
        const curAll = rt.cfg.keyring.keysFor(opened.payload.cal, opened.payload.epoch);
        const incoming = [opened.payload.key, ...(opened.payload.alts ?? [])];
        const changed = opened.payload.key !== curKey || incoming.some((k) => !curAll.includes(k));
        await addInvite(rt, pub, opened.payload, opened.sender, createdAt);
        if (changed) {
          const bf = (await rt.store.getMeta<string[]>(backfillKey(pub))) ?? [];
          if (!bf.includes(opened.payload.cal)) await rt.store.setMeta(backfillKey(pub), [...bf, opened.payload.cal]);
          result.wraps += 1;
        }
      } else if (getDevicePubkeys().includes(opened.sender)) {
        await addInvite(rt, pub, opened.payload, opened.sender, createdAt);
        const bf = (await rt.store.getMeta<string[]>(backfillKey(pub))) ?? [];
        if (!bf.includes(opened.payload.cal)) await rt.store.setMeta(backfillKey(pub), [...bf, opened.payload.cal]);
        result.wraps += 1;
      } else {
        pendingQueue.push({ opened, id, createdAt });
        result.wraps += 1;
      }
    };
    const wrapSinceKey = `v5:wrapSince:${pub}`;
    const wrapSince = (await rt.store.getMeta<number>(wrapSinceKey)) ?? 0;
    const wrapBackfillKey = `v5:wrapsBackfilled:${pub}`;
    const wrapsBackfilled = (await rt.store.getMeta<number>(wrapBackfillKey)) ?? 0;
    const fullWrapScan = !wrapsBackfilled;
    const keyringN = rt.cfg.keyring.all().length;
    const emptyKeyring = keyringN === 0;
    const rescanTriesKey = `v7:wrapRescanTries:${pub}`;
    const rescanTries = (await rt.store.getMeta<number>(rescanTriesKey)) ?? 0;
    if (keyringN > 0 && rescanTries > 0) await rt.store.setMeta(rescanTriesKey, 0);
    const forceRescan = emptyKeyring && rescanTries < 6;
    dlog('step', `0:query-wraps full=${fullWrapScan} empty=${emptyKeyring} tries=${rescanTries}`);
    const qfHard = <T,>(p: Promise<T[]>, ms: number) => Promise.race([p.catch(() => [] as T[]), new Promise<T[]>((res) => setTimeout(() => res([]), ms + 700))]);
    const wrapMs = fullWrapScan || forceRescan ? 6000 : 2000;
    const [preWraps, preOpen] = await Promise.all([
      qfHard(client.queryFast({ kinds: [1059], '#p': [pub], ...(!fullWrapScan && !forceRescan && wrapSince > 0 ? { since: wrapSince - 120 } : {}) }, relays, wrapMs), wrapMs),
      qfHard(client.queryFast({ kinds: [KINDS.share], '#p': [pub], '#t': ['daybook-key'] }, relays, 3000), 3000),
    ]);
    if (forceRescan) await rt.store.setMeta(rescanTriesKey, rescanTries + 1);
    dlog('wrap', `pull pub=${short(pub)} 1059=${preWraps.length} env=${preOpen.length} seen=${seen.size} keys=${rt.cfg.keyring.all().length}`);
    // Envelopes first (1 decrypt, cal in clear tags); only fall back to 1059 giftwraps (2 decrypts)
    // when no unseen envelope is available -> fresh Amber restore stays at 1 request per calendar.
    const rescanKey = `v7:wrapRescan:${pub}`;
    const rescan = !(await rt.store.getMeta<number>(rescanKey)) || forceRescan;
    const openNew = rescan ? preOpen : preOpen.filter((w) => !seen.has(w.id));
    const wrapsNew = rescan ? preWraps : preWraps.filter((w) => !seen.has(w.id));
    if (rescan) dlog('step', `0:wrap-rescan env=${openNew.length} wraps=${wrapsNew.length}`);
    // Always scan unseen 1059 giftwraps too: calendars created before plain envelopes only exist
    // as self-giftwraps, and a single fresh plain envelope (the newest cal) must not mask them.
    dlog('step', `0:wraps-open env=${openNew.length} wraps=${wrapsNew.length}`);
    for (const w of [...openNew, ...wrapsNew.slice(0, 400)]) {
      if (!rescan && seen.has(w.id)) continue;
      try {
        let opened: Opened;
        if (w.kind === 1059) {
          opened = await unwrapShareInvite(w, rt.cfg.signer);
        } else {
          // plain NIP-44 key envelope (relays that drop giftwraps still store this)
          if (!w.content) continue;
          const raw = await rt.cfg.signer.nip44Decrypt(w.pubkey, w.content);
          const payload = JSON.parse(raw) as SharePayload;
          if (!payload || typeof payload.cal !== 'string' || typeof payload.key !== 'string') continue;
          opened = { payload, sender: w.pubkey };
        }
        await applyOpened(opened, w.id, w.created_at);
        seen.add(w.id);
        newSeen += 1;
        dlog('wrap', `ok kind=${w.kind} cal=${short(opened.payload.cal)} epoch=${opened.payload.epoch} self=${opened.sender === pub} keys=${rt.cfg.keyring.all().length}`);
      } catch (e) {
        wrapFail = true;
        // not ours or malformed — ignore, but keep the reason for the debug log
        dlog('wrap', `FAIL kind=${w.kind} id=${short(w.id)} err=${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Resolve queued invites against the now-complete keyring (self-wraps/backup may have restored keys).
    for (const q of pendingQueue) {
      const pl = q.opened.payload;
      const cur = rt.cfg.keyring.current(pl.cal);
      // Any calendar we already know: a partner share is a key/epoch refresh, never a "new" invite.
      if (cur && pl.epoch <= cur.epoch) {
        const have = rt.cfg.keyring.keysFor(pl.cal, pl.epoch);
        if (!have.includes(pl.key) || pl.epoch > cur.epoch || pl.key !== cur.key) {
          await addInvite(rt, pub, pl, q.opened.sender, q.createdAt);
          const bf = (await rt.store.getMeta<string[]>(backfillKey(pub))) ?? [];
          if (!bf.includes(pl.cal)) await rt.store.setMeta(backfillKey(pub), [...bf, pl.cal]);
        }
        continue;
      }
      if (isCalendarDeleted(pl.cal)) continue;
      await addPendingInvite(rt, pub, {
        id: q.id, cal: pl.cal, epoch: pl.epoch, key: pl.key,
        role: pl.role, name: pl.name, sender: q.opened.sender, at: q.createdAt,
      });
    }
    if (newSeen > 0) await rt.store.setMeta(seenWrapsKey(pub), [...seen].slice(-200));
    // Pending invites for a calendar we already have: merge their keys as alts (a second device's
    // share can carry the key that older events were encrypted with), then drop the pending row.
    {
      const pend = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
      let merged = 0;
      let dropped = 0;
      const keep: PendingV5Invite[] = [];
      const seenCalKey = new Set<string>();
      for (const inv of pend) {
        const cur = rt.cfg.keyring.current(inv.cal);
        const dedupe = `${inv.cal}|${inv.epoch}|${inv.key}`;
        if (seenCalKey.has(dedupe)) { dropped += 1; continue; }
        seenCalKey.add(dedupe);
        // Known calendar: merge key/epoch silently and dismiss (was the login popup: refresh looked like invite)
        if (cur && inv.epoch <= cur.epoch) {
          if (isCalendarDeleted(inv.cal)) { dropped += 1; continue; }
          const have = rt.cfg.keyring.keysFor(inv.cal, inv.epoch);
          if (have.includes(inv.key) && inv.epoch <= cur.epoch) { dropped += 1; continue; }
          const payload = buildSharePayload({ cal: inv.cal, epoch: inv.epoch, key: inv.key, role: inv.role, name: inv.name });
          await addInvite(rt, pub, payload, inv.sender, inv.at ?? 0);
          const bf = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
          bf.add(inv.cal);
          await rt.store.setMeta(backfillKey(pub), [...bf]);
          merged += 1;
          continue;
        }
        keep.push(inv.seenAt ? inv : { ...inv, seenAt: Date.now() });
      }
      if (merged > 0 || dropped > 0 || keep.length !== pend.length) {
        await rt.store.setMeta(invitesKey(pub), keep);
        result.wraps += merged;
        if (merged > 0) dlog('keys', `pending-invite keys +${merged}`);
        if (dropped > 0) dlog('keys', `pending-invite auto-dismissed ${dropped}`);
      }
    }

    if (rescan && !wrapFail && wrapsNew.length < 400) await rt.store.setMeta(rescanKey, 1);
    if (fullWrapScan) await rt.store.setMeta(wrapBackfillKey, 1);
    {
      const maxTs = Math.max(wrapSince, 0, ...[...preWraps, ...preOpen].map((w) => w.created_at));
      if (maxTs > wrapSince) await rt.store.setMeta(wrapSinceKey, maxTs);
    }
  }
  if (gen !== roundGeneration) return result; // reset while we were querying

  // 0b) once per page session: merge older calendar keys from the encrypted backups (covers keys
  //     that only an older device/backup had, e.g. before a key rotation with a new self-wrap)
  const keysLive = rt.cfg.keyring.all().length;
  // Empty keyring = always retry (in-memory throttle 30s; never blocked by a stored "done").
  const bkNeed = keysLive === 0
    ? Date.now() - lastBackupTry > 30_000
    : (!backupRecoveryTried && !(await rt.store.getMeta<number>(`v6:backupKeysDone2:${pub}`)));
  if (bkNeed) {
    try {
      lastBackupTry = Date.now();
      dlog('keys', `backup recovery start keys=${keysLive}`);
      const rec = await recoverKeyringFromBackup(rt.cfg.keyring);
      if (!rec.note.startsWith('FAIL')) { backupRecoveryTried = true; if (rec.added > 0) await rt.store.setMeta(`v6:backupKeysDone2:${pub}`, 1); }
      if (rec.added > 0) {
        saveKeyring(rt.cfg.keyring);
        const bf = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
        for (const c of rec.cals) bf.add(c);
        await rt.store.setMeta(backfillKey(pub), [...bf]);
        result.wraps += rec.added;
        dlog('keys', `backup keys +${rec.added} cals=${rec.cals.map(short).join(',')} (${rec.note})`);
      } else {
        dlog('keys', `backup key recovery: nothing new (${rec.note})`);
      }
    } catch (e) {
      dlog('keys', `backup key recovery ERR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 1) first run on an empty v5 store: import v4 rows (once per account, never on restore)
  const hasData = (await rt.store.count()) > 0;
  const migrated = await rt.store.getMeta<string>(migratedKey(pub));
  if (opts.forceMigrate || (!restored && !migrated && !hasData)) {
    const legacy = opts.legacyRows ?? (await v4.allRows());
    result.migrated = await migrateLegacyIntoV5(rt, legacy, relays);
    await rt.store.setMeta(migratedKey(pub), String(opts.now ?? Date.now()));
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('daybook5:ready'));
    }
  }

  if (result.migrated > 0) opts.onProgress?.(`v5: ${result.migrated} importiert · sende …`);
  if (!client) {
    result.changed = result.migrated > 0;
    return result;
  }

  // 1a) one-time: re-sign already-migrated events with the single-letter `c` tag
  // (fresh migrations already carry `c`; restored devices have no new local rows to push)
  const schemaTag = await rt.store.getMeta<number>(schemaTagKey(pub));
  if (schemaTag !== 3) {
    if (schemaTag !== 2 && result.migrated === 0 && migrated && (await rt.store.count()) > 0) {
      opts.onProgress?.('v5: Events für #c-Tag neu signieren …');
      const rep = await republishAllV5(relays);
      result.pushed += rep.count;
    }
    // republished events are backdated (up to ~40 min) -> full #c backfill + cursor reset
    const bfSeed = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
    for (const k of rt.cfg.keyring.all()) bfSeed.add(k.cal);
    await rt.store.setMeta(backfillKey(pub), [...bfSeed]);
    await rt.store.setMeta(cursorKey(pub), 0);
    await rt.store.setMeta(schemaTagKey(pub), 3);
  }

  // 1a3) one-time: legacy v4 contacts -> v5 kind 30307 (master-key, private, syncs across devices)
  if (!(await rt.store.getMeta<number>(contactsMigKey(pub)))) {
    const legacyContacts = await v4.allRows('contacts').catch(() => [] as Row[]);
    for (const c of legacyContacts) {
      const existing = await rt.store.get('contact', c.id);
      if (existing) continue;
      const created = Math.max(1, Math.floor((c.updatedAt || Date.now()) / 1000));
      await rt.repo.put({
        type: 'contact', id: c.id, cal: '',
        createdAt: created,
        body: { ...c.data, createdAt: c.updatedAt || Date.now(), updatedAt: c.updatedAt || Date.now() },
      });
    }
    await rt.store.setMeta(contactsMigKey(pub), 1);
  }

  // 1a1) one-time (per account): full history walk for every key calendar once after this
  // version, so a snapshot published from a partial restore gets rebuilt from relay history.
  let healPending = '';
  {
    const healKey = `v6:healWalk5:${pub}`;
    const healed = await rt.store.getMeta<number>(healKey);
    if (!healed) {
      const bf = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
      for (const k of rt.cfg.keyring.all()) bf.add(k.cal);
      await rt.store.setMeta(backfillKey(pub), [...bf]);
      healPending = healKey; // mark only after a clean round (no probe gap / no errors)
    }
  }

  // 1a2) periodic reconciliation: every 60 s full-pull all key calendars (redundant safety net)
  {
    const lastFull = (await rt.store.getMeta<number>(lastFullKey(pub))) ?? 0;
    const nowMsVal = nowMs();
    if (!lastFull) {
      await rt.store.setMeta(lastFullKey(pub), nowMsVal); // first run: snapshot path is enough, no full storm
    } else if (nowMsVal - lastFull > FULL_RECONCILE_MS) {
      const bf = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
      for (const k of rt.cfg.keyring.all()) bf.add(k.cal);
      await rt.store.setMeta(backfillKey(pub), [...bf]);
      await rt.store.setMeta(lastFullKey(pub), nowMsVal);
    }
  }

  // 1a4) sync v6: pull calendar manifests (epoch/key/alts/members) before key-dependent work.
  // Manifests change only on key/member changes; poll them every 30 s, not every 2.5 s tick.
  if (client) {
    const manAt = (await rt.store.getMeta<number>(`v6:manPullAt:${pub}`)) ?? 0;
    if (nowMs() - manAt > 30_000) {
      const tMan = Date.now();
      const calsM = [...new Set(rt.cfg.keyring.all().map((p) => p.cal))];
      try {
        const proofs: Map<string, OwnerProof> = await pullOwnerProofs(sctx, pub, calsM, client, relays, (cal, ep) => {
          markCalRevoked(cal, ep);
          dlog('owner', `self revoked cal=${short(cal)} via owner proof epoch=${ep}`);
        });
        // Learn the owner's revoked list from the proof: every remaining device must drop
        // late rows from removed members, not just the owner's device.
        let learnedRevoke = 0;
        for (const [cal, proof] of proofs) {
          for (const rp of proof.revoked) {
            if (rp !== pub && !isRevokedByPub(cal, rp)) { markRevoked(cal, rp); learnedRevoke += 1; }
          }
        }
        if (learnedRevoke > 0) dlog('owner', `revoked list learned +${learnedRevoke}`);
        const changedM = await pullManifests(sctx, pub, calsM, client, relays, async (cal, payload) => {
          await addInvite(rt, pub, payload, '');
          opts.onProgress?.(`v6: Manifest ${cal.slice(0, 6)} → Epoch ${payload.epoch}`);
        }, proofs);
        if (changedM.length > 0) result.wraps += changedM.length;
        await rt.store.setMeta(`v6:manPullAt:${pub}`, nowMs());
      } catch { /* manifest pull is best-effort; wraps remain fallback */ }
      if (Date.now() - tMan > 500) dlog('step', `manifests ms=${Date.now() - tMan}`);
    }
  }
  const tHeal = Date.now();

  // 1b) self-heal: deleted-by-peer shared calendar -> resurrect from keyring (name in payload);
  //     calendars we have keys for but no row yet -> full backfill
  // Only calendar rows we can actually read count as live (locked rows must be rebuilt)
  const liveCals = new Set((await rt.store.live('calendar')).filter((r) => r.body ?? rt.repo.read(r)).map((r) => r.id));
  const bfNow = (await rt.store.getMeta<string[]>(backfillKey(pub))) ?? [];
  let bfChanged = false;
  for (const p of rt.cfg.keyring.all()) {
    if (isCalendarDeleted(p.cal)) continue;
    if (!liveCals.has(p.cal)) {
      const row = await rt.store.get('calendar', p.cal);
      const rowBody = row && !row.deleted ? (row.body ?? rt.repo.read(row)) : null;
      const lockedRow = Boolean(row && !row.deleted && !rowBody);
      const liveItems = (await rt.store.list(undefined, p.cal)).some((r) => !r.deleted && r.type !== 'calendar');
      if (!row || lockedRow || (row.deleted && liveItems)) {
        // Key exists (self-backup/manifest) but its label row is missing or tombstoned while
        // items are still live (fresh device / cache cleared / bad tombstone) -> rebuild from keyring.
        const label = rt.cfg.keyring.label(p.cal);
        const name = label.name || p.name || 'Kalender';
        const color = label.color || p.color || '#8be9c1';
        rt.cfg.keyring.setLabel(p.cal, name, color);
        await rt.repo.put({ type: 'calendar', id: p.cal, cal: p.cal, body: { name, color } });
        liveCals.add(p.cal);
        result.applied += 1; // mark round as changed so the UI refreshes
        if (!bfNow.includes(p.cal)) { bfNow.push(p.cal); bfChanged = true; }
        opts.onProgress?.(`v5: „${name}“ wiederhergestellt`);
        continue;
      }
      // Deleted on both sides = deleted. Only resurrect peer tombstones if *we* never deleted this cal.
      const mine = (await rt.store.getMeta<string[]>(tombCalsKey(pub))) ?? [];
      if (row?.deleted && row.author !== pub && !mine.includes(p.cal)) {
        try {
          const old = await oldCalendarLabel(rt, p.cal, client, relays);
          const baseName = old.name || p.name || rt.cfg.keyring.label(p.cal).name || 'Kalender';
          const name = /· geteilt$/i.test(baseName) ? baseName : `${baseName} · geteilt`;
          const color = old.color || p.color || rt.cfg.keyring.label(p.cal).color || '#8be9c1';
          rt.cfg.keyring.setLabel(p.cal, name, color);
          await rt.repo.put({ type: 'calendar', id: p.cal, cal: p.cal, body: { name, color } });
          liveCals.add(p.cal);
          opts.onProgress?.(`v5: „${baseName}“ wiederhergestellt`);
          const dead = rawDead(await rt.store.list(undefined, p.cal), pub);
          if (dead.length > 0 && client && restoreTombstonesEnabled()) {
            const n = await restoreTombstoned(rt, pub, p.cal, dead.map((r) => ({ d: r.d, type: r.type, id: r.id, iso: r.iso, epoch: r.epoch, createdAt: r.createdAt, eventId: r.eventId })), relays, client, opts.onProgress);
            result.applied += n;
          }
          continue;
        } catch { /* read-only or failed -> backfill attempt below */ }
      }
      if ((!row || !row.deleted) && !bfNow.includes(p.cal)) { bfNow.push(p.cal); bfChanged = true; }
    }
  }
  if (bfChanged) await rt.store.setMeta(backfillKey(pub), bfNow);

  // 1b2) live calendar but peer-tombstoned items -> restore them from relay history;
  //      also remember names in the keyring + fix generic "Kalender · geteilt" labels
  if (client) {
    let labelsDirty = false;
    for (const p of rt.cfg.keyring.all()) {
      if (isCalendarDeleted(p.cal)) continue;
      const calRow = await rt.store.get('calendar', p.cal);
      if (calRow && !calRow.deleted) {
        const body = calRow.body ?? rt.repo.read(calRow);
        const cname = typeof body?.name === 'string' ? body.name : '';
        const ccolor = typeof body?.color === 'string' ? body.color : undefined;
        if (cname && /^Kalender( · geteilt)?$/i.test(cname)) {
          const old = await oldCalendarLabel(rt, p.cal, client, relays);
          if (old.name && old.name !== cname) {
            const fixed = /· geteilt$/i.test(old.name) ? old.name : `${old.name} · geteilt`;
            rt.cfg.keyring.setLabel(p.cal, fixed, old.color || ccolor);
            labelsDirty = true;
            await rt.repo.put({ type: 'calendar', id: p.cal, cal: p.cal, body: { ...(body ?? {}), name: fixed, color: old.color || ccolor || '#8be9c1' } });
          }
        } else if (cname && (rt.cfg.keyring.label(p.cal).name !== cname || (ccolor && rt.cfg.keyring.label(p.cal).color !== ccolor))) {
          rt.cfg.keyring.setLabel(p.cal, cname, ccolor);
          labelsDirty = true;
        }
      }
      const dead = (await rt.store.list(undefined, p.cal)).filter((r) => r.deleted && r.author !== pub);
      if (dead.length === 0) continue;
      // peer tombstones are authoritative LWW; auto-restore was resurrecting old test tasks every round
      if (!restoreTombstonesEnabled()) continue;
      const n = await restoreTombstoned(rt, pub, p.cal, dead.map((r) => ({ d: r.d, type: r.type, id: r.id, iso: r.iso, epoch: r.epoch, createdAt: r.createdAt, eventId: r.eventId })), relays, client, opts.onProgress);
      result.applied += n;
    }
    if (labelsDirty) saveKeyring(rt.cfg.keyring);
  }

  // 1b3) undo orphan-repair misassignments … (decrypts every row: 1×/h, not every round)
  const healAtKey = `v6:healAt:${pub}`;
  if (Date.now() - ((await rt.store.getMeta<number>(healAtKey)) ?? 0) > 3600_000) {
    const cals = await rt.store.live('calendar');
    const knownCals = new Set(cals.map((c) => c.id));
    const nameById = new Map(cals.map((c) => [c.id, String((c.body ?? rt.repo.read(c))?.name ?? '')]));
    const privIds = new Set(cals.filter((c) => /^Private$/i.test(nameById.get(c.id) ?? '')).map((c) => c.id));
    const liveItems = (await rt.store.live()).filter((r) => r.type !== 'calendar' && r.cal);
    const moves: { r: (typeof liveItems)[number]; to: string }[] = [];
    const ambiguous: (typeof liveItems)[number][] = [];
    for (const r of liveItems) {
      const body = r.body ?? rt.repo.read(r);
      const bc = body && typeof body.calendarId === 'string' ? body.calendarId : '';
      if (bc && bc !== r.cal && knownCals.has(bc)) { moves.push({ r, to: bc }); continue; }
      if (privIds.has(r.cal) && client) ambiguous.push(r);
    }
    if (ambiguous.length > 0 && client) {
      const byD = new Map(ambiguous.map((r) => [r.d, r]));
      for (let i = 0; i < ambiguous.length; i += 50) {
        const chunk = ambiguous.slice(i, i + 50);
        const evs = await client.query({ kinds: ITEM_KINDS, '#d': chunk.map((r) => r.d), limit: 500 }, relays).catch(() => [] as NostrEvent[]);
        for (const ev of evs) {
          if (ev.tags.some((t) => t[0] === 'deleted' && t[1] === '1') || ev.content.length === 0) continue;
          const d = ev.tags.find((t) => t[0] === 'd')?.[1] ?? '';
          const r = byD.get(d);
          if (!r) continue;
          const ec = ev.tags.find((t) => t[0] === 'c')?.[1] ?? ev.tags.find((t) => t[0] === 'cal')?.[1] ?? '';
          if (ec && ec !== r.cal && knownCals.has(ec)) { moves.push({ r, to: ec }); byD.delete(d); }
        }
      }
    }
    for (const { r, to } of moves) {
      const body = r.body ?? rt.repo.read(r);
      if (!body) continue;
      await rt.repo.put({ type: r.type, id: r.id, iso: r.iso, cal: to, body: { ...body, calendarId: to } });
    }
    if (moves.length > 0) opts.onProgress?.(`v5: ${moves.length} Einträge dem richtigen Kalender zugeordnet`);
    await rt.store.setMeta(healAtKey, Date.now());
  }

  // 1b4) rows encrypted with an OLD key (alt) -> re-encrypt with the current primary key so peers can read them
  if (client) {
    let reenc = 0;
    for (const p of rt.cfg.keyring.all()) {
      if (!rt.cfg.keyring.hasAlts(p.cal)) continue;
      for (const r of await rt.store.live(undefined, p.cal)) {
        if (!r.encrypted) continue;
        const prim = rt.cfg.keyring.current(p.cal);
        const ek = rt.cfg.keyring.keyFor(p.cal, r.epoch);
        const primary = prim ? { key: prim.key, epoch: prim.epoch } : ek ? { key: ek, epoch: r.epoch } : null;
        if (!primary) continue;
        let body = r.body;
        if (!body) {
          for (const k of rt.cfg.keyring.keysFor(p.cal, r.epoch)) {
            const b = decryptBody(k, r.content);
            if (b) { body = b as Record<string, unknown>; break; }
          }
        }
        // already encrypted with the CURRENT primary key (same epoch) -> nothing to do
        if (r.body && r.epoch === primary.epoch && decryptBody(primary.key, r.content)) continue;
        if (reenc >= 200) break;
        if (!body) continue;
        await rt.repo.put({ type: r.type, id: r.id, iso: r.iso, cal: r.type === 'calendar' ? p.cal : r.cal, body });
        reenc += 1;
      }
    }
    if (reenc > 0) opts.onProgress?.(`v5: ${reenc} Einträge mit neuem Key re-signiert`);
  }

  if (Date.now() - tHeal > 500) dlog('step', `self-heal ms=${Date.now() - tHeal}`);
  // 1c) new relay added to the list -> upload existing history automatically
  const knownRelays = (await rt.store.getMeta<string[]>(relaysKnownKey(pub))) ?? [];
  const newRelays = knownRelays.length > 0 ? relays.filter((r) => !knownRelays.includes(r)) : [];
  if (newRelays.length > 0 && (await rt.store.count()) > 0) {
    opts.onProgress?.(`v5: neuer Relay (${newRelays.length}) → Historie hochladen …`);
    const rep = await republishAllV5(relays);
    result.pushed += rep.count;
  }

  // 2) push outbox (self-backup missing keys first, then bounded batch)
  const tPush = Date.now();
  await ensureSelfWraps(rt, pub, relays);
  await rt.outbox.prune(relays, { nowMs: nowMs() });
  // bounded push: at most 600 jobs + 20 s wall clock so a dead relay can never stall a round for minutes
  result.reports = await Promise.race([
    client.flush(rt.outbox, relays, opts.now, 32, opts.maxFlush ?? 600, (ok, done, total) => opts.onProgress?.(`v5: ${ok}/${total} gesendet …`)),
    new Promise<RelayReport[]>((res) => setTimeout(() => res([]), 20_000)),
  ]);
  result.pushed += result.reports.filter((r) => r.ok).length;
  const ob = rt.outbox as unknown as { sizeLive?: () => Promise<number>; size?: () => Promise<number> };
  result.pending = (await (ob.sizeLive?.() ?? ob.size?.())) ?? 0;
  if (Date.now() - tPush > 500) dlog('step', `push ms=${Date.now() - tPush} ok=${result.pushed} pending=${result.pending}`);
  if (result.pending > 0) opts.onProgress?.(`v5: ${result.pushed} gesendet · ${result.pending} offen …`);

  // 4) pull items: own + known members (calendars we hold keys for)
  const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
  const authors = [pub, ...members.filter((m) => m !== pub)];
  const since = await rt.store.getMeta<number>(cursorKey(pub));
  let newestSeen = 0;
  const filter: Filter = {
    kinds: ITEM_KINDS,
    authors,
    ...(since ? { since: Math.max(0, since - 10800) } : {}),
  };
  const pageProgress = (p: number, got: number, total: number) => opts.onProgress?.(`v5: hole Seite ${p} · ${total} …`);
  const events: NostrEvent[] = await client.queryAll(filter, relays, 500, 20, pageProgress).catch(() => [] as NostrEvent[]);
  // calendars separately (tiny, critical for the UI) so they land even if event pagination hiccups
  const calFilter: Filter = { kinds: [KINDS.calendar], authors, ...(since ? { since: Math.max(0, since - 10800) } : {}) };
  const calEvents: NostrEvent[] = await client.queryAll(calFilter, relays).catch(() => [] as NostrEvent[]);
  // contacts are master-key rows without a `c` tag: fetch newest N always (same head-check idea)
  const contactEvents: NostrEvent[] = await client.query({ kinds: [KINDS.contact], authors: [pub], limit: 300 }, relays).catch(() => [] as NostrEvent[]);
  // Personal rows (no `cal` tag → encrypted with the account master): tasks/notes/habits/logs/goals.
  // Pull the newest 500 every round regardless of the cursor, so a fresh install/backup-restore
  // gets them even if the incremental window or #c walk missed them.
  const personalEvents: NostrEvent[] = await client.query({
    kinds: [KINDS.task, KINDS.note, KINDS.habit, KINDS.habitLog, KINDS.goal], authors: [pub], limit: 500,
  }, relays).catch(() => [] as NostrEvent[]);
  if (gen !== roundGeneration) return result; // reset happened mid-pull — discard stale data
  // Never store blobs of calendars we have no key for (e.g. another user's private cal seen via authors)
  const knownCalSet = new Set(rt.cfg.keyring.all().map((p) => p.cal));
  // clean previously stored locked blobs from calendars this account has no key for (old global pull)
  {
    let pruned = 0;
    for (const r of await rt.store.list()) {
      if (!r.encrypted || r.body || !r.cal || knownCalSet.has(r.cal)) continue;
      if (r.author === pub) continue; // never touch our own rows
      await rt.store.remove(r.type, r.id, r.iso);
      pruned += 1;
    }
    if (pruned > 0) opts.onProgress?.(`v5: ${pruned} fremde verschlüsselte Alt-Zeilen entfernt`);
  }
  const inOurCals = (ev: NostrEvent) => {
    if (ev.kind === KINDS.contact) return true;
    const c = ev.tags.find((t) => t[0] === 'c')?.[1] ?? ev.tags.find((t) => t[0] === 'cal')?.[1] ?? '';
    return c === '' || knownCalSet.has(c);
  };
  const merged = new Map<string, NostrEvent>();
  for (const ev of [...events, ...calEvents, ...contactEvents, ...personalEvents]) if (inOurCals(ev) && !merged.has(ev.id)) merged.set(ev.id, ev);
  const allEvents = [...merged.values()];
  for (const ev of allEvents) {
    pulledIds.add(ev.id);
    newestSeen = Math.max(newestSeen, ev.created_at);
  }
  if (allEvents.length > 0) result.applied += await rt.repo.ingestEvents(allEvents);

  // 5) shared calendars: pull by #cal tag (works for link joins where the peer's pubkey is unknown)
  const backfill = new Set((await rt.store.getMeta<string[]>(backfillKey(pub))) ?? []);
  const keyCals = [...new Set(rt.cfg.keyring.all().map((p) => p.cal))];
  const calPull = [...new Set([...keyCals, ...backfill])];
  if (calPull.length > 0) {
    const left: string[] = [];
    const health = { ...((await rt.store.getMeta<Record<string, CalHealth>>(healthKey(pub))) ?? {}) };
    const manifestClients = [{ client, relays }];
    const tHeads = Date.now();
    const headSinceKey = `v6:headSince:${pub}`;
    const headSince = (await rt.store.getMeta<Record<string, number>>(headSinceKey)) ?? {};
    const sinceByCal = new Map<string, number>(Object.entries(headSince));
    // Only ask for headers newer than what we already pulled per cal (replaceable, monotonic ts).
    const sinceVals = calPull.map((c) => sinceByCal.get(c) ?? 0);
    const sinceMin = Math.min(...sinceVals);
    const preHeads = sinceMin > 0
      ? await client.queryFast({ kinds: [KINDS.snap], '#c': calPull, since: sinceMin, limit: 200 }, relays, 2000).catch(() => [] as NostrEvent[])
      : await client.queryFast({ kinds: [KINDS.snap], '#c': calPull, limit: 200 }, relays, 2000).catch(() => [] as NostrEvent[]);
    for (const ev of preHeads) {
      const c = ev.tags.find((t) => t[0] === 'c')?.[1] ?? '';
      const i = calPull.indexOf(c);
      if (i >= 0 && ev.created_at > (sinceByCal.get(c) ?? 0)) sinceByCal.set(c, ev.created_at);
    }
    await rt.store.setMeta(headSinceKey, Object.fromEntries(calPull.map((c) => [c, sinceByCal.get(c) ?? 0])));
    const headByCal = new Map<string, NostrEvent>();
    for (const ev of preHeads) {
      const c = ev.tags.find((t) => t[0] === 'c')?.[1] ?? '';
      if (ev.pubkey !== pub && isRevokedByPub(c, ev.pubkey)) continue;
      const prev = headByCal.get(c);
      if (!prev || ev.created_at > prev.created_at || (ev.created_at === prev.created_at && ev.id < prev.id)) headByCal.set(c, ev);
    }
    const ackAt0 = (await rt.store.getMeta<number>(ackPullKey(pub))) ?? 0;
    let acksByCal: Record<string, { count: number; diff: boolean }[]> | null = null;
    if (client && nowMs() - ackAt0 > 300_000) {
      try {
        const all = await Promise.race([pullAcksMany(sctx, pub, calPull, client, relays), new Promise<Record<string, never[]>>((res) => setTimeout(() => res({}), 3000))]);
        const localHashes: Record<string, string> = {};
        for (const cal of calPull) localHashes[cal] = stateHash(localEntries(await rt.store.list(undefined, cal), cal));
        acksByCal = {};
        for (const [cal, list] of Object.entries(all)) {
          acksByCal[cal] = list.slice(0, 4).map((a) => ({ count: a.count, diff: a.hash !== localHashes[cal] }));
        }
        await rt.store.setMeta(ackPullKey(pub), nowMs());
      } catch { /* best-effort */ }
    }
    // one shared 5-min race window across all calendars (events newer than the newest snapshot header)
    const newestHeadTs = Math.max(0, ...[...headByCal.values()].map((e) => e.created_at));
    if (newestHeadTs > 0) {
      const recent = await client.queryFast({ kinds: ITEM_KINDS, '#c': calPull, since: Math.max(0, newestHeadTs - 300), limit: 500 }, relays, 2000).catch(() => [] as NostrEvent[]);
      if (recent.length > 0) {
        for (const ev of recent) { pulledIds.add(ev.id); newestSeen = Math.max(newestSeen, ev.created_at); }
        result.applied += await rt.repo.ingestEvents(recent);
      }
    }
    if (Date.now() - tHeads > 500) dlog('step', `heads+acks ms=${Date.now() - tHeads}`);
    let gapAny = false;
    for (const cal of calPull) {
      const tCal = Date.now();
      const appBefore = result.applied;
      let pages = 1;
      let pulled = 0;
      let ingTotal = 0;
      let probe = '';
      let probeBad = false;
      let probeOk = 0;
      let probeTot = 0;
      let newest = 0;
      let fresh = 0;
      let meta: Partial<CalHealth> = {};
      try {
        const full = backfill.has(cal);
        // Full backfill must walk history, not trust a possibly-partial snapshot header.
        const snap = full ? null : await fetchSnapshot(sctx, pub, cal, client, relays, headByCal.get(cal)).catch(() => null);
        if (snap) {
          // v6 snapshot path: index [d,rev] -> missing/older by #d, stale -> re-put, recent since fast-path
          const localRows = await rt.store.list(undefined, cal);
          const localMap = new Map(localRows.map((r) => [r.d, rowRev(r)]));
          const snapMap = new Map(snap.data.entries);
          const missing: string[] = [];
          const stale: { type: ItemRow['type']; id: string; iso?: string; cal: string; body: Record<string, unknown> | null }[] = [];
          for (const [d, rev] of snapMap) {
            const lr = localMap.get(d);
            if (lr == null || rev > lr) missing.push(d);
          }
          const localByD = new Map(localRows.map((r) => [r.d, r]));
          for (const [d, rev] of localMap) {
            const sr = snapMap.get(d);
            if (sr == null || rev > sr) {
              const r = localByD.get(d);
              if (r) stale.push({ type: r.type, id: r.id, iso: r.iso, cal: r.cal, body: r.deleted ? null : (r.body ?? rt.repo.read(r)) });
            }
          }
          const evs: NostrEvent[] = [];
          for (let i = 0; i < missing.length; i += 80) {
            const chunk = missing.slice(i, i + 80);
            const got = await client.queryFast({ kinds: ITEM_KINDS, '#d': chunk, limit: 500 }, relays, 2500).catch(() => [] as NostrEvent[]);
            evs.push(...got);
          }
          const uniq = new Map<string, NostrEvent>();
          for (const ev of evs) uniq.set(ev.id, ev);
          for (const ev of uniq.values()) { pulled += 1; newest = Math.max(newest, ev.created_at); newestSeen = Math.max(newestSeen, ev.created_at); pulledIds.add(ev.id); }
          if (uniq.size > 0) result.applied += await rt.repo.ingestEvents([...uniq.values()]);
          for (const st of stale.slice(0, 600)) {
            const row = localByD.get(addressFor(st.type, st.id, st.iso));
            if (!row) continue;
            const rev = rowRev(row);
            const liveBody = row.deleted ? null : (row.body ?? rt.repo.read(row));
            // never re-sign a locked row as {rev}: that would erase the original content
            if (!row.deleted && !liveBody) { if (!full) { probeBad = true; dlog('walk', `locked-stale skip cal=${short(cal)} d=${short(row.d)}`); } continue; }
            const bodyKeep = row.deleted ? null : { ...(liveBody ?? {}), rev };
            const kk = rt.repo.keyFor(row.cal, row.epoch);
            const draft = buildItemDraft({
              type: row.type, id: row.id, iso: row.iso, cal: row.cal, epoch: row.epoch, createdAt: Math.max(Math.floor(nowMs() / 1000), row.createdAt),
              body: bodyKeep, rev, deleted: row.deleted,
              encryptedContent: kk && !row.deleted ? encryptWithKey(kk.key, JSON.stringify(bodyKeep)) : undefined,
            });
            const ev = await rt.cfg.signer.signEvent(draft as EventTemplate);
            await rt.repo.ingestEvent(ev);
            await client.publishFast(ev, relays).catch(() => []);
          }
          meta = { local: localRows.length, snap: snap.data.entries.length, missing: missing.length, stale: stale.length };
          pages = 1 + Math.ceil(missing.length / 80);
        } else {
          // fallback: full/newest->oldest walk (#c), then publish a fresh snapshot
          const known = new Set((await rt.store.list(undefined, cal)).map((r) => r.eventId).filter(Boolean));
          let until: number | undefined;
          pages = 0;
          const maxPages = full ? 40 : 20;
          for (let page = 0; page < maxPages; page += 1) {
            const pg: Filter = { kinds: ITEM_KINDS, '#c': [cal], limit: 500, ...(until != null ? { until } : {}) };
            const evs = await client.query(pg, relays);
            pages += 1;
            pulled += evs.length;
            if (evs.length === 0) break;
            let added = 0;
            for (const ev of evs) {
              if (known.has(ev.id)) continue;
              known.add(ev.id);
              added += 1;
              newest = Math.max(newest, ev.created_at);
              newestSeen = Math.max(newestSeen, ev.created_at);
              pulledIds.add(ev.id);
            }
            const ing = await rt.repo.ingestEvents(evs);
            result.applied += ing;
            ingTotal += ing;
            if (pages <= 2 && evs.length > 0 && probeTot < 50) {
              const fn = rt.repo.decryptFor(cal, 0) ?? rt.repo.decryptFor(cal);
              const take = evs.slice(0, 25);
              let ok = 0;
              if (fn) for (const ev of take) { try { if (parseItemEvent(ev, { decrypt: fn })) ok += 1; } catch { /* ignore */ } }
              probeOk += ok; probeTot += take.length;
            }
            const oldest = Math.min(...evs.map((e) => e.created_at));
            if (oldest <= 1) break;
            // merge relays can return < limit unique events per page: never stop on size, only on progress
            if (until != null && oldest >= until) break;
            if (added === 0 && pages > 1) break;
            until = oldest - 1;
          }
          const rowsNow = await rt.store.list(undefined, cal);
          meta = { local: rowsNow.length, snap: 0, missing: 0, stale: 0 };
          if (probeTot > 0) {
            probe = `${probeOk}/${probeTot}`;
            if (probeOk < Math.ceil(probeTot * 0.5)) {
              probeBad = true; gapAny = true;
              dlog('walk', `key-gap cal=${short(cal)} probe=${probe} (backfill+snapshot keep)`);
            }
          }
          if (full) dlog('step', `walk cal=${short(cal)} pages=${pages} rows=${rowsNow.length} events=${known.size} ing=${ingTotal} probe=${probe}`);
        }
        if (client) {
          const tP = Date.now();
          const pubRes = snapshotPublishAllowed(probeBad, meta.missing) ? await publishSnapshotIfChanged(sctx, pub, cal, client, relays) : null;
          const cmNow = (await rt.store.getMeta<Record<string, string[]>>(calMembersKey(pub))) ?? {};
          const rvNow = (await rt.store.getMeta<Record<string, string[]>>(`v6:revokedMap:${pub}`)) ?? {};
          await publishOwnerProofIfChanged(sctx, pub, cal, { members: cmNow[cal] ?? [], revoked: rvNow[cal] ?? [] }, client, relays).catch(() => false);
          await publishManifestIfChanged(sctx, pub, cal, manifestClients);
          if (probeBad) dlog('publish', `skip ack cal=${short(cal)} key-gap probe=${probe}`);
          else await publishAck(sctx, pub, cal, client, relays, pubRes ? { hash: pubRes.hash, count: pubRes.count } : undefined);
          if (Date.now() - tP > 500) dlog('step', `publish cal=${short(cal)} ms=${Date.now() - tP} snapSent=${pubRes?.sent ?? -1}`);
          meta.peer = acksByCal ? (acksByCal[cal] ?? []) : health[cal]?.peer;
        }
        if (Date.now() - tCal > 500) dlog('step', `cal=${short(cal)} ms=${Date.now() - tCal} local=${meta.local} snap=${meta.snap} miss=${meta.missing} stale=${meta.stale} fresh=${fresh}`);
        fresh = result.applied - appBefore;
        health[cal] = { cal, at: nowMs(), pages, fresh, pulled, newest, ...meta };
        if (probeBad && !left.includes(cal)) left.push(cal);
      } catch (err) {
        if (isDbTimeout(err)) throw err;
        health[cal] = { cal, at: nowMs(), pages, fresh, pulled, newest, error: err instanceof Error ? err.message : 'pull failed', ...meta };
        if (backfill.has(cal)) left.push(cal);
      }
    }
    await rt.store.setMeta(healthKey(pub), health);
    await rt.store.setMeta(backfillKey(pub), left);
    if (healPending) {
      const bad = gapAny || Object.values(health).some((h) => h.error);
      if (!bad) await rt.store.setMeta(healPending, 1);
      else dlog('walk', 'heal pending (gap/err) — retry next round');
    }
  }

  // cursor = newest event we actually saw (wall clock could jump past backdated publishes)
  if (newestSeen > 0) await rt.store.setMeta(cursorKey(pub), newestSeen);
  await rt.store.setMeta(relaysKnownKey(pub), relays);
  result.pulled = pulledIds.size;
  result.changed = result.migrated > 0 || result.pushed > 0 || result.applied > 0 || result.wraps > 0;
  result.ms = Date.now() - t0;
  return result;
}

let roundInFlight: Promise<V5RoundResult> | null = null;
let scheduledTimer: ReturnType<typeof setTimeout> | null = null;
let scheduledOpts: V5RoundOptions = {};

/** Debounced background round after local writes / relay changes. */
export function scheduleV5Round(opts: V5RoundOptions = {}, delay = 500): void {
  if (isSyncPaused()) return;
  scheduledOpts = opts;
  if (scheduledTimer) clearTimeout(scheduledTimer);
  scheduledTimer = setTimeout(() => {
    scheduledTimer = null;
    const o = scheduledOpts;
    scheduledOpts = {};
    void v5Round(o).catch(() => undefined);
  }, delay);
}

const PAUSED_KEY = 'daybook5:paused';
export function isSyncPaused(): boolean { try { return localStorage.getItem(PAUSED_KEY) === '1'; } catch { return false; } }
export function setSyncPaused(on: boolean): void {
  try { if (on) localStorage.setItem(PAUSED_KEY, '1'); else localStorage.removeItem(PAUSED_KEY); } catch { /* ignore */ }
}

/** One sync round; concurrent callers (tick + button) share the running round. */
export function v5Round(opts: V5RoundOptions = {}): Promise<V5RoundResult> {
  if (isSyncPaused()) return Promise.resolve({ migrated: 0, pushed: 0, pulled: 0, applied: 0, wraps: 0, pending: 0, changed: false, reports: [] });
  if (typeof document !== 'undefined' && document.hidden) return Promise.resolve({ migrated: 0, pushed: 0, pulled: 0, applied: 0, wraps: 0, pending: 0, changed: false, reports: [] });
  if (roundInFlight) return roundInFlight;
  const t0 = Date.now();
  dlog('round', `start keys=${getV5Runtime()?.cfg.keyring.all().length ?? 0}`);
  const runGuarded = async (): Promise<V5RoundResult> => {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: LockManager }).locks : undefined;
    if (!nav?.request) return doV5Round(opts);
    let skipped = false;
    const res = await nav.request('daybook5-sync', { ifAvailable: true }, async (lock) => {
      if (!lock) { skipped = true; return null; }
      return doV5Round(opts);
    }).catch(() => null);
    if (skipped || res == null) return doV5Round({ ...opts, localOnly: true });
    return res;
  };
  roundInFlight = runGuarded()
    .then((r) => {
      const ms = Date.now() - t0;
      dlog('round', `done ms=${ms}${ms > 120000 ? ' resumed-from-sleep' : ''} mig=${r.migrated} push=${r.pushed} pull=${r.pulled} app=${r.applied} wraps=${r.wraps} keys=${getV5Runtime()?.cfg.keyring.all().length ?? 0}`);
      return r;
    })
    .catch((e) => {
      dlog('round', `ERR ms=${Date.now() - t0} ${e instanceof Error ? e.message : String(e)}`);
      if (isDbTimeout(e)) {
        recoverFromDbHang('round');
        return { migrated: 0, pushed: 0, pulled: 0, applied: 0, wraps: 0, pending: 0, changed: true, reports: [] } as V5RoundResult;
      }
      throw e;
    })
    .finally(() => { roundInFlight = null; });
  return roundInFlight;
}

/** Auto-resurrecting peer tombstones caused old tasks to come back; repair only when explicitly requested. */
function rawDead<T extends { deleted: boolean; author?: string }>(rows: T[], pub: string): T[] { return rows.filter((r) => r.deleted && r.author !== pub); }
function restoreTombstonesEnabled(): boolean {
  try { return localStorage.getItem('daybook5:restoreTombstones') === '1'; } catch { return false; }
}
/** Re-sign old item versions that a peer tombstoned (relay keeps history via #d query). */
async function restoreTombstoned(rt: Rt, pub: string, cal: string, tombstones: { d: string; type: string; id: string; iso?: string; epoch: number; createdAt: number; eventId: string }[], relays: string[], client: RelayClient, onProgress?: (m: string) => void): Promise<number> {
  if (tombstones.length === 0) return 0;
  const byD = new Map(tombstones.map((t) => [t.d, t]));
  const oldByD = new Map<string, NostrEvent>();
  const ds = [...byD.keys()];
  for (let i = 0; i < ds.length; i += 50) {
    const chunk = ds.slice(i, i + 50);
    const evs = await client.query({ kinds: ITEM_KINDS, '#d': chunk, limit: 500 }, relays).catch(() => [] as NostrEvent[]);
    for (const ev of evs) {
      if (ev.tags.some((t) => t[0] === 'deleted' && t[1] === '1')) continue;
      const d = ev.tags.find((t) => t[0] === 'd')?.[1] ?? '';
      const cur = oldByD.get(d);
      if (cur && cur.created_at >= ev.created_at) continue;
      oldByD.set(d, ev);
    }
  }
  const queue: { event: NostrEvent; relays: string[]; address: string }[] = [];
  const events: NostrEvent[] = [];
  for (const [d, old] of oldByD) {
    const tomb = byD.get(d)!;
    const parsed = parseItemEvent(old, { decrypt: rt.repo.decryptFor(cal, tomb.epoch) });
    const body = parsed?.body ?? null;
    if (!body || !parsed) continue;
    const key = rt.repo.keyFor(cal, tomb.epoch);
    let createdAt = Math.max(tomb.createdAt + 1, Math.floor(Date.now() / 1000));
    let ev: NostrEvent | null = null;
    for (let tries = 0; tries < 12; tries += 1) {
      const draft = buildItemDraft({
        type: tomb.type as never, id: tomb.id, iso: tomb.iso, cal, body, epoch: tomb.epoch, createdAt,
        encryptedContent: key ? encryptWithKey(key.key, JSON.stringify(body)) : undefined,
      });
      const signed = await rt.cfg.signer.signEvent(draft as EventTemplate);
      if (signed.id < tomb.eventId || createdAt > tomb.createdAt + 5) { ev = signed; break; }
      createdAt += 1;
    }
    if (!ev) continue;
    events.push(ev);
    queue.push({ event: ev, relays, address: addressFor(tomb.type as never, tomb.id, tomb.iso) });
  }
  if (events.length === 0) return 0;
  await rt.repo.ingestEvents(events);
  await rt.outbox.enqueueMany(queue, { force: true });
  onProgress?.(`v5: ${events.length} Einträge wiederhergestellt`);
  return events.length;
}

/** Recover a calendar's original name/color from relay history (#d) or v4 rows. */
async function oldCalendarLabel(rt: Rt, cal: string, client: RelayClient | null, relays: string[]): Promise<{ name?: string; color?: string }> {
  if (client) {
    try {
      const evs = await client.query({ kinds: [KINDS.calendar], '#d': [`cal:${cal}`], limit: 10 }, relays);
      const olds = evs.filter((e) => !e.tags.some((t) => t[0] === 'deleted' && t[1] === '1') && e.content.length > 0)
        .sort((a, b) => b.created_at - a.created_at);
      for (const ev of olds) {
        const ep = Number(ev.tags.find((t) => t[0] === 'epoch')?.[1] ?? 0);
        const parsed = parseItemEvent(ev, { decrypt: rt.repo.decryptFor(cal, ep) });
        const b = parsed?.body;
        if (b && typeof b.name === 'string' && b.name.trim() && !/^Kalender( · geteilt)?$/i.test(b.name.trim())) {
          return { name: b.name, color: typeof b.color === 'string' ? b.color : undefined };
        }
      }
    } catch { /* relay history optional */ }
  }
  try {
    const rows = await v4.allRows();
    const row = rows.find((r) => r.kind === 'calendars' && r.id === cal);
    const b = row?.data as { name?: string; color?: string } | undefined;
    if (b?.name) return { name: b.name, color: b.color };
  } catch { /* ignore */ }
  return {};
}

async function addInvite(rt: Rt, pub: string, payload: SharePayload, sender: string, _at = 0): Promise<void> {
  // Deleted = deleted: owner auto-wraps/manifests/pending re-shares never resurrect it
  // (NIP-59 randomizes wrap created_at ±2 days, so timestamps can't tell old from new).
  // Only an explicit user action (accept button / link / addInviteFromLink) clears the tombstone.
  if (isCalendarDeleted(payload.cal)) return;
  const isNew = !rt.cfg.keyring.keyFor(payload.cal, payload.epoch);
  rt.cfg.keyring.add(payload);
  resolveCalRevoked(payload.cal, payload.epoch);
  saveKeyring(rt.cfg.keyring);
  if (sender === pub) {
    // own key restored from self-backup — mark as wrapped, never a member
    const done = (await rt.store.getMeta<string[]>(selfWrappedKey(pub))) ?? [];
    const id = `${payload.cal}:${payload.epoch}`;
    if (!done.includes(id)) await rt.store.setMeta(selfWrappedKey(pub), [...done, id]);
  } else if (sender) {
    const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
    if (!members.includes(sender)) await rt.store.setMeta(membersKey(pub), [...members, sender]);
    const cm = (await rt.store.getMeta<Record<string, string[]>>(calMembersKey(pub))) ?? {};
    const list = cm[payload.cal] ?? [];
    if (!list.includes(sender)) await rt.store.setMeta(calMembersKey(pub), { ...cm, [payload.cal]: [...list, sender] });
  }
  if (isNew) {
    const bf = (await rt.store.getMeta<string[]>(backfillKey(pub))) ?? [];
    if (!bf.includes(payload.cal)) await rt.store.setMeta(backfillKey(pub), [...bf, payload.cal]);
  }
}

export interface PendingV5Invite {
  id: string;
  cal: string;
  epoch: number;
  key: string;
  role: ShareRole;
  name?: string;
  sender: string; // npub hex
  at: number;
  /** Local first-seen ms; grace on an empty keyring uses this (old shares have old at). */
  seenAt?: number;
}

async function addPendingInvite(rt: Rt, pub: string, inv: PendingV5Invite): Promise<void> {
  // already known key/calendar -> never nag with an invite banner
  const cur = rt.cfg.keyring.current(inv.cal);
  if (cur && inv.epoch <= cur.epoch) return; // known same/older epoch -> refresh path, never a banner
  const list = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
  if (list.some((x) => x.id === inv.id)) return;
  // one invite per cal+epoch+key (same share arrives as envelope + 1059 + re-sends)
  const sameCal = list.filter((x) => x.cal === inv.cal);
  if (sameCal.some((x) => x.epoch === inv.epoch && x.key === inv.key)) return;
  // a newer/equal epoch replaces older pending invite for that calendar
  const rest = list.filter((x) => !(x.cal === inv.cal && x.epoch <= inv.epoch));
  await rt.store.setMeta(invitesKey(pub), [...rest, { ...inv, seenAt: Date.now() }].slice(-50));
}

export async function listV5Invites(): Promise<PendingV5Invite[]> {
  const rt = getV5Runtime();
  if (!rt) return [];
  const pub = await rt.cfg.signer.getPublicKey();
  const list = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
  const out: PendingV5Invite[] = [];
  const seen = new Set<string>();
  const anyKeys = rt.cfg.keyring.all().length > 0;
  for (const inv of list) {
    const cur = rt.cfg.keyring.current(inv.cal);
    if (cur && inv.epoch <= cur.epoch) continue; // known same/older epoch -> refresh, no banner
    // fresh empty device: give self-wrap/backup restore ~60 s before nagging for unknown cals
    // (seenAt = local first-seen; old partner shares have old created_at and must not bypass grace)
    if (!anyKeys) {
      const seenAt = inv.seenAt ?? 0;
      if (!seenAt || Date.now() - seenAt < 60_000) continue;
    }
    const k = `${inv.cal}|${inv.epoch}|${inv.key}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(inv);
  }
  // one banner per calendar (highest epoch/at)
  const byCal = new Map<string, PendingV5Invite>();
  for (const inv of out) {
    const prev = byCal.get(inv.cal);
    if (!prev || inv.epoch > prev.epoch || (inv.epoch === prev.epoch && inv.at > prev.at)) byCal.set(inv.cal, inv);
  }
  return [...byCal.values()];
}

export async function acceptV5InviteById(id: string): Promise<PendingV5Invite | null> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  const list = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
  const inv = list.find((x) => x.id === id);
  if (!inv) return null;
  const payload = buildSharePayload({ cal: inv.cal, epoch: inv.epoch, key: inv.key, role: inv.role, name: inv.name });
  unmarkCalendarDeleted(payload.cal);
  await addInvite(rt, pub, payload, inv.sender, inv.at ?? 0);
  void publishDeletedCals().catch(() => undefined);
  await rt.store.setMeta(invitesKey(pub), list.filter((x) => x.id !== id));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('daybook5:ready'));
  }
  return inv;
}

export async function declineV5Invite(id: string): Promise<void> {
  const rt = getV5Runtime();
  if (!rt) return;
  const pub = await rt.cfg.signer.getPublicKey();
  const list = (await rt.store.getMeta<PendingV5Invite[]>(invitesKey(pub))) ?? [];
  await rt.store.setMeta(invitesKey(pub), list.filter((x) => x.id !== id));
}

/** Self-backup + device sync: wrap every known calendar key to us and to all registered devices.
 *  The id includes a key fingerprint, so rotate/same-epoch new keys are distributed again. */
async function ensureSelfWraps(rt: Rt, pub: string, relays: string[]): Promise<number> {
  if (relays.length === 0) return 0;
  const done = new Set((await rt.store.getMeta<string[]>(selfWrappedKey(pub))) ?? []);
  const devices = getDevicePubkeys();
  const calMap = (await rt.store.getMeta<Record<string, string[]>>(calMembersKey(pub))) ?? {};
  let added = 0;
  for (const p of rt.cfg.keyring.all()) {
    // privacy: only explicitly shared calendars (per-calendar member list) leave the device
    const members = calMap[p.cal] ?? [];
    const recipients = [...new Set([pub, ...devices, ...members])];
    const fp = p.key.slice(0, 10) + ':' + (p.alts ?? []).map((a) => a.slice(0, 6)).join(',');
    const rid = recipients.map((x) => x.slice(0, 4)).sort().join('');
    const id = `${p.cal}:${p.epoch}:${fp}:${recipients.length}:${rid}`;
    if (done.has(id)) continue;
    const payload: SharePayload = { ...p, v: 5, createdAt: Math.floor(Date.now() / 1000) };
    // Self-restore uses the plain NIP-44 envelope (1 decrypt per cal) — a self-giftwrap costs 2 decrypts
    // (Amber/Bunker round-trips) and throttled Amb. Other devices/members still get both (1059 + envelope).
    const others = recipients.filter((r) => r !== pub);
    const wraps = [
      ...(others.length > 0 ? await wrapShareInvites({ sender: rt.cfg.signer, recipients: others, includeSelf: false, payload }) : []),
      ...(await sealOpenInvites({ sender: rt.cfg.signer, recipients, payload })),
    ];
    for (const w of wraps) await rt.outbox.enqueue(w, relays, `self:${id}:${w.id.slice(0, 8)}`);
    done.add(id);
    added += 1;
  }
  if (added > 0) await rt.store.setMeta(selfWrappedKey(pub), [...done].slice(-400));
  return added;
}

/** Manual/joint join via link data (no giftwrap needed). */
export async function addInviteFromLink(payload: SharePayload, sender = ''): Promise<void> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  unmarkCalendarDeleted(payload.cal);
  await addInvite(rt, pub, payload, sender, Date.now());
  void publishDeletedCals().catch(() => undefined);
}

export async function v5Members(): Promise<string[]> {
  const rt = getV5Runtime();
  if (!rt) return [];
  const pub = await rt.cfg.signer.getPublicKey();
  return (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
}


/** Push-ish: keep a light REQ open; any new event for our calendars triggers a round (~1s). */
export function startLiveSync(): () => void {
  if (typeof WebSocket === 'undefined') return () => undefined;
  let stopped = false;
  const socks: WebSocket[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const kick = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; if (!stopped) scheduleV5Round({}, 50); }, 400);
  };
  const open = (url: string) => {
    if (stopped) return;
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { return; }
    socks.push(ws);
    ws.onopen = () => {
      const rt = getV5Runtime();
      const relays = rt?.cfg.relays ?? [];
      if (!rt || !relays.includes(url)) return;
      const cals = [...new Set(rt.cfg.keyring.all().map((p) => p.cal))];
      if (cals.length === 0) return;
      const since = Math.floor(Date.now() / 1000) - 20; // no full-history replay: bursts of 2000 EVENTS were stalling iOS
      ws.send(JSON.stringify(['REQ', 'daybook-live', {
        kinds: [KINDS.calendar, KINDS.event, KINDS.task, KINDS.note, KINDS.habit, KINDS.habitLog, KINDS.goal, KINDS.calManifest, KINDS.snap, KINDS.ack],
        '#c': cals,
        since,
      }]));
      // Invites/keys/shared-calendar events arrive as 1059 giftwrap or 30310 t=daybook-key (tagged #p, no #c):
      // a #p subscription lets the receiver start a round in ~0.4 s instead of waiting for the 2.5 s tick.
      void rt.cfg.signer.getPublicKey().then((pub) => {
        if (stopped || ws.readyState !== 1) return;
        ws.send(JSON.stringify(['REQ', 'daybook-live-p', { kinds: [1059, KINDS.calManifest], '#p': [pub], since }]));
      }).catch(() => undefined);
    };
    ws.onmessage = (msg) => {
      try {
        const m = JSON.parse(String(msg.data)) as unknown[];
        if (m[0] === 'EVENT') kick();
      } catch { /* ignore */ }
    };
    ws.onclose = () => {
      if (stopped) return;
      const i = socks.indexOf(ws);
      if (i >= 0) socks.splice(i, 1);
      setTimeout(() => open(url), 5000);
    };
  };
  let retry: ReturnType<typeof setTimeout> | null = null;
  const init = () => {
    if (stopped) return;
    const rt = getV5Runtime();
    const relays = rt?.cfg.relays ?? [];
    if (!rt || relays.length === 0 || rt.cfg.keyring.all().length === 0) {
      retry = setTimeout(init, 1000);
      return;
    }
    for (const url of relays) open(url);
  };
  init();
  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    if (timer) clearTimeout(timer);
    for (const ws of socks.splice(0)) { try { ws.close(); } catch { /* ignore */ } }
  };
}

export function describeV5Round(r: V5RoundResult): string {
  const bits: string[] = [];
  if (r.migrated) bits.push(`${r.migrated} importiert`);
  if (r.pushed) bits.push(`${r.pushed} gesendet`);
  if (r.applied) bits.push(`${r.applied} empfangen`);
  if (r.wraps) bits.push(`${r.wraps} Einladung`);
  if (r.pending) bits.push(`${r.pending} offen`);
  return bits.length ? `v5: ${bits.join(' · ')}` : 'v5: alles aktuell';
}


function decodeRecipient(input: string): string {
  const t = input.trim();
  if (/^[0-9a-f]{64}$/i.test(t)) return t.toLowerCase();
  try {
    const d = nip19.decode(t);
    if (d.type === 'npub') return d.data;
  } catch { /* fallthrough */ }
  throw new Error('npub oder 64-stelliger Hex-Pubkey erwartet');
}

export interface CreatedV5Invite {
  payload: SharePayload;
  code: string;
  link: string;
  fragment: string;
  wraps: NostrEvent[];
  reports: RelayReport[];
}

/** Create (or reuse) the calendar key and build link + optional giftwrap for one recipient. */
export async function createV5Invite(input: {
  calendarId: string;
  name?: string;
  recipient?: string;
  role?: ShareRole;
  baseUrl?: string;
}): Promise<CreatedV5Invite> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const kr = rt.cfg.keyring;
  let cur = kr.current(input.calendarId);
  if (!cur) {
    kr.add(buildSharePayload({ cal: input.calendarId, epoch: 0, role: 'write', name: input.name }));
    saveKeyring(kr);
    cur = kr.current(input.calendarId);
  }
  if (!cur) throw new Error('kein Kalender-Key');
  const role: ShareRole = input.role ?? cur.role;
  const payload = buildSharePayload({
    cal: input.calendarId, epoch: cur.epoch, key: cur.key, role, name: input.name,
    createdAt: Math.floor(Date.now() / 1000),
  });
  const curAllKeys = kr.all().find((x) => x.cal === input.calendarId && x.epoch === cur.epoch);
  if (curAllKeys?.alts?.length) payload.alts = curAllKeys.alts;
  // shared calendars get a distinct label so a local calendar named "Familie"
  // never gets confused with the actually shared one
  try {
    const row = await rt.store.get('calendar', input.calendarId);
    const body = row ? (row.body ?? rt.repo.read(row)) : null;
    if (body && typeof body.name === 'string' && !/· geteilt$/i.test(body.name)) {
      await rt.repo.put({ type: 'calendar', id: input.calendarId, cal: input.calendarId, body: { ...body, name: `${body.name} · geteilt` } });
    }
  } catch { /* label is optional */ }
  const base = input.baseUrl ?? (typeof window !== 'undefined' ? window.location.origin : '');
  const wraps: NostrEvent[] = [];
  const reports: RelayReport[] = [];
  if (input.recipient?.trim()) {
    const recipient = decodeRecipient(input.recipient);
    const w = [
      ...(await wrapShareInvites({ sender: rt.cfg.signer, recipients: [recipient], payload, includeSelf: true })),
      ...(await sealOpenInvites({ sender: rt.cfg.signer, recipients: [recipient], payload, includeSelf: true })),
    ];
    const relaysNow = rt.cfg.relays ?? [];
    const clientNow = relaysNow.length > 0 ? clientFor(relaysNow) : null;
    for (const ev of w) {
      wraps.push(ev);
      if (relaysNow.length === 0 || !clientNow) continue;
      // publish immediately; only queue retries for relays that did not accept
      const reps = await clientNow.publish(ev, relaysNow);
      reports.push(...reps);
      const failed = reps.filter((r) => !r.ok).map((r) => r.relay);
      if (failed.length > 0) await rt.outbox.enqueue(ev, failed, `share:${payload.cal}:${recipient}:${ev.id.slice(0, 10)}`);
    }
    const pub = await rt.cfg.signer.getPublicKey();
    const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
    if (recipient !== pub && !members.includes(recipient)) {
      await rt.store.setMeta(membersKey(pub), [...members, recipient]);
    }
    if (recipient !== pub) {
      const cm = (await rt.store.getMeta<Record<string, string[]>>(calMembersKey(pub))) ?? {};
      const list = cm[input.calendarId] ?? [];
      if (!list.includes(recipient)) await rt.store.setMeta(calMembersKey(pub), { ...cm, [input.calendarId]: [...list, recipient] });
    }
    if (rt.cfg.relays && rt.cfg.relays.length > 0) {
      const client = clientFor(rt.cfg.relays);
      await client.flush(rt.outbox, rt.cfg.relays, Date.now(), 8, 800);
    }
  }
  return { payload, code: encodeInviteCode(payload), link: inviteLink(base, payload), fragment: inviteFragment(payload), wraps, reports };
}

/** Join from a link/fragment: add key, mark calendar for backfill, next round pulls it. */
export async function acceptV5Invite(input: string): Promise<SharePayload> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const trimmed = input.trim();
  const link = parseInviteFragment(trimmed) ?? decodeInviteCode(trimmed);
  if (!link) throw new Error('Code/Link nicht erkannt');
  const payload: SharePayload = { v: 5, cal: link.cal, epoch: link.epoch, key: link.key, role: link.role };
  const pub = await rt.cfg.signer.getPublicKey();
  await addInvite(rt, pub, payload, '');
  return payload;
}

/** Remove a member: epoch+1, fresh key, invite remaining + self; members list updated. */
export async function revokeV5Member(calendarId: string, removePubkey: string, name?: string): Promise<{ epoch: number; key: string; wraps: number }> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  const cur = rt.cfg.keyring.current(calendarId);
  if (!cur) throw new Error('kein Kalender-Key');
  const members = (await rt.store.getMeta<string[]>(membersKey(pub))) ?? [];
  const calMap = (await rt.store.getMeta<Record<string, string[]>>(calMembersKey(pub))) ?? {};
  const calList = calMap[calendarId] ?? [];
  const remaining = calList.filter((m) => m !== removePubkey && m !== pub);
  const rotAt = Math.floor((rt.cfg.now?.() ?? Date.now()) / 1000);
  const rot = await rotateCalendar({
    sender: rt.cfg.signer, cal: calendarId, epoch: cur.epoch, remaining, name, role: 'write',
    now: rotAt,
  });
  markRevoked(calendarId, removePubkey);
  rt.cfg.keyring.add(rot.payload);
  saveKeyring(rt.cfg.keyring);
  const remainingLegacy = members.filter((m) => m !== removePubkey && m !== pub);
  await rt.store.setMeta(membersKey(pub), remainingLegacy);
  await rt.store.setMeta(calMembersKey(pub), { ...calMap, [calendarId]: remaining });
  const rvKey = `v6:revokedMap:${pub}`;
  const rvMap = (await rt.store.getMeta<Record<string, string[]>>(rvKey)) ?? {};
  rvMap[calendarId] = [...new Set([...(rvMap[calendarId] ?? []), removePubkey])];
  await rt.store.setMeta(rvKey, rvMap);
  const relays = rt.cfg.relays ?? [];
  for (const ev of rot.wraps) if (relays.length > 0) await rt.outbox.enqueue(ev, relays, `share:${calendarId}:${rot.epoch}:${ev.id.slice(0, 10)}`);
  if (relays.length > 0) await clientFor(relays).flush(rt.outbox, relays);
  return { epoch: rot.epoch, key: rot.key, wraps: rot.wraps.length };
}


/** Re-create and enqueue every live item (e.g. after adding a new relay). */
export async function republishAllV5(relays?: string[]): Promise<{ count: number; pending: number }> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const target = relays ?? rt.cfg.relays ?? [];
  const events: NostrEvent[] = [];
  const queue: { event: NostrEvent; relays: string[]; address: string }[] = [];
  const rows = await rt.store.live();
  const nowSec = Math.floor(Date.now() / 1000);
  // unique timestamps in the past (ends now-5): no relay 'too far in future' rejections, no until-ties
  const base = nowSec - rows.length - 5;
  let idx = 0;
  for (const row of rows) {
    const body = row.body ?? rt.repo.read(row);
    if (!body) continue;
    const key = rt.repo.keyFor(row.cal, row.epoch);
    idx += 1;
    const draft = buildItemDraft({
      type: row.type, id: row.id, iso: row.iso, cal: row.cal,
      body, epoch: row.epoch, createdAt: base + idx,
      encryptedContent: key ? encryptWithKey(key.key, JSON.stringify(body)) : undefined,
    });
    const event = await rt.cfg.signer.signEvent(draft as EventTemplate);
    events.push(event);
    if (target.length > 0) queue.push({ event, relays: target, address: row.d });
  }
  await rt.repo.ingestEvents(events);
  await rt.outbox.enqueueMany(queue, { force: true });
  await rt.outbox.prune(target);
  if (target.length > 0) {
    const client = clientFor(target);
    // Flush per relay in bounded batches until nothing more gets through.
    // (One global flush capped at 2500 jobs starved the 2nd relay and timed out
    // under 32 parallel sockets — uploads landed incomplete.)
    for (const relay of target) {
      for (let round = 0; round < 30; round += 1) {
        const reps = await client.flush(rt.outbox, [relay], Date.now(), 8, 400, (ok, done, total) => {
          if (done === total) console.debug('[v5 upload]', relay, ok, '/', total);
        });
        const ok = reps.filter((r) => r.ok).length;
        if (ok === 0) break;
        if (reps.length < 400) break;
      }
    }
  }
  return { count: events.length, pending: await rt.outbox.size() };
}


/** Wipe local v5 cache/keyring and restore from relays on the next round (keeps v4 + passphrase). */
export async function resetV5Local(): Promise<void> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  roundGeneration += 1;
  if (scheduledTimer) { clearTimeout(scheduledTimer); scheduledTimer = null; }
  if (roundInFlight) await roundInFlight.catch(() => undefined);
  await rt.db.items.clear();
  await rt.db.outbox.clear();
  await rt.db.meta.clear();
  rt.cfg.keyring.clear();
  saveKeyring(rt.cfg.keyring);
  resetV5RelayClient();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('daybook5:ready'));
  }
}


export interface V5Stats {
  keys: { cal: string; epoch: number; role: string }[];
  items: number;
  live: number;
  locked: number;
  cals: number;
  calsLocked: number;
  backfill: string[];
  selfwrapped: number;
  seenWraps: number;
  calHealth: (CalHealth & { locked: number })[];
  outbox: { live: number; dead: number; top: string[] };
}

export async function v5Stats(): Promise<V5Stats | null> {
  const rt = getV5Runtime();
  if (!rt) return null;
  const pub = await rt.cfg.signer.getPublicKey();
  const rows = await rt.store.list();
  let locked = 0, cals = 0, calsLocked = 0;
  const lockedByCal: Record<string, number> = {};
  for (const r of rows) {
    if (r.deleted) continue;
    const body = r.body ?? rt.repo.read(r);
    if (r.type === 'calendar') {
      cals += 1;
      if (!body) calsLocked += 1;
    }
    if (r.encrypted && !body) { locked += 1; lockedByCal[r.cal] = (lockedByCal[r.cal] ?? 0) + 1; }
  }
  const m = await rt.store.getMeta<string[]>(selfWrappedKey(pub));
  const seen = await rt.store.getMeta<string[]>(seenWrapsKey(pub));
  const bf = await rt.store.getMeta<string[]>(backfillKey(pub));
  const hm = (await rt.store.getMeta<Record<string, CalHealth>>(healthKey(pub))) ?? {};
  const ob = await (rt.outbox as unknown as { debugTop?: (n?: number) => Promise<{ live: number; dead: number; top: string[] }> }).debugTop?.(5);
  const keyCals = new Set(rt.cfg.keyring.all().map((p) => p.cal));
  return {
    keys: rt.cfg.keyring.all().map((p) => ({ cal: p.cal, epoch: p.epoch, role: p.role })),
    items: rows.length,
    live: rows.filter((r) => !r.deleted).length,
    locked,
    cals,
    calsLocked,
    backfill: bf ?? [],
    selfwrapped: m?.length ?? 0,
    seenWraps: seen?.length ?? 0,
    calHealth: Object.values(hm).filter((h) => keyCals.has(h.cal)).map((h) => ({ ...h, locked: lockedByCal[h.cal] ?? 0 })),
    outbox: ob ?? { live: 0, dead: 0, top: [] },
  };
}

/** Forget which keys were backed up and wrap every key in the keyring again (publish next rounds). */
/** Rebuild + republish snapshots for all calendars (repair button). */
export async function rebuildSnapshots(): Promise<number> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  const relays = rt.cfg.relays ?? [];
  if (relays.length === 0) return 0;
  await rt.store.setMeta(`v6:snapPub:${pub}`, {});
  await rt.store.setMeta(`v6:snapTs:${pub}`, {});
  const client = clientFor(relays);
  const sctx = { store: rt.store, keyring: rt.cfg.keyring, signer: rt.cfg.signer, now: () => rt.cfg.now?.() ?? Date.now() };
  let n = 0;
  for (const p of rt.cfg.keyring.all()) {
    const r = await publishSnapshotIfChanged(sctx, pub, p.cal, client, relays);
    n += r?.sent ?? 0;
  }
  return n;
}

export async function rewrapAllKeys(): Promise<number> {
  const rt = getV5Runtime();
  if (!rt) throw new Error('v5 inactive');
  const pub = await rt.cfg.signer.getPublicKey();
  await rt.store.setMeta(selfWrappedKey(pub), []);
  const n = await ensureSelfWraps(rt, pub, rt.cfg.relays ?? []);
  if ((rt.cfg.relays?.length ?? 0) > 0) {
    const client = clientFor(rt.cfg.relays ?? []);
    await client.flush(rt.outbox, rt.cfg.relays ?? [], Date.now(), 32, 2500);
  }
  return n;
}
