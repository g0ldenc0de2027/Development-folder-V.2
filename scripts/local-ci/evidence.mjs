import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});
const hash=text=>createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
function check(ok,reason){if(!ok)throw new Error(reason);}
const MAX_WSL_CLOCK_SKEW_MS=5000;
export function profile(sha){
  check(/^[0-9a-f]{40}$/.test(sha)&&git('rev-parse','HEAD').trim()===sha,'STALE_HEAD');
  const content=path=>git('show',sha+':'+path);
  return {sha,node:content('.node-version').trim(),spec:hash(content('spec/spec.md')),
    matrix:hash(content('plan/traceability.csv')),lock:hash(content('package-lock.json')),
    files:git('ls-tree','-r','--name-only','-z',sha,'--','src','desktop').split('\0')
      .filter(f=>/\.(?:mjs|cjs|js)$/.test(f)).sort()};
}
export function readCounts(output){
  check(typeof output==='string','MISSING_COUNTS');
  const counts={},text=output.replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  for(const key of ['tests','pass','fail','skipped','cancelled','todo']){
    const matches=[...text.matchAll(new RegExp('^(?:\u2139|#) +'+key+' +(\\d+) *$','gm'))];
    check(matches.length===1,'MISSING_COUNTS');
    counts[key]=Number(matches[0][1]);
  }
  validateCounts(counts);
  return counts;
}
function validateCounts(c){
  check(c&&Number.isSafeInteger(c.tests)&&c.tests>0&&c.pass===c.tests&&
    c.fail===0&&c.skipped===0&&c.cancelled===0&&c.todo===0,'INCOMPLETE_TESTS');
}
export function reportHash(data){
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export function verifyStored(p,os,dir,queue){
  const data=loadRun(dir);
  const receipt=queue.receipt(p.sha,os,basename(dir));
  check(receipt&&receipt.digest===reportHash(data),'UNCONFIRMED_RUN');
  const counts=JSON.parse(receipt.counts);
  validateCounts(counts);
  return {counts,...verify(p,os,data)};
}
export function runDirs(home){
  try{return readdirSync(join(home,'runs'),{withFileTypes:true});}
  catch(e){if(e.code==='ENOENT')return [];throw e;}
}
export function loadRun(dir){
  const load=name=>JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'));
  return {summary:load('summary'),trace:load('trace'),coverage:load('coverage')};
}
export function verify(p,os,{summary:s,trace:t,coverage:c}){
  check(['win32','linux'].includes(os)&&c.os===os&&s.platform===(os==='win32'?'Win32NT':'Unix'),'WRONG_OS');
  check([s.revision,c.revision,t.revision,t.sourceRevision,c.job.sourceRevision].every(x=>x===p.sha),'REVISION');
  check(s.node===p.node&&s.expectedNode===p.node&&c.node==='v'+p.node,'TOOLCHAIN');
  check(c.browser.status==='PASS','BROWSER_FAILED');
  check(s.result==='LOCAL_PASS'&&s.stage==='verify','LOCAL_RUN_FAILED');
  check(t.specSha256===p.spec&&t.matrixSha256===p.matrix&&t.mappingStatus==='PASS'&&
    Array.isArray(t.issues)&&!t.issues.length&&t.scope==='local','TRACE');
  check(c.schemaVersion===1&&t.schemaVersion===1&&c.job.scope==='local'&&c.dirty===false&&
    c.testExitCode===0&&c.runtimeCoverage==='PASS'&&c.threshold===80&&c.browser.status==='PASS','GATE');
  check(p.files.length&&JSON.stringify(c.files.map(x=>x.file).sort())===JSON.stringify(p.files),'INVENTORY');
  let hits=0,total=0;
  for(const {line} of c.files){
    check(Number.isSafeInteger(line.covered)&&Number.isSafeInteger(line.total)&&line.covered>=0&&line.covered<=line.total,'BAD_COUNTS');
    hits+=line.covered;
    total+=line.total;
  }
  const percent=Number((hits*100/total).toFixed(2));
  check(total>0&&hits*100>=80*total&&c.totals.line.covered===hits&&c.totals.line.total===total&&
    c.totals.line.percent===percent&&s.linePercent===percent,'COVERAGE');
  const times=[s.started,t.timestamp,c.timestamp,s.finished].map(Date.parse);
  const skew=os==='linux'?MAX_WSL_CLOCK_SKEW_MS:0;
  check(times.every(Number.isFinite)&&times[2]>=times[1]&&times[3]>=times[0]&&
    Math.max(-skew,times[2]-times[3])<=Math.min(skew,times[1]-times[0]),'TIMESTAMPS');
  return {os,sha:p.sha,node:s.node,files:p.files.length,hits,total,percent,lock:p.lock};
}
