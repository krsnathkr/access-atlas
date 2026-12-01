import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { PageAuditor } from '../server/scanner.js';
import { startFixtureServer,type FixtureServer } from './fixtures.js';
import { DEFAULT_CONFIG } from '../shared/types.js';
import type { Device,PageCheck } from '../shared/types.js';
let fixtures:FixtureServer;const auditor=new PageAuditor();const previous=process.env.ALLOW_LOCAL_TESTS;
const config={...structuredClone(DEFAULT_CONFIG),settleMs:650,navigationTimeoutMs:4000,auditTimeoutMs:12000};
before(async()=>{process.env.ALLOW_LOCAL_TESTS='1';fixtures=await startFixtureServer();});
after(async()=>{await auditor.close();await fixtures.close();if(previous===undefined)delete process.env.ALLOW_LOCAL_TESTS;else process.env.ALLOW_LOCAL_TESTS=previous;});
function check(route:string,device:Device='desktop'):PageCheck{return {id:'check',scanId:'fixture',url:fixtures.baseUrl+route,device,status:'running',attempts:1,warnings:[],violationCount:0,reviewCount:0};}
test('real axe scan retains exact elements and separates best practices for desktop and mobile',async()=>{
  for(const device of ['desktop','mobile'] as const){
    const result=await auditor.audit(check('/pages/bad',device),config);
    assert.ok(['completed','partial'].includes(result.status),JSON.stringify(result));
    assert.ok(result.findings.some(f=>f.ruleId==='image-alt'&&f.kind==='violation'&&f.html.includes('<img')));
    assert.ok(result.findings.some(f=>f.ruleId==='label'));
    const wcag=result.findings.find(f=>f.ruleId==='image-alt')!;assert.ok(wcag.wcag.includes('1.1.1'));
    assert.equal(wcag.category,'wcag');assert.ok(wcag.selector);assert.ok(wcag.guidance);
    assert.ok(result.findings.some(f=>f.category==='best-practice'));assert.ok(result.raw);
  }
});
test('redirects retain requested identity and final page URL',async()=>{
  const result=await auditor.audit(check('/pages/redirect'),config);assert.equal(result.finalUrl,fixtures.baseUrl+'/pages/good');assert.equal(result.httpStatus,200);
});
test('nonHTML, HTTP404 and rate limits never become successful clean scans',async()=>{
  const pdf=await auditor.audit(check('/pages/document.pdf'),config);assert.equal(pdf.status,'skipped');assert.match(pdf.error||'',/Non-HTML|download/);
  const missing=await auditor.audit(check('/pages/not-found'),config);assert.equal(missing.status,'skipped');assert.equal(missing.httpStatus,404);
  const limited=await auditor.audit(check('/pages/rate-limited'),config);assert.equal(limited.status,'failed');assert.equal(limited.transient,true);assert.equal(limited.httpStatus,429);
});
test('follows navigation from HTML 404 responses and preserves a genuine final 404', async () => {
  const original = check('/pages/not-found-redirect');
  const legacy = await auditor.audit(original, { ...config, policyVersion: '8' });
  assert.equal(legacy.status, 'skipped');
  assert.equal(legacy.httpStatus, 404);

  for (const route of ['/pages/not-found-redirect', '/pages/not-found-redirect?immediate']) {
    const recovered = await auditor.audit(check(route), config);
    assert.equal(recovered.status, 'completed', JSON.stringify(recovered.warnings));
    assert.equal(recovered.httpStatus, 200);
    assert.equal(recovered.finalUrl, `${fixtures.baseUrl}/pages/lazy-frame-content`);
    assert.ok(recovered.findings.some(finding => finding.ruleId === 'button-name'));
  }

  const policy9 = await auditor.audit(original, { ...config, policyVersion: '9' });
  assert.equal(policy9.status, 'completed', JSON.stringify(policy9.warnings));
  assert.equal(policy9.httpStatus, 200);

  const missing = await auditor.audit(check('/pages/not-found'), config);
  assert.equal(missing.status, 'skipped');
  assert.equal(missing.httpStatus, 404);
  assert.equal(missing.title, undefined);
  assert.equal(missing.transient, false);
  assert.deepEqual(missing.findings, []);
  const temporary = await auditor.audit(check('/pages/not-found-retry'), config);
  assert.equal(temporary.status, 'skipped');
  assert.equal(temporary.httpStatus, 404);
  assert.equal(temporary.retryAfterMs, 1000);
  assert.equal(temporary.transient, true);
});
test('reachable iframe findings retain nested frame selectors',async()=>{
  const result=await auditor.audit(check('/pages/iframe'),config);assert.ok(result.findings.some(f=>f.ruleId==='image-alt'&&f.frame.length>0),JSON.stringify(result.findings));
});
test('Vimeo embeds are excluded while the host page still yields accessibility findings', async () => {
  const scenarios = [
    { route: '/pages/vimeo-frame', device: 'desktop' },
    { route: '/pages/vimeo-frame', device: 'mobile' },
    { route: '/pages/vimeo-frame?lazy=1', device: 'mobile' },
  ] as const;
  for (const { route, device } of scenarios) {
    const result = await auditor.audit(check(route, device), config);
    assert.equal(result.status, 'completed', JSON.stringify(result.warnings));
    assert.equal(result.httpStatus, 200);
    assert.ok(result.warnings.includes('Vimeo content excluded by scan policy: https://player.vimeo.com/video/123'), JSON.stringify(result.warnings));
    assert.ok(result.findings.some(finding => finding.ruleId === 'button-name' && finding.kind === 'violation'));
    assert.ok(result.findings.every(finding => finding.frame.length === 0), JSON.stringify(result.findings));
    assert.ok(result.raw);
  }
});
test('direct Vimeo URLs are skipped before navigation', async () => {
  for (const url of ['https://vimeo.com/123', 'https://player.vimeo.com/video/123']) {
    const result = await auditor.audit({ ...check('/pages/good'), url }, config);
    assert.equal(result.status, 'skipped');
    assert.equal(result.error, 'Vimeo URL excluded by scan policy.');
    assert.equal(result.httpStatus, undefined);
    assert.deepEqual(result.findings, []);
    assert.equal(result.raw, undefined);
  }
});
test('a top-level redirect to Vimeo is skipped and retains the Vimeo destination', async () => {
  const result = await auditor.audit(check('/pages/redirect-to-vimeo'), config);
  assert.equal(result.status, 'skipped');
  assert.equal(result.error, 'Vimeo URL excluded by scan policy.');
  assert.equal(result.finalUrl, 'https://player.vimeo.com/video/123');
  assert.deepEqual(result.findings, []);
  assert.equal(result.raw, undefined);
});
test('a failed tracking beacon is reported without creating a rendering gap', async () => {
  const result = await auditor.audit(check('/pages/beacon-failure'), config);
  assert.equal(result.status, 'completed', JSON.stringify(result.warnings));
  assert.match(result.warnings.join('\n'), /Background request failures: .*\/missing-beacon \(HTTP 404\)/);
  const legacy = await auditor.audit(check('/pages/beacon-failure'), { ...config, policyVersion: '1' });
  assert.equal(legacy.status, 'partial');
  assert.deepEqual(result.findings, legacy.findings);
});
test('offscreen native lazy iframes are audited and failed visible frames remain partial', async () => {
  const recovered = await auditor.audit(check('/pages/lazy-frame', 'mobile'), config);
  assert.equal(recovered.status, 'completed', JSON.stringify(recovered.warnings));
  assert.ok(recovered.findings.some(f => f.ruleId === 'button-name' && f.frame.length > 0), JSON.stringify(recovered.findings));
  const unavailable = await auditor.audit(check('/pages/missing-frame'), config);
  assert.equal(unavailable.status, 'partial');
  assert.match(unavailable.warnings.join('\n'), /\/pages\/not-found \(HTTP 404\)/);
});
test('waits for a visible frame to become ready and retains its findings', async () => {
  const result = await auditor.audit(check('/pages/slow-frame'), { ...config, settleMs: 300 });
  assert.equal(result.status, 'completed', JSON.stringify(result.warnings));
  assert.ok(result.findings.some(finding => finding.ruleId === 'button-name' && finding.selector.includes('#delayed-button') && finding.frame.length > 0));
});
test('settle window includes content inserted after initial DOM readiness',async()=>{
  const result=await auditor.audit(check('/pages/dynamic'),config);assert.ok(['completed','partial'].includes(result.status));assert.match(JSON.stringify(result.raw),/Late button/);
});
test('unsafe navigation is rejected and abort releases the browser context',async()=>{
  const blocked=await auditor.audit({...check('/pages/good'),url:'http://169.254.169.254/latest/meta-data'},config);assert.equal(blocked.status,'failed');assert.match(blocked.error||'',/Private|reserved/);
  const controller=new AbortController();controller.abort();const cancelled=await auditor.audit(check('/pages/good'),config,controller.signal);assert.equal(cancelled.status,'failed');assert.match(cancelled.error||'',/cancel/);
});
test('a temporary HTTPS connection failure is eligible for a retry', async () => {
  const unavailable = await startFixtureServer();
  await unavailable.close();
  const url = unavailable.baseUrl.replace('http:', 'https:');
  const result = await auditor.audit({ ...check('/pages/good'), url }, config);
  assert.equal(result.status, 'failed');
  assert.match(result.error ?? '', /net::ERR_(?:EMPTY_RESPONSE|TUNNEL_CONNECTION_FAILED)/);
  assert.equal(result.transient, true);
});
test('a proxy safety denial does not retry even when Chrome reports a tunnel failure', async () => {
  const result = await auditor.audit(check('/pages/redirect-to-reserved'), config);
  assert.equal(result.status, 'failed');
  assert.match(result.error ?? '', /net::ERR_TUNNEL_CONNECTION_FAILED/);
  assert.match(result.warnings.join('\n'), /Network destinations excluded by safety policy: 192\.0\.2\.1/);
  assert.equal(result.transient, undefined);
});
test('a proxy DNS error retries without being reported as a safety denial', async () => {
  let dnsAvailable = false;
  const dnsAuditor = new PageAuditor(async () => {
    if (!dnsAvailable) throw Object.assign(new Error('Fixture DNS failure'), { code: 'ENOTFOUND' });
    return [{ address: '127.0.0.1', family: 4 }];
  });
  const httpCheck = check('/pages/lazy-frame-content');
  httpCheck.url = httpCheck.url.replace('127.0.0.1', 'localhost');
  try {
    for (const url of [httpCheck.url.replace('http:', 'https:'), httpCheck.url]) {
      const result = await dnsAuditor.audit({ ...httpCheck, url }, config);
      assert.equal(result.status, 'failed', JSON.stringify(result));
      assert.equal(result.transient, true);
      assert.match(result.warnings.join('\n'), /DNS lookup failed for localhost \(ENOTFOUND\)/);
      assert.doesNotMatch(result.warnings.join('\n'), /safety policy/);
    }
    dnsAvailable = true;
    const recovered = await dnsAuditor.audit(httpCheck, config);
    assert.equal(recovered.status, 'completed', JSON.stringify(recovered.warnings));
  } finally {
    await dnsAuditor.close();
  }
});
test('a failed Snapchat cookie-match request is background only for a hidden embedded frame', async () => {
  const dnsAuditor = new PageAuditor(async () => {
    throw Object.assign(new Error('Fixture DNS failure'), { code: 'ENOTFOUND' });
  });
  try {
    const target = check('/pages/snap-cookie-match');
    const current = await dnsAuditor.audit(target, config);
    assert.equal(current.status, 'completed', JSON.stringify(current.warnings));
    assert.match(current.warnings.join('\n'), /Background request failures: https:\/\/tr\.snapchat\.com\/cm\/i/);
    assert.match(current.warnings.join('\n'), /DNS lookup failed for tr\.snapchat\.com \(ENOTFOUND\)/);
    assert.ok(current.findings.some(finding => finding.ruleId === 'button-name'));

    const historical = await dnsAuditor.audit(target, { ...config, policyVersion: '7' });
    assert.equal(historical.status, 'partial', JSON.stringify(historical.warnings));

    const visible = await dnsAuditor.audit(check('/pages/snap-cookie-match?visible'), config);
    assert.equal(visible.status, 'partial', JSON.stringify(visible.warnings));
    assert.match(visible.warnings.join('\n'), /resource request\(s\) failed while rendering: https:\/\/tr\.snapchat\.com\/cm\/i/);

    for (const [variant, path] of [['partner', 's'], ['partner-cookie', 'p']] as const) {
      const route = '/pages/snap-cookie-match?' + variant;
      const endpoint = 'https://tr.snapchat.com/cm/' + path;
      const partner = check(route);
      const hiddenPartner = await dnsAuditor.audit(partner, config);
      assert.equal(hiddenPartner.status, 'completed', JSON.stringify(hiddenPartner.warnings));
      assert.ok(hiddenPartner.warnings.some(warning => warning.startsWith(`Background request failures: ${endpoint} (`)));
      assert.doesNotMatch(hiddenPartner.warnings.join('\n'), /u_scsid=|pcid=/);

      const previousPartner = await dnsAuditor.audit(partner, { ...config, policyVersion: '9' });
      const visiblePartner = await dnsAuditor.audit(check(route + '&visible'), config);
      for (const outcome of [previousPartner, visiblePartner]) {
        assert.equal(outcome.status, 'partial', JSON.stringify(outcome.warnings));
        assert.ok(outcome.warnings.some(warning => warning.includes(`failed while rendering: ${endpoint}?`)));
      }
    }
  } finally {
    await dnsAuditor.close();
  }
});
test('a failed Snapchat page-view pixel retains its warning without reducing rendered coverage', async () => {
  const dnsAuditor = new PageAuditor(async () => {
    throw Object.assign(new Error('Fixture DNS failure'), { code: 'ENOTFOUND' });
  });
  try {
    const target = check('/pages/snap-page-view');
    const current = await dnsAuditor.audit(target, config);
    assert.equal(current.status, 'completed', JSON.stringify(current.warnings));
    assert.match(current.warnings.join('\n'), /Background request failures: https:\/\/tr\.snapchat\.com\/p \(/);
    assert.doesNotMatch(current.warnings.join('\n'), /pid=|ev=PAGE_VIEW/);
    assert.ok(current.findings.some(finding => finding.ruleId === 'button-name'));

    const previous = await dnsAuditor.audit(target, { ...config, policyVersion: '9' });
    const document = await dnsAuditor.audit(check('/pages/snap-page-view?document'), config);
    const duplicate = await dnsAuditor.audit(check('/pages/snap-page-view?duplicate'), config);
    for (const outcome of [previous, document, duplicate]) {
      assert.equal(outcome.status, 'partial', JSON.stringify(outcome.warnings));
      assert.match(outcome.warnings.join('\n'), /resource request\(s\) failed while rendering: https:\/\/tr\.snapchat\.com\/p\?/);
    }
  } finally {
    await dnsAuditor.close();
  }
});
test('a failed Google Analytics page-view event remains a warning after an otherwise complete audit', async () => {
  const dnsAuditor = new PageAuditor(async () => {
    throw Object.assign(new Error('Fixture DNS failure'), { code: 'ENOTFOUND' });
  });
  try {
    const current = await dnsAuditor.audit(check('/pages/google-page-view'), config);
    assert.equal(current.status, 'completed', JSON.stringify(current.warnings));
    assert.match(current.warnings.join('\n'), /Background request failures: https:\/\/analytics\.google\.com\/g\/collect \(/);
    assert.doesNotMatch(current.warnings.join('\n'), /tid=|en=page_view/);
    assert.ok(current.findings.some(finding => finding.ruleId === 'button-name'));

    const unknown = await dnsAuditor.audit(check('/pages/google-page-view?unknown'), config);
    assert.equal(unknown.status, 'partial', JSON.stringify(unknown.warnings));
    assert.match(unknown.warnings.join('\n'), /resource request\(s\) failed while rendering: https:\/\/analytics\.google\.com\/g\/collect\?/);
  } finally {
    await dnsAuditor.close();
  }
});
test('an axe execution deadline is a transient failure eligible for the configured retry',async()=>{
  const result=await auditor.audit(check('/pages/good'),{...config,settleMs:0,auditTimeoutMs:1});
  assert.equal(result.status,'failed');assert.match(result.error||'',/axe audit exceeded/);assert.equal(result.transient,true);
});
test('axe media preload keeps the same rules without repeating cross-origin stylesheet requests', async () => {
  const target = check('/pages/heading-style');
  const before = await auditor.audit(target, { ...config, policyVersion: '5' });
  const after = await auditor.audit(target, config);
  assert.equal(before.status, 'partial');
  assert.match(before.warnings.join('\n'), /fixture\.css/);
  assert.equal(after.status, 'completed', JSON.stringify(after.warnings));
  const ruleIds = (outcome: typeof after) => {
    const raw = outcome.raw as Record<string, { id: string }[]>;
    return ['passes', 'violations', 'incomplete', 'inapplicable'].flatMap(key => raw[key].map(rule => rule.id)).sort();
  };
  assert.deepEqual(ruleIds(after), ruleIds(before));
  assert.ok(ruleIds(after).includes('no-autoplay-audio'));
  assert.ok(!ruleIds(after).includes('css-orientation-lock'));
  assert.ok(after.findings.some(finding => finding.ruleId === 'button-name'));

  const broken = await auditor.audit(check('/pages/heading-style?broken=1&appRequest=1'), config);
  assert.equal(broken.status, 'partial');
  assert.match(broken.warnings.join('\n'), /missing\.css \(HTTP 404\)/);
  assert.match(broken.warnings.join('\n'), /needed-content\.json \(HTTP 404\)/);
});
test('records a server access challenge with its HTTP status and no interstitial findings', async () => {
  const blocked = await auditor.audit(check('/pages/access-challenge'), config);
  assert.equal(blocked.status, 'skipped');
  assert.equal(blocked.httpStatus, 403);
  assert.match(blocked.error ?? '', /Cloudflare access challenge/);
  assert.deepEqual(blocked.findings, []);
});
test('scans the loaded SVG object, retains its findings, and previews the saved inner target', async () => {
  const target = check('/pages/svg-object');
  const old = await auditor.audit(target, { ...config, policyVersion: '6' });
  assert.equal(old.status, 'partial');
  const result = await auditor.audit(target, config);
  assert.equal(result.status, 'completed', JSON.stringify(result.warnings));
  const raw = result.raw as { embeddedDocuments: { url: string; ownerPath: string[] }[] };
  assert.deepEqual(raw.embeddedDocuments, [{ url: fixtures.baseUrl + '/fixtures/badge.svg', ownerPath: ['#badge'] }]);
  const finding = result.findings.find(item => item.ruleId === 'link-name' && item.selector.includes('#unnamed-svg-link'));
  assert.ok(finding, JSON.stringify(result.findings));
  assert.deepEqual(finding.frame, ['#badge']);
  const directory = await mkdtemp(path.join(tmpdir(), 'atlas-svg-preview-'));
  try {
    const rawPath = 'audit.json.gz';
    await writeFile(path.join(directory, rawPath), gzipSync(JSON.stringify(result.raw)));
    const preview = await auditor.previewFinding({ ...target, rawPath, finalUrl: result.finalUrl }, config, finding, directory);
    assert.equal(preview.status, 'ready', preview.message ?? 'SVG preview is unavailable');
    assert.ok(preview.target?.height);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
