import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deriveIdentity, randomHex, newContentKey, exportKey, wrapKey, type Identity } from './lib/crypto';
import * as db from './lib/db';
import type { Row } from './lib/db';
import * as sync from './lib/sync';
import { importIcs } from './lib/icsImport';

const META_SALT = 'account:salt';
const META_ID = 'account:id';
const META_VERIFIER = 'account:verifier';

type Phase = 'loading' | 'setup' | 'unlock' | 'ready';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthName = (d: Date) => d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
const dayName = (d: Date) => d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [month, setMonth] = useState(() => new Date());
  const [selected, setSelected] = useState(() => iso(new Date()));
  const [active, setActive] = useState<string>('');
  const [dialog, setDialog] = useState<null | 'event' | 'calendar' | 'share' | 'import'>(null);
  const [draft, setDraft] = useState({ title: '', start: '09:00', end: '10:00', notes: '' });
  const [calName, setCalName] = useState('');
  const [invite, setInvite] = useState('');
  const [icsText, setIcsText] = useState('');
  const [importTarget, setImportTarget] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [importNote, setImportNote] = useState('');
  const [importOk, setImportOk] = useState(false);
  const [view, setView] = useState<'tag' | 'woche' | 'monat'>('tag');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState(() => iso(new Date()));
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [inviteOut, setInviteOut] = useState('');
  const [status, setStatus] = useState('');
  const running = useRef(false);

  const refresh = useCallback(async () => {
    const all = await db.allRows();
    setRows(all);
    const nextRoles: Record<string, string> = {};
    for (const c of all.filter((r) => r.kind === 'calendars')) {
      const role = await db.getMeta<string>(`role:${c.id}`);
      if (role) nextRoles[c.id] = role;
    }
    setRoles(nextRoles);
    const cals = all.filter((r) => r.kind === 'calendars');
    setActive((cur) => (cur && cals.some((c) => c.id === cur) ? cur : (cals[0]?.id ?? '')));
  }, []);

  useEffect(() => {
    let alive = true;
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    void Promise.race([db.getMeta<string>(META_SALT), timeout])
      .then((salt) => {
        if (!alive) return;
        // Ohne Konto-Eintrag: trotzdem Anmeldung anbieten (Passphrase reicht).
        setPhase(salt ? 'unlock' : 'unlock');
      })
      .catch(() => {
        if (alive) setPhase('unlock');
      });
    return () => {
      alive = false;
    };
  }, []);

  const startSync = useCallback(
    (id: Identity) => {
      let alive = true;
      const tick = async () => {
        if (running.current || !alive || !navigator.onLine) return;
        running.current = true;
        try {
          await sync.round(id);
          const joined = await sync.joinedShares().catch(() => []);
          if (joined.length) await sync.pullForeign(id, joined);
          await refresh();
          setStatus(`Stand ${new Date().toLocaleTimeString('de-DE')}`);
        } catch (err) {
          setStatus(err instanceof Error ? err.message : 'Fehler');
        } finally {
          running.current = false;
        }
      };
      void tick();
      const timer = setInterval(() => void tick(), 30_000);
      const onVis = () => document.visibilityState === 'visible' && void tick();
      const onOnline = () => void tick();
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('online', onOnline);
      return () => {
        alive = false;
        clearInterval(timer);
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('online', onOnline);
      };
    },
    [refresh],
  );

  useEffect(() => {
    if (!identity) return;
    let stop: (() => void) | undefined;
    const kick = async () => {
      await refresh();
      stop = startSync(identity);
    };
    void kick();
    return () => stop?.();
  }, [identity, refresh, startSync]);

  async function doLogin() {
    setBusy(true);
    setError('');
    try {
      if (pass.length < 8) throw new Error('Mindestens 8 Zeichen.');
      const id = await deriveIdentity(pass);
      await db.setMeta(META_ID, id.accountId);
      await db.setMeta(META_VERIFIER, id.verifier);
      await sync.register(id);
      setPass('');
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setBusy(false);
    }
  }

  async function doSetup() {
    setBusy(true);
    setError('');
    try {
      if (pass.length < 8) throw new Error('Mindestens 8 Zeichen.');
      const id = await deriveIdentity(pass);
      await db.setMeta(META_SALT, id.salt);
      await db.setMeta(META_ID, id.accountId);
      await db.setMeta(META_VERIFIER, id.verifier);
      await sync.register(id);
      setPass('');
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setBusy(false);
    }
  }

  async function doUnlock() {
    setBusy(true);
    setError('');
    try {
      await Promise.race([db.allRows(), new Promise((r) => setTimeout(r, 3000))]);
      const salt = await db.getMeta<string>(META_SALT);
      const verifier = await db.getMeta<string>(META_VERIFIER);
      const id = await deriveIdentity(pass, salt);
      if (id.verifier !== verifier) throw new Error('Passphrase passt nicht.');
      await sync.login(id);
      setPass('');
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setBusy(false);
    }
  }

  const calendars = useMemo(() => rows.filter((r) => r.kind === 'calendars'), [rows]);
  const events = useMemo(() => rows.filter((r) => r.kind === 'events' && r.data.date === selected), [rows, selected]);
  const tasks = useMemo(
    () => rows.filter((r) => r.kind === 'tasks').sort((a, b) => String(a.data.due ?? '9999').localeCompare(String(b.data.due ?? '9999'))),
    [rows],
  );
  const eventsOf = useCallback(
    (day: string) => rows.filter((r) => r.kind === 'events' && r.data.date === day),
    [rows],
  );
  const today = iso(new Date());
  const current = calendars.find((c) => c.id === active);
  const readOnly = Boolean(current?.data.sharedFrom) && roles[current?.id ?? ''] !== 'write';

  async function createCalendar(fixedName?: string) {
    const name = (fixedName ?? calName).trim();
    if (!name) return '';
    const key = await newContentKey();
    const sealed = await wrapKey(identity!.master, await exportKey(key));
    const id = crypto.randomUUID();
    await db.setMeta(`key:${id}`, sealed);
    await db.putRow({ kind: 'keys', id: `cal:${id}`, ref: id, updatedAt: Date.now(), data: { sealed } });
    await db.putRow({
      kind: 'calendars',
      id,
      ref: id,
      updatedAt: Date.now(),
      data: { name, color: '#3ba55d' },
    });
    if (!fixedName) {
      setCalName('');
      setDialog(null);
    }
    await refresh();
    return id;
  }

  async function createEvent() {
    if (!active) return;
    await db.putRow({
      kind: 'events',
      id: crypto.randomUUID(),
      ref: active,
      updatedAt: Date.now(),
      data: {
        title: draft.title.trim() || 'Termin',
        date: selected,
        start: draft.start,
        end: draft.end,
        notes: draft.notes,
      },
    });
    setDraft({ title: '', start: '09:00', end: '10:00', notes: '' });
    setDialog(null);
    await refresh();
  }

  async function runImport() {
    setBusy(true);
    setImportNote('');
    setImportOk(false);
    try {
      // Datei hat Vorrang; der Text ist nur Ersatz.
      let text = icsText;
      const file = fileRef.current?.files?.[0];
      if (file) text = await file.text();
      if (!text.trim()) throw new Error('Erst eine Datei wählen oder Text einfügen.');
      let target = importTarget || active;
      if (target === '__new' || !target) {
        target = await createCalendar('Import');
      }
      const out = await importIcs(target, text);
      await refresh();
      setActive(target);
      setImportOk(true);
      setImportNote(
        `${out.added} Termine übernommen, ${out.skipped} bereits vorhanden.` +
          (out.warnings.length ? ` Hinweise: ${out.warnings.slice(0, 3).join('; ')}` : ''),
      );
    } catch (err) {
      setImportNote(err instanceof Error ? err.message : 'Import fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  }

  async function removeCalendar(row: Row) {
    await sync.queueTombstone('calendars', row.id, row.id);
    await db.deleteRow('calendars', row.id);
    await refresh();
  }

  async function addTask() {
    const title = taskTitle.trim();
    if (!title) return;
    await db.putRow({
      kind: 'tasks',
      id: crypto.randomUUID(),
      ref: '',
      updatedAt: Date.now(),
      data: { title, due: taskDue, done: false },
    });
    setTaskTitle('');
    await refresh();
  }

  const toggleTask = useCallback(async (row: Row) => {
    await db.putRow({ ...row, updatedAt: Date.now(), data: { ...row.data, done: !row.data.done } });
    await refresh();
  }, [refresh]);

  async function removeTask(id: string) {
    await sync.queueTombstone('tasks', id, '');
    await db.deleteRow('tasks', id);
    await refresh();
  }

  async function removeEvent(id: string) {
    const row = rows.find((r) => r.kind === 'events' && r.id === id);
    await sync.queueTombstone('events', id, row?.ref ?? '');
    await db.deleteRow('events', id);
    await refresh();
  }

  async function makeInvite() {
    if (!active || !identity) return;
    setInviteOut('');
    try {
      const code = await sync.createInvite(identity, active, 'write');
      setInviteOut(code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function useInvite() {
    if (!identity) return;
    setBusy(true);
    try {
      const link = await sync.redeemInvite(identity, invite.trim().toUpperCase());
      await sync.round(identity);
      await sync.pullForeign(identity, await sync.joinedShares());
      await refresh();
      setActive(link.stream);
      setInvite('');
      setDialog(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code ungültig');
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sync.forgetToken();
    setIdentity(null);
    setPhase('unlock');
    void db.clearAll().then(() => setRows([]));
  }

  if (phase !== 'ready' && phase !== 'unlock' && phase !== 'setup') return <div className="p-6 muted">Lädt…</div>;

  if (phase === 'setup' || phase === 'unlock') {
    const setup = phase === 'setup';
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
        <h1 className="text-2xl font-semibold">Daybook</h1>
        <p className="muted text-sm">
          {setup
            ? 'Einmal einrichten: eine Passphrase schützt alle Daten. Es gibt kein Konto bei einem Dienst — nur diese App und dein Gerät.'
            : 'Passphrase eingeben, um die Daten auf diesem Gerät zu entsperren.'}
        </p>
        <input
          className="input"
          type="password"
          placeholder="Passphrase"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (setup ? doSetup() : doUnlock())}
        />
        {error ? <p className="text-sm" style={{ color: '#f87171' }}>{error}</p> : null}
        <button className="btn primary" disabled={busy} onClick={setup ? doSetup : doLogin}>
          {busy ? 'Bitte warten…' : setup ? 'Einrichten' : 'Entsperren'}
        </button>
        {!setup ? <p className="muted text-xs">Neues Gerät? Gleiche Passphrase eingeben — die Daten kommen vom Server.</p> : null}
      </main>
    );
  }

  const grid = buildMonth(month);

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="border-b p-3 md:w-64 md:border-b-0 md:border-r" style={{ borderColor: 'var(--line)' }}>
        <div className="mb-3 flex items-center justify-between">
          <strong>{monthName(month)}</strong>
          <div className="flex gap-1">
            <button className="btn ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
            <button className="btn ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
          </div>
        </div>
        <div className="mb-4 grid grid-cols-7 gap-1 text-center text-xs">
          {['MO', 'DI', 'MI', 'DO', 'FR', 'SA', 'SO'].map((d) => (
            <span key={d} className="muted">{d}</span>
          ))}
          {grid.map((day) => {
            const dayIso = iso(day);
            const count = rows.filter((r) => r.kind === 'events' && r.data.date === dayIso).length;
            return (
              <button
                key={dayIso}
                onClick={() => setSelected(dayIso)}
                className="rounded py-1"
                style={{
                  background: dayIso === selected ? 'var(--accent)' : 'transparent',
                  color: dayIso === selected ? '#06110a' : 'var(--text)',
                  opacity: day.getMonth() === month.getMonth() ? 1 : 0.45,
                }}
              >
                {day.getDate()}
                {count > 0 ? <span className="block text-[10px]">{count}</span> : null}
              </button>
            );
          })}
        </div>

        <div className="mb-2 flex items-center justify-between">
          <strong className="text-sm">Kalender</strong>
          <button className="btn ghost" onClick={() => setDialog('calendar')}>+</button>
        </div>
        <ul className="flex flex-wrap gap-1 md:block md:space-y-1">
          {calendars.map((c) => (
            <li key={c.id} className="flex items-center gap-1">
              <button
                className="w-full rounded px-2 py-1 text-left text-sm"
                style={{ background: c.id === active ? 'var(--card)' : 'transparent' }}
                onClick={() => setActive(c.id)}
              >
                <span className="mono" style={{ color: String(c.data.color) }}>●</span> {String(c.data.name)}
                {c.data.sharedFrom ? <span className="muted text-xs"> · geteilt</span> : null}
              </button>
              <button
                className="btn ghost text-xs"
                title="Kalender löschen"
                onClick={() => void removeCalendar(c)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex gap-1">
          <button className="btn ghost text-xs" onClick={() => setDialog('import')}>Import</button>
          <button className="btn ghost text-xs" onClick={() => setDialog('share')}>Code</button>
          <button className="btn ghost text-xs" onClick={logout}>Abmelden</button>
        </div>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <div className="muted text-xs">{dayName(new Date(selected))}</div>
            <div className="text-sm">{current ? String(current.data.name) : 'Kein Kalender'}</div>
          </div>
          <div className="flex items-center gap-1">
            {(['tag', 'woche', 'monat'] as const).map((v) => (
              <button
                key={v}
                className="btn ghost text-xs"
                style={{ background: view === v ? 'var(--card)' : 'transparent' }}
                onClick={() => setView(v)}
              >
                {v === 'tag' ? 'Tag' : v === 'woche' ? 'Woche' : 'Monat'}
              </button>
            ))}
            <button className="btn primary text-xs" disabled={!active || readOnly} onClick={() => setDialog('event')}>+ Termin</button>
          </div>
        </div>

        {view === 'tag' ? (
          <>
            {events.length === 0 ? <p className="muted text-sm">Nichts an diesem Tag.</p> : null}
            <ul className="space-y-2">
              {events.map((e) => (
                <li key={e.id} className="card flex items-start justify-between gap-2 p-3">
                  <div>
                    <div className="text-sm font-medium">{String(e.data.title)}</div>
                    {e.data.start ? <div className="muted text-xs">{String(e.data.start)}–{String(e.data.end)}</div> : <div className="muted text-xs">ganztägig</div>}
                    {e.data.notes ? <div className="muted mt-1 text-xs">{String(e.data.notes)}</div> : null}
                  </div>
                  <button className="btn ghost" onClick={() => removeEvent(e.id)}>×</button>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {view === 'woche' ? (
          <div className="grid grid-cols-7 gap-1 text-xs">
            {weekDays(selected).map((day) => {
              const list = eventsOf(day);
              return (
                <div key={day} className="min-h-24 rounded p-1" style={{ background: day === today ? 'var(--card)' : 'transparent', border: '1px solid var(--line)' }}>
                  <button className="muted mb-1 block w-full text-left" onClick={() => { setSelected(day); setView('tag'); }}>
                    {new Date(`${day}T12:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric' })}
                  </button>
                  {list.slice(0, 6).map((e) => (
                    <div key={e.id} className="truncate rounded px-1" style={{ background: 'var(--card)' }} title={String(e.data.title)}>
                      {String(e.data.title)}
                    </div>
                  ))}
                  {list.length > 6 ? <div className="muted">+{list.length - 6}</div> : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {view === 'monat' ? (
          <div className="grid grid-cols-7 gap-1 text-xs">
            {buildMonth(month).map((day) => {
              const dayIso = iso(day);
              const list = eventsOf(dayIso);
              return (
                <button
                  key={dayIso}
                  className="min-h-20 rounded p-1 text-left align-top"
                  style={{
                    border: '1px solid var(--line)',
                    background: dayIso === selected ? 'var(--card)' : 'transparent',
                    opacity: day.getMonth() === month.getMonth() ? 1 : 0.45,
                  }}
                  onClick={() => { setSelected(dayIso); setView('tag'); }}
                >
                  <span className="mono">{day.getDate()}</span>
                  {list.slice(0, 3).map((e) => (
                    <span key={e.id} className="mt-0.5 block truncate">{String(e.data.title)}</span>
                  ))}
                  {list.length > 3 ? <span className="muted block">+{list.length - 3}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="mt-6">
          <strong className="text-sm">Aufgaben</strong>
          <div className="mt-2 flex gap-1">
            <input
              className="input flex-1"
              placeholder="Neue Aufgabe"
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void addTask()}
            />
            <input className="input w-32" type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
            <button className="btn primary text-xs" onClick={() => void addTask()}>+</button>
          </div>
          <ul className="mt-2 space-y-1">
            {tasks.map((t) => {
              const overdue = !t.data.done && String(t.data.due ?? '') !== '' && String(t.data.due) < today;
              return (
                <li key={t.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={Boolean(t.data.done)} onChange={() => toggleTask(t)} />
                  <span style={{ textDecoration: t.data.done ? 'line-through' : 'none', color: overdue ? '#f87171' : 'var(--text)' }}>
                    {String(t.data.title)}
                  </span>
                  <span className="muted text-xs">{String(t.data.due ?? '')}</span>
                  <button className="btn ghost text-xs" onClick={() => removeTask(t.id)}>×</button>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="muted mt-6 text-xs">{status}</p>
      </main>

      {dialog ? (
        <div className="fixed inset-0 flex items-end justify-center bg-black/60 p-3 md:items-center" onClick={() => setDialog(null)}>
          <div className="card w-full max-w-md p-4" onClick={(ev) => ev.stopPropagation()}>
            {dialog === 'event' ? (
              <>
                <h2 className="mb-3 font-semibold">Neuer Termin · {dayName(new Date(selected))}</h2>
                <input className="input mb-2" placeholder="Titel" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                <div className="mb-2 grid grid-cols-2 gap-2">
                  <input className="input" type="time" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
                  <input className="input" type="time" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
                </div>
                <textarea className="input mb-3" rows={3} placeholder="Notiz" value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
                <div className="flex gap-2">
                  <button className="btn ghost flex-1" onClick={() => setDialog(null)}>Abbrechen</button>
                  <button className="btn primary flex-1" onClick={() => void createEvent()}>Speichern</button>
                </div>
              </>
            ) : null}

            {dialog === 'calendar' ? (
              <>
                <h2 className="mb-3 font-semibold">Neuer Kalender</h2>
                <input className="input mb-3" placeholder="Name" value={calName} onChange={(e) => setCalName(e.target.value)} />
                <div className="flex gap-2">
                  <button className="btn ghost flex-1" onClick={() => setDialog(null)}>Abbrechen</button>
                  <button className="btn primary flex-1" onClick={() => void createCalendar()}>Anlegen</button>
                </div>
              </>
            ) : null}

            {dialog === 'import' ? (
              <>
                <h2 className="mb-2 font-semibold">ICS importieren</h2>
                <p className="muted mb-3 text-xs">
                  Kalenderdatei (.ics) wählen oder einfügen. Vorhandene Termine bleiben unangetastet, gleiche Termine werden nicht doppelt angelegt.
                </p>
                <input
                  ref={fileRef}
                  className="mb-2 block w-full text-xs"
                  type="file"
                  accept=".ics,text/calendar,text/plain"
                />
                <textarea
                  className="input mb-2 h-24"
                  placeholder="oder ICS-Text hier einfügen"
                  value={icsText}
                  onChange={(e) => setIcsText(e.target.value)}
                />
                <select className="input mb-2" value={importTarget || active} onChange={(e) => setImportTarget(e.target.value)}>
                  {calendars.map((c) => (
                    <option key={c.id} value={c.id}>in: {String(c.data.name)}</option>
                  ))}
                  <option value="__new">+ neuer Kalender „Import"</option>
                </select>
                <div className="flex gap-2">
                  <button className="btn ghost flex-1" onClick={() => setDialog(null)}>Schließen</button>
                  <button className="btn primary flex-1" disabled={busy} onClick={() => void runImport()}>Importieren</button>
                </div>
                {importNote ? (
                  <p className="mt-2 text-xs" style={{ color: importOk ? 'var(--text)' : '#f87171' }}>{importNote}</p>
                ) : null}
              </>
            ) : null}
            {dialog === 'share' ? (
              <>
                <h2 className="mb-2 font-semibold">Teilen</h2>
                <p className="muted mb-3 text-xs">
                  Code erzeugen und weitergeben. Wer den Code einlöst, sieht diesen Kalender und schreibt mit. Codes gelten 7 Tage.
                </p>
                <button className="btn mb-2 w-full" onClick={makeInvite}>Code für „{current ? String(current.data.name) : '—'}" erzeugen</button>
                {inviteOut ? (
                  <p className="mono mb-3 rounded p-2 text-center text-lg" style={{ background: '#0f141a' }}>{inviteOut}</p>
                ) : null}
                <input className="input mb-2" placeholder="Code einlösen" value={invite} onChange={(e) => setInvite(e.target.value)} />
                <div className="flex gap-2">
                  <button className="btn ghost flex-1" onClick={() => setDialog(null)}>Schließen</button>
                  <button className="btn primary flex-1" disabled={busy} onClick={useInvite}>Einlösen</button>
                </div>
                {error ? <p className="mt-2 text-xs" style={{ color: '#f87171' }}>{error}</p> : null}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
      <span className="hidden" data-build={randomHex(3)} />
    </div>
  );
}

function weekDays(isoDate: string): string[] {
  const d = new Date(`${isoDate}T12:00`);
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return Array.from({ length: 7 }, (_, i) => {
    const x = new Date(d);
    x.setDate(d.getDate() + i);
    return iso(x);
  });
}

function buildMonth(base: Date): Date[] {
  const first = new Date(base.getFullYear(), base.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first);
  start.setDate(first.getDate() - offset);
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
}
