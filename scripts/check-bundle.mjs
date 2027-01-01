#!/usr/bin/env node
// F-13/F-33 budget: sum of initial modulepreload chunks <= 330 KB gz.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
const root = process.cwd();
const dir = join(root, 'dist/assets');
const html = readFileSync(join(root, 'dist/index.html'), 'utf8');
const preloads = [...html.matchAll(/href="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
const initial = new Set(preloads);
// entry chunk is always part of the initial graph
for (const f of readdirSync(dir)) if (/^index-.*\.js$/.test(f)) initial.add(f);
const rows = [...initial].filter((f) => readdirSync(dir).includes(f)).map((f) => {
  const raw = readFileSync(join(dir, f));
  return { f, gz: gzipSync(raw).length, raw: raw.length };
}).sort((a, b) => b.gz - a.gz);
for (const r of rows) console.log(`${(r.gz / 1024).toFixed(1)} KB gz  ${r.f}`);
const sum = rows.reduce((a, r) => a + r.gz, 0);
console.log(`INITIAL ${(sum / 1024).toFixed(1)} KB gz (budget 330, chunks ${rows.length})`);
if (sum > 330 * 1024) { console.error('initial bundle budget exceeded'); process.exit(1); }
