import { test, expect } from '@playwright/test';
import path from 'node:path';

// Mock of the native Amber bridge (window.Capacitor.Plugins.Amber) using real nostr-tools crypto:
// verifies remote login, NIP-44 keysafe, agent-signed snapshots, reload + safe decrypt.
test('amber mock login: safe keyring, agent snapshots, reload', async ({ page }) => {
  await page.addInitScript({ path: path.join(process.cwd(), 'e2e', 'amber-lib.js') });
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
    const nt = (window as unknown as { __nt: { finalizeEvent: (t: unknown, sk: Uint8Array) => unknown; generateSecretKey: () => Uint8Array; getPublicKey: (sk: Uint8Array) => string; nip44: { encrypt: (s: string, k: Uint8Array) => string; decrypt: (s: string, k: Uint8Array) => string }; getConversationKey: (sk: Uint8Array, pk: string) => Uint8Array } }).__nt;
    let hex = localStorage.getItem('__amberSk');
    if (!hex) { hex = Array.from(nt.generateSecretKey(), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('__amberSk', hex); }
    const sk = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
    const pub = nt.getPublicKey(sk);
    const calls: string[] = [];
    (window as unknown as { __amberCalls: string[] }).__amberCalls = calls;
    (window as unknown as { Capacitor: unknown }).Capacitor = { Plugins: { Amber: {
      getPublicKey: async () => { calls.push('getPublicKey'); return { result: pub }; },
      signEvent: async (o: { event: string }) => { calls.push('signEvent'); const ev = nt.finalizeEvent(JSON.parse(o.event), sk); return { event: JSON.stringify(ev) }; },
      nip44Encrypt: async (o: { pubkey: string; plaintext: string }) => { calls.push('nip44Encrypt'); return { result: nt.nip44.encrypt(o.plaintext, nt.getConversationKey(sk, o.pubkey)) }; },
      nip44Decrypt: async (o: { ciphertext: string }) => { calls.push('nip44Decrypt'); return { result: nt.nip44.decrypt(o.ciphertext, nt.getConversationKey(sk, pub)) }; },
    } } };
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ }).click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await dialog.getByRole('button', { name: /Next|Weiter/ }).click();
  await dialog.getByRole('textbox').first().fill('AmberCal');
  await dialog.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });

  await page.waitForTimeout(2200);
  const state = await page.evaluate(() => {
    const ls = { ...localStorage };
    const keys = Object.keys(ls);
    const pub = ls['daybook5:activePub'] ?? '';
    return {
      kind: ls['daybook5:signerKind'],
      pub,
      keysafe: !!ls[`daybook5:keysafe:${pub}`],
      plainKeyring: !!ls[`daybook5:keyring:${pub}`] || !!ls['daybook5:keyring'],
      agents: keys.filter((k) => k.startsWith('daybook5:agent:')).length,
      calls: (window as unknown as { __amberCalls: string[] }).__amberCalls,
      flags: Object.keys(ls).filter((k) => k.startsWith('daybook5') && !k.startsWith('daybook5:keysafe') && !k.startsWith('daybook5:agent')),
      v5active: ls['daybook5:enabled'] ?? null,
      agentsKeys: keys.filter((k) => k.startsWith('daybook5:agent')).slice(0, 2),
    };
  });
  console.log('AMBER_STATE', JSON.stringify(state));
  expect(state.kind).toBe('amber');
  expect(state.keysafe).toBe(true);
  expect(state.plainKeyring).toBe(false);
  // far fewer signatures than events: agent-key snapshots/ack do not touch Amber
  expect(state.calls.filter((c) => c === 'signEvent').length).toBeLessThanOrEqual(3);
  // 1 keysafe wrap + 1 portable master seal (F03)
  expect(state.calls.filter((c) => c === 'nip44Encrypt').length).toBeLessThanOrEqual(2);
  expect(state.flags.some((f) => f.startsWith('daybook5:master:'))).toBe(true);

  // Reload -> remote mode shows unlock (no device auto-login); Amber restores keyring via safe
  await page.reload();
  await expect(page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /Mit Amber anmelden|Sign in with Amber/ }).click();
  await page.waitForTimeout(1500);
  console.log('RELOAD_BODY', (await page.locator('body').innerText()).slice(0, 300).replace(/\n/g, ' | '));
  console.log('RELOAD_CALLS', JSON.stringify(await page.evaluate(() => (window as unknown as { __amberCalls: string[] }).__amberCalls)));
  const after = await page.evaluate(() => {
    const ls = { ...localStorage };
    const nt = (window as unknown as { __nt: { nip44: { decrypt: (s: string, k: Uint8Array) => string }; getConversationKey: (sk: Uint8Array, pk: string) => Uint8Array } }).__nt;
    const sk = Uint8Array.from((ls['__amberSk'] ?? '').match(/../g)!.map((h) => parseInt(h, 16)));
    const pub = ls['daybook5:activePub'] ?? '';
    const box = JSON.parse(ls[`daybook5:keysafe:${pub}`] ?? '{}') as { ct?: string };
    const plain = box.ct ? nt.nip44.decrypt(box.ct, nt.getConversationKey(sk, pub)) : '';
    return { calls: (window as unknown as { __amberCalls: string[] }).__amberCalls, plain, ready: document.body.innerText.includes('TASKS') };
  });
  console.log('AMBER_AFTER_RELOAD', JSON.stringify(after));
  expect(after.calls).toContain('nip44Decrypt');
  expect(after.ready).toBe(true);
  expect(after.plain).toContain('"role":"write"');
});

test('bunker QR (nostrconnect) renders in login sheet', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('daybook4:lang', 'en'));
  await page.goto('/');
  await page.getByRole('button', { name: /Bunker/ }).click();
  await page.getByRole('button', { name: /Per QR anmelden|Sign in via QR/ }).click();
  await expect(page.locator('img[alt="QR"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/nostrconnect:\/\//)).toBeVisible();
});

test('fresh start screen defaults to English', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('One passphrase protects all data')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Unlock' })).toBeVisible();
});
