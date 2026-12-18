// Hell / Dunkel / System. Dark bleibt Standard (bisheriges Verhalten).
import { useSyncExternalStore } from 'react';

export type ThemeSetting = 'dark' | 'light' | 'system';
const STORAGE_KEY = 'daybook4:theme';

function initial(): ThemeSetting {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'dark' || v === 'light' || v === 'system') return v;
  } catch {
    /* egal */
  }
  return 'dark';
}

let setting: ThemeSetting = initial();
const listeners = new Set<() => void>();
const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function resolved(s: ThemeSetting = setting): 'dark' | 'light' {
  if (s === 'system') return mq?.matches ? 'dark' : 'light';
  return s;
}

function apply(): void {
  if (typeof document === 'undefined') return;
  const r = resolved();
  const root = document.documentElement;
  root.classList.toggle('dark', r === 'dark');
  root.style.colorScheme = r;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', r === 'dark' ? '#0b0f14' : '#f7f8fa');
}

export function getThemeSetting(): ThemeSetting {
  return setting;
}

export function getResolvedTheme(): 'dark' | 'light' {
  return resolved();
}

export function setThemeSetting(next: ThemeSetting): void {
  if (next === setting) return;
  setting = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* egal */
  }
  apply();
  for (const l of listeners) l();
}

export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useThemeSetting(): ThemeSetting {
  return useSyncExternalStore(subscribeTheme, getThemeSetting, getThemeSetting);
}

/** Beim Start aufrufen; lauscht für „System" auf OS-Wechsel. */
export function startTheme(): void {
  apply();
  mq?.addEventListener?.('change', () => {
    if (setting === 'system') {
      apply();
      for (const l of listeners) l();
    }
  });
}
