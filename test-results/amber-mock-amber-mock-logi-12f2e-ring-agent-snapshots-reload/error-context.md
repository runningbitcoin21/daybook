# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: amber-mock.spec.ts >> amber mock login: safe keyring, agent snapshots, reload
- Location: e2e/amber-mock.spec.ts:6:1

# Error details

```
Error: expect(received).toBe(expected) // Object.is equality

Expected: 1
Received: 2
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
            - button "Settings" [ref=e18]
      - main [ref=e19]:
        - generic [ref=e21]:
          - generic [ref=e22]:
            - group "Calendar view" [ref=e23]:
              - button "Week" [pressed] [ref=e24]
              - button "Month" [ref=e25]
            - button "Search" [ref=e26]
          - generic [ref=e27]:
            - region "Calendar" [ref=e28]:
              - heading "Calendar" [level=2] [ref=e30]
              - group "Week" [ref=e31]:
                - generic [ref=e32]:
                  - generic [aria-hidden] [ref=e33]: W
                  - generic [aria-hidden] [ref=e34]: "52"
                  - generic [ref=e36]: Week 52
                - button "Monday, December 21, 2026" [ref=e37]:
                  - generic [ref=e38]: Mon
                  - generic [ref=e39]: "21"
                - button "Tuesday, December 22, 2026" [ref=e41]:
                  - generic [ref=e42]: Tue
                  - generic [ref=e43]: "22"
                - button "Wednesday, December 23, 2026" [ref=e45]:
                  - generic [ref=e46]: Wed
                  - generic [ref=e47]: "23"
                - button "Thursday, December 24, 2026" [ref=e49]:
                  - generic [ref=e50]: Thu
                  - generic [ref=e51]: "24"
                - button "Friday, December 25, 2026" [ref=e53]:
                  - generic [ref=e54]: Fri
                  - generic [ref=e55]: "25"
                - button "Saturday, December 26, 2026" [ref=e57]:
                  - generic [ref=e58]: Sat
                  - generic [ref=e59]: "26"
                - button "Sunday, December 27, 2026" [ref=e61]:
                  - generic [ref=e62]: Sun
                  - generic [ref=e63]: "27"
              - generic [ref=e66]:
                - heading "Sun, Dec 27" [level=3] [ref=e68]
                - generic [ref=e69]:
                  - button "Previous day" [ref=e70]
                  - button "Next day" [ref=e71]
                  - button "Today" [ref=e72]
              - generic [ref=e73]:
                - heading "Events" [level=4] [ref=e74]
                - region "Today" [ref=e75]:
                  - heading "Today · 0" [level=4] [ref=e77]
                  - generic [ref=e78]: No events
                - region "Tomorrow" [ref=e79]:
                  - generic [ref=e80]:
                    - heading "Tomorrow · 0" [level=4] [ref=e81]
                    - generic [ref=e82]: Mon, Dec 28
                  - generic [ref=e83]: No events
            - region "Tasks" [ref=e84]:
              - heading "Tasks" [level=4] [ref=e85]
              - region "Due today" [ref=e86]:
                - heading "Due today" [level=4] [ref=e88]
                - generic [ref=e89]: No tasks due
    - navigation "Main navigation" [ref=e90]:
      - generic [ref=e91]:
        - button "Calendar" [ref=e92]
        - button "Tasks" [ref=e97]
        - button "Notes" [ref=e103]
        - button "Habits" [ref=e109]
        - button "Contacts" [ref=e114]
    - button "Create new" [ref=e123]
  - region "Notifications (F8)":
    - list [ref=e126]:
      - listitem [ref=e127]:
        - generic [ref=e128]: Calendar created
        - button [ref=e130]
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | import path from 'node:path';
  3  | 
  4  | // Mock of the native Amber bridge (window.Capacitor.Plugins.Amber) using real nostr-tools crypto:
  5  | // verifies remote login, NIP-44 keysafe, agent-signed snapshots, reload + safe decrypt.
  6  | test('amber mock login: safe keyring, agent snapshots, reload', async ({ page }) => {
  7  |   await page.addInitScript({ path: path.join(process.cwd(), 'e2e', 'amber-lib.js') });
  8  |   await page.addInitScript(() => {
  9  |     localStorage.setItem('daybook4:lang', 'en');
  10 |     localStorage.setItem('daybook5:paused', '1');
  11 |     const nt = (window as unknown as { __nt: { finalizeEvent: (t: unknown, sk: Uint8Array) => unknown; generateSecretKey: () => Uint8Array; getPublicKey: (sk: Uint8Array) => string; nip44: { encrypt: (s: string, k: Uint8Array) => string; decrypt: (s: string, k: Uint8Array) => string }; getConversationKey: (sk: Uint8Array, pk: string) => Uint8Array } }).__nt;
  12 |     let hex = localStorage.getItem('__amberSk');
  13 |     if (!hex) { hex = Array.from(nt.generateSecretKey(), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('__amberSk', hex); }
  14 |     const sk = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  15 |     const pub = nt.getPublicKey(sk);
  16 |     const calls: string[] = [];
  17 |     (window as unknown as { __amberCalls: string[] }).__amberCalls = calls;
  18 |     (window as unknown as { Capacitor: unknown }).Capacitor = { Plugins: { Amber: {
  19 |       getPublicKey: async () => { calls.push('getPublicKey'); return { result: pub }; },
  20 |       signEvent: async (o: { event: string }) => { calls.push('signEvent'); const ev = nt.finalizeEvent(JSON.parse(o.event), sk); return { event: JSON.stringify(ev) }; },
  21 |       nip44Encrypt: async (o: { pubkey: string; plaintext: string }) => { calls.push('nip44Encrypt'); return { result: nt.nip44.encrypt(o.plaintext, nt.getConversationKey(sk, o.pubkey)) }; },
  22 |       nip44Decrypt: async (o: { ciphertext: string }) => { calls.push('nip44Decrypt'); return { result: nt.nip44.decrypt(o.ciphertext, nt.getConversationKey(sk, pub)) }; },
  23 |     } } };
  24 |   });
  25 |   await page.goto('/');
  26 |   await page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ }).click();
  27 |   const dialog = page.locator('[role=dialog]');
  28 |   await expect(dialog).toBeVisible({ timeout: 20_000 });
  29 |   await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  30 |   await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  31 |   await dialog.getByRole('textbox').first().fill('AmberCal');
  32 |   await dialog.getByRole('button', { name: /Create|Anlegen/ }).click();
  33 |   await expect(dialog).toBeHidden({ timeout: 10_000 });
  34 | 
  35 |   await page.waitForTimeout(2200);
  36 |   const state = await page.evaluate(() => {
  37 |     const ls = { ...localStorage };
  38 |     const keys = Object.keys(ls);
  39 |     const pub = ls['daybook5:activePub'] ?? '';
  40 |     return {
  41 |       kind: ls['daybook5:signerKind'],
  42 |       pub,
  43 |       keysafe: !!ls[`daybook5:keysafe:${pub}`],
  44 |       plainKeyring: !!ls[`daybook5:keyring:${pub}`] || !!ls['daybook5:keyring'],
  45 |       agents: keys.filter((k) => k.startsWith('daybook5:agent:')).length,
  46 |       calls: (window as unknown as { __amberCalls: string[] }).__amberCalls,
  47 |       flags: Object.keys(ls).filter((k) => k.startsWith('daybook5') && !k.startsWith('daybook5:keysafe') && !k.startsWith('daybook5:agent')),
  48 |       v5active: ls['daybook5:enabled'] ?? null,
  49 |       agentsKeys: keys.filter((k) => k.startsWith('daybook5:agent')).slice(0, 2),
  50 |     };
  51 |   });
  52 |   console.log('AMBER_STATE', JSON.stringify(state));
  53 |   expect(state.kind).toBe('amber');
  54 |   expect(state.keysafe).toBe(true);
  55 |   expect(state.plainKeyring).toBe(false);
  56 |   // far fewer signatures than events: agent-key snapshots/ack do not touch Amber
  57 |   expect(state.calls.filter((c) => c === 'signEvent').length).toBeLessThanOrEqual(3);
> 58 |   expect(state.calls.filter((c) => c === 'nip44Encrypt').length).toBe(1);
     |                                                                  ^ Error: expect(received).toBe(expected) // Object.is equality
  59 | 
  60 |   // Reload -> remote mode shows unlock (no device auto-login); Amber restores keyring via safe
  61 |   await page.reload();
  62 |   await expect(page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ })).toBeVisible({ timeout: 20_000 });
  63 |   await page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ }).click();
  64 |   await page.waitForTimeout(1500);
  65 |   console.log('RELOAD_BODY', (await page.locator('body').innerText()).slice(0, 300).replace(/\n/g, ' | '));
  66 |   console.log('RELOAD_CALLS', JSON.stringify(await page.evaluate(() => (window as unknown as { __amberCalls: string[] }).__amberCalls)));
  67 |   const after = await page.evaluate(() => {
  68 |     const ls = { ...localStorage };
  69 |     const nt = (window as unknown as { __nt: { nip44: { decrypt: (s: string, k: Uint8Array) => string }; getConversationKey: (sk: Uint8Array, pk: string) => Uint8Array } }).__nt;
  70 |     const sk = Uint8Array.from((ls['__amberSk'] ?? '').match(/../g)!.map((h) => parseInt(h, 16)));
  71 |     const pub = ls['daybook5:activePub'] ?? '';
  72 |     const box = JSON.parse(ls[`daybook5:keysafe:${pub}`] ?? '{}') as { ct?: string };
  73 |     const plain = box.ct ? nt.nip44.decrypt(box.ct, nt.getConversationKey(sk, pub)) : '';
  74 |     return { calls: (window as unknown as { __amberCalls: string[] }).__amberCalls, plain, ready: document.body.innerText.includes('TASKS') };
  75 |   });
  76 |   console.log('AMBER_AFTER_RELOAD', JSON.stringify(after));
  77 |   expect(after.calls).toContain('nip44Decrypt');
  78 |   expect(after.ready).toBe(true);
  79 |   expect(after.plain).toContain('"role":"write"');
  80 | });
  81 | 
  82 | test('bunker QR (nostrconnect) renders in login sheet', async ({ page }) => {
  83 |   await page.addInitScript(() => localStorage.setItem('daybook4:lang', 'en'));
  84 |   await page.goto('/');
  85 |   await page.getByRole('button', { name: /Bunker/ }).click();
  86 |   await page.getByRole('button', { name: /Per QR anmelden|Sign in via QR/ }).click();
  87 |   await expect(page.locator('img[alt="QR"]')).toBeVisible({ timeout: 10_000 });
  88 |   await expect(page.getByText(/nostrconnect:\/\//)).toBeVisible();
  89 | });
  90 | 
  91 | test('fresh start screen defaults to English', async ({ page }) => {
  92 |   await page.goto('/');
  93 |   await expect(page.getByText('One passphrase protects all data')).toBeVisible({ timeout: 15_000 });
  94 |   await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();
  95 | });
  96 | 
```