// Sync v2 — der Speicher (SQLite, eine Datei, WAL, Transaktionen).
//
// Der Server ist blind: er kennt nur Account-Pubkeys, Stream-Ids, Record-Ids,
// Client-Zeitstempel, Größen und Grabsteine. Inhalte sind Envelopes.
//
// Regeln, die hier festliegen (und getestet sind):
// - LWW je Record über den CLIENT-Zeitstempel; Grabstein schlägt ältere Zeile.
// - Cursor = Account-Rev; Cursor hinter dem Stand = 409 (Client: Voll-Resync).
// - Quota je Account; über der Grenze 507.
// - Grabsteine werden nach 90 Tagen hart gelöscht (GC), damit der Speicher
//   nicht ewig wächst und der Server keine Ewigkeits-Historie hält.
import { DatabaseSync } from 'node:sqlite';

export const STREAMS = ['calendars', 'events', 'overrides', 'sources', 'tasks', 'contacts', 'keys'];
const MAX_RECORD_BYTES = 256 * 1024;
const QUOTA_BYTES = 50 * 1024 * 1024;
const TOMBSTONE_TTL_MS = 90 * 24 * 3600 * 1000;

export class SyncError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9:._-]{1,128}$/;

export function createV2Store(path, { now = () => Date.now() } = {}) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      pubkey TEXT PRIMARY KEY,
      rev INTEGER NOT NULL DEFAULT 0,
      used_bytes INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS records (
      account TEXT NOT NULL,
      stream TEXT NOT NULL,
      id TEXT NOT NULL,
      ref TEXT NOT NULL DEFAULT '',
      ct TEXT NOT NULL,
      f TEXT NOT NULL DEFAULT 'r',
      updated_at INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL,
      PRIMARY KEY (account, stream, id)
    );
    CREATE INDEX IF NOT EXISTS records_rev ON records (account, rev);
    CREATE INDEX IF NOT EXISTS records_stream ON records (account, stream);
    CREATE TABLE IF NOT EXISTS shares (
      owner TEXT NOT NULL,
      recipient TEXT NOT NULL,
      stream TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      wrap TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner, recipient, stream)
    );
    CREATE TABLE IF NOT EXISTS seen_jti (
      pubkey TEXT NOT NULL,
      jti TEXT NOT NULL,
      ts INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (pubkey, jti)
    );
  `);

  // Migrationen: bestehende Dateien kennen neue Spalten nicht, CREATE TABLE
  // IF NOT EXISTS ändert nichts nachträglich.
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns('seen_jti').includes('uses')) {
    db.exec('ALTER TABLE seen_jti ADD COLUMN uses INTEGER NOT NULL DEFAULT 1');
  }

  const account = (pubkey) => {
    db.prepare('INSERT OR IGNORE INTO accounts (pubkey) VALUES (?)').run(pubkey);
    return db.prepare('SELECT pubkey, rev, used_bytes FROM accounts WHERE pubkey = ?').get(pubkey);
  };

  function validRecord(rec) {
    return (
      rec &&
      typeof rec.id === 'string' && ID_RE.test(rec.id) &&
      typeof rec.stream === 'string' && STREAMS.includes(rec.stream) &&
      typeof rec.ref === 'string' && rec.ref.length <= 128 &&
      typeof rec.ct === 'string' && rec.ct.length <= MAX_RECORD_BYTES &&
      (rec.deleted === true ? rec.ct.length >= 0 : rec.ct.length > 0) &&
      Number.isFinite(rec.updatedAt) && rec.updatedAt > 0 &&
      (rec.deleted === undefined || typeof rec.deleted === 'boolean')
    );
  }

  return {
    close: () => db.close(),

    /** Jti merken; `useJti` zählt eine weitere Nutzung (Lesezugriffe teilen
     *  einen Token, damit Amber nicht pro Anfrage signieren muss). */
    rememberJti(pubkey, jti, ts) {
      db.prepare('INSERT OR IGNORE INTO seen_jti (pubkey, jti, ts) VALUES (?,?,?)').run(pubkey, jti, ts);
    },
    seenJti(pubkey, jti) {
      return Boolean(db.prepare('SELECT 1 AS x FROM seen_jti WHERE pubkey = ? AND jti = ?').get(pubkey, jti));
    },
    usesOf(pubkey, jti) {
      const row = db.prepare('SELECT uses FROM seen_jti WHERE pubkey = ? AND jti = ?').get(pubkey, jti);
      return row ? row.uses : 0;
    },
    useJti(pubkey, jti) {
      db.prepare('UPDATE seen_jti SET uses = uses + 1 WHERE pubkey = ? AND jti = ?').run(pubkey, jti);
    },
    pruneJti(olderThan) {
      db.prepare('DELETE FROM seen_jti WHERE ts < ?').run(olderThan);
    },

    revOf(pubkey) {
      return account(pubkey).rev;
    },
    usedBytes(pubkey) {
      return account(pubkey).used_bytes;
    },

    /** Batch anwenden. Antwort: neuer Rev + angewandte Ids. */
    push(pubkey, changes) {
      if (!HEX64.test(pubkey)) throw new SyncError(400, 'invalid pubkey');
      if (!changes || typeof changes !== 'object') throw new SyncError(400, 'missing changes');
      const acc = account(pubkey);
      const applied = [];
      const kept = [];
      let used = acc.used_bytes;
      let rev = acc.rev;
      let rejectedQuota = false;

      db.exec('BEGIN');
      try {
        for (const [stream, list] of Object.entries(changes)) {
          if (!Array.isArray(list)) continue;
          for (const rec of list) {
            if (!validRecord({ ...rec, stream })) continue;
            const existing = db
              .prepare('SELECT updated_at, ct FROM records WHERE account = ? AND stream = ? AND id = ?')
              .get(pubkey, stream, rec.id);
            if (existing && existing.updated_at >= rec.updatedAt) {
              // Der Server hat diesen Stand schon (oder einen neueren) — das
              // muss der Client erfahren, sonst schickt er ihn ewig neu.
              kept.push(rec.id);
              continue;
            }
            const size = rec.ct.length;
            const previous = existing ? existing.ct.length : 0;
            if (used - previous + size > QUOTA_BYTES) {
              rejectedQuota = true;
              continue;
            }
            used = used - previous + size;
            rev += 1;
            db.prepare(
              `INSERT INTO records (account, stream, id, ref, ct, f, updated_at, deleted, rev)
               VALUES (?,?,?,?,?,?,?,?,?)
               ON CONFLICT (account, stream, id) DO UPDATE SET
                 ref=excluded.ref, ct=excluded.ct, f=excluded.f,
                 updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev`,
            ).run(pubkey, stream, rec.id, rec.ref ?? '', rec.ct, rec.f ?? 'r', rec.updatedAt, rec.deleted === true ? 1 : 0, rev);
            applied.push(rec.id);
          }
        }
        db.prepare('UPDATE accounts SET rev = ?, used_bytes = ? WHERE pubkey = ?').run(rev, used, pubkey);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      if (rejectedQuota) return { rev, applied, kept, quota: true };
      return { rev, applied, kept };
    },

    /** Delta seit Cursor. Cursor hinter dem Stand → 409. */
    pull(pubkey, cursor, filter = {}) {
      const acc = account(pubkey);
      if (cursor > acc.rev) throw new SyncError(409, 'cursor beyond rev');
      // filter.ref: nur Datensätze EINES Kalenders (die Freigabe-Sicht) —
      // Freigaben laufen über die Kalender-Id, nie über die Sammel-Spalte.
      const rows = filter.ref
        ? db.prepare('SELECT stream, id, ref, ct, f, updated_at, deleted FROM records WHERE account = ? AND ref = ? AND rev > ? ORDER BY rev').all(pubkey, filter.ref, cursor)
        : db.prepare('SELECT stream, id, ref, ct, f, updated_at, deleted FROM records WHERE account = ? AND rev > ? ORDER BY rev').all(pubkey, cursor);
      return {
        rev: acc.rev,
        changes: rows.map((r) => ({
          stream: r.stream,
          id: r.id,
          ref: r.ref,
          ct: r.ct,
          f: r.f,
          updatedAt: r.updated_at,
          deleted: r.deleted === 1,
        })),
      };
    },

    /** Freigabe anlegen/ändern (Idempotent über owner+recipient+stream). */
    share(owner, recipient, stream, role, wrap) {
      if (!HEX64.test(owner) || !HEX64.test(recipient)) throw new SyncError(400, 'invalid pubkey');
      if (!['read', 'write'].includes(role)) throw new SyncError(400, 'invalid role');
      const existing = db.prepare('SELECT status FROM shares WHERE owner=? AND recipient=? AND stream=?').get(owner, recipient, stream);
      if (!existing) {
        db.prepare('INSERT INTO shares (owner, recipient, stream, role, status, wrap, updated_at) VALUES (?,?,?,?,?,?,?)')
          .run(owner, recipient, stream, role, 'invited', wrap, now());
      } else {
        db.prepare('UPDATE shares SET role=?, wrap=?, updated_at=? WHERE owner=? AND recipient=? AND stream=?')
          .run(role, wrap, now(), owner, recipient, stream);
      }
      return { ok: true };
    },

    sharesFor(recipient) {
      return db.prepare('SELECT owner, stream, role, status, wrap, updated_at FROM shares WHERE recipient = ?').all(recipient);
    },

    sharesOf(owner) {
      return db.prepare('SELECT recipient, stream, role, status, updated_at FROM shares WHERE owner = ?').all(owner);
    },

    decide(recipient, owner, stream, status) {
      if (!['accepted', 'declined'].includes(status)) throw new SyncError(400, 'invalid status');
      db.prepare('UPDATE shares SET status=?, updated_at=? WHERE owner=? AND recipient=? AND stream=?')
        .run(status, now(), owner, recipient, stream);
      return { ok: true };
    },

    /** ACL: darf `reader` den Stream von `holder` lesen?
     *  Zwei Richtungen: holder hat an reader freigegeben (reader ist Gast) ODER
     *  reader hat an holder freigegeben (holder schreibt als Gast hinein) —
     *  sonst sähe der Besitzer nie, was Gäste eintragen. */
    access(holder, stream, reader) {
      const asGuest = db
        .prepare('SELECT role, status FROM shares WHERE owner=? AND recipient=? AND stream=?')
        .get(holder, reader, stream);
      if (asGuest && asGuest.status === 'accepted') return { role: asGuest.role };
      const asHost = db
        .prepare('SELECT role, status FROM shares WHERE owner=? AND recipient=? AND stream=?')
        .get(reader, holder, stream);
      if (asHost && asHost.status === 'accepted' && asHost.role === 'write') return { role: 'read' };
      return null;
    },

    /** Für immer löschen (GC der Grabsteine). */
    gcTombstones(olderThan = now() - TOMBSTONE_TTL_MS) {
      const before = db.prepare('SELECT COUNT(*) AS n FROM records WHERE deleted = 1 AND updated_at < ?').get(olderThan).n;
      db.prepare('DELETE FROM records WHERE deleted = 1 AND updated_at < ?').run(olderThan);
      return before;
    },

    /** Nur für Tests/Migration: kompletter Account-Bestand. */
    dump(pubkey) {
      return db.prepare('SELECT stream, id, ref, updated_at, deleted FROM records WHERE account = ?').all(pubkey);
    },
  };
}

export const LIMITS = { MAX_RECORD_BYTES, QUOTA_BYTES, TOMBSTONE_TTL_MS };
