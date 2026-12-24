// Update-Check (Runde 39a): Die App hat keinen Service Worker — nach einem
// Deploy lief das ALTE Bundle unbemerkt weiter, bis der Nutzer hart neu lud
// (ein Teil der Verwirrung in Runde 37: „Alles weg nach neu laden" bei
// veraltetem Programmstand). Diese Helfer vergleichen den Dateinamen des
// geladenen Bundles mit dem frisch geholten index.html; der Banner in
// UpdateBanner.tsx bietet dann das Neuladen an — sichtbar statt stumm
// veraltet.

/** Der Dateiname des aktuell geladenen Bundles, z. B. „index-Ck-25T46.js". */
export function loadedBundleName(doc: Document = document): string | null {
  const src = doc.querySelector<HTMLScriptElement>('script[src*="assets/index-"]')?.src ?? null;
  if (!src) return null;
  return src.split('/').pop() ?? null;
}

/** Der Dateiname des Bundles, das der Server JETZT ausliefert. */
export async function servedBundleName(basePath?: string): Promise<string | null> {
  try {
    // Next channel lives under /next/ -> must compare against /next/index.html, not the stable root
    // (otherwise loaded=next vs served=stable looked "updated" forever -> auto-reload loop).
    const base = basePath ?? (typeof location !== 'undefined' && location.pathname.startsWith('/next') ? '/next/' : '/');
    const res = await fetch(`${base}?upcheck=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const html = await res.text();
    return html.match(/assets\/(index-[^"']+\.js)/)?.[1] ?? null;
  } catch {
    return null; // offline / kein Netz — kein Banner, kein Fehler
  }
}
