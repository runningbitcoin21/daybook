export declare function createStore(path: string, opts?: { now?: () => number }): {
  close(): void;
  register(id: string, verifier: string): { id: string };
  login(id: string, verifier: string): { token: string };
  accountOf(token: string): string;
  revOf(id: string): number;
  push(account: string, changes: Record<string, unknown[]>): { rev: number; applied: string[]; kept: string[]; quota: boolean };
  pull(account: string, cursor: number, filter?: { ref?: string }): { rev: number; changes: unknown[] };
  createShare(owner: string, stream: string, role: string, ct: string, nonce: string): { code: string };
  setWrap(code: string, ct: string, nonce: string): { ok: true };
  redeem(code: string, guest: string): { owner: string; stream: string; role: 'read' | 'write'; wrapCt: string; wrapNonce: string };
  access(holder: string, stream: string, reader: string): { role: string } | null;
  sharesOf(owner: string): unknown[];
  membersOf(guest: string): unknown[];
};
