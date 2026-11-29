// Serien: Ausnahmen (einzelnes Vorkommen ändern) und Auslassen (EXDATE).
import { describe, it, expect } from 'vitest';
import { buildCalendar } from '@/lib/calendar';
import type { ManualEvent } from '@/lib/types';

const base = (over: Partial<ManualEvent> = {}): ManualEvent => ({
  id: 'serie-1',
  calendarId: 'cal-1',
  title: 'Serie',
  date: '2026-11-30',
  startTime: '09:00',
  endTime: '10:00',
  allDay: false,
  category: '',
  location: '',
  notes: '',
  rule: 'FREQ=DAILY',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const titlesOn = (events: { title: string; start: string }[], day: string) =>
  events.filter((e) => e.start.startsWith(day)).map((e) => e.title);

describe('Serien-Ausnahmen', () => {
  it('ein geändertes Vorkommen ersetzt nur diesen Tag', () => {
    const override = base({
      id: 'override-1',
      title: 'Ausnahme',
      date: '2026-12-01',
      recid: '2026-12-01T09:00',
      logicalId: 'serie-1#2026-12-01T09:00',
    });
    const { events } = buildCalendar([], [base(), override]);
    expect(titlesOn(events, '2026-11-30')).toEqual(['Serie']);
    expect(titlesOn(events, '2026-12-01')).toEqual(['Ausnahme']);
    expect(titlesOn(events, '2026-12-02')).toEqual(['Serie']);
  });

  it('ein ausgelassenes Vorkommen fehlt nur an diesem Tag', () => {
    const { events } = buildCalendar([], [base({ exdates: ['2026-12-01T09:00'] })]);
    expect(titlesOn(events, '2026-12-01')).toEqual([]);
    expect(titlesOn(events, '2026-12-02')).toEqual(['Serie']);
  });

  it('geteilte Serie: alter Teil endet, neuer Teil beginnt mit eigenem Titel', () => {
    const oldPart = base({ rule: 'FREQ=DAILY;UNTIL=20261201' });
    const newPart = base({ id: 'serie-2', title: 'Neu', date: '2026-12-02', rule: 'FREQ=DAILY' });
    const { events } = buildCalendar([], [oldPart, newPart]);
    expect(titlesOn(events, '2026-12-02')).toEqual(['Neu']);
    expect(titlesOn(events, '2026-12-01')).toEqual(['Serie']);
  });
});
