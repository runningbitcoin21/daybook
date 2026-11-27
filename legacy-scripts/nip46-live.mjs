// TEMPORARY live diagnostic: NIP-46 handshake against real relays with a
// fake Amber. Not committed. Run: node scripts/nip46-live.mjs [variant]
// variant "ack" = signer acks connect; "silent" = signer ignores connect.
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { nip44 } from 'nostr-tools';

const RELAYS = [
  'wss://relay.ditto.pub/',
  'wss://nos.lol/',
  'wss://relay.primal.net/',
];
const VARIANT = process.argv[2] ?? 'ack';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class MiniRelay {
  constructor(url) {
    this.url = url;
    this.handlers = new Set();
    this.subId = `diag${Math.random().toString(36).slice(2)}`;
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error(`ws error: ${url}`));
    });
    this.ws.onmessage = (m) => {
      const data = JSON.parse(String(m.data));
      if (data[0] === 'EVENT' && data[1] === this.subId) {
        for (const fn of this.handlers) fn(data[2]);
      }
    };
  }
  subscribe(filter) {
    this.ws.send(JSON.stringify(['REQ', this.subId, filter]));
  }
  publish(event) {
    this.ws.send(JSON.stringify(['EVENT', event]));
  }
  onEvent(fn) {
    this.handlers.add(fn);
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function main() {
  const clientSk = generateSecretKey();
  const clientPk = getPublicKey(clientSk);
  const bunkerSk = generateSecretKey();
  const bunkerPk = getPublicKey(bunkerSk);
  const userPk = getPublicKey(generateSecretKey());
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const convClient = (peer) => nip44.getConversationKey(clientSk, peer);
  const convSigner = nip44.getConversationKey(bunkerSk, clientPk);

  log(`variant=${VARIANT} client=${clientPk.slice(0, 8)} bunker=${bunkerPk.slice(0, 8)}`);

  // ---- fake signer side ----
  const signerRelays = RELAYS.map((url) => new MiniRelay(url));
  await Promise.all(signerRelays.map((r) => r.ready));
  log('signer connected to', signerRelays.length, 'relays');
  const reply = (relay, payload) => {
    relay.publish(finalizeEvent({
      kind: 24133,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', clientPk]],
      content: nip44.encrypt(JSON.stringify(payload), convSigner),
    }, bunkerSk));
  };
  for (const relay of signerRelays) {
    relay.subscribe({ kinds: [24133], '#p': [bunkerPk] });
    relay.onEvent((event) => {
      if (event.pubkey !== clientPk) return;
      let req;
      try { req = JSON.parse(nip44.decrypt(event.content, convSigner)); } catch { return; }
      log(`signer got RPC ${req.method}`);
      if (req.method === 'connect' && VARIANT === 'ack') {
        reply(relay, { id: req.id, result: 'ack' });
      } else if (req.method === 'get_public_key') {
        reply(relay, { id: req.id, result: userPk });
      }
      // connect in "silent" variant: no answer (suspected Amber behavior)
    });
  }

  // ---- client side ----
  const clientRelays = RELAYS.map((url) => new MiniRelay(url));
  await Promise.all(clientRelays.map((r) => r.ready));
  log('client connected to', clientRelays.length, 'relays');

  const publish = (payload) => {
    const event = finalizeEvent({
      kind: 24133,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', bunkerPk]],
      content: nip44.encrypt(JSON.stringify(payload), convClient(bunkerPk)),
    }, clientSk);
    for (const r of clientRelays) r.publish(event);
  };

  const pending = new Map();
  const rpc = (method, params, timeoutMs = 30_000) => {
    const id = crypto.randomUUID();
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, (res) => {
        clearTimeout(timer);
        pending.delete(id);
        log(`${method} answered in ${Date.now() - t0}ms`);
        resolve(res);
      });
      publish({ id, method, params });
    });
  };

  // single subscription catches handshake + all RPC responses
  const handshake = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('handshake timeout (60s)')), 60_000);
    for (const r of clientRelays) {
      r.subscribe({ kinds: [24133], '#p': [clientPk] });
      r.onEvent((event) => {
        let res;
        try { res = JSON.parse(nip44.decrypt(event.content, convClient(event.pubkey))); } catch { return; }
        if (res.result === secret && event.pubkey === bunkerPk) {
          clearTimeout(timer);
          log('handshake response received');
          resolve();
          return;
        }
        const fn = pending.get(res.id);
        if (fn) fn(res.result);
      });
    }
  });

  await sleep(3000); // subscriptions establish
  log('signer approves (publishes handshake response)');
  for (const relay of signerRelays) reply(relay, { id: 'handshake', result: secret });

  await handshake;
  try {
    const ack = await rpc('connect', [secret], VARIANT === 'ack' ? 30_000 : 6_000);
    log('connect ack:', ack);
  } catch (e) {
    log('connect step:', String(e.message));
  }
  const pk = await rpc('get_public_key', [], 30_000);
  log('get_public_key →', pk === userPk ? 'MATCH' : `MISMATCH (${pk})`);
  log(VARIANT === 'ack' ? 'RESULT: conform flow OK' : 'RESULT: silent-connect flow OK');
  clientRelays.forEach((r) => r.close());
  signerRelays.forEach((r) => r.close());
  process.exit(0);
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
