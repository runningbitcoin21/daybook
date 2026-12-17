// Live-formatierter Notiz-Editor (Lexical). Zeigt Fett/Kursiv/Überschriften/
// Listen formatiert an und speichert intern weiterhin Markdown.
// Wird als eigener Chunk geladen (React.lazy), damit der App-Start leicht bleibt.
import { useEffect, type MutableRefObject } from 'react';
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import { CheckListPlugin } from '@lexical/react/LexicalCheckListPlugin';
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin';
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { $createRangeSelection, $createTextNode, $getNearestNodeFromDOMNode, $getNodeByKey, $getRoot, $getSelection, $isElementNode, $isLineBreakNode, $isParagraphNode, $isRangeSelection, $isTextNode, $setSelection, COMMAND_PRIORITY_HIGH, CONTROLLED_TEXT_INSERTION_COMMAND, FORMAT_TEXT_COMMAND, KEY_TAB_COMMAND, type ElementNode } from 'lexical';
import { indentSelection, outdentSelection } from '@/lib/listIndent';
import { $convertFromMarkdownString, $convertToMarkdownString, CHECK_LIST, TRANSFORMERS } from '@lexical/markdown';
import { $createHeadingNode, $createQuoteNode, $isHeadingNode, HeadingNode, QuoteNode } from '@lexical/rich-text';
import { $createListItemNode, $createListNode, $isListItemNode, $isListNode, ListItemNode, ListNode } from '@lexical/list';
import { $createCodeNode, CodeHighlightNode, CodeNode } from '@lexical/code';
import { LinkNode, TOGGLE_LINK_COMMAND } from '@lexical/link';
import { $setBlocksType } from '@lexical/selection';
import { $createParagraphNode, type LexicalNode } from 'lexical';

// Checklisten (- [ ] ...) gehören bei Lexical nicht zum Standard-Satz.
const MD_TRANSFORMERS = [CHECK_LIST, ...TRANSFORMERS];

export interface RichApi {
  bold: () => void;
  italic: () => void;
  strike: () => void;
  heading: (level: 1 | 2) => void;
  list: (kind: 'ul' | 'ol' | 'check') => void;
  quote: () => void;
  codeBlock: () => void;
  inlineCode: () => void;
  clear: () => void;
  link: (url: string) => void;
  indent: () => void;
  outdent: () => void;
}

export interface NoteRichEditorProps {
  initialValue: string;
  onChange: (markdown: string) => void;
  apiRef: MutableRefObject<RichApi | null>;
}


function Inner({ initialValue, onChange, apiRef }: NoteRichEditorProps) {
  const [editor] = useLexicalComposerContext();

  // Strg/⌘+B und +I: Lexical bringt dafür keine eigenen Kürzel mit.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold');
      } else if (k === 'i') {
        e.preventDefault();
        editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic');
      }
    };
    return editor.registerRootListener((root, prev) => {
      prev?.removeEventListener('keydown', onKey);
      root?.addEventListener('keydown', onKey);
    });
  }, [editor]);

  useEffect(() => {
    editor.update(() => {
      $getRoot().clear();
      if (initialValue.trim()) $convertFromMarkdownString(initialValue, MD_TRANSFORMERS);
      if ($getRoot().getChildrenSize() === 0) $getRoot().append($createParagraphNode());
    });
    // nur einmal beim Öffnen setzen — danach ist der Editor die Quelle
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // Kästchen-Klick selbst behandeln: lexicals CheckListPlugin fokussiert das
  // <li>, darum verliert das Textfeld den Fokus (Tastatur klappt zu, Scroll
  // springt). Hier: Klick links im Punkt toggelt nur `checked`, Fokus und
  // Scrollposition bleiben, wo sie waren.
  useEffect(() => {
    const boxLi = (e: MouseEvent): HTMLElement | null => {
      const t = e.target as HTMLElement | null;
      const li = t && typeof t.closest === 'function' ? (t.closest('li[role="checkbox"]') as HTMLElement | null) : null;
      if (!li) return null;
      const r = li.getBoundingClientRect();
      return e.clientX >= r.left - 4 && e.clientX <= r.left + 26 ? li : null;
    };
    const onDown = (e: Event) => {
      if (boxLi(e as MouseEvent)) e.preventDefault();
    };
    const onClick = (e: Event) => {
      const me = e as MouseEvent;
      const li = boxLi(me);
      if (!li) return;
      me.preventDefault();
      me.stopPropagation();
      editor.update(() => {
        const n = $getNearestNodeFromDOMNode(li);
        if (!$isListItemNode(n)) return;
        n.toggleChecked();
        // Schreibmarke an das Ende genau dieses Punktes legen — sonst bleibt
        // die alte Auswahl (Listenanfang) stehen und der Cursor springt hoch.
        const last = n.getLastDescendant();
        if ($isTextNode(last)) last.selectEnd();
        else n.selectEnd();
      });
    };
    return editor.registerRootListener((root, prev) => {
      for (const type of ['pointerdown', 'mousedown']) {
        prev?.removeEventListener(type, onDown, true);
        root?.addEventListener(type, onDown, true);
      }
      prev?.removeEventListener('click', onClick, true);
      root?.addEventListener('click', onClick, true);
    });
  }, [editor]);

  // Mehrzeiliger Text (Diktat/Paste: „a\nb\nc") in einer Hakenliste wurde
  // bisher EIN Punkt mit Zeilenumbrüchen → beim Speichern nackte Zeilen ohne
  // Kästchen. Jetzt: pro Zeile ein eigener Punkt derselben Liste.
  useEffect(() => {
    return editor.registerCommand(
      CONTROLLED_TEXT_INSERTION_COMMAND,
      (payload) => {
        if (typeof payload !== 'string' || !payload.includes('\n')) return false;
        const sel = $getSelection();
        if (!$isRangeSelection(sel)) return false;
        let n: ElementNode | null = sel.anchor.getNode().getParent();
        while (n && !$isListItemNode(n)) n = n.getParent();
        const parts = payload.split(/\r?\n/);
        if (n && $isListItemNode(n)) {
          sel.insertText(parts[0]);
          let cur: ListItemNode = n;
          for (const part of parts.slice(1)) {
            const ni = $createListItemNode();
            if (part) ni.append($createTextNode(part));
            cur.insertAfter(ni);
            cur = ni;
          }
          const last = cur.getLastDescendant();
          if ($isTextNode(last)) last.selectEnd();
          return true;
        }
        // Absatz/Überschrift: jede Zeile ein eigener Absatz — sonst kleben
        // Diktat-Zeilen ohne Leerzeile aneinander und wandern später als
        // „Fortsetzung" unter den ersten Punkt.
        const block = sel.anchor.getNode().getTopLevelElement();
        if (!block || !$isElementNode(block)) return false;
        sel.insertText(parts[0]);
        let curBlock: ElementNode = block;
        for (const part of parts.slice(1)) {
          const p = $createParagraphNode();
          if (part) p.append($createTextNode(part));
          curBlock.insertAfter(p);
          curBlock = p;
        }
        const tail = curBlock.getLastDescendant();
        if ($isTextNode(tail)) tail.selectEnd();
        else curBlock.selectEnd();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor]);

  useEffect(() => {
    return editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        let inList = false;
        editor.getEditorState().read(() => {
          const sel = $getSelection();
          if ($isRangeSelection(sel)) {
            let n: ElementNode | null = sel.anchor.getNode().getParent();
            while (n && n.getKey() !== 'root') {
              if (n.__type === 'listitem') {
                inList = true;
                return;
              }
              n = n.getParent();
            }
          }
        });
        if (!inList) return false;
        event.preventDefault();
        editor.update(() => void (event.shiftKey ? outdentSelection() : indentSelection()));
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor]);

  useEffect(() => {
    /** Auswahl-Blöcke (oberste Ebene) in Dokumentreihenfolge. */
    const topBlocks = (sel: { getNodes: () => LexicalNode[] }): ElementNode[] => {
      const seen = new Set<string>();
      const out: ElementNode[] = [];
      for (const node of sel.getNodes()) {
        const t = node.getTopLevelElement();
        if ($isElementNode(t) && !seen.has(t.getKey())) {
          seen.add(t.getKey());
          out.push(t);
        }
      }
      return out;
    };

    /** Liste nur für die markierten Punkte verlassen: betroffene Liste wird
     *  in „Liste vorher – Absatz(e) – Liste danach" zerlegt. Läuft in update(). */
    const unwrapSelection = () => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      const items = new Set<ListItemNode>();
      for (const node of sel.getNodes()) {
        let n: LexicalNode | null = node;
        while (n && !$isListItemNode(n)) n = n.getParent();
        if (n && $isListItemNode(n)) items.add(n);
      }
      if (items.size === 0) return;
      const lists = new Set<ListNode>();
      for (const item of items) {
        const parent = item.getParent();
        if ($isListNode(parent)) lists.add(parent);
      }
      let focus: ElementNode | null = null;
      for (const list of lists) {
        const kids = list.getChildren();
        const out: LexicalNode[] = [];
        let cur: ListNode | null = null;
        const flush = () => {
          if (cur && cur.getChildrenSize() > 0) out.push(cur);
          cur = null;
        };
        for (const ch of kids) {
          if ($isListItemNode(ch) && items.has(ch)) {
            flush();
            const p = $createParagraphNode();
            const nested: ListNode[] = [];
            for (const c of ch.getChildren()) {
              if ($isListNode(c)) nested.push(c);
              else p.append(c);
            }
            out.push(p, ...nested);
            if (!focus) focus = p;
          } else {
            if (!cur) cur = $createListNode(list.getListType());
            cur.append(ch);
          }
        }
        flush();
        if (out.length === 0) {
          list.remove();
          continue;
        }
        const anchor = out[0];
        list.insertBefore(anchor);
        let prev: LexicalNode = anchor;
        for (const node of out.slice(1)) {
          prev.insertAfter(node);
          prev = node;
        }
        list.remove();
      }
      if (focus) focus.selectEnd();
    };

    /** Alle Auswahl-Blöcke zur Liste machen (Zeilenumbrüche in Absätze auflösen). */
    const convertSelectionToList = (type: 'bullet' | 'number' | 'check') => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      let focus: ElementNode | null = null;
      for (const top of topBlocks(sel)) {
        if ($isListNode(top)) {
          if (top.getListType() === type) continue;
          const nl = $createListNode(type);
          for (const it of top.getChildren()) nl.append(it);
          top.replace(nl);
          focus = nl.getLastChild() as ElementNode | null;
          continue;
        }
        // Absatz/Überschrift: an Zeilenumbrüchen (Diktat) in Einzelabsätze teilen.
        const pieces: ElementNode[] = [];
        let p = $createParagraphNode();
        for (const ch of top.getChildren()) {
          if ($isLineBreakNode(ch)) {
            pieces.push(p);
            p = $createParagraphNode();
          } else {
            p.append(ch);
          }
        }
        pieces.push(p);
        for (const piece of pieces) {
          const li = $createListItemNode();
          for (const k of piece.getChildren()) li.append(k);
          const list = $createListNode(type);
          list.append(li);
          top.insertBefore(list);
          focus = li;
        }
        top.remove();
      }
      if (focus) focus.selectEnd();
    };

    const toggleList = (kind: 'ul' | 'ol' | 'check') => {
      const type = kind === 'ul' ? 'bullet' : kind === 'ol' ? 'number' : 'check';
      editor.update(() => {
        const sel = $getSelection();
        if (!$isRangeSelection(sel)) return;
        const tops = topBlocks(sel);
        if (tops.length === 0) return;
        if (tops.every((t) => $isListNode(t) && t.getListType() === type)) {
          unwrapSelection();
          return;
        }
        convertSelectionToList(type);
      });
    };
    /** Absätze mit Diktat-Zeilenumbrüchen („Trinkflasche⏎Sport⏎Hose") in
     *  Einzelabsätze zerlegen — sonst würde H2 auf „Sport" den ganzen Block
     *  (oben und unten) umformatieren. Textknoten bleiben erhalten, die
     *  Auswahl zeigt danach auf denselben Text. */
    const splitSoftBreaks = () => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return;
      const a = sel.anchor;
      const f = sel.focus;
      const aKey = a.getNode().getKey();
      const aOff = a.offset;
      const fKey = f.getNode().getKey();
      const fOff = f.offset;
      for (const top of topBlocks(sel)) {
        if (!($isParagraphNode(top) || $isHeadingNode(top))) continue;
        if (!top.getChildren().some((c) => $isLineBreakNode(c))) continue;
        const pieces: ElementNode[] = [];
        let p = $createParagraphNode();
        for (const ch of top.getChildren()) {
          if ($isLineBreakNode(ch)) {
            pieces.push(p);
            p = $createParagraphNode();
          } else {
            p.append(ch);
          }
        }
        pieces.push(p);
        for (const piece of pieces) top.insertBefore(piece);
        top.remove();
      }
      // Auswahl wiederherstellen, falls der Anker ein Element-Knoten war.
      let ok = true;
      const cur = $getSelection();
      if (!$isRangeSelection(cur) || !cur.anchor.getNode().isAttached() || !cur.focus.getNode().isAttached()) ok = false;
      if (!ok) {
        const an = $getNodeByKey(aKey);
        const fn = $getNodeByKey(fKey);
        if (an && fn && an.isAttached() && fn.isAttached()) {
          const r = $createRangeSelection();
          r.anchor.set(an.getKey(), aOff, $isTextNode(an) ? 'text' : 'element');
          r.focus.set(fn.getKey(), fOff, $isTextNode(fn) ? 'text' : 'element');
          $setSelection(r);
        }
      }
    };
    const toggleBlock = (target: 'h1' | 'h2' | 'quote' | 'code') => {
      const make = () => {
        if (target === 'h1') return $createHeadingNode('h1');
        if (target === 'h2') return $createHeadingNode('h2');
        if (target === 'quote') return $createQuoteNode();
        return $createCodeNode();
      };
      editor.update(() => {
        splitSoftBreaks();
        const sel = $getSelection();
        if (!$isRangeSelection(sel)) return;
        const tops = topBlocks(sel);
        const isTarget = (t: ElementNode) => {
          if (target === 'h1' || target === 'h2') return $isHeadingNode(t) && (t as HeadingNode).getTag() === target;
          return t.getType() === target;
        };
        if (tops.length > 0 && tops.every(isTarget)) {
          $setBlocksType(sel, () => $createParagraphNode());
        } else {
          $setBlocksType(sel, make);
        }
      });
    };
    apiRef.current = {
      bold: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold'),
      italic: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic'),
      strike: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'strikethrough'),
      heading: (level) => toggleBlock(level === 1 ? 'h1' : 'h2'),
      list: (kind) => toggleList(kind),
      quote: () => toggleBlock('quote'),
      codeBlock: () => toggleBlock('code'),
      inlineCode: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'code'),
      clear: () =>
        editor.update(() => {
          const sel = $getSelection();
          if ($isRangeSelection(sel)) {
            sel.format = 0;
          }
        }),
      indent: () => editor.update(() => void indentSelection()),
      outdent: () => editor.update(() => void outdentSelection()),
      link: (url) => {
        const clean = url.trim();
        if (!clean) return;
        const href = /^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : `https://${clean}`;
        editor.dispatchCommand(TOGGLE_LINK_COMMAND, href);
      },
    };
    editor.focus();
  }, [editor, apiRef]);

  return (
    <OnChangePlugin
      ignoreSelectionChange
      onChange={(state, editorInstance) => {
        state.read(() => {
          const md = $convertToMarkdownString(MD_TRANSFORMERS);
          onChange(md.replace(/\n+$/, ''));
        });
        void editorInstance;
      }}
    />
  );
}

function onError(err: Error): void {
  // Editorfehler dürfen die Notiz nicht blockieren.
  console.error('Notiz-Editor:', err);
}

export default function NoteRichEditor({ initialValue, onChange, apiRef }: NoteRichEditorProps) {
  return (
    <LexicalComposer
      initialConfig={{
        namespace: 'daybook-note',
        nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, CodeNode, CodeHighlightNode],
        theme: {
          paragraph: 'rn-p',
          heading: { h1: 'rn-h1', h2: 'rn-h2' },
          quote: 'rn-quote',
          code: 'rn-code',
          list: { ul: 'rn-ul', ol: 'rn-ol', checklist: 'rn-checklist', listitem: 'rn-li' },
          text: { bold: 'rn-bold', italic: 'rn-italic', strikethrough: 'rn-strike', code: 'rn-inline-code', underline: 'rn-underline' },
          link: 'rn-link',
        },
        onError,
      }}
    >
      <RichTextPlugin
        placeholder={
          <div className="pointer-events-none absolute left-3 top-3 text-sm text-muted-foreground">
            Schreib etwas in Markdown …  #tag setzt einen Tag
          </div>
        }
        contentEditable={
          <ContentEditable
            className="rn-input min-h-[50dvh] w-full p-3 text-sm leading-relaxed outline-none"
            aria-label="Notiztext"
          />
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
      <HistoryPlugin />
      <ListPlugin />
      <CheckListPlugin />
      <LinkPlugin />
      <MarkdownShortcutPlugin transformers={MD_TRANSFORMERS} />
      <Inner initialValue={initialValue} onChange={onChange} apiRef={apiRef} />
    </LexicalComposer>
  );
}
