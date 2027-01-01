// Anmeldung und Hülle: die eigentliche Oberfläche liegt in pages/Index.
import { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { deriveIdentity, exportMaster, importMaster, openWithSecret, randomHex, sealWithSecret, type Identity } from '@/lib/crypto';
import * as db from '@/lib/db';
import { wipeDaybookLocal } from '@/lib/localWipe';
import { deviceUnlock, forgetDevice, loadDevice, readDeviceCookie, rememberDevice } from '@/lib/devices';
import * as sync from '@/lib/sync';
import { bootstrapV5, bootstrapV5Remote, createNostrConnect, loginWithAmber, loginWithBunker, storedSignerKind, teardownV5 } from '@/lib/nostr/bootstrap';
import { installAmberBridge, Nip07Signer, type Nip07Provider } from '@/lib/nostr/signer';

installAmberBridge();
import { isV5Active, isV5Enabled, setV5Enabled } from '@/lib/nostr/v5db';
import { acceptV5Invite } from '@/lib/nostr/syncv5';
import { parseInviteFragment } from '@/lib/nostr/sharing';
import { useDaybookState } from '@/hooks/useDaybook';
import Index from '@/pages/Index';
import { Button } from '@/components/ui/button';

const META_ID = 'account:id';
const META_VERIFIER = 'account:verifier';
const META_KEY = 'account:key';
type KeyMeta = { raw: string; accountId: string; verifier: string; salt: string };

type Phase = 'loading' | 'unlock' | 'ready';

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        window.clearTimeout(t);
        resolve(v);
      },
      (e) => {
        window.clearTimeout(t);
        reject(e);
      },
    );
  });
}

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<Identity | null>(null);
  const [bunkerUrl, setBunkerUrl] = useState(() => localStorage.getItem('daybook5:bunkerUrl') ?? '');
  const [showBunker, setShowBunker] = useState(false);
  const [qr, setQr] = useState('');
  const [qrImg, setQrImg] = useState('');
  const remoteRef = useRef(false);
  const bunkerCloseRef = useRef<(() => void) | null>(null);


  const daybook = useDaybookState(identity);

  useEffect(() => {
    // Invite link (#i=…): v5 on automatically, then auto-join after login/bootstrap.
    if (window.location.hash.startsWith('#i=') && parseInviteFragment(window.location.hash) && !isV5Enabled()) {
      setV5Enabled(true);
      window.location.reload();
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('frisch')) {
      // Hard reset for "Neues Konto": old keyring/device/keysafe must not leak into the new pubkey.
      wipeDaybookLocal();
      // Consume the flag: a later reload must NOT wipe the freshly created account's keyring.
      params.delete('frisch');
      const q = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`);
    } else if (params.get('reset') === '1') {
      localStorage.removeItem('daybook4:token');
    }
    // Version = Bundle-Hash des geladenen Skripts (stabil, prüfbar).
    const src = [...document.querySelectorAll('script[src]')].map((el) => (el as HTMLScriptElement).src).find((u) => u.includes('/assets/index-'));
    window.__daybookBuild = src?.match(/index-([A-Za-z0-9_-]+)\.js/)?.[1] ?? '';
    // Notbremse: hängt der Speicher beim Start, trotzdem das Anmeldefeld zeigen
    // (statt ewig „Lade …").
    const failSafe = window.setTimeout(() => {
      setPhase((p) => (p === 'loading' ? 'unlock' : p));
    }, 4000);
    // Einmal angemeldet bleibt angemeldet: der Schlüssel liegt im Gerät.
    void (async () => {
      try {
        const savedRaw = await db.getMeta<{ raw?: string; accountId?: string; verifier?: string; salt?: string; sealed?: string }>(META_KEY);
        let saved: KeyMeta | null = null;
        if (savedRaw?.sealed) {
          const dev = loadDevice();
          if (dev) {
            try { saved = JSON.parse(await openWithSecret(savedRaw.sealed, dev.secret)) as KeyMeta; } catch { saved = null; }
          }
        } else if (savedRaw?.raw && savedRaw.accountId && savedRaw.verifier && savedRaw.salt) {
          saved = savedRaw as KeyMeta;
        }
        if (!saved) {
          // Kein Schlüssel im Gerät: vertrauenswürdiges Gerät versuchen.
          const viaDevice = localStorage.getItem('daybook4:locked') === '1' ? null : await deviceUnlock();
          if (viaDevice) {
            await db.setMeta(META_ID, viaDevice.accountId);
            await db.setMeta(META_VERIFIER, viaDevice.verifier);
            const devNow = loadDevice();
            await db.setMeta(META_KEY, devNow ? { sealed: await sealWithSecret(JSON.stringify(viaDevice), devNow.secret) } : viaDevice);
            const viaId = await importMaster(viaDevice.raw, viaDevice.accountId, viaDevice.verifier, viaDevice.salt);
            queueMicrotask(() => {
              setIdentity(viaId);
              setPhase('ready');
            });
            sync.deferAuth(sync.login(viaId).catch(() => sync.register(viaId)));
            return;
          }
        }
        if (!saved || localStorage.getItem('daybook4:locked') === '1' || storedSignerKind() !== 'local') {
          setPhase('unlock');
          return;
        }
        const id = await importMaster(saved.raw, saved.accountId, saved.verifier, saved.salt);
        if (!localStorage.getItem('daybook4:device') && !readDeviceCookie()) void rememberDevice(saved);
        // Sofort anzeigen; Token im Hintergrund erneuern (kennt der Server das
        // Konto nicht, einmal registrieren). Anfragen warten still darauf.
        queueMicrotask(() => {
          setIdentity(id);
          setPhase('ready');
        });
        sync.deferAuth(
          sync.login(id).catch(() => sync.register(id)),
        );
      } catch {
        setPhase('unlock');
      }
    })();
    return () => window.clearTimeout(failSafe);
  }, []);

  useEffect(() => {
    window.__daybookIdentity = identity ?? undefined;
  }, [identity]);

  useEffect(() => {
    if (!qr) return;
    void import('qrcode').then((m) => m.default.toDataURL(qr, { margin: 1, width: 220, errorCorrectionLevel: 'L' })).then(setQrImg).catch(() => setQrImg(''));
  }, [qr]);

  // v5 (Nostr) session: deterministic signer + master key from the unlocked identity.
  useEffect(() => {
    if (!identity || !isV5Enabled() || remoteRef.current) return;
    let alive = true;
    void bootstrapV5(identity).catch((err) => {
      if (alive) console.error('v5 bootstrap failed', err);
    });
    return () => { alive = false; };
  }, [identity]);

  // Opening an invite link (#i=cal:epoch:key:role): join automatically once v5 is ready.
  const joiningRef = useRef(false);
  useEffect(() => {
    if (!identity || !window.location.hash.startsWith('#i=')) return;
    const tryJoin = () => {
      if (joiningRef.current || !isV5Active()) return;
      joiningRef.current = true;
      void acceptV5Invite(window.location.hash)
        .then(() => {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          window.dispatchEvent(new Event('daybook5:ready'));
        })
        .catch((err) => {
          console.error('invite join failed', err);
          joiningRef.current = false;
        });
    };
    tryJoin();
    window.addEventListener('daybook5:ready', tryJoin);
    return () => window.removeEventListener('daybook5:ready', tryJoin);
  }, [identity, phase]);

  async function finish(id: Identity) {
    // Anderes Konto als zuvor? Dann alte Zeilen (mit dem alten Master
    // verschlüsselt) und Cursor wegwerfen, sonst wandern sie ins neue Konto.
    const prev = await db.getMeta<string>(META_ID);
    if (prev && prev !== id.accountId) {
      try {
        await db.clearAll();
      } catch {
        /* egal */
      }
      sync.forgetToken();
      localStorage.removeItem('daybook4:locked');
    }
    await db.setMeta(META_ID, id.accountId);
    await db.setMeta(META_VERIFIER, id.verifier);
    const meta = { raw: await exportMaster(id), accountId: id.accountId, verifier: id.verifier, salt: id.salt };
    // Reuse this device's secret if present; only create one on a fresh device, bounded so
    // offline login never waits 20 s inside the 15 s finish() timeout.
    const dev = loadDevice() ?? await Promise.race([
      rememberDevice(meta),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1200)),
    ]);
    // Keep the raw master out of the meta row: seal it with the device secret when we have one.
    await db.setMeta(META_KEY, dev ? { sealed: await sealWithSecret(JSON.stringify(meta), dev.secret) } : meta);
    setPass('');
    setPending(null);
    localStorage.removeItem('daybook4:locked');
    setIdentity(id);
    setPhase('ready');
    sync.deferAuth(sync.register(id));
  }

  async function unlock() {
    setBusy(true);
    setError('');
    setPending(null);
    const wasRemote = remoteRef.current;
    try {
      if (pass.length < 12) throw new Error('Mindestens 12 Zeichen (Passphrase = Konto, kein Reset).');
      // Notbremse: kein Knopf bleibt ewig auf „Bitte warten …" hängen.
      const id = await withTimeout(deriveIdentity(pass), 15_000, 'Ableitung dauert zu lange — nochmal versuchen.');
      const stored = await withTimeout(db.getMeta<string>(META_VERIFIER), 8_000, 'Speicher antwortet nicht — Seite neu laden.');
      if (stored && stored !== id.verifier) throw new Error('Passphrase passt nicht zu diesem Konto.');
      if (isV5Enabled()) {
        // v5: identity is derived locally; no v4 server round-trip / "new account?" prompt.
        remoteRef.current = false;
        await withTimeout(finish(id), 15_000, 'Anmeldung dauert zu lange — Seite neu laden.');
        if (wasRemote) await withTimeout(bootstrapV5(id), 15_000, 'Anmeldung dauert zu lange — Seite neu laden.');
        return;
      }
      try {
        // Kennt der Server das Konto? Wenn nicht, ist es neu — vorher nachfragen.
        await withTimeout(sync.login(id), 15_000, 'Server antwortet nicht — Verbindung prüfen.');
        await withTimeout(finish(id), 15_000, 'Anmeldung dauert zu lange — Seite neu laden.');
      } catch (err) {
        // Nur „Konto unbekannt" heißt neu anlegen. 401 = falsche Passphrase,
        // 0/5xx = Netz oder Server — dann nicht zum Anlegen verleiten.
        if (err instanceof sync.ApiError && err.status === 404) setPending(id);
        else if (err instanceof sync.ApiError && err.status === 401) setError('Passphrase passt nicht zu diesem Konto.');
        else if (err instanceof sync.ApiError) setError('Keine Verbindung zum Server — bitte später erneut versuchen.');
        else setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  }

  /** Remote signer (Amber/Bunker/Extension): the local v4 DB gets a random device identity,
   *  Nostr identity comes from the signer; keyring safe is NIP-44-self. */
  async function remoteLogin(kind: 'amber' | 'bunker' | 'nip07', connect: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      let devPass = localStorage.getItem('daybook5:remoteDevice');
      if (!devPass) { devPass = randomHex(24); localStorage.setItem('daybook5:remoteDevice', devPass); }
      const id = await withTimeout(deriveIdentity(devPass), 15_000, 'Ableitung dauert zu lange.');
      const prev = await db.getMeta<string>(META_ID);
      if (prev && prev !== id.accountId) {
        try { await db.clearAll(); } catch { /* ignore */ }
        sync.forgetToken();
      }
      await db.setMeta(META_ID, id.accountId);
      await db.setMeta(META_VERIFIER, id.verifier);
      await db.setMeta(META_KEY, { raw: await exportMaster(id), accountId: id.accountId, verifier: id.verifier, salt: id.salt });
      localStorage.removeItem('daybook4:locked');
      setPass('');
      sayRemoteBusy(kind);
      // Signer first: remoteCtx/keysafe must be active BEFORE the UI renders (onboarding creates calendars).
      await connect();
      remoteRef.current = true;
      setIdentity(id);
      setPhase('ready');
    } catch (err) {
      remoteRef.current = false;
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen');
    } finally {
      setBusy(false);
    }
  }
  const [remoteKind, setRemoteKind] = useState('');
  function sayRemoteBusy(kind: string) { setRemoteKind(kind); }

  async function connectQr() {
    const c = createNostrConnect();
    setQr(c.url);
    await remoteLogin('bunker', async () => {
      const r = await c.connect((u) => window.open(u, '_blank', 'noopener'));
      bunkerCloseRef.current = r.close;
      setQr('');
    });
  }

  async function connectAmber() {
    await remoteLogin('amber', async () => { await withTimeout(loginWithAmber(), 180_000, 'Amber hat nicht geantwortet — nochmal versuchen.'); });
  }
  async function connectBunker() {
    if (!bunkerUrl.trim().startsWith('bunker://')) { setError('Bunker-Link beginnt mit bunker://'); return; }
    await remoteLogin('bunker', async () => {
      const r = await loginWithBunker(bunkerUrl, (u) => window.open(u, '_blank', 'noopener'));
      bunkerCloseRef.current = r.close;
    });
  }
  async function connectExt() {
    const prov = (window as unknown as { nostr?: Nip07Provider }).nostr;
    if (!prov) { setError('Keine Nostr-Extension gefunden.'); return; }
    await remoteLogin('nip07', async () => { await bootstrapV5Remote(new Nip07Signer(prov), 'nip07'); });
  }

  async function clearDevice() {
    // Auch das vertrauenswürdige Gerät vergessen (lokal + Server), sonst
    // entsperrt der nächste Ladevorgang ohne Passphrase wieder.
    const dev = loadDevice();
    if (dev) {
      try {
        await sync.call('DELETE', `/devices/${encodeURIComponent(dev.id)}`);
      } catch {
        /* Server nicht erreichbar — lokal trotzdem vergessen */
      }
      forgetDevice();
    }
    localStorage.removeItem('daybook4:locked');
    try {
      await db.clearAll();
    } catch {
      /* Speicher hängt — die Datenbank unten trotzdem wegwerfen */
    }
    await db.deleteMeta(META_KEY).catch(() => undefined);
    sync.forgetToken();
    teardownV5();
    setIdentity(null);
    window.__daybookIdentity = undefined;
    // Keyring/keysafe/device/locked: alles weg, sonst erbt das neue Konto die alten Kalender-Keys.
    const dbName = localStorage.getItem('daybook4:db') ?? 'daybook4.v2';
    wipeDaybookLocal();
    // Auch die Datenbank selbst löschen und diesmal auf das Ende warten (sonst gewinnt
    // der Reload das Rennen und die alte DB mit Meta/Zeilen bleibt liegen).
    for (const victim of [dbName, 'daybook4.v1', 'daybook4.v2', 'daybook5-nostr']) {
      try {
        await new Promise<void>((resolve) => {
          const req = indexedDB.deleteDatabase(victim);
          const done = () => resolve();
          req.onsuccess = done; req.onerror = done; req.onblocked = done;
          window.setTimeout(done, 500);
        });
      } catch {
        /* egal */
      }
    }
    window.location.replace(`${window.location.pathname}?frisch=${Date.now()}`);
  }

  /** Sperren: Schlüssel bleibt im Gerät, nur die Sitzung endet. */
  function lock() {
    sync.forgetToken();
    teardownV5();
    try { bunkerCloseRef.current?.(); } catch { /* ignore */ }
    bunkerCloseRef.current = null;
    remoteRef.current = false;
    localStorage.setItem('daybook4:locked', '1');
    setIdentity(null);
    window.__daybookIdentity = undefined;
    setPass('');
    setError('');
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
        {pass ? (() => {
          const score = pass.length < 8 ? 0 : Math.min(4, 1 + (pass.length >= 12 ? 1 : 0) + (pass.length >= 16 ? 1 : 0) + (/[a-zäöü]/i.test(pass) && /[^a-zäöü]/i.test(pass) ? 1 : 0)) as 1 | 2 | 3 | 4;
          const label = score <= 1 ? 'schwach' : score === 2 ? 'mittel' : score === 3 ? 'gut' : 'stark';
          return (
            <div className="space-y-1" aria-live="polite">
              <div className="flex gap-1" aria-hidden="true">
                {[1, 2, 3, 4].map((n) => <span key={n} className={`h-1 flex-1 rounded ${n <= score ? (score <= 1 ? 'bg-destructive' : score === 2 ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-muted'}`} />)}
              </div>
              <p className="text-[11px] text-muted-foreground">
			  Passphrase: <span className="font-medium">{label}</span>{score < 3 ? ' — Tipp: 4 Wörter oder 16+ Zeichen' : ''}
              </p>
            </div>
          );
        })() : null}
        <p className="text-xs text-muted-foreground">
          Gleiche Passphrase wie auf deinen Geräten. Andere Kalender holst du danach in der App mit einem Code.
        </p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {error ? (() => {
          try {
            const log = JSON.parse(localStorage.getItem('daybook5:signLog') ?? '[]') as { m: string; t: number }[];
            if (!log.length) return null;
            const t0 = log[0].t;
            return <p className="break-all font-mono text-[9px] text-muted-foreground">signer: {log.slice(-8).map((e) => `${e.m}+${((e.t - t0) / 1000).toFixed(1)}s`).join(' · ')}</p>;
          } catch { return null; }
        })() : null}
        {pending ? (
          <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-xs">
            <p className="font-medium">Diese Passphrase gehört zu keinem Konto — neu anlegen?</p>
            <p className="text-muted-foreground">
              Bei einem Tippfehler entsteht sonst ein leeres Konto. Kennung dazu:{' '}
              <span className="font-mono">{pending.accountId.slice(0, 12)}</span>
            </p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => void finish(pending)}>
                Konto anlegen
              </Button>
              <Button size="sm" variant="outline" onClick={() => setPending(null)}>
                Passphrase neu eingeben
              </Button>
            </div>
          </div>
        ) : null}
        <Button disabled={busy || phase === 'loading'} onClick={() => void unlock()}>
          {phase === 'loading' ? 'Lade …' : busy ? 'Bitte warten …' : 'Entsperren'}
        </Button>
        <div className="mt-2 space-y-2 border-t border-border/60 pt-3">
          <p className="text-[11px] text-muted-foreground">Oder mit Signer anmelden (Schlüssel bleibt in der App):</p>
          {(window as unknown as { DaybookAmber?: unknown }).DaybookAmber ? (
            <Button variant="outline" className="w-full" disabled={busy || phase === 'loading'} onClick={() => void connectAmber()}>
              Mit Amber anmelden
            </Button>
          ) : null}
          <Button variant="outline" className="w-full" disabled={busy || phase === 'loading'} onClick={() => setShowBunker((v) => !v)}>
            Bunker (Remote-Signer)
          </Button>
          {showBunker ? (
            <div className="space-y-2">
              {!qr ? (
                <Button variant="outline" className="w-full" disabled={busy} onClick={() => void connectQr()}>
                  Per QR anmelden (nostrconnect)
                </Button>
              ) : (
                <div className="space-y-2 rounded-lg border border-border p-2">
                  {qrImg ? <img src={qrImg} alt="QR" className="mx-auto block size-[220px] rounded bg-white p-1" /> : null}
                  <p className="break-all font-mono text-[10px] text-muted-foreground">{qr}</p>
                  <Button size="sm" variant="ghost" className="w-full" onClick={() => { void navigator.clipboard?.writeText(qr); }}>
                    nostrconnect-Link kopieren
                  </Button>
                  <p className="text-center text-[11px] text-muted-foreground">Mit Bunker/nsec.app scannen oder Link einfügen …</p>
                </div>
              )}
              <input
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
                placeholder="bunker://…"
                value={bunkerUrl}
                onChange={(e) => setBunkerUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void connectBunker()}
              />
              <Button className="w-full" disabled={busy || !bunkerUrl.trim()} onClick={() => void connectBunker()}>
                Verbinden
              </Button>
            </div>
          ) : null}
          {(window as unknown as { nostr?: unknown }).nostr ? (
            <Button variant="outline" className="w-full" disabled={busy || phase === 'loading'} onClick={() => void connectExt()}>
              Browser-Extension (NIP-07)
            </Button>
          ) : null}
          {busy && remoteKind ? <p className="text-xs text-muted-foreground">Signer: {remoteKind} …</p> : null}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 w-full text-muted-foreground"
          disabled={busy || phase === 'loading'}
          onClick={() => {
            if (!window.confirm('Neues Konto auf diesem Gerät anlegen? Lokale Daten/Keys dieses Geräts werden geleert — das alte Konto bleibt auf Relay/Backup.')) return;
            void clearDevice();
          }}
        >
          Neues Konto / Registrieren
        </Button>
        <span className="hidden" data-build={randomHex(3)} />
      </main>
    );
  }

  return <Index daybook={daybook} onLogout={lock} onClearDevice={() => void clearDevice()} />;
}
