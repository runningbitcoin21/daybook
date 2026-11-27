// Teilen über Einladungscode (v4): Code erzeugen, Code einlösen.
import { useState } from 'react';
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

export function ShareCalendarDialog({ open, calendar, onOpenChange }: ShareCalendarDialogProps) {
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);

  async function make() {
    setBusy(true);
    try {
      setCode(await sync.createInvite(window.__daybookIdentity!, calendar.id, 'write'));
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
