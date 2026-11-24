import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPageFolders, findPageFolder, pageFolderBreadcrumbs } from '../src/pageFolders.js';
import type { PageCheck } from '../shared/types.js';
function check(url: string, device: PageCheck['device'] = 'desktop'): PageCheck {
  return { id: `${url}-${device}`, scanId: 'scan', url, device, status: 'completed', attempts: 1, warnings: [], violationCount: 0, reviewCount: 0 };
}
test('groups devices by requested URL and retains query variants', () => {
  const url = 'https://example.edu/news/article.html';
  const input = [check(url, 'mobile'), check(`${url}?year=2026`), check(url)];
  const root = buildPageFolders(input);
  const news = findPageFolder(root, 'https://example.edu/news')!;
  assert.deepEqual(news.pages.map(page => page.label), ['article.html', 'article.html?year=2026']);
  assert.deepEqual(news.pages[0].checks.map(row => row.device), ['desktop', 'mobile']);
  assert.equal(root.pageCount, 2); assert.equal(root.checkCount, 3);
  assert.equal(input[0].device, 'mobile');
});
test('uses index for roots, trailing slashes and extensionless ancestors', () => {
  const root = buildPageFolders(['/about/team', '/about', '/', '/admissions/', '/degree'].map(path => check(`https://example.edu${path}`)));
  const origin = root.folders[0];
  assert.deepEqual(origin.pages.map(page => page.label), ['degree', 'index']);
  assert.deepEqual(origin.folders.map(child => child.label), ['about', 'admissions']);
  assert.deepEqual(origin.folders[0].pages.map(page => page.label), ['index', 'team']);
  assert.equal(origin.folders[1].pages[0].label, 'index');
  assert.deepEqual(pageFolderBreadcrumbs(root, origin.folders[0].id).map(item => item.label), ['All pages', 'https://example.edu', 'about']);
  assert.equal(findPageFolder(root, 'missing'), undefined);
});
test('keeps origins separate and safely labels encoded or malformed URLs', () => {
  const root = buildPageFolders(['https://b.edu/x', 'https://a.edu/a%20b/%E0%A4.html', 'https://a.edu/a%2Fb', 'invalid'].map(url => check(url)));
  assert.deepEqual(root.folders.map(child => child.label), ['https://a.edu', 'https://b.edu']);
  assert.equal(root.folders[0].folders[0].label, 'a b');
  assert.equal(root.folders[0].folders[0].pages[0].label, '%E0%A4.html');
  assert.equal(root.folders[0].pages[0].label, 'a/b');
  assert.equal(root.pages[0].label, 'invalid');
  assert.equal(root.pageCount, 4);
});
test('sorts deterministically independent of check arrival order', () => {
  const rows = ['https://example.edu/z', 'https://example.edu/folder/page10', 'https://example.edu/folder/page2'].map(url => check(url));
  assert.deepEqual(buildPageFolders(rows), buildPageFolders([...rows].reverse()));
  assert.deepEqual(findPageFolder(buildPageFolders(rows), 'https://example.edu/folder')!.pages.map(page => page.label), ['page2', 'page10']);
  assert.deepEqual(buildPageFolders([]), { id: 'root', label: 'All pages', path: '', folders: [], pages: [], pageCount: 0, checkCount: 0 });
});
