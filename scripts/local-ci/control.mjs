import {openQueue} from './queue.mjs';
import {loadRun,profile,verify,verifyStored,readCounts,reportHash} from './evidence.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const home=fileURLToPath(new URL('.',import.meta.url));
const [command,sha,option]=process.argv.slice(2);
const queue=openQueue(join(home,'queue.sqlite'));
function run(){
  if(command==='status')return {jobs:queue.list(),history:queue.history()};
  if(command==='recover'&&process.argv[5]==='--worker-stopped'){
    const row=queue.recover(Number(sha),Number(option));
    return {id:row.id,state:row.state};
  }
  if(!['run','enqueue','verify'].includes(command))throw Error('Expected status, enqueue, run, verify or recover');
  if(command==='verify'&&(typeof option!=='string'||!/^[-a-z0-9]+$/.test(option)))throw Error('BAD_RUN_NAME');
  const p=profile(sha);
  const os=process.argv.includes('--ubuntu')?'linux':process.platform;
  const runner=os==='linux'?'ubuntu-run.ps1':'verify.ps1';
  if(command==='verify')return verifyStored(p,os,join(home,'runs',option),queue);
  if(process.argv.slice(4).some(v=>!['--retry','--ubuntu'].includes(v)))throw Error('BAD_OPTION');
  const digest=createHash('sha256').update(p.lock);
  for(const file of [runner,'control.mjs','queue.mjs','evidence.mjs'])digest.update(readFileSync(join(home,file)));
  if(os==='linux') for(const file of ['ubuntu/Dockerfile','ubuntu-inputs.mjs']) digest.update(readFileSync(join(home,file)));
  const row=queue.request(sha,os,digest.digest('hex'),process.argv.includes('--retry'));
  if(command==='enqueue')return {id:row.id,state:row.state};
  if(row.state!=='queued')throw Error('JOB_'+row.state.toUpperCase()+' — use status or explicit --retry');
  const job=queue.claim(row.id);
  let result;
  try{
    const child=spawnSync('pwsh',['-NoProfile','-File',join(home,runner),'-Revision',sha],
      {cwd:home,windowsHide:true,encoding:'utf8',timeout:1200000,maxBuffer:16*1024*1024});
    const folder=child.stdout?.match(/^LOCAL_RUN_ID=([a-f0-9]{12}-[a-f0-9]{8})$/m)?.[1];
    if(child.error||child.status!==0||!folder){
      console.error(child.stdout?.slice(-800),child.stderr?.slice(-500));
      throw Error(child.error?.code||'RUN_FAILED');
    }
    if(!folder.startsWith(sha.slice(0,12)+'-'))throw Error('UNEXPECTED_REPORT');
    const counts=readCounts(child.stdout);
    const data=loadRun(join(home,'runs',folder));
    result={folder,counts,digest:reportHash(data),...verify(profile(sha),os,data)};
  }catch(e){
    queue.finish(job,false,/^[A-Z_]+$/.test(e.message)?e.message:'RUN_ERROR');
    throw e;
  }
  queue.finish(job,true,result.folder,result);
  return result;
}
try{console.log(JSON.stringify(run(),null,2));}
catch(e){console.error(e.message);process.exitCode=1;}
finally{queue.close();}
