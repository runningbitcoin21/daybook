// v4-Server: Konten über Passphrase-Verifier, Geräte-Token, verschlüsselte
// Datensätze, Einladungscodes. SQLite, WAL, Transaktionen.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const STREAMS = ['calendars', 'events', 'tasks', 'keys', 'contacts', 'notes', 'habits', 'habitLogs', 'goals'];
const MAX_RECORD = 300_000;
const QUOTA = 80 * 1024 * 1024;
const TOKEN_TTL = 7 * 24 * 3600 * 1000;
const CODE_TTL = 7 * 24 * 3600 * 1000;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sha = (text) => createHash('sha256').update(text).digest('hex');
const ID_RE = /^[A-Za-z0-9:._-]{1,128}$/;

export function createStore(path, { now = () => Date.now() } = {}) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  // F-27: old reminders stored task titles; strip them in place (idempotent).
  try {
    db.exec("CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, account TEXT NOT NULL, at INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL DEFAULT 0)");
    db.exec("UPDATE reminders SET title='' WHERE title<>''");
  } catch { /* fresh db creates schema below */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      verifier TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS tokens (
      hash TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      account TEXT NOT NULL,
      stream TEXT NOT NULL,
      id TEXT NOT NULL,
      ref TEXT NOT NULL DEFAULT '',
      ct TEXT NOT NULL,
      nonce TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL,
      PRIMARY KEY (account, stream, id)
    );
    CREATE INDEX IF NOT EXISTS records_rev ON records (account, rev);
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      name TEXT NOT NULL,
      hash TEXT NOT NULL,
      box TEXT NOT NULL,
      created INTEGER NOT NULL,
      seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pushes (
      endpoint TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      at INTEGER NOT NULL,
      title TEXT NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS shares (
      code TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      stream TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      wrap_ct TEXT NOT NULL,
      wrap_nonce TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS shares_owner ON shares (owner, stream);
    CREATE TABLE IF NOT EXISTS members (
      account TEXT NOT NULL,
      owner TEXT NOT NULL,
      stream TEXT NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (account, owner, stream)
    );
  `);
  // Ältere Datenbanken: Spalten für den Schlüssel-Nachschlag ergänzen.
  for (const col of ['wrap_ct TEXT', 'wrap_nonce TEXT', 'code TEXT']) {
    try {
      db.exec(`ALTER TABLE members ADD COLUMN ${col}`);
    } catch {
      /* Spalte existiert schon */
    }
  }

  const account = (id) => db.prepare('SELECT id, verifier, rev, used FROM accounts WHERE id = ?').get(id);

  const issueToken = (accountId) => {
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO tokens (hash, account, expires) VALUES (?,?,?)').run(sha(token), accountId, now() + TOKEN_TTL);
    return token;
  };

  return {
    close: () => db.close(),

    dropTokens(account) {
      const r = db.prepare('DELETE FROM tokens WHERE account=?').run(account);
      return Number(r.changes ?? 0);
    },

    /** Konto anlegen (idempotent über die Id). */
    register(id, verifier) {
      if (!ID_RE.test(id) || !/^[0-9a-f]{64}$/.test(verifier)) throw new ApiError(400, 'invalid account');
      db.prepare('INSERT OR IGNORE INTO accounts (id, verifier) VALUES (?,?)').run(id, verifier);
      return { id };
    },

    /** Anmelden mit Verifier → Token. */
    login(id, verifier) {
      const row = account(id);
      if (!row) throw new ApiError(404, 'unknown account');
      if (row.verifier !== verifier) throw new ApiError(401, 'wrong passphrase');
      return { token: issueToken(id) };
    },

    /** Vertrauenswürdiges Gerät anlegen (Box = verschlüsselter Hauptschlüssel). */
    addDevice(account, name, hash, box) {
      const id = randomUUID();
      const now = Date.now();
      db.prepare(
        'INSERT INTO devices (id, account, name, hash, box, created, seen) VALUES (?,?,?,?,?,?,?)',
      ).run(id, account, name, hash, box, now, now);
      return { id, name, created: now };
    },

    /** Box eines Geräts zurückgeben, wenn das Geheimnis stimmt. */
    deviceUnlock(id, hash) {
      const row = db.prepare('SELECT account, box FROM devices WHERE id=? AND hash=?').get(id, hash);
      if (!row) return null;
      db.prepare('UPDATE devices SET seen=? WHERE id=?').run(Date.now(), id);
      return { account: row.account, box: row.box };
    },

    listDevices(account) {
      return db.prepare('SELECT id, name, created, seen FROM devices WHERE account=? ORDER BY seen DESC').all(account);
    },

    removeDevice(account, id) {
      db.prepare('DELETE FROM devices WHERE account=? AND id=?').run(account, id);
    },

    /** Alle Geräte eines Kontos verwerfen (z. B. bei Kontowechsel). */
    dropDevices(account) {
      db.prepare('DELETE FROM devices WHERE account=?').run(account);
    },

    addPush(account, endpoint, p256dh, auth) {
      const row = db.prepare('SELECT account FROM pushes WHERE endpoint=?').get(endpoint);
      if (row && row.account !== account) throw new ApiError(409, 'endpoint in use');
      db.prepare('INSERT OR REPLACE INTO pushes (endpoint, account, p256dh, auth) VALUES (?,?,?,?)').run(
        endpoint,
        account,
        p256dh,
        auth,
      );
    },

    pushes(account) {
      return db.prepare('SELECT endpoint, p256dh, auth FROM pushes WHERE account=?').all(account);
    },

    dropPush(account, endpoint) {
      db.prepare('DELETE FROM pushes WHERE endpoint=? AND account=?').run(endpoint, account);
    },

    /** Erinnerung setzen (überschreibt dieselbe Aufgabe). */
    setReminder(id, account, at, title) {
      const row = db.prepare('SELECT account FROM reminders WHERE id=?').get(id);
      if (row && row.account !== account) throw new ApiError(403, 'fremde Erinnerung');
      // Privacy: no task title on the server or in push payloads; clients resolve titles locally.
      void title;
      db.prepare('INSERT OR REPLACE INTO reminders (id, account, at, title, sent) VALUES (?,?,?,?,0)').run(
        id,
        account,
        at,
        '',
      );
    },

    clearReminder(id, account) {
      db.prepare('DELETE FROM reminders WHERE id=? AND account=?').run(id, account);
    },

    /** Fällige Erinnerungen aller Konten holen. */
    dueReminders(now) {
      return db.prepare('SELECT id, account, at, title FROM reminders WHERE sent=0 AND at<=?').all(now);
    },

    markReminderSent(id) {
      db.prepare('UPDATE reminders SET sent=1 WHERE id=?').run(id);
    },

    /** Leere Konten (keine Zeilen) entfernen; liefert die Anzahl. */
    dropEmptyAccounts() {
      const rows = db.prepare(
        'SELECT id FROM accounts WHERE id NOT IN (SELECT DISTINCT account FROM records)',
      ).all();
      db.exec('BEGIN');
      try {
        for (const { id } of rows) {
          db.prepare('DELETE FROM tokens WHERE account=?').run(id);
          db.prepare('DELETE FROM accounts WHERE id=?').run(id);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return rows.length;
    },

    /** Kontingent in Bytes. */
    quota(accountId) {
      const acc = account(accountId);
      if (!acc) throw new ApiError(404, 'unknown account');
      return { used: acc.used, limit: QUOTA };
    },

    /** Alte Löschmarken, abgelaufene Tokens und längst gesendete Erinnerungen wegräumen. */
    prune(days = 30) {
      const before = now() - days * 86_400_000;
      const info = db.prepare('DELETE FROM records WHERE deleted=1 AND updated_at < ?').run(before);
      // tokens (30 d TTL) and sent reminders otherwise grow forever: live DB had 1307 tokens / 2 expired.
      db.prepare('DELETE FROM tokens WHERE expires < ?').run(now());
      db.prepare('DELETE FROM reminders WHERE sent=1 AND at < ?').run(before);
      return Number(info.changes ?? 0);
    },

    accountOf(token) {
      if (typeof token !== 'string' || token.length < 32) throw new ApiError(401, 'missing token');
      const row = db.prepare('SELECT account, expires FROM tokens WHERE hash = ?').get(sha(token));
      if (!row) throw new ApiError(401, 'invalid token');
      if (row.expires < now()) throw new ApiError(401, 'expired token');
      return row.account;
    },

    revOf(id) {
      const row = account(id);
      if (!row) throw new ApiError(404, 'unknown account');
      return row.rev;
    },

    push(accountId, changes) {
      const acc = account(accountId);
      if (!acc) throw new ApiError(404, 'unknown account');
      const applied = [];
      const kept = [];
      let used = acc.used;
      let rev = acc.rev;
      let quota = false;
      db.exec('BEGIN');
      try {
        for (const [stream, list] of Object.entries(changes ?? {})) {
          if (!STREAMS.includes(stream) || !Array.isArray(list)) continue;
          for (const rec of list) {
            if (
              !rec || !ID_RE.test(rec.id ?? '') || typeof rec.ct !== 'string' || typeof rec.nonce !== 'string' ||
              !Number.isFinite(rec.updatedAt) || rec.updatedAt > now() + 5 * 60_000 || rec.ct.length > MAX_RECORD || (rec.ct === '' && rec.deleted !== true)
            ) continue;
            const existing = db
              .prepare('SELECT updated_at, ct FROM records WHERE account=? AND stream=? AND id=?')
              .get(accountId, stream, rec.id);
            if (existing && existing.updated_at >= rec.updatedAt) {
              kept.push(rec.id);
              continue;
            }
            const delta = rec.ct.length - (existing ? existing.ct.length : 0);
            if (used + delta > QUOTA) {
              quota = true;
              continue;
            }
            used += delta;
            rev += 1;
            // Kalender gelöscht: Mitglieder-Einträge entfernen, sonst ziehen
            // Gäste ewig an einem Grabstein.
            if (stream === 'calendars' && rec.deleted === true) {
              db.prepare('DELETE FROM members WHERE owner=? AND stream=?').run(accountId, rec.id);
            }
            db.prepare(
              `INSERT INTO records (account, stream, id, ref, ct, nonce, updated_at, deleted, rev)
               VALUES (?,?,?,?,?,?,?,?,?)
               ON CONFLICT (account, stream, id) DO UPDATE SET
                 ref=excluded.ref, ct=excluded.ct, nonce=excluded.nonce,
                 updated_at=excluded.updated_at, deleted=excluded.deleted, rev=excluded.rev`,
            ).run(accountId, stream, rec.id, String(rec.ref ?? ''), rec.ct, rec.nonce, rec.updatedAt, rec.deleted === true ? 1 : 0, rev);
            applied.push(rec.id);
          }
        }
        db.prepare('UPDATE accounts SET rev=?, used=? WHERE id=?').run(rev, used, accountId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { rev, applied, kept, quota };
    },

    pull(accountId, cursor, filter = {}) {
      const acc = account(accountId);
      if (!acc) throw new ApiError(404, 'unknown account');
      if (cursor > acc.rev) throw new ApiError(409, 'cursor beyond rev');
      const rows = filter.ref
        ? db.prepare('SELECT rev,stream,id,ref,ct,nonce,updated_at,deleted FROM records WHERE account=? AND ref=? AND rev>? ORDER BY rev').all(accountId, filter.ref, cursor)
        : db.prepare('SELECT rev,stream,id,ref,ct,nonce,updated_at,deleted FROM records WHERE account=? AND rev>? ORDER BY rev').all(accountId, cursor);
      return {
        rev: acc.rev,
        changes: rows.map((r) => ({
          stream: r.stream,
          id: r.id,
          ref: r.ref,
          ct: r.ct,
          nonce: r.nonce,
          updatedAt: r.updated_at,
          deleted: r.deleted === 1,
          rev: r.rev,
        })),
      };
    },

    /** Einladung: Code erzeugen, Besitzer hinterlegt den verpackten Schlüssel. */
    createShare(owner, stream, role, wrapCt, wrapNonce) {
      if (!['read', 'write'].includes(role)) throw new ApiError(400, 'invalid role');
      const code = randomBytes(5).toString('hex').toUpperCase();
      db.prepare('INSERT INTO shares (code, owner, stream, role, status, wrap_ct, wrap_nonce, expires) VALUES (?,?,?,?,?,?,?,?)')
        .run(code, owner, stream, role, 'open', wrapCt, wrapNonce, now() + CODE_TTL);
      return { code };
    },

    /** Verpackten Schlüssel zu einem Code nachtragen. */
    setWrap(code, wrapCt, wrapNonce, account) {
      const share = db.prepare('SELECT code, owner FROM shares WHERE code=?').get(code);
      if (!share) throw new ApiError(404, 'unknown code');
      if (account !== undefined && share.owner !== account) throw new ApiError(403, 'not owner');
      db.prepare('UPDATE shares SET wrap_ct=?, wrap_nonce=? WHERE code=?').run(wrapCt, wrapNonce, code);
      return { ok: true };
    },

    /** Einlösen: Mitglied eintragen, verpackten Schlüssel liefern. */
    redeem(code, guest) {
      const share = db.prepare('SELECT * FROM shares WHERE code=?').get(code);
      if (!share) throw new ApiError(404, 'unknown code');
      if (share.expires < now()) throw new ApiError(410, 'code expired');
      if (share.owner === guest) throw new ApiError(400, 'own code');
      db.prepare(
        'INSERT OR REPLACE INTO members (account, owner, stream, role, wrap_ct, wrap_nonce, code) VALUES (?,?,?,?,?,?,?)',
      ).run(guest, share.owner, share.stream, share.role, share.wrap_ct, share.wrap_nonce, code);
      db.prepare('UPDATE shares SET status=? WHERE code=?').run('redeemed', code);
      return { owner: share.owner, stream: share.stream, role: share.role, wrapCt: share.wrap_ct, wrapNonce: share.wrap_nonce };
    },

    /** Darf `reader` den Stream von `holder` lesen? */
    access(holder, stream, reader) {
      const asGuest = db.prepare('SELECT role FROM members WHERE account=? AND owner=? AND stream=?').get(reader, holder, stream);
      if (asGuest) return { role: asGuest.role };
      const asHost = db.prepare('SELECT role FROM members WHERE account=? AND owner=? AND stream=?').get(holder, reader, stream);
      if (asHost && asHost.role === 'write') return { role: 'read' };
      return null;
    },

    /** Verpackter Schlüssel + Code für ein Mitglied (Wiederherstellung). */
    memberKey(guest, stream) {
      return db
        .prepare('SELECT owner, wrap_ct, wrap_nonce, code FROM members WHERE account=? AND stream=?')
        .get(guest, stream);
    },

    /** Mitglied packt den Kalender-Schlüssel mit seinem eigenen Master neu:
     *  ab jetzt hält der Server nur noch diese Verpackung, nicht mehr Code+Wrap. */
    setMemberWrap(guest, owner, stream, wrapCt, wrapNonce) {
      const row = db.prepare('SELECT code FROM members WHERE account=? AND owner=? AND stream=?').get(guest, owner, stream);
      if (!row) throw new ApiError(404, 'not a member');
      db.prepare('UPDATE members SET wrap_ct=?, wrap_nonce=?, code=NULL WHERE account=? AND owner=? AND stream=?').run(
        wrapCt,
        wrapNonce,
        guest,
        owner,
        stream,
      );
      if (row.code) db.prepare("UPDATE shares SET wrap_ct='', wrap_nonce='' WHERE code=?").run(row.code);
      return { ok: true };
    },

    sharesOf(owner) {
      return db.prepare('SELECT code, stream, role, status, expires FROM shares WHERE owner=?').all(owner);
    },

    membersOf(guest) {
      return db.prepare('SELECT owner, stream, role FROM members WHERE account=?').all(guest);
    },

    /** Alle Mitglieder eines meiner Kalender (für die Anzeige/Entzug). */
    membersOfStream(owner, stream) {
      return db.prepare('SELECT account, role FROM members WHERE owner=? AND stream=?').all(owner, stream);
    },

    /** Nimmt jemandem den Zugriff auf einen meiner Kalender. */
    removeMember(owner, stream, account) {
      const info = db.prepare('DELETE FROM members WHERE owner=? AND stream=? AND account=?').run(owner, stream, account);
      return { removed: info.changes };
    },

    /** Wer schreibt in MEINE Kalender (für die Gegenrichtung nötig). */
    guestsOf(owner) {
      return db.prepare('SELECT account, stream, role FROM members WHERE owner=?').all(owner);
    },
  };
}
