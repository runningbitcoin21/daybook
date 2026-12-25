import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(root, 'store-assets/icon-final');
mkdirSync(OUT, { recursive: true });

const glyph = `
  <g filter="url(#sh)">
    <rect x="238" y="252" width="548" height="520" rx="132" fill="#07130d"/>
    <rect x="238" y="252" width="548" height="520" rx="132" fill="url(#gl)"/>
    <rect x="368" y="200" width="78" height="128" rx="39" fill="#07130d"/>
    <rect x="578" y="200" width="78" height="128" rx="39" fill="#07130d"/>
    <rect x="316" y="382" width="104" height="104" rx="32" fill="url(#m2)"/>
    <rect x="460" y="382" width="104" height="104" rx="32" fill="#fff" opacity=".16"/>
    <rect x="604" y="382" width="104" height="104" rx="32" fill="#fff" opacity=".16"/>
    <rect x="316" y="534" width="104" height="104" rx="32" fill="#fff" opacity=".16"/>
    <rect x="460" y="534" width="104" height="104" rx="32" fill="#fff" opacity=".16"/>
    <rect x="604" y="534" width="104" height="104" rx="32" fill="url(#m2)"/>
  </g>`;

const defs = `
  <defs>
    <linearGradient id="m2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c6ffda"/><stop offset=".5" stop-color="#8ef5b4"/><stop offset="1" stop-color="#45cb7f"/></linearGradient>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a4fbc0"/><stop offset=".45" stop-color="#82efaa"/><stop offset="1" stop-color="#3fbf76"/></linearGradient>
    <radialGradient id="gl" cx=".3" cy=".22" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".6" stop-color="#0a3"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></radialGradient>
    <filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="24" stdDeviation="28" flood-color="#06331b" flood-opacity=".42"/></filter>
  </defs>`;

const star = (id) => `<rect width="1024" height="1024" fill="url(#bg)"/><circle cx="330" cy="250" r="430" fill="#fff" opacity=".2" filter="url(#blur)"/>`;
const blur = `<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>`;

const svgStandard = (pad = 44) => {
  const scale = (1024 - pad * 2) / 1024;
  const t = `translate(${512 - 512 * scale} ${512 - 512 * scale}) scale(${scale})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${defs}${blur}${star()}${star()}
  <g transform="${t}">${glyph}</g></svg>`;
};
// maskable: full-bleed mint, glyph inside center ~62% (safe circle)
const maskSvg = (() => {
  const scale = 0.82; const t = `translate(${512 - 512 * scale} ${512 - 512 * scale}) scale(${scale})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${defs}${blur}${star()}${star()}
  <g transform="${t}">${glyph}</g></svg>`;
})();

async function render(svg, file, size = 1024) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><style>html,body{margin:0;width:${size}px;height:${size}px;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}`, { waitUntil: 'load' });
  await page.waitForTimeout(60);
  await page.screenshot({ path: file });
  await browser.close();
}

const f = (n) => resolve(OUT, n);
await render(svgStandard(0), f('master-1024.png'), 1024);
await render(maskSvg, f('master-maskable-1024.png'), 1024);
console.log('master rendered');

// resize with PIL for crisp smaller sizes
execFileSync('python3', ['-c', `
from PIL import Image
import os
root='${OUT}'
def r(src, name, size):
    Image.open(os.path.join(root, src)).convert('RGB').resize((size,size), Image.LANCZOS).save(os.path.join(root, name))
r('master-1024.png','icon-1024.png',1024)
r('master-1024.png','icon-512.png',512)
r('master-1024.png','icon-192.png',192)
r('master-1024.png','icon-180.png',180)
r('master-maskable-1024.png','icon-maskable-512.png',512)
`]);
// copy into public + store, update favicon svg, regenerate Next badges
const cp = (from, to) => writeFileSync(to, execFileSync('cat', [from]));
for (const [src, dst] of [
  ['icon-512.png', 'public/icon-512.png'],
  ['icon-192.png', 'public/icon-192.png'],
  ['icon-180.png', 'public/icon-180.png'],
  ['icon-maskable-512.png', 'public/icon-maskable-512.png'],
  ['icon-1024.png', 'store-assets/icon-1024.png'],
]) cp(f(src), resolve(root, dst));
const fav = svgStandard(120).replace('viewBox="0 0 1024 1024"', 'viewBox="0 0 1024 1024"');
writeFileSync(resolve(root, 'public/icon.svg'), fav);
console.log('public icons updated');
