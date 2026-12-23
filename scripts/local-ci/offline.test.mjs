import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { cache, capacity, plan, digest, linuxArgs, requirements, sandbox, validate } from './offline.mjs'

test('Ubuntu checks the entire npm tree before creating the install volume', async () => {
  const { validateInputs } = await import('./ubuntu-inputs.mjs')
  const pkg = {dependencies:{alpha:'1.0.0'}}
  const entry = {version:'1.0.0',resolved:'https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz',integrity:'sha512-'+Buffer.alloc(64, 1).toString('base64')}
  const lock = {lockfileVersion:3,packages:{'':pkg,'node_modules/alpha':entry}}
  for (const lockfileVersion of [2,3]) validateInputs(pkg,{...lock,lockfileVersion})
  for (const bad of [{}, {...lock,lockfileVersion:1}, {...lock,lockfileVersion:'3'}, {lockfileVersion:3}, {...lock,packages:[]}, {...lock,packages:{'':pkg}}]) {
    assert.throws(()=>validateInputs(pkg,bad), /UNEXPECTED_DEPENDENCY/)
  }
  for (const change of [{resolved:undefined},{resolved:'file:alpha'},{resolved:'https://example.invalid/alpha.tgz'},
    {integrity:'sha512-x'},{integrity:undefined},{link:true},{version:'../1'}]) {
    const packages = {...lock.packages, 'node_modules/alpha/node_modules/alpha':{...entry,...change}}
    assert.throws(()=>validateInputs(pkg,{...lock,packages}), /UNEXPECTED_DEPENDENCY/)
  }
  assert.throws(()=>validateInputs({dependencies:{alpha:'file:../alpha'}},lock), /UNEXPECTED_DEPENDENCY/)
  const v2 = {...lock, lockfileVersion:2, dependencies:{alpha:entry}}
  validateInputs({...pkg, overrides:{alpha:{'beta@^1':'~1.0'}}},v2)
  assert.throws(()=>validateInputs(pkg,{...v2,dependencies:{alpha:{...entry,resolved:'file:x'}}}), /UNEXPECTED_DEPENDENCY/)
  assert.throws(()=>validateInputs({...pkg,overrides:{alpha:{beta:'file:x'}}},lock), /UNEXPECTED_DEPENDENCY/)
  validateInputs(pkg,{...lock,packages:{'':pkg,'node_modules/alpha':{...entry,workspaces:['docs']}}})
  const runner = fs.readFileSync(new URL('./ubuntu-run.ps1',import.meta.url),'utf8')
  assert.match(runner,/Set-StrictMode -Version Latest/)
  assert.ok(runner.includes('ubuntu-inputs.mjs') && runner.indexOf('ubuntu-inputs.mjs') < runner.indexOf('volume create'))
  assert.equal(runner.match(/create @isolation /g)?.length, 2)
  for(const flag of ['--read-only','--cap-drop','ALL','no-new-privileges','--network none','--user','1000:1000']) assert.ok(runner.includes(flag),flag)
})

const profiles = JSON.parse(fs.readFileSync(new URL('../../config/project-profiles.json',import.meta.url))).profiles
const image='sha256:'+'1'.repeat(64)
const files=Object.fromEntries(['demo.txt','uv.lock','pnpm-lock.yaml','pubspec.lock','Cargo.lock','packages.lock.json'].map(k=>[k,'a'.repeat(64)]))
for(const {id} of profiles) for(const mode of ['bootstrap','release']) {
  test(id+' '+mode+' manifest acceptance, version drift and recovery',()=>{
    const versions=requirements([id])
    for(const k in versions) {
      if(!versions[k]) versions[k]='3.0.0'
      if(!versions[k].includes('.')) versions[k]+='.0'
    }
    const tool=Object.keys(versions)[0]
    const m={schema:1,profiles:[id],mode,os:'ubuntu',image,files,steps:plan(id,mode),versions}
    validate(m)
    assert.throws(()=>validate({...m,steps:[[tool,'--version']]}),/PLAN/)
    assert.throws(()=>validate({...m,versions:{}}),/VERSION/)
    validate(m)
    assert.throws(()=>validate({...m,image:'latest'}),/ISOLATION/)
    assert.throws(()=>validate({...m,files:{'../escape':'a'.repeat(64)}}),/OBJECT/)
  })
}
test('repair either replica, block loss and reject unapproved manifest', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-offline-'))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  const src=path.join(root,'sample')
  fs.writeFileSync(src,'original')
  const sha=digest(src), obj=path.join(root,sha)
  const m={files:{sample:sha}}
  cache(root,m,root)
  cache(root,m)
  for(const p of [obj,obj+'.mirror']) {
    fs.writeFileSync(p,'originaL')
    cache(root,m)
    assert.equal(digest(p),sha)
  }
  fs.unlinkSync(obj)
  fs.writeFileSync(obj+'.mirror','bad')
  assert.throws(()=>cache(root,m),/MISSING/)
  const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'offline.mjs'),'run',root,src,'0'.repeat(64)],{encoding:'utf8'})
  assert.equal(r.status,2)
  assert.match(r.stdout,/APPROVAL/)
  assert.doesNotMatch(r.stdout,/original/)
})
test('Center scopes GitHub to the origin and exact branch, including numeric names', async () => {
  const {lookup}=await import('./center-runtime.mjs')
  let branch='42', origin='git@github.com:example/project.git', calls=0
  const run=(bin,args)=>{
    if(bin==='git') return {remote:origin,branch,'rev-parse':'a'.repeat(40)}[args[0]]
    calls++
    assert.equal(args[args.indexOf('--repo')+1],'github.com/example/project')
    assert.ok(args.includes('--head=42'))
    return JSON.stringify([{headRefName:branch,isCrossRepository:false,statusCheckRollup:[],number:1}])
  }
  assert.equal(lookup('.',run).number,1)
  for(branch of ['', '--help']) assert.throws(()=>lookup('.',run),/BRANCH_REQUIRED/)
  branch='42'
  origin='https://example.invalid/example/project'
  assert.throws(()=>lookup('.',run),/UNSUPPORTED_ORIGIN/)
  assert.equal(calls,1)
})

test('Center releases a failed worker once even if close follows error',async()=>{
  const {runWorker}=await import('./center-runtime.mjs')
  const {EventEmitter}=await import('node:events')
  const worker=new EventEmitter(), events=[]
  runWorker('.',[],v=>events.push(v),()=>worker)
  worker.emit('error',new Error('start'))
  worker.emit('close',0)
  runWorker('.',[],v=>events.push(v),()=>{throw Error('start')})
  assert.deepEqual(events,['Worker error','Worker error'])
})

test('isolation boundaries and resource pressure',()=>{
  const args=linuxArgs('/tmp/kit',image)
  assert.equal(args[args.indexOf('--network')+1],'none')
  assert.ok(args.includes('--read-only') && args.includes('ALL') && args.includes('no-new-privileges'))
  assert.throws(()=>linuxArgs('/tmp/kit,rw',image))
  const xml=sandbox('I:\\kit','I:\\out')
  assert.match(xml,/<Networking>Disable/)
  assert.match(xml,/<ClipboardRedirection>Disable/)
  assert.throws(()=>sandbox('I:\\kit<','I:\\out'))
  const g=2**30
  assert.equal(capacity(16,32*g,32*g,1),4)
  assert.equal(capacity(16,6*g,32*g,1),1)
  assert.equal(capacity(16,32*g,g,1),0)
  assert.equal(capacity(16,32*g,32*g,15),0)
})

test('LCI-06 accepts Unicode and ! without interpreting XML markup',()=>{
  const xml=sandbox('I:\\!!_РАЗРАБОТКА 2\\тест','I:\\вывод!')
  assert.ok(xml.includes('!!_РАЗРАБОТКА 2'))
  for(const bad of ['I:\\..\\kit','I:\\kit&','I:\\kit<','I:\\kit\n']) assert.throws(()=>sandbox(bad,'I:\\out'))
})

test('LCI-06 only releases confirmed inactive Sandbox reservations',async t=>{
  const {sandboxRun,reap}=await import('./offline-lifecycle.mjs')
  const {EventEmitter}=await import('node:events')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-slots-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lock=path.join(root,'slot-0')
  const run=async(mode,closed)=>{
    fs.mkdirSync(lock)
    const child=new EventEmitter()
    child.unref=()=>{}
    if(mode!=='error')child.pid=12345
    return sandboxRun(lock,'unused','unused',path.join(lock,'status'),{
      launch(){queueMicrotask(()=>child.emit(mode));return child},
      closed:()=>closed, wait:async()=>{}
    })
  }
  for(let i=0;i<5;i++){
    const result=await run('error',false)
    assert.equal(result.cleanup,'CLOSED')
    fs.rmdirSync(lock)
  }
  const pending=await run('exit',false)
  assert.equal(pending.cleanup,'PENDING')
  const foreign=path.join(root,'slot-1')
  fs.mkdirSync(foreign)
  reap(root,()=>false)
  assert.ok(fs.existsSync(lock))
  reap(root,()=>true)
  assert.ok(!fs.existsSync(lock))
  assert.ok(fs.existsSync(foreign))
  assert.equal((await run('exit',true)).cleanup,'CLOSED')
  const file=path.join(lock,'status')
  fs.writeFileSync(file,'PASS')
  const child=new EventEmitter()
  child.pid=12345
  child.unref=()=>{}
  const diagnostic=await sandboxRun(lock,'unused','unused',file,{
    launch:()=>child, closed:()=>true, wait:async()=>{}
  })
  assert.deepEqual(diagnostic,{status:'UNVERIFIED',diagnostic:'PASS',cleanup:'CLOSED'})
})

test('LCI-06 retained Docker slots require proof on the same endpoint',async t=>{
  const {reap}=await import('./offline-lifecycle.mjs')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-pending-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const slot=path.join(root,'slot-0')
  fs.mkdirSync(slot)
  fs.writeFileSync(path.join(slot,'.docker-pending'),'df-'+'a'.repeat(32)+'\nunix:///run/example.sock')
  reap(root,()=>false,()=>false)
  assert.ok(fs.existsSync(slot))
  reap(root,()=>false,(id,endpoint)=>endpoint==='unix:///run/example.sock' && id==='df-'+'a'.repeat(32))
  assert.ok(!fs.existsSync(slot))
})

test('LCI-06 cache tolerates a disappearing slot without following guest links', t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-occupancy-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const slot=path.join(root,'slot-0')
  fs.mkdirSync(slot)
  fs.symlinkSync(root,path.join(slot,'guest-link'),process.platform==='win32'?'junction':'dir')
  const manifest={files:{}}
  cache(root,manifest,null,0)
  const list=fs.readdirSync
  t.mock.method(fs,'readdirSync',function(dir,...args){
    if(dir===slot)fs.rmSync(slot,{recursive:true})
    return list(dir,...args)
  })
  cache(root,manifest,null,0)
  assert.ok(!fs.existsSync(slot))
})

test('LCI-06 Docker cleanup uses exact ownership and verifies removal',async()=>{
  const {stopContainer}=await import('./offline-lifecycle.mjs')
  const id='a'.repeat(64), token='df-'+ 'b'.repeat(32)
  const calls=[]
  const execute=args=>{
    calls.push(args)
    return {status:0,stdout:calls.length===1?id+'\n':''}
  }
  assert.equal(stopContainer(token,execute),true)
  assert.deepEqual(calls[1],['rm','-f',id])
  assert.ok(calls[0].includes('label=df.slot='+token))
  assert.deepEqual(calls[0],calls[2])
  for(const stdout of [id+'\n'+id,'invalid',id]){
    assert.equal(stopContainer(token,()=>({status:0,stdout})),false)
  }
  assert.equal(stopContainer(token,()=>({status:1,stdout:''})),false)
})

test('release refuses a missing lock and partial plans',()=>{
  const m={schema:1,profiles:['ts-web'],mode:'release',os:'ubuntu',image,files,
    versions:{node:'22.17.0',pnpm:'10.16.0'},steps:plan('ts-web','release')}
  assert.throws(()=>validate({...m,files:{'demo.txt':files['demo.txt']}}),/LOCK/)
  assert.throws(()=>validate({...m,steps:m.steps.slice(1)}),/PLAN/)
  assert.throws(()=>validate({...m,steps:m.steps.map(x=>[x.join(' ')])}),/STEP/)
  assert.throws(()=>validate({...m,files:{...files,'DEMO.txt':files['demo.txt']}}),/OBJECT/)
  assert.throws(()=>validate({...m,files:{...files,'CON.txt':files['demo.txt']}}),/OBJECT/)
  assert.throws(()=>validate({...m,profiles:['unknown']}),/PROFILE/)
})

test('LCI-06 matrix selects complete distinct profiles in requested order',async()=>{
  const {selectProfiles}=await import('./offline.mjs')
  assert.deepEqual(selectProfiles().map(p=>p.id),profiles.map(p=>p.id))
  assert.deepEqual(selectProfiles('flutter-app,ts-web').map(p=>p.id),['flutter-app','ts-web'])
  for(const filter of ['','ts-web,','go-service,go-service','ts-web,missing'])
    assert.throws(()=>selectProfiles(filter),/PROFILE/)
})

test('LCI-06 matrix checks the last manifest before starting any guest', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-matrix-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const matrix={}
  for(const id of ['db-stack','docker-infra'])for(const mode of ['bootstrap','release'])for(const phase of ['good','bad']){
    const key=[id,mode,phase].join('-')
    const manifest=path.join(dir,key+'.json')
    const m={schema:1,profiles:[id],mode,os:'ubuntu',image,files,
      versions:{'docker-compose':'2.39.4'},steps:plan(id,mode)}
    validate(m)
    fs.writeFileSync(manifest,JSON.stringify(m))
    matrix[key]=digest(manifest)
  }
  matrix['docker-infra-release-bad']='0'.repeat(64)
  const file=path.join(dir,'matrix.json')
  fs.writeFileSync(file,JSON.stringify(matrix))
  const result=spawnSync(process.execPath,[path.join(import.meta.dirname,'offline-matrix.mjs'),
    dir,file,digest(file),'db-stack,docker-infra'],{encoding:'utf8'})
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/KIT_APPROVAL/)
  assert.equal(result.stdout,'')
})

test('LCI-06 Flutter plans select the suite without silently downgrading to a probe',()=>{
  const steps=plan('flutter-app','release')
  assert.deepEqual(steps.at(-1),['flutter','test','--no-pub'])
  const fixture={schema:1,profiles:['flutter-app'],mode:'release',os:'ubuntu',image,
    versions:{flutter:'3.38.0'},steps,files:{...files,'test/ui/screen_test.dart':files['demo.txt']}}
  validate(fixture)
  const legacy=steps.map(s=>s[1]==='test'?[...s,'probe_test.dart']:s)
  const flat={...fixture,steps:legacy,files:{...files,'probe_test.dart':files['demo.txt']}}
  validate(flat)
  assert.throws(()=>validate({...flat,files:{...flat.files,...fixture.files}}),/PLAN/)
})

test('LCI-06 nested project files round trip through prepare and guest copy',async t=>{
  const {copyProjectFile}=await import('./offline-tools.mjs')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'df-layout-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const key='test/Экраны !/screen_test.dart'
  const src=path.join(dir,'src'), store=path.join(dir,'store'), project=path.join(dir,'project')
  for(const p of [store,project,path.dirname(path.join(src,key))])fs.mkdirSync(p,{recursive:true})
  fs.writeFileSync(path.join(src,key),'сценарий\n')
  const sha=digest(path.join(src,key))
  const m={schema:1,profiles:['flutter-app'],mode:'bootstrap',os:'ubuntu',image,
    versions:{flutter:'3.38.0'},steps:plan('flutter-app','bootstrap'),files:{[key]:sha}}
  const file=path.join(dir,'kit.json')
  fs.writeFileSync(file,JSON.stringify(m))
  const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'offline.mjs'),'prepare',store,file,digest(file),src],{encoding:'utf8'})
  assert.equal(r.status,0,r.stdout)
  copyProjectFile(project,key,path.join(store,sha))
  assert.equal(digest(path.join(project,key)),sha)
  assert.throws(()=>copyProjectFile(project,key,path.join(store,sha)),/EEXIST/)
  for(const bad of ['../file','test//x','/root','C:/file','test\\bad','test/../x','lib/aux.txt','a./b','bin/a:1','test/.git/x','test/COM1/x']){
    assert.throws(()=>validate({...m,files:{[bad]:sha}}),/OBJECT/,bad)
  }
  for(const pair of [['a','a/b'],['a/b','a'],['lib/X','LIB/x'],['Test/a','test/b']]){
    assert.throws(()=>validate({...m,files:{[pair[0]]:sha,[pair[1]]:sha}}),/OBJECT/)
  }
  const link=path.join(src,'link')
  fs.symlinkSync(store,link,process.platform==='win32'?'junction':'dir')
  assert.throws(()=>cache(store,{files:{'link/x':'b'.repeat(64)}},src),/OBJECT/)
})

test('seeded split marker cannot enter published result on rejected kit',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-marker-'))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  const file=path.join(root,'case.json')
  const marker='synthetic-private-marker'
  fs.writeFileSync(file,JSON.stringify({schema:1,mode:'bootstrap',os:'ubuntu',image,
    profiles:['db-stack'],versions:{'docker-compose':'2.39.4'},files,
    steps:[['docker-compose',marker.slice(0,10),marker.slice(10)]]}))
  const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'offline.mjs'),'run',root,file,digest(file)],{encoding:'utf8'})
  assert.equal(r.status,2)
  assert.equal(JSON.parse(r.stdout).reason,'PLAN')
  for(const part of [marker.slice(0,10),marker.slice(10)]) assert.ok(!(r.stdout+r.stderr).includes(part))
})

test('budget includes existing objects, replicas, deduplication and repair staging',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'df-limit-'))
  t.after(()=>fs.rmSync(root,{recursive:true}))
  const src=path.join(root,'a')
  fs.writeFileSync(src,'12345')
  const sha=digest(src)
  const m={files:{a:sha,b:sha}}
  assert.throws(()=>cache(root,m,root,14),/CACHE_LIMIT/)
  assert.deepEqual(fs.readdirSync(root),['a'])
  cache(root,m,root,15)
  cache(root,m,null,15)
  const bad=path.join(root,sha)
  fs.writeFileSync(bad,'1234x')
  assert.throws(()=>cache(root,m,null,19),/CACHE_LIMIT/)
  assert.equal(fs.readFileSync(bad,'utf8'),'1234x')
  cache(root,m,null,20)
  assert.equal(digest(bad),sha)
})

test('Ubuntu verifies every external archive before extraction or installation', () => {
  const file = fs.readFileSync(new URL('./ubuntu/Dockerfile', import.meta.url), 'utf8').replaceAll('\r', '')
  const policy = JSON.parse(fs.readFileSync(new URL('../../config/runtime-support.json', import.meta.url)))
  const version = policy.ci.powerShell.version
  assert.match(file, /^RUN set -eu;/m)
  assert.doesNotMatch(file, /packages-microsoft-prod|linux_signing_key|apt-key|^ARG /m)
  assert.match(file, /sha256sum --check --strict -;/)
  assert.equal(file.match(/\bcurl -/g)?.length, 1)
  const downloads = [...file.matchAll(/^ +fetch (https:\/\/\S+) (\/tmp\/\S+) ([a-f0-9]{64});/gm)]
  assert.deepEqual(downloads.map(m => m[2]), ['/tmp/node.tar.xz', '/tmp/powershell.deb', '/tmp/chrome.deb'])
  assert.equal(new Set(downloads.map(m => m[3])).size, 3)
  assert.equal(downloads[1][1], `https://github.com/PowerShell/PowerShell/releases/download/v${version}/powershell_${version}-1.deb_amd64.deb`)
  const chrome = downloads[2][1].match(/google-chrome-stable_([0-9.]+-1)_amd64\.deb$/)[1]
  let last = downloads.at(-1).index
  for (const step of [
    `verify_deb /tmp/powershell.deb powershell ${version}-1.deb;`,
    `verify_deb /tmp/chrome.deb google-chrome-stable ${chrome};`,
    'tar -xJf /tmp/node.tar.xz',
    'apt-get install -y --no-install-recommends /tmp/powershell.deb /tmp/chrome.deb',
    'USER ubuntu'
  ]) {
    assert.ok(file.indexOf(step) > last, step)
    last = file.indexOf(step)
  }
})
