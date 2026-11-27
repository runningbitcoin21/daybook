import { describe, it, expect, beforeEach } from 'vitest';
import { setWriteRelays, getWriteRelays, clearWriteRelays } from './writeRelays';

describe('writeRelays', () => {
  beforeEach(() => clearWriteRelays());

  it('merkt sich die geschriebenen Relays in Reihenfolge', () => {
    setWriteRelays(['wss://a', 'wss://b']);
    expect(getWriteRelays()).toEqual(['wss://a', 'wss://b']);
  });

  it('entfernt Duplikate und leere Eintraege', () => {
    setWriteRelays(['wss://a', 'wss://a', '']);
    expect(getWriteRelays()).toEqual(['wss://a']);
  });

  it('ersetzt die Liste bei jedem Aufruf vollstaendig', () => {
    setWriteRelays(['wss://a', 'wss://b']);
    setWriteRelays(['wss://b']);
    expect(getWriteRelays()).toEqual(['wss://b']);
  });

  it('liefert eine Kopie, nicht das interne Array', () => {
    setWriteRelays(['wss://a']);
    const list = getWriteRelays();
    list.push('wss://manipuliert');
    expect(getWriteRelays()).toEqual(['wss://a']);
  });

  it('ist ohne Setzen leer', () => {
    expect(getWriteRelays()).toEqual([]);
  });
});
