import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { cache, capacity, plan, digest, linuxArgs, requirements, sandbox, validate } from './offline.mjs'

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
