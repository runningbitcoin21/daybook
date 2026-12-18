// Leichtgewichtiges i18n: Quelle ist immer der deutsche Text; en.ts mappt
// Deutsch → Englisch. Weitere Sprachen = weiteres Wörterbuch in i18n/<lang>.ts
// plus ein Eintrag in LANGS/translateText.
import { useCallback, useSyncExternalStore } from 'react';
import en from './i18n/en';

export type Lang = 'de' | 'en';

export const LANGS: { id: Lang; label: string }[] = [
  { id: 'de', label: 'Deutsch' },
  { id: 'en', label: 'English' },
];

const STORAGE_KEY = 'daybook4:lang';
const DICTS: Record<Exclude<Lang, 'de'>, Record<string, string>> = { en };

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'de' || saved === 'en') return saved;
  } catch {
    /* egal */
  }
  return 'de';
}

let current: Lang = initialLang();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* egal */
  }
  document.documentElement.lang = lang;
  for (const l of listeners) l();
}

export function subscribeLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Dynamische Texte (Zahlen, Namen) — Muster statt jedes Einzelstring.
const PATTERNS_EN: [RegExp, (...m: string[]) => string][] = [
  [/^(\d+) von (\d+) erledigt$/, (_, a, b) => `${a} of ${b} done`],
  [/^(\d+(?:[.,]\d+)?) von (\d+) MB( — fast voll)?$/, (_, a, b, full) => `${a} of ${b} MB${full ? ' — almost full' : ''}`],
  [/^Erledigt \((\d+)\)$/, (_, n) => `Done (${n})`],
  [/^Alle (\d+) abgehakt$/, (_, n) => `All ${n} checked`],
  [/^vor (\d+) Min abgeglichen$/, (_, n) => `synced ${n} min ago`],
  [/^(\d+) leere Kalender entfernt$/, (_, n) => `${n} empty calendars removed`],
  [/^(\d+) leere Konten entfernt$/, (_, n) => `${n} empty accounts removed`],
  [/^alle anzeigen \((\d+)\)$/, (_, n) => `show all (${n})`],
  [/^„(.+)" gelöscht$/, (_, name) => `“${name}” deleted`],
  [/^(\d+) Aufgaben?$/, (_, n) => `${n} ${n === '1' ? 'task' : 'tasks'}`],
  [/^(\d+) Notizen?$/, (_, n) => `${n} ${n === '1' ? 'note' : 'notes'}`],
  [/^(\d+) Kontakte?$/, (_, n) => `${n} ${n === '1' ? 'contact' : 'contacts'}`],
  [/^(\d+) (Tag|Tage|Woche|Wochen|Monat|Monate)$/, (_, n, unit) => {
    const u = (unit as string).replace(/e$/, '');
    return `${n} ${u.toLowerCase()}${n === '1' ? '' : 's'}`;
  }],
  [/^Alle (\d+) (Tage|Wochen|Monate)$/, (_, n, unit) => `All ${n} ${(unit as string).toLowerCase()}`],
  [/^(\d+) offen · (\d+) heute fällig$/, (_, a, b) => `${a} open · ${b} due today`],
  [/^Heute nichts fällig · (\d+) irgendwann$/, (_, n) => `Nothing due today · ${n} someday`],
  [/^(\d+) (Gerät|Geräte)$/, (_, n) => `${n} ${n === '1' ? 'device' : 'devices'}`],
  [/^([+-]?\d+)% vs\. Vorwoche$/, (_, n) => `${n}% vs. last week`],
  [/^\+(\d+) vor (.+)$/, (_, n, name) => `+${n} ahead of ${name}`],
  [/^[−-](\d+) zurück$/, (_, n) => `${n} behind`],
  [/^Beide (\d+)\/7 Tage ✓$/, (_, n) => `Both ${n}/7 days ✓`],
  [/^Paar-Streak: (\d+) (Tag|Tage)$/, (_, n, u) => `Together streak: ${n} ${u === 'Tag' ? 'day' : 'days'}`],
  [/^noch (\d+) offen$/, (_, n) => `${n} left`],
  [/^(\d+) beste Streak$/, (_, n) => `${n} best streak`],
  [/^Stärke (\d+)$/, (_, n) => `Strength ${n}`],
  [/^im Rückstand \(Soll (\d+)\)$/, (_, n) => `behind (target ${n})`],
  [/^Aktionen für (.+)$/, (_, name) => `Actions for ${name}`],
  [/^Ziel bearbeiten: (.+)$/, (_, name) => `Edit goal: ${name}`],
  [/^Ziel löschen: (.+)$/, (_, name) => `Delete goal: ${name}`],
  [/^Meilenstein entfernen: (.+)$/, (_, name) => `Remove milestone: ${name}`],
  [/^(\d+) Mal pro Woche$/, (_, n) => `${n}× per week`],
  [/^Geteilt in „(.+)" — alle Mitglieder sehen es und ihr vergleicht euch im Dashboard\.$/, (_, name) => `Shared in “${name}” — all members see it and you compare on the dashboard.`],
  [/^Privat in „(.+)" — sichtbar nur für dich\.$/, (_, name) => `Private in “${name}” — visible only to you.`],
  [/^Fällig: (.+)$/, (_, d) => `Due: ${d}`],
];

/** Einen UI-Text übersetzen (bereits interpolierte Strings). */
export function translateText(raw: string, lang: Lang = current): string {
  if (lang === 'de') return raw;
  const dict = DICTS[lang];
  const direct = dict[raw];
  if (direct) return direct;
  for (const [re, fn] of PATTERNS_EN) {
    const m = re.exec(raw);
    if (m) return fn(...m);
  }
  // Zusammengesetzte Zusammenfassungen („Dunkel · Deutsch") stückweise.
  if (raw.includes(' · ')) {
    const parts = raw.split(' · ');
    const mapped = parts.map((p) => dict[p] ?? p);
    if (mapped.some((p, i) => p !== parts[i])) return mapped.join(' · ');
  }
  return raw;
}

/** Reaktiver Sprachstand (Re-Render bei Umschalten). */
export function useLang(): Lang {
  return useSyncExternalStore(subscribeLang, getLang, getLang);
}

/** t('Kalender') liest den aktuellen Sprachstand. */
export function useT(): (text: string, lang?: Lang) => string {
  const lang = useSyncExternalStore(subscribeLang, getLang, getLang);
  return useCallback((text: string, l: Lang = lang) => translateText(text, l), [lang]);
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = current;
}
