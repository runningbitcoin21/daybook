import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Zap } from 'lucide-react';
import { SimplePool } from 'nostr-tools';
import { bech32 } from '@scure/base';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/useToast';
import { getRelays } from '@/lib/nostr/bootstrap';
import { getV5Runtime } from '@/lib/nostr/v5db';

const ADDRESS = 'runningbitcoin@minibits.cash';
const LNURL = 'https://minibits.cash/.well-known/lnurlp/runningbitcoin';
const PRESETS = [500, 1000, 5000] as const;
const nowSec = () => Math.floor(Date.now() / 1000);
const lnurlBech32 = (url: string): string => bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), 2000);

interface LnurlMeta {
  callback: string;
  minSendable: number;
  maxSendable: number;
  commentAllowed: number;
  allowsNostr?: boolean;
  nostrPubkey?: string;
  metadata: string;
}

/** Unobtrusive LNURL-pay (optionally NIP-57 zap) card for the About page. */
export function DonateCard({ initialOpen = false, onClose }: { initialOpen?: boolean; onClose?: () => void } = {}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(initialOpen);
  const [meta, setMeta] = useState<LnurlMeta | null>(null);
  const [metaErr, setMetaErr] = useState(false);
  const [sats, setSats] = useState<number>(500);
  const [custom, setCustom] = useState('');
  const [comment, setComment] = useState('');
  const [asZap, setAsZap] = useState(false);
  const [invoice, setInvoice] = useState('');
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const [paid, setPaid] = useState(false);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || meta || metaErr) return;
    void fetch(LNURL).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((j: LnurlMeta) => setMeta(j)).catch(() => setMetaErr(true));
  }, [open, meta, metaErr]);

  useEffect(() => () => { if (pollRef.current) window.clearInterval(pollRef.current); }, []);
  useEffect(() => { if (!invoice) return; void QRCode.toDataURL(invoice.toUpperCase(), { margin: 1, width: 260, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr('')); }, [invoice]);

  const amount = custom.trim() ? Math.max(0, Math.floor(Number(custom.replace(',', '.')))) : sats;
  const minSats = meta ? Math.ceil(meta.minSendable / 1000) : 1;
  const maxSats = meta ? Math.floor(meta.maxSendable / 1000) : 1_000_000;
  const clamped = Math.min(maxSats, Math.max(minSats, amount || 0));
  const commentMax = meta?.commentAllowed ?? 0;

  async function createInvoice() {
    if (!meta || busy) return;
    setBusy(true); setErr(''); setPaid(false); setInvoice('');
    if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; }
    try {
      const msat = clamped * 1000;
      const cb = new URL(meta.callback);
      cb.searchParams.set('amount', String(msat));
      const note = comment.trim().slice(0, Math.max(0, commentMax));
      if (note) cb.searchParams.set('comment', note);
      if (asZap && meta.allowsNostr && meta.nostrPubkey) {
        const rt = getV5Runtime();
        if (!rt) throw new Error('no-signer');
        const zap = await rt.cfg.signer.signEvent({
          kind: 9734,
          created_at: nowSec(),
          tags: [['relays', ...getRelays().slice(0, 4)], ['amount', String(msat)], ['lnurl', lnurlBech32(LNURL)], ['p', meta.nostrPubkey]],
          content: note,
        });
        cb.searchParams.set('nostr', JSON.stringify(zap));
      }
      const res = await fetch(cb.toString());
      const j = await res.json() as { pr?: string; reason?: string; message?: string; error?: string };
      if (!j.pr) throw new Error(j.reason || j.message || j.error || 'no-invoice');
      setInvoice(j.pr);
      if (asZap && meta.nostrPubkey) startPoll(j.pr, meta.nostrPubkey);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'failed');
    } finally { setBusy(false); }
  }

  function startPoll(pr: string, npubKey: string) {
    const relays = getRelays();
    if (!npubKey || relays.length === 0) return;
    const pool = new SimplePool();
    const t0 = Date.now();
    const check = async () => {
      if (Date.now() - t0 > 180_000) { if (pollRef.current) window.clearInterval(pollRef.current); pollRef.current = null; try { pool.close(relays); } catch { /* ignore */ } return; }
      try {
        const evs = await pool.querySync(relays, { kinds: [9735], '#p': [npubKey], limit: 30 }, { maxWait: 3500 });
        if (evs.some((ev) => ev.tags.some((t) => t[0] === 'bolt11' && t[1] === pr))) {
          setPaid(true);
          if (pollRef.current) window.clearInterval(pollRef.current);
          pollRef.current = null;
          try { pool.close(relays); } catch { /* ignore */ }
          toast({ title: 'Danke ⚡', description: `${clamped} sats angekommen — Zap-Quittung gefunden.` });
        }
      } catch { /* retry */ }
    };
    void check();
    pollRef.current = window.setInterval(() => { void check(); }, 5000);
  }

  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setCopied(v); window.setTimeout(() => setCopied(''), 1500); };

  const close = () => { if (onClose) onClose(); else setOpen(false); };

  if (!open) {
    return (
      <div className={initialOpen ? '' : 'flex items-center justify-between gap-2 border-t border-border/60 px-4 py-3'}>
        {initialOpen ? null : <>
        <span className="text-xs text-muted-foreground">Daybook ist kostenlos. Wenn's hilft: ⚡</span>
        <Button variant="ghost" size="sm" className="h-8 shrink-0 text-xs" onClick={() => setOpen(true)}>Unterstützen</Button>
        </>}
      </div>
    );
  }

  return (
    <div className={`space-y-2.5 px-4 py-3 ${initialOpen ? '' : 'border-t border-border/60'}`}>
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-sm font-medium"><Zap className="size-4 text-amber-400" aria-hidden="true" /> Unterstützen</p>
        <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={close}>{onClose ? 'schließen' : 'zuklappen'}</Button>
      </div>

      {metaErr ? (
        <p className="text-xs text-muted-foreground">Server gerade nicht erreichbar — Adresse direkt in deiner Wallet einzahlen: <button type="button" className="font-mono underline" onClick={() => copy(ADDRESS)}>{ADDRESS}</button></p>
      ) : !meta ? (
        <p className="text-xs text-muted-foreground">lade …</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                className={`rounded-full border px-2.5 py-1 text-xs ${!custom.trim() && sats === p ? 'border-primary bg-primary/15 text-primary' : 'border-border/60 text-muted-foreground'}`}
                onClick={() => { setSats(p); setCustom(''); }}
              >{p} sats</button>
            ))}
            <input
              aria-label="Eigener Betrag"
              inputMode="numeric"
              className="h-7 w-24 rounded-full border border-input bg-background px-2 text-xs"
              placeholder={`${minSats}–${maxSats}`}
              value={custom}
              onChange={(e) => setCustom(e.target.value.replace(/[^0-9.,]/g, ''))}
            />
          </div>
          {commentMax > 0 ? (
            <input
              aria-label="Kommentar"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              placeholder={`Kommentar (optional, max ${commentMax})`}
              maxLength={commentMax}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          ) : null}
          {meta.allowsNostr && meta.nostrPubkey ? (
            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input type="checkbox" className="mt-0.5 size-4 accent-[hsl(var(--primary))]" checked={asZap} onChange={(e) => setAsZap(e.target.checked)} />
              <span>Als <b>Nostr-Zap</b> senden (dein npub erscheint in der Quittung)</span>
            </label>
          ) : null}
          <div className="flex items-center gap-2">
            <Button size="sm" className="h-9 text-xs" disabled={busy || !clamped} onClick={() => void createInvoice()}>{busy ? '…' : invoice ? `Neue Invoice · ${clamped} sats` : `Invoice für ${clamped} sats`}</Button>
            <Button variant="ghost" size="sm" className="h-9 text-xs" onClick={() => copy(ADDRESS)}>
              {copied === ADDRESS ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />} Adresse
            </Button>
          </div>
          {err ? <p className="text-xs text-destructive">{err === 'no-signer' ? 'Für Zap erst entsperren.' : `Fehler: ${err}`}</p> : null}
          {invoice ? (
            <div className="space-y-1.5 rounded-lg border border-border/60 bg-background/60 p-2.5">
              {qr ? <img src={qr} alt="Lightning Invoice QR" className="mx-auto size-44 rounded bg-white p-1" /> : null}
              <div className="flex gap-1.5">
                <a
                  href={`lightning:${invoice}`}
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"
                ><ExternalLink className="size-3.5" aria-hidden="true" /> Wallet öffnen</a>
                <Button variant="outline" size="sm" className="h-9 text-xs" onClick={() => copy(invoice)}>{copied === invoice ? 'kopiert' : 'Invoice kopieren'}</Button>
              </div>
              {paid ? (
                <p className="text-center text-xs font-medium text-emerald-500">Danke ⚡ {clamped} sats angekommen</p>
              ) : asZap ? (
                <p className="text-center text-[11px] text-muted-foreground">Warte auf Zahlung … ({clamped} sats, {ADDRESS})</p>
              ) : (
                <p className="text-center text-[11px] text-muted-foreground">{clamped} sats an {ADDRESS} · QR mit Wallet scannen</p>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export function DonateDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 p-3 sm:items-center"
      role="dialog" aria-modal="true" aria-label="Unterstützen"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-border/60 bg-card shadow-xl">
        <DonateCard initialOpen onClose={onClose} />
      </div>
    </div>
  );
}
