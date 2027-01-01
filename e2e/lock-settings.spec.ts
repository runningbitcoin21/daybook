import { test, expect } from '@playwright/test';

test('lock moved to Settings bottom with confirm dialog', async ({ page }) => {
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

  // header no longer has its own Lock button
  await expect(page.getByRole('button', { name: 'Lock', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: /Settings|Einstellungen/ }).click();
  const lockRow = page.getByTestId('lock-row');
  await lockRow.scrollIntoViewIfNeeded();
  await lockRow.getByRole('switch').click();
  const dlg = page.locator('[role=dialog]');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText(/Log out\?|Abmelden\?/);
  await dlg.getByRole('button', { name: /Cancel|Abbrechen/ }).click();
  await expect(dlg).toBeHidden();

  await lockRow.getByRole('switch').click();
  await page.locator('[role=dialog]').getByRole('button', { name: /^Log out$|^Abmelden$/ }).click();
  await expect(page.locator('input[type=password]')).toBeVisible({ timeout: 5000 });
});
