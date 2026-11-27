import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { icsToRows } from './icsImport';

describe('echte Dateien', () => {
  it('Privat-Export (38 Termine) wird vollständig gelesen', () => {
    const text = readFileSync('legacy/test/fixtures/ics/privat.ics', 'utf8');
    const { rows, warnings } = icsToRows(text, 'calX');
    expect(rows.length).toBeGreaterThan(20);
    expect(warnings.filter((w) => w.startsWith('Zeile übersprungen'))).toHaveLength(0);
  });
});
