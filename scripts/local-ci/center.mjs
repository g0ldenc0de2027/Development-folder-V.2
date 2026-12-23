import {createServer} from 'node:http';
import {execFileSync,spawn} from 'node:child_process';
import {nonce,operatorSession} from './operator-session.mjs';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lookup,project,runWorker} from './center-runtime.mjs';
import {openQueue} from './queue.mjs';
import {profile,verifyStored,runDirs} from './evidence.mjs';
const home=fileURLToPath(new URL('.',import.meta.url));
const root=join(home,'../../..');
const db=openQueue(join(home,'queue.sqlite'));
const git=()=>execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
const approved=new Set(process.argv.slice(2));
for(const sha of approved)if(!/^[0-9a-f]{40}$/.test(sha))throw Error('Use explicit reviewed SHAs');
let active=null,remote=null,last=null,seen;
const pending=[];
export function observe(sha){
  if(seen===sha)return;
  seen=sha;
  pending.length=0;
  if(approved.has(sha))pending.push('windows','ubuntu');
}
function tick(){
  try{
    const sha=git();
    observe(sha);
    if(!active&&pending.length&&approved.has(sha))launch(pending.shift(),sha,false);
  }catch{last='Git unavailable';}
}
function launch(os,sha,retry){
  if(active||sha!==git())throw Error('Busy or revision changed');
  active=os;
  const args=['control.mjs','run',sha];
  if(os==='ubuntu')args.push('--ubuntu');
  if(retry)args.push('--retry');
  runWorker(home,args,result=>{
    last=os+' · '+sha.slice(0,10)+' · '+result;
    active=null;
  },spawn);
}
function sync(){
  remote=null;
  try{remote=lookup(root);}
  catch{last='Нет однозначного открытого PR. Проверьте ветку, origin и доступ к GitHub.';}
}
function state(){
  const sha=git(),p=profile(sha);
  if(remote){
    try{
      const current=project(root);
      if(current.repo!==remote.repo||current.branch!==remote.branch||sha!==remote.sha)remote=null;
    }catch{remote=null;}
  }
  const runs=[];
  for(const f of runDirs(home)){
    if(!f.isDirectory()||!f.name.startsWith(sha.slice(0,12)+'-')||!/^\w{12}-[a-f0-9]{8}$/.test(f.name))continue;
    const dir=join(home,'runs',f.name);
    if(!existsSync(join(dir,'summary.json')))continue;
    let os='?',at='',status='INCOMPLETE',coverage=null;
    try{
      const summary=JSON.parse(readFileSync(join(dir,'summary.json'),'utf8'));
      os=summary.isolation||summary.platform;at=summary.finished;
      if(summary.result!=='LOCAL_PASS')status=summary.result+' · '+summary.stage;
      else{
        const result=verifyStored(p,summary.platform==='Unix'?'linux':'win32',dir,db);
        status='LOCAL_PASS';coverage=result.percent;
      }
    }catch(e){status=e.message==='UNCONFIRMED_RUN'?'UNCONFIRMED':'INVALID';}
    runs.push({id:f.name,os,at,status,coverage});
  }
  const builds=join(home,'builds',sha);
  return {sha,runs:runs.sort((a,b)=>String(b.at).localeCompare(String(a.at))),active,last,auto:approved.has(sha),pending,
    remote,jobs:db.list(),builds:existsSync(builds)?readdirSync(builds).filter(f=>/^\d{14}\.sha256\.json$/.test(f)):[]};
}
const server=createServer((req,res)=>{
  const host='127.0.0.1:'+server.address().port;
  const scriptNonce=nonce();
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+scriptNonce+"'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  if(req.headers.host!==host){res.writeHead(403);return res.end();}
  if(req.method==='GET'&&req.url==='/'){
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.end(readFileSync(join(home,'center.html'),'utf8').replaceAll('NONCE_TOKEN',scriptNonce));
  }
  if(!authorized(req.headers['x-local'])||req.method!=='POST'||req.headers.origin!=='http://'+host){res.writeHead(403);return res.end();}
  try{
    if(req.url==='/sync')sync();
    else if(['/windows','/ubuntu'].includes(req.url)){
      const sha=req.headers['x-revision'];
      if(!approved.has(sha))throw Error('Approval required');
      launch(req.url.slice(1),sha,true);
    }else if(req.url!=='/status')throw Error();
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(state()));
  }catch{res.writeHead(409);res.end('Unavailable');}
});
const authorized=operatorSession(server);
server.listen(0,'127.0.0.1',()=>{console.log('http://127.0.0.1:'+server.address().port);tick();setInterval(tick,10000);});
