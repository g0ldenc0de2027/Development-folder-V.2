import { commands, version, copyProjectFile } from './offline-tools.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const win = process.platform==='win32'
if(win && (os.userInfo().username !== 'WDAGUtilityAccount' || import.meta.dirname.toLowerCase() !== 'c:\\kit')) process.exit(12)
if(!win && import.meta.dirname !== '/kit') process.exit(12)
const result = 'C:\\result\\status'
let status = 'BLOCKED', failedStep=0
try {
  const kit = import.meta.dirname
  const dir = win ? fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'offline-'))) : '/tmp'
  process.chdir(dir)
  const m = JSON.parse(fs.readFileSync(path.join(kit,'manifest.json')))
  if(win) {
    const timer=spawnSync('C:\\Windows\\System32\\shutdown.exe',['/s','/t','240'])
    if(timer.status!==0) throw Error()
  }
  fs.mkdirSync('project')
  const roots=[]
  for(const [file,sha] of Object.entries(m.files)) {
    const input=path.join(kit,sha)
    const h=createHash('sha256')
    for await (const chunk of fs.createReadStream(input)) h.update(chunk)
    if(h.digest('hex')!==sha) throw Error()
    if(!file.includes('/') && (file.endsWith('.tar.gz') || file.endsWith('.tar.xz') || (win && file.endsWith('.zip')))) {
      const staging=fs.mkdtempSync(path.join(dir,'extract-'))
      const unpack=spawnSync('tar',['-xf',input],{cwd:staging,stdio:'ignore'})
      if(unpack.status!==0) throw Error()
      for(const child of fs.readdirSync(staging)) {
        const source=path.join(staging,child), target=path.join(dir,child)
        if(fs.lstatSync(target,{throwIfNoEntry:false})) throw Error()
        fs.renameSync(source,target)
        if(fs.lstatSync(target).isDirectory() && !['wheels','pubcache'].includes(child)) roots.push(target)
      }
    } else {
      const tool=file===(win?'docker-compose.exe':'docker-compose')
      if(tool){
        fs.copyFileSync(input,file,fs.constants.COPYFILE_EXCL)
        if(!win) fs.chmodSync(file,0o700)
      }else copyProjectFile('project',file,input)
    }
  }
  if(!win && m.versions.rust) {
    for(const root of roots.filter(p=>/^(rustc|rust-std|cargo|rustfmt|clippy)-/.test(path.basename(p)))) {
      const r=spawnSync('sh',[path.join(root,'install.sh'),'--disable-ldconfig','--prefix='+path.join(dir,'rust')],{stdio:'ignore'})
      if(r.status!==0) throw Error()
    }
    roots.push(path.join(dir,'rust'))
  }
  const search=[dir,...roots.flatMap(r=>[r,path.join(r,'bin')])]
  process.env.PATH=[...search,process.env.PATH].join(path.delimiter)
  if(!win && fs.existsSync('package/bin/pnpm.cjs')) {
    fs.chmodSync('package/bin/pnpm.cjs',0o700)
    fs.symlinkSync('package/bin/pnpm.cjs','pnpm')
  }
  Object.assign(process.env,{GOPROXY:'off',GOTOOLCHAIN:'local',CARGO_NET_OFFLINE:'true',
    UV_OFFLINE:'1',npm_config_offline:'true',DOTNET_CLI_TELEMETRY_OPTOUT:'1',
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT:'1',DOTNET_NOLOGO:'1',NUGET_CERT_REVOCATION_MODE:'offline',
    GOMAXPROCS:'2',GOCACHE:path.join(dir,'.go-cache'),UV_PYTHON_DOWNLOADS:'never',
    FLUTTER_SUPPRESS_ANALYTICS:'true',CI:'true',POSTGRES_PASSWORD:'ci-placeholder',HOME:dir})
  if(!win && fs.existsSync('toolset/usr/bin/gcc')) {
    const sysroot=path.join(dir,'toolset')
    fs.symlinkSync('usr/lib','toolset/lib')
    fs.symlinkSync('usr/lib64','toolset/lib64')
    fs.copyFileSync('/usr/lib/x86_64-linux-gnu/libgcc_s.so.1','toolset/usr/lib/x86_64-linux-gnu/libgcc_s.so.1')
    fs.writeFileSync('cc','#!/bin/sh\nexport LD_LIBRARY_PATH='+sysroot+'/usr/lib/x86_64-linux-gnu\nexec '+sysroot+'/usr/bin/gcc --sysroot='+sysroot+' "$@"\n',{mode:0o700})
    process.env.PATH+=path.delimiter+sysroot+'/usr/bin'
    process.env.CC=path.join(dir,'cc')
  }
  process.env.PUB_CACHE=path.join(dir,'pubcache')
  function resolve(exe) {
    for(const base of search) {
      const target=path.join(base,exe+(win?'.exe':''))
      if(!fs.statSync(target,{throwIfNoEntry:false})?.isFile())continue
      const real=fs.realpathSync.native(target)
      const rel=path.relative(dir,real)
      if(rel && rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel))return target
    }
    throw Error()
  }
  for(const [tool,pin] of Object.entries(m.versions)) {
    const actual=version(tool,dir,process.env,resolve(commands[tool][0]))
    if(actual!==pin) {
      if(actual && !win) process.exit(13)
      throw Error()
    }
  }
  if(fs.existsSync('wheels')) fs.renameSync('wheels','project/wheels')
  process.chdir('project')
  status='PASS'
  for(const [index,[tool,...args]] of m.steps.entries()) {
    const exe=resolve(tool==='rust'?'cargo':commands[tool][0])
    const step=spawnSync(exe,args,{stdio:'ignore',timeout:120000})
    if(step.status!==0) {
      failedStep=index+1
      status=step.status===null?'BLOCKED':'FAIL'
      break
    }
  }
} catch { status='BLOCKED' }
if(win) {
  fs.writeFileSync(result,status)
  spawnSync('C:\\Windows\\System32\\shutdown.exe',['/a'])
  spawnSync('C:\\Windows\\System32\\shutdown.exe',['/s','/t','0'])
}
process.exitCode={PASS:0,FAIL:20+failedStep,BLOCKED:12}[status]
