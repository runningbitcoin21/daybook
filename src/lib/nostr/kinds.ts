// Nostr-native v5 item model. One addressable event per item; habit logs per day.
export const KINDS = {
  calendar: 30300,
  event: 30301,
  task: 30302,
  note: 30303,
  habit: 30304,
  habitLog: 30305,
  goal: 30306,
  contact: 30307,
  share: 30310,
  delete: 5,
} as const;

export type ItemType = 'calendar' | 'event' | 'task' | 'note' | 'habit' | 'habitLog' | 'goal' | 'contact';

const KIND_TO_TYPE: Record<number, ItemType> = {
  [KINDS.calendar]: 'calendar',
  [KINDS.event]: 'event',
  [KINDS.task]: 'task',
  [KINDS.note]: 'note',
  [KINDS.habit]: 'habit',
  [KINDS.habitLog]: 'habitLog',
  [KINDS.goal]: 'goal',
  [KINDS.contact]: 'contact',
};

export function typeForKind(kind: number): ItemType | null {
  return KIND_TO_TYPE[kind] ?? null;
}

export function kindForType(type: ItemType): number {
  return KINDS[type];
}

/** Stable `d` tag. Habit logs are per day: `habit:<habitId>:<YYYY-MM-DD>`. */
export function addressFor(type: ItemType, id: string, iso?: string): string {
  switch (type) {
    case 'calendar': return `cal:${id}`;
    case 'event': return `ev:${id}`;
    case 'task': return `task:${id}`;
    case 'note': return `note:${id}`;
    case 'habit': return `habit:${id}`;
    case 'habitLog': {
      if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('habitLog needs YYYY-MM-DD');
      return `habit:${id}:${iso}`;
    }
    case 'goal': return `goal:${id}`;
    case 'contact': return `contact:${id}`;
  }
}

export const SCHEMA_TAG = 'v5';
