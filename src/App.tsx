// Anmeldung und Hülle: die eigentliche Oberfläche liegt in pages/Index.
import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { deriveIdentity, randomHex, type Identity } from '@/lib/crypto';
import * as db from '@/lib/db';
import * as sync from '@/lib/sync';
import { useDaybookState } from '@/hooks/useDaybook';
import Index from '@/pages/Index';
import { Button } from '@/components/ui/button';

const META_ID = 'account:id';
const META_VERIFIER = 'account:verifier';

type Phase = 'loading' | 'unlock' | 'ready';

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const daybook = useDaybookState(identity);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    void Promise.race([db.getMeta<string>(META_ID), timeout])
      .then(() => setPhase('unlock'))
      .catch(() => setPhase('unlock'));
  }, []);

  useEffect(() => {
    window.__daybookIdentity = identity ?? undefined;
  }, [identity]);

  async function unlock() {
    setBusy(true);
    setError('');
    try {
      if (pass.length < 8) throw new Error('Mindestens 8 Zeichen.');
      const id = await deriveIdentity(pass);
      const stored = await db.getMeta<string>(META_VERIFIER);
      if (stored && stored !== id.verifier) throw new Error('Passphrase passt nicht zu diesem Konto.');
      await db.setMeta(META_ID, id.accountId);
      await db.setMeta(META_VERIFIER, id.verifier);
      await sync.register(id);
      setPass('');
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sync.forgetToken();
    setIdentity(null);
    window.__daybookIdentity = undefined;
    setPhase('unlock');
  }

  if (phase !== 'ready' || !identity) {
    return (
      <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-3 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">Daybook</h1>
        <p className="text-sm text-muted-foreground">
          Eine Passphrase schützt alle Daten und bestimmt zugleich das Konto — auf jedem Gerät dieselbe.
        </p>
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-muted-foreground" />
          <input
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            type="password"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void unlock()}
          />
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <Button disabled={busy || phase === 'loading'} onClick={() => void unlock()}>
          {phase === 'loading' ? 'Lade …' : busy ? 'Bitte warten …' : 'Entsperren'}
        </Button>
        <span className="hidden" data-build={randomHex(3)} />
      </main>
    );
  }

  return <Index daybook={daybook} onLogout={logout} />;
}
