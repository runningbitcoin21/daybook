// Sicherheitsnetz gegen stillen Datenverlust: iOS/Safari wirft Website-Daten
// nach längerer Nichtnutzung weg. Meldet sich, wenn die Pause lang war oder
// der Speicher knapp wird.
import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

const KEY = 'daybook4:lastSeen';
const GAP_DAYS = 5;

export interface StorageHintProps {
  onBackup: () => void | Promise<void>;
}

export function StorageHint({ onBackup }: StorageHintProps) {
  const [reason, setReason] = useState<'' | 'pause' | 'tight'>('');
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const now = Date.now();
    const last = Number(localStorage.getItem(KEY) ?? 0);
    localStorage.setItem(KEY, String(now));
    if (last && now - last > GAP_DAYS * 86_400_000) window.setTimeout(() => setReason('pause'), 0);

    void (async () => {
      try {
        await navigator.storage?.persist?.();
        const est = await navigator.storage?.estimate?.();
        if (est?.usage && est.quota && est.usage / est.quota > 0.9) setReason((r) => r || 'tight');
      } catch {
        /* egal */
      }
    })();
  }, []);

  if (!reason || dismissed) return null;

  return (
    <div
      className="mx-auto mt-2 flex w-[calc(100%-1.5rem)] max-w-3xl items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
      role="status"
    >
      <span className="min-w-0 flex-1">
        {reason === 'pause'
          ? 'Lange nicht geöffnet — iOS kann lokale Daten löschen. Jetzt eine Sicherung laden?'
          : 'Der Gerätespeicher wird knapp. Eine Sicherung wäre ratsam.'}
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-8 shrink-0"
        onClick={() => {
          void onBackup();
          setDismissed(true);
        }}
      >
        <Download className="size-3.5" aria-hidden="true" />
        Sicherung
      </Button>
      <button
        type="button"
        aria-label="Hinweis schließen"
        className="shrink-0 rounded p-1 hover:bg-amber-500/20"
        onClick={() => setDismissed(true)}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
