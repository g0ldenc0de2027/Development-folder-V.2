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
