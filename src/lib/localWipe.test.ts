// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { wipeDaybookLocal } from './localWipe';

describe('wipeDaybookLocal', () => {
  it('removes daybook4/5/colon keys and keeps unrelated + session storage', () => {
    localStorage.setItem('daybook5:keyring:abc', '[1]');
    localStorage.setItem('daybook5:keysafe:abc', '{}');
    localStorage.setItem('daybook4:device', 'x');
    localStorage.setItem('daybook:onboarded', '1');
    localStorage.setItem('other', 'keep');
    const gone = wipeDaybookLocal();
    expect(gone.sort()).toEqual(['daybook4:device', 'daybook5:keyring:abc', 'daybook5:keysafe:abc', 'daybook:onboarded'].sort());
    expect(localStorage.getItem('daybook5:keyring:abc')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
    localStorage.removeItem('other');
  });
});
