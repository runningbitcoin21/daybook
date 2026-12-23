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
  return 'en';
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
  [/^Pausiert \((\d+)\)$/, (_, n) => `Paused (${n})`],
  [/^Import: (.+)$/, (_, body: string) => 'Import: ' + body.split(' · ').map((seg) => seg
    .replace(/^(\d+) neu$/, '$1 new')
    .replace(/^(\d+) Werte ergänzt$/, '$1 values added')
    .replace(/^(\d+) Auto-Haken entfernt$/, '$1 auto checks removed')
    .replace(/^(\d+) Ziel angelegt$/, '$1 goal added')).join(' · ')],
  [/^Import: (\d+) neu$/, (_, a) => `Import: ${a} new`],
  [/^Import: (\d+) neu · (\d+) Werte ergänzt$/, (_, a, b) => `Import: ${a} new · ${b} values added`],
  [/^Import: (\d+) neu · (\d+) Ziel angelegt$/, (_, a, c) => `Import: ${a} new · ${c} goal added`],
  [/^Import: (\d+) neu · (\d+) Werte ergänzt · (\d+) Ziel angelegt$/, (_, a, b, c) => `Import: ${a} new · ${b} values added · ${c} goal added`],
  [/^Import: (\d+) Werte ergänzt$/, (_, b) => `Import: ${b} values added`],
  [/^Import: (\d+) Werte ergänzt · (\d+) Ziel angelegt$/, (_, b, c) => `Import: ${b} values added · ${c} goal added`],
  [/^Import: (\d+) Ziel angelegt$/, (_, c) => `Import: ${c} goal added`],
  [/^Ziel ([\d.,]+) (.*?) · noch ([\d.,]+) (.*)$/, (_, v, u1, rem, u2) => `Goal ${v} ${u1} · ${rem} ${u2} left`],
  [/^Ziel ([\d.,]+) (.*)$/, (_, v, u) => `Goal ${v} ${u}`],
  [/^noch ([\d.,]+) (?!offen\b)(.*)$/, (_, v, u) => `${v} ${u} left`],
  [/^Start ([\d.,]+) · noch ([\d.,]+) (.*)$/, (_, s, v, u) => `Start ${s} · ${v} ${u} left`],
  [/^Tempo ([+−-]?[\d.,]+)\s*(.*)\/Wo$/, (_, v, u) => `Pace ${v}${u ? ' ' + u : ''}/wk`],
  [/^Prognose (\d{2}\.\d{2}\.)$/, (_, d) => `Forecast ${d}`],
  [/^Prognose Ziel: (\d{2}\.\d{2}\.)$/, (_, d) => `Goal forecast: ${d}`],
  [/^seit (\d{2}\.\d{2}\.)$/, (_, d) => `since ${d}`],
  [/^zuletzt (\d{2}\.\d{2}\.) · (\d+)\/7 Tagen$/, (_, d, n) => `last ${d} · ${n}/7 days`],
  [/^noch kein Eintrag · (\d+)\/7 Tagen$/, (_, n) => `no entry yet · ${n}/7 days`],
  [/^im Rückstand \(Soll ([\d.,]+)\)$/, (_, v) => `behind (target ${v})`],
  [/^Prognose: Ziel ca\. (\d{2}\.\d{2}\.) bei ([\d.,]+) (.*)\/Woche$/, (_, d, v, u) => `Forecast: goal around ${d} at ${v}${u ? ' ' + u : ''}/week`],
  [/^(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag), (\d+)\. (Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) (\d{4})$/, (_, wd, d, mo, y) => {
    const W: Record<string, string> = { Montag: 'Monday', Dienstag: 'Tuesday', Mittwoch: 'Wednesday', Donnerstag: 'Thursday', Freitag: 'Friday', Samstag: 'Saturday', Sonntag: 'Sunday' };
    const M: Record<string, string> = { Januar: 'January', Februar: 'February', März: 'March', April: 'April', Mai: 'May', Juni: 'June', Juli: 'July', August: 'August', September: 'September', Oktober: 'October', November: 'November', Dezember: 'December' };
    return `${W[wd]}, ${M[mo]} ${d}, ${y}`;
  }],
  [/^([+−-]?[\d.,]+) (.*)\/Wo$/, (_, v, u) => `${v} ${u}/wk`],
  [/^(.+) bearbeiten$/, (_, n) => `Edit ${n}`],
  [/^Ziel bearbeiten: (.+)$/, (_, n) => `Edit goal: ${n}`],
  [/^Ziel löschen: (.+)$/, (_, n) => `Delete goal: ${n}`],
  [/^Ziel setzen für (.+)$/, (_, n) => `Set goal for ${n}`],
  [/^(.+): weniger$/, (_, n) => `${n}: less`],
  [/^(.+): mehr$/, (_, n) => `${n}: more`],
  [/^(.+) heute \((.+)\)$/, (_, n, u) => `${n} today (${u})`],
  [/^Aktionen für (.+)$/, (_, n) => `Actions for ${n}`],
  [/^(\d+)% · Ziel ([\d.,]+) · noch ([\d.,]+) (.*)$/, (_, p, v, rem, u) => `${p}% · Goal ${v} · ${rem} ${u} left`],
  [/^Diese Woche · KW (\d+)$/, (_, n) => `This week · W${n}`],
  [/^(\d{1,2}\.)–(\d{1,2}\.) (Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) (\d{4})$/, (_, a, b, mo, y) => `${a}–${b} ${({ Januar: 'January', Februar: 'February', März: 'March', April: 'April', Mai: 'May', Juni: 'June', Juli: 'July', August: 'August', September: 'September', Oktober: 'October', November: 'November', Dezember: 'December' } as Record<string, string>)[mo]} ${y}`],
  [/^(\d{1,2}\. [A-Za-zÄÖÜäöüß.]+\.? \d{4}) – (\d{1,2}\. [A-Za-zÄÖÜäöüß.]+\.? \d{4})$/, (_, a, b) => {
    const short: Record<string, string> = { Januar: 'January', Februar: 'February', März: 'March', April: 'April', Mai: 'May', Juni: 'June', Juli: 'July', August: 'August', September: 'September', Oktober: 'October', November: 'November', Dezember: 'December', Jan: 'Jan', Feb: 'Feb', Mär: 'Mar', Apr: 'Apr', Jun: 'Jun', Jul: 'Jul', Aug: 'Aug', Sep: 'Sep', Okt: 'Oct', Nov: 'Nov', Dez: 'Dec' };
    const tr = (x: string) => x.replace(/(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jan|Feb|Mär|Apr|Jun|Jul|Aug|Sep|Okt|Nov|Dez)/, (m0) => short[m0] ?? m0);
    return `${tr(a)} – ${tr(b)}`;
  }],
  [/^KW (\d+)$/, (_, n) => `W${n}`],
  [/^(\d+) Kalender lokal$/, (_, n) => `${n} local ${n === '1' ? 'calendar' : 'calendars'}`],
  [/^Kalenderwoche (\d+)$/, (_, n) => `Week ${n}`],
  [/^(Mo|Di|Mi|Do|Fr|Sa|So)\., (\d{1,2})\. (Jan|Feb|Mär|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)\.?$/, (_, wd, d, mo) => {
    const W: Record<string,string> = { Mo:'Mon', Di:'Tue', Mi:'Wed', Do:'Thu', Fr:'Fri', Sa:'Sat', So:'Sun' };
    const M: Record<string,string> = { Jan:'Jan', Feb:'Feb', Mär:'Mar', Apr:'Apr', Mai:'May', Jun:'Jun', Jul:'Jul', Aug:'Aug', Sep:'Sep', Okt:'Oct', Nov:'Nov', Dez:'Dec' };
    return `${W[wd]}, ${M[mo]} ${d}`;
  }],
  [/^(Mo|Di|Mi|Do|Fr|Sa|So)\.$/, (_, wd) => ({ Mo:'Mon', Di:'Tue', Mi:'Wed', Do:'Thu', Fr:'Fri', Sa:'Sat', So:'Sun' } as Record<string,string>)[wd]],
  [/^(\d{1,2})\. (Jan|Feb|Mär|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)$/, (_, d, mo) => `${({ Jan:'Jan', Feb:'Feb', Mär:'Mar', Apr:'Apr', Mai:'May', Jun:'Jun', Jul:'Jul', Aug:'Aug', Sep:'Sep', Okt:'Oct', Nov:'Nov', Dez:'Dec' } as Record<string,string>)[mo]} ${d}`],
  [/^(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) (\d{4})$/, (_, mo, y) => `${({ Januar:'January', Februar:'February', März:'March', April:'April', Mai:'May', Juni:'June', Juli:'July', August:'August', September:'September', Oktober:'October', November:'November', Dezember:'December' } as Record<string,string>)[mo]} ${y}`],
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
  [/^Einladung: (.+)$/, (_, n) => `Invite: ${n}`],
  [/^von (.+) · (schreiben|lesen)$/, (_, who, r) => `from ${who} · ${r === 'lesen' ? 'read' : 'write'}`],
  [/^v5: alles aktuell$/, () => 'All up to date'],
  [/^v5: gleiche ab …$/, () => 'Checking …'],
  [/^v5: (\d+)\/(\d+) gesendet …$/, (_, a, b) => `Sending ${a}/${b} …`],
  [/^v5: (\d+) gesendet · (\d+) offen …$/, (_, a, b) => `Sent ${a} · ${b} pending …`],
  [/^v5: hole Seite (\d+) · (\d+) …$/, (_, p, n) => `Fetching page ${p} · ${n} …`],
  [/^v5: Kalender (\S+) · Seite (\d+) · (\d+) …$/, (_, c, p, n) => `Calendar ${c} · page ${p} · ${n} …`],
  [/^v5: (\d+) Einträge wiederhergestellt$/, (_, n) => `${n} entries restored`],
  [/^v5: „(.+)“ wiederhergestellt$/, (_, n) => `“${n}” restored`],
  [/^v5: (\d+) Einträge mit neuem Key re-signiert$/, (_, n) => `${n} entries re-signed with new key`],
  [/^v5: (\d+) Einträge dem richtigen Kalender zugeordnet$/, (_, n) => `${n} entries moved back to their calendar`],
  [/^Signer: (\w+) …$/, (_, k) => `Signer: ${k} …`],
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
