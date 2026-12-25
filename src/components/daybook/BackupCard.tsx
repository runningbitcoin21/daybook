import { useEffect, useState } from 'react';
import { Clock, CloudDownload, DatabaseBackup, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/useToast';
import {
  backupAutoEnabled, backupNow, blossomServer, lastBackupAt, lastBackupError, listBackups, previewBackup,
  restoreBackup, setBackupAuto, setBlossomServer, type BackupPreview,
} from '@/lib/backup/service';
import type { BackupEntry } from '@/lib/backup/container';
import { scheduleV5Round } from '@/lib/nostr/syncv5';
import { cn } from '@/lib/utils';

const KIND_LABELS: Record<string, [string, string]> = {
  calendars: ['Kalender', 'Calendars'],
  events: ['Termine', 'Events'],
  tasks: ['Aufgaben', 'Tasks'],
  notes: ['Notizen', 'Notes'],
  habits: ['Habits', 'Habits'],
  habitLogs: ['Habit-Logs', 'Habit logs'],
  goals: ['Ziele', 'Goals'],
  contacts: ['Kontakte', 'Contacts'],
  keys: ['Schlüssel', 'Keys'],
};

function fmtKb(size: number): string {
  if (size > 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}
function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const diff = Date.now() - ts;
  if (diff < 3600_000) return `vor ${Math.max(1, Math.floor(diff / 60000))} Min`;
  if (diff < 24 * 3600_000) return `vor ${Math.floor(diff / 3600_000)} h`;
  return d.toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function BackupCard() {
  const { toast } = useToast();
  const [list, setList] = useState<BackupEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => lastBackupError());
  const [auto, setAuto] = useState(() => backupAutoEnabled());
  const [server, setServer] = useState(() => blossomServer());
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [previewEntry, setPreviewEntry] = useState<BackupEntry | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const all = await listBackups();
      setList(all);
      setError(lastBackupError());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    const t = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(t);
  }, []);

  async function runNow() {
    setBusy(true);
    setError('');
    try {
      const res = await backupNow();
      toast({ title: 'Backup erstellt', description: `${fmtKb(res.bytes)} · ${res.rows} Einträge` });
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      toast({ title: 'Backup fehlgeschlagen', description: msg });
    } finally {
      setBusy(false);
    }
  }

  async function openPreview(entry: BackupEntry) {
    setPreviewEntry(entry);
    setPreview(null);
    setPreviewBusy(true);
    try {
      setPreview(await previewBackup(entry));
    } catch (e) {
      console.error('backup preview', e);
      toast({ title: 'Backup nicht lesbar', description: e instanceof Error ? e.message : String(e) });
      setPreviewEntry(null);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function doRestore(mode: 'replace' | 'merge') {
    if (!previewEntry) return;
    setRestoreBusy(true);
    try {
      const res = await restoreBackup(previewEntry, mode);
      setPreviewEntry(null);
      setPreview(null);
      toast({ title: mode === 'replace' ? 'Backup ersetzt' : 'Backup zusammengeführt', description: `${res.added} neu · ${res.updated} aktualisiert · ${res.kept} behalten` });
      scheduleV5Round({}, 400);
      if (mode === 'replace') {
        setTimeout(() => { window.location.reload(); }, 500);
      } else {
        await refresh();
      }
    } catch (e) {
      toast({ title: 'Restore fehlgeschlagen', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setRestoreBusy(false);
    }
  }

  const last = list[0];
  const lastTs = last?.createdAt ?? lastBackupAt();

  return (
    <div className="space-y-3">
      <div className="space-y-2 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-medium">Backups</p>
            <p className="text-[11px] text-muted-foreground">
              {lastTs ? `Letzte Sicherung: ${fmtWhen(lastTs)}${last ? ` · ${fmtKb(last.size)}` : ''}` : 'Noch keine Sicherung.'}
              {' · '}verschlüsselt auf Blossom
            </p>
          </div>
          <Button variant="outline" size="sm" className="h-8 shrink-0 text-xs" disabled={busy} onClick={() => void runNow()}>
            <DatabaseBackup className="size-3.5" aria-hidden="true" /> {busy ? '…' : 'Jetzt sichern'}
          </Button>
        </div>
        <label className="flex cursor-pointer items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-xs font-medium">Auto-Backup</span>
            <span className="block text-[11px] text-muted-foreground">Beim Öffnen / nach Sync, max. 1× pro ~20 h wenn sich was geändert hat.</span>
          </span>
          <input
            type="checkbox"
            aria-label="Auto-Backup"
            className="mt-0.5 size-5 shrink-0 accent-[hsl(var(--primary))]"
            checked={auto}
            onChange={(e) => {
              const on = e.target.checked;
              setAuto(on);
              setBackupAuto(on);
              toast({ title: on ? 'Auto-Backup an' : 'Auto-Backup aus' });
            }}
          />
        </label>
        {error ? <p className="text-[11px] text-amber-400" data-testid="backup-error">{error}</p> : null}
        <details className="pt-1">
          <summary className="cursor-pointer text-[11px] text-muted-foreground">Speicherziel (Blossom-Server)</summary>
          <div className="mt-1.5 flex gap-1.5">
            <input
              className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
              placeholder="https://blossom.primal.net"
              value={server}
              onChange={(e) => setServer(e.target.value)}
              spellCheck={false}
              aria-label="Blossom-Server"
            />
            <Button
              variant="outline"
              size="sm"
              className="h-9 text-xs"
              onClick={() => {
                const v = server.trim();
                if (v && !/^https?:\/\/[^\s]+$/i.test(v)) { toast({ title: 'URL muss mit https:// beginnen' }); return; }
                setBlossomServer(v);
                toast({ title: v ? 'Speicherziel gespeichert' : 'Standard-Speicherziel' });
              }}
            >
              Speichern
            </Button>
          </div>
        </details>
      </div>

      {loading && list.length === 0 ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">Lade Backups …</p>
      ) : list.length === 0 ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">Noch kein Backup — „Jetzt sichern" erstellt das erste (≈1 Sek.).</p>
      ) : (
        <ul className="divide-y divide-border/40 border-t border-border/50" aria-label="Backup-Liste">
          {list.slice(0, 8).map((e) => (
            <li key={e.hash} className="flex items-center gap-2 px-4 py-2.5 text-xs">
              <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block">
                  {fmtWhen(e.createdAt)}
                  <span className={cn('ml-1.5 rounded px-1 py-0.5 text-[10px]', e.reason === 'manual' ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground')}>
                    {e.reason === 'manual' ? 'manuell' : 'auto'}
                  </span>
                </span>
                <span className="block truncate font-mono text-[10px] text-muted-foreground">
                  {fmtKb(e.size)} · {e.hash.slice(0, 10)}…{e.version ? ` · v${e.version}` : ''}
                </span>
              </span>
              <Button variant="ghost" size="sm" className="h-8 shrink-0 px-2 text-[11px]" onClick={() => void openPreview(e)}>
                <RotateCcw className="size-3.5" aria-hidden="true" /> Wiederherstellen
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={previewEntry !== null} onOpenChange={(o) => { if (!o && !restoreBusy) { setPreviewEntry(null); setPreview(null); } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CloudDownload className="size-4" aria-hidden="true" /> Backup wiederherstellen
            </DialogTitle>
            <DialogDescription>
              {preview
                ? `Stand: ${new Date(preview.exportedAt).toLocaleString()} · ${preview.total} Einträge`
                : 'Backup wird geladen und geprüft …'}
            </DialogDescription>
          </DialogHeader>
          {previewBusy ? (
            <p className="py-4 text-sm text-muted-foreground">Entschlüssele …</p>
          ) : preview ? (
            <div className="mt-3 space-y-3 text-xs">
              <ul className="space-y-1 rounded-lg bg-muted/30 p-2.5">
                {Object.entries(preview.counts).map(([k, n]) => (
                  <li key={k} className="flex justify-between">
                    <span className="text-muted-foreground">{KIND_LABELS[k]?.[0] ?? k}</span>
                    <span className="tabular-nums">{n}</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-muted-foreground">
                <b>Zusammenführen</b>: nur neuere Einträge überschreiben (sicher).
                <b> Ersetzen</b>: alles hier auf diesen Stand zurücksetzen (vorher wird automatisch ein Sicherheits-Backup gemacht).
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <Button variant="ghost" disabled={restoreBusy} onClick={() => { setPreviewEntry(null); setPreview(null); }}>
                  Abbrechen
                </Button>
                <Button variant="outline" disabled={restoreBusy} onClick={() => void doRestore('merge')}>
                  Zusammenführen
                </Button>
                <Button disabled={restoreBusy} onClick={() => void doRestore('replace')}>
                  Ersetzen
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
