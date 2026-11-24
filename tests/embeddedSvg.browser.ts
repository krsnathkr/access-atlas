import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { auditEmbeddedSvgObject } from '../server/embeddedSvg.js';

const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/badge.svg') {
    response.writeHead(200, { 'content-type': 'image/svg+xml' });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="130"><a id="unnamed-link" href="/verify"><rect width="100" height="100" fill="#000"/></a><a id="named-link" href="/verify"><text x="10" y="120">Verify badge</text></a></svg>');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  if (url.pathname === '/nested') {
    const mode = url.searchParams.has('closed') ? 'closed' : 'open';
    response.end(`<!doctype html><div id="badge-host"></div><script>
      document.getElementById('badge-host').attachShadow({ mode: '${mode}' }).innerHTML =
        '<object id="badge-object" data="/badge.svg?placement=object" type="image/svg+xml" aria-label="Badge"></object>';
    </script>`);
    return;
  }
  const child = url.searchParams.has('closed') ? '/nested?closed=1' : '/nested';
  response.end(`<!doctype html><iframe id="badge-wrapper" title="Badge wrapper" src="${child}"></iframe>
    <iframe id="direct-svg" title="Another badge" src="/badge.svg?placement=iframe"></iframe>`);
});

let browser: Browser;
let baseUrl: string;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

function svgFrame(page: Page, placement: 'object' | 'iframe' = 'object') {
  const frame = page.frames().find(item => item.url() === baseUrl + '/badge.svg?placement=' + placement);
  assert.ok(frame, 'The SVG must already have loaded in the browser.');
  return frame;
}

test('audits the original SVG object and preserves unique nested and shadow targets', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(baseUrl);
    const frame = svgFrame(page);
    const audit = await auditEmbeddedSvgObject(frame, tags, 3000);
    assert.equal(audit.status, 'audited', JSON.stringify(audit));
    const owner = ['#badge-wrapper', ['#badge-host', '#badge-object']];
    assert.deepEqual(audit.ownerPath, owner);
    assert.equal(audit.url, frame.url());
    assert.equal(audit.results.url, frame.url());
    assert.deepEqual(audit.results.toolOptions.preload, { assets: ['media'] });
    const link = audit.results.violations.find(rule => rule.id === 'link-name');
    assert.ok(link);
    assert.deepEqual(link.nodes.map(node => node.target), [[...owner, '#unnamed-link']]);
    const namedLink = audit.results.passes.find(rule => rule.id === 'link-name');
    assert.ok(namedLink?.nodes.some(node => JSON.stringify(node.target) === JSON.stringify([...owner, '#named-link'])));
    assert.equal(await frame.evaluate(() => document.contentType), 'image/svg+xml');
    assert.equal(await frame.evaluate(() => !!document.body), false);
  } finally {
    await context.close();
  }
});

test('requires an available object path and time budget before reporting an audit', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(baseUrl + '/?closed=1');
    const closed = await auditEmbeddedSvgObject(svgFrame(page), tags, 3000);
    assert.equal(closed.status, 'unavailable');
    assert.match(closed.reason, /shadow root/);
    const iframe = await auditEmbeddedSvgObject(svgFrame(page, 'iframe'), tags, 3000);
    assert.equal(iframe.status, 'unavailable');
    assert.match(iframe.reason, /object element/);
    const expired = await auditEmbeddedSvgObject(svgFrame(page), tags, 0);
    assert.equal(expired.status, 'unavailable');
    assert.match(expired.reason, /time limit/);
  } finally {
    await context.close();
  }
});
