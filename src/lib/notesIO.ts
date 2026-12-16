// Export/Import von Notizen: .zip mit .md je Notiz (Obsidian-kompatibel),
// Import von Obsidian-Markdown und Standard-Notes-Klartext-Export.
import { cleanTags, noteFileName, parseMarkdownFile, parseStandardNotes, toMarkdown, type Note } from './notes';

export interface ImportedNote {
  title: string;
  body: string;
  tags: string[];
  createdAt?: number;
}

/** Alle übergebenen Notizen als ZIP (Dateiendung .zip, UTF-8). */
export async function exportZip(notes: Note[]): Promise<Blob> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  const used = new Map<string, number>();
  for (const note of notes) {
    let name = noteFileName(note);
    const seen = used.get(name) ?? 0;
    used.set(name, seen + 1);
    if (seen > 0) name = name.replace(/\.md$/, `-${seen + 1}.md`);
    zip.file(name, toMarkdown(note));
  }
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}

function isZip(fileName: string, bytes: Uint8Array): boolean {
  return /\.zip$/i.test(fileName) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
}

/** Datei(en) einlesen: ZIP, .md, .txt (Standard Notes) oder .json. */
export async function readImportFiles(files: File[]): Promise<ImportedNote[]> {
  const JSZip = (await import('jszip')).default;
  const out: ImportedNote[] = [];
  for (const file of files) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (isZip(file.name, buf)) {
      const zip = await JSZip.loadAsync(buf);
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        if (!/\.(md|markdown|txt)$/i.test(entry.name)) continue;
        const text = await entry.async('string');
        if (/\.txt$/i.test(entry.name) && looksLikeJson(text)) {
          out.push(...parseStandardNotes(text));
        } else if (/\.md$|\.markdown$/i.test(entry.name)) {
          out.push(parseMarkdownFile(text, entry.name));
        }
      }
      continue;
    }
    const text = new TextDecoder().decode(buf);
    if (looksLikeJson(text)) {
      out.push(...parseStandardNotes(text));
    } else if (/\.md$/i.test(file.name) || /\.markdown$/i.test(file.name) || !/\.txt$/i.test(file.name)) {
      out.push(parseMarkdownFile(text, file.name));
    }
  }
  // Doppelte leer ignorieren, Tags säubern.
  return out
    .filter((n) => n.title.trim() || n.body.trim())
    .map((n) => ({ ...n, tags: cleanTags(n.tags) }));
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Datei zum Speichern im Browser anbieten. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
