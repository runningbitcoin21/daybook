import { describe, it, expect } from 'vitest';
import { allTags, cleanTags, countCheckboxes, inlineTags, noteFileName, parseMarkdownFile, parseSearch, parseStandardNotes, relDate, repairListLines, setAllCheckboxes, splitHits, toMarkdown, toggleCheckbox } from './notes';
import { renderMarkdown } from './markdown';

describe('Notizen: Tags', () => {
  it('säubert Tags und entfernt Doppel', () => {
    expect(cleanTags([' #Projekt ', 'projekt', 'Ideen Sammlung', 'a,b'])).toEqual(['projekt', 'ideen-sammlung', 'a', 'b']);
  });

  it('findet #tags im Text, aber nicht in Codeblöcken', () => {
    const body = 'Text mit #Ideen und #haushalt/einkauf.\n```\n#nicht-code-tag\n```\n`#auch-nicht` und Zahlen #123.';
    expect(inlineTags(body)).toEqual(['ideen', 'haushalt/einkauf']);
  });

  it('verbindet gespeicherte und Inline-Tags', () => {
    expect(allTags(['projekt'], 'heute #idee #projekt')).toEqual(['projekt', 'idee']);
  });
});

describe('Notizen: Checkboxen', () => {
  it('schaltet die n-te Checkbox um', () => {
    const body = '- [ ] Milch\n- [x] Brot\n- [ ] Käse';
    expect(toggleCheckbox(body, 0)).toBe('- [x] Milch\n- [x] Brot\n- [ ] Käse');
    expect(toggleCheckbox(body, 1)).toBe('- [ ] Milch\n- [ ] Brot\n- [ ] Käse');
    expect(toggleCheckbox(body, 5)).toBe(body);
    expect(toggleCheckbox(toggleCheckbox(body, 2), 2)).toBe(body);
  });
});

describe('Notizen: Markdown-Datei', () => {
  it('schreibt Frontmatter und liest es zurück', () => {
    const md = toMarkdown({ title: 'Einkaufsliste: Familie', body: '- Milch\n#haushalt', tags: ['haushalt', 'familie'], updatedAt: Date.UTC(2026, 11, 16, 8) });
    expect(md).toContain('tags: [haushalt, familie]');
    const back = parseMarkdownFile(md, 'irgendwas.md');
    expect(back.title).toBe('Einkaufsliste: Familie');
    expect(back.tags).toEqual(['haushalt', 'familie']);
    expect(back.body).toBe('- Milch\n#haushalt');
  });

  it('nimmt Obsidian-Dateien mit Tags-Liste oder Komma-Liste', () => {
    const obs = '---\ntags:\n  - projekt\n  - idee\n---\n\n# Überschrift\n\nInhalt';
    const parsed = parseMarkdownFile('---\ntags: [projekt, idee]\n---\n\nText', 'vault/Meine Notiz.md');
    expect(parsed.title).toBe('Meine Notiz');
    expect(parsed.tags).toEqual(['projekt', 'idee']);
    expect(parsed.body).toBe('Text');
    expect(parseMarkdownFile('# Titel oben\n\nBody', 'x.md')).toMatchObject({ title: 'Titel oben', body: 'Body' });
    expect(obs).toContain('# Überschrift');
  });

  it('macht sichere Dateinamen', () => {
    expect(noteFileName({ title: 'a/b:c*?', id: 'x' })).toBe('a b c.md');
    expect(noteFileName({ title: '   ', id: 'x' })).toBe('Notiz.md');
  });
});

describe('Notizen: Standard-Notes-Import', () => {
  it('liest Klartext-Export (JSON) mit Titel/Text/Typ', () => {
    const json = JSON.stringify({
      items: [
        { content_type: 'Note', content: { title: 'A', text: 'Markdown **Text**' }, created_at: '2026-01-02T03:04:05.000Z' },
        { content_type: 'Note', content: { note: { title: 'B', text: 'Neu' } } },
        { content_type: 'Tag', content: { title: 'x', tag: 'y' } },
      ],
    });
    const out = parseStandardNotes(json);
    expect(out[0]).toMatchObject({ title: 'A', body: 'Markdown **Text**' });
    expect(out[0].tags).toContain('standard-notes');
    expect(out[0].createdAt).toBe(Date.parse('2026-01-02T03:04:05.000Z'));
    expect(out[1]).toMatchObject({ title: 'B', body: 'Neu' });
    expect(parseStandardNotes('kein json')).toEqual([]);
  });
});

describe('Notizen: Markdown lesen', () => {
  it('entfernt Skripte und macht Checkboxen anklickbar', () => {
    const html = renderMarkdown('# Titel\n\n- [x] fertig\n- [ ] offen\n\n<script>alert(1)</script>\n[Link](https://example.com)');
    expect(html).toContain('<h1');
    expect(html).not.toContain('<script');
    expect(html).toContain('class="md-check done" data-checkbox="0"');
    expect(html).toContain('class="md-check" data-checkbox="1"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

describe('Notizen: Filter und Suche', () => {
  it('liest Operatoren tag:, -tag:, -wort und "Phrase"', () => {
    const p = parseSearch('tag:Projekt -tag:alt "zwei Wörter" begriff -raus');
    expect(p.tags).toEqual(['projekt']);
    expect(p.notTags).toEqual(['alt']);
    expect(p.terms).toEqual(['zwei wörter', 'begriff']);
    expect(p.exclude).toEqual(['raus']);
  });

  it('Suchbegriffe ohne Operatoren bleiben einfache Begriffe', () => {
    expect(parseSearch('Milch kaufen')).toEqual({ tags: [], notTags: [], exclude: [], terms: ['milch', 'kaufen'] });
  });
});

describe('relDate / splitHits', () => {
  it('relative Zeitangaben', () => {
    const now = new Date(2026, 11, 16, 15, 0, 0).getTime();
    expect(relDate(now - 20_000, now)).toBe('gerade eben');
    expect(relDate(now - 5 * 60_000, now)).toBe('vor 5 Min.');
    expect(relDate(new Date(2026, 11, 16, 9, 30).getTime(), now)).toBe('heute, 09:30');
    expect(relDate(new Date(2026, 11, 15, 20, 0).getTime(), now)).toBe('gestern, 20:00');
    expect(relDate(new Date(2026, 11, 12, 10, 0).getTime(), now)).toBe('vor 4 Tagen');
    expect(relDate(new Date(2026, 10, 1, 10, 0).getTime(), now)).toMatch(/2026/);
  });
  it('hebt Treffer hervor (auch Groß/klein)', () => {
    expect(splitHits('Einkauf Milch', ['milch'])).toEqual([
      { t: 'Einkauf ', hit: false },
      { t: 'Milch', hit: true },
    ]);
    expect(splitHits('abc', [])).toEqual([{ t: 'abc', hit: false }]);
  });
});

describe('repairListLines', () => {
  it('macht nackte Zeilen in einer Hakenliste zu Hakenpunkten', () => {
    const md = '- [ ] Equipment\nThule\nKinderwagen\n- [ ] Buggy\nKraxe\n- [ ] Kühlbox';
    expect(repairListLines(md)).toBe('- [ ] Equipment\n- [ ] Thule\n- [ ] Kinderwagen\n- [ ] Buggy\n- [ ] Kraxe\n- [ ] Kühlbox');
  });
  it('lässt Absätze, Überschriften, Code und Einrückungen in Ruhe', () => {
    const md = '- [ ] A\n  - [ ] Kind\n\nAbsatz\n\n# Titel\n\n- Punkt\n  weiter\n- [ ] B';
    expect(repairListLines(md)).toBe(md);
  });
  it('nummerierte Liste zählt weiter', () => {
    expect(repairListLines('1. eins\nzwei\ndrei')).toBe('1. eins\n2. zwei\n3. drei');
  });
});

describe('countCheckboxes / setAllCheckboxes', () => {
  const md = '# Liste\n- [ ] a\n- [x] b\n  - [ ] c\n- kein Haken\n* [X] d';
  it('zählt total/checked', () => {
    expect(countCheckboxes(md)).toEqual({ total: 4, checked: 2 });
    expect(countCheckboxes('nur Text')).toEqual({ total: 0, checked: 0 });
  });
  it('setzt alle und entfernt alle, Rest bleibt', () => {
    expect(setAllCheckboxes(md, true)).toBe('# Liste\n- [x] a\n- [x] b\n  - [x] c\n- kein Haken\n* [x] d');
    expect(setAllCheckboxes(setAllCheckboxes(md, true), false)).toBe('# Liste\n- [ ] a\n- [ ] b\n  - [ ] c\n- kein Haken\n* [ ] d');
  });
});
