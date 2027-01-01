import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  BarChart3,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Flame,
  LayoutList,
  Minus,
  MoreVertical,
  Pause,
  Pencil,
  Play,
  Plus,
  Upload,
  SkipForward,
  Table2,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Goal, GoalMilestone, Habit, HabitLog } from '@/lib/types';
import type { GoalDraft, HabitDraft } from '@/hooks/useDaybook';
import { parseLoopZip, type LoopHabitImport } from '@/lib/loopImport';
import {
  compareBoard,
  RELAPSE,
  SKIP,
  decimalsOf,
  entriesOf,
  forecastDate,
  goalProgress,
  habitStats,
  heatmap,
  isDoneOn,
  isDoneValue,
  isScheduledOn,
  kpis,
  metricGoalFor,
  roundTo,
  stepOf,
  strengthOf,
  targetOf,
  valueOn,
  valueStats,
  weekStrip,
  weekdayRates,
  type Entries,
} from '@/lib/habits';
import { addDays, formatDateLong, formatWeekRange, isoWeekNumber, startOfWeekISO } from '@/lib/date';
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
  onImportHabits: (items: LoopHabitImport[]) => Promise<{ habits: number; entries: number; goals: number; removed: number }>;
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



function MetricChart({ series, goal, decimals }: { series: { iso: string; raw: number | null; ma7: number | null }[]; goal?: number | null; decimals: number }) {
  const W = 320;
  const H = 128;
  const padL = 30;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const vals = series.flatMap((s) => [s.raw, s.ma7]).filter((v): v is number => v != null);
  if (goal != null) vals.push(goal);
  if (vals.length === 0) return <p className="text-xs text-muted-foreground">Noch keine Werte.</p>;
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (max === min) {
    max += 1;
    min -= 1;
  }
  const pad = (max - min) * 0.08;
  min -= pad;
  max += pad;
  const x = (i: number) => padL + (i / Math.max(1, series.length - 1)) * (W - padL - padR);
  const y = (v: number) => padT + ((max - v) / (max - min)) * (H - padT - padB);
  const line: string[] = [];
  series.forEach((s, i) => {
    if (s.ma7 != null) line.push(`${x(i).toFixed(1)},${y(s.ma7).toFixed(1)}`);
  });
  const ticks = [min + pad, (min + max) / 2, max - pad];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-[132px] w-full" role="img" aria-label="Messwert-Verlauf">
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.1} strokeWidth={0.8} strokeDasharray="2 3" />
          <text x={padL - 4} y={y(t) + 2.5} fontSize="7" textAnchor="end" fill="currentColor" fillOpacity={0.5} className="tabular-nums">
            {fmtVal(t, decimals)}
          </text>
        </g>
      ))}
      {goal != null ? (
        <>
          <line x1={padL} x2={W - padR} y1={y(goal)} y2={y(goal)} stroke="var(--cal-7, #f59e0b)" strokeWidth={1.3} strokeDasharray="5 3" />
          <text x={W - padR} y={y(goal) - 3} fontSize="7.5" textAnchor="end" fill="var(--cal-7, #f59e0b)">
            Ziel {fmtVal(goal, decimals)}
          </text>
        </>
      ) : null}
      {series.map((s, i) =>
        s.raw != null ? <circle key={s.iso} cx={x(i)} cy={y(s.raw)} r={2} fill="currentColor" fillOpacity={0.35} /> : null,
      )}
      {line.length > 1 ? (
        <polyline points={line.join(' ')} fill="none" stroke="var(--primary)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      ) : null}
      <text x={padL} y={H - 3} fontSize="7.5" fill="currentColor" fillOpacity={0.45}>
        {fmtDateShort(series[0]?.iso ?? '')}
      </text>
      <text x={W - padR} y={H - 3} fontSize="7.5" fill="currentColor" fillOpacity={0.45} textAnchor="end">
        jetzt
      </text>
    </svg>
  );
}

function fmtVal(value: number | null | undefined, decimals: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('de-DE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtDateShort(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}.${m}.`;
}

function MiniSpark({ series, width = 78, height = 24, goal }: { series: { iso: string; raw: number | null; ma7: number | null }[]; width?: number; height?: number; goal?: number | null }) {
  const vals = series.map((s) => s.ma7 ?? s.raw).filter((v): v is number => v != null);
  if (vals.length < 2) return <span className="text-[10px] text-muted-foreground">—</span>;
  const all = goal != null ? [...vals, goal] : vals;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const pad = 2;
  const x = (i: number) => pad + (i / (series.length - 1)) * (width - pad * 2);
  const y = (v: number) => pad + ((max - v) / span) * (height - pad * 2);
  const pts: string[] = [];
  series.forEach((s, i) => {
    const v = s.ma7 ?? s.raw;
    if (v != null) pts.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" aria-label="Verlauf">
      {goal != null ? (
        <line x1={pad} x2={width - pad} y1={y(goal)} y2={y(goal)} stroke="var(--cal-7, #f59e0b)" strokeWidth={1} strokeDasharray="3 2" opacity={0.8} />
      ) : null}
      <polyline points={pts.join(' ')} fill="none" stroke="var(--primary)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ValueCard({
  habit,
  entries,
  today,
  goal,
  onSet,
  onEdit,
  onUndo,
  compact = false,
}: {
  habit: Habit;
  entries: Entries;
  today: string;
  goal?: Goal;
  onSet: (habitId: string, iso: string, value: number | null) => Promise<void>;
  onEdit?: () => void;
  onUndo?: (prev: number | null) => void;
  compact?: boolean;
}) {
  const dec = decimalsOf(habit);
  const step = stepOf(habit);
  const vs = useMemo(() => valueStats(habit, entries, today), [habit, entries, today]);
  const forecast =
    goal && vs.current != null
      ? forecastDate(
          goal.target,
          vs.current,
          goal.direction ?? (goal.target < (goal.startValue ?? vs.start ?? vs.current) ? 'down' : 'up'),
          vs.pace,
          today,
        )
      : null;
  // Goal-Fortschritt direkt aus entries rechnen (GoalProgress braucht sonst Logs).
  const goalPct = goal
    ? (() => {
        const start = goal.startValue ?? vs.start ?? vs.current ?? 0;
        const dir = goal.direction ?? (goal.target < start ? 'down' : 'up');
        const cur = vs.current ?? start;
        const denom = dir === 'down' ? start - goal.target : goal.target - start;
        if (denom <= 0) return cur === goal.target ? 100 : 0;
        const raw = dir === 'down' ? (start - cur) / denom : (cur - start) / denom;
        return Math.max(0, Math.min(100, Math.round(raw * 100)));
      })()
    : null;
  const remaining =
    goal && vs.current != null ? Math.max(0, (goal.direction ?? 'down') === 'down' ? vs.current - goal.target : goal.target - vs.current) : null;
  // Optimistic value: tap shows immediately, writes are serialized so rapid taps land in order.
  const [pending, setPending] = useState<number | null>(null);
  const writeRef = useRef<Promise<void>>(Promise.resolve());
  const pressRef = useRef<{ t?: number; i?: number; suppress?: boolean }>({});
  const optimistic = pending != null && !(vs.current != null && vs.currentIso === today && roundTo(vs.current, dec) === pending) ? pending : null;
  const shown = optimistic ?? vs.current;
  const shownText = shown != null ? String(roundTo(shown, dec)).replace('.', ',') : '';
  async function commit(raw: string) {
    const n = Number(raw.trim().replace(',', '.'));
    if (!Number.isFinite(n) || raw.trim() === '') return;
    const next = roundTo(n, dec);
    if (vs.current != null && roundTo(vs.current, dec) === next && vs.currentIso === today) return;
    onUndo?.(vs.current ?? null);
    setPending(next);
    writeRef.current = writeRef.current.catch(() => undefined).then(async () => {
      try { await onSet(habit.id, today, next); } catch { setPending(null); }
    });
    await writeRef.current;
  }
  function bump(delta: number) {
    const base = optimistic ?? vs.current ?? 0;
    const next = roundTo(base + delta, dec);
    onUndo?.(optimistic ?? vs.current ?? null);
    setPending(next);
    haptic(9);
    writeRef.current = writeRef.current.catch(() => undefined).then(async () => {
      try { await onSet(habit.id, today, next); } catch { setPending(optimistic ?? vs.current ?? null); }
    });
    return writeRef.current;
  }
  // Long-press repeat (500 ms → 9 Hz) for big jumps; quick tap = one step and is always suppressed click-proof.
  function pressStart(delta: number) {
    pressRef.current.suppress = true;
    void bump(delta);
    window.clearTimeout(pressRef.current.t);
    window.clearInterval(pressRef.current.i);
    pressRef.current.t = window.setTimeout(() => {
      pressRef.current.i = window.setInterval(() => void bump(delta), 110);
    }, 500);
  }
  function pressEnd() {
    window.clearTimeout(pressRef.current.t);
    window.clearInterval(pressRef.current.i);
    window.setTimeout(() => { pressRef.current.suppress = false; }, 80);
  }
  function clickBump(e: ReactMouseEvent, delta: number) {
    if (pressRef.current.suppress) { e.preventDefault(); return; }
    void bump(delta);
  }
  const dot = dotOf(habit.color);
  if (compact) {
    return (
      <li className="rounded-xl border border-border/50 bg-card/50 px-2.5 py-1.5" data-testid="value-card">
        <span className="sr-only" role="status" aria-live="polite">{`${habit.name}: ${shownText} ${habit.unit ?? ''}`}</span>
        <div className="flex items-center gap-1.5">
          <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{habit.name}</span>
          <span className="inline-flex items-center gap-1 text-[10px] tabular-nums text-muted-foreground">
            {vs.delta7 != null ? (
              <span className={cn(vs.delta7 !== 0 && (habit.direction === 'up' ? vs.delta7 > 0 : vs.delta7 < 0) ? 'text-primary' : 'text-muted-foreground')}>
                {vs.delta7 > 0 ? '▲' : '▼'} {fmtVal(Math.abs(vs.delta7), dec)}
              </span>
            ) : null}
            {vs.avg7 != null ? <span>7T {fmtVal(vs.avg7, dec)}</span> : null}
          </span>
          <MiniSpark series={vs.series.slice(-14)} width={46} height={18} goal={goal?.target ?? null} />
          <button
            type="button"
            aria-label={`${habit.name}: weniger`}
            onClick={(e) => clickBump(e, -step)}
            onPointerDown={() => pressStart(-step)}
            onPointerUp={pressEnd}
            onPointerLeave={pressEnd}
            onPointerCancel={pressEnd}
            className={cn('flex size-9 shrink-0 items-center justify-center rounded-full border transition-transform duration-75 active:scale-90', optimistic != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground')}
          >
            <Minus className="size-3.5" aria-hidden="true" />
          </button>
          <div className="flex shrink-0 items-baseline gap-0.5">
            <input
              key={`${habit.id}:${shown ?? ''}:${optimistic != null ? 'o' : vs.currentIso ?? ''}`}
              defaultValue={shownText}
              onBlur={(e) => void commit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              inputMode="decimal"
              aria-label={`${habit.name} heute (${habit.unit || 'Wert'})`}
              placeholder="—"
              className={cn('w-[3.9rem] border-0 bg-transparent p-0 text-right text-lg font-semibold tabular-nums shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-0', optimistic != null && 'text-primary')}
            />
            <span className="text-[11px] text-muted-foreground">{habit.unit}</span>
          </div>
          <button
            type="button"
            aria-label={`${habit.name}: mehr`}
            onClick={(e) => clickBump(e, step)}
            onPointerDown={() => pressStart(step)}
            onPointerUp={pressEnd}
            onPointerLeave={pressEnd}
            onPointerCancel={pressEnd}
            className={cn('flex size-9 shrink-0 items-center justify-center rounded-full border transition-transform duration-75 active:scale-90', optimistic != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground')}
          >
            <Plus className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        {goal ? (
          <div className="mt-1 flex items-center gap-2">
            <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-primary" style={{ width: `${goalPct ?? 0}%` }} />
            </span>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {`${goalPct ?? 0}% · Ziel ${fmtVal(goal.target, dec)}${remaining != null ? ` · noch ${fmtVal(remaining, dec)} ${habit.unit}` : ''}`}
            </span>
          </div>
        ) : null}
      </li>
    );
  }
  return (
    <li className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm" data-testid="value-card">
      <div className="flex items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
        <span className="truncate text-sm font-medium">{habit.name}</span>
        {habit.calendarId ? <Users className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
        {onEdit ? (
          <button
            type="button"
            aria-label={`${habit.name} bearbeiten`}
            onClick={onEdit}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <span className={cn('inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums', !onEdit && 'ml-auto')}>
          {vs.delta7 != null ? (
            <span className={cn(vs.delta7 !== 0 && (habit.direction === 'up' ? vs.delta7 > 0 : vs.delta7 < 0) ? 'text-primary' : 'text-muted-foreground')}>
              {vs.delta7 > 0 ? '▲' : '▼'} {fmtVal(Math.abs(vs.delta7), dec)}
            </span>
          ) : null}
          {vs.avg7 != null ? <span>7T {fmtVal(vs.avg7, dec)}</span> : null}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          aria-label={`${habit.name}: weniger`}
          onClick={(e) => clickBump(e, -step)}
          onPointerDown={() => pressStart(-step)}
          onPointerUp={pressEnd}
          onPointerLeave={pressEnd}
          onPointerCancel={pressEnd}
          className={cn('flex size-11 shrink-0 items-center justify-center rounded-full border transition-transform duration-75 active:scale-90', optimistic != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground')}
        >
          <Minus className="size-4" aria-hidden="true" />
        </button>
        <div className="flex min-w-0 flex-1 items-baseline justify-center gap-1">
          <input
            key={`${habit.id}:${shown ?? ''}:${optimistic != null ? 'o' : vs.currentIso ?? ''}`}
            defaultValue={shownText}
            onBlur={(e) => void commit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
              }
            }}
            inputMode="decimal"
            aria-label={`${habit.name} heute (${habit.unit || 'Wert'})`}
            placeholder="—"
            className={cn('w-[5.5rem] border-0 bg-transparent p-0 text-center text-2xl font-semibold tabular-nums shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-0', optimistic != null && 'text-primary')}
          />
          <span className="text-sm text-muted-foreground">{habit.unit}</span>
        </div>
        <button
          type="button"
          aria-label={`${habit.name}: mehr`}
          onClick={(e) => clickBump(e, step)}
          onPointerDown={() => pressStart(step)}
          onPointerUp={pressEnd}
          onPointerLeave={pressEnd}
          onPointerCancel={pressEnd}
          className={cn('flex size-11 shrink-0 items-center justify-center rounded-full border transition-transform duration-75 active:scale-90', optimistic != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground')}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
      </div>
      {goal ? (
        <div className="mt-2 space-y-1">
          <div className="flex items-baseline justify-between text-[11px] text-muted-foreground tabular-nums">
            <span>{`Ziel ${fmtVal(goal.target, dec)} ${goal.unit}${remaining != null ? ` · noch ${fmtVal(remaining, dec)} ${habit.unit}` : ''}`}</span>
            <span className="font-semibold text-foreground">{goalPct ?? 0}%</span>
          </div>
          <div className="h-[4px] w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${goalPct ?? 0}%` }} />
          </div>
          {forecast ? <div className="text-[10px] text-muted-foreground">{`Prognose Ziel: ${fmtDateShort(forecast)}`}</div> : null}
        </div>
      ) : null}
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="text-[10px] text-muted-foreground">
          {`${vs.currentIso ? `zuletzt ${fmtDateShort(vs.currentIso)}` : 'noch kein Eintrag'} · ${vs.count7}/7 Tagen`}
        </span>
        <MiniSpark series={vs.series.slice(-14)} goal={goal?.target ?? null} />
      </div>
    </li>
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
  onImportHabits,
  onUpdateHabit,
  onRemoveHabit,
  onSetHabitDay,
  onAddGoal,
  onUpdateGoal,
  onRemoveGoal,
}: HabitPanelProps) {
  const [mode, setModeState] = useState<'today' | 'week' | 'dashboard'>(() => {
    const saved = localStorage.getItem('daybook4:habitMode');
    return saved === 'dashboard' || saved === 'week' ? saved : 'today';
  });
  const setMode = (m: 'today' | 'week' | 'dashboard') => {
    setModeState(m);
    try {
      localStorage.setItem('daybook4:habitMode', m);
    } catch {
      /* egal */
    }
  };
  const [habitDialog, setHabitDialog] = useState<Habit | 'new' | null>(null);
  const [goalDialog, setGoalDialog] = useState<Goal | 'new' | null>(null);
  const [goalPrefill, setGoalPrefill] = useState<Habit | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [metricDetailId, setMetricDetailId] = useState<string | null>(null);
  const [cellEdit, setCellEdit] = useState<{ habitId: string; iso: string; text: string } | null>(null);
  const [weekOffset, setWeekOffset] = useState(0);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ habitId: string; iso: string; prev: number | null; name: string } | null>(null);
  /** Optimistic today values for check-in taps (cleared when real state catches up). */
  const [dayPending, setDayPending] = useState<Record<string, number | null>>({});
  const tapChain = useRef<Promise<void>>(Promise.resolve());
  const [goalPending, setGoalPending] = useState<Record<string, number>>({});
  const goalChain = useRef<Promise<void>>(Promise.resolve());
  const [importBusy, setImportBusy] = useState(false);
  const [importInfo, setImportInfo] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const [compact, setCompactState] = useState<boolean>(() => localStorage.getItem('daybook4:habitDensity') !== 'comfort');
  const setCompact = (v: boolean) => {
    setCompactState(v);
    try {
      localStorage.setItem('daybook4:habitDensity', v ? 'compact' : 'comfort');
    } catch {
      /* egal */
    }
  };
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
  const archivedHabits = habits.filter((h) => h.archived);
  const valueHabits = active.filter((h) => h.type === 'value');
  const routineHabits = active.filter((h) => h.type !== 'value');
  const dailyHabits = routineHabits.filter((h) => h.schedule.type !== 'timesPerWeek');
  const weeklyHabits = routineHabits.filter((h) => h.schedule.type === 'timesPerWeek');
  const statsById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof habitStats>>();
    for (const h of habits) map.set(h.id, habitStats(h, entriesFor(h.id), today));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [habits, habitLogs, accountId, today]);

  const todays = dailyHabits
    .filter((h) => {
      const st = statsById.get(h.id)!;
      return st.dueToday || st.doneToday;
    })
    .sort((a, b) => Number(statsById.get(a.id)!.doneToday) - Number(statsById.get(b.id)!.doneToday));
  const others = dailyHabits.filter((h) => !todays.includes(h));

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

  function pendingDayVal(habit: Habit, iso: string): number | null | undefined {
    if (iso !== today) return undefined;
    if (!(habit.id in dayPending)) return undefined;
    const p = dayPending[habit.id];
    const real = valueOn(entriesFor(habit.id), iso);
    return p === real ? undefined : p;
  }
  function goalShown(goal: Goal): number {
    const p = goalPending[goal.id];
    return p == null || p === goal.current ? goal.current : p;
  }
  function bumpGoal(goal: Goal, delta: number) {
    const next = Math.max(0, goalShown(goal) + delta);
    setGoalPending((prev) => ({ ...prev, [goal.id]: next }));
    haptic(9);
    goalChain.current = goalChain.current.catch(() => undefined).then(async () => {
      try {
        await onUpdateGoal(goal.id, { current: next });
        setGoalPending((prev) => { if (prev[goal.id] !== next) return prev; const c = { ...prev }; delete c[goal.id]; return c; });
      } catch {
        setGoalPending((prev) => { const c = { ...prev }; delete c[goal.id]; return c; });
      }
    });
  }
  async function changeValue(habit: Habit, iso: string, value: number | null) {
    haptic(10);
    const prev = valueOn(entriesFor(habit.id), iso) ?? null;
    setUndo({ habitId: habit.id, iso, prev, name: habit.name });
    await onSetHabitDay(habit.id, iso, value);
  }

  function tapHabit(habit: Habit) {
    const pv = pendingDayVal(habit, today);
    const v = pv !== undefined ? pv : valueOn(entriesFor(habit.id), today);
    let next: number | null;
    if (habit.type === 'count') {
      const target = Math.max(1, habit.target || 1);
      const cur = v != null && v > 0 ? v : 0;
      next = cur >= target ? null : cur + 1;
    } else {
      const done = v != null && v >= 1;
      next = done ? null : 1;
    }
    haptic(12);
    setDayPending((prev) => ({ ...prev, [habit.id]: next }));
    tapChain.current = tapChain.current.catch(() => undefined).then(async () => {
      try {
        await onSetHabitDay(habit.id, today, next);
        setDayPending((prev) => { if (prev[habit.id] !== next) return prev; const c = { ...prev }; delete c[habit.id]; return c; });
      } catch {
        setDayPending((prev) => { const c = { ...prev }; delete c[habit.id]; return c; });
      }
    });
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

  async function onImportFile(file: File) {
    if (importBusy) return;
    setImportBusy(true);
    setImportInfo(null);
    try {
      const buf = await file.arrayBuffer();
      const res = /\.zip$/i.test(file.name)
        ? await parseLoopZip(buf)
        : { habits: [], warnings: ['Bitte die ZIP-Datei aus Loop wählen (Habits.csv + Checkmarks.csv).'] };
      if (res.habits.length === 0) {
        setImportInfo(res.warnings[0] ?? 'Nichts gefunden.');
      } else {
        const out = await onImportHabits(res.habits);
        const parts = [
          out.habits > 0 ? `${out.habits} neu` : null,
          out.entries > 0 ? `${out.entries} Werte ergänzt` : null,
          out.removed > 0 ? `${out.removed} Auto-Haken entfernt` : null,
          out.goals > 0 ? `${out.goals} Ziel angelegt` : null,
        ].filter(Boolean);
        setImportInfo(
          parts.length > 0
            ? `Import: ${parts.join(' · ')}${res.warnings.length ? ' · ' + res.warnings.join(' · ') : ''}`
            : `Alles schon vorhanden${res.warnings.length ? ' · ' + res.warnings.join(' · ') : ''}`,
        );
      }
    } catch (err) {
      setImportInfo(`Import fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportBusy(false);
    }
  }

  function renderMenu(habit: Habit, v: number | null | undefined, done: boolean, skipped: boolean) {
    return (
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
                    void onUpdateHabit(habit.id, { archived: true });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs hover:bg-muted"
                >
                  <Pause className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Pausieren (Archiv)
                </button>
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
    );
  }

  function renderCard(habit: Habit, compact = false) {
    const st = statsById.get(habit.id)!;
    const entries = entriesFor(habit.id);
    const pv = pendingDayVal(habit, today);
    const v = pv !== undefined ? pv : st.valueToday;
    const done = pv !== undefined ? isDoneValue(habit, pv) : st.doneToday;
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
              'flex size-12 shrink-0 flex-col items-center justify-center rounded-full border-2 text-xs font-semibold transition-transform duration-75 active:scale-90',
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
                <span className="inline-flex items-center gap-1">
                  <span>
                    {st.weekCount}/{st.weekTarget} diese Woche
                  </span>
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    {Array.from({ length: st.weekTarget }, (_, i) => (
                      <span
                        key={i}
                        className={cn(
                          'size-1.5 rounded-full',
                          i < st.weekCount ? 'bg-primary' : 'border border-muted-foreground/50',
                        )}
                      />
                    ))}
                  </span>
                </span>
              ) : null}
            </div>
            {!compact ? (
              <div className="mt-1.5">
                <WeekDots habit={habit} entries={entries} today={today} weekStartsOn={weekStartsOn} />
              </div>
            ) : null}
          </div>

          {renderMenu(habit, v, done, skipped)}
        </div>
      </li>
    );
  }


  function renderSlimRow(habit: Habit) {
    const st = statsById.get(habit.id)!;
    const pv = pendingDayVal(habit, today);
    const v = pv !== undefined ? pv : st.valueToday;
    const done = pv !== undefined ? isDoneValue(habit, pv) : st.doneToday;
    const skipped = v === SKIP;
    const relapsed = v === RELAPSE;
    const target = Math.max(1, habit.target || 1);
    const dot = dotOf(habit.color);
    return (
      <li key={habit.id} className="flex min-h-12 items-center gap-2 border-b border-border/40 px-0.5 py-1 last:border-0">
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
            'flex size-9 shrink-0 items-center justify-center rounded-full border-2 text-[10px] font-semibold transition active:scale-95',
            done
              ? 'border-primary bg-primary text-primary-foreground'
              : skipped
                ? 'border-dashed border-muted-foreground/50 text-muted-foreground'
                : relapsed
                  ? 'border-destructive/60 bg-destructive/15 text-destructive'
                  : 'border-muted-foreground/35 text-muted-foreground hover:border-primary/70',
          )}
        >
          {habit.type === 'count' ? (
            done ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <span className="tabular-nums">
                {v && v > 0 ? v : 0}/{target}
              </span>
            )
          ) : done ? (
            <Check className="size-4" aria-hidden="true" />
          ) : relapsed ? (
            <span>R</span>
          ) : (
            <Plus className="size-3.5 opacity-60" aria-hidden="true" />
          )}
        </button>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className={cn('size-1.5 shrink-0 rounded-full', dot)} aria-hidden="true" />
          <span className={cn('truncate text-[13px]', done && 'text-muted-foreground')}>{habit.name}</span>
          {habit.calendarId ? <Users className="size-2.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
        </span>
        {st.weekTarget ? (
          <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums text-muted-foreground">
            <span className={cn(st.weekCount >= st.weekTarget && 'font-semibold text-primary')}>
              {st.weekCount}/{st.weekTarget}
            </span>
            <span className="inline-flex flex-col gap-[1px]" aria-hidden="true">
              {Array.from({ length: st.weekTarget }, (_, i) => (
                <span key={i} className={cn('size-1 rounded-full', i < st.weekCount ? 'bg-primary' : 'bg-muted-foreground/30')} />
              ))}
            </span>
          </span>
        ) : habit.type === 'count' && habit.unit ? (
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {v && v > 0 ? v : 0}/{target}
          </span>
        ) : habit.type === 'quit' ? (
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{st.streak}T</span>
        ) : null}
        {renderMenu(habit, v, done, skipped)}
      </li>
    );
  }

  function renderGoal(goal: Goal) {
    const p = goalProgress(goal, habits, habitLogs, accountId, today);
    const gShown = goalShown(goal);
    const linked = goal.linkedHabitId ? habits.find((h) => h.id === goal.linkedHabitId) : undefined;
    const metricHabit = goal.metricHabitId ? habits.find((h) => h.id === goal.metricHabitId) : undefined;
    const gDec = metricHabit ? decimalsOf(metricHabit) : 0;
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
                {p.metric ? fmtVal(gShown, gDec) : gShown} / {p.metric ? fmtVal(p.target, gDec) : p.target} {goal.unit || metricHabit?.unit || ''}
              </span>
              {metricHabit ? <span>verknüpft mit {metricHabit.name}</span> : linked ? <span>verknüpft mit {linked.name}</span> : null}
              {p.achieved ? (
                <span className="font-medium text-primary">Ziel erreicht 🎉</span>
              ) : p.onTrack !== null ? (
                <span className={p.onTrack ? 'text-primary' : 'text-amber-500'}>
                  {p.onTrack ? 'im Plan' : p.metric ? `im Rückstand (Soll ${fmtVal(p.expected, gDec)})` : `im Rückstand (Soll ${p.expected})`}
                </span>
              ) : goal.deadline ? (
                <span>bis {goal.deadline}</span>
              ) : null}
            </div>
            {p.metric && !p.achieved ? (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground tabular-nums">
                {p.remaining != null ? (
                  <span>{`noch ${fmtVal(p.remaining, gDec)} ${goal.unit || metricHabit?.unit || ''}`}</span>
                ) : null}
                {p.pace != null ? (
                  <span>
                    {`Tempo ${p.pace > 0 ? '+' : '−'}${fmtVal(Math.abs(p.pace), Math.min(2, Math.max(1, gDec)))} ${goal.unit || metricHabit?.unit || ''}/Wo`}
                  </span>
                ) : null}
                {p.forecast ? <span>{`Prognose ${fmtDateShort(p.forecast)}`}</span> : null}
              </div>
            ) : null}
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
                    onClick={() => bumpGoal(goal, -1)}
                    className={cn('flex size-9 items-center justify-center rounded-lg border transition-transform duration-75 active:scale-90', goalPending[goal.id] != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground hover:bg-muted')}
                  >
                    <Minus className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`${goal.title}: eins mehr`}
                    onClick={() => bumpGoal(goal, 1)}
                    className={cn('flex size-9 items-center justify-center rounded-lg border transition-transform duration-75 active:scale-90', goalPending[goal.id] != null ? 'border-primary/70 bg-primary/10 text-primary' : 'border-border/60 text-muted-foreground hover:bg-muted')}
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

  function renderWeek() {
    const weekStart = startOfWeekISO(addDays(today, weekOffset * 7), weekStartsOn);
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const names = weekStartsOn === 1 ? ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] : ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    const rows = [...weeklyHabits, ...dailyHabits, ...valueHabits];
    async function toggleCell(habit: Habit, iso: string) {
      const v = valueOn(entriesFor(habit.id), iso);
      if (isDoneValue(habit, v)) await changeValue(habit, iso, null);
      else await changeValue(habit, iso, habit.type === 'count' ? targetOf(habit) : 1);
    }
    async function commitCell() {
      if (!cellEdit) return;
      const { habitId, iso, text } = cellEdit;
      setCellEdit(null);
      const n = Number(text.trim().replace(',', '.'));
      if (!Number.isFinite(n) || text.trim() === '') return;
      await changeValue(habits.find((h) => h.id === habitId)!, iso, n);
    }
    return (
      <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60 p-2">
        <div className="min-w-[330px]">
          <div className="mb-2 flex items-center gap-2 px-1">
            <button
              type="button"
              aria-label="Woche zurück"
              onClick={() => setWeekOffset((o) => o - 1)}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </button>
            <div className="min-w-0 flex-1 text-center leading-tight">
              <div className="text-xs font-semibold tabular-nums">
                {weekOffset === 0 ? `Diese Woche · KW ${isoWeekNumber(weekStart)}` : `KW ${isoWeekNumber(weekStart)}`}
              </div>
              <div className="text-[10px] text-muted-foreground tabular-nums">{formatWeekRange(weekStart, days[6])}</div>
            </div>
            <button
              type="button"
              aria-label="Woche vor"
              disabled={weekOffset >= 0}
              onClick={() => setWeekOffset((o) => Math.min(0, o + 1))}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </button>
          </div>
          {weekOffset !== 0 ? (
            <div className="mb-1.5 flex justify-center">
              <button
                type="button"
                onClick={() => setWeekOffset(0)}
                className="rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[10px] font-medium text-primary"
              >
                Zurück zu dieser Woche
              </button>
            </div>
          ) : null}
          <div className="mb-1 flex items-center gap-1 px-1 text-[10px] text-muted-foreground">
            <span className={cn('shrink-0', compact ? 'w-[78px]' : 'w-[88px]')} />
            {names.map((d) => (
              <span key={d} className="flex-1 text-center">
                {d}
              </span>
            ))}
            <span className={cn('shrink-0 text-right', compact ? 'w-[36px]' : 'w-[42px]')}>Quote</span>
          </div>
          <ul className="space-y-1">
            {rows.map((habit) => {
              const entries = entriesFor(habit.id);
              const isVal = habit.type === 'value';
              const dec = decimalsOf(habit);
              const pastDays = days.filter((iso) => iso <= today);
              const viewDone = pastDays.filter((iso) => isDoneOn(habit, entries, iso)).length;
              const viewDue = pastDays.filter((iso) => isScheduledOn(habit, iso) && entries[iso] !== SKIP).length;
              const viewTarget = habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit' ? Math.max(1, Math.round(habit.schedule.times || 3)) : null;
              return (
                <li key={habit.id} className={cn('flex items-center gap-1 rounded-lg px-1 hover:bg-muted/30', compact ? 'py-0.5' : 'py-1')}>
                  <span className={cn('flex shrink-0 items-center gap-1 truncate text-[11px]', compact ? 'w-[78px]' : 'w-[88px]')}>
                    <span className={cn('size-1.5 shrink-0 rounded-full', dotOf(habit.color))} aria-hidden="true" />
                    <span className="truncate">{habit.name}</span>
                  </span>
                  {days.map((iso) => {
                    const future = iso > today;
                    const v = entries[iso];
                    if (isVal) {
                      const editing = cellEdit?.habitId === habit.id && cellEdit.iso === iso;
                      return (
                        <span key={iso} className="flex-1">
                          {editing ? (
                            <input
                              autoFocus
                              value={cellEdit.text}
                              onChange={(e) => setCellEdit({ habitId: habit.id, iso, text: e.target.value })}
                              onBlur={() => void commitCell()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                              inputMode="decimal"
                              aria-label={`${habit.name} ${iso}`}
                              className="h-7 w-full min-w-0 rounded border border-primary/60 bg-background px-0.5 text-center text-[10px] tabular-nums outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              disabled={future}
                              aria-label={`${habit.name} ${iso}${v != null ? ': ' + fmtVal(v, dec) : ''}`}
                              onClick={() => {
                                if (future) return;
                                setCellEdit({ habitId: habit.id, iso, text: v != null ? String(v).replace('.', ',') : '' });
                              }}
                              className={cn(
                                'h-7 w-full rounded text-[10px] tabular-nums transition-colors',
                                v != null ? 'bg-primary/15 font-medium text-primary' : 'text-muted-foreground/60 hover:bg-muted',
                                future && 'opacity-40',
                              )}
                            >
                              {v != null ? (dec === 0 ? String(v) : fmtVal(v, dec)) : '·'}
                            </button>
                          )}
                        </span>
                      );
                    }
                    const done = isDoneValue(habit, v);
                    const skipped = v === SKIP;
                    const relapsed = v === RELAPSE;
                    const off = !isScheduledOn(habit, iso);
                    return (
                      <span key={iso} className="flex-1">
                        <button
                          type="button"
                          disabled={future}
                          aria-label={`${habit.name} ${iso}`}
                          aria-pressed={done}
                          onClick={() => void toggleCell(habit, iso)}
                          className={cn(
                            cn('flex w-full items-center justify-center rounded text-[11px] transition-colors', compact ? 'h-6' : 'h-7'),
                            done && 'bg-primary text-primary-foreground',
                            skipped && 'border border-dashed border-muted-foreground/50 text-muted-foreground',
                            relapsed && 'bg-destructive/20 text-destructive',
                            !done && !skipped && !relapsed && off && 'text-muted-foreground/30',
                            !done && !skipped && !relapsed && !off && future && 'text-muted-foreground/30',
                            !done && !skipped && !relapsed && !off && !future && iso === today && 'border border-primary/40 text-muted-foreground',
                            !done && !skipped && !relapsed && !off && !future && iso < today && 'text-muted-foreground/50 hover:bg-muted',
                          )}
                        >
                          {done ? '✓' : skipped ? '·' : relapsed ? 'R' : off ? '' : future ? '' : iso === today ? '?' : '–'}
                        </button>
                      </span>
                    );
                  })}
                  <span className={cn('flex shrink-0 items-center justify-end gap-0.5 text-[10px] tabular-nums text-muted-foreground', compact ? 'w-[36px]' : 'w-[42px]')}>
                    {viewTarget ? (
                      <>
                        {viewDone}/{viewTarget}
                        <span className="inline-flex flex-col gap-[1px]">
                          {Array.from({ length: viewTarget }, (_, i) => (
                            <span key={i} className={cn('size-1 rounded-full', i < viewDone ? 'bg-primary' : 'bg-muted-foreground/30')} />
                          ))}
                        </span>
                      </>
                    ) : isVal ? (
                      <span className="text-[9px]">{viewDone}/7</span>
                    ) : (
                      <span className="text-[9px]">{viewDue > 0 ? Math.round((viewDone / viewDue) * 100) + '%' : '–'}</span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-1 px-1 text-[10px] text-muted-foreground">
            Zelle tippen: Haken/Wert setzen oder korrigieren (auch gestern). Messwerte als Zahl.
          </p>
        </div>
      </div>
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
              ['week', 'Woche', Table2],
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
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Dichte umschalten"
            title={compact ? 'Kompakt' : 'Komfort'}
            aria-pressed={compact}
            onClick={() => setCompact(!compact)}
            className={cn(
              'flex h-9 w-8 items-center justify-center rounded-lg border border-border/60 text-muted-foreground transition-colors hover:text-foreground',
              compact && 'bg-muted text-foreground',
            )}
          >
            <LayoutList className="size-3.5" aria-hidden="true" />
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label="Loop-Export Datei"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.currentTarget.value = '';
              if (f) void onImportFile(f);
            }}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-9 px-2 text-xs"
            disabled={importBusy}
            aria-label="Loop-Import"
            onClick={() => importRef.current?.click()}
          >
            <Upload className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{importBusy ? 'Importiert …' : 'Import'}</span>
          </Button>
          {mode === 'dashboard' ? (
            <Button variant="outline" size="sm" className="h-9 px-2 text-xs" onClick={() => { setGoalPrefill(null); setGoalDialog('new'); }}>
              <Target className="size-3.5" aria-hidden="true" />
              Ziel
            </Button>
          ) : null}
        </div>
      </div>
      {importInfo ? (
        <div className="rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground" role="status">
          {importInfo}
        </div>
      ) : null}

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
          {/* Statuszeile (kompakt) bzw. Hero (Komfort) */}
          {compact ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1 text-[11px] tabular-nums text-muted-foreground" data-testid="habit-summary">
              {allDone ? (
                <span className="font-medium text-primary">Perfect Day 🎉</span>
              ) : (
                <span className="font-medium text-foreground">
                  {k.todayDone}/{k.todayDue}
                </span>
              )}
              <span>Woche {Math.round(k.weekRatio * 100)}%</span>
              <span className="inline-flex items-center gap-1">
                <Flame className="size-3 text-orange-400" aria-hidden="true" />
                {k.bestStreak}
              </span>
              {k.todayDue > 0 && !allDone ? <span>noch {k.todayDue - k.todayDone} offen</span> : null}
              <span>{k.perfectDays} Perfect Days</span>
            </div>
          ) : (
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

          )}

          {valueHabits.length > 0 ? (
            <div className="space-y-2">
              <h3 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Messwerte</h3>
              <ul className="space-y-2" aria-label="Messwerte heute">
                {valueHabits.map((h) => (
                  <ValueCard
                    key={h.id}
                    habit={h}
                    entries={entriesFor(h.id)}
                    today={today}
                    goal={metricGoalFor(goals, h.id)}
                    onSet={onSetHabitDay}
                    onEdit={() => setHabitDialog(h)}
                    onUndo={(prev) => setUndo({ habitId: h.id, iso: today, prev, name: h.name })}
                    compact={compact}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex items-baseline justify-between px-1">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Jeden Tag</h3>
              <span className="text-[10px] tabular-nums text-muted-foreground">
                {todays.filter((h) => statsById.get(h.id)!.doneToday).length} / {todays.length}
              </span>
            </div>
            {todays.length > 0 ? (
              compact ? (
                <ul aria-label="Heute fällig">{todays.map((h) => renderSlimRow(h))}</ul>
              ) : (
                <ul className="space-y-2" aria-label="Heute fällig">
                  {todays.map((h) => renderCard(h))}
                </ul>
              )
            ) : (
              <p className="px-1 text-xs text-muted-foreground">Heute ist nichts fällig.</p>
            )}
            {others.length > 0 ? (
              <div className={cn('space-y-2', compact ? 'pt-0' : 'pt-1')}>
                <h3 className="px-1 text-[10px] uppercase tracking-wider text-muted-foreground">Nicht heute</h3>
                {compact ? (
                  <ul>{others.map((h) => renderSlimRow(h))}</ul>
                ) : (
                  <ul className="space-y-2">{others.map((h) => renderCard(h, true))}</ul>
                )}
              </div>
            ) : null}
          </div>

          {weeklyHabits.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between px-1">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Diese Woche</h3>
                <span className="text-[10px] tabular-nums text-muted-foreground">
                  {(() => {
                    const open = weeklyHabits.reduce((sum, h) => {
                      const st = statsById.get(h.id)!;
                      return sum + Math.max(0, (st.weekTarget ?? 0) - st.weekCount);
                    }, 0);
                    return open === 0 ? 'alles geschafft 🎉' : `noch ${open} offen`;
                  })()}
                </span>
              </div>
              {compact ? (
                <ul aria-label="Diese Woche">{weeklyHabits.map((h) => renderSlimRow(h))}</ul>
              ) : (
                <ul className="space-y-2" aria-label="Diese Woche">
                  {weeklyHabits.map((h) => renderCard(h, true))}
                </ul>
              )}
            </div>
          ) : null}

          {archivedHabits.length > 0 ? (
            <details className="rounded-2xl border border-border/60 bg-card/50 px-3 py-2">
              <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
                Pausiert ({archivedHabits.length})
              </summary>
              <ul className="mt-2 space-y-1.5">
                {archivedHabits.map((h) => (
                  <li key={h.id} className="flex items-center gap-2 text-xs">
                    <span className={cn('size-2 rounded-full opacity-50', dotOf(h.color))} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{h.name}</span>
                    <button
                      type="button"
                      onClick={() => void onUpdateHabit(h.id, { archived: false })}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-primary hover:bg-muted"
                    >
                      <Play className="size-3" aria-hidden="true" />
                      Fortsetzen
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : mode === 'week' ? (
        renderWeek()
      ) : (
        <>
          {/* KPI */}
          {compact ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums" data-testid="kpi-chips">
              <span className="rounded-full border border-border/60 bg-card/60 px-2 py-0.5">
                Heute <strong className="font-semibold">{k.todayDone}/{k.todayDue}</strong>
              </span>
              <span className="rounded-full border border-border/60 bg-card/60 px-2 py-0.5">
                Woche <strong className="font-semibold">{Math.round(k.weekRatio * 100)}%</strong>{' '}
                <span className={k.weekDelta >= 0 ? 'text-primary' : 'text-amber-500'}>
                  {k.weekDelta >= 0 ? '+' : ''}
                  {k.weekDelta}%
                </span>
              </span>
              <span className="rounded-full border border-border/60 bg-card/60 px-2 py-0.5">
                <Flame className="inline size-3 text-orange-400" aria-hidden="true" /> <strong className="font-semibold">{k.bestStreak}</strong>
              </span>
              <span className="rounded-full border border-border/60 bg-card/60 px-2 py-0.5">
                Perfect <strong className="font-semibold">{k.perfectDays}/{k.monthDays}</strong>
              </span>
            </div>
          ) : (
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

          )}

          {/* Messwerte */}
          {valueHabits.length > 0 ? (
            <section className="space-y-2">
              <h3 className="px-1 text-sm font-semibold">Messwerte</h3>
              <ul className="space-y-2" aria-label="Messwerte">
                {valueHabits.map((h) => {
                  const entries = entriesFor(h.id);
                  const vs = valueStats(h, entries, today);
                  const goal = metricGoalFor(goals, h.id);
                  const gp = goal ? goalProgress(goal, habits, habitLogs, accountId, today) : null;
                  const dec = decimalsOf(h);
                  const open = metricDetailId === h.id;
                  const good = vs.delta7 != null && (h.direction === 'up' ? vs.delta7 > 0 : vs.delta7 < 0);
                  return (
                    <li key={h.id} className="overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm">
                      <div className="flex items-center gap-2 px-3 py-2.5">
                        <span className={cn('size-2.5 shrink-0 rounded-full', dotOf(h.color))} aria-hidden="true" />
                        <button
                          type="button"
                          onClick={() => setMetricDetailId(open ? null : h.id)}
                          aria-expanded={open}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-1.5 truncate text-sm font-medium">
                              {h.name}
                              <span className="tabular-nums">
                                {fmtVal(vs.current, dec)} {h.unit}
                              </span>
                              {vs.delta7 != null ? (
                                <span className={cn('text-[11px] tabular-nums font-normal', good ? 'text-primary' : 'text-muted-foreground')}>
                                  {vs.delta7 > 0 ? '▲' : '▼'} {fmtVal(Math.abs(vs.delta7), dec)}
                                </span>
                              ) : null}
                            </span>
                            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground tabular-nums">
                              {vs.avg7 != null ? <span>7T {fmtVal(vs.avg7, dec)} {h.unit}</span> : <span>noch kein Eintrag</span>}
                              {goal ? (
                                <span>
                                  Ziel {fmtVal(goal.target, dec)} {goal.unit}
                                </span>
                              ) : (
                                <span>kein Ziel</span>
                              )}
                              {h.calendarId ? <Users className="size-3" aria-hidden="true" /> : null}
                            </span>
                            {goal && gp ? (
                              <span className="mt-1.5 flex items-center gap-2">
                                <span className="h-[4px] flex-1 overflow-hidden rounded-full bg-muted">
                                  <span className="block h-full rounded-full bg-primary" style={{ width: `${gp.pct}%` }} />
                                </span>
                                <span className="w-8 shrink-0 text-right text-[10px] font-semibold tabular-nums">{gp.pct}%</span>
                              </span>
                            ) : null}
                          </span>
                          <MiniSpark series={vs.series.slice(-21)} width={54} height={22} goal={goal?.target ?? null} />
                          <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden="true" />
                        </button>
                        {!goal ? (
                          <button
                            type="button"
                            aria-label={`Ziel setzen für ${h.name}`}
                            onClick={() => {
                              setGoalPrefill(h);
                              setGoalDialog('new');
                            }}
                            className="rounded-md p-1 text-primary hover:bg-muted"
                          >
                            <Target className="size-3.5" aria-hidden="true" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={`${h.name} bearbeiten`}
                          onClick={() => setHabitDialog(h)}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      {open ? (
                        <div className="space-y-2 border-t border-border/40 px-3 py-2.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-medium">
                              {fmtVal(vs.current, dec)} {h.unit}
                            </span>
                            <span className="text-muted-foreground tabular-nums">
                              {vs.series.some((x) => x.raw != null) ? `seit ${fmtDateShort(vs.startIso ?? today)}` : ''}
                            </span>
                          </div>
                          <MetricChart
                            series={(() => {
                              const first = vs.series.findIndex((x) => x.raw != null || x.ma7 != null);
                              return first > 0 ? vs.series.slice(first) : vs.series;
                            })()}
                            goal={goal?.target ?? null}
                            decimals={dec}
                          />
                          <p className="flex items-center gap-3 text-[10px] text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" /> 7T-Schnitt
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden="true" /> Rohwerte
                            </span>
                            {goal ? (
                              <span className="inline-flex items-center gap-1">
                                <span className="h-px w-3 border-t border-dashed border-[var(--cal-7)]" aria-hidden="true" /> Ziel
                              </span>
                            ) : null}
                          </p>
                          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] sm:grid-cols-3">
                            <div>
                              <dt className="text-muted-foreground">Δ seit Start</dt>
                              <dd className="tabular-nums font-medium">
                                {vs.deltaStart != null ? `${vs.deltaStart > 0 ? '+' : ''}${fmtVal(vs.deltaStart, dec)} ${h.unit}` : '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Δ 7 Tage</dt>
                              <dd className="tabular-nums font-medium">
                                {vs.delta7 != null ? `${vs.delta7 > 0 ? '+' : ''}${fmtVal(vs.delta7, dec)} ${h.unit}` : '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">7T-Schnitt</dt>
                              <dd className="tabular-nums font-medium">{vs.avg7 != null ? `${fmtVal(vs.avg7, dec)} ${h.unit}` : '—'}</dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Tempo</dt>
                              <dd className="inline-flex items-center gap-1 tabular-nums font-medium">
                                {vs.pace != null ? (
                                  <>
                                    {vs.pace < 0 ? <TrendingDown className="size-3 text-primary" aria-hidden="true" /> : <TrendingUp className="size-3 text-primary" aria-hidden="true" />}
                                    {vs.pace > 0 ? '+' : ''}
                                    {fmtVal(vs.pace, Math.min(2, Math.max(1, dec)))} {h.unit}/Wo
                                  </>
                                ) : (
                                  '—'
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Min / Max</dt>
                              <dd className="tabular-nums font-medium">
                                {vs.min != null && vs.max != null ? `${fmtVal(vs.min, dec)} – ${fmtVal(vs.max, dec)} ${h.unit}` : '—'}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Einträge 7T</dt>
                              <dd className="tabular-nums font-medium">{vs.count7}/7</dd>
                            </div>
                          </dl>
                          {goal && gp ? (
                            <div className="rounded-xl bg-muted/30 px-2.5 py-2 text-[11px]">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <Target className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                <span className="font-medium">
                                  Ziel {fmtVal(goal.target, dec)} {goal.unit}
                                </span>
                                <span className="text-muted-foreground tabular-nums">
                                  {`${gp.startValue != null ? `Start ${fmtVal(gp.startValue, dec)} · ` : ''}${gp.remaining != null ? `noch ${fmtVal(gp.remaining, dec)} ${h.unit}` : ''}`}
                                </span>
                                {gp.achieved ? (
                                  <span className="font-medium text-primary">Ziel erreicht 🎉</span>
                                ) : gp.onTrack !== null ? (
                                  <span className={gp.onTrack ? 'text-primary' : 'text-amber-500'}>
                                    {gp.onTrack ? 'im Plan' : `im Rückstand (Soll ${fmtVal(gp.expected, dec)})`}
                                  </span>
                                ) : null}
                              </div>
                              {gp.forecast && !gp.achieved ? (
                                <div className="mt-0.5 text-[10px] text-muted-foreground">
                                  {`Prognose: Ziel ca. ${fmtDateShort(gp.forecast)} bei ${fmtVal(Math.abs(gp.pace ?? 0), Math.min(2, Math.max(1, dec)))} ${h.unit}/Woche`}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {/* Heatmap gesamt */}
          <section className="rounded-2xl border border-border/60 bg-card/70 p-3 shadow-sm">
            <h3 className="mb-2 text-sm font-semibold">Letzte 12 Wochen</h3>
            <div className="overflow-x-auto pb-1">
              <HeatGrid cells={heat} cell={compact ? 10 : 12} />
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
              {habits.filter((h) => h.type !== 'value').map((h) => {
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
                onClick={() => { setGoalPrefill(null); setGoalDialog('new'); }}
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
          goal={habitDialog === 'new' ? null : metricGoalFor(goals, habitDialog.id) ?? null}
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
          prefillMetric={goalDialog === 'new' ? goalPrefill : null}
          onClose={() => {
            setGoalDialog(null);
            setGoalPrefill(null);
          }}
          onSave={async (draft) => {
            if (goalDialog === 'new') await onAddGoal(draft);
            else await onUpdateGoal(goalDialog.id, draft);
            setGoalDialog(null);
            setGoalPrefill(null);
          }}
        />
      ) : null}
    </div>
  );
}
