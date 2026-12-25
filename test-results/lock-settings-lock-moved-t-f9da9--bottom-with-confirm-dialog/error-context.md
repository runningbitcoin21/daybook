# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: lock-settings.spec.ts >> lock moved to Settings bottom with confirm dialog
- Location: e2e/lock-settings.spec.ts:3:1

# Error details

```
Error: expect(locator).toHaveCount(expected) failed

Locator:  getByRole('button', { name: 'Lock', exact: true })
Expected: 0
Received: 1
Timeout:  5000ms

Call log:
  - Expect "toHaveCount" getByRole('button', { name: 'Lock', exact: true }) with timeout 5000ms
  - waiting for getByRole('button', { name: 'Lock', exact: true })
    14 × locator resolved to 1 element
       - unexpected value "1"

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
            - button "Calendars, import and export" [ref=e16]
            - button "Support" [ref=e17]
            - button "Lock" [ref=e18]
            - button "Settings" [ref=e19]
      - main [ref=e20]:
        - generic [ref=e22]:
          - generic [ref=e23]:
            - group "Calendar view" [ref=e24]:
              - button "Week" [pressed] [ref=e25]
              - button "Month" [ref=e26]
            - button "Search" [ref=e27]
          - generic [ref=e28]:
            - region "Calendar" [ref=e29]:
              - heading "Calendar" [level=2] [ref=e31]
              - group "Week" [ref=e32]:
                - generic [ref=e33]:
                  - generic [aria-hidden] [ref=e34]: W
                  - generic [aria-hidden] [ref=e35]: "52"
                  - generic [ref=e37]: Week 52
                - button "Monday, December 21, 2026" [ref=e38]:
                  - generic [ref=e39]: Mon
                  - generic [ref=e40]: "21"
                - button "Tuesday, December 22, 2026" [ref=e42]:
                  - generic [ref=e43]: Tue
                  - generic [ref=e44]: "22"
                - button "Wednesday, December 23, 2026" [ref=e46]:
                  - generic [ref=e47]: Wed
                  - generic [ref=e48]: "23"
                - button "Thursday, December 24, 2026" [ref=e50]:
                  - generic [ref=e51]: Thu
                  - generic [ref=e52]: "24"
                - button "Friday, December 25, 2026" [ref=e54]:
                  - generic [ref=e55]: Fri
                  - generic [ref=e56]: "25"
                - button "Saturday, December 26, 2026" [ref=e58]:
                  - generic [ref=e59]: Sat
                  - generic [ref=e60]: "26"
                - button "Sunday, December 27, 2026" [ref=e62]:
                  - generic [ref=e63]: Sun
                  - generic [ref=e64]: "27"
              - generic [ref=e67]:
                - heading "Fri, Dec 25" [level=3] [ref=e69]
                - generic [ref=e70]:
                  - button "Previous day" [ref=e71]
                  - button "Next day" [ref=e72]
                  - button "Today" [ref=e73]
              - generic [ref=e74]:
                - heading "Events" [level=4] [ref=e75]
                - region "Today" [ref=e76]:
                  - heading "Today · 0" [level=4] [ref=e78]
                  - generic [ref=e79]: No events
                - region "Tomorrow" [ref=e80]:
                  - generic [ref=e81]:
                    - heading "Tomorrow · 0" [level=4] [ref=e82]
                    - generic [ref=e83]: Sat, Dec 26
                  - generic [ref=e84]: No events
            - region "Tasks" [ref=e85]:
              - heading "Tasks" [level=4] [ref=e86]
              - region "Due today" [ref=e87]:
                - heading "Due today" [level=4] [ref=e89]
                - generic [ref=e90]: No tasks due
    - navigation "Main navigation" [ref=e91]:
      - generic [ref=e92]:
        - button "Calendar" [ref=e93]
        - button "Tasks" [ref=e98]
        - button "Notes" [ref=e104]
        - button "Habits" [ref=e110]
        - button "Contacts" [ref=e115]
    - button "Create new" [ref=e124]
  - region "Notifications (F8)":
    - list
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test('lock moved to Settings bottom with confirm dialog', async ({ page }) => {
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
  19 |   // header no longer has its own Lock button
> 20 |   await expect(page.getByRole('button', { name: 'Lock', exact: true })).toHaveCount(0);
     |                                                                         ^ Error: expect(locator).toHaveCount(expected) failed
  21 | 
  22 |   await page.getByRole('button', { name: /Settings|Einstellungen/ }).click();
  23 |   const lockRow = page.getByTestId('lock-row');
  24 |   await lockRow.scrollIntoViewIfNeeded();
  25 |   await lockRow.getByRole('switch').click();
  26 |   const dlg = page.locator('[role=dialog]');
  27 |   await expect(dlg).toBeVisible();
  28 |   await expect(dlg).toContainText(/Lock now|Jetzt sperren/);
  29 |   await dlg.getByRole('button', { name: /Cancel|Abbrechen/ }).click();
  30 |   await expect(dlg).toBeHidden();
  31 | 
  32 |   await lockRow.getByRole('switch').click();
  33 |   await page.locator('[role=dialog]').getByRole('button', { name: /^Lock$|^Sperren$/ }).click();
  34 |   await expect(page.locator('input[type=password]')).toBeVisible({ timeout: 5000 });
  35 | });
  36 | 
```