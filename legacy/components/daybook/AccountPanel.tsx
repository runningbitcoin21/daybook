import { LogOut, ShieldCheck } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { Button } from '@/components/ui/button';
import { LoginArea } from '@/components/auth/LoginArea';
import { SyncStatus } from '@/components/daybook/SyncStatus';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useLoginActions } from '@/hooks/useLoginActions';

/** Account + sync section of the settings tab. */
export function AccountPanel() {
  const { user } = useCurrentUser();
  const { logout } = useLoginActions();

  const npub = user ? nip19.npubEncode(user.pubkey) : null;

  return (
    <section
      aria-label="Konto und Sicherung"
      className="space-y-3 rounded-2xl border border-border/70 bg-card p-4 sm:p-5"
    >
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold tracking-tight">Konto und Sicherung</h2>
      </div>

      {user ? (
        <>
          <p className="text-xs text-muted-foreground">
            Kalender und Termine werden mit einem eigenen Schlüssel je Kalender
            verschlüsselt und über deine Relays gesichert. Aufgaben bleiben lokal.
          </p>
          <p className="break-all rounded-lg bg-muted/60 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
            {npub}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SyncStatus />
            <Button variant="outline" size="sm" onClick={() => void logout()}>
              <LogOut className="size-3.5" aria-hidden="true" />
              Abmelden
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Ohne Konto bleibt alles auf diesem Gerät. Mit Anmeldung werden
            Kalender und Termine verschlüsselt auf deinen Relays gesichert —
            nsec, Browser-Erweiterung (NIP-07) oder Amber per Bunker (NIP-46).
          </p>
          <LoginArea />
        </>
      )}
    </section>
  );
}
