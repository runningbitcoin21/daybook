import { describe, it, expect } from 'vitest';
import { hasTagInBody, replaceTagInBody } from './tagOps';

describe('Tag im Text', () => {
  it('umbenennen nur das ganze Tag-Wort', () => {
    expect(replaceTagInBody('Text #alt und #alte', 'alt', 'neu')).toBe('Text #neu und #alte');
    expect(replaceTagInBody('Anfang #alt', 'alt', 'neu')).toBe('Anfang #neu');
    expect(replaceTagInBody('#alt/unter', 'alt', 'neu')).toBe('#alt/unter');
  });

  it('löschen entfernt #tag samt Zeilen-Leerzeichen', () => {
    expect(replaceTagInBody('Text #alt   \nNext', 'alt', null)).toBe('Text\nNext');
    expect(replaceTagInBody('a #x b', 'x', null)).toBe('a b');
  });

  it('findet Tags im Text', () => {
    expect(hasTagInBody('foo #alt', 'alt')).toBe(true);
    expect(hasTagInBody('foo #alte', 'alt')).toBe(false);
    expect(hasTagInBody('foo#alt', 'alt')).toBe(false);
    expect(hasTagInBody('foo #alt', 'alt')).toBe(true);
  });
});
