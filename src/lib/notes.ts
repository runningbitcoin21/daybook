// Notizen (v4): Markdown-Notizen mit Tags. Rein privat, verschlüsselt mit
// dem Masterschlüssel; Tags stecken im verschlüsselten Inhalt.

export interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  /** Kalender, mit dem die Notiz geteilt wird (null = nur ich). */
  calendarId: string | null;
  /** Konto, das die Notiz angelegt hat (nur der Ersteller darf löschen). */
  createdBy: string;
  archived?: boolean;
}

export interface NoteDraft {
  title: string;
  body: string;
  tags: string[];
  pinned?: boolean;
  archived?: boolean;
  /** null/'' = privat (nur ich). */
  calendarId?: string | null;
  /** Bestehende Zeitstempel erhalten (Umzug/Wiederherstellen). */
  createdAt?: number;
}

/** Tag säubern: kein führendes #, keine Leerzeichen, klein geschrieben. */
export function cleanTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .slice(0, 40);
}

/** Liste von Tags säubern, doppelte weg, Reihenfolge erhalten. */
export function cleanTags(list: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    for (const part of String(item).split(',')) {
      const tag = cleanTag(part);
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

/** Zeilenweise ohne Codeblöcke (```/~~~) und Inline-Code (`…`). */
export function stripCode(md: string): string {
  let fence = false;
  return md
    .split('\n')
    .map((line) => {
      if (/^\s*(?:```|~~~)/.test(line)) {
        fence = !fence;
        return '';
      }
      if (fence) return '';
      return line.replace(/`+[^`]*`+/g, ' ');
    })
    .join('\n');
}

/** #tags aus dem Text, ohne Codeblöcke und Inline-Code. */
export function inlineTags(body: string): string[] {
  const withoutCode = stripCode(body);
  const found: string[] = [];
  // Davor darf kein Wortzeichen, _ oder / stehen (URLs, foo#bar, #tag/unter).
  const re = /(^|[^\p{L}\p{N}_/])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutCode))) {
    // Nur Tags, die wie Worte aussehen — kein "#1" als Nummerierung.
    if (/^\d+$/.test(m[2])) continue;
    found.push(m[2]);
  }
  return cleanTags(found);
}

/** Alle Tags einer Notiz: gespeicherte plus die im Text. */
export function allTags(tags: string[], body: string): string[] {
  return cleanTags([...tags, ...inlineTags(body)]);
}

const CHECK_RE = /^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\]/;

/** Zeilen mit Maske: außerhalb von Codezäunen, plus laufender Fence-Status. */
function checklistLines(md: string): { line: string; code: boolean }[] {
  let fence = false;
  return md.split('\n').map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      return { line, code: true };
    }
    return { line, code: fence };
  });
}

/** n-te Checkbox (0-basiert) im Text umschalten. Unverändert, wenn es sie nicht gibt. */
export function toggleCheckbox(body: string, index: number): string {
  const lines = checklistLines(body);
  let seen = 0;
  for (const row of lines) {
    if (row.code) continue;
    const m = CHECK_RE.exec(row.line);
    if (!m) continue;
    if (seen === index) {
      const done = m[2] !== ' ';
      row.line = row.line.replace(CHECK_RE, `$1[${done ? ' ' : 'x'}]`);
      return lines.map((r) => r.line).join('\n');
    }
    seen += 1;
  }
  return body;
}

/** Dateiname für Export: Titel, säuberlich, mit .md. */
export function noteFileName(note: Pick<Note, 'title' | 'id'>): string {
  const base = note.title
    .trim()
    .replace(/[\\/:*?"<>|#^[\]\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Notiz';
  return `${base}.md`;
}

function yamlScalar(value: string): string {
  if (/^[\wäöüßÄÖÜ .-]+$/.test(value) && !/^\s|\s$/.test(value)) return value;
  return JSON.stringify(value);
}

/** Alle Notizen als Markdown-Dateien-Inhalt mit Frontmatter (Obsidian-kompatibel). */
export function toMarkdown(note: Pick<Note, 'title' | 'body' | 'tags' | 'updatedAt'>): string {
  const lines = ['---', `title: ${yamlScalar(note.title)}`];
  if (note.tags.length) lines.push(`tags: [${note.tags.map(yamlScalar).join(', ')}]`);
  lines.push(`updated: ${new Date(note.updatedAt).toISOString()}`);
  lines.push('---', '', note.body);
  return lines.join('\n');
}

function splitFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { meta: {}, body: normalized };
  const end = normalized.indexOf('\n---', 4);
  if (end < 0) return { meta: {}, body: normalized };
  const head = normalized.slice(4, end);
  const rest = normalized.slice(end + 4).replace(/^\n+/, '');
  const meta: Record<string, string> = {};
  let key = '';
  for (const line of head.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m) {
      key = m[1].toLowerCase();
      meta[key] = m[2].trim();
    } else if (key && /^\s*-\s+/.test(line)) {
      // Mehrzeilige Liste (Obsidian: tags:\n  - eins\n  - zwei)
      const item = line.replace(/^\s*-\s+/, '').trim();
      meta[key] = meta[key] ? `${meta[key]}, ${item}` : item;
    }
  }
  return { meta, body: rest };
}

function unquote(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {
      /* kein gültiges JSON → roh lassen */
    }
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

function parseScalarList(raw: string | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
  if (!inner) return [];
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === '\\') {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ',') {
      out.push(unquote(cur));
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(unquote(cur));
  return out.filter(Boolean);
}

/** Eine importierte .md-Datei (Obsidian oder Export von hier) lesen. */
export function parseMarkdownFile(
  text: string,
  fileName = '',
): { title: string; body: string; tags: string[] } {
  const { meta, body } = splitFrontmatter(text);
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const fileTitle = fileName.replace(/\.md$/i, '').replace(/^.*\//, '').trim();
  const title = (meta.title ? unquote(meta.title) : heading || fileTitle || 'Notiz').slice(0, 200);
  const metaTags = parseScalarList(meta.tags ?? meta.tag);
  const cleanedBody = heading && heading === title ? body.replace(/^#\s+.*\n+/, '') : body;
  return { title, body: cleanedBody.replace(/\s+$/, ''), tags: cleanTags(metaTags) };
}

interface SnItem {
  content_type?: string;
  content?: { title?: string; text?: string };
  created_at?: string;
  updated_at?: string;
}

/** Standard-Notes-Klartext-Export (.txt mit JSON) oder JSON-Datei lesen. */
export function parseStandardNotes(
  text: string,
): { title: string; body: string; tags: string[]; createdAt?: number }[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const items: SnItem[] = Array.isArray(data)
    ? (data as SnItem[])
    : Array.isArray((data as { items?: SnItem[] })?.items)
      ? ((data as { items: SnItem[] }).items)
      : [];
  const out: { title: string; body: string; tags: string[]; createdAt?: number }[] = [];
  for (const item of items) {
    const content = item?.content;
    if (!content || typeof content !== 'object') continue;
    const type = String(item.content_type ?? '');
    const rawTitle = String(content.title ?? '').trim();
    let body = String(content.text ?? '');
    const tags: string[] = ['standard-notes'];
    let title = rawTitle || 'Notiz';
    if (type === 'Note') {
      // SN v005: eigentliche Markdown Notiz in content.note.text
      const inner = (content as unknown as { note?: { title?: string; text?: string } }).note;
      if (inner) {
        title = String(inner.title ?? '').trim() || title;
        body = String(inner.text ?? '');
      }
    } else if (type === 'Note.title') {
      title = rawTitle || title;
      body = '';
    } else if (type !== '' && type !== 'Note.note') {
      tags.push(`sn-${type.toLowerCase()}`);
    }
    const created = item.created_at ? Date.parse(item.created_at) : NaN;
    out.push({
      title,
      body,
      tags: cleanTags(tags),
      ...(Number.isFinite(created) ? { createdAt: created } : {}),
    });
  }
  return out;
}

/** Suchausdruck mit kleinen Operatoren: tag:x, -tag:x, -ausschluss, "genaue Phrase". */
export function parseSearch(raw: string): { tags: string[]; notTags: string[]; exclude: string[]; terms: string[] } {
  const tags: string[] = [];
  const notTags: string[] = [];
  const exclude: string[] = [];
  const terms: string[] = [];
  const tokens: string[] = [];
  let cur = '';
  let quote = false;
  for (const ch of raw) {
    if (ch === '"') {
      quote = !quote;
      continue;
    }
    if (!quote && /\s/.test(ch)) {
      if (cur) tokens.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower.startsWith('-tag:')) {
      const tag = cleanTag(token.slice(5));
      if (tag) notTags.push(tag);
    } else if (lower.startsWith('tag:')) {
      const tag = cleanTag(token.slice(4));
      if (tag) tags.push(tag);
    } else if (token.startsWith('-') && token.length > 1) {
      exclude.push(lower.slice(1));
    } else {
      terms.push(lower);
    }
  }
  return { tags, notTags, exclude, terms };
}

/** Zeitpunkt, ab dem eine Notiz für den Zeitraum-Filter als „aktuell" gilt (0 = ohne Grenze). */
export function periodCutoff(period: 'any' | 'today' | '7' | '30', now: number): number {
  if (period === 'any') return 0;
  if (period === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  return now - (period === '7' ? 7 : 30) * 86_400_000;
}

/** Kurzes relatives Datum für die Liste ("vor 5 Min.", "gestern", sonst Datum). */
export function relDate(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const d = new Date(ms);
  const n = new Date(now);
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(n) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return `heute, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return `gestern, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  if (days < 7) return `vor ${days} Tagen`;
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Zerteilt Text an Treffern der Suchbegriffe (für <mark>-Hervorhebung). */
export function splitHits(text: string, terms: string[]): { t: string; hit: boolean }[] {
  const clean = terms.map((w) => w.trim()).filter(Boolean);
  if (clean.length === 0) return [{ t: text, hit: false }];
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${clean.map(esc).join('|')})`, 'ig');
  const out: { t: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ t: text.slice(last, i), hit: false });
    out.push({ t: m[0], hit: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ t: text.slice(last), hit: false });
  return out;
}

/** Reparieren: nackte Zeilen innerhalb einer Listen-Gruppe (z. B. aus
 *  mehrzeiligem Diktieren/Paste entstanden) bekommen den Marker der Liste. */
export function repairListLines(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let block: { kind: 'check' | 'bullet' | 'ordered'; next: number } | null = null;
  let fence = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      block = null;
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }
    if (line.trim() === '') {
      block = null;
      out.push(line);
      continue;
    }
    const m = line.match(/^(\s*)(- \[[ xX]\]|-|\*|\+|(\d+)\.)\s+/);
    if (m) {
      const token = m[2];
      if (token.startsWith('- [')) block = { kind: 'check', next: 0 };
      else if (token === '-' || token === '*' || token === '+') block = { kind: 'bullet', next: 0 };
      else block = { kind: 'ordered', next: Number(m[3]) + 1 };
      out.push(line);
      continue;
    }
    const other = /^\s*(#{1,6}\s|>|[-*_]{3,}\s*$|\|)/.test(line) || /^\s/.test(line);
    if (block && !other) {
      const marker = block.kind === 'check' ? '- [ ] ' : block.kind === 'bullet' ? '- ' : `${block.next++}. `;
      out.push(marker + line.trimStart());
      continue;
    }
    if (other && !/^\s/.test(line)) block = null;
    out.push(line);
  }
  return out.join('\n');
}

/** Hakenpunkte einer Notiz zählen (ohne Codeblöcke). */
export function countCheckboxes(md: string): { total: number; checked: number } {
  let total = 0;
  let checked = 0;
  for (const row of checklistLines(md)) {
    if (row.code) continue;
    const m = CHECK_RE.exec(row.line);
    if (!m) continue;
    total += 1;
    if (m[2] !== ' ') checked += 1;
  }
  return { total, checked };
}

/** Alle Haken einer Notiz setzen oder entfernen (ohne Codeblöcke). */
export function setAllCheckboxes(md: string, checked: boolean): string {
  return checklistLines(md)
    .map((row) => {
      if (row.code) return row.line;
      const m = CHECK_RE.exec(row.line);
      if (!m) return row.line;
      return `${m[1]}[${checked ? 'x' : ' '}]${row.line.slice(m[0].length)}`;
    })
    .join('\n');
}

/** Tags zusammenführen: gespeicherte + #tags im Text. #tags, die beim Öffnen
 *  im Text standen und inzwischen dort gelöscht wurden, fallen raus. */
export function mergeNoteTags(tags: string[], body: string, inlineAtOpen: Set<string>): string[] {
  const now = new Set(inlineTags(body));
  const kept = tags.filter((t) => !inlineAtOpen.has(t) || now.has(t));
  return cleanTags([...kept, ...now]);
}

/** Einrückung von Listenzeilen auf 4 Leerzeichen pro Ebene bringen
 *  (Lexicals Markdown-Import kennt nur 4-Sp-Wechsel; 2-Sp/Tabs aus Obsidian
 *  würden sonst beim Öffnen flach). Einheit wird am Dokument erkannt. */
export function normalizeListIndent(md: string): string {
  const lines = md.split('\n');
  const colsOf = (ws: string): number => {
    let cols = 0;
    for (const ch of ws) cols += ch === '\t' ? 4 : 1;
    return cols;
  };
  const LIST_RE = /^([ \t]*)((?:[-*+]|\d+\.)\s+.*)$/;
  // Einheit: 2 Sp, wenn irgendein Listen-Einzug nicht durch 4 teilbar ist.
  let unit = 4;
  let fence = false;
  let hasTab = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const m = LIST_RE.exec(line);
    if (!m) continue;
    if (m[1].includes('\t')) hasTab = true;
    const cols = colsOf(m[1]);
    if (cols > 0 && cols % 4 !== 0) unit = 2;
  }
  if (hasTab) unit = 4;
  fence = false;
  return lines
    .map((line) => {
      if (/^\s*(?:```|~~~)/.test(line)) {
        fence = !fence;
        return line;
      }
      if (fence) return line;
      const m = LIST_RE.exec(line);
      if (!m) return line;
      const cols = colsOf(m[1]);
      if (cols === 0) return line;
      const level = Math.max(1, Math.round(cols / unit));
      return '    '.repeat(level) + m[2];
    })
    .join('\n');
}
