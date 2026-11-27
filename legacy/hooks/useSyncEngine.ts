// Publishes encrypted drafts and drains the outbox. One instance per app (see
// SyncStatus): it installs the relay sender while a user is logged in and clears
// it at logout, so local-only use keeps working untouched.
import { useCallback, useEffect, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { flushOutbox, pendingEntries, retryOutboxNow, setSender, setSignedSender, subscribe } from '@/lib/nostr/publish';
import type { OutboxEntry } from '@/lib/nostr/outbox';
import type { NostrEvent } from '@nostrify/nostrify';
import { publishToRelays } from '@/lib/nostr/relayReport';
import { getWriteRelays } from '@/lib/nostr/writeRelays';
import { publishVerified } from '@/lib/nostr/verifiedSend';
import { postDebug } from '@/lib/debugLog';
import { withSignerTimeout } from '@/lib/signerGuard';
import {
  describePublishStatus,
  getPublishStatus,
  recordPublishReport,
  subscribePublishStatus,
  type PublishStatusSnapshot,
} from '@/lib/nostr/publishStatus';

/** How often a due outbox entry is retried while the tab stays open. */
const RETRY_INTERVAL_MS = 20_000;

export type SyncStatus = 'local' | 'ok' | 'offline' | 'pending' | 'error';

export interface SyncEngine {
  status: SyncStatus;
  pending: number;
  lastError: string | null;
  retryNow: () => void;
  /** Ergebnis des letzten Sendeversuchs, pro Relay. */
  lastReport: PublishStatusSnapshot | null;
  /** Kurztext dazu, z. B. "2/3 Relays bestätigt · abgelehnt: …". */
  reportSummary: string | null;
}

export function useSyncEngine(): SyncEngine {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  const [, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastReport, setLastReport] = useState<PublishStatusSnapshot | null>(() => getPublishStatus());

  const refresh = useCallback(() => {
    pendingEntries()
      .then(setEntries)
      .catch(() => setEntries([]));
  }, []);

  // Sender: sign with the user's signer, publish to the write relays.
  useEffect(() => {
    if (!user) {
      setSender(null);
      setSignedSender(null);
      return;
    }
    // Der Sendeweg der App: senden je Relay, dann RUECKLESEN — "erledigt" ist
    // ein Event erst, wenn ein Relay es auch wieder ausliefert (Runde 36,
    // FIX A). Feldbefund: Zeilen erreichten die Relays, Termine und Wraps
    // desselben Tages kamen nirgends an, kein Geraet meldete es. Nicht
    // bestätigte Publishes landen ueber den Wurf in der Outbox ("N
    // Aenderungen warten"), Backoff und Start-Fortsetzung heilen sie.
    const publishEvent = async (event: NostrEvent): Promise<void> => {
      const relays = getWriteRelays();
      const canTargetRelays = typeof (nostr as { relay?: unknown }).relay === 'function';
      if (!canTargetRelays || relays.length === 0) {
        // Pool ohne gezielte Relay-Ansprache (nur exotische Implementierungen
        // — der echte NPool kann immer targeten): Aggregate wie bisher.
        await nostr.event(event, { signal: AbortSignal.timeout(10_000) });
        return;
      }
      const dTag = event.tags.find(([name]) => name === 'd')?.[1];
      const result = await publishVerified(event, {
        publish: () =>
          publishToRelays(
            (url, ev, options) => nostr.relay(url).event(ev, options),
            relays,
            event,
            { timeoutMs: 10_000 },
          ),
        readBack: async (report, filters) => {
          const reads = await Promise.allSettled(
            report.confirmedRelays.map((url) =>
              nostr.relay(url).query(filters as never, { signal: AbortSignal.timeout(10_000) }),
            ),
          );
          return reads.map((read, i) => ({
            url: report.confirmedRelays[i],
            events: read.status === 'fulfilled' ? read.value : [],
          }));
        },
        onStep: (step) => {
          // Nur das Ende zaehlt: ein unbestätigter Publish muss auf dem
          // Server sichtbar sein (Telemetrie), hunderte Bestätigungen nicht.
          if (step.phase === 'unconfirmed') {
            postDebug({
              step: 'publish-unconfirmed',
              kind: event.kind,
              d: dTag,
              summary: step.summary ?? '',
              attempts: step.attempt,
            });
          }
        },
      });
      if (result.report) recordPublishReport(result.report, event.id);
      if (!result.visible) {
        throw new Error(`Nicht bestätigt auf den Relays (${result.report?.summary ?? 'kein Relay hat geantwortet'})`);
      }
    };

    setSender(async (draft) => {
      // Hart begrenzt (Runde 39): ein Bunker-signEvent ohne Antwort sonst
      // ewig — der Timeout wirft, publishDraft parkt den Entwurf in der
      // Warteschleife, und der Retry holt ihn, sobald der Signer antwortet.
      const event = await withSignerTimeout(user.signer.signEvent({ ...draft }), 12_000, 'signEvent');
      await publishEvent(event);
      return event.id;
    });
    // Gift wraps are already signed by a throwaway key: publish as they are.
    setSignedSender(async (event) => {
      await publishEvent(event);
    });
    return () => {
      setSender(null);
      setSignedSender(null);
    };
  }, [user, nostr]);

  useEffect(() => {
    refresh();
    return subscribe(refresh);
  }, [refresh]);

  // Der Sender legt den Report ab; die Anzeige folgt ihm.
  useEffect(() => subscribePublishStatus(() => setLastReport(getPublishStatus())), []);

  // Connectivity: the retry loop only runs while something is queued.
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    if (!user || !online || entries.length === 0) return;
    const timer = window.setInterval(() => {
      setBusy(true);
      flushOutbox()
        .then((result) => {
          if (result && result.failed > 0) setLastError('Senden fehlgeschlagen');
          else setLastError(null);
        })
        .catch(() => setLastError('Senden fehlgeschlagen'))
        .finally(() => setBusy(false));
    }, RETRY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [user, online, entries.length]);

  // A fresh login retries what piled up while logged out.
  useEffect(() => {
    if (!user || !online) return;
    flushOutbox().catch(() => undefined);
  }, [user, online]);

  const retryNow = useCallback(() => {
    retryOutboxNow()
      .then(() => flushOutbox())
      .then((result) => setLastError(result && result.failed > 0 ? 'Senden fehlgeschlagen' : null))
      .catch(() => setLastError('Senden fehlgeschlagen'));
  }, []);

  // "pending" is a waiting state, not a failure: entries only ever leave the
  // queue after a successful publish.
  let status: SyncStatus;
  if (!user) status = 'local';
  else if (!online) status = 'offline';
  else if (entries.length > 0) status = 'pending';
  else if (lastError) status = 'error';
  else status = 'ok';

  return {
    status,
    pending: entries.length,
    lastError,
    retryNow,
    lastReport,
    reportSummary: describePublishStatus(lastReport),
  };
}
