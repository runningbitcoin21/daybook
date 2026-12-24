# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: next-channel.spec.ts >> next channel under /next/ shows badge + reload
- Location: e2e/next-channel.spec.ts:3:1

# Error details

```
Error: expect(locator).toContainText(expected) failed

Locator: getByRole('button', { name: /NEXT/ })
Expected pattern: /Next v0\.\d+\.\d+(-dev\.\d+)?/
Timeout: 10000ms
Error: element(s) not found

Call log:
  - Expect "toContainText" getByRole('button', { name: /NEXT/ }) with timeout 10000ms
  - waiting for getByRole('button', { name: /NEXT/ })
    4 × locator resolved to <button type="button" title="Next build — tap to reload">NEXT</button>
      - unexpected value "NEXT"

```

```yaml
- main:
  - heading "Daybook" [level=1]
  - paragraph: One passphrase protects all data and is the account at the same time — the same on every device.
  - textbox "Passphrase"
  - paragraph: Same passphrase as on your devices. Fetch other calendars afterwards in the app with a code.
  - button "Unlock"
  - paragraph: "Or sign in with a signer (key stays in its app):"
  - button "Bunker (remote signer)"
- region "Notifications (F8)":
  - list
- button "Next v0.10.9-dev.4 ↑"
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test('next channel under /next/ shows badge + reload', async ({ page }) => {
  4  |   await page.goto('/next/');
  5  |   await expect(page).toHaveTitle(/^Next · /);
  6  |   const badge = page.getByRole('button', { name: /NEXT/ });
  7  |   await expect(badge).toBeVisible({ timeout: 10_000 });
> 8  |   await expect(badge).toContainText(/Next v0\.\d+\.\d+(-dev\.\d+)?/, { timeout: 10_000 });
     |                       ^ Error: expect(locator).toContainText(expected) failed
  9  |   await expect(page.getByText('One passphrase protects all data')).toBeVisible();
  10 |   const manifest = await page.locator('link[rel=manifest]').getAttribute('href');
  11 |   expect(manifest).toContain('/next/manifest-next.webmanifest');
  12 |   const icon = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  13 |   expect(icon).toContain('/next/next-icon-180.png');
  14 |   await page.waitForTimeout(4000); // no auto-reload loop: same bundle stays
  15 |   await expect(page).toHaveTitle(/^Next · /);
  16 |   await expect(badge).toBeVisible();
  17 | });
  18 | 
```