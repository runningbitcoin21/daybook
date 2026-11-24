import { nip19 } from 'nostr-tools';
const d = nip19.decode('npub1ddau39pj9s8k4mpvnweq0he5zucltwjl8e4t8n7wyxjxadu36xvq4mr856');
let hex;
if (typeof d.data === 'string') hex = d.data;
else if (d.data instanceof Uint8Array) hex = Buffer.from(d.data).toString('hex');
else hex = Buffer.from(Object.values(d.data)).toString('hex');
console.log('TYPE=' + typeof d.data + ' LEN=' + hex.length + ' IPAD_HEX=' + hex);
// Gegenprobe: zurück nach npub muss identisch sein
const back = nip19.npubEncode(hex);
console.log('ROUNDTRIP=' + (back === 'npub1ddau39pj9s8k4mpvnweq0he5zucltwjl8e4t8n7wyxjxadu36xvq4mr856' ? 'OK' : 'FALSCH: ' + back.slice(0, 20)));
