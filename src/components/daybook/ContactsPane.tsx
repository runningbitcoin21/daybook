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
  const [copied, setCopied] = useState('');

  const clean = account.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const valid = clean.length === 0 || clean.length === 32;

  const submit = () => {
    if (!name.trim() || !valid) return;
    onAdd(name.trim(), clean);
    setName('');
    setAccount('');
  };

  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopied(value);
    window.setTimeout(() => setCopied(''), 1500);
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
          placeholder="Kennung der Person (optional, aus deren Einstellungen)"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        {!valid ? <p className="text-[11px] text-red-500">Eine Kennung hat 32 Zeichen ({clean.length} eingegeben).</p> : null}
        <Button size="sm" onClick={submit} disabled={!name.trim() || !valid}>Kontakt hinzufügen</Button>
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
                {c.account ? (
                  <button
                    type="button"
                    className="block max-w-full truncate font-mono text-[11px] text-muted-foreground underline decoration-dotted"
                    title="Kennung kopieren"
                    onClick={() => copy(c.account as string)}
                  >
                    {copied === c.account ? 'kopiert' : c.account.slice(0, 12) + '…'}
                  </button>
                ) : null}
              </span>
              <Button variant="ghost" size="sm" onClick={() => onRemove(c.id)}>entfernen</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
