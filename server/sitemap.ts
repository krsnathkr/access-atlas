import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { Inventory } from '../shared/types.js';
import { assertSafeUrl, safeFetch } from './safety.js';

export interface SitemapInput { url?: string; xml?: string; base64?: string; filename?: string }
const LIMIT = 52_428_800;
const list = (value: unknown): any[] => value == null ? [] : Array.isArray(value) ? value : [value];
function decode(bytes: Buffer): string {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, { maxOutputLength: LIMIT });
  if (bytes.length > LIMIT) throw new Error('Uncompressed sitemap exceeds 50 MB.');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}
function parse(xml: string): any {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('DTD and entity declarations are not accepted in sitemap uploads.');
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`Invalid sitemap XML: ${valid.err.msg}`);
  return new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, trimValues: true, processEntities: true }).parse(xml);
}
export async function importSitemap(input: SitemapInput): Promise<Inventory> {
  const sources = [!!input.url, typeof input.xml === 'string', typeof input.base64 === 'string'].filter(Boolean).length;
  if (sources !== 1) throw new Error('Provide one sitemap URL or one XML/gzip upload.');
  const inventory: Inventory = {
    id: randomUUID(), source: input.url || (typeof input.filename==='string'?input.filename.slice(0,250):'') || 'Uploaded sitemap', sourceType: input.url ? 'url' : 'upload',
    createdAt: new Date().toISOString(), urls: [], urlCount: 0, duplicatesCount: 0, rejected: [], sitemaps: [], warnings: []
  };
  const urls = new Set<string>(); const visited = new Set<string>(); let files = 0;
  async function visit(xml: string, source: string, depth: number): Promise<void> {
    if (depth > 20 || ++files > 1000) throw new Error('Sitemap index nesting or file limit exceeded. Inventory was not saved.');
    const doc = parse(xml);
    inventory.sitemaps.push(source);
    if (doc.sitemapindex) {
      const children = list(doc.sitemapindex.sitemap);
      if (children.length > 50_000) throw new Error('A sitemap index may contain at most 50,000 sitemap entries.');
      for (const child of children) {
        if (typeof child?.loc !== 'string' || !child.loc.trim()) throw new Error('A child sitemap has no valid loc URL.');
        const childUrl = (await assertSafeUrl(child.loc.trim())).href;
        if (visited.has(childUrl)) { inventory.warnings.push(`Repeated or cyclic sitemap read once: ${childUrl}`); continue; }
        visited.add(childUrl);
        const loaded = await safeFetch(childUrl);
        await visit(decode(loaded.bytes), loaded.finalUrl, depth + 1);
      }
    } else if (doc.urlset) {
      const entries = list(doc.urlset.url);
      if (entries.length > 50_000) throw new Error('A sitemap may contain at most 50,000 URL entries.');
      for (const entry of entries) {
        const raw = typeof entry?.loc === 'string' ? entry.loc.trim() : '';
        try {
          if (!raw) throw new Error('Missing URL loc.');
          const url = (await assertSafeUrl(raw)).href;
          if (urls.has(url)) inventory.duplicatesCount++; else urls.add(url);
        } catch (error) { inventory.rejected.push({ url: raw, reason: (error as Error).message }); }
      }
    } else throw new Error('Expected a sitemap urlset or sitemapindex root element.');
  }
  if (input.url) {
    const url = (await assertSafeUrl(input.url.trim())).href;
    visited.add(url);
    const loaded = await safeFetch(url);
    await visit(decode(loaded.bytes), loaded.finalUrl, 0);
  } else {
    const bytes = input.base64 !== undefined ? Buffer.from(input.base64, 'base64') : Buffer.from(input.xml!, 'utf8');
    await visit(decode(bytes), inventory.source, 0);
  }
  inventory.urls = [...urls]; inventory.urlCount = urls.size;
  if (!urls.size) throw new Error('No eligible public HTTP/HTTPS URLs were found in this sitemap.');
  if (inventory.rejected.length) inventory.warnings.push(`${inventory.rejected.length} invalid or unsafe entries were excluded and recorded.`);
  return inventory;
}
