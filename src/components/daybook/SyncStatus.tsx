import { Cloud, CloudOff, HardDrive, RefreshCw } from 'lucide-react';
import { useSyncEngine, type SyncStatus } from '@/hooks/useSyncEngine';
import { cn } from '@/lib/utils';

/**
 * Relay status of the encrypted sync. Quiet while everything is fine, loud
 * while a change is stuck — the outbox keeps retrying on its own.
 */
const LOOK: Record<SyncStatus, { label: string; className: string; icon: typeof Cloud }> = {
  local: {
    label: 'Nur auf diesem Gerät',
    className: 'border-border/70 bg-muted/60 text-muted-foreground',
    icon: HardDrive,
  },
  ok: {
    label: 'Verschlüsselt gesichert',
    className: 'border-emerald-700/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/25 dark:text-emerald-300',
    icon: Cloud,
  },
  offline: {
    label: 'Offline',
    className: 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:text-amber-300',
    icon: CloudOff,
  },
  pending: {
    label: 'wartet',
    className: 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:text-amber-300',
    icon: CloudOff,
  },
  error: {
    label: 'Senden fehlgeschlagen',
    className: 'border-destructive/40 bg-destructive/10 text-destructive',
    icon: CloudOff,
  },
};

export function SyncStatus() {
  const { status, pending, retryNow, lastReport, reportSummary } = useSyncEngine();
  const look = LOOK[status];
  const Icon = look.icon;
  const showCount = (status === 'pending' || status === 'offline') && pending > 0;
  // Nur ein Teil der Write-Relays hat bestaetigt: das ist kein Fehler, aber
  // auch nicht "gesichert" - deshalb eigener Text und der Report als Tooltip.
  const partial = status === 'ok' && lastReport?.report.status === 'partial';
  const baseLabel = partial ? 'teilweise bestätigt' : look.label;
  const label = showCount
    ? `${pending} ${pending === 1 ? 'Änderung' : 'Änderungen'} ${look.label}`
    : baseLabel;

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
        look.className,
      )}
      role="status"
      aria-live="polite"
      title={reportSummary ?? undefined}
    >
      <Icon className="size-3" aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
      <span className="sm:hidden">{showCount ? pending : look.label.split(' ')[0]}</span>
      {showCount && (
        <button
          type="button"
          onClick={retryNow}
          className="ml-0.5 inline-flex items-center gap-1 rounded-full px-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          <span className="sr-only">Jetzt senden</span>
        </button>
      )}
    </span>
  );
}
