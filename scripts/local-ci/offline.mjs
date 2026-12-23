import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {reap,sandboxRun,stopContainer} from './offline-lifecycle.mjs'
import { pathToFileURL } from 'node:url'

const GiB = 2 ** 30
const check = (ok, message) => { if (!ok) throw new Error(message) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const hex = /^[0-9a-f]{64}$/
const regular = file => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()
export function digest(file) {
  check(regular(file), 'FILE')
  const hash = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    let n
    while ((n = fs.readSync(fd, buffer))) hash.update(buffer.subarray(0, n))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

export function capacity(cpu, free, disk, load) {
  return Math.max(0, Math.min(4, Math.floor((cpu - load) / 2),
    Math.floor((free / GiB - 2) / 4), Math.floor((disk / GiB - 1) / 4)))
}
function snapshot() { return os.cpus().map(c => [c.times.idle, Object.values(c.times).reduce((a,b)=>a+b)]) }
function resources(root) {
  const a = snapshot()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
  const b = snapshot()
  const delta = i => b.reduce((s,v,j)=>s+v[i]-a[j][i],0)
  const cpu = os.availableParallelism(), free = os.freemem()
  const { bavail, bsize } = fs.statfsSync(root)
  const disk = bavail*bsize, load = cpu*(1-delta(0)/Math.max(1,delta(1)))
  return { cpu, load, free, disk, slots: capacity(cpu,free,disk,load) }
}

import { commands, version, checkLayout, sourceFile } from './offline-tools.mjs'
function catalog() { return read(new URL('../../config/project-profiles.json',import.meta.url)).profiles }
export function requirements(profiles) {
  const tools = {}
  check(Array.isArray(profiles) && profiles.length, 'PROFILE')
  for (const id of profiles) {
    const entry = catalog().find(p => p.id === id)
    check(entry,'PROFILE')
    Object.assign(tools,entry.miseTools)
    if (id === 'flutter-app') tools.flutter = ''
    if (['db-stack','docker-infra'].includes(id)) tools['docker-compose']='2'
  }
  return tools
}
export function compatible(required, versions) {
  return Object.entries(required).every(([k,v]) => typeof versions[k]==='string' &&
    /^\d+\.\d+(\.\d+)?$/.test(versions[k]) && (!v || versions[k]===v || versions[k].startsWith(v+'.')))
}
function doctor(root) {
  const versions = {}
  for (const tool of Object.keys(commands)) versions[tool] = version(tool,os.homedir(),{
    ...process.env, COREPACK_ENABLE_NETWORK:'0', GOTOOLCHAIN:'local', FLUTTER_SUPPRESS_ANALYTICS:'true'
  }) ?? null
  return { ...resources(root), versions, profiles:catalog().map(({id})=>({
    id, required:requirements([id]), hostMatch:compatible(requirements([id]),versions)
  })), ubuntu:spawnSync('docker',['info'],{timeout:10000,stdio:'ignore'}).status===0,
    windows:process.platform==='win32' && fs.existsSync(path.join(process.env.SystemRoot,'System32','WindowsSandbox.exe')) }
}

// Each selected profile keeps its own manifest, SDK pins and guest.
export function selectProfiles(filter){
  const available=catalog()
  if(filter===undefined)return available
  const ids=filter.split(',')
  check(ids.length===new Set(ids).size && ids.every(id=>available.some(p=>p.id===id)),'PROFILE')
  return ids.map(id=>available.find(p=>p.id===id))
}

// Translate a closed set of P2 catalog commands to argv. Never evaluate shell text.
export function plan(id,mode,negative=false) {
  const entry=catalog().find(p=>p.id===id)
  check(entry && ['bootstrap','release'].includes(mode),'PROFILE')
  const steps=[]
  if(id==='flutter-app' && mode==='bootstrap') steps.push(['flutter','pub','get','--offline'])
  for(const command of entry[mode+'CiCommands']) {
    switch(command) {
      case 'if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install --lockfile-only && pnpm install --frozen-lockfile; fi':
        steps.push(['pnpm','install','--offline','--lockfile-only'])
        steps.push(['pnpm','install','--offline','--frozen-lockfile'])
        break
      case 'pnpm install --frozen-lockfile': steps.push(['pnpm','install','--offline','--frozen-lockfile']); break
      case 'if [ ! -f uv.lock ]; then uv lock; fi': steps.push(['uv','lock']); break
      case 'if [ ! -f packages.lock.json ]; then dotnet restore --use-lock-file; fi':
        steps.push(['dotnet','restore','--use-lock-file']); break
      case 'docker compose -f compose.dev.yaml config': steps.push(['docker-compose','-f','compose.dev.yaml','config','--quiet']); break
      case 'POSTGRES_PASSWORD=ci-placeholder docker compose -f compose.data.yaml config --quiet':
        steps.push(['docker-compose','-f','compose.data.yaml','config','--quiet']); break
      case 'flutter pub get --enforce-lockfile': steps.push(['flutter','pub','get','--offline','--enforce-lockfile']); break
      case 'flutter analyze': steps.push(['flutter','analyze','--no-pub']); break
      case 'flutter test': steps.push(['flutter','test','--no-pub']); break
      case 'cargo fmt --check':
        if(mode==='bootstrap') steps.push(['rust','generate-lockfile','--offline'])
        steps.push(['rust','fmt','--check'])
        break
      case 'cargo clippy --all-targets -- -D warnings':
      case 'cargo clippy --locked --all-targets -- -D warnings':
        steps.push(['rust','clippy','--locked','--all-targets','--','-D','warnings']); break
      case 'cargo test':
      case 'cargo test --locked': steps.push(['rust','test','--locked']); break
      default:
        check(/^(pnpm|go|dotnet|uv) [a-zA-Z0-9. /_-]+$/.test(command),'CATALOG')
        steps.push(command.split(' '))
    }
  }
  if(id==='flutter-app' && negative) steps.push(['flutter','build','windows','--no-pub'])
  return steps
}

function legacyProbe(m){
  return m.profiles[0]==='flutter-app' && m.steps.some(step=>step[3]==='probe_test.dart') &&
    m.files && Object.hasOwn(m.files,'probe_test.dart') &&
    Object.keys(m.files).every(key=>!key.includes('/'))
}

export function validate(m) {
  check(m.schema===1 && ['bootstrap','release'].includes(m.mode),'MODE')
  check(m.os==='windows' || (m.os==='ubuntu' && typeof m.image==='string' && /^sha256:[a-f0-9]{64}$/.test(m.image)), 'ISOLATION')
  check(Array.isArray(m.profiles) && m.profiles.every(id=>typeof id==='string') && compatible(requirements(m.profiles),m.versions),'VERSION')
  check(Array.isArray(m.steps) && m.steps.length && m.steps.length<=64 && m.steps.every(s=>Array.isArray(s) &&
    Object.hasOwn(commands,s[0]) && Object.hasOwn(m.versions,s[0]) && s.every(v=>typeof v==='string')), 'STEP')
  check(m.profiles.length===1 && [false,true].some(negative=>{
    const expected=plan(m.profiles[0],m.mode,negative)
    if(legacyProbe(m))expected.find(step=>step[1]==='test').push('probe_test.dart')
    return JSON.stringify(expected)===JSON.stringify(m.steps)
  }),'PLAN')
  check(Object.keys(m.versions).every(k=>Object.hasOwn(commands,k)), 'TOOL')
  check(m.files && !Array.isArray(m.files) && typeof m.files==='object','FILES')
  const keys=Object.keys(m.files)
  check(keys.length>0,'EMPTY')
  checkLayout(keys)
  for(const value of Object.values(m.files))check(typeof value==='string' && hex.test(value),'OBJECT')
  const locks={'py-api':'uv.lock','py-data':'uv.lock','ts-web':'pnpm-lock.yaml',
    'flutter-app':'pubspec.lock','rust-service':'Cargo.lock','dotnet-api':'packages.lock.json'}
  if(m.mode==='release') for(const id of m.profiles) {
    check(!locks[id] || Object.hasOwn(m.files,locks[id]),'LOCK')
  }
}

function verifiedCopy(source, dest, sha) {
  check(digest(source)===sha,'CORRUPT')
  const tmp = dest+'.'+randomUUID()
  try {
    fs.copyFileSync(source,tmp,fs.constants.COPYFILE_EXCL)
    check(digest(tmp)===sha,'COPY')
    fs.renameSync(tmp,dest)
  } finally { if(regular(tmp)) fs.unlinkSync(tmp) }
}
const cacheLimit=20*GiB

function occupied(root) {
  let bytes=0
  let entries
  try{entries=fs.readdirSync(root)}
  catch(err){if(err.code==='ENOENT')return 0;throw err}
  for(const file of entries) {
    const item=path.join(root,file)
    const stat=fs.lstatSync(item,{throwIfNoEntry:false})
    if(!stat) continue
    if(stat.isSymbolicLink())continue // do not traverse guest-created links
    check(stat.isDirectory() || stat.isFile(),'CACHE_ENTRY')
    bytes+=stat.isDirectory()?occupied(item):stat.size
  }
  return bytes
}

// Serialize admission and materialization only. Guest execution stays parallel.
function admitted(root,operation) {
  const gate=path.join(root,'.admission')
  const until=Date.now()+60000
  for(;;) {
    try { fs.mkdirSync(gate); break }
    catch(e) {
      if(e.code!=='EEXIST' || Date.now()>=until) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)
    }
  }
  try { return operation() }
  finally { fs.rmdirSync(gate) }
}

function budget(root,extra,limit) {
  const {bavail,bsize}=fs.statfsSync(root)
  check(occupied(root)+extra<=limit,'CACHE_LIMIT')
  check(extra+GiB<=bavail*bsize,'DISK')
}

export function cache(root,m,source,limit=cacheLimit) {
  return admitted(root,()=>{
    reap(root)
    const writes=[]
    const entries=Object.entries(m.files)
    const valid=(p,sha)=>regular(p) && digest(p)===sha
    let extra=0
    for(const sha of new Set(Object.values(m.files))) {
      check(typeof sha==='string' && hex.test(sha),'OBJECT')
      const primary=path.join(root,sha), backup=primary+'.mirror'
      const missing=[primary,backup].filter(p=>!valid(p,sha))
      if(!missing.length) continue
      const key=entries.find(([,value])=>value===sha)[0]
      checkLayout([key])
      const src=missing.length===2 ? source && sourceFile(source,key) :
        missing[0]===primary ? backup : primary
      check(src && valid(src,sha),'MISSING_OR_CORRUPT')
      // The temporary copy becomes the final file by rename. Count old bytes
      // until replacement, even when both damaged replicas already exist.
      extra+=fs.statSync(src).size*missing.length
      for(const dest of missing) writes.push({src,dest,sha})
    }
    budget(root,extra,Math.min(limit,cacheLimit))
    for(const {src,dest,sha} of writes) verifiedCopy(src,dest,sha)
  })
}

export function linuxArgs(kit,image) {
  check(!/[,"\r\n]/.test(kit),'PATH')
  return ['run','--rm','--pull=never','--network','none','--read-only','--user','1000:1000',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--memory','4g','--memory-swap','4g',
    '--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,exec,nosuid,nodev,size=3g',
    '--mount','type=bind,source='+kit+',target=/kit,readonly','--entrypoint','/usr/bin/timeout',
    image,'-k','5','300','/usr/local/bin/node','/kit/offline-guest.mjs']
}
export function sandbox(kit,out) {
  check([kit,out].every(v=>/^[A-Za-z]:\\[\p{L}\p{M}\p{N}_ !.\\-]+$/u.test(v) &&
    v.slice(3).split('\\').every(part=>part && !/[. ]$/.test(part))),'PATH')
  const map=(src,dst,ro)=>'<MappedFolder><HostFolder>'+src+'</HostFolder><SandboxFolder>C:\\'+dst+
    '</SandboxFolder><ReadOnly>'+ro+'</ReadOnly></MappedFolder>'
  return '<Configuration><MemoryInMB>4096</MemoryInMB><Networking>Disable</Networking>'+
    '<ClipboardRedirection>Disable</ClipboardRedirection><VGpu>Disable</VGpu>'+
    '<PrinterRedirection>Disable</PrinterRedirection><AudioInput>Disable</AudioInput>'+
    '<VideoInput>Disable</VideoInput><MappedFolders>'+map(kit,'kit',true)+map(out,'result',false)+
    '</MappedFolders><LogonCommand><Command>C:\\kit\\node.exe C:\\kit\\offline-guest.mjs</Command></LogonCommand></Configuration>'
}
async function run(root,m) {
  const {slots}=resources(root)
  let release=true
  let lock
  for(let i=0;i<slots;i++) {
    const candidate=path.join(root,'slot-'+i)
    try { fs.mkdirSync(candidate); lock=candidate; break }
    catch(e) { if(e.code!=='EEXIST') throw e }
  }
  check(lock,'CAPACITY')
  const kit=path.join(lock,randomUUID())
  try {
    admitted(root,()=>{
      const files=['offline-tools.mjs','offline-guest.mjs']
      const payload=JSON.stringify(m)
      const objects=[...new Set(Object.values(m.files))]
      const bytes=objects.reduce((s,sha)=>s+fs.lstatSync(path.join(root,sha)).size,0)
      const runner=files.reduce((s,f)=>s+fs.statSync(new URL(f,import.meta.url)).size,0)
      const windows=m.os==='windows'?fs.statSync(process.execPath).size+65536:0
      budget(root,bytes+runner+Buffer.byteLength(payload)+windows,cacheLimit)
      fs.mkdirSync(kit)
      for(const sha of objects) verifiedCopy(path.join(root,sha),path.join(kit,sha),sha)
      fs.writeFileSync(path.join(kit,'manifest.json'),payload)
      for(const file of files) fs.copyFileSync(new URL(file,import.meta.url),path.join(kit,file))
      if(m.os==='windows') fs.copyFileSync(process.execPath,path.join(kit,'node.exe'))
    })
    if(m.os==='ubuntu') {
      check(!process.env.DOCKER_HOST,'REMOTE')
      const ctx=spawnSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],
        {timeout:10000,encoding:'utf8',windowsHide:true})
      check(ctx.status===0 && /^(npipe|unix):/.test(ctx.stdout.trim()),'REMOTE')
      const endpoint=ctx.stdout.trim()
      const token='df-'+randomUUID().replaceAll('-','')
      const args=linuxArgs(kit,m.image)
      args.splice(1,0,'--name',token,'--label','df.slot='+token)
      release=false
      let r
      try{
        r=spawnSync('docker',['--host',endpoint,...args],{stdio:'ignore',timeout:330000,windowsHide:true})
      }finally{
        release=stopContainer(token,options=>spawnSync('docker',['--host',endpoint,...options],{encoding:'utf8',timeout:10000,windowsHide:true}))
        if(!release)fs.writeFileSync(path.join(lock,'.docker-pending'),token+'\n'+endpoint,{flag:'wx'})
      }
      if(!release)return {status:'BLOCKED',reason:'DOCKER_CLEANUP',cleanup:'PENDING',container:token}
      if(r.status===13) return {status:'BLOCKED',reason:'VERSION_MISMATCH'}
      if(r.status>20 && r.status<=20+m.steps.length) return {status:'FAIL',failedStep:r.status-20}
      return r.status===0?'PASS':{status:'BLOCKED',reason:r.status===12?'GUEST':'RUNNER'}
    }
    check(process.platform==='win32','WINDOWS')
    const out=path.join(lock,randomUUID()), config=path.join(lock,'run.wsb')
    fs.mkdirSync(out)
    fs.writeFileSync(config,sandbox(kit,out))
    const exe=path.join(process.env.SystemRoot,'System32','WindowsSandbox.exe')
    check(regular(exe),'SANDBOX')
    release=false
    const result=await sandboxRun(lock,exe,config,path.join(out,'status'))
    release=result.cleanup==='CLOSED'
    return result
  } finally {
    if(release) fs.rmSync(lock,{recursive:true,maxRetries:12,retryDelay:250})
  }
}
async function main([action,folder,file,approval,source]) {
  const root=fs.realpathSync(folder)
  if(action==='doctor') return doctor(root)
  check(['prepare','run'].includes(action) && hex.test(approval),'USAGE')
  const data=fs.readFileSync(file)
  check(createHash('sha256').update(data).digest('hex')===approval,'APPROVAL')
  const m=JSON.parse(data)
  validate(m)
  cache(root,m,action==='prepare'?source:null)
  const outcome=action==='prepare'?'PREPARED':await run(root,m)
  return {approval,profiles:m.profiles,mode:m.mode,os:m.os,
    ...(m.profiles[0]==='flutter-app'?{testScope:legacyProbe(m)?'legacy-probe':'suite'}:{}),
    ...(typeof outcome==='string'?{status:outcome}:outcome)}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=await main(process.argv.slice(2))
    console.log(JSON.stringify(result))
    if(!['PASS','PREPARED',undefined].includes(result.status)) process.exitCode=1
  } catch(e) {
    console.log(JSON.stringify({status:'BLOCKED',code:/^E[A-Z]+$/.test(e.code)?e.code:undefined,reason:/^[A-Z_]{2,30}$/.test(e.message)?e.message:'ENVIRONMENT'}))
    process.exitCode=2
  }
}
