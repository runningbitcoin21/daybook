// NIP-44 wird nur noch von lib/calendars für Altbestände gebraucht.
export const nip44 = {
  encrypt: async (_k: string, _t: string) => '',
  decrypt: async (_k: string, _t: string) => '',
};

/** 32-Byte-Schlüssel als Hex. */
export function isValidCalendarKey(key: string | undefined): key is string {
  return typeof key === 'string' && /^[0-9a-f]{64}$/i.test(key);
}
