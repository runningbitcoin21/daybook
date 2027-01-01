// Vertrauenswürdige Geräte: erlauben das Entsperren ohne Passphrase.
// Das Geheimnis bleibt im Gerät (localStorage + Cookie als Rückfall), der
// Server hält nur den Streuwert und die verschlüsselte Box.
import { call } from '@/lib/sync';
import { openWithSecret, sealWithSecret, hash, newDeviceSecret } from '@/lib/crypto';

const LOCAL = 'daybook4:device';
const COOKIE = 'daybook4_device';
const YEAR = 400 * 24 * 3600;

interface StoredDevice {
  id: string;
  secret: string;
}

/** Metadaten, die nach einem Geräte-Entsperren wiederhergestellt werden. */
export interface MasterMeta {
  raw: string;
  accountId: string;
  verifier: string;
  salt: string;
}

/** Nur prüfen, ob ein Cookie vorliegt (für die Startlogik). */
export function readDeviceCookie(): string {
  return readCookie();
}

function writeCookie(value: string) {
  document.cookie = `${COOKIE}=${value}; Max-Age=${YEAR}; Path=/; SameSite=Lax`;
}

function readCookie(): string {
  const hit = document.cookie.split('; ').find((part) => part.startsWith(`${COOKIE}=`));
  return hit ? hit.slice(COOKIE.length + 1) : '';
}

export function loadDevice(): StoredDevice | null {
  const raw = localStorage.getItem(LOCAL) ?? readCookie();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredDevice;
    return parsed.id && parsed.secret ? parsed : null;
  } catch {
    return null;
  }
}

export function forgetDevice() {
  localStorage.removeItem(LOCAL);
  document.cookie = `${COOKIE}=; Max-Age=0; Path=/`;
}

function storeDevice(device: StoredDevice) {
  const raw = JSON.stringify(device);
  localStorage.setItem(LOCAL, raw);
  writeCookie(raw);
}

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Gerät';
}

/** Dieses Gerät als vertrauenswürdig hinterlegen (nach erfolgreichem Entsperren). */
export async function rememberDevice(meta: MasterMeta): Promise<StoredDevice | null> {
  try {
    const secret = newDeviceSecret();
    const box = await sealWithSecret(JSON.stringify(meta), secret);
    const created = await call<{ id: string }>('POST', '/devices', {
      name: deviceName(),
      hash: await hash(secret),
      box,
    });
    const stored = { id: created.id, secret };
    storeDevice(stored);
    return stored;
  } catch {
    // Ohne vertrauenswürdiges Gerät funktioniert die App weiter.
    return null;
  }
}

/** Versuch, mit dem Gerätegeheimnis ohne Passphrase zu entsperren. */
export async function deviceUnlock(): Promise<MasterMeta | null> {
  const device = loadDevice();
  if (!device) return null;
  try {
    const res = await call<{ box: string }>('POST', '/devices/unlock', {
      id: device.id,
      hash: await hash(device.secret),
    });
    return JSON.parse(await openWithSecret(res.box, device.secret)) as MasterMeta;
  } catch {
    return null;
  }
}

export interface DeviceInfo {
  id: string;
  name: string;
  created: number;
  seen: number;
}

export async function listDevices(): Promise<DeviceInfo[]> {
  const res = await call<{ devices: DeviceInfo[] }>('GET', '/devices');
  return res.devices;
}

export async function removeDevice(id: string) {
  await call('DELETE', `/devices/${id}`);
  const current = loadDevice();
  if (current?.id === id) forgetDevice();
}
