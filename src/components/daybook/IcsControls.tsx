import { useRef } from 'react';
import { Download, FolderUp, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { formatDateShort } from '@/lib/date';
import type { IcsSource } from '@/lib/types';

export interface IcsControlsProps {
  sources: IcsSource[];
  taskCount: number;
  onImport: (name: string, raw: string) => void;
  onRemoveSource: (id: string) => void;
  onExport: () => void;
}

export function IcsControls({ sources, taskCount, onImport, onRemoveSource, onExport }: IcsControlsProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      const raw = await file.text();
      onImport(file.name, raw);
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={fileRef}
        type="file"
        accept=".ics,text/calendar"
        multiple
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
