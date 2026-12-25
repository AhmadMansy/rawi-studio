import type { ScriptLine } from './importers.ts';
import { narrationLines } from './importers.ts';
import { readZip, type ZipEntry, zipData } from './zip.ts';

/*
 * EPUB → chapters → narration lines, for audiobooks. An EPUB is a zip: META-INF/container.xml names the
 * package (.opf), whose spine lists the chapter documents in reading order. We read the zip with
 * node:zlib (stored and deflated entries; no dependency), strip the XHTML to paragraphs and take each
 * chapter's first heading as its title. DRM-protected books cannot be read and are reported as such.
 */

const entryText = (buf: Buffer, e: ZipEntry | undefined): string => {
  if (!e) throw new Error('Missing file in the EPUB.');
  return zipData(buf, e).toString('utf8');
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** XHTML → { title, text } with one paragraph per block element. */
export function htmlToText(html: string): { title: string; text: string } {
  const body = html.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
  const heading = body.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i)?.[1] ?? '';
  const clean = (s: string) =>
    decodeEntities(s.replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
  const title = clean(heading);
  let rest = body
    .replace(/<(script|style|nav|aside)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(sup|rt)[^>]*>[\s\S]*?<\/\1>/gi, '');
  if (heading) rest = rest.replace(/<h[1-3][^>]*>[\s\S]*?<\/h[1-3]>/i, '');
  const text = rest
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|tr)>|<br\s*\/?>/gi, '\n\n')
    .split(/\n\s*\n/)
    .map(clean)
    .filter(Boolean)
    .join('\n\n');
  return { title, text };
}

export interface Book {
  title: string;
  chapters: { title: string; text: string }[];
}

export function parseEpub(buf: Buffer): Book {
  const zip = readZip(buf);
  if (zip.has('META-INF/encryption.xml') && /EncryptedData/.test(entryText(buf, zip.get('META-INF/encryption.xml'))))
    throw new Error('This EPUB is DRM-protected and cannot be read.');
  const container = entryText(buf, zip.get('META-INF/container.xml'));
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error('EPUB has no package file.');
  const opf = entryText(buf, zip.get(opfPath));
  const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const manifest = new Map<string, string>();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = m[0].match(/\bid="([^"]+)"/)?.[1];
    const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
    if (id && href) manifest.set(id, decodeURIComponent(href));
  }
  const bookTitle = decodeEntities(opf.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/)?.[1]?.trim() ?? '');
  const chapters: Book['chapters'] = [];
  for (const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"[^>]*>/g)) {
    if (/linear="no"/.test(m[0])) continue;
    const href = manifest.get(m[1] as string);
    if (!href || !/\.x?html?$/i.test(href)) continue;
    const { title, text } = htmlToText(entryText(buf, zip.get(dir + href)));
    if (text.length < 40 && !title) continue; // covers, blank pages
    chapters.push({ title, text });
  }
  if (!chapters.length) throw new Error('No readable chapters found in this EPUB.');
  return { title: bookTitle, chapters };
}

/** EPUB bytes → narration lines (one per paragraph, sections = chapter titles). */
export function epubLines(buf: Buffer, maxChars?: number): { title: string; lines: ScriptLine[] } {
  const book = parseEpub(buf);
  return { title: book.title, lines: narrationLines(book.chapters, maxChars) };
}
