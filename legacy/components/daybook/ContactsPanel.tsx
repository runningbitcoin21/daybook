// Contacts tab (round 11): a real, small local list — name plus an optional
// note, create/edit/delete, empty state. Persisted through useContacts.
import { useState } from 'react';
import { Check, Pencil, Plus, Trash2, UserRound, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useContacts } from '@/hooks/useContacts';
import { cn } from '@/lib/utils';

/** Kürzt eine npub für die Anzeige; ungültige Eingaben bleiben unverändert. */
function shortNpubFrom(value: string): string {
  if (value.startsWith('npub1') && value.length > 20) {
    return `${value.slice(0, 10)}…${value.slice(-6)}`;
  }
  return value;
}

interface Draft {
  name: string;
  note: string;
  npub: string;
}

const EMPTY_DRAFT: Draft = { name: '', note: '', npub: '' };

export function ContactsPanel({ api }: { api?: ReturnType<typeof useContacts> } = {}) {
  const internal = useContacts();
  const { ready, contacts, addContact, updateContact, removeContact } = api ?? internal;
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);

  const startEdit = (id: string, current: Draft) => {
    setEditingId(id);
    setDraft(current);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
  };

  const submit = () => {
    if (!draft.name.trim()) return;
    if (editingId) {
      updateContact(editingId, draft);
      cancelEdit();
      return;
    }
    addContact(draft);
    setDraft(EMPTY_DRAFT);
  };

  return (
    <section aria-label="Kontakte" className="space-y-3 rounded-2xl border border-border/70 bg-card p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold tracking-tight">Kontakte</h2>
        {ready && contacts.length > 0 ? (
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">{contacts.length}</span>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">Kleine lokale Liste, ohne Server.</p>

      <form
        className="space-y-2 rounded-xl border border-border/70 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="contact-name" className="text-xs font-medium">
            Name
          </Label>
          <Input
            id="contact-name"
            value={draft.name}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            placeholder="Vor- und Nachname"
            autoComplete="off"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="contact-note" className="text-xs font-medium">
            Notiz <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id="contact-note"
            value={draft.note}
            onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
            placeholder="Telefon, Kontext, …"
            autoComplete="off"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="contact-npub" className="text-xs font-medium">
            npub <span className="font-normal text-muted-foreground">(optional — für das Teilen)</span>
          </Label>
          <Input
            id="contact-npub"
            value={draft.npub}
            onChange={(event) => setDraft((prev) => ({ ...prev, npub: event.target.value }))}
            placeholder="npub1…"
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!draft.name.trim()}>
            {editingId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {editingId ? 'Speichern' : 'Hinzufügen'}
          </Button>
          {editingId ? (
            <Button type="button" size="sm" variant="ghost" onClick={cancelEdit}>
              <X className="h-4 w-4" />
              Abbrechen
            </Button>
          ) : null}
        </div>
      </form>

      {!ready ? (
        <div className="space-y-2" aria-label="Kontakte werden geladen">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : contacts.length === 0 ? (
        <div className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Noch keine Kontakte. Trage oben einen Namen ein — die Liste bleibt auf diesem Gerät.
        </div>
      ) : (
        <ul className="space-y-2">
          {contacts.map((contact) => (
            <li
              key={contact.id}
              data-testid="contact-row"
              className={cn(
                'flex items-start gap-3 rounded-xl border border-border/60 px-3 py-2.5',
                editingId === contact.id && 'border-primary/50 bg-primary/5',
              )}
            >
              <span
                aria-hidden="true"
                className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium uppercase"
              >
                {contact.name.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{contact.name}</span>
                {contact.note ? (
                  <span className="block truncate text-xs text-muted-foreground">{contact.note}</span>
                ) : null}
                {contact.npub ? (
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {shortNpubFrom(contact.npub)}
                  </span>
                ) : null}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label={`${contact.name} bearbeiten`}
                  onClick={() => startEdit(contact.id, { name: contact.name, note: contact.note, npub: contact.npub ?? '' })}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-muted-foreground"
                  aria-label={`${contact.name} löschen`}
                  onClick={() => {
                    removeContact(contact.id);
                    if (editingId === contact.id) cancelEdit();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
