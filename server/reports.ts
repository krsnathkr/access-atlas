import type { Response } from 'express';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Store } from './store.js';

const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
const csv=(value:unknown)=>{let text=String(value??'');if(/^\s*[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
async function write(res:Response,value:string):Promise<void>{
  if(res.destroyed)throw new Error('Export connection closed.');
  if(!res.write(value))await new Promise<void>((resolve,reject)=>{
    const cleanup=()=>{res.off('drain',drain);res.off('close',closed);res.off('error',failed);};
    const drain=()=>{cleanup();resolve();};const closed=()=>{cleanup();reject(new Error('Export connection closed.'));};const failed=(error:Error)=>{cleanup();reject(error);};
    res.once('drain',drain);res.once('close',closed);res.once('error',failed);
    if(res.destroyed)closed();
  });
}
export async function exportCsv(store:Store,scanId:string,res:Response):Promise<void>{
  res.type('text/csv; charset=utf-8');res.attachment(`access-atlas-${scanId}.csv`);
  await write(res,'\uFEFF'+['Scan','Page URL','Final URL','Device','Result type','Category','Severity','Rule','WCAG criteria','Issue','Selector','HTML','Frame context','Explanation','Suggested correction','Reference'].map(csv).join(',')+'\r\n');
  for(const f of store.iterateFindings(scanId))await write(res,[scanId,f.url,f.finalUrl,f.device,f.kind,f.category,f.impact,f.ruleId,f.wcag.join('; '),f.help,f.selector,f.html,f.frame.join(' > '),f.failureSummary,f.guidance,f.helpUrl].map(csv).join(',')+'\r\n');
  res.end();
}
export async function exportJson(store:Store,scanId:string,res:Response):Promise<void>{
  const scan=store.getScan(scanId)!;
  res.type('application/json');res.attachment(`access-atlas-${scanId}.json`);
  const header={formatVersion:1,exportedAt:new Date().toISOString(),scan,inventory:store.getInventory(scan.inventoryId),inspections:store.listInspections(scanId),limitations:'Automated checks of initial rendered states do not establish complete accessibility. Human assessment remains necessary. Mobile results use browser emulation.'};
  await write(res,JSON.stringify(header).slice(0,-1)+',"checks":[');let first=true;
  for(const check of store.iterateChecks(scanId)){
    let raw:unknown;
    if(check.rawPath)try{raw=JSON.parse(gunzipSync(readFileSync(path.join(store.directory,check.rawPath))).toString('utf8'));}catch{raw={error:'Saved raw audit could not be read.'};}
    await write(res,(first?'':',')+JSON.stringify({...check,raw}));first=false;
  }
  await write(res,'],"findings":[');first=true;
  for(const finding of store.iterateFindings(scanId)){await write(res,(first?'':',')+JSON.stringify(finding));first=false;}
  await write(res,']}');res.end();
}
export function htmlReport(store:Store,id:string):string{
  const scan=store.getScan(id)!;const groups=store.groups(id);
  const issues=store.findings(id,{pageSize:10}).items;
  const coverage=[...store.iterateChecks(id)].filter(c=>c.status!=='completed');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(scan.name)} — Access Atlas report</title><style>
  body{font:15px/1.6 system-ui,sans-serif;color:#202a3b;max-width:1080px;margin:48px auto;padding:0 28px}h1{font-size:34px;line-height:1.15}h2{margin-top:36px}small,.muted{color:#526173}.eyebrow{font-weight:700;letter-spacing:.12em;font-size:12px;color:#4a4399}.metrics{display:flex;gap:16px;flex-wrap:wrap}.metric{border:1px solid #dfe2e8;padding:15px 22px;min-width:120px}.metric b{display:block;font-size:27px}.notice{background:#f4f2fa;padding:18px;border-left:4px solid #6c5ce7}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #dfe2e8;vertical-align:top;overflow-wrap:anywhere}th{background:#f5f6f8}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f6f8;padding:12px;font-size:12px}.example{border:1px solid #dfe2e8;padding:16px;margin:16px 0;break-inside:avoid}.wrap{overflow-wrap:anywhere}@media print{body{margin:0;padding:0;font-size:11px}h2{break-after:avoid}.no-print{display:none}thead{display:table-header-group}a{color:inherit;text-decoration:none}}@page{margin:18mm}
  </style></head><body><p class="eyebrow">ACCESS ATLAS · ACCESSIBILITY REPORT</p><h1>${escape(scan.name)}</h1><p class="wrap">${escape(scan.source)}</p><p class="muted">Generated ${escape(new Date().toISOString())} · Scan ${escape(scan.status)} · ${escape(scan.config.standard)}</p><p class="no-print">Use your browser’s Print command to print this report or save it as a PDF.</p>
  <div class="metrics"><div class="metric"><b>${scan.pageCount}</b>Inventory pages</div><div class="metric"><b>${scan.counts.completed}</b>Completed checks</div><div class="metric"><b>${scan.counts.violations}</b>Violation occurrences</div><div class="metric"><b>${scan.counts.reviews}</b>Needs-review occurrences</div></div>
  <p class="notice">These are automated findings for the initial rendered page state. A completed check with no detected violations is not a statement of full accessibility. Manual review remains necessary. Mobile checks use browser emulation. Best practices are reported separately from WCAG findings.</p>
  <h2>Coverage and settings</h2><p>Each page is checked at ${escape(scan.config.devices.join(' and '))} sizes. Checks: ${scan.checkCount}. Completed: ${scan.counts.completed}; partial: ${scan.counts.partial}; failed: ${scan.counts.failed}; skipped: ${scan.counts.skipped}; pending: ${scan.counts.pending}; running: ${scan.counts.running}; cancelled: ${scan.counts.cancelled}.</p><p>Fresh public browser sessions; no automatic consent acceptance, form submission or interaction testing. Settle window ${scan.config.settleMs} ms. Browser ${escape(scan.config.versions.browser)}; Playwright ${escape(scan.config.versions.playwright)}; axe ${escape(scan.config.versions.axe)}.</p>
  <h2>Recurring findings</h2><table><thead><tr><th>Finding</th><th>Type / category</th><th>Severity</th><th>Pages</th><th>Occurrences</th></tr></thead><tbody>${groups.map(g=>`<tr><td>${escape(g.help)}<br><small>${escape(g.ruleId)} · ${escape(g.wcag.join(', '))}</small></td><td>${escape(g.kind)} / ${escape(g.category)}</td><td>${escape(g.impact)}</td><td>${g.pageCount}</td><td>${g.occurrences}</td></tr>`).join('')||'<tr><td colspan="5">No automated findings recorded.</td></tr>'}</tbody></table>
  <h2>Finding examples</h2><p>Examples are shown below. The CSV and JSON exports retain every occurrence.</p>${issues.map(f=>`<article class="example"><h3>${escape(f.help)}</h3><p class="wrap">${escape(f.url)} · ${escape(f.device)} · ${escape(f.category)} / ${escape(f.kind)}</p><p>${escape(f.failureSummary||f.description)}</p><pre>${escape(f.selector)}\n${escape(f.html)}</pre><p>${escape(f.guidance)}</p><p>${escape(f.helpUrl)}</p></article>`).join('')}
  <h2>Incomplete coverage</h2><p>All ${coverage.length} checks without complete automated coverage are listed. Full results, inventory and raw engine data are available in JSON.</p><table><thead><tr><th>URL / device</th><th>Outcome</th><th>Reason / limitations</th></tr></thead><tbody>${coverage.map(c=>`<tr><td>${escape(c.url)}<br>${escape(c.device)}</td><td>${escape(c.status)}</td><td>${escape([c.error,...c.warnings].filter(Boolean).join(' · '))}</td></tr>`).join('')||'<tr><td colspan="3">No incomplete checks.</td></tr>'}</tbody></table>
  </body></html>`;
}
