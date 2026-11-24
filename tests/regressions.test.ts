import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { Store } from '../server/store.js';
import { exportCsv } from '../server/reports.js';
import { DEFAULT_CONFIG,type Inventory } from '../shared/types.js';
const inventory:Inventory={id:'inventory',source:'fixture',sourceType:'upload',createdAt:new Date().toISOString(),urls:['https://example.com/clean'],urlCount:1,duplicatesCount:0,rejected:[],warnings:[],sitemaps:[]};
function fixture(){const dir=mkdtempSync(path.join(tmpdir(),'atlas-regressions-'));const store=new Store(dir);store.saveInventory(inventory);return {store,close(){store.close();rmSync(dir,{recursive:true,force:true});}};}
test('a clean page becoming unavailable is a coverage change even when neither scan has findings',()=>{
  const f=fixture();try{const config={...structuredClone(DEFAULT_CONFIG),devices:['desktop' as const]};const before=f.store.createScan(inventory,'Before',config);const after=f.store.createScan(inventory,'After',config);
    f.store.finishCheck(f.store.checks(before.id).items[0],{status:'completed',findings:[],warnings:[],durationMs:1});
    f.store.finishCheck(f.store.checks(after.id).items[0],{status:'failed',findings:[],warnings:[],durationMs:1,error:'Timed out'});
    const comparison=f.store.compare(after.id,before.id);assert.equal(comparison.totals.coverageChanged,1);assert.equal(comparison.totals.noLongerDetected,0);assert.equal(comparison.coverageChanges[0].before,'completed');assert.equal(comparison.coverageChanges[0].after,'failed');
  }finally{f.close();}
});
test('recovery terminalizes a cancelled in-flight task rather than orphaning pending work',()=>{
  const f=fixture();try{const scan=f.store.createScan(inventory);f.store.setStatus(scan.id,'running');const check=f.store.claimNext(scan.id)!;f.store.setStatus(scan.id,'cancelled');f.store.cancelPending(scan.id);f.store.recover();assert.equal(f.store.getCheck(check.id)!.status,'cancelled');assert.equal(f.store.getScan(scan.id)!.counts.pending,0);}finally{f.close();}
});
test('client disconnect under export backpressure rejects and removes all event listeners',async()=>{
  const f=fixture();const response=new EventEmitter() as EventEmitter&{destroyed:boolean;type():unknown;attachment():unknown;write():boolean;end():void};
  response.destroyed=false;response.type=()=>response;response.attachment=()=>response;response.end=()=>{};
  response.write=()=>{queueMicrotask(()=>{response.destroyed=true;response.emit('close');});return false;};
  try{const scan=f.store.createScan(inventory);await assert.rejects(exportCsv(f.store,scan.id,response as unknown as Response),/connection closed/);assert.equal(response.listenerCount('drain'),0);assert.equal(response.listenerCount('close'),0);assert.equal(response.listenerCount('error'),0);}finally{f.close();}
});
