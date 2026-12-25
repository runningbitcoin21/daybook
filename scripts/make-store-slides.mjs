import { chromium } from 'playwright';
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAW = resolve(root, 'store-assets/raw');
const OUT = resolve(root, 'store-assets/screens-preview');
mkdirSync(OUT, { recursive: true });

const dataUrl = (name) => `data:image/png;base64,${readFileSync(resolve(RAW, `${name}.png`)).toString('base64')}`;

const ICONS = {
  lock: '<path d="M7 10V7a5 5 0 0 1 10 0v3"/><rect x="4" y="10" width="16" height="11" rx="3"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c.7-3.6 3.2-5.4 6.5-5.4S14.8 16.4 15.5 20"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.8c2.6.3 4.4 1.9 5 4.8"/>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
  note: '<path d="M5 3h10l4 4v14H5z"/><path d="M9 12h6M9 16h6"/>',
  check: '<path d="m4 12 5 5 11-11"/>',
  flame: '<path d="M12 3c3 4 6 6.5 6 10.5A6 6 0 0 1 6 14c0-2 1-3.5 2.5-5 .4 1.8 1.3 2.8 2.5 3.5C11 9 10.5 6 12 3Z"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 11h18"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',
};

const slides = [
  {
    id: 'calendar',
    badge: 'LOCAL-FIRST · NOSTR SYNC',
    title: ['Your week,', 'finally *calm.*'],
    sub: 'Calendar, tasks, notes & habits — synced end-to-end to relays you pick.',
    pills: [
      { text: 'Shared with family', icon: 'users', top: 845, side: 'left', rot: -3 },
      { text: 'Encrypted before sync', icon: 'lock', top: 1270, side: 'right', rot: 2 },
    ],
    status: { icon: 'shield', title: 'Synced end-to-end', sub: 'Relays you pick · wrapped keys per device' },
    accent: '#8ef5b4',
  },
  {
    id: 'tasks',
    badge: 'REMINDERS · WORKS OFFLINE',
    title: ['Tasks that show up', 'when it *matters.*'],
    sub: 'Due dates, reminders and done states — no account, no Google.',
    pills: [
      { text: 'Reminder on time', icon: 'bell', top: 900, side: 'right', rot: 3 },
      { text: 'Done stays done', icon: 'check', top: 1330, side: 'left', rot: -2 },
    ],
    status: { icon: 'bolt', title: 'Offline first', sub: 'Edits queue locally, sync when you are back' },
    accent: '#9be7ff',
  },
  {
    id: 'notes',
    badge: 'END-TO-END ENCRYPTED',
    title: ['Notes nobody', 'else can *read.*'],
    sub: 'Markdown notes with preview, encrypted on your device before upload.',
    pills: [
      { text: 'Markdown + preview', icon: 'note', top: 870, side: 'left', rot: -2 },
      { text: 'NIP-44 encrypted', icon: 'lock', top: 1310, side: 'right', rot: 3 },
    ],
    status: { icon: 'lock', title: 'Private by default', sub: 'Relays only see type, calendar id, size & time' },
    accent: '#8ef5b4',
  },
  {
    id: 'habits',
    badge: 'NO GOOGLE · NO ADS',
    title: ['Tiny habits,', 'visible *streaks.*'],
    sub: 'Week grid, counts and streaks — a one-time install, MIT licensed.',
    pills: [
      { text: 'Week view', icon: 'cal', top: 900, side: 'left', rot: 2 },
      { text: 'Streaks that stick', icon: 'flame', top: 1320, side: 'right', rot: -3 },
    ],
    status: { icon: 'flame', title: 'Small wins, every day', sub: 'Habits + logs sync like everything else' },
    accent: '#ffd28a',
  },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const titleHtml = (line, accent) =>
  line
    .split(' ')
    .map((w) => (w.startsWith('*') ? `<span style="color:${accent}">${esc(w.slice(1, -1))}</span>` : esc(w)))
    .join(' ');

function html(s, data) {
  const pills = s.pills
    .map(
      (p) => `
    <div class="pill" style="top:${p.top}px;${p.side}:56px;--rot:${p.rot}deg">
      <span class="ico"><svg viewBox="0 0 24 24">${ICONS[p.icon]}</svg></span>${esc(p.text)}
    </div>`,
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:1080px;height:2400px;overflow:hidden;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;-webkit-font-smoothing:antialiased}
    body{position:relative;background:#06100b;color:#f3fbf6}
    .bg{position:absolute;inset:0;background:
      radial-gradient(900px 700px at 12% 2%, rgba(142,245,180,.20), transparent 60%),
      radial-gradient(800px 800px at 100% 34%, rgba(123,211,255,.13), transparent 62%),
      radial-gradient(900px 700px at 50% 105%, rgba(142,245,180,.16), transparent 60%),
      linear-gradient(180deg,#07130d 0%,#050c08 55%,#040905 100%)}
    .grid{position:absolute;inset:0;opacity:.5;background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);background-size:54px 54px;mask-image:linear-gradient(180deg,#000 0%,transparent 72%)}
    .grain{position:absolute;inset:0;opacity:.05;background-image:radial-gradient(#fff 1px,transparent 1px);background-size:3px 3px}
    .top{position:absolute;left:64px;right:64px;top:58px;display:flex;align-items:center;justify-content:space-between}
    .badge{display:inline-flex;align-items:center;gap:12px;height:58px;padding:0 24px;border-radius:999px;border:1.5px solid rgba(142,245,180,.45);background:rgba(142,245,180,.09);color:#c9fedc;font-size:22px;font-weight:700;letter-spacing:.14em}
    .badge i{width:12px;height:12px;border-radius:50%;background:${s.accent};box-shadow:0 0 18px ${s.accent}}
    .mark{font-size:30px;font-weight:800;letter-spacing:-.02em;color:#eaf7ef}
    .mark span{color:#8ef5b4}
    h1{position:absolute;left:64px;right:64px;top:190px;font-size:94px;line-height:.98;font-weight:850;letter-spacing:-.045em}
    .sub{position:absolute;left:66px;top:418px;width:900px;font-size:29px;line-height:1.34;color:#a9bcae;font-weight:500;text-wrap:balance}
    .glow{position:absolute;left:50%;top:670px;width:820px;height:820px;transform:translateX(-50%);Border-radius:50%;background:radial-gradient(circle,rgba(142,245,180,.22),transparent 66%);filter:blur(10px)}
    .phone{position:absolute;left:50%;top:560px;width:736px;height:1560px;transform:translateX(-50%);border-radius:92px;padding:14px;background:linear-gradient(180deg,#1b2a22,#0b1510 40%,#060c09);box-shadow:0 0 0 2px rgba(160,255,196,.14), 0 60px 140px rgba(0,0,0,.8), 0 0 150px rgba(142,245,180,.16)}
    .screen{position:relative;width:100%;height:100%;border-radius:78px;overflow:hidden;background:#050a07}
    .island{position:absolute;z-index:3;left:50%;top:22px;transform:translateX(-50%);width:176px;height:48px;border-radius:30px;background:#000;box-shadow:inset 0 0 0 1.5px #111}
    .screen img{position:absolute;left:0;top:34px;width:100%;height:calc(100% - 34px);object-fit:cover;object-position:top center}
    .screen:after{content:"";position:absolute;inset:0;border-radius:78px;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.07);pointer-events:none}
    .pill{position:absolute;z-index:4;display:inline-flex;align-items:center;gap:12px;height:66px;padding:0 24px 0 12px;border-radius:999px;background:rgba(9,22,16,.88);border:1.5px solid rgba(142,245,180,.28);backdrop-filter:blur(14px);font-size:25px;font-weight:650;color:#e9f9ef;box-shadow:0 18px 50px rgba(0,0,0,.5);transform:rotate(var(--rot))}
    .pill .ico{display:grid;place-items:center;width:42px;height:42px;border-radius:50%;background:rgba(142,245,180,.16)}
    .pill svg{width:22px;height:22px;fill:none;stroke:${s.accent};stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round}
    .card{position:absolute;z-index:5;left:64px;right:64px;bottom:70px;display:flex;align-items:center;gap:22px;padding:26px 30px;border-radius:34px;background:rgba(7,17,12,.92);border:1.5px solid rgba(142,245,180,.26);backdrop-filter:blur(18px);box-shadow:0 30px 80px rgba(0,0,0,.6)}
    .card .ico{display:grid;place-items:center;flex:none;width:76px;height:76px;border-radius:22px;background:${s.accent};box-shadow:0 0 40px ${s.accent}55}
    .card svg{width:38px;height:38px;fill:none;stroke:#04120a;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
    .card b{display:block;font-size:34px;letter-spacing:-.02em;font-weight:800}
    .card small{display:block;margin-top:6px;font-size:25px;color:#9fb4a6;font-weight:500}
    .card .live{margin-left:auto;display:flex;align-items:center;gap:10px;font-size:21px;font-weight:700;color:#bffbd4;letter-spacing:.08em}
    .card .live i{width:12px;height:12px;border-radius:50%;background:${s.accent};box-shadow:0 0 14px ${s.accent}}
  </style></head><body>
    <div class="bg"></div><div class="grid"></div><div class="grain"></div>
    <div class="top"><div class="badge"><i></i>${esc(s.badge)}</div><div class="mark">daybook<span>.</span></div></div>
    <h1>${s.title.map((l) => titleHtml(l, s.accent)).join('<br>')}</h1>
    <div class="sub">${esc(s.sub)}</div>
    <div class="glow"></div>
    <div class="phone"><div class="screen"><div class="island"></div><img src="${dataUrl(s.id)}"></div></div>
    ${pills}
    <div class="card">
      <div class="ico"><svg viewBox="0 0 24 24">${ICONS[s.status.icon]}</svg></div>
      <div><b>${esc(s.status.title)}</b><small>${esc(s.status.sub)}</small></div>
      <div class="live"><i></i>LIVE</div>
    </div>
  </body></html>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 2400 }, deviceScaleFactor: 1 });
for (const s of slides) {
  await page.setContent(html(s), { waitUntil: 'load' });
  await page.waitForTimeout(120);
  const out = resolve(OUT, `${s.id}.png`);
  await page.screenshot({ path: out });
  console.log('slide', s.id, '->', out);
}
// contact sheet for quick review
const sheet = `<!doctype html><meta charset="utf-8"><title>Daybook preview slides</title><style>body{margin:0;background:#0a0f0c;color:#e8f5ec;font:14px system-ui;padding:18px}h1{font:700 18px system-ui;margin:0 0 14px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px}figure{margin:0}img{width:100%;border-radius:14px;display:block;border:1px solid #233}figcaption{padding:6px 2px;color:#9fb}button{background:#173;border:1px solid #3c6;color:#dff;border-radius:8px;padding:8px 14px;font:600 13px system-ui;cursor:pointer}</style><h1>Daybook — store slides (preview only, 1080×2400)</h1><div class="grid">${slides.map((s) => `<figure><a href="${s.id}.png"><img src="${s.id}.png"></a><figcaption>${s.id}.png</figcaption></figure>`).join('')}</div>`;
import { writeFileSync } from 'node:fs';
writeFileSync(resolve(OUT, 'index.html'), sheet);
await browser.close();
console.log('done');
