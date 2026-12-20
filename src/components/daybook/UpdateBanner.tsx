import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { loadedBundleName, servedBundleName } from '@/lib/updateCheck';
import { report } from '@/lib/sync';

const SNOOZE_KEY = 'daybook4:updateSnooze';
const SNOOZE_MS = 30 * 60 * 1000;

function snoozed(hash: string): boolean {
  try {
    const raw = localStorage.getItem(SNOOZE_KEY);
    if (!raw) return false;
    const v = JSON.parse(raw) as { hash?: string; until?: number };
    return v.hash === hash && typeof v.until === 'number' && v.until > Date.now();
  } catch {
    return false;
  }
}

export function UpdateBanner({ pollMs = 30 * 1000 }: { pollMs?: number }) {
  const [stale, setStale] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      // Nur im sichtbaren Tab fragen — Hintergrund-Tabs nerven nicht.
      if (document.visibilityState !== 'visible') return;
      const served = await servedBundleName();
      const loaded = loadedBundleName();
      if (!cancelled && served && loaded && served !== loaded && !snoozed(served)) {
        report('banner', { loaded, served });
        setStale(served);
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), pollMs);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [pollMs]);

  // Auto-reload once the user is idle (no focused editable, no dialog) — no manual version bumps.
  useEffect(() => {
    if (!stale) return;
    const reload = () => {
      if (document.visibilityState !== 'visible') return;
      const el = document.activeElement;
      const editing = el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if (editing || document.querySelector('[role="dialog"]')) return;
      window.location.reload();
    };
    const t = window.setTimeout(reload, 1500);
    const iv = window.setInterval(reload, 5000);
    return () => { window.clearTimeout(t); window.clearInterval(iv); };
  }, [stale]);

  if (!stale) return null;
  return (
    <div
      className="fixed inset-x-0 bottom-16 z-50 mx-auto flex w-fit items-center gap-2 rounded-full border border-border bg-background/95 px-3 py-2 shadow-lg backdrop-blur"
      data-testid="update-banner"
      role="status"
    >
      <span className="pl-1 text-sm">Neue Version verfügbar</span>
      <Button size="sm" className="h-8" onClick={() => window.location.reload()}>
        <RefreshCw className="h-4 w-4" />
        Neu laden
      </Button>
      <button
        type="button"
        aria-label="Später erinnern"
        className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => {
          try {
            localStorage.setItem(SNOOZE_KEY, JSON.stringify({ hash: stale, until: Date.now() + SNOOZE_MS }));
          } catch {
            /* egal */
          }
          setStale(null);
        }}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
