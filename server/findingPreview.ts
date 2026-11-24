import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Page, ElementHandle, Frame, Locator } from 'playwright';
import type { FindingDraft, PageCheck } from '../shared/types.js';

export interface FindingPreviewCapture {
  status: 'ready' | 'page-level' | 'hidden' | 'missing' | 'ambiguous' | 'unsupported' | 'failed';
  message?: string; finalUrl?: string; capturedAt?: string;
  image?: { base64: string; mimeType: 'image/png'; width: number; height: number };
  target?: { x: number; y: number; width: number; height: number };
}
type Target = (string | string[])[];
const serialized = (target: Target) => target.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' → ');

async function findEmbeddedObjectFrame(frame: Frame, owner: ElementHandle): Promise<Frame | null> {
  if (!await owner.evaluate(node => node instanceof HTMLObjectElement)) return null;
  for (const child of frame.childFrames()) {
    const element = await child.frameElement().catch(() => null);
    if (!element) continue;
    try {
      if (await owner.evaluate((node, candidate) => node === candidate, element).catch(() => false)) return child;
    } finally { await element.dispose(); }
  }
  return null;
}

/** Preserve axe's frame boundaries and shadow selector arrays; never infer boundaries from flattened text. */
export async function recoverFindingTarget(check: PageCheck, finding: FindingDraft, dataDir: string): Promise<{ target?: Target; status?: FindingPreviewCapture['status']; message?: string }> {
  if (check.rawPath) {
    const root = path.resolve(dataDir);
    const filename = path.resolve(root, check.rawPath);
    if (!filename.startsWith(root + path.sep)) return { status: 'unsupported', message: 'The saved evidence path is outside the scan data directory.' };
    let raw: unknown;
    try { raw = JSON.parse(gunzipSync(await readFile(filename), { maxOutputLength: 128 * 1024 * 1024 }).toString()); }
    catch { /* Older records can lack raw evidence; only a simple top-level selector is safe then. */ }
    if (raw) {
      const results = (raw as Record<string, unknown>)[finding.kind === 'violation' ? 'violations' : 'incomplete'];
      if (!Array.isArray(results)) return { status: 'unsupported', message: 'The saved axe evidence has an unsupported structure.' };
      const matches: Target[] = [];
      for (const rule of results) {
        if (rule?.id !== finding.ruleId || !Array.isArray(rule.nodes)) continue;
        for (const node of rule.nodes) {
          const target = node.target;
          if (!Array.isArray(target) || !target.every(part => typeof part === 'string' || (Array.isArray(part) && part.every(value => typeof value === 'string')))) continue;
          if (node.html === finding.html && serialized(target) === finding.selector) matches.push(target);
        }
      }
      if (matches.length === 1) return { target: matches[0] };
      return { status: matches.length ? 'ambiguous' : 'missing', message: matches.length ? 'Multiple saved axe nodes match this finding.' : 'The finding could not be matched to its saved axe evidence.' };
    }
  }
  if (finding.frame.length || !finding.selector || finding.selector.includes(' → ') || finding.selector.trim().startsWith('[') && finding.selector.includes('"')) return { status: 'unsupported', message: 'Structured frame or shadow evidence is unavailable for this older finding.' };
  return { target: [finding.selector] };
}

export async function captureFinding(page: Page, check: PageCheck, finding: FindingDraft, dataDir: string): Promise<FindingPreviewCapture> {
  const finalUrl = page.url();
  const savedUrl = check.finalUrl || check.url;
  const normalize = (url: string) => { const value = new URL(url); value.hash = ''; return value.href; };
  if (normalize(finalUrl) !== normalize(savedUrl)) return { status: 'missing', finalUrl, message: 'The current page redirects to a different URL than the saved check.' };
  const pageContext = async (): Promise<FindingPreviewCapture> => {
    const viewport = page.viewportSize();
    if (!viewport) return { status: 'failed', finalUrl, message: 'The preview viewport is unavailable.' };
    const buffer = await page.screenshot({ type: 'png', scale: 'css', fullPage: false, timeout: 5000, animations: 'disabled' });
    if (page.url() !== finalUrl) return { status: 'missing', finalUrl: page.url(), message: 'The page navigated during preview capture.' };
    return { status: 'page-level', finalUrl, message: 'This finding applies to the document as a whole.', capturedAt: new Date().toISOString(), image: { base64: buffer.toString('base64'), mimeType: 'image/png', ...viewport } };
  };
  const recovered = await recoverFindingTarget(check, finding, dataDir);
  if (!recovered.target) return { status: recovered.status ?? 'unsupported', message: recovered.message, finalUrl };
  const target = recovered.target;
  if (!target.length || target.length === 1 && typeof target[0] === 'string' && ['html', 'body', ':root'].includes(target[0].trim().toLowerCase())) return await pageContext();
  let frame: Frame = page.mainFrame();
  let element: Locator | undefined;
  try {
    for (let index = 0; index < target.length; index++) {
      const part = target[index];
      const selectors = typeof part === 'string' ? [part] : part;
      if (!selectors.length || selectors.some(selector => !selector || selector.includes('>>') || /^(?:xpath|text|id|data-testid)=/.test(selector))) return { status: 'unsupported', finalUrl, message: 'The saved target uses an unsupported selector.' };
      // css:light enforces each explicit shadow boundary instead of piercing arbitrary roots.
      element = frame.locator('css:light=' + selectors[0]);
      for (let shadow = 1; shadow < selectors.length; shadow++) {
        const count = await element.count();
        if (count !== 1) return { status: count ? 'ambiguous' : 'missing', finalUrl, message: 'A shadow host could not be uniquely located.' };
        if (!await element.evaluate(node => !!node.shadowRoot)) return { status: 'unsupported', finalUrl, message: 'The saved shadow root is unavailable.' };
        const host = await element.elementHandle();
        const child = element.locator('css=' + selectors[shadow]);
        try {
          const children = await child.count();
          if (children !== 1) return { status: children ? 'ambiguous' : 'missing', finalUrl, message: 'The shadow selector is not unique.' };
          if (!host || !await child.evaluate((node, parent) => node.getRootNode() instanceof ShadowRoot && (node.getRootNode() as ShadowRoot).host === parent, host)) return { status: 'unsupported', finalUrl, message: 'The current shadow boundaries differ from the saved target.' };
          element = child;
        } finally { await host?.dispose(); }
      }
      const count = await element.count();
      if (count !== 1) return { status: count ? 'ambiguous' : 'missing', finalUrl, message: count ? 'The saved selector matches multiple current elements.' : 'The saved element is absent from the current page.' };
      if (index < target.length - 1) {
        const handle = await element.elementHandle();
        if (!handle) return { status: 'unsupported', finalUrl, message: 'A saved frame is unavailable.' };
        let child: Frame | null;
        try {
          child = await handle.contentFrame() ?? await findEmbeddedObjectFrame(frame, handle);
        } finally { await handle.dispose(); }
        if (!child) return { status: 'unsupported', finalUrl, message: 'A saved frame is unavailable.' };
        frame = child;
      }
    }
    if (!element) return await pageContext();
    const matches = await element.evaluate((node, html) => {
      const template = document.implementation.createHTMLDocument().createElement('template');
      const wrapSvg = node.namespaceURI === 'http://www.w3.org/2000/svg' && node.localName !== 'svg';
      template.innerHTML = wrapSvg ? '<svg>' + html + '</svg>' : html;
      const root = template.content.firstElementChild;
      const saved = wrapSvg ? root?.firstElementChild : root;
      if (!saved || saved.localName !== node.localName || saved.namespaceURI !== node.namespaceURI || saved.id && saved.id !== node.id) return false;
      for (const attr of ['aria-label', 'name', 'for']) {
        if (saved.hasAttribute(attr) && saved.getAttribute(attr) !== node.getAttribute(attr)) return false;
      }
      if (/^H[1-6]$/.test(saved.tagName) || ['LABEL', 'BUTTON'].includes(saved.tagName)) {
        const savedText = (saved.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (savedText && savedText !== (node.textContent ?? '').replace(/\s+/g, ' ').trim()) return false;
      }
      return true;
    }, finding.html);
    if (!matches) return { status: 'missing', finalUrl, message: 'The current element no longer matches the saved element evidence.' };
    if (!await element.isVisible()) return { status: 'hidden', finalUrl, message: 'The current element is hidden.' };
    await element.scrollIntoViewIfNeeded({ timeout: 3000 });
    const box = await element.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) return { status: 'hidden', finalUrl, message: 'The current element has no visible bounds.' };
    const viewport = page.viewportSize();
    if (!viewport) return { status: 'failed', finalUrl, message: 'The preview viewport is unavailable.' };
    const x = Math.max(0, box.x), y = Math.max(0, box.y);
    const width = Math.min(viewport.width, box.x + box.width) - x;
    const height = Math.min(viewport.height, box.y + box.height) - y;
    if (width <= 0 || height <= 0) return { status: 'hidden', finalUrl, message: 'The element is outside the current viewport.' };
    const buffer = await page.screenshot({ type: 'png', scale: 'css', fullPage: false, timeout: 5000, animations: 'disabled' });
    if (page.url() !== finalUrl) return { status: 'missing', finalUrl: page.url(), message: 'The page navigated during preview capture.' };
    return { status: 'ready', finalUrl, capturedAt: new Date().toISOString(), image: { base64: buffer.toString('base64'), mimeType: 'image/png', ...viewport }, target: { x, y, width, height } };
  } catch (error) {
    return { status: error instanceof Error && /selector|Unexpected token|is not a valid/i.test(error.message) ? 'unsupported' : 'failed', finalUrl, message: 'The current element could not be safely located or captured.' };
  }
}
