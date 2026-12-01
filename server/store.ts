import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { matchingFindingExplanationRuleIds } from '../shared/findingExplanations.js';
import { CURRENT_AUDIT_POLICY, DEFAULT_CONFIG } from '../shared/types.js';
import type { AuditOutcome, CheckStatus, Comparison, ComparisonEntry, Finding, FindingGroup, FindingPage, Inspection, Inventory, PageCheck, Paged, Scan, ScanConfig, ScanStatus } from '../shared/types.js';

const parse = <T>(row: any): T | undefined => row ? JSON.parse(row.json) as T : undefined;
const now = () => new Date().toISOString();
const digest = (input: string) => createHash('sha256').update(input).digest('hex').slice(0,24);
type StoredScan = Scan & { runMs: number; activeSince?: number };
const HTTP_404_CHECKS = "scan_id=? AND status='skipped' AND json_extract(json,'$.httpStatus')=404";
export type ScanState = Pick<Scan, 'id' | 'status' | 'config' | 'startedAt'>;
export class Store {
  readonly db: DatabaseSync;
  constructor(readonly directory: string, readOnly=false) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(path.join(directory, 'atlas.sqlite'),{ readOnly });
    if(readOnly)return;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS inventories(id TEXT PRIMARY KEY,json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scans(id TEXT PRIMARY KEY,status TEXT NOT NULL,created_at TEXT NOT NULL,json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checks(id TEXT PRIMARY KEY,scan_id TEXT NOT NULL,url TEXT NOT NULL,device TEXT NOT NULL,status TEXT NOT NULL,next_at INTEGER DEFAULT 0,json TEXT NOT NULL,UNIQUE(scan_id,url,device));
      CREATE INDEX IF NOT EXISTS check_queue ON checks(scan_id,status,next_at);
      CREATE TABLE IF NOT EXISTS findings(id TEXT PRIMARY KEY,scan_id TEXT NOT NULL,check_id TEXT NOT NULL,group_id TEXT NOT NULL,rule_id TEXT NOT NULL,kind TEXT NOT NULL,category TEXT NOT NULL,impact TEXT NOT NULL,url TEXT NOT NULL,device TEXT NOT NULL,json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS finding_groups ON findings(scan_id,group_id);
      CREATE INDEX IF NOT EXISTS finding_checks ON findings(check_id);
      CREATE INDEX IF NOT EXISTS finding_kind_counts ON findings(scan_id,kind);
      CREATE INDEX IF NOT EXISTS finding_page_counts ON findings(scan_id,url);
      CREATE INDEX IF NOT EXISTS scan_status ON scans(status);
      DROP TABLE IF EXISTS review;
      CREATE TABLE IF NOT EXISTS inspections(id TEXT PRIMARY KEY,scan_id TEXT NOT NULL,json TEXT NOT NULL);`);
  }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  saveInventory(inventory: Inventory): Inventory {
    this.db.prepare('INSERT INTO inventories VALUES(?,?)').run(inventory.id,JSON.stringify(inventory)); return inventory;
  }
  getInventory(id: string): Inventory | undefined { return parse(this.db.prepare('SELECT json FROM inventories WHERE id=?').get(id)); }
  // Scheduling and existence checks must not recount the finding table. As a run
  // grows, summaries belong only on the dashboard/report request path.
  getScanState(id: string): ScanState | undefined {
    const scan = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id));
    return scan ? { id: scan.id, status: scan.status, config: scan.config, startedAt: scan.startedAt } : undefined;
  }
  getRunningScan(): ScanState | undefined {
    const scan = parse<StoredScan>(this.db.prepare("SELECT json FROM scans WHERE status='running' ORDER BY created_at DESC LIMIT 1").get());
    return scan ? { id: scan.id, status: scan.status, config: scan.config, startedAt: scan.startedAt } : undefined;
  }
  runningScanIds(): string[] { return (this.db.prepare("SELECT id FROM scans WHERE status='running'").all() as { id: string }[]).map(row=>row.id); }
  hasUnfinishedChecks(scanId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM checks WHERE scan_id=? AND status IN ('pending','running') LIMIT 1").get(scanId);
  }
  createScan(inventory: Inventory, name?: string, config = structuredClone(DEFAULT_CONFIG)): Scan {
    return this.createScanRecord(inventory, name, config);
  }
  createRecheck(id: string, options: { checkIds?: unknown; exactChecks?: unknown; httpStatus?: unknown } = {}): Scan {
    const previous = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id));
    if (!previous) throw new Error('Scan not found.');
    const source = this.getInventory(previous.inventoryId);
    if (!source) throw new Error('Source inventory not found.');
    if (options.exactChecks !== undefined && typeof options.exactChecks !== 'boolean') throw new Error('exactChecks must be a boolean.');
    if (options.exactChecks && options.checkIds === undefined) throw new Error('Exact rechecks require selected page checks.');
    const recheck404 = options.httpStatus !== undefined;
    let selected: Pick<PageCheck, 'url' | 'device'>[] | undefined;
    if (recheck404) {
      if (options.httpStatus !== 404) throw new Error('Only HTTP 404 checks can be rechecked by response status.');
      if (options.checkIds !== undefined || options.exactChecks !== undefined) throw new Error('Choose either HTTP 404 checks or selected page checks.');
      if (previous.status !== 'completed' && previous.status !== 'cancelled') throw new Error('Finish the scan before rechecking its HTTP 404 results.');
      selected = this.db.prepare(`SELECT url, device FROM checks WHERE ${HTTP_404_CHECKS} ORDER BY rowid`).all(id) as Pick<PageCheck, 'url' | 'device'>[];
      if (!selected.length) throw new Error('This scan has no HTTP 404 checks to recheck.');
    } else if (options.checkIds !== undefined) {
      if (!Array.isArray(options.checkIds) || !options.checkIds.length || options.checkIds.length > 100000) throw new Error('Select one or more page checks to recheck.');
      selected = [];
      for (const checkId of new Set(options.checkIds)) {
        const check = typeof checkId === 'string' ? this.getCheck(checkId) : undefined;
        if (!check || check.scanId !== id) throw new Error('Selected check does not belong to this scan.');
        selected.push(check);
      }
    }
    const urls = selected ? [...new Set(selected.map(check => check.url))] : source.urls;
    const inventory: Inventory = { ...source, id: randomUUID(), createdAt: now(), urls, urlCount: urls.length, duplicatesCount: 0 };
    // Exact selection affects only task creation. Keep the saved device settings
    // so a later URL-scoped recheck still covers the original configured devices.
    const suffix = recheck404 ? ' — HTTP 404 recheck' : ' — recheck';
    const name = recheck404 ? previous.name.slice(0, 150 - suffix.length) + suffix : previous.name + suffix;
    return this.createScanRecord(inventory, name, { ...previous.config, policyVersion: CURRENT_AUDIT_POLICY }, recheck404 || options.exactChecks ? selected : undefined, true);
  }
  private createScanRecord(inventory: Inventory, name: string | undefined, config: ScanConfig, selected?: Pick<PageCheck, 'url' | 'device'>[], saveInventory = false): Scan {
    const targets = selected ?? inventory.urls.flatMap(url => config.devices.map(device => ({ url, device })));
    const id = randomUUID();
    const scan: StoredScan = { id, inventoryId: inventory.id, name: name?.trim().slice(0,150) || `${new URL(inventory.urls[0]).hostname} accessibility scan`,
      source: inventory.source, createdAt: now(), status: 'draft', config, pageCount: inventory.urlCount,
      checkCount: targets.length, counts: { pending:0,running:0,completed:0,partial:0,skipped:0,failed:0,cancelled:0,violations:0,reviews:0,affectedPages:0 }, http404CheckCount:0, elapsedMs:0, runMs:0 };
    this.transaction(() => {
      if (saveInventory) this.saveInventory(inventory);
      this.db.prepare('INSERT INTO scans VALUES(?,?,?,?)').run(id,scan.status,scan.createdAt,JSON.stringify(scan));
      const stmt = this.db.prepare('INSERT INTO checks(id,scan_id,url,device,status,json) VALUES(?,?,?,?,?,?)');
      for (const { url, device } of targets) {
        const check: PageCheck = { id:randomUUID(),scanId:id,url,device,status:'pending',attempts:0,warnings:[],violationCount:0,reviewCount:0 };
        stmt.run(check.id,id,url,device,'pending',JSON.stringify(check));
      }
    });
    return this.getScan(id)!;
  }
  getScan(id: string): Scan | undefined {
    const scan = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id)); if (!scan) return;
    const counts = { pending:0,running:0,completed:0,partial:0,skipped:0,failed:0,cancelled:0,violations:0,reviews:0,affectedPages:0 };
    for (const row of this.db.prepare('SELECT status,COUNT(*) AS n FROM checks WHERE scan_id=? GROUP BY status').all(id) as any[]) counts[row.status as CheckStatus] = Number(row.n);
    for (const row of this.db.prepare('SELECT kind,COUNT(*) AS n FROM findings WHERE scan_id=? GROUP BY kind').all(id) as any[]) { if (row.kind==='violation') counts.violations=Number(row.n); else counts.reviews=Number(row.n); }
    counts.affectedPages = Number((this.db.prepare('SELECT COUNT(DISTINCT url) AS n FROM findings WHERE scan_id=?').get(id) as any).n);
    scan.http404CheckCount = counts.skipped ? Number(this.db.prepare(`SELECT COUNT(*) AS n FROM checks WHERE ${HTTP_404_CHECKS}`).get(id)?.n) : 0;
    scan.counts = counts; scan.elapsedMs = scan.runMs + (scan.activeSince ? Date.now()-scan.activeSince : 0);
    return scan;
  }
  listScans(): Scan[] { return (this.db.prepare('SELECT id FROM scans ORDER BY created_at DESC').all() as any[]).map(row=>this.getScan(row.id)!); }
  setStatus(id: string, status: ScanStatus, config?: ScanConfig): Scan {
    const scan = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id)); if (!scan) throw new Error('Scan not found.');
    if (scan.activeSince) { scan.runMs += Date.now()-scan.activeSince; delete scan.activeSince; }
    scan.status=status;
    if (config) scan.config=config;
    if (status==='running') { scan.startedAt ||= now(); scan.activeSince=Date.now(); delete scan.finishedAt; }
    if (status==='completed'||status==='cancelled') scan.finishedAt=now();
    this.db.prepare('UPDATE scans SET status=?,json=? WHERE id=?').run(status,JSON.stringify(scan),id);
    return this.getScan(id)!;
  }
  setConcurrency(id: string, concurrency: number): ScanState {
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Concurrency must be an integer from 1 to 16.');
    const scan = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id));
    if (!scan) throw new Error('Scan not found.');
    if (!['draft','paused','running'].includes(scan.status)) throw new Error('Concurrency can only change for a draft, paused or running scan.');
    // Preserve the timing fields and every result; this changes only scheduling capacity.
    scan.config = { ...scan.config, concurrency, speedMode: 'manual' };
    this.db.prepare('UPDATE scans SET json=? WHERE id=?').run(JSON.stringify(scan),id);
    return { id:scan.id,status:scan.status,config:scan.config,startedAt:scan.startedAt };
  }
  setSpeedMode(id: string, mode: 'auto' | 'manual'): ScanState {
    if (mode !== 'auto' && mode !== 'manual') throw new Error('Speed mode must be auto or manual.');
    const scan = parse<StoredScan>(this.db.prepare('SELECT json FROM scans WHERE id=?').get(id));
    if (!scan) throw new Error('Scan not found.');
    if (!['draft','paused','running'].includes(scan.status)) throw new Error('Speed can only change for a draft, paused or running scan.');
    scan.config = { ...scan.config, speedMode: mode };
    this.db.prepare('UPDATE scans SET json=? WHERE id=?').run(JSON.stringify(scan),id);
    return { id:scan.id,status:scan.status,config:scan.config,startedAt:scan.startedAt };
  }
  getCheck(id: string): PageCheck | undefined { return parse(this.db.prepare('SELECT json FROM checks WHERE id=?').get(id)); }
  updateCheck(check: PageCheck, nextAt=0): void { this.db.prepare('UPDATE checks SET status=?,next_at=?,json=? WHERE id=?').run(check.status,nextAt,JSON.stringify(check),check.id); }
  claimNext(scanId: string): PageCheck | undefined {
    const check = parse<PageCheck>(this.db.prepare("SELECT json FROM checks WHERE scan_id=? AND status='pending' AND next_at<=? ORDER BY rowid LIMIT 1").get(scanId,Date.now()));
    if (!check) return;
    check.status='running'; check.attempts++; check.startedAt=now(); delete check.error;
    this.updateCheck(check); return check;
  }
  finishCheck(check: PageCheck, outcome: AuditOutcome): void {
    const { findings,raw,transient,retryAfterMs,...fields } = outcome;
    Object.assign(check,fields,{endedAt:now(),violationCount:findings.filter(f=>f.kind==='violation').length,reviewCount:findings.filter(f=>f.kind==='review').length});
    if (raw !== undefined) {
      const directory = path.join(this.directory,'raw',check.scanId); mkdirSync(directory,{recursive:true});
      check.rawPath=path.join('raw',check.scanId,`${check.id}.json.gz`);
      writeFileSync(path.join(this.directory,check.rawPath),gzipSync(JSON.stringify(raw)));
    }
    this.transaction(() => {
      this.db.prepare('DELETE FROM findings WHERE check_id=?').run(check.id);
      const stmt=this.db.prepare('INSERT INTO findings VALUES(?,?,?,?,?,?,?,?,?,?,?)');
      for (const draft of findings) {
        const groupId=digest(`${draft.ruleId}|${draft.kind}|${draft.category}`);
        const finding: Finding={...draft,id:randomUUID(),groupId,checkId:check.id,scanId:check.scanId,url:check.url,finalUrl:check.finalUrl||check.url,device:check.device};
        stmt.run(finding.id,finding.scanId,check.id,groupId,finding.ruleId,finding.kind,finding.category,finding.impact,check.url,check.device,JSON.stringify(finding));
      }
      this.updateCheck(check);
    });
  }
  recover(): void {
    for (const id of this.runningScanIds()) this.setStatus(id,'paused');
    for (const row of this.db.prepare("SELECT json FROM checks WHERE status='running'").all()) {
      const check=parse<PageCheck>(row)!;
      if(this.getScanState(check.scanId)?.status==='cancelled') {check.status='cancelled';check.endedAt=now();check.error='Scan was cancelled before the service stopped.';}
      else {check.status='pending';check.attempts=Math.max(0,check.attempts-1);delete check.startedAt;}
      this.updateCheck(check);
    }
    for (const row of this.db.prepare('SELECT json FROM inspections').all()) {
      const inspection=parse<Inspection>(row)!;
      if (inspection.status==='running') this.saveInspection({...inspection,status:'failed',error:'Inspection interrupted when service stopped. Start a new inspection.'});
    }
  }
  cancelPending(scanId: string): void {
    this.transaction(()=>{ for (const row of this.db.prepare("SELECT json FROM checks WHERE scan_id=? AND status='pending'").all(scanId)) { const check=parse<PageCheck>(row)!;check.status='cancelled';check.endedAt=now();this.updateCheck(check); } });
  }
  checks(scanId: string, query: Record<string,unknown>={}): Paged<PageCheck> {
    const { where,args,page,pageSize }=this.filters(scanId,query,'checks');
    const total=Number((this.db.prepare(`SELECT COUNT(*) AS n FROM checks ${where}`).get(...args) as any).n);
    const rows=this.db.prepare(`SELECT json FROM checks ${where} ORDER BY rowid LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize);
    return { items:rows.map(row=>parse<PageCheck>(row)!),total,page,pageSize };
  }
  findings(scanId: string,query: Record<string,unknown>={}): Paged<Finding> {
    const {where,args,page,pageSize}=this.filters(scanId,query,'findings');
    const total=Number((this.db.prepare(`SELECT COUNT(*) AS n FROM findings ${where}`).get(...args) as any).n);
    const rows=this.db.prepare(`SELECT json FROM findings ${where} ORDER BY rowid LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize);
    return {items:rows.map(row=>parse<Finding>(row)!),total,page,pageSize};
  }
  getFinding(scanId: string, id: string): Finding | undefined {
    return parse(this.db.prepare('SELECT json FROM findings WHERE id=? AND scan_id=?').get(id, scanId));
  }
  findingPages(scanId: string, groupId: string, query: Record<string, unknown> = {}): Paged<FindingPage> {
    const { where, args, page, pageSize } = this.filters(scanId, { ...query, groupId }, 'findings');
    const { total } = this.db.prepare(`SELECT COUNT(DISTINCT url) AS total FROM findings ${where}`).get(...args) as { total: number };
    const rows = this.db.prepare(`
      WITH pages AS (
        SELECT url, MIN(rowid) AS first_occurrence, COUNT(*) AS occurrences,
          SUM(device = 'desktop') AS desktop_count, SUM(device = 'mobile') AS mobile_count,
          MIN(CASE WHEN device = 'desktop' THEN check_id END) AS desktop_check,
          MIN(CASE WHEN device = 'mobile' THEN check_id END) AS mobile_check
        FROM findings ${where}
        GROUP BY url ORDER BY first_occurrence LIMIT ? OFFSET ?
      )
      SELECT pages.url, pages.occurrences, pages.desktop_count, pages.mobile_count,
        COALESCE(NULLIF(json_extract(desktop.json, '$.title'), ''), NULLIF(json_extract(mobile.json, '$.title'), '')) AS title
      FROM pages LEFT JOIN checks desktop ON desktop.id = pages.desktop_check
      LEFT JOIN checks mobile ON mobile.id = pages.mobile_check
      ORDER BY pages.first_occurrence
    `).all(...args, pageSize, (page - 1) * pageSize) as {
      url: string; title: string | null; occurrences: number; desktop_count: number; mobile_count: number;
    }[];
    const items = rows.map(row => {
      const devices: FindingPage['devices'] = {};
      if (row.desktop_count) devices.desktop = row.desktop_count;
      if (row.mobile_count) devices.mobile = row.mobile_count;
      return { url: row.url, title: row.title ?? undefined, occurrences: row.occurrences, devices };
    });
    return { items, total, page, pageSize };
  }
  findingsForCheck(checkId: string): Finding[] { return this.db.prepare('SELECT json FROM findings WHERE check_id=?').all(checkId).map(row=>parse<Finding>(row)!); }
  private filters(scanId: string,query: Record<string,unknown>,table: 'checks'|'findings') {
    const clauses=['scan_id=?']; const args: (string|number)[]=[scanId];
    const columns=table==='checks'?{status:'status'}:{groupId:'group_id',kind:'kind',category:'category',impact:'impact',url:'url'};
    for (const [key,column] of Object.entries(columns)) if(typeof query[key]==='string'&&query[key]) {clauses.push(`${column}=?`);args.push(query[key] as string);}
    if (typeof query.search === 'string' && query.search) {
      const search = query.search.slice(0, 200);
      const pattern = `%${search}%`;
      if (table === 'findings') {
        let findingSearch = 'url LIKE ? OR rule_id LIKE ? OR json LIKE ?';
        args.push(pattern, pattern, pattern);
        for (const kind of ['violation', 'review'] as const) {
          const ruleIds = matchingFindingExplanationRuleIds(search, kind);
          if (!ruleIds.length) continue;
          findingSearch += ` OR (kind = ? AND rule_id IN (${ruleIds.map(() => '?').join(',')}))`;
          args.push(kind, ...ruleIds);
        }
        clauses.push(`(${findingSearch})`);
      } else {
        clauses.push('url LIKE ?');
        args.push(pattern);
      }
    }
    const page=Math.max(1,Math.floor(Number(query.page)||1)); const pageSize=Math.min(200,Math.max(1,Math.floor(Number(query.pageSize)||50)));
    return {where:`WHERE ${clauses.join(' AND ')}`,args,page,pageSize};
  }
  groups(scanId: string,query: Record<string,unknown>={}): FindingGroup[] {
    const {where,args}=this.filters(scanId,query,'findings');
    return (this.db.prepare(`SELECT group_id,json,COUNT(*) AS n,COUNT(DISTINCT url) AS pages FROM findings ${where} GROUP BY group_id ORDER BY CASE impact WHEN 'critical' THEN 0 WHEN 'serious' THEN 1 WHEN 'moderate' THEN 2 WHEN 'minor' THEN 3 ELSE 4 END,n DESC`).all(...args) as any[]).map(row=>{
      const item=JSON.parse(row.json) as Finding;
      return {id:row.group_id,ruleId:item.ruleId,kind:item.kind,category:item.category,impact:item.impact,help:item.help,description:item.description,helpUrl:item.helpUrl,wcag:item.wcag,occurrences:Number(row.n),pageCount:Number(row.pages)};
    });
  }
  *iterateChecks(scanId: string): Generator<PageCheck> { for(const row of this.db.prepare('SELECT json FROM checks WHERE scan_id=? ORDER BY rowid').iterate(scanId)) yield parse<PageCheck>(row)!; }
  *iterateFindings(scanId: string): Generator<Finding> { for(const row of this.db.prepare('SELECT json FROM findings WHERE scan_id=? ORDER BY rowid').iterate(scanId)) yield parse<Finding>(row)!; }
  saveInspection(item: Inspection): void {this.db.prepare('INSERT INTO inspections VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(item.id,item.scanId,JSON.stringify(item));}
  getInspection(id: string): Inspection|undefined {return parse(this.db.prepare('SELECT json FROM inspections WHERE id=?').get(id));}
  listInspections(scanId: string): Inspection[] {return this.db.prepare('SELECT json FROM inspections WHERE scan_id=? ORDER BY rowid DESC').all(scanId).map(row=>parse<Inspection>(row)!);}
  compare(currentId: string,baselineId: string): Comparison {
    const current=this.getScan(currentId),baseline=this.getScan(baselineId);if(!current||!baseline)throw new Error('Scan not found.');
    const key=(config:ScanConfig)=>JSON.stringify({...config,concurrency:0,minIntervalMs:0,maxRetries:0,speedMode:undefined});
    const compatible=key(current.config)===key(baseline.config);
    const a=new Map<string,{count:number;item:Finding}>(), b=new Map<string,{count:number;item:Finding}>();
    const group=(id:string,map:typeof a)=>{for(const item of this.iterateFindings(id)){const k=JSON.stringify([item.url,item.device,item.ruleId,item.kind,item.category]);const old=map.get(k);map.set(k,{count:(old?.count||0)+1,item});}};
    group(baselineId,a);group(currentId,b);
    const aChecks=new Map([...this.iterateChecks(baselineId)].map(c=>[JSON.stringify([c.url,c.device]),c]));
    const bChecks=new Map([...this.iterateChecks(currentId)].map(c=>[JSON.stringify([c.url,c.device]),c]));
    const aSuccess=new Set([...aChecks].filter(([,c])=>c.status==='completed').map(([key])=>key));
    const bSuccess=new Set([...bChecks].filter(([,c])=>c.status==='completed').map(([key])=>key));
    const coverageChanges:Comparison['coverageChanges']=[];
    for(const key of new Set([...aChecks.keys(),...bChecks.keys()])){
      const before=aChecks.get(key),after=bChecks.get(key),check=(after||before)!;
      if(!compatible||before?.status!=='completed'||after?.status!=='completed')coverageChanges.push({url:check.url,device:check.device,before:before?.status||'not-listed',after:after?.status||'not-listed'});
    }
    const entries:ComparisonEntry[]=[]; const totals={new:0,persistent:0,noLongerDetected:0,coverageChanged:0};
    for(const k of new Set([...a.keys(),...b.keys()])){
      const before=a.get(k),after=b.get(k),item=(after||before)!.item; const pageKey=JSON.stringify([item.url,item.device]);
      let change:ComparisonEntry['change'];
      if(!compatible||!aSuccess.has(pageKey)||!bSuccess.has(pageKey)) {change='coverage-changed';}
      else if(!before){change='new';totals.new++;}else if(!after){change='no-longer-detected';totals.noLongerDetected++;}else{change='persistent';totals.persistent++;}
      entries.push({url:item.url,device:item.device,ruleId:item.ruleId,kind:item.kind,category:item.category,before:before?.count||0,after:after?.count||0,change});
    }
    totals.coverageChanged=coverageChanges.length;
    return {currentId,baselineId,compatible,reason:compatible?undefined:'Browser, engine, viewport or page-state settings differ. Results are shown as changed coverage.',totals,entries,coverageChanges};
  }
  close():void {this.db.close();}
}
