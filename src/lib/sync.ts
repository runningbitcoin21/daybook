// Netz + Runde (v4). Eine Runde: Pull seit Cursor → anwenden → Cursor →
// alle unbestätigten Zeilen pushen → nur Bestätigtes als gesendet merken.
// Der Server sieht nur Chiffrat; Zeitstempel sind Client-Sache (LWW).
import { open, seal, rowAad, unwrapKey, wrapKey, type Identity, type Sealed } from './crypto';
import { allRows, deleteMeta, deleteRow, deleteRows, getMeta, getRow, putRow, putRows, setMeta, type Kind, type Row } from './db';

const BASE = '/sync/v4';
const SENT = 'sent';
const TOMBS = 'tombs';
const FOREIGN = 'foreign';

/** Fremde Zeilen mit Zeitpunkt der Übernahme (Wert = ms). */
async function foreignIds(): Promise<Record<string, number>> {
  return (await getMeta<Record<string, number>>(FOREIGN)) ?? {};
}

/** (bleibt für Einzelfälle, siehe enqueueForeign) */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function markForeign(id: string): Promise<void> {
  await setMeta(FOREIGN, { ...(await foreignIds()), [id]: Date.now() });
}

let foreignDirty: Record<string, number> | null = null;

function enqueueForeign(id: string): void {
  foreignDirty ??= {};
  foreignDirty[id] = Date.now();
}

async function flushForeign(): Promise<void> {
  if (!foreignDirty) return;
  const add = foreignDirty;
  foreignDirty = null;
  await setMeta(FOREIGN, { ...(await foreignIds()), ...add });
}

/** Gelöschte Kalender merken (90 Tage), damit Waisen nicht zurückkommen. */
async function unmarkForeign(...ids: string[]): Promise<void> {
  const map = await foreignIds();
  for (const id of ids) delete map[id];
  await setMeta(FOREIGN, map);
}

/** Grabstein zurücknehmen (Rückgängig). Liefert true, wenn er noch nicht raus war. */
export async function undoTombstone(kind: Kind, id: string): Promise<boolean> {
  const list = (await getMeta<{ kind: Kind; id: string; ref: string; at: number }[]>(TOMBS)) ?? [];
  const rest = list.filter((t) => !(t.kind === kind && t.id === id));
  if (rest.length === list.length) return false;
  await setMeta(TOMBS, rest);
  return true;
}

export async function queueTombstone(kind: Kind, id: string, ref: string): Promise<void> {
  const list = (await getMeta<{ kind: Kind; id: string; ref: string; at: number }[]>(TOMBS)) ?? [];
  const rows = await allRows();
  const local = rows.find((r) => r.kind === kind && r.id === id);
  // Immer echt neuer als die Zeile — sonst kann LWW den Grabstein abweisen.
  const at = Math.max(Date.now(), (local?.updatedAt ?? 0) + 1);
  list.push({ kind, id, ref, at });
  await setMeta(TOMBS, list);
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function token(): string {
  return localStorage.getItem('daybook4:token') ?? '';
}

/** Ereigniskanal: ruft `onPing`, sobald ein anderes Gerät schreibt.
 *  Der Token steht nicht in der URL — jede Verbindung holt sich eine
 *  Einmal-Karte (60 s gültig); bei Abbruch wird neu verbunden. */
export function watch(onPing: () => void): () => void {
  if (!token() || typeof EventSource === 'undefined') return () => undefined;
  let closed = false;
  let src: EventSource | null = null;
  let retry: number | null = null;

  const connect = () => {
    void call<{ ticket: string }>('POST', '/events/ticket')
      .then(({ ticket }) => {
        if (closed) return;
        const url = new URL(`${BASE}/events`, location.href);
        url.username = '';
        url.password = '';
        url.searchParams.set('ticket', ticket);
        const es = new EventSource(url.toString());
        src = es;
        let last = 0;
        es.onmessage = () => {
          const now = Date.now();
          if (now - last < 300) return;
          last = now;
          onPing();
        };
        es.onerror = () => {
          es.close();
          if (closed) return;
          retry = window.setTimeout(connect, 3000);
        };
      })
      .catch(() => {
        if (!closed) retry = window.setTimeout(connect, 5000);
      });
  };
  connect();

  return () => {
    closed = true;
    if (retry !== null) window.clearTimeout(retry);
    src?.close();
  };
}

export function saveToken(value: string): void {
  localStorage.setItem('daybook4:token', value);
}

export function forgetToken(): void {
  localStorage.removeItem('daybook4:token');
}

/** Drop every server session for this account (all devices incl. this one). */
export async function logoutAll(): Promise<number> {
  const res = await call<{ dropped?: number }>('POST', '/logout-all');
  return Number(res.dropped ?? 0);
}

/** Ein im Hintergrund laufender Anmelde-/Registrier-Schritt, auf den jede
 *  Anfrage still wartet (Start soll nicht auf das Netz warten). */
let authPending: Promise<void> | null = null;

export function deferAuth(p: Promise<unknown>): void {
  const wait = p.then(
    () => undefined,
    () => undefined,
  );
  authPending = authPending ? Promise.all([authPending, wait]).then(() => undefined) : wait;
}

export async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  if (authPending) await authPending;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const url = new URL(`${BASE}${path}`, location.href);
  url.username = '';
  url.password = '';
  // Zeitlimit: eine hängende Anfrage darf den Takt nicht dauerhaft blockieren.
  const ctl = new AbortController();
  const guard = setTimeout(() => ctl.abort(), 20_000);
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method,
      headers: { ...(raw ? { 'Content-Type': 'application/json' } : {}), ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
      body: raw || undefined,
      signal: ctl.signal,
    });
  } catch {
    throw new ApiError(0, 'keine Verbindung');
  } finally {
    clearTimeout(guard);
  }
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* leer */
  }
  if (!res.ok) throw new ApiError(res.status, (payload as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  return payload as T;
}

export async function register(identity: Identity): Promise<void> {
  const res = await call<{ token: string }>('POST', '/register', { accountId: identity.accountId, verifier: identity.verifier });
  saveToken(res.token);
}

export async function login(identity: Identity): Promise<void> {
  const res = await call<{ token: string }>('POST', '/login', { accountId: identity.accountId, verifier: identity.verifier });
  saveToken(res.token);
}

// ---------------------------------------------------------------------------
// Schlüssel: Kalender-Schlüssel liegen verpackt im Store `meta`.
// ---------------------------------------------------------------------------

const keySlot = (calendarId: string) => `key:${calendarId}`;

export async function rememberKey(identity: Identity, calendarId: string, sealed: Sealed): Promise<void> {
  await setMeta(keySlot(calendarId), sealed);
}

export async function getKey(identity: Identity, calendarId: string): Promise<CryptoKey | undefined> {
  const sealed = await getMeta<Sealed>(keySlot(calendarId));
  if (!sealed) return undefined;
  const raw = await unwrapKey(identity.master, sealed);
  if (!raw) return undefined;
  const { importKey } = await import('./crypto');
  return importKey(raw);
}

// ---------------------------------------------------------------------------
// Runde
// ---------------------------------------------------------------------------

type Change = { stream: Kind; id: string; ref: string; updatedAt: number; deleted?: boolean; ct?: string; nonce?: string; rev?: number };

const sentKey = (kind: Kind, id: string) => `${kind}:${id}`;

async function loadSent(): Promise<Record<string, number>> {
  return (await getMeta<Record<string, number>>(SENT)) ?? {};
}

async function markSent(entries: { id: string; kind: Kind; changedAt: number }[]): Promise<void> {
  const map = await loadSent();
  for (const e of entries) map[sentKey(e.kind, e.id)] = e.changedAt;
  await setMeta(SENT, map);
}

export interface RoundResult {
  pulled: number;
  pushed: number;
}

/** Kurze Telemetrie an den Server (nie blockierend, nie werfend). */
/** Local-only diagnostics ring (no network). Enable verbose logs with daybook4:debug='1'. */
export function report(step: string, data: Record<string, unknown> = {}): void {
  try {
    const key = 'daybook4:debuglog';
    const ring = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[];
    ring.push({ t: Date.now(), step, ...data });
    localStorage.setItem(key, JSON.stringify(ring.slice(-100)));
    if (localStorage.getItem('daybook4:debug') === '1') console.debug('[daybook]', step, data);
  } catch { /* ignore */ }
}

/** Eine Runde. `identity` liefert den Masterschlüssel zum Ver-/Entschlüsseln. */
export async function round(identity: Identity): Promise<RoundResult> {
  let pulled = 0;
  const cursor = (await getMeta<number>('cursor')) ?? 0;
  let lastRev = cursor;
  let data: { rev: number; changes: Change[] };
  try {
    data = await call<{ rev: number; changes: Change[] }>('GET', `/pull?cursor=${cursor}`).catch(async (err) => {
      if (err instanceof ApiError && err.status === 401) {
        await login(identity);
        return call<{ rev: number; changes: Change[] }>('GET', `/pull?cursor=${cursor}`);
      }
      throw err;
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await setMeta('cursor', 0);
      data = await call('GET', '/pull?cursor=0');
    } else {
      throw err;
    }
  }

  // Anwenden: Schlüssel zuerst (sonst ist das Chiffrat nicht lesbar).
  const ordered = [...data.changes].sort((a, b) => {
    const ka = a.stream === 'keys' ? 0 : 1;
    const kb = b.stream === 'keys' ? 0 : 1;
    return ka - kb || a.updatedAt - b.updatedAt;
  });
  // Offene Grabsteine: die Zeile nicht wiederbeleben, bis der Server sie hat.
  const pending = new Set(
    ((await getMeta<{ kind: Kind; id: string }[]>(TOMBS)) ?? []).map((t) => `${t.kind}:${t.id}`),
  );
  // Alle lokalen Zeilen einmal in den Speicher: sonst wird pro Änderung die
  // ganze Datenbank gelesen (bei tausenden Terminen der Flaschenhals).
  const cache = new Map<string, Row>();
  for (const row of await allRows()) cache.set(`${row.kind}:${row.id}`, row);
  const puts: Row[] = [];
  const dels: { kind: Kind; id: string }[] = [];
  const flush = async (force = false) => {
    if (!force && puts.length + dels.length < 200) return;
    if (dels.length) {
      await deleteRows(dels.splice(0));
    }
    if (puts.length) {
      await putRows(puts.splice(0));
    }
  };

  const keyMemo = new Map<string, CryptoKey | undefined>();
  const memoKey = async (ref: string): Promise<CryptoKey | undefined> => {
    if (keyMemo.has(ref)) return keyMemo.get(ref);
    const k = await getKey(identity, ref).catch(() => undefined);
    keyMemo.set(ref, k);
    return k;
  };
  for (const change of ordered) {
    if (pending.has(`${change.stream}:${change.id}`)) {
      lastRev = change.rev ?? lastRev;
      continue;
    }
    if (change.deleted) {
      const local = cache.get(`${change.stream}:${change.id}`);
      if (local && local.updatedAt > change.updatedAt) continue;
      dels.push({ kind: change.stream, id: change.id });

      cache.delete(`${change.stream}:${change.id}`);
      pulled += 1;
      lastRev = change.rev ?? lastRev;
      await flush();
      continue;
    }
    if (change.stream === 'keys') {
      const payload = await open<{ sealed: Sealed }>(identity.master, { ct: change.ct ?? '', nonce: change.nonce ?? '' }, rowAad(change.stream, change.id, change.ref)).catch(() => null);
      if (!payload?.sealed) {
        // Eine unlesbare Zeile darf die Runde NICHT abbrechen — sonst hängt
        // der Cursor für immer an ihr und nichts danach kommt je an.
        lastRev = change.rev ?? lastRev;
        continue;
      }
      await setMeta(keySlot(change.ref), payload.sealed);
      pulled += 1;
      lastRev = change.rev ?? lastRev;
      continue;
    }
    const masterStream =
      change.stream === 'contacts' ||
      ((change.stream === 'notes' || change.stream === 'habits' || change.stream === 'goals' || change.stream === 'habitLogs') && !change.ref) ||
      (change.stream === 'tasks' && !change.ref);
    const key = masterStream ? identity.master : await memoKey(change.ref || change.id);
    if (!key) {
      lastRev = change.rev ?? lastRev;
      continue;
    }
    const row = await open<Record<string, unknown>>(key, { ct: change.ct ?? '', nonce: change.nonce ?? '' }, rowAad(change.stream, change.id, change.ref)).catch(() => null);
    if (!row) {
      // Unlesbar (Schlüssel fehlt noch) → weiter, Cursor mitziehen; ein
      // späterer Voll-Abgleich (6 h) holt die Zeile nach.
      lastRev = change.rev ?? lastRev;
      continue;
    }
    const local = cache.get(`${change.stream}:${change.id}`);
    // Lokal neuer = eigener Edit gewinnt. Aber ein Zeitstempel in der Zukunft
    // (kaputte Geräteuhr) darf Server-Updates nicht für immer blockieren.
    if (local && local.updatedAt > change.updatedAt && local.updatedAt <= Date.now() + 5 * 60_000) continue;
    const next: Row = {
      kind: change.stream,
      id: change.id,
      ref: change.stream === 'calendars' ? change.id : change.ref,
      data: row,
      updatedAt: change.updatedAt,
    };
    cache.set(`${change.stream}:${change.id}`, next);
    puts.push(next);
    pulled += 1;
    lastRev = change.rev ?? lastRev;
    await flush();
  }
  await flush(true);
  // Nur so weit vorspulen, wie wirklich angewendet wurde.
  await setMeta('cursor', lastRev);

  // Senden: alles, was nicht bestätigt ist — erst Grabsteine.
  const sent = await loadSent();
  const changes: Record<string, Change[]> = {};
  const tombs = (await getMeta<{ kind: Kind; id: string; ref: string; at: number }[]>(TOMBS)) ?? [];
  for (const stone of tombs) {
    (changes[stone.kind] ??= []).push({ stream: stone.kind, id: stone.id, ref: stone.ref, updatedAt: stone.at, deleted: true, ct: '', nonce: '' });
  }
  const tombIds = new Set(tombs.map((t) => `${t.kind}:${t.id}`));

  for (const row of await allRows()) {
    if (tombIds.has(`${row.kind}:${row.id}`)) continue;
    // Empfangene Kopien gehören dem fremden Konto — nicht doppelt senden.
    // Wurde die Kopie danach geändert (abhaken, umbenennen), muss sie hoch.
    const foreignAt = (await foreignIds())[row.id];
    // Alte Marken (noch `true`) blockieren nichts — einmal neu senden ist harmlos.
    if (typeof foreignAt === 'number' && foreignAt >= row.updatedAt) continue;
    const known = sent[sentKey(row.kind, row.id)];
    if (known !== undefined && known >= row.updatedAt) continue;
    // Aufgaben verschlüsseln wie Termine mit dem Kalender-Schlüssel, sobald sie
    // in einem Kalender liegen — sonst könnten Mitleser sie nicht öffnen.
    const withCalendarKey =
      row.kind === 'events' ||
      row.kind === 'calendars' ||
      (row.kind === 'tasks' && Boolean(row.ref)) ||
      // Notiz/Habit/Ziel/Log in einem Kalender: dessen Schlüssel, sonst Master (privat).
      ((row.kind === 'notes' || row.kind === 'habits' || row.kind === 'goals' || row.kind === 'habitLogs') && Boolean(row.ref));
    const key = withCalendarKey
      ? await getKey(identity, row.kind === 'calendars' ? row.id : row.ref)
      : identity.master;
    if (!key) continue;
    const rowRef = row.kind === 'calendars' ? row.id : row.ref;
    const sealed = await seal(key, row.data, rowAad(row.kind, row.id, rowRef));
    (changes[row.kind] ??= []).push({
      stream: row.kind,
      id: row.id,
      ref: row.kind === 'calendars' ? row.id : row.ref,
      updatedAt: row.updatedAt,
      ct: sealed.ct,
      nonce: sealed.nonce,
    });
  }

  let pushed = 0;
  if (Object.keys(changes).length > 0) {
    const res = await call<{ rev: number; applied: string[]; kept: string[] }>('POST', '/push', { cursor: data.rev, changes });
    pushed = res.applied.length;
    const confirmed: { id: string; kind: Kind; changedAt: number }[] = [];
    for (const id of [...res.applied, ...res.kept]) {
      const hit = Object.entries(changes).find(([, list]) => list.some((c) => c.id === id));
      const change = hit?.[1].find((c) => c.id === id);
      if (hit && change) confirmed.push({ id, kind: hit[0] as Kind, changedAt: change.updatedAt });
    }
    await markSent(confirmed);
    const done = new Set(confirmed.map((c) => `${c.kind}:${c.id}`));
    const left = (await getMeta<{ kind: Kind; id: string; ref: string; at: number }[]>(TOMBS)) ?? [];
    const rest = left.filter((t) => !done.has(`${t.kind}:${t.id}`));
    if (rest.length !== left.length) await setMeta(TOMBS, rest);
  }

  return { pulled, pushed };
}

// ---------------------------------------------------------------------------
// Teilen
// ---------------------------------------------------------------------------

export interface Joined {
  owner: string;
  stream: string;
  role: 'read' | 'write';
  /** Gast-Schreibstrom: mein Kalender, in den ein write-Gast schreibt. */
  guestStream?: boolean;
}

/** Code erzeugen; der Inhaltsschlüssel wird mit dem Code verpackt. */
export async function createInvite(identity: Identity, calendarId: string, role: 'read' | 'write'): Promise<string> {
  const key = await getKey(identity, calendarId);
  if (!key) throw new Error('Kalender hat keinen Schlüssel');
  const { exportKey, deriveCodeKey } = await import('./crypto');
  const raw = await exportKey(key);
  const { code } = await call<{ code: string }>('POST', '/shares', { stream: calendarId, role });
  // Der Inhaltsschlüssel wird mit dem CODE verpackt — wer den Code hat, kommt
  // an den Schlüssel; der Server sieht beides nie im Klartext.
  const sealed = await seal(await deriveCodeKey(code), { contentKey: raw });
  await call('PUT', `/shares/${code}`, { wrapCt: sealed.ct, wrapNonce: sealed.nonce });
  return code;
}

/** Code einlösen: Schlüssel bekommen und Kalender abonnieren. */
export async function redeemInvite(identity: Identity, code: string): Promise<Joined> {
  const res = await call<{ owner: string; stream: string; role: 'read' | 'write'; wrapCt: string; wrapNonce: string }>(
    'POST',
    '/shares/redeem',
    { code },
  );
  const { deriveCodeKey } = await import('./crypto');
  const raw = await unwrapKey(await deriveCodeKey(code), { ct: res.wrapCt, nonce: res.wrapNonce });
  if (!raw) throw new Error('Schlüssel nicht lesbar');
  // Für dieses Gerät mit dem MASTER neu verpacken (der Code ist danach egal).
  await setMeta(keySlot(res.stream), await wrapKey(identity.master, raw));
  await setMeta(`role:${res.stream}`, res.role);
  // Auch beim Server die Code-Verpackung durch eine Master-Verpackung
  // ersetzen: danach liegt dort kein (Code + Wrap)-Paar mehr herum.
  let rewrapped = false;
  try {
    const wrapped = await seal(identity.master, { contentKey: raw }, rowAad('member', res.owner, res.stream));
    await call('PUT', '/shares/members/key', { owner: res.owner, stream: res.stream, wrapCt: wrapped.ct, wrapNonce: wrapped.nonce });
    rewrapped = true;
  } catch {
    /* alter Server: dann bleibt der Code als Rückfall gemerkt */
  }
  // Code nur merken, wenn er noch gebraucht wird (Altverpackung).
  if (!rewrapped) await setMeta(`code:${res.stream}`, code);
  // Ohne Schlüssel wurde früher nichts angewendet — von vorne ziehen.
  await setMeta(`cursor:${res.owner}:${res.stream}`, 0);
  return { owner: res.owner, stream: res.stream, role: res.role };
}

/**
 * Schlüssel eines geteilten Kalenders neu holen: der Server liefert die
 * Verpackung und den Code, das Gerät packt sie mit dem Masterschlüssel neu.
 */
export async function recoverKey(identity: Identity, stream: string): Promise<boolean> {
  try {
    const res = await call<{ owner: string; wrap_ct: string; wrap_nonce: string; code: string | null }>(
      'GET',
      `/shares/key?stream=${encodeURIComponent(stream)}`,
    );
    if (!res.wrap_ct) return false;
    let raw: string | null = null;
    const { deriveCodeKey } = await import('./crypto');
    if (res.code) {
      // Altverpackung: mit dem Code geöffnet — und gleich auf die
      // Master-Verpackung umgestellt, damit der Code beim Server verschwindet.
      raw = await unwrapKey(await deriveCodeKey(res.code), { ct: res.wrap_ct, nonce: res.wrap_nonce });
      if (!raw) return false;
      try {
        const wrapped = await seal(identity.master, { contentKey: raw }, rowAad('member', res.owner, stream));
        await call('PUT', '/shares/members/key', { owner: res.owner, stream, wrapCt: wrapped.ct, wrapNonce: wrapped.nonce });
      } catch {
        await setMeta(`code:${stream}`, res.code);
      }
    } else {
      // Neue Verpackung: mit dem eigenen Master geöffnet (Server kann nichts davon ableiten).
      const payload = await open<{ contentKey: string }>(identity.master, { ct: res.wrap_ct, nonce: res.wrap_nonce }, rowAad('member', res.owner, stream));
      if (!payload?.contentKey) return false;
      raw = payload.contentKey;
    }
    await setMeta(keySlot(stream), await wrapKey(identity.master, raw));
    return true;
  } catch {
    return false;
  }
}

export async function joinedShares(): Promise<Joined[]> {
  const res = await call<{ joined: Joined[]; guests: { account: string; stream: string; role: 'read' | 'write' }[] }>('GET', '/shares');
  const own = res.guests
    .filter((g) => g.role === 'write')
    .map((g) => ({ owner: g.account, stream: g.stream, role: 'read' as const, guestStream: true }));
  return [...res.joined, ...own];
}

/** Fremde Streams ziehen (Gast-Schreibungen beim Besitzer). */
export async function pullForeign(identity: Identity, joined: Joined[]): Promise<number> {
  let n = 0;
  // Solange ein Grabstein nicht bestätigt ist, darf ihn das Ziehen nicht
  // wieder aufheben — sonst kommen gelöschte Kalender zurück.
  const pending = new Set(
    ((await getMeta<{ kind: Kind; id: string }[]>(TOMBS)) ?? []).map((t) => `${t.kind}:${t.id}`),
  );
  // Alle lokalen Zeilen EINMAL laden — nicht pro geteiltem Kalender erneut.
  const shared = new Map<string, Row>();
  for (const row of await allRows()) shared.set(`${row.kind}:${row.id}`, row);
  const foreignKnown = new Set(Object.keys(await foreignIds()));
  const keyMemo = new Map<string, CryptoKey | undefined>();
  const memoKey = async (ref: string): Promise<CryptoKey | undefined> => {
    if (keyMemo.has(ref)) return keyMemo.get(ref);
    const k = await getKey(identity, ref).catch(() => undefined);
    keyMemo.set(ref, k);
    return k;
  };
  for (const link of joined) {
    if (link.guestStream) {
      // Der Gast hat den Kalender nur als Kopie — Besitzer bleiben Besitzer:
      // eine fälschlich übernommene sharedFrom-Marke (== Gast-Konto) heilen.
      const own = await getRow('calendars', link.stream);
      if (own && own.data.sharedFrom === link.owner) {
        const rest = { ...own.data };
        delete rest.sharedFrom;
        await putRow({ ...own, updatedAt: Date.now(), data: rest });
        await unmarkForeign(link.stream);
        await deleteMeta(`role:${link.stream}`);
        n += 1;
      }
    } else if ((await getMeta<string>(`role:${link.stream}`)) !== link.role) {
      // Rolle merken (für „darf schreiben" in der Oberfläche) — nur als Gast.
      await setMeta(`role:${link.stream}`, link.role);
    }
    // Fehlt der Kalender-Schlüssel (z. B. nach Leeren des Geräts), beim
    // Server nachfragen — der hält den mit dem Code verpackten Schlüssel.
    if (!(await getKey(identity, link.stream))) {
      const recovered = await recoverKey(identity, link.stream);
      if (recovered) await setMeta(`cursor:${link.owner}:${link.stream}`, 0);
      if (!recovered) {
        const code = await getMeta<string>(`code:${link.stream}`);
        if (code) await redeemInvite(identity, code).catch(() => undefined);
      }
    }
    if (!(await getKey(identity, link.stream))) continue;
    const slot = `cursor:${link.owner}:${link.stream}`;
    // Voll-Abgleich alle 6 h: heilt hängende Cursor/alte Kopien (z. B. wenn
    // eine frühere Runde eine fremde Zeile nicht lesen konnte und vorher
    // blind weitergespult hat). Kosten: ein Stream-Pull, ~1 MB/57 ms.
    const fullKey = `fullpull:${link.owner}:${link.stream}`;
    const lastFull = (await getMeta<number>(fullKey)) ?? 0;
    if (Date.now() - lastFull > 6 * 3600 * 1000) {
      await setMeta(slot, 0);
      await setMeta(fullKey, Date.now());
    }
    const since = (await getMeta<number>(slot)) ?? 0;
    const res = await call<{ rev: number; changes: Change[] }>(
      'GET',
      `/pull?cursor=${since}&ref=${link.stream}&owner=${link.owner}`,
    );
    let streamRev = since;
    // Lokale Zeilen aus dem gemeinsamen Schnappschuss (spart einen Vollscan).
    const cache = shared;
    const puts: Row[] = [];
    const flush = async (force = false) => {
      if (!force && puts.length < 200) return;
      if (puts.length) await putRows(puts.splice(0));
    };

    for (const change of res.changes) {
      if (pending.has(`${change.stream}:${change.id}`)) {
        streamRev = change.rev ?? streamRev;
        continue;
      }
      // Kalender-Stammdaten gehören dem Besitzer: die Kopie aus dem
      // Gast-Konto darf meinen eigenen Kalender nie überschreiben/entfremden.
      if (link.guestStream && change.stream === 'calendars') {
        streamRev = change.rev ?? streamRev;
        continue;
      }
      // Schlüssel-Zeilen sind für den Besitzer mit dem Master verpackt und
      // für Gäste unlesbar — Gäste holen ihren Key über memberKey/recoverKey.
      if (change.stream === 'keys') {
        streamRev = change.rev ?? streamRev;
        continue;
      }
      const local = cache.get(`${change.stream}:${change.id}`);
      if (change.deleted) {
        // Termine gelten gemeinsam: eine Löschung wirkt überall. Ein fremder
        // Kalender dagegen verschwindet nur als Kopie (der Besitzer behält ihn).
        const foreign = foreignKnown.has(change.id);
        if (!foreign && change.stream === 'calendars') {
          streamRev = change.rev ?? streamRev;
          continue;
        }
        if (change.stream === 'calendars') {
          // Termine dieses Kalenders verschwinden mit und gelten nicht mehr als fremd.
          const own = [...cache.values()].filter((r) => r.kind === 'events' && r.ref === change.id);
          for (const ev of own) {
            await deleteRow('events', ev.id);
            cache.delete(`events:${ev.id}`);
          }
          await unmarkForeign(...own.map((ev) => ev.id));
        }
        await deleteRow(change.stream, change.id);
        cache.delete(`${change.stream}:${change.id}`);
        await unmarkForeign(change.id);
  
        // Auch im EIGENEN Konto als Grabstein festhalten — sonst liefert der
        // Besitzer-Stream die Zeile nach der Bestätigung wieder aus und sie
        // lebt erneut auf.
        await queueTombstone(change.stream, change.id, change.ref);
        n += 1;
        streamRev = change.rev ?? streamRev;
        continue;
      }
      const key = await memoKey(change.ref);
      const row = await open<Record<string, unknown>>(key, { ct: change.ct ?? '', nonce: change.nonce ?? '' }, rowAad(change.stream, change.id, change.ref)).catch(() => null);
      if (!row) {
        // Unlesbar → überspringen und Cursor mitziehen; der 6-h-Vollabgleich
        // holt die Zeile später nach, wenn der Schlüssel da ist.
        streamRev = change.rev ?? streamRev;
        continue;
      }
      if (local && !foreignKnown.has(change.id)) {
        // Eigene Kopie eines fremden Kalenders: als fremd merken und dann
        // normal weiterverarbeiten, sonst kämen Änderungen des Besitzers nie an.
        enqueueForeign(change.id);
        foreignKnown.add(change.id);
      }
      if (local && local.updatedAt > change.updatedAt && local.updatedAt <= Date.now() + 5 * 60_000) {
        streamRev = change.rev ?? streamRev;
        continue;
      }
      const data = change.stream === 'calendars' ? { ...row, sharedFrom: link.owner } : row;
      const next: Row = { kind: change.stream, id: change.id, ref: change.ref, data, updatedAt: change.updatedAt };
      cache.set(`${change.stream}:${change.id}`, next);
      puts.push(next);
      enqueueForeign(change.id);
      foreignKnown.add(change.id);
      n += 1;
      streamRev = change.rev ?? streamRev;
      await flush();
    }
    await flush(true);
    await flushForeign();
    await setMeta(slot, streamRev || res.rev);
  }
  return n;
}

export async function pullKeyForInvite(identity: Identity, calendarId: string): Promise<void> {
  const sealed = await getMeta<Sealed>(keySlot(calendarId));
  if (sealed) return;
  const res = await call<{ created: unknown[] }>('GET', '/shares');
  void res;
  void wrapKey;
}

export type { Row };

export interface Member {
  account: string;
  role: string;
}

/** Wer hat Zugriff auf einen meiner Kalender? */
/** Leere Konten auf dem Server löschen (Aufräumen). */
export async function dropEmptyAccounts(): Promise<number> {
  const res = await call<{ removed: number }>('DELETE', '/accounts/empty');
  return res.removed;
}

/** Kontingent (Bytes) des eigenen Kontos. */
export async function quota(): Promise<{ used: number; limit: number }> {
  return call<{ used: number; limit: number }>('GET', '/quota');
}

export async function membersOf(stream: string): Promise<Member[]> {
  const res = await call<{ members: Member[] }>('GET', `/shares/members?stream=${stream}`);
  return res.members;
}

/** Zugriff entziehen. */
export async function revokeAccess(stream: string, account: string): Promise<number> {
  const res = await call<{ removed: number }>('DELETE', `/shares/members?stream=${stream}&account=${account}`);
  return res.removed;
}
