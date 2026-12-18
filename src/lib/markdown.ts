// Markdown → sicheres HTML. Eigene Datei, damit marked/DOMPurify erst beim
// Lesen geladen werden (nicht beim App-Start).
import DOMPurify from 'dompurify';
import { marked } from 'marked';

export type CheckView = 'all' | 'open' | 'bottom';

/** Abgehakte Task-`li`s (Dokumentreihenfolge) in eine „Erledigt (n)"-Sektion
 *  unten umhängen; letzte Überschrift wird als Kontext-Marke vorangestellt. */
function collectDone(root: HTMLElement | DocumentFragment, doc: Document): void {
  const doneItems: { li: HTMLElement; section: string }[] = [];
  let section = '';
  const walk = (el: Element) => {
    if (/^H[1-6]$/.test(el.tagName)) {
      section = (el.textContent ?? '').trim();
      return;
    }
    if (el.tagName === 'LI') {
      const btn = el.querySelector(':scope > button.md-check');
      if (btn && btn.getAttribute('aria-checked') === 'true') {
        doneItems.push({ li: el as HTMLElement, section });
        return;
      }
    }
    for (const child of Array.from(el.children)) walk(child);
  };
  for (const child of Array.from(root.children)) walk(child);
  if (doneItems.length === 0) return;

  const sec = doc.createElement('section');
  sec.className = 'md-done';
  const title = doc.createElement('h4');
  title.className = 'md-done-title';
  title.textContent = `Erledigt (${doneItems.length})`;
  const ul = doc.createElement('ul');
  ul.className = 'md-done-list';
  sec.append(title, ul);
  for (const { li, section: sect } of doneItems) {
    if (sect) {
      const sp = doc.createElement('span');
      sp.className = 'md-done-sec';
      sp.textContent = `${sect} · `;
      const btn = li.querySelector(':scope > button.md-check');
      if (btn) btn.insertAdjacentElement('afterend', sp);
      else li.prepend(sp);
    }
    ul.append(li);
  }
  // Leer gewordene Listen aufräumen; eine Überschrift, die direkt nur diese
  // Liste beschriftet hat, verschwindet mit.
  for (const el of Array.from(root.children)) {
    if ((el.tagName === 'UL' || el.tagName === 'OL') && el.children.length === 0) {
      const prev = el.previousElementSibling;
      el.remove();
      if (prev && /^H[1-6]$/.test(prev.tagName)) prev.remove();
    }
  }
  root.append(sec);
}

/** Markdown zu sicherem HTML (kein Skript, kein rohes HTML).
 *  view='bottom': abgehakte Punkte wandern in die „Erledigt (n)"-Sektion unten
 *  (Cookiedo-Modus); `data-checkbox`-Indizes bleiben die des Quelltexts. */
export function renderMarkdown(md: string, view: CheckView = 'all'): string {
  const raw = marked.parse(md, { async: false, gfm: true, breaks: true }) as string;
  // Checkboxen als anklickbare Schalter ausgeben (Reihenfolge = n-te Checkbox).
  let index = 0;
  const withBoxes = raw.replace(/<input\b[^>]*type=["']?checkbox[^>]*>/gi, (tag) => {
    const i = index;
    index += 1;
    const done = /\bchecked\b/i.test(tag);
    return `<button type="button" class="md-check${done ? ' done' : ''}" data-checkbox="${i}" aria-checked="${done}" aria-label="Checkbox ${i + 1}"></button>`;
  });
  const safe = DOMPurify.sanitize(withBoxes, {
    FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'object', 'embed'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
    ADD_ATTR: ['data-checkbox', 'target'],
  });
  let html = safe.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ');
  if (view === 'bottom' && typeof document !== 'undefined') {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    collectDone(tpl.content, document);
    html = tpl.innerHTML;
  }
  return html;
}
