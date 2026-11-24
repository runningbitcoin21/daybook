// Paging past relay limits.
//
// Relays cap a REQ at a few hundred events and answer newest first. A single
// query therefore silently drops the oldest entries of a full calendar — the
// symptom is a second device showing "some" imported entries, with the number
// varying by relay and timing. Every history read must page with `until`.
import type { NostrEvent, NPool } from '@nostrify/nostrify';

/** One relay page. */
export const HISTORY_PAGE = 500;

/** Hard stop for the paging loop (500 × 40 = 20 000 entries per filter). */
export const HISTORY_MAX_PAGES = 40;

export type HistoryFilter = { kinds: number[]; [tag: string]: string[] | number[] | number };

/**
 * All events of one filter, paged past the relay limits — no `since` window:
 * a calendar is read completely, however old it is.
 *
 * A relay that ignores `until` cannot loop forever: a page without a single
 * new event either retries one second further back or ends the loop.
 */
export async function queryAllHistory(
  nostr: NPool,
  filter: HistoryFilter | HistoryFilter[],
  signal?: AbortSignal,
): Promise<NostrEvent[]> {
  const filters = Array.isArray(filter) ? filter : [filter];
  const found = new Map<string, NostrEvent>();
  let until: number | undefined;
  for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
    const batch = await nostr.query(
      [
        ...filters.map(
          (f) =>
            ({ ...f, limit: HISTORY_PAGE, ...(until !== undefined ? { until } : {}) }) as never,
        ),
      ],
      { signal },
    );
    let oldest = Number.POSITIVE_INFINITY;
    let fresh = 0;
    for (const ev of batch) {
      if (ev.created_at < oldest) oldest = ev.created_at;
      if (!found.has(ev.id)) {
        found.set(ev.id, ev);
        fresh += 1;
      }
    }
    if (batch.length < HISTORY_PAGE || !Number.isFinite(oldest)) break;
    if (fresh === 0) {
      // A whole page of already known events: timestamps collide at the page
      // boundary. Step one second back; if that yields nothing again, done.
      if (until === oldest - 1) break;
      until = oldest - 1;
      continue;
    }
    until = oldest;
  }
  return [...found.values()];
}
