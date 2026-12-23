// Local per-calendar agent key: signs snapshots/chunks/acks so remote signers (Amber/Bunker)
// only see ONE signature per user edit (the item event itself).
import { generateSecretKey } from 'nostr-tools';
import { LocalSigner } from './signer';

const cache = new Map<string, LocalSigner>();

function hex(bytes: Uint8Array): string { return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''); }
function unhex(h: string): Uint8Array { const o = new Uint8Array(h.length / 2); for (let i = 0; i < o.length; i += 1) o[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16); return o; }

function keyName(cal: string): string { return `daybook5:agent:${cal}`; }

export function agentSigner(cal: string): LocalSigner {
  const hit = cache.get(cal);
  if (hit) return hit;
  let sk: Uint8Array | null = null;
  try {
    const raw = localStorage.getItem(keyName(cal));
    if (raw && /^[0-9a-f]{64}$/i.test(raw)) sk = unhex(raw);
  } catch { /* ignore */ }
  if (!sk) {
    sk = generateSecretKey();
    try { localStorage.setItem(keyName(cal), hex(sk)); } catch { /* ignore */ }
  }
  const s = new LocalSigner(sk);
  cache.set(cal, s);
  return s;
}

export async function agentPub(cal: string): Promise<string> { return agentSigner(cal).getPublicKey(); }
export function resetAgentCache(): void { cache.clear(); }
