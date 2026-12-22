import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { translateText } from './i18n';

// UI strings that must have an English translation. Catches forgotten keys in
// the core sync/share/settings surfaces without parsing the whole app.
const FILES = [
  'src/components/daybook/SettingsPane.tsx',
  'src/components/daybook/ShareCalendarDialog.tsx',
  'src/components/daybook/CalendarDialog.tsx',
  'src/components/daybook/Onboarding.tsx',
  'src/components/daybook/InviteBanner.tsx',
];
const SKIP = /^(https?:|wss:|DB5|npub1|de$|en$|#[0-9a-fA-F]{3,8}$|\d|[-0-9 .:]+$|relay\.|Promise$|unknown \| Promise$|Daybook$|Name$)/;
function collect(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:placeholder|aria-label|title|alt)="([^"]{2,120})"/g)) out.add(m[1]);
  for (const m of src.matchAll(/(?:title|description): '([^']{2,140})'/g)) out.add(m[1]);
  for (const m of src.matchAll(/>([^<>{}\n]*[A-Za-zÄÖÜäöüß][^<>{}\n]*)</g)) out.add(m[1].trim());
  return [...out].filter((t) => t.length > 1 && !t.includes('${') && !SKIP.test(t) && !/^[A-Z_]+$/.test(t));
}
describe('EN coverage for core UI surfaces', () => {
  it('every static string translates', () => {
    const missing: string[] = [];
    for (const f of FILES) for (const t of collect(readFileSync(f, 'utf8'))) if (translateText(t, 'en') === t) missing.push(`${f}: ${t}`);
    expect(missing).toEqual([]);
  });
});
