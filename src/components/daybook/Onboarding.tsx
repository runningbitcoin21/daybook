import { useState } from 'react';
import { nip19 } from 'nostr-tools';
import { CalendarDays, Check, Copy, Plus, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/useToast';
import { acceptV5Invite, scheduleV5Round } from '@/lib/nostr/syncv5';
import { v5Npub } from '@/lib/nostr/bootstrap';
import { closeOnboarding } from './onboardingFlag';

/** First-run: 3 small steps — what an account is, your address, first calendar / join. */
export function Onboarding({ onCreate, onJoin, onClose }: { onCreate: (name: string) => Promise<void> | void; onJoin: () => void; onClose: () => void }) {
  const { toast } = useToast();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('Familie');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const npub = v5Npub();
  const npubFull = (() => { try { return npub ? nip19.npubEncode(nip19.decode(npub).data as string) : ''; } catch { return npub; } })();

  const done = () => { closeOnboarding(); onClose(); onJoin(); };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/95 p-4 backdrop-blur" role="dialog" aria-modal="true" aria-label="Willkommen">
      <div className="w-full max-w-sm rounded-2xl border border-border/60 bg-card p-5 shadow-xl">
        <div className="mb-3 flex items-center gap-2 text-primary">
          <CalendarDays className="size-5" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider">Daybook</span>
          <span className="ml-auto text-[11px] text-muted-foreground">{step + 1} / 3</span>
        </div>
        {step === 0 ? (
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">Willkommen</h2>
            <p className="text-sm text-muted-foreground">Deine Passphrase ist dein Konto — Ende-zu-Ende verschlüsselt, auf allen Geräten mit derselben Passphrase gleich.</p>
            <p className="text-sm text-muted-foreground">Nichts zu registrieren, kein Server-Konto. Teilen geht über deine Sync-Adresse oder einen Code.</p>
            <p className="text-sm font-medium text-amber-500">Passphrase weg = Konto + Schlüssel weg. Kein Reset. Backup: Gerät behalten / Notiz mit Passphrase.</p>
            <Button className="mt-2 w-full" onClick={() => setStep(1)}>Weiter</Button>
          </div>
        ) : null}
        {step === 1 ? (
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">Deine Sync-Adresse</h2>
            <p className="text-sm text-muted-foreground">Damit können andere dich zu einem Kalender einladen. Behandeln wie eine Telefonnummer — kein Geheimnis, aber nur weitergeben, wenn du es willst.</p>
            <p className="break-all rounded-lg bg-muted p-2 font-mono text-[11px]">{npubFull || '—'}</p>
            <div className="flex gap-1.5">
              <Button variant="outline" className="flex-1" onClick={() => { void navigator.clipboard?.writeText(npubFull); toast({ title: 'Sync-Adresse kopiert' }); }}>
                <Copy className="size-4" aria-hidden="true" /> Kopieren
              </Button>
              <Button variant="ghost" className="flex-1" onClick={() => setStep(2)}>Weiter</Button>
            </div>
          </div>
        ) : null}
        {step === 2 ? (
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">Erster Kalender</h2>
            <p className="text-sm text-muted-foreground">Leg einen eigenen an — oder tritt einem geteilten Kalender mit Code/Link bei.</p>
            <div className="flex gap-1">
              <input
                aria-label="Kalendername" className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
                value={name} onChange={(e) => setName(e.target.value)} placeholder="Familie"
              />
              <Button
                className="h-10 shrink-0"
                disabled={busy || !name.trim()}
                onClick={() => {
                  setBusy(true);
                  void Promise.resolve(onCreate(name.trim()))
                    .then(() => { closeOnboarding(); onClose(); toast({ title: 'Kalender angelegt' }); })
                    .catch((err: Error) => toast({ title: 'Fehlgeschlagen', description: err.message }))
                    .finally(() => setBusy(false));
                }}
              >
                <Plus className="size-4" aria-hidden="true" /> Anlegen
              </Button>
            </div>
            <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground"><span className="h-px flex-1 bg-border" />oder beitreten<span className="h-px flex-1 bg-border" /></div>
            <div className="flex gap-1">
              <input
                aria-label="Einladungscode" className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code DB5-… oder Link"
              />
              <Button
                variant="outline" className="h-10 shrink-0"
                disabled={busy || !code.trim()}
                onClick={() => {
                  setBusy(true);
                  void acceptV5Invite(code.trim())
                    .then(() => { scheduleV5Round({}, 200); done(); toast({ title: 'Kalender beigetreten' }); })
                    .catch((err: Error) => toast({ title: 'Code nicht erkannt', description: err.message }))
                    .finally(() => setBusy(false));
                }}
              >
                <Users className="size-4" aria-hidden="true" /> Beitreten
              </Button>
            </div>
            <Button variant="ghost" className="mt-1 w-full text-muted-foreground" onClick={done}>
              <Check className="size-4" aria-hidden="true" /> Später
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
