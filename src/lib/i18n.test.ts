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
    expect(translateText('Jetzt syncen', 'en')).toBe('Sync now');
    expect(translateText('Alles aktuell', 'en')).toBe('All up to date');
    expect(translateText('v5: alles aktuell', 'en')).toBe('All up to date');
    expect(translateText('Kalenderwoche 52', 'en')).toBe('Week 52');
    expect(translateText('Di., 22. Dez.', 'en')).toBe('Tue, Dec 22');
    expect(translateText('3 Kalender lokal', 'en')).toBe('3 local calendars');
    expect(translateText('Person einladen', 'en')).toBe('Invite a person');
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
  it('Messwert-Texte', () => {
    expect(translateText('Ziel 75,0 kg · noch 3,7 kg', 'en')).toBe('Goal 75,0 kg · 3,7 kg left');
    expect(translateText('noch 10 offen', 'en')).toBe('10 left');
    expect(translateText('noch 3,7 kg', 'en')).toBe('3,7 kg left');
    expect(translateText('Prognose Ziel: 22.02.', 'en')).toBe('Goal forecast: 22.02.');
    expect(translateText('Prognose: Ziel ca. 22.02. bei 0,4 kg/Woche', 'en')).toBe('Forecast: goal around 22.02. at 0,4 kg/week');
    expect(translateText('Pausiert (2)', 'en')).toBe('Paused (2)');
    expect(translateText('Import: 11 neu · 44 Werte ergänzt · 1 Ziel angelegt', 'en')).toBe('Import: 11 new · 44 values added · 1 goal added');
    expect(translateText('Gewicht bearbeiten', 'en')).toBe('Edit Gewicht');
    expect(translateText('Freitag, 18. Dezember 2026', 'en')).toBe('Friday, December 18, 2026');
    expect(translateText('Import: 11 neu · 38 Auto-Haken entfernt · 1 Ziel angelegt', 'en')).toBe('Import: 11 new · 38 auto checks removed · 1 goal added');
    expect(translateText('Diese Woche · KW 51', 'en')).toBe('This week · W51');
    expect(translateText('14.–20. Dezember 2026', 'en')).toBe('14.–20. December 2026');
    expect(translateText('28. Sep. 2026 – 4. Okt. 2026', 'en')).toBe('28. Sep. 2026 – 4. Oct. 2026');
  });
});
