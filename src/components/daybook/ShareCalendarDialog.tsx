// Teilen über Einladungscode (v4): Code erzeugen, Code einlösen.
import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/useToast';
import * as sync from '@/lib/sync';
import type { Calendar } from '@/lib/types';

export interface ShareContact {
  pubkey: string;
  name?: string;
}

export interface ShareCalendarDialogProps {
  open: boolean;
  calendar: Calendar;
  onOpenChange: (open: boolean) => void;
  onAdd: (...args: unknown[]) => unknown | Promise<unknown>;
  onRole: (...args: unknown[]) => unknown | Promise<unknown>;
  onRemove: (...args: unknown[]) => unknown | Promise<unknown>;
  onResendKeys: (...args: unknown[]) => unknown | Promise<unknown>;
  contacts?: ShareContact[];
}

export function ShareCalendarDialog({ open, calendar, onOpenChange, contacts = [] }: ShareCalendarDialogProps) {
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [members, setMembers] = useState<{ account: string; role: string }[]>([]);

  const loadMembers = () =>
    void sync.membersOf(calendar.id).then(setMembers).catch(() => setMembers([]));

  useEffect(loadMembers, [calendar.id]);

  const text = () =>
    `Daybook: Kalender „${calendar.name}“ mit dir geteilt. Code: ${code} — in Daybook unter „Code einlösen“ eingeben (7 Tage gültig).`;

  async function handOver(to?: string) {
    if (!code) return;
    const body = to ? `${text()}\n\nFür: ${to}` : text();
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Daybook-Kalender', text: body });
        return;
      }
    } catch {
      /* abgebrochen — dann kopieren */
    }
    try {
      await navigator.clipboard.writeText(body);
      toast({ title: 'Text kopiert', description: 'Jetzt in WhatsApp o. Ä. einfügen.' });
    } catch {
      toast({ title: 'Kopieren ging nicht', description: 'Code von Hand abschreiben.' });
    }
  }

  async function make() {
    setBusy(true);
    try {
      setCode(await sync.createInvite(window.__daybookIdentity!, calendar.id, 'write'));
      await sync.round(window.__daybookIdentity!);
    } catch (err) {
      toast({ title: 'Code fehlgeschlagen', description: err instanceof Error ? err.message : '' });
    } finally {
      setBusy(false);
    }
  }

  async function redeem() {
    setBusy(true);
    try {
      await sync.redeemInvite(window.__daybookIdentity!, invite.trim().toUpperCase());
      toast({ title: 'Kalender eingelöst' });
      setInvite('');
      onOpenChange(false);
    } catch (err) {
      toast({ title: 'Code ungültig', description: err instanceof Error ? err.message : '' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Teilen · {calendar.name}</DialogTitle>
          <DialogDescription>
            Code erzeugen und weitergeben — 7 Tage gültig. Wer ihn einlöst, sieht den Kalender und schreibt mit.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Button onClick={() => void make()} disabled={busy}>Code erzeugen</Button>
          {code ? <p className="rounded bg-muted p-2 text-center font-mono text-lg">{code}</p> : null}
          {code ? (
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-xs font-medium">Weitergeben</p>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="outline" onClick={() => void handOver()}>
                  Code teilen
                </Button>
                {contacts.slice(0, 6).map((c) => (
                  <Button key={c.pubkey} size="sm" variant="ghost" onClick={() => void handOver(c.name || c.pubkey)}>
                    {c.name || c.pubkey.slice(0, 8)}
                  </Button>
                ))}
              </div>
              <textarea
                readOnly
                rows={3}
                className="w-full rounded border border-border/60 bg-background p-1 text-[11px]"
                value={text()}
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          ) : null}
          {members.length > 0 ? (
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-xs font-medium">Zugriff ({members.length})</p>
              {members.map((m) => (
                <div key={m.account} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-mono">{m.account.slice(0, 10)}…</span>
                  <span className="text-muted-foreground">{m.role === 'write' ? 'schreiben' : 'lesen'}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-11 w-11 shrink-0 p-0"
                    aria-label={`Zugriff für ${m.account.slice(0, 8)} entziehen`}
                    onClick={() => void sync.revokeAccess(calendar.id, m.account).then(loadMembers)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
          <div className="flex gap-2">
            <input
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              placeholder="Code einlösen"
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
            <Button size="sm" onClick={() => void redeem()} disabled={busy || !invite.trim()}>Einlösen</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
