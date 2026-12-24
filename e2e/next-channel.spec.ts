import { test, expect } from '@playwright/test';

test('next channel under /next/ shows badge + reload', async ({ page }) => {
  await page.goto('/next/');
  await expect(page).toHaveTitle(/^Next · /);
  const badge = page.getByRole('button', { name: /NEXT/ });
  await expect(badge).toBeVisible({ timeout: 10_000 });
  await expect(badge).toContainText(/NEXT [A-Za-z0-9_-]{4,}/, { timeout: 10_000 });
  await expect(page.getByText('One passphrase protects all data')).toBeVisible();
  await badge.click();
  await expect(page).toHaveTitle(/^Next · /);
});
