import { useEffect, useState, type ReactNode } from 'react';
import {
  Bell,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Copy,
  Database,
  Info,
  Languages,
  LockKeyhole,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/useToast';
import type { DaybookState } from '@/hooks/useDaybook';
import { listDevices, removeDevice, type DeviceInfo } from '@/lib/devices';
import { active, permission, resync, subscribe, testNotification, unsubscribe } from '@/lib/reminders';
import * as sync from '@/lib/sync';
import { DEFAULT_RELAYS, getRelays, keysafeKey, setRelays, storedSignerKind, v5Npub as currentV5Npub } from '@/lib/nostr/bootstrap';
import { clearDlog, dlogLines } from '@/lib/nostr/debugLog';
import { pingRelay } from '@/lib/nostr/relay';
import { isSyncPaused, setSyncPaused } from '@/lib/nostr/syncv5';
import { isTimeFuzz } from '@/lib/nostr/codec';
import { addDeviceAddress, getDevicePubkeys, setDevicePubkeys } from '@/lib/nostr/sharing';
import { publishMyProfile } from '@/lib/nostr/contactNostr';
import { DonateCard } from '@/components/daybook/DonateCard';
import { BackupCard } from '@/components/daybook/BackupCard';
import { acceptV5Invite, createV5Invite, rebuildSnapshots, republishAllV5, resetV5Local, rewrapAllKeys, scheduleV5Round, v5Stats, type V5Stats } from '@/lib/nostr/syncv5';
import { isV5Active, isV5Enabled, setV5Enabled } from '@/lib/nostr/v5db';
import { LANGS, setLang, useLang, type Lang } from '@/lib/i18n';
import { setThemeSetting, useThemeSetting, type ThemeSetting } from '@/lib/theme';
import { cn } from '@/lib/utils';
import QRCode from 'qrcode';
import { nip19 } from 'nostr-tools';

interface SettingsPaneProps {
  daybook: DaybookState;
  onLogout: () => void;
  onClearDevice: () => void;
  weekStartsOn: 0 | 1;
  onWeekStartChange: (value: 0 | 1) => void;
  showCompleted: boolean;
  onShowCompletedChange: (value: boolean) => void;
  eventCounts: Record<string, number>;
}

type CatId = 'appearance' | 'calendar' | 'reminders' | 'sync' | 'security' | 'about';

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm">{children}</div>
  );
}

function Row({
  icon: Icon,
  label,
  hint,
  children,
}: {
  icon?: typeof Palette;
  label: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {Icon ? <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
        <div className="min-w-0">
          <div className="text-sm font-medium leading-tight">{label}</div>
          {hint ? <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</div> : null}
        </div>
      </div>
      {children ? <div className="flex shrink-0 items-center gap-1.5">{children}</div> : null}
    </div>
  );
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: string; icon?: typeof Palette }[];
  ariaLabel: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex items-center rounded-lg border border-border/60 bg-muted/50 p-0.5">
      {options.map((o) => {
        const on = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.id)}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors',
              on ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.icon ? <o.icon className="size-3.5" aria-hidden="true" /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors',
        checked ? 'border-primary bg-primary' : 'border-border/70 bg-muted',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-block size-4 rounded-full bg-background shadow transition-transform',
          checked ? 'translate-x-[1.25rem]' : 'translate-x-[0.15rem]',
        )}
      />
    </button>
  );
}

export function SettingsPane({
  daybook,
  onLogout,
  onClearDevice,
  weekStartsOn,
  onWeekStartChange,
  showCompleted,
  onShowCompletedChange,
}: SettingsPaneProps) {
  const { toast } = useToast();
  const lang = useLang();
  const theme = useThemeSetting();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [notifyOn, setNotifyOn] = useState(false);
  const [quotaText, setQuotaText] = useState('—');
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [cat, setCat] = useState<CatId | null>(null);
  const [lockAsk, setLockAsk] = useState(false);
  const [v5On, setV5On] = useState(() => isV5Enabled());
  const [v5Relays, setV5RelaysText] = useState(() => getRelays().join('\n'));
  const [relayPing, setRelayPing] = useState<string>('');
  const [relayList, setRelayList] = useState<string[]>(() => getRelays());
  const [relayState, setRelayState] = useState<Record<string, { ok: boolean; ms: number }>>({});
  const [relayInput, setRelayInput] = useState('');
  const [relayPinging, setRelayPinging] = useState(false);
  const [offlineOnly, setOfflineOnly] = useState(() => isSyncPaused());
  const [fuzzOn, setFuzzOn] = useState(() => isTimeFuzz());
  const [keyDevices, setKeyDevices] = useState<string[]>(() => getDevicePubkeys());
  const [deviceAddr, setDeviceAddr] = useState('');
  const [profileName, setProfileName] = useState(() => { try { return localStorage.getItem('daybook5:profileName') ?? ''; } catch { return ''; } });
  const [publishingProfile, setPublishingProfile] = useState(false);
  const [v5Partner, setV5Partner] = useState('');
  const [v5BulkBusy, setV5BulkBusy] = useState(false);
  const [v5Picked, setV5Picked] = useState<string[] | null>(null);
  const [v5Join, setV5Join] = useState('');
  const [v5JoinBusy, setV5JoinBusy] = useState(false);
  const [v5SelfQr, setV5SelfQr] = useState('');
  const [v5Npub, setV5Npub] = useState(() => currentV5Npub());
  const [v5Diag, setV5Diag] = useState<V5Stats | null>(null);

  const refreshDevices = () => {
    void listDevices().then(setDevices).catch(() => setDevices([]));
  };

  useEffect(() => {
    const syncNpub = () => {
      setV5Npub(currentV5Npub());
      void v5Stats().then(setV5Diag).catch(() => setV5Diag(null));
    };
    syncNpub();
    const t = window.setInterval(syncNpub, 2500);
    window.addEventListener('daybook5:ready', syncNpub);
    return () => { window.removeEventListener('daybook5:ready', syncNpub); window.clearInterval(t); };
  }, []);

  useEffect(() => {
    refreshDevices();
    void active().then(setNotifyOn);
    const timer = window.setInterval(() => setNowTs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!daybook.accountId) return;
    void sync
      .quota()
      .then((q) => {
        const pct = q.used / q.limit;
        setQuotaText(`${(q.used / 1048576).toFixed(1)} von ${Math.round(q.limit / 1048576)} MB${pct > 0.8 ? ' — fast voll' : ''}`);
      })
      .catch(() => setQuotaText('—'));
  }, [daybook.accountId, daybook.status]);

  // Beim Öffnen eines Untermenüs auf dem Handy nach oben scrollen.
  useEffect(() => {
    if (!cat) return;
    document.querySelector('main')?.scrollTo({ top: 0 });
  }, [cat]);

  const perm = permission();
  const connected = /^(Stand|läuft|v5:)/.test(daybook.status);
  const v5Status = daybook.status.startsWith('v5:')
    ? (/alles aktuell/i.test(daybook.status) ? 'Alles aktuell' : 'Synchronisiert …')
    : null;
  const statusText = v5Status ?? (
    /^Stand/.test(daybook.status) && daybook.lastSync
      ? (() => {
          const min = Math.floor((nowTs - daybook.lastSync) / 60000);
          return min < 1 ? 'gerade abgeglichen' : `vor ${min} Min abgeglichen`;
        })()
      : daybook.status || 'noch nicht gelaufen');
  const dateLocale = lang === 'de' ? 'de-DE' : 'en-GB';
  const themeLabel = theme === 'dark' ? 'Dunkel' : theme === 'light' ? 'Hell' : 'System';
  const langLabel = LANGS.find((l) => l.id === lang)?.label ?? 'Deutsch';

  const pubHex = (() => {
    try { return v5Npub ? (nip19.decode(v5Npub).data as string) : ''; } catch { return ''; }
  })();
  const signerKind = storedSignerKind();
  const signerLabel = signerKind === 'amber' ? 'Amber' : signerKind === 'bunker' ? 'Bunker' : signerKind === 'nip07' ? 'Browser-Extension' : 'Passphrase (lokal)';
  const hasKeysafe = Boolean(pubHex && localStorage.getItem(keysafeKey(pubHex)));
  const keysafeStatus = signerKind === 'local' ? 'Passphrase-Schlüssel' : hasKeysafe ? 'Keysafe ✓ (NIP-44)' : 'Keysafe: Passphrase-Fallback';
  const lastDone = [...dlogLines(150)].reverse().find((l) => l.includes('round: done'));
  const lastRoundMs = lastDone?.match(/ms=(\d+)/)?.[1];
  function saveRelayList(next: string[]) {
    const clean = setRelays(next.join('\n'));
    setRelayList(clean);
    setV5RelaysText(clean.join('\n'));
    scheduleV5Round({}, 300);
  }
  function testRelays(urls: string[]) {
    if (urls.length === 0) return;
    setRelayPinging(true);
    void Promise.all(urls.map(async (u) => {
      const r = await pingRelay(u);
      setRelayState((prev) => ({ ...prev, [u]: { ok: r.ok, ms: r.ms } }));
      return `${u.replace(/^wss?:\/\//, '')} ${r.ok ? `✓ ${r.ms} ms` : '✗'}`;
    }))
      .then((lines) => setRelayPing(lines.join(' · ')))
      .catch(() => setRelayPing('✗'))
      .finally(() => setRelayPinging(false));
  }

  const CATS: { id: CatId; label: string; desc: string; icon: typeof Palette; summary: string }[] = [
    {
      id: 'appearance',
      label: 'Darstellung',
      desc: 'Design und Sprache',
      icon: Palette,
      summary: `${themeLabel} · ${langLabel}`,
    },
    {
      id: 'calendar',
      label: 'Kalender & Aufgaben',
      desc: 'Woche und Sichtbarkeit',
      icon: CalendarDays,
      summary: `${weekStartsOn === 1 ? 'Montag' : 'Sonntag'} · ${showCompleted ? 'anzeigen' : 'ausgeblendet'}`,
    },
    { id: 'reminders', label: 'Erinnerungen', desc: 'Hinweise für fällige Aufgaben', icon: Bell, summary: notifyOn ? 'aktiv' : 'aus' },
    { id: 'sync', label: 'Synchronisation & Daten', desc: 'Status, Sicherung, Speicher', icon: Database, summary: connected ? statusText : 'offline' },
    {
      id: 'security',
      label: 'Sicherheit & Geräte',
      desc: 'Vertraute Geräte, Sperren',
      icon: ShieldCheck,
      summary: devices.length ? `${devices.length} ${devices.length === 1 ? 'Gerät' : 'Geräte'}` : 'Keine hinterlegt.',
    },
    { id: 'about', label: 'Über Daybook', desc: 'Version und Hinweise', icon: Info, summary: window.__daybookVersion || window.__daybookBuild || '—' },
  ];

  const bodies: Record<CatId, ReactNode> = {
    appearance: (
      <Card>
        <Row icon={Sun} label="Erscheinungsbild" hint="Hell, dunkel oder wie das Gerät eingestellt ist.">
          <Segmented<ThemeSetting>
            ariaLabel="Erscheinungsbild"
            value={theme}
            onChange={setThemeSetting}
            options={[
              { id: 'dark', label: 'Dunkel', icon: Moon },
              { id: 'light', label: 'Hell', icon: Sun },
              { id: 'system', label: 'System', icon: Monitor },
            ]}
          />
        </Row>
        <Row icon={Languages} label="Sprache" hint="Weitere Sprachen folgen später.">
          <Segmented<Lang>
            ariaLabel="Sprache"
            value={lang}
            onChange={(l) => setLang(l)}
            options={LANGS.map((l) => ({ id: l.id, label: l.label }))}
          />
        </Row>
      </Card>
    ),
    calendar: (
      <Card>
        <Row icon={CalendarDays} label="Woche beginnt">
          <Segmented<'1' | '0'>
            ariaLabel="Woche beginnt"
            value={String(weekStartsOn) as '1' | '0'}
            onChange={(v) => onWeekStartChange(v === '1' ? 1 : 0)}
            options={[
              { id: '1', label: 'Montag' },
              { id: '0', label: 'Sonntag' },
            ]}
          />
        </Row>
        <Row icon={Check} label="Erledigte Aufgaben anzeigen" hint="In Listen und Suchen mit anzeigen.">
          <Switch checked={showCompleted} onChange={onShowCompletedChange} label="Erledigte Aufgaben anzeigen" />
        </Row>
      </Card>
    ),
    reminders: (
      <Card>
        <Row icon={Bell} label="Erinnerungen" hint="Meldet fällige Aufgaben mit Uhrzeit — auch bei geschlossener App.">
          <Button
            variant={notifyOn ? 'secondary' : 'outline'}
            size="sm"
            className="h-8"
            onClick={() => {
              if (notifyOn) {
                void unsubscribe().then(() => {
                  setNotifyOn(false);
                  toast({ title: 'Erinnerungen aus' });
                });
                return;
              }
              void subscribe()
                .then(async (err) => {
                  if (err) {
                    toast({ title: err });
                    return;
                  }
                  setNotifyOn(await active());
                  toast({ title: 'Erinnerungen an' });
                  void resync(daybook.tasks);
                })
                .catch((err: Error) => toast({ title: err.message || 'Erinnerungen nicht möglich' }));
            }}
          >
            {notifyOn ? 'Erinnerungen aktiv' : 'Erinnerungen erlauben'}
          </Button>
          {notifyOn ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() => {
                void testNotification().then((ok) =>
                  toast({ title: ok ? 'Testmeldung gezeigt' : 'Testmeldung fehlgeschlagen' }),
                );
              }}
            >
              Test
            </Button>
          ) : null}
        </Row>
        {perm === 'denied' ? (
          <Row label="Browser-Berechtigung" hint="im Browser blockiert — in den Website-Einstellungen erlauben." />
        ) : null}
      </Card>
    ),
    sync: (
      <>
        <Card>
          <div className="space-y-1 px-4 py-3">
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <span className="min-w-0">
                <span className="block text-sm font-medium">Synchronisation</span>
                <span className="block text-[11px] text-muted-foreground">
                  {offlineOnly ? 'Aus — nur dieses Gerät. Nichts verlässt das Gerät.' : 'An — verschlüsselt auf deine Relays, Geräte gleichen sich ab.'}
                </span>
              </span>
              <input
                type="checkbox"
                aria-label="Synchronisation"
                className="mt-0.5 size-5 accent-[hsl(var(--primary))]"
                checked={!offlineOnly}
                onChange={(e) => {
                  const on = !e.target.checked;
                  setOfflineOnly(on);
                  setSyncPaused(on);
                  toast({ title: on ? 'Sync pausiert — nur dieses Gerät' : 'Sync wieder an' });
                  if (!on) scheduleV5Round({}, 300);
                }}
              />
            </label>
          </div>
        </Card>
        <Card>
          <div className="space-y-2 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">Server (Relays)</p>
              <div className="flex gap-1.5">
                <Button variant="ghost" size="sm" className="h-8 text-xs" disabled={relayPinging} onClick={() => testRelays(relayList)}>
                  {relayPinging ? '…' : 'Testen'}
                </Button>
                <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { saveRelayList(DEFAULT_RELAYS); setRelayState({}); toast({ title: 'Standard-Server gesetzt' }); }}>
                  Standard
                </Button>
              </div>
            </div>
            <ul className="space-y-1" aria-label="Relay-Liste">
              {relayList.map((url) => {
                const st = relayState[url];
                return (
                  <li key={url} className="flex items-center gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5 text-xs">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={url}>{url.replace(/^wss?:\/\//, '')}</span>
                    <span className={cn('shrink-0 tabular-nums', st ? (st.ok ? 'text-emerald-400' : 'text-red-400') : 'text-muted-foreground')}>
                      {st ? (st.ok ? `✓ ${st.ms} ms` : '✗') : '–'}
                    </span>
                    <button
                      type="button"
                      aria-label={`Server entfernen: ${url}`}
                      disabled={relayList.length <= 1}
                      className="shrink-0 rounded px-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
                      onClick={() => saveRelayList(relayList.filter((u) => u !== url))}
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="flex gap-1.5">
              <input
                className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                placeholder="wss://relay.example.com"
                value={relayInput}
                onChange={(e) => setRelayInput(e.target.value)}
                spellCheck={false}
                aria-label="Neuer Server"
              />
              <Button
                variant="outline"
                size="sm"
                aria-label="Server hinzufügen"
                className="h-9 text-xs"
                disabled={!relayInput.trim()}
                onClick={() => {
                  const url = relayInput.trim();
                  if (!/^wss?:\/\/[^\s]+$/i.test(url)) { toast({ title: 'Server-URL muss mit wss:// beginnen' }); return; }
                  if (relayList.includes(url)) { toast({ title: 'Server ist schon drin' }); return; }
                  saveRelayList([...relayList, url]);
                  setRelayInput('');
                  toast({ title: 'Server hinzugefügt' });
                }}
              >
                Hinzufügen
              </Button>
            </div>
            {relayPing ? <p className="text-[11px] text-muted-foreground" data-testid="relay-ping">{relayPing}</p> : null}
          </div>
        </Card>
        <Card>
          <Row label="Status">
            <span className="flex items-center gap-2 text-xs">
              <span aria-hidden className={cn('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-red-500')} />
              <span>{statusText}</span>
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void daybook.syncNow()}>
                <RefreshCw className="size-3.5" aria-hidden="true" /> Jetzt syncen
              </Button>
            </span>
          </Row>
          <Row label="Deine Sync-Adresse" hint="Diese Adresse an andere weitergeben — oder QR scannen lassen.">
            <span className="flex flex-wrap items-center justify-end gap-1">
              {v5Npub ? <span className="break-all font-mono text-[10px]" title={v5Npub}>{v5Npub.slice(0, 14)}…{v5Npub.slice(-6)}</span> : <span className="text-xs">—</span>}
              <Button
                variant="ghost" size="sm" className="h-7 px-1.5 text-[11px]"
                onClick={() => { void navigator.clipboard?.writeText(v5Npub); toast({ title: 'Sync-Adresse kopiert' }); }}
              >
                <Copy className="size-3" aria-hidden="true" /> Kopieren
              </Button>
              <Button
                variant="ghost" size="sm" className="h-7 px-1.5 text-[11px]"
                onClick={() => {
                  if (v5SelfQr) { setV5SelfQr(''); return; }
                  void QRCode.toDataURL(v5Npub, { margin: 1, width: 280 }).then(setV5SelfQr).catch(() => toast({ title: 'QR fehlgeschlagen' }));
                }}
              >
                QR
              </Button>
            </span>
          </Row>
          {v5SelfQr ? (
            <div className="px-4 pb-3"><img src={v5SelfQr} alt="QR-Code meiner Sync-Adresse" className="mx-auto size-40 rounded bg-white p-1" /></div>
          ) : null}
          <Row label="Speicher" hint={`${daybook.calendars.length} Kalender lokal`}>
            <span className="text-xs tabular-nums">{quotaText}</span>
          </Row>
        </Card>

        <Card>
          <div className="space-y-2 px-4 py-3">
            <p className="text-sm font-medium">Mit Personen teilen</p>
            <div className="flex flex-wrap gap-1">
              {daybook.calendars.map((c) => {
                const checked = v5Picked !== null ? v5Picked.includes(c.id) : !/^Private$/i.test(c.name);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      const base = v5Picked !== null ? v5Picked : daybook.calendars.filter((x) => !/^Private$/i.test(x.name)).map((x) => x.id);
                      setV5Picked(base.includes(c.id) ? base.filter((x) => x !== c.id) : [...base, c.id]);
                    }}
                    className={cn(
                      'rounded-full border px-2 py-0.5 text-[11px]',
                      checked ? 'border-primary bg-primary/15 text-primary' : 'border-border/60 text-muted-foreground',
                    )}
                  >
                    {c.name}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-1">
              <input
                className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                placeholder="Sync-Adresse (npub1…) oder Kontakt"
                value={v5Partner}
                onChange={(e) => setV5Partner(e.target.value)}
                spellCheck={false}
              />
              <Button
                className="h-10 shrink-0 text-xs"
                disabled={v5BulkBusy || !v5Partner.trim()}
                onClick={() => {
                  const to = v5Partner.trim();
                  const chosen = daybook.calendars.filter((c) => (v5Picked !== null ? v5Picked.includes(c.id) : !/^Private$/i.test(c.name)));
                  if (chosen.length === 0) { toast({ title: 'Keinen Kalender gewählt' }); return; }
                  setV5BulkBusy(true);
                  void (async () => {
                    let n = 0;
                    try {
                      for (const c of chosen) {
                        await createV5Invite({ calendarId: c.id, name: c.name, baseUrl: window.location.origin, recipient: to, role: 'write' });
                        n += 1;
                      }
                      toast({ title: `${n} Einladungen gesendet`, description: 'Kommt in der App des Partners an' });
                      setV5Partner('');
                      scheduleV5Round({}, 300);
                    } catch (err) {
                      toast({ title: 'Teilen fehlgeschlagen', description: err instanceof Error ? err.message : '' });
                    } finally {
                      setV5BulkBusy(false);
                    }
                  })();
                }}
              >
                {v5BulkBusy ? '…' : 'Senden'}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Gewählte Kalender werden zu „… · geteilt“; der Partner bekommt sie oben als „Annehmen“. Private ist nie vorausgewählt.
            </p>
          </div>
        </Card>

        <Card>
          <div className="space-y-2 px-4 py-3">
            <p className="text-sm font-medium">Beitreten</p>
            <div className="flex gap-1">
              <input
                className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                placeholder="Code DB5-… oder Link"
                value={v5Join}
                onChange={(e) => setV5Join(e.target.value)}
                spellCheck={false}
              />
              <Button
                size="sm" className="h-10 shrink-0 text-xs"
                disabled={v5JoinBusy || !v5Join.trim()}
                onClick={() => {
                  setV5JoinBusy(true);
                  void acceptV5Invite(v5Join.trim())
                    .then(() => {
                      toast({ title: 'Kalender beigetreten', description: 'Termine werden geladen …' });
                      setV5Join('');
                      scheduleV5Round({}, 200);
                    })
                    .catch((err: Error) => toast({ title: 'Code nicht erkannt', description: err.message }))
                    .finally(() => setV5JoinBusy(false));
                }}
              >
                Beitreten
              </Button>
            </div>
          </div>
        </Card>

                <Card>
          <div className="space-y-2.5 px-4 py-3">
            <p className="text-sm font-medium">Privatsphäre</p>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox" className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
                checked={fuzzOn}
                onChange={(e) => {
                  const on = e.target.checked;
                  setFuzzOn(on);
                  try { if (on) localStorage.setItem('daybook5:fuzz', '1'); else localStorage.removeItem('daybook5:fuzz'); } catch { /* ignore */ }
                  toast({ title: on ? 'Zeitstempel werden verwischt' : 'Zeitstempel exakt' });
                }}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">Zeitstempel verwischen (±15 Min)</span>
                <span className="block text-[11px] text-muted-foreground">Neue/geänderte Einträge bekommen ein zufälliges Rückdatum — der Server sieht nicht, wann genau du etwas angelegt hast.</span>
              </span>
            </label>
            <div className="space-y-1.5 border-t border-border/50 pt-2">
              <p className="text-xs font-medium">Meine Geräte (Keys automatisch mitsenden)</p>
              <p className="text-[11px] text-muted-foreground">Sync-Adresse (npub) des anderen Geräts eintragen — neue Kalender/Keys gehen dann automatisch verschlüsselt dorthin (z. B. iPad).</p>
              {keyDevices.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {keyDevices.map((d) => (
                    <button
                      key={d}
                      type="button"
                      title="Entfernen"
                      className="rounded-full border border-border/60 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                      onClick={() => setKeyDevices(setDevicePubkeys(keyDevices.filter((x) => x !== d)))}
                    >{d.slice(0, 6)}…{d.slice(-4)} ×</button>
                  ))}
                </div>
              ) : null}
              <div className="flex gap-1.5">
                <input
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                  placeholder="npub1… (anderes Gerät)"
                  value={deviceAddr}
                  onChange={(e) => setDeviceAddr(e.target.value)}
                  spellCheck={false}
                />
                <Button
                  variant="outline" size="sm" className="h-9 text-xs"
                  disabled={!deviceAddr.trim()}
                  onClick={() => {
                    const res = addDeviceAddress(deviceAddr);
                    if (!res.ok) { toast({ title: res.error ?? 'npub ungültig' }); return; }
                    setKeyDevices(getDevicePubkeys());
                    setDeviceAddr('');
                    toast({ title: 'Gerät hinzugefügt', description: 'Keys werden beim nächsten Sync verschickt' });
                    scheduleV5Round({}, 300);
                  }}
                >Hinzufügen</Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="outline" size="sm" className="h-8 text-xs"
                onClick={() => {
                  const first = getRelays()[0];
                  if (!first) { toast({ title: 'Kein Server eingetragen' }); return; }
                  const clean = setRelays([first]);
                  setV5RelaysText(clean.join('\n'));
                  toast({ title: 'Nur erster Server aktiv', description: first.replace(/^wss?:\/\//, '') });
                }}
              >Nur erster Server</Button>
              <Button
                variant="ghost" size="sm" className="h-8 text-xs"
                onClick={() => { try { localStorage.removeItem('daybook4:debuglog'); } catch { /* ignore */ } toast({ title: 'Diagnose-Verlauf gelöscht' }); }}
              >Verlauf löschen</Button>
            </div>
            <div className="space-y-1 border-t border-border/50 pt-2">
              <p className="text-xs font-medium">Öffentliches Nostr-Profil (optional)</p>
              <div className="flex gap-1.5">
                <input
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
                  placeholder="Anzeigename (nur Name, keine Kalender)"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                />
                <Button
                  variant="outline" size="sm" className="h-9 text-xs"
                  disabled={publishingProfile || !profileName.trim()}
                  onClick={() => {
                    setPublishingProfile(true);
                    void publishMyProfile(profileName)
                      .then((ok) => {
                        if (ok) { try { localStorage.setItem('daybook5:profileName', profileName.trim()); } catch { /* ignore */ } }
                        toast({ title: ok ? 'Profil veröffentlicht' : 'Nichts veröffentlicht', description: 'Name + Bild sind öffentlich auf Nostr; Kalender bleiben privat.' });
                      })
                      .finally(() => setPublishingProfile(false));
                  }}
                >{publishingProfile ? '…' : 'Veröffentlichen'}</Button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Server sehen nur: Art, Kalender-Kennung, Zeit (bei Sync), Größe. Inhalte sind Ende-zu-Ende verschlüsselt; keine Analytics, kein CDN.
            </p>
          </div>
        </Card>

        <Card>
          <BackupCard />
        </Card>

        <details className="rounded-2xl border border-border/60 bg-card/50 px-4 py-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Erweitert & Diagnose</summary>
          <div className="mt-3 space-y-4">
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Server</p>
              <label className="text-xs font-medium" htmlFor="v5-relays">Server (Relays) — Standard reicht</label>
              <textarea
                id="v5-relays" aria-label="v5 Relays"
                className="min-h-16 w-full rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs"
                rows={2} value={v5Relays} onChange={(e) => setV5RelaysText(e.target.value)} spellCheck={false}
              />
              <div className="flex flex-wrap gap-1.5">
                <Button
                  variant="outline" size="sm" className="h-8 text-xs"
                  onClick={() => {
                    const clean = setRelays(v5Relays);
                    setV5RelaysText(clean.join('\n'));
                    toast({ title: `${clean.length} Server gespeichert` });
                    scheduleV5Round({}, 300);
                  }}
                >
                  Speichern
                </Button>
                <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setV5RelaysText(DEFAULT_RELAYS.join('\n'))}>
                  Standard
                </Button>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <Button
                  variant="outline" size="sm" className="h-8 text-xs"
                  disabled={relayPinging}
                  onClick={() => {
                    setRelayPinging(true);
                    setRelayPing('…');
                    const urls = getRelays();
                    void Promise.all(urls.map(async (u) => {
                      const r = await pingRelay(u);
                      const name = u.replace(/^wss?:\/\//, '').replace(/\/$/, '');
                      return `${name}: ${r.ok ? `${r.ms} ms ✓` : `✗ ${r.error ?? 'offline'}`}`;
                    })).then((lines) => setRelayPing(lines.join(' · '))).catch(() => setRelayPing('✗')).finally(() => setRelayPinging(false));
                  }}
                >Server testen</Button>
                {relayPing ? <span className="text-[11px] text-muted-foreground" data-testid="relay-ping">{relayPing}</span> : null}
              </div>

              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Diagnose</p>
            {v5Diag ? (
              <div className="space-y-1 rounded border border-border/60 bg-muted/20 p-2 font-mono text-[10px] leading-relaxed">
                <div>keys {v5Diag.keys.length}: {v5Diag.keys.map((k) => `${k.cal.slice(0, 6)}:${k.epoch}:${k.role[0]}`).join(' · ') || '—'}</div>
                <div>items {v5Diag.live}/{v5Diag.items} · locked {v5Diag.locked} · cals {v5Diag.cals} (locked {v5Diag.calsLocked})</div>
                <div>backfill {v5Diag.backfill.length} · self {v5Diag.selfwrapped} · wraps {v5Diag.seenWraps}</div>
                {v5Diag.calHealth?.slice(0, 6).map((h) => (
                  <div key={h.cal} className={h.error ? 'text-destructive' : h.locked > 0 ? 'text-amber-400' : ''}>
                    {h.cal.slice(0, 6)}: {h.error ? `Fehler ${h.error}` : `${h.local ?? '?'}/${h.snap ?? '?'} · miss ${h.missing ?? 0} · stale ${h.stale ?? 0} · +${h.fresh} · locked ${h.locked}${h.peer && h.peer.length ? ' · peer ' + h.peer.map((p) => p.count + (p.diff ? '≠' : '✓')).join(',') : ''}`}
                  </div>
                ))}
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-1 text-[9px] leading-tight">{dlogLines(40).join('\n') || 'log leer'}</pre>
                <div className="flex flex-wrap gap-1">
                <Button
                  variant="ghost" size="sm" className="h-7 px-1.5 text-[10px]"
                  onClick={() => {
                    let signLog: string[] = [];
                    try { signLog = (JSON.parse(localStorage.getItem('daybook5:signLog') ?? '[]') as { m: string; t: number }[]).map((e, i, a) => `${e.m}+${((e.t - a[0].t) / 1000).toFixed(1)}s`); } catch { /* ignore */ }
                    const pub = localStorage.getItem('daybook5:activePub') ?? '';
                    const head = [
                      `daybook debug ${new Date().toISOString()}`,
                      `ver=${window.__daybookVersion ?? '?'} build=${window.__daybookBuild} v5=${isV5Enabled()}/${isV5Active()} signer=${storedSignerKind()} pub=${pub.slice(0, 8)} keysafe=${!!localStorage.getItem('daybook5:keysafe:' + pub)} lang=${localStorage.getItem('daybook4:lang') ?? 'default'}`,
                      `status=${daybook.status || '—'} relays=${getRelays().join(',')}`,
                      `signerlog: ${signLog.slice(-12).join(' · ') || '—'}`,
                      '--- diag ---',
                    ].join('\n');
                    const diagTxt = `keys ${v5Diag.keys.length} · items ${v5Diag.live}/${v5Diag.items} locked ${v5Diag.locked} cals ${v5Diag.cals}/${v5Diag.calsLocked} backfill ${v5Diag.backfill.length} self ${v5Diag.selfwrapped} wraps ${v5Diag.seenWraps}\n` + (v5Diag.calHealth ?? []).map((h) => `${h.cal.slice(0, 6)} local ${h.local} snap ${h.snap} missing ${h.missing} stale ${h.stale} fresh ${h.fresh} locked ${h.locked} peer ${(h.peer ?? []).map((p) => p.count + (p.diff ? '!' : '')).join(',')} ${h.error ?? ''}`).join('\n');
                    const txt = `${head}\n${diagTxt}\n--- log ---\n${dlogLines(150).join('\n')}`;
                    void navigator.clipboard?.writeText(txt);
                    toast({ title: 'Debug-Log kopiert' });
                  }}
                >
                  <Copy className="size-3" aria-hidden="true" /> Debug-Log kopieren
                </Button>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-[10px]" onClick={() => { clearDlog(); toast({ title: 'Log geleert' }); }}>
                  Log leeren
                </Button>
                <Button
                  variant="ghost" size="sm" className="h-7 px-1.5 text-[10px]"
                  onClick={() => {
                    const txt = `keys ${v5Diag.keys.length} · items ${v5Diag.live}/${v5Diag.items} locked ${v5Diag.locked} cals ${v5Diag.cals}/${v5Diag.calsLocked} backfill ${v5Diag.backfill.length} self ${v5Diag.selfwrapped} wraps ${v5Diag.seenWraps}\n` + (v5Diag.calHealth ?? []).map((h) => `${h.cal.slice(0, 6)} local ${h.local} snap ${h.snap} missing ${h.missing} stale ${h.stale} fresh ${h.fresh} locked ${h.locked} peer ${(h.peer ?? []).map((p) => p.count + (p.diff ? '!' : '')).join(',')} ${h.error ?? ''}`).join('\n');
                    void navigator.clipboard?.writeText(txt);
                    toast({ title: 'Diagnose kopiert' });
                  }}
                >
                  <Copy className="size-3" aria-hidden="true" /> Diagnose kopieren
                </Button>
                </div>
              </div>
            ) : null}
            </div>
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Reparatur</p>
              <div className="flex flex-wrap gap-1.5">
              <Button
                variant="ghost" size="sm" className="h-8 text-xs" disabled={!v5On}
                onClick={() => {
                  void resetV5Local().then(() => {
                    toast({ title: 'Lokal geleert', description: 'Holt Keys + Daten von den Servern' });
                    window.dispatchEvent(new Event('daybook5:ready'));
                  });
                }}
              >
                Neu von Servern holen
              </Button>
              <Button
                variant="ghost" size="sm" className="h-8 text-xs" disabled={!v5On}
                onClick={() => {
                  toast({ title: 'Lade alles hoch …' });
                  void republishAllV5().then((r) => {
                    toast({ title: `${r.count} Events neu angeboten`, description: r.pending ? `${r.pending} offen` : 'aktuell' });
                  });
                }}
              >
                Alles hochladen
              </Button>
              <Button
                variant="ghost" size="sm" className="h-8 text-xs" disabled={!v5On}
                onClick={() => { void rewrapAllKeys().then((n) => toast({ title: `${n} Keys gesichert` })); }}
              >
                Keys neu sichern
              </Button>
              <Button
                variant="ghost" size="sm" className="h-8 text-xs" disabled={!v5On}
                onClick={() => { void rebuildSnapshots().then((n) => { toast({ title: 'Snapshots neu gebaut', description: `${n} Events` }); scheduleV5Round({}, 300); }); }}
              >
                Snapshot neu bauen
              </Button>
              <Button
                variant="ghost" size="sm" className="h-8 text-xs"
                onClick={() => {
                  setV5Enabled(!v5On); setV5On(!v5On);
                  window.setTimeout(() => window.location.reload(), 200);
                }}
              >
                {v5On ? 'v5 aus (Dev)' : 'v5 an (Dev)'}
              </Button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Standard: <span className="font-mono">relay.primal.net</span>.
            </p>
            <p className="text-[11px] text-muted-foreground">
              Eigener Server später zuerst eintragen; Teilen klappt, wenn beide einen gemeinsamen Server haben.
            </p>
          </div>
        </details>
      </>
    ),
    security: (
      <>
        <Card>
          <Row
            icon={ShieldCheck}
            label="Identität & Schlüssel"
            hint="Dein Nostr-Konto: npub teilen, Signer und Schlüsselablage prüfen."
          />
          <div className="space-y-2 px-4 py-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Öffentlicher Schlüssel</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-mono text-[11px]" title={v5Npub || '—'}>{v5Npub ? `${v5Npub.slice(0, 18)}…${v5Npub.slice(-6)}` : '—'}</span>
                <Button variant="ghost" size="sm" className="h-7 px-1.5 text-[11px]" disabled={!v5Npub} onClick={() => { void navigator.clipboard?.writeText(v5Npub); toast({ title: 'npub kopiert' }); }}>
                  <Copy className="size-3" aria-hidden="true" /> Kopieren
                </Button>
              </span>
            </div>
            {pubHex ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Roher Schlüssel</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono text-[11px]" title={pubHex}>{`${pubHex.slice(0, 16)}…${pubHex.slice(-6)}`}</span>
                  <Button variant="ghost" size="sm" className="h-7 px-1.5 text-[11px]" onClick={() => { void navigator.clipboard?.writeText(pubHex); toast({ title: 'hex kopiert' }); }}>
                    <Copy className="size-3" aria-hidden="true" /> Kopieren
                  </Button>
                </span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Anmelde-Art</span>
              <span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium" data-testid="signer-chip">{signerLabel}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Schlüssel</span>
              <span className={cn('text-[11px]', signerKind === 'local' || hasKeysafe ? 'text-emerald-400' : 'text-amber-400')}>{keysafeStatus}</span>
            </div>
          </div>
        </Card>
        <Card>
          <Row
            icon={Smartphone}
            label="Vertrauenswürdige Geräte"
            hint="Geräte in dieser Liste entsperren ohne Passphrase. Ein verlorenes Gerät hier entfernen."
          />
          <div className="space-y-1 px-4 py-3">
            <ul className="space-y-1">
              {devices.slice(0, showAllDevices ? devices.length : 4).map((device) => (
                <li key={device.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5 text-xs">
                  <span className="flex min-w-0 items-center gap-2">
                    <Smartphone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{device.name}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {new Date(device.seen).toLocaleDateString(dateLocale)}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      void removeDevice(device.id).then(() => refreshDevices());
                    }}
                  >
                    entfernen
                  </Button>
                </li>
              ))}
              {devices.length === 0 ? <li className="px-1 text-xs text-muted-foreground">Keine hinterlegt.</li> : null}
            </ul>
            {devices.length > 4 ? (
              <button
                type="button"
                className="px-1 text-[11px] text-muted-foreground underline decoration-dotted"
                onClick={() => setShowAllDevices((v) => !v)}
              >
                {showAllDevices ? 'weniger anzeigen' : `alle anzeigen (${devices.length})`}
              </button>
            ) : null}
          </div>
        </Card>
        <Card>
          <div className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={onLogout}>
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                Sperren
              </Button>
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void daybook.exportBackup()}>
                <CloudDownload className="size-3.5" aria-hidden="true" /> Sicherung laden
              </Button>
              <Button variant="ghost" size="sm" className="h-8 text-xs text-red-400 hover:text-red-300" onClick={onClearDevice}>
                Gerät leeren
              </Button>
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              „Gerät leeren" löscht Passphrase-Schlüssel und lokale Daten. Der Server behält alles — anmelden holt es
              zurück.
            </p>
          </div>
        </Card>
      </>
    ),
    about: (
      <Card>
        <Row icon={Info} label="Version">
          <span className="font-mono text-xs" title={`build ${window.__daybookBuild || '—'}`}>{window.__daybookVersion || '—'} · {window.__daybookBuild || '—'}</span>
        </Row>
        <Row
          label="Gerät oder Person?"
          hint="Dein eigenes Gerät: gleiche Passphrase, alle Kalender. Andere Person: eigene Passphrase, dann Kalender per Code dazuholen."
        />
        <DonateCard />
      </Card>
    ),
  };

  const current = cat ?? 'appearance';
  const currentCat = CATS.find((c) => c.id === current) ?? CATS[0];

  return (
    <div className="mx-auto w-full max-w-4xl pb-6" id="settings-root">
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-border/60 bg-card/70 px-3.5 py-2.5 text-xs shadow-sm" data-testid="settings-status">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', connected ? 'bg-emerald-500' : 'bg-red-500')} />
        <span className="font-medium">{statusText}</span>
        {lastRoundMs ? <span className="text-muted-foreground">· {lastRoundMs} ms</span> : null}
        <span className="text-muted-foreground">· {relayList.length} {relayList.length === 1 ? 'Relay' : 'Relays'}</span>
        <span className="ml-auto flex items-center gap-1">
          {v5Npub ? (
            <button
              type="button"
              className="font-mono text-[11px] text-muted-foreground hover:text-foreground"
              title={v5Npub}
              onClick={() => { void navigator.clipboard?.writeText(v5Npub); toast({ title: 'npub kopiert' }); }}
            >
              {v5Npub.slice(0, 12)}…{v5Npub.slice(-4)}
            </button>
          ) : null}
        </span>
      </div>
      <div className="md:grid md:grid-cols-[240px_1fr] md:items-start md:gap-6">
        {/* Kategorien: auf dem Handy die Liste, auf Desktop die Seitenleiste */}
        <div className={cn('space-y-3', cat !== null && 'hidden md:block')}>
          <header className="space-y-1 px-1 md:mb-2">
            <h1 className="text-xl font-semibold tracking-tight">Einstellungen</h1>
            <p className="text-xs text-muted-foreground">Darstellung, Sprache, Daten und Sicherheit</p>
          </header>
          <nav
            aria-label="Einstellungs-Kategorien"
            className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-card/70 shadow-sm md:sticky md:top-4"
          >
            {CATS.map((c) => {
              const active = cat === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCat(c.id)}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors',
                    active ? 'bg-primary/10' : 'hover:bg-muted/40',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg',
                      active ? 'bg-primary/15 text-primary' : 'bg-muted/60 text-muted-foreground',
                    )}
                  >
                    <c.icon className="size-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium leading-tight">{c.label}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{c.summary}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground md:hidden" aria-hidden="true" />
                </button>
              );
            })}
          </nav>
          <button
            type="button"
            onClick={() => setLockAsk(true)}
            className="flex w-full items-center gap-3 rounded-2xl border border-border/60 bg-card/70 px-3.5 py-3 text-left shadow-sm transition-colors hover:bg-muted/40"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
              <LockKeyhole className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium leading-tight">Sperren</span>
              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">Sitzung beenden — Daten bleiben</span>
            </span>
          </button>
        </div>

        {/* Inhalt des gewählten Untermenüs */}
        <div className={cn('space-y-3', cat === null && 'hidden md:block')}>
          {cat !== null ? (
            <button
              type="button"
              onClick={() => setCat(null)}
              className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              Einstellungen
            </button>
          ) : null}
          <h2 className="px-1 text-lg font-semibold tracking-tight">{currentCat.label}</h2>
          {bodies[current]}
        </div>
      </div>
      <Dialog open={lockAsk} onOpenChange={setLockAsk}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LockKeyhole className="size-4" aria-hidden="true" /> Jetzt sperren?
            </DialogTitle>
            <DialogDescription>
              {'Die Sitzung endet und die App ist zu. Zum Entsperren brauchst du wieder deine Passphrase oder deinen Signer (Amber/Bunker). Deine Daten bleiben auf dem Gerät.'}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setLockAsk(false)}>
              Abbrechen
            </Button>
            <Button
              onClick={() => {
                setLockAsk(false);
                onLogout();
              }}
            >
              <LockKeyhole className="size-4" aria-hidden="true" /> Sperren
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
