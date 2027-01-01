#!/usr/bin/env node
// Budget: sum of initial modulepreload chunks <= 330 KB gz for stable AND next.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
const root = process.cwd();
function budget(dirRel, label) {
  const dir = join(root, dirRel, 'assets');
  const htmlPath = join(root, dirRel, 'index.html');
  if (!existsSync(htmlPath)) { if (label === 'next') { console.log('next: no build yet (skipped)'); return true; } console.error(`${label}: index.html missing`); return false; }
  const html = readFileSync(htmlPath, 'utf8');
  const initial = new Set([...html.matchAll(/href="[^"]*\/assets\/([^"]+\.js)"/g)].map((m) => m[1]));
  const assetsDir = dirRel === 'dist/next' ? dir : join(root, 'dist/assets');
  for (const f of readdirSync(assetsDir)) if (/^index-.*\.js$/.test(f)) initial.add(f);
  const rows = [...initial].filter((f) => existsSync(join(assetsDir, f))).map((f) => {
    const raw = readFileSync(join(assetsDir, f));
    return { f, gz: gzipSync(raw).length };
  }).sort((a, b) => b.gz - a.gz);
  for (const r of rows) console.log(`${label} ${(r.gz / 1024).toFixed(1)} KB gz  ${r.f}`);
  const sum = rows.reduce((a, r) => a + r.gz, 0);
  console.log(`${label.toUpperCase()} INITIAL ${(sum / 1024).toFixed(1)} KB gz (budget 330, chunks ${rows.length})`);
  return sum <= 330 * 1024;
}
const okS = budget('dist', 'stable');
const okN = budget('dist/next', 'next');
if (!okS || !okN) { console.error('bundle budget exceeded'); process.exit(1); }
