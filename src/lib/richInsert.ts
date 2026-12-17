// Mehrzeiliges Einfügen (Diktat/Paste „a\nb\nc") in Lexical: pro Zeile ein
// eigener Punkt/Absatz; Text nach dem Cursor wandert in den letzten Block.
import { $createParagraphNode, $createTextNode, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, type ElementNode, type LexicalNode, type TextNode } from 'lexical';
import { $createListItemNode, $isListItemNode, ListItemNode } from '@lexical/list';

/** Text nach dem Cursor (im selben Block) in `dest` hängen: hinter `after`
 *  (letzter eingefügter Text) oder — wenn keiner da ist — an den Anfang. */
function moveTail(srcParent: ElementNode, dest: ElementNode, after: LexicalNode | null): void {
  const sel = $getSelection();
  if (!$isRangeSelection(sel)) return;
  const anchor = sel.anchor;
  const node: LexicalNode = anchor.getNode();
  if ($isTextNode(node)) {
    const text = node.getTextContent();
    if (anchor.offset < text.length) {
      const rest = text.slice(anchor.offset);
      node.setTextContent(text.slice(0, anchor.offset));
      const restNode = $createTextNode(rest);
      node.insertAfter(restNode);
    }
  }
  const tail: LexicalNode[] = [];
  let cur: LexicalNode | null = node;
  while (cur && cur.getKey() !== srcParent.getKey()) {
    let sib = cur.getNextSibling();
    while (sib) {
      tail.push(sib);
      sib = sib.getNextSibling();
    }
    cur = cur.getParent();
  }
  if (!cur || tail.length === 0) return;
  if (after && after.isAttached()) {
    let ref: LexicalNode = after;
    for (const t of tail) {
      ref.insertAfter(t);
      ref = t;
    }
    return;
  }
  const firstKid = dest.getFirstChild();
  for (const t of tail) {
    if (firstKid) firstKid.insertBefore(t);
    else dest.append(t);
  }
}

/**
 * Innerhalb von editor.update(): mehrzeiligen Text an der Auswahl einfügen.
 * Gibt false zurück, wenn nichts zu tun ist (kein \n oder keine Range-Auswahl).
 */
export function insertMultilineText(payload: string): boolean {
  if (!payload.includes('\n')) return false;
  const sel = $getSelection();
  if (!$isRangeSelection(sel)) return false;
  const parts = payload.split(/\r?\n/);
  let n: ElementNode | null = sel.anchor.getNode().getParent();
  while (n && !$isListItemNode(n)) n = n.getParent();
  if (n && $isListItemNode(n)) {
    sel.insertText(parts[0]);
    let cur: ListItemNode = n;
    let lastText: TextNode | null = null;
    for (const part of parts.slice(1)) {
      const ni = $createListItemNode();
      if (part) {
        const t = $createTextNode(part);
        ni.append(t);
        lastText = t;
      } else {
        lastText = null;
      }
      cur.insertAfter(ni);
      cur = ni;
    }
    if (cur !== n) moveTail(n, cur, lastText);
    if (lastText && lastText.isAttached()) lastText.selectEnd();
    else cur.selectStart();
    return true;
  }
  const block = sel.anchor.getNode().getTopLevelElement();
  if (!block || !$isElementNode(block)) return false;
  sel.insertText(parts[0]);
  let curBlock: ElementNode = block;
  let lastTextP: TextNode | null = null;
  for (const part of parts.slice(1)) {
    const p = $createParagraphNode();
    if (part) {
      const t = $createTextNode(part);
      p.append(t);
      lastTextP = t;
    } else {
      lastTextP = null;
    }
    curBlock.insertAfter(p);
    curBlock = p;
  }
  if (curBlock !== block) moveTail(block, curBlock, lastTextP);
  if (lastTextP && lastTextP.isAttached()) lastTextP.selectEnd();
  else curBlock.selectStart();
  return true;
}
