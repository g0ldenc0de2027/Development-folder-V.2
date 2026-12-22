import {execFileSync,spawn} from 'node:child_process';

export function project(root,run=execFileSync){
  const git=(...args)=>run('git',args,{cwd:root,encoding:'utf8',timeout:5000,windowsHide:true}).trim();
  const url=git('remote','get-url','origin');
  const match=/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url);
  if(!match||/\/\.{1,2}$/.test(match[1]))throw Error('UNSUPPORTED_ORIGIN');
  const branch=git('branch','--show-current');
  if(!branch||branch.startsWith('-')||/[\s:]/.test(branch))throw Error('BRANCH_REQUIRED');
  return {repo:match[1],branch,sha:git('rev-parse','HEAD')};
}

export function lookup(root,run=execFileSync){
  const context=project(root,run);
  const {repo,branch}=context;
  const fields='number,headRefName,headRefOid,baseRefOid,state,isDraft,isCrossRepository,statusCheckRollup';
  const rows=JSON.parse(run('gh',['pr','list','--repo','github.com/'+repo,'--head='+branch,
    '--state','open','--limit','2','--json',fields],{cwd:root,timeout:20000,encoding:'utf8',windowsHide:true}));
  if(rows.length!==1||rows[0].isCrossRepository!==false||rows[0].headRefName!==branch)throw Error('NO_UNIQUE_PR');
  const [data]=rows;
  return {...context,number:data.number,head:data.headRefOid,base:data.baseRefOid,state:data.state,draft:data.isDraft,
    checks:data.statusCheckRollup.map(c=>[c.name||c.context,c.conclusion||c.status||c.state]),at:new Date().toISOString()};
}

export function runWorker(home,args,done,start=spawn){
  let finished=false;
  function finish(result){
    if(finished)return;
    finished=true;
    done(result);
  }
  try{
    const child=start(process.execPath,args,{cwd:home,windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.once('error',()=>finish('Worker error'));
    child.once('close',(code,signal)=>finish(code===0?'PASS':'FAIL · '+(signal||code||'unknown')));
    child.stdout?.resume();
    child.stderr?.resume();
  }catch{finish('Worker error');}
}
