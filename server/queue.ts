import { setTimeout as delay } from 'node:timers/promises';
import type { AuditOutcome, PageCheck, ScanConfig } from '../shared/types.js';
import { PageAuditor } from './scanner.js';
import { AdaptiveController } from './adaptive.js';
import type { SpeedStatus } from '../shared/types.js';
import { Store } from './store.js';

export class ScanQueue {
  private auditor: PageAuditor;
  private active = new Map<string,{controller:AbortController;promise:Promise<void>}>();
  private timer?: ReturnType<typeof setInterval>;
  private originNext = new Map<string,number>();
  private stopping=false;
  private starting=false;
  private adaptive: AdaptiveController;
  private adaptiveScan?: string;
  private speedStatus?: SpeedStatus;
  constructor(readonly store:Store,auditor?:PageAuditor,adaptive?:AdaptiveController){this.auditor=auditor||new PageAuditor();this.adaptive=adaptive||new AdaptiveController();}
  boot():void { this.store.recover();this.timer=setInterval(()=>this.tick(),250); }
  async start(id:string):Promise<void>{
    if(this.starting)throw new Error('Another scan is starting. Wait for it to begin, then pause it before starting another.');
    this.starting=true;
    try {
    const scan=this.store.getScanState(id);if(!scan)throw new Error('Scan not found.');
    if(!['draft','paused'].includes(scan.status))throw new Error('Only a draft or paused scan can start.');
    if(this.store.runningScanIds().some(runningId=>runningId!==id))throw new Error('Pause the running scan before starting another.');
    const versions=await this.auditor.metadata();
    if(this.stopping||!['draft','paused'].includes(this.store.getScanState(id)?.status||''))throw new Error('Scan can no longer start because it was cancelled or the service is stopping.');
    if(scan.status==='paused'&&scan.startedAt&&JSON.stringify(scan.config.versions)!==JSON.stringify(versions))throw new Error('Scanner versions changed since this scan began. Create a new scan to keep results comparable.');
    const config:ScanConfig={...scan.config,versions};this.store.setStatus(id,'running',config);this.tick();
    } finally {this.starting=false;}
  }
  setConcurrency(id:string,value:number):void {
    this.store.setConcurrency(id,value);
    // Existing audits finish normally when reducing capacity; tick fills new slots when increasing it.
    this.tick();
  }
  setSpeedMode(id:string,mode:'auto'|'manual'):void {
    this.store.setSpeedMode(id,mode);
    if(!this.store.getRunningScan()||this.store.getRunningScan()?.id===id){this.adaptive.reset();this.adaptiveScan=id;this.speedStatus=undefined;}
    this.tick();
  }
  speed(id:string):SpeedStatus {
    const scan=this.store.getScanState(id);if(!scan)throw new Error('Scan not found.');
    const active=[...this.active.keys()].filter(key=>this.store.getCheck(key)?.scanId===id).length;
    // Read-only telemetry must not tune or reset the running scan's controller.
    const status={...(this.speedStatus ?? {mode:'auto' as const,workers:4,active:0,intervalMs:1000,cpuPercent:0,memoryAvailableMb:0,reason:'Automatic speed will adjust when the scan starts.'}),...this.adaptive.metrics()};
    if(scan.config.speedMode==='auto')return {...status,active,reason:scan.status==='running'?status.reason:'Automatic speed will adjust when the scan starts.'};
    return {...status,mode:'manual',workers:scan.config.concurrency,active,intervalMs:scan.config.minIntervalMs,reason:'Manual speed selected.'};
  }
  pause(id:string):void{const scan=this.store.getScanState(id);if(!scan||scan.status!=='running')throw new Error('This scan is not running.');this.store.setStatus(id,'paused');}
  cancel(id:string):void{
    const scan=this.store.getScanState(id);if(!scan)throw new Error('Scan not found.');if(scan.status==='completed'||scan.status==='cancelled')throw new Error('This scan has already finished.');
    this.store.setStatus(id,'cancelled');this.store.cancelPending(id);
    for(const [checkId,task]of this.active){if(this.store.getCheck(checkId)?.scanId===id)task.controller.abort();}
  }
  private tick():void{
    if(this.stopping)return;
    const scan=this.store.getRunningScan();if(!scan)return;
    if(this.adaptiveScan!==scan.id){this.adaptive.reset();this.adaptiveScan=scan.id;}
    if(scan.config.speedMode==='auto')this.speedStatus=this.adaptive.sample(this.active.size);
    const capacity=scan.config.speedMode==='auto'?this.speedStatus!.workers:scan.config.concurrency;
    // Active audits need the event loop for browser/network callbacks. Busy ticks
    // must not recalculate findings or even search the task queue.
    if(this.active.size>=capacity)return;
    while(this.active.size<capacity){
      const check=this.store.claimNext(scan.id);if(!check)break;
      const controller=new AbortController();
      const promise=this.run(check,scan.config,controller.signal).catch(error=>{
        console.error('Task persistence error:',error);
        const latest=this.store.getCheck(check.id);
        if(latest?.status==='running'){latest.status='failed';latest.error=`Could not save audit: ${(error as Error).message}`;latest.endedAt=new Date().toISOString();this.store.updateCheck(latest);}
      }).finally(()=>{this.active.delete(check.id);this.tick();});
      this.active.set(check.id,{controller,promise});
    }
    if(!this.store.hasUnfinishedChecks(scan.id))this.store.setStatus(scan.id,'completed');
  }
  private async run(check:PageCheck,config:ScanConfig,signal:AbortSignal):Promise<void>{
    const origin=new URL(check.url).origin;
    let outcome:AuditOutcome;
    try{
      // Reserve an origin slot only when ready to navigate. A previous task may
      // extend the cooldown while this task sleeps, so always read it again.
      for(;;){
        signal.throwIfAborted();
        const wait=(this.originNext.get(origin)||0)-Date.now();
        if(wait>0){await delay(wait,undefined,{signal});continue;}
        const current=this.store.getScanState(check.scanId)?.config ?? config;
        this.originNext.set(origin,Date.now()+(current.speedMode==='auto'?(this.speedStatus?.intervalMs ?? 1000):current.minIntervalMs));break;
      }
      outcome=await this.auditor.audit(check,config,signal);
    }catch(error){outcome={status:'failed',error:(error as Error).message,warnings:[],findings:[],durationMs:0,transient:true};}
    if(this.store.getScanState(check.scanId)?.config.speedMode==='auto'&&!signal.aborted)this.adaptive.observe(outcome);
    if(signal.aborted){
      check.status=this.store.getScanState(check.scanId)?.status==='cancelled'?'cancelled':'pending';
      check.attempts=Math.max(0,check.attempts-1);check.error=check.status==='cancelled'?'Cancelled by user.':undefined;
      if(check.status==='cancelled')check.endedAt=new Date().toISOString();else delete check.startedAt;
      this.store.updateCheck(check);return;
    }
    const retry=outcome.transient&&check.attempts<=config.maxRetries&&this.store.getScanState(check.scanId)?.status!=='cancelled';
    const cooldown=retry||outcome.httpStatus===429||outcome.retryAfterMs!==undefined?Math.max(3000,outcome.retryAfterMs||0):0;
    // Server backoff applies to the origin even when this check exhausted its retries.
    if(cooldown)this.originNext.set(origin,Math.max(this.originNext.get(origin)||0,Date.now()+cooldown));
    if(retry){
      check.status='pending';check.error=`Retry scheduled: ${outcome.error||'temporary failure'}`;check.warnings=outcome.warnings;
      this.store.updateCheck(check,Date.now()+cooldown);return;
    }
    if(this.store.getScanState(check.scanId)?.status==='cancelled'){check.status='cancelled';check.endedAt=new Date().toISOString();this.store.updateCheck(check);return;}
    this.store.finishCheck(check,outcome);
  }
  async close():Promise<void>{
    this.stopping=true;if(this.timer)clearInterval(this.timer);
    for(const scanId of this.store.runningScanIds())this.store.setStatus(scanId,'paused');
    for(const task of this.active.values())task.controller.abort();
    await Promise.allSettled([...this.active.values()].map(t=>t.promise));await this.auditor.close();this.adaptive.close();
  }
}
