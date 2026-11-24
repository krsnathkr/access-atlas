import type { PageCheck } from '../shared/types';

export interface PageFolderPage {
  id: string;
  url: string;
  label: string;
  checks: PageCheck[];
}
export interface PageFolder {
  id: string;
  label: string;
  /** URL of this directory; empty for the virtual root. */
  path: string;
  folders: PageFolder[];
  pages: PageFolderPage[];
  /** Recursive totals, including all descendant folders. */
  pageCount: number;
  checkCount: number;
}
const compare = (a: { label: string; id: string }, b: { label: string; id: string }) =>
  a.label.localeCompare(b.label, 'en', { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id, 'en');
function display(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}
function folder(id: string, label: string, path: string): PageFolder {
  return { id, label, path, folders: [], pages: [], pageCount: 0, checkCount: 0 };
}

/** Group original requested URLs, retaining query strings, fragments and every device check. */
export function buildPageFolders(checks: readonly PageCheck[]): PageFolder {
  const root = folder('root', 'All pages', '');
  const pages = new Map<string, PageFolderPage>();
  for (const check of checks) {
    let page = pages.get(check.url);
    if (!page) { page = { id: check.url, url: check.url, label: '', checks: [] }; pages.set(check.url, page); }
    page.checks.push(check);
  }
  const parsed = [...pages.values()].map(page => {
    try { return { page, url: new URL(page.url) }; } catch { return { page, url: null }; }
  });
  // Directory ancestry must be computed across the complete set before placing pages.
  const directories = new Set<string>();
  for (const { url } of parsed) {
    if (!url) continue;
    const segments = url.pathname.split('/').filter(Boolean);
    const count = url.pathname.endsWith('/') ? segments.length : segments.length - 1;
    for (let i = 1; i <= count; i++) directories.add(`${url.origin}/${segments.slice(0, i).join('/')}`);
  }
  const folders = new Map<string, PageFolder>();
  for (const { page, url } of parsed) {
    if (!url) { page.label = page.url; root.pages.push(page); continue; }
    let parent = folders.get(url.origin);
    if (!parent) { parent = folder(url.origin, url.origin, `${url.origin}/`); folders.set(url.origin, parent); root.folders.push(parent); }
    const segments = url.pathname.split('/').filter(Boolean);
    const last = segments.at(-1) ?? '';
    const isDirectory = !last || url.pathname.endsWith('/') || (!last.includes('.') && directories.has(`${url.origin}/${segments.join('/')}`));
    const directorySegments = isDirectory ? segments : segments.slice(0, -1);
    for (let i = 0; i < directorySegments.length; i++) {
      const id = `${url.origin}/${directorySegments.slice(0, i + 1).join('/')}`;
      let child = folders.get(id);
      if (!child) { child = folder(id, display(directorySegments[i]), `${id}/`); folders.set(id, child); parent.folders.push(child); }
      parent = child;
    }
    page.label = `${isDirectory ? 'index' : display(last)}${url.search}${url.hash}`;
    parent.pages.push(page);
  }
  function finish(node: PageFolder): void {
    node.folders.sort(compare); node.pages.sort(compare);
    for (const page of node.pages) page.checks.sort((a, b) => a.device.localeCompare(b.device) || a.id.localeCompare(b.id));
    node.folders.forEach(finish);
    node.pageCount = node.pages.length + node.folders.reduce((sum, child) => sum + child.pageCount, 0);
    node.checkCount = node.pages.reduce((sum, page) => sum + page.checks.length, 0) + node.folders.reduce((sum, child) => sum + child.checkCount, 0);
  }
  finish(root);
  return root;
}

export function pageFolderBreadcrumbs(root: PageFolder, id: string): PageFolder[] {
  if (root.id === id) return [root];
  for (const child of root.folders) {
    const trail = pageFolderBreadcrumbs(child, id);
    if (trail.length) return [root, ...trail];
  }
  return [];
}
export function findPageFolder(root: PageFolder, id: string): PageFolder | undefined {
  return pageFolderBreadcrumbs(root, id).at(-1);
}
