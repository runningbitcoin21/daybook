import { describe, it, expect } from 'vitest';
import { translateText } from './i18n';

describe('translateText', () => {
  it('de lässt alles unverändert', () => {
    expect(translateText('Einstellungen', 'de')).toBe('Einstellungen');
  });
  it('en: direkte Wörter + Fallback', () => {
    expect(translateText('Einstellungen', 'en')).toBe('Settings');
    expect(translateText('Kalender', 'en')).toBe('Calendar');
    expect(translateText('Unbekannter Text xyz', 'en')).toBe('Unbekannter Text xyz');
  });
  it('en: dynamische Muster', () => {
    expect(translateText('25 von 71 erledigt', 'en')).toBe('25 of 71 done');
    expect(translateText('Erledigt (23)', 'en')).toBe('Done (23)');
    expect(translateText('Alle 4 abgehakt', 'en')).toBe('All 4 checked');
    expect(translateText('vor 5 Min abgeglichen', 'en')).toBe('synced 5 min ago');
    expect(translateText('„Urlaubsliste" gelöscht', 'en')).toBe('“Urlaubsliste” deleted');
    expect(translateText('1 leere Kalender entfernt', 'en')).toBe('1 empty calendars removed');
    expect(translateText('12,3 von 100 MB — fast voll', 'en')).toBe('12,3 of 100 MB — almost full');
    expect(translateText('alle anzeigen (7)', 'en')).toBe('show all (7)');
    expect(translateText('Dunkel · Deutsch', 'en')).toBe('Dark · Deutsch');
    expect(translateText('Montag · ausgeblendet', 'en')).toBe('Monday · hidden');
  });
});
