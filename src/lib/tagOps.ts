// Tag-Operationen im Fließtext: #tag umbenennen oder entfernen.
// Ein Tag endet, wo kein Buchstabe/Zahl/_ / - / mehr folgt.
// Codeblöcke (```/~~~) und Inline-Code (`…`) bleiben unberührt.

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Grenze vor dem #: Zeilenanfang oder irgendein Nicht-Wortzeichen (auch *, (, „). */
function tagPattern(tag: string): RegExp {
  return new RegExp(`(^|[^\\p{L}\\p{N}_/])#${escapeRe(tag)}(?![\\p{L}\\p{N}_/-])`, 'gu');
}

export function hasTagInBody(body: string, tag: string): boolean {
  return tagPattern(tag).test(body);
}

/** Inline-Code-Spans einer Zeile überspringen: nur außerhalb von `…` ersetzen. */
function mapOutsideCode(line: string, fn: (segment: string) => string): string {
  const parts = line.split(/(`+[^`]*`+)/g);
  return parts.map((part, i) => (i % 2 === 1 ? part : fn(part))).join('');
}

function replaceInLine(line: string, tag: string, to: string | null): string {
  if (to) {
    return mapOutsideCode(line, (seg) => seg.replace(tagPattern(tag), `$1#${to}`));
  }
  // Entfernen: Tag samt EINEM angrenzenden Leerzeichen löschen — andere
  // Leerzeichen/Einrückungen der Zeile bleiben unangetastet.
  return mapOutsideCode(line, (seg) => {
    const next = seg.replace(
      new RegExp(`(^|[^\\p{L}\\p{N}_/])#${escapeRe(tag)}(?![\\p{L}\\p{N}_/-])[ \\t]*`, 'gu'),
      (_m, pre: string) => pre,
    );
    if (next === seg) return seg;
    return next.replace(/[ \t]+$/u, '');
  });
}

/** #alt → #neu; to = null entfernt den Tag. Codeblöcke bleiben, wie sie sind. */
export function replaceTagInBody(body: string, tag: string, to: string | null): string {
  let fence = false;
  return body
    .split('\n')
    .map((line) => {
      if (/^\s*(?:```|~~~)/.test(line)) {
        fence = !fence;
        return line;
      }
      if (fence) return line;
      return replaceInLine(line, tag, to);
    })
    .join('\n');
}
