// Tag-Auswahl mit Dropdown: Chips + „+ Tags", oben „NEUER TAG", darunter
// vorhandene Tags mit Kästchen (Mehrfachauswahl). Wiederverwendet in
// Aufgabendialog und (als Filter) in Aufgabenliste/Notizen.
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Pencil, Plus, Trash2, X } from 'lucide-react';
import { cleanTag, cleanTags } from '@/lib/notes';

export interface TagPickerProps {
  value: string[];
  onChange: (tags: string[]) => void;
  options: string[];
  allowUntagged?: boolean;
  untagged?: boolean;
  onUntaggedChange?: (value: boolean) => void;
  onRename?: (tag: string) => void;
  onDelete?: (tag: string) => void;
  ariaLabel?: string;
  compact?: boolean;
  /** Darf im Dropdown ein neuer Tag angelegt werden? (Standard: ja) */
  allowCreate?: boolean;
  /** 'assign' zeigt gewählte Tags als Chips, 'filter' nur einen Knopf. */
  mode?: 'assign' | 'filter';
  /** Aufklapprichtung des Panels. */
  align?: 'left' | 'right';
}

export function TagPicker({
  value,
  onChange,
  options,
  allowUntagged = false,
  untagged = false,
  onUntaggedChange,
  onRename,
  onDelete,
  ariaLabel = 'Tags',
  compact = false,
  allowCreate = true,
  align = 'left',
  mode = 'assign',
}: TagPickerProps) {
  const [open, setOpen] = useState(false);
  const [newMode, setNewMode] = useState(false);
  const [newText, setNewText] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
        setNewMode(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  function createNew() {
    const tag = cleanTag(newText);
    if (!tag) return;
    onChange(cleanTags([...value, tag]));
    setNewText('');
    setNewMode(false);
    setOpen(false);
  }

  function toggle(tag: string) {
    onChange(value.includes(tag) ? value.filter((t) => t !== tag) : cleanTags([...value, tag]));
  }

  const list = [...new Set([...options, ...value])].sort((a, b) => a.localeCompare(b));

  return (
    <div className="relative" ref={boxRef}>
      {mode === 'assign' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {value.map((tag) => (
            <span
              key={tag}
              className={
                'inline-flex items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground ' +
                (compact ? 'h-6' : 'h-7')
              }
            >
              #{tag}
              <button
                type="button"
                onClick={() => onChange(value.filter((t) => t !== tag))}
                aria-label={`Tag ${tag} entfernen`}
                className="ml-0.5 rounded-full hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={`${ariaLabel} auswählen`}
            className={
              'inline-flex items-center gap-1 rounded-full border border-dashed border-border/70 px-2.5 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground ' +
              (compact ? 'h-6' : 'h-7')
            }
          >
            <Plus className="size-3" aria-hidden="true" />
            Tags
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`${ariaLabel} filtern`}
          className="inline-flex h-9 items-center gap-1 rounded-lg border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
        >
          Tags
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      )}
      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label={ariaLabel}
          className={
            'absolute z-50 mt-1 rounded-xl border border-border bg-popover p-1 shadow-lg ' +
            (mode === 'filter' ? 'w-60 max-w-[calc(100vw-2rem)] ' : 'w-full max-w-sm ') +
            ((align === 'right' && mode === 'assign') ? 'right-0' : 'left-0')
          }
        >
          {allowCreate && (
          <div className="border-b border-border/60 p-1">
            {!newMode ? (
              <button
                type="button"
                onClick={() => setNewMode(true)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs font-semibold text-primary hover:bg-muted"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                NEUER TAG
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      createNew();
                    }
                    if (e.key === 'Escape') setNewMode(false);
                  }}
                  placeholder="Name des neuen Tags"
                  aria-label="Name des neuen Tags"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2 text-xs outline-none"
                />
                <button
                  type="button"
                  onClick={createNew}
                  disabled={!cleanTag(newText)}
                  className="h-8 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground disabled:opacity-50"
                >
                  Anlegen
                </button>
              </div>
            )}
          </div>
          )}
          <ul className="max-h-56 overflow-y-auto">
            {list.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Noch keine Tags vorhanden.</li>}
            {list.map((tag) => {
              const on = value.includes(tag);
              return (
                <li key={tag} className="flex items-center gap-0.5">
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => toggle(tag)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                  >
                    <span
                      aria-hidden="true"
                      className={
                        'flex size-4 shrink-0 items-center justify-center rounded border ' +
                        (on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')
                      }
                    >
                      {on && <Check className="size-3" />}
                    </span>
                    <span className="truncate">#{tag}</span>
                  </button>
                  {onRename && (
                    <button
                      type="button"
                      onClick={() => onRename(tag)}
                      aria-label={`Tag ${tag} umbenennen`}
                      className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                    </button>
                  )}
                  {onDelete && (
                    <button
                      type="button"
                      onClick={() => onDelete(tag)}
                      aria-label={`Tag ${tag} löschen`}
                      className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {allowUntagged && onUntaggedChange && (
            <div className="border-t border-border/60 p-1">
              <button
                type="button"
                role="option"
                aria-selected={untagged}
                onClick={() => onUntaggedChange(!untagged)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <span
                  aria-hidden="true"
                  className={
                    'flex size-4 shrink-0 items-center justify-center rounded border ' +
                    (untagged ? 'border-primary bg-primary text-primary-foreground' : 'border-border')
                  }
                >
                  {untagged && <Check className="size-3" />}
                </span>
                Ohne Tag
              </button>
            </div>
          )}
          <div className="border-t border-border/60 p-1">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="w-full rounded-lg px-2 py-1.5 text-right text-xs text-muted-foreground hover:bg-muted"
            >
              Fertig
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
