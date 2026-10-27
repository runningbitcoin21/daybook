import { useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { CalendarDays, Lock } from 'lucide-react';
import { LoginArea } from '@/components/auth/LoginArea';
import { DayCalendar } from '@/components/daybook/DayCalendar';
import { IcsControls } from '@/components/daybook/IcsControls';
import { TaskDialog } from '@/components/daybook/TaskDialog';
import { TaskPanel } from '@/components/daybook/TaskPanel';
import { Skeleton } from '@/components/ui/skeleton';
import { dueForBucket, useDaybook } from '@/hooks/useDaybook';
import { useToast } from '@/hooks/useToast';
import { todayISO } from '@/lib/date';
import { tasksToIcs } from '@/lib/ics';
import type { Recurrence, Subtask, Task } from '@/lib/types';

interface DialogDraft {
  title: string;
  notes: string;
  due: string | null;
  recurrence: Recurrence;
}

const Index = () => {
  useSeoMeta({
    title: 'Daybook — Kalender & Aufgaben',
    description:
      'Private Kalender- und Aufgaben-App: Termine aus ICS-Upload, Aufgaben mit Heute/Morgen/Irgendwann, Wiederholungen und ICS-Export.',
  });

  const { toast } = useToast();
  const daybook = useDaybook();
  const today = todayISO();

  const [selectedDay, setSelectedDay] = useState(today);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTask, setDialogTask] = useState<Task | null>(null);
  const [dialogDue, setDialogDue] = useState<string | null>(null);

  const openEdit = (task: Task) => {
    setDialogTask(task);
    setDialogDue(null);
    setDialogOpen(true);
  };

  const openNew = (due: string | null) => {
    setDialogTask(null);
    setDialogDue(due);
    setDialogOpen(true);
  };

  const handleSave = (draft: DialogDraft) => {
    if (dialogTask) {
      daybook.updateTask(dialogTask.id, draft);
    } else {
      daybook.addTask(draft);
    }
  };

  const handleUpdateSubtasks = (task: Task, subtasks: Subtask[]) => {
    daybook.setSubtasks(task.id, subtasks);
  };

  const handleImport = (name: string, raw: string) => {
    void daybook.importIcs(name, raw).then((warnings) => {
      toast({
        title: `Kalender importiert: ${name}`,
        description:
          warnings.length > 0
            ? warnings.slice(0, 3).join(' · ')
            : 'Termine erscheinen in der Tagesansicht.',
      });
    });
  };

  const handleExport = () => {
    const ics = tasksToIcs(daybook.tasks);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `daybook-aufgaben-${today.replace(/-/g, '')}.ics`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast({ title: 'ICS exportiert', description: `${daybook.tasks.length} Aufgabe(n) als VTODO.` });
  };

  if (!daybook.ready) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
        <Skeleton className="h-10 w-48" />
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-2">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
          >
            <CalendarDays className="size-4" />
          </span>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold leading-tight tracking-tight">Daybook</h1>
            <p className="text-xs text-muted-foreground">Kalender &amp; Aufgaben</p>
          </div>
          <span className="hidden items-center gap-1.5 rounded-full border border-emerald-700/25 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-800 md:inline-flex dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300">
            <Lock className="size-3" aria-hidden="true" />
            Nur auf diesem Gerät
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <IcsControls
              sources={daybook.sources}
              taskCount={daybook.tasks.length}
              onImport={handleImport}
              onRemoveSource={daybook.removeSource}
              onExport={handleExport}
            />
            <LoginArea className="max-w-44" />
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl items-start gap-4 px-4 py-6 sm:gap-6 lg:grid-cols-2">
        <DayCalendar
          selectedDay={selectedDay}
          today={today}
          events={daybook.calendar.events}
          sources={daybook.sources}
          tasks={daybook.tasks}
          onSelectDay={setSelectedDay}
          onToggleTask={daybook.toggleTaskDone}
          onEditTask={openEdit}
          onRemoveTask={daybook.removeTask}
          onUpdateSubtasks={handleUpdateSubtasks}
          onMoveTask={daybook.moveTask}
          onAddTaskForDay={(due) => openNew(due)}
        />
        <div className="space-y-4">
          <TaskPanel
            tasks={daybook.tasks}
            today={today}
            onQuickAdd={(title, bucket) =>
              daybook.addTask({ title, due: dueForBucket(bucket, today) })
            }
            onToggle={daybook.toggleTaskDone}
            onEdit={openEdit}
            onRemove={daybook.removeTask}
            onUpdateSubtasks={handleUpdateSubtasks}
            onMove={daybook.moveTask}
          />
          <button
            type="button"
            onClick={() => openNew(null)}
            className="w-full rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-foreground"
          >
            Neue Aufgabe ohne Datum anlegen
          </button>
        </div>
      </main>

      {dialogOpen ? (
        <TaskDialog
          open
          task={dialogTask}
          defaultDue={dialogDue}
          onOpenChange={setDialogOpen}
          onSave={handleSave}
          onRemove={daybook.removeTask}
        />
      ) : null}
    </div>
  );
};

export default Index;
