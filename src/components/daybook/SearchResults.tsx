// Trefferliste zur Suche über Termine und Aufgaben.
import { useMemo } from 'react';
import type { Calendar, Contact, ManualEvent, Task } from '@/lib/types';

export interface SearchResultsProps {
  query: string;
  events: ManualEvent[];
  tasks: Task[];
  calendars: Calendar[];
  contacts?: Contact[];
  onOpen: (date: string) => void;
  onOpenContacts?: () => void;
}

const MAX = 40;

export function SearchResults({ query, events, tasks, calendars, contacts = [], onOpen, onOpenContacts }: SearchResultsProps) {
  const q = query.trim().toLowerCase();
  const colorOf = (id?: string) => calendars.find((c) => c.id === id)?.color ?? '#888';

  const hits = useMemo(() => {
    if (q.length < 2) return [];
    const ev = events
      .filter((e) => e.title.toLowerCase().includes(q) || (e.notes ?? '').toLowerCase().includes(q))
      .map((e) => ({ kind: 'Termin' as const, id: e.id, title: e.title, date: e.date, color: colorOf(e.calendarId) }));
    const ta = tasks
      .filter((t) => t.title.toLowerCase().includes(q) || (t.notes ?? '').toLowerCase().includes(q))
      .map((t) => ({ kind: 'Aufgabe' as const, id: t.id, title: t.title, date: t.due ?? '', color: '#888' }));
    const ko = contacts
      .filter((c) => c.name.toLowerCase().includes(q) || (c.account ?? '').toLowerCase().includes(q))
      .map((c) => ({ kind: 'Kontakt' as const, id: c.id, title: c.name, date: '', color: '#888' }));
    return [...ev, ...ta, ...ko].sort((a, b) => a.date.localeCompare(b.date));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, events, tasks, calendars, contacts]);

  if (q.length < 2) return <p className="text-xs text-muted-foreground">Mindestens zwei Zeichen.</p>;
  if (hits.length === 0) return <p className="text-xs text-muted-foreground">Nichts gefunden.</p>;

  const shown = hits.slice(0, MAX);

  return (
    <>
      {hits.length > MAX ? (
        <p className="text-xs text-muted-foreground">
          {MAX} von {hits.length} Treffern — Suche verfeinern.
        </p>
      ) : null}
    <ul className="space-y-1">
      {shown.map((h) => (
        <li key={h.kind + h.id}>
          <button
            type="button"
            onClick={() => (h.kind === 'Kontakt' && onOpenContacts ? onOpenContacts() : onOpen(h.date || new Date().toISOString().slice(0, 10)))}
            className="flex w-full items-center gap-2 rounded border border-border/60 px-2 py-1.5 text-left text-sm hover:bg-muted/60"
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: h.color }} />
            <span className="line-clamp-2 min-w-0 flex-1">{h.title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {h.kind}
              {h.date ? ` · ${h.date.split('-').reverse().slice(0, 2).join('.')}` : ''}
            </span>
          </button>
        </li>
      ))}
    </ul>
    </>
  );
}
