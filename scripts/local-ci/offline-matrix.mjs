// Exercise previously reviewed, hash-pinned offline kits. No input scripts run on the host.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { validate, digest, selectProfiles } from './offline.mjs'

const [root, file, pin, filter] = process.argv.slice(2)
const bytes=readFileSync(file)
if(createHash('sha256').update(bytes).digest('hex')!==pin) throw Error('MATRIX_APPROVAL')
const matrix=JSON.parse(bytes)
if(process.argv.length>6)throw Error('USAGE')
const suite=selectProfiles(filter)
const jobs=[]
for(const {id} of suite) for(const mode of ['bootstrap','release']) {
  for(const phase of ['good','bad','good']) {
    const key=[id,mode,phase].join('-')
    const manifest=join(root,key+'.json')
    if(digest(manifest)!==matrix[key]) throw Error('KIT_APPROVAL')
    const m=JSON.parse(readFileSync(manifest))
    validate(m)
    if(m.mode!==mode || m.profiles.length!==1 || m.profiles[0]!==id) throw Error('PROFILE')
    jobs.push({id,phase,key,manifest,m})
  }
}

// Validate the entire requested set before the first worker starts.
// The worker independently checks the pinned bytes before each run.
for(const {id,phase,key,manifest,m} of jobs){
    const result=spawnSync(process.execPath,[join(import.meta.dirname,'offline.mjs'),'run',
      join(root,'store'),manifest,matrix[key]],{encoding:'utf8',timeout:720000})
    let outcome
    try{outcome=JSON.parse(result.stdout)}
    catch{outcome={status:'BLOCKED',reason:result.error?.code==='ETIMEDOUT'?'MATRIX_TIMEOUT':'INVALID_RESULT'}}
    const expected=phase==='good'?'PASS':id==='dotnet-api'?'BLOCKED':'FAIL'
    const fromEnd={'ts-web':1,'rust-service':1}
    const step=expected==='FAIL'?m.steps.length-(fromEnd[id]??0):undefined
    const ok=(expected!=='BLOCKED' || outcome.reason==='VERSION_MISMATCH') && outcome.failedStep===step && outcome.approval===matrix[key] && outcome.status===expected &&
      result.status===(expected==='PASS'?0:1)
    console.log(JSON.stringify({key,expected,status:outcome.status,testScope:outcome.testScope,reason:outcome.reason,failedStep:outcome.failedStep,ok,approval:matrix[key]}))
    if(!ok) process.exitCode=1
}
