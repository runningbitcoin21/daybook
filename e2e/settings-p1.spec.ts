import { test, expect } from '@playwright/test';

test('settings P1: status header, sync master, relay list, identity card', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
  });
  await page.goto('/');
  await page.locator('input[type=password]').fill('e2e-pass-2026!');
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  const ob = page.locator('[role=dialog]');
  await expect(ob).toBeVisible({ timeout: 20_000 });
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('textbox').first().fill('E2E');
  await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(ob).toBeHidden({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Settings' }).click();
  const status = page.getByTestId('settings-status');
  await expect(status).toBeVisible();
  await expect(status).toContainText(/Servers|Relays/);

  // root: sync switch + server drill
  const syncSwitch = page.getByRole('switch', { name: /^(Sync|Synchronisation)$/ });
  await expect(syncSwitch).toBeVisible();
  const beforeState = await syncSwitch.getAttribute('aria-checked');
  await syncSwitch.click();
  await expect(syncSwitch).toHaveAttribute('aria-checked', beforeState === 'true' ? 'false' : 'true');
  await syncSwitch.click();
  await expect(syncSwitch).toHaveAttribute('aria-checked', beforeState ?? 'true');

  await page.getByRole('button', { name: /^Server/ }).click();
  const list = page.getByLabel('Relay list');
  await expect(list).toBeVisible();
  const before = await list.locator('li').count();

  await page.getByTestId('server-add').click();
  await page.getByLabel('New server').fill('wss://relay.example.test');
  await page.getByRole('dialog').getByRole('button', { name: /^(Add|Hinzufügen)$/ }).click();
  await expect(list.locator('li')).toHaveCount(before + 1);
  await expect(list).toContainText('relay.example.test');

  await page.getByRole('button', { name: /(Remove server|Server entfernen): wss:\/\/relay\.example\.test/ }).click();
  await expect(list.locator('li')).toHaveCount(before);

  // back -> identity page
  await page.getByTestId('settings-back').click();
  await page.getByRole('button', { name: /Konto & Schlüssel|Account & keys/ }).click();
  await expect(page.getByText(/Identity|Identität/).first()).toBeVisible();
  await expect(page.getByTestId('signer-chip')).toHaveText(/Passphrase/);
});
