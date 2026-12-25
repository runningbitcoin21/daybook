# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: backup.spec.ts >> backup: create encrypted backup, preview, restore replaces state
- Location: e2e/backup.spec.ts:3:1

# Error details

```
Test timeout of 45000ms exceeded.
```

```
Error: locator.click: Test timeout of 45000ms exceeded.
Call log:
  - waiting for getByRole('button', { name: /^Backup/ })

```

# Page snapshot

```yaml
- generic [ref=e2]:
  - generic [ref=e3]:
    - generic [ref=e5]:
      - banner [ref=e6]:
        - generic [ref=e7]:
          - heading "Daybook" [level=1] [ref=e12]
          - generic [ref=e13]:
            - generic "Sync paused — this device only" [ref=e14]
            - button "Support" [ref=e16]
            - button "Lock" [ref=e17]
            - button "Settings" [active] [pressed] [ref=e18]
      - main [ref=e19]:
        - generic [ref=e24]:
          - generic [ref=e25]:
            - heading "Settings" [level=1] [ref=e26]
            - paragraph [ref=e27]: Appearance, language, data and security
          - navigation "Settings categories" [ref=e28]:
            - button "Appearance Dark · English" [ref=e29]:
              - generic [ref=e37]:
                - generic [ref=e38]: Appearance
                - generic [ref=e39]: Dark · English
            - button "Calendar & Tasks Monday · hidden" [ref=e42]:
              - generic [ref=e46]:
                - generic [ref=e47]: Calendar & Tasks
                - generic [ref=e48]: Monday · hidden
            - button "Reminders off" [ref=e51]:
              - generic [ref=e56]:
                - generic [ref=e57]: Reminders
                - generic [ref=e58]: "off"
            - button "Sync & data offline" [ref=e61]:
              - generic [ref=e67]:
                - generic [ref=e68]: Sync & data
                - generic [ref=e69]: offline
            - button "Security & devices None stored." [ref=e72]:
              - generic [ref=e77]:
                - generic [ref=e78]: Security & devices
                - generic [ref=e79]: None stored.
            - button "About Daybook 0.11.0" [ref=e82]:
              - generic [ref=e86]:
                - generic [ref=e87]: About Daybook
                - generic [ref=e88]: 0.11.0
    - navigation "Main navigation" [ref=e91]:
      - generic [ref=e92]:
        - button "Calendar" [ref=e93]
        - button "Tasks" [ref=e98]
        - button "Notes" [ref=e104]
        - button "Habits" [ref=e110]
        - button "Contacts" [ref=e115]
  - region "Notifications (F8)":
    - list
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test('backup: create encrypted backup, preview, restore replaces state', async ({ page }) => {
  4  |   const pass = `e2e-backup-${Date.now()}`;
  5  |   const blobs = new Map<string, Uint8Array>();
  6  |   await page.route('https://blossom.primal.net/**', async (route) => {
  7  |     const req = route.request();
  8  |     const u = new URL(req.url());
  9  |     if (req.method() === 'PUT' && u.pathname === '/upload') {
  10 |       const body = new Uint8Array(req.postDataBuffer() ?? []);
  11 |       const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', body as unknown as BufferSource));
  12 |       const sha = [...dig].map((b) => b.toString(16).padStart(2, '0')).join('');
  13 |       blobs.set(sha, body);
  14 |       await route.fulfill({
  15 |         status: 200,
  16 |         contentType: 'application/json',
  17 |         body: JSON.stringify({ url: `https://blossom.primal.net/${sha}`, sha256: sha, size: body.length }),
  18 |       });
  19 |       return;
  20 |     }
  21 |     if (req.method() === 'GET' && u.pathname.length > 1) {
  22 |       const b = blobs.get(u.pathname.slice(1));
  23 |       if (!b) { await route.fulfill({ status: 404, body: 'not found' }); return; }
  24 |       await route.fulfill({ status: 200, contentType: 'application/octet-stream', body: (globalThis as unknown as { Buffer: { from(u: Uint8Array): unknown } }).Buffer.from(b) as never });
  25 |       return;
  26 |     }
  27 |     await route.fulfill({ status: 200, body: '{}' });
  28 |   });
  29 | 
  30 |   await page.addInitScript(() => {
  31 |     localStorage.setItem('daybook4:lang', 'en');
  32 |     localStorage.setItem('daybook5:paused', '1');
  33 |   });
  34 |   await page.goto('/');
  35 |   await page.locator('input[type=password]').fill(pass);
  36 |   await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  37 |   const ob = page.locator('[role=dialog]');
  38 |   await expect(ob).toBeVisible({ timeout: 20_000 });
  39 |   await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  40 |   await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  41 |   await ob.getByRole('textbox').first().fill('E2E');
  42 |   await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  43 |   await expect(ob).toBeHidden({ timeout: 10_000 });
  44 | 
  45 |   // create a note AFTER the backup, so replace-restore must remove it
  46 |   await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click();
  47 |   await page.getByRole('button', { name: /Neue Notiz|New note/ }).click();
  48 |   await page.getByRole('textbox', { name: /Title|Titel/ }).fill('After backup');
  49 |   await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click();
  50 | 
  51 |   // backup now
  52 |   await page.getByRole('button', { name: /^Settings$/ }).click();
> 53 |   await page.getByRole('button', { name: /^Backup/ }).click();
     |                                                       ^ Error: locator.click: Test timeout of 45000ms exceeded.
  54 |   await expect(page.getByText('Backup', { exact: true }).first()).toBeVisible();
  55 |   await page.getByRole('button', { name: 'Back up now' }).click();
  56 |   await expect(page.getByLabel('Backup list').locator('li')).toHaveCount(1, { timeout: 15_000 });
  57 |   expect(blobs.size).toBeGreaterThanOrEqual(1);
  58 |   const first = [...blobs.values()][0];
  59 |   expect(new TextDecoder().decode(first.slice(0, 4))).toBe('DBB1');
  60 |   expect(new TextDecoder().decode(first)).not.toContain('After backup');
  61 | 
  62 |   // restore dialog preview + replace
  63 |   await page.getByLabel('Backup list').locator('li').first().getByRole('button').click();
  64 |   const dlg = page.getByRole('dialog');
  65 |   await expect(dlg).toBeVisible();
  66 |   await expect(dlg).toContainText(/Notes/);
  67 |   await dlg.getByRole('button', { name: 'Replace', exact: true }).click();
  68 |   await page.waitForTimeout(3000);
  69 |   const pw = page.locator('input[type=password]');
  70 |   if (await pw.isVisible().catch(() => false)) {
  71 |     await pw.fill(pass);
  72 |     await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  73 |   }
  74 |   await page.getByRole('button', { name: /^(Notes|Notizen)$/ }).click({ timeout: 15_000 });
  75 |   await expect(page.getByText('After backup')).toHaveCount(0, { timeout: 10_000 });
  76 | });
  77 | 
```