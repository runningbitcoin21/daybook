import { test, expect } from '@playwright/test';

test('next channel under /next/ shows badge + reload', async ({ page }) => {
  await page.goto('/next/');
  await expect(page).toHaveTitle(/^Next · /);
  const badge = page.getByRole('button', { name: /NEXT|Next v/ });
  await expect(badge).toBeVisible({ timeout: 10_000 });
  await expect(badge).toContainText(/Next v0\.\d+\.\d+(-dev\.\d+)?/, { timeout: 10_000 });
  await expect(page.getByText('One passphrase protects all data')).toBeVisible();
  const manifest = await page.locator('link[rel=manifest]').getAttribute('href');
  expect(manifest).toContain('/next/manifest-next.webmanifest');
  const icon = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  expect(icon).toContain('/next/next-icon-180.png');
  await page.waitForTimeout(4000); // no auto-reload loop: same bundle stays
  await expect(page).toHaveTitle(/^Next · /);
  await expect(badge).toBeVisible();
});
