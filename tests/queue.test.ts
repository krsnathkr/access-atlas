import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store.js';
import { ScanQueue } from '../server/queue.js';
import type { PageAuditor } from '../server/scanner.js';
import { DEFAULT_CONFIG } from '../shared/types.js';
import type { AuditOutcome, Inventory, PageCheck } from '../shared/types.js';
const versions={browser:'fixture-browser',playwright:'fixture-playwright',axe:'fixture-axe'};
const inventory=(n:number):Inventory=>({id:'inventory',source:'fixture',sourceType:'upload',createdAt:new Date().toISOString(),urls:Array.from({length:n},(_,i)=>`https://example.com/${i}`),urlCount:n,duplicatesCount:0,rejected:[],sitemaps:[],warnings:[]});
async function until(fn:()=>boolean,timeout=5000){const end=Date.now()+timeout;while(!fn()){if(Date.now()>end)throw new Error('Timed out waiting for queue');await delay(15);}}
class FakeAuditor {
  calls=0;active=0;peak=0;firstTransient=false;
  async metadata(){return versions;}
  async audit(_check:PageCheck,_config:unknown,signal?:AbortSignal):Promise<AuditOutcome>{
    this.calls++;this.active++;this.peak=Math.max(this.peak,this.active);
    try{await delay(60,undefined,{signal});return this.firstTransient&&this.calls===1?{status:'failed',findings:[],warnings:[],error:'HTTP 429',transient:true,retryAfterMs:10,durationMs:60}:{status:'completed',findings:[],warnings:[],durationMs:60};}finally{this.active--;}
  }
  async close(){}
}
function make(n:number){const directory=mkdtempSync(path.join(tmpdir(),'atlas-queue-'));const store=new Store(directory);const inv=inventory(n);store.saveInventory(inv);const config={...structuredClone(DEFAULT_CONFIG),speedMode:'manual' as const,concurrency:2,minIntervalMs:0};const scan=store.createScan(inv,'Queue fixture',config);const fake=new FakeAuditor();const queue=new ScanQueue(store,fake as unknown as PageAuditor);queue.boot();return {store,scan,fake,queue,async cleanup(){await queue.close();store.close();rmSync(directory,{recursive:true,force:true});}};}
test('queue respects two-task concurrency and pause/resume without dropping outcomes',async()=>{
  const f=make(4);try{
    await f.queue.start(f.scan.id);await until(()=>f.fake.calls===2);f.queue.pause(f.scan.id);
    await until(()=>f.fake.active===0);assert.equal(f.fake.calls,2);assert.equal(f.store.getScan(f.scan.id)!.counts.pending,6);
    await f.queue.start(f.scan.id);await until(()=>f.store.getScan(f.scan.id)!.status==='completed');
    assert.equal(f.fake.peak,2);assert.equal(f.fake.calls,8);assert.equal(f.store.getScan(f.scan.id)!.counts.completed,8);
  }finally{await f.cleanup();}
});
test('cancellation gives every pending and in-flight check a terminal outcome',async()=>{
  const f=make(4);try{
    await f.queue.start(f.scan.id);f.queue.cancel(f.scan.id);await until(()=>f.fake.active===0);await delay(20);
    const scan=f.store.getScan(f.scan.id)!;assert.equal(scan.status,'cancelled');assert.equal(scan.counts.cancelled,8);assert.equal(scan.counts.running,0);assert.equal(scan.counts.pending,0);
  }finally{await f.cleanup();}
});
test('service stop preserves completed work and recovers interrupted tasks for explicit resume',async()=>{
  const f=make(5);try{
    await f.queue.start(f.scan.id);await until(()=>f.store.getScan(f.scan.id)!.counts.completed>=2);await f.queue.close();
    const scan=f.store.getScan(f.scan.id)!;assert.equal(scan.status,'paused');assert.equal(scan.counts.running,0);assert.equal(scan.counts.completed+scan.counts.pending,10);
    assert.ok(scan.counts.completed>=2);assert.ok(scan.counts.pending>0);
  }finally{await f.cleanup();}
});
test('resuming after engine drift is refused instead of mixing versions',async()=>{
  const f=make(2);try{await f.queue.start(f.scan.id);f.queue.pause(f.scan.id);await until(()=>f.fake.active===0);f.fake.metadata=async()=>({...versions,axe:'changed'});await assert.rejects(f.queue.start(f.scan.id),/versions changed/);}finally{await f.cleanup();}
});
test('full-size sitemap inventory produces an explicit task for all 16,942 URL/device pairs',()=>{
  const directory=mkdtempSync(path.join(tmpdir(),'atlas-scale-'));const store=new Store(directory);
  try{const inv=inventory(8471);store.saveInventory(inv);const scan=store.createScan(inv);assert.equal(scan.checkCount,16942);assert.equal(scan.counts.pending,16942);assert.equal([...store.iterateChecks(scan.id)].length,16942);}finally{store.close();rmSync(directory,{recursive:true,force:true});}
});
