// Notizen: Liste mit Tag-Filtern und Suche, Vollbild-Editor mit
// Bearbeiten/Lesen-Umschalter, Export/Import (Markdown/Obsidian/Standard Notes).
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Archive, ArrowDownToLine, Bold, Bookmark, CalendarDays, Check, ChevronDown, ChevronLeft, Code, Copy, CopyPlus, Columns2, Download, Eye, EyeOff, Heading1, Heading2, IndentDecrease, IndentIncrease, Info, Italic, Link2, List, ListChecks, ListOrdered, Maximize2, Minimize2, MoreHorizontal, MoreVertical, MoveVertical, Pencil, Pin, PinOff, Pilcrow, Plus, Quote, RemoveFormatting, Search, Share2, SquareMinus, Strikethrough, Trash2, Undo2, Upload, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { allTags, cleanTag, countCheckboxes, inlineTags, mergeNoteTags, normalizeListIndent, parseSearch, periodCutoff, relDate, repairListLines, setAllCheckboxes, splitHits, toggleCheckbox as toggleBox, type Note } from '@/lib/notes';
import { replaceTagInBody } from '@/lib/tagOps';
import { CALENDAR_COLORS } from '@/lib/calendar-color';
import { ConfirmDialog, PromptDialog } from './PromptDialog';
import { downloadBlob, exportZip, readImportFiles } from '@/lib/notesIO';
import * as sync from '@/lib/sync';
import type { RichApi } from './NoteRichEditor';
import { TagPicker } from './TagPicker';
import { keyboardCovered } from '@/lib/keyboard';

/** Editor-Chunk mit Zeitlimit: hängt/404 (altes Bundle nach Deploy) → Fehler-UI
 *  mit „Seite neu laden“ statt ewig „Editor lädt …“. */
const NoteRichEditor = lazy(() =>
  Promise.race([
    import('./NoteRichEditor'),
    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('Editor-Chunk lädt nicht')), 12_000)),
  ]),
);

class EditorLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error('Notiz-Editor:', error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-[30dvh] flex-col items-start gap-2 p-3 text-sm">
        <p className="text-muted-foreground">Editor konnte nicht geladen werden.</p>
        <button
          type="button"
          className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
          onClick={() => window.location.reload()}
        >
          Seite neu laden
        </button>
      </div>
    );
  }
}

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
  /** Palette-Key aus lib/calendar-color; fehlt bei Altaufrufern. */
  color?: string;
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
  // Zuletzt geöffnete Notiz merken: App-Start landet wieder im Editor.
  const [openId, setOpenId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem('daybook4:lastNote');
      if (!saved) return null;
      window.history.replaceState(null, '');
      return saved;
    } catch {
      return null;
    }
  });
  const openIdRef = useRef<string | null>(openId);
  const rememberNote = (id: string | null) => {
    try {
      if (id) localStorage.setItem('daybook4:lastNote', id);
      else localStorage.removeItem('daybook4:lastNote');
    } catch {
      /* egal */
    }
  };
  const listScrollRef = useRef(0);
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const [cardMenu, setCardMenu] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveOpen, setMoveOpen] = useState(false);
  const [tagDialog, setTagDialog] = useState<{ mode: 'rename' | 'delete'; tag: string } | null>(null);
  const [viewPrompt, setViewPrompt] = useState(false);
  const [renameView, setRenameView] = useState<{ id: string; name: string } | null>(null);
  const [tipsOpen, setTipsOpen] = useState(false);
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

  function openNote(id: string) {
    listScrollRef.current = document.querySelector('main')?.scrollTop ?? 0;
    setOpenId(id);
    openIdRef.current = id;
    rememberNote(id);
    window.history.pushState({ daybookNote: id }, '');
  }

  /** Schließen über den Zurück-Knopf: History-Eintrag zurücknehmen. */
  function closeEditor() {
    const st = window.history.state as { daybookNote?: string } | null;
    if (st && st.daybookNote) window.history.back();
    else {
      openIdRef.current = null;
      setOpenId(null);
      rememberNote(null);
    }
  }

  useEffect(() => {
    const onPop = () => {
      if (openIdRef.current) {
        openIdRef.current = null;
        setOpenId(null);
        rememberNote(null);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      const st = window.history.state as { daybookNote?: string } | null;
      if (st && st.daybookNote) window.history.back();
    };
  }, []);

  // Notiz verschwindet (Löschung vom anderen Gerät): Editor schließen.
  const notesRef = useRef(notes);
  const seenIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    notesRef.current = notes;
    for (const n of notes) seenIdsRef.current.add(n.id);
  }, [notes]);
  useEffect(() => {
    if (!openId || notes.some((n) => n.id === openId)) return;
    // A brand-new note may arrive from the next refresh after the editor opened:
    // never close an id we have not seen in the list yet, and wait longer for slow rounds.
    if (!seenIdsRef.current.has(openId)) return;
    const t = window.setTimeout(() => {
      if (!notesRef.current.some((n) => n.id === openId)) {
        openIdRef.current = null;
        setOpenId(null);
        rememberNote(null);
      }
    }, 4000);
    return () => window.clearTimeout(t);
  }, [openId, notes]);

  // Scrollposition der Liste wiederherstellen, wenn der Editor zugeht.
  const restoreScroll = useRef(false);
  useEffect(() => {
    if (openId !== null) {
      restoreScroll.current = true;
      return;
    }
    if (!restoreScroll.current) return;
    restoreScroll.current = false;
    requestAnimationFrame(() => {
      const m = document.querySelector('main');
      if (m) m.scrollTop = listScrollRef.current;
    });
  }, [openId]);

  function showUndo(note: Note) {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo({ id: note.id, title: note.title.trim() || 'Ohne Titel' });
    undoTimer.current = window.setTimeout(() => setUndo(null), 7000);
  }

  useEffect(
    () => () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
    },
    [],
  );

  function toggleTag(tag: string) {
    setActiveTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }

  async function createNote() {
    setBusy(true);
    setMessage('');
    try {
      // make sure the fresh (empty) note passes the active filters
      const calId = calFilter !== 'all' ? calFilter : null;
      const id = await onAdd({ title: '', body: '', tags: activeTags.length ? [...activeTags] : [], calendarId: calId });
      setQuery('');
      setPinnedOnly(false);
      setShowArchived(false);
      openNote(id);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Notiz konnte nicht angelegt werden.');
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
        onClose={closeEditor}
        onUpdate={onUpdate}
        onMoveNote={onMoveNote}
        onRemove={async (note) => {
          await onRemove(note);
          showUndo(note);
        }}
        onReplaced={(id) => {
          openIdRef.current = id;
          setOpenId(id);
          rememberNote(id);
          const st = window.history.state as { daybookNote?: string } | null;
          if (st && st.daybookNote) window.history.replaceState({ daybookNote: id }, '');
        }}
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

  function saveView(name: string) {
    const next = [...views, { ...currentView(), name: name.slice(0, 30) }].slice(0, 8);
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
    setViewPrompt(false);
  }

  function renameTagTo(tag: string, next: string) {
    setTagDialog(null);
    const target = cleanTag(next);
    if (!target || target === tag) return;
    void onRenameTag?.(tag, target);
    setActiveTags((prev) => prev.map((t) => (t === tag ? target : t)));
    setOpenMenu(null);
  }

  function deleteTagNow(tag: string) {
    setTagDialog(null);
    void onDeleteTag?.(tag);
    setActiveTags((prev) => prev.filter((t) => t !== tag));
    setOpenMenu(null);
  }

  function renameTagPrompt(tag: string) {
    setTagDialog({ mode: 'rename', tag });
  }

  function deleteTagPrompt(tag: string) {
    setTagDialog({ mode: 'delete', tag });
  }

  function deleteView(id: string) {
    const next = views.filter((v) => v.id !== id);
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
  }

  function renameViewTo(id: string, name: string) {
    const next = views.map((v) => (v.id === id ? { ...v, name: name.slice(0, 30) } : v));
    setViews(next);
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
    setRenameView(null);
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function deleteSelected() {
    const victims = notes.filter((n) => selected.has(n.id));
    for (const n of victims) await onRemove(n);
    setSelected(new Set());
    setSelecting(false);
    setMessage(`${victims.length} ${victims.length === 1 ? 'Notiz' : 'Notizen'} gelöscht (Papierkorb).`);
  }

  async function moveSelected(calendarId: string | null) {
    const ids = [...selected];
    for (const id of ids) await onMoveNote(id, calendarId);
    setSelected(new Set());
    setSelecting(false);
    setMoveOpen(false);
    setMessage(`${ids.length} ${ids.length === 1 ? 'Notiz' : 'Notizen'} verschoben${calendarId ? ` nach „${calName(calendarId)}"` : ' (nur ich)'}.`);
  }

  async function copyNoteText(note: Note) {
    const text = note.title.trim() ? `${note.title.trim()}\n\n${note.body}` : note.body;
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Text kopiert.');
    } catch {
      setMessage('Kopieren nicht erlaubt.');
    }
  }

  const hit = (text: string) =>
    splitHits(text, parsed.terms).map((part, i) =>
      part.hit ? (
        <mark key={i} className="rounded bg-primary/25 px-0.5 text-foreground">
          {part.t}
        </mark>
      ) : (
        <span key={i}>{part.t}</span>
      ),
    );

  return (
    <div className="space-y-3" ref={menuAreaRef}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">
          Notizen
          <span className="ml-1.5 align-middle text-xs font-normal tabular-nums text-muted-foreground">{notes.length}</span>
        </h2>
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
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  setSelecting(true);
                  setSelected(new Set());
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <Check className="size-3.5" aria-hidden="true" />
                Auswählen
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenMenu(null);
                  setTipsOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <Info className="size-3.5" aria-hidden="true" />
                Suchtipps
              </button>
              {hasFilter && (
                <>
                  <div className="my-1 border-t border-border/60" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      setViewPrompt(true);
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
          aria-label="Notizen durchsuchen"
          className="pl-9"
        />
      </div>

      <div className="flex items-center gap-1.5">
        <TagPicker
          mode="filter"
          value={activeTags}
          onChange={setActiveTags}
          options={tagCounts.map(([tag]) => tag)}
          allowCreate={false}
          allowUntagged
          untagged={untagged}
          onUntaggedChange={setUntagged}
          onRename={renameTagPrompt}
          onDelete={deleteTagPrompt}
          ariaLabel="Tags"
        />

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
                onClick={() => setRenameView({ id: v.id, name: v.name })}
                aria-label={`Ansicht ${v.name} umbenennen`}
                className="text-muted-foreground hover:text-foreground"
              >
                <Pencil className="size-3" aria-hidden="true" />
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

      {selecting && (
        <div
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/60 bg-card/60 px-2 py-1.5"
          role="region"
          aria-label="Mehrfachauswahl"
        >
          <span className="mr-auto text-xs tabular-nums text-muted-foreground">{selected.size} ausgewählt</span>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={selected.size === 0} onClick={() => setMoveOpen(true)}>
            Verschieben
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            disabled={selected.size === 0}
            onClick={() => void exportNotes(notes.filter((n) => selected.has(n.id)), 'auswahl')}
          >
            Exportieren
          </Button>
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-destructive" disabled={selected.size === 0} onClick={() => void deleteSelected()}>
            Löschen
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => {
              setSelecting(false);
              setSelected(new Set());
            }}
          >
            Fertig
          </Button>
        </div>
      )}

      {notes.length === 0 ? (
        <div className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Noch keine Notizen. Tipp auf + legt die erste an.
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between px-0.5 text-[11px] text-muted-foreground">
            <span className="tabular-nums">
              {filtered.length === notes.length
                ? `${notes.length} ${notes.length === 1 ? 'Notiz' : 'Notizen'}`
                : `${filtered.length} von ${notes.length}`}
            </span>
            <span>{SORTS.find((o) => o.key === sort)?.label}</span>
          </div>
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              <p>Nichts gefunden.</p>
              {hasFilter && (
                <Button variant="outline" size="sm" className="mt-3 h-8 px-2 text-xs" onClick={resetFilters}>
                  Filter zurücksetzen
                </Button>
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {filtered.map((note) => {
                const tags = allTags(note.tags, note.body);
                const title = note.title.trim() || 'Ohne Titel';
                const on = selected.has(note.id);
                return (
                  <li key={note.id} className="flex items-stretch rounded-2xl border border-border/60 bg-card/40">
                    <button
                      type="button"
                      onClick={() => (selecting ? toggleSelected(note.id) : openNote(note.id))}
                      aria-pressed={selecting ? on : undefined}
                      className="flex min-w-0 flex-1 items-start gap-3 rounded-2xl p-3 text-left transition-colors hover:bg-muted/40"
                    >
                      {selecting && (
                        <span
                          aria-hidden="true"
                          className={
                            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ' +
                            (on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')
                          }
                        >
                          {on && <Check className="size-3" />}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          {note.pinned && <Pin className="size-3.5 shrink-0 text-primary" aria-label="Angeheftet" />}
                          <span className="truncate text-sm font-semibold">{hit(title)}</span>
                        </span>
                        {preview(note.body) && (
                          <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{hit(preview(note.body))}</span>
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
                          <span className="text-[10px] text-muted-foreground/70">{relDate(note.updatedAt, nowTs)}</span>
                        </span>
                      </span>
                    </button>
                    {!selecting && (
                      <button
                        type="button"
                        onClick={() => setCardMenu(note.id)}
                        aria-label={`Aktionen für ${title}`}
                        aria-haspopup="menu"
                        className="flex w-9 shrink-0 items-center justify-center rounded-r-2xl text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                      >
                        <MoreVertical className="size-4" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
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

      {cardMenu && (() => {
        const n = notes.find((x) => x.id === cardMenu);
        if (!n) return null;
        const canDel = !n.createdBy || !accountId || n.createdBy === accountId;
        const close = () => setCardMenu(null);
        const item = 'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted';
        return (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 md:items-center" role="presentation" onClick={close}>
            <div
              role="menu"
              aria-label="Notiz-Aktionen"
              className="w-full max-w-sm rounded-t-2xl border border-border bg-card p-1.5 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] shadow-xl md:rounded-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="truncate px-3 pb-1 pt-2 text-xs text-muted-foreground">{n.title.trim() || 'Ohne Titel'}</p>
              <button type="button" role="menuitem" className={item} onClick={() => { close(); void openNote(n.id); }}>
                <Pencil className="size-4" aria-hidden="true" /> Öffnen
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => { close(); void onTogglePin(n.id); }}>
                {n.pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}
                {n.pinned ? 'Nicht mehr anheften' : 'Anheften'}
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => { close(); void onUpdate(n.id, { archived: !n.archived }); }}>
                <Archive className="size-4" aria-hidden="true" />
                {n.archived ? 'Aus dem Archiv holen' : 'Archivieren'}
              </button>
              <button
                type="button"
                role="menuitem"
                className={item}
                onClick={() => {
                  close();
                  void onAdd({
                    title: `${n.title.trim() || 'Notiz'} (Kopie)`.slice(0, 80),
                    body: n.body,
                    tags: n.tags,
                    pinned: false,
                    calendarId: n.calendarId ?? null,
                  });
                }}
              >
                <CopyPlus className="size-4" aria-hidden="true" /> Duplizieren
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => { close(); void copyNoteText(n); }}>
                <Copy className="size-4" aria-hidden="true" /> Als Text kopieren
              </button>
              {canDel && (
                <button
                  type="button"
                  role="menuitem"
                  className={item + ' text-destructive'}
                  onClick={() => {
                    close();
                    void onRemove(n).then(() => showUndo(n));
                  }}
                >
                  <Trash2 className="size-4" aria-hidden="true" /> Löschen
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {undo && (
        <div
          className="fixed inset-x-3 bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+4.5rem)] z-40 flex items-center gap-2 rounded-xl border border-border bg-popover px-3 py-2 text-xs shadow-lg md:left-1/2 md:right-auto md:w-80 md:-translate-x-1/2"
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">„{undo.title}" gelöscht</span>
          <button
            type="button"
            className="font-medium text-primary"
            onClick={() => {
              const id = undo.id;
              setUndo(null);
              void onRestore?.(id);
            }}
          >
            Rückgängig
          </button>
          <button type="button" aria-label="Hinweis schließen" onClick={() => setUndo(null)} className="text-muted-foreground">
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <Dialog open={moveOpen} onOpenChange={(o) => { if (!o) setMoveOpen(false); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Wohin verschieben?</DialogTitle>
            <DialogDescription>{selected.size} {selected.size === 1 ? 'Notiz' : 'Notizen'} ausgewählt.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button variant="outline" className="justify-start" onClick={() => void moveSelected(null)}>
              Nur ich (privat)
            </Button>
            {calList.map((calendar) => (
              <Button key={calendar.id} variant="ghost" className="justify-start" onClick={() => void moveSelected(calendar.id)}>
                In „{calendar.name}"{calendar.shared ? ' (geteilt)' : ''}
              </Button>
            ))}
            <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => setMoveOpen(false)}>
              Abbrechen
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <PromptDialog
        open={viewPrompt}
        title="Ansicht speichern"
        label="Name der Ansicht"
        initialValue=""
        confirmLabel="Speichern"
        onConfirm={(v) => saveView(v)}
        onCancel={() => setViewPrompt(false)}
      />
      <PromptDialog
        open={renameView !== null}
        title="Ansicht umbenennen"
        label="Name der Ansicht"
        initialValue={renameView?.name ?? ''}
        confirmLabel="Umbenennen"
        onConfirm={(v) => renameView && renameViewTo(renameView.id, v)}
        onCancel={() => setRenameView(null)}
      />
      <PromptDialog
        open={tagDialog?.mode === 'rename'}
        title={`Tag #${tagDialog?.tag ?? ''} umbenennen`}
        label="Neuer Name (ohne #)"
        initialValue={tagDialog?.tag ?? ''}
        confirmLabel="Umbenennen"
        onConfirm={(v) => tagDialog && renameTagTo(tagDialog.tag, v)}
        onCancel={() => setTagDialog(null)}
      />
      <ConfirmDialog
        open={tagDialog?.mode === 'delete'}
        title={`Tag #${tagDialog?.tag ?? ''} löschen?`}
        description="Wird von allen Notizen und Aufgaben entfernt."
        confirmLabel="Löschen"
        destructive
        onConfirm={() => tagDialog && deleteTagNow(tagDialog.tag)}
        onCancel={() => setTagDialog(null)}
      />

      <Dialog open={tipsOpen} onOpenChange={(o) => { if (!o) setTipsOpen(false); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Suchtipps</DialogTitle>
            <DialogDescription>Die Suche versteht ein paar kleine Operatoren.</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2 text-xs text-muted-foreground">
            <li><code className="rounded bg-muted px-1">tag:projekt</code> — nur Notizen mit diesem Tag</li>
            <li><code className="rounded bg-muted px-1">-wort</code> — Wort ausschließen</li>
            <li><code className="rounded bg-muted px-1">"zwei Worte"</code> — genaue Wortfolge</li>
            <li>Mehrere Wörter = muss alles vorkommen. Titel und Text werden durchsucht.</li>
          </ul>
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

type CheckView = 'all' | 'open' | 'bottom';
const CHECK_VIEW_KEY = 'daybook4:checkView';

function loadCheckView(): CheckView {
  const v = localStorage.getItem(CHECK_VIEW_KEY);
  return v === 'open' || v === 'bottom' ? v : 'all';
}

function NoteEditor({ note, calendars, accountId, onClose, onUpdate, onMoveNote, onReplaced, onRemove, onTogglePin, onToggleCheckbox, allTags }: EditorProps) {
  const [title, setTitle] = useState(note.title);
  // Nackte Zeilen in Listen (mehrzeilig diktiert/gepastet) zu eigenen Punkten machen.
  const [body, setBody] = useState(() => normalizeListIndent(repairListLines(note.body)));
  const [tags, setTags] = useState<string[]>(note.tags);
  /** Bump = Editor neu aufbauen (nachdem außerhalb des Editors Text geändert wurde). */
  const [editorKey, setEditorKey] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  /** Von der Bildschirmtastatur verdeckte Höhe; die Leiste rückt darüber. */
  const [keyboardInset, setKeyboardInset] = useState(0);

  // Bei offener Tastatur braucht der Scrollbereich unten Platz in Höhe der
  // Tastatur + Leiste: sonst liegt das Notizende hinter Tastatur/Leiste und
  // man muss die Tastatur schließen, um ans Ende zu kommen.
  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return;
    main.style.paddingBottom = keyboardInset > 0 ? `${keyboardInset + 70}px` : '';
    return () => {
      main.style.paddingBottom = '';
    };
  }, [keyboardInset]);
  const [linkUrl, setLinkUrl] = useState('');
  const richApi = useRef<RichApi | null>(null);
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  // Fokus-Ansicht (iPad/Desktop): fullscreen column, S/M/L width, optional typewriter scroll.
  const [focus, setFocus] = useState(false);
  const [focusWidth, setFocusWidth] = useState<'s' | 'm' | 'l'>(() => {
    try { const v = localStorage.getItem('daybook4:notesFocusWidth'); return v === 's' || v === 'l' ? v : 'm'; } catch { return 'm'; }
  });
  const [typewriter, setTypewriter] = useState(() => { try { return localStorage.getItem('daybook4:notesFocusTw') !== '0'; } catch { return true; } });
  const [chromeHidden, setChromeHidden] = useState(false);
  const [hasSel, setHasSel] = useState(false);
  const [dimOn, setDimOn] = useState(() => { try { return localStorage.getItem('daybook4:notesFocusDim') !== '0'; } catch { return true; } });
  const [formatPeek, setFormatPeek] = useState(false);
  useEffect(() => { try { localStorage.setItem('daybook4:notesFocusDim', dimOn ? '1' : '0'); } catch { /* ignore */ } }, [dimOn]);
  const focusRef = useRef<HTMLElement | null>(null);
  const lastKeyRef = useRef(0);
  const hideTimer = useRef<number | null>(null);
  const armHide = () => {
    setChromeHidden(false);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    if (focus) hideTimer.current = window.setTimeout(() => setChromeHidden(true), 1500);
  };
  useEffect(() => {
    if (!focus) {
      const t = window.setTimeout(() => setChromeHidden(false), 0);
      return () => window.clearTimeout(t);
    }
    const start = window.setTimeout(() => armHide(), 0);
    return () => { window.clearTimeout(start); if (hideTimer.current) window.clearTimeout(hideTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, body]);
  useEffect(() => {
    if (!focus) {
      const t = window.setTimeout(() => setHasSel(false), 0);
      return () => window.clearTimeout(t);
    }
    const onSel = () => {
      const root = document.querySelector('.note-focus .rn-input');
      const sel = window.getSelection();
      if (!root) { setHasSel(false); return; }
      const inside = !!(sel && sel.rangeCount > 0 && !sel.isCollapsed && root.contains(sel.anchorNode));
      setHasSel(inside);
      // paragraph focus (iA): active block 100%, rest dimmed; no dimming while typing title/tags
      const anchor = sel?.anchorNode ?? null;
      if (anchor && root.contains(anchor)) {
        root.classList.remove('no-active');
        let active: Element | null = anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
        while (active && active.parentElement !== root) active = active.parentElement;
        for (const ch of Array.from(root.children)) ch.classList.toggle('is-active', ch === active);
      } else {
        root.classList.add('no-active');
        for (const ch of Array.from(root.children)) ch.classList.remove('is-active');
      }
    };
    document.addEventListener('selectionchange', onSel);
    const first = window.setTimeout(onSel, 0);
    return () => { window.clearTimeout(first); document.removeEventListener('selectionchange', onSel); };
  }, [focus]);
  useEffect(() => {
    try { localStorage.setItem('daybook4:notesFocusWidth', focusWidth); } catch { /* ignore */ }
  }, [focusWidth]);
  useEffect(() => {
    try { localStorage.setItem('daybook4:notesFocusTw', typewriter ? '1' : '0'); } catch { /* ignore */ }
  }, [typewriter]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFocus((v) => !v);
      } else if (e.key === 'Escape' && focus) {
        e.stopPropagation();
        setFocus(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [focus]);
  useEffect(() => {
    if (!focus || !typewriter) return;
    let raf = 0;
    const onSel = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const el = focusRef.current;
        const sel = window.getSelection();
        if (!el || !sel || sel.rangeCount === 0) return;
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        if (!rect || (rect.height === 0 && rect.width === 0)) return;
        if (Date.now() - lastKeyRef.current > 600) return; // only while typing, not on scroll/tap
        const box = el.getBoundingClientRect();
        const target = box.top + box.height * 0.42;
        const dy = rect.top - target;
        if (Math.abs(dy) > 80) el.scrollTop += dy;
      });
    };
    document.addEventListener('selectionchange', onSel);
    return () => { document.removeEventListener('selectionchange', onSel); cancelAnimationFrame(raf); };
  }, [focus, typewriter]);
  const [html, setHtml] = useState('');
  /** Checklisten-Ansicht: Liste / Nur offen / Erledigt unten (Cookiedo). */
  const [checkView, setCheckViewState] = useState<CheckView>(loadCheckView);
  function setCheckView(v: CheckView) {
    setCheckViewState(v);
    try {
      localStorage.setItem(CHECK_VIEW_KEY, v);
    } catch {
      /* egal */
    }
  }
  /** Offenes Dropdown oben (Kalender) bzw. Checklisten-Ansicht. */
  const [noteMenu, setNoteMenu] = useState<'cal' | 'view' | 'all' | null>(null);
  /** „Alle abhaken"-Hinweis mit Rückgängig (5 s bzw. bis zur nächsten Änderung). */
  const [undoAll, setUndoAll] = useState<{ prev: string; next: string; count: number } | null>(null);
  useEffect(() => {
    if (!noteMenu) return;
    const h = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-note-menu]')) setNoteMenu(null);
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [noteMenu]);
  useEffect(() => {
    if (!undoAll) return;
    const t = window.setTimeout(() => setUndoAll(null), 5000);
    return () => window.clearTimeout(t);
  }, [undoAll]);
  const [saved, setSaved] = useState<'idle' | 'dirty' | 'saved'>('idle');
  const [shareMsg, setShareMsg] = useState('');
  const [calendarId, setCalendarId] = useState(note.calendarId ?? '');
  /** Kalender, in den umgestellt werden soll — wartet auf Bestätigung. */
  const [pendingCalendar, setPendingCalendar] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const first = useRef(true);
  /** #tags beim Öffnen — werden sie im Text gelöscht, verschwinden sie auch als Tag. */
  const inlineAtOpen = useRef<Set<string>>(new Set(inlineTags(note.body)));
  /** Nach Umzug/Löschen nicht mehr unter der alten id speichern. */
  const skipFlush = useRef(false);

  function saveNow(immediate = true) {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const current = latest.current;
    const merged = mergeNoteTags(current.tags, current.body, inlineAtOpen.current);
    if (merged.join(',') !== current.tags.join(',')) setTags(merged);
    if (immediate) setSaved('saved');
    return updateRef.current(note.id, { title: current.title, body: current.body, tags: merged });
  }

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      if (window.innerWidth >= 768) return setKeyboardInset(0);
      setKeyboardInset(keyboardCovered(window.innerHeight, vv));
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);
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
      timer.current = null;
      void saveNow();
    }, 600);
    return () => {
      if (timer.current) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };
    // saveNow liest latest.current — Absicht (nur der Debounce hängt an den Werten).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, body, tags, note.id]);

  // Beim Verlassen (Android-Zurück, App-Wechsel, Tab zu) ausstehende Änderung
  // sofort schreiben — sonst gehen die letzten <600 ms Tippen verloren.
  useEffect(() => {
    const inlineSet = inlineAtOpen.current;
    const flush = () => {
      if (!timer.current) return;
      window.clearTimeout(timer.current);
      timer.current = null;
      const current = latest.current;
      void updateRef.current(note.id, {
        title: current.title,
        body: current.body,
        tags: mergeNoteTags(current.tags, current.body, inlineSet),
      });
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
      if (!skipFlush.current && timer.current) {
        window.clearTimeout(timer.current);
        timer.current = null;
        const current = latest.current;
        void updateRef.current(note.id, {
          title: current.title,
          body: current.body,
          tags: mergeNoteTags(current.tags, current.body, inlineSet),
        });
      }
    };
  }, [note.id]);

  // Lesen-Ansicht: Markdown erst beim Umschalten laden.
  useEffect(() => {
    if (mode !== 'read') return;
    let alive = true;
    void import('@/lib/markdown')
      .then(({ renderMarkdown }) => {
        if (alive) setHtml(renderMarkdown(body, checkView));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mode, body, checkView]);

  async function close() {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const current = latest.current;
    const merged = mergeNoteTags(current.tags, current.body, inlineAtOpen.current);
    if (!current.title.trim() && !current.body.trim() && current.tags.length === 0) {
      skipFlush.current = true;
      await onRemove(note);
    } else {
      await onUpdate(note.id, { title: current.title, body: current.body, tags: merged });
    }
    onClose();
  }

  /** Löschen: erst den aktuellen Stand sichern, damit der Papierkorb ihn hat. */
  async function removeSelf() {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const current = latest.current;
    const merged = mergeNoteTags(current.tags, current.body, inlineAtOpen.current);
    if (current.title.trim() || current.body.trim() || current.tags.length > 0) {
      await updateRef.current(note.id, { title: current.title, body: current.body, tags: merged });
    }
    skipFlush.current = true;
    await onRemove(note);
    onClose();
  }

  /** Tag-Chip ✕: zuerst aus der Liste, und wenn er als #tag im Text steht,
   *  dort auch entfernen — sonst holt inlineTags ihn beim Speichern zurück. */
  function handleTags(next: string[]) {
    const removed = tags.filter((t) => !next.includes(t));
    let nextBody = body;
    for (const t of removed) nextBody = replaceTagInBody(nextBody, t, null);
    if (nextBody !== body) {
      setBody(nextBody);
      setEditorKey((k) => k + 1);
    }
    setTags(mergeNoteTags(next, nextBody, inlineAtOpen.current));
  }

  function doFormat(kind: 'bold' | 'italic' | 'strike' | 'h1' | 'h2' | 'ul' | 'ol' | 'task' | 'indent' | 'outdent' | 'quote' | 'code' | 'clear') {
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
    else if (kind === 'indent') api.indent();
    else if (kind === 'outdent') api.outdent();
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

  const canDelete = !note.createdBy || !accountId || note.createdBy === accountId;

  // Checkliste: „Alle abhaken / Alle abwählen" + Fortschritt.
  const checks = countCheckboxes(body);
  const hasChecks = checks.total > 0;
  const allChecked = hasChecks && checks.checked === checks.total;
  function setAllChecks(target: boolean) {
    const prev = body;
    const next = setAllCheckboxes(body, target);
    if (next === prev) return;
    setBody(next);
    setEditorKey((k) => k + 1);
    void onUpdate(note.id, { body: next });
    setUndoAll(target ? { prev, next, count: checks.total } : null);
  }
  function undoAllChecks() {
    if (!undoAll) return;
    const { prev, next } = undoAll;
    setUndoAll(null);
    // Zwischenzeitlich weitergetippt? Dann nichts zurückdrehen.
    if (body !== next) return;
    setBody(prev);
    setEditorKey((k) => k + 1);
    void onUpdate(note.id, { body: prev });
  }
  const curCal = calendars.find((c) => c.id === calendarId);
  const curCalDot = curCal ? curCal.color ? CALENDAR_COLORS.find((c) => c.key === curCal.color)?.dotClass : undefined : undefined;
  const calLabel = curCal ? `${curCal.name}${curCal.shared ? ' (geteilt)' : ''}` : 'Nur ich (privat)';
  const VIEW_OPTS = [
    { id: 'all' as const, label: 'Liste', icon: List },
    { id: 'open' as const, label: 'Nur offen', icon: EyeOff },
    { id: 'bottom' as const, label: 'Erledigt unten', icon: ArrowDownToLine },
  ];
  const curView = VIEW_OPTS.find((v) => v.id === checkView) ?? VIEW_OPTS[0];
  const ViewIcon = curView.icon;
  const checkPct = checks.total > 0 ? Math.round((checks.checked / checks.total) * 100) : 0;
  const checkAllRow = hasChecks ? (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <span
          className={`text-[11px] tabular-nums ${
            checks.checked === checks.total ? 'font-medium text-primary' : 'text-muted-foreground'
          }`}
        >
          {checks.checked === checks.total ? 'Alles erledigt' : `${checks.checked} von ${checks.total} erledigt`}
        </span>
        <div className="mt-1 h-[3px] w-full max-w-[120px] overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${checkPct}%` }} />
        </div>
      </div>
      <div className="relative" data-note-menu>
        <button
          type="button"
          onClick={() => setNoteMenu(noteMenu === 'view' ? null : 'view')}
          aria-haspopup="menu"
          aria-expanded={noteMenu === 'view'}
          aria-label={`Checklisten-Ansicht: ${curView.label}`}
          title={`Ansicht: ${curView.label}`}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/60 px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ViewIcon className="size-4" aria-hidden="true" />
          <ChevronDown className="size-3" aria-hidden="true" />
        </button>
        {noteMenu === 'view' && (
          <div
            role="menu"
            aria-label="Checklisten-Ansicht"
            className="absolute right-0 top-full z-50 mt-1 w-44 rounded-xl border border-border bg-popover p-1 shadow-lg"
          >
            {VIEW_OPTS.map((v) => {
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checkView === v.id}
                  onClick={() => {
                    setCheckView(v.id);
                    setNoteMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">{v.label}</span>
                  <Check className={'size-3.5 ' + (checkView === v.id ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="relative" data-note-menu>
        <button
          type="button"
          onClick={() => setNoteMenu(noteMenu === 'all' ? null : 'all')}
          aria-haspopup="menu"
          aria-expanded={noteMenu === 'all'}
          aria-label="Alle Haken"
          title="Alle Haken"
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/60 px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {allChecked ? <SquareMinus className="size-4" aria-hidden="true" /> : <ListChecks className="size-4" aria-hidden="true" />}
          <ChevronDown className="size-3" aria-hidden="true" />
        </button>
        {noteMenu === 'all' && (
          <div
            role="menu"
            aria-label="Alle Haken"
            className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              disabled={allChecked}
              onClick={() => {
                setNoteMenu(null);
                setAllChecks(true);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
            >
              <ListChecks className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Alle abhaken</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={checks.checked === 0}
              onClick={() => {
                setNoteMenu(null);
                setAllChecks(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
            >
              <SquareMinus className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Alle Haken entfernen</span>
            </button>
          </div>
        )}
      </div>
    </div>
  ) : null;

  const undoAllRow = undoAll ? (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-[11px]" role="status">
      <span>Alle {undoAll.count} abgehakt</span>
      <button
        type="button"
        onClick={undoAllChecks}
        className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2 hover:opacity-80"
      >
        <Undo2 className="size-3" aria-hidden="true" />
        Rückgängig
      </button>
    </div>
  ) : null;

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
    // Ungespeichertes zuerst schreiben — der Umzug kopiert die Zeile aus der DB.
    await saveNow(false);
    const nextId = await onMoveNote(note.id, value || null);
    if (nextId && nextId !== note.id) {
      skipFlush.current = true;
      onReplaced(nextId);
    }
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
    <section
      ref={focusRef}
      data-testid={focus ? 'note-focus' : undefined}
      style={focus ? ({ ['--note-focus-w' as string]: focusWidth === 's' ? '640px' : focusWidth === 'l' ? '900px' : '760px' }) : undefined}
      className={focus
        ? `note-focus fixed inset-0 z-[60] min-h-0 space-y-3 overflow-y-auto rounded-none border-0 bg-background p-4 pb-[35vh] sm:px-8 sm:pt-6 ${chromeHidden ? 'chrome-hidden' : ''} ${dimOn ? '' : 'dim-off'}`
        : 'space-y-3 rounded-2xl border border-border/70 bg-card p-3 sm:p-5'}
      aria-label="Notiz"
      onPointerMove={focus ? armHide : undefined}
      onTouchStart={focus ? armHide : undefined}
      onKeyDownCapture={() => { lastKeyRef.current = Date.now(); armHide(); }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-9 shrink-0 px-2"
          onClick={() => void close()}
          aria-label="Zurück zur Liste"
        >
          <ChevronLeft className="size-5" aria-hidden="true" />
          <span className="hidden sm:inline">Zurück</span>
        </Button>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" aria-live="polite">
          {shareMsg || (saved === 'saved' ? 'gespeichert' : saved === 'dirty' ? 'speichert …' : '')}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <div className="relative" data-note-menu>
            <Button
              variant="ghost"
              size="icon"
              className="relative size-9"
              onClick={() => setNoteMenu(noteMenu === 'cal' ? null : 'cal')}
              aria-label={`Kalender: ${calLabel}`}
              title={`Kalender: ${calLabel}`}
              aria-haspopup="menu"
              aria-expanded={noteMenu === 'cal'}
            >
              <CalendarDays className="size-4" aria-hidden="true" />
              {curCalDot ? (
                <span className={`absolute bottom-1 right-1 size-2 rounded-full ring-2 ring-card ${curCalDot}`} aria-hidden="true" />
              ) : null}
            </Button>
            {noteMenu === 'cal' && (
              <div
                role="menu"
                aria-label="Kalender wählen"
                className="absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-border bg-popover p-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={calendarId === ''}
                  onClick={() => {
                    setNoteMenu(null);
                    chooseCalendar('');
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Check className={'size-3.5 shrink-0 ' + (calendarId === '' ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                  <span className="size-2 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden="true" />
                  <span className="flex-1 truncate">Nur ich (privat)</span>
                </button>
                {calendars.map((cal) => {
                  const dot = cal.color ? CALENDAR_COLORS.find((c) => c.key === cal.color)?.dotClass : undefined;
                  return (
                    <button
                      key={cal.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={calendarId === cal.id}
                      onClick={() => {
                        setNoteMenu(null);
                        chooseCalendar(cal.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                    >
                      <Check className={'size-3.5 shrink-0 ' + (calendarId === cal.id ? 'text-primary' : 'opacity-0')} aria-hidden="true" />
                      <span className={`size-2 shrink-0 rounded-full ${dot ?? 'bg-muted-foreground/40'}`} aria-hidden="true" />
                      <span className="flex-1 truncate">{cal.name}</span>
                      {cal.shared ? <Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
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
          {focus && (
            <>
              <Button variant="ghost" size="icon" className="size-9" onClick={() => setFocusWidth((w) => (w === 's' ? 'm' : w === 'm' ? 'l' : 's'))} aria-label={'Fokus-Breite ' + focusWidth.toUpperCase()} title="Breite S/M/L">
                <Columns2 className="size-4" aria-hidden="true" />
                <span className="sr-only">{focusWidth.toUpperCase()}</span>
              </Button>
              <Button variant="ghost" size="icon" className={'size-9 ' + (typewriter ? 'text-primary' : '')} onClick={() => setTypewriter((v) => !v)} aria-label="Typewriter-Scroll" aria-pressed={typewriter} title="Typewriter-Scroll">
                <MoveVertical className="size-4" aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="icon" className={'size-9 ' + (dimOn ? 'text-primary' : '')} onClick={() => setDimOn((v) => !v)} aria-label="Absatz-Fokus" aria-pressed={dimOn} title="Absatz-Fokus (iA)">
                <Pilcrow className="size-4" aria-hidden="true" />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            onClick={() => setFocus((v) => !v)}
            aria-label={focus ? 'Fokus verlassen' : 'Fokus-Ansicht'}
            aria-pressed={focus}
            title={focus ? 'Fokus verlassen (Esc)' : 'Fokus-Ansicht (⌘⇧F)'}
          >
            {focus ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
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
              onClick={() => void removeSelf()}
              aria-label="Notiz löschen"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {pendingCalendar !== null && (
        <div className="rounded-xl border border-primary/40 bg-primary/10 p-3 text-xs" role="alert">
          <p>
            „{calendars.find((c) => c.id === pendingCalendar)?.name}" ist geteilt — diese Notiz wird für alle sichtbar,
            die den Kalender sehen.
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

      {mode === 'edit' ? (
        <>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Titel"
            aria-label="Titel"
            className="note-title border-0 bg-transparent px-0 text-lg font-semibold shadow-none focus-visible:ring-0"
          />
          <TagPicker value={tags} onChange={handleTags} options={allTags} ariaLabel="Tags" />
          {checkAllRow}
          {undoAllRow}
          <div
            className={`note-editor relative overflow-hidden rounded-xl border border-border/60 bg-background/60 focus-within:border-primary/60 ${
              checkView === 'open' ? 'view-open' : checkView === 'bottom' ? 'view-bottom' : ''
            }`}
          >
            <EditorLoadBoundary key={editorKey}>
              <Suspense
                fallback={<div className="min-h-[50dvh] p-3 text-sm text-muted-foreground">Editor lädt …</div>}
              >
                <NoteRichEditor key={editorKey} initialValue={body} onChange={setBody} apiRef={richApi} />
              </Suspense>
            </EditorLoadBoundary>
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
          <div className={`note-format fixed inset-x-3 bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+0.5rem)] z-40 flex items-center gap-0.5 overflow-x-auto rounded-xl border border-border/70 bg-background p-1 shadow-[0_-6px_16px_rgba(0,0,0,0.28)] transition-opacity duration-200 md:static md:inset-auto md:z-auto ${focus && !hasSel && !formatPeek ? 'opacity-0 pointer-events-none' : ''}`} style={keyboardInset ? { bottom: keyboardInset + 8 } : undefined} role="toolbar" aria-label="Formatierung">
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
                { key: 'indent', label: 'Einrücken', icon: IndentIncrease },
                { key: 'outdent', label: 'Ausrücken', icon: IndentDecrease },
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
          {checkAllRow}
          {undoAllRow}
          {checkView === 'open' && checks.total > 0 && checks.checked === checks.total ? (
            <p className="text-xs text-muted-foreground">
              Alles erledigt ({checks.total}).{' '}
              <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setCheckView('all')}>
                Liste zeigen
              </button>
            </p>
          ) : null}
          {body.trim() ? (
            <div
              className={`md-body text-sm${checkView === 'open' ? ' view-open' : ''}`}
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
      {focus && (
        <button
          type="button"
          onClick={() => setFormatPeek((v) => !v)}
          aria-label="Formatierung anzeigen"
          aria-pressed={formatPeek}
          className={`note-done fixed bottom-[calc(env(safe-area-inset-bottom)+1rem)] left-4 z-[70] rounded-full border px-3 py-2 text-sm font-medium shadow-lg backdrop-blur ${formatPeek || hasSel ? 'border-primary/60 bg-primary/15 text-primary' : 'border-border/70 bg-card/95'}`}
        >
          Aa
        </button>
      )}
      {focus && (
        <button
          type="button"
          onClick={() => setFocus(false)}
          className="note-done fixed bottom-[calc(env(safe-area-inset-bottom)+1rem)] right-4 z-[70] rounded-full border border-border/70 bg-card/95 px-4 py-2 text-sm font-medium shadow-lg backdrop-blur"
          aria-label="Fokus beenden"
        >
          Fertig
        </button>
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
