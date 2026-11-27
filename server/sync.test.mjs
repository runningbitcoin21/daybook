// Runde 38, Option A: Der VPS-Sync-Service. Der Test hält die Zusagen fest,
// die die Fehlerklasse der Runden 22–37 architektonisch erledigen:
// 1. Push bestätigt (applied) — kein „hoffentlich kommt es an".
// 2. Pull seit Rev liefert genau die Änderungen danach (kein Scannen).
// 3. Last-Writer-Wins je Datensatz — alte Stände überschreiben keine neuen.
// 4. Tombstones wandern mit (Löschungen propagieren).
// 5. Freigaben: ACL — ohne angenommene Einladung kein Zugriff; mit ihr der
//    gefilterte Pull (nur die Datensätze dieses Kalenders).
// 6. Der Auth-Token: Signatur, Frische, Scope — und der pubkey ist der Account.
// 7. Der Stand überlebt einen Neustart des Stores (Datei-Persistenz).
import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { createStore, ensureDirs } from './sync-store.mjs';
import { verifyAuthHeader, createSyncRoutes, SyncHttpError } from './sync-api.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

function rec(id, ref, updatedAt, ct = `ct-${id}`, deleted = false) {
  return { id, ref, ct, updatedAt, deleted };
}

let dir;
let store;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daybook-sync-'));
  await ensureDirs(dir);
  store = createStore(dir);
});

describe('sync-store: push/pull', () => {
  it('Push bestätigt angewendet und der Pull seit 0 liefert alles', async () => {
    const r1 = await store.push(A, { events: [rec('e1', 'cal-1', 100), rec('e2', 'cal-1', 101)] });
    expect(r1.applied).toBe(2);
    expect(r1.rev).toBe(2);

    const pull = await store.pull(A, 0);
    expect(pull.count).toBe(2);
    expect(pull.changed.events.map((r) => r.id).sort()).toEqual(['e1', 'e2']);
  });

  it('Pull seit Rev liefert nur die neuen Änderungen', async () => {
    await store.push(A, { events: [rec('e1', 'cal-1', 100)] });
    const first = await store.pull(A, 0);
    const second = await store.push(A, { events: [rec('e2', 'cal-1', 200)] });
    const delta = await store.pull(A, first.rev);
    expect(delta.count).toBe(1);
    expect(delta.changed.events[0].id).toBe('e2');
    expect(delta.rev).toBe(second.rev);
  });

  it('Last-Writer-Wins: ein älterer Stand überschreibt keinen neueren', async () => {
    await store.push(A, { events: [rec('e1', 'cal-1', 500, 'neu')] });
    const result = await store.push(A, { events: [rec('e1', 'cal-1', 400, 'alt')] });
    expect(result.applied).toBe(0);
    const pull = await store.pull(A, 0);
    expect(pull.changed.events[0].ct).toBe('neu');
  });

  it('Tombstones wandern mit — auch OHNE Ciphertext (der Engine-Grabstein)', async () => {
    await store.push(A, { events: [rec('e1', 'cal-1', 100)] });
    // Der echte Grabstein der Engine trägt ct:'' — genau daran ist die
    // Löschung vorher still verworfen worden.
    await store.push(A, { events: [rec('e1', '', 200, '', true)] });
    const pull = await store.pull(A, 0);
    expect(pull.changed.events[0].deleted).toBe(true);
  });

  it('Der Stand überlebt einen Neustart des Stores (Datei-Persistenz)', async () => {
    await store.push(A, { events: [rec('e1', 'cal-1', 100)] });
    const revived = createStore(dir);
    const pull = await revived.pull(A, 0);
    expect(pull.count).toBe(1);
    expect(pull.changed.events[0].id).toBe('e1');
  });
});

describe('sync-store: Freigaben und ACL', () => {
  it('Ohne angenommene Einladung: pullShared liefert null', async () => {
    await store.push(A, { events: [rec('e1', 'kal-1', 100)] });
    expect(await store.pullShared(A, 'kal-1', B)).toBeNull();
  });

  it('Mit Einladung + Annahme: der gefilterte Pull liefert nur diesen Kalender', async () => {
    await store.push(A, {
      events: [rec('e1', 'kal-1', 100), rec('e2', 'kal-2', 100)],
      calendars: [rec('kal-1', 'kal-1', 100, 'zeile')],
      tasks: [rec('t1', '', 100, 'privat-aufgabe')],
    });
    await store.postInvite(A, { to: B, calendarId: 'kal-1', role: 'write', ct: 'box' });
    await store.setInviteStatus(B, A, 'kal-1', 'accepted');

    const shared = await store.pullShared(A, 'kal-1', B);
    expect(shared).not.toBeNull();
    expect(shared.invite.role).toBe('write');
    expect(shared.count).toBe(2);
    const ids = [...shared.changed.events.map((r) => r.id), ...shared.changed.calendars.map((r) => r.id)];
    expect(ids.sort()).toEqual(['e1', 'kal-1']);
    expect(shared.changed.tasks).toBeUndefined();
  });

  it('Abgelehnte Einladung sperrt den Zugriff', async () => {
    await store.push(A, { events: [rec('e1', 'kal-1', 100)] });
    await store.postInvite(A, { to: B, calendarId: 'kal-1', role: 'read', ct: 'box' });
    await store.setInviteStatus(B, A, 'kal-1', 'declined');
    expect(await store.pullShared(A, 'kal-1', B)).toBeNull();
  });

  it('listInvites liefert nur meine Freigaben; die Status-Änderung ist sichtbar', async () => {
    await store.postInvite(A, { to: B, calendarId: 'kal-1', role: 'read', ct: 'box' });
    await store.postInvite('c'.repeat(64), { to: A, calendarId: 'kal-9', role: 'read', ct: 'box9' });
    const mine = await store.listInvites(B);
    expect(mine).toHaveLength(1);
    expect(mine[0].from).toBe(A);
    await store.setInviteStatus(B, A, 'kal-1', 'accepted');
    expect((await store.listInvites(B))[0].status).toBe('accepted');
  });
});

describe('sync-api: Auth und Routen', () => {
  function authEvent(sk, { ts = Math.floor(Date.now() / 1000), u = 'sync' } = {}) {
    const event = finalizeEvent(
      { kind: 27235, created_at: ts, tags: [['u', u]], content: '' },
      sk,
    );
    return `Nostr ${Buffer.from(JSON.stringify(event)).toString('base64url')}`;
  }

  it('Gültiger Token: der pubkey des Events ist der Account', () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    expect(verifyAuthHeader(authEvent(sk))).toBe(pubkey);
  });

  it('Abgelaufener Token wird abgewiesen', () => {
    const sk = generateSecretKey();
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect(() => verifyAuthHeader(authEvent(sk, { ts: old }))).toThrow(SyncHttpError);
  });

  it('Falsche Signatur wird abgewiesen', () => {
    const sk = generateSecretKey();
    const token = authEvent(sk);
    const forged = token.slice(0, -4) + 'AAAA';
    expect(() => verifyAuthHeader(forged)).toThrow(SyncHttpError);
  });

  it('Token mit falschem Scope (u-Tag) wird abgewiesen', () => {
    const sk = generateSecretKey();
    expect(() => verifyAuthHeader(authEvent(sk, { u: 'other' }))).toThrow(SyncHttpError);
  });

  it('Routen: push → pull über die HTTP-Logik, ACL-Fehler als 403', async () => {
    const routes = createSyncRoutes(store);
    const push = await routes['POST /sync/v1/state'](A, { changes: { events: [rec('e1', 'kal-1', 100)] } });
    expect(push.status).toBe(200);
    expect(push.body.applied).toBe(1);

    const pull = await routes['GET /sync/v1/state'](A, undefined, new URLSearchParams('since=0'));
    expect(pull.body.count).toBe(1);

    await expect(routes['GET /sync/v1/shared'](B, undefined, new URLSearchParams(`owner=${A}&calendar=kal-1`)))
      .rejects.toMatchObject({ status: 403 });

    await routes['POST /sync/v1/invites'](A, { to: B, calendarId: 'kal-1', role: 'read', ct: 'box' });
    await routes['POST /sync/v1/invites/status'](B, { from: A, calendarId: 'kal-1', status: 'accepted' });
    const shared = await routes['GET /sync/v1/shared'](B, undefined, new URLSearchParams(`owner=${A}&calendar=kal-1`));
    expect(shared.status).toBe(200);
    expect(shared.body.count).toBe(1);
  });
});
