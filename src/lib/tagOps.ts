// Tag-Operationen im Fließtext: #tag umbenennen oder entfernen.
// Ein Tag endet, wo kein Buchstabe/Zahl/_ / - / mehr folgt.

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tagPattern(tag: string): RegExp {
  return new RegExp(`(^|[\\s([{])#${escapeRe(tag)}(?![\\p{L}\\p{N}_/-])`, 'gu');
}

export function hasTagInBody(body: string, tag: string): boolean {
  return tagPattern(tag).test(body);
}

/** #alt → #neu; to = null entfernt den Tag (samt überzähligem Leerzeichen). */
export function replaceTagInBody(body: string, tag: string, to: string | null): string {
  const re = tagPattern(tag);
  if (to) return body.replace(re, `$1#${to}`);
  return body
    .replace(re, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
}
