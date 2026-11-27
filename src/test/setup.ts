import { vi } from 'vitest';

// localStorage ist in Node ein Getter — jsdom-Variante durchreichen.
const storage = typeof window !== 'undefined' ? window.localStorage : undefined;
if (storage) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => storage });
}
vi.stubGlobal('location', { href: 'http://localhost:3000/' });
