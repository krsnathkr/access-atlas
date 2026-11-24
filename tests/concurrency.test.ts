import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store.js';
import { ScanQueue } from '../server/queue.js';
import type { AdaptiveController } from '../server/adaptive.js';
import type { SpeedStatus } from '../shared/types.js';
import type { PageAuditor } from '../server/scanner.js';
import { DEFAULT_CONFIG, type AuditOutcome, type Inventory } from '../shared/types.js';

async function until(predicate:()=>boolean) {
  const deadline=Date.now()+2000;
  while(!predicate()){if(Date.now()>deadline)throw new Error('Concurrency fixture timed out');await delay(1);}
}
function fixture(adaptive?: AdaptiveController) {
  const directory=mkdtempSync(path.join(tmpdir(),'atlas-concurrency-'));
  const store=new Store(directory);
  const inventory:Inventory={id:'inventory',source:'fixture',sourceType:'upload',createdAt:new Date().toISOString(),urls:Array.from({length:5},(_,i)=>`https://example.com/${i}`),urlCount:5,duplicatesCount:0,rejected:[],sitemaps:[],warnings:[]};
  store.saveInventory(inventory);
  const scan=store.createScan(inventory,'Concurrency fixture',{...structuredClone(DEFAULT_CONFIG),speedMode:'manual' as const,concurrency:2,minIntervalMs:0});
  const pending=new Set<()=>void>();let calls=0;
  const auditor={metadata:async()=>({browser:'fixture',playwright:'fixture',axe:'fixture'}),close:async()=>{},
    audit:async (_check:unknown,_config:unknown,signal:AbortSignal):Promise<AuditOutcome>=>{
      calls++;
      return new Promise((resolve,reject)=>{
        const finish=()=>{pending.delete(finish);signal.removeEventListener('abort',abort);resolve({status:'completed',findings:[],warnings:[],durationMs:1});};
        const abort=()=>{pending.delete(finish);reject(new Error('Cancelled'));};
        pending.add(finish);signal.addEventListener('abort',abort,{once:true});
      });
    }};
  const queue=new ScanQueue(store,auditor as unknown as PageAuditor,adaptive);queue.boot();
  return {store,scan,queue,pending,calls:()=>calls,cleanup:async()=>{await queue.close();store.close();rmSync(directory,{recursive:true,force:true});}};
}
test('raising running concurrency immediately adds slots; lowering drains without losing outcomes or timing',async()=>{
  const f=fixture();try {
    await f.queue.start(f.scan.id);assert.equal(f.calls(),2);
    const before=JSON.parse((f.store.db.prepare('SELECT json FROM scans WHERE id=?').get(f.scan.id) as {json:string}).json);
    f.queue.setConcurrency(f.scan.id,4);assert.equal(f.calls(),4);assert.equal(f.pending.size,4);
    const after=JSON.parse((f.store.db.prepare('SELECT json FROM scans WHERE id=?').get(f.scan.id) as {json:string}).json);
    assert.deepEqual(after,{...before,config:{...before.config,concurrency:4,speedMode:'manual'}});
    f.queue.setConcurrency(f.scan.id,1);assert.equal(f.pending.size,4);
    for(let i=0;i<3;i++){
      f.pending.values().next().value!();await until(()=>f.pending.size===3-i);
      await delay(5);assert.equal(f.calls(),4,'No replacement while active workers meet the reduced limit');
    }
    f.pending.values().next().value!();await until(()=>f.calls()===5);assert.equal(f.pending.size,1);
    while(f.store.getScanState(f.scan.id)?.status!=='completed'){
      for(const finish of [...f.pending])finish();await delay(1);
    }
    assert.equal(f.calls(),10);assert.equal(f.store.getScan(f.scan.id)!.counts.completed,10);
    assert.equal(f.store.getScanState(f.scan.id)!.config.concurrency,1);
    assert.throws(()=>f.queue.setConcurrency(f.scan.id,2),/draft, paused or running/);
  }finally{await f.cleanup();}
});
test('concurrency validates input, persists in draft and paused states, and rejects cancelled scans',async()=>{
  const f=fixture();try {
    assert.equal(DEFAULT_CONFIG.concurrency,4);
    for(const value of [0,17,1.5,NaN,Infinity,'4',null])assert.throws(()=>f.queue.setConcurrency(f.scan.id,value as number),/integer from 1 to 16/);
    assert.equal(f.store.getScanState(f.scan.id)!.config.concurrency,2);
    assert.throws(()=>f.queue.setConcurrency('missing',2),/not found/);
    f.queue.setConcurrency(f.scan.id,3);assert.equal(f.store.getScanState(f.scan.id)!.config.concurrency,3);assert.equal(f.calls(),0);
    f.store.setStatus(f.scan.id,'paused');f.queue.setConcurrency(f.scan.id,1);
    const reader=new Store(f.store.directory,true);try{assert.equal(reader.getScanState(f.scan.id)!.config.concurrency,1);}finally{reader.close();}
    f.queue.cancel(f.scan.id);assert.throws(()=>f.queue.setConcurrency(f.scan.id,2),/draft, paused or running/);
  }finally{await f.cleanup();}
});

test('automatic scheduling applies feedback, drains on pressure and never changes saved audit settings',async()=>{
  let workers=6, samples=0, observations=0;
  const adaptive={metrics:()=>({cpuPercent:20,memoryAvailableMb:4096}),reset:()=>{},close:()=>{},observe:()=>{observations++;},sample:(active:number):SpeedStatus=>{
    samples++;return {mode:'auto',workers,active,intervalMs:1,cpuPercent:20,memoryAvailableMb:4096,reason:'fixture'};
  }} as unknown as AdaptiveController;
  const f=fixture(adaptive);try{
    const before=structuredClone(f.store.getScanState(f.scan.id)!.config);
    f.queue.setSpeedMode(f.scan.id,'auto');await f.queue.start(f.scan.id);
    await until(()=>f.calls()===6);
    const n=samples;f.queue.speed(f.scan.id);f.queue.speed(f.scan.id);assert.equal(samples,n,'Telemetry must not advance feedback');
    workers=1;await until(()=>f.queue.speed(f.scan.id).workers===1);
    const started=f.calls();
    for(const finish of [...f.pending].slice(0,5))finish();
    await until(()=>f.pending.size===1);assert.equal(f.calls(),started,'Pressure drains existing audits before replacements');
    while(f.store.getScanState(f.scan.id)!.status!=='completed'){
      for(const finish of [...f.pending])finish();await delay(5);
    }
    assert.equal(observations,10);assert.equal(f.store.getScan(f.scan.id)!.counts.completed,10);
    assert.deepEqual(f.store.getScanState(f.scan.id)!.config,{...before,speedMode:'auto',versions:{browser:'fixture',playwright:'fixture',axe:'fixture'}});
  }finally{await f.cleanup();}
});
test('automatic mode persists and legacy scans keep manual speed until explicitly changed',async()=>{
  const f=fixture();try{
    f.queue.setSpeedMode(f.scan.id,'auto');
    const reader=new Store(f.store.directory,true);try{assert.equal(reader.getScanState(f.scan.id)!.config.speedMode,'auto');}finally{reader.close();}
    assert.throws(()=>f.queue.setSpeedMode(f.scan.id,'fast' as 'auto'),/auto or manual/);
    f.queue.setConcurrency(f.scan.id,16);assert.equal(f.queue.speed(f.scan.id).mode,'manual');
    const state=f.store.getScanState(f.scan.id)!;delete state.config.speedMode;
    f.store.setStatus(f.scan.id,'paused',state.config);
    assert.equal(f.queue.speed(f.scan.id).mode,'manual');assert.equal(f.queue.speed(f.scan.id).workers,16);
  }finally{await f.cleanup();}
});

test('manual scans expose fresh system metrics without changing worker capacity or tuning',async()=>{
  let cpuPercent=32,memoryAvailableMb=4096,samples=0,observations=0;
  const adaptive={metrics:()=>({cpuPercent,memoryAvailableMb}),reset:()=>{},close:()=>{},
    sample:()=>{samples++;throw new Error('Manual scans must not run adaptive feedback');},
    observe:()=>{observations++;}} as unknown as AdaptiveController;
  const f=fixture(adaptive);try{
    await f.queue.start(f.scan.id);
    const before=structuredClone(f.store.getScanState(f.scan.id)!.config);
    assert.equal(f.queue.speed(f.scan.id).cpuPercent,32);
    cpuPercent=92;memoryAvailableMb=600;
    const speed=f.queue.speed(f.scan.id);
    assert.equal(speed.mode,'manual');assert.equal(speed.cpuPercent,92);assert.equal(speed.memoryAvailableMb,600);
    await delay(300);
    assert.equal(samples,0);assert.equal(observations,0);
    assert.equal(f.pending.size,2);assert.equal(f.calls(),2);assert.equal(speed.workers,2);
    assert.deepEqual(f.store.getScanState(f.scan.id)!.config,before);
  }finally{await f.cleanup();}
});
