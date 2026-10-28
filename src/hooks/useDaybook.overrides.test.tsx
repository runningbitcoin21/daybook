// Re-import protection on the state level: a local override or tombstone wins
// over the incoming file, and the import report says how many occurrences it
// left alone instead of pretending to have reverted them.
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import * as db from '@/lib/db';
import { useDaybook } from './useDaybook';
import { addDays, todayISO } from '@/lib/date';

const TODAY = todayISO();
const stamp = (iso: string, time: string) => `${iso.replace(/-/g, '')}T${time.replace(':', '')}00`;

function singleEventIcs(uid: string, title: string): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTART:${stamp(TODAY, '10:00')}`,
    `SUMMARY:${title}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

// The in-memory fallback store is shared inside this file — start clean.
beforeEach(async () => {
  for (const o of await db.loadEventOverrides()) await db.deleteEventOverride(o.key);
  for (const s of await db.loadSources()) await db.deleteSource(s.id);
});

describe('useDaybook — local occurrences vs. re-import', () => {
  it('keeps an edited occurrence and counts it in the import report', async () => {
    const { result } = renderHook(() => useDaybook());
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.importIcs('tunia.ics', singleEventIcs('ev-a@tunia', 'Original A'));
    });
    const occurrence = result.current.calendar.events.find((ev) => ev.uid === 'ev-a@tunia')!;
    expect(occurrence).toBeDefined();

    await act(async () => {
      result.current.overrideEvent(occurrence, {
        title: 'Lokal A',
        start: `${addDays(TODAY, 1)}T09:00`,
        end: null,
        allDay: false,
        location: '',
        description: '',
        calendarId: occurrence.calendarId,
        categories: [],
      });
    });
    await waitFor(() =>
      expect(result.current.calendar.events.find((ev) => ev.uid === 'ev-a@tunia')?.title).toBe('Lokal A'),
    );

    let warnings: string[] = [];
    await act(async () => {
      warnings = await result.current.importIcs('tunia.ics', singleEventIcs('ev-a@tunia', 'Original A'));
    });

    expect(warnings.join(' ')).toContain('1 lokal bearbeitete Termin(e)');
    expect(result.current.eventOverrides.filter((o) => o.uid === 'ev-a@tunia')).toHaveLength(1);
    // Still exactly one occurrence — edited, not duplicated by the re-import.
    expect(result.current.calendar.events.filter((ev) => ev.uid === 'ev-a@tunia')).toHaveLength(1);
  });

  it('keeps a tombstoned occurrence gone and counts it in the import report', async () => {
    const { result } = renderHook(() => useDaybook());
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.importIcs('tunia.ics', singleEventIcs('ev-b@tunia', 'Original B'));
    });
    const occurrence = result.current.calendar.events.find((ev) => ev.uid === 'ev-b@tunia')!;

    await act(async () => {
      result.current.removeImportedEvent(occurrence);
    });
    await waitFor(() =>
      expect(result.current.calendar.events.find((ev) => ev.uid === 'ev-b@tunia')).toBeUndefined(),
    );

    let warnings: string[] = [];
    await act(async () => {
      warnings = await result.current.importIcs('tunia.ics', singleEventIcs('ev-b@tunia', 'Original B'));
    });

    expect(warnings.join(' ')).toContain('1 lokal gelöschte Termin(e)');
    expect(result.current.calendar.events.find((ev) => ev.uid === 'ev-b@tunia')).toBeUndefined();
    expect(result.current.eventOverrides.find((o) => o.uid === 'ev-b@tunia')?.deletedAt).toBeTypeOf('number');
  });

  it('drops the override again on reset, so the imported version shows', async () => {
    const { result } = renderHook(() => useDaybook());
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.importIcs('tunia.ics', singleEventIcs('ev-c@tunia', 'Original C'));
    });
    const occurrence = result.current.calendar.events.find((ev) => ev.uid === 'ev-c@tunia')!;
    await act(async () => {
      result.current.removeImportedEvent(occurrence);
    });
    await waitFor(() =>
      expect(result.current.eventOverrides.filter((o) => o.uid === 'ev-c@tunia')).toHaveLength(1),
    );

    await act(async () => {
      result.current.resetEventOverride(result.current.eventOverrides.find((o) => o.uid === 'ev-c@tunia')!.key);
    });
    await waitFor(() =>
      expect(result.current.calendar.events.find((ev) => ev.uid === 'ev-c@tunia')?.title).toBe('Original C'),
    );
  });
});
