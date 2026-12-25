# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: smoke.spec.ts >> fresh EN user: unlock -> onboarding -> first calendar -> settings
- Location: e2e/smoke.spec.ts:3:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByTestId('settings-status')
Expected: visible
Timeout: 10000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByTestId('settings-status') with timeout 10000ms
  - waiting for getByTestId('settings-status')

```

```yaml
- banner:
  - heading "Daybook" [level=1]
  - button "Support"
  - button "Lock"
  - button "Settings" [pressed]
- main:
  - heading "Settings" [level=1]
  - paragraph: Appearance, language, data and security
  - navigation "Settings categories":
    - button "Appearance Dark · English"
    - button "Calendar & Tasks Monday · hidden"
    - button "Reminders off"
    - button "Sync & data offline"
    - button "Security & devices None stored."
    - button "About Daybook 0.11.0"
- navigation "Main navigation":
  - button "Calendar"
  - button "Tasks"
  - button "Notes"
  - button "Habits"
  - button "Contacts"
- region "Notifications (F8)":
  - list
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test('fresh EN user: unlock -> onboarding -> first calendar -> settings', async ({ page }) => {
  4  |   await page.addInitScript(() => {
  5  |     localStorage.setItem('daybook4:lang', 'en');
  6  |     localStorage.setItem('daybook5:paused', '1'); // offline smoke: no relay traffic
  7  |   });
  8  |   await page.goto('/');
  9  |   await page.locator('input[type=password]').fill('e2e-pass-2026!');
  10 |   await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  11 | 
  12 |   const dialog = page.locator('[role=dialog]');
  13 |   await expect(dialog).toBeVisible({ timeout: 20_000 });
  14 |   await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  15 |   await expect(dialog.getByText(/sync address/i)).toBeVisible();
  16 |   await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  17 |   await expect(dialog.locator('input').first()).toBeVisible();
  18 |   await dialog.getByRole('textbox').first().fill('E2E');
  19 |   await dialog.getByRole('button', { name: /Create|Anlegen/ }).click();
  20 |   await expect(dialog).toBeHidden({ timeout: 10_000 });
  21 | 
  22 |   const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  23 |   expect(sw).toBeLessThanOrEqual(412);
  24 | 
  25 |   await page.getByRole('button', { name: 'Settings' }).click();
> 26 |   await expect(page.getByTestId('settings-status')).toBeVisible({ timeout: 10_000 });
     |                                                     ^ Error: expect(locator).toBeVisible() failed
  27 |   const body = await page.locator('body').innerText();
  28 |   expect(body).not.toMatch(/Einstellungen|Erweitert|Teilen|Speichern|Darstellung|Synchronisation/);
  29 |   await page.getByRole('button', { name: /^Server/ }).click();
  30 |   await expect(page.getByLabel('Relay list')).toBeVisible();
  31 |   await page.getByTestId('settings-back').click();
  32 |   await page.getByTestId('settings-status').click();
  33 |   await expect(page.getByTestId('signer-chip')).toBeVisible();
  34 | });
  35 | 
```