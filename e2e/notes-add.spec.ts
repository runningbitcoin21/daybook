import { test, expect } from '@playwright/test';

test('notes: + creates a new note and opens editor', async ({ page }) => {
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
  const plus = page.getByRole('button', { name: /Neue Notiz|New note/ });
  await expect(plus).toBeVisible();
  await plus.click();
  // editor opens: title input or contenteditable visible
  await expect(page.locator('[contenteditable=true], input[placeholder*="Titel"], input[placeholder*="Title"]').first()).toBeVisible({ timeout: 5000 });
  const title = page.getByRole('textbox', { name: /Title|Titel/ });
  await title.fill('Hello');
  await expect(title).toHaveValue('Hello');
});
