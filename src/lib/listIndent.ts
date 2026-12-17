// Listen ein-/ausrücken (Verschachtelung wie in Standard Notes). Lexical
// exportiert $handleIndent/$handleOutdent nicht — hier nachgebaut, nur für
// den Einzel-/Mehrzeilen-Fall des Editors.
import { $getSelection, $isRangeSelection, type ElementNode } from 'lexical';
import { $createListItemNode, $createListNode, $isListItemNode, $isListNode, type ListItemNode } from '@lexical/list';

function isNested(node: ElementNode | null): boolean {
  if (!node || !$isListItemNode(node)) return false;
  const first = node.getFirstChild();
  return Boolean(first && $isListNode(first));
}

function appendAll(list: ElementNode, nodes: ElementNode[]): void {
  for (const n of nodes) list.append(n);
}

export function indentListItem(item: ListItemNode): void {
  if (isNested(item)) return;
  const parent = item.getParent();
  const next = item.getNextSibling();
  const prev = item.getPreviousSibling();
  if (isNested(next as ElementNode | null) && isNested(prev as ElementNode | null)) {
    const inner = (prev as ElementNode).getFirstChild();
    if ($isListNode(inner)) {
      inner.append(item);
      const nextInner = (next as ElementNode).getFirstChild();
      if ($isListNode(nextInner)) {
        appendAll(inner, nextInner.getChildren());
        (next as ElementNode).remove();
      }
    }
  } else if (isNested(next as ElementNode | null)) {
    const nextInner = (next as ElementNode).getFirstChild();
    const first = nextInner && $isListNode(nextInner) ? nextInner.getFirstChild() : null;
    if (first) first.insertBefore(item);
  } else if (isNested(prev as ElementNode | null)) {
    const prevInner = (prev as ElementNode).getFirstChild();
    if ($isListNode(prevInner)) prevInner.append(item);
  } else if ($isListNode(parent)) {
    const wrapper = $createListItemNode();
    const list = $createListNode(parent.getListType());
    wrapper.append(list);
    list.append(item);
    if (prev) prev.insertAfter(wrapper);
    else if (next) next.insertBefore(wrapper);
    else parent.append(wrapper);
  }
}

export function outdentListItem(item: ListItemNode): void {
  if (isNested(item)) return;
  const parentList = item.getParent();
  const grandparent = parentList ? parentList.getParent() : null;
  const greatList = grandparent ? grandparent.getParent() : null;
  if (!$isListNode(greatList) || !$isListItemNode(grandparent) || !$isListNode(parentList)) return;
  if (item.is(parentList.getFirstChild())) {
    grandparent.insertBefore(item);
    if (parentList.isEmpty()) grandparent.remove();
  } else if (item.is(parentList.getLastChild())) {
    grandparent.insertAfter(item);
    if (parentList.isEmpty()) grandparent.remove();
  } else {
    const listType = parentList.getListType();
    const beforeWrap = $createListItemNode();
    const beforeList = $createListNode(listType);
    beforeWrap.append(beforeList);
    appendAll(beforeList, item.getPreviousSiblings());
    const afterWrap = $createListItemNode();
    const afterList = $createListNode(listType);
    afterWrap.append(afterList);
    appendAll(afterList, item.getNextSiblings());
    grandparent.insertBefore(beforeWrap);
    grandparent.insertAfter(afterWrap);
    grandparent.replace(item);
  }
}

function selectedItems(): ListItemNode[] {
  const sel = $getSelection();
  if (!$isRangeSelection(sel)) return [];
  const found = new Map<string, ListItemNode>();
  for (const node of sel.getNodes()) {
    let n: ElementNode | null = $isListItemNode(node) ? node : node.getParent();
    while (n && !$isListItemNode(n)) n = n.getParent();
    if (n && $isListItemNode(n)) found.set(n.getKey(), n);
  }
  return [...found.values()];
}

export function indentSelection(): boolean {
  const items = selectedItems();
  if (items.length === 0) return false;
  for (const it of items) indentListItem(it);
  return true;
}

export function outdentSelection(): boolean {
  const items = selectedItems();
  if (items.length === 0) return false;
  for (const it of items) outdentListItem(it);
  return true;
}
