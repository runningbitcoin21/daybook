import { SimplePool, nip19 } from 'nostr-tools';
import { getRelays } from './bootstrap';
import { getV5Runtime } from './v5db';

/** Decode npub1… -> 64-hex pubkey, or accept hex directly. */
export function pubkeyOf(address: string): string | null {
  const a = address.trim();
  if (/^[0-9a-f]{64}$/i.test(a)) return a.toLowerCase();
  try {
    const d = nip19.decode(a);
    return d.type === 'npub' ? String(d.data) : null;
  } catch { return null; }
}

/** Resolve NIP-05 (`name@domain`) via /.well-known/nostr.json (CORS required). */
export async function resolveNip05(addr: string): Promise<{ pubkey: string; relays?: string[] } | null> {
  const m = addr.trim().match(/^([a-z0-9._-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i);
  if (!m) return null;
  try {
    const res = await fetch(`https://${m[2]}/.well-known/nostr.json?name=${encodeURIComponent(m[1])}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const j = await res.json() as { names?: Record<string, string>; relays?: Record<string, string[]> };
    const pub = j.names?.[m[1].toLowerCase()] ?? j.names?.[m[1]];
    if (!pub || !/^[0-9a-f]{64}$/i.test(pub)) return null;
    return { pubkey: pub.toLowerCase(), relays: j.relays?.[pub] };
  } catch { return null; }
}

export interface NostrProfile { name?: string; picture?: string; nip05?: string }

/** Best-effort kind-0 profile fetch from the user's relays (req FAST; never throws). */
export async function fetchKind0(pubkey: string, timeoutMs = 3500): Promise<NostrProfile | null> {
  const relays = getRelays();
  if (relays.length === 0) return null;
  const pool = new SimplePool();
  try {
    const ev = await Promise.race([
      pool.get(relays, { kinds: [0], authors: [pubkey], limit: 1 }),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs)),
    ]);
    if (!ev) return null;
    const meta = JSON.parse(ev.content || '{}') as { name?: string; display_name?: string; picture?: string; nip05?: string };
    const picture = typeof meta.picture === 'string' && /^https:\/\//.test(meta.picture) ? meta.picture : undefined;
    return {
      name: (meta.display_name || meta.name || '').trim() || undefined,
      picture,
      nip05: meta.nip05,
    };
  } catch { return null; } finally { try { pool.close(relays); } catch { /* ignore */ } }
}

/** Opt-in: publish a minimal kind-0 profile (name/picture only) from this identity. */
export async function publishMyProfile(name: string, picture?: string): Promise<boolean> {
  const rt = getV5Runtime();
  if (!rt || !name.trim()) return false;
  const relays = getRelays();
  if (relays.length === 0) return false;
  const ev = await rt.cfg.signer.signEvent({
    kind: 0,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify({ name: name.trim(), ...(picture && /^https:\/\//.test(picture) ? { picture } : {}) }),
  });
  const pool = new SimplePool();
  try {
    await Promise.race([
      Promise.allSettled(relays.map((r) => pool.publish([r], ev))),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    return true;
  } catch { return false; } finally { try { pool.close(relays); } catch { /* ignore */ } }
}
