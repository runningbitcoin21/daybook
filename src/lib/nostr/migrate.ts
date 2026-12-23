import type { Event as NostrEvent, EventTemplate } from 'nostr-tools';
import type { Row } from '@/lib/db';
import { buildItemDraft } from './codec';
import type { ItemType } from './kinds';
import { addressFor } from './kinds';
import type { NostrSigner } from './signer';
import { encryptWithKey } from './sharing';

export interface MigrationKey {
  key: string; // base64url calendar key
  epoch: number;
}

export interface MigrateV4Options {
  signer: NostrSigner;
  /** Key for a calendar id; `''` = master (private/not-shared rows). */
  keyFor: (cal: string) => MigrationKey | null;
  /** Overrides the habit log account dimension if rows don't carry one. */
  account?: string;
  /** Base timestamp (seconds) when a row has no updatedAt. */
  nowSec?: number;
}

export interface MigratedRef {
  type: ItemType;
  id: string;
  iso?: string;
  cal: string;
  epoch: number;
  d: string;
  eventId: string;
}

export interface MigrationResult {
  events: NostrEvent[];
  refs: MigratedRef[];
  counts: Record<ItemType, number>;
  skipped: { kind: string; id: string; reason: string }[];
}

const KIND_MAP: Partial<Record<Row['kind'], ItemType>> = {
  calendars: 'calendar',
  events: 'event',
  tasks: 'task',
  notes: 'note',
  habits: 'habit',
  goals: 'goal',
  contacts: 'contact',
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Convert legacy v4 rows to signed v5 addressable events with encrypted bodies.
 * Deterministic: same rows + keys + signer => same event ids (safe to re-run).
 * Habit month rows are split into one event per logged day.
 */
export async function migrateV4Rows(rows: Row[], opts: MigrateV4Options): Promise<MigrationResult> {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const signerPub = await opts.signer.getPublicKey();
  if (!signerPub) throw new Error('signer has no pubkey');
  const counts: Record<ItemType, number> = { calendar: 0, event: 0, task: 0, note: 0, habit: 0, habitLog: 0, goal: 0, contact: 0 };
  const skipped: MigrationResult['skipped'] = [];
  const events: NostrEvent[] = [];
  const refs: MigratedRef[] = [];

  const sorted = [...rows].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));

  const emit = async (type: ItemType, id: string, iso: string | undefined, cal: string, body: Record<string, unknown>, updatedAt: number) => {
    const key = opts.keyFor(cal);
    if (!key) {
      skipped.push({ kind: type, id: iso ? `${id}:${iso}` : id, reason: cal ? `no key for calendar ${cal}` : 'no master key' });
      return;
    }
    const createdAt = updatedAt > 0 ? Math.floor(updatedAt / 1000) : nowSec;
    const d = addressFor(type, id, iso);
    const rev = updatedAt > 0 ? updatedAt : createdAt * 1000;
    const draft = buildItemDraft({
      type, id, iso, cal, body, epoch: key.epoch, rev,
      createdAt, encryptedContent: encryptWithKey(key.key, JSON.stringify(body)),
    });
    const event = await opts.signer.signEvent(draft as EventTemplate);
    events.push(event);
    refs.push({ type, id, iso, cal, epoch: key.epoch, d, eventId: event.id });
    counts[type] += 1;
  };

  for (const row of sorted) {
    if (row.kind === 'habitLogs') {
      const data = row.data ?? {};
      const habitId = String(data.habitId ?? '');
      const account = String(data.account ?? opts.account ?? '');
      const entries = (data.entries && typeof data.entries === 'object' ? data.entries : {}) as Record<string, unknown>;
      const month = String(data.month ?? '');
      if (!habitId) {
        skipped.push({ kind: row.kind, id: row.id, reason: 'missing habitId' });
        continue;
      }
      const isos = Object.keys(entries).sort();
      if (isos.length === 0) {
        skipped.push({ kind: row.kind, id: row.id, reason: 'empty log' });
        continue;
      }
      for (const iso of isos) {
        const raw = entries[iso];
        const value = typeof raw === 'number' ? raw : Number(raw);
        if (!ISO.test(iso) || !Number.isFinite(value)) {
          skipped.push({ kind: row.kind, id: `${row.id}:${iso}`, reason: 'invalid entry' });
          continue;
        }
        // account joins the id so two people can track the same shared habit
        const id = account ? `${habitId}:${account}` : habitId;
        await emit('habitLog', id, iso, row.ref || '', {
          habitId, account, value, month, logId: row.id, updatedAt: row.updatedAt,
        }, row.updatedAt);
      }
      continue;
    }

    const type = KIND_MAP[row.kind];
    if (!type) {
      skipped.push({ kind: row.kind, id: row.id, reason: 'unsupported kind' });
      continue;
    }
    const body = { ...(row.data ?? {}) };
    // calendars are encrypted with their own calendar key and tagged with their id
    const cal = type === 'calendar' ? row.id : (row.ref || String(body.calendarId ?? '') || '');
    await emit(type, row.id, undefined, cal, body, row.updatedAt);
  }

  return { events, refs, counts, skipped };
}
