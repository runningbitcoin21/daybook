#!/usr/bin/env node
// F-13 budget: initial entry <= 260 KB gzip; print top chunks.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
const dir = join(process.cwd(), 'dist/assets');
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
const rows = files.map((f) => {
  const raw = readFileSync(join(dir, f));
  return { f, gz: gzipSync(raw).length, raw: raw.length };
}).sort((a, b) => b.gz - a.gz);
for (const r of rows.slice(0, 6)) console.log(`${(r.gz / 1024).toFixed(1)} KB gz  ${r.f}`);
const entry = rows.find((r) => /^index-.*\.js$/.test(r.f));
if (!entry) { console.error('no entry chunk'); process.exit(1); }
console.log(`ENTRY ${(entry.gz / 1024).toFixed(1)} KB gz (budget 260)`);
if (entry.gz > 260 * 1024) { console.error('bundle budget exceeded'); process.exit(1); }
