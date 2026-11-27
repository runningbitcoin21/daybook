// Runde 39a: Update-Banner. Vorher lief nach einem Deploy das ALTE Bundle
// unbemerkt weiter — der Nutzer musste hart neu laden, ohne es zu wissen.
// Der Test hält fest: ein abweichender Bundle-Name auf dem Server zeigt den
// Banner, derselbe Name zeigt keinen, und offline kommt kein Fehler.
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateBanner } from '@/components/daybook/UpdateBanner';
import { loadedBundleName, servedBundleName } from '@/lib/updateCheck';

const ORIGINAL_HTML = '<script src="/assets/index-ALT123.js"></script>';

function stubDom(bundle: string | null) {
  document.body.innerHTML =
    bundle === null ? '' : `<script src="/assets/${bundle}"></script>`;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('UpdateBanner', () => {
  it('loadedBundleName liest den geladenen Bundle-Namen', () => {
    stubDom('index-ALT123.js');
    expect(loadedBundleName()).toBe('index-ALT123.js');
  });

  it('servedBundleName extrahiert den Namen aus dem frischen HTML', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => ORIGINAL_HTML })));
    expect(await servedBundleName()).toBe('index-ALT123.js');
  });

  it('Offline (fetch wirft) liefert null statt zu explodieren', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }));
    expect(await servedBundleName()).toBeNull();
  });

  it('Abweichendes Bundle zeigt den Banner, gleiches zeigt keinen', async () => {
    stubDom('index-ALT123.js');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => '<script src="/assets/index-NEU456.js"></script>' })));
    render(<UpdateBanner pollMs={60_000} />);
    await waitFor(() => expect(screen.getByTestId('update-banner')).toBeInTheDocument());
  });

  it('Gleiches Bundle: kein Banner', async () => {
    stubDom('index-ALT123.js');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => ORIGINAL_HTML })));
    render(<UpdateBanner pollMs={60_000} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('update-banner')).toBeNull();
  });
});
