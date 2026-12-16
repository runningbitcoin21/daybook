import { describe, it, expect } from 'vitest';
import { allTags, checkboxState, cleanTags, inlineTags, noteFileName, parseMarkdownFile, parseSearch, parseStandardNotes, toMarkdown, toggleCheckbox } from './notes';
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
  it('erkennt offene und erledigte Haken', () => {
    expect(checkboxState('- [ ] eins\n- [x] zwei')).toBe('open');
    expect(checkboxState('- [x] eins\n- [X] zwei')).toBe('done');
    expect(checkboxState('nur Text')).toBe('none');
  });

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
