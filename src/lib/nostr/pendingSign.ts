// Offline-safe queue for item events whose remote signer (Amber/Bunker) did not answer.
// Local write intent is preserved: the signed draft is retried on every sync round / online.
import type { EventTemplate } from 'nostr-tools';

export interface PendingDraft {
  id: string;
  draft: EventTemplate;
  address: string;
  relays: string[];
  cal: string;
  epoch: number;
  createdAt: number;
}

const KEY = 'daybook5:pendingSign';

export class PendingSignError extends Error {
  constructor(readonly pendingId: string) {
    super('Signer nicht erreichbar — Entwurf gespeichert, wird nachgereicht.');
    this.name = 'PendingSignError';
  }
}

export function loadPending(): PendingDraft[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as PendingDraft[];
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.draft) : [];
  } catch { return []; }
}

function savePending(list: PendingDraft[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(list));
  } catch { /* ignore */ }
}

export function queuePending(entry: PendingDraft): void {
  const list = loadPending().filter((p) => p.address !== entry.address);
  list.push(entry);
  savePending(list.slice(-200));
}

export function dropPending(_id: string): void {
  // caller rewrites whole list via savePendingList
}

export function savePendingList(list: PendingDraft[]): void { savePending(list); }
