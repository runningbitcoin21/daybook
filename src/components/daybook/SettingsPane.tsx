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
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/useToast';
import type { DaybookState } from '@/hooks/useDaybook';
import { listDevices, removeDevice, type DeviceInfo } from '@/lib/devices';
import { active, permission, resync, subscribe, testNotification, unsubscribe } from '@/lib/reminders';
import * as sync from '@/lib/sync';
import { DEFAULT_RELAYS, getRelays, setRelays, v5Npub as currentV5Npub } from '@/lib/nostr/bootstrap';
import { createV5Invite, republishAllV5, resetV5Local, rewrapAllKeys, scheduleV5Round, v5Stats, type V5Stats } from '@/lib/nostr/syncv5';
import { isV5Enabled, setV5Enabled } from '@/lib/nostr/v5db';
import { LANGS, setLang, useLang, type Lang } from '@/lib/i18n';
import { setThemeSetting, useThemeSetting, type ThemeSetting } from '@/lib/theme';
import { cn } from '@/lib/utils';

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
  eventCounts,
}: SettingsPaneProps) {
  const { toast } = useToast();
  const lang = useLang();
  const theme = useThemeSetting();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [notifyOn, setNotifyOn] = useState(false);
  const [copied, setCopied] = useState(false);
  const [quotaText, setQuotaText] = useState('—');
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [cat, setCat] = useState<CatId | null>(null);
  const [v5On, setV5On] = useState(() => isV5Enabled());
  const [v5Relays, setV5RelaysText] = useState(() => getRelays().join('\n'));
  const [v5Partner, setV5Partner] = useState('');
  const [v5BulkBusy, setV5BulkBusy] = useState(false);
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
  const statusText =
    /^Stand/.test(daybook.status) && daybook.lastSync
      ? (() => {
          const min = Math.floor((nowTs - daybook.lastSync) / 60000);
          return min < 1 ? 'gerade abgeglichen' : `vor ${min} Min abgeglichen`;
        })()
      : daybook.status || 'noch nicht gelaufen';
  const dateLocale = lang === 'de' ? 'de-DE' : 'en-GB';
  const themeLabel = theme === 'dark' ? 'Dunkel' : theme === 'light' ? 'Hell' : 'System';
  const langLabel = LANGS.find((l) => l.id === lang)?.label ?? 'Deutsch';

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
    { id: 'about', label: 'Über Daybook', desc: 'Version und Hinweise', icon: Info, summary: window.__daybookBuild || '—' },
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
          <Row label="Verbindung">
            <span className="flex items-center gap-1.5 text-xs">
              <span aria-hidden className={cn('size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-red-500')} />
              {statusText}
            </span>
          </Row>
          <Row label="Meine Kennung">
            <span className="flex items-center gap-1 font-mono text-xs">
              <span title={daybook.accountId}>{daybook.accountId.slice(0, 12) || '—'}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-1.5 text-[11px]"
                onClick={() => {
                  void navigator.clipboard?.writeText(daybook.accountId);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                }}
              >
                <Copy className="size-3" aria-hidden="true" />
                {copied ? 'kopiert' : 'kopieren'}
              </Button>
            </span>
          </Row>
          <Row label="Kalender lokal">
            <span className="text-xs tabular-nums">{daybook.calendars.length}</span>
          </Row>
          <Row label="Speicher">
            <span className="text-xs tabular-nums">{quotaText}</span>
          </Row>
        </Card>
        <Card>
          <div className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void daybook.syncNow()}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Jetzt abgleichen
              </Button>
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void daybook.refetchAll()}>
                Alles neu holen
              </Button>
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void daybook.exportBackup()}>
                <CloudDownload className="size-3.5" aria-hidden="true" />
                Sicherung laden
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  const empty = daybook.calendars.filter((c) => (eventCounts[c.id] ?? 0) === 0);
                  if (empty.length === 0) {
                    toast({ title: 'Keine leeren Kalender' });
                    return;
                  }
                  for (const c of empty) daybook.removeCalendar(c.id, false);
                  toast({ title: `${empty.length} leere Kalender entfernt` });
                }}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Leere Kalender löschen
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  void sync.dropEmptyAccounts().then((n) =>
                    toast({ title: n ? `${n} leere Konten entfernt` : 'Keine leeren Konten' }),
                  );
                }}
              >
                Leere Konten aufräumen
              </Button>
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              „Alles neu holen" wirft nur den lokalen Bestand weg und lädt ihn vom Server nach — Anmeldung bleibt.
              „Sperren" beendet nur die Sitzung — Passphrase bleibt im Gerät.
            </p>
          </div>
        </Card>
        <Card>
          <Row
            icon={Database}
            label="v5 Beta (Nostr-Sync)"
            hint={v5On ? 'aktiv — Daten in daybook5-nostr, Sync per Relay' : 'aus — v4-Sync über den Server'}
          >
            <Button
              variant={v5On ? 'outline' : 'ghost'}
              size="sm"
              className="h-8 text-xs"
              onClick={() => {
                const next = !v5On;
                setV5Enabled(next);
                setV5On(next);
                toast({ title: next ? 'v5 ein — Seite lädt neu' : 'v5 aus — Seite lädt neu' });
                window.setTimeout(() => window.location.reload(), 350);
              }}
            >
              {v5On ? 'v5 ausschalten' : 'v5 einschalten'}
            </Button>
          </Row>
          {v5Npub ? (
            <Row label="npub" hint="dein öffentlicher Schlüssel (v5)">
              <span className="flex items-center gap-1 font-mono text-[11px]">
                <span title={v5Npub}>{v5Npub.slice(0, 16)}…{v5Npub.slice(-6)}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[11px]"
                  onClick={() => {
                    void navigator.clipboard?.writeText(v5Npub);
                    toast({ title: 'npub kopiert' });
                  }}
                >
                  <Copy className="size-3" aria-hidden="true" />
                  kopieren
                </Button>
              </span>
            </Row>
          ) : null}
          <div className="space-y-2 px-4 py-3">
            <label className="text-xs font-medium" htmlFor="v5-relays">
              Relays (privat zuerst, dann öffentliche)
            </label>
            <textarea
              id="v5-relays"
              aria-label="v5 Relays"
              className="min-h-20 w-full rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs"
              rows={3}
              value={v5Relays}
              onChange={(e) => setV5RelaysText(e.target.value)}
              spellCheck={false}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  const clean = setRelays(v5Relays);
                  setV5RelaysText(clean.join('\n'));
                  toast({ title: `${clean.length} Relays gespeichert`, description: 'Neue Relays bekommen die Historie automatisch' });
                  scheduleV5Round({}, 300);
                }}
              >
                Relays speichern
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setV5RelaysText(DEFAULT_RELAYS.join('\n'))}
              >
                Standard
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                disabled={!v5On}
                onClick={() => {
                  void resetV5Local()
                    .then(() => {
                      toast({ title: 'v5-Cache geleert', description: 'Jetzt „Jetzt abgleichen“ — holt Keys + Daten von den Relays' });
                      window.dispatchEvent(new Event('daybook5:ready'));
                    })
                    .catch((err: Error) => toast({ title: 'Zurücksetzen fehlgeschlagen', description: err.message }));
                }}
              >
                v5 neu von Relays
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={!v5On}
                onClick={() => {
                  toast({ title: 'Lade alles zu den Relays hoch …' });
                  void republishAllV5()
                    .then((r) => {
                      toast({ title: `${r.count} Events neu angeboten`, description: r.pending ? `${r.pending} noch offen` : 'Relays aktuell' });
                      window.dispatchEvent(new Event('daybook5:ready'));
                    })
                    .catch((err: Error) => toast({ title: 'Hochladen fehlgeschlagen', description: err.message }));
                }}
              >
                Alles zu Relays hochladen
              </Button>
            </div>
            <div className="space-y-1 rounded border border-border/60 p-2">
              <p className="text-xs font-medium">Alle Kalender an Partner teilen</p>
              <div className="flex gap-1">
                <input
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                  placeholder="npub1… oder DB5-Code"
                  value={v5Partner}
                  onChange={(e) => setV5Partner(e.target.value)}
                  spellCheck={false}
                />
                <Button
                  size="sm"
                  className="h-9 shrink-0 text-xs"
                  disabled={v5BulkBusy || !v5Partner.trim()}
                  onClick={() => {
                    const to = v5Partner.trim();
                    setV5BulkBusy(true);
                    void (async () => {
                      let n = 0;
                      try {
                        for (const c of daybook.calendars) {
                          await createV5Invite({ calendarId: c.id, name: c.name, baseUrl: window.location.origin, recipient: to, role: 'write' });
                          n += 1;
                        }
                        toast({ title: `${n} Einladungen gesendet`, description: 'Partner: oben nacheinander Annehmen' });
                        window.dispatchEvent(new Event('daybook5:ready'));
                      } catch (err) {
                        toast({ title: 'Teilen fehlgeschlagen', description: err instanceof Error ? err.message : '' });
                      } finally {
                        setV5BulkBusy(false);
                      }
                    })();
                  }}
                >
                  {v5BulkBusy ? '…' : `Alle (${daybook.calendars.length}) teilen`}
                </Button>
              </div>
              <p className="text-[10px] text-muted-foreground">Einmal npub einfügen → alle Kalender als „· geteilt“ an den Partner (Banner: Annehmen).</p>
            </div>
            {v5Diag ? (
              <div className="space-y-1 rounded border border-border/60 bg-muted/20 p-2 font-mono text-[10px] leading-relaxed">
                <div>keys {v5Diag.keys.length}: {v5Diag.keys.map((k) => `${k.cal.slice(0, 6)}:${k.epoch}:${k.role[0]}`).join(' · ') || '—'}</div>
                <div>items {v5Diag.live}/{v5Diag.items} · locked {v5Diag.locked} · cals {v5Diag.cals} (locked {v5Diag.calsLocked})</div>
                <div>backfill {v5Diag.backfill.length} · self {v5Diag.selfwrapped} · wraps {v5Diag.seenWraps}</div>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                disabled={!v5On}
                onClick={() => {
                  void rewrapAllKeys()
                    .then((n) => toast({ title: `${n} Keys neu gesichert`, description: 'Auf den Relays abgelegt' }))
                    .catch((err: Error) => toast({ title: 'Sichern fehlgeschlagen', description: err.message }));
                }}
              >
                Keys neu sichern
              </Button>
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Eigener Relay zuerst (z. B. <span className="font-mono">wss://relay.deine-domain.tld</span>), dann
              1–2 öffentliche als Backup. Teilen klappt nur, wenn beide Seiten mindestens einen Relay gemeinsam haben.
            </p>
          </div>
        </Card>
      </>
    ),
    security: (
      <>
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
          <span className="font-mono text-xs">{window.__daybookBuild || '—'}</span>
        </Row>
        <Row
          label="Gerät oder Person?"
          hint="Dein eigenes Gerät: gleiche Passphrase, alle Kalender. Andere Person: eigene Passphrase, dann Kalender per Code dazuholen."
        />
      </Card>
    ),
  };

  const current = cat ?? 'appearance';
  const currentCat = CATS.find((c) => c.id === current) ?? CATS[0];

  return (
    <div className="mx-auto w-full max-w-4xl pb-6" id="settings-root">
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
    </div>
  );
}
