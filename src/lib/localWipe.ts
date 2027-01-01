/** Remove every Daybook localStorage key (device trust, keyring, keysafe, locked flag, …).
 *  Used when the user registers a NEW account on this device: otherwise an old keyring
 *  (or a legacy unscoped `daybook5:keyring`) would be migrated into the new pubkey and
 *  decrypt the old calendars. */
export function wipeDaybookLocal(): string[] {
  const gone: string[] = [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('daybook4:') || k.startsWith('daybook5:') || k.startsWith('daybook:'))) keys.push(k);
    }
    for (const k of keys) { localStorage.removeItem(k); gone.push(k); }
  } catch { /* ignore */ }
  return gone;
}
