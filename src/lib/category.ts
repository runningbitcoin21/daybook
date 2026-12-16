// Deterministic category colours for calendar events.
//
// ICS CATEGORIES names map onto a fixed eight-slot palette (design tokens
// --cat-1 … --cat-8 in legacy.css, light and dark variants). The slot is a hash
// of the normalized name, so the same category is always the same hue across
// reloads and devices, and unrelated names spread over the palette. Events
// without a category get a neutral dot instead.
//
// The class lists are static (not interpolated) so Tailwind's scanner sees the
// arbitrary-value classes.

export const CATEGORY_SLOTS = 8;

const DOT_CLASSES = [
  'bg-[var(--cat-1)]',
  'bg-[var(--cat-2)]',
  'bg-[var(--cat-3)]',
  'bg-[var(--cat-4)]',
  'bg-[var(--cat-5)]',
  'bg-[var(--cat-6)]',
  'bg-[var(--cat-7)]',
  'bg-[var(--cat-8)]',
] as const;

const LABEL_CLASSES = [
  'text-[var(--cat-1)]',
  'text-[var(--cat-2)]',
  'text-[var(--cat-3)]',
  'text-[var(--cat-4)]',
  'text-[var(--cat-5)]',
  'text-[var(--cat-6)]',
  'text-[var(--cat-7)]',
  'text-[var(--cat-8)]',
] as const;

/** Neutral dot for uncategorized events. */
export const NEUTRAL_DOT_CLASS = 'bg-muted-foreground/40';

/** Stable 0-based palette slot for a category name (FNV-1a hash). */
export function categorySlot(name: string): number {
  let hash = 0x811c9dc5;
  for (const ch of name.trim().toLowerCase()) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % CATEGORY_SLOTS;
}

export function categoryDotClass(name?: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) return NEUTRAL_DOT_CLASS;
  return DOT_CLASSES[categorySlot(trimmed)];
}

export function categoryLabelClass(name?: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) return 'text-muted-foreground';
  return LABEL_CLASSES[categorySlot(trimmed)];
}
