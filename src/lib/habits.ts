// Habit-/Goal-Logik: rein, testbar (Streaks, Quoten, Heatmap, Ziele, Vergleich).
import { addDays, diffDays, startOfWeekISO, weekdayOf } from './date';
import type { Goal, Habit, HabitLog } from './types';

export type Entries = Record<string, number>;
export const SKIP = -1;
export const RELAPSE = -2;

export function isoOfDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function monthKeyOf(iso: string): string {
  return iso.slice(0, 7);
}

export function isScheduledOn(habit: Habit, iso: string): boolean {
  if (habit.type === 'quit' || habit.type === 'value') return true;
  if (habit.schedule.type === 'daily') return true;
  if (habit.schedule.type === 'weekdays') return (habit.schedule.days ?? [1, 2, 3, 4, 5]).includes(weekdayOf(iso));
  return true; // timesPerWeek: jeder Tag darf zählen
}

export function targetOf(habit: Habit): number {
  return Math.max(1, Math.round(habit.target || 1));
}

export function isDoneValue(habit: Habit, value: number | undefined | null): boolean {
  if (value == null || value < 0) return false;
  if (habit.type === 'value') return Number.isFinite(value);
  if (habit.type === 'count') return value >= targetOf(habit);
  return value >= 1;
}

/** Wert eines Tages aus allen Monatslogs eines Nutzers. */
export function entriesOf(logs: HabitLog[], habitId: string, account?: string): Entries {
  const out: Entries = {};
  for (const log of logs) {
    if (log.habitId !== habitId) continue;
    if (account !== undefined && log.account !== account) continue;
    Object.assign(out, log.entries);
  }
  return out;
}

export function valueOn(entries: Entries, iso: string): number | undefined {
  return entries[iso];
}

export function isDoneOn(habit: Habit, entries: Entries, iso: string): boolean {
  return isDoneValue(habit, entries[iso]);
}

export function monthEntries(logs: HabitLog[], habitId: string, month: string, account: string): Entries {
  const log = logs.find((l) => l.habitId === habitId && l.month === month && l.account === account);
  return log ? { ...log.entries } : {};
}

function habitStart(habit: Habit, entries: Entries): string {
  const created = isoOfDate(new Date(habit.createdAt || Date.now()));
  const keys = Object.keys(entries).filter((k) => isDoneValue(habit, entries[k]) || entries[k] === SKIP || entries[k] === RELAPSE);
  keys.sort();
  const earliest = keys[0];
  // Nie vor der Erstellung des Habits zählen (sonst „Lücken" vor 0 Uhr).
  if (!earliest) return created;
  return earliest < created ? earliest : created;
}

/**
 * Aktuelle & beste Streak. Geplante Tage zählen; Skip ist neutral; für
 * timesPerWeek zählen Wochen mit >= times Erfüllungen.
 */
export function streakOf(habit: Habit, entries: Entries, today: string): { current: number; best: number } {
  const start = habitStart(habit, entries);
  if (start > today) return { current: 0, best: 0 };

  if (habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit') {
    const times = Math.max(1, Math.round(habit.schedule.times || 3));
    const weeks: { startIso: string; count: number; current: boolean }[] = [];
    let w = startOfWeekISO(start, 1);
    const curWeek = startOfWeekISO(today, 1);
    while (w <= curWeek) {
      let count = 0;
      for (let i = 0; i < 7; i += 1) {
        const d = addDays(w, i);
        if (d > today) break;
        if (isDoneValue(habit, entries[d])) count += 1;
      }
      weeks.push({ startIso: w, count, current: w === curWeek });
      w = addDays(w, 7);
    }
    let best = 0;
    let run = 0;
    for (const wk of weeks) {
      if (wk.count >= times) {
        run += 1;
        best = Math.max(best, run);
      } else if (!wk.current) {
        run = 0;
      }
    }
    let current = 0;
    for (let i = weeks.length - 1; i >= 0; i -= 1) {
      const wk = weeks[i];
      if (wk.count >= times) current += 1;
      else if (wk.current) continue; // laufende Woche noch offen
      else break;
    }
    return { current, best: Math.max(best, current) };
  }

  let best = 0;
  let run = 0;
  let d = start;
  while (d <= today) {
    if (isScheduledOn(habit, d)) {
      const v = entries[d];
      if (v === SKIP) {
        // neutral: zählt weder als Erfolg noch als Lücke
      } else if (isDoneValue(habit, v)) {
        run += 1;
        best = Math.max(best, run);
      } else {
        run = 0;
      }
    }
    d = addDays(d, 1);
  }
  // Aktuelle Serie: von heute rückwärts; ein heute noch offener Tag bricht nicht.
  let current = 0;
  d = today;
  while (d >= start) {
    if (isScheduledOn(habit, d)) {
      const v = entries[d];
      if (v === SKIP) {
        // neutral
      } else if (isDoneValue(habit, v)) {
        current += 1;
      } else if (d === today) {
        // Tag läuft noch
      } else {
        break;
      }
    }
    d = addDays(d, -1);
  }
  return { current, best: Math.max(best, current) };
}

interface WindowStats {
  done: number;
  due: number;
  ratio: number;
}

/** Erfüllungsquote über [from..to]: geplante Tage (ohne Skip) bzw. Wochenziel. */
export function completion(habit: Habit, entries: Entries, from: string, to: string): WindowStats {
  if (from > to) return { done: 0, due: 0, ratio: 0 };
  if (habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit') {
    const times = Math.max(1, Math.round(habit.schedule.times || 3));
    let w = startOfWeekISO(from, 1);
    const endWeek = startOfWeekISO(to, 1);
    let sum = 0;
    let weeks = 0;
    while (w <= endWeek) {
      let count = 0;
      for (let i = 0; i < 7; i += 1) {
        const d = addDays(w, i);
        if (d < from || d > to) continue;
        if (isDoneValue(habit, entries[d])) count += 1;
      }
      sum += Math.min(1, count / times);
      weeks += 1;
      w = addDays(w, 7);
    }
    return { done: Math.round(sum * times), due: weeks * times, ratio: weeks ? sum / weeks : 0 };
  }
  let done = 0;
  let due = 0;
  let d = from;
  while (d <= to) {
    if (isScheduledOn(habit, d) && entries[d] !== SKIP) {
      due += 1;
      if (isDoneValue(habit, entries[d])) done += 1;
    }
    d = addDays(d, 1);
  }
  return { done, due, ratio: due ? done / due : 0 };
}

/** Stärke 0–100 (EMA, Loop-Vorbild): jeder Tag zieht Richtung 1 oder 0. */
export function strengthOf(habit: Habit, entries: Entries, today: string): number {
  const start = habitStart(habit, entries);
  if (start > today) return 0;
  if (habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit') {
    const times = Math.max(1, Math.round(habit.schedule.times || 3));
    const alpha = 0.2;
    let s = 0;
    let w = startOfWeekISO(start, 1);
    const curWeek = startOfWeekISO(today, 1);
    while (w <= curWeek) {
      let count = 0;
      for (let i = 0; i < 7; i += 1) {
        const d = addDays(w, i);
        if (d > today) break;
        if (isDoneValue(habit, entries[d])) count += 1;
      }
      s += alpha * (Math.min(1, count / times) - s);
      w = addDays(w, 7);
    }
    return Math.round(s * 100);
  }
  const alpha = 0.08;
  let s = 0;
  let d = start;
  while (d <= today) {
    if (isScheduledOn(habit, d) && entries[d] !== SKIP) {
      s += alpha * ((isDoneValue(habit, entries[d]) ? 1 : 0) - s);
    }
    d = addDays(d, 1);
  }
  return Math.round(s * 100);
}

export interface HabitStats {
  valueToday: number | null;
  doneToday: boolean;
  dueToday: boolean;
  streak: number;
  best: number;
  rate7: number;
  rate30: number;
  strength: number;
  weekCount: number;
  weekTarget: number | null;
}

export function habitStats(habit: Habit, entries: Entries, today: string): HabitStats {
  const weekStart = startOfWeekISO(today, 1);
  const st = streakOf(habit, entries, today);
  const r7 = completion(habit, entries, addDays(today, -6), today);
  const r30 = completion(habit, entries, addDays(today, -29), today);
  const v = entries[today];
  const doneToday = isDoneValue(habit, v);
  const weekTarget = habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit' ? Math.max(1, Math.round(habit.schedule.times || 3)) : null;
  let weekCount = 0;
  for (let i = 0; i < 7; i += 1) {
    const d = addDays(weekStart, i);
    if (d > today) break;
    if (isDoneValue(habit, entries[d])) weekCount += 1;
  }
  const dueToday =
    habit.type === 'quit'
      ? !isDoneValue(habit, v) && v !== SKIP
      : weekTarget !== null
        ? !doneToday && weekCount < weekTarget
        : isScheduledOn(habit, today) && !doneToday && v !== SKIP;
  return {
    valueToday: v ?? null,
    doneToday,
    dueToday,
    streak: st.current,
    best: st.best,
    rate7: r7.ratio,
    rate30: r30.ratio,
    strength: strengthOf(habit, entries, today),
    weekCount,
    weekTarget,
  };
}

/** 7 Tage der Woche (weekStartsOn) mit Zustand für die Heute-Karten. */
export function weekStrip(habit: Habit, entries: Entries, today: string, weekStartsOn: 0 | 1 = 1): { iso: string; state: 'done' | 'skip' | 'miss' | 'planned' | 'future' | 'off' }[] {
  const start = startOfWeekISO(today, weekStartsOn);
  const out: { iso: string; state: 'done' | 'skip' | 'miss' | 'planned' | 'future' | 'off' }[] = [];
  for (let i = 0; i < 7; i += 1) {
    const iso = addDays(start, i);
    if (iso > today) out.push({ iso, state: 'future' });
    else if (!isScheduledOn(habit, iso)) out.push({ iso, state: 'off' });
    else if (entries[iso] === SKIP) out.push({ iso, state: 'skip' });
    else if (isDoneOn(habit, entries, iso)) out.push({ iso, state: 'done' });
    else if (iso === today) out.push({ iso, state: 'planned' });
    else out.push({ iso, state: 'miss' });
  }
  return out;
}

export interface HeatDay {
  iso: string;
  done: number;
  due: number;
  ratio: number;
  future: boolean;
}

/** Kalender-Heatmap: weeks Spalten à 7 Tage (oben weekStartsOn). */
export function heatmap(
  habits: Habit[],
  entriesFor: (habitId: string) => Entries,
  today: string,
  weeks = 12,
  weekStartsOn: 0 | 1 = 1,
): HeatDay[] {
  const start = startOfWeekISO(addDays(today, -7 * (weeks - 1)), weekStartsOn);
  const out: HeatDay[] = [];
  for (let i = 0; i < weeks * 7; i += 1) {
    const iso = addDays(start, i);
    if (iso > today) {
      out.push({ iso, done: 0, due: 0, ratio: 0, future: true });
      continue;
    }
    let done = 0;
    let due = 0;
    for (const h of habits) {
      if (h.archived || h.type === 'value' || h.type === 'quit') continue;
      const entries = entriesFor(h.id);
      if (h.schedule.type === 'timesPerWeek') {
        // Wochen-Habits: nur erfüllte Tage färben (Resttage sind kein „versäumt“).
        if (isDoneOn(h, entries, iso)) {
          due += 1;
          done += 1;
        }
        continue;
      }
      if (!isScheduledOn(h, iso) || entries[iso] === SKIP) continue;
      due += 1;
      if (isDoneOn(h, entries, iso)) done += 1;
    }
    out.push({ iso, done, due, ratio: due ? done / due : 0, future: false });
  }
  return out;
}

/** Wochentags-Muster (0=So..6=Sa) über die letzten N Wochen. */
export function weekdayRates(habits: Habit[], entriesFor: (habitId: string) => Entries, today: string, weeks = 8): { dow: number; done: number; due: number; pct: number }[] {
  const from = addDays(today, -(weeks * 7 - 1));
  const sums = Array.from({ length: 7 }, () => ({ done: 0, due: 0 }));
  for (const h of habits) {
    if (h.archived || h.schedule.type === 'timesPerWeek' || h.type === 'quit' || h.type === 'value') continue;
    const entries = entriesFor(h.id);
    let d = from;
    while (d <= today) {
      if (isScheduledOn(h, d) && entries[d] !== SKIP) {
        const w = weekdayOf(d);
        sums[w].due += 1;
        if (isDoneOn(h, entries, d)) sums[w].done += 1;
      }
      d = addDays(d, 1);
    }
  }
  return sums.map((s, dow) => ({ dow, ...s, pct: s.due ? Math.round((s.done / s.due) * 100) : 0 }));
}

export interface Kpis {
  todayDone: number;
  todayDue: number;
  weekRatio: number;
  prevWeekRatio: number;
  weekDelta: number;
  bestStreak: number;
  perfectDays: number;
  monthDays: number;
}

export function kpis(
  habits: Habit[],
  entriesFor: (habitId: string) => Entries,
  today: string,
  weekStartsOn: 0 | 1 = 1,
): Kpis {
  const active = habits.filter((h) => !h.archived && h.type !== 'value');
  let todayDone = 0;
  let todayDue = 0;
  let bestStreak = 0;
  for (const h of active) {
    const entries = entriesFor(h.id);
    const st = habitStats(h, entries, today);
    if (st.dueToday || st.doneToday) todayDue += 1;
    if (st.doneToday) todayDone += 1;
    bestStreak = Math.max(bestStreak, st.best);
  }
  const ws = startOfWeekISO(today, weekStartsOn);
  const weekEnd = addDays(ws, 6);
  const prevStart = addDays(ws, -7);
  const prevEnd = addDays(ws, -1);
  const cur = { done: 0, due: 0 };
  const prev = { done: 0, due: 0 };
  for (const h of active) {
    const entries = entriesFor(h.id);
    const c = completion(h, entries, ws, weekEnd < today ? weekEnd : today);
    const p = completion(h, entries, prevStart, prevEnd);
    cur.done += c.done;
    cur.due += c.due;
    prev.done += p.done;
    prev.due += p.due;
  }
  const weekRatio = cur.due ? cur.done / cur.due : 0;
  const prevWeekRatio = prev.due ? prev.done / prev.due : 0;

  // Perfect Days im laufenden Monat
  const monthStart = `${today.slice(0, 7)}-01`;
  let perfectDays = 0;
  let monthDays = 0;
  let d = monthStart;
  while (d <= today) {
    monthDays += 1;
    let due = 0;
    let ok = true;
    for (const h of active) {
      if (h.type === 'quit' || h.type === 'value' || h.schedule.type === 'timesPerWeek') continue;
      const entries = entriesFor(h.id);
      if (!isScheduledOn(h, d) || entries[d] === SKIP) continue;
      due += 1;
      if (!isDoneOn(h, entries, d)) ok = false;
    }
    if (due > 0 && ok) perfectDays += 1;
    d = addDays(d, 1);
  }
  return {
    todayDone,
    todayDue,
    weekRatio,
    prevWeekRatio,
    weekDelta: Math.round((weekRatio - prevWeekRatio) * 100),
    bestStreak,
    perfectDays,
    monthDays,
  };
}

export type DayState = 'done' | 'partial' | 'skip' | 'relapse' | 'miss' | 'none';

export function dayState(habit: Habit, entries: Entries, iso: string): DayState {
  const v = entries[iso];
  if (v === SKIP) return 'skip';
  if (v === RELAPSE) return 'relapse';
  if (isDoneValue(habit, v)) return 'done';
  if (v != null && v > 0 && habit.type === 'count') return 'partial';
  if (iso > isoOfDate(new Date())) return 'none';
  return isScheduledOn(habit, iso) ? 'miss' : 'none';
}

export interface MemberCompare {
  account: string;
  done7: number;
  done30: number;
  streak: number;
  rate7: number;
}

/** Vergleich pro Mitglied (aus Log-Zeilen mit account) für ein geteiltes Habit. */
export function compareMembers(habit: Habit, logs: HabitLog[], today: string): MemberCompare[] {
  const accounts = new Set<string>();
  for (const l of logs) if (l.habitId === habit.id && l.account) accounts.add(l.account);
  const out: MemberCompare[] = [];
  for (const account of accounts) {
    const entries = entriesOf(logs, habit.id, account);
    const st = habitStats(habit, entries, today);
    const w7 = completion(habit, entries, addDays(today, -6), today);
    const w30 = completion(habit, entries, addDays(today, -29), today);
    out.push({ account, done7: w7.done, done30: w30.done, streak: st.streak, rate7: w7.ratio });
  }
  return out.sort((a, b) => b.rate7 - a.rate7 || b.streak - a.streak);
}


/* ----------------------------------------------------------- Messwerte (Wert) */

export function decimalsOf(habit: Habit): number {
  const d = habit.decimals != null ? habit.decimals : habit.step && habit.step < 1 ? 1 : 0;
  return Math.max(0, Math.min(3, Math.round(d)));
}

export function stepOf(habit: Habit): number {
  const st = habit.step != null && habit.step > 0 ? habit.step : 1;
  return st;
}

export function roundTo(value: number, decimals: number): number {
  const f = 10 ** Math.max(0, decimals);
  return Math.round(value * f) / f;
}

export interface ValuePoint {
  iso: string;
  value: number;
}

export interface ValueStats {
  current: number | null;
  currentIso: string | null;
  start: number | null;
  startIso: string | null;
  deltaStart: number | null;
  avg7: number | null;
  delta7: number | null;
  pace: number | null;
  min: number | null;
  max: number | null;
  count7: number;
  series: { iso: string; raw: number | null; ma7: number | null }[];
  points: ValuePoint[];
}

export function rawPoints(entries: Entries, upTo?: string): ValuePoint[] {
  const out: ValuePoint[] = [];
  for (const [iso, v] of Object.entries(entries)) {
    if (!Number.isFinite(v) || v < 0) continue;
    if (upTo && iso > upTo) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
    out.push({ iso, value: v });
  }
  out.sort((a, b) => a.iso.localeCompare(b.iso));
  return out;
}

function mean(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/** Messwert-Statistik: aktuell, 7T-Schnitt, Δ, Tempo (Regression, kg/Woche) + Serie. */
export function valueStats(habit: Habit, entries: Entries, today: string, days = 84): ValueStats {
  const points = rawPoints(entries, today);
  const currentPoint = points.length ? points[points.length - 1] : null;
  const current = currentPoint ? currentPoint.value : null;
  const first = points.length ? points[0] : null;
  const inRange = (from: string, to: string) => points.filter((p) => p.iso >= from && p.iso <= to).map((p) => p.value);
  const avg7Raw = mean(inRange(addDays(today, -6), today));
  const prev7Raw = mean(inRange(addDays(today, -13), addDays(today, -7)));
  const avg7 = avg7Raw != null ? roundTo(avg7Raw, 3) : null;
  const delta7 = current != null && prev7Raw != null ? roundTo(current - prev7Raw, 3) : null;
  // Tempo: lineare Regression über die letzten 28 Tage (x = Tage seit erstem Punkt, y = Wert)
  const recent = points.filter((p) => p.iso >= addDays(today, -27));
  let pace: number | null = null;
  if (recent.length >= 3) {
    const t0 = recent[0].iso;
    const xs = recent.map((p) => diffDays(t0, p.iso));
    const ys = recent.map((p) => p.value);
    const mx = mean(xs)!;
    const my = mean(ys)!;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i += 1) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) ** 2;
    }
    if (den > 0) pace = roundTo((num / den) * 7, 3);
  }
  const series: { iso: string; raw: number | null; ma7: number | null }[] = [];
  const rawMap = new Map(points.map((p) => [p.iso, p.value]));
  for (let i = days - 1; i >= 0; i -= 1) {
    const iso = addDays(today, -i);
    const m = mean(inRange(addDays(iso, -6), iso));
    series.push({ iso, raw: rawMap.get(iso) ?? null, ma7: m != null ? roundTo(m, 2) : null });
  }
  return {
    current,
    currentIso: currentPoint ? currentPoint.iso : null,
    start: first ? first.value : null,
    startIso: first ? first.iso : null,
    deltaStart: current != null && first ? roundTo(current - first.value, 3) : null,
    avg7,
    delta7,
    pace,
    min: points.length ? Math.min(...points.map((p) => p.value)) : null,
    max: points.length ? Math.max(...points.map((p) => p.value)) : null,
    count7: points.filter((p) => p.iso >= addDays(today, -6)).length,
    series,
    points,
  };
}

/** Prognose-Datum: Ziel in X Wochen beim aktuellen Tempo (nur wenn Richtung passt). */
export function forecastDate(target: number, current: number, direction: 'up' | 'down', pace: number | null, today: string): string | null {
  if (pace == null || pace === 0) return null;
  const remaining = direction === 'down' ? current - target : target - current;
  if (remaining <= 0) return null;
  const good = direction === 'down' ? pace < 0 : pace > 0;
  if (!good) return null;
  const weeks = remaining / Math.abs(pace);
  if (weeks > 104) return null;
  return addDays(today, Math.ceil(weeks * 7));
}

/** Ziel, das an einem Messwert hängt. */
export function metricGoalFor(goals: Goal[], habitId: string): Goal | undefined {
  return goals.find((g) => g.metricHabitId === habitId);
}


export interface GoalProgress {
  current: number;
  target: number;
  pct: number;
  onTrack: boolean | null;
  expected: number | null;
  milestonesDone: number;
  milestonesTotal: number;
  /** true = Fortschritt kommt aus Habit-Logs automatisch. */
  auto: boolean;
  achieved: boolean;
  /** true = Fortschritt aus einem Messwert (type=value). */
  metric: boolean;
  direction: 'up' | 'down';
  startValue: number | null;
  remaining: number | null;
  pace: number | null;
  forecast: string | null;
}

export function goalProgress(goal: Goal, habits: Habit[], logs: HabitLog[], accountId: string, today: string): GoalProgress {
  const habit = goal.linkedHabitId ? habits.find((h) => h.id === goal.linkedHabitId) : undefined;
  let current = 0;
  let target = Math.max(0, goal.target || 0);
  let auto: boolean;
  const metricHabit = goal.metricHabitId ? habits.find((h) => h.id === goal.metricHabitId) : undefined;
  if (metricHabit) {
    const entries = entriesOf(logs, metricHabit.id, accountId);
    const vs = valueStats(metricHabit, entries, today);
    const cur = vs.current ?? 0;
    const startValue = goal.startValue ?? vs.start ?? cur;
    const direction: 'up' | 'down' = goal.direction ?? (target < startValue ? 'down' : 'up');
    const denom = direction === 'down' ? startValue - target : target - startValue;
    let pct = 0;
    if (denom > 0) {
      const raw = direction === 'down' ? (startValue - cur) / denom : (cur - startValue) / denom;
      pct = Math.max(0, Math.min(100, Math.round(raw * 100)));
    } else if (vs.current != null && (direction === 'down' ? cur <= target : cur >= target)) {
      pct = 100;
    }
    const achieved = vs.current != null && (direction === 'down' ? cur <= target : cur >= target);
    const remaining = vs.current == null ? null : Math.max(0, direction === 'down' ? cur - target : target - cur);
    let expected: number | null = null;
    let onTrack: boolean | null = null;
    if (goal.start && goal.deadline) {
      const total = diffDays(goal.start, goal.deadline) + 1;
      if (total > 0) {
        const elapsed = Math.min(total, Math.max(0, diffDays(goal.start, today) + 1));
        expected = startValue + ((target - startValue) * elapsed) / total;
        onTrack = achieved || (direction === 'down' ? cur <= expected : cur >= expected);
      }
    }
    return {
      current: vs.current ?? 0,
      target,
      pct,
      onTrack,
      expected,
      milestonesDone: goal.milestones.filter((m) => m.done).length,
      milestonesTotal: goal.milestones.length,
      auto: true,
      achieved,
      metric: true,
      direction,
      startValue,
      remaining,
      pace: vs.pace,
      forecast: achieved ? null : forecastDate(target, cur, direction, vs.pace, today),
    };
  }
  if (habit) {
    auto = true;
    const entries = entriesOf(logs, habit.id, accountId);
    const startIso = goal.start || isoOfDate(new Date(goal.createdAt || Date.now()));
    const endIso = goal.deadline && goal.deadline < today ? goal.deadline : today;
    let d = startIso;
    while (d <= endIso) {
      if (isDoneOn(habit, entries, d)) current += 1;
      d = addDays(d, 1);
    }
  } else if (goal.milestones.length > 0) {
    auto = true;
    const done = goal.milestones.filter((m) => m.done).length;
    if (target <= 0) target = goal.milestones.length;
    current = done;
  } else {
    auto = false;
    current = Math.max(0, goal.current || 0);
  }
  const pct = target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 0;
  let expected: number | null = null;
  let onTrack: boolean | null = null;
  if (goal.start && goal.deadline) {
    const total = diffDays(goal.start, goal.deadline) + 1;
    if (total > 0 && target > 0) {
      const elapsed = Math.min(total, Math.max(0, diffDays(goal.start, today) + 1));
      expected = Math.round((target * elapsed) / total);
      onTrack = current >= expected;
    }
  }
  return {
    current,
    target,
    pct,
    onTrack,
    expected,
    milestonesDone: goal.milestones.filter((m) => m.done).length,
    milestonesTotal: goal.milestones.length,
    auto,
    achieved: target > 0 && current >= target,
    metric: false,
    direction: 'up',
    startValue: null,
    remaining: target > 0 ? Math.max(0, target - current) : null,
    pace: null,
    forecast: null,
  };
}

export interface CompareMemberBoard {
  account: string;
  /** Aktuelle Stärke (0–100). */
  strength: number;
  /** Stärke-Serie fürs Overlay (gleiche Skala, jeder 2. Tag). */
  series: { iso: string; value: number }[];
  week: { iso: string; state: 'done' | 'skip' | 'miss' | 'planned' | 'future' | 'off' }[];
  doneWeek: number;
  goalWeek: number;
  streak: number;
  rate7: number;
  rate30: number;
}

export interface CompareBoard {
  members: CompareMemberBoard[];
  togetherDone: number;
  togetherGoal: number;
  /** Tage dieser Woche (bis heute), an denen alle Mitglieder erfüllt haben. */
  bothDays: number;
  /** Tage in Folge (bis heute/gestern), an denen alle dran waren. */
  pairStreak: number;
}

/** Vergleichs-Board: Serie, Wochen-Duell und Gemeinsam-Ziel pro Mitglied. */
export function compareBoard(
  habit: Habit,
  logs: HabitLog[],
  accountId: string,
  today: string,
  weekStartsOn: 0 | 1 = 1,
  days = 56,
  step = 2,
): CompareBoard {
  const accounts = new Set<string>();
  if (accountId) accounts.add(accountId);
  for (const l of logs) if (l.habitId === habit.id && l.account && l.account !== accountId) accounts.add(l.account);
  const ws = startOfWeekISO(today, weekStartsOn);

  const members: CompareMemberBoard[] = [...accounts].map((account) => {
    const entries = entriesOf(logs, habit.id, account);
    const st = habitStats(habit, entries, today);
    const series: { iso: string; value: number }[] = [];
    for (let i = 0; i <= days; i += step) {
      const iso = addDays(today, -(days - i));
      series.push({ iso, value: strengthOf(habit, entries, iso) });
    }
    // Wochenziel: geplante Tage der Woche (bzw. timesPerWeek); bis heute erfüllt.
    let doneWeek = 0;
    let goalWeek = 0;
    if (habit.schedule.type === 'timesPerWeek' && habit.type !== 'quit') {
      goalWeek = Math.max(1, Math.round(habit.schedule.times || 3));
      doneWeek = Math.min(goalWeek, st.weekCount);
    } else {
      for (let i = 0; i < 7; i += 1) {
        const iso = addDays(ws, i);
        if (!isScheduledOn(habit, iso) || entries[iso] === SKIP) continue;
        goalWeek += 1;
        if (iso <= today && isDoneValue(habit, entries[iso])) doneWeek += 1;
      }
    }
    return {
      account,
      strength: st.strength,
      series,
      week: weekStrip(habit, entries, today, weekStartsOn),
      doneWeek,
      goalWeek,
      streak: st.streak,
      rate7: st.rate7,
      rate30: st.rate30,
    };
  });

  // Ich zuerst, dann nach Stärke absteigend.
  members.sort((a, b) => Number(b.account === accountId) - Number(a.account === accountId) || b.strength - a.strength || b.streak - a.streak);

  const hasPair = members.length >= 2;
  const isAllDone = (iso: string): boolean => {
    if (!hasPair) return false;
    let skipped = false;
    for (const m of members) {
      const v = entriesOf(logs, habit.id, m.account)[iso];
      if (v === SKIP) {
        skipped = true;
        continue;
      }
      if (!isDoneValue(habit, v)) return false;
    }
    return !skipped;
  };
  const isAnySkip = (iso: string): boolean => members.some((m) => entriesOf(logs, habit.id, m.account)[iso] === SKIP);

  let bothDays = 0;
  for (let d = ws; d <= today; d = addDays(d, 1)) {
    if (isAllDone(d)) bothDays += 1;
  }
  let pairStreak = 0;
  if (hasPair) {
    const earliest = members.reduce((min, m) => {
      const e = Object.keys(entriesOf(logs, habit.id, m.account)).filter((k) => k <= today).sort()[0];
      return e && e < min ? e : min;
    }, today);
    let d = today;
    let guard = 0;
    while (d >= earliest && guard < 400) {
      guard += 1;
      if (isAnySkip(d)) {
        // neutral
      } else if (isAllDone(d)) {
        pairStreak += 1;
      } else if (d !== today) {
        break;
      }
      d = addDays(d, -1);
    }
  }

  return {
    members,
    togetherDone: members.reduce((sum, m) => sum + m.doneWeek, 0),
    togetherGoal: members.reduce((sum, m) => sum + m.goalWeek, 0),
    bothDays,
    pairStreak,
  };
}

export function scheduleLabel(habit: Habit): string {
  if (habit.schedule.type === 'daily' || habit.type === 'quit') return 'Täglich';
  if (habit.schedule.type === 'weekdays') {
    const days = (habit.schedule.days ?? [1, 2, 3, 4, 5]).slice().sort();
    if (days.join(',') === '1,2,3,4,5') return 'Mo–Fr';
    const names = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    return days.map((d) => names[d]).join(' ');
  }
  return `${habit.schedule.times ?? 3}× pro Woche`;
}

/** Wählbare Farben (Palette-Schlüssel wie Kalender). */
export const HABIT_COLORS = ['gruen', 'blau', 'tuerkis', 'orange', 'rot', 'lila', 'gelb', 'oliv', 'anthrazit'];
