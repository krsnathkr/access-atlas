import '../scripts/browser-env.mjs';
import express from 'express';
import path from 'node:path';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import * as tls from 'node:tls';
import { chromium } from 'playwright';
import { Store } from './store.js';
import { importSitemap } from './sitemap.js';
import { ScanQueue } from './queue.js';
import { PageAuditor } from './scanner.js';
import { exportCsv, exportJson, htmlReport } from './reports.js';
import { inspectPage } from './inspections.js';
import type { FindingPreview, Inspection } from '../shared/types.js';

// Use the OS trust store as well as Node roots for institution-managed computers.
if('setDefaultCACertificates' in tls && 'getCACertificates' in tls) {
  tls.setDefaultCACertificates([...tls.getCACertificates('default'),...tls.getCACertificates('system')]);
}
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir=path.resolve(process.env.DATA_DIR||path.join(root,'data'));
mkdirSync(dataDir,{recursive:true});
const lockPath=path.join(dataDir,'service.lock');
function acquireLock():void{
  try{const fd=openSync(lockPath,'wx');writeFileSync(fd,String(process.pid));closeSync(fd);}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    const pid=Number(readFileSync(lockPath,'utf8'));
    try{process.kill(pid,0);throw new Error('Another Access Atlas service is using this data folder. Open its dashboard or stop it before starting another.');}
    catch(failure){if((failure as NodeJS.ErrnoException).code!=='ESRCH')throw failure;}
    unlinkSync(lockPath);const fd=openSync(lockPath,'wx');writeFileSync(fd,String(process.pid));closeSync(fd);
  }
}
acquireLock();
const store=new Store(dataDir);const auditor=new PageAuditor();const queue=new ScanQueue(store,auditor);queue.boot();
let activePreview: AbortController | undefined;
const app=express();app.disable('x-powered-by');
const port=Number(process.env.PORT||4317);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('PORT must be between 1024 and 65535.');
app.use((req,res,next)=>{
  const host=req.headers.host||'';
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(host))return res.status(403).json({error:'This service accepts local dashboard requests only.'});
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');
  if(['POST','PATCH','DELETE','PUT'].includes(req.method)){
    const origin=req.headers.origin;
    if(origin&&origin!==`http://${host}`)return res.status(403).json({error:'Cross-origin changes are not accepted.'});
    if(req.headers['sec-fetch-site']==='cross-site')return res.status(403).json({error:'Cross-site changes are not accepted.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Send request bodies as application/json.'});
  }
  next();
});
app.use(express.json({limit:'75mb'}));
app.get('/api/health',(_req,res)=>res.json({ok:true,browserReady:existsSync(process.env.CHROME_EXECUTABLE_PATH||chromium.executablePath()),version:'1.1.0',dataDir}));
app.post('/api/inventories',async(req,res)=>res.status(201).json(store.saveInventory(await importSitemap(req.body||{}))));
app.get('/api/inventories/:id',(req,res)=>{const item=store.getInventory(req.params.id);return item?res.json(item):res.status(404).json({error:'Inventory not found.'});});
app.get('/api/scans',(_req,res)=>res.json(store.listScans()));
app.post('/api/scans',(req,res)=>{
  const inventory=store.getInventory(String(req.body?.inventoryId||''));if(!inventory)return res.status(404).json({error:'Inventory not found. Import a sitemap first.'});
  return res.status(201).json(store.createScan(inventory,typeof req.body.name==='string'?req.body.name:undefined));
});
app.use('/api/scans/:id',(req,res,next)=>{if(!store.getScanState(req.params.id))return res.status(404).json({error:'Scan not found.'});next();});
app.get('/api/scans/:id',(req,res)=>res.json(store.getScan(req.params.id)));
app.get('/api/scans/:id/speed',(req,res)=>res.json(queue.speed(req.params.id)));
app.patch('/api/scans/:id/concurrency',(req,res)=>{
  if(req.body?.mode!==undefined){
    if(req.body.concurrency!==undefined)throw new Error('Send mode or concurrency, not both.');
    queue.setSpeedMode(req.params.id,req.body.mode);
  }else queue.setConcurrency(req.params.id,req.body?.concurrency);
  res.json(store.getScan(req.params.id));
});
app.post('/api/scans/:id/start',async(req,res)=>{await queue.start(req.params.id);res.json(store.getScan(req.params.id));});
app.post('/api/scans/:id/resume',async(req,res)=>{await queue.start(req.params.id);res.json(store.getScan(req.params.id));});
app.post('/api/scans/:id/pause',(req,res)=>{queue.pause(req.params.id);res.json(store.getScan(req.params.id));});
app.post('/api/scans/:id/cancel',(req,res)=>{queue.cancel(req.params.id);res.json(store.getScan(req.params.id));});
app.post('/api/scans/:id/recheck',(req,res)=>{
  res.status(201).json(store.createRecheck(req.params.id,{checkIds:req.body?.checkIds,exactChecks:req.body?.exactChecks,httpStatus:req.body?.httpStatus}));
});
app.get('/api/scans/:id/checks',(req,res)=>res.json(store.checks(req.params.id,req.query)));
app.get('/api/scans/:id/folder-checks',(req,res)=>res.json([...store.iterateChecks(req.params.id)].map(({id,scanId,url,device,status,title,error,warnings,attempts,violationCount,reviewCount})=>({id,scanId,url,device,status,title,error,warnings:warnings||[],attempts,violationCount,reviewCount}))));
app.get('/api/scans/:id/checks/:checkId',(req,res)=>{
  const check=store.getCheck(req.params.checkId);if(!check||check.scanId!==req.params.id)return res.status(404).json({error:'Page check not found.'});
  return res.json({check,findings:store.findingsForCheck(check.id)});
});
app.get('/api/scans/:id/groups',(req,res)=>res.json(store.groups(req.params.id,req.query)));
app.get('/api/scans/:id/groups/:groupId/pages',(req,res)=>res.json(store.findingPages(req.params.id,req.params.groupId,req.query)));
app.get('/api/scans/:id/findings',(req,res)=>res.json(store.findings(req.params.id,req.query)));
app.post('/api/scans/:id/findings/:findingId/preview', async (req, res) => {
  const scan = store.getScanState(req.params.id);
  const finding = store.getFinding(req.params.id, req.params.findingId);
  const check = finding && store.getCheck(finding.checkId);
  if (!scan || !finding || !check || check.scanId !== scan.id) {
    return res.status(404).json({ error: 'Saved finding not found.' });
  }
  if (activePreview) {
    return res.status(409).json({ error: 'A page preview is already loading. Try again in a moment.' });
  }
  const controller = new AbortController();
  const cancel = () => { if (!res.writableEnded) controller.abort(); };
  activePreview = controller;
  res.once('close', cancel);
  res.setHeader('Cache-Control', 'no-store');
  try {
    const capture = await auditor.previewFinding(check, scan.config, finding, dataDir, controller.signal);
    if (controller.signal.aborted || res.destroyed) return;
    const preview: FindingPreview = {
      status: capture.status === 'ready' ? 'highlighted' : capture.status === 'failed' ? 'unavailable' : capture.status,
      message: capture.message ?? 'The outline marks the saved finding’s location on the current page.',
      scannedAt: check.endedAt ?? check.startedAt,
      ...(capture.image && {
        capturedAt: capture.capturedAt ?? new Date().toISOString(),
        image: {
          dataUrl: `data:${capture.image.mimeType};base64,${capture.image.base64}`,
          width: capture.image.width,
          height: capture.image.height
        }
      }),
      ...(capture.target && { highlight: capture.target })
    };
    return res.json(preview);
  } finally {
    res.removeListener('close', cancel);
    activePreview = undefined;
  }
});
app.get('/api/scans/:id/compare/:baselineId',(req,res)=>res.json(store.compare(req.params.id,req.params.baselineId)));
async function snapshotExport(id:string,work:(snapshot:Store)=>Promise<void>|void):Promise<void>{
  const snapshot=new Store(dataDir,true);snapshot.db.exec('BEGIN');
  try{await work(snapshot);}finally{snapshot.db.exec('ROLLBACK');snapshot.close();}
}
app.get('/api/scans/:id/export.csv',async(req,res)=>snapshotExport(req.params.id,snapshot=>exportCsv(snapshot,req.params.id,res)));
app.get('/api/scans/:id/export.json',async(req,res)=>snapshotExport(req.params.id,snapshot=>exportJson(snapshot,req.params.id,res)));
app.get('/api/scans/:id/report.html',async(req,res)=>snapshotExport(req.params.id,snapshot=>{res.type('html').send(htmlReport(snapshot,req.params.id));}));
app.get('/api/scans/:id/inspections',(req,res)=>res.json(store.listInspections(req.params.id)));
let shuttingDown=false;
app.post('/api/scans/:id/inspections',async(req,res)=>{
  const check=store.getCheck(String(req.body?.checkId||''));if(!check||check.scanId!==req.params.id)return res.status(404).json({error:'Page check not found.'});
  if(store.listScans().some(s=>store.listInspections(s.id).some(i=>i.status==='running')))return res.status(409).json({error:'An inspection is already running. Wait for it to finish.'});
  const item:Inspection={id:randomUUID(),scanId:req.params.id,checkId:check.id,url:check.url,device:check.device,createdAt:new Date().toISOString(),status:'running',reports:[]};
  const unresolvedDirectory=path.join(dataDir,'inspections',item.id);mkdirSync(unresolvedDirectory,{recursive:true});
  const directory=realpathSync(unresolvedDirectory);store.saveInspection(item);
  void inspectPage(check,directory).then(result=>{
    if(shuttingDown)return;
    item.status='completed';item.summary=result.summary;
    item.reports=result.files.filter(file=>path.dirname(path.resolve(file))===directory).map(file=>({name:path.basename(file),url:`/api/inspections/${item.id}/files/${encodeURIComponent(path.basename(file))}`}));
    if(!item.reports.some(file=>file.name.endsWith('.json'))||!item.reports.some(file=>file.name.endsWith('.html')))throw new Error('Inspection did not save both full JSON and HTML reports.');
    store.saveInspection(item);
  }).catch(error=>{if(shuttingDown)return;store.saveInspection({...item,status:'failed',error:(error as Error).message});});
  return res.status(202).json(item);
});
app.get('/api/inspections/:id/files/:name',(req,res)=>{
  const inspection=store.getInspection(req.params.id);const name=req.params.name;
  if(!inspection||path.basename(name)!==name||!inspection.reports.some(file=>file.name===name))return res.status(404).json({error:'Inspection file not found.'});
  res.setHeader('Content-Security-Policy',"default-src 'self' data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; sandbox allow-scripts allow-modals");
  res.sendFile(path.join(dataDir,'inspections',inspection.id,name));
});
app.use('/api',(_req,res)=>res.status(404).json({error:'API endpoint not found.'}));
const production=process.argv.includes('--production');
let vite:Awaited<ReturnType<typeof import('vite')['createServer']>>|undefined;
if(production){
  if(!existsSync(path.join(root,'dist','index.html')))throw new Error('Build the dashboard first: npm run build');
  app.use((_req,res,next)=>{res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'");next();});
  app.use(express.static(path.join(root,'dist')));
  app.get(/.*/,(_req,res)=>res.sendFile(path.join(root,'dist','index.html')));
}else{
  const {createServer}=await import('vite');vite=await createServer({root,server:{middlewareMode:true},appType:'spa'});app.use(vite.middlewares);
}
app.use((error:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
  if(res.headersSent){res.end();return;}
  const status=error.status||400;res.status(status>=400&&status<600?status:500).json({error:error.message||'Unexpected service error.'});
});
const server=app.listen(port,'127.0.0.1',()=>console.log(`\n  Access Atlas\n  Local: http://127.0.0.1:${port}\n  Results: ${dataDir}\n  Closing the browser tab does not stop scans. Ctrl+C pauses the service.\n`));
server.on('error',error=>{console.error(error);void shutdown();});
async function shutdown():Promise<void>{
  if(shuttingDown)return;shuttingDown=true;
  console.log('Pausing scans and saving progress…');server.close();
  activePreview?.abort();
  await queue.close();await vite?.close();store.close();
  try{if(readFileSync(lockPath,'utf8')===String(process.pid))unlinkSync(lockPath);}catch{}
  process.exit(0);
}
process.on('SIGINT',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
