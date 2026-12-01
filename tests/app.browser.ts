import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { spawn,type ChildProcess } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium,type Browser } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { startFixtureServer,type FixtureServer } from './fixtures.js';
import type { Finding, FindingGroup, FindingPreview, Scan } from '../shared/types.js';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const directory=mkdtempSync(path.join(tmpdir(),'atlas-app-'));
const base='http://127.0.0.1:4319';
let service:ChildProcess,site:FixtureServer,browser:Browser,scan:Scan,logs='';
async function api(route:string,body?:unknown,method='POST'):Promise<any>{const response=await fetch(base+'/api'+route,body===undefined?undefined:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw new Error(await response.text());return response.json();}
async function until(fn:()=>Promise<boolean>,timeout=20000){const end=Date.now()+timeout;while(!await fn()){if(Date.now()>end)throw new Error('Timed out waiting for app: '+logs);await delay(100);}}
async function startService(){
  service=spawn(process.execPath,['--import','tsx','server/index.ts','--production'],{cwd:root,env:{...process.env,PORT:'4319',DATA_DIR:directory,ALLOW_LOCAL_TESTS:'1'},stdio:['ignore','pipe','pipe']});
  for(const stream of [service.stdout,service.stderr])stream?.on('data',chunk=>{logs=(logs+String(chunk)).slice(-12000);});
  await until(async()=>{try{return (await api('/health')).ok;}catch{return false;}});
}
async function stopService(){if(service&&service.exitCode===null){const exited=once(service,'exit');service.kill('SIGTERM');await exited;}}
before(async()=>{site=await startFixtureServer();await startService();browser=await chromium.launch();});
after(async()=>{await browser?.close();await stopService();await site?.close();rmSync(directory,{recursive:true,force:true});});
test('HTTP API rejects cross-origin mutations, unsafe inventory inputs and unexpected hosts',async()=>{
  const cross=await fetch(base+'/api/scans',{method:'POST',headers:{Origin:'https://attacker.example','Content-Type':'application/json'},body:'{}'});assert.equal(cross.status,403);
  const unsafe=await fetch(base+'/api/inventories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:'file:///etc/passwd'})});assert.equal(unsafe.status,400);
  const hostStatus=await new Promise<number>((resolve,reject)=>{http.get(base+'/api/health',{headers:{Host:'attacker.example'}},res=>{res.resume();resolve(res.statusCode!);}).on('error',reject);});assert.equal(hostStatus,403);
});
test('full API flow previews inventory, pauses, resumes and accounts for every URL/device pair',async()=>{
  const inventory=await api('/inventories',{url:site.baseUrl+'/maps/site.xml'});assert.equal(inventory.urlCount,2);assert.equal(inventory.duplicatesCount,2);assert.equal(inventory.rejected.length,1);
  scan=await api('/scans',{inventoryId:inventory.id,name:'End-to-end fixture'});assert.equal(scan.checkCount,4);
  scan=await api(`/scans/${scan.id}/concurrency`,{concurrency:2},'PATCH');
  await api(`/scans/${scan.id}/start`,{});await api(`/scans/${scan.id}/pause`,{});await until(async()=>!(await api(`/scans/${scan.id}`)).counts.running);
  const paused=await api(`/scans/${scan.id}`);assert.equal(paused.status,'paused');assert.ok(paused.counts.pending>0);
  await api(`/scans/${scan.id}/resume`,{});await until(async()=>(await api(`/scans/${scan.id}`)).status==='completed');
  scan=await api(`/scans/${scan.id}`);assert.equal(scan.counts.pending+scan.counts.running,0);assert.equal(scan.counts.completed+scan.counts.partial+scan.counts.failed+scan.counts.skipped,4);assert.ok(scan.counts.violations>0);
});
test('all dashboard views, exact occurrences, and modal keyboard handling work in production',async()=>{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.getByRole('heading',{name:'Recent scans'}).waitFor();
  for(const name of ['New scan','Scan progress','Findings','Scan history','Reports']){
    await page.getByRole('button',{name,exact:true}).first().click();await page.waitForTimeout(350);
    const results=await new AxeBuilder({page}).analyze();assert.deepEqual(results.violations.map(r=>r.id),[],name);
  }
  assert.equal(await page.locator('.review-row').count(),0);
  assert.equal((await page.getByRole('button').allTextContents()).some(label=>label.includes('Reports & review')),false);
  assert.equal((await fetch(`${base}/api/scans/${scan.id}/review`)).status,404);
  assert.equal((await fetch(`${base}/api/scans/${scan.id}/review/keyboard`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'issue',notes:'test'})})).status,404);
  await page.getByRole('button',{name:'Findings',exact:true}).click();
  await page.locator('.finding-group').first().click();
  await page.locator('.affected-page-toggle').first().click();
  const occurrence=page.getByRole('button',{name:'Show on page',exact:true}).first();
  await occurrence.waitFor();
  assert.equal(await page.locator('.code-block:visible').count(),0);
  await page.getByRole('button',{name:'Scan progress',exact:true}).click();
  const openCheck = page.locator('.url-cell button').first();
  await openCheck.click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'detached'});
  assert.ok(await openCheck.evaluate(button => button === document.activeElement));
  await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Open navigation'}).click();await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);assert.deepEqual(errors,[]);await context.close();
});
test('visual findings show the saved desktop, mobile, framed, and page-level targets', { timeout: 70000 }, async () => {
  const url = `${site.baseUrl}/pages/preview`;
  const inventory = await api('/inventories', { xml: `<urlset><url><loc>${url}</loc></url></urlset>`, filename: 'preview.xml' });
  const draft: Scan = await api('/scans', { inventoryId: inventory.id, name: 'Visual findings fixture' });
  const route = `/scans/${draft.id}`;
  await api(`${route}/start`, {});
  await until(async () => (await api(route)).status === 'completed');
  const before = await api(`${route}/export.json`);
  const csvBefore = await (await fetch(`${base}/api${route}/export.csv`)).text();
  const groups: FindingGroup[] = await api(`${route}/groups?search=accessible+name`);
  const buttonGroup = groups.find(group => group.ruleId === 'button-name')!;
  const pages = await api(`${route}/groups/${buttonGroup.id}/pages`);
  assert.equal(pages.total, 1);
  assert.deepEqual(pages.items[0].devices, { desktop: 2, mobile: 2 });
  const findings: Finding[] = before.findings;
  const reviewTitle = 'Text contrast needs verification';
  const violationTitle = 'Text contrast is below the required minimum';
  for (const [title, kind] of [[reviewTitle, 'review'], [violationTitle, 'violation']] as const) {
    const matches: FindingGroup[] = await api(`${route}/groups?${new URLSearchParams({ search: title })}`);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].ruleId, 'color-contrast');
    assert.equal(matches[0].kind, kind);
  }
  const button = (device: Finding['device']) => findings.find(finding => finding.ruleId === 'button-name' && finding.device === device && finding.html.includes('id="preview-button"'))!;
  const previewPath = (finding: Finding) => `${route}/findings/${finding.id}/preview`;
  const preview = async (finding: Finding): Promise<FindingPreview> => api(previewPath(finding), {});

  const devices = ['desktop', 'mobile'] as const;
  const previewRequests = await Promise.all(devices.map(device => fetch(`${base}/api${previewPath(button(device))}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  })));
  assert.deepEqual(previewRequests.map(response => response.status).sort(), [200, 409]);
  const results = await Promise.all(previewRequests.map(response => response.json()));
  const winner = results.find(result => result.status === 'highlighted');
  assert.ok(winner?.image);
  const desktop = winner.image.width === 1440 ? winner : await preview(button('desktop'));
  const mobile = winner.image.width === 390 ? winner : await preview(button('mobile'));
  for (const [width, height, result] of [[1440, 900, desktop], [390, 844, mobile]] as const) {
    assert.equal(result.status, 'highlighted', result.message);
    assert.match(result.image!.dataUrl, /^data:image\/(png|jpeg);base64,/);
    assert.equal(result.image!.width, width);
    assert.equal(result.image!.height, height);
    assert.ok(result.highlight && result.highlight.y >= 0 && result.highlight.y + result.highlight.height <= height);
    assert.ok(result.scannedAt && result.capturedAt && result.capturedAt >= result.scannedAt);
  }
  const frame = findings.find(finding => finding.ruleId === 'button-name' && finding.device === 'desktop' && finding.html.includes('id="frame-button"'))!;
  assert.ok(frame.frame.length > 0);
  const framePreview = await preview(frame);
  assert.equal(framePreview.status, 'highlighted', framePreview.message);
  assert.ok(framePreview.highlight);
  const pageTitle = findings.find(finding => finding.ruleId === 'document-title' && finding.device === 'desktop')!;
  const pagePreview = await preview(pageTitle);
  assert.equal(pagePreview.status, 'page-level', pagePreview.message);
  assert.ok(pagePreview.image);
  assert.equal(pagePreview.highlight, undefined);

  try {
    for (const variant of ['missing', 'hidden', 'ambiguous'] as const) {
      site.setPreviewVariant(variant);
      const result = await preview(button('desktop'));
      assert.equal(result.status, variant, result.message);
      assert.equal(result.highlight, undefined);
    }
  } finally { site.setPreviewVariant('original'); }
  const missingId = await fetch(`${base}/api${route}/findings/missing-id/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(missingId.status, 404);
  const after = await api(`${route}/export.json`);
  assert.deepEqual({ ...after, exportedAt: before.exportedAt }, before);
  assert.equal(await (await fetch(`${base}/api${route}/export.csv`)).text(), csvBefore);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('button', { name: 'Findings', exact: true }).click();
    await page.getByLabel('Scan', { exact: true }).selectOption(draft.id);
    await page.getByRole('button', { name: /A button has no accessible name/ }).click();
    await page.locator('.affected-page-toggle').first().click();
    const show = page.getByRole('button', { name: 'Show on page', exact: true }).first();
    await show.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.locator('.visual-highlight').waitFor({ timeout: 15000 });
    assert.match(await dialog.getByRole('img').getAttribute('alt') || '', /outline/i);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.map(violation => violation.id), []);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.ok(await show.evaluate(button => button === document.activeElement));

    await page.getByRole('button', { name: 'All issue types', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(violationTitle) }).waitFor();
    await page.getByRole('button', { name: new RegExp(reviewTitle) }).click();
    await page.locator('.affected-page-toggle').first().click();
    await page.getByRole('button', { name: 'Show on page', exact: true }).first().click();
    await dialog.getByText(reviewTitle, { exact: true }).waitFor();
    await dialog.getByText('Needs review', { exact: true }).waitFor();
    await dialog.getByText(/background (?:color|image).*gradient/i).waitFor();
    assert.equal(await dialog.getByText(/Fix any of the following/).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  } finally { await context.close(); }
});
test('cancelled scans show processed checks and keep cancellations outside progress', async () => {
  const inventory = await api('/inventories', { url: site.baseUrl + '/maps/site.xml' });
  const draft = await api('/scans', { inventoryId: inventory.id, name: 'Cancelled scan fixture' });
  await api(`/scans/${draft.id}/concurrency`, { concurrency: 1 }, 'PATCH');
  await api(`/scans/${draft.id}/start`, {});
  await until(async () => {
    const { counts } = await api(`/scans/${draft.id}`);
    return counts.completed + counts.partial === 1;
  });
  await api(`/scans/${draft.id}/pause`, {});
  await until(async () => (await api(`/scans/${draft.id}`)).counts.running === 0);
  const paused: Scan = await api(`/scans/${draft.id}`);
  const processed = paused.counts.completed + paused.counts.partial;
  assert.ok(processed > 0 && processed < draft.checkCount);
  const cancelled: Scan = await api(`/scans/${draft.id}/cancel`, {});
  assert.equal(cancelled.counts.cancelled, draft.checkCount - processed);

  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('button', { name: 'Scan progress', exact: true }).click();
    await page.getByRole('heading', { name: 'Scan cancelled' }).waitFor();
    await page.getByText(`${processed} of 4 checks processed`, { exact: true }).waitFor();
    await page.locator('.incomplete-checks').getByText(`${cancelled.counts.cancelled} cancelled`, { exact: false }).waitFor();
    const progress = page.getByRole('progressbar', { name: 'Page checks processed' });
    assert.equal(await progress.getAttribute('value'), String(processed));
    assert.equal(await progress.getAttribute('max'), '4');
    assert.equal(await page.locator('.progress-heading strong').innerText(), `${processed * 25}%`);
  } finally {
    await context.close();
  }
});

test('scan speed validates changes, retains coverage settings and persists through reload',async()=>{
  const inventory=await api('/inventories',{url:site.baseUrl+'/maps/site.xml'});
  const draft=await api('/scans',{inventoryId:inventory.id,name:'Scan speed fixture'});
  for(const concurrency of [0,17,1.5,'4',null]){
    const response=await fetch(`${base}/api/scans/${draft.id}/concurrency`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({concurrency})});
    assert.equal(response.status,400,`Unexpected acceptance of ${JSON.stringify(concurrency)}`);
  }
  const missing=await fetch(`${base}/api/scans/${draft.id}/concurrency`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(missing.status,400);
  const cross=await fetch(`${base}/api/scans/${draft.id}/concurrency`,{method:'PATCH',headers:{Origin:'https://attacker.example','Content-Type':'application/json'},body:JSON.stringify({concurrency:2})});assert.equal(cross.status,403);
  const terminal=await fetch(`${base}/api/scans/${scan.id}/concurrency`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({concurrency:2})});assert.equal(terminal.status,400);
  const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();
  try {
    await page.goto(base);await page.getByRole('heading',{name:'Recent scans'}).waitFor();
    await page.getByRole('button',{name:'Scan history',exact:true}).click();
    await page.locator('.history-item').filter({hasText:'End-to-end fixture'}).click();
    await page.getByRole('button',{name:'Scan progress',exact:true}).click();
    assert.equal(await page.getByRole('combobox',{name:'Scan speed',exact:true}).count(),0);
    await page.getByRole('button',{name:'Scan history',exact:true}).click();
    await page.locator('.history-item').filter({hasText:'Scan speed fixture'}).click();
    await page.getByRole('button',{name:'Scan progress',exact:true}).click();
    await page.getByText('Scan settings',{exact:true}).click();
    const control=page.getByRole('combobox',{name:'Scan speed',exact:true});await control.waitFor();
    assert.equal(await control.locator('option').count(),17);assert.equal(await control.inputValue(),'auto');
    for(const concurrency of [2,6,16,4]){
      await control.selectOption(String(concurrency));
      await until(async()=>(await api(`/scans/${draft.id}`)).config.concurrency===concurrency);
      const saved=await api(`/scans/${draft.id}`);
      assert.deepEqual({...saved.config,concurrency:draft.config.concurrency,speedMode:draft.config.speedMode},draft.config);
      assert.equal(saved.status,'draft');assert.equal(saved.checkCount,draft.checkCount);
    }
    await page.reload();await page.getByRole('heading',{name:'Recent scans'}).waitFor();
    await page.getByRole('button',{name:'Scan history',exact:true}).click();
    await page.locator('.history-item').filter({hasText:'Scan speed fixture'}).click();
    await page.getByRole('button',{name:'Scan progress',exact:true}).click();
    await page.getByText('Scan settings',{exact:true}).click();
    await control.waitFor();assert.equal(await control.inputValue(),'4');
    await control.selectOption('auto');
    await until(async()=>(await api(`/scans/${draft.id}`)).config.speedMode==='auto');
    const speed=await api(`/scans/${draft.id}/speed`);assert.equal(speed.mode,'auto');assert.ok(speed.workers>=1&&speed.workers<=16);assert.ok(Number.isFinite(speed.cpuPercent));
    await until(async()=>await control.inputValue()==='auto');
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    const results=await new AxeBuilder({page}).analyze();assert.deepEqual(results.violations.map(rule=>rule.id),[],JSON.stringify(results.violations.map(rule=>({id:rule.id,nodes:rule.nodes.map(node=>({target:node.target,summary:node.failureSummary}))}))));
  } finally {await context.close();}
});
test('folder view browses URL directories, expands devices and retains focused selections across views',async()=>{
  const urls=['/','/root.html','/academics/index.html','/academics/programs/index.html'].map(path=>site.baseUrl+path);
  const inventory=await api('/inventories',{xml:`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(url=>`<url><loc>${url}</loc></url>`).join('')}</urlset>`,filename:'folders.xml'});
  const draft=await api('/scans',{inventoryId:inventory.id,name:'Folder browser fixture'});
  const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();
  try {
    await page.goto(base);await page.getByRole('heading',{name:'Recent scans'}).waitFor();
    await page.getByRole('button',{name:'Scan history',exact:true}).click();
    await page.locator('.history-item').filter({hasText:'Folder browser fixture'}).click();
    await page.getByRole('button',{name:'Scan progress',exact:true}).click();
    const toggle=page.getByRole('group',{name:'Page checks view'});
    assert.equal(await toggle.getByRole('button',{name:'Table',exact:true}).getAttribute('aria-pressed'),'true');
    await toggle.getByRole('button',{name:'Folders',exact:true}).click();
    await page.locator('.folder-browser').waitFor();
    assert.equal(await toggle.getByRole('button',{name:'Folders',exact:true}).getAttribute('aria-pressed'),'true');
    const names=await page.locator('.folder-table tbody .folder-name > span').allTextContents();
    assert.equal(names[0],'academics');assert.ok(names[1].startsWith('index'));assert.ok(names[2].startsWith('root.html'));
    const rootUrl=urls[1];
    const rootPage = page.getByRole('row').filter({has: page.getByRole('checkbox',{name:`Select page ${rootUrl}`,exact:true})});
    await rootPage.getByRole('button',{name:/Show checks/}).click();
    assert.equal(await page.locator('.folder-device-row').count(),2);
    const desktop=page.getByRole('checkbox',{name:`Select ${rootUrl} desktop`,exact:true});
    await desktop.check();await page.getByRole('button',{name:'Recheck 1 selected',exact:true}).waitFor();
    await toggle.getByRole('button',{name:'Table',exact:true}).click();
    await page.getByRole('checkbox',{name:`Select ${rootUrl} desktop`,exact:true}).waitFor();
    assert.equal(await page.getByRole('checkbox',{name:`Select ${rootUrl} desktop`,exact:true}).isChecked(),true);
    await toggle.getByRole('button',{name:'Folders',exact:true}).click();
    await page.getByRole('button',{name:'Open folder academics',exact:true}).click();
    await page.getByRole('button',{name:'Open folder programs',exact:true}).waitFor();
    assert.equal(await page.getByRole('checkbox',{name:`Select page ${urls[2]}`,exact:true}).count(),1);
    await page.getByRole('button',{name:'Open folder programs',exact:true}).click();
    await page.getByRole('checkbox',{name:`Select page ${urls[3]}`,exact:true}).waitFor();
    const location=page.getByRole('navigation',{name:'Page folder location'});
    assert.equal(await location.getByRole('button',{name:'programs',exact:true}).getAttribute('aria-current'),'location');
    await location.getByRole('button',{name:'academics',exact:true}).click();
    await page.getByRole('button',{name:'Open folder programs',exact:true}).waitFor();
    await location.getByRole('button',{name:'Website root',exact:true}).click();
    await rootPage.getByRole('button',{name:/Show checks/}).click();
    assert.equal(await page.getByRole('checkbox',{name:`Select ${rootUrl} desktop`,exact:true}).isChecked(),true);
    assert.equal(await page.getByRole('checkbox',{name:`Select ${rootUrl} mobile`,exact:true}).isChecked(),false);
    await page.getByRole('button',{name:'Recheck 1 selected',exact:true}).waitFor();
    assert.equal((await api(`/scans/${draft.id}`)).status,'draft');
  } finally { await context.close(); }
});
test('CSV and JSON retain every occurrence; standalone report includes failures and settings without a manual checklist',async()=>{
  const exported=await api(`/scans/${scan.id}/export.json`);assert.equal(exported.inventory.urls.length,2);assert.equal(exported.checks.length,4);assert.equal(exported.findings.length,scan.counts.violations+scan.counts.reviews);assert.ok(exported.checks.some((c:any)=>c.raw?.testEngine?.name==='axe-core'));assert.equal(Object.hasOwn(exported,'manualReview'),false);
  const csv=await (await fetch(`${base}/api/scans/${scan.id}/export.csv`)).text();const lines=csv.split('\n').filter(line=>line.startsWith(`"${scan.id}"`));assert.equal(lines.length,exported.findings.length);
  const report=await (await fetch(`${base}/api/scans/${scan.id}/report.html`)).text();assert.match(report,/Coverage and settings/);assert.doesNotMatch(report,/<h2>Manual review<\/h2>/);assert.match(report,/Incomplete coverage/);
});
test('MCP inspection saves independent full Lighthouse HTML and JSON through the app API',{timeout:90000},async()=>{
  const checks=await api(`/scans/${scan.id}/checks`);const check=checks.items.find((c:any)=>c.url.includes('/pages/good')&&c.device==='desktop');
  const inspection=await api(`/scans/${scan.id}/inspections`,{checkId:check.id});
  await until(async()=>(await api(`/scans/${scan.id}/inspections`)).find((i:any)=>i.id===inspection.id).status!=='running',70000);
  const result=(await api(`/scans/${scan.id}/inspections`)).find((i:any)=>i.id===inspection.id);assert.equal(result.status,'completed',result.error);assert.ok(result.summary.fullReportImported);assert.ok(result.reports.some((f:any)=>f.name.endsWith('.html')));
  const report=result.reports.find((f:any)=>f.name.endsWith('.json')&&!f.name.startsWith('mcp-')&&f.name!=='inspection-summary.json');const raw=await (await fetch(base+report.url)).json();assert.ok(raw.lighthouseVersion);assert.ok(raw.audits);
  const same=await api(`/scans/${scan.id}`);assert.equal(same.counts.violations,scan.counts.violations);
});
test('graceful service restart leaves in-flight work resumable and preserves historical results',async()=>{
  const next=await api(`/scans/${scan.id}/recheck`,{});await api(`/scans/${next.id}/concurrency`,{concurrency:3},'PATCH');await api(`/scans/${next.id}/start`,{});await stopService();await startService();
  const recovered=await api(`/scans/${next.id}`);assert.equal(recovered.status,'paused');assert.equal(recovered.config.concurrency,3);assert.equal(recovered.counts.running,0);assert.equal(recovered.counts.pending+recovered.counts.completed+recovered.counts.partial,4);
  const previous=await api(`/scans/${scan.id}`);assert.equal(previous.counts.violations,scan.counts.violations);
});

test('running manual scans show current CPU and memory while retaining their selected worker count',async()=>{
  const urls=Array.from({length:6},(_,i)=>`${site.baseUrl}/pages/good?metrics=${i}`);
  const inventory=await api('/inventories',{xml:`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(url=>`<url><loc>${url}</loc></url>`).join('')}</urlset>`,filename:'manual-metrics.xml'});
  const draft=await api('/scans',{inventoryId:inventory.id,name:'Manual system metrics'});
  await api(`/scans/${draft.id}/concurrency`,{concurrency:1},'PATCH');
  const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();
  try{
    await api(`/scans/${draft.id}/start`,{});
    await page.goto(base);await page.getByRole('button',{name:'Scan progress',exact:true}).click();
    await page.getByText('Scan settings',{exact:true}).click();
    const metrics=page.getByLabel('Current scanner capacity');
    await metrics.getByText(/CPU/).waitFor();await metrics.getByText(/Available memory/).waitFor();
    assert.match(await metrics.textContent()||'',/Available memory\s*[\d.]+ GB/);
    assert.equal(await page.getByRole('combobox',{name:'Scan speed',exact:true}).inputValue(),'1');
    const speed=await api(`/scans/${draft.id}/speed`);
    assert.equal(speed.mode,'manual');assert.equal(speed.workers,1);assert.ok(speed.memoryAvailableMb>0);
    assert.ok(Number.isFinite(speed.cpuPercent));
    await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  }finally{await api(`/scans/${draft.id}/cancel`,{});await context.close();}
});

test('new scan previews a sitemap link or gzip upload and saves the reviewed draft', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(base);
    const sitemapUrl = page.getByLabel('Sitemap URL');
    assert.equal(await sitemapUrl.inputValue(), 'https://semo.edu/sitemap.xml');
    await sitemapUrl.fill(site.baseUrl + '/maps/site.xml');
    await page.getByRole('button', { name: 'Preview pages' }).click();
    await page.getByRole('heading', { name: '2 pages found' }).waitFor();
    await page.getByText('View page list', { exact: true }).click();
    await page.getByRole('link', { name: site.baseUrl + '/pages/good', exact: true }).waitFor();

    await page.getByRole('button', { name: 'Upload a file' }).click();
    const xml = `<urlset><url><loc>${site.baseUrl}/pages/good?upload</loc></url></urlset>`;
    await page.getByLabel(/Sitemap file/).setInputFiles({
      name: 'sitemap.xml.gz',
      mimeType: 'application/gzip',
      buffer: gzipSync(xml),
    });
    await page.getByRole('button', { name: 'Preview pages' }).click();
    await page.getByRole('heading', { name: '1 page found' }).waitFor();
    await page.getByLabel(/Scan name/).fill('Uploaded draft');
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await page.getByRole('heading', { name: 'Scan progress', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Ready to scan' }).waitFor();
    const selected = await page.getByLabel('Scan', { exact: true }).inputValue();
    const saved: Scan = await api(`/scans/${selected}`);
    assert.equal(saved.name, 'Uploaded draft');
    assert.equal(saved.status, 'draft');
    assert.equal(saved.checkCount, 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

    await page.getByRole('link', { name: 'Access Atlas', exact: true }).click();
    await page.getByRole('button', { name: 'Paste a link' }).click();
    assert.equal(await sitemapUrl.inputValue(), 'https://semo.edu/sitemap.xml');
  } finally {
    await context.close();
  }
});

test('the results button starts a recheck of every top-level HTTP 404', async () => {
  const missing = `${site.baseUrl}/pages/not-found`;
  const document = `${site.baseUrl}/pages/document.pdf`;
  const xml = `<urlset><url><loc>${missing}</loc></url><url><loc>${document}</loc></url></urlset>`;
  const inventory = await api('/inventories', { xml, filename: 'not-found.xml' });
  const original: Scan = await api('/scans', { inventoryId: inventory.id, name: 'HTTP 404 fixture' });
  await api(`/scans/${original.id}/start`, {});
  await until(async () => (await api(`/scans/${original.id}`)).status === 'completed');
  const originalResults: Scan = await api(`/scans/${original.id}`);
  assert.equal(originalResults.counts.skipped, 4);
  assert.equal(originalResults.http404CheckCount, 2);

  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    const page = await context.newPage();
    await page.goto(base);
    await page.getByRole('button', { name: 'Scan progress', exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Scan', exact: true });
    await picker.selectOption(original.id);
    const rerun = page.getByRole('button', { name: 'Recheck all 2 HTTP 404 checks', exact: true });
    await page.getByRole('button', { name: 'Folders', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search pages…' }).fill('excluded from view');
    await rerun.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => window.document.documentElement.scrollWidth), 390);
    await rerun.click();
    await page.getByRole('option', { name: /HTTP 404 fixture — HTTP 404 recheck/ }).waitFor({ state: 'attached' });
    const rerunId = await picker.inputValue();
    assert.notEqual(rerunId, original.id);
    await until(async () => (await api(`/scans/${rerunId}`)).status === 'completed');
    const checks = await api(`/scans/${rerunId}/folder-checks`);
    assert.deepEqual(checks.map(({ url, device, status }: { url: string; device: string; status: string }) => [url, device, status]), [
      [missing, 'desktop', 'skipped'], [missing, 'mobile', 'skipped'],
    ]);
    assert.equal((await api(`/scans/${original.id}`)).checkCount, 4);
  } finally { await context.close(); }
});
