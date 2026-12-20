// Teilen über Einladungscode (v4): Code erzeugen, Code einlösen.
import { useEffect, useState } from 'react';
import { Copy, Share2, Trash2 } from 'lucide-react';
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
import { isV5Active } from '@/lib/nostr/v5db';
import { acceptV5Invite, createV5Invite, revokeV5Member, v5Members } from '@/lib/nostr/syncv5';
import { v5Npub } from '@/lib/nostr/bootstrap';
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
  const v5 = isV5Active();
  const [v5Recipient, setV5Recipient] = useState('');
  const [v5Role, setV5Role] = useState<'write' | 'read'>('write');
  const [v5Link, setV5Link] = useState('');
  const [v5Code, setV5Code] = useState('');
  const [v5MemberList, setV5MemberList] = useState<string[]>([]);

  const loadMembers = () => {
    if (v5) {
      void v5Members().then(setV5MemberList).catch(() => setV5MemberList([]));
      return;
    }
    void sync.membersOf(calendar.id).then(setMembers).catch(() => setMembers([]));
  };

  useEffect(loadMembers, [calendar.id, v5]);

  async function makeV5() {
    setBusy(true);
    try {
      const res = await createV5Invite({
        calendarId: calendar.id, name: calendar.name,
        recipient: v5Recipient.trim() || undefined, role: v5Role,
      });
      setV5Code(res.code);
      setV5Link(res.link);
      toast({ title: 'Einladung erstellt', description: res.wraps.length ? `${res.wraps.length} Giftwrap an Relay` : 'Link teilen' });
    } catch (err) {
      toast({ title: 'Einladung fehlgeschlagen', description: err instanceof Error ? err.message : '' });
    } finally {
      setBusy(false);
    }
  }

  async function joinV5() {
    setBusy(true);
    try {
      const p = await acceptV5Invite(invite);
      toast({ title: 'Kalender beigetreten', description: `${p.cal.slice(0, 8)}… — wird gleich geladen` });
      setInvite('');
      window.dispatchEvent(new Event('daybook5:ready'));
      onOpenChange(false);
    } catch (err) {
      toast({ title: 'Link nicht erkannt', description: err instanceof Error ? err.message : '' });
    } finally {
      setBusy(false);
    }
  }

  async function revokeV5(member: string) {
    setBusy(true);
    try {
      const r = await revokeV5Member(calendar.id, member, calendar.name);
      toast({ title: `Zugriff entzogen · Epoch ${r.epoch}`, description: 'Neuer Key an alle übrigen verschickt' });
      loadMembers();
      window.dispatchEvent(new Event('daybook5:ready'));
    } catch (err) {
      toast({ title: 'Entziehen fehlgeschlagen', description: err instanceof Error ? err.message : '' });
    } finally {
      setBusy(false);
    }
  }

  async function shareV5() {
    if (!v5Code) return;
    const body = `Daybook: Kalender „${calendar.name}“ mit dir geteilt. Code: ${v5Code}`;
    try {
      if (navigator.share) { await navigator.share({ title: 'Daybook-Kalender', text: body }); return; }
    } catch { /* cancelled */ }
    try {
      await navigator.clipboard.writeText(body);
      toast({ title: 'Link kopiert' });
    } catch {
      toast({ title: 'Kopieren ging nicht', description: 'Link von Hand kopieren.' });
    }
  }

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
        {v5 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              Link + optional Giftwrap an npub. Key nur im Link-Fragment.
            </p>
            <div className="flex gap-2">
              <select
                aria-label="Rolle"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={v5Role}
                onChange={(e) => setV5Role(e.target.value === 'read' ? 'read' : 'write')}
              >
                <option value="write">schreiben</option>
                <option value="read">lesen</option>
              </select>
              <input
                aria-label="Empfänger npub"
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                placeholder="npub… (optional, Giftwrap)"
                value={v5Recipient}
                onChange={(e) => setV5Recipient(e.target.value)}
                spellCheck={false}
              />
            </div>
            <Button onClick={() => void makeV5()} disabled={busy}>Einladung erzeugen</Button>
            {v5Code ? (
              <div className="space-y-1 rounded border border-border/60 p-2">
                <p className="text-xs font-medium">Einladungscode</p>
                <p className="select-all break-all rounded bg-muted p-2 text-center font-mono text-[13px] tracking-tight">
                  {v5Code}
                </p>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="outline" onClick={() => void shareV5()}>
                    <Share2 className="size-3.5" aria-hidden="true" /> Code teilen
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void navigator.clipboard?.writeText(v5Code);
                      toast({ title: 'Code kopiert' });
                    }}
                  >
                    <Copy className="size-3.5" aria-hidden="true" /> Code kopieren
                  </Button>
                </div>
                <details className="text-[11px] text-muted-foreground">
                  <summary className="cursor-pointer">Oder als Link</summary>
                  <textarea
                    readOnly
                    rows={2}
                    className="mt-1 w-full break-all rounded border border-border/60 bg-background p-1 font-mono text-[10px]"
                    value={v5Link}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </details>
              </div>
            ) : null}
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-xs font-medium">Mein npub</p>
              <p className="break-all font-mono text-[10px]">{v5Npub() || '—'}</p>
            </div>
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-xs font-medium">Mitglieder ({v5MemberList.length})</p>
              {v5MemberList.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">Noch keine weiteren Mitglieder bekannt.</p>
              ) : v5MemberList.map((m) => (
                <div key={m} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-mono">{m.slice(0, 12)}…</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-9 w-9 shrink-0 p-0"
                    aria-label={`Zugriff für ${m.slice(0, 8)} entziehen`}
                    onClick={() => void revokeV5(m)}
                    disabled={busy}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                placeholder="Code DB5-… oder Link"
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
              />
              <Button size="sm" onClick={() => void joinV5()} disabled={busy || !invite.trim()}>Beitreten</Button>
            </div>
          </div>
        ) : (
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
        )}
      </DialogContent>
    </Dialog>
  );
}
