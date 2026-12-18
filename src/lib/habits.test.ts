import { describe, it, expect } from 'vitest';
import type { Goal, Habit, HabitLog } from './types';
import {
  SKIP, RELAPSE, completion, dayState, entriesOf, goalProgress, heatmap, habitStats,
  isScheduledOn, kpis, streakOf, weekdayRates, weekStrip, compareMembers, compareBoard, scheduleLabel, valueStats, forecastDate,
} from './habits';

function habit(over: Partial<Habit> = {}): Habit {
  return {
    id: 'h1', name: 'Sport', question: '', type: 'yes', target: 1, unit: '', color: 'gruen',
    schedule: { type: 'daily' }, why: '', createdAt: Date.UTC(2026, 11, 1), updatedAt: 0, position: 0,
    archived: false, calendarId: null, createdBy: 'acc1', ...over,
  };
}

function log(habitId: string, account: string, entries: Record<string, number>): HabitLog {
  return { id: `${habitId}:${account}:m`, habitId, month: '2026-12', account, entries, updatedAt: 0 };
}

const today = '2026-12-18';

describe('habits: schedule + streak', () => {
  it('daily: Streak, Best, Skip und heute-offen', () => {
    const entries = { '2026-12-14': 1, '2026-12-15': SKIP, '2026-12-16': 1, '2026-12-17': 1 };
    expect(streakOf(habit(), entries, today)).toEqual({ current: 3, best: 3 });
    expect(streakOf(habit(), { ...entries, '2026-12-18': 1 }, today)).toEqual({ current: 4, best: 4 });
    // verpasster Tag bricht, ältere Serie bleibt als best
    const e2 = { '2026-12-10': 1, '2026-12-11': 1, '2026-12-12': 1, '2026-12-17': 1 };
    expect(streakOf(habit(), e2, today)).toEqual({ current: 1, best: 3 });
  });
  it('Wochentage: nur geplante Tage zählen', () => {
    const h = habit({ schedule: { type: 'weekdays', days: [1, 3, 5] } });
    // 2026-12-18 ist Freitag(5); 16 Mi(3), 14 Mo(1), 11 Fr(5)
    const entries = { '2026-12-14': 1, '2026-12-16': 1, '2026-12-18': 1 };
    expect(isScheduledOn(h, '2026-12-17')).toBe(false);
    expect(streakOf(h, entries, today)).toEqual({ current: 3, best: 3 });
    expect(scheduleLabel(h)).toBe('Mo Mi Fr');
  });
  it('timesPerWeek: Wochenziel', () => {
    const h = habit({ schedule: { type: 'timesPerWeek', times: 3 } });
    const entries = { '2026-12-01': 1, '2026-12-02': 1, '2026-12-04': 1, '2026-12-08': 1, '2026-12-09': 1, '2026-12-11': 1, '2026-12-15': 1 };
    const st = streakOf(h, entries, today);
    expect(st.best).toBe(2);
    expect(st.current).toBe(2);
    expect(scheduleLabel(h)).toBe('3× pro Woche');
  });
  it('count: Zielmenge + Teilerfüllung', () => {
    const h = habit({ type: 'count', target: 8, unit: 'Gläser' });
    const entries = { '2026-12-17': 8, '2026-12-18': 5 };
    expect(streakOf(h, entries, today).current).toBe(1);
    expect(dayState(h, entries, '2026-12-18')).toBe('partial');
    expect(dayState(h, { ...entries, '2026-12-18': 8 }, '2026-12-18')).toBe('done');
    const st = habitStats(h, { ...entries, '2026-12-18': 8 }, today);
    expect(st.valueToday).toBe(8);
    expect(st.doneToday).toBe(true);
    expect(st.dueToday).toBe(false);
  });
  it('quit: Rückfall bricht Serie', () => {
    const h = habit({ type: 'quit' });
    const entries = { '2026-12-01': 1, '2026-12-02': 1, '2026-12-03': 1, '2026-12-15': 1, '2026-12-16': RELAPSE, '2026-12-17': 1, '2026-12-18': 1 };
    const st = streakOf(h, entries, today);
    expect(st.current).toBe(2);
    expect(st.best).toBe(3);
  });
});

describe('habits: stats + dashboard', () => {
  it('completion Quoten + weekStrip', () => {
    const h = habit();
    const entries = { '2026-12-14': 1, '2026-12-15': 1, '2026-12-16': 1 };
    const c = completion(h, entries, '2026-12-14', '2026-12-18');
    expect(c).toEqual({ done: 3, due: 5, ratio: 3 / 5 });
    expect(weekStrip(h, entries, today, 1).map((d) => d.state)).toEqual(['done', 'done', 'done', 'miss', 'planned', 'future', 'future']);
  });
  it('kpis: heute, Woche vs Vorwoche, perfect days', () => {
    const h1 = habit();
    const h2 = habit({ id: 'h2', name: 'Lesen' });
    const map: Record<string, Record<string, number>> = {
      h1: { '2026-12-17': 1, '2026-12-18': 1, '2026-12-10': 1 },
      h2: { '2026-12-17': 1, '2026-12-10': 1 },
    };
    const k = kpis([h1, h2], (id) => map[id] ?? {}, today, 1);
    expect(k.todayDone).toBe(1);
    expect(k.todayDue).toBe(2);
    expect(k.bestStreak).toBe(2);
    expect(k.perfectDays).toBeGreaterThanOrEqual(1);
    expect(k.weekRatio).toBeGreaterThan(0);
    expect(k.prevWeekRatio).toBeGreaterThan(0);
    expect(k.weekDelta).toBeGreaterThan(0);
  });
  it('heatmap + weekdayRates', () => {
    const h = habit();
    const entries = { '2026-12-17': 1, '2026-12-18': 1 };
    const cells = heatmap([h], () => entries, today, 4, 1);
    expect(cells.length).toBe(28);
    const t = cells.find((c) => c.iso === '2026-12-18')!;
    expect(t).toMatchObject({ done: 1, due: 1, ratio: 1, future: false });
    expect(cells[cells.length - 1].future).toBe(true);
    const wr = weekdayRates([h], () => entries, today, 2);
    expect(wr.length).toBe(7);
    expect(wr[5].due).toBeGreaterThan(0); // Freitag
    // Wochen-Habit (3×/Woche) färbt erfüllte Tage, zählt Resttage nicht als Lücke.
    const wh = habit({ id: 'w1', schedule: { type: 'timesPerWeek', times: 3 } });
    const wcells = heatmap([wh], () => ({ '2026-12-16': 1 }), today, 2, 1);
    expect(wcells.find((c) => c.iso === '2026-12-16')).toMatchObject({ done: 1, due: 1, ratio: 1 });
    expect(wcells.find((c) => c.iso === '2026-12-15')).toMatchObject({ done: 0, due: 0 });
  });
  it('compareMembers sortiert nach Quote', () => {
    const h = habit();
    const logs = [
      log('h1', 'acc1', { '2026-12-17': 1, '2026-12-18': 1 }),
      log('h1', 'acc2', { '2026-12-14': 1, '2026-12-15': 1, '2026-12-16': 1, '2026-12-17': 1, '2026-12-18': 1 }),
    ];
    const rows = compareMembers(h, logs, today);
    expect(rows.map((r) => r.account)).toEqual(['acc2', 'acc1']);
    expect(rows[0].streak).toBe(5);
    expect(entriesOf(logs, 'h1', 'acc1')['2026-12-18']).toBe(1);
  });
});

describe('goals', () => {
  it('Habit-Ziel: Fortschritt aus Logs + Tempo', () => {
    const h = habit();
    const g: Goal = {
      id: 'g1', title: '20× Sport', why: '', target: 20, unit: '×', linkedHabitId: 'h1',
      start: '2026-12-01', deadline: '2026-12-31', current: 0, milestones: [], createdAt: 0, updatedAt: 0, position: 0, calendarId: null, createdBy: 'acc1',
    };
    const logs = [log('h1', 'acc1', { '2026-12-01': 1, '2026-12-02': 1, '2026-12-03': 1, '2026-12-04': 1, '2026-12-18': 1 })];
    const p = goalProgress(g, [h], logs, 'acc1', today);
    expect(p.current).toBe(5);
    expect(p.target).toBe(20);
    expect(p.pct).toBe(25);
    expect(p.auto).toBe(true);
    expect(p.onTrack).toBe(false);
    expect(p.expected).toBe(12);
  });
  it('Milestones + manuell', () => {
    const g: Goal = {
      id: 'g2', title: 'Buch', why: '', target: 0, unit: '', linkedHabitId: null, start: null, deadline: null, current: 0,
      milestones: [{ id: 'm1', title: 'Kapitel 1', done: true }, { id: 'm2', title: 'Kapitel 2', done: false }],
      createdAt: 0, updatedAt: 0, position: 0, calendarId: null, createdBy: 'acc1',
    };
    const p = goalProgress(g, [], [], 'acc1', today);
    expect(p).toMatchObject({ current: 1, target: 2, pct: 50, onTrack: null });
    const manual: Goal = { ...g, milestones: [], target: 10, current: 4 };
    expect(goalProgress(manual, [], [], 'acc1', today).pct).toBe(40);
  });
});

describe('compareBoard', () => {
  it('Overlay-Serien, Wochen-Duell, Gemeinsam & Paar-Streak', () => {
    const h = habit();
    const logs = [
      log('h1', 'me', { '2026-12-14': 1, '2026-12-15': 1, '2026-12-16': 1, '2026-12-17': 1, '2026-12-18': 1 }),
      log('h1', 'anna', { '2026-12-14': 1, '2026-12-15': 1, '2026-12-17': 1, '2026-12-18': 1 }),
    ];
    const b = compareBoard(h, logs, 'me', today, 1, 42, 2);
    expect(b.members.map((m) => m.account)).toEqual(['me', 'anna']);
    expect(b.members[0].series.length).toBe(22);
    expect(b.members[0].series[b.members[0].series.length - 1].iso).toBe(today);
    expect(b.members[0].strength).toBeGreaterThan(b.members[1].strength);
    expect(b.members[0].doneWeek).toBe(5);
    expect(b.members[1].doneWeek).toBe(4);
    expect(b.members[0].goalWeek).toBe(7); // volle Woche Mo–So
    expect(b.togetherDone).toBe(9);
    expect(b.togetherGoal).toBe(14);
    expect(b.bothDays).toBe(4);
    expect(b.pairStreak).toBe(2); // 17.+18. beide; 16. fehlt Anna
    const wk = b.members[0].week.map((d) => d.state);
    expect(wk).toEqual(['done', 'done', 'done', 'done', 'done', 'future', 'future']);
  });
});


describe('Messwerte (value)', () => {
  const baseGoal: Goal = { id: 'gv', title: '', why: '', target: 1, unit: '', linkedHabitId: null, start: null, deadline: null, current: 0, milestones: [], createdAt: 0, updatedAt: 0, position: 0, calendarId: null, createdBy: 'acc1' };
  const vh = (over: Partial<Habit> = {}): Habit => ({ ...habit(), type: 'value', name: 'Gewicht', unit: 'kg', target: 1, step: 0.1, decimals: 1, direction: 'down', start: 78.9, ...over });
  it('valueStats: aktuell, ΔStart, 7T, Tempo, Serie', () => {
    const entries = { '2026-12-10': 78.9, '2026-12-14': 78.9, '2026-12-16': 78.8, '2026-12-18': 78.7 };
    const vs = valueStats(vh(), entries, '2026-12-18');
    expect(vs.current).toBe(78.7);
    expect(vs.start).toBe(78.9);
    expect(vs.deltaStart).toBe(-0.2);
    expect(vs.avg7).toBeCloseTo(78.8, 5);
    expect(vs.pace!).toBeLessThan(0);
    expect(vs.count7).toBe(3);
    expect(vs.series.length).toBe(84);
    expect(vs.series[vs.series.length - 1]).toMatchObject({ iso: '2026-12-18', raw: 78.7 });
  });
  it('goalProgress Richtung ↓: Start 78,9 → Ziel 75,0', () => {
    const h = vh();
    const g: Goal = { ...baseGoal, title: 'Gewicht Ziel', target: 75, unit: 'kg', linkedHabitId: null, metricHabitId: h.id, direction: 'down', startValue: 78.9 };
    const logs = [log(h.id, 'me', { '2026-12-10': 78.9, '2026-12-16': 78.8, '2026-12-18': 78.7 })];
    const p = goalProgress(g, [h], logs, 'me', '2026-12-18');
    expect(p.metric).toBe(true);
    expect(p.current).toBe(78.7);
    expect(p.pct).toBe(5);
    expect(p.remaining).toBeCloseTo(3.7, 5);
    expect(p.achieved).toBe(false);
    expect(p.forecast).not.toBeNull();
    expect(forecastDate(75, 78.7, 'down', 0.2, '2026-12-18')).toBeNull();
  });
  it('Ziel erreicht und nach oben (Sparen)', () => {
    const h = vh({ name: 'Sparen', unit: '€', decimals: 0, step: 50, direction: 'up', start: 1000 });
    const g: Goal = { ...baseGoal, title: 'Sparen Ziel', target: 2000, unit: '€', linkedHabitId: null, metricHabitId: h.id, direction: 'up', startValue: 1000 };
    const logs = [log(h.id, 'me', { '2026-12-10': 1200, '2026-12-18': 2500 })];
    const p = goalProgress(g, [h], logs, 'me', '2026-12-18');
    expect(p.pct).toBe(100);
    expect(p.achieved).toBe(true);
    expect(p.remaining).toBe(0);
  });
});
