import fs from 'node:fs'
import path from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'

function sandboxClosed(pid) {
  if(process.platform!=='win32'||!Number.isSafeInteger(pid)||pid<1)return false
  const list=spawnSync(path.join(process.env.SystemRoot,'System32','tasklist.exe'),
    ['/FO','CSV','/NH'],{encoding:'utf8',timeout:8000,windowsHide:true})
  if(list.status!==0 || list.error)return false
  const rows=list.stdout.trim().split(/\r?\n/).map(line=>/^"([^"]+)","(\d+)",/.exec(line))
  return rows.some(row=>row && Number(row[2])===process.pid) &&
    rows.every(row=>row && Number(row[2])!==pid && !/^WindowsSandbox/i.test(row[1]))
}

function statusFile(file) {
  try {
    const stat=fs.lstatSync(file)
    if(!stat.isFile() || stat.size>8)return
    const fd=fs.openSync(file,'r')
    try{
      const data=Buffer.alloc(9)
      const value=data.toString('utf8',0,fs.readSync(fd,data))
      if(['PASS','FAIL','BLOCKED'].includes(value))return value
    }finally{fs.closeSync(fd)}
  }catch{ /* guest has not published a complete result */ }
}

// The caller only removes a slot immediately on CLOSED. The guest can write
// its result directory, never this host-side retention record.
export async function sandboxRun(lock,exe,config,file,{launch=spawn,closed=sandboxClosed,wait=delay}={}) {
  let child,failed=false,diagnostic
  try{child=launch(exe,[config],{stdio:'ignore'})}
  catch{return {status:'BLOCKED',reason:'SANDBOX_START',cleanup:'CLOSED'}}
  child.once('error',()=>{failed=true})
  child.unref()
  for(let i=0;i<300;i++){
    await wait(1000)
    if(failed)break
    diagnostic=statusFile(file)
    if(diagnostic)break
  }
  const pid=child.pid
  let stopped=failed && !pid
  // Keep the shutdown window bounded even on a stalled tasklist.
  const until=Date.now()+90000
  for(let i=0;i<18 && !stopped && Date.now()<until;i++){
    await wait(5000)
    stopped=closed(pid)
  }
  if(!stopped && Number.isSafeInteger(pid) && pid>0){
    fs.writeFileSync(path.join(lock,'.sandbox-pending'),String(pid),{flag:'wx'})
  }
  const cleanup=stopped?'CLOSED':'PENDING'
  return diagnostic?{status:'UNVERIFIED',diagnostic,cleanup}:
    {status:'BLOCKED',reason:failed?'SANDBOX_START':'SANDBOX_TIMEOUT',cleanup}
}

// Only called under the admission lock. Never infer termination from age.
export function reap(root,closed=sandboxClosed,absent=containerAbsent){
  for(let i=0;i<4;i++){
    const slot=path.join(root,'slot-'+i)
    if(!fs.lstatSync(slot,{throwIfNoEntry:false})?.isDirectory())continue
    const pending=path.join(slot,'.docker-pending')
    const docker=fs.lstatSync(pending,{throwIfNoEntry:false})
    if(docker){
      if(!docker.isFile() || docker.size>2048)continue
      const [token,endpoint]=fs.readFileSync(pending,'utf8').split('\n')
      if(/^df-[a-f0-9]{32}$/.test(token) && /^(npipe|unix):/.test(endpoint) &&
        absent(token,endpoint))fs.rmSync(slot,{recursive:true})
      continue
    }
    const marker=path.join(slot,'.sandbox-pending')
    const stat=fs.lstatSync(marker,{throwIfNoEntry:false})
    if(!stat?.isFile()||stat.size>10)continue
    const pid=fs.readFileSync(marker,'ascii')
    if(/^[1-9][0-9]{0,9}$/.test(pid) && closed(Number(pid)))fs.rmSync(slot,{recursive:true})
  }
}

function containerQuery(token){
  return ['ps','-aq','--no-trunc','--filter','label=df.slot='+token,'--filter','name=^/'+token+'$']
}

// A subsequent command may release a reservation but never kill a prior worker.
function containerAbsent(token,endpoint){
  if(process.env.DOCKER_HOST)return false
  const opts={encoding:'utf8',timeout:3000,windowsHide:true}
  const ctx=spawnSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],opts)
  if(ctx.status!==0 || ctx.stdout.trim()!==endpoint)return false
  const result=spawnSync('docker',['--host',endpoint,...containerQuery(token)],opts)
  return result.status===0 && !result.error && result.stdout.trim()===''
}

export function stopContainer(token,execute){
  if(!/^df-[a-f0-9]{32}$/.test(token))return false
  const query=containerQuery(token)
  const find=()=>{
    const r=execute(query)
    return r.status===0 && !r.error?r.stdout.trim():null
  }
  const id=find()
  if(id==='')return true
  if(!id || !/^[a-f0-9]{64}$/.test(id))return false
  execute(['rm','-f',id])
  return find()===''
}
