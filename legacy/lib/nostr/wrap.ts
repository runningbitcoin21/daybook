// NIP-59 gift wrap for calendar invitations.
//
// Three layers, as NIP-59 requires:
//
//   rumor  (kind 14, unsigned)  — our invite JSON, addressed to the recipient
//   seal   (kind 13, signed)    — rumor encrypted to the recipient, signed by
//                                 the inviting person
//   wrap   (kind 1059, signed)  — seal encrypted to the recipient again, signed
//                                 by a throwaway key, `p` = recipient
//
// The two signatures are what make this useful: the seal proves authorship to
// the recipient, while the throwaway wrapper hides author and timing from the
// relays. Neither layer is readable without the recipient's own key, so the
// calendar key never travels in the clear.
//
// The invitation and its ack carry only the essentials: calendar id and name,
// the calendar key, the role. No event data, no names.
import { finalizeEvent, generateSecretKey, nip44, verifyEvent } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { z } from 'zod';
import { withSignerTimeout } from '../signerGuard';
import type { InviteMessage } from '../types';

export const GIFT_WRAP_KIND = 1059;
export const SEAL_KIND = 13;
export const RUMOR_KIND = 14;

/** The part of a signer the wrapping needs. */
export interface WrapSigner {
  getPublicKey?(): Promise<string>;
  nip44: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, payload: string): Promise<string>;
  };
  signEvent(event: {
    kind: number;
    tags: string[][];
    content: string;
    created_at: number;
  }): Promise<NostrEvent>;
}

/** Everything a wrap may carry, validated on the receiving side. */
export const WrappedInviteSchema = z.discriminatedUnion('type', [
  z.object({
    v: z.literal(1),
    type: z.literal('invite'),
    calendarId: z.string().min(1),
    calendarName: z.string().min(1),
    key: z.string().regex(/^[0-9a-f]{64}$/),
    role: z.enum(['read', 'write']),
    // Die Nonce pro Versand (Runde 39): macht jeden Wrap einzigartig, damit
    // der Ablehnungs-Beleg nie die ERNEUTE Einladung blockiert. Optional
    // gelesen: alte Wraps (vor Runde 39) tragen sie nicht.
    sentAt: z.number().optional(),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal('ack'),
    calendarId: z.string().min(1),
    role: z.enum(['read', 'write']),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal('reset'),
    calendarId: z.string().min(1),
    resetAt: z.number(),
  }),
]);

export interface UnwrappedInvite {
  /** Pubkey of the person who sealed it (proven by the seal's signature). */
  sender: string;
  message: InviteMessage;
}

/**
 * NIP-59 asks for timestamps somewhere in the recent past, so a relay cannot
 * order wraps by their arrival.
 */
function pastTimestamp(days = 2): number {
  const now = Math.floor(Date.now() / 1000);
  return now - Math.floor(Math.random() * days * 86_400);
}

/** Builds and signs one gift wrap for `recipient`. */
export async function buildInviteWrap(
  signer: WrapSigner,
  recipient: string,
  message: InviteMessage,
): Promise<NostrEvent> {
  const sender = signer.getPublicKey ? await signer.getPublicKey() : (await signer.signEvent({
    kind: 1,
    tags: [],
    content: '',
    created_at: Math.floor(Date.now() / 1000),
  })).pubkey;

  const rumor = {
    kind: RUMOR_KIND,
    pubkey: sender,
    created_at: pastTimestamp(),
    tags: [['p', recipient]],
    content: JSON.stringify(message),
  };

  const seal = await signer.signEvent({
    kind: SEAL_KIND,
    tags: [],
    // Beide Signer-Schritte hart begrenzt (Runde 39): ein abwesender
    // Bunker-Signer blockt sonst das Teilen für Minuten.
    content: await withSignerTimeout(signer.nip44.encrypt(recipient, JSON.stringify(rumor)), 8_000, 'wrap-encrypt'),
    created_at: pastTimestamp(),
  });

  const ephemeral = generateSecretKey();
  const content = nip44.encrypt(
    JSON.stringify(seal),
    nip44.getConversationKey(ephemeral, recipient),
  );

  return finalizeEvent(
    { kind: GIFT_WRAP_KIND, tags: [['p', recipient]], content, created_at: pastTimestamp() },
    ephemeral,
  );
}

/**
 * Unwraps a gift wrap with the recipient's own signer. Returns null for
 * anything that is not a valid, addressed-to-me wrap with a known payload —
 * callers never have to branch on exceptions.
 */
export async function unwrapWrap(
  signer: WrapSigner,
  ownPubkey: string,
  wrap: NostrEvent,
): Promise<UnwrappedInvite | null> {
  if (wrap.kind !== GIFT_WRAP_KIND) return null;
  if (!wrap.tags.some(([name, value]) => name === 'p' && value === ownPubkey)) return null;
  if (!verifyEvent(wrap)) return null;

  try {
    const sealJson = await signer.nip44.decrypt(wrap.pubkey, wrap.content);
    const seal = JSON.parse(sealJson) as NostrEvent;
    if (seal.kind !== SEAL_KIND) return null;
    if (!seal.sig || !verifyEvent(seal)) return null;

    const rumorJson = await signer.nip44.decrypt(seal.pubkey, seal.content);
    const rumor = JSON.parse(rumorJson) as NostrEvent;
    // NIP-59: the rumor's author must be the sealing key, otherwise a relay (or
    // a re-wrapping third party) could attribute the invite to somebody else.
    if (rumor.pubkey !== seal.pubkey) return null;

    const parsed = WrappedInviteSchema.safeParse(JSON.parse(rumor.content));
    if (!parsed.success) return null;
    return { sender: seal.pubkey, message: parsed.data };
  } catch {
    return null;
  }
}
