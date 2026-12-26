import { test, expect } from '@playwright/test';

// Langsames IndexedDB (meta 250 ms, bulkPut 8 s) darf die Runde nicht in die
// "fresh DB + reload"-Schleife schicken: die Deadlines (20 s/35 s) halten,
// und recoverFromDbHang ist pro Session gedeckelt.
test('slow IDB (meta 250ms, bulkPut 8s) never switches DB or reloads', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.setItem('daybook4:lang', 'en');
    localStorage.setItem('daybook5:paused', '1');
    const stats = { metaGet: 0, itemTx: 0 };
    (window as unknown as { __slow: typeof stats }).__slow = stats;

    // meta reads: delay onsuccess by 250 ms
    const reqDesc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!;
    Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
      configurable: true,
      get() { return reqDesc.get!.call(this); },
      set(fn: ((this: IDBRequest, ev: Event) => unknown) | null) {
        const src = (this as { source?: IDBObjectStore }).source;
        const store = src && 'name' in src ? src.name : '';
        if (fn && store === 'meta') {
          stats.metaGet += 1;
          reqDesc.set!.call(this, function (this: IDBRequest, ev: Event) { setTimeout(() => fn.call(this, ev), 250); });
        } else {
          reqDesc.set!.call(this, fn);
        }
      },
    });

    // readwrite tx on `items`: delay completion by 8 s (models a slow bulkPut)
    const txDesc = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      configurable: true,
      get() { return txDesc.get!.call(this); },
      set(fn: ((this: IDBTransaction, ev: Event) => unknown) | null) {
        let slow = false;
        try { slow = this.mode === 'readwrite' && this.objectStoreNames.contains('items'); } catch { /* ignore */ }
        if (fn && slow) {
          stats.itemTx += 1;
          txDesc.set!.call(this, function (this: IDBTransaction, ev: Event) { setTimeout(() => fn.call(this, ev), 8000); });
        } else {
          txDesc.set!.call(this, fn);
        }
      },
    });
  });

  await page.goto('/');
  await page.locator('input[type=password]').fill('slow-pass-2026!');
  await page.getByRole('button', { name: /Unlock|Entsperren/ }).click();
  const ob = page.locator('[role=dialog]');
  await expect(ob).toBeVisible({ timeout: 20_000 });
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('button', { name: /Next|Weiter/ }).click();
  await ob.getByRole('textbox').first().fill('SlowCal');
  await ob.getByRole('button', { name: /Create|Anlegen/ }).click();
  await expect(ob).toBeHidden({ timeout: 10_000 });

  // let the write wave (8 s tx) and a few rounds pass
  await page.waitForTimeout(12_000);

  const st = await page.evaluate(async () => {
    const dbs = (await indexedDB.databases()).map((d) => d.name ?? '');
    const rows = await new Promise<number>((res) => {
      const req = indexedDB.open('daybook5-nostr');
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) { db.close(); res(-1); return; }
        const c = db.transaction('items').objectStore('items').count();
        c.onsuccess = () => { db.close(); res(Number(c.result)); };
        c.onerror = () => { db.close(); res(-2); };
      };
      req.onerror = () => res(-3);
    });
    return {
      rows,
      slow: (window as unknown as { __slow: { metaGet: number; itemTx: number } }).__slow,
      dbFlag: localStorage.getItem('daybook5:db'),
      reloads: sessionStorage.getItem('daybook5:idbReload'),
      dbs,
    };
  });
  console.log('SLOW_IDB', JSON.stringify(st));
  expect(st.slow.metaGet).toBeGreaterThan(0);
  expect(st.slow.itemTx).toBeGreaterThan(0);
  expect(st.dbFlag).toBeNull();
  expect(st.reloads).toBeNull();
  expect(st.dbs.filter((n) => n.startsWith('daybook5-nostr.r'))).toHaveLength(0);
  expect(st.rows).toBeGreaterThan(0);
});
