// Imported ICS files often carry boilerplate in DESCRIPTION that only repeats
// the event TYPE ("Termin", "Serientermin", "Ganztägig", "Kalendereintrag" —
// also combined). Repeating that on every agenda row is noise; a real
// description keeps its lines. Location gets the same treatment because
// exports put the same placeholders there.
//
// The rule is deliberately narrow: the text is boilerplate only when it
// contains nothing but type words (plus separators/punctuation). One foreign
// word — "Termin mit Anna" — and it stays.

/** Words that describe the kind of entry instead of its content. */
const TYPE_WORDS = new Set([
  'termin',
  'termine',
  'termins',
  'serientermin',
  'serientermine',
  'serientermins',
  'ganztag',
  'ganztags',
  'ganztagig',
  'ganztagige',
  'ganztagiger',
  'ganztagiges',
  'ganztagstermin',
  'ganztagstermine',
  'ganztagsterminen',
  'mehrtagstermin',
  'mehrtagstermine',
  'kalendereintrag',
  'kalendereintrage',
  'kalendereintrags',
  'wiederkehrend',
  'wiederkehrende',
  'wiederholung',
  'wiederholend',
  'event',
  'ereignis',
  'eintrag',
]);

/** Compound/derived forms too regular for the list (ganztags…, wiederhol…). */
const TYPE_PATTERN = /^(?:ganztag\w*|mehrtag\w*|wiederhol\w*|termin\w*|serientermin\w*|kalendereintrag\w*)$/;

/** Lowercase and fold German umlauts so "Ganztägig" matches its plain form. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss');
}

/**
 * True when `text` consists only of entry-type boilerplate, e.g. "Termin",
 * "Serientermin", "Ganztägig", "Termin · Ganztägig". False for empty text and
 * for anything carrying real content.
 */
export function isTypeWordText(text: string | null | undefined): boolean {
  if (!text) return false;
  const words = normalise(text)
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  return words.every((word) => TYPE_WORDS.has(word) || TYPE_PATTERN.test(word));
}

/** `text` when it says something beyond the entry type, otherwise undefined. */
export function contentText(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed || isTypeWordText(trimmed)) return undefined;
  return trimmed;
}
