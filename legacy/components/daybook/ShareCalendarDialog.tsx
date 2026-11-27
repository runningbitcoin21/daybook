// Share a calendar with another person — the entry point that exists before
// sync does. The npub is validated and stored as hex; the list below shows who
// already has access and in which role. Everything is honest about the state:
// the rows are real data, but the transfer only starts with the sync stage.
import { useState } from 'react';
import { KeyRound, Share2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sharePubkeyFromInput, shortNpub } from '@/lib/calendars';
import type { Calendar, Contact, ShareRole } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface ShareCalendarDialogProps {
  open: boolean;
  calendar: Calendar;
  onOpenChange: (open: boolean) => void;
  onAdd: (id: string, pubkey: string, role: ShareRole) => void;
  onRole: (id: string, pubkey: string, role: ShareRole) => void;
  onRemove: (id: string, pubkey: string) => void;
  /** Wraps the current key to everybody again; resolves with the count. */
  onResendKeys?: (id: string) => Promise<number>;
  /** Kontakte mit hinterlegter npub — Ein-Klick-Auswahl statt Abtippen. */
  contacts?: Contact[];
}

const ROLES: { key: ShareRole; label: string; hint: string }[] = [
  { key: 'read', label: 'nur lesen', hint: 'Sieht die Termine, ändert nichts.' },
  { key: 'write', label: 'lesen + schreiben', hint: 'Kann Termine anlegen und ändern.' },
];

const roleLabel = (role: ShareRole) => ROLES.find((r) => r.key === role)?.label ?? role;

/** Kürzt eine npub für die Anzeige; ungültige Eingaben bleiben unverändert. */
function shortNpubFrom(value: string): string {
  if (value.startsWith('npub1') && value.length > 20) {
    return `${value.slice(0, 10)}…${value.slice(-6)}`;
  }
  return value;
}

/** Live-Fingerprint während des Tippens: WELCHE Adresse wird angeschrieben? */
function FingerprintHint({ input }: { input: string }) {
  const pubkey = sharePubkeyFromInput(input);
  if (!pubkey) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="share-fingerprint">
        Keine gültige npub — prüfe die Zeichen (npub1… oder 64 Hex-Zeichen).
      </p>
    );
  }
  return (
    <p className="font-mono text-xs text-muted-foreground" data-testid="share-fingerprint">
      Ziel: {shortNpub(pubkey)} · Schlüssel beginnt mit {pubkey.slice(0, 8)}
    </p>
  );
}

/** Delivery state of one invitation, shown next to the person. */
function StatusBadge({ status }: { status: 'invited' | 'accepted' | undefined }) {
  const accepted = status === 'accepted';
  return (
    <span
      data-testid="share-status"
      data-status={accepted ? 'accepted' : 'invited'}
      className={cn(
        'rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
        accepted
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
          : 'border-border text-muted-foreground',
      )}
    >
      {accepted ? 'akzeptiert' : 'eingeladen'}
    </span>
  );
}

export function ShareCalendarDialog({
  open,
  calendar,
  onOpenChange,
  onAdd,
  onRole,
  onRemove,
  onResendKeys,
  contacts = [],
}: ShareCalendarDialogProps) {
  const [value, setValue] = useState('');
  const [role, setRole] = useState<ShareRole>('read');
  const [error, setError] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState<number | null>(null);

  const submit = () => {
    const pubkey = sharePubkeyFromInput(value);
    if (!pubkey) {
      setError('Bitte eine gültige npub eingeben (npub1…).');
      return;
    }
    onAdd(calendar.id, pubkey, role);
    setValue('');
    setError(null);
  };

  /** Re-wraps the current key to everybody — the lever after a rotation. */
  const resendKeys = () => {
    if (!onResendKeys) return;
    setResending(true);
    setResent(null);
    void onResendKeys(calendar.id)
      .then((count) => setResent(count))
      .catch(() => setResent(0))
      .finally(() => setResending(false));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="size-4 text-primary" aria-hidden="true" />
            „{calendar.name}“ teilen
          </DialogTitle>
          <DialogDescription>
            Termine dieses Kalenders für eine andere Person freigeben. Aufgaben bleiben bei dir
            auf dem Gerät. Die Person braucht Daybook und muss angemeldet sein — der Schlüssel
            geht als Gift-Wrap an ihre npub.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          {contacts.filter((c) => c.npub).length > 0 ? (
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">Aus Kontakten</span>
              <div className="flex flex-wrap gap-1.5">
                {contacts
                  .filter((c) => c.npub)
                  .map((contact) => (
                    <button
                      key={contact.id}
                      type="button"
                      data-testid={`share-contact-${contact.id}`}
                      className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-accent"
                      onClick={() => {
                        setValue(contact.npub ?? '');
                        setError(null);
                      }}
                    >
                      {contact.name} · {shortNpubFrom(contact.npub ?? '')}
                    </button>
                  ))}
              </div>
            </div>
          ) : null}
          <div className="grid gap-2">
            <Label htmlFor="share-npub">Person (npub)</Label>
            <Input
              id="share-npub"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder="npub1…"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'share-npub-error' : 'share-npub-hint'}
            />
            {value.trim().length > 0 && !error ? (
              <FingerprintHint input={value} />
            ) : null}
            {error ? (
              <p id="share-npub-error" role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : (
              <p id="share-npub-hint" className="text-xs text-muted-foreground">
                Die npub ist die öffentliche Adresse der Person. E-Mail oder NIP-05 folgt später als
                Alias.
              </p>
            )}
          </div>

          <div className="grid gap-2">
            <Label>Rolle</Label>
            <div role="radiogroup" aria-label="Rolle" className="grid gap-1.5">
              {ROLES.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="radio"
                  aria-checked={role === option.key}
                  onClick={() => setRole(option.key)}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
                    role === option.key
                      ? 'border-primary/60 bg-primary/5'
                      : 'border-border/70 hover:bg-muted/60',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'mt-1 size-3 shrink-0 rounded-full border-2',
                      role === option.key ? 'border-primary bg-primary' : 'border-muted-foreground/50',
                    )}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{option.label}</span>
                    <span className="block text-xs text-muted-foreground">{option.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          <Button onClick={submit} disabled={!value.trim()}>
            Hinzufügen
          </Button>

          <div className="grid gap-2 border-t border-border/60 pt-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Geteilt mit · <span className="tabular-nums">{calendar.sharedWith.length}</span>
              </h3>
              <span className="text-[11px] text-muted-foreground">Schlüssel per Gift-Wrap</span>
            </div>
            {calendar.sharedWith.length === 0 ? (
              <p
                data-testid="share-empty"
                className="rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground"
              >
                Noch niemand — dieser Kalender ist privat.
              </p>
            ) : (
              <ul aria-label="Geteilte Personen" className="space-y-1">
                {calendar.sharedWith.map((share) => (
                  <li
                    key={share.pubkey}
                    data-testid="share-row"
                    data-pubkey={share.pubkey}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-xs">{shortNpub(share.pubkey)}</span>
                        <StatusBadge status={share.status} />
                      </span>
                      <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        {ROLES.map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            aria-pressed={share.role === option.key}
                            onClick={() => share.role !== option.key && onRole(calendar.id, share.pubkey, option.key)}
                            className={cn(
                              'rounded-full border px-2 py-0.5 transition-colors',
                              share.role === option.key
                                ? 'border-primary/50 bg-primary/5 font-medium text-foreground'
                                : 'border-transparent hover:bg-muted',
                            )}
                          >
                            {roleLabel(option.key)}
                          </button>
                        ))}
                      </span>
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                      onClick={() => onRemove(calendar.id, share.pubkey)}
                      aria-label={`${shortNpub(share.pubkey)} entfernen`}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {onResendKeys && calendar.sharedWith.length > 0 ? (
              <div className="grid gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={resendKeys}
                  disabled={resending}
                  data-testid="resend-keys"
                >
                  <KeyRound className="size-3.5" aria-hidden="true" />
                  {resending ? 'Schlüssel wird gesendet …' : 'Schlüssel erneut senden'}
                </Button>
                <p className="text-[11px] text-muted-foreground" role="status">
                  {resent === null
                    ? 'Hilft, wenn jemand nichts mehr sieht: der aktuelle Schlüssel geht noch einmal an alle.'
                    : resent > 0
                      ? `Schlüssel an ${resent} Person(en) gesendet — das andere Gerät holt ihn beim nächsten Sync.`
                      : 'Niemand, an den gesendet werden konnte.'}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
