import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(root, 'store-assets/icon-drafts');
mkdirSync(OUT, { recursive: true });

const defs = (id) => `
  <defs>
    <linearGradient id="bg-${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#12261c"/><stop offset=".55" stop-color="#08130e"/><stop offset="1" stop-color="#050b08"/>
    </linearGradient>
    <linearGradient id="mint-${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#c4ffd8"/><stop offset=".5" stop-color="#8ef5b4"/><stop offset="1" stop-color="#49cf83"/>
    </linearGradient>
    <linearGradient id="mint-soft-${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#a8ffc4"/><stop offset="1" stop-color="#57dd92"/>
    </linearGradient>
    <radialGradient id="glow-${id}" cx=".26" cy=".16" r=".85">
      <stop offset="0" stop-color="#7cf3a8" stop-opacity=".34"/><stop offset=".55" stop-color="#2c8a57" stop-opacity=".10"/><stop offset="1" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft-${id}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="26"/></filter>
    <filter id="shadow-${id}" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="22" stdDeviation="26" flood-color="#000" flood-opacity=".55"/>
    </filter>
  </defs>`;

// 1 — Glass Aurora Calendar: rounded frame, 2 rings, 6 cells, one mint-glow cell
const icon1 = `
<rect width="1024" height="1024" rx="224" fill="url(#bg-1)"/>
<rect width="1024" height="1024" rx="224" fill="url(#glow-1)"/>
<ellipse cx="512" cy="860" rx="380" ry="180" fill="#4fe08e" opacity=".18" filter="url(#soft-1)"/>
<g filter="url(#shadow-1)">
  <rect x="214" y="232" width="596" height="560" rx="144" fill="#0b1a12" stroke="url(#mint-1)" stroke-opacity=".55" stroke-width="14"/>
  <rect x="214" y="232" width="596" height="560" rx="144" fill="none" stroke="#fff" stroke-opacity=".10" stroke-width="2"/>
  <rect x="356" y="176" width="86" height="140" rx="43" fill="url(#mint-1)"/>
  <rect x="582" y="176" width="86" height="140" rx="43" fill="url(#mint-1)"/>
  <rect x="280" y="330" width="464" height="4" rx="2" fill="#fff" opacity=".10"/>
  <g>
    <rect x="300" y="392" width="112" height="112" rx="34" fill="url(#mint-1)"/>
    <rect x="456" y="392" width="112" height="112" rx="34" fill="#fff" opacity=".07" stroke="#9ef7b8" stroke-opacity=".35" stroke-width="3"/>
    <rect x="612" y="392" width="112" height="112" rx="34" fill="#fff" opacity=".07" stroke="#9ef7b8" stroke-opacity=".35" stroke-width="3"/>
    <rect x="300" y="556" width="112" height="112" rx="34" fill="#fff" opacity=".07" stroke="#9ef7b8" stroke-opacity=".35" stroke-width="3"/>
    <rect x="456" y="556" width="112" height="112" rx="34" fill="#fff" opacity=".07" stroke="#9ef7b8" stroke-opacity=".35" stroke-width="3"/>
    <rect x="612" y="556" width="112" height="112" rx="34" fill="url(#mint-1)"/>
  </g>
</g>
<rect x="8" y="8" width="1008" height="1008" rx="218" fill="none" stroke="#fff" stroke-opacity=".12" stroke-width="2"/>`;

// 2 — Solid Mint, dark cut-out: bold flat Tuta-like but with depth gradient + grain
const icon2 = `
<rect width="1024" height="1024" rx="224" fill="url(#mint-2)"/>
<circle cx="512" cy="512" r="420" fill="#fff" opacity=".22" filter="url(#soft-2)"/>
<g filter="url(#shadow-2)">
  <rect x="238" y="252" width="548" height="520" rx="132" fill="#07130d"/>
  <rect x="238" y="252" width="548" height="520" rx="132" fill="url(#glow-2)" opacity=".9"/>
  <rect x="368" y="200" width="78" height="128" rx="39" fill="#07130d"/>
  <rect x="578" y="200" width="78" height="128" rx="39" fill="#07130d"/>
  <rect x="316" y="382" width="104" height="104" rx="32" fill="url(#mint-2)"/>
  <rect x="460" y="382" width="104" height="104" rx="32" fill="#fff" opacity=".12"/>
  <rect x="604" y="382" width="104" height="104" rx="32" fill="#fff" opacity=".12"/>
  <rect x="316" y="534" width="104" height="104" rx="32" fill="#fff" opacity=".12"/>
  <rect x="460" y="534" width="104" height="104" rx="32" fill="#fff" opacity=".12"/>
  <rect x="604" y="534" width="104" height="104" rx="32" fill="url(#mint-2)"/>
</g>`;

// 3 — Week strip: 5 day pills, focus day raised mint capsule with glow
const icon3 = `
<rect width="1024" height="1024" rx="224" fill="url(#bg-3)"/>
<rect width="1024" height="1024" rx="224" fill="url(#glow-3)"/>
<ellipse cx="512" cy="820" rx="330" ry="120" fill="#6cf2a0" opacity=".22" filter="url(#soft-3)"/>
<g filter="url(#shadow-3)">
  <rect x="196" y="328" width="108" height="368" rx="54" fill="#fff" opacity=".07" stroke="#8ef5b4" stroke-opacity=".22" stroke-width="3"/>
  <rect x="334" y="286" width="108" height="410" rx="54" fill="#fff" opacity=".09" stroke="#8ef5b4" stroke-opacity=".26" stroke-width="3"/>
  <rect x="472" y="188" width="108" height="508" rx="54" fill="url(#mint-3)"/>
  <rect x="610" y="286" width="108" height="410" rx="56" fill="#fff" opacity=".09" stroke="#8ef5b4" stroke-opacity=".26" stroke-width="3"/>
  <rect x="748" y="328" width="108" height="368" rx="54" fill="#fff" opacity=".07" stroke="#8ef5b4" stroke-opacity=".22" stroke-width="3"/>
  <circle cx="526" cy="242" r="22" fill="#07130d"/>
  <circle cx="526" cy="622" r="22" fill="#07130d" opacity=".85"/>
</g>`;

// 4 — Stacked cards ("daybook"): 3 fanned cards, top mint with calendar dots
const icon4 = `
<rect width="1024" height="1024" rx="224" fill="url(#bg-4)"/>
<rect width="1024" height="1024" rx="224" fill="url(#glow-4)"/>
<g filter="url(#shadow-4)">
  <g transform="rotate(-13 512 540)">
    <rect x="248" y="300" width="520" height="470" rx="112" fill="#fff" opacity=".08" stroke="#8ef5b4" stroke-opacity=".24" stroke-width="3"/>
  </g>
  <g transform="rotate(-5 512 540)">
    <rect x="248" y="300" width="520" height="470" rx="112" fill="#0c1c14" stroke="#8ef5b4" stroke-opacity=".45" stroke-width="3"/>
    <rect x="314" y="384" width="120" height="38" rx="19" fill="#8ef5b4" opacity=".65"/>
    <rect x="314" y="452" width="320" height="20" rx="10" fill="#fff" opacity=".22"/>
    <rect x="314" y="500" width="250" height="20" rx="10" fill="#fff" opacity=".14"/>
  </g>
  <g transform="rotate(10 512 540)">
    <rect x="248" y="318" width="520" height="470" rx="112" fill="url(#mint-4)"/>
    <rect x="236" y="250" width="28" height="0" fill="none"/>
    <g fill="#07130d">
      <rect x="324" y="438" width="96" height="96" rx="28"/>
      <circle cx="372" cy="486" r="20" fill="url(#mint-4)"/>
      <rect x="456" y="438" width="96" height="96" rx="28" opacity=".25"/>
      <rect x="588" y="438" width="96" height="96" rx="28" opacity=".25"/>
      <rect x="324" y="570" width="96" height="96" rx="28" opacity=".25"/>
      <rect x="456" y="570" width="96" height="96" rx="28"/>
      <rect x="588" y="570" width="96" height="96" rx="28" opacity=".25"/>
    </g>
  </g>
</g>`;

// 5 — Sunrise arc: horizon circle + 7 dots + small check; glassy ring
const icon5 = `
<rect width="1024" height="1024" rx="224" fill="url(#bg-5)"/>
<rect width="1024" height="1024" rx="224" fill="url(#glow-5)"/>
<g filter="url(#shadow-5)">
  <circle cx="512" cy="512" r="330" fill="url(#mint-5)" opacity=".16"/>
  <circle cx="512" cy="512" r="330" fill="none" stroke="url(#mint-5)" stroke-width="18"/>
  <path d="M512 232a280 280 0 0 1 242 420" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="10" stroke-linecap="round"/>
  <g fill="url(#mint-5)">
    <circle cx="392" cy="410" r="34"/>
    <circle cx="512" cy="410" r="34"/>
    <circle cx="632" cy="410" r="34" opacity=".35"/>
    <circle cx="392" cy="530" r="34" opacity=".35"/>
    <circle cx="512" cy="530" r="34" opacity=".35"/>
    <circle cx="632" cy="530" r="34"/>
  </g>
  <path d="M414 654l62 62 144-150" fill="none" stroke="url(#mint-5)" stroke-width="46" stroke-linecap="round" stroke-linejoin="round"/>
</g>`;

const icons = [
  { id: 1, name: 'Glass Calendar', svg: icon1 },
  { id: 2, name: 'Bold Mint', svg: icon2 },
  { id: 3, name: 'Week Strip', svg: icon3 },
  { id: 4, name: 'Stacked Cards', svg: icon4 },
  { id: 5, name: 'Sunrise Arc', svg: icon5 },
];

const pageFor = (ic, size = 1024, round = true) => `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:${size}px;height:${size}px;background:transparent}
  svg{display:block;width:${size}px;height:${size}px}
  ${round ? '' : ''}
</style></head><body>
<svg viewBox="0 0 1024 1024" width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
  ${defs(ic.id)}${ic.svg}
  <filter id="grain-${ic.id}"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
  <rect width="1024" height="1024" rx="224" filter="url(#grain-${ic.id})" opacity=".045"/>
  <rect x="6" y="6" width="1012" height="1012" rx="220" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="3"/>
</svg></body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
for (const ic of icons) {
  await page.setContent(pageFor(ic), { waitUntil: 'load' });
  await page.waitForTimeout(80);
  await page.screenshot({ path: resolve(OUT, `icon-${ic.id}.png`), omitBackground: true });
  console.log('icon', ic.id, ic.name);
}
// contact sheet
const sheet = `<!doctype html><html><head><meta charset="utf-8"><title>Daybook icon drafts</title><style>
body{margin:0;background:#0a100d;color:#e9f7ee;font:15px/1.45 ui-sans-serif,system-ui,sans-serif;padding:22px}
h1{font-size:20px;margin:0 0 6px}p{color:#9fb3a5;margin:0 0 20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:20px}
.card{background:#0f1914;border:1px solid #1e3327;border-radius:18px;padding:18px}
.big{width:100%;aspect-ratio:1;border-radius:24%;display:block;box-shadow:0 18px 40px #0008}
.row{display:flex;align-items:center;gap:12px;margin-top:14px}
.small{width:64px;height:64px;border-radius:22%}.smaller{width:40px;height:40px;border-radius:22%}
.light{background:#f4f7f4;border-radius:14px;padding:10px;display:flex;gap:10px;margin-top:12px}
h2{font-size:16px;margin:12px 0 0}small{color:#8da598}
</style></head><body>
<h1>Daybook — 5 icon drafts</h1><p>1024×1024 · squircle preview · Legibility at 64 / 40 px + on light background</p>
<div class="grid">
${icons.map((ic) => `<div class="card"><img class="big" src="icon-${ic.id}.png" alt="${ic.name}"><h2>${ic.id}. ${ic.name}</h2><small>icon-${ic.id}.png</small><div class="row"><img class="small" src="icon-${ic.id}.png" alt=""><img class="smaller" src="icon-${ic.id}.png" alt=""><div class="light"><img class="small" src="icon-${ic.id}.png" alt=""><img class="smaller" src="icon-${ic.id}.png" alt=""></div></div></div>`).join('')}
</div></body></html>`;
writeFileSync(resolve(OUT, 'index.html'), sheet);
await browser.close();
console.log('done');
