import { test, expect } from '@playwright/test';

test('Settings: Server-Sitzungen erneuern posts /logout-all and confirms', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
  });
  let calls = 0;
  await page.route('**/sync/v4/logout-all', async (route) => {
    calls += 1;
    await route.fulfill({ json: { ok: true, dropped: 2 } });
  });
  page.on('dialog', (d) => void d.accept());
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

  await page.getByRole('button', { name: /Settings|Einstellungen/ }).click();
  await page.getByText(/^Geräte$|^Devices$/).first().click();
  const btn = page.getByTestId('logout-all');
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await expect.poll(() => calls).toBe(1);
});
