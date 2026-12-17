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
import { $createTextNode, $getRoot, $getSelection, $isRangeSelection, $isTextNode, COMMAND_PRIORITY_HIGH, CONTROLLED_TEXT_INSERTION_COMMAND, FORMAT_TEXT_COMMAND, KEY_TAB_COMMAND, type ElementNode, type LexicalEditor } from 'lexical';
import { indentSelection, outdentSelection } from '@/lib/listIndent';
import { $convertFromMarkdownString, $convertToMarkdownString, CHECK_LIST, TRANSFORMERS } from '@lexical/markdown';
import { $createHeadingNode, $createQuoteNode, HeadingNode, QuoteNode } from '@lexical/rich-text';
import { $createListItemNode, $isListItemNode, INSERT_CHECK_LIST_COMMAND, INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND, ListItemNode, ListNode, REMOVE_LIST_COMMAND } from '@lexical/list';
import { $createCodeNode, CodeHighlightNode, CodeNode } from '@lexical/code';
import { LinkNode, TOGGLE_LINK_COMMAND } from '@lexical/link';
import { $setBlocksType } from '@lexical/selection';
import { $createParagraphNode } from 'lexical';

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

function blockTypeLabel(editor: LexicalEditor): string {
  let label = 'p';
  editor.getEditorState().read(() => {
    const sel = $getSelection();
    if (!$isRangeSelection(sel)) return;
    const node = sel.anchor.getNode();
    const parent = node.getTopLevelElement();
    if (!parent) return;
    const type = parent.getType();
    if (type === 'heading') label = (parent as { getTag?: () => string }).getTag?.() ?? 'h1';
    else if (type === 'quote') label = 'quote';
    else if (type === 'code') label = 'code';
    else if (type === 'list') {
      const list = parent as unknown as { getListType?: () => string };
      label = `list:${list.getListType?.() ?? 'bullet'}`;
    }
  });
  return label;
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
        if (!n || !$isListItemNode(n)) return false;
        const parts = payload.split(/\r?\n/);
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
    const setBlock = (make: () => ElementNode) => {
      editor.update(() => {
        const sel = $getSelection();
        if ($isRangeSelection(sel)) $setBlocksType(sel, make);
      });
    };
    const toggleList = (kind: 'ul' | 'ol' | 'check') => {
      const label = blockTypeLabel(editor);
      const want = kind === 'ul' ? 'list:bullet' : kind === 'ol' ? 'list:number' : 'list:check';
      if (label === want) {
        editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined);
        return;
      }
      if (label.startsWith('list:') || kind === 'ul' || kind === 'ol' || kind === 'check') {
        editor.dispatchCommand(
          kind === 'ul' ? INSERT_UNORDERED_LIST_COMMAND : kind === 'ol' ? INSERT_ORDERED_LIST_COMMAND : INSERT_CHECK_LIST_COMMAND,
          undefined,
        );
      }
    };
    const toggleBlock = (target: 'h1' | 'h2' | 'quote' | 'code') => {
      const label = blockTypeLabel(editor);
      setBlock(() => {
        if (label === target) return $createParagraphNode();
        if (target === 'h1') return $createHeadingNode('h1');
        if (target === 'h2') return $createHeadingNode('h2');
        if (target === 'quote') return $createQuoteNode();
        return $createCodeNode();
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
