import { describe, it, expect } from 'vitest';
import { renderMarkdown } from './markdown';

const md = [
  '## Allgemein',
  '- [x] Brot',
  '- [ ] Butter',
  '## Bruno',
  '- [ ] Windeln',
  '- [x] Loeffel',
].join('\n');

describe('renderMarkdown Check-Ansichten', () => {
  it('all: alles bleibt oben, Indizes 0..3', () => {
    const html = renderMarkdown(md, 'all');
    expect(html).not.toContain('md-done');
    expect(html.indexOf('Brot')).toBeLessThan(html.indexOf('Butter'));
    expect(html.match(/data-checkbox="(\d)"/g)).toEqual(['data-checkbox="0"', 'data-checkbox="1"', 'data-checkbox="2"', 'data-checkbox="3"']);
  });
  it('bottom: Abgehakte in Erledigt (2), Kontext-Marke, Indizes bleiben 0/3', () => {
    const html = renderMarkdown(md, 'bottom');
    expect(html).toContain('md-done');
    expect(html).toContain('Erledigt (2)');
    // oben nur noch offene
    const top = html.slice(0, html.indexOf('md-done'));
    expect(top).toContain('Butter');
    expect(top).not.toContain('Brot');
    expect(top).not.toContain('Loeffel');
    const done = html.slice(html.indexOf('md-done'));
    expect(done.indexOf('Brot')).toBeLessThan(done.indexOf('Loeffel'));
    expect(done).toContain('Allgemein · ');
    expect(done).toContain('Bruno · ');
    // Klick-Indizes = Quellreihenfolge
    expect(done).toContain('data-checkbox="0"');
    expect(done).toContain('data-checkbox="3"');
    // leere Überschrift Allgemein/Bruno oben aufgeräumt? Bruno hat noch Windeln → bleibt
    expect(top).toContain('Bruno');
  });
  it('bottom: leere Sektion-Überschrift verschwindet', () => {
    const html = renderMarkdown('## Kinder\n- [x] Muetze\n\nText danach', 'bottom');
    const top = html.slice(0, html.indexOf('md-done'));
    expect(top).not.toContain('Kinder');
    expect(html).toContain('Erledigt (1)');
  });
});
