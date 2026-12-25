import { test, expect } from '@playwright/test';

test('backup: create encrypted backup, preview, restore replaces state', async ({ page }) => {
  const pass = `e2e-backup-${Date.now()}`;
  const blobs = new Map<string, Uint8Array>();
  await page.route('https://blossom.primal.net/**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() === 'PUT' && u.pathname === '/upload') {
      const body = new Uint8Array(req.postDataBuffer() ?? []);
      const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', body as unknown as BufferSource));
      const sha = [...dig].map((b) => b.toString(16).padStart(2, '0')).join('');
      blobs.set(sha, body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: `https://blossom.primal.net/${sha}`, sha256: sha, size: body.length }),
      });
      return;
    }
    if (req.method() === 'GET' && u.pathname.length > 1) {
      const b = blobs.get(u.pathname.slice(1));
      if (!b) { await route.fulfill({ status: 404, body: 'not found' }); return; }
      await route.fulfill({ status: 200, contentType: 'application/octet-stream', body: (globalThis as unknown as { Buffer: { from(u: Uint8Array): unknown } }).Buffer.from(b) as never });
      return;
    }
    await route.fulfill({ status: 200, body: '{}' });
  });

  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
  });
  await page.goto('/');
  await page.locator('input[type=password]').fill(pass);
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  const ob = page.locator('[role=dialog]');
  await expect(ob).toBeVisible({ timeout: 20_000 });
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('textbox').first().fill('E2E');
  await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(ob).toBeHidden({ timeout: 10_000 });

  // create a note AFTER the backup, so replace-restore must remove it
  await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click();
  await page.getByRole('button', { name: /Neue Notiz|New note/ }).click();
  await page.getByRole('textbox', { name: /Title|Titel/ }).fill('After backup');
  await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click();

  // backup now
  await page.getByRole('button', { name: /^Settings$/ }).click();
  await page.getByRole('button', { name: /^Backup/ }).click();
  await expect(page.getByText('Backup history', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByLabel('Backup list').locator('li')).toHaveCount(1, { timeout: 15_000 });
  expect(blobs.size).toBeGreaterThanOrEqual(1);
  const first = [...blobs.values()][0];
  expect(new TextDecoder().decode(first.slice(0, 4))).toBe('DBB1');
  expect(new TextDecoder().decode(first)).not.toContain('After backup');

  // restore dialog preview + replace
  await page.getByLabel('Backup list').locator('li').first().getByRole('button').click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText(/Notes/);
  await dlg.getByRole('button', { name: 'Replace', exact: true }).click();
  await page.waitForTimeout(3000);
  const pw = page.locator('input[type=password]');
  if (await pw.isVisible().catch(() => false)) {
    await pw.fill(pass);
    await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  }
  await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click({ timeout: 15_000 });
  await expect(page.getByText('After backup')).toHaveCount(0, { timeout: 10_000 });
});
