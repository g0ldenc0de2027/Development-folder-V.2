import {closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,unlinkSync,writeSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const [target,mode]=process.argv.slice(2);
if(!target||!['--check','--install'].includes(mode))throw Error('Expected project directory and --check or --install');
const realpath=realpathSync.native??realpathSync;
const canonical=p=>realpath(p);
const samePath=(a,b)=>{
  const x=canonical(a),y=canonical(b);
  return process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
};
const root=canonical(target),src=fileURLToPath(new URL('.',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
if(!samePath(git('rev-parse','--show-toplevel'),root))throw Error('Expected project root');
const sub='2. INFO/Улучшения/Local-CI';
const subRoot=join(root,sub);
const relSub=relative(root,subRoot);
if(!relSub||relSub==='..'||relSub.startsWith('..'+sep)||isAbsolute(relSub))throw Error('Unsafe sub path');
const assertNoSymlink=p=>{
  let stat;
  try{stat=lstatSync(p);}catch(error){if(error?.code==='ENOENT')return;throw error;}
  if(stat.isSymbolicLink())throw Error('Unexpected link');
};
const files=["queue.mjs","evidence.mjs","control.mjs","controller.test.mjs","center.mjs","center.html","operator-session.mjs","build.ps1","sandbox.ps1","guest.ps1","ubuntu/Dockerfile","ubuntu-run.ps1","verify.ps1"];
const checks=['check','check:hygiene','check:coverage','verify:kb-contract'];
files.push('center-runtime.mjs');
const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
if(!checks.every(k=>typeof pkg.scripts?.[k]==='string')||!['.node-version','package-lock.json','spec/spec.md','plan/traceability.csv'].every(k=>existsSync(join(root,k))))throw Error('Unsupported pilot contract');
if(git('ls-files','--',sub)||!git('check-ignore','--',sub+'/queue.sqlite'))throw Error('Expected private runtime directory');
files.push('ubuntu-inputs.mjs');
const writes=[];
for(const file of files){
  const to=join(root,sub,file),data=readFileSync(join(src,file));
  let part=root;
  for(const unit of (sub+'/'+file).split('/')){
    if(unit==='..'||unit===''||isAbsolute(unit))throw Error('Unsafe path');
    part=join(part,unit);
    assertNoSymlink(part);
  }
  if(existsSync(to)){
    if(!readFileSync(to).equals(data))throw Error('Local change: '+file);
  }else writes.push({to,data});
}
if(mode==='--install'){
  const created=[];
  try{
    mkdirSync(join(root,sub,'ubuntu'),{recursive:true});
    for(const file of files){assertNoSymlink(join(root,sub,file));}
    assertNoSymlink(join(root,sub));assertNoSymlink(join(root,sub,'ubuntu'));
    for(const {to,data} of writes){
      const fd=openSync(to,'wx');
      created.push({to,hash:createHash('sha256').update(data).digest('hex'),data});
      try{writeSync(fd,data);}finally{closeSync(fd);}
    }
  }catch(error){
    for(const entry of created)try{
      const stat=lstatSync(entry.to);
      if(stat.isFile()&&!stat.isSymbolicLink()){
        const cur=readFileSync(entry.to);
        if(cur.length===0||createHash('sha256').update(cur).digest('hex')===entry.hash)unlinkSync(entry.to);
      }
    }catch{}
    throw error;
  }
}
console.log(JSON.stringify({mode,files:files.length,missingBefore:writes.length,
  fingerprint:createHash('sha256').update(Buffer.concat(files.map(f=>readFileSync(join(src,f))))).digest('hex')}));
