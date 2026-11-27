export interface V2Record {
  id: string;
  stream: string;
  ref: string;
  ct: string;
  f?: 'r' | 'z' | 'p';
  updatedAt: number;
  deleted?: boolean;
}
export declare function createV2Store(
  path: string,
  opts?: { now?: () => number },
): {
  close(): void;
  rememberJti(pubkey: string, jti: string, ts: number): void;
  seenJti(pubkey: string, jti: string): boolean;
  pruneJti(olderThan: number): void;
  revOf(pubkey: string): number;
  usedBytes(pubkey: string): number;
  push(pubkey: string, changes: Record<string, V2Record[]>): { rev: number; applied: string[]; kept: string[]; quota?: boolean };
  pull(pubkey: string, cursor: number, filter?: { ref?: string }): { rev: number; changes: V2Record[] };
  share(owner: string, recipient: string, stream: string, role: string, wrap: string): { ok: true };
  sharesFor(recipient: string): unknown[];
  sharesOf(owner: string): unknown[];
  decide(recipient: string, owner: string, stream: string, status: string): { ok: true };
  access(owner: string, stream: string, recipient: string): { role: 'read' | 'write' } | null;
  gcTombstones(olderThan?: number): number;
  dump(pubkey: string): unknown[];
};
export declare class SyncError extends Error {
  status: number;
  constructor(status: number, message: string);
}
export declare const LIMITS: { MAX_RECORD_BYTES: number; QUOTA_BYTES: number; TOMBSTONE_TTL_MS: number };
