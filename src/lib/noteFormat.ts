// Formatier-Helfer für den Notiz-Editor: reine Textoperationen um eine
// Auswahl herum (Markdown), damit sie testbar bleiben.

export interface Edit {
  text: string;
  start: number;
  end: number;
}

function lineStartOf(text: string, pos: number): number {
  return text.lastIndexOf('\n', pos - 1) + 1;
}
function lineEndOf(text: string, pos: number): number {
  const i = text.indexOf('\n', pos);
  return i === -1 ? text.length : i;
}

/** Auswahl mit einem Paar Markdown-Zeichen umschließen — oder wieder lösen. */
export function wrapSelection(text: string, start: number, end: number, before: string, after = before): Edit {
  const selected = text.slice(start, end);
  const outerStart = start - before.length;
  const outerEnd = end + after.length;
  // Schon umschlossen? (auch wenn nur ein Teil ausgewählt ist: Marker direkt außen)
  if (outerStart >= 0 && text.slice(outerStart, start) === before && text.slice(end, outerEnd) === after) {
    return {
      text: text.slice(0, outerStart) + selected + text.slice(outerEnd),
      start: outerStart,
      end: outerStart + selected.length,
    };
  }
  const inner = selected || (before.includes('*') ? 'fett' : 'Text');
  const out = text.slice(0, start) + before + inner + after + text.slice(end);
  return { text: out, start: start + before.length, end: start + before.length + inner.length };
}

export type LineKind = 'h1' | 'h2' | 'quote' | 'ul' | 'ol' | 'task';

const KIND_RE: Record<LineKind, RegExp> = {
  h1: /^#\s+(\S.*)$/,
  h2: /^##\s+(\S.*)$/,
  quote: /^>\s?(.*)$/,
  ul: /^[-*+]\s+(?!\[[ xX]\])/,
  ol: /^\d+\.\s+/,
  task: /^[-*+]\s+\[[ xX]\]\s+/,
};

function stripPrefixes(line: string): string {
  return line
    .replace(/^#{1,3}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '');
}

function addPrefix(kind: LineKind, line: string, index: number): string {
  const body = stripPrefixes(line);
  if (kind === 'h1') return `# ${body}`;
  if (kind === 'h2') return `## ${body}`;
  if (kind === 'quote') return `> ${body}`;
  if (kind === 'ul') return `- ${body}`;
  if (kind === 'ol') return `${index + 1}. ${body}`;
  return `- [ ] ${body}`;
}

/** Zeilenweiser Präfix (Überschrift, Zitat, Liste): alle haben ihn → weg, sonst setzen. */
export function toggleLinePrefix(text: string, start: number, end: number, kind: LineKind): Edit {
  const from = lineStartOf(text, start);
  const to = lineEndOf(text, end);
  const block = text.slice(from, to);
  const lines = block.split('\n');
  const isEmpty = (l: string) => !stripPrefixes(l).trim();
  const nonEmpty = lines.filter((l) => !isEmpty(l));
  const allHave = nonEmpty.length > 0 && nonEmpty.every((l) => KIND_RE[kind].test(l));
  const nextLines = lines.map((l, i) => {
    if (isEmpty(l) && !KIND_RE[kind].test(l)) return l;
    return allHave ? stripPrefixes(l) : addPrefix(kind, l, i);
  });
  const nextBlock = nextLines.join('\n');
  const out = text.slice(0, from) + nextBlock + text.slice(to);
  const delta = nextBlock.length - block.length;
  return { text: out, start: from, end: Math.max(from, to + delta) };
}

/** Code: Auswahl (mehrzeilig) als Codeblock, sonst Inline-Code. */
export function insertCode(text: string, start: number, end: number): Edit {
  const selected = text.slice(start, end);
  if (selected.includes('\n')) {
    const before = '```\n';
    const after = '\n```';
    return {
      text: text.slice(0, start) + before + selected + after + text.slice(end),
      start: start + before.length,
      end: start + before.length + selected.length,
    };
  }
  return wrapSelection(text, start, end, '`');
}

/** Link einfügen: markierter Text wird Link-Text, sonst „Link". */
export function insertLink(text: string, start: number, end: number, url: string): Edit {
  const cleanUrl = url.trim();
  if (!cleanUrl) return { text, start, end };
  const href = /^[a-z][a-z0-9+.-]*:/i.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}`;
  const label = text.slice(start, end).trim() || 'Link';
  const md = `[${label}](${href})`;
  const out = text.slice(0, start) + md + text.slice(end);
  return { text: out, start: start + 1, end: start + 1 + label.length };
}

/** Formatierung um die Auswahl entfernen (** * _ ~~ ` und Zeilenpräfixe). */
export function clearFormatting(text: string, start: number, end: number): Edit {
  const from = lineStartOf(text, start);
  const to = lineEndOf(text, end);
  const block = text.slice(from, to);
  const nextBlock = block
    .split('\n')
    .map((l) => stripPrefixes(l))
    .join('\n')
    .replace(/\*\*\*?(.+?)\*\*\*?/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1');
  const out = text.slice(0, from) + nextBlock + text.slice(to);
  return { text: out, start: from, end: from + nextBlock.length };
}

/**
 * Enter in Listen: setzt den Marker in der nächsten Zeile fort (Haken wieder
 * leer), nummeriert weiter oder beendet die Liste bei leerem Punkt.
 * Liefert null, wenn die Zeile kein Listenpunkt ist (normales Enter).
 */
export function continueListOnEnter(value: string, caret: number): { text: string; caret: number } | null {
  const lineStart = lineStartOf(value, caret);
  const lineEnd = lineEndOf(value, caret);
  const beforeCaret = value.slice(lineStart, caret);
  const restOfLine = value.slice(caret, lineEnd);

  const finishEmpty = () => ({ text: value.slice(0, lineStart) + restOfLine + value.slice(lineEnd), caret: lineStart });

  const task = /^(\s*)([-*+])\s+\[[ xX]\]\s+(.*)$/.exec(beforeCaret);
  if (task) {
    if (!task[3].trim()) return finishEmpty();
    const ins = `\n${task[1]}${task[2]} [ ] `;
    return { text: value.slice(0, caret) + ins + value.slice(caret), caret: caret + ins.length };
  }
  const bullet = /^(\s*)([-*+])\s+(.*)$/.exec(beforeCaret);
  if (bullet) {
    if (!bullet[3].trim()) return finishEmpty();
    const ins = `\n${bullet[1]}${bullet[2]} `;
    return { text: value.slice(0, caret) + ins + value.slice(caret), caret: caret + ins.length };
  }
  const ordered = /^(\s*)(\d+)\.\s+(.*)$/.exec(beforeCaret);
  if (ordered) {
    if (!ordered[3].trim()) return finishEmpty();
    const ins = `\n${ordered[1]}${Number(ordered[2]) + 1}. `;
    return { text: value.slice(0, caret) + ins + value.slice(caret), caret: caret + ins.length };
  }
  return null;
}
