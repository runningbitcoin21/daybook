import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { loadedBundleName, servedBundleName } from '@/lib/updateCheck';

export function UpdateBanner({ pollMs = 5 * 60 * 1000 }: { pollMs?: number }) {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const served = await servedBundleName();
      const loaded = loadedBundleName();
      if (!cancelled && served && loaded && served !== loaded) setStale(true);
    };
    void check();
    const timer = window.setInterval(() => void check(), pollMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pollMs]);

  if (!stale) return null;
  return (
    <div
      className="fixed inset-x-0 bottom-16 z-50 mx-auto flex w-fit items-center gap-3 rounded-full border border-border bg-background/95 px-4 py-2 shadow-lg backdrop-blur"
      data-testid="update-banner"
      role="status"
    >
      <span className="text-sm">Neue Version verfügbar</span>
      <Button size="sm" className="h-8" onClick={() => window.location.reload()}>
        <RefreshCw className="h-4 w-4" />
        Neu laden
      </Button>
    </div>
  );
}
