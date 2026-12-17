import { describe, it, expect } from 'vitest';
import { createEditor, $getRoot, $getSelection, $isRangeSelection, $createRangeSelection, $setSelection } from 'lexical';
import { $convertFromMarkdownString, $convertToMarkdownString, CHECK_LIST, TRANSFORMERS } from '@lexical/markdown';
import { ListItemNode, ListNode } from '@lexical/list';
import { HeadingNode, QuoteNode } from '@lexical/rich-text';
import { CodeHighlightNode, CodeNode } from '@lexical/code';
import { LinkNode } from '@lexical/link';
import { insertMultilineText } from './richInsert';
import { normalizeListIndent } from './notes';

const TF = [CHECK_LIST, ...TRANSFORMERS];

function make(md: string) {
  const editor = createEditor({
    nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, CodeNode, CodeHighlightNode],
    onError: (e) => { throw e; },
  });
  editor.update(() => {
    $convertFromMarkdownString(md, TF);
  }, { discrete: true });
  return editor;
}
function place(editor: ReturnType<typeof make>, needle: string, offset: number) {
  editor.update(() => {
    const root = $getRoot();
    const nodes = root.getAllTextNodes();
    const t = nodes.find((n) => n.getTextContent().includes(needle));
    if (!t) throw new Error('Text nicht gefunden: ' + needle);
    const sel = $createRangeSelection();
    sel.anchor.set(t.getKey(), offset, 'text');
    sel.focus.set(t.getKey(), offset, 'text');
    $setSelection(sel);
  }, { discrete: true });
}
function run(editor: ReturnType<typeof make>, payload: string) {
  editor.update(() => { insertMultilineText(payload); }, { discrete: true });
  let md = '';
  editor.getEditorState().read(() => { md = $convertToMarkdownString(TF); });
  let selInfo = '';
  editor.getEditorState().read(() => {
    const s = $getSelection();
    if ($isRangeSelection(s)) selInfo = s.anchor.getNode().getTextContent() + '@' + s.anchor.offset;
  });
  return { md, selInfo };
}

describe('insertMultilineText', () => {
  it('Hakenliste: Zeile je Punkt, Rest nach dem Cursor wandert mit', () => {
    const ed = make('- [ ] Milch\n- [ ] Brot');
    place(ed, 'Milch', 2);
    const { md, selInfo } = run(ed, 'A\nB');
    expect(md).toBe('- [ ] MiA\n- [ ] Blch\n- [ ] Brot');
    expect(selInfo).toBe('Blch@1');
  });
  it('Hakenliste am Ende: einfacher Split, Kästchen bleiben', () => {
    const ed = make('- [ ] eins\n- [ ] zwei');
    place(ed, 'eins', 4);
    const { md } = run(ed, 'X\nY\nZ');
    expect(md).toBe('- [ ] einsX\n- [ ] Y\n- [ ] Z\n- [ ] zwei');
  });
  it('Absatz: Zeilen werden Absätze, Rest wandert', () => {
    const ed = make('abc');
    place(ed, 'abc', 1);
    const { md } = run(ed, 'A\nB');
    expect(md).toBe('aA\n\nBbc');
  });
  it('trailing newline → leerer Punkt', () => {
    const ed = make('- [ ] eins');
    place(ed, 'eins', 4);
    const { md } = run(ed, 'A\n');
    expect(md.trimEnd()).toBe('- [ ] einsA\n- [ ]');
  });
});

describe('Markdown-Roundtrip (Editor öffnen speichert nicht um)', () => {
  const samples = [
    '## **Allgemein**\n\n- [ ] Brot\n- [x] Milch\n\nText mit **fett** und *kursiv* und `code`.',
    '- [ ] A\n  - [ ] B\n- [ ] C',
    '> Zitat\n\n```js\nconst x = 1;\n```\n\n1. eins\n2. zwei',
    'Link [x](https://example.com/a_b) und #haushalt',
    'Einfacher Absatz mit mehreren Sätzen.',
  ];
  for (const md of samples) {
    it('bleibt gleich: ' + md.slice(0, 24).replace(/\n/g, '⏎'), () => {
      const ed = make(normalizeListIndent(md));
      let out = '';
      ed.getEditorState().read(() => { out = $convertToMarkdownString(TF); });
      expect(out.trimEnd()).toBe(normalizeListIndent(md));
    });
  }
});
