// Anmelde-Erhalt (v3). Befund: nach einem Neuladen stand die Login-Liste
// gelegentlich leer (`[]`), obwohl die Anmeldung geklappt hatte — dann lief
// kein Sync. Merkzettel: die zuletzt genutzte nsec. Ist die Liste beim Start
// leer, wird sie daraus wiederhergestellt; ist sie gefüllt, wird sie gemerkt.
import { useEffect } from 'react';
import { useNostrLogin } from '@nostrify/react';
import { useLoginActions } from '@/hooks/useLoginActions';

const SLOT = 'daybook:last-login';

export function LoginRestore() {
  const { logins } = useNostrLogin();
  const login = useLoginActions();

  useEffect(() => {
    if (logins.length > 0) {
      const nsec = (logins[0]?.data as { nsec?: string } | undefined)?.nsec;
      if (nsec) {
        try {
          localStorage.setItem(SLOT, nsec);
        } catch {
          /* voller Speicher */
        }
      }
      return;
    }
    let stored: string | null;
    try {
      stored = localStorage.getItem(SLOT);
    } catch {
      return;
    }
    if (!stored) return;
    try {
      login.nsec(stored);
    } catch {
      /* ungültig gespeichert: Nutzer meldet sich neu an */
    }
  }, [logins, login]);

  return null;
}
