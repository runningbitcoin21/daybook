// Loop-Habits CSV-Export (ZIP) lesen: Habits.csv + Checkmarks.csv (Root oder
// pro Habit) → generische Daybook-Habits/Messwerte + Tageswerte. Rein/testbar.
import type { HabitSchedule } from './types';

export interface LoopHabitImport {
  name: string;
  question: string;
  why: string;
  type: 'yes' | 'value';
  target: number | null;
  unit: string;
  step: number;
  decimals: number;
  direction: 'up' | 'down';
  color: string;
  schedule: HabitSchedule;
  entries: Record<string, number>;
  /** Loop-Auto-Haken (YES_AUTO): nur „Soll erfüllt“, keine echten Tage. */
  autoDays: string[];
}

export interface LoopImportResult {
  habits: LoopHabitImport[];
  warnings: string[];
}

/** Minimaler CSV-Parser (Quotes, Kommas, CRLF). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  if (cur !== '' || row.length > 0) {
    row.push(cur);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

const LOOP_COLORS: Record<string, string> = {
  '#5E35B1': 'lila',
  '#E64A19': 'orange',
  '#388E3C': 'gruen',
  '#1976D2': 'blau',
  '#F57C00': 'orange',
  '#757575': 'anthrazit',
  '#D81B60': 'rot',
  '#D32F2F': 'rot',
  '#3F51B5': 'blau',
  '#009688': 'tuerkis',
  '#FFC107': 'gelb',
  '#8BC34A': 'oliv',
  '#795548': 'anthrazit',
};

function colorKey(hex: string): string {
  const key = LOOP_COLORS[hex.trim().toUpperCase()];
  return key ?? 'gruen';
}

function scheduleFromFrequency(numRaw: string, denRaw: string): HabitSchedule {
  const num = Number(numRaw);
  const den = Number(denRaw);
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return { type: 'daily' };
  if (den === 1) return { type: 'daily' };
  const perWeek = Math.round((num / den) * 7);
  if (perWeek >= 7) return { type: 'daily' };
  if (perWeek <= 0) return { type: 'daily' };
  return { type: 'timesPerWeek', times: perWeek };
}

function parseDate(iso: string): string | null {
  const s = iso.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  return s.slice(0, 10);
}

const isManualYes = (raw: string): boolean => {
  const v = raw.trim().toUpperCase();
  return v === 'YES_MANUAL' || v === 'YES' || v === 'TRUE' || v === '1';
};
const isAutoYes = (raw: string): boolean => raw.trim().toUpperCase() === 'YES_AUTO';

const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');

/** Kern: aus Datei-Texten (Name → Inhalt) generische Habits bauen. */
export function parseLoopFiles(files: { name: string; text: string }[]): LoopImportResult {
  const warnings: string[] = [];
  const habitsFile = files.find((f) => /(^|\/)Habits\.csv$/i.test(f.name));
  if (!habitsFile) return { habits: [], warnings: ['Habits.csv nicht gefunden'] };
  const rows = parseCsv(habitsFile.text);
  if (rows.length < 2) return { habits: [], warnings: ['Habits.csv ist leer'] };
  const head = rows[0].map((h) => h.trim());
  const col = (name: string) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  const iPos = col('Position');
  const iName = col('Name');
  const iType = col('Type');
  const iQ = col('Question');
  const iDesc = col('Description');
  const iNum = col('FrequencyNumerator');
  const iDen = col('FrequencyDenominator');
  const iColor = col('Color');
  const iUnit = col('Unit');
  const iTargetType = col('Target Type');
  const iTarget = col('Target Value');
  const iArchived = col('Archived?');

  interface Def {
    pos: string;
    name: string;
    type: 'yes' | 'value';
    question: string;
    why: string;
    schedule: HabitSchedule;
    color: string;
    unit: string;
    targetRaw: string;
    target: number | null;
    targetType: string;
    archived: boolean;
    entries: Record<string, number>;
    auto: Set<string>;
  }
  const defs: Def[] = [];
  for (const r of rows.slice(1)) {
    const name = (r[iName] ?? '').trim();
    if (!name) continue;
    if (iArchived >= 0 && /^true$/i.test((r[iArchived] ?? '').trim())) continue;
    const rawType = (iType >= 0 ? r[iType] : '').trim().toUpperCase();
    const type: 'yes' | 'value' = rawType === 'NUMERICAL' || rawType === 'MEASURABLE' ? 'value' : 'yes';
    const targetRaw = iTarget >= 0 ? (r[iTarget] ?? '').trim().replace(',', '.') : '';
    const targetNum = targetRaw !== '' ? Number(targetRaw) : NaN;
    defs.push({
      pos: iPos >= 0 ? (r[iPos] ?? '').trim() : '',
      name,
      type,
      question: iQ >= 0 ? (r[iQ] ?? '').trim() : '',
      why: iDesc >= 0 ? (r[iDesc] ?? '').trim() : '',
      schedule: type === 'value' ? { type: 'daily' } : scheduleFromFrequency(iNum >= 0 ? r[iNum] : '', iDen >= 0 ? r[iDen] : ''),
      color: colorKey(iColor >= 0 ? r[iColor] : ''),
      unit: iUnit >= 0 ? (r[iUnit] ?? '').trim() : '',
      targetRaw,
      target: Number.isFinite(targetNum) && targetNum > 0 ? targetNum : null,
      targetType: iTargetType >= 0 ? (r[iTargetType] ?? '').trim().toUpperCase() : '',
      archived: false,
      entries: {},
      auto: new Set<string>(),
    });
  }

  const numericScale = (raw: string): number | null => {
    const s = raw.trim().replace(',', '.');
    if (s === '' || /^unknown$/i.test(s) || /^no$/i.test(s)) return null;
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    // Loop speichert Messwerte als Tausendstel-Integer (78700 → 78.7 kg).
    return s.includes('.') ? n : Math.round(n) / 1000;
  };

  // 1) Root-Checkmarks.csv: Spalten = Habit-Namen.
  const rootCheck = files.find((f) => /^Checkmarks\.csv$/i.test(f.name.split('/').pop() ?? '') && !f.name.includes('/'));
  if (rootCheck) {
    const cr = parseCsv(rootCheck.text);
    if (cr.length > 1) {
      const ch = cr[0].map((x) => x.trim());
      const dateIdx = ch.findIndex((x) => /^date$/i.test(x));
      for (const def of defs) {
        const ci = ch.findIndex((x) => x === def.name);
        if (ci < 0 || dateIdx < 0) continue;
        for (const row of cr.slice(1)) {
          const iso = parseDate(row[dateIdx] ?? '');
          if (!iso) continue;
          const raw = (row[ci] ?? '').trim();
          if (raw === '' || /^unknown$/i.test(raw)) continue;
          if (def.type === 'value') {
            const v = numericScale(raw);
            if (v != null) def.entries[iso] = Math.round(v * 1000) / 1000;
          } else if (isAutoYes(raw)) {
            def.auto.add(iso);
          } else if (isManualYes(raw) || Number(raw) > 0) {
            def.entries[iso] = 1;
          }
        }
      }
    }
  }

  // 2) Ordner-Checkmarks: "011 Gewicht/Checkmarks.csv" → Date,Value,Notes.
  for (const f of files) {
    if (!/\/Checkmarks\.csv$/i.test(f.name)) continue;
    const folder = f.name.split('/').slice(0, -1).join('/');
    const folderName = folder.replace(/^\d+[\s_-]*/, '');
    const def =
      defs.find((d) => normName(folderName) === normName(d.name)) ??
      defs.find((d) => folder === `${d.pos} ${d.name}` || folder === d.name || folder.startsWith(`${d.pos} `));
    if (!def) continue;
    const cr = parseCsv(f.text);
    if (cr.length < 2) continue;
    const ch = cr[0].map((x) => x.trim());
    const iDate = ch.findIndex((x) => /^date$/i.test(x));
    const iVal = ch.findIndex((x) => /^value$/i.test(x));
    if (iDate < 0 || iVal < 0) continue;
    for (const row of cr.slice(1)) {
      const iso = parseDate(row[iDate] ?? '');
      if (!iso) continue;
      const raw = (row[iVal] ?? '').trim();
      if (raw === '' || /^unknown$/i.test(raw)) continue;
      if (def.type === 'value') {
        const v = numericScale(raw);
        if (v != null) def.entries[iso] = Math.round(v * 1000) / 1000;
      } else if (isAutoYes(raw)) {
        def.auto.add(iso);
      } else if (isManualYes(raw) || Number(raw) > 0) {
        def.entries[iso] = 1;
      }
    }
  }

  const habits: LoopHabitImport[] = defs.map((d) => {
    const isoKeys = Object.keys(d.entries).sort();
    const first = isoKeys.length ? d.entries[isoKeys[0]] : null;
    const targetDecimals = d.targetRaw.includes('.') ? d.targetRaw.split('.')[1].length : 0;
    const decimals = d.type === 'value' ? Math.max(targetDecimals, /^(kg|h|l)$/i.test(d.unit) || /gewicht/i.test(d.name) ? 1 : 0) : 0;
    let direction: 'up' | 'down' = d.targetType === 'AT_MOST' ? 'down' : 'up';
    if (d.type === 'value' && first != null && d.target != null && first > d.target && (d.targetType === 'AT_LEAST' || !d.targetType)) {
      // Gewicht/Sparen o. ä.: Start über Ziel → abnehmen ist das Ziel.
      direction = 'down';
    }
    if (d.type === 'value' && isoKeys.length === 0) warnings.push(`„${d.name}": keine Messwerte im Export gefunden`);
    return {
      name: d.name,
      question: d.question,
      why: d.why,
      type: d.type,
      target: d.target,
      unit: d.unit,
      step: d.type === 'value' ? 1 / 10 ** decimals : 1,
      decimals: d.type === 'value' ? decimals : 0,
      direction,
      color: d.color,
      schedule: d.schedule,
      entries: d.entries,
      autoDays: [...d.auto].filter((iso) => d.entries[iso] === undefined).sort(),
    };
  });
  return { habits, warnings };
}

/** ZIP (stored/deflate) im Browser entpacken und parsen. */
export async function parseLoopZip(buf: ArrayBuffer): Promise<LoopImportResult> {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  // EOCD rückwärts suchen
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Keine ZIP-Datei');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const dir = new TextDecoder();
  const DS = (globalThis as unknown as { DecompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
  const files: { name: string; text: string }[] = [];
  for (let n = 0; n < count; n += 1) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('ZIP-Verzeichnis beschädigt');
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = dir.decode(u8.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (!/\.csv$/i.test(name)) continue;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = u8.slice(dataStart, dataStart + compSize);
    let raw: Uint8Array;
    if (method === 0) raw = comp;
    else if (method === 8) {
      if (!DS) throw new Error('Dieser Browser kann ZIP nicht entpacken — bitte CSVs einzeln wählen');
      const body = new Response(comp as unknown as BodyInit).body;
      if (!body) throw new Error('ZIP-Stream nicht verfügbar');
      const stream = body.pipeThrough(new DS('deflate-raw'));
      raw = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error('ZIP-Kompression nicht unterstützt');
    files.push({ name, text: new TextDecoder().decode(raw) });
  }
  return parseLoopFiles(files);
}
