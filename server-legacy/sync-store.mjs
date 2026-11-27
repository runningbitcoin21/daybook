// Daybook VPS sync — storage layer (Runde 38, Option A).
//
// Der Server ist ein dummes, authentifiziertes Tresor-Fach: Er speichert nur
// VERSCHLÜSSELTE Blobs (ct) plus Klartext-Routing-Metadaten (id, ref =
// Kalender-Id, updatedAt, deleted). Kalenderinhalte, Namen, Termine — alles
// bleibt Ende-zu-Ende verschlüsselt, genau wie im Nostr-Pfad. Der Server kann
// nichts lesen, er kann nur zählen, versionieren und weiterreichen.
//
// Warum das die Fehlerklasse der Runden 22–37 erledigt: Es gibt EINEN Ort mit
// der Wahrheit (den Account-Stand auf dem Server), keine Inferenz aus einem
// öffentlichen Log, keine Adress-Ableitung an fünf Stellen, keine Rennen
// zwischen Adoption/Backfill/Reparatur. Push = HTTP 200 = bestätigt.
//
// Datenmodell pro Account (<pubkey>.json):
//   { rev: <monotoner Zähler>, records: { <col>: { <id>: record } } }
//   record = { ref, ct, updatedAt, deleted, rev }
// cols: calendars, events, overrides, tasks, contacts, sources
// Ein globaler Revisionszähler pro Account: Pull "since" liefert genau die
// Änderungen danach — kein Scannen, kein Raten.
//
// Freigaben (invites.json, global): Klartext-Metadaten {from, to, calendarId,
// role, status, updatedAt} plus ct = der für den Empfänger verschlüsselte
// Kalender-Schlüssel (die Box, die im Nostr-Pfad das Gift-Wrap trug). Der
// Empfänger pullt nach Annahme die Datensätze des Besitzers für diesen
// Kalender — der Server prüft die Freigabe (ACL), sieht die Inhalte aber
// auch hier nur verschlüsselt.

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const SYNC_COLS = ['calendars', 'events', 'overrides', 'tasks', 'contacts', 'sources'];
/** Cols, die pro Kalender (ref) freigegeben werden können. */
export const SHAREABLE_COLS = ['calendars', 'events', 'overrides'];

const HEX64 = /^[0-9a-f]{64}$/;

function validRecord(r) {
  return (
    r && typeof r === 'object' &&
    typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 128 &&
    typeof r.ref === 'string' && r.ref.length <= 128 &&
    // Grabsteine tragen keinen Ciphertext — der leere ct ist bei
    // deleted:true gültig (sonst würde jede Löschung still verworfen).
    typeof r.ct === 'string' && r.ct.length <= 65536 && (r.ct.length > 0 || r.deleted === true) &&
    Number.isFinite(r.updatedAt) &&
    (r.deleted === undefined || typeof r.deleted === 'boolean')
  );
}

export function createStore(dir, { now = () => Date.now() } = {}) {
  const accounts = new Map(); // pubkey -> state (cached)
  let invites = null;
  const dirty = new Set();

  const accountPath = (pubkey) => join(dir, 'accounts', `${pubkey}.json`);
  const invitesPath = () => join(dir, 'invites.json');

  async function loadAccount(pubkey) {
    if (accounts.has(pubkey)) return accounts.get(pubkey);
    let state = { rev: 0, records: {} };
    try {
      const raw = await readFile(accountPath(pubkey), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Number.isFinite(parsed.rev) && parsed.records) state = parsed;
    } catch {
      // Neu anlegen — noch nichts gespeichert.
    }
    accounts.set(pubkey, state);
    return state;
  }

  async function flush(pubkey) {
    const state = accounts.get(pubkey);
    if (!state) return;
    const path = accountPath(pubkey);
    const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(state));
    await rename(tmp, path);
  }

  async function loadInvites() {
    if (invites) return invites;
    try {
      const parsed = JSON.parse(await readFile(invitesPath(), 'utf8'));
      invites = Array.isArray(parsed?.invites) ? parsed.invites : [];
    } catch {
      invites = [];
    }
    return invites;
  }

  async function flushInvites() {
    const tmp = `${invitesPath()}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify({ invites }));
    await rename(tmp, invitesPath());
  }

  return {
    /** Wendet Änderungen an (Last-Writer-Wins je Datensatz). Liefert den neuen Rev. */
    async push(pubkey, changes) {
      if (!HEX64.test(pubkey)) throw new Error('invalid pubkey');
      const state = await loadAccount(pubkey);
      let applied = 0;
      for (const col of SYNC_COLS) {
        const list = changes?.[col];
        if (!Array.isArray(list)) continue;
        if (!state.records[col]) state.records[col] = {};
        const bucket = state.records[col];
        for (const rec of list) {
          if (!validRecord(rec)) continue;
          const existing = bucket[rec.id];
          if (existing && existing.updatedAt >= rec.updatedAt) continue; // LWW
          bucket[rec.id] = {
            ref: rec.ref,
            ct: rec.ct,
            updatedAt: rec.updatedAt,
            deleted: rec.deleted === true,
            rev: state.rev + 1,
          };
          state.rev += 1;
          applied += 1;
        }
      }
      if (applied > 0) await flush(pubkey);
      return { rev: state.rev, applied };
    },

    /** Alle Datensätze mit rev > since, plus der aktuelle Stand. */
    async pull(pubkey, since = 0) {
      if (!HEX64.test(pubkey)) throw new Error('invalid pubkey');
      const state = await loadAccount(pubkey);
      const changed = {};
      let count = 0;
      for (const col of SYNC_COLS) {
        const bucket = state.records[col] ?? {};
        const list = [];
        for (const [id, rec] of Object.entries(bucket)) {
          if (rec.rev > since) list.push({ id, ...rec });
        }
        if (list.length > 0) {
          changed[col] = list;
          count += list.length;
        }
      }
      return { rev: state.rev, changed, count };
    },

    /** Der Besitzer kündigt eine Freigabe an (ct = verschlüsselter Schlüssel). */
    async postInvite(from, invite) {
      if (!HEX64.test(from)) throw new Error('invalid pubkey');
      if (!HEX64.test(invite?.to)) throw new Error('invalid to');
      if (typeof invite?.calendarId !== 'string' || invite.calendarId.length === 0 || invite.calendarId.length > 128) {
        throw new Error('invalid calendarId');
      }
      if (invite.role !== 'read' && invite.role !== 'write') throw new Error('invalid role');
      if (typeof invite?.ct !== 'string' || invite.ct.length === 0 || invite.ct.length > 65536) {
        throw new Error('invalid ct');
      }
      const list = await loadInvites();
      const existing = list.find((i) => i.from === from && i.to === invite.to && i.calendarId === invite.calendarId);
      const stamp = now();
      if (existing) {
        existing.role = invite.role;
        existing.ct = invite.ct;
        existing.updatedAt = stamp;
      } else {
        list.push({ from, to: invite.to, calendarId: invite.calendarId, role: invite.role, ct: invite.ct, status: 'invited', updatedAt: stamp });
      }
      await flushInvites();
      return { ok: true };
    },

    /** Die Freigaben, die MICH betreffen (to = mein pubkey). */
    async listInvites(to) {
      if (!HEX64.test(to)) throw new Error('invalid pubkey');
      const list = await loadInvites();
      return list.filter((i) => i.to === to).map((i) => ({ ...i }));
    },

    /** Empfänger entscheidet: accepted | declined. */
    async setInviteStatus(to, from, calendarId, status) {
      if (!HEX64.test(to) || !HEX64.test(from)) throw new Error('invalid pubkey');
      if (status !== 'accepted' && status !== 'declined') throw new Error('invalid status');
      const list = await loadInvites();
      const invite = list.find((i) => i.to === to && i.from === from && i.calendarId === calendarId);
      if (!invite) throw new Error('not found');
      invite.status = status;
      invite.updatedAt = now();
      await flushInvites();
      return { ok: true };
    },

    /** ACL-geprüfter Pull der Datensätze eines geteilten Kalenders. */
    async pullShared(owner, calendarId, reader) {
      if (!HEX64.test(owner) || !HEX64.test(reader)) throw new Error('invalid pubkey');
      const list = await loadInvites();
      const invite = list.find((i) => i.from === owner && i.to === reader && i.calendarId === calendarId);
      if (!invite || invite.status !== 'accepted') return null; // 403 auf API-Ebene
      const state = await loadAccount(owner);
      const changed = {};
      let count = 0;
      for (const col of SHAREABLE_COLS) {
        const bucket = state.records[col] ?? {};
        const out = [];
        for (const [id, rec] of Object.entries(bucket)) {
          if (rec.ref === calendarId) out.push({ id, ...rec });
        }
        if (out.length > 0) {
          changed[col] = out;
          count += out.length;
        }
      }
      return { invite: { role: invite.role, status: invite.status, updatedAt: invite.updatedAt }, changed, count };
    },

    /** Für Tests/Diagnose: den Zustand eines Accounts lesen. */
    async _debugAccount(pubkey) {
      return JSON.parse(JSON.stringify(await loadAccount(pubkey)));
    },
    async _debugInvites() {
      return JSON.parse(JSON.stringify(await loadInvites()));
    },
  };
}

/** Verzeichnisstruktur anlegen (idempotent). */
export async function ensureDirs(dir) {
  await mkdir(join(dir, 'accounts'), { recursive: true });
  return dir;
}

export function resolveStoreDir() {
  // /opt/data ist der dauerhafte Bind-Mount — der Sync-Stand überlebt
  // Container-Neustarts und Image-Updates dort.
  return process.env.DAYBOOK_SYNC_DATA || '/opt/data/sync-data';
}
