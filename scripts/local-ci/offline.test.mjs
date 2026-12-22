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
