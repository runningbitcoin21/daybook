import { describe, it, expect } from 'vitest';
import { clearFormatting, continueListOnEnter, insertCode, insertLink, toggleLinePrefix, wrapSelection } from './noteFormat';

describe('Notiz-Formatierung', () => {
  it('umschließt Auswahl mit ** und löst sie wieder', () => {
    const a = wrapSelection('Hallo Welt', 6, 10, '**');
    expect(a.text).toBe('Hallo **Welt**');
    const b = wrapSelection(a.text, a.start, a.end, '**');
    expect(b.text).toBe('Hallo Welt');
  });

  it('setzt H1/H2 vor die Zeile und wieder weg', () => {
    const a = toggleLinePrefix('Titel\nText', 0, 0, 'h1');
    expect(a.text).toBe('# Titel\nText');
    const b = toggleLinePrefix(a.text, 0, 0, 'h1');
    expect(b.text).toBe('Titel\nText');
    expect(toggleLinePrefix('Titel', 0, 0, 'h2').text).toBe('## Titel');
  });

  it('schaltet Listen und Haken zeilenweise', () => {
    expect(toggleLinePrefix('eins\nzwei', 0, 9, 'ul').text).toBe('- eins\n- zwei');
    expect(toggleLinePrefix('- eins\n- zwei', 0, 11, 'ul').text).toBe('eins\nzwei');
    expect(toggleLinePrefix('eins\nzwei', 0, 9, 'ol').text).toBe('1. eins\n2. zwei');
    expect(toggleLinePrefix('eins', 0, 0, 'task').text).toBe('- [ ] eins');
    expect(toggleLinePrefix('# eins', 0, 0, 'quote').text).toBe('> eins');
  });

  it('macht aus mehrzeiliger Auswahl einen Codeblock, sonst Inline-Code', () => {
    expect(insertCode('x code y', 2, 6).text).toBe('x `code` y');
    expect(insertCode('a\nb\nc', 2, 5).text).toBe('a\n```\nb\nc\n```');
  });

  it('baut einen Markdown-Link', () => {
    expect(insertLink('Siehe hier.', 6, 10, 'example.com').text).toBe('Siehe [hier](https://example.com).');
    expect(insertLink('x', 0, 0, 'https://a.de').text).toBe('[Link](https://a.de)x');
    expect(insertLink('x', 0, 0, '  ').text).toBe('x');
  });

  it('entfernt Formatierung', () => {
    expect(clearFormatting('**fett** und *kursiv*', 0, 19).text).toBe('fett und kursiv');
    expect(clearFormatting('## Titel', 0, 7).text).toBe('Titel');
    expect(clearFormatting('- [ ] Punkt', 0, 10).text).toBe('Punkt');
  });

  it('setzt Listen beim Enter fort und beendet sie bei leerem Punkt', () => {
    const a = continueListOnEnter('- eins', 6);
    expect(a).toEqual({ text: '- eins\n- ', caret: 9 });
    const b = continueListOnEnter('- eins\n- ', 9);
    expect(b).toEqual({ text: '- eins\n', caret: 7 });
    const c = continueListOnEnter('- [x] Milch', 11);
    expect(c).toEqual({ text: '- [x] Milch\n- [ ] ', caret: 18 });
    const d = continueListOnEnter('1. eins', 7);
    expect(d).toEqual({ text: '1. eins\n2. ', caret: 11 });
    expect(continueListOnEnter('normaler Text', 5)).toBeNull();
  });
});
