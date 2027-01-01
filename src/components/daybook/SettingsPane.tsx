import { useEffect, useState, type ReactNode } from 'react';
import {
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  LockKeyhole,
  QrCode,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Trash2,
  Users,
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
import { backupAutoEnabled, backupNow, blossomServer, lastBackupAt, lastBackupError, listBackups, previewBackup, restoreBackup, setBackupAuto as persistBackupAuto, setBlossomServer, type BackupPreview } from '@/lib/backup/service';
import type { BackupEntry } from '@/lib/backup/container';
import { acceptV5Invite, createV5Invite, rebuildSnapshots, republishAllV5, resetV5Local, rewrapAllKeys, scheduleV5Round, v5Stats, type V5Stats } from '@/lib/nostr/syncv5';
import { isV5Active, isV5Enabled, setV5Enabled, switchV5Db } from '@/lib/nostr/v5db';
import { LANGS, setLang, translateText, useLang, type Lang } from '@/lib/i18n';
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

type Page = 'root' | 'appearance' | 'calendar' | 'reminders' | 'servers' | 'backups' | 'sharing' | 'devices' | 'security' | 'privacy' | 'diagnose' | 'about';

/* ---------- inset-grouped primitives ---------- */

function Group({ title, footer, children, testid }: { title?: string; footer?: ReactNode; children: ReactNode; testid?: string }) {
  return (
    <section className="space-y-1.5" data-testid={testid}>
      {title ? <h3 className="px-3.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3> : null}
      <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/50 bg-card/70">{children}</div>
      {footer ? <p className="px-3.5 text-[11px] leading-snug text-muted-foreground">{footer}</p> : null}
    </section>
  );
}

function RowShell({ label, sub, icon: Icon, right, onClick, testid, destructive }: {
  label: ReactNode; sub?: ReactNode; icon?: typeof Bell; right?: ReactNode; onClick?: () => void; testid?: string; destructive?: boolean;
}) {
  const cls = cn('flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2.5 text-left', onClick && 'transition-colors hover:bg-muted/30 active:bg-muted/50');
  const inner = (
    <>
      {Icon ? <Icon className={cn('size-4 shrink-0', destructive ? 'text-red-400' : 'text-muted-foreground')} aria-hidden="true" /> : null}
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[15px] font-medium leading-tight', destructive && 'text-red-400')}>{label}</span>
        {sub ? <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{sub}</span> : null}
      </span>
      {right ? <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground">{right}</span> : null}
    </>
  );
  if (onClick) return <button type="button" className={cls} onClick={onClick} data-testid={testid}>{inner}</button>;
  return <div className={cls} data-testid={testid}>{inner}</div>;
}

function NavRow({ label, value, onClick, testid, sub }: { label: string; value?: ReactNode; onClick: () => void; testid?: string; sub?: ReactNode }) {
  return (
    <RowShell
      {...{ label, onClick, testid, sub }}
      right={<><span className="max-w-[46vw] truncate">{value}</span><ChevronRight className="size-4 text-muted-foreground/70" aria-hidden="true" /></>}
    />
  );
}

function SwitchRow({ label, sub, checked, onChange, ariaLabel, testid }: {
  label: string; sub?: ReactNode; checked: boolean; onChange: (next: boolean) => void; ariaLabel?: string; testid?: string;
}) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-2.5">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium leading-tight">{label}</span>
        {sub ? <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{sub}</span> : null}
      </span>
      <button
        type="button" role="switch" aria-checked={checked} aria-label={ariaLabel ?? label} data-testid={testid}
        onClick={() => onChange(!checked)}
        className={cn('relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors', checked ? 'bg-primary' : 'bg-muted-foreground/35')}
      >
        <span aria-hidden="true" className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[26px]' : 'translate-x-[3px]')} />
      </button>
    </div>
  );
}

function CheckRow<T extends string>({ label, value, current, onPick }: { label: string; value: T; current: T; onPick: (v: T) => void }) {
  return (
    <RowShell
      label={label}
      onClick={() => onPick(value)}
      right={value === current ? <Check className="size-4 text-primary" aria-hidden="true" /> : null}
    />
  );
}

function ActionRow({ label, sub, icon, onClick, disabled, destructive, testid, value }: {
  label: string; sub?: ReactNode; icon?: typeof Bell; onClick: () => void; disabled?: boolean; destructive?: boolean; testid?: string; value?: ReactNode;
}) {
  return (
    <RowShell
      label={label} sub={sub} icon={icon} onClick={disabled ? undefined : onClick} destructive={destructive} testid={testid}
      right={<>{value}{!disabled ? <ChevronRight className={cn('size-4', destructive ? 'text-red-400/70' : 'text-muted-foreground/70')} aria-hidden="true" /> : null}</>}
    />
  );
}

function Sheet({ open, onOpenChange, title, desc, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; desc?: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {desc ? <DialogDescription>{desc}</DialogDescription> : null}
        </DialogHeader>
        <div className="space-y-3">{children}</div>
      </DialogContent>
    </Dialog>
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
  const tr = (x: string) => translateText(x, lang);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [notifyOn, setNotifyOn] = useState(false);
  const [quotaText, setQuotaText] = useState('—');
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [page, setPage] = useState<Page>('root');
  const [lockAsk, setLockAsk] = useState(false);
  const [v5On, setV5On] = useState(() => isV5Enabled());
  const [relayList, setRelayList] = useState<string[]>(() => getRelays());
  const [relayState, setRelayState] = useState<Record<string, { ok: boolean; ms: number }>>({});
  const [relayPing, setRelayPing] = useState('');
  const [relayPinging, setRelayPinging] = useState(false);
  const [offlineOnly, setOfflineOnly] = useState(() => isSyncPaused());
  const [fuzzOn, setFuzzOn] = useState(() => isTimeFuzz());
  const [keyDevices, setKeyDevices] = useState<string[]>(() => getDevicePubkeys());
  const [deviceAddr, setDeviceAddr] = useState('');
  const [profileName, setProfileName] = useState(() => { try { return localStorage.getItem('daybook5:profileName') ?? ''; } catch { return ''; } });
  const [publishingProfile, setPublishingProfile] = useState(false);
  const [v5BulkBusy, setV5BulkBusy] = useState(false);
  const [v5Picked, setV5Picked] = useState<string[] | null>(null);
  const [v5Join, setV5Join] = useState('');
  const [v5JoinBusy, setV5JoinBusy] = useState(false);
  const [v5SelfQr, setV5SelfQr] = useState('');
  const [v5Npub, setV5Npub] = useState(() => currentV5Npub());
  const [v5Diag, setV5Diag] = useState<V5Stats | null>(null);
  const [backupAt, setBackupAt] = useState(() => lastBackupAt());
  const [backupErr, setBackupErr] = useState(() => lastBackupError());
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupAuto, setBackupAuto] = useState(() => backupAutoEnabled());
  const [blossomServerUrl, setBlossomServerUrl] = useState(() => blossomServer());
  const [blossomSheet, setBlossomSheet] = useState(false);
  const [previewEntry, setPreviewEntry] = useState<BackupEntry | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

  // sheets
  const [serverSheet, setServerSheet] = useState(false);
  const [relayInput, setRelayInput] = useState('');
  const [shareSheet, setShareSheet] = useState(false);
  const [v5Partner, setV5Partner] = useState('');
  const [joinSheet, setJoinSheet] = useState(false);
  const [deviceSheet, setDeviceSheet] = useState(false);
  const [profileSheet, setProfileSheet] = useState(false);
  const [qrSheet, setQrSheet] = useState(false);
  const [clearAsk, setClearAsk] = useState(false);

  useEffect(() => {
    const syncNpub = () => {
      setV5Npub(currentV5Npub());
      setBackupAt(lastBackupAt());
      setBackupErr(lastBackupError());
      void v5Stats().then(setV5Diag).catch(() => setV5Diag(null));
    };
    syncNpub();
    const t = window.setInterval(syncNpub, 2500);
    window.addEventListener('daybook5:ready', syncNpub);
    return () => { window.removeEventListener('daybook5:ready', syncNpub); window.clearInterval(t); };
  }, []);

  useEffect(() => {
    void listDevices().then(setDevices).catch(() => setDevices([]));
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
        setQuotaText(`${(q.used / 1048576).toFixed(1)} / ${Math.round(q.limit / 1048576)} MB${pct > 0.8 ? ' — fast voll' : ''}`);
      })
      .catch(() => setQuotaText('—'));
  }, [daybook.accountId, daybook.status]);

  useEffect(() => {
    if (page === 'root') return;
    document.querySelector('main')?.scrollTo({ top: 0 });
  }, [page]);

  useEffect(() => {
    if (page === 'backups') void refreshBackups();
  }, [page]);

  const perm = permission();
  const connected = /^(Stand|läuft|v5:)/.test(daybook.status);
  const v5Status = daybook.status.startsWith('v5:')
    ? (/alles aktuell/i.test(daybook.status) ? tr('Alles aktuell') : tr('Synchronisiert …'))
    : null;
  const statusText = v5Status ?? (
    /^Stand/.test(daybook.status) && daybook.lastSync
      ? (() => {
          const min = Math.floor((nowTs - daybook.lastSync) / 60000);
          return min < 1 ? tr('gerade abgeglichen') : (lang === 'en' ? `synced ${min} min ago` : `vor ${min} Min abgeglichen`);
        })()
      : daybook.status || tr('noch nicht gelaufen'));
  const dateLocale = lang === 'de' ? 'de-DE' : 'en-GB';
  const themeLabel = tr(theme === 'dark' ? 'Dunkel' : theme === 'light' ? 'Hell' : 'System');
  const langLabel = LANGS.find((l) => l.id === lang)?.label ?? 'Deutsch';
  const pubHex = (() => {
    try { return v5Npub ? (nip19.decode(v5Npub).data as string) : ''; } catch { return ''; }
  })();
  const signerKind = storedSignerKind();
  const signerLabel = tr(signerKind === 'amber' ? 'Amber' : signerKind === 'bunker' ? 'Bunker' : signerKind === 'nip07' ? 'Browser-Extension' : 'Passphrase (lokal)');
  const hasKeysafe = Boolean(pubHex && localStorage.getItem(keysafeKey(pubHex)));
  const keysafeStatus = tr(signerKind === 'local' ? 'Passphrase-Schlüssel' : hasKeysafe ? 'Keysafe ✓ (NIP-44)' : 'Keysafe: Passphrase-Fallback');
  const lastDone = [...dlogLines(150)].reverse().find((l) => l.includes('round: done'));
  const lastRoundMs = lastDone?.match(/ms=(\d+)/)?.[1];
  const lastB = backups[0];
  const backupLabel = lastB ? `${fmtAgo(lastB.createdAt)} · ${fmtBytes(lastB.size)}` : backupAt ? fmtAgo(backupAt) : '—';
  const previewTotal = preview ? preview.total : 0;
  function fmtBytes(size: number): string {
    if (size > 1048576) return `${(size / 1048576).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  async function refreshBackups() {
    try { setBackups(await listBackups()); setBackupErr(lastBackupError()); } catch (e) { setBackupErr(e instanceof Error ? e.message : String(e)); }
  }
  async function runBackupNow() {
    setBackupBusy(true); setBackupErr('');
    try {
      const res = await backupNow();
      toast({ title: tr('Backup erstellt'), description: `${fmtBytes(res.bytes)} · ${res.rows} ${lang === 'en' ? 'entries' : 'Einträge'}` });
      await refreshBackups();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setBackupErr(msg); toast({ title: 'Backup fehlgeschlagen', description: msg });
    } finally { setBackupBusy(false); }
  }
  async function openBackup(entry: BackupEntry) {
    setPreviewEntry(entry); setPreview(null); setPreviewBusy(true);
    try { setPreview(await previewBackup(entry)); }
    catch (e) { toast({ title: 'Backup nicht lesbar', description: e instanceof Error ? e.message : String(e) }); setPreviewEntry(null); }
    finally { setPreviewBusy(false); }
  }
  async function doRestore(mode: 'replace' | 'merge') {
    if (!previewEntry) return;
    setRestoreBusy(true);
    try {
      const res = await restoreBackup(previewEntry, mode);
      setPreviewEntry(null); setPreview(null);
      toast({ title: tr(mode === 'replace' ? 'Backup ersetzt' : 'Backup zusammengeführt'), description: lang === 'en' ? `${res.added} new · ${res.updated} updated · ${res.kept} kept` : `${res.added} neu · ${res.updated} aktualisiert · ${res.kept} behalten` });
      scheduleV5Round({}, 400);
      if (mode === 'replace') setTimeout(() => window.location.reload(), 500);
      else await refreshBackups();
    } catch (e) { toast({ title: 'Restore fehlgeschlagen', description: e instanceof Error ? e.message : String(e) }); }
    finally { setRestoreBusy(false); }
  }

  function fmtAgo(ts: number): string {
    const diff = Date.now() - ts;
    if (diff < 3600_000) return lang === 'en' ? `${Math.max(1, Math.floor(diff / 60000))} min ago` : `vor ${Math.max(1, Math.floor(diff / 60000))} Min`;
    if (diff < 24 * 3600_000) return lang === 'en' ? `${Math.floor(diff / 3600_000)} h ago` : `vor ${Math.floor(diff / 3600_000)} h`;
    return new Date(ts).toLocaleDateString(dateLocale, { day: '2-digit', month: '2-digit' });
  }

  function saveRelayList(next: string[]) {
    const clean = setRelays(next.join('\n'));
    setRelayList(clean);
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
      .then((lines) => setRelayPing(`ok ${lines.join(' · ')}`))
      .catch(() => setRelayPing('✗'))
      .finally(() => setRelayPinging(false));
  }
  function toggleNotify(on: boolean) {
    if (!on) {
      void unsubscribe().then(() => { setNotifyOn(false); toast({ title: 'Erinnerungen aus' }); });
      return;
    }
    void subscribe()
      .then(async (err) => {
        if (err) { toast({ title: err }); return; }
        setNotifyOn(await active());
        toast({ title: 'Erinnerungen an' });
        void resync(daybook.tasks);
      })
      .catch((err: Error) => toast({ title: err.message || 'Erinnerungen nicht möglich' }));
  }
  function toggleSync(on: boolean) {
    const paused = !on;
    setOfflineOnly(paused);
    setSyncPaused(paused);
    toast({ title: paused ? 'Sync pausiert — nur dieses Gerät' : 'Sync wieder an' });
    if (!paused) scheduleV5Round({}, 300);
  }
  function toggleFuzz(on: boolean) {
    setFuzzOn(on);
    try { if (on) localStorage.setItem('daybook5:fuzz', '1'); else localStorage.removeItem('daybook5:fuzz'); } catch { /* ignore */ }
    toast({ title: on ? 'Zeitstempel werden verwischt' : 'Zeitstempel exakt' });
  }
  function openQr() {
    setQrSheet(true);
    if (!v5SelfQr) void QRCode.toDataURL(v5Npub, { margin: 1, width: 280 }).then(setV5SelfQr).catch(() => toast({ title: 'QR fehlgeschlagen' }));
  }
  function sendInvites() {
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
        setShareSheet(false);
        scheduleV5Round({}, 300);
      } catch (err) {
        toast({ title: 'Teilen fehlgeschlagen', description: err instanceof Error ? err.message : '' });
      } finally {
        setV5BulkBusy(false);
      }
    })();
  }

  const pages: Record<Exclude<Page, 'root'>, { title: string; node: ReactNode }> = {
    appearance: {
      title: 'Darstellung',
      node: (
        <>
          <Group title="Erscheinungsbild" footer="Gilt sofort.">
            <CheckRow label="Dunkel" value={'dark' as ThemeSetting} current={theme} onPick={setThemeSetting} />
            <CheckRow label="Hell" value={'light' as ThemeSetting} current={theme} onPick={setThemeSetting} />
            <CheckRow label="System" value={'system' as ThemeSetting} current={theme} onPick={setThemeSetting} />
          </Group>
          <Group title="Sprache" footer="Weitere Sprachen folgen später.">
            {LANGS.map((l) => (
              <CheckRow key={l.id} label={l.label} value={l.id as Lang} current={lang} onPick={(v) => setLang(v)} />
            ))}
          </Group>
        </>
      ),
    },
    calendar: {
      title: 'Kalender & Aufgaben',
      node: (
        <>
          <Group title="Woche beginnt">
            <CheckRow label="Montag" value={'1' as '1' | '0'} current={String(weekStartsOn) as '1' | '0'} onPick={(v) => onWeekStartChange(v === '1' ? 1 : 0)} />
            <CheckRow label="Sonntag" value={'0' as '1' | '0'} current={String(weekStartsOn) as '1' | '0'} onPick={(v) => onWeekStartChange(v === '1' ? 1 : 0)} />
          </Group>
          <Group footer="Erledigte Aufgaben in Listen und Suchen mit anzeigen.">
            <SwitchRow label="Erledigte Aufgaben anzeigen" checked={showCompleted} onChange={onShowCompletedChange} />
          </Group>
        </>
      ),
    },
    reminders: {
      title: 'Erinnerungen',
      node: (
        <>
          <Group footer="Meldet fällige Aufgaben mit Uhrzeit — auch bei geschlossener App.">
            <SwitchRow label="Erinnerungen" checked={notifyOn} onChange={toggleNotify} />
          </Group>
          {perm === 'denied' ? (
            <Group>
              <RowShell label="Im Browser blockiert" sub="Website-Einstellungen öffnen und Benachrichtigungen erlauben." />
            </Group>
          ) : null}
          {notifyOn ? (
            <Group title="Check">
              <ActionRow
                label="Testmeldung senden"
                onClick={() => { void testNotification().then((ok) => toast({ title: ok ? 'Testmeldung gezeigt' : 'Testmeldung fehlgeschlagen' })); }}
              />
            </Group>
          ) : null}
        </>
      ),
    },
    servers: {
      title: 'Server',
      node: (
        <>
          <Group>
            <RowShell
              onClick={() => { toast({ title: 'Sync gestartet' }); void daybook.syncNow(); }}
              label={<span className="flex items-center gap-2"><span aria-hidden className={cn('inline-block size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-red-500')} />{connected ? tr('Verbunden') : tr('Offline')}</span>}
              sub={connected ? (lang === 'en' ? `Last round ${lastRoundMs ? `${lastRoundMs} ms · ` : ''}tap to sync` : `Letzte Runde ${lastRoundMs ? `${lastRoundMs} ms · ` : ''}tippen für Sync`) : `${statusText} · ${lang === 'en' ? 'tap to sync' : 'tippen für Sync'}`}
              right={<RefreshCw className="size-4 text-muted-foreground" aria-hidden="true" />}
            />
          </Group>
          <Group title={lang === 'en' ? `Servers · ${relayList.length}` : `Server · ${relayList.length}`} footer="Tippen = testen · mindestens einer bleibt.">
            <ul aria-label="Relay-Liste" className="divide-y divide-border/50">
              {relayList.map((url) => {
                const st = relayState[url];
                return (
                  <li key={url} className="flex min-h-[52px] items-center gap-2 px-3.5 py-2">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => testRelays([url])} title={url}>
                      <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{url.replace(/^wss?:\/\//, '')}</span>
                      <span className={cn('shrink-0 text-[11px] tabular-nums', st ? (st.ok ? 'text-emerald-400' : 'text-red-400') : 'text-muted-foreground')}>
                        {st ? (st.ok ? `✓ ${st.ms} ms` : '✗') : '–'}
                      </span>
                    </button>
                    <button
                      type="button" aria-label={`Server entfernen: ${url}`} disabled={relayList.length <= 1}
                      className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground/80 hover:bg-muted hover:text-foreground disabled:opacity-30"
                      onClick={() => saveRelayList(relayList.filter((u) => u !== url))}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
            <ActionRow label="Server hinzufügen" testid="server-add" onClick={() => setServerSheet(true)} />
          </Group>
          <Group>
            <ActionRow label={relayPinging ? 'Teste …' : 'Alle testen'} disabled={relayPinging} onClick={() => testRelays(relayList)} />
          </Group>
          {relayPing ? <p className="px-3.5 text-[11px] text-muted-foreground" data-testid="relay-ping">{relayPing}</p> : null}
          <div className="px-3.5 pt-1">
            <button
              type="button"
              className="rounded-lg py-1.5 text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground"
              onClick={() => { saveRelayList(DEFAULT_RELAYS); setRelayState({}); toast({ title: 'Standard-Server gesetzt' }); }}
            >
              Standard-Relays wiederherstellen
            </button>
          </div>
        </>
      ),
    },
    backups: {
      title: 'Backups',
      node: (
        <>
          <Group title="Überblick" footer={backupErr ? <span className="text-amber-400" data-testid="backup-error">{backupErr}</span> : 'Verschlüsselt (AES-GCM), Schlüssel nur für dich (NIP-44). 7 Tage + 4 Wochen.'}>
            <RowShell
              label="Letzte Sicherung"
              sub={!lastB ? 'Noch keine Sicherung — „Jetzt sichern" unten.' : undefined}
              right={lastB ? <span className="tabular-nums">{backupLabel}</span> : null}
            />
            <SwitchRow
              label="Auto-Backup" ariaLabel="Auto-Backup"
              checked={backupAuto}
              onChange={(on) => { setBackupAuto(on); persistBackupAuto(on); toast({ title: on ? 'Auto-Backup an' : 'Auto-Backup aus' }); }}
            />
          </Group>
          <Group title={lang === 'en' ? `Snapshots${backups.length ? ` · ${backups.length}` : ''}` : `Stände${backups.length ? ` · ${backups.length}` : ''}`}>
            {backups.length === 0 ? (
              <RowShell label="Noch kein Backup" sub={'„Jetzt sichern“ erstellt das erste (≈1 Sek.).'} />
            ) : (
              <ul aria-label="Backup-Liste" className="divide-y divide-border/50">
                {backups.slice(0, 8).map((e) => (
                  <li key={e.hash}>
                    <button type="button" className="flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/30" onClick={() => void openBackup(e)}>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-medium leading-tight">{new Date(e.createdAt).toLocaleString(dateLocale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                        <span className="mt-0.5 block font-mono text-[10px] text-muted-foreground">{e.hash.slice(0, 8)}…{e.version ? ` · v${e.version}` : ''}</span>
                      </span>
                      <span className="shrink-0 text-[12px] text-muted-foreground">{e.reason === 'manual' ? tr('manuell') : tr('auto')} · {fmtBytes(e.size)}</span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Group>
          <Group title="Aktionen">
            <ActionRow label={backupBusy ? 'Sichere …' : 'Jetzt sichern'} icon={backupBusy ? undefined : RotateCcw} disabled={backupBusy} onClick={() => void runBackupNow()} testid="backup-now" />
            <ActionRow label="Speicherziel" value={<span className="font-mono text-[11px]">{blossomServerUrl.replace(/^https?:\/\//, '')}</span>} onClick={() => { setBlossomServerUrl(blossomServer()); setBlossomSheet(true); }} />
            <ActionRow label="Sicherung laden (JSON, unverschlüsselt)" onClick={() => void daybook.exportBackup()} />
          </Group>
        </>
      ),
    },
    sharing: {
      title: 'Teilen',
      node: (
        <>
          <Group title="Teilen" footer="Geteilte Kalender heißen „… · geteilt“. Partner braucht Daybook + deine Einladung.">
            <ActionRow label="Kalender teilen" icon={Users} onClick={() => setShareSheet(true)} testid="share-open" />
            <ActionRow label="Code einlösen" onClick={() => setJoinSheet(true)} testid="join-open" />
          </Group>
          <Group title="So geht's" footer="Deine Relays transportieren nur verschlüsselte Schlüssel; Inhalte bleiben Ende-zu-Ende.">
            <RowShell label="1. Kalender wählen" />
            <RowShell label="2. Sync-Adresse des Partners" />
            <RowShell label="3. Partner nimmt oben an" />
          </Group>
        </>
      ),
    },
    devices: {
      title: 'Geräte',
      node: (
        <>
          <Group title="Meine Geräte" footer="Sync-Adresse (npub) des anderen Geräts — neue Kalender/Keys gehen automatisch verschlüsselt dorthin.">
            {keyDevices.length > 0 ? keyDevices.map((d) => (
              <RowShell
                key={d} label={<span className="font-mono text-[12px]">{d.slice(0, 8)}…{d.slice(-5)}</span>}
                right={(
                  <button type="button" className="grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-muted" aria-label={`Gerät entfernen: ${d}`} onClick={() => setKeyDevices(setDevicePubkeys(keyDevices.filter((x) => x !== d)))}>
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                )}
              />
            )) : <RowShell label="Kein weiteres Gerät" />}
            <ActionRow label="Gerät hinzufügen" testid="device-add" onClick={() => setDeviceSheet(true)} />
          </Group>
          <Group title="Vertrauenswürdige Geräte" footer="Diese Geräte entsperren ohne Passphrase. Verlorenes Gerät hier entfernen.">
            {devices.slice(0, showAllDevices ? devices.length : 4).map((device) => (
              <RowShell
                key={device.id} icon={Smartphone} label={device.name}
                sub={new Date(device.seen).toLocaleDateString(dateLocale)}
                right={(
                  <button type="button" className="h-9 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted" onClick={() => { void removeDevice(device.id).then(() => listDevices().then(setDevices)); }}>
                    entfernen
                  </button>
                )}
              />
            ))}
            {devices.length === 0 ? <RowShell label="Keine hinterlegt." /> : null}
            {devices.length > 4 ? (
              <ActionRow label={showAllDevices ? 'weniger anzeigen' : `alle anzeigen (${devices.length})`} onClick={() => setShowAllDevices((v) => !v)} />
            ) : null}
            <ActionRow
              label="Server-Sitzungen erneuern"
              testid="logout-all"
              onClick={() => {
                if (!window.confirm('Alle Server-Sitzungen (Push, Reminder, Quota) erneuern? Dieses Gerät meldet sich automatisch neu an; andere Geräte tun das beim nächsten Start.')) return;
                void sync.logoutAll().then((n) => {
                  sync.forgetToken();
                  toast({ title: `${n} Sitzungen ersetzt`, description: 'Melde dieses Gerät neu an …' });
                  window.setTimeout(() => window.location.reload(), 700);
                }).catch((err: Error) => toast({ title: 'Abmelden fehlgeschlagen', description: err.message }));
              }}
            />
          </Group>
        </>
      ),
    },
    security: {
      title: 'Konto & Schlüssel',
      node: (
        <>
          <Group title="Identität">
            <ActionRow
              label="Öffentlicher Schlüssel"
              value={<span className="font-mono text-[11px]">{v5Npub ? `${v5Npub.slice(0, 10)}…${v5Npub.slice(-4)}` : '—'}</span>}
              icon={Copy}
              onClick={() => { if (!v5Npub) return; void navigator.clipboard?.writeText(v5Npub); toast({ title: 'npub kopiert' }); }}
            />
            {pubHex ? (
              <ActionRow
                label="Roher Schlüssel"
                value={<span className="font-mono text-[11px]">{`${pubHex.slice(0, 8)}…${pubHex.slice(-4)}`}</span>}
                icon={Copy}
                onClick={() => { void navigator.clipboard?.writeText(pubHex); toast({ title: 'hex kopiert' }); }}
              />
            ) : null}
            <RowShell label="Anmelde-Art" right={<span className="rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium" data-testid="signer-chip">{signerLabel}</span>} />
            <RowShell label="Schlüssel" right={<span className={cn('text-[11px]', signerKind === 'local' || hasKeysafe ? 'text-emerald-400' : 'text-amber-400')}>{keysafeStatus}</span>} />
            <ActionRow label="QR-Code meiner Sync-Adresse" icon={QrCode} onClick={openQr} />
          </Group>
          <Group title="Öffentliches Profil" footer="Nur Name (+ Bild) auf Nostr; Kalender bleiben privat.">
            <ActionRow label="Profil veröffentlichen" value={profileName || undefined} onClick={() => setProfileSheet(true)} />
          </Group>
          <Group title="Datei">
            <ActionRow label="Sicherung laden (JSON, unverschlüsselt)" onClick={() => void daybook.exportBackup()} />
          </Group>
          <Group>
            <RowShell
              icon={Trash2} destructive label="Gerät leeren"
              sub="Löscht Passphrase-Schlüssel + lokale Daten. Anmelden holt alles von den Servern zurück."
              onClick={() => setClearAsk(true)}
            />
          </Group>
        </>
      ),
    },
    privacy: {
      title: 'Datenschutz',
      node: (
        <>
          <Group footer="Neue/geänderte Einträge bekommen ein zufälliges Rückdatum (±15 Min) — der Server sieht nicht, wann genau du etwas angelegt hast.">
            <SwitchRow label="Zeitstempel verwischen" checked={fuzzOn} onChange={toggleFuzz} />
          </Group>
          <Group title="Was Server sehen">
            <div className="space-y-1 px-3.5 py-3 text-[12px] leading-snug text-muted-foreground">
              <p>Art des Eintrags, Kalender-Kennung, ungefähre Zeit, Größe.</p>
              <p className="text-foreground/80">Inhalte sind Ende-zu-Ende verschlüsselt. Keine Analytics, kein Tracking, kein Google.</p>
            </div>
          </Group>
        </>
      ),
    },
    diagnose: {
      title: 'Diagnose',
      node: (
        <>
          <Group title="Zustand">
            {v5Diag ? (
              <div className="space-y-1 px-3.5 py-3 font-mono text-[10px] leading-relaxed">
                <div>keys {v5Diag.keys.length}: {v5Diag.keys.map((k) => `${k.cal.slice(0, 6)}:${k.epoch}:${k.role[0]}`).join(' · ') || '—'}</div>
                <div>items {v5Diag.live}/{v5Diag.items} · locked {v5Diag.locked} · cals {v5Diag.cals} (locked {v5Diag.calsLocked})</div>
                <div>backfill {v5Diag.backfill.length} · self {v5Diag.selfwrapped} · wraps {v5Diag.seenWraps}</div>
                {v5Diag.calHealth?.slice(0, 6).map((h) => (
                  <div key={h.cal} className={h.error ? 'text-destructive' : h.locked > 0 ? 'text-amber-400' : ''}>
                    {h.cal.slice(0, 6)}: {h.error ? `Fehler ${h.error}` : `${h.local ?? '?'}/${h.snap ?? '?'} · miss ${h.missing ?? 0} · stale ${h.stale ?? 0} · +${h.fresh} · locked ${h.locked}${h.peer && h.peer.length ? ' · peer ' + h.peer.map((p) => p.count + (p.diff && !(h.missing ?? 0) && !(h.stale ?? 0) ? '≠' : '✓')).join(',') : ''}`}
                  </div>
                ))}
                <div>outbox {v5Diag.outbox.live} live · {v5Diag.outbox.dead} dead{v5Diag.outbox.top.length ? ` · ${v5Diag.outbox.top.join(' ')}` : ''}</div>
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded bg-background/60 p-1 text-[9px] leading-tight">{dlogLines(40).join('\n') || 'log leer'}</pre>
              </div>
            ) : <RowShell label="Noch keine Diagnose" />}
          </Group>
          <Group title="Log & Kopieren">
            <ActionRow label="Debug-Log kopieren (inkl. Gerät)" icon={Copy} onClick={() => {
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
              const diagTxt = v5Diag ? `keys ${v5Diag.keys.length} · items ${v5Diag.live}/${v5Diag.items} locked ${v5Diag.locked} cals ${v5Diag.cals}/${v5Diag.calsLocked} backfill ${v5Diag.backfill.length} self ${v5Diag.selfwrapped} wraps ${v5Diag.seenWraps}\n` + (v5Diag.calHealth ?? []).map((h) => `${h.cal.slice(0, 6)} local ${h.local} snap ${h.snap} missing ${h.missing} stale ${h.stale} fresh ${h.fresh} locked ${h.locked} peer ${(h.peer ?? []).map((p) => p.count + (p.diff && !(h.missing ?? 0) && !(h.stale ?? 0) ? '!' : '')).join(',')} ${h.error ?? ''}`).join('\n') + `\noutbox live ${v5Diag.outbox.live} dead ${v5Diag.outbox.dead} ${v5Diag.outbox.top.join(' ')}` : '—';
              void navigator.clipboard?.writeText(`${head}\n${diagTxt}\n--- log ---\n${dlogLines(150).join('\n')}`);
              toast({ title: 'Debug-Log kopiert' });
            }} />
            <ActionRow label="Log leeren" onClick={() => { clearDlog(); toast({ title: 'Log geleert' }); }} />
            <ActionRow label="Diagnose kopieren" icon={Copy} onClick={() => {
              const txt = v5Diag ? `keys ${v5Diag.keys.length} · items ${v5Diag.live}/${v5Diag.items} locked ${v5Diag.locked} cals ${v5Diag.cals}/${v5Diag.calsLocked} backfill ${v5Diag.backfill.length} self ${v5Diag.selfwrapped} wraps ${v5Diag.seenWraps}\n` + (v5Diag.calHealth ?? []).map((h) => `${h.cal.slice(0, 6)} local ${h.local} snap ${h.snap} missing ${h.missing} stale ${h.stale} fresh ${h.fresh} locked ${h.locked} peer ${(h.peer ?? []).map((p) => p.count + (p.diff && !(h.missing ?? 0) && !(h.stale ?? 0) ? '!' : '')).join(',')} ${h.error ?? ''}`).join('\n') + `\noutbox live ${v5Diag.outbox.live} dead ${v5Diag.outbox.dead} ${v5Diag.outbox.top.join(' ')}` : '—';
              void navigator.clipboard?.writeText(txt);
              toast({ title: 'Diagnose kopiert' });
            }} />
          </Group>
          <Group title="Reparatur" footer="Eigener Server zuerst eintragen; Teilen klappt, wenn beide einen gemeinsamen Server haben.">
            <ActionRow label="Neu von Servern holen" disabled={!v5On} onClick={() => {
              void resetV5Local().then(() => {
                toast({ title: 'Lokal geleert', description: 'Holt Keys + Daten von den Servern' });
                window.dispatchEvent(new Event('daybook5:ready'));
              });
            }} />
            <ActionRow label="Alles hochladen" disabled={!v5On} onClick={() => {
              toast({ title: 'Lade alles hoch …' });
              void republishAllV5().then((r) => toast({ title: `${r.count} Events neu angeboten`, description: r.pending ? `${r.pending} offen` : 'aktuell' }));
            }} />
            <ActionRow label="Keys neu sichern" disabled={!v5On} onClick={() => { void rewrapAllKeys().then((n) => toast({ title: `${n} Keys gesichert` })); }} />
            <ActionRow label="Snapshot neu bauen" disabled={!v5On} onClick={() => { void rebuildSnapshots().then((n) => { toast({ title: 'Snapshots neu gebaut', description: `${n} Events` }); scheduleV5Round({}, 300); }); }} />
            <ActionRow label="Nur erster Server aktiv" onClick={() => {
              const first = getRelays()[0];
              if (!first) { toast({ title: 'Kein Server eingetragen' }); return; }
              const clean = setRelays([first]);
              setRelayList(clean);
              toast({ title: 'Nur erster Server aktiv', description: first.replace(/^wss?:\/\//, '') });
            }} />
            <ActionRow label="Lokale DB neu aufbauen" onClick={() => { switchV5Db('manual'); toast({ title: 'Lokale DB frisch — lade neu …' }); window.setTimeout(() => window.location.reload(), 300); }} />
            <ActionRow label="Diagnose-Verlauf löschen" onClick={() => { try { localStorage.removeItem('daybook4:debuglog'); } catch { /* ignore */ } toast({ title: 'Diagnose-Verlauf gelöscht' }); }} />
            <ActionRow label={v5On ? 'v5 aus (Dev)' : 'v5 an (Dev)'} onClick={() => { setV5Enabled(!v5On); setV5On(!v5On); window.setTimeout(() => window.location.reload(), 200); }} />
          </Group>
          <Group title="Lokal">
            <RowShell label="Kalender" right={`${daybook.calendars.length}`} />
            <RowShell label="Speicher" right={<span className="tabular-nums">{quotaText}</span>} />
          </Group>
        </>
      ),
    },
    about: {
      title: 'Über Daybook',
      node: (
        <>
          <Group title="Über" footer="Lokal zuerst, Sync optional. Kein Google, keine Analytics.">
            <RowShell label="App-Version" right={<span className="font-mono text-xs" title={`build ${window.__daybookBuild || '—'}`}>{window.__daybookVersion || '—'}</span>} />
            <RowShell label="Build" right={<span className="font-mono text-xs">{window.__daybookBuild || '—'}</span>} />
          </Group>
          <DonateCard />
        </>
      ),
    },
  };

  const root = (
    <>
      <button
        type="button" onClick={() => setPage('security')} data-testid="settings-status"
        className="flex w-full items-center gap-3 rounded-xl border border-border/50 bg-card/70 px-3.5 py-3 text-left shadow-sm transition-colors hover:bg-muted/30"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/15 text-sm font-semibold text-primary">
          {(profileName || 'D').slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold leading-tight">{profileName || 'Daybook'}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span aria-hidden className={cn('inline-block size-2 rounded-full', connected ? 'bg-emerald-500' : 'bg-red-500')} />
            {connected ? `${tr('Synchronisiert')}${daybook.lastSync ? ` · ${fmtAgo(daybook.lastSync)}` : ''}` : statusText}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
      </button>

      <Group title="Allgemein">
        <NavRow label="Darstellung" value={`${themeLabel} · ${langLabel}`} onClick={() => setPage('appearance')} />
        <NavRow label="Kalender & Aufgaben" value={`${weekStartsOn === 1 ? tr('Mo') : tr('So')} · ${showCompleted ? tr('mit erledigten') : tr('offen')}`} onClick={() => setPage('calendar')} />
        <SwitchRow label="Erinnerungen" checked={notifyOn} onChange={toggleNotify} />
      </Group>

      <Group title="Sync & Backup">
        <SwitchRow label="Synchronisation" checked={!offlineOnly} onChange={toggleSync} />
        <NavRow label="Server" value={`${relayList.length}`} onClick={() => setPage('servers')} />
        <NavRow label="Backups" value={backupLabel} onClick={() => setPage('backups')} sub={backupErr ? <span className="text-amber-400">{tr('Fehler — tippen')}</span> : undefined} />
        <NavRow label="Teilen" value={lang === 'en' ? `${daybook.calendars.length} ${daybook.calendars.length === 1 ? 'calendar' : 'calendars'}` : `${daybook.calendars.length} Kalender`} onClick={() => setPage('sharing')} />
      </Group>

      <Group title="Sicherheit & Datenschutz">
        <NavRow label="Geräte" value={`${devices.length + keyDevices.length}`} onClick={() => setPage('devices')} />
        <NavRow label="Datenschutz" onClick={() => setPage('privacy')} />
      </Group>

      <Group title="Mehr">
        <NavRow label="Über Daybook" value={window.__daybookVersion || '—'} onClick={() => setPage('about')} />
        <NavRow label="Diagnose" onClick={() => setPage('diagnose')} />
      </Group>

      <Group>
        <div className="flex min-h-[52px] items-center gap-3 px-3.5 py-2.5" data-testid="lock-row">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-medium leading-tight">{tr('Abmelden')}</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{tr('Sitzung beenden — neu mit Passphrase oder Signer einloggen.')}</span>
          </span>
          <button
            type="button" role="switch" aria-checked="false" aria-label={tr('Abmelden')}
            onClick={() => setLockAsk(true)}
            className="relative inline-flex h-7 w-12 shrink-0 items-center rounded-full bg-muted-foreground/35 transition-colors active:bg-muted-foreground/50"
          >
            <span aria-hidden="true" className="inline-block size-5 translate-x-[3px] rounded-full bg-white shadow" />
          </button>
        </div>
      </Group>
    </>
  );

  const p = page === 'root' ? null : pages[page];

  return (
    <div className="mx-auto w-full max-w-xl space-y-4 pb-8" id="settings-root">
      {page === 'root' ? (
        <header className="px-1">
          <h1 className="text-[28px] font-bold tracking-tight">Einstellungen</h1>
        </header>
      ) : (
        <header className="sticky top-0 z-10 -mx-1 flex h-11 items-center bg-background/90 px-1 backdrop-blur">
          <button type="button" data-testid="settings-back" onClick={() => setPage('root')} className="inline-flex h-10 items-center gap-0.5 rounded-lg px-1.5 text-[15px] text-primary hover:bg-muted/40">
            <ChevronLeft className="size-5" aria-hidden="true" /> Einstellungen
          </button>
          <h2 className="pointer-events-none absolute left-1/2 -translate-x-1/2 text-[15px] font-semibold">{p?.title}</h2>
        </header>
      )}
      {page === 'root' ? root : p?.node}

      <Sheet open={serverSheet} onOpenChange={setServerSheet} title="Server hinzufügen" desc="WebSocket-URL deines Relays (wss://).">
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-[12px]" placeholder="wss://relay.example.com"
          value={relayInput} onChange={(e) => setRelayInput(e.target.value)} spellCheck={false} aria-label="Neuer Server" autoFocus
        />
        <Button
          className="h-11 w-full" disabled={!relayInput.trim()}
          onClick={() => {
            const url = relayInput.trim();
            if (!/^wss?:\/\/[^\s]+$/i.test(url)) { toast({ title: 'Server-URL muss mit wss:// beginnen' }); return; }
            if (relayList.includes(url)) { toast({ title: 'Server ist schon drin' }); return; }
            saveRelayList([...relayList, url]);
            setRelayInput('');
            setServerSheet(false);
            toast({ title: 'Server hinzugefügt' });
          }}
        >
          Hinzufügen
        </Button>
      </Sheet>

      <Sheet open={shareSheet} onOpenChange={setShareSheet} title="Kalender teilen" desc="Kalender wählen, Sync-Adresse des Partners eingeben.">
        <div className="flex flex-wrap gap-1.5">
          {daybook.calendars.map((c) => {
            const checked = v5Picked !== null ? v5Picked.includes(c.id) : !/^Private$/i.test(c.name);
            return (
              <button
                key={c.id} type="button"
                onClick={() => {
                  const base = v5Picked !== null ? v5Picked : daybook.calendars.filter((x) => !/^Private$/i.test(x.name)).map((x) => x.id);
                  setV5Picked(base.includes(c.id) ? base.filter((x) => x !== c.id) : [...base, c.id]);
                }}
                className={cn('h-9 rounded-full border px-3 text-xs', checked ? 'border-primary bg-primary/15 text-primary' : 'border-border/60 text-muted-foreground')}
              >
                {c.name}
              </button>
            );
          })}
        </div>
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-[12px]" placeholder="npub1… oder Kontakt"
          value={v5Partner} onChange={(e) => setV5Partner(e.target.value)} spellCheck={false} aria-label="Sync-Adresse Partner" autoFocus
        />
        <p className="text-[11px] leading-snug text-muted-foreground">„Private“ ist nie vorausgewählt. Geteilte Kalender heißen danach „… · geteilt“.</p>
        <Button className="h-11 w-full" disabled={v5BulkBusy || !v5Partner.trim()} onClick={sendInvites}>{v5BulkBusy ? '…' : 'Einladen'}</Button>
      </Sheet>

      <Sheet open={joinSheet} onOpenChange={setJoinSheet} title="Code einlösen" desc="Einladungscode DB5-… oder Link einfügen.">
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-[12px]" placeholder="DB5-… oder Link"
          value={v5Join} onChange={(e) => setV5Join(e.target.value)} spellCheck={false} aria-label="Einladungscode" autoFocus
        />
        <Button
          className="h-11 w-full" disabled={v5JoinBusy || !v5Join.trim()}
          onClick={() => {
            setV5JoinBusy(true);
            void acceptV5Invite(v5Join.trim())
              .then(() => {
                toast({ title: 'Kalender beigetreten', description: 'Termine werden geladen …' });
                setV5Join('');
                setJoinSheet(false);
                scheduleV5Round({}, 200);
              })
              .catch((err: Error) => toast({ title: 'Code nicht erkannt', description: err.message }))
              .finally(() => setV5JoinBusy(false));
          }}
        >
          Beitreten
        </Button>
      </Sheet>

      <Sheet open={deviceSheet} onOpenChange={setDeviceSheet} title="Gerät hinzufügen" desc="Sync-Adresse (npub) des anderen Geräts (z. B. iPad).">
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-[12px]" placeholder="npub1…"
          value={deviceAddr} onChange={(e) => setDeviceAddr(e.target.value)} spellCheck={false} aria-label="Geräte-Adresse" autoFocus
        />
        <Button
          className="h-11 w-full" disabled={!deviceAddr.trim()}
          onClick={() => {
            const res = addDeviceAddress(deviceAddr);
            if (!res.ok) { toast({ title: res.error ?? 'npub ungültig' }); return; }
            setKeyDevices(getDevicePubkeys());
            setDeviceAddr('');
            setDeviceSheet(false);
            toast({ title: 'Gerät hinzugefügt', description: 'Keys werden beim nächsten Sync verschickt' });
            scheduleV5Round({}, 300);
          }}
        >
          Hinzufügen
        </Button>
      </Sheet>

      <Sheet open={profileSheet} onOpenChange={setProfileSheet} title="Öffentliches Profil" desc="Nur Anzeigename (Kind 0) — Kalender bleiben privat.">
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 text-[15px]" placeholder="Anzeigename"
          value={profileName} onChange={(e) => setProfileName(e.target.value)} autoFocus
        />
        <Button
          className="h-11 w-full" disabled={publishingProfile || !profileName.trim()}
          onClick={() => {
            setPublishingProfile(true);
            void publishMyProfile(profileName)
              .then((ok) => {
                if (ok) { try { localStorage.setItem('daybook5:profileName', profileName.trim()); } catch { /* ignore */ } }
                toast({ title: ok ? 'Profil veröffentlicht' : 'Nichts veröffentlicht', description: 'Name + Bild sind öffentlich auf Nostr; Kalender bleiben privat.' });
                if (ok) setProfileSheet(false);
              })
              .finally(() => setPublishingProfile(false));
          }}
        >
          {publishingProfile ? '…' : 'Veröffentlichen'}
        </Button>
      </Sheet>

      <Sheet open={qrSheet} onOpenChange={setQrSheet} title="Meine Sync-Adresse" desc={v5Npub}>
        {v5SelfQr ? <img src={v5SelfQr} alt="QR-Code meiner Sync-Adresse" className="mx-auto size-56 rounded-lg bg-white p-2" /> : <p className="py-8 text-center text-sm text-muted-foreground">QR wird erzeugt …</p>}
      </Sheet>

      <Sheet open={blossomSheet} onOpenChange={setBlossomSheet} title="Speicherziel" desc="Blossom-Server für die verschlüsselten Backups.">
        <input
          className="h-11 w-full rounded-lg border border-input bg-background px-3 font-mono text-[12px]" placeholder="https://blossom.primal.net"
          value={blossomServerUrl} onChange={(e) => setBlossomServerUrl(e.target.value)} spellCheck={false} aria-label="Blossom-Server" autoFocus
        />
        <p className="text-[11px] leading-snug text-muted-foreground">Standard: blossom.primal.net, Fallback: blossom.data.haus (automatisch bei Fehler).</p>
        <div className="flex gap-2">
          <Button
            variant="outline" className="h-11 flex-1"
            onClick={() => { setBlossomServerUrl('https://blossom.primal.net'); setBlossomServer(''); }}
          >
            Standard
          </Button>
          <Button
            className="h-11 flex-1"
            onClick={() => {
              const v = blossomServerUrl.trim();
              if (v && !/^https?:\/\/[^\s]+$/i.test(v)) { toast({ title: 'URL muss mit https:// beginnen' }); return; }
              setBlossomServer(v);
              setBlossomSheet(false);
              toast({ title: 'Speicherziel gespeichert' });
            }}
          >
            Speichern
          </Button>
        </div>
      </Sheet>

      <Dialog open={previewEntry !== null} onOpenChange={(o) => { if (!o && !restoreBusy) { setPreviewEntry(null); setPreview(null); } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Backup wiederherstellen</DialogTitle>
            <DialogDescription>
              {preview ? `${tr('Stand:')} ${new Date(preview.exportedAt).toLocaleString(dateLocale)} · ${previewTotal} ${lang === 'en' ? 'entries' : 'Einträge'}` : tr('Backup wird geladen und geprüft …')}
            </DialogDescription>
          </DialogHeader>
          {previewBusy ? (
            <p className="py-4 text-sm text-muted-foreground">Entschlüssele …</p>
          ) : preview ? (
            <div className="mt-2 space-y-3 text-xs">
              <ul className="space-y-1 rounded-lg bg-muted/30 p-2.5">
                {Object.entries(preview.counts).map(([k, n]) => (
                  <li key={k} className="flex justify-between">
                    <span className="text-muted-foreground">{tr(({ notes: 'Notizen', events: 'Termine', tasks: 'Aufgaben', calendars: 'Kalender', habits: 'Habits', habitLogs: 'Habit-Logs', goals: 'Ziele', contacts: 'Kontakte', keys: 'Schlüssel' } as Record<string,string>)[k] ?? k)}</span>
                    <span className="tabular-nums">{n}</span>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] leading-snug text-muted-foreground">
                <b>Zusammenführen</b>: nur Neuere überschreiben. <b>Ersetzen</b>: auf diesen Stand zurücksetzen (Safety-Backup vorher).
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <Button variant="ghost" disabled={restoreBusy} onClick={() => { setPreviewEntry(null); setPreview(null); }}>Abbrechen</Button>
                <Button variant="outline" disabled={restoreBusy} onClick={() => void doRestore('merge')}>Zusammenführen</Button>
                <Button disabled={restoreBusy} onClick={() => void doRestore('replace')}>Ersetzen</Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={lockAsk} onOpenChange={setLockAsk}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LockKeyhole className="size-4" aria-hidden="true" /> Abmelden?
            </DialogTitle>
            <DialogDescription>
              Die Sitzung endet und die App ist zu. Danach kannst du dich mit Passphrase, Amber, Bunker oder NIP-07 neu einloggen. Deine Daten bleiben auf dem Gerät.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setLockAsk(false)}>Abbrechen</Button>
            <Button onClick={() => { setLockAsk(false); onLogout(); }}>
              <LockKeyhole className="size-4" aria-hidden="true" /> Abmelden
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={clearAsk} onOpenChange={setClearAsk}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Gerät leeren?</DialogTitle>
            <DialogDescription>Löscht Passphrase-Schlüssel und lokale Daten. Der Server behält alles — Anmelden holt es zurück.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setClearAsk(false)}>Abbrechen</Button>
            <Button variant="destructive" onClick={() => { setClearAsk(false); onClearDevice(); }}>Leeren</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
