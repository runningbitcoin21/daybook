import { test, expect } from '@playwright/test';
import { newDevice, startRelay } from './relay-lib';

// Offline -> online: eine offline angelegte Notiz bleibt in der Outbox und
// wird nach dem Reconnect in der nächsten Runde zum Relay geschoben.
test('offline -> online: queued note is pushed after reconnect', async ({ browser }) => {
  test.setTimeout(90_000);
  const relay = await startRelay();
  try {
    const page = await newDevice(browser, relay.url, 'offline-pass-2026!', 'Off');
    const pub = await page.evaluate(() => localStorage.getItem('daybook5:activePub') ?? '');
    await expect.poll(() => relay.hasKindFrom(pub, 30300), { timeout: 30_000 }).toBe(true);

    await page.context().setOffline(true);
    await page.getByRole('button', { name: /^(Notizen|Notes)$/ }).click();
    await page.getByRole('button', { name: /Neue Notiz|New note/ }).click();
    await page.getByRole('textbox', { name: /Titel|Title/ }).fill('Offline-Notiz');
    // note lands in the local v5 store (kind 30303 = note) while offline
    await expect.poll(async () => page.evaluate(async () => {
      const n = await new Promise<number>((res) => {
        const r = indexedDB.open('daybook5-nostr');
        r.onsuccess = () => {
          const d = r.result;
          const t = d.transaction('items').objectStore('items').getAllKeys();
          t.onsuccess = () => { d.close(); res((t.result as string[]).filter((k) => String(k).startsWith('note:')).length); };
        };
      });
      return n;
    }), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    expect(relay.hasKindFrom(pub, 30303)).toBe(false);

    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => relay.hasKindFrom(pub, 30303), { timeout: 30_000 }).toBe(true);
  } finally {
    await relay.close();
  }
});
