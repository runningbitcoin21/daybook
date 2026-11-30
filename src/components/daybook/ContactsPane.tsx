// Kontakte: Merkliste für Personen (Name + optionale Konto-Kennung).
// Teilen selbst läuft über Codes; der Kontakt hält nur den Namen fest.
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import * as sync from '@/lib/sync';
import type { Contact } from '@/lib/types';

export interface ContactsPaneProps {
  contacts: Contact[];
  calendars: { id: string; name: string }[];
  onAdd: (name: string, account: string) => void;
  onRemove: (id: string) => void;
  onRename: (id: string, name: string) => void;
}

export function ContactsPanel({ contacts, calendars, onAdd, onRemove, onRename }: ContactsPaneProps) {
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

  const [shown, setShown] = useState<string>('');
  const [editing, setEditing] = useState<string>('');
  const [editName, setEditName] = useState('');
  const [shared, setShared] = useState<string[]>([]);

  async function showShared(c: Contact) {
    if (!c.account) return;
    setShown(c.id);
    setShared(['…']);
    try {
      const hits: string[] = [];
      for (const cal of calendars) {
        const members = await sync.membersOf(cal.id).catch(() => []);
        if (members.some((m) => m.account === c.account)) hits.push(cal.name);
      }
      setShared(hits);
    } catch {
      setShared([]);
    }
  }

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
                <button
                  type="button"
                  className="block max-w-full truncate text-left"
                  onClick={() => void showShared(c)}
                  onDoubleClick={() => {
                    setEditing(c.id);
                    setEditName(c.name);
                  }}
                >
                  {c.name}
                </button>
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
              <Button
                variant="ghost"
                size="sm"
                className="h-11 w-11 shrink-0 p-0"
                aria-label={`${c.name} entfernen`}
                onClick={() => onRemove(c.id)}
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
              {editing === c.id ? (
                <span className="flex w-full basis-full items-center gap-1">
                  <input
                    autoFocus
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && editName.trim()) {
                        onRename(c.id, editName.trim());
                        setEditing('');
                      }
                      if (e.key === 'Escape') setEditing('');
                    }}
                  />
                  <Button
                    size="sm"
                    className="h-9"
                    onClick={() => {
                      if (editName.trim()) onRename(c.id, editName.trim());
                      setEditing('');
                    }}
                  >
                    ok
                  </Button>
                </span>
              ) : null}
              {shown === c.id ? (
                <span className="w-full basis-full text-[11px] text-muted-foreground">
                  {shared[0] === '…'
                    ? 'prüfe …'
                    : shared.length
                      ? `Geteilt: ${shared.join(', ')}`
                      : 'Nichts mit dieser Person geteilt.'}
                  {' · '}
                  <button
                    type="button"
                    className="underline decoration-dotted"
                    onClick={() => {
                      setEditing(c.id);
                      setEditName(c.name);
                    }}
                  >
                    umbenennen
                  </button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
