// Calendar colours: a fixed palette the user picks from, rendered as a dot
// next to every event of that calendar. The classes are static so Tailwind's
// scanner sees the arbitrary-value utilities; the hues live as --cal-N tokens
// in legacy.css with a light and a dark variant.
//
// A calendar dot and a category dot can both appear on one row: the calendar
// colour answers "where from", the category colour answers "what about".

export interface CalendarColor {
  key: string;
  label: string;
  dotClass: string;
  /** Ring colour for the selected swatch in the picker. */
  swatchClass: string;
}

// Every class is written out literally: Tailwind cannot see a class that is
// only assembled from a template string, and a missing utility class renders
// the dot fully transparent.
export const CALENDAR_COLORS: CalendarColor[] = [
  { key: 'anthrazit', label: 'Anthrazit', dotClass: 'bg-[var(--cal-1)]', swatchClass: 'bg-[var(--cal-1)]' },
  { key: 'blau', label: 'Blau', dotClass: 'bg-[var(--cal-2)]', swatchClass: 'bg-[var(--cal-2)]' },
  { key: 'tuerkis', label: 'Türkis', dotClass: 'bg-[var(--cal-3)]', swatchClass: 'bg-[var(--cal-3)]' },
  { key: 'gruen', label: 'Grün', dotClass: 'bg-[var(--cal-4)]', swatchClass: 'bg-[var(--cal-4)]' },
  { key: 'oliv', label: 'Oliv', dotClass: 'bg-[var(--cal-5)]', swatchClass: 'bg-[var(--cal-5)]' },
  { key: 'gelb', label: 'Gelb', dotClass: 'bg-[var(--cal-6)]', swatchClass: 'bg-[var(--cal-6)]' },
  { key: 'orange', label: 'Orange', dotClass: 'bg-[var(--cal-7)]', swatchClass: 'bg-[var(--cal-7)]' },
  { key: 'rot', label: 'Rot', dotClass: 'bg-[var(--cal-8)]', swatchClass: 'bg-[var(--cal-8)]' },
  { key: 'lila', label: 'Lila', dotClass: 'bg-[var(--cal-9)]', swatchClass: 'bg-[var(--cal-9)]' },
];

export const DEFAULT_CALENDAR_COLOR = 'anthrazit';

const BY_KEY = new Map(CALENDAR_COLORS.map((c) => [c.key, c]));

/** Palette entry for a stored key, falling back to the default colour. */
export function calendarColor(key: string | undefined): CalendarColor {
  return BY_KEY.get(key ?? '') ?? BY_KEY.get(DEFAULT_CALENDAR_COLOR) ?? CALENDAR_COLORS[0];
}

/** Dot class for a stored colour key. */
export function calendarDotClass(key: string | undefined): string {
  return calendarColor(key).dotClass;
}
