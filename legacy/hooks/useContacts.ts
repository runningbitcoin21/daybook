// Local contacts: load, create, edit and delete against IndexedDB, persisted
// on every mutation. Nothing leaves the device.
import { useCallback, useEffect, useState } from 'react';
import * as db from '@/lib/db';
import { newId, type Contact } from '@/lib/types';

export interface Contacts {
  ready: boolean;
  contacts: Contact[];
  addContact: (input: { name: string; note?: string; npub?: string }) => Contact | null;
  updateContact: (id: string, patch: { name?: string; note?: string; npub?: string }) => void;
  removeContact: (id: string) => void;
}

export function useContacts(): Contacts {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    db.loadContacts()
      .then((loaded) => {
        if (!alive) return;
        setContacts(loaded);
        setReady(true);
      })
      .catch((err) => {
        console.error('daybook: Kontakte laden fehlgeschlagen', err);
        setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const persist = useCallback((contact: Contact) => {
    db.saveContact(contact).catch((err) => console.error('daybook: Kontakt speichern fehlgeschlagen', err));
  }, []);

  const addContact = useCallback(
    (input: { name: string; note?: string; npub?: string }): Contact | null => {
      const name = input.name.trim();
      if (!name) return null;
      const now = Date.now();
      const contact: Contact = {
        id: newId(),
        name,
        note: input.note?.trim() ?? '',
        npub: input.npub?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      };
      setContacts((prev) => [...prev, contact].sort((a, b) => a.name.localeCompare(b.name, 'de')));
      persist(contact);
      return contact;
    },
    [persist],
  );

  const updateContact = useCallback(
    (id: string, patch: { name?: string; note?: string; npub?: string }) => {
      setContacts((prev) => {
        const next = prev
          .map((contact) =>
            contact.id === id
              ? {
                  ...contact,
                  name: patch.name !== undefined ? patch.name.trim() || contact.name : contact.name,
                  note: patch.note !== undefined ? patch.note.trim() : contact.note,
                  npub: patch.npub !== undefined ? patch.npub.trim() || undefined : contact.npub,
                  updatedAt: Date.now(),
                }
              : contact,
          )
          .sort((a, b) => a.name.localeCompare(b.name, 'de'));
        const updated = next.find((contact) => contact.id === id);
        if (updated) persist(updated);
        return next;
      });
    },
    [persist],
  );

  const removeContact = useCallback((id: string) => {
    setContacts((prev) => prev.filter((contact) => contact.id !== id));
    db.deleteContact(id).catch((err) => console.error('daybook: Kontakt löschen fehlgeschlagen', err));
  }, []);

  return { ready, contacts, addContact, updateContact, removeContact };
}
