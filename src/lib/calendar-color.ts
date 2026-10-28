// Calendar colours: a fixed palette the user picks from, rendered as a dot
// next to every event of that calendar. The classes are static so Tailwind's
// scanner sees the arbitrary-value utilities; the hues live as --cal-N tokens
// in index.css with a light and a dark variant.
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

const entry = (key: string, label: string, n: number): CalendarColor => ({
  key,
  label,
  dotClass: `bg-[var(--cal-${n})]`,
  swatchClass: `bg-[var(--cal-${n})]`,
});

export const CALENDAR_COLORS: CalendarColor[] = [
  entry('anthrazit', 'Anthrazit', 1),
  entry('blau', 'Blau', 2),
  entry('tuerkis', 'Türkis', 3),
  entry('gruen', 'Grün', 4),
  entry('oliv', 'Oliv', 5),
  entry('gelb', 'Gelb', 6),
  entry('orange', 'Orange', 7),
  entry('rot', 'Rot', 8),
  entry('lila', 'Lila', 9),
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
