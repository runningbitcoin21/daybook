# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: settings-p1.spec.ts >> settings P1: status header, sync master, relay list, identity card
- Location: e2e/settings-p1.spec.ts:3:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByTestId('settings-status')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByTestId('settings-status') with timeout 5000ms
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
  3  | test('settings P1: status header, sync master, relay list, identity card', async ({ page }) => {
  4  |   await page.addInitScript(() => {
  5  |     localStorage.setItem('daybook4:lang', 'en');
  6  |     localStorage.setItem('daybook5:paused', '1');
  7  |   });
  8  |   await page.goto('/');
  9  |   await page.locator('input[type=password]').fill('e2e-pass-2026!');
  10 |   await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  11 |   const ob = page.locator('[role=dialog]');
  12 |   await expect(ob).toBeVisible({ timeout: 20_000 });
  13 |   await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  14 |   await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  15 |   await ob.getByRole('textbox').first().fill('E2E');
  16 |   await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  17 |   await expect(ob).toBeHidden({ timeout: 10_000 });
  18 | 
  19 |   await page.getByRole('button', { name: 'Settings' }).click();
  20 |   const status = page.getByTestId('settings-status');
> 21 |   await expect(status).toBeVisible();
     |                        ^ Error: expect(locator).toBeVisible() failed
  22 |   await expect(status).toContainText(/Sync|Synchronisiert|Servers|Relays/);
  23 | 
  24 |   // root: sync switch + server drill
  25 |   const syncSwitch = page.getByRole('switch', { name: /^(Sync|Synchronisation)$/ });
  26 |   await expect(syncSwitch).toBeVisible();
  27 |   const beforeState = await syncSwitch.getAttribute('aria-checked');
  28 |   await syncSwitch.click();
  29 |   await expect(syncSwitch).toHaveAttribute('aria-checked', beforeState === 'true' ? 'false' : 'true');
  30 |   await syncSwitch.click();
  31 |   await expect(syncSwitch).toHaveAttribute('aria-checked', beforeState ?? 'true');
  32 | 
  33 |   await page.getByRole('button', { name: /^Server/ }).click();
  34 |   const list = page.getByLabel('Relay list');
  35 |   await expect(list).toBeVisible();
  36 |   const before = await list.locator('li').count();
  37 | 
  38 |   await page.getByTestId('server-add').click();
  39 |   await page.getByLabel('New server').fill('wss://relay.example.test');
  40 |   await page.getByRole('dialog').getByRole('button', { name: /^(Add|Hinzufügen)$/ }).click();
  41 |   await expect(list.locator('li')).toHaveCount(before + 1);
  42 |   await expect(list).toContainText('relay.example.test');
  43 | 
  44 |   await page.getByRole('button', { name: /(Remove server|Server entfernen): wss:\/\/relay\.example\.test/ }).click();
  45 |   await expect(list.locator('li')).toHaveCount(before);
  46 | 
  47 |   // back -> identity page
  48 |   await page.getByTestId('settings-back').click();
  49 |   await page.getByTestId('settings-status').click();
  50 |   await expect(page.getByText(/Identity|Identität/).first()).toBeVisible();
  51 |   await expect(page.getByTestId('signer-chip')).toHaveText(/Passphrase/);
  52 | });
  53 | 
```