// Round-3 point-0 regression guard: two series created one after another keep
// their OWN intervals. The user reported the daily series appearing every 5th
// day ("each series should follow its own interval") — suspected state mixing
// between the two dialog sessions. The engines were verified clean (pure
// probes); this test pins the dialog path: every open starts from a fresh
// draft, and editing loads the task's own values.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { TaskDialog } from './TaskDialog';
import type { Recurrence, Task } from '@/lib/types';

interface Draft {
  title: string;
  notes: string;
  due: string | null;
  recurrence: Recurrence;
}

// jsdom lacks a few DOM APIs Radix relies on.
const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

function Harness(props: { tasks: Task[]; onSave: (d: Draft) => void }) {
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState<Task | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const openEdit = (t: Task) => {
    setTask(t);
    setDue(null);
    setOpen(true);
  };
  const openNew = (d: string | null) => {
    setTask(null);
    setDue(d);
    setOpen(true);
  };
  return (
    <div>
      <button type="button" onClick={() => openNew(null)}>
        new-no-date
      </button>
      <button type="button" onClick={() => openEdit(props.tasks[0])}>
        edit-first
      </button>
      {open ? (
        <TaskDialog
          open
          task={task}
          defaultDue={due}
          onOpenChange={setOpen}
          onSave={props.onSave}
          onRemove={() => {}}
        />
      ) : null}
    </div>
  );
}

const mkTask = (over: Partial<Task>): Task => ({
  id: 'a',
  title: 'A',
  notes: '',
  due: '2026-11-01',
  recurrence: { freq: 'none' },
  subtasks: [],
  done: false,
  completedAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

async function pickDaily(): Promise<void> {
  const trigger = screen.getByLabelText('Wiederholung wählen');
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const option = await screen.findByRole('option', { name: 'Täglich' }, { timeout: 2000 });
  fireEvent.click(option);
}

function saveDraft(sink: Draft[]): void {
  fireEvent.click(screen.getByText('Speichern'));
  expect(sink.length).toBeGreaterThan(0);
}

afterEach(cleanup);

describe('TaskDialog: two series in a row keep their own intervals', () => {
  it('creating daily/5 first does not leak its interval into the next series', async () => {
    const saved: Draft[] = [];
    const taskA = mkTask({ id: 'a', title: 'Alle fuenf Tage', recurrence: { freq: 'daily', interval: 5 } });
    render(<Harness tasks={[taskA]} onSave={(d) => saved.push(d)} />);

    // Series 1: daily, every 5 days.
    fireEvent.click(screen.getByText('new-no-date'));
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Serie Fuenf' } });
    await pickDaily();
    fireEvent.change(screen.getByLabelText('Alle wie viele Tage?'), { target: { value: '5' } });
    saveDraft(saved);
    expect(saved[0].recurrence).toEqual({ freq: 'daily', interval: 5 });

    // Series 2: daily, interval untouched — must be 1, not 5.
    fireEvent.click(screen.getByText('new-no-date'));
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Serie Taeglich' } });
    await pickDaily();
    const interval = screen.getByLabelText('Alle wie viele Tage?') as HTMLInputElement;
    expect(interval.value).toBe('1');
    saveDraft(saved);
    expect(saved[1].recurrence).toEqual({ freq: 'daily', interval: 1 });
  });

  it('editing a series loads its own interval and preserves it on save', () => {
    const saved: Draft[] = [];
    const taskA = mkTask({ id: 'a', title: 'Alle fuenf Tage', recurrence: { freq: 'daily', interval: 5 } });
    render(<Harness tasks={[taskA]} onSave={(d) => saved.push(d)} />);

    fireEvent.click(screen.getByText('edit-first'));
    const interval = screen.getByLabelText('Alle wie viele Tage?') as HTMLInputElement;
    expect(interval.value).toBe('5');
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'A umbenannt' } });
    saveDraft(saved);
    expect(saved[0].recurrence).toEqual({ freq: 'daily', interval: 5 });
    expect(saved[0].title).toBe('A umbenannt');
  });
});
