// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { servedBundleName } from './updateCheck';

afterEach(() => vi.restoreAllMocks());

describe('servedBundleName', () => {
  it('queries the Next index under /next/', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => '<script src="/next/assets/index-NEXT123.js"></script>' });
    vi.stubGlobal('fetch', fetchMock);
    const name = await servedBundleName('/next/');
    expect(fetchMock.mock.calls[0][0]).toMatch(/^\/next\/\?upcheck=/);
    expect(name).toBe('index-NEXT123.js');
  });
});
