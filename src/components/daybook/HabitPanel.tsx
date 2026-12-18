import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  CalendarDays,
  Check,
  ChevronDown,
  Flame,
  Minus,
  MoreVertical,
  Pencil,
  Plus,
  SkipForward,
  Target,
  Trash2,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Goal, GoalMilestone, Habit, HabitLog } from '@/lib/types';
import type { GoalDraft, HabitDraft } from '@/hooks/useDaybook';
import {
  compareBoard,
  RELAPSE,
  SKIP,
  entriesOf,
  goalProgress,
  habitStats,
  heatmap,
  kpis,
  strengthOf,
  valueOn,
  weekStrip,
  weekdayRates,
  type Entries,
} from '@/lib/habits';
import { addDays, formatDateLong } from '@/lib/date';
import { CALENDAR_COLORS } from '@/lib/calendar-color';
import { haptic } from '@/lib/haptic';
import { cn } from '@/lib/utils';
import { GoalDialog, HabitDialog, type HabitCalendarOpt } from './HabitDialogs';

export interface HabitPanelProps {
  habits: Habit[];
  habitLogs: HabitLog[];
  goals: Goal[];
  calendars: HabitCalendarOpt[];
  contacts: { name: string; account?: string }[];
  accountId: string;
  today: string;
  weekStartsOn: 0 | 1;
  onAddHabit: (draft: HabitDraft) => Promise<string>;
  onUpdateHabit: (id: string, draft: Partial<HabitDraft>) => Promise<void>;
  onRemoveHabit: (id: string) => Promise<void>;
  onSetHabitDay: (habitId: string, iso: string, value: number | null) => Promise<void>;
  onAddGoal: (draft: GoalDraft) => Promise<string>;
  onUpdateGoal: (id: string, draft: Partial<GoalDraft>) => Promise<void>;
  onRemoveGoal: (id: string) => Promise<void>;
}

function dotOf(color: string): string {
  return CALENDAR_COLORS.find((c) => c.key === color)?.dotClass ?? 'bg-primary';
}

function Ring({ pct, size = 64, stroke = 6, children }: { pct: number; size?: number; stroke?: number; children?: React.ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const off = c * (1 - Math.max(0, Math.min(1, pct)));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-muted/60" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={off}
          className="text-primary transition-[stroke-dashoffset] duration-500"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">{children}</div>
    </div>
  );
}

function WeekDots({ habit, entries, today, weekStartsOn }: { habit: Habit; entries: Entries; today: string; weekStartsOn: 0 | 1 }) {
  const strip = weekStrip(habit, entries, today, weekStartsOn);
  const names = weekStartsOn === 1 ? ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] : ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  return (
    <div className="flex items-center gap-1" aria-label="Diese Woche">
      {strip.map((d, i) => (
        <span
          key={d.iso}
          title={`${names[i]} ${d.iso}${d.state === 'done' ? ' ✓' : d.state === 'skip' ? ' Skip' : ''}`}
          className={cn(
            'flex size-3.5 items-center justify-center rounded-full text-[8px]',
            d.state === 'done' && 'bg-primary text-primary-foreground',
            d.state === 'skip' && 'border border-dashed border-muted-foreground/60',
            d.state === 'miss' && 'bg-destructive/30',
            d.state === 'planned' && 'border border-primary/50',
            d.state === 'future' && 'bg-muted/50',
            d.state === 'off' && 'opacity-20 bg-muted/50',
          )}
        >
          {d.state === 'done' ? '✓' : ''}
        </span>
      ))}
    </div>
  );
}

function HeatGrid({ cells, cell = 12 }: { cells: ReturnType<typeof heatmap>; cell?: number }) {
  return (
    <div
      className="grid grid-flow-col gap-[3px]"
      style={{ gridTemplateRows: `repeat(7, ${cell}px)`, gridAutoColumns: `${cell}px` }}
      role="img"
      aria-label="Heatmap"
    >
      {cells.map((c) => (
        <span
          key={c.iso}
          title={c.future ? c.iso : `${c.iso}: ${c.done}/${c.due}`}
          className={cn(
            'rounded-[3px]',
            c.future
              ? 'bg-muted/20'
              : c.due === 0 || c.ratio === 0
                ? 'bg-muted/50'
                : c.ratio >= 1
                  ? 'bg-primary'
                  : c.ratio >= 0.66
                    ? 'bg-primary/70'
                    : c.ratio >= 0.33
                      ? 'bg-primary/45'
                      : 'bg-primary/25',
          )}
          style={{ width: cell, height: cell }}
        />
      ))}
    </div>
  );
}

function StrengthCurve({ habit, entries, today }: { habit: Habit; entries: Entries; today: string }) {
  const pts = useMemo(() => {
    const days = 44;
    const out: { iso: string; s: number }[] = [];
    for (let i = 0; i <= days; i += 2) {
      const iso = addDays(today, -(days - i));
      out.push({ iso, s: strengthOf(habit, entries, iso) });
    }
    return out;
  }, [habit, entries, today]);
  const w = 220;
  const h = 56;
  const poly = pts.map((p, i) => `${((i / (pts.length - 1)) * w).toFixed(1)},${(h - (p.s / 100) * (h - 4) - 2).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-16 w-full" role="img" aria-label="Stärke-Verlauf">
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="currentColor" strokeOpacity="0.15" strokeDasharray="3 3" />
      <polyline points={poly} fill="none" stroke="currentColor" strokeWidth="2" className="text-primary" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

const PARTNER_COLORS = ['var(--cal-7)', 'var(--cal-2)', 'var(--cal-9)', 'var(--cal-3)'];

function CompareBlock({
  habit,
  habitLogs,
  accountId,
  contacts,
  today,
  weekStartsOn,
}: {
  habit: Habit;
  habitLogs: HabitLog[];
  accountId: string;
  contacts: { name: string; account?: string }[];
  today: string;
  weekStartsOn: 0 | 1;
}) {
  const board = useMemo(
    () => compareBoard(habit, habitLogs, accountId, today, weekStartsOn, 56, 2),
    [habit, habitLogs, accountId, today, weekStartsOn],
  );
  const members = board.members;
  const nameOf = (account: string) =>
    account === accountId ? 'Du' : contacts.find((c) => c.account === account)?.name ?? `${account.slice(0, 8)}…`;
  const colorOf = (account: string) => {
    if (account === accountId) return 'var(--primary)';
    const others = members.filter((m) => m.account !== accountId).map((m) => m.account);
    const idx = others.indexOf(account);
    return PARTNER_COLORS[(idx < 0 ? 0 : idx) % PARTNER_COLORS.length];
  };
  const me = members.find((m) => m.account === accountId) ?? members[0];
  const others = members.filter((m) => m.account !== me?.account);
  const rival = others.slice().sort((a, b) => b.strength - a.strength)[0];
  const delta = me && rival ? me.strength - rival.strength : null;

  // Overlay-Geometrie (viewBox 240×88, y: 100..0 → 6..66)
  const W = 240;
  const H = 88;
  const padX = 6;
  const top = 6;
  const plotH = 60;
  const yOf = (v: number) => top + ((100 - Math.max(0, Math.min(100, v))) / 100) * plotH;
  const xOf = (i: number, n: number) => padX + (n <= 1 ? 0 : (i / (n - 1)) * (W - padX * 2));
  const lines = members.slice(0, 4).map((m) => {
    const pts = m.series.map((p, i) => `${xOf(i, m.series.length).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ');
    const own = m.account === accountId;
    return { m, pts, own, color: colorOf(m.account) };
  });
  const mine = lines.find((l) => l.own);
  const mineFill = mine
    ? `${padX},${yOf(0).toFixed(1)} ${mine.pts} ${xOf(members.slice(0, 4)[0].series.length - 1, members.slice(0, 4)[0].series.length).toFixed(1)},${yOf(0).toFixed(1)}`
    : '';
  const dayOrder = weekStartsOn === 1 ? [0, 1, 2, 3, 4, 5, 6] : [6, 0, 1, 2, 3, 4, 5];
  const dayNames = weekStartsOn === 1 ? ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] : ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const togetherPct = board.togetherGoal > 0 ? Math.round((board.togetherDone / board.togetherGoal) * 100) : 0;

  return (
    <div className="space-y-3 rounded-xl border border-border/50 bg-background/40 p-3" data-testid="habit-compare">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
          <Users className="size-3" aria-hidden="true" />
          Vergleich
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {lines.map((l) => (
            <span key={l.m.account} className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-card/70 px-2 py-0.5 text-[11px]">
              <span className="size-2 rounded-full" style={{ background: l.color }} aria-hidden="true" />
              <span className="max-w-[90px] truncate">{nameOf(l.m.account)}</span>
              <span className="font-semibold tabular-nums">{l.m.strength}</span>
            </span>
          ))}
        </div>
        {delta !== null && me && rival ? (
          <span
            className={cn(
              'ml-auto inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
              delta >= 0 ? 'bg-primary/15 text-primary' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
            )}
          >
            {delta >= 0 ? `+${delta} vor ${nameOf(rival.account)}` : `−${Math.abs(delta)} zurück`}
          </span>
        ) : null}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="h-[92px] w-full overflow-visible" role="img" aria-label="Stärke-Vergleich">
        {[100, 50, 0].map((v) => (
          <line
            key={v}
            x1={padX}
            x2={W - padX}
            y1={yOf(v)}
            y2={yOf(v)}
            stroke="currentColor"
            strokeOpacity={v === 0 ? 0.25 : 0.1}
            strokeDasharray={v === 100 ? '0' : '2 3'}
            strokeWidth={0.8}
          />
        ))}
        {mineFill ? <polygon points={mineFill} fill="var(--primary)" fillOpacity="0.09" /> : null}
        {lines.map((l) => (
          <g key={l.m.account}>
            <polyline
              points={l.pts}
              fill="none"
              stroke={l.color}
              strokeWidth={l.own ? 2.3 : 1.8}
              strokeDasharray={l.own ? undefined : '4 3'}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {l.m.series.length > 0 ? (
              <circle
                cx={xOf(l.m.series.length - 1, l.m.series.length)}
                cy={yOf(l.m.series[l.m.series.length - 1].value)}
                r={l.own ? 2.6 : 2.2}
                fill={l.color}
              />
            ) : null}
          </g>
        ))}
        <text x={padX} y={H - 2} fontSize="7" fill="currentColor" fillOpacity={0.45}>
          −8W
        </text>
        <text x={W / 2} y={H - 2} fontSize="7" fill="currentColor" fillOpacity={0.45} textAnchor="middle">
          −4W
        </text>
        <text x={W - padX} y={H - 2} fontSize="7" fill="currentColor" fillOpacity={0.45} textAnchor="end">
          jetzt
        </text>
      </svg>
      {members.length < 2 ? (
        <p className="text-[11px] text-muted-foreground">Sobald jemand mitschreibt, erscheint die zweite Kurve hier.</p>
      ) : null}

      {/* Wochen-Duell */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-muted-foreground">Wochen-Duell</div>
        <div className="space-y-1">
          {members.map((m) => (
            <div key={m.account} className="flex items-center gap-2 text-[11px]">
              <span className="flex w-[76px] shrink-0 items-center gap-1 truncate">
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: colorOf(m.account) }} aria-hidden="true" />
                <span className="truncate">{nameOf(m.account)}</span>
              </span>
              <span className="flex items-center gap-[3px]">
                {dayOrder.map((d) => {
                  const cell = m.week[d];
                  return (
                    <span
                      key={cell.iso}
                      title={`${cell.iso}${cell.state === 'done' ? ' ✓' : ''}`}
                      className={cn(
                        'flex size-3.5 items-center justify-center rounded-full text-[7px]',
                        cell.state === 'done' && 'bg-primary text-primary-foreground',
                        cell.state === 'skip' && 'border border-dashed border-muted-foreground/60',
                        cell.state === 'miss' && 'bg-destructive/30',
                        cell.state === 'planned' && 'border border-primary/50',
                        cell.state === 'future' && 'bg-muted/50',
                        cell.state === 'off' && 'bg-muted/30 opacity-20',
                      )}
                    >
                      {cell.state === 'done' ? '✓' : ''}
                    </span>
                  );
                })}
              </span>
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                <Flame className="inline size-3 text-orange-400" aria-hidden="true" /> {m.streak}
                <span className="ml-1.5">7T {Math.round(m.rate7 * 100)}%</span>
              </span>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground" aria-hidden="true">
          <span className="w-[76px] shrink-0" />
          <span className="flex items-center gap-[3px]">
            {dayNames.map((d) => (
              <span key={d} className="w-3.5 text-center">
                {d}
              </span>
            ))}
          </span>
        </div>
        {members.length >= 2 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">{`Beide ${board.bothDays}/7 Tage ✓`}</span>
            <span>{`Paar-Streak: ${board.pairStreak} ${board.pairStreak === 1 ? 'Tag' : 'Tage'}`}</span>
          </div>
        ) : null}
      </div>

      {/* Gemeinsam-Balken */}
      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2 text-[11px]">
          <span className="font-medium text-muted-foreground">Zusammen diese Woche</span>
          <span className="tabular-nums font-semibold">
            {board.togetherDone}/{board.togetherGoal} ({togetherPct}%)
          </span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
          {members.map((m) => (
            <span
              key={m.account}
              title={`${nameOf(m.account)}: ${m.doneWeek}`}
              style={{
                width: `${board.togetherGoal > 0 ? (m.doneWeek / board.togetherGoal) * 100 : 0}%`,
                background: colorOf(m.account),
              }}
              className="h-full"
            />
          ))}
        </div>
        <div className="text-[10px] text-muted-foreground">
          davon{' '}
          {members.map((m, i) => (
            <span key={m.account}>
              {i > 0 ? ' · ' : ''}
              {nameOf(m.account)} {m.doneWeek}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function HabitPanel({
  habits,
  habitLogs,
  goals,
  calendars,
  contacts,
  accountId,
  today,
  weekStartsOn,
  onAddHabit,
  onUpdateHabit,
  onRemoveHabit,
  onSetHabitDay,
  onAddGoal,
  onUpdateGoal,
  onRemoveGoal,
}: HabitPanelProps) {
  const [mode, setModeState] = useState<'today' | 'dashboard'>(() =>
    localStorage.getItem('daybook4:habitMode') === 'dashboard' ? 'dashboard' : 'today',
  );
  const setMode = (m: 'today' | 'dashboard') => {
    setModeState(m);
    try {
      localStorage.setItem('daybook4:habitMode', m);
    } catch {
      /* egal */
    }
  };
  const [habitDialog, setHabitDialog] = useState<Habit | 'new' | null>(null);
  const [goalDialog, setGoalDialog] = useState<Goal | 'new' | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ habitId: string; iso: string; prev: number | null; name: string } | null>(null);
  const undoTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const h = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-habit-menu]')) setOpenMenu(null);
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [openMenu]);

  useEffect(() => {
    if (!undo) return;
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
    return () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
    };
  }, [undo]);

  const entriesFor = (habitId: string): Entries => entriesOf(habitLogs, habitId, accountId);
  const active = habits.filter((h) => !h.archived);
  const statsById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof habitStats>>();
    for (const h of habits) map.set(h.id, habitStats(h, entriesFor(h.id), today));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [habits, habitLogs, accountId, today]);

  const todays = active
    .filter((h) => {
      const st = statsById.get(h.id)!;
      return st.dueToday || st.doneToday;
    })
    .sort((a, b) => Number(statsById.get(a.id)!.doneToday) - Number(statsById.get(b.id)!.doneToday));
  const others = active.filter((h) => !todays.includes(h));

  const k = useMemo(
    () => kpis(active, entriesFor, today, weekStartsOn),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [habits, habitLogs, accountId, today, weekStartsOn],
  );
  const heat = useMemo(
    () => heatmap(active, entriesFor, today, 12, weekStartsOn),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [habits, habitLogs, accountId, today, weekStartsOn],
  );
  const dow = useMemo(
    () => weekdayRates(active, entriesFor, today, 8),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [habits, habitLogs, accountId, today],
  );
  const dowOrder = weekStartsOn === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const dowNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

  async function changeValue(habit: Habit, iso: string, value: number | null) {
    haptic(10);
    const prev = valueOn(entriesFor(habit.id), iso) ?? null;
    setUndo({ habitId: habit.id, iso, prev, name: habit.name });
    await onSetHabitDay(habit.id, iso, value);
  }

  async function tapHabit(habit: Habit) {
    const v = valueOn(entriesFor(habit.id), today);
    if (habit.type === 'count') {
      const target = Math.max(1, habit.target || 1);
      const cur = v != null && v > 0 ? v : 0;
      const next = cur >= target ? null : cur + 1;
      await changeValue(habit, today, next);
      return;
    }
    const done = v != null && v >= 1;
    await changeValue(habit, today, done ? null : 1);
  }

  async function undoLast() {
    if (!undo) return;
    const { habitId, iso, prev, name } = undo;
    setUndo(null);
    await onSetHabitDay(habitId, iso, prev);
    haptic(6);
    void name;
  }

  async function deleteHabit(habit: Habit) {
    if (!window.confirm(`„${habit.name}" löschen? (Logs werden mit entfernt)`)) return;
    await onRemoveHabit(habit.id);
  }

  async function deleteGoal(goal: Goal) {
    if (!window.confirm(`Ziel „${goal.title}" löschen?`)) return;
    await onRemoveGoal(goal.id);
  }

  const pctToday = k.todayDue > 0 ? k.todayDone / k.todayDue : active.length === 0 ? 0 : 1;
  const allDone = k.todayDue > 0 && k.todayDone === k.todayDue;

  function renderCard(habit: Habit, compact = false) {
    const st = statsById.get(habit.id)!;
    const entries = entriesFor(habit.id);
    const v = st.valueToday;
    const done = st.doneToday;
    const skipped = v === SKIP;
    const relapsed = v === RELAPSE;
    const target = Math.max(1, habit.target || 1);
    const dot = dotOf(habit.color);
    return (
      <li key={habit.id} className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void tapHabit(habit)}
            aria-label={
              habit.type === 'count'
                ? `${habit.name}: ${v && v > 0 ? v : 0} von ${target}${habit.unit ? ' ' + habit.unit : ''}`
                : `${habit.name} ${done ? 'erledigt' : 'abhaken'}`
            }
            aria-pressed={done}
            className={cn(
              'flex size-12 shrink-0 flex-col items-center justify-center rounded-full border-2 text-xs font-semibold transition active:scale-95',
              done
                ? 'border-primary bg-primary text-primary-foreground'
                : skipped
                  ? 'border-dashed border-muted-foreground/50 text-muted-foreground'
                  : relapsed
                    ? 'border-destructive/60 bg-destructive/15 text-destructive'
                    : 'border-muted-foreground/40 text-muted-foreground hover:border-primary/70 hover:text-foreground',
            )}
          >
            {habit.type === 'count' ? (
              done ? (
                <Check className="size-5" aria-hidden="true" />
              ) : (
                <span className="text-[11px] tabular-nums">
                  {v && v > 0 ? v : 0}/{target}
                </span>
              )
            ) : done ? (
              <Check className="size-5" aria-hidden="true" />
            ) : relapsed ? (
              <span className="text-[10px]">Reset</span>
            ) : (
              <span className="text-[10px]">+1</span>
            )}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
              <span className="truncate text-sm font-medium">{habit.name}</span>
              {habit.calendarId ? <Users className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {habit.type === 'count' && habit.unit ? <span>{v && v > 0 ? v : 0}/{target} {habit.unit}</span> : null}
              {skipped ? <span>Heute ausgesetzt</span> : null}
              {habit.type === 'quit' ? (
                <span>seit {st.streak} {st.streak === 1 ? 'Tag' : 'Tagen'}</span>
              ) : st.streak > 0 ? (
                <span className="inline-flex items-center gap-0.5">
                  <Flame className="size-3 text-orange-400" aria-hidden="true" />
                  {st.streak}
                </span>
              ) : null}
              {st.weekTarget ? (
                <span>
                  {st.weekCount}/{st.weekTarget} diese Woche
                </span>
              ) : null}
            </div>
            {!compact ? (
              <div className="mt-1.5">
                <WeekDots habit={habit} entries={entries} today={today} weekStartsOn={weekStartsOn} />
              </div>
            ) : null}
          </div>

          <div className="relative flex shrink-0 items-center gap-1" data-habit-menu>
            {habit.type === 'count' && v && v > 0 && !done ? (
              <button
                type="button"
                aria-label={`${habit.name}: eins weniger`}
                onClick={() => void changeValue(habit, today, Math.max(0, v - 1))}
                className="flex size-8 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted"
              >
                <Minus className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Aktionen für ${habit.name}`}
              onClick={() => setOpenMenu(openMenu === habit.id ? null : habit.id)}
              className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <MoreVertical className="size-4" aria-hidden="true" />
            </button>
            {openMenu === habit.id ? (
              <div
                role="menu"
                aria-label={`Aktionen für ${habit.name}`}
                className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-border bg-popover p-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    setHabitDialog(habit);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Pencil className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Bearbeiten
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void changeValue(habit, today, skipped ? null : SKIP);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <SkipForward className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  {skipped ? 'Skip aufheben' : 'Heute aussetzen'}
                </button>
                {habit.type === 'quit' ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      void changeValue(habit, today, RELAPSE);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-destructive hover:bg-muted"
                  >
                    <Flame className="size-3.5" aria-hidden="true" />
                    Rückfall heute
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    void deleteHabit(habit);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-destructive hover:bg-muted"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Löschen
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </li>
    );
  }

  function renderGoal(goal: Goal) {
    const p = goalProgress(goal, habits, habitLogs, accountId, today);
    const linked = goal.linkedHabitId ? habits.find((h) => h.id === goal.linkedHabitId) : undefined;
    const cal = goal.calendarId ? calendars.find((c) => c.id === goal.calendarId) : undefined;
    return (
      <li key={goal.id} className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
        <div className="flex items-start gap-3">
          <Ring pct={p.pct} size={52} stroke={5}>
            <span className="text-[11px] font-semibold tabular-nums">{p.pct}%</span>
          </Ring>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium">{goal.title}</span>
              {cal?.shared ? <Users className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
            </div>
            {goal.why ? <div className="text-[11px] text-muted-foreground">{goal.why}</div> : null}
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              <span className="tabular-nums">
                {p.current} / {p.target} {goal.unit}
              </span>
              {linked ? <span>verknüpft mit {linked.name}</span> : null}
              {p.onTrack !== null ? (
                <span className={p.onTrack ? 'text-primary' : 'text-amber-500'}>
                  {p.onTrack ? 'im Plan' : `im Rückstand (Soll ${p.expected})`}
                </span>
              ) : goal.deadline ? (
                <span>bis {goal.deadline}</span>
              ) : null}
            </div>
            <div className="mt-1.5 h-[4px] w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${p.pct}%` }} />
            </div>
          </div>
          <div className="relative flex shrink-0 flex-col items-end gap-1" data-goal-menu>
            <div className="flex gap-1">
              {!p.auto ? (
                <>
                  <button
                    type="button"
                    aria-label={`${goal.title}: eins weniger`}
                    onClick={() => void onUpdateGoal(goal.id, { current: Math.max(0, goal.current - 1) })}
                    className="flex size-8 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted"
                  >
                    <Minus className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`${goal.title}: eins mehr`}
                    onClick={() => void onUpdateGoal(goal.id, { current: goal.current + 1 })}
                    className="flex size-8 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                aria-label={`Ziel bearbeiten: ${goal.title}`}
                onClick={() => setGoalDialog(goal)}
                className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Pencil className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Ziel löschen: ${goal.title}`}
                onClick={() => void deleteGoal(goal)}
                className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-destructive"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        {goal.milestones.length > 0 ? (
          <ul className="mt-2 space-y-1 border-t border-border/40 pt-2">
            {goal.milestones.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  aria-pressed={m.done}
                  onClick={() => {
                    const next: GoalMilestone[] = goal.milestones.map((x) => (x.id === m.id ? { ...x, done: !x.done } : x));
                    void onUpdateGoal(goal.id, { milestones: next });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-xs hover:bg-muted/40"
                >
                  <span
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded border',
                      m.done ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/50',
                    )}
                  >
                    {m.done ? <Check className="size-3" aria-hidden="true" /> : null}
                  </span>
                  <span className={cn('truncate', m.done && 'text-muted-foreground line-through')}>{m.title}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  }

  return (
    <div className="space-y-3">
      {/* Kopf: Modus */}
      <div className="flex items-center gap-2">
        <div
          role="group"
          aria-label="Habits-Ansicht"
          className="inline-flex h-9 items-center rounded-full border border-border/60 bg-muted/60 p-1"
        >
          {(
            [
              ['today', 'Heute', Flame],
              ['dashboard', 'Dashboard', BarChart3],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors',
                mode === id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {mode === 'dashboard' ? (
          <Button variant="outline" size="sm" className="ml-auto h-9 text-xs" onClick={() => setGoalDialog('new')}>
            <Target className="size-3.5" aria-hidden="true" />
            Ziel
          </Button>
        ) : null}
      </div>

      {undo ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-[11px]" role="status">
          <span className="truncate">{undo.name}: gespeichert</span>
          <button
            type="button"
            onClick={() => void undoLast()}
            className="shrink-0 font-medium text-primary underline underline-offset-2 hover:opacity-80"
          >
            Rückgängig
          </button>
        </div>
      ) : null}

      {active.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/70 bg-card/40 p-6 text-center">
          <Flame className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium">Noch keine Gewohnheiten</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Tipp auf das grüne + und leg die erste an — 1 Tap pro Tag, Streak, Dashboard inklusive.
          </p>
          <Button className="mt-3" size="sm" onClick={() => setHabitDialog('new')}>
            <Plus className="size-4" aria-hidden="true" />
            Erste Gewohnheit
          </Button>
        </div>
      ) : mode === 'today' ? (
        <>
          {/* Hero */}
          <div className="rounded-2xl border border-border/60 bg-card/70 p-4 shadow-sm">
            <div className="flex items-center gap-4">
              <Ring pct={pctToday} size={68} stroke={6}>
                <span className="text-base font-semibold tabular-nums">
                  {k.todayDone}/{k.todayDue}
                </span>
                <span className="mt-0.5 text-[9px] uppercase tracking-wide text-muted-foreground">heute</span>
              </Ring>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">{formatDateLong(today)}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {allDone ? (
                    <span className="font-medium text-primary">Perfect Day — alles erledigt 🎉</span>
                  ) : k.todayDue === 0 ? (
                    'Heute nichts geplant — genieße den Tag.'
                  ) : (
                    `noch ${k.todayDue - k.todayDone} offen`
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Flame className="size-3 text-orange-400" aria-hidden="true" />
                    {k.bestStreak} beste Streak
                  </span>
                  <span>Woche {Math.round(k.weekRatio * 100)}%</span>
                  <span>{k.perfectDays} Perfect Days</span>
                </div>
              </div>
            </div>
          </div>

          {todays.length > 0 ? (
            <ul className="space-y-2" aria-label="Heute fällig">
              {todays.map((h) => renderCard(h))}
            </ul>
          ) : (
            <p className="px-1 text-xs text-muted-foreground">Heute ist nichts fällig.</p>
          )}

          {others.length > 0 ? (
            <div className="space-y-2 pt-1">
              <h3 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Nicht heute</h3>
              <ul className="space-y-2">{others.map((h) => renderCard(h, true))}</ul>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {/* KPI */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground">Heute</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">
                {k.todayDone}/{k.todayDue}
              </div>
            </div>
            <div className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground">Woche</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-lg font-semibold tabular-nums">{Math.round(k.weekRatio * 100)}%</span>
                <span className={cn('text-[11px] tabular-nums', k.weekDelta >= 0 ? 'text-primary' : 'text-amber-500')}>
                  {k.weekDelta >= 0 ? '+' : ''}
                  {k.weekDelta}% vs. Vorwoche
                </span>
              </div>
            </div>
            <div className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground">Bester Streak</div>
              <div className="mt-0.5 flex items-center gap-1 text-lg font-semibold tabular-nums">
                <Flame className="size-4 text-orange-400" aria-hidden="true" />
                {k.bestStreak}
              </div>
            </div>
            <div className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
              <div className="text-[11px] text-muted-foreground">Perfect Days</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">
                {k.perfectDays}/{k.monthDays}
              </div>
            </div>
          </div>

          {/* Heatmap gesamt */}
          <section className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
            <h3 className="mb-2 text-sm font-semibold">Letzte 12 Wochen</h3>
            <div className="overflow-x-auto pb-1">
              <HeatGrid cells={heat} />
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">Intensität = erfüllte Habits pro Tag</p>
          </section>

          {/* Wochentags-Muster */}
          <section className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
            <h3 className="mb-2 text-sm font-semibold">Wochentags-Muster</h3>
            <div className="space-y-1.5">
              {dowOrder.map((w) => {
                const row = dow[w];
                return (
                  <div key={w} className="flex items-center gap-2 text-[11px]">
                    <span className="w-6 shrink-0 text-muted-foreground">{dowNames[w]}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary/70" style={{ width: `${row.pct}%` }} />
                    </div>
                    <span className="w-9 shrink-0 text-right tabular-nums text-muted-foreground">{row.pct}%</span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Habit-Liste */}
          <section className="space-y-2">
            <h3 className="px-1 text-sm font-semibold">Gewohnheiten</h3>
            <ul className="space-y-2">
              {habits.map((h) => {
                const st = statsById.get(h.id)!;
                const open = detailId === h.id;
                return (
                  <li key={h.id} className="overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm">
                    <button
                      type="button"
                      onClick={() => setDetailId(open ? null : h.id)}
                      aria-expanded={open}
                      className="flex w-full items-center gap-3 px-3 py-2.5 text-left"
                    >
                      <span className={cn('size-2.5 shrink-0 rounded-full', dotOf(h.color))} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                          {h.name}
                          {h.calendarId ? <Users className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
                          {h.archived ? <span className="text-[10px] text-muted-foreground">(archiviert)</span> : null}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-0.5">
                            <Flame className="size-3 text-orange-400" aria-hidden="true" />
                            {st.streak}
                          </span>
                          <span>Best {st.best}</span>
                          <span>30T {Math.round(st.rate30 * 100)}%</span>
                          <span>Stärke {st.strength}</span>
                        </span>
                      </span>
                      <span className="hidden h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                        <span className="block h-full rounded-full bg-primary" style={{ width: `${st.strength}%` }} />
                      </span>
                      <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden="true" />
                    </button>
                    {open ? (
                      <div className="space-y-3 border-t border-border/40 p-3">
                        <div className="overflow-x-auto pb-1">
                          <HeatGrid cells={heatmap([h], entriesFor, today, 16, weekStartsOn)} cell={11} />
                        </div>
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-muted-foreground">Stärke-Verlauf (6 Wochen)</div>
                          <StrengthCurve habit={h} entries={entriesFor(h.id)} today={today} />
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-lg bg-muted/40 p-2">
                            <div className="text-xs font-semibold tabular-nums">{st.streak}</div>
                            <div className="text-[10px] text-muted-foreground">Streak</div>
                          </div>
                          <div className="rounded-lg bg-muted/40 p-2">
                            <div className="text-xs font-semibold tabular-nums">{Math.round(st.rate7 * 100)}%</div>
                            <div className="text-[10px] text-muted-foreground">7 Tage</div>
                          </div>
                          <div className="rounded-lg bg-muted/40 p-2">
                            <div className="text-xs font-semibold tabular-nums">{Math.round(st.rate30 * 100)}%</div>
                            <div className="text-[10px] text-muted-foreground">30 Tage</div>
                          </div>
                        </div>
                        {h.calendarId ? (
                          <CompareBlock
                            habit={h}
                            habitLogs={habitLogs}
                            accountId={accountId}
                            contacts={contacts}
                            today={today}
                            weekStartsOn={weekStartsOn}
                          />
                        ) : null}
                        <div className="flex gap-1.5">
                          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setHabitDialog(h)}>
                            <Pencil className="size-3.5" aria-hidden="true" />
                            Bearbeiten
                          </Button>
                          {h.calendarId ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              <CalendarDays className="size-3" aria-hidden="true" />
                              {calendars.find((c) => c.id === h.calendarId)?.name ?? 'Kalender'}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Ziele */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2 px-1">
              <h3 className="text-sm font-semibold">Ziele</h3>
              <button
                type="button"
                onClick={() => setGoalDialog('new')}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:opacity-80"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                Ziel
              </button>
            </div>
            {goals.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border/60 px-3 py-4 text-center text-xs text-muted-foreground">
                Noch keine Ziele. Verknüpfe ein Ziel mit einer Gewohnheit oder nutze Meilensteine.
              </p>
            ) : (
              <ul className="space-y-2">{goals.map((g) => renderGoal(g))}</ul>
            )}
          </section>
        </>
      )}

      {/* FAB (eigenes Plus wie im Kalender/Aufgaben-Tab) */}
      <button
        type="button"
        onClick={() => setHabitDialog('new')}
        aria-label="Neue Gewohnheit"
        className="fixed right-4 bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+1rem)] z-30 flex size-14 items-center justify-center rounded-full border border-primary/30 bg-primary text-primary-foreground shadow-lg transition-transform active:scale-95 md:right-6 md:bottom-6"
      >
        <Plus className="size-6" aria-hidden="true" />
      </button>

      {habitDialog ? (
        <HabitDialog
          habit={habitDialog === 'new' ? null : habitDialog}
          calendars={calendars}
          onClose={() => setHabitDialog(null)}
          onSave={async (draft) => {
            if (habitDialog === 'new') await onAddHabit(draft);
            else await onUpdateHabit(habitDialog.id, draft);
            setHabitDialog(null);
          }}
        />
      ) : null}
      {goalDialog ? (
        <GoalDialog
          goal={goalDialog === 'new' ? null : goalDialog}
          habits={active}
          calendars={calendars}
          today={today}
          onClose={() => setGoalDialog(null)}
          onSave={async (draft) => {
            if (goalDialog === 'new') await onAddGoal(draft);
            else await onUpdateGoal(goalDialog.id, draft);
            setGoalDialog(null);
          }}
        />
      ) : null}
    </div>
  );
}
