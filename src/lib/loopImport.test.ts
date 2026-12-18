import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLoopFiles, parseLoopZip } from './loopImport';

const HABITS = `Position,Name,Type,Question,Description,FrequencyNumerator,FrequencyDenominator,Color,Unit,Target Type,Target Value,Archived?
001,Fitness / Klettern,YES_NO,Did you exercise today?,,3,7,#5E35B1,,,,false
002,Meditation,YES_NO,,,1,1,#757575,,,,false
011,Gewicht,NUMERICAL,,,1,7,#1976D2,kg,AT_LEAST,75.0,false`;
const CHECK = `Date,Gewicht,
2026-12-18,78700,
2026-12-17,78800,
2026-12-01,UNKNOWN,`;
const FOLDER = `Date,Value,Notes
2026-12-14,YES_AUTO,
2026-12-13,YES_MANUAL,
2026-12-15,UNKNOWN,`;

describe('Loop-Import', () => {
  it('mappt Habits.csv: Frequenz, Farbe, Typ, Ziel, Richtung; Werte /1000', () => {
    const r = parseLoopFiles([
      { name: 'Habits.csv', text: HABITS },
      { name: 'Checkmarks.csv', text: CHECK },
    ]);
    expect(r.habits.map((h) => h.name)).toEqual(['Fitness / Klettern', 'Meditation', 'Gewicht']);
    expect(r.habits[0].schedule).toEqual({ type: 'timesPerWeek', times: 3 });
    expect(r.habits[0].color).toBe('lila');
    expect(r.habits[1].schedule).toEqual({ type: 'daily' });
    const w = r.habits[2];
    expect(w.type).toBe('value');
    expect(w.unit).toBe('kg');
    expect(w.target).toBe(75);
    expect(w.decimals).toBe(1);
    expect(w.step).toBeCloseTo(0.1);
    expect(w.direction).toBe('down');
    expect(w.entries).toEqual({ '2026-12-17': 78.8, '2026-12-18': 78.7 });
  });
  it('nimmt nur YES_MANUAL als Tag; YES_AUTO wird Auto-Liste', () => {
    const r = parseLoopFiles([
      { name: 'Habits.csv', text: HABITS },
      { name: '001 Fitness  Klettern/Checkmarks.csv', text: FOLDER },
    ]);
    expect(r.habits[0].entries).toEqual({ '2026-12-13': 1 });
    expect(r.habits[0].autoDays).toEqual(['2026-12-14']);
  });
  it('liest den echten Loop-ZIP-Export (voller Export mit YES-Historie)', async () => {
    const p = '/opt/data/cache/documents/native-inputs/bfd27943d23d71b0ede9896bf2404f0dce164dafbc2c02c8ba27c433fcc6014f/5dd725ea4c844f88a6a200c1d58fe46a-Loop Habits CSV 2026-12-18 (1).zip';
    const buf = readFileSync(p);
    const r = await parseLoopZip(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    expect(r.habits.length).toBe(11);
    const fit = r.habits.find((h) => h.name === 'Fitness / Klettern')!;
    expect(Object.keys(fit.entries).length).toBe(32); // nur echte (manuelle) Tage
    expect(fit.autoDays.length).toBe(37); // YES_AUTO = Loop-Soll, keine Tage
    const med = r.habits.find((h) => h.name === 'Meditation')!;
    expect(Object.keys(med.entries).length).toBe(14);
    const total = r.habits.reduce((n, h) => n + Object.keys(h.entries).length, 0);
    expect(total).toBe(285); // 241 manuelle YES + 44 Gewicht
    const auto = r.habits.reduce((n, h) => n + h.autoDays.length, 0);
    expect(auto).toBe(187); // 428 YES − 241 manuell
  });
  it('liest den echten Loop-ZIP-Export', async () => {
    const p = '/opt/data/cache/documents/native-inputs/dc21ccc72ccff65e6036b2192ac1bd5f23a744539faddd76ff79946ef19041a3/0302ea5fd42046589a3b8a5d346bfd75-Loop Habits CSV 2026-12-18.zip';
    const buf = readFileSync(p);
    const r = await parseLoopZip(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    expect(r.habits.length).toBe(11);
    const w = r.habits.find((h) => h.name === 'Gewicht')!;
    expect(Object.keys(w.entries).length).toBeGreaterThan(40);
    expect(w.entries['2026-12-18']).toBe(78.7);
    expect(w.direction).toBe('down');
    expect(r.habits.find((h) => h.name === 'Eat Healthy / no candy')!.schedule).toEqual({ type: 'timesPerWeek', times: 5 });
  });
});
