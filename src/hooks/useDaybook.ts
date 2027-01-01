// Datenschicht für die Oberfläche: liest/schreibt den verschlüsselten
// v4-Speicher und bietet dieselben Formen, die die alten Ansichten erwarten.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as db from '@/lib/nostr/v5db';
import { getV5Runtime, isV5Active, isV5Enabled, v5KeyringCalendars } from '@/lib/nostr/v5db';
import { saveKeyring } from '@/lib/nostr/bootstrap';
import { describeV5Round, dropPendingInvitesFor, isSyncPaused, markDeletedCalendar, resetV5RelayClient, scheduleV5Round, startLiveSync, v5Round } from '@/lib/nostr/syncv5';
import type { Kind, Row } from '@/lib/db';
import * as sync from '@/lib/sync';
import { dueStamp, resync, scheduleReminder } from '@/lib/reminders';
import { nextPosition } from '@/lib/tasks';
import { buildCalendar } from '@/lib/calendar';
import { draftFromManualEvent } from '@/lib/event-draft';
import type { Calendar, CalEvent, Contact, EventOverride, Goal, GoalMilestone, Habit, HabitLog, HabitSchedule, HabitType, IcsSource, ManualEvent, Recurrence, Subtask, Task } from '@/lib/types';
import type { Identity } from '@/lib/crypto';
import { importIcs as importRows } from '@/lib/icsImport';
import { todayISO } from '@/lib/date';
import { nextDue } from '@/lib/recurrence';
import { CALENDAR_COLORS } from '@/lib/calendar-color';
import { isRevokedCal } from '@/lib/nostr/revokedCals';
const COLOR_KEYS = new Set(CALENDAR_COLORS.map((c) => c.key));
import { haptic } from '@/lib/haptic';
import { nextCalendarColor } from '@/lib/calendars';
import { allTags, cleanTags, inlineTags, toggleCheckbox, type Note, type NoteDraft, repairListLines } from '@/lib/notes';
import { hasTagInBody, replaceTagInBody } from '@/lib/tagOps';
import { monthKeyOf } from '@/lib/habits';
import type { LoopHabitImport } from '@/lib/loopImport';

export interface CalendarDraftShape {
  name: string;
  color: string;
}

const VISIBLE = 'ui:visible';
const TRASH_KEY = 'notes:trash';
const TRASH_TTL = 7 * 24 * 3600 * 1000;

export interface HabitDraft {
  name: string;
  question?: string;
  type: HabitType;
  target: number;
  unit?: string;
  step?: number;
  decimals?: number;
  direction?: 'up' | 'down';
  start?: number | null;
  /** Optionales Ziel direkt beim Anlegen/Bearbeiten (wird als Goal gespeichert). */
  goalTarget?: number | null;
  color: string;
  schedule: HabitSchedule;
  why?: string;
  archived?: boolean;
  calendarId?: string | null;
}

export interface GoalDraft {
  title: string;
  why?: string;
  target: number;
  unit?: string;
  linkedHabitId?: string | null;
  metricHabitId?: string | null;
  direction?: 'up' | 'down';
  startValue?: number | null;
  start?: string | null;
  deadline?: string | null;
  current?: number;
  milestones?: GoalMilestone[];
  calendarId?: string | null;
}

export interface NoteTrashItem {
  id: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number;
  archived?: boolean;
  calendarId?: string | null;
  createdBy?: string;
}

/** Dateiname als Kalendername: Hash-Präfix und Endung weg. */
function niceName(file: string): string {
  return file.replace(/^[0-9a-f]{32}-/i, '').replace(/\.ics$/i, '') || 'Import';
}

/** Kalendertag lokal verschieben (kein UTC-Versatz). */
function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function useDaybookState(identity: Identity | null) {
  const [rows, setRows] = useState<Row[]>([]);
  const [lastSync, setLastSync] = useState(0);
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const [status, setStatus] = useState('');
  const [lastDeleted, setLastDeleted] = useState<{ kind: Kind; id: string; data: Record<string, unknown>; ref: string; label: string } | null>(null);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [noteTrash, setNoteTrash] = useState<NoteTrashItem[]>([]);
  const running = useRef(0);

  const refresh = useCallback(async () => {
    const all = await db.allRows();
    setRows(all);
    const next: Record<string, string> = {};
    for (const c of all.filter((r) => r.kind === 'calendars')) {
      const role = await db.getMeta<string>(`role:${c.id}`);
      if (role) next[c.id] = role;
    }
    setRoles(next);
    // Papierkorb der Notizen: nur 7 Tage lokal aufbewahren.
    const trash = (await db.getMeta<NoteTrashItem[]>(TRASH_KEY)) ?? [];
    const fresh = trash.filter((t) => Date.now() - t.deletedAt < TRASH_TTL);
    if (fresh.length !== trash.length) await db.setMeta(TRASH_KEY, fresh).catch(() => undefined);
    setNoteTrash(fresh);
  }, []);

  // v5: a local change schedules a background push (~0.5 s) instead of waiting for the tick.
  const kickSync = useCallback(() => {
    if (!identity) return;
    if (isV5Active()) scheduleV5Round({}, 120);
    // v4-Server-Sync ist stillgelegt; v4-DB bleibt nur Import/Keys/Contacts
  }, [identity]);

  // Termine ohne Kalender (z. B. nach dem Löschen ihres Kalenders) einsammeln.
  const repairOrphans = useCallback(async () => {
    const all = await db.allRows();
    const cals = all.filter((r) => r.kind === 'calendars');
    const orphans = all.filter((r) => r.kind === 'events' && !cals.some((c) => c.id === r.ref));
    // v5: never steal events of a temporarily missing calendar into Private
    if (orphans.length === 0 || (await import('@/lib/nostr/v5db')).isV5Active()) return;
    let target = cals[0]?.id;
    if (!target) {
      target = crypto.randomUUID();
      if (identity) {
        const { newContentKey, exportKey, wrapKey } = await import('@/lib/crypto');
        const sealed = await wrapKey(identity.master, await exportKey(await newContentKey()));
        await db.setMeta(`key:${target}`, sealed);
        await db.putRow({ kind: 'keys', id: `cal:${target}`, ref: target, updatedAt: Date.now(), data: { sealed } });
      }
      await db.putRow({
        kind: 'calendars',
        id: target,
        ref: target,
        updatedAt: Date.now(),
        data: { name: 'Kalender', color: nextCalendarColor([]) },
      });
    }
    for (const row of orphans) await db.putRow({ ...row, ref: target, updatedAt: Date.now() });
    await refresh();
  }, [identity, refresh]);

  // v5 bootstrap finished after login: reload from the v5 store once.
  useEffect(() => {
    const onReady = () => { void refresh(); };
    window.addEventListener('daybook5:ready', onReady);
    return () => window.removeEventListener('daybook5:ready', onReady);
  }, [refresh]);

  useEffect(() => {
    if (!identity) return;
    let alive = true;
    // Erst die lokalen Zeilen zeigen, dann mit dem Server abgleichen.
    const early = window.setTimeout(() => void refresh(), 0);
    // Rückfall: solange die App offen ist, fällige Aufgaben selbst melden.
    const seen = new Set<string>();
    const localTimer = window.setInterval(() => {
      for (const row of rowsRef.current) {
        if (row.kind !== 'tasks') continue;
        const t = row.data as { title: string; due: string | null; dueTime?: string | null; done: boolean };
        if (t.done || seen.has(row.id)) continue;
        const at = dueStamp(t.due, t.dueTime);
        if (!at || at > Date.now() || Date.now() - at > 120_000) continue;
        seen.add(row.id);
        void (async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          await reg?.showNotification('Aufgabe fällig', { body: t.title, icon: '/icon-192.png', tag: row.id });
        })();
      }
    }, 30_000);
    // Einmal je Start: Erinnerungen für kommende Aufgaben nachziehen.
    void resync(rowsRef.current.filter((r) => r.kind === 'tasks').map((r) => r.data as { id: string; title: string; due: string | null; dueTime?: string | null; done: boolean })).catch(() => undefined);
    let firstTick = true;
    const tick = async () => {
      if (!alive) return;
      // Wächter: hängt eine Runde, darf sie den Takt nach 40 s nicht mehr sperren.
      if (running.current && Date.now() - running.current < 40_000) return;
      running.current = Date.now();
      setStatus(`läuft ${new Date().toLocaleTimeString('de-DE')}`);
      sync.report('tick', { acc: identity.accountId.slice(0, 12), build: window.__daybookBuild, on: navigator.onLine });
      try {
        if (isV5Enabled() && !isV5Active()) {
          running.current = 0;
          window.setTimeout(() => void tick(), 400);
          return;
        }
        if (isV5Active()) {
          if (isSyncPaused()) { setStatus('Sync pausiert — nur dieses Gerät'); running.current = 0; return; }
          setStatus('v5: gleiche ab …');
          const vr = await v5Round({ onProgress: (m) => setStatus(m) });
          if (firstTick || vr.changed) { firstTick = false; await refresh(); }
          setStatus(`${describeV5Round(vr)}${vr.ms ? ` · ${Math.round(vr.ms)} ms` : ''}`);
          setLastSync(Date.now());
          return;
        }
        // v4-Server-Sync entfernt: v5 ist Default (Dev-Toggle aus => nur lokal)
        setStatus(isV5Enabled() ? 'v5: startet …' : 'Sync aus');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fehler';
        sync.report('round-error', { msg, acc: identity.accountId.slice(0, 12), build: window.__daybookBuild });
        setStatus(msg);
      } finally {
        running.current = 0;
      }
    };
    const kick = window.setTimeout(() => {
      // Aufräumen darf den Takt nicht verhindern.
      void repairOrphans().catch(() => undefined).then(() => tick());
    }, 0);
    const stopWatch = sync.watch(() => void tick());
    const stopLive = startLiveSync();
    const timer = window.setInterval(() => void tick(), document.visibilityState === 'visible' ? 2_500 : 15_000);
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      resetV5RelayClient(); // iOS/Safari wakes with dead sockets -> fresh pool, fast queries
      void tick();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      alive = false;
      window.clearTimeout(early);
      window.clearInterval(localTimer);
      window.clearTimeout(kick);
      window.clearInterval(timer);
      stopLive();
      stopWatch();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [identity, refresh, repairOrphans]);

  // Absichtlich von `rows` abhängig: nach jedem Datenwechsel wird die
  // Sichtbarkeitswahl neu aus dem Speicher gelesen.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const visible = useMemo(() => JSON.parse(localStorage.getItem(VISIBLE) ?? '{}') as Record<string, boolean>, [rows]);

  const calendars: Calendar[] = useMemo(() => {
    const fromRows: Calendar[] = rows
      .filter((r) => r.kind === 'calendars')
      .map((r) => ({
        id: r.id,
        name: String(r.data.name ?? 'Kalender'),
        color: String(r.data.color ?? 'gruen'),
        shared: Boolean(r.data.sharedFrom),
        sharedWith: [],
        visible: visible[r.id] !== false,
        createdAt: r.updatedAt,
        updatedAt: r.updatedAt,
        sharedFrom: r.data.sharedFrom ? String(r.data.sharedFrom) : undefined,
        revoked: isRevokedCal(r.id),
      }));
    // UI safety net: keys exist in the keyring but the label row is missing/locked -> still list it.
    const known = new Set(fromRows.map((c) => c.id));
    const extra: Calendar[] = v5KeyringCalendars()
      .filter((c) => !known.has(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name || 'Kalender',
        color: c.color && COLOR_KEYS.has(c.color) ? c.color : 'gruen',
        shared: false,
        sharedWith: [],
        visible: visible[c.id] !== false,
        createdAt: 0,
        updatedAt: 0,
        revoked: isRevokedCal(c.id),
      }));
    return [...fromRows, ...extra];
  }, [rows, visible]);

  const manualEvents: ManualEvent[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'events')
        .map((r) => ({
          id: r.id,
          calendarId: r.ref,
          title: String(r.data.title ?? 'Termin'),
          date: String(r.data.date ?? todayISO()),
          endDate: r.data.endDate ? String(r.data.endDate) : undefined,
          startTime: (r.data.startTime ?? r.data.start) ? String(r.data.startTime ?? r.data.start) : null,
          endTime: (r.data.endTime ?? r.data.end) ? String(r.data.endTime ?? r.data.end) : null,
          allDay: Boolean(r.data.allDay ?? !(r.data.startTime ?? r.data.start)),
          category: String(r.data.category ?? ''),
          location: String(r.data.location ?? ''),
          notes: String(r.data.notes ?? ''),
          rule: r.data.rule ? String(r.data.rule) : undefined,
          exdates: Array.isArray(r.data.exdates) ? (r.data.exdates as string[]) : undefined,
          recid: r.data.recid ? String(r.data.recid) : undefined,
          logicalId: r.data.logicalId ? String(r.data.logicalId) : undefined,
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
        })),
    [rows],
  );

  const tasks: Task[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'tasks')
        .map((r) => ({
          id: r.id,
          title: String(r.data.title ?? ''),
          notes: String(r.data.notes ?? ''),
          due: (r.data.due as string | null) ?? null,
          dueTime: (r.data.dueTime as string | null) ?? null,
          recurrence: (r.data.recurrence as Recurrence | undefined) ?? ({ freq: 'none' } as const),
          subtasks: [] as Subtask[],
          done: Boolean(r.data.done),
          high: Boolean(r.data.high),
          calendarId: (r.data.calendarId as string | null) ?? (r.ref || null),
          assignee: (r.data.assignee as string | null) ?? null,
          assigneeName: (r.data.assigneeName as string | null) ?? null,
          completedAt: (r.data.completedAt as number | null) ?? null,
          tags: cleanTags(Array.isArray(r.data.tags) ? (r.data.tags as string[]) : []),
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
          position: Number(r.data.position ?? 0),
        }))
        .sort((a, b) => a.position - b.position),
    [rows],
  );

  const notes: Note[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'notes')
        .map((r) => ({
          id: r.id,
          title: String(r.data.title ?? ''),
          body: repairListLines(String(r.data.body ?? '')),
          tags: cleanTags(Array.isArray(r.data.tags) ? (r.data.tags as string[]) : []),
          pinned: Boolean(r.data.pinned),
          createdAt: Number(r.data.createdAt ?? r.updatedAt),
          updatedAt: r.updatedAt,
          calendarId: (r.data.calendarId as string | null) ?? (r.ref || null),
          createdBy: String(r.data.createdBy ?? ''),
          archived: Boolean(r.data.archived),
        }))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt),
    [rows],
  );

  const habits: Habit[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'habits')
        .map((r) => ({
          id: r.id,
          name: String(r.data.name ?? ''),
          question: String(r.data.question ?? ''),
          type: (r.data.type as HabitType | undefined) ?? 'yes',
          target: Number(r.data.target ?? 1) || 1,
          unit: String(r.data.unit ?? ''),
          step: r.data.step != null ? Number(r.data.step) : undefined,
          decimals: r.data.decimals != null ? Number(r.data.decimals) : undefined,
          direction: r.data.direction === 'up' ? ('up' as const) : r.data.direction === 'down' ? ('down' as const) : undefined,
          start: r.data.start != null ? Number(r.data.start) : null,
          archivedAt: (r.data.archivedAt as string | null) ?? null,
          color: String(r.data.color ?? 'gruen'),
          schedule: (r.data.schedule as HabitSchedule | undefined) ?? { type: 'daily' },
          why: String(r.data.why ?? ''),
          createdAt: Number(r.data.createdAt ?? r.updatedAt),
          updatedAt: r.updatedAt,
          position: Number(r.data.position ?? 0),
          archived: Boolean(r.data.archived),
          calendarId: (r.data.calendarId as string | null) ?? (r.ref || null),
          createdBy: String(r.data.createdBy ?? ''),
        }))
        .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt),
    [rows],
  );

  const habitLogs: HabitLog[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'habitLogs')
        .map((r) => {
          const raw = (r.data.entries as Record<string, unknown> | undefined) ?? {};
          const entries: Record<string, number> = {};
          for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') entries[k] = v;
          return {
            id: r.id,
            habitId: String(r.data.habitId ?? ''),
            month: String(r.data.month ?? ''),
            account: String(r.data.account ?? ''),
            entries,
            updatedAt: r.updatedAt,
          };
        }),
    [rows],
  );

  const goals: Goal[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'goals')
        .map((r) => ({
          id: r.id,
          title: String(r.data.title ?? ''),
          why: String(r.data.why ?? ''),
          target: Number(r.data.target ?? 0) || 0,
          unit: String(r.data.unit ?? ''),
          linkedHabitId: (r.data.linkedHabitId as string | null) ?? null,
          metricHabitId: (r.data.metricHabitId as string | null) ?? null,
          direction: r.data.direction === 'down' ? ('down' as const) : r.data.direction === 'up' ? ('up' as const) : undefined,
          startValue: r.data.startValue != null ? Number(r.data.startValue) : null,
          start: (r.data.start as string | null) ?? null,
          deadline: (r.data.deadline as string | null) ?? null,
          current: Number(r.data.current ?? 0) || 0,
          milestones: Array.isArray(r.data.milestones) ? (r.data.milestones as GoalMilestone[]) : [],
          createdAt: Number(r.data.createdAt ?? r.updatedAt),
          updatedAt: r.updatedAt,
          position: Number(r.data.position ?? 0),
          calendarId: (r.data.calendarId as string | null) ?? (r.ref || null),
          createdBy: String(r.data.createdBy ?? ''),
        }))
        .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt),
    [rows],
  );

  /** Gemeinsamer Tag-Vorrat (Notizen + Aufgaben) mit Zählern. */
  const tagPool: { tag: string; count: number }[] = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows) {
      if (r.kind === 'notes') {
        const body = String(r.data.body ?? '');
        const tags = cleanTags(Array.isArray(r.data.tags) ? (r.data.tags as string[]) : []);
        for (const tag of allTags(tags, body)) map.set(tag, (map.get(tag) ?? 0) + 1);
      } else if (r.kind === 'tasks') {
        const notes = String(r.data.notes ?? '');
        const tags = cleanTags(Array.isArray(r.data.tags) ? (r.data.tags as string[]) : []);
        for (const tag of allTags(tags, notes)) map.set(tag, (map.get(tag) ?? 0) + 1);
      }
    }
    return [...map.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [rows]);

  const contacts: Contact[] = useMemo(
    () =>
      rows
        .filter((r) => r.kind === 'contacts')
        .map((r) => ({
          id: r.id,
          name: String(r.data.name ?? ''),
          note: String(r.data.note ?? ''),
          account: r.data.account ? String(r.data.account) : undefined,
          npub: r.data.npub ? String(r.data.npub) : undefined,
          nip05: r.data.nip05 ? String(r.data.nip05) : undefined,
          picture: r.data.picture ? String(r.data.picture) : undefined,
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [rows],
  );

  /** Sofort synchronisieren (Knopf in den Einstellungen). */
  /** Alles lokal wegwerfen und frisch vom Server holen (Anmeldung bleibt). */
  /** Clear local cache (v5 Dexie meta/items + sidecar) and rebuild from relays. */
  async function refetchAll() {
    await db.clearAll();
    await refresh();
    await syncNow();
  }

  async function syncNow() {
    if (!identity) return;
    try {
      if (isV5Active()) {
        setStatus('v5: gleiche ab …');
        const vr = await v5Round({ onProgress: (m) => setStatus(m) });
        await refresh();
        setStatus(describeV5Round(vr));
        setLastSync(Date.now());
        return;
      }
      // v4-Netzwerk ist stillgelegt (Dev-Toggle aus): lokal weiterarbeiten, kein Server-Call
      await refresh();
      setStatus('Sync aus — nur dieses Gerät');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function addContact(name: string, address = '', extra: Record<string, unknown> = {}) {
    const now = Date.now();
    const a = address.trim();
    const data: Record<string, unknown> = { name, note: '', createdAt: now, updatedAt: now, ...extra };
    if (/^npub1[02-9ac-hj-np-z]{20,}$/i.test(a)) data.npub = a;
    else if (/^[0-9a-f]{32}$/i.test(a)) data.account = a.toLowerCase();
    else if (a) data.note = a;
    await db.putRow({ kind: 'contacts', id: crypto.randomUUID(), ref: '', updatedAt: now, data });
    await refresh();
    kickSync();
  }

  async function updateContact(id: string, patch: { name?: string; npub?: string; nip05?: string; picture?: string; note?: string }) {
    const row = rows.find((r) => r.kind === 'contacts' && r.id === id);
    if (!row) return;
    const now = Date.now();
    await db.putRow({ ...row, updatedAt: now, data: { ...row.data, ...patch, updatedAt: now } });
    await refresh();
    kickSync();
  }

  async function renameContact(id: string, name: string) {
    const row = rows.find((r) => r.kind === 'contacts' && r.id === id);
    if (!row) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, name } });
    await refresh();
    kickSync();
  }

  async function removeContact(id: string) {
    const gone = rows.find((r) => r.kind === 'contacts' && r.id === id);
    if (gone) setLastDeleted({ kind: 'contacts', id, data: gone.data, ref: gone.ref, label: 'Kontakt' });
    await sync.queueTombstone('contacts', id, '');
    await db.deleteRow('contacts', id);
    await refresh();
    kickSync();
  }

  const calendar = useMemo(() => buildCalendar([], manualEvents), [manualEvents]);
  const sources: IcsSource[] = [];

  /* ------------------------------------------------------------- Kalender */

  const readKey = async (id: string) => db.getMeta<unknown>(`key:${id}`);

  async function writeCalendarRow(id: string, name: string, color: string, update = false) {
    if (update) {
      const row = rows.find((r) => r.id === id);
      if (row) await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, name, color } });
    } else {
      await db.putRow({ kind: 'calendars', id, ref: id, updatedAt: Date.now(), data: { name, color } });
    }
    await refresh();
  }

  async function addCalendar(draft: CalendarDraftShape) {
    if (!identity) return;
    const id = crypto.randomUUID();
    const { newContentKey, exportKey, wrapKey } = await import('@/lib/crypto');
    const sealed = await wrapKey(identity.master, await exportKey(await newContentKey()));
    await db.setMeta(`key:${id}`, sealed);
    await db.putRow({ kind: 'keys', id: `cal:${id}`, ref: id, updatedAt: Date.now(), data: { sealed } });
    await writeCalendarRow(id, draft.name, draft.color || nextCalendarColor(calendars));
    kickSync();
  }

  async function updateCalendar(id: string, draft: CalendarDraftShape) {
    await writeCalendarRow(id, draft.name, draft.color, true);
    kickSync();
  }

  async function removeCalendar(id: string, keepEvents = false) {
    for (const ev of rows.filter((r) => r.kind === 'events' && r.ref === id)) {
      const into = calendars.find((c) => c.id !== id);
      if (keepEvents && into) {
        await db.putRow({ ...ev, ref: into.id, updatedAt: Date.now() });
      } else {
        await sync.queueTombstone('events', ev.id, ev.ref);
        await db.deleteRow('events', ev.id);
      }
    }
    // Aufgaben wandern mit ihrem Kalender: mitnehmen oder mitlöschen.
    for (const task of rows.filter((r) => r.kind === 'tasks' && r.ref === id)) {
      const into = calendars.find((c) => c.id !== id);
      if (keepEvents && into) {
        await db.putRow({ ...task, ref: into.id, updatedAt: Date.now(), data: { ...task.data, calendarId: into.id } });
      } else {
        await sync.queueTombstone('tasks', task.id, id);
        await db.deleteRow('tasks', task.id);
      }
    }
    await markDeletedCalendar(id);
    await dropPendingInvitesFor(id);
    await sync.queueTombstone('calendars', id, id);
    await db.deleteRow('calendars', id);
    // drop the calendar's keys so self-heal/UI fallback never resurrect it
    try {
      const rt = getV5Runtime();
      if (rt) {
        for (const p of rt.cfg.keyring.all()) if (p.cal === id) rt.cfg.keyring.remove(id, p.epoch);
        saveKeyring(rt.cfg.keyring);
      }
    } catch { /* ignore */ }
    await refresh();
    kickSync();
  }

  function toggleCalendarVisible(id: string) {
    const map = JSON.parse(localStorage.getItem(VISIBLE) ?? '{}') as Record<string, boolean>;
    map[id] = map[id] === false;
    localStorage.setItem(VISIBLE, JSON.stringify(map));
    setRows((cur) => [...cur]);
  }

  /* --------------------------------------------------------------- Termine */

  /** Nur EIN Vorkommen einer Serie ändern (Ausnahme-Zeile). */
  async function overrideOccurrence(baseId: string, occurrenceDate: string, payload: Record<string, unknown>) {
    const base = rows.find((r) => r.kind === 'events' && r.id === baseId);
    if (!base) return;
    const key = `${baseId}#${occurrenceDate}`;
    await db.putRow({
      kind: 'events',
      id: crypto.randomUUID(),
      ref: String(payload.calendarId ?? base.ref),
      updatedAt: Date.now(),
      data: { ...payload, logicalId: key, recid: occurrenceDate },
    });
    await refresh();
    kickSync();
  }

  /** Serie ab einem Vorkommen teilen: altes Ende dort kappen, neuer Teil ab da. */
  async function splitSeries(baseId: string, occurrenceStart: string, payload: Record<string, unknown>) {
    const base = rows.find((r) => r.kind === 'events' && r.id === baseId);
    if (!base) return;
    const data = base.data as { rule?: string; exdates?: string[] };
    const rule = (data.rule ?? '').replace(/;?UNTIL=\d{8}/, '');
    const day = occurrenceStart.slice(0, 10);
    // Letzter Tag VOR dem Schnitt.
    const before = new Date(`${day}T12:00:00`);
    before.setDate(before.getDate() - 1);
    const lastOld = before.toISOString().slice(0, 10).replace(/-/g, '');
    await db.putRow({
      ...base,
      updatedAt: Date.now(),
      data: { ...base.data, rule: `${rule};UNTIL=${lastOld}` },
    });
    await db.putRow({
      kind: 'events',
      id: crypto.randomUUID(),
      ref: String(payload.calendarId ?? base.ref),
      updatedAt: Date.now() + 1,
      data: { ...payload, date: day, rule },
    });
    await refresh();
    kickSync();
  }

  /** Nur EIN Vorkommen auslassen (EXDATE an der Serie). */
  async function excludeOccurrence(baseId: string, occurrenceDate: string) {
    const base = rows.find((r) => r.kind === 'events' && r.id === baseId);
    if (!base) return;
    const data = base.data as { exdates?: string[] };
    const list = [...(data.exdates ?? [])];
    if (!list.includes(occurrenceDate)) list.push(occurrenceDate);
    await db.putRow({ ...base, updatedAt: Date.now(), data: { ...base.data, exdates: list } });
    await refresh();
    kickSync();
  }

  async function addEvent(payload: Record<string, unknown>) {
    const calendarId = String(payload.calendarId ?? calendars[0]?.id ?? '');
    if (!calendarId) return;
    await db.putRow({ kind: 'events', id: crypto.randomUUID(), ref: calendarId, updatedAt: Date.now(), data: payload });
    await refresh();
    kickSync();
  }

  async function updateEvent(id: string, payload: Record<string, unknown>) {
    const row = rows.find((r) => r.kind === 'events' && r.id === id);
    if (!row) return;
    await db.putRow({ ...row, ref: String(payload.calendarId ?? row.ref), updatedAt: Date.now(), data: payload });
    await refresh();
    kickSync();
  }

  /** Alle Termine eines Kalenders löschen, Kalender bleibt. */
  async function clearCalendar(id: string) {
    const victims = rows.filter((r) => r.kind === 'events' && r.ref === id);
    for (const ev of victims) {
      await sync.queueTombstone('events', ev.id, id);
      await db.deleteRow('events', ev.id);
    }
    setLastDeleted(null);
    await refresh();
    kickSync();
  }

  async function removeEvent(id: string) {
    haptic(12);
    const row = rows.find((r) => r.kind === 'events' && r.id === id);
    if (row) {
      setLastDeleted({ kind: 'events', id, data: row.data, ref: row.ref, label: String((row.data as { title?: string }).title ?? 'Termin') });
    }
    await sync.queueTombstone('events', id, row?.ref ?? '');
    await db.deleteRow('events', id);
    await refresh();
    // Sofort senden: sonst erfährt die Gegenseite es erst beim nächsten Takt
    // (oder nie, wenn die App vorher geschlossen wird).
    kickSync();
  }

  async function overrideEvent(occurrence: CalEvent, patch: Partial<CalEvent>) {
    const row = rows.find((r) => r.kind === 'events' && r.id === occurrence.uid);
    if (!row) return;
    const data: Record<string, unknown> = {
      ...row.data,
      title: patch.title ?? row.data.title,
      notes: patch.description ?? row.data.notes ?? '',
      date: patch.start ? patch.start.slice(0, 10) : row.data.date,
      start: patch.allDay ? '' : patch.start ? patch.start.slice(11, 16) : row.data.start,
      end: patch.allDay ? '' : patch.end ? patch.end.slice(11, 16) : row.data.end,
    };
    await db.putRow({ ...row, ref: patch.calendarId ?? row.ref, updatedAt: Date.now(), data });
    await refresh();
    kickSync();
  }

  async function removeImportedEvent(event: CalEvent) {
    await removeEvent(event.uid);
  }

  /* ------------------------------------------------------------ Aufgaben */

  /** Erinnerung passend zur Fälligkeit setzen (Vergangenheit = löschen). */
  async function setReminderFor(id: string, due: string | null, time: string | null, title: string) {
    const at = dueStamp(due, time);
    if (at && at > Date.now() - 60_000) await scheduleReminder(id, at, title);
    else await scheduleReminder(id, null, title);
  }


  // --- Notizen -------------------------------------------------------------

  async function addNote(draft: NoteDraft & { createdBy?: string }): Promise<string> {
    const id = crypto.randomUUID();
    const now = Date.now();
    const calendarId = draft.calendarId || null;
    await db.putRow({
      kind: 'notes',
      id,
      ref: calendarId ?? '',
      updatedAt: now,
      data: {
        title: draft.title,
        body: draft.body,
        tags: cleanTags(draft.tags),
        pinned: Boolean(draft.pinned),
        createdAt: draft.createdAt ?? now,
        archived: Boolean(draft.archived),
        calendarId,
        createdBy: draft.createdBy || identity?.accountId || '',
      },
    });
    await refresh();
    kickSync();
    return id;
  }

  /** Frische Zeile aus der DB (nicht der React-Snapshot) für Read-Modify-Write. */
  async function freshRow(kind: Kind, id: string) {
    return (await db.getRow(kind, id)) ?? rows.find((r) => r.kind === kind && r.id === id);
  }

  async function updateNote(id: string, patch: Partial<NoteDraft>) {
    const row = await freshRow('notes', id);
    if (!row) return;
    const next = {
      ...row.data,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.tags !== undefined ? { tags: cleanTags(patch.tags) } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.archived !== undefined ? { archived: Boolean(patch.archived) } : {}),
      ...(patch.calendarId !== undefined ? { calendarId: patch.calendarId || null } : {}),
    };
    const ref = patch.calendarId !== undefined ? (patch.calendarId || '') : row.ref;
    await db.putRow({ ...row, ref, updatedAt: Date.now(), data: next });
    await refresh();
    kickSync();
  }

  /** Notiz in einen Kalender verschieben oder wieder privat machen.
   *  Liegt sie bisher in einem Kalender, bekommen die Mitglieder des alten
   *  Kalenders eine Löschung und die Notiz zieht als neue Zeile um; privat
   *  → Kalender nutzt dieselbe Zeile weiter. */
  async function moveNote(id: string, calendarId: string | null): Promise<string> {
    const row = await freshRow('notes', id);
    if (!row) return id;
    const oldRef = row.ref || '';
    const target = calendarId ?? '';
    if (target === oldRef) return id;
    if (!oldRef) {
      await db.putRow({
        ...row,
        ref: target,
        updatedAt: Date.now(),
        data: {
          ...row.data,
          calendarId: target || null,
          // Privat → geteilt: ohne Urheber könnte jedes Mitglied löschen.
          ...(row.data.createdBy ? {} : { createdBy: identity?.accountId || '' }),
        },
      });
      await refresh();
      kickSync();
      return id;
    }
    const data = row.data as {
      title?: string;
      body?: string;
      tags?: string[];
      pinned?: boolean;
      archived?: boolean;
      createdAt?: number;
      createdBy?: string;
    };
    const newId = await addNote({
      title: String(data.title ?? ''),
      body: String(data.body ?? ''),
      tags: Array.isArray(data.tags) ? (data.tags as string[]) : [],
      pinned: Boolean(data.pinned),
      archived: Boolean(data.archived),
      createdAt: Number.isFinite(data.createdAt) ? Number(data.createdAt) : undefined,
      createdBy: data.createdBy || undefined,
      calendarId: target || null,
    });
    await sync.queueTombstone('notes', id, oldRef);
    await db.deleteRow('notes', id);
    await refresh();
    kickSync();
    return newId;
  }

  /** Tag überall umbenennen (Tag-Liste + #tag im Text). */
  async function renameTag(from: string, to: string): Promise<void> {
    const oldTag = cleanTags([from])[0];
    const newTag = cleanTags([to])[0];
    if (!oldTag || !newTag || oldTag === newTag) return;
    const now = Date.now();
    for (const row of rows.filter((r) => r.kind === 'notes')) {
      const tags = cleanTags(Array.isArray(row.data.tags) ? (row.data.tags as string[]) : []);
      const body = String(row.data.body ?? '');
      const hasTag = tags.includes(oldTag);
      if (!hasTag && !hasTagInBody(body, oldTag)) continue;
      const nextTags = cleanTags(tags.map((t) => (t === oldTag ? newTag : t)).concat(hasTag ? [newTag] : []));
      const nextBody = replaceTagInBody(body, oldTag, newTag);
      await db.putRow({ ...row, updatedAt: now, data: { ...row.data, tags: nextTags, body: nextBody } });
    }
    for (const row of rows.filter((r) => r.kind === 'tasks')) {
      const tags = cleanTags(Array.isArray(row.data.tags) ? (row.data.tags as string[]) : []);
      const notes = String(row.data.notes ?? '');
      const hasTag = tags.includes(oldTag);
      if (!hasTag && !hasTagInBody(notes, oldTag)) continue;
      const nextTags = cleanTags(tags.map((t) => (t === oldTag ? newTag : t)).concat(hasTag ? [newTag] : []));
      await db.putRow({
        ...row,
        updatedAt: now,
        data: { ...row.data, tags: nextTags, notes: replaceTagInBody(notes, oldTag, newTag) },
      });
    }
    await refresh();
    kickSync();
  }

  /** Tag überall löschen: aus allen Tag-Listen und als #tag im Text entfernen. */
  async function deleteTag(tag: string): Promise<void> {
    const target = cleanTags([tag])[0];
    if (!target) return;
    const now = Date.now();
    for (const row of rows.filter((r) => r.kind === 'notes')) {
      const tags = cleanTags(Array.isArray(row.data.tags) ? (row.data.tags as string[]) : []);
      const body = String(row.data.body ?? '');
      if (!tags.includes(target) && !hasTagInBody(body, target)) continue;
      const nextTags = tags.filter((t) => t !== target);
      const nextBody = replaceTagInBody(body, target, null);
      await db.putRow({ ...row, updatedAt: now, data: { ...row.data, tags: nextTags, body: nextBody } });
    }
    for (const row of rows.filter((r) => r.kind === 'tasks')) {
      const tags = cleanTags(Array.isArray(row.data.tags) ? (row.data.tags as string[]) : []);
      const notes = String(row.data.notes ?? '');
      if (!tags.includes(target) && !hasTagInBody(notes, target)) continue;
      await db.putRow({
        ...row,
        updatedAt: now,
        data: { ...row.data, tags: tags.filter((t) => t !== target), notes: replaceTagInBody(notes, target, null) },
      });
    }
    await refresh();
    kickSync();
  }

  async function removeNote(idOrNote: string | Note) {
    haptic(12);
    const id = typeof idOrNote === 'string' ? idOrNote : idOrNote.id;
    const row = await freshRow('notes', id);
    if (row) {
      setLastDeleted({
        kind: 'notes',
        id,
        data: row.data,
        ref: row.ref,
        label: String((row.data as { title?: string }).title || 'Notiz'),
      });
    }
    if (row) {
      const trash = (await db.getMeta<NoteTrashItem[]>(TRASH_KEY)) ?? [];
      const item: NoteTrashItem = {
        id,
        title: String(row.data.title ?? ''),
        body: String(row.data.body ?? ''),
        tags: cleanTags(Array.isArray(row.data.tags) ? (row.data.tags as string[]) : []),
        pinned: Boolean(row.data.pinned),
        createdAt: Number(row.data.createdAt ?? row.updatedAt),
        updatedAt: row.updatedAt,
        deletedAt: Date.now(),
        archived: Boolean(row.data.archived),
        calendarId: (row.data.calendarId as string | null | undefined) ?? null,
        createdBy: String(row.data.createdBy ?? ''),
      };
      await db.setMeta(TRASH_KEY, [item, ...trash.filter((t) => t.id !== id)].slice(0, 50));
    }
    // Grabstein mit der Ref der Zeile: sonst sehen Mitglieder die Löschung nie.
    await sync.queueTombstone('notes', id, row?.ref ?? '');
    await db.deleteRow('notes', id);
    await refresh();
    kickSync();
  }

  /** Notiz aus dem Papierkorb zurückholen (als neue Zeile mit neuem id). */
  async function restoreTrashedNote(id: string): Promise<void> {
    const trash = (await db.getMeta<NoteTrashItem[]>(TRASH_KEY)) ?? [];
    const item = trash.find((t) => t.id === id);
    if (!item) return;
    await db.setMeta(TRASH_KEY, trash.filter((t) => t.id !== id));
    // Kalender und Urheber erhalten: eine geteilte Notiz bleibt geteilt.
    await addNote({
      title: item.title,
      body: item.body,
      tags: item.tags,
      pinned: item.pinned,
      archived: Boolean(item.archived),
      calendarId: item.calendarId ?? null,
      createdBy: item.createdBy || undefined,
    });
    await refresh();
  }

  async function purgeTrashedNote(id: string): Promise<void> {
    const trash = (await db.getMeta<NoteTrashItem[]>(TRASH_KEY)) ?? [];
    await db.setMeta(TRASH_KEY, trash.filter((t) => t.id !== id));
    await refresh();
  }

  async function toggleNotePinned(id: string) {
    const row = await freshRow('notes', id);
    if (!row) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, pinned: !row.data.pinned } });
    await refresh();
    kickSync();
  }

  /** Checkbox im Notiztext (n-te) umschalten. */
  async function toggleNoteCheckbox(id: string, index: number) {
    const row = await freshRow('notes', id);
    if (!row) return;
    const body = String(row.data.body ?? '');
    const next = toggleCheckbox(body, index);
    if (next === body) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, body: next } });
    await refresh();
    kickSync();
  }

  async function addTask(draft: { title: string; notes?: string; due: string | null; dueTime?: string | null; recurrence?: Recurrence; high?: boolean; assignee?: string | null; assigneeName?: string | null; calendarId?: string | null; tags?: string[] }) {
    const id = crypto.randomUUID();
    await db.putRow({
      kind: 'tasks',
      id,
      ref: draft.calendarId ?? '',
      updatedAt: Date.now(),
      data: { title: draft.title, notes: draft.notes ?? '', due: draft.due, dueTime: draft.due ? (draft.dueTime ?? null) : null, done: false, high: Boolean(draft.high), assignee: draft.assignee ?? null, assigneeName: draft.assigneeName ?? null, calendarId: draft.calendarId ?? null, position: nextPosition(tasks), recurrence: draft.recurrence ?? { freq: 'none' }, tags: cleanTags([...(draft.tags ?? []), ...inlineTags(draft.notes ?? '')]) },
    });
    void setReminderFor(id, draft.due, draft.dueTime ?? null, draft.title);
    await refresh();
    kickSync();
  }

  async function updateTask(id: string, draft: { title: string; notes?: string; due: string | null; dueTime?: string | null; high?: boolean; assignee?: string | null; assigneeName?: string | null; calendarId?: string | null; tags?: string[] }) {
    const row = rows.find((r) => r.kind === 'tasks' && r.id === id);
    if (!row) return;
    const oldRef = row.ref || '';
    const target = draft.calendarId !== undefined ? (draft.calendarId ?? '') : oldRef;
    const data = { ...row.data, title: draft.title, notes: draft.notes ?? '', due: draft.due, dueTime: draft.due ? (draft.dueTime ?? null) : null, high: Boolean(draft.high), assignee: draft.assignee ?? null, assigneeName: draft.assigneeName ?? null, calendarId: draft.calendarId ?? null, tags: draft.tags !== undefined ? cleanTags([...draft.tags, ...inlineTags(draft.notes ?? '')]) : row.data.tags };
    if (oldRef && target !== oldRef) {
      // Kalenderwechsel: neue Zeile + Grabstein unter der alten Ref, sonst
      // behalten die Mitglieder des alten Kalenders ihre Kopie für immer.
      const newId = crypto.randomUUID();
      await db.putRow({ kind: 'tasks', id: newId, ref: target, updatedAt: Date.now(), data });
      await sync.queueTombstone('tasks', id, oldRef);
      await db.deleteRow('tasks', id);
      if (oldRef !== '') void scheduleReminder(id, null, '');
      void setReminderFor(newId, draft.due, draft.dueTime ?? null, draft.title);
    } else {
      await db.putRow({ ...row, updatedAt: Date.now(), data, ref: target });
      void setReminderFor(id, draft.due, draft.dueTime ?? null, draft.title);
    }
    await refresh();
    kickSync();
  }

  async function removeTask(id: string | Task) {
    haptic(12);
    id = typeof id === 'string' ? id : id.id;
    const t = rows.find((r) => r.kind === 'tasks' && r.id === id);
    if (t) setLastDeleted({ kind: 'tasks', id, data: t.data, ref: t.ref, label: String((t.data as { title?: string }).title ?? 'Aufgabe') });
    await sync.queueTombstone('tasks', id, String(t?.ref ?? ''));
    await db.deleteRow('tasks', id);
    void scheduleReminder(id, null, '');
    await refresh();
  }

  /** Löschung zurücknehmen: Zeile wiederherstellen, Grabstein zurückziehen. */
  /** Sicherung: alle Zeilen als JSON (entschlüsselt), als Datei speichern. */
  async function exportBackup() {
    const rows = await db.allRows();
    const payload = {
      app: 'daybook',
      version: 4,
      exportedAt: new Date().toISOString(),
      rows: rows.filter((r) => r.kind !== 'keys'),
    };
    const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `daybook-sicherung-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function dismissDeleted() {
    setLastDeleted(null);
  }

  async function undoDelete() {
    const item = lastDeleted;
    if (!item) return;
    setLastDeleted(null);
    const stillQueued = await sync.undoTombstone(item.kind, item.id);
    await db.putRow({ kind: item.kind, id: item.id, ref: item.ref, data: item.data, updatedAt: Date.now() });
    await refresh();
    // War der Grabstein schon raus, muss die Wiederherstellung hoch.
    if (!stillQueued && identity) kickSync();
    else kickSync();
  }

  async function toggleTaskDone(task: Task | string) {
    const id = typeof task === 'string' ? task : task.id;
    const row = rows.find((r) => r.kind === 'tasks' && r.id === id);
    if (!row) return;
    const data = row.data as { done: boolean; due: string | null; recurrence?: Recurrence; title: string; notes: string };
    const done = !data.done;
    haptic(done ? 10 : 6);
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, done, completedAt: done ? Date.now() : null } });
    void scheduleReminder(id, done ? null : dueStamp(row.data.due as string | null, row.data.dueTime as string | null), data.title);
    // Wiederkehrende Aufgabe: nach dem Abhaken rückt die Serie einen Schritt vor.
    const next = done && data.recurrence && data.recurrence.freq !== 'none' && data.due
      ? nextDue(data.due, data.recurrence)
      : null;
    if (next) {
      await db.putRow({
        kind: 'tasks',
        id: crypto.randomUUID(),
        ref: row.ref,
        updatedAt: Date.now(),
        data: { title: data.title, notes: data.notes, due: next, done: false, recurrence: data.recurrence, position: nextPosition(tasks), calendarId: row.ref || null },
      });
    }
    await refresh();
    kickSync();
  }

  async function moveTask(id: string, bucket: 'today' | 'tomorrow' | 'someday') {
    const row = rows.find((r) => r.kind === 'tasks' && r.id === id);
    if (!row) return;
    const due = bucket === 'today' ? todayISO() : bucket === 'tomorrow' ? addDaysIso(todayISO(), 1) : null;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, due } });
    await refresh();
    kickSync();
  }

  async function setSubtasks(id: string, subtasks: Subtask[]) {
    const row = rows.find((r) => r.kind === 'tasks' && r.id === id);
    if (!row) return;
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, subtasks } });
    await refresh();
  }

  /** Umordnen läuft in einer Kette: schnelle Mehrfach-Klicks schreiben
   *  sonst mit veralteten Positionen durcheinander. */
  const reorderChain = useRef<Promise<void>>(Promise.resolve());

  async function reorderTasks(orderedIds: string[]) {
    reorderChain.current = reorderChain.current.then(async () => {
      // updatedAt muss mit: sonst gilt die Zeile beim Abgleich als unverändert,
      // wird nicht gesendet und der nächste Pull stellt die alte Reihenfolge her.
      const now = Date.now();
      const fresh = await db.allRows('tasks');
      for (const [index, id] of orderedIds.entries()) {
        const row = fresh.find((r) => r.id === id);
        if (row && Number(row.data.position ?? 0) !== index) {
          await db.putRow({ ...row, updatedAt: now, data: { ...row.data, position: index } });
        }
      }
      await refresh();
      kickSync();
    });
    await reorderChain.current;
  }

  /* -------------------------------------------------------------- Import */

  async function importIcs(name: string, raw: string, targetCalendarId?: string): Promise<string[]> {
    let target = targetCalendarId;
    if (!target) {
      // „Neuer Kalender" heißt: einen anlegen, NICHT in einen bestehenden mischen.
      if (!identity) return ['Nicht angemeldet'];
      target = crypto.randomUUID();
      const { newContentKey, exportKey, wrapKey } = await import('@/lib/crypto');
      const sealed = await wrapKey(identity.master, await exportKey(await newContentKey()));
      await db.setMeta(`key:${target}`, sealed);
      await db.putRow({ kind: 'keys', id: `cal:${target}`, ref: target, updatedAt: Date.now(), data: { sealed } });
      await db.putRow({
        kind: 'calendars',
        id: target,
        ref: target,
        updatedAt: Date.now(),
        data: { name: niceName(name), color: nextCalendarColor(calendars) },
      });
      await refresh();
    }
    const out = await importRows(target, raw);
    await refresh();
    return out.warnings;
  }

  async function resetCalendar(id: string) {
    await refresh();
    void id;
  }

  void readKey;
  void draftFromManualEvent;
  void overridesType;

  // --- Habits / Ziele -------------------------------------------------------
  async function putHabit(id: string, draft: HabitDraft, existing?: Row) {
    const now = Date.now();
    const calendarId = draft.calendarId !== undefined ? (draft.calendarId || null) : existing ? ((existing.data.calendarId as string | null) ?? null) : null;
    const ref = calendarId ?? '';
    const data = {
      ...(existing?.data ?? {}),
      name: draft.name.trim(),
      question: (draft.question ?? '').trim(),
      type: draft.type,
      target: Math.max(1, Math.round(draft.target || 1)),
      unit: (draft.unit ?? '').trim(),
      ...(draft.type === 'value'
        ? {
            step: Number.isFinite(Number(draft.step)) && Number(draft.step) > 0 ? Number(draft.step) : 1,
            decimals: Math.max(0, Math.min(3, Math.round(draft.decimals ?? 1))),
            direction: draft.direction === 'up' ? 'up' : 'down',
            start: draft.start != null && Number.isFinite(Number(draft.start)) ? Number(draft.start) : null,
          }
        : {}),
      color: draft.color,
      schedule: draft.schedule,
      why: (draft.why ?? '').trim(),
      archived: draft.archived ?? Boolean(existing?.data.archived),
      archivedAt: draft.archived ? (existing?.data.archivedAt ?? new Date().toISOString()) : null,
      createdAt: existing ? existing.data.createdAt : now,
      calendarId,
      createdBy: existing ? existing.data.createdBy : identity?.accountId || '',
      position: existing ? existing.data.position : Math.max(-1, ...habits.map((h) => h.position)) + 1,
    };
    await db.putRow({ kind: 'habits', id, ref, updatedAt: now, data });
    await refresh();
    kickSync();
  }

  async function addHabit(draft: HabitDraft): Promise<string> {
    const id = crypto.randomUUID();
    await putHabit(id, draft);
    if (draft.type === 'value' && draft.goalTarget != null && Number(draft.goalTarget) > 0) {
      await putGoal(crypto.randomUUID(), {
        title: draft.name.trim(),
        why: '',
        target: Number(draft.goalTarget),
        unit: draft.unit ?? '',
        linkedHabitId: null,
        metricHabitId: id,
        direction: draft.direction === 'up' ? 'up' : 'down',
        startValue: draft.start ?? null,
        calendarId: draft.calendarId ?? null,
      });
    }
    return id;
  }

  async function updateHabit(id: string, draft: Partial<HabitDraft>) {
    const row = await freshRow('habits', id);
    if (!row) return;
    const cur: HabitDraft = {
      name: String(row.data.name ?? ''),
      question: String(row.data.question ?? ''),
      type: (row.data.type as HabitType | undefined) ?? 'yes',
      target: Number(row.data.target ?? 1) || 1,
      unit: String(row.data.unit ?? ''),
      step: row.data.step != null ? Number(row.data.step) : undefined,
      decimals: row.data.decimals != null ? Number(row.data.decimals) : undefined,
      direction: row.data.direction === 'up' ? 'up' : row.data.direction === 'down' ? 'down' : undefined,
      start: row.data.start != null ? Number(row.data.start) : null,
      color: String(row.data.color ?? 'gruen'),
      schedule: (row.data.schedule as HabitSchedule | undefined) ?? { type: 'daily' },
      why: String(row.data.why ?? ''),
      archived: Boolean(row.data.archived),
      calendarId: (row.data.calendarId as string | null) ?? null,
    };
    const merged: HabitDraft = { ...cur, ...draft };
    const oldRef = row.ref || '';
    const newRef = (merged.calendarId || '') as string;
    const linkedMetricGoal = goals.find((g) => g.metricHabitId === id);
    const syncMetricGoal = async (habitIdForGoal: string) => {
      if (merged.type !== 'value') return;
      const gt = merged.goalTarget != null ? Number(merged.goalTarget) : NaN;
      if (!Number.isFinite(gt) || gt <= 0) return;
      const payload = {
        title: merged.name.trim(),
        why: linkedMetricGoal?.why ?? '',
        target: gt,
        unit: merged.unit ?? '',
        linkedHabitId: null,
        metricHabitId: habitIdForGoal,
        direction: merged.direction === 'up' ? ('up' as const) : ('down' as const),
        startValue: merged.start ?? null,
        calendarId: merged.calendarId ?? null,
      };
      if (linkedMetricGoal) await updateGoal(linkedMetricGoal.id, payload);
      else await putGoal(crypto.randomUUID(), payload);
    };
    if (oldRef && oldRef !== newRef) {
      // Wie bei Notizen: Umzug aus einem Kalender = neue Zeile + Grabstein,
      // sonst behalten alte Mitglieder die Kopie für immer.
      const newId = crypto.randomUUID();
      await putHabit(newId, { ...merged, calendarId: merged.calendarId || null }, row);
      await sync.queueTombstone('habits', id, oldRef);
      await db.deleteRow('habits', id);
      await syncMetricGoal(newId);
      await refresh();
      kickSync();
      return;
    }
    await putHabit(id, merged, row);
    await syncMetricGoal(id);
    // Privat → Kalender: bestehende Monatslogs mit umziehen, damit der
    // Verlauf beim Teilen nicht nur auf dem eigenen Gerät liegt.
    if (!oldRef && newRef) {
      for (const lg of (await db.allRows('habitLogs')).filter((r) => String(r.data.habitId ?? '') === id)) {
        await db.putRow({ ...lg, ref: newRef, updatedAt: Date.now() });
      }
      kickSync();
    }
  }

  async function removeHabit(id: string) {
    const row = await freshRow('habits', id);
    if (!row) return;
    await sync.queueTombstone('habits', id, row.ref);
    await db.deleteRow('habits', id);
    for (const lg of (await db.allRows('habitLogs')).filter((r) => String(r.data.habitId ?? '') === id)) {
      await sync.queueTombstone('habitLogs', lg.id, lg.ref);
      await db.deleteRow('habitLogs', lg.id);
    }
    for (const gr of (await db.allRows('goals')).filter((r) => String(r.data.metricHabitId ?? '') === id)) {
      await sync.queueTombstone('goals', gr.id, gr.ref);
      await db.deleteRow('goals', gr.id);
    }
    await refresh();
    kickSync();
  }

  /** Tageswert setzen (null = Eintrag entfernen; -1 Skip; -2 Rückfall). */
  async function setHabitDay(habitId: string, iso: string, value: number | null) {
    if (!identity) return;
    const hrow = await freshRow('habits', habitId);
    if (!hrow) return;
    const account = identity.accountId;
    const month = monthKeyOf(iso);
    const id = `${habitId}:${month}:${account.slice(0, 8)}`;
    const ref = hrow.ref || '';
    const existing = await db.getRow('habitLogs', id);
    const entries: Record<string, number> = { ...(((existing?.data.entries as Record<string, number> | undefined) ?? {})) };
    if (value === null || (value === 0 && String(hrow.data.type ?? '') !== 'value')) delete entries[iso];
    else entries[iso] = value;
    const now = Date.now();
    // Auch leere Monatslogs als Zeile behalten: Löschen + sofort neu Abhaken
    // kollidierte sonst mit dem noch unbestätigten Grabstein derselben id.
    await db.putRow({
      kind: 'habitLogs',
      id,
      ref,
      updatedAt: now,
      data: { habitId, month, account, entries },
    });
    await refresh();
    kickSync();
  }

  /** Loop-Habits-Export übernehmen (idempotent): vorhandene Habit-Namen werden
   *  ergänzt statt doppelt angelegt; fehlendes Messwert-Ziel wird angelegt. */
  async function importLoopHabits(items: LoopHabitImport[]): Promise<{ habits: number; entries: number; goals: number; removed: number }> {
    if (!identity) return { habits: 0, entries: 0, goals: 0, removed: 0 };
    const acc = identity.accountId;
    const now = Date.now();
    const allRows = await db.allRows('habits');
    const allLogs = await db.allRows('habitLogs');
    const allGoals = await db.allRows('goals');
    let pos = Math.max(-1, ...habits.map((h) => h.position));
    let gpos = Math.max(-1, ...goals.map((g) => g.position));
    let createdHabits = 0;
    let addedEntries = 0;
    let createdGoals = 0;
    let removedAuto = 0;
    for (const item of items) {
      const existing = allRows.find((r) => String(r.data.name ?? '') === item.name && String(r.data.type ?? '') === item.type);
      let id: string;
      if (existing) {
        id = existing.id;
      } else {
        id = crypto.randomUUID();
        pos += 1;
        const firstIso0 = Object.keys(item.entries).sort().find((iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso));
        const firstVal0 = firstIso0 ? item.entries[firstIso0] : null;
        const data: Record<string, unknown> = {
          name: item.name,
          question: item.question,
          type: item.type,
          target: 1,
          unit: item.unit,
          color: item.color,
          schedule: item.schedule,
          why: item.why,
          archived: false,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
          calendarId: null,
          createdBy: acc,
          position: pos,
        };
        if (item.type === 'value') {
          data.step = item.step;
          data.decimals = item.decimals;
          data.direction = item.direction;
          data.start = firstVal0;
        }
        await db.putRow({ kind: 'habits', id, ref: '', updatedAt: now, data });
        createdHabits += 1;
      }
      // Fehlende Tageswerte je Monat ergänzen (nie bestehende überschreiben).
      const have: Record<string, number> = {};
      for (const lg of allLogs) {
        if (lg.kind === 'habitLogs' && String(lg.data.habitId ?? '') === id && String(lg.data.account ?? '') === acc) {
          Object.assign(have, (lg.data.entries as Record<string, number> | undefined) ?? {});
        }
      }
      const months: Record<string, Record<string, number>> = {};
      for (const iso of Object.keys(item.entries).sort()) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
        if (have[iso] !== undefined) continue;
        const month = iso.slice(0, 7);
        (months[month] ??= {})[iso] = item.entries[iso];
        addedEntries += 1;
      }
      // Alte Importe haben Loop-Auto-Haken (YES_AUTO) als echte Tage gespeichert:
      // genau diese Tage wieder entfernen (manuelle Tage/Auto+Manuell bleiben).
      const staleAuto: Record<string, string[]> = {};
      if (item.type !== 'value') {
        for (const iso of item.autoDays ?? []) {
          if (item.entries[iso] !== undefined || have[iso] === undefined) continue;
          (staleAuto[iso.slice(0, 7)] ??= []).push(iso);
        }
      }
      for (const month of new Set([...Object.keys(months), ...Object.keys(staleAuto)])) {
        const entries = months[month] ?? {};
        const logId = `${id}:${month}:${acc.slice(0, 8)}`;
        const oldLog = allLogs.find((r) => r.kind === 'habitLogs' && r.id === logId);
        const mergedEntries = { ...(((oldLog?.data.entries as Record<string, number> | undefined) ?? {})), ...entries };
        for (const iso of staleAuto[month] ?? []) {
          if (mergedEntries[iso] === 1) {
            delete mergedEntries[iso];
            removedAuto += 1;
          }
        }
        await db.putRow({
          kind: 'habitLogs',
          id: logId,
          ref: oldLog?.ref ?? existing?.ref ?? '',
          updatedAt: now,
          data: {
            ...(oldLog?.data ?? {}),
            habitId: id,
            month,
            account: acc,
            entries: mergedEntries,
            updatedAt: now,
          },
        });
      }
      if (item.type === 'value' && item.target != null) {
        const hasGoal = allGoals.some((g) => g.kind === 'goals' && String(g.data.metricHabitId ?? '') === id);
        if (!hasGoal) {
          const firstIso = Object.keys(have).sort()[0] ?? Object.keys(item.entries).sort()[0];
          const firstVal = existing ? (existing.data.start != null ? Number(existing.data.start) : firstIso ? (have[firstIso] ?? item.entries[firstIso]) : null) : firstIso ? item.entries[firstIso] : null;
          gpos += 1;
          await db.putRow({
            kind: 'goals',
            id: crypto.randomUUID(),
            ref: existing?.ref ?? '',
            updatedAt: now,
            data: {
              title: item.name,
              why: '',
              target: item.target,
              unit: item.unit,
              linkedHabitId: null,
              metricHabitId: id,
              direction: item.direction,
              startValue: firstVal,
              start: null,
              deadline: null,
              current: 0,
              milestones: [],
              createdAt: now,
              calendarId: null,
              createdBy: acc,
              position: gpos,
            },
          });
          createdGoals += 1;
        }
      }
    }
    await refresh();
    kickSync();
    return { habits: createdHabits, entries: addedEntries, goals: createdGoals, removed: removedAuto };
  }

  async function putGoal(id: string, draft: GoalDraft, existing?: Row, keepRow = false) {
    const now = Date.now();
    const calendarId = draft.calendarId !== undefined ? (draft.calendarId || null) : existing ? ((existing.data.calendarId as string | null) ?? null) : null;
    const ref = calendarId ?? '';
    const data = {
      ...(existing?.data ?? {}),
      title: draft.title.trim(),
      why: (draft.why ?? '').trim(),
      target: Math.max(0, Number(draft.target) || 0),
      unit: (draft.unit ?? '').trim(),
      linkedHabitId: draft.linkedHabitId || null,
      metricHabitId: draft.metricHabitId || null,
      direction: draft.direction === 'down' ? 'down' : draft.direction === 'up' ? 'up' : undefined,
      startValue: draft.startValue != null && Number.isFinite(Number(draft.startValue)) ? Number(draft.startValue) : null,
      start: draft.start || null,
      deadline: draft.deadline || null,
      current: Math.max(0, draft.current ?? 0),
      milestones: (draft.milestones ?? []).map((m) => ({ id: m.id, title: m.title, done: Boolean(m.done) })),
      createdAt: existing ? existing.data.createdAt : now,
      calendarId,
      createdBy: existing ? existing.data.createdBy : identity?.accountId || '',
      position: existing ? existing.data.position : Math.max(-1, ...goals.map((g) => g.position)) + 1,
    };
    const rowRef = keepRow && existing ? existing.ref : ref;
    await db.putRow({ kind: 'goals', id, ref: rowRef, updatedAt: now, data });
    await refresh();
    kickSync();
  }

  async function addGoal(draft: GoalDraft): Promise<string> {
    const id = crypto.randomUUID();
    await putGoal(id, draft);
    return id;
  }

  async function updateGoal(id: string, draft: Partial<GoalDraft>) {
    const row = await freshRow('goals', id);
    if (!row) return;
    const cur: GoalDraft = {
      title: String(row.data.title ?? ''),
      why: String(row.data.why ?? ''),
      target: Number(row.data.target ?? 0) || 0,
      unit: String(row.data.unit ?? ''),
      linkedHabitId: (row.data.linkedHabitId as string | null) ?? null,
      metricHabitId: (row.data.metricHabitId as string | null) ?? null,
      direction: row.data.direction === 'down' ? 'down' : row.data.direction === 'up' ? 'up' : undefined,
      startValue: row.data.startValue != null ? Number(row.data.startValue) : null,
      start: (row.data.start as string | null) ?? null,
      deadline: (row.data.deadline as string | null) ?? null,
      current: Number(row.data.current ?? 0) || 0,
      milestones: Array.isArray(row.data.milestones) ? (row.data.milestones as GoalMilestone[]) : [],
      calendarId: (row.data.calendarId as string | null) ?? null,
    };
    const merged: GoalDraft = { ...cur, ...draft };
    const oldRef = row.ref || '';
    const newRef = (merged.calendarId || '') as string;
    if (oldRef && oldRef !== newRef) {
      const newId = crypto.randomUUID();
      await putGoal(newId, { ...merged, calendarId: merged.calendarId || null }, row);
      await sync.queueTombstone('goals', id, oldRef);
      await db.deleteRow('goals', id);
      await refresh();
      kickSync();
      return;
    }
    await putGoal(id, merged, row);
  }

  async function removeGoal(id: string) {
    const row = await freshRow('goals', id);
    if (!row) return;
    await sync.queueTombstone('goals', id, row.ref);
    await db.deleteRow('goals', id);
    await refresh();
    kickSync();
  }

  return {
    ready: true,
    accountId: identity?.accountId ?? '',
    lastSync,
    calendars,
    sources,
    manualEvents,
    eventOverrides: [] as EventOverride[],
    calendar,
    tasks,
    contacts,
    updateContact,
    notes,
    habits,
    habitLogs,
    goals,
    addHabit,
    importLoopHabits,
    updateHabit,
    removeHabit,
    setHabitDay,
    addGoal,
    updateGoal,
    removeGoal,
    tagPool,
    noteTrash,
    restoreTrashedNote,
    purgeTrashedNote,
    addNote,
    updateNote,
    moveNote,
    renameTag,
    deleteTag,
    removeNote,
    toggleNotePinned,
    toggleNoteCheckbox,
    syncNow,
    refetchAll,
    lastDeleted,
    undoDelete,
    exportBackup,
    dismissDeleted,
    addContact,
    renameContact,
    removeContact,
    invites: [],
    backfillReports: {} as Record<string, never>,
    resetReports: {} as Record<string, never>,
    canWrite: (id: string) => !calendars.find((c) => c.id === id)?.shared || roles[id] === 'write',
    addCalendar,
    updateCalendar,
    removeCalendar,
    clearCalendar,
    resetCalendar,
    addCalendarShare: async () => undefined,
    removeCalendarShare: async () => undefined,
    setCalendarShareRole: async () => undefined,
    resendCalendarKeys: async () => undefined,
    acceptInvite: async () => undefined,
    declineInvite: async () => undefined,
    toggleCalendarVisible,
    addEvent,
    overrideOccurrence,
    splitSeries,
    excludeOccurrence,
    updateEvent,
    removeEvent,
    removeImportedEvent,
    overrideEvent,
    importIcs,
    removeSource: async () => undefined,
    addTask,
    updateTask,
    removeTask,
    toggleTaskDone,
    moveTask,
    setSubtasks,
    reorderTasks,
    status,
    refresh,
  };
}

const overridesType: EventOverride[] = [];
void overridesType;

export type DaybookState = ReturnType<typeof useDaybookState>;

