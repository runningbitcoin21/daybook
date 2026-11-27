import { describe, expect, it } from 'vitest';
import { contentText, isTypeWordText } from './event-text';

describe('isTypeWordText', () => {
  it.each([
    'Termin',
    'termin',
    'Serientermin',
    'Ganztägig',
    'ganztägiger Termin',
    'Kalendereintrag',
    'Termin, Ganztägig',
    'Serientermin · Ganztägig',
    '  Termin  ',
    'Termin (wiederkehrend)',
    'Serientermin… Ganztagstermin…',
    'Ganztagstermin',
    'ganztagstermine',
    'Mehrtagstermin',
    'Serientermine, ganztags',
    'Wiederholung',
  ])('recognises boilerplate: %s', (text) => {
    expect(isTypeWordText(text)).toBe(true);
  });

  it.each([
    'Termin mit Anna',
    'Zahnarzt, bitte Unterlagen mitbringen',
    'Serientermin: jeden Montag Laufen',
    'Einkauf: Milch, Brot',
    'Treffen um 18:00',
  ])('keeps real descriptions: %s', (text) => {
    expect(isTypeWordText(text)).toBe(false);
  });

  it('treats empty text as no boilerplate', () => {
    expect(isTypeWordText('')).toBe(false);
    expect(isTypeWordText(null)).toBe(false);
    expect(isTypeWordText(undefined)).toBe(false);
    expect(isTypeWordText('   ')).toBe(false);
  });
});

describe('contentText', () => {
  it('drops boilerplate', () => {
    expect(contentText('Serientermin')).toBeUndefined();
    expect(contentText('Ganztägig')).toBeUndefined();
  });

  it('keeps and trims real content', () => {
    expect(contentText('  Termin mit Anna ')).toBe('Termin mit Anna');
  });

  it('is undefined for missing text', () => {
    expect(contentText('')).toBeUndefined();
    expect(contentText(null)).toBeUndefined();
  });
});
