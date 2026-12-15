// Erinnerungen: Web-Push-Abo und Termine für fällige Aufgaben.
// Der Server merkt sich nur Zeitpunkt und Titel — die Aufgabe bleibt
// verschlüsselt.
import { call } from '@/lib/sync';

/** Ist Push in diesem Browser verfügbar? */
export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function permission(): NotificationPermission {
  return 'Notification' in window ? Notification.permission : 'denied';
}

function toB64(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

/** base64url (VAPID) → Bytes; atob braucht Standard-Alphabet und Füllung. */
function fromB64(text: string): Uint8Array {
  const standard = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** Abo anlegen (fragt einmal nach Erlaubnis). */
export async function subscribe(): Promise<string | null> {
  if (!pushSupported()) return 'Push geht in diesem Browser nicht.';
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') return 'Benachrichtigungen sind nicht erlaubt.';

  const key = await call<{ publicKey: string }>('GET', '/push/key');
  if (!key.publicKey) return 'Der Server hat keinen Push-Schlüssel.';

  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const sub =
    existing ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromB64(key.publicKey) as unknown as BufferSource,
    }));
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  const endpoint = sub.endpoint || json.endpoint || '';
  if (!endpoint) return 'Das Gerät liefert kein Push-Ziel.';
  const p256dh = json.keys?.p256dh || toB64(sub.getKey('p256dh'));
  const auth = json.keys?.auth || toB64(sub.getKey('auth'));
  if (!p256dh || !auth) return 'Das Gerät liefert keine Push-Schlüssel.';
  await call('POST', '/push/sub', { endpoint, p256dh, auth });
  return null;
}

/** Erinnerung für eine Aufgabe setzen oder löschen (at = null). */
export async function scheduleReminder(id: string, at: number | null, title: string) {
  if (!pushSupported() || permission() !== 'granted') return;
  try {
    await call('POST', '/reminders', { id, at, title });
  } catch {
    /* Erinnerung ist Beiwerk */
  }
}

/** Zeitstempel aus Datum + Uhrzeit (lokal). */
export function dueStamp(due: string | null, time: string | null | undefined): number | null {
  if (!due) return null;
  const clock = time && /^\d{2}:\d{2}$/.test(time) ? time : '09:00';
  const at = new Date(`${due}T${clock}:00`).getTime();
  return Number.isFinite(at) ? at : null;
}
