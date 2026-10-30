// Cleaning up orphan versions of published entries.
//
// An entry's `d` tag carries its identity *as an address*. Whenever a start
// moves (an edited imported occurrence, a series whose export came back with a
// shifted DTSTART), the new version is published under the new address while
// the old event keeps sitting on the relays: a replaceable event only replaces
// the same `d`. Any reader that stores relay rows then shows the occurrence
// twice — the "too many entries on the other device" field report.
//
// Two guards make up for it:
//
// * the writer deletes the previous address whenever it changes (see
//   `useDaybook`), and
// * this repair pass sweeps what earlier builds left behind: per logical
//   occurrence it keeps the newest version, deletes the older ones and
//   republishes the local state if the relay's newest copy is behind.
//
// Only entries the user themselves authored are touched, and only versions of
// occurrences that still exist locally — a lone relay row (a calendar filled on
// another device, a wiped local store) is never deleted just because this
// device does not derive it. The pass is idempotent: a second run finds one
// version per occurrence and publishes nothing.
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import type { ManualEvent } from '../types';
import { EVENT_DATE_KIND, EVENT_TIME_KIND, parseNip52 } from './nip52';

/** An address reference for one published version. */
export interface Version {
  id: string;
  address: string;
}

export interface RepairOptions {
  signal?: AbortSignal;
  key: string;
  calendarId: string;
  /** Logical identities (and ids) this device still holds for the calendar. */
  current: Set<string>;
  /**
   * Occurrence keys the calendar's sources produce today. A mirror row whose
   * key is missing here belongs to a version that is no longer current (the
   * series was re-anchored, the occurrence was deleted) — every version of it
   * goes, on the relays and locally.
   */
  derived?: Set<string>;
  /** Local rows by logical identity, so the newest local state can go out. */
  localByIdentity: Map<string, ManualEvent>;
  /** Publishes one local row again (the caller signs and sends it). */
  republish: (row: ManualEvent) => Promise<unknown>;
  /** Sends one NIP-09 deletion covering all given versions. */
  deleteVersions: (versions: Version[]) => Promise<unknown>;
  /** Drops a local row whose published occurrence no longer exists. */
  removeLocal?: (row: ManualEvent) => Promise<unknown>;
  /** Versions younger than this are left alone (another device may be ahead). */
  graceMs?: number;
  now?: number;
}

export interface RepairResult {
  /** Versions deleted as superseded. */
  deleted: number;
  /** Rows republished because the relay's copy was older than the local one. */
  republished: number;
  /** Logical occurrences inspected. */
  inspected: number;
  /** Occurrences purged entirely because they no longer exist locally. */
  purged: number;
}

/** `kind:pubkey:d` address of a published version of `row`. */
export function versionAddress(row: ManualEvent, pubkey: string): string {
  const kind = row.allDay ? EVENT_DATE_KIND : EVENT_TIME_KIND;
  return `${kind}:${pubkey}:${row.nostrD ?? row.id}`;
}

/**
 * One sweep over a calendar's relay entries. Returns what happened; failures of
 * a single publish/delete are the caller's to log (every call is best-effort).
 */
export async function repairCalendar(
  nostr: NPool,
  ownPubkey: string,
  opts: RepairOptions,
): Promise<RepairResult> {
  const now = opts.now ?? Date.now();
  const grace = opts.graceMs ?? 10 * 60_000;
  const filter = {
    kinds: [EVENT_DATE_KIND, EVENT_TIME_KIND],
    '#a': [`31924:${ownPubkey}:${opts.calendarId}`],
    authors: [ownPubkey],
    limit: 1000,
  };
  const batch = await nostr.query([filter], { signal: opts.signal });

  // Newest first per logical occurrence; only the first one stays.
  const groups = new Map<string, NostrEvent[]>();
  for (const ev of batch) {
    if (ev.kind !== EVENT_DATE_KIND && ev.kind !== EVENT_TIME_KIND) continue;
    const d = ev.tags.find(([n]) => n === 'd')?.[1];
    if (!d) continue;
    const row = parseNip52(ev, opts.key, opts.calendarId);
    const identity = row?.logicalId ?? d;
    if (!groups.has(identity)) groups.set(identity, []);
    groups.get(identity)!.push(ev);
  }

  const result: RepairResult = { deleted: 0, republished: 0, inspected: 0, purged: 0 };
  for (const [identity, versions] of groups) {
    // Nothing local to compare against: keep whatever the relays have.
    if (!opts.current.has(identity)) continue;
    result.inspected += 1;
    versions.sort((a, b) => b.created_at - a.created_at);

    // A published copy of an occurrence that no longer exists (the series was
    // re-anchored, the occurrence was deleted): every version of it goes.
    if (opts.derived && identity.includes('#') && !opts.derived.has(identity)) {
      const toDelete = versions
        .filter((ev) => now - ev.created_at * 1000 > grace)
        .map((ev): Version => {
          const d = ev.tags.find(([n]) => n === 'd')?.[1] ?? '';
          return { id: ev.id, address: `${ev.kind}:${ownPubkey}:${d}` };
        });
      if (toDelete.length > 0) {
        await opts.deleteVersions(toDelete);
        result.deleted += toDelete.length;
        result.purged += 1;
        const local = opts.localByIdentity.get(identity);
        if (local) await opts.removeLocal?.(local);
      }
      continue;
    }

    const doomed = versions.slice(1);
    if (doomed.length > 0) {
      const toDelete = doomed
        .filter((ev) => now - ev.created_at * 1000 > grace)
        .map((ev): Version => {
          const d = ev.tags.find(([n]) => n === 'd')?.[1] ?? '';
          return { id: ev.id, address: `${ev.kind}:${ownPubkey}:${d}` };
        });
      if (toDelete.length > 0) {
        await opts.deleteVersions(toDelete);
        result.deleted += toDelete.length;
      }
    }

    // The relay's newest copy is behind the local state: send it again so the
    // surviving version really is the current one.
    const local = opts.localByIdentity.get(identity);
    if (!local) continue;
    const newest = versions[0];
    if (local.updatedAt > newest.created_at * 1000) {
      await opts.republish(local);
      result.republished += 1;
    }
  }
  return result;
}
