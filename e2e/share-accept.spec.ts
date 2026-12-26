import { test, expect } from '@playwright/test';
import { newDevice, startRelay } from './relay-lib';

// Zwei Browser-Kontexte teilen einen Kalender über einen lokalen Mini-Relay:
// A erzeugt den DB5-Code, B löst ihn ein und zieht die Kalenderzeile in einer echten Runde.
test('two browser contexts: share calendar by code, guest accepts and pulls it', async ({ browser }) => {
  test.setTimeout(90_000);
  const relay = await startRelay();
  try {
    const owner = await newDevice(browser, relay.url, 'owner-pass-2026!', 'Geteilt');
    await owner.getByRole('button', { name: /Kalender, Import und Export/ }).click();
    await owner.getByRole('button', { name: 'Kalender Geteilt teilen' }).click();
    const share = owner.getByRole('dialog', { name: /Teilen · Geteilt/ });
    await expect(share).toBeVisible({ timeout: 10_000 });
    await share.getByRole('button', { name: 'Einladungscode erzeugen' }).click();
    const codeEl = share.getByText(/^DB5-/).first();
    await expect(codeEl).toBeVisible({ timeout: 15_000 });
    const code = (await codeEl.innerText()).trim();
    expect(code).toMatch(/^DB5-/);

    // owner's calendar row (30300) must be on the relay before the guest pulls
    const ownerPub = await owner.evaluate(() => localStorage.getItem('daybook5:activePub') ?? '');
    expect(ownerPub).toHaveLength(64);
    await expect.poll(() => relay.hasKindFrom(ownerPub, 30300), { timeout: 30_000 }).toBe(true);

    // guest: own account -> Settings > Teilen > Code einlösen
    const guest = await newDevice(browser, relay.url, 'guest-pass-2026!', 'Gast');
    await guest.getByRole('button', { name: 'Einstellungen' }).click();
    await guest.getByRole('button', { name: /^Teilen/ }).click();
    await guest.getByTestId('join-open').click();
    await guest.getByLabel('Einladungscode').fill(code);
    await guest.getByRole('button', { name: 'Beitreten' }).click();
    await expect(guest.getByLabel('Einladungscode')).toBeHidden({ timeout: 15_000 });

    // the guest's real round pulls the owner's calendar row into the v5 store
    await expect.poll(async () => guest.evaluate(async () => {
      const names = await new Promise<string[]>((res) => {
        const r = indexedDB.open('daybook5-nostr');
        r.onsuccess = () => {
          const d = r.result;
          const t = d.transaction('items').objectStore('items').getAll();
          t.onsuccess = () => {
            const all = t.result as { type: string; body?: { name?: string } | null }[];
            d.close();
            res(all.filter((x) => x.type === 'calendar' && x.body?.name).map((x) => String(x.body?.name)));
          };
        };
      });
      return names.join('|');
    }), { timeout: 30_000 }).toContain('Geteilt');
  } finally {
    await relay.close();
  }
});
