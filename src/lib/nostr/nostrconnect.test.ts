import { describe, expect, it } from 'vitest';
import { generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import type { NostrConnectParams } from '@nostrify/react/login';
import {
  completeNostrConnect,
  type NostrConnectGroup,
  type NostrConnectMessage,
} from './nostrconnect';

/** Build a kind-24133 response event as a signer would publish it. */
function handshakeEvent(
  bunkerSk: Uint8Array,
  clientPubkey: string,
  payload: Record<string, unknown>,
): NostrEvent {
  const conversationKey = nip44.getConversationKey(bunkerSk, clientPubkey);
  return {
    kind: 24133,
    pubkey: getPublicKey(bunkerSk),
    tags: [['p', clientPubkey]],
    content: nip44.encrypt(JSON.stringify(payload), conversationKey),
    created_at: 0,
    id: '0'.repeat(64),
    sig: '0'.repeat(128),
  } as NostrEvent;
}

function makeParams(): { params: NostrConnectParams; clientSk: Uint8Array } {
  const clientSk = generateSecretKey();
  return {
    clientSk,
    params: {
      clientSecretKey: clientSk,
      clientPubkey: getPublicKey(clientSk),
      relays: ['wss://fake.relay'],
      secret: 'test-secret',
    } as unknown as NostrConnectParams,
  };
}

describe('completeNostrConnect', () => {
  it('sends connect before get_public_key and returns the bunker login', async () => {
    const { params, clientSk } = makeParams();
    const bunkerSk = generateSecretKey();
    const userPubkey = getPublicKey(generateSecretKey());

    const group: NostrConnectGroup = {
      async *req(): AsyncGenerator<NostrConnectMessage> {
        yield [
          'EVENT',
          'sub',
          handshakeEvent(bunkerSk, params.clientPubkey, { id: '0', result: params.secret }),
        ];
      },
    };

    const calls: string[] = [];
    const login = await completeNostrConnect(params, group, {
      createSigner: () => ({
        connect: async (secret?: string) => {
          calls.push(`connect:${secret ?? ''}`);
          return 'ack';
        },
        getPublicKey: async () => {
          calls.push('get_public_key');
          return userPubkey;
        },
      }),
    });

    // THE REGRESSION THIS TEST GUARDS: connect must come first — strict
    // signers (Amber) ignore RPCs until the session is opened.
    expect(calls).toEqual([`connect:${params.secret}`, 'get_public_key']);
    expect(login.pubkey).toBe(userPubkey);
    expect(clientSk).toBeInstanceOf(Uint8Array);
  });

  it('continues to get_public_key when the signer never acks connect', async () => {
    const { params } = makeParams();
    const userPubkey = getPublicKey(generateSecretKey());

    const group: NostrConnectGroup = {
      async *req(): AsyncGenerator<NostrConnectMessage> {
        const bunkerSk = generateSecretKey();
        yield [
          'EVENT',
          'sub',
          handshakeEvent(bunkerSk, params.clientPubkey, { id: '0', result: params.secret }),
        ];
      },
    };

    const calls: string[] = [];
    const login = await completeNostrConnect(params, group, {
      connectAckTimeoutMs: 20,
      createSigner: () => ({
        connect: () => {
          calls.push('connect');
          return new Promise(() => {}); // never resolves — silent signer
        },
        getPublicKey: async () => {
          calls.push('get_public_key');
          return userPubkey;
        },
      }),
    });

    expect(calls).toEqual(['connect', 'get_public_key']);
    expect(login.pubkey).toBe(userPubkey);
  });

  it('ignores handshake responses with a wrong secret and times out', async () => {
    const { params } = makeParams();
    const bunkerSk = generateSecretKey();

    const group: NostrConnectGroup = {
      async *req(): AsyncGenerator<NostrConnectMessage> {
        yield [
          'EVENT',
          'sub',
          handshakeEvent(bunkerSk, params.clientPubkey, { id: '0', result: 'wrong-secret' }),
        ];
      },
    };

    await expect(completeNostrConnect(params, group)).rejects.toThrow(
      'Timeout waiting for remote signer',
    );
  });
});
