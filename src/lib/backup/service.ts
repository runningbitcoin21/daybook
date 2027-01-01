import { dlog } from '@/lib/nostr/debugLog';
import { decodeKeyringRaw } from '@/lib/nostr/bootstrap';
import { getRelays, v5Npub } from '@/lib/nostr/bootstrap';
import { RelayClient } from '@/lib/nostr/relay';
import { nip19 } from 'nostr-tools';
import { allRows, clearAll, getV5Runtime, isV5Active, putRows, setV5Keyring, v5LockedCount } from '@/lib/nostr/v5db';
import type { Row } from '@/lib/db';
import { CalendarKeyring, type SharePayload } from '@/lib/nostr/sharing';
import { parseKeyringList } from '@/lib/nostr/bootstrap';
import {
  openPayload, sealPayload, trimEntries, type BackupEntry, type BackupPayload,
} from './container';
import { DEFAULT_BLOSSOM, FALLBACK_BLOSSOM, LEGACY_BLOSSOM, deleteBlob, downloadBlob, uploadBlob } from './blossom';

export const BACKUP_KIND = 30314;
export const LS = {
  auto: 'daybook5:backup:auto',
  last: 'daybook5:backup:last',
  lastHash: 'daybook5:backup:lastHash',
  blossom: 'daybook5:backup:blossom',
  error: 'daybook5:backup:error',
  manifest: 'daybook5:backup:manifest',
};

const THROTTLE_MS = 20 * 60 * 60 * 1000;
const LS_RE = /^daybook(4:(lang|theme|weekStart|showCompleted|onboarded|fuzz)|5:(npub|activePub|signerKind|remoteDevice|relays|profileName|paused|keyring.*|keysafe:.*|agent:.*|master:.*))$/;

export function backupAutoEnabled(): boolean {
  try { return localStorage.getItem(LS.auto) !== '0'; } catch { return true; }
}
export function setBackupAuto(on: boolean): void {
  localStorage.setItem(LS.auto, on ? '1' : '0');
}
export function blossomServer(): string {
  try {
    const v = localStorage.getItem(LS.blossom)?.trim();
    return !v || v.replace(/\/+$/, '') === LEGACY_BLOSSOM ? DEFAULT_BLOSSOM : v;
  } catch { return DEFAULT_BLOSSOM; }
}
export function setBlossomServer(url: string): void {
  if (url.trim()) localStorage.setItem(LS.blossom, url.trim()); else localStorage.removeItem(LS.blossom);
}
export function lastBackupAt(): number {
  try { return Number(localStorage.getItem(LS.last) ?? 0) || 0; } catch { return 0; }
}
export function lastBackupError(): string {
  try { return localStorage.getItem(LS.error) ?? ''; } catch { return ''; }
}

function runtime() {
  return isV5Active() ? getV5Runtime() : null;
}

async function currentIdentity() {
  const rt = runtime();
  if (!rt) throw new Error('Sync ist nicht aktiv — bitte entsperren');
  const signer = rt.cfg.signer;
  const npub = v5Npub();
  const pub = npub ? (nip19.decode(npub).data as string) : await signer.getPublicKey();
  return { signer, pub };
}

function captureLs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (!k || !LS_RE.test(k)) continue;
    const v = localStorage.getItem(k);
    if (v != null) out[k] = v;
  }
  return out;
}

function countRows(rows: { kind: string }[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const r of rows) c[r.kind] = (c[r.kind] ?? 0) + 1;
  return c;
}

async function fetchManifest(signer: Awaited<ReturnType<typeof currentIdentity>>['signer'], pub: string): Promise<BackupEntry[]> {
  const relays = getRelays();
  const client = new RelayClient(relays);
  const { signer: _s } = await currentIdentity();
  void _s;
  const events = await client.queryFast({ kinds: [BACKUP_KIND], authors: [pub], '#d': [`backup:${pub}`], limit: 2 }, relays, 2500).catch(() => []);
  client.close();
  const ev = [...events].sort((a, b) => b.created_at - a.created_at)[0];
  if (!ev) return [];
  try {
    const plain = await signer.nip44Decrypt(pub, ev.content);
    const doc = JSON.parse(plain) as { entries?: BackupEntry[] };
    const list = Array.isArray(doc.entries) ? doc.entries : [];
    try { localStorage.setItem(LS.manifest, JSON.stringify(list)); } catch { /* ignore */ }
    return list;
  } catch (e) {
    dlog('backup', `manifest decrypt FAIL ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

export async function listBackups(): Promise<BackupEntry[]> {
  const { signer, pub } = await currentIdentity();
  const fresh = await fetchManifest(signer, pub);
  if (fresh.length) return fresh;
  try { return JSON.parse(localStorage.getItem(LS.manifest) ?? '[]') as BackupEntry[]; } catch { return []; }
}

async function publishManifest(
  signer: Awaited<ReturnType<typeof currentIdentity>>['signer'],
  pub: string,
  entries: BackupEntry[],
): Promise<void> {
  const content = await signer.nip44Encrypt(pub, JSON.stringify({ v: 1, entries }));
  const ev = await signer.signEvent({
    kind: BACKUP_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['d', `backup:${pub}`], ['t', 'daybook-backup']],
    content,
  });
  const relays = getRelays();
  const client = new RelayClient(relays);
  await client.publishFast(ev, relays, 1500).catch(() => []);
  client.close();
  try { localStorage.setItem(LS.manifest, JSON.stringify(entries)); } catch { /* ignore */ }
}

export interface BackupResult {
  entry: BackupEntry;
  bytes: number;
  rows: number;
}

export async function createBackup(reason: 'auto' | 'manual'): Promise<BackupResult> {
  const t0 = performance.now();
  const { signer, pub } = await currentIdentity();
  try {
    localStorage.removeItem(LS.error);
  } catch { /* ignore */ }
  const locked = await v5LockedCount().catch(() => 0);
  if (locked > 0) throw new Error(`${locked} gesperrte Zeilen — Backup verschoben bis Keys da`);
  const rows = await allRows();
  const payload: BackupPayload = {
    app: 'daybook',
    v: 5,
    exportedAt: new Date().toISOString(),
    reason,
    appVersion: typeof window !== 'undefined' ? window.__daybookVersion : undefined,
    device: (() => { try { return localStorage.getItem('daybook5:remoteDevice') ?? ''; } catch { return ''; } })(),
    rows: rows.map((r: Row) => ({ kind: r.kind, id: r.id, ref: r.ref, updatedAt: r.updatedAt, data: r.data })),
    ls: captureLs(),
  };
  const bytes = await sealPayload(payload, (k) => signer.nip44Encrypt(pub, k));
  const primary = blossomServer();
  let up;
  try {
    up = await uploadBlob(primary, bytes, signer);
  } catch (e) {
    if (primary === FALLBACK_BLOSSOM) throw e;
    dlog('backup', `primary ${primary} FAIL ${e instanceof Error ? e.message : String(e)} — trying ${FALLBACK_BLOSSOM}`);
    up = await uploadBlob(FALLBACK_BLOSSOM, bytes, signer);
  }
  const entry: BackupEntry = {
    hash: up.sha256,
    url: up.url,
    size: up.size,
    createdAt: Date.now(),
    reason,
    version: payload.appVersion,
    counts: countRows(rows),
  };
  const old = await fetchManifest(signer, pub).catch(() => [] as BackupEntry[]);
  const next = trimEntries([entry, ...old.filter((e) => e.hash !== entry.hash)]);
  await publishManifest(signer, pub, next);
  // prune blobs outside the retained list (best effort)
  const keep = new Set(next.map((e) => e.hash));
  for (const e of old) {
    if (!keep.has(e.hash)) void deleteBlob(blossomServer(), e.hash, signer);
  }
  try {
    localStorage.setItem(LS.last, String(entry.createdAt));
    localStorage.setItem(LS.lastHash, entry.hash);
  } catch { /* ignore */ }
  dlog('backup', `ok reason=${reason} ms=${Math.round(performance.now() - t0)} bytes=${bytes.length} rows=${rows.length} hash=${up.sha256.slice(0, 8)} kept=${next.length}`);
  return { entry, bytes: bytes.length, rows: rows.length };
}

export async function autoBackupMaybe(): Promise<boolean> {
  if (!backupAutoEnabled() || !runtime()) return false;
  const last = lastBackupAt();
  const now = Date.now();
  if (last && now - last < THROTTLE_MS) return false;
  try {
    const rows = await allRows();
    const newest = rows.reduce((m, r) => Math.max(m, r.updatedAt ?? 0), 0);
    if (last && newest <= last) return false; // nothing changed since last backup
    await createBackup('auto');
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try { localStorage.setItem(LS.error, msg); } catch { /* ignore */ }
    dlog('backup', `FAIL auto ${msg}`);
    return false;
  }
}

export async function backupNow(): Promise<BackupResult> {
  try {
    return await createBackup('manual');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try { localStorage.setItem(LS.error, msg); } catch { /* ignore */ }
    dlog('backup', `FAIL manual ${msg}`);
    throw e;
  }
}

export interface BackupPreview {
  entry: BackupEntry;
  exportedAt: string;
  counts: Record<string, number>;
  total: number;
  device: string;
  lsKeys: number;
}

async function decodeEntry(entry: BackupEntry): Promise<BackupPayload> {
  const { signer, pub } = await currentIdentity();
  const raw = await downloadBlob(entry.url || `${blossomServer()}/${entry.hash}`);
  if (entry.hash) {
    const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer));
    const hex = [...dig].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== entry.hash) throw new Error('backup hash mismatch');
  }
  const payload = await openPayload(raw, async (w) => {
    const plain = await signer.nip44Decrypt(pub, w);
    return plain;
  });
  return payload;
}

export async function previewBackup(entry: BackupEntry): Promise<BackupPreview> {
  const payload = await decodeEntry(entry);
  return {
    entry,
    exportedAt: payload.exportedAt,
    counts: countRows(payload.rows),
    total: payload.rows.length,
    device: payload.device ?? '',
    lsKeys: Object.keys(payload.ls ?? {}).length,
  };
}

export interface RestoreResult {
  mode: 'replace' | 'merge';
  added: number;
  updated: number;
  kept: number;
}

export async function restoreBackup(entry: BackupEntry, mode: 'replace' | 'merge'): Promise<RestoreResult> {
  const t0 = performance.now();
  const payload = await decodeEntry(entry);
  const rows = payload.rows as Row[];
  let added = 0;
  let updated = 0;
  let kept = 0;
  if (mode === 'replace') {
    await createBackup('auto').catch(() => undefined); // safety net before overwrite
    // keys FIRST: LS + runtime keyring must match the backup before rows are re-encrypted/signed
    for (const [k, v] of Object.entries(payload.ls ?? {})) {
      try { localStorage.setItem(k, v); } catch { /* ignore */ }
    }
    const kr = new CalendarKeyring();
    for (const [k, v] of Object.entries(payload.ls ?? {})) {
      if (!k.startsWith('daybook5:keyring')) continue;
      for (const p of parseKeyringList(v).all()) kr.add(p);
    }
    if (kr.all().length > 0) setV5Keyring(kr);
    await clearAll();
    for (const r of rows) {
      await putRows([{ ...r, updatedAt: r.updatedAt || Date.parse(payload.exportedAt) || Date.now() }]);
      added += 1;
    }
  } else {
    const existing = await allRows();
    const byKey = new Map(existing.map((r) => [`${r.kind}:${r.id}`, r]));
    for (const r of rows) {
      const key = `${r.kind}:${r.id}`;
      const cur = byKey.get(key);
      if (!cur) {
        await putRows([{ ...r, updatedAt: r.updatedAt || Date.now() }]);
        added += 1;
      } else if ((r.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
        await putRows([{ ...r }]);
        updated += 1;
      } else {
        kept += 1;
      }
    }
  }
  dlog('restore', `${mode} ms=${Math.round(performance.now() - t0)} added=${added} updated=${updated} kept=${kept} at=${payload.exportedAt}`);
  return { mode, added, updated, kept };
}
/** Merge calendar keys from readable backups into the live keyring (fresh restore / key rescue). */
export async function recoverKeyringFromBackup(keyring: { add: (p: SharePayload) => void; keysFor: (cal: string, epoch: number) => string[] }): Promise<{ added: number; cals: string[]; note: string }> {
  const cals = new Set<string>();
  let added = 0;
  let note: string | undefined;
  try {
    const list = await listBackups();
    note = `entries=${list.length}`;
    dlog('keys', `backup recovery: manifest entries=${list.length}`);
    for (const entry of list.slice(0, 8)) {
      try {
        const payload = await decodeEntry(entry);
        let localAdded = 0;
        let lsKeys = 0;
        for (const [k, v] of Object.entries(payload.ls ?? {})) {
          if (!k.startsWith('daybook5:keyring')) continue;
          lsKeys += 1;
          const arr = await decodeKeyringRaw(v);
          if (!Array.isArray(arr) || arr.length === 0) continue;
          for (const raw of arr) {
            const p = raw as { v?: number; cal?: string; epoch?: number; key?: string };
            if (!p || p.v !== 5 || !p.cal || typeof p.epoch !== 'number' || !p.key) continue;
            const before = keyring.keysFor(p.cal, p.epoch).length;
            try { keyring.add(p as SharePayload); } catch { continue; }
            if (keyring.keysFor(p.cal, p.epoch).length > before) { localAdded += 1; cals.add(p.cal); }
          }
        }
        dlog('keys', `backup entry ${entry.createdAt ?? ''} ls=${Object.keys(payload.ls ?? {}).length} keyringLs=${lsKeys} rows=${payload.rows?.length ?? 0} added=${localAdded}`);
        added += localAdded;
        if (localAdded > 0) note = `entries=${list.length} addedFrom=${entry.createdAt ?? ''}`;
      } catch (e) {
        dlog('keys', `backup entry FAIL ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    note = `FAIL ${e instanceof Error ? e.message : String(e)}`;
    dlog('keys', `backup recovery FAIL ${note}`);
  }
  return { added, cals: [...cals], note: note ?? '' };
}

