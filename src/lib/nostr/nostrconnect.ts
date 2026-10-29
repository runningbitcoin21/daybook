import { NConnectSigner, NSecSigner, type NostrEvent } from '@nostrify/nostrify';
import {
  NLogin,
  type NLoginType,
  type NostrConnectParams,
  type NostrConnectStatus,
} from '@nostrify/react/login';
import * as nip19 from 'nostr-tools/nip19';

/**
 * Client-side NIP-46 "nostrconnect" handshake, mirroring
 * `NLogin.fromNostrConnect` from @nostrify/react — with one fix:
 *
 * After the signer answers the initial nostrconnect request
 * (result === secret), the upstream implementation jumps straight to
 * `get_public_key`. Strict signers — Amber in particular — ignore every
 * RPC until the session was opened with a `connect` command, so the
 * handshake hung forever on "Getting public key…". `NLogin.fromBunker`
 * (paste-a-bunker-URI flow) does send `connect` and works; only the
 * nostrconnect path is broken. We send `connect` before anything else.
 *
 * The relay group and signer are injectable so tests can observe the
 * RPC order without a live relay.
 */

/** Minimal surface of a nostrify relay group we rely on. */
export type NostrConnectMessage =
  | ['EVENT', string, NostrEvent]
  | ['CLOSED', string, string]
  | ['EOSE', string];

export interface NostrConnectGroup {
  req(
    filters: unknown,
    opts?: { signal?: AbortSignal },
  ): AsyncIterable<NostrConnectMessage>;
}

/** The two NConnectSigner calls the completion phase makes, in order. */
export interface NostrConnectSigner {
  connect(secret?: string): Promise<string>;
  getPublicKey(): Promise<string>;
}

export type NostrConnectSignerFactory = (args: {
  relayGroup: NostrConnectGroup;
  bunkerPubkey: string;
  clientSigner: NSecSigner;
}) => NostrConnectSigner;

const defaultSignerFactory: NostrConnectSignerFactory = ({
  relayGroup,
  bunkerPubkey,
  clientSigner,
}) =>
  new NConnectSigner({
    // The group satisfies NConnectSigner's relay interface at runtime;
    // the structural types differ only in variance details.
    relay: relayGroup as never,
    pubkey: bunkerPubkey,
    signer: clientSigner,
    timeout: 60_000,
  });

export async function completeNostrConnect(
  params: NostrConnectParams,
  relayGroup: NostrConnectGroup,
  opts: {
    signal?: AbortSignal;
    onStatus?: (status: NostrConnectStatus) => void;
    createSigner?: NostrConnectSignerFactory;
    /** How long to wait for the `connect` ack before continuing anyway. */
    connectAckTimeoutMs?: number;
  } = {},
): Promise<NLoginType> {
  const clientSigner = new NSecSigner(params.clientSecretKey);
  opts.onStatus?.('awaiting-connect');

  const sub = relayGroup.req([{ kinds: [24133], '#p': [params.clientPubkey] }], {
    signal: opts.signal,
  });

  for await (const msg of sub) {
    if (msg[0] === 'CLOSED') {
      throw new Error('Connection closed before remote signer responded');
    }
    if (msg[0] !== 'EVENT') continue;
    const event = msg[2];

    let response: { result?: string; error?: string };
    try {
      const decrypted = await clientSigner.nip44.decrypt(event.pubkey, event.content);
      response = JSON.parse(decrypted) as { result?: string; error?: string };
    } catch {
      // Not for us / undecryptable — keep listening.
      continue;
    }
    if (response.result !== params.secret) continue;

    opts.onStatus?.('getting-public-key');
    const bunkerPubkey = event.pubkey;
    const signer = (opts.createSigner ?? defaultSignerFactory)({
      relayGroup,
      bunkerPubkey,
      clientSigner,
    });

    // Open the RPC session first — but don't depend on its ack. Amber's
    // behavior varies: some versions ack `connect`, others treat the
    // nostrconnect handshake (result === secret) as session establishment
    // and stay silent on `connect` while still answering later RPCs
    // (verified against real relays). Race the ack with a short timer and
    // continue either way.
    const connectAck = signer.connect(params.secret).catch(() => undefined);
    const connectAckTimeout = opts.connectAckTimeoutMs ?? 5_000;
    await Promise.race([
      connectAck,
      new Promise<void>((resolve) => setTimeout(resolve, connectAckTimeout)),
    ]);
    const userPubkey = await signer.getPublicKey();

    return new NLogin('bunker', userPubkey, {
      bunkerPubkey,
      clientNsec: nip19.nsecEncode(params.clientSecretKey),
      relays: params.relays,
    });
  }

  throw new Error('Timeout waiting for remote signer');
}
