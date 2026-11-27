import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { nip44 } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import type { NostrConnectParams } from '@nostrify/react/login';
import {
  completeNostrConnect,
  type NostrConnectGroup,
  type NostrConnectMessage,
} from './nostrconnect';

/** Build a kind-24133 event signed by the bunker key, as a signer would. */
function bunkerEvent(
  bunkerSk: Uint8Array,
  clientPubkey: string,
  payload: Record<string, unknown>,
): NostrEvent {
  const conversationKey = nip44.getConversationKey(bunkerSk, clientPubkey);
  return finalizeEvent(
    {
      kind: 24133,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', clientPubkey]],
      content: nip44.encrypt(JSON.stringify(payload), conversationKey),
    },
    bunkerSk,
  );
}

function decryptMethod(
  event: NostrEvent,
  bunkerSk: Uint8Array,
  clientPubkey: string,
): string {
  const conversationKey = nip44.getConversationKey(bunkerSk, clientPubkey);
  return (JSON.parse(nip44.decrypt(event.content, conversationKey)) as { method: string })
    .method;
}

function makeParams(): { params: NostrConnectParams } {
  const clientSk = generateSecretKey();
  return {
    params: {
      clientSecretKey: clientSk,
      clientPubkey: getPublicKey(clientSk),
      relays: ['wss://fake.relay'],
      secret: 'test-secret',
    } as unknown as NostrConnectParams,
  };
}

/**
 * Fake relay group: the client's publishes are handed to `onPublish`, and
 * whatever the fake signer pushes into the queue is delivered to the
 * client's subscriptions (handshake first, then the RPC response stream).
 */
class FakeGroup implements NostrConnectGroup {
  published: NostrEvent[] = [];
  private responses: NostrConnectMessage[] = [];
  private resolvers: (() => void)[] = [];
  private ended = false;
  onPublish?: (event: NostrEvent) => void;

  async *req(): AsyncGenerator<NostrConnectMessage> {
    while (true) {
      if (this.responses.length > 0) {
        yield this.responses.shift() as NostrConnectMessage;
      } else if (this.ended) {
        return;
      } else {
        await new Promise<void>((resolve) => this.resolvers.push(resolve));
      }
    }
  }

  async event(event: NostrEvent) {
    this.published.push(event);
    this.onPublish?.(event);
  }

  push(message: NostrConnectMessage) {
    this.responses.push(message);
    for (const resolve of this.resolvers) resolve();
    this.resolvers = [];
  }

  /** End every open subscription stream (simulates the relay closing). */
  endStream() {
    this.ended = true;
    for (const resolve of this.resolvers) resolve();
    this.resolvers = [];
  }
}

interface FakeSignerOpts {
  bunkerSk: Uint8Array;
  userPubkey: string;
  /** Whether the signer answers the `connect` RPC at all. */
  ackConnect?: boolean;
  /** Drop the first N get_public_key requests (simulates a late listener). */
  dropFirstGetPublicKey?: number;
}

function attachSigner(group: FakeGroup, params: NostrConnectParams, opts: FakeSignerOpts) {
  const bunkerPubkey = getPublicKey(opts.bunkerSk);
  let dropped = 0;
  group.push([
    'EVENT',
    'sub',
    bunkerEvent(opts.bunkerSk, params.clientPubkey, { id: 'hs', result: params.secret }),
  ]);
  group.onPublish = (event) => {
    if (event.pubkey !== params.clientPubkey) return;
    let req: { id: string; method: string; params: string[] };
    try {
      const conversationKey = nip44.getConversationKey(opts.bunkerSk, params.clientPubkey);
      req = JSON.parse(nip44.decrypt(event.content, conversationKey));
    } catch {
      return;
    }
    if (req.method === 'connect' && opts.ackConnect !== false) {
      group.push([
        'EVENT',
        'sub',
        bunkerEvent(opts.bunkerSk, params.clientPubkey, { id: req.id, result: 'ack' }),
      ]);
    } else if (req.method === 'get_public_key') {
      if (opts.dropFirstGetPublicKey && dropped < opts.dropFirstGetPublicKey) {
        dropped += 1;
        return;
      }
      group.push([
        'EVENT',
        'sub',
        bunkerEvent(opts.bunkerSk, params.clientPubkey, { id: req.id, result: opts.userPubkey }),
      ]);
    }
  };
  return bunkerPubkey;
}

const FAST = {
  connectTimeoutMs: 80,
  getPublicKeyTimeoutMs: 5_000,
  rpcRetryMs: 10,
};

describe('completeNostrConnect', () => {
  it('publishes connect before get_public_key and returns the bunker login', async () => {
    const { params } = makeParams();
    const userPubkey = getPublicKey(generateSecretKey());
    const bunkerSk = generateSecretKey();
    const group = new FakeGroup();
    attachSigner(group, params, { bunkerSk, userPubkey });

    const login = await completeNostrConnect(params, group, FAST);

    const methods = group.published
      .filter((e) => e.pubkey === params.clientPubkey)
      .map((e) => decryptMethod(e, bunkerSk, params.clientPubkey));
    const connectIndex = methods.indexOf('connect');
    const getKeyIndex = methods.indexOf('get_public_key');
    expect(connectIndex).toBeGreaterThanOrEqual(0);
    expect(getKeyIndex).toBeGreaterThan(connectIndex);
    expect(login.pubkey).toBe(userPubkey);
  });

  it('completes when the signer never acks connect (silent signer)', async () => {
    const { params } = makeParams();
    const userPubkey = getPublicKey(generateSecretKey());
    const group = new FakeGroup();
    attachSigner(group, params, {
      bunkerSk: generateSecretKey(),
      userPubkey,
      ackConnect: false,
    });

    const login = await completeNostrConnect(params, group, FAST);
    expect(login.pubkey).toBe(userPubkey);
  });

  it('retries get_public_key until a late listener answers (Amber timing bug)', async () => {
    const { params } = makeParams();
    const userPubkey = getPublicKey(generateSecretKey());
    const group = new FakeGroup();
    // Simulates Amber: the kind-24133 listener comes up a moment after the
    // approval, so the first published requests are lost (ephemeral kind).
    attachSigner(group, params, {
      bunkerSk: generateSecretKey(),
      userPubkey,
      dropFirstGetPublicKey: 3,
    });

    const login = await completeNostrConnect(params, group, FAST);
    expect(login.pubkey).toBe(userPubkey);
  });

  it('ignores handshake responses with a wrong secret and times out', async () => {
    const { params } = makeParams();
    const group = new FakeGroup();
    group.push([
      'EVENT',
      'sub',
      bunkerEvent(generateSecretKey(), params.clientPubkey, { id: 'hs', result: 'wrong-secret' }),
    ]);
    group.endStream();

    await expect(
      completeNostrConnect(params, group, { ...FAST, getPublicKeyTimeoutMs: 100 }),
    ).rejects.toThrow('Timeout waiting for remote signer');
  });

  it('propagates the signer error', async () => {
    const { params } = makeParams();
    const group = new FakeGroup();
    const bunkerSk = generateSecretKey();
    group.push([
      'EVENT',
      'sub',
      bunkerEvent(bunkerSk, params.clientPubkey, { id: 'hs', result: params.secret }),
    ]);
    group.onPublish = (event) => {
      const conversationKey = nip44.getConversationKey(bunkerSk, params.clientPubkey);
      const req = JSON.parse(nip44.decrypt(event.content, conversationKey));
      if (req.method === 'get_public_key') {
        group.push([
          'EVENT',
          'sub',
          bunkerEvent(bunkerSk, params.clientPubkey, { id: req.id, error: 'denied' }),
        ]);
      }
    };

    await expect(completeNostrConnect(params, group, FAST)).rejects.toThrow(
      'Remote signer error: denied',
    );
  });
});
