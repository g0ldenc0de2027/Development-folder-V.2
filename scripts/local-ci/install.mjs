import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const [target,mode]=process.argv.slice(2);
if(!target||!['--check','--install'].includes(mode))throw Error('Expected project directory and --check or --install');
const root=realpathSync(target),src=fileURLToPath(new URL('.',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
if(realpathSync(git('rev-parse','--show-toplevel'))!==root)throw Error('Expected project root');
const sub='2. INFO/Улучшения/Local-CI';
const files=["queue.mjs","evidence.mjs","control.mjs","controller.test.mjs","center.mjs","center.html","build.ps1","sandbox.ps1","guest.ps1","ubuntu/Dockerfile","ubuntu-run.ps1","verify.ps1"];
const checks=['check','check:hygiene','check:coverage','verify:kb-contract'];
files.push('center-runtime.mjs');
const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
if(!checks.every(k=>typeof pkg.scripts?.[k]==='string')||!['.node-version','package-lock.json','spec/spec.md','plan/traceability.csv'].every(k=>existsSync(join(root,k))))throw Error('Unsupported pilot contract');
if(git('ls-files','--',sub)||!git('check-ignore','--',sub+'/queue.sqlite'))throw Error('Expected private runtime directory');
const writes=[];
for(const file of files){
  const to=join(root,sub,file),data=readFileSync(join(src,file));
  let part=root;
  for(const unit of (sub+'/'+file).split('/')){
    part=join(part,unit);
    if(existsSync(part)&&lstatSync(part).isSymbolicLink())throw Error('Unexpected link');
  }
  if(existsSync(to)){
    if(!readFileSync(to).equals(data))throw Error('Local change: '+file);
  }else writes.push({to,data});
}
if(mode==='--install'){
  mkdirSync(join(root,sub,'ubuntu'),{recursive:true});
  for(const {to,data} of writes)writeFileSync(to,data,{flag:'wx'});
}
console.log(JSON.stringify({mode,files:files.length,missingBefore:writes.length,
  fingerprint:createHash('sha256').update(Buffer.concat(files.map(f=>readFileSync(join(src,f))))).digest('hex')}));
