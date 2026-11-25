// Ist nip44.encrypt deterministisch? (Die Wrap-Id-Kollision erklärt sonst nichts.)
import { nip44, generateSecretKey, getPublicKey } from 'nostr-tools';

const sk = generateSecretKey();
const other = getPublicKey(generateSecretKey());
const key = nip44.getConversationKey(sk, other);
const a = nip44.encrypt('identischer text', key);
const b = nip44.encrypt('identischer text', key);
console.log('ciphertexts gleich:', a === b);
console.log('längen:', a.length, b.length);
