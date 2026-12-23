import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function partsOf(key){
  const parts=key.split('/')
  if(key.length>512 || parts.length>32 || !parts.every(s=>
    /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. !-]{0,100}$/u.test(s) &&
    !/[. ]$/.test(s) && s===s.normalize('NFC') &&
    !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(s)
  ))throw Error('OBJECT')
  return parts
}

export function checkLayout(keys){
  const entries=new Map()
  for(const key of keys){
    const parts=partsOf(key)
    let prefix=''
    for(const [i,part] of parts.entries()){
      prefix+='/'+part
      const folded=prefix.toUpperCase()
      const leaf=i===parts.length-1
      const prior=entries.get(folded)
      if(prior && (leaf || prior.leaf || prior.prefix!==prefix))throw Error('OBJECT')
      entries.set(folded,{prefix,leaf})
    }
  }
}

function projectPath(root,key,create){
  const parts=partsOf(key)
  const leaf=parts.pop()
  let dir=fs.realpathSync.native(root)
  for(const part of parts){
    dir=path.join(dir,part)
    if(create && !fs.lstatSync(dir,{throwIfNoEntry:false}))fs.mkdirSync(dir)
    if(!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())throw Error('OBJECT')
  }
  return path.join(dir,leaf)
}

export function sourceFile(root,key){
  return projectPath(root,key,false)
}

export function copyProjectFile(root,key,input){
  const output=projectPath(root,key,true)
  fs.copyFileSync(input,output,fs.constants.COPYFILE_EXCL)
}

export const commands = {
  node:['node','--version'], python:['python','--version'], uv:['uv','--version'],
  go:['go','version'], rust:['rustc','--version'], dotnet:['dotnet','--version'],
  flutter:['flutter','--version'], pnpm:['pnpm','--version'], 'docker-compose':['docker-compose','version']
}
export function version(tool, cwd, env, binary) {
  const [exe,...args] = commands[tool]
  const r = spawnSync(binary??exe,args,{cwd,env,timeout:15000,windowsHide:true,encoding:'utf8'})
  return r.status === 0 ? r.stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] : null
}
