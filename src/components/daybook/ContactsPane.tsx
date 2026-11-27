// Kontakte: Merkliste für Personen (Name + optionale Konto-Kennung).
// Teilen selbst läuft über Codes; der Kontakt hält nur den Namen fest.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Contact } from '@/lib/types';

export interface ContactsPaneProps {
  contacts: Contact[];
  onAdd: (name: string, account: string) => void;
  onRemove: (id: string) => void;
}

export function ContactsPanel({ contacts, onAdd, onRemove }: ContactsPaneProps) {
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');

  const submit = () => {
    if (!name.trim()) return;
    onAdd(name.trim(), account.trim().toLowerCase());
    setName('');
    setAccount('');
  };

  return (
    <section className="space-y-3 rounded-xl border border-border/60 bg-card/40 p-4">
      <div>
        <h2 className="text-sm font-semibold">Kontakte</h2>
        <p className="text-xs text-muted-foreground">
          Merkliste für Personen. Beim Teilen im Dialog „Teilen“ wird der Code erzeugt — hier hältst du fest, für wen.
        </p>
      </div>

      <div className="space-y-2">
        <input
          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
          placeholder="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <input
          className="h-9 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
          placeholder="Konto-Kennung (optional, 32 Zeichen)"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
        <Button size="sm" onClick={submit} disabled={!name.trim()}>Kontakt hinzufügen</Button>
      </div>

      {contacts.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          Noch keine Kontakte.
        </p>
      ) : (
        <ul className="space-y-1">
          {contacts.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 rounded border border-border/60 px-2 py-1.5 text-sm">
              <span className="min-w-0">
                <span className="block truncate">{c.name}</span>
                {c.account ? <span className="block truncate font-mono text-[11px] text-muted-foreground">{c.account}</span> : null}
              </span>
              <Button variant="ghost" size="sm" onClick={() => onRemove(c.id)}>entfernen</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
