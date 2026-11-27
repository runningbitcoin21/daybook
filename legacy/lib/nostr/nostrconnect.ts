import { NSecSigner, type NostrEvent } from '@nostrify/nostrify';
import {
  NLogin,
  type NLoginType,
  type NostrConnectParams,
  type NostrConnectStatus,
} from '@nostrify/react/login';
import * as nip19 from 'nostr-tools/nip19';

/**
 * Client-side NIP-46 "nostrconnect" handshake, replacing
 * `NLogin.fromNostrConnect` from @nostrify/react. Two fixes over upstream:
 *
 * 1. The mandatory `connect` RPC is sent before `get_public_key`. Upstream
 *    skips it; strict signers ignore RPCs until the session is open.
 * 2. RPC requests are RETRIED until answered. Amber mints a fresh bunker
 *    key per connection and registers its kind-24133 listener around the
 *    approval (older versions up to 30 s later, via a refresh timer). Kind
 *    24133 is ephemeral — relays do not store it — so a request published
 *    before the listener exists is lost forever. Upstream publishes each
 *    request exactly once and hangs; we republish every few seconds until
 *    the signer answers. Verified against Amber's source
 *    (NotificationSubscription.kt / BunkerRequestUtils.kt).
 *
 * The relay group is injectable so tests can observe the wire behavior
 * without a live relay.
 */

export type NostrConnectMessage =
  | ['EVENT', string, NostrEvent]
  | ['CLOSED', string, string]
  | ['EOSE', string];

/** Minimal surface of a nostrify relay group we rely on. */
export interface NostrConnectGroup {
  req(
    filters: unknown,
    opts?: { signal?: AbortSignal },
  ): AsyncIterable<NostrConnectMessage>;
  event(event: NostrEvent, opts?: { signal?: AbortSignal }): Promise<void>;
}

interface RpcResponse {
  id?: string;
  result?: string;
  error?: string;
}

export async function completeNostrConnect(
  params: NostrConnectParams,
  relayGroup: NostrConnectGroup,
  opts: {
    signal?: AbortSignal;
    onStatus?: (status: NostrConnectStatus) => void;
    /** Diagnostics: one call per handshake step (POSTed to the server). */
    onDebug?: (info: Record<string, unknown>) => void;
    /** How long to wait for a `connect` ack before moving on (it is optional). */
    connectTimeoutMs?: number;
    /** How long to wait for `get_public_key` before giving up. */
    getPublicKeyTimeoutMs?: number;
    /** How often unanswered RPC requests are republished. */
    rpcRetryMs?: number;
  } = {},
): Promise<NLoginType> {
  const {
    connectTimeoutMs = 3_000,
    // Amber does NOT auto-answer get_public_key — the user must approve the
    // request inside Amber, which takes a few taps. Give them 5 minutes.
    getPublicKeyTimeoutMs = 300_000,
    rpcRetryMs = 4_000,
  } = opts;
  const debug = (info: Record<string, unknown>) => {
    try {
      opts.onDebug?.(info);
    } catch {
      // diagnostics must never break the handshake
    }
  };
  const clientSigner = new NSecSigner(params.clientSecretKey);
  const clientPubkey = params.clientPubkey;
  opts.onStatus?.('awaiting-connect');

  const sub = relayGroup.req([{ kinds: [24133], '#p': [clientPubkey] }], {
    signal: opts.signal,
  });

  let bunkerPubkey: string | null = null;
  for await (const msg of sub) {
    if (msg[0] === 'CLOSED') {
      throw new Error('Connection closed before remote signer responded');
    }
    if (msg[0] !== 'EVENT') continue;
    const event = msg[2];

    let response: RpcResponse;
    try {
      const decrypted = await clientSigner.nip44.decrypt(event.pubkey, event.content);
      response = JSON.parse(decrypted) as RpcResponse;
    } catch {
      // Not for us / undecryptable — keep listening.
      debug({ step: 'handshake-undecryptable', author: event.pubkey.slice(0, 8) });
      continue;
    }
    debug({
      step: 'handshake-event',
      author: event.pubkey.slice(0, 8),
      secretMatch: response.result === params.secret,
    });
    if (response.result !== params.secret) continue;

    bunkerPubkey = event.pubkey;
    break;
  }
  if (!bunkerPubkey) {
    throw new Error('Timeout waiting for remote signer');
  }
  debug({ step: 'session-open', bunker: bunkerPubkey.slice(0, 8) });

  opts.onStatus?.('getting-public-key');

  // One long-lived subscription for all RPC responses of this session.
  const waiters = new Map<string, (res: RpcResponse) => void>();
  const responseStream = relayGroup.req(
    [{ kinds: [24133], authors: [bunkerPubkey], '#p': [clientPubkey] }],
    { signal: opts.signal },
  );
  void (async () => {
    for await (const msg of responseStream) {
      if (msg[0] === 'CLOSED') break;
      if (msg[0] !== 'EVENT') continue;
      const event = msg[2];
      if (event.pubkey !== bunkerPubkey) continue;
      let res: RpcResponse;
      try {
        res = JSON.parse(
          await clientSigner.nip44.decrypt(event.pubkey, event.content),
        ) as RpcResponse;
      } catch {
        debug({ step: 'rpc-undecryptable', author: event.pubkey.slice(0, 8) });
        continue;
      }
      debug({
        step: 'rpc-response-event',
        author: event.pubkey.slice(0, 8),
        id: (res.id ?? '').slice(0, 8),
        hasResult: res.result !== undefined,
        error: res.error ?? null,
      });
      if (!res.id) continue;
      const waiter = waiters.get(res.id);
      if (waiter) {
        waiters.delete(res.id);
        waiter(res);
      }
    }
  })();

  const rpc = (method: string, rpcParams: string[], timeoutMs: number): Promise<RpcResponse> =>
    new Promise<RpcResponse>((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      waiters.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });

      // Publish, and keep republishing until answered — kind 24133 is
      // ephemeral, so a single publish races the signer's listener.
      let attempt = 0;
      const publishOnce = async () => {
        attempt += 1;
        const event = await clientSigner.signEvent({
          kind: 24133,
          content: await clientSigner.nip44.encrypt(
            bunkerPubkey,
            JSON.stringify({ id, method, params: rpcParams }),
          ),
          created_at: Math.floor(Date.now() / 1000),
          tags: [['p', bunkerPubkey]],
        });
        debug({ step: 'rpc-publish', method, attempt, id: id.slice(0, 8) });
        await relayGroup.event(event).catch((e) =>
          debug({ step: 'rpc-publish-error', method, message: String(e).slice(0, 120) }),
        );
      };
      void (async () => {
        while (waiters.has(id)) {
          await publishOnce();
          await new Promise((r) => setTimeout(r, rpcRetryMs));
        }
      })();
    });

  // Open the session. The ack is optional: some signers ack, others treat
  // the nostrconnect handshake as session establishment and stay silent.
  try {
    const ack = await rpc('connect', [params.secret], connectTimeoutMs);
    debug({ step: 'connect-acked', result: (ack.result ?? '').slice(0, 12) });
  } catch {
    debug({ step: 'connect-no-ack' });
  }

  const keyResponse = await rpc('get_public_key', [], getPublicKeyTimeoutMs);
  if (keyResponse.error) {
    debug({ step: 'login-error', error: keyResponse.error.slice(0, 80) });
    throw new Error(`Remote signer error: ${keyResponse.error}`);
  }
  const userPubkey = keyResponse.result ?? '';
  if (!/^[0-9a-f]{64}$/.test(userPubkey)) {
    debug({ step: 'login-error', error: 'invalid pubkey shape' });
    throw new Error('Remote signer returned an invalid public key');
  }
  debug({ step: 'login-complete', user: userPubkey.slice(0, 8) });

  return new NLogin('bunker', userPubkey, {
    bunkerPubkey,
    clientNsec: nip19.nsecEncode(params.clientSecretKey),
    relays: params.relays,
  });
}
