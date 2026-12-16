// Markdown → sicheres HTML. Eigene Datei, damit marked/DOMPurify erst beim
// Lesen geladen werden (nicht beim App-Start).
import DOMPurify from 'dompurify';
import { marked } from 'marked';

/** Markdown zu sicherem HTML (kein Skript, kein rohes HTML). */
export function renderMarkdown(md: string): string {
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
  return safe.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ');
}

