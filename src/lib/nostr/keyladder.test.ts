import { describe, expect, it } from 'vitest';
import { createCalendarKey, encryptWithKey } from './sharing';
import { parseKeyringList } from './bootstrap';
import { ItemRepo } from './repo';
import type { ItemRow } from './dexie';

describe('key ladder + keyring persistence', () => {
  it('round-trips alts, name, color through parseKeyringList', () => {
    const k1 = createCalendarKey();
    const k2 = createCalendarKey();
    const kr = parseKeyringList(JSON.stringify([{ v: 5, cal: 'c1', epoch: 0, key: k1, role: 'write', alts: [k2], name: 'Family', color: '#abc' }]));
    const p = kr.all().find((x) => x.cal === 'c1')!;
    expect(p.alts).toEqual([k2]);
    expect(p.name).toBe('Family');
    expect(p.color).toBe('#abc');
    expect(kr.keysFor('c1', 0)).toEqual([k1, k2]);
    expect(kr.label('c1').name).toBe('Family');
  });

  it('ItemRepo.read falls back to the account master key for old rows', () => {
    const calKey = createCalendarKey();
    const master = createCalendarKey();
    const content = encryptWithKey(master, JSON.stringify({ title: 'alt', rev: 1 }));
    const repo = new ItemRepo({
      store: {} as never, outbox: undefined, signer: {} as never,
      keyring: parseKeyringList(JSON.stringify([{ v: 5, cal: 'c1', epoch: 0, key: calKey, role: 'write' }])),
      masterKey: { key: master, epoch: 0 }, relays: [],
    });
    const row = { type: 'event', id: 'e1', d: 'event:e1', cal: 'c1', epoch: 0, rev: 1, content, encrypted: true, deleted: false, body: null } as unknown as ItemRow;
    expect(repo.read(row)).toMatchObject({ title: 'alt' });
  });
});
