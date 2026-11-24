import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const action=process.argv[2]||'status';
if(!['status','stop'].includes(action))throw new Error('Use npm run status or npm run stop.');
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const directory=path.resolve(process.env.DATA_DIR||path.join(root,'data'));
let pid;
try{pid=Number(await readFile(path.join(directory,'service.lock'),'utf8'));if(!Number.isInteger(pid)||pid<=0)throw new Error('Invalid service PID.');process.kill(pid,0);}
catch(error){if(error.code==='ENOENT'||error.code==='ESRCH'){console.log('Access Atlas is stopped. Start it with npm start.');process.exit(0);}throw error;}
if(action==='status'){console.log(`Access Atlas is running (PID ${pid}). Open http://127.0.0.1:${process.env.PORT||4317}`);}
else{
  process.kill(pid,'SIGTERM');
  for(let attempt=0;attempt<150;attempt++){
    try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH'){console.log('Access Atlas stopped. Interrupted scans are saved and can be resumed after npm start.');process.exit(0);}throw error;}
    await delay(100);
  }
  console.log('Stop requested. The service is still closing its browser processes; scan progress has been saved.');
}
