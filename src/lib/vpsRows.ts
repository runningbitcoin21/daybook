// Daybook VPS sync — der Datencodierer und die Konto-Schlüssel-Logik
// (Runde 40, die Motor-Verdrahtung).
//
// Verschlüsselungs-Mapping (identisch zur Nostr-Welt):
// - calendars/events/overrides/sources eines Kalenders → der Schlüssel DES
//   Kalenders (der Empfänger hat ihn über die Einladung). Die Kalender-Zeile
//   selbst trägt ihren Schlüssel NICHT im verschlüsselten Teil — der geht als
//   key-self-Datensatz raus (mit dem Konto-Schlüssel verschlüsselt).
// - tasks/contacts + die key-self-Datensätze → der KONTO-Schlüssel: ein
//   Zufallsschlüssel, einmal pro Konto erzeugt, an den eigenen Account
//   gewrappt und als Datensatz gespeichert. Neue Geräte holen den Wrap und
//   öffnen ihn mit dem eigenen Signer (ein RPC pro Gerät, nicht pro Zeile).

import type { Calendar, Contact, EventOverride, IcsSource, ManualEvent, Task } from './types';
import { encryptWithKey, tryDecryptWithKey } from './nostr/nip44';
import type { VpsRecord } from './vpsSync';

/** Der Konto-Schlüssel: 32 Bytes hex, einmal pro Konto. */
export function generateAccountKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const ACCOUNT_KEY_ID = 'account-key';

/** Der key-self-Datensatz eines Kalenders: die Id, unter der der
 *  Kalender-Schlüssel für den Besitzer hinterlegt ist. */
export const keySelfId = (calendarId: string): string => `key-self:${calendarId}`;

// ---------------------------------------------------------------------------
// Zeilen → Datensätze (verschlüsselt) und zurück
// ---------------------------------------------------------------------------

export interface RowCodec<T> {
  /** Die Routing-Referenz im Klartext (die Kalender-Id oder ''). */
  ref(row: T): string;
  /** Der verschlüsselte Body: die Zeile ohne Geheimnisse, die nicht rein dürfen. */
  encode(row: T): string;
  /** Aus dem entschlüsselten Body die Zeile rekonstruieren (null = unlesbar). */
  decode(id: string, ref: string, body: string): T | null;
}

export function codecFor<T extends { id: string }>(
  ref: (row: T) => string,
  encode: (row: T) => string,
  decode: (id: string, ref: string, body: string) => T | null,
): RowCodec<T> {
  return { ref, encode, decode };
}

/** Baut einen VPS-Datensatz aus einer Zeile. */
export function toRecord<T>(row: T, id: string, codec: RowCodec<T>, key: string, updatedAt: number): VpsRecord {
  return {
    id,
    ref: codec.ref(row),
    ct: encryptWithKey(key, codec.encode(row)),
    updatedAt,
  };
}

/** Liest einen VPS-Datensatz zurück (null = der Schlüssel passt nicht). */
export function fromRecord<T>(record: VpsRecord, codec: RowCodec<T>, key: string): T | null {
  const body = tryDecryptWithKey(key, record.ct);
  if (body === null) return null;
  try {
    return codec.decode(record.id, record.ref, body);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Die konkreten Codecs — die Zeilenform im verschlüsselten Body
// ---------------------------------------------------------------------------

type CalendarBody = Omit<Calendar, 'key'>;
type ManualEventBody = Omit<ManualEvent, 'id'> & { id?: string };
type TaskBody = Omit<Task, 'id'> & { id?: string };

export const calendarCodec: RowCodec<Calendar> = {
  ref: (row) => row.id,
  encode: (row) => JSON.stringify(({ key: undefined, ...row } as unknown) as CalendarBody),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as CalendarBody;
    return { ...parsed, id } as Calendar;
  },
};

export const eventCodec: RowCodec<ManualEvent> = {
  ref: (row) => row.calendarId ?? '',
  encode: (row) => JSON.stringify(row),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as ManualEventBody;
    return { ...parsed, id } as ManualEvent;
  },
};

export const overrideCodec: RowCodec<EventOverride> = {
  ref: (row) => row.calendarId ?? '',
  encode: (row) => JSON.stringify(row),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as EventOverride;
    return { ...parsed, key: id } as EventOverride;
  },
};

export const sourceCodec: RowCodec<IcsSource> = {
  ref: (row) => row.calendarId ?? '',
  encode: (row) => JSON.stringify(row),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as IcsSource;
    return { ...parsed, id } as IcsSource;
  },
};

export const taskCodec: RowCodec<Task> = {
  ref: () => '',
  encode: (row) => JSON.stringify(row),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as TaskBody;
    return { ...parsed, id } as Task;
  },
};

export const contactCodec: RowCodec<Contact> = {
  ref: () => '',
  encode: (row) => JSON.stringify(row),
  decode: (id, _ref, body) => {
    const parsed = JSON.parse(body) as Contact;
    return { ...parsed, id } as Contact;
  },
};
