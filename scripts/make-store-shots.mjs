import { chromium } from 'playwright';

// Run: npx vite preview --port 4173 & node scripts/make-store-shots.mjs
const BASE = process.env.BASE || 'http://127.0.0.1:4173';
const OUT = new URL('../store-assets/screens', import.meta.url).pathname;
const PASS_Y = 'demo-shots-2026!';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = new Date();
const monday = new Date(today);
monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(monday); d.setDate(monday.getDate() + i); return d; });
const isos = days.map(iso);

async function unlock(page, required = true) {
  const inp = page.locator('input[type=password]').first();
  if (required) await inp.waitFor({ timeout: 15000 });
  else {
    await page.waitForTimeout(900);
    if (!(await inp.count() && await inp.isVisible().catch(() => false))) return;
  }
  await inp.fill(PASS_Y);
  await page.getByRole('button', { name: /Entsperren|Unlock/ }).click();
  await page.waitForTimeout(800);
}

async function addHabit(page, name, kind, opts = {}) {
  await page.getByRole('button', { name: 'Neue Gewohnheit' }).click();
  const dlg = page.locator('[role=dialog]');
  await dlg.waitFor();
  await dlg.getByLabel('Name der Gewohnheit').fill(name);
  if (kind === 'count') {
    await dlg.getByRole('button', { name: 'Menge' }).click();
    await dlg.getByLabel('Ziel pro Tag').fill(String(opts.target));
    await dlg.getByLabel('Einheit', { exact: true }).fill(opts.unit);
  } else if (kind === 'value') {
    await dlg.getByRole('button', { name: 'Wert' }).click();
    if (opts.preset) await dlg.getByRole('button', { name: opts.preset, exact: true }).click();
  } else if (kind === 'quit') {
    await dlg.getByRole('button', { name: 'Verzicht' }).click();
  }
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await dlg.waitFor({ state: 'hidden' });
}

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 360, height: 800 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'dark',
  locale: 'de-DE',
});
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('PAGEERROR', e.message));
await page.addInitScript(() => {
  if (!localStorage.getItem('daybook4:lang')) localStorage.setItem('daybook4:lang', 'de');
  localStorage.setItem('daybook5:paused', '1');
});
await page.goto(BASE + '/');
await unlock(page);
const dlg = page.locator('[role=dialog]');
await dlg.waitFor({ timeout: 20000 });
await dlg.getByRole('button', { name: /Weiter/ }).click();
await dlg.getByRole('button', { name: /Weiter/ }).click();
await dlg.getByRole('textbox').first().fill('Personal');
await dlg.getByRole('button', { name: /Anlegen/ }).click();
await dlg.waitFor({ state: 'hidden', timeout: 10000 });

// ---- demo events (today) ----
const dayPlus = (n) => { const d = new Date(today); d.setDate(today.getDate() + n); return iso(d); };
const events = [
  ['Team standup', '09:00', '09:15'],
  ['Deep work — roadmap', '09:30', '11:30'],
  ['Lunch with Sam', '12:30', '13:30'],
  ['Evening run', '18:00', '18:45'],
];
for (const [title, start, end] of events) {
  await page.getByRole('button', { name: 'Neu anlegen' }).click();
  await page.getByRole('button', { name: 'Termin', exact: true }).click();
  const ed = page.locator('[role=dialog]');
  await ed.waitFor();
  await ed.locator('#event-title').fill(title);
  await ed.locator('#event-start').fill(start);
  await ed.locator('#event-end').fill(end);
  await ed.getByRole('button', { name: 'Speichern' }).click();
  await ed.waitFor({ state: 'hidden' });
}

{
  await page.getByRole('button', { name: 'Neu anlegen' }).click();
  await page.getByRole('button', { name: 'Termin', exact: true }).click();
  const ed = page.locator('[role=dialog]');
  await ed.waitFor();
  await ed.locator('#event-title').fill('Christmas brunch');
  await ed.locator('#event-date').fill(dayPlus(1));
  await ed.locator('#event-start').fill('11:00');
  await ed.locator('#event-end').fill('13:00');
  await ed.getByRole('button', { name: 'Speichern' }).click();
  await ed.waitFor({ state: 'hidden' });
}

// ---- demo tasks (today + upcoming) ----
const tasks = [
  ['Send invoice to Alex', dayPlus(0), true, 'Chase payment before Friday. #admin'],
  ['Book dentist appointment', dayPlus(0), false, 'Wisdom tooth check after the holidays.'],
  ['Plan weekend trip', dayPlus(1), false, 'Check trains + cabin availability. #family'],
  ['Water the plants', dayPlus(2), false, '#home'],
];
for (const [title, due, high, notes] of tasks) {
  await page.getByRole('button', { name: 'Neu anlegen' }).click();
  await page.getByRole('button', { name: 'Aufgabe', exact: true }).click();
  const td = page.locator('[role=dialog]');
  await td.waitFor();
  await td.locator('#task-title').fill(title);
  if (high) await td.getByRole('button', { name: 'Wichtig' }).click();
  await td.locator('#task-due').fill(due);
  await td.locator('#task-notes').fill(notes);
  await td.getByRole('button', { name: 'Speichern' }).click();
  await td.waitFor({ state: 'hidden' });
}

// ---- demo notes ----
await page.getByRole('button', { name: 'Notizen', exact: true }).click();
const notes = [
  ['Weekly review', '#review\n\n**Wins**\n- Published Daybook 0.10.9 on Zapstore\n- Sync round under 2 s\n\n**Next**\n- Offline polish\n- Plan ski weekend'],
  ['Gift ideas', '#personal\n\n- Coffee grinder for Sam\n- Running socks (size 43)\n- Hardcover notebook\n- Concert tickets'],
  ['Packing list — ski weekend', '#travel\n\n- [ ] Passport\n- [ ] Gloves + beanie\n- [ ] Charger\n- [ ] Booking confirmation'],
];
for (const [title, body] of notes) {
  await page.getByRole('button', { name: /Neue Notiz/ }).click();
  await page.waitForTimeout(400);
  const titleBox = page.getByRole('textbox', { name: /Titel|Title/ }).first();
  await titleBox.fill(title);
  const ed = page.locator('[contenteditable=true]').first();
  await ed.click();
  await ed.fill(body);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /Zurück zur Liste|Back to list/ }).click();
  await page.waitForTimeout(400);
}

// ---- demo habits ----
await page.getByRole('button', { name: 'Habits', exact: true }).click();
await addHabit(page, 'Workout', 'yes');
await addHabit(page, 'Run 5 km', 'yes');
await addHabit(page, 'Meditation', 'yes');
await addHabit(page, 'Water', 'count', { target: 8, unit: 'glasses' });
await addHabit(page, 'Reading', 'count', { target: 10, unit: 'pages' });
await addHabit(page, 'Weight', 'value', { preset: 'Gewicht' });
await addHabit(page, 'No sugar', 'quit');
await addHabit(page, 'Cold shower', 'yes');

await page.getByRole('button', { name: 'Woche', exact: true }).click();
const fillDays = isos.slice(0, 3);
const cell = (habit, d) => page.getByRole('button', { name: `${habit} ${d}`, exact: true });
for (const h of ['Workout', 'Meditation', 'Cold shower']) {
  for (const d of fillDays) { await cell(h, d).click(); await page.waitForTimeout(120); }
}
for (const d of fillDays.slice(0, 2)) { await cell('Run 5 km', d).click(); await page.waitForTimeout(120); }
for (const d of [...fillDays, isos[3]]) { await cell('Water', d).click(); await page.waitForTimeout(250); }
for (const d of fillDays) { await cell('Reading', d).click(); await page.waitForTimeout(250); }
for (const d of isos.slice(0, 3)) { await cell('No sugar', d).click(); await page.waitForTimeout(120); }
const weights = ['81,2', '81,0', '80,9', '80,8'];
for (let i = 0; i < 4; i += 1) {
  await cell('Weight', isos[i]).click();
  const inp = page.getByLabel(`Weight ${isos[i]}`);
  await inp.fill(weights[i]);
  await inp.press('Enter');
  await page.waitForTimeout(200);
}

// ---- switch UI to English, unlock, shoot ----
await page.evaluate(() => localStorage.setItem('daybook4:lang', 'en'));
await page.reload();
await unlock(page, false);
await page.waitForTimeout(1300);

await page.getByRole('button', { name: 'Habits', exact: true }).click();
await page.getByRole('button', { name: 'Week', exact: true }).click();
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/habits.png` });

await page.getByRole('button', { name: 'Calendar', exact: true }).click();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/calendar.png` });

await page.getByRole('button', { name: 'Tasks', exact: true }).click();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/tasks.png` });

await page.getByRole('button', { name: 'Notes', exact: true }).click();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/notes.png` });

await browser.close();
console.log('shots written');
