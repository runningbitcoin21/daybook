import { test, expect } from '@playwright/test';

test('deleted calendar stays gone after reload (graveyard, no keyring resurrect)', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('daybook4:lang')) localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
  });
  await page.goto('/');
  await page.locator('input[type=password]').fill('e2e-pass-2026!');
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await dialog.getByRole('textbox').first().fill('E2E');
  await dialog.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });

  await page.getByRole('button', { name: /Kalender, Import und Export|Calendars?, import and export/ }).click();
  const sheet = page.getByRole('dialog', { name: /Kalender|Calendar/ });
  await expect(sheet.getByTestId('calendar-row')).toHaveCount(1);
  await sheet.getByLabel(/Kalender E2E bearbeiten|Edit Kalender E2E/).click();
  const edit = page.getByRole('dialog', { name: /Edit|Bearbeiten/ }).last();
  await edit.getByRole('button', { name: /^(Löschen|Delete)$/ }).click();
  await edit.getByTestId('calendar-delete-purge').click();
  await expect(sheet.getByTestId('calendar-row')).toHaveCount(0);

  await expect.poll(async () => page.evaluate(() => localStorage.getItem('daybook5:deletedCals')), { timeout: 5000 }).toBeTruthy();
  const graveyard = await page.evaluate(() => localStorage.getItem('daybook5:deletedCals'));
  expect(Object.keys(JSON.parse(graveyard as string)).length).toBe(1);

  // reload 3x: passphrase screen again each time, calendar must stay gone every time
  for (let round = 1; round <= 3; round += 1) {
    await page.reload();
    const pw = page.locator('input[type=password]');
    if (await pw.isVisible().catch(() => false)) {
      await pw.fill('e2e-pass-2026!');
      await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
    }
    await page.getByRole('button', { name: /Kalender, Import und Export|Calendars?, import and export/ }).click();
    await expect(page.getByTestId('calendar-row')).toHaveCount(0);
    expect(await page.getByLabel(/Kalender E2E bearbeiten|Edit Kalender E2E/).count(), `reload ${round}`).toBe(0);
    // close the calendar sheet again before the next reload
    await page.keyboard.press('Escape');
  }
});
