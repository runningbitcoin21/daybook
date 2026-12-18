// DOM-Übersetzer: bestehende Komponenten bleiben deutsch geschrieben; im
// EN-Modus werden Textknoten + aria-label/title/placeholder/alt live ersetzt
// (MutationObserver fängt React-Updates ab). Nutzerinhalt (Editor, Markdown,
// Inputs) bleibt unangetastet.
import { getLang, translateText, subscribeLang, type Lang } from './i18n';

const SKIP_SELECTOR = '[contenteditable="true"], .md-body, .rn-input, textarea, script, style, code, pre, [data-i18n-skip]';
const ATTRS = ['aria-label', 'title', 'placeholder', 'alt'] as const;

interface TextState {
  orig: string;
  raw: string;
  lastOut: string;
}
interface AttrState {
  orig: string;
  lastOut: string;
}

const textState = new Map<Text, TextState>();
const attrState = new Map<Element, Map<string, AttrState>>();
let observer: MutationObserver | null = null;
let applying = false;

function skipped(el: Element | null): boolean {
  if (!el) return true;
  return Boolean(el.closest(SKIP_SELECTOR));
}

function collapse(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function render(raw: string, orig: string, lang: Lang): string {
  if (lang !== 'en') return raw;
  const out = translateText(orig, lang);
  if (out === orig) return raw;
  const lead = /^\s/.test(raw) ? ' ' : '';
  const trail = /\s$/.test(raw) ? ' ' : '';
  return `${lead}${out}${trail}`;
}

function doText(node: Text, lang: Lang): void {
  if (skipped(node.parentElement)) return;
  const cur = node.nodeValue ?? '';
  let st = textState.get(node);
  if (!st || cur !== st.lastOut) {
    // Neuer/geänderter Text von React: als Ausgang nehmen.
    const orig = collapse(cur);
    st = { orig, raw: cur, lastOut: cur };
    textState.set(node, st);
  }
  const out = render(st.raw, st.orig, lang);
  st.lastOut = out;
  if (cur !== out) {
    applying = true;
    node.nodeValue = out;
    applying = false;
  }
}

function doAttr(el: Element, lang: Lang): void {
  if (skipped(el)) return;
  let map = attrState.get(el);
  for (const name of ATTRS) {
    const cur = el.getAttribute(name);
    if (cur == null) continue;
    if (!map) {
      map = new Map();
      attrState.set(el, map);
    }
    let st = map.get(name);
    if (!st || cur !== st.lastOut) {
      st = { orig: cur, lastOut: cur };
      map.set(name, st);
    }
    const out = translateText(st.orig, lang);
    st.lastOut = out;
    if (cur !== out) {
      applying = true;
      el.setAttribute(name, out);
      applying = false;
    }
  }
}

function walk(root: Node, lang: Lang): void {
  if (root.nodeType === Node.TEXT_NODE) {
    doText(root as Text, lang);
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element;
    if (el.matches(SKIP_SELECTOR)) return;
    doAttr(el, lang);
  } else if (root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return;
  }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n = tw.nextNode();
  while (n) {
    if (n.nodeType === Node.TEXT_NODE) doText(n as Text, lang);
    else doAttr(n as Element, lang);
    n = tw.nextNode();
  }
}

function applyAll(lang: Lang): void {
  if (!document.body) return;
  walk(document.body, lang);
  document.title = lang === 'en' ? 'Daybook — Calendar & Tasks' : 'Daybook — Kalender & Aufgaben';
}

/** Einmal beim Start aufrufen (main.tsx). */
export function startDomI18n(): void {
  if (typeof document === 'undefined' || observer) return;
  applyAll(getLang());
  observer = new MutationObserver((muts) => {
    if (applying) return;
    const lang = getLang();
    for (const m of muts) {
      if (m.type === 'characterData') doText(m.target as Text, lang);
      else if (m.type === 'attributes' && m.target instanceof Element) doAttr(m.target, lang);
      else if (m.type === 'childList') {
        for (const n of Array.from(m.addedNodes)) walk(n, lang);
      }
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRS],
  });
  subscribeLang(() => applyAll(getLang()));
}

/** Just for tests/SSR guard. */
export function stopDomI18n(): void {
  observer?.disconnect();
  observer = null;
  textState.clear();
  attrState.clear();
}
