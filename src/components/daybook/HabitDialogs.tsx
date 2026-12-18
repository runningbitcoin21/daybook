import { useState } from 'react';
import { CalendarDays, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Goal, GoalMilestone, Habit, HabitSchedule, HabitType } from '@/lib/types';
import type { GoalDraft, HabitDraft } from '@/hooks/useDaybook';
import { HABIT_COLORS } from '@/lib/habits';
import { CALENDAR_COLORS } from '@/lib/calendar-color';
import { cn } from '@/lib/utils';

export interface HabitCalendarOpt {
  id: string;
  name: string;
  shared: boolean;
}

const DAY_LABELS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/** Zahl aus deutschem/englischem Tipp („78,7" oder „78.7"). */
function parseNum(raw: string): number | null {
  const n = Number(String(raw).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function decimalsForStep(step: number): number {
  if (step >= 1) return 0;
  if (step >= 0.1) return 1;
  if (step >= 0.01) return 2;
  return 3;
}

const VALUE_PRESETS: { label: string; name: string; unit: string; step: number }[] = [
  { label: 'Gewicht', name: 'Gewicht', unit: 'kg', step: 0.1 },
  { label: 'Schlaf', name: 'Schlaf', unit: 'h', step: 0.5 },
  { label: 'Stimmung', name: 'Stimmung', unit: '/10', step: 1 },
  { label: 'Sparen', name: 'Sparen', unit: '€', step: 50 },
  { label: 'Schritte', name: 'Schritte', unit: 'S.', step: 500 },
];
const DAY_VALUES = [1, 2, 3, 4, 5, 6, 0];

function ColorDots({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {HABIT_COLORS.map((key) => {
        const meta = CALENDAR_COLORS.find((c) => c.key === key);
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            aria-label={`Farbe ${meta?.label ?? key}`}
            aria-pressed={value === key}
            className={cn(
              'flex size-8 items-center justify-center rounded-full border transition',
              value === key ? 'border-primary ring-2 ring-primary/40' : 'border-border/60',
            )}
          >
            <span className={cn('size-4 rounded-full', meta?.dotClass ?? 'bg-primary')} />
          </button>
        );
      })}
    </div>
  );
}

function CalendarSelect({
  value,
  onChange,
  calendars,
}: {
  value: string;
  onChange: (id: string) => void;
  calendars: HabitCalendarOpt[];
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <CalendarDays className="size-4 shrink-0" aria-hidden="true" />
      <select
        aria-label="Kalender für Teilen"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2 text-xs text-foreground"
      >
        <option value="">Nur ich (privat)</option>
        {calendars.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.shared ? ' (geteilt)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

function SharedHint({ calendarId, calendars }: { calendarId: string; calendars: HabitCalendarOpt[] }) {
  const cal = calendars.find((c) => c.id === calendarId);
  if (!cal) return null;
  return (
    <p
      className={cn(
        'rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug',
        cal.shared ? 'border-primary/40 bg-primary/10 text-foreground' : 'border-border/60 text-muted-foreground',
      )}
    >
      {cal.shared
        ? `Geteilt in „${cal.name}" — alle Mitglieder sehen es und ihr vergleicht euch im Dashboard.`
        : `Privat in „${cal.name}" — sichtbar nur für dich.`}
    </p>
  );
}

export function HabitDialog({
  habit,
  goal,
  calendars,
  onClose,
  onSave,
}: {
  habit: Habit | null;
  /** Bestehendes Ziel für diesen Messwert (für Vorbelegung). */
  goal?: Goal | null;
  calendars: HabitCalendarOpt[];
  onClose: () => void;
  onSave: (draft: HabitDraft) => void | Promise<void>;
}) {
  const [name, setName] = useState(habit?.name ?? '');
  const [why, setWhy] = useState(habit?.why ?? '');
  const [type, setType] = useState<HabitType>(habit?.type ?? 'yes');
  const [target, setTarget] = useState(String(habit?.target ?? 1));
  const [unit, setUnit] = useState(habit?.unit ?? '');
  const [step, setStep] = useState(String(habit?.step ?? 0.1));
  const [direction, setDirection] = useState<'up' | 'down'>(goal?.direction ?? habit?.direction ?? 'down');
  const [startVal, setStartVal] = useState(habit?.start != null ? String(habit.start) : '');
  const [goalTarget, setGoalTarget] = useState(goal ? String(goal.target) : '');
  const [schedType, setSchedType] = useState<HabitSchedule['type']>(habit?.schedule.type ?? 'daily');
  const [days, setDays] = useState<number[]>(habit?.schedule.days ?? [1, 2, 3, 4, 5]);
  const [times, setTimes] = useState(String(habit?.schedule.times ?? 3));
  const [color, setColor] = useState(habit?.color ?? 'gruen');
  const [calId, setCalId] = useState(habit?.calendarId ?? '');
  const [saving, setSaving] = useState(false);

  const valid = name.trim().length > 0 && (schedType !== 'weekdays' || days.length > 0);

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    try {
      const valueStep = Math.max(0.01, parseNum(step) ?? 0.1);
      const parsedStart = parseNum(startVal);
      const parsedGoal = parseNum(goalTarget);
      await onSave({
        name: name.trim(),
        question: '',
        type,
        target: type === 'count' ? Math.max(1, parseInt(target, 10) || 1) : 1,
        unit: type === 'count' || type === 'value' ? unit.trim() : '',
        step: type === 'value' ? valueStep : undefined,
        decimals: type === 'value' ? decimalsForStep(valueStep) : undefined,
        direction: type === 'value' ? direction : undefined,
        start: type === 'value' ? parsedStart : null,
        goalTarget: type === 'value' && parsedGoal != null && parsedGoal > 0 ? parsedGoal : null,
        color,
        schedule:
          schedType === 'daily' || type === 'quit' || type === 'value'
            ? { type: 'daily' }
            : schedType === 'weekdays'
              ? { type: 'weekdays', days: days.slice().sort() }
              : { type: 'timesPerWeek', times: Math.max(1, parseInt(times, 10) || 3) },
        why: why.trim(),
        archived: habit?.archived ?? false,
        calendarId: calId || null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88dvh] w-[calc(100vw-1.5rem)] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{habit ? 'Gewohnheit bearbeiten' : 'Neue Gewohnheit'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (z. B. Sport, Wasser, Lesen)"
            aria-label="Name der Gewohnheit"
            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"
          />
          <input
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            placeholder="Warum? (optional, dein Warum)"
            aria-label="Warum"
            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
          />

          <div>
            <div className="mb-1 text-[11px] font-medium text-muted-foreground">Art</div>
            <div role="group" aria-label="Art" className="grid grid-cols-4 gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
              {(
                [
                  ['yes', 'Ja/Nein'],
                  ['count', 'Menge'],
                  ['value', 'Wert'],
                  ['quit', 'Verzicht'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={type === id}
                  onClick={() => setType(id)}
                  className={cn(
                    'h-8 rounded-md px-1 text-xs transition-colors',
                    type === id ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {type === 'count' ? (
            <div className="flex gap-2">
              <label className="flex-1 text-[11px] text-muted-foreground">
                Ziel pro Tag
                <input
                  type="number"
                  min={1}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  aria-label="Ziel pro Tag"
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                />
              </label>
              <label className="flex-1 text-[11px] text-muted-foreground">
                Einheit
                <input
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="z. B. Gläser"
                  aria-label="Einheit"
                  className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                />
              </label>
            </div>
          ) : null}

          {type === 'value' ? (
            <div className="space-y-2">
              {!habit ? (
                <div className="flex flex-wrap gap-1.5">
                  {VALUE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        if (!name.trim() || VALUE_PRESETS.some((x) => x.name === name.trim())) setName(preset.name);
                        setUnit(preset.unit);
                        setStep(String(preset.step));
                      }}
                      className="rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-foreground"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="flex gap-2">
                <label className="flex-1 text-[11px] text-muted-foreground">
                  Einheit
                  <input
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder="kg, €, h …"
                    aria-label="Einheit Wert"
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                  />
                </label>
                <label className="flex-1 text-[11px] text-muted-foreground">
                  Schritt
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0.01}
                    value={step}
                    onChange={(e) => setStep(e.target.value)}
                    aria-label="Schrittweite"
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                  />
                </label>
              </div>
              <div className="flex gap-2">
                <label className="flex-1 text-[11px] text-muted-foreground">
                  Startwert (optional)
                  <input
                    type="number"
                    inputMode="decimal"
                    value={startVal}
                    onChange={(e) => setStartVal(e.target.value)}
                    placeholder="z. B. 78,9"
                    aria-label="Startwert"
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                  />
                </label>
                <label className="flex-1 text-[11px] text-muted-foreground">
                  Zielwert (optional)
                  <input
                    type="number"
                    inputMode="decimal"
                    value={goalTarget}
                    onChange={(e) => setGoalTarget(e.target.value)}
                    placeholder="z. B. 75,0"
                    aria-label="Zielwert des Messwerts"
                    className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                  />
                </label>
              </div>
              {goalTarget.trim() ? (
                <div role="group" aria-label="Richtung" className="grid grid-cols-2 gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
                  {(
                    [
                      ['down', 'Weniger ist besser'],
                      ['up', 'Mehr ist besser'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={direction === id}
                      onClick={() => setDirection(id)}
                      className={cn(
                        'h-8 rounded-md px-1 text-[11px] transition-colors',
                        direction === id ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
              <p className="text-[11px] text-muted-foreground">
                Ein Wert pro Tag (Zahl eintragen, überschreibt den Tag). Zählt nicht in die Routine-Quote; Ziel wird im Dashboard als Linie/Prognose gezeigt.
              </p>
            </div>
          ) : null}

          {type !== 'quit' && type !== 'value' ? (
            <div>
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">Plan</div>
              <div role="group" aria-label="Plan" className="grid grid-cols-3 gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
                {(
                  [
                    ['daily', 'Täglich'],
                    ['weekdays', 'Wochentage'],
                    ['timesPerWeek', 'Pro Woche'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={schedType === id}
                    onClick={() => setSchedType(id)}
                    className={cn(
                      'h-8 rounded-md px-1 text-xs transition-colors',
                      schedType === id ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {schedType === 'weekdays' ? (
                <div className="mt-2 flex gap-1">
                  {DAY_LABELS.map((label, i) => {
                    const v = DAY_VALUES[i];
                    const on = days.includes(v);
                    return (
                      <button
                        key={v}
                        type="button"
                        aria-pressed={on}
                        aria-label={label}
                        onClick={() => setDays((prev) => (on ? prev.filter((d) => d !== v) : [...prev, v]))}
                        className={cn(
                          'h-9 flex-1 rounded-lg border text-[11px]',
                          on ? 'border-primary bg-primary/15 font-medium text-primary' : 'border-border/60 text-muted-foreground',
                        )}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {schedType === 'timesPerWeek' ? (
                <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <span>Mal pro Woche</span>
                  <input
                    type="number"
                    min={1}
                    max={7}
                    value={times}
                    onChange={(e) => setTimes(e.target.value)}
                    aria-label="Mal pro Woche"
                    className="h-9 w-20 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          <div>
            <div className="mb-1 text-[11px] font-medium text-muted-foreground">Farbe</div>
            <ColorDots value={color} onChange={setColor} />
          </div>
          <CalendarSelect value={calId} onChange={setCalId} calendars={calendars} />
          {calId ? <SharedHint calendarId={calId} calendars={calendars} /> : null}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={!valid || saving} onClick={() => void save()}>
            Speichern
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function GoalDialog({
  goal,
  habits,
  calendars,
  today,
  prefillMetric,
  onClose,
  onSave,
}: {
  goal: Goal | null;
  habits: Habit[];
  calendars: HabitCalendarOpt[];
  today: string;
  /** „Ziel setzen" aus einem Messwert heraus: Felder vorbelegen. */
  prefillMetric?: Habit | null;
  onClose: () => void;
  onSave: (draft: GoalDraft) => void | Promise<void>;
}) {
  const [title, setTitle] = useState(goal?.title ?? (prefillMetric ? prefillMetric.name : ''));
  const [why, setWhy] = useState(goal?.why ?? '');
  const [target, setTarget] = useState(goal?.target != null ? String(goal.target) : '');
  const [unit, setUnit] = useState(goal?.unit ?? prefillMetric?.unit ?? '×');
  const [link, setLink] = useState(
    goal?.metricHabitId
      ? `m:${goal.metricHabitId}`
      : goal?.linkedHabitId
        ? `h:${goal.linkedHabitId}`
        : prefillMetric
          ? `m:${prefillMetric.id}`
          : '',
  );
  const [direction, setDirection] = useState<'up' | 'down'>(goal?.direction ?? prefillMetric?.direction ?? 'down');
  const [startValue, setStartValue] = useState(goal?.startValue != null ? String(goal.startValue) : '');
  const [start, setStart] = useState(goal?.start ?? today);
  const [deadline, setDeadline] = useState(goal?.deadline ?? '');
  const [calId, setCalId] = useState(goal?.calendarId ?? '');
  const linkedHabitId = link.startsWith('h:') ? link.slice(2) : '';
  const metricHabitId = link.startsWith('m:') ? link.slice(2) : '';
  const metricHabit = metricHabitId ? habits.find((h) => h.id === metricHabitId && h.type === 'value') : undefined;
  const [milestones, setMilestones] = useState<GoalMilestone[]>(goal?.milestones ?? []);
  const [msInput, setMsInput] = useState('');
  const [saving, setSaving] = useState(false);

  function addMs() {
    const t = msInput.trim();
    if (!t) return;
    setMilestones((prev) => [...prev, { id: crypto.randomUUID(), title: t, done: false }]);
    setMsInput('');
  }

  async function save() {
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const parsedTarget = parseNum(target);
      await onSave({
        title: title.trim(),
        why: why.trim(),
        target: Math.max(0, parsedTarget ?? 0),
        unit: (unit.trim() || metricHabit?.unit || '').trim(),
        linkedHabitId: linkedHabitId || null,
        metricHabitId: metricHabitId || null,
        direction: metricHabitId ? direction : undefined,
        startValue: metricHabitId ? parseNum(startValue) : null,
        start: start || null,
        deadline: deadline || null,
        current: goal?.current ?? 0,
        milestones,
        calendarId: calId || null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88dvh] w-[calc(100vw-1.5rem)] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{goal ? 'Ziel bearbeiten' : 'Neues Ziel'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Ziel (z. B. 20× Sport im Monat)"
            aria-label="Ziel-Titel"
            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"
          />
          <input
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            placeholder="Warum? (optional)"
            aria-label="Warum Ziel"
            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs"
          />
          <div className="flex gap-2">
            <label className="flex-1 text-[11px] text-muted-foreground">
              Zielwert
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min={0}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                aria-label="Zielwert"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
              />
            </label>
            <label className="flex-1 text-[11px] text-muted-foreground">
              Einheit
              <input
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                aria-label="Ziel-Einheit"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-sm text-foreground"
              />
            </label>
          </div>
          <label className="block text-[11px] text-muted-foreground">
            Fortschritt automatisch aus …
            <select
              value={link}
              onChange={(e) => {
                const val = e.target.value;
                setLink(val);
                if (val.startsWith('m:')) {
                  const mh = habits.find((h) => h.id === val.slice(2));
                  if (mh) {
                    setUnit(mh.unit || '');
                    if (mh.name.toLowerCase().includes('gewicht') && !title.trim()) setTitle('Gewicht Ziel');
                  }
                }
              }}
              aria-label="Mit Gewohnheit verknüpfen"
              className="mt-1 h-9 w-full rounded-lg border border-border/60 bg-background px-2 text-xs text-foreground"
            >
              <option value="">Keine — manuell / Meilensteine</option>
              {habits.filter((h) => h.type !== 'value').length > 0 ? (
                <optgroup label="Gewohnheit (erfüllte Tage zählen)">
                  {habits
                    .filter((h) => h.type !== 'value')
                    .map((h) => (
                      <option key={h.id} value={`h:${h.id}`}>
                        {h.name}
                      </option>
                    ))}
                </optgroup>
              ) : null}
              {habits.filter((h) => h.type === 'value').length > 0 ? (
                <optgroup label="Messwert (Zahl)">
                  {habits
                    .filter((h) => h.type === 'value')
                    .map((h) => (
                      <option key={h.id} value={`m:${h.id}`}>
                        {h.name}
                        {h.unit ? ` (${h.unit})` : ''}
                      </option>
                    ))}
                </optgroup>
              ) : null}
            </select>
          </label>
          {metricHabit ? (
            <div className="space-y-2">
              <div role="group" aria-label="Zielrichtung" className="grid grid-cols-2 gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5">
                {(
                  [
                    ['down', 'Weniger ist besser'],
                    ['up', 'Mehr ist besser'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={direction === id}
                    onClick={() => setDirection(id)}
                    className={cn(
                      'h-8 rounded-md px-1 text-[11px] transition-colors',
                      direction === id ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="block text-[11px] text-muted-foreground">
                Startwert für Fortschritt (optional — sonst erster Eintrag)
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={startValue}
                  onChange={(e) => setStartValue(e.target.value)}
                  placeholder="z. B. 78,9"
                  aria-label="Startwert Ziel"
                  className="mt-1 h-9 w-full rounded-lg border border-border/60 bg-background px-2 text-xs text-foreground"
                />
              </label>
            </div>
          ) : null}
          <div className="flex gap-2">
            <label className="flex-1 text-[11px] text-muted-foreground">
              Start
              <input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                aria-label="Startdatum"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground"
              />
            </label>
            <label className="flex-1 text-[11px] text-muted-foreground">
              Zieltermin (optional)
              <input
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                aria-label="Zieltermin"
                className="mt-1 h-9 w-full rounded-lg border border-input bg-background px-2 text-xs text-foreground"
              />
            </label>
          </div>
          <div>
            <div className="mb-1 text-[11px] font-medium text-muted-foreground">Meilensteine / Checkpoints</div>
            <ul className="space-y-1">
              {milestones.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5 text-xs">
                  <span className={cn('truncate', m.done && 'text-muted-foreground line-through')}>{m.title}</span>
                  <button
                    type="button"
                    aria-label={`Meilenstein entfernen: ${m.title}`}
                    onClick={() => setMilestones((prev) => prev.filter((x) => x.id !== m.id))}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-1.5 flex gap-1.5">
              <input
                value={msInput}
                onChange={(e) => setMsInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addMs();
                  }
                }}
                placeholder="Neuer Meilenstein"
                aria-label="Neuer Meilenstein"
                className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs"
              />
              <Button type="button" variant="outline" size="sm" className="h-9" onClick={addMs}>
                <Plus className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
          <CalendarSelect value={calId} onChange={setCalId} calendars={calendars} />
          {calId ? <SharedHint calendarId={calId} calendars={calendars} /> : null}
          <p className="text-[11px] text-muted-foreground">
            Startdatum leer = heute; Zieltermin leer = kein Tempo-Check.
          </p>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={!title.trim() || saving} onClick={() => void save()}>
            Speichern
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
