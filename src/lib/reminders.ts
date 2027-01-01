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
  // Frisches Abo: Erinnerungen werden gleich neu hinterlegt.
  localStorage.removeItem('daybook4:reminders');
  return null;
}

/** Abo-Stand wirklich prüfen (nicht nur die Erlaubnis). */
export async function active(): Promise<boolean> {
  if (!pushSupported() || permission() !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return Boolean(await reg?.pushManager.getSubscription());
  } catch {
    return false;
  }
}

/** Abo wieder aufheben. */
export async function unsubscribe(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await call('DELETE', `/push/sub?endpoint=${encodeURIComponent(sub.endpoint)}`);
    await sub.unsubscribe();
  } catch {
    /* egal */
  }
}

/** Sofort eine Meldung zeigen (Selbsttest). */
export async function testNotification(): Promise<boolean> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return false;
    await reg.showNotification('Daybook', { body: 'Erinnerungen funktionieren auf diesem Gerät.', icon: '/icon-192.png' });
    return true;
  } catch {
    return false;
  }
}

/** A row without a real id used to reach the server as reminder id "undefined". */
export function validReminderId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id !== 'undefined' && id !== 'null';
}

/**
 * Erinnerungen für alle kommenden Aufgaben (mit Uhrzeit) neu hinterlegen —
 * nötig, wenn das Abo erst nach dem Anlegen entstanden ist.
 */
/** Heal a granted-but-missing subscription (iOS/Android evict or rotate endpoints). */
export async function heal(): Promise<boolean> {
  if (!pushSupported() || permission() !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) return true;
    const err = await subscribe();
    return !err;
  } catch {
    return false;
  }
}

export async function resync(tasks: { id: string; title: string; due: string | null; dueTime?: string | null; done: boolean }[]): Promise<void> {
  if (permission() === 'granted') await heal();
  if (!(await active())) return;
  const due = tasks
    .filter((t) => !t.done && validReminderId(t.id))
    .map((t) => ({ id: t.id, title: t.title, at: dueStamp(t.due, t.dueTime) }))
    .filter((t): t is { id: string; title: string; at: number } => Boolean(t.at) && (t.at as number) > Date.now());
  const signature = due.map((t) => `${t.id}@${t.at}`).join('|');
  if (localStorage.getItem('daybook4:reminders') === signature) return;
  for (const t of due) await scheduleReminder(t.id, t.at, t.title);
  localStorage.setItem('daybook4:reminders', signature);
}

/** Erinnerung für eine Aufgabe setzen oder löschen (at = null). */
export async function scheduleReminder(id: string, at: number | null, title: string) {
  if (!validReminderId(id) || !pushSupported() || permission() !== 'granted') return;
  try {
    // Title stays on-device in CacheStorage (SW reads it on push); server gets only id+at.
    if (at != null && 'caches' in window) {
      const c = await caches.open('daybook-reminders');
      await c.put(`/__reminder/${encodeURIComponent(id)}`, new Response(JSON.stringify({ title }), { headers: { 'Content-Type': 'application/json' } }));
    }
    await call('POST', '/reminders', { id, at });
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
