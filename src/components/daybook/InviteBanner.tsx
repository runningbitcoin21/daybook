import { useEffect, useState } from 'react';
import { nip19 } from 'nostr-tools';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { acceptV5InviteById, declineV5Invite, listV5Invites, type PendingV5Invite } from '@/lib/nostr/syncv5';

/** Standard Nostr invite flow: gift-wrapped invite arrives silently, accept here. */
export function InviteBanner() {
  const [items, setItems] = useState<PendingV5Invite[]>([]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void listV5Invites().then((l) => { if (alive) setItems(l); }).catch(() => { if (alive) setItems([]); });
    };
    refresh();
    const iv = window.setInterval(refresh, 8000);
    window.addEventListener('daybook5:ready', refresh);
    return () => { alive = false; window.clearInterval(iv); window.removeEventListener('daybook5:ready', refresh); };
  }, []);

  if (items.length === 0) return null;

  return (
    <div className="fixed inset-x-0 top-2 z-50 mx-auto flex w-[calc(100%-1.5rem)] max-w-md flex-col gap-1.5">
      {items.map((inv) => {
        let who = inv.sender.slice(0, 12) + '…';
        try { who = nip19.npubEncode(inv.sender).slice(0, 12) + '…'; } catch { /* raw hex */ }
        return (
          <div
            key={inv.id}
            role="status"
            className="flex items-center gap-2 rounded-xl border border-primary/40 bg-card/95 px-3 py-2 shadow-lg backdrop-blur"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">Einladung: {inv.name || inv.cal.slice(0, 8)}</p>
              <p className="truncate font-mono text-[10px] text-muted-foreground">von {who} · {inv.role === 'read' ? 'lesen' : 'schreiben'}</p>
            </div>
            <Button
              size="sm"
              className="h-8 shrink-0 text-xs"
              onClick={() => { void acceptV5InviteById(inv.id).then(() => window.dispatchEvent(new Event('daybook5:ready'))); }}
            >
              <Check className="size-3.5" aria-hidden="true" /> Annehmen
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 shrink-0 text-xs"
              aria-label="Einladung ablehnen"
              onClick={() => { void declineV5Invite(inv.id).then(() => setItems((l) => l.filter((x) => x.id !== inv.id))); }}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
