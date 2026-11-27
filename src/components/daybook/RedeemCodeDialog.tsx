// Kalendercode einlösen — innerhalb der App, beliebig oft für weitere Kalender.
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

export interface RedeemCodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void | Promise<void>;
}

export function RedeemCodeDialog({ open, onOpenChange, onDone }: RedeemCodeDialogProps) {
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  async function redeem() {
    const identity = window.__daybookIdentity;
    if (!identity) return;
    setBusy(true);
    try {
      await sync.redeemInvite(identity, code.trim().toUpperCase());
      await sync.round(identity);
      await sync.pullForeign(identity, await sync.joinedShares());
      await onDone();
      setCode('');
      onOpenChange(false);
      toast({ title: 'Kalender hinzugefügt' });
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
          <DialogTitle>Kalendercode einlösen</DialogTitle>
          <DialogDescription>
            Fügt den Kalender zum Konto hinzu. Mehrere Codes nacheinander sind möglich.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <input
            className="h-9 w-full rounded-md border bg-background px-2 font-mono text-sm uppercase"
            placeholder="Code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
          <Button size="sm" onClick={() => void redeem()} disabled={busy || !code.trim()}>
            {busy ? '…' : 'Einlösen'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
