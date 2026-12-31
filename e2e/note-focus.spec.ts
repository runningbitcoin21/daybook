import { test, expect } from '@playwright/test';

test('notes: focus view opens fullscreen column with larger type, width toggle, Esc exits', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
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

  await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click();
  await page.getByRole('button', { name: /Neue Notiz|New note/ }).click();
  const editor = page.locator('.rn-input');
  await expect(editor).toBeVisible({ timeout: 5000 });
  await editor.click();
  await page.keyboard.type('Focus line');

  const focusBtn = page.getByRole('button', { name: /Fokus-Ansicht|Focus view/ });
  await focusBtn.click();
  const overlay = page.getByTestId('note-focus');
  await expect(overlay).toBeVisible();
  const fs = await editor.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(fs).toBeGreaterThanOrEqual(18);
  const title = page.getByRole('textbox', { name: /Title|Titel/ });
  const [tb, eb] = await Promise.all([title.boundingBox(), editor.boundingBox()]);
  expect(tb && eb ? Math.abs(tb.x - eb.x) : 999).toBeLessThan(3);
  expect(await editor.evaluate((el) => getComputedStyle(el).textAlign)).toMatch(/^(left|start)$/);
  const w1 = await overlay.evaluate((el) => getComputedStyle(el).getPropertyValue('--note-focus-w').trim());
  await page.getByRole('button', { name: /Fokus-Breite|Focus width/ }).click();
  const w2 = await overlay.evaluate((el) => getComputedStyle(el).getPropertyValue('--note-focus-w').trim());
  expect(w2).not.toBe(w1);
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
});
