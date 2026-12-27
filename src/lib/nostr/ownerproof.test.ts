import { describe, expect, it } from 'vitest';
import { generateSecretKey, type Event as NostrEvent } from 'nostr-tools';
import { LocalSigner } from './signer';
import { pullOwnerProofs, publishOwnerProofIfChanged, ownerProofD, type Ctx } from './sync6';
import { CalendarKeyring, buildSharePayload, createCalendarKey } from './sharing';

function memStore() {
  const meta = new Map<string, unknown>();
  return {
    meta,
    async getMeta<T>(k: string) { return meta.get(k) as T | undefined; },
    async setMeta(k: string, v: unknown) { meta.set(k, v); },
    async get() { return null; },
  };
}
function clientFor(evs: NostrEvent[] = []) {
  const sent: NostrEvent[] = [];
  return {
    sent,
    client: {
      async queryFast() { return evs; },
      async publishFast(ev: NostrEvent) { sent.push(ev); return [{ relay: 'wss://r', ok: true }]; },
    } as never,
  };
}

describe('F08 owner ACL proof', () => {
  it('publishes + pins the owner proof, ignores foreign proofs', async () => {
    const sk = generateSecretKey();
    const ownerSigner = new LocalSigner(sk);
    const ownerPub = await ownerSigner.getPublicKey();
    const kr = new CalendarKeyring();
    kr.add(buildSharePayload({ cal: 'c1', epoch: 0, key: createCalendarKey(), role: 'write' }));
    const store = memStore();
    const ctx = { store, keyring: kr, signer: ownerSigner, now: () => 1000 } as unknown as Ctx;
    const { client, sent } = clientFor();
    expect(await publishOwnerProofIfChanged(ctx, ownerPub, 'c1', { members: ['m1'], revoked: [] }, client, ['wss://r'])).toBe(true);
    expect(sent.length).toBe(1);
    expect(sent[0].kind).toBe(30310);
    expect(sent[0].tags.some((t) => t[0] === 'd' && t[1] === ownerProofD('c1'))).toBe(true);

    // a member (different key) tries to present its own proof with owner=foreignPub -> verifyEvent/pubkey mismatch
    const otherSigner = new LocalSigner(generateSecretKey());
    const otherPub = await otherSigner.getPublicKey();
    const forged = await otherSigner.signEvent({ kind: 30310, created_at: 1001, tags: [['d', ownerProofD('c1')], ['c', 'c1']], content: JSON.stringify({ v: 6, cal: 'c1', epoch: 1, keyhash: 'x', owner: ownerPub, members: [], revoked: [], ts: 1001 }) });
    const { client: c2 } = clientFor([...sent, forged]);
    const proofs = await pullOwnerProofs(ctx, ownerPub, ['c1'], c2, ['wss://r']);
    expect(proofs.get('c1')?.owner).toBe(ownerPub);
    expect(proofs.get('c1')?.epoch).toBe(0);
    const pins = store.meta.get(`v6:ownerPin:${ownerPub}`) as Record<string, string>;
    expect(pins.c1).toBe(ownerPub);
    void otherPub;
  });

  it('fires self-revoked callback from pinned owner proof', async () => {
    const owner = new LocalSigner(generateSecretKey());
    const member = new LocalSigner(generateSecretKey());
    const ownerPub = await owner.getPublicKey();
    const memberPub = await member.getPublicKey();
    const kr = new CalendarKeyring();
    kr.add(buildSharePayload({ cal: 'c1', epoch: 0, key: createCalendarKey(), role: 'read' }));
    const store = memStore();
    const ctx = { store, keyring: kr, signer: member, now: () => 1000 } as unknown as Ctx;
    const ev = await owner.signEvent({ kind: 30310, created_at: 1000, tags: [['d', ownerProofD('c1')], ['c', 'c1']], content: JSON.stringify({ v: 6, cal: 'c1', epoch: 1, keyhash: 'h', owner: ownerPub, members: [], revoked: [memberPub], ts: 1000 }) });
    const { client } = clientFor([ev]);
    let revoked = 0;
    await pullOwnerProofs(ctx, memberPub, ['c1'], client, ['wss://r'], () => { revoked += 1; });
    expect(revoked).toBe(1);
  });
});
