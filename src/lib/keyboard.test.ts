import { describe, it, expect } from 'vitest';
import { keyboardCovered } from './keyboard';

describe('keyboardCovered', () => {
  it('ohne Tastatur 0', () => {
    expect(keyboardCovered(915, { height: 915, offsetTop: 0 })).toBe(0);
    expect(keyboardCovered(915, { height: 847, offsetTop: 0 })).toBe(0);
  });
  it('mit Tastatur die verdeckte Höhe', () => {
    expect(keyboardCovered(915, { height: 560, offsetTop: 0 })).toBe(355);
    expect(keyboardCovered(915, { height: 560, offsetTop: 20 })).toBe(335);
  });
});
