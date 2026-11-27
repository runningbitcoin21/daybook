import { useRef, useState } from 'react';
import { Download, FolderUp, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { formatDateShort } from '@/lib/date';
import type { Calendar, IcsSource } from '@/lib/types';

export interface IcsControlsProps {
  sources: IcsSource[];
  taskCount: number;
  /** Eigene Kalender für die Zielwahl (empfangene werden gefiltert geliefert). */
  ownCalendars: Calendar[];
  onImport: (name: string, raw: string, targetCalendarId?: string) => void;
  onRemoveSource: (id: string) => void;
  onExport: () => void;
}

interface PendingFile {
  name: string;
  raw: string;
}

export function IcsControls({ sources, taskCount, ownCalendars, onImport, onRemoveSource, onExport }: IcsControlsProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  // Zielwahl (Runde 39a): Nach der Datei fragt ein Dialog, WOHIN der Import
  // läuft — neuer Kalender (der alte Weg) oder ein bestehender eigener.
  // Das beendet die Kopien-Klasse: Ein Re-Import kann in den Kalender seiner
  // Quelle laufen, statt eine Kopie anzulegen.
  const [pending, setPending] = useState<PendingFile | null>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    const first = list[0];
    setPending({ name: first.name, raw: await first.text() });
    if (fileRef.current) fileRef.current.value = '';
  };

  const choose = (targetCalendarId?: string) => {
    if (!pending) return;
    onImport(pending.name, pending.raw, targetCalendarId);
    setPending(null);
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={fileRef}
        type="file"
        accept=".ics,text/calendar"
        className="hidden"
        onChange={(e) => void handleFiles(e.target.files)}
        aria-hidden="true"
        tabIndex={-1}
      />
      <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} aria-label="ICS importieren">
        <Upload className="h-4 w-4" />
        <span className="hidden sm:inline">ICS importieren</span>
      </Button>
      <Button variant="outline" size="sm" onClick={onExport} disabled={taskCount === 0} aria-label="ICS exportieren">
        <Download className="h-4 w-4" />
        <span className="hidden sm:inline">ICS exportieren</span>
      </Button>
      <Dialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <DialogContent className="sm:max-w-sm" data-testid="import-target-dialog">
          <DialogHeader>
            <DialogTitle>Wohin importieren?</DialogTitle>
            <DialogDescription>
              „{pending?.name ?? ''}“ — neuer Kalender oder in einen bestehenden?
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button
              variant="outline"
              className="justify-start"
              data-testid="import-target-new"
              onClick={() => choose()}
            >
              Neuer Kalender
            </Button>
            {ownCalendars.map((calendar) => (
              <Button
                key={calendar.id}
                variant="ghost"
                className="justify-start"
                data-testid={`import-target-${calendar.id}`}
                onClick={() => choose(calendar.id)}
              >
                In „{calendar.name}“ importieren
              </Button>
            ))}
            <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => setPending(null)}>
              Abbrechen
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" aria-label="Kalender-Quellen verwalten">
            <FolderUp className="h-4 w-4" />
            <span className="hidden sm:inline">Quellen ({sources.length})</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72">
          <p className="mb-2 text-sm font-medium">Kalender-Quellen</p>
          {sources.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Noch keine ICS-Datei importiert (z. B. Tunia-Export).
            </p>
          ) : (
            <ul className="space-y-1">
              {sources.map((s) => (
                <li key={s.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatDateShort(new Date(s.uploadedAt).toISOString().slice(0, 10))}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                    onClick={() => onRemoveSource(s.id)}
                    aria-label={`Quelle ${s.name} entfernen`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Separator className="my-2" />
          <p className="text-xs text-muted-foreground">
            Der Kalender wird read-only aus den importierten ICS-Dateien erzeugt. Aufgaben werden
            als VTODO exportiert.
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
