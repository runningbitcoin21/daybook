import { describe, expect, it } from 'vitest';
import { openPayload, sealPayload, trimEntries, type BackupEntry, type BackupPayload } from './container';

const wrap = async (s: string) => `w:${s}`;
const unwrap = async (s: string) => { if (!s.startsWith('w:')) throw new Error('bad'); return s.slice(2); };

function payload(rows = 3): BackupPayload {
  return {
    app: 'daybook', v: 5, exportedAt: '2026-12-25T10:00:00.000Z', reason: 'manual',
    rows: Array.from({ length: rows }, (_, i) => ({ kind: 'events', id: `e${i}`, updatedAt: 1000 + i, data: { title: `Event ${i}`, body: 'x'.repeat(200) } })),
    ls: { 'daybook5:npub': 'npub1test' },
  };
}

describe('backup container', () => {
  it('roundtrips empty and normal payloads', async () => {
    for (const n of [0, 3, 40]) {
      const p = payload(n);
      const bytes = await sealPayload(p, wrap);
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('DBB1');
      const out = await openPayload(bytes, unwrap);
      expect(out.rows.length).toBe(n);
      expect(out.ls['daybook5:npub']).toBe('npub1test');
      expect(out.exportedAt).toBe(p.exportedAt);
    }
  });
  it('rejects tampered ciphertext or wrong key', async () => {
    const bytes = await sealPayload(payload(2), wrap);
    const tampered = bytes.slice();
    tampered[tampered.length - 5] ^= 0xff;
    await expect(openPayload(tampered, unwrap)).rejects.toThrow();
    await expect(openPayload(bytes, async () => 'A'.repeat(44))).rejects.toThrow();
  });
  it('rejects non-daybook bytes', async () => {
    await expect(openPayload(new Uint8Array(64), unwrap)).rejects.toThrow(/Magic/);
  });
  it('trims to 7 daily + 4 weekly + manual', () => {
    const day = 24 * 3600 * 1000;
    const now = Date.UTC(2026, 11, 25, 12);
    const entries: BackupEntry[] = [];
    for (let i = 0; i < 30; i += 1) {
      entries.push({ hash: `h${i}`, url: `u${i}`, size: 100, createdAt: now - i * day, reason: 'auto' });
    }
    entries.push({ hash: 'm1', url: 'u', size: 1, createdAt: now - 40 * day, reason: 'manual' });
    const kept = trimEntries(entries, now);
    expect(kept.length).toBeGreaterThanOrEqual(7);
    expect(kept.length).toBeLessThanOrEqual(14);
    expect(new Set(kept.map((e) => e.hash)).size).toBe(kept.length);
    expect(kept.some((e) => e.hash === 'm1')).toBe(true);
    const days = new Set(kept.filter((e) => e.reason === 'auto').map((e) => new Date(e.createdAt).toISOString().slice(0, 10)));
    expect(days.size).toBeGreaterThanOrEqual(7);
  });
});
