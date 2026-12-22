// Kontakte: Sync-Adresse (npub/NIP-05) + Name. v5-kind 30307 → geräteübergreifend.
import { useMemo, useState } from 'react';
import { Trash2, UserPlus, RefreshCw, Copy, Check, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/useToast';
import * as sync from '@/lib/sync';
import { nip19 } from 'nostr-tools';
import { fetchKind0, pubkeyOf, resolveNip05 } from '@/lib/nostr/contactNostr';
import { createV5Invite, scheduleV5Round } from '@/lib/nostr/syncv5';
import type { Contact } from '@/lib/types';

export interface ContactsPaneProps {
  contacts: Contact[];
  calendars: { id: string; name: string }[];
  onAdd: (name: string, address: string, extra?: Record<string, unknown>) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onUpdate?: (id: string, patch: { name?: string; npub?: string; nip05?: string; picture?: string; note?: string }) => void;
}

const short = (v: string) => (v.length > 22 ? `${v.slice(0, 12)}…${v.slice(-6)}` : v);
const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

export function ContactsPanel({ contacts, calendars, onAdd, onRemove, onRename, onUpdate }: ContactsPaneProps) {
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [editing, setEditing] = useState('');
  const [editName, setEditName] = useState('');
  const [shown, setShown] = useState<string>('');
  const [shared, setShared] = useState<string[]>([]);
  const [refreshingId, setRefreshingId] = useState('');
  const [shareFor, setShareFor] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [invited, setInvited] = useState<Record<string, string[]>>({});

  const a = address.trim();
  const kind = useMemo(() => {
    if (!a) return 'empty' as const;
    if (/^npub1[02-9ac-hj-np-z]{20,}$/i.test(a)) return 'npub' as const;
    if (/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(a)) return 'nip05' as const;
    if (/^[0-9a-f]{32}$/i.test(a)) return 'hex32' as const;
    if (/^DB5-/i.test(a)) return 'invite' as const;
    return 'bad' as const;
  }, [a]);

  const submit = async () => {
    if (!name.trim() || busy || kind === 'bad' || kind === 'invite') return;
    setBusy(true);
    try {
      if (kind === 'nip05') {
        const res = await resolveNip05(a);
        if (!res) { toast({ title: 'NIP-05 nicht gefunden', description: a }); return; }
        onAdd(name.trim(), nip19.npubEncode(res.pubkey), { nip05: a.toLowerCase() });
      } else {
        onAdd(name.trim(), a);
      }
      setName(''); setAddress('');
    } finally { setBusy(false); }
  };

  async function showShared(c: Contact) {
    setShown(c.id); setShared(['…']);
    try {
      const pub = c.npub ? pubkeyOf(c.npub) : null;
      const hits: string[] = [];
      for (const cal of calendars) {
        const members = await sync.membersOf(cal.id).catch(() => []);
        if (members.some((m) => (c.account && m.account === c.account) || (pub && (m as { pubkey?: string }).pubkey === pub))) hits.push(cal.name);
      }
      setShared(hits);
    } catch { setShared([]); }
  }

  async function pullProfile(c: Contact) {
    if (!c.npub || !onUpdate) return;
    const pub = pubkeyOf(c.npub);
    if (!pub) { toast({ title: 'npub ungültig' }); return; }
    setRefreshingId(c.id);
    try {
      const p = await fetchKind0(pub);
      if (!p) { toast({ title: 'Kein Nostr-Profil gefunden' }); return; }
      const patch: { name?: string; picture?: string; nip05?: string } = {};
      if (!c.name && p.name) patch.name = p.name;
      if (p.picture) patch.picture = p.picture;
      if (p.nip05) patch.nip05 = p.nip05;
      onUpdate(c.id, patch);
      toast({ title: 'Profil von Nostr geladen', description: p.name ?? pub.slice(0, 8) });
    } finally { setRefreshingId(''); }
  }

  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedId(value);
    window.setTimeout(() => setCopiedId(''), 1500);
  };

  const helper =
    kind === 'empty' ? 'npub1… oder name@domain — beides optional, nur der Name reicht.' :
    kind === 'invite' ? 'Das ist ein Einladungs-Code — löse ihn unter Synchronisation → Beitreten ein.' :
    kind === 'bad' ? 'Erwartet npub1… oder name@domain (NIP-05).' :
    kind === 'nip05' ? 'Wird beim Hinzufügen über NIP-05 aufgelöst.' :
    kind === 'npub' ? 'Sync-Adresse erkannt.' : 'Hex-Kennung erkannt.';

  return (
    <section className="space-y-3 rounded-xl border border-border/60 bg-card/40 p-4">
      <div>
        <h2 className="text-sm font-semibold">Kontakte</h2>
        <p className="text-xs text-muted-foreground">Personen mit Sync-Adresse — auf allen Geräten synchron, Ende-zu-Ende verschlüsselt.</p>
      </div>

      <div className="space-y-2">
        <input
          aria-label="Name"
          className="h-10 w-full rounded-md border border-input bg-background px-2.5 text-sm"
          placeholder="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        <input
          aria-label="Sync-Adresse"
          className="h-10 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs"
          placeholder="npub1… oder name@domain"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
          spellCheck={false}
          autoCapitalize="none"
        />
        <p className={`text-[11px] ${kind === 'bad' || kind === 'invite' ? 'text-red-500' : 'text-muted-foreground'}`}>{helper}</p>
        <Button size="sm" className="h-10 w-full" onClick={() => void submit()} disabled={busy || !name.trim() || kind === 'bad' || kind === 'invite'}>
          <UserPlus className="size-4" aria-hidden="true" /> {busy ? '…' : 'Kontakt hinzufügen'}
        </Button>
      </div>

      {contacts.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          Noch keine Kontakte.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {contacts.map((c) => {
            const addr = c.npub ?? c.account ?? '';
            return (
              <li key={c.id} className="rounded-lg border border-border/60 px-2.5 py-2 text-sm">
                <div className="flex items-center gap-2.5">
                  {c.picture ? (
                    <img src={c.picture} alt="" className="size-9 shrink-0 rounded-full object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary" aria-hidden="true">{initial(c.name)}</span>
                  )}
                  <span className="min-w-0 flex-1">
                    <button
                      type="button"
                      className="block max-w-full truncate text-left font-medium"
                      onClick={() => void showShared(c)}
                      onDoubleClick={() => { setEditing(c.id); setEditName(c.name); }}
                    >
                      {c.name}
                    </button>
                    {addr ? (
                      <button
                        type="button"
                        className="flex max-w-full items-center gap-1 truncate font-mono text-[11px] text-muted-foreground"
                        title="Adresse kopieren"
                        onClick={() => copy(addr)}
                      >
                        {c.npub ? short(c.npub) : `${c.account?.slice(0, 12)}…`}
                        {copiedId === addr ? <Check className="size-3 shrink-0 text-emerald-500" aria-hidden="true" /> : <Copy className="size-3 shrink-0 opacity-60" aria-hidden="true" />}
                      </button>
                    ) : null}
                    {c.nip05 ? <span className="block truncate text-[11px] text-emerald-500" title="NIP-05 verifiziert">{c.nip05}</span> : null}
                  </span>
                  {c.npub ? (
                    <Button
                      variant="ghost" size="sm" className="h-11 w-11 shrink-0 p-0"
                      aria-label={`Kalender mit ${c.name} teilen`}
                      onClick={() => {
                        if (shareFor === c.id) { setShareFor(''); setPicked([]); return; }
                        setShareFor(c.id);
                        setPicked(calendars.filter((x) => !/^Private$/i.test(x.name)).map((x) => x.id));
                      }}
                    >
                      <Share2 className="size-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                  {c.npub && onUpdate ? (
                    <Button
                      variant="ghost" size="sm" className="h-11 w-11 shrink-0 p-0"
                      aria-label={`Nostr-Profil von ${c.name} laden`}
                      disabled={refreshingId === c.id}
                      onClick={() => void pullProfile(c)}
                    >
                      <RefreshCw className={`size-4 ${refreshingId === c.id ? 'animate-spin' : ''}`} aria-hidden="true" />
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost" size="sm" className="h-11 w-11 shrink-0 p-0"
                    aria-label={`${c.name} entfernen`}
                    onClick={() => onRemove(c.id)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </div>
                {editing === c.id ? (
                  <span className="mt-1.5 flex w-full items-center gap-1">
                    <input
                      autoFocus
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && editName.trim()) { onRename(c.id, editName.trim()); setEditing(''); }
                        if (e.key === 'Escape') setEditing('');
                      }}
                    />
                    <Button size="sm" className="h-9" onClick={() => { if (editName.trim()) onRename(c.id, editName.trim()); setEditing(''); }}>ok</Button>
                  </span>
                ) : null}
                {invited[c.id]?.length ? (
                  <p className="mt-1.5 text-[11px] text-emerald-500">Eingeladen zu: {invited[c.id].join(', ')}</p>
                ) : null}
                {shareFor === c.id && c.npub ? (
                  <div className="mt-2 space-y-2 rounded-lg border border-border/60 bg-background/60 p-2.5">
                    <p className="text-xs font-medium">Kalender mit {c.name} teilen</p>
                    <div className="flex flex-wrap gap-1">
                      {calendars.map((cal) => {
                        const on = picked.includes(cal.id);
                        return (
                          <button
                            key={cal.id}
                            type="button"
                            className={`rounded-full border px-2 py-1 text-[11px] ${on ? 'border-primary bg-primary/15 text-primary' : 'border-border/60 text-muted-foreground'}`}
                            onClick={() => setPicked((p) => (on ? p.filter((x) => x !== cal.id) : [...p, cal.id]))}
                          >
                            {cal.name}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm" className="h-9 flex-1 text-xs"
                        disabled={sending || picked.length === 0}
                        onClick={() => {
                          const npub = c.npub;
                          if (!npub) return;
                          const chosen = calendars.filter((cal) => picked.includes(cal.id));
                          setSending(true);
                          void (async () => {
                            try {
                              let n = 0;
                              for (const cal of chosen) {
                                await createV5Invite({ calendarId: cal.id, name: cal.name, baseUrl: window.location.origin, recipient: npub, role: 'write' });
                                n += 1;
                              }
                              const names = chosen.map((x) => x.name);
                              setInvited((m) => ({ ...m, [c.id]: names }));
                              toast({ title: `${n} Einladung${n === 1 ? '' : 'en'} an ${c.name}`, description: 'Kommt in der App als „Annehmen“ an' });
                              setShareFor('');
                              setPicked([]);
                              scheduleV5Round({}, 300);
                            } catch (err) {
                              toast({ title: 'Teilen fehlgeschlagen', description: err instanceof Error ? err.message : '' });
                            } finally { setSending(false); }
                          })();
                        }}
                      >{sending ? '…' : 'Senden'}</Button>
                      <Button variant="ghost" size="sm" className="h-9 text-xs" onClick={() => { setShareFor(''); setPicked([]); }}>Abbrechen</Button>
                    </div>
                  </div>
                ) : null}
                {shown === c.id ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {shared[0] === '…' ? 'prüfe …' : shared.length ? `Geteilt: ${shared.join(', ')}` : 'Nichts mit dieser Person geteilt.'}
                    {' · '}
                    <button type="button" className="underline decoration-dotted" onClick={() => { setEditing(c.id); setEditName(c.name); }}>umbenennen</button>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
