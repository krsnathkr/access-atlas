# Local API contract

All endpoints under /api. JSON errors {error:string}. Mutating JSON requests need Content-Type application/json. UI same origin. Paginated endpoints use ?page=1&pageSize=50 (max 200). Types in shared/types.ts.

- GET /health => {ok:true,browserReady:boolean,version:string,dataDir:string}
- POST /inventories body {url:string} OR {xml:string,filename:string} OR {base64:string,filename:string} (.gz) => Inventory (includes urls)
- GET /inventories/:id => Inventory
- POST /scans body {inventoryId:string,name?:string} => Scan (draft)
- GET /scans => Scan[] (newest first)
- GET /scans/:id => Scan
- POST /scans/:id/start|pause|resume|cancel body {} => Scan
- PATCH /scans/:id/concurrency body {concurrency:number} (integer 1–16, selects manual mode) OR {mode:"auto"} OR {mode:"manual"} => Scan; updates speed on draft, paused, or running scans; finished scans are rejected. Switching to manual restores the saved config.concurrency.
- GET /scans/:id/speed => SpeedStatus {mode:"auto"|"manual",workers:number,active:number,intervalMs:number,cpuPercent:number,memoryAvailableMb:number,reason:string}; current dispatch capacity and host resource status. intervalMs is the minimum spacing between starts per origin, not an audit timeout.
- POST /scans/:id/recheck body {checkIds?:string[],exactChecks?:boolean} => Scan (new draft using the latest audit policy; original history is retained). By default, selected IDs recheck their unique URLs at all saved configured devices; no IDs recheck the entire source inventory. With exactChecks:true, checkIds is required and only the selected URL/device pairs are created, deduplicating repeated IDs. pageCount counts unique selected URLs; checkCount counts actual pairs. The new inventory, scan and checks are saved atomically. Saved device settings are retained, so a later recheck without exactChecks remains URL-scoped even when its source was an exact recheck.
- GET /scans/:id/checks?status=&search=&page=&pageSize= => Paged<PageCheck>
- GET /scans/:id/checks/:checkId => {check:PageCheck,findings:Finding[]}
- GET /scans/:id/groups?kind=&category=&impact=&search= => FindingGroup[]
- GET /scans/:id/findings?groupId=&kind=&category=&impact=&search=&page=&pageSize= => Paged<Finding>
- GET /scans/:id/compare/:baselineId => Comparison
- GET /scans/:id/export.csv|export.json|report.html => downloadable file (HTML opens for print)
- POST /scans/:id/inspections body {checkId:string} => Inspection (async)
- GET /scans/:id/inspections => Inspection[]
- GET /inspections/:id/files/:name => saved HTML or JSON report

Worker module server/scanner.ts exports PageAuditor class with async metadata():Promise<ScanConfig['versions']>, async audit(check:PageCheck,config:ScanConfig,signal?:AbortSignal):Promise<AuditOutcome>, async close():Promise<void>. Imports assertSafeUrl from ./safety.js (async, returns URL). Local test pages allowed only with ALLOW_LOCAL_TESTS=1. Root implements queue/store/API/sitemap/security/reports; scanner agent implements scanner.ts and inspections.ts.

Inspection module server/inspections.ts exports async inspectPage(check:PageCheck, directory:string):Promise<{summary:unknown;files:string[]}>; files are absolute HTML/JSON paths under directory. Uses app-owned Chrome MCP stdio client, no AI key. Root persists inspection status and serves files by basename only.

New scans default to config.speedMode="auto". Missing speedMode on saved scans means manual; config.concurrency always retains the saved manual limit. Automatic dispatch starts with four workers and a 1000 ms interval, then adapts using host resources and completed checks, up to a hardware-bounded 16 workers and no less than 150 ms between starts. Site rate limits and errors reduce speed. Audit rules and page readiness timings are unchanged; throughput depends on the computer and website.
