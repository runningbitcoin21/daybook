// Notizen: Liste mit Tag-Filtern und Suche, Vollbild-Editor mit
// Bearbeiten/Lesen-Umschalter, Export/Import (Markdown/Obsidian/Standard Notes).
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Bold, Bookmark, Check, ChevronDown, ChevronLeft, Code, Download, Eye, Heading1, Heading2, Italic, Link2, List, ListChecks, ListOrdered, MoreHorizontal, Pencil, Pin, PinOff, Plus, Quote, RemoveFormatting, Search, Share2, Strikethrough, Trash2, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { allTags, cleanTag, cleanTags, inlineTags, parseSearch, periodCutoff, toggleCheckbox as toggleBox, type Note } from '@/lib/notes';
import { downloadBlob, exportZip, readImportFiles } from '@/lib/notesIO';
import * as sync from '@/lib/sync';
import type { RichApi } from './NoteRichEditor';

const NoteRichEditor = lazy(() => import('./NoteRichEditor'));

export interface TrashItem {
  id: string;
  title: string;
  body: string;
  tags: string[];
  deletedAt: number;
}


type SortKey = 'updated-desc' | 'updated-asc' | 'created-desc' | 'created-asc' | 'title-asc' | 'title-desc';
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'updated-desc', label: 'Geändert – neueste' },
  { key: 'updated-asc', label: 'Geändert – älteste' },
  { key: 'created-desc', label: 'Erstellt – neueste' },
  { key: 'created-asc', label: 'Erstellt – älteste' },
  { key: 'title-asc', label: 'Titel A–Z' },
  { key: 'title-desc', label: 'Titel Z–A' },
];
const SORT_KEY = 'daybook4:notesSort';
const VIEWS_KEY = 'daybook4:notesViews';

interface SavedView {
  id: string;
  name: string;
  query: string;
  tags: string[];
  calFilter: string;
  period: 'any' | '7' | '30';
  untagged: boolean;
  pinnedOnly: boolean;
  sort: SortKey;
}

function loadViews(): SavedView[] {
  try {
    const raw = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? '[]') as SavedView[];
    return Array.isArray(raw) ? raw.filter((v) => v && typeof v.name === 'string') : [];
  } catch {
    return [];
  }
}

export interface NoteCalendar {
  id: string;
  name: string;
  shared: boolean;
}

export interface NotesPaneProps {
  notes: Note[];
  calendars?: NoteCalendar[];
  accountId?: string;
  trash?: TrashItem[];
  onRestore?: (id: string) => Promise<void>;
  onPurge?: (id: string) => Promise<void>;
  onAdd: (draft: { title: string; body: string; tags: string[]; pinned?: boolean; calendarId?: string | null }) => Promise<string>;
  onUpdate: (id: string, patch: { title?: string; body?: string; tags?: string[]; pinned?: boolean; archived?: boolean }) => Promise<void>;
  onMoveNote: (id: string, calendarId: string | null) => Promise<string>;
  onRemove: (note: Note) => Promise<void>;
  onTogglePin: (id: string) => Promise<void>;
  onToggleCheckbox: (id: string, index: number) => Promise<void>;
  onRenameTag?: (from: string, to: string) => Promise<void>;
  onDeleteTag?: (tag: string) => Promise<void>;
}

/** Vorschau: erste Textzeilen ohne Markdown-Zeichen. */
function preview(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s?/gm, '')
    .replace(/[#>*_`~[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function NotesPanel({ notes, calendars = [], accountId = '', trash = [], onRestore, onPurge, onAdd, onUpdate, onMoveNote, onRemove, onTogglePin, onToggleCheckbox, onRenameTag, onDeleteTag }: NotesPaneProps) {
  const [query, setQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [sort, setSort] = useState<SortKey>(() => {
    const saved = localStorage.getItem(SORT_KEY) as SortKey | null;
    return saved && SORTS.some((x) => x.key === saved) ? saved : 'updated-desc';
  });
  const [period, setPeriod] = useState<'any' | '7' | '30'>('any');
  const [openMenu, setOpenMenu] = useState<'tags' | 'period' | 'cal' | 'more' | null>(null);
  const menuAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (menuAreaRef.current && !menuAreaRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [openMenu]);
  const [untagged, setUntagged] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [views, setViews] = useState<SavedView[]>(() => loadViews());
  const [nowTs, setNowTs] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  /** Kalender-Filter: 'all' = alle, '' = nur private, sonst Kalender-id. */
  const [calFilter, setCalFilter] = useState<string>('all');
  /** Kalender, die tatsächlich Mitglieder haben (auch die selbst geteilten). */
  const [sharedIds, setSharedIds] = useState<string[]>([]);
  const calKey = calendars.map((c) => `${c.id}:${c.shared ? 1 : 0}`).join(',');

  useEffect(() => {
    let alive = true;
    const known = calendars.filter((c) => c.shared).map((c) => c.id);
    void Promise.all(
      calendars.map((c) =>
        c.shared
          ? Promise.resolve(c.id)
          : sync.membersOf(c.id).then((m) => (m.length ? c.id : '')).catch(() => ''),
      ),
    )
      .then((ids) => {
        if (alive) setSharedIds([...new Set([...known, ...ids.filter(Boolean)])]);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calKey]);

  const calList = useMemo(
    () => calendars.map((c) => ({ ...c, shared: c.shared || sharedIds.includes(c.id) })),
    [calendars, sharedIds],
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [importQueue, setImportQueue] = useState<{ items: { title: string; body: string; tags: string[] }[]; fileName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) {
      for (const tag of allTags(note.tags, note.body)) map.set(tag, (map.get(tag) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);

  const parsed = useMemo(() => parseSearch(query), [query]);

  const archivedCount = useMemo(() => notes.filter((n) => n.archived).length, [notes]);

  const filtered = useMemo(() => {
    const cutoff = periodCutoff(period, nowTs);
    const terms = parsed.terms;
    const list = notes.filter((note) => {
      // Archiv: standardmäßig aus, eigener Filter zeigt nur Archiviertes.
      if (showArchived ? !note.archived : Boolean(note.archived)) return false;
      if (calFilter !== 'all' && (note.calendarId ?? '') !== calFilter) return false;
      const tags = allTags(note.tags, note.body);
      if (activeTags.length && !activeTags.every((t) => tags.includes(t))) return false;
      if (parsed.tags.length && !parsed.tags.every((t) => tags.includes(t))) return false;
      if (parsed.notTags.length && parsed.notTags.some((t) => tags.includes(t))) return false;
      if (untagged && tags.length > 0) return false;
      if (pinnedOnly && !note.pinned) return false;
      if (cutoff && note.updatedAt < cutoff) return false;
      const hay = `${note.title}\n${note.body}`.toLowerCase();
      if (parsed.exclude.some((w) => hay.includes(w))) return false;
      if (terms.some((t) => !hay.includes(t))) return false;
      return true;
    });
    const byTitle = (a: Note, b: Note) => (a.title || 'Ohne Titel').localeCompare(b.title || 'Ohne Titel', 'de');
    const sorted = [...list].sort((a, b) => {
      if (sort === 'updated-asc') return a.updatedAt - b.updatedAt;
      if (sort === 'created-desc') return b.createdAt - a.createdAt;
      if (sort === 'created-asc') return a.createdAt - b.createdAt;
      if (sort === 'title-asc') return byTitle(a, b);
      if (sort === 'title-desc') return byTitle(b, a);
      return b.updatedAt - a.updatedAt;
    });
    // Angeheftet bleibt immer vorn (außer bei reiner Titelsortierung? nein: auch dort).
    return sorted.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [notes, parsed, activeTags, calFilter, period, untagged, pinnedOnly, showArchived, sort, nowTs]);

  const open = notes.find((n) => n.id === openId) ?? null;
  const calName = (id: string | null) => calendars.find((c) => c.id === id)?.name ?? '';

  function toggleTag(tag: string) {
    setActiveTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }

  async function createNote() {
    setBusy(true);
    try {
      const id = await onAdd({ title: '', body: '', tags: activeTags.length ? [...activeTags] : [] });
      setOpenId(id);
    } finally {
      setBusy(false);
    }
  }

  async function importFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    setMessage('');
    const files = [...fileList];
    const fileName = files.map((f) => f.name).join(', ');
    try {
      const items = await readImportFiles(files);
      if (fileRef.current) fileRef.current.value = '';
      if (items.length === 0) {
        setMessage('Keine Notizen in der Datei gefunden.');
        return;
      }
      // Ziel fragen: privat (nur ich) oder ein Kalender.
      setImportQueue({ items, fileName });
    } catch {
      setMessage('Import hat nicht geklappt — Datei prüfen.');
    } finally {
      setBusy(false);
    }
  }

  async function importInto(calendarId: string | null) {
    const queue = importQueue;
    setImportQueue(null);
    if (!queue) return;
    setBusy(true);
    try {
      for (const item of queue.items) {
        await onAdd({ title: item.title, body: item.body, tags: item.tags, calendarId });
      }
      const count = queue.items.length;
      setMessage(`${count} ${count === 1 ? 'Notiz' : 'Notizen'} importiert${calendarId ? ` in „${calName(calendarId)}"` : ' (nur ich)'}.`);
    } finally {
      setBusy(false);
    }
  }

  async function exportNotes(list: Note[], label: string) {
    setBusy(true);
    try {
      const blob = await exportZip(list);
      downloadBlob(blob, `daybook-${label}-${new Date().toISOString().slice(0, 10)}.zip`);
    } finally {
      setBusy(false);
    }
  }

  if (open) {
    return (
      <NoteEditor
        key={open.id}
        note={open}
        onClose={() => setOpenId(null)}
        onUpdate={onUpdate}
        onMoveNote={onMoveNote}
        onRemove={onRemove}
        onReplaced={(id) => setOpenId(id)}
        onTogglePin={onTogglePin}
        onToggleCheckbox={onToggleCheckbox}
        allTags={tagCounts.map(([tag]) => tag)}
        calendars={calList}
        accountId={accountId}
      />
    );
  }

  const hasFilter =
    Boolean(query.trim()) ||
    activeTags.length > 0 ||
    calFilter !== 'all' ||
    period !== 'any' ||
    untagged ||
    pinnedOnly;

  function resetFilters() {
    setQuery('');
    setActiveTags([]);
    setCalFilter('all');
    setPeriod('any');
    setUntagged(false);
    setPinnedOnly(false);
  }

  function changeSort(value: SortKey) {
    setSort(value);
    localStorage.setItem(SORT_KEY, value);
  }

  function currentView(): SavedView {
    return {
      id: crypto.randomUUID(),
      name: '',
      query,
      tags: activeTags,
      calFilter,
      period,
      untagged,
      pinnedOnly,
      sort,
    };
  }

  function applyView(v: SavedView) {
    setQuery(v.query);
    setActiveTags(v.tags);
    setCalFilter(v.calFilter);
    setPeriod(v.period === '7' || v.period === '30' ? v.period : 'any');
    setUntagged(v.untagged);
    setPinnedOnly(v.pinnedOnly);
    changeSort(v.sort);
  }

  function saveView() {
    const name = window.prompt('Name der Ansicht', '');
    if (!name?.trim()) return;
    const next = [...views, { ...currentView(), name: name.trim().slice(0, 30) }].slice(0, 8);
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
  }

  function renameTagPrompt(tag: string) {
    const next = window.prompt(`Tag #${tag} umbenennen in:`, tag);
    if (next === null) return;
    const target = cleanTag(next);
    if (!target || target === tag) return;
    void onRenameTag?.(tag, target);
    setActiveTags((prev) => prev.map((t) => (t === tag ? target : t)));
    setOpenMenu(null);
  }

  function deleteTagPrompt(tag: string) {
    if (!window.confirm(`Tag #${tag} überall löschen? Er wird von allen Notizen entfernt.`)) return;
    void onDeleteTag?.(tag);
    setActiveTags((prev) => prev.filter((t) => t !== tag));
    setOpenMenu(null);
  }

  function deleteView(id: string) {
    const next = views.filter((v) => v.id !== id);
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
  }

  return (
    <div className="space-y-3" ref={menuAreaRef}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">Notizen</h2>
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'more' ? null : 'more')}
            aria-label="Menü"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'more'}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".md,.markdown,.txt,.json,.zip"
            className="hidden"
            onChange={(e) => void importFiles(e.target.files)}
          />
          {openMenu === 'more' && (
            <div
              role="menu"
              aria-label="Notizen-Menü"
              className="absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-border bg-popover p-1 shadow-lg"
            >
              <p className="px-2 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/70">Sortieren</p>
              {SORTS.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort === o.key}
                  onClick={() => changeSort(o.key)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Check className={'size-3.5 ' + (sort === o.key ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                  {o.label}
                </button>
              ))}
              <div className="my-1 border-t border-border/60" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  fileRef.current?.click();
                }}
                disabled={busy}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted disabled:opacity-50"
              >
                <Upload className="size-3.5" aria-hidden="true" />
                Importieren
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  void exportNotes(hasFilter ? filtered : notes, hasFilter ? 'notizen-auswahl' : 'notizen');
                }}
                disabled={busy || (hasFilter ? filtered.length === 0 : notes.length === 0)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted disabled:opacity-50"
              >
                <Download className="size-3.5" aria-hidden="true" />
                Exportieren{hasFilter ? ' (Auswahl)' : ''}
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showArchived}
                onClick={() => {
                  setShowArchived((v) => !v);
                  setOpenMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <Archive className="size-3.5" aria-hidden="true" />
                Archiv anzeigen{archivedCount ? ` (${archivedCount})` : ''}
              </button>
              {hasFilter && (
                <>
                  <div className="my-1 border-t border-border/60" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      saveView();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-primary hover:bg-muted"
                  >
                    <Bookmark className="size-3.5" aria-hidden="true" />
                    Als Ansicht speichern
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      resetFilters();
                      setShowArchived(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-muted-foreground hover:bg-muted"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    Filter zurücksetzen
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Suchen: tag:projekt · -wort · &quot;Phrase&quot;"
          aria-label="Notizen durchsuchen"
          className="pl-9"
        />
      </div>

      <div className="flex items-center gap-1.5">
        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'tags' ? null : 'tags')}
            aria-haspopup="true"
            aria-expanded={openMenu === 'tags'}
            className="inline-flex h-9 items-center gap-1 rounded-lg border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
          >
            Tags
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </button>
          {openMenu === 'tags' && (
            <div className="absolute left-0 top-full z-40 mt-1 w-64 rounded-xl border border-border bg-popover p-1 shadow-lg">
              <ul className="max-h-64 overflow-y-auto" aria-label="Nach Tag filtern">
                {tagCounts.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Noch keine Tags.</li>}
                {tagCounts.map(([tag]) => {
                  const on = activeTags.includes(tag);
                  return (
                    <li key={tag} className="flex items-center gap-0.5">
                      <button
                        type="button"
                        role="option"
                        aria-selected={on}
                        onClick={() => toggleTag(tag)}
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                      >
                        <span aria-hidden="true" className={'flex size-4 shrink-0 items-center justify-center rounded border ' + (on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                          {on && <Check className="size-3" />}
                        </span>
                        <span className="truncate">#{tag}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => renameTagPrompt(tag)}
                        aria-label={`Tag ${tag} umbenennen`}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-3" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteTagPrompt(tag)}
                        aria-label={`Tag ${tag} löschen`}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="my-1 border-t border-border/60" />
              <button
                type="button"
                role="option"
                aria-selected={untagged}
                onClick={() => setUntagged((v) => !v)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <span aria-hidden="true" className={'flex size-4 shrink-0 items-center justify-center rounded border ' + (untagged ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                  {untagged && <Check className="size-3" />}
                </span>
                Ohne Tag
              </button>
            </div>
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'period' ? null : 'period')}
            aria-haspopup="true"
            aria-expanded={openMenu === 'period'}
            className="inline-flex h-9 items-center gap-1 rounded-lg border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
          >
            Zeitraum
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </button>
          {openMenu === 'period' && (
            <div className="absolute left-0 top-full z-40 mt-1 w-44 rounded-xl border border-border bg-popover p-1 shadow-lg" role="menu" aria-label="Zeitraum">
              {(['any', '7', '30'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="menuitemradio"
                  aria-checked={period === v}
                  onClick={() => {
                    setPeriod(v);
                    setOpenMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Check className={'size-3.5 ' + (period === v ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                  {v === 'any' ? 'Beliebig' : v === '7' ? '7 Tage' : '30 Tage'}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'cal' ? null : 'cal')}
            aria-haspopup="true"
            aria-expanded={openMenu === 'cal'}
            className="inline-flex h-9 items-center gap-1 rounded-lg border border-border/60 px-2.5 text-xs text-muted-foreground hover:bg-muted"
          >
            Kalender
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </button>
          {openMenu === 'cal' && (
            <div className="absolute left-0 top-full z-40 mt-1 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg" role="menu" aria-label="Kalender">
              {[{ id: 'all', label: 'Alle' }, { id: '', label: 'Nur ich' }, ...calendars.map((c) => ({ id: c.id, label: c.name }))].map(
                (o) => (
                  <button
                    key={o.id || 'private'}
                    type="button"
                    role="menuitemradio"
                    aria-checked={calFilter === o.id}
                    onClick={() => {
                      setCalFilter(o.id);
                      setOpenMenu(null);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                  >
                    <Check className={'size-3.5 ' + (calFilter === o.id ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                    <span className="truncate">{o.label}</span>
                  </button>
                ),
              )}
            </div>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPinnedOnly((v) => !v)}
            aria-pressed={pinnedOnly}
            aria-label="Nur angeheftet"
            title="Nur angeheftet"
            className={
              'inline-flex size-9 items-center justify-center rounded-lg border transition-colors ' +
              (pinnedOnly ? 'border-primary/50 bg-primary/10 text-primary' : 'border-transparent text-muted-foreground/70 hover:bg-muted hover:text-foreground')
            }
          >
            <Pin className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-pressed={showArchived}
            aria-label="Archiv anzeigen"
            title="Archiv anzeigen"
            className={
              'inline-flex size-9 items-center justify-center rounded-lg border transition-colors ' +
              (showArchived ? 'border-primary/50 bg-primary/10 text-primary' : 'border-transparent text-muted-foreground/70 hover:bg-muted hover:text-foreground')
            }
          >
            <Archive className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {(period !== 'any' || activeTags.length > 0 || calFilter !== 'all' || untagged || pinnedOnly || showArchived) && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Aktive Filter">
          {period !== 'any' && (
            <ActiveChip label={period === '7' ? '7 Tage' : '30 Tage'} onRemove={() => setPeriod('any')} />
          )}
          {activeTags.map((tag) => (
            <ActiveChip key={tag} label={`#${tag}`} onRemove={() => toggleTag(tag)} />
          ))}
          {calFilter !== 'all' && (
            <ActiveChip label={calFilter === '' ? 'Nur ich' : calName(calFilter) || 'Kalender'} onRemove={() => setCalFilter('all')} />
          )}
          {untagged && <ActiveChip label="Ohne Tag" onRemove={() => setUntagged(false)} />}
          {pinnedOnly && <ActiveChip label="Nur angeheftet" onRemove={() => setPinnedOnly(false)} />}
          {showArchived && <ActiveChip label="Archiv" onRemove={() => setShowArchived(false)} />}
        </div>
      )}

      {views.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Gespeicherte Ansichten">
          {views.map((v) => (
            <span key={v.id} className="inline-flex items-center rounded-full border border-border/60 bg-muted/40">
              <button
                type="button"
                onClick={() => applyView(v)}
                className="inline-flex h-8 items-center px-2.5 text-xs hover:text-foreground"
                aria-label={`Ansicht ${v.name} anwenden`}
              >
                {v.name}
              </button>
              <button
                type="button"
                onClick={() => deleteView(v.id)}
                aria-label={`Ansicht ${v.name} löschen`}
                className="pr-2 text-muted-foreground hover:text-foreground"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {message && (
        <p className="rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-xs text-muted-foreground" role="status">
          {message}
        </p>
      )}

      {notes.length === 0 ? (
        <div className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Noch keine Notizen. Tipp auf + legt die erste an.
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          Nichts gefunden.
        </div>
      ) : (
        <ul className="space-y-2">
          {filtered.map((note) => {
            const tags = allTags(note.tags, note.body);
            return (
              <li key={note.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(note.id)}
                  className="flex w-full items-start gap-3 rounded-2xl border border-border/60 bg-card/40 p-3 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      {note.pinned && <Pin className="size-3.5 shrink-0 text-primary" aria-label="Angeheftet" />}
                      <span className="truncate text-sm font-semibold">{note.title.trim() || 'Ohne Titel'}</span>
                    </span>
                    {preview(note.body) && (
                      <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{preview(note.body)}</span>
                    )}
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {note.calendarId && (
                        <span className="rounded-full border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary">
                          {calName(note.calendarId) || 'Geteilt'}
                        </span>
                      )}
                      {note.archived && (
                        <span className="rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          Archiviert
                        </span>
                      )}
                      {tags.slice(0, 4).map((tag) => (
                        <span key={tag} className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          #{tag}
                        </span>
                      ))}
                      {tags.length > 4 && <span className="text-[10px] text-muted-foreground">+{tags.length - 4}</span>}
                      <span className="text-[10px] text-muted-foreground/70">{shortDate(note.updatedAt)}</span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {trash.length > 0 && (
        <details className="rounded-2xl border border-border/60 bg-card/30 p-3 text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Papierkorb ({trash.length}) — wird nach 7 Tagen geleert
          </summary>
          <ul className="mt-2 space-y-2">
            {trash.map((item) => (
              <li key={item.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs">
                  {item.title.trim() || 'Ohne Titel'}
                  <span className="ml-1 text-muted-foreground/70">
                    ({new Date(item.deletedAt).toLocaleDateString('de-DE')})
                  </span>
                </span>
                <Button variant="outline" size="sm" className="h-8 px-2 text-xs" onClick={() => void onRestore?.(item.id)}>
                  Zurückholen
                </Button>
                <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive" onClick={() => void onPurge?.(item.id)}>
                  Weg
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Dialog open={importQueue !== null} onOpenChange={(o) => { if (!o) setImportQueue(null); }}>
        <DialogContent className="sm:max-w-sm" data-testid="notes-import-target-dialog">
          <DialogHeader>
            <DialogTitle>Wohin importieren?</DialogTitle>
            <DialogDescription>
              „{importQueue?.fileName ?? ''}" — {importQueue?.items.length ?? 0} {importQueue?.items.length === 1 ? 'Notiz' : 'Notizen'}:
              privat (nur ich) oder in einen Kalender?
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button variant="outline" className="justify-start" data-testid="notes-import-target-private" onClick={() => void importInto(null)}>
              Nur ich (privat)
            </Button>
            {calList.map((calendar) => (
              <Button
                key={calendar.id}
                variant="ghost"
                className="justify-start"
                data-testid={`notes-import-target-${calendar.id}`}
                onClick={() => void importInto(calendar.id)}
              >
                In „{calendar.name}" importieren{calendar.shared ? ' (geteilt)' : ''}
              </Button>
            ))}
            <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => setImportQueue(null)}>
              Abbrechen
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Button
        type="button"
        onClick={() => void createNote()}
        disabled={busy}
        aria-label="Neue Notiz"
        className="fixed bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+1rem)] right-4 z-30 size-14 rounded-full shadow-lg md:bottom-6 md:right-6"
      >
        <Plus className="size-6" aria-hidden="true" />
      </Button>
    </div>
  );
}

interface EditorProps {
  note: Note;
  calendars: NoteCalendar[];
  accountId: string;
  onClose: () => void;
  onUpdate: (id: string, patch: { title?: string; body?: string; tags?: string[]; archived?: boolean }) => Promise<void>;
  onMoveNote: (id: string, calendarId: string | null) => Promise<string>;
  onReplaced: (id: string) => void;
  onRemove: (note: Note) => Promise<void>;
  onTogglePin: (id: string) => Promise<void>;
  onToggleCheckbox: (id: string, index: number) => Promise<void>;
  allTags: string[];
}

function NoteEditor({ note, calendars, accountId, onClose, onUpdate, onMoveNote, onReplaced, onRemove, onTogglePin, onToggleCheckbox, allTags }: EditorProps) {
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [tags, setTags] = useState<string[]>(note.tags);
  const [tagOpen, setTagOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const richApi = useRef<RichApi | null>(null);
  const initialBody = useRef(note.body);
  const [newTagMode, setNewTagMode] = useState(false);
  const [newTagText, setNewTagText] = useState('');
  const tagMenuRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  const [html, setHtml] = useState('');
  const [saved, setSaved] = useState<'idle' | 'dirty' | 'saved'>('idle');
  const [shareMsg, setShareMsg] = useState('');
  const [calendarId, setCalendarId] = useState(note.calendarId ?? '');
  /** Kalender, in den umgestellt werden soll — wartet auf Bestätigung. */
  const [pendingCalendar, setPendingCalendar] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const first = useRef(true);
  const latest = useRef({ title, body, tags });
  const updateRef = useRef(onUpdate);
  useEffect(() => {
    latest.current = { title, body, tags };
  }, [title, body, tags]);
  useEffect(() => {
    updateRef.current = onUpdate;
  }, [onUpdate]);

  // Autospeichern (entprellt), inkl. #tags aus dem Text.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSaved('dirty');
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const current = latest.current;
      const merged = cleanTags([...current.tags, ...inlineTags(current.body)]);
      if (merged.length !== current.tags.length) setTags(merged);
      void updateRef.current(note.id, { title: current.title, body: current.body, tags: merged }).then(() => setSaved('saved'));
    }, 600);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [title, body, tags, note.id]);

  // Lesen-Ansicht: Markdown erst beim Umschalten laden.
  useEffect(() => {
    if (mode !== 'read') return;
    let alive = true;
    void import('@/lib/markdown')
      .then(({ renderMarkdown }) => {
        if (alive) setHtml(renderMarkdown(body));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mode, body]);

  async function close() {
    if (timer.current) window.clearTimeout(timer.current);
    const current = latest.current;
    const merged = cleanTags([...current.tags, ...inlineTags(current.body)]);
    if (!current.title.trim() && !current.body.trim() && current.tags.length === 0) {
      await onRemove(note);
    } else {
      await onUpdate(note.id, { title: current.title, body: current.body, tags: merged });
    }
    onClose();
  }

  function doFormat(kind: 'bold' | 'italic' | 'strike' | 'h1' | 'h2' | 'ul' | 'ol' | 'task' | 'quote' | 'code' | 'clear') {
    const api = richApi.current;
    if (!api) return;
    if (kind === 'bold') api.bold();
    else if (kind === 'italic') api.italic();
    else if (kind === 'strike') api.strike();
    else if (kind === 'h1') api.heading(1);
    else if (kind === 'h2') api.heading(2);
    else if (kind === 'ul') api.list('ul');
    else if (kind === 'ol') api.list('ol');
    else if (kind === 'task') api.list('check');
    else if (kind === 'quote') api.quote();
    else if (kind === 'code') api.codeBlock();
    else api.clear();
  }

  function openLink() {
    setLinkUrl('');
    setLinkOpen(true);
  }

  function confirmLink() {
    const url = linkUrl.trim();
    if (!url) return;
    richApi.current?.link(url);
    setLinkUrl('');
    setLinkOpen(false);
  }

  function createNewTag() {
    const tag = cleanTag(newTagText);
    if (!tag) return;
    setTags((prev) => cleanTags([...prev, tag]));
    setNewTagText('');
    setNewTagMode(false);
    setTagOpen(false);
  }

  // Dropdown schließen, wenn außerhalb geklickt wird.
  useEffect(() => {
    if (!tagOpen) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (tagMenuRef.current && !tagMenuRef.current.contains(e.target as Node)) {
        setTagOpen(false);
        setNewTagMode(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [tagOpen]);

  const canDelete = !note.createdBy || !accountId || note.createdBy === accountId;

  function chooseCalendar(value: string) {
    if (value === calendarId) return;
    const target = calendars.find((c) => c.id === value);
    // Beim Umstellen in einen geteilten Kalender erst fragen — danach sehen
    // es alle Mitglieder.
    if (value && target?.shared) {
      setPendingCalendar(value);
      return;
    }
    void applyCalendar(value);
  }

  async function applyCalendar(value: string) {
    setPendingCalendar(null);
    setCalendarId(value);
    const nextId = await onMoveNote(note.id, value || null);
    if (nextId && nextId !== note.id) onReplaced(nextId);
  }

  async function shareAsText() {
    const t = title.trim();
    const text = t ? `${t}\n\n${body}` : body;
    if (!text.trim()) return;
    try {
      if (navigator.share) {
        await navigator.share({ title: t || 'Notiz', text });
        return;
      }
    } catch {
      // abgebrochen oder nicht erlaubt → kopieren
      if ((navigator.share as unknown) && document.visibilityState === 'visible') {
        // Abbruch durch den Nutzer: nichts tun
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setShareMsg('Text kopiert');
    } catch {
      // Ältere Browser / kein Clipboard-Recht: klassisch über ein Textfeld.
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        setShareMsg(ok ? 'Text kopiert' : 'Text konnte nicht kopiert werden');
      } catch {
        setShareMsg('Text konnte nicht kopiert werden');
      }
    }
    window.setTimeout(() => setShareMsg(''), 1800);
  }

  return (
    <section className="space-y-3 rounded-2xl border border-border/70 bg-card p-3 sm:p-5" aria-label="Notiz">
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" className="h-9 px-2" onClick={() => void close()} aria-label="Zurück zur Liste">
          <ChevronLeft className="size-5" aria-hidden="true" />
          Zurück
        </Button>
        <span className="text-[11px] text-muted-foreground" aria-live="polite">
          {shareMsg || (saved === 'saved' ? 'gespeichert' : saved === 'dirty' ? 'speichert …' : '')}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            onClick={() => void onUpdate(note.id, { archived: !note.archived })}
            aria-label={note.archived ? 'Aus dem Archiv holen' : 'Archivieren'}
            aria-pressed={Boolean(note.archived)}
          >
            <Archive className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            onClick={() => void onTogglePin(note.id)}
            aria-label={note.pinned ? 'Nicht mehr anheften' : 'Anheften'}
            aria-pressed={note.pinned}
          >
            {note.pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            onClick={() => void shareAsText()}
            aria-label="Als Text teilen"
            title="Als Text teilen"
          >
            <Share2 className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            onClick={() => setMode(mode === 'edit' ? 'read' : 'edit')}
            aria-label={mode === 'edit' ? 'Lesen' : 'Bearbeiten'}
          >
            {mode === 'edit' ? <Eye className="size-4" aria-hidden="true" /> : <Pencil className="size-4" aria-hidden="true" />}
          </Button>
          {canDelete && (
            <Button
              variant="ghost"
              size="icon"
              className="size-9 text-destructive"
              onClick={() => void onRemove(note).then(onClose)}
              aria-label="Notiz löschen"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {mode === 'edit' ? (
        <>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Titel"
            aria-label="Titel"
            className="border-0 bg-transparent px-0 text-lg font-semibold shadow-none focus-visible:ring-0"
          />
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">Kalender</span>
            <select
              value={calendarId}
              onChange={(e) => chooseCalendar(e.target.value)}
              aria-label="Kalender für diese Notiz"
              className="h-9 min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2 text-xs text-foreground"
            >
              <option value="">Nur ich (privat)</option>
              {calendars.map((cal) => (
                <option key={cal.id} value={cal.id}>
                  {cal.name}{cal.shared ? ' (geteilt)' : ''}
                </option>
              ))}
            </select>
          </label>
          {pendingCalendar !== null && (
            <div className="rounded-xl border border-primary/40 bg-primary/10 p-3 text-xs" role="alert">
              <p>
                „{calendars.find((c) => c.id === pendingCalendar)?.name}" ist geteilt — diese Notiz wird für alle
                sichtbar, die den Kalender sehen.
              </p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" className="h-8 px-3 text-xs" onClick={() => void applyCalendar(pendingCalendar)}>
                  Umstellen
                </Button>
                <Button size="sm" variant="outline" className="h-8 px-3 text-xs" onClick={() => setPendingCalendar(null)}>
                  Abbrechen
                </Button>
              </div>
            </div>
          )}
          {calendarId && calendars.find((c) => c.id === calendarId)?.shared && (
            <p className="text-[11px] text-muted-foreground">
              Sichtbar für alle, die „{calendars.find((c) => c.id === calendarId)?.name}" sehen.
            </p>
          )}
          <div className="relative" ref={tagMenuRef}>
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.map((tag) => (
                <span key={tag} className="inline-flex h-7 items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground">
                  #{tag}
                  <button
                    type="button"
                    onClick={() => setTags(tags.filter((t) => t !== tag))}
                    aria-label={`Tag ${tag} entfernen`}
                    className="ml-0.5 rounded-full hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => setTagOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={tagOpen}
                aria-label="Tags auswählen"
                className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border/70 px-2.5 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
              >
                <Plus className="size-3" aria-hidden="true" />
                Tags
              </button>
            </div>
            {tagOpen && (
              <div
                role="listbox"
                aria-multiselectable="true"
                aria-label="Tags"
                className="absolute left-0 z-40 mt-1 w-full max-w-sm rounded-xl border border-border bg-popover p-1 shadow-lg"
              >
                <div className="border-b border-border/60 p-1">
                  {!newTagMode ? (
                    <button
                      type="button"
                      onClick={() => setNewTagMode(true)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs font-semibold text-primary hover:bg-muted"
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      NEUER TAG
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        autoFocus
                        value={newTagText}
                        onChange={(e) => setNewTagText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            createNewTag();
                          }
                          if (e.key === 'Escape') setNewTagMode(false);
                        }}
                        placeholder="Name des neuen Tags"
                        aria-label="Name des neuen Tags"
                        className="h-8 min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2 text-xs outline-none"
                      />
                      <Button type="button" size="sm" className="h-8 px-2.5 text-xs" onClick={createNewTag} disabled={!cleanTag(newTagText)}>
                        Anlegen
                      </Button>
                    </div>
                  )}
                </div>
                <ul className="max-h-56 overflow-y-auto">
                  {allTags.length === 0 && <li className="px-2 py-2 text-xs text-muted-foreground">Noch keine Tags vorhanden.</li>}
                  {allTags.map((tag) => {
                    const on = tags.includes(tag);
                    return (
                      <li key={tag}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={on}
                          onClick={() => setTags((prev) => (on ? prev.filter((t) => t !== tag) : cleanTags([...prev, tag])))}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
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
                          #{tag}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="border-t border-border/60 p-1">
                  <button
                    type="button"
                    onClick={() => setTagOpen(false)}
                    className="w-full rounded-lg px-2 py-1.5 text-right text-xs text-muted-foreground hover:bg-muted"
                  >
                    Fertig
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="relative overflow-hidden rounded-xl border border-border/60 bg-background/60 focus-within:border-primary/60">
            <Suspense
              fallback={<div className="min-h-[50dvh] p-3 text-sm text-muted-foreground">Editor lädt …</div>}
            >
              <NoteRichEditor initialValue={initialBody.current} onChange={setBody} apiRef={richApi} />
            </Suspense>
          </div>
          {linkOpen && (
            <div className="flex items-center gap-1.5 rounded-xl border border-border/60 bg-background/60 p-2">
              <input
                autoFocus
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    confirmLink();
                  }
                  if (e.key === 'Escape') setLinkOpen(false);
                }}
                placeholder="https://…"
                aria-label="Link-Adresse"
                className="h-9 min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2 text-xs outline-none"
              />
              <Button type="button" size="sm" className="h-9 px-2.5 text-xs" onClick={confirmLink} disabled={!linkUrl.trim()}>
                Einfügen
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-9 px-2 text-xs" onClick={() => setLinkOpen(false)}>
                Abbrechen
              </Button>
            </div>
          )}
          <div className="flex items-center gap-0.5 overflow-x-auto rounded-xl border border-border/60 bg-background/40 p-1" role="toolbar" aria-label="Formatierung">
            {(
              [
                { key: 'bold', label: 'Fett', icon: Bold },
                { key: 'italic', label: 'Kursiv', icon: Italic },
                { key: 'strike', label: 'Durchgestrichen', icon: Strikethrough },
                { key: 'h1', label: 'Überschrift 1', icon: Heading1 },
                { key: 'h2', label: 'Überschrift 2', icon: Heading2 },
                { key: 'ul', label: 'Aufzählung', icon: List },
                { key: 'ol', label: 'Nummerierte Liste', icon: ListOrdered },
                { key: 'task', label: 'Hakenliste', icon: ListChecks },
                { key: 'quote', label: 'Zitat', icon: Quote },
                { key: 'code', label: 'Code', icon: Code },
              ] as const
            ).map((b) => (
              <button
                key={b.key}
                type="button"
                aria-label={b.label}
                title={b.label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => doFormat(b.key)}
                className="inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <b.icon className="size-4" aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              aria-label="Link"
              title="Link"
              onMouseDown={(e) => e.preventDefault()}
              onClick={openLink}
              className="inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Link2 className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Formatierung entfernen"
              title="Formatierung entfernen"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => doFormat('clear')}
              className="inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RemoveFormatting className="size-4" aria-hidden="true" />
            </button>
          </div>
        </>
      ) : (
        <>
          <h3 className="text-lg font-semibold">{title.trim() || 'Ohne Titel'}</h3>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  #{tag}
                </span>
              ))}
            </div>
          )}
          {body.trim() ? (
            <div
              className="md-body text-sm"
              onClick={(e) => {
                const el = (e.target as HTMLElement).closest<HTMLElement>('button.md-check');
                if (!el) return;
                const idx = Number(el.dataset.checkbox);
                if (Number.isFinite(idx)) {
                  // Lokalen Text sofort mitziehen, sonst zeigt die Leseansicht den alten Stand.
                  setBody((prev) => toggleBox(prev, idx));
                  void onToggleCheckbox(note.id, idx);
                }
              }}
              // Sanitized in renderMarkdown (DOMPurify, kein rohes HTML/Skript).
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">(leer)</p>
          )}
        </>
      )}
    </section>
  );
}

function ActiveChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-full bg-primary/10 pl-2.5 pr-1 text-xs text-primary">
      {label}
      <button type="button" onClick={onRemove} aria-label={`Filter ${label} entfernen`} className="rounded-full p-0.5 hover:bg-primary/20">
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  );
}
