// Category colours: same name → same hue, unrelated names spread, no category
// → neutral dot. Slotting is a pure hash, so it survives reloads.
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_SLOTS,
  NEUTRAL_DOT_CLASS,
  categoryDotClass,
  categoryLabelClass,
  categorySlot,
} from './category';

describe('categorySlot', () => {
  it('is deterministic and case/whitespace insensitive', () => {
    expect(categorySlot('Arbeit')).toBe(categorySlot('Arbeit'));
    expect(categorySlot(' Arbeit ')).toBe(categorySlot('arbeit'));
  });

  it('stays inside the palette', () => {
    for (const name of ['Arbeit', 'Sport', 'Familie', 'Arzt', 'Reise', 'x']) {
      const slot = categorySlot(name);
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(CATEGORY_SLOTS);
    }
  });

  it('spreads different names over several slots', () => {
    const slots = new Set(
      Array.from({ length: 40 }, (_, i) => categorySlot(`Kategorie ${i}`)),
    );
    expect(slots.size).toBeGreaterThan(4);
  });
});

describe('categoryDotClass', () => {
  it('gives one name one stable dot class', () => {
    const first = categoryDotClass('Arbeit');
    expect(first).toBe(categoryDotClass('arbeit '));
    expect(first).toMatch(/^bg-\[var\(--cat-[1-8]\)\]$/);
  });

  it('gives unrelated names different hues', () => {
    expect(categoryDotClass('Arbeit')).not.toBe(categoryDotClass('Sport'));
  });

  it('falls back to the neutral dot without a category', () => {
    expect(categoryDotClass(undefined)).toBe(NEUTRAL_DOT_CLASS);
    expect(categoryDotClass('')).toBe(NEUTRAL_DOT_CLASS);
    expect(categoryDotClass('   ')).toBe(NEUTRAL_DOT_CLASS);
  });
});

describe('categoryLabelClass', () => {
  it('matches the dot slot of the same name', () => {
    const slot = categorySlot('Arbeit');
    expect(categoryDotClass('Arbeit')).toContain(`--cat-${slot + 1}`);
    expect(categoryLabelClass('Arbeit')).toBe(`text-[var(--cat-${slot + 1})]`);
  });

  it('stays muted without a category', () => {
    expect(categoryLabelClass(undefined)).toBe('text-muted-foreground');
  });
});
