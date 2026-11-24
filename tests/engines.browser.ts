import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PageAuditor } from '../server/scanner.js';
import { DEFAULT_CONFIG, type Device, type PageCheck } from '../shared/types.js';

const auditor = new PageAuditor();
const previousLocalTests = process.env.ALLOW_LOCAL_TESTS;
const config = { ...structuredClone(DEFAULT_CONFIG), settleMs: 120, navigationTimeoutMs: 4000, auditTimeoutMs: 12000 };
const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
const document = (title: string, content: string) => `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><main><h1>Engine regression fixture</h1>${content}</main></body></html>`;
let baseUrl = '';
const server = http.createServer((request, response) => {
  if (request.url === '/slow') return; // Cancellation must close a navigation that never receives headers.
  if (request.url === '/private-redirect') {
    response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); response.end(); return;
  }
  response.setHeader('content-type', 'text/html');
  if (request.url === '/many') {
    response.end(document('Many missing alternatives', Array.from({ length: 17 }, (_, i) => `<img id="missing-${i}" src="${pixel}">`).join(''))); return;
  }
  if (request.url === '/uncertain-contrast') {
    response.end(document('Contrast needs review', '<p id="gradient" style="display:inline-block;font:16px sans-serif;color:#777;background-image:linear-gradient(90deg,#fff,#000)">Text over a gradient needs contrast review.</p>')); return;
  }
  if (request.url === '/session') {
    response.end(document('Session probe', `<script>document.title=innerWidth+':'+navigator.maxTouchPoints+':'+(localStorage.getItem('seen')||'fresh')+':'+(document.cookie.includes('seen=')?'cookie':'fresh'); localStorage.setItem('seen','yes');document.cookie='seen=yes';</script>`)); return;
  }
  if (request.url === '/challenge') {
    response.end(document('Just a moment...', '<form id="challenge-form"><p>Verifying your browser before continuing.</p></form>')); return;
  }
  if (request.url === '/normal-title') {
    response.end(document('Just a moment...', '<p>This is ordinary editorial content with a matching title.</p>')); return;
  }
  if (request.url === '/normal-captcha') {
    response.end(document('Admissions form', '<form id="challenge-form"><label for="answer">Human verification answer</label><input id="answer"></form>')); return;
  }
  response.writeHead(404); response.end('Fixture not found');
});

before(async () => {
  process.env.ALLOW_LOCAL_TESTS = '1';
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
});
after(async () => {
  await auditor.close();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (previousLocalTests === undefined) delete process.env.ALLOW_LOCAL_TESTS;
  else process.env.ALLOW_LOCAL_TESTS = previousLocalTests;
});
const check = (route: string, device: Device = 'desktop'): PageCheck => ({ id: route, scanId: 'engines', url: baseUrl + route, device,
  status: 'running', attempts: 1, warnings: [], violationCount: 0, reviewCount: 0 });

test('retains every failing node beyond ten and the intended WCAG/best-practice rule tags', async () => {
  const result = await auditor.audit(check('/many'), config);
  assert.equal(result.status, 'completed', result.error ?? 'Audit unexpectedly did not complete');
  const images = result.findings.filter(finding => finding.ruleId === 'image-alt' && finding.kind === 'violation');
  assert.equal(images.length, 17);
  assert.equal(new Set(images.map(finding => finding.selector)).size, 17);
  assert(images.every(finding => finding.wcag.includes('1.1.1') && finding.html.includes('<img')));
  const raw = result.raw as { violations: { id: string; nodes: unknown[] }[]; toolOptions: { runOnly: { type: string; values: string[] } } };
  assert.equal(raw.violations.find(rule => rule.id === 'image-alt')?.nodes.length, 17);
  assert.deepEqual(raw.toolOptions.runOnly, { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] });
});

test('retains uncertain contrast nodes as review findings rather than passing them', async () => {
  const result = await auditor.audit(check('/uncertain-contrast'), config);
  assert.equal(result.status, 'completed', result.error ?? 'Audit unexpectedly did not complete');
  const review = result.findings.find(finding => finding.ruleId === 'color-contrast' && finding.kind === 'review' && finding.selector === '#gradient');
  assert(review, JSON.stringify(result.findings));
  assert.equal(review.category, 'wcag');
  assert(review.wcag.includes('1.4.3'));
  const raw = result.raw as { incomplete: { id: string; nodes: { html: string }[] }[] };
  assert(raw.incomplete.find(rule => rule.id === 'color-contrast')?.nodes.some(node => node.html.includes('id="gradient"')));
});

test('a redirect to a private metadata destination is excluded before its content can be audited', async () => {
  const result = await auditor.audit(check('/private-redirect'), config);
  assert.equal(result.status, 'failed');
  assert.equal(result.findings.length, 0);
  assert.equal(result.raw, undefined);
  assert.match(`${result.error} ${result.warnings.join(' ')}`, /private|reserved|excluded/i);
  assert(result.durationMs < 4000, 'Private redirect must be rejected rather than waiting for a network timeout.');
});

test('cancellation closes an in-progress slow navigation and leaves the browser reusable', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 200);
  try {
    const result = await auditor.audit(check('/slow'), config, controller.signal);
    assert.equal(result.status, 'failed');
    assert.match(result.error ?? '', /cancelled/i);
    assert(result.durationMs < 3000, `Cancellation took ${result.durationMs} ms`);
    const next = await auditor.audit(check('/normal-title'), config);
    assert.equal(next.status, 'completed', next.error ?? 'Subsequent audit did not complete');
  } finally { clearTimeout(timer); }
});

test('each desktop/mobile audit gets a fresh session and real viewport/touch emulation', async () => {
  for (const device of ['desktop', 'mobile', 'mobile'] as const) {
    const result = await auditor.audit(check('/session', device), config);
    assert.equal(result.status, 'completed', result.error ?? 'Audit unexpectedly did not complete');
    assert.equal(result.title, device === 'desktop' ? '1440:0:fresh:fresh' : '390:1:fresh:fresh');
  }
});

test('access interstitials are skipped only when both exact title and challenge marker match', async () => {
  const challenge = await auditor.audit(check('/challenge'), config);
  assert.equal(challenge.httpStatus, 200);
  assert.equal(challenge.title, 'Just a moment...');
  assert.equal(challenge.status, 'skipped');
  assert.match(challenge.error ?? '', /access challenge.*not audited/i);
  assert.equal(challenge.findings.length, 0);
  assert.equal(challenge.raw, undefined);
  for (const route of ['/normal-title', '/normal-captcha']) {
    const normal = await auditor.audit(check(route), config);
    assert.equal(normal.status, 'completed', JSON.stringify(normal));
    assert(normal.raw);
  }
});
