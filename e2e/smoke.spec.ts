import { test, expect } from '@playwright/test';

test('fresh EN user: unlock -> onboarding -> first calendar -> settings', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1'); // offline smoke: no relay traffic
  });
  await page.goto('/');
  await page.locator('input[type=password]').fill('e2e-pass-2026!');
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();

  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await expect(dialog.getByText(/sync address/i)).toBeVisible();
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await expect(dialog.locator('input').first()).toBeVisible();
  await dialog.getByRole('textbox').first().fill('E2E');
  await dialog.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });

  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(sw).toBeLessThanOrEqual(412);

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('settings-status')).toBeVisible({ timeout: 10_000 });
  const body = await page.locator('body').innerText();
  expect(body).not.toMatch(/Einstellungen|Erweitert|Teilen|Speichern|Darstellung|Synchronisation/);
  await page.getByRole('button', { name: /^Server/ }).click();
  await expect(page.getByLabel('Relay list')).toBeVisible();
  await page.getByTestId('settings-back').click();
  await page.getByRole('button', { name: /Account & keys|Konto & Schlüssel/ }).click();
  await expect(page.getByTestId('signer-chip')).toBeVisible();
});
