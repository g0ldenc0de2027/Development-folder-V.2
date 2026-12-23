import {openDispatcher,compilePlan,storedPlan} from './dispatcher.mjs'
import {verify,afterMerge} from './admission.mjs'
import {createServer} from 'node:http'
import {nonce,operatorSession} from './operator-session.mjs'
import {readFileSync,statfsSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {lstat,open} from 'node:fs/promises'
import os from 'node:os'

export async function readBundle(path) {
  const limit=1024*1024
  if(!(await lstat(path)).isFile()) throw Error('INVALID_REPORT')
  const file=await open(path,'r')
  try {
    const info=await file.stat()
    if(!info.isFile() || info.size>limit) throw Error('INVALID_REPORT')
    const bytes=Buffer.alloc(info.size+1)
    let used=0
    while(used<bytes.length) {
      const {bytesRead}=await file.read(bytes,used,bytes.length-used,null)
      if(!bytesRead) break
      used+=bytesRead
    }
    if(used!==info.size) throw Error('REPORT_CHANGED')
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used)))
  } finally { await file.close() }
}

export function snapshot(board) {
  const alerts=new Map()
  for(const event of board.events) {
    const key=event.run+':'+event.kind
    if(!alerts.has(key)) alerts.set(key,{...event,count:0})
    alerts.get(key).count++
  }
  const runs=board.runs.map(({body,latest,limited,...run})=>{
    const plan=storedPlan({body,project:run.project,plan:run.plan})
    if(!plan) return {...run,head:'',jobs:[],actions:[],state:limited?run.state:'blocked',
      reason:limited?'preview_limit':'invalid_plan'}
    const {head,jobs}=plan
    const actions=run.state==='queued'?['hold']:run.state==='held'?['resume']:
      latest && ['failed','interrupted','blocked'].includes(run.state)?['retry']:[]
    return {...run,head,jobs,actions,reason:board.events.find(e=>e.run===run.id)?.kind??run.state}
  })
  return {version:1,projects:board.projects.map(p=>p.id),runs,
    alerts:[...alerts.values()],events:board.events}
}

export function serve(db,view,sessionRoot) {
  const page=readFileSync(new URL('studio.html',import.meta.url),'utf8')
  const server=createServer({headersTimeout:10000,requestTimeout:15000},async(req,res)=>{
    if(req.headers['transfer-encoding'] || Number(req.headers['content-length']??0)!==0)
      return res.writeHead(413,{Connection:'close'}).end()
    const host='127.0.0.1:'+server.address().port
    const scriptNonce=nonce()
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-"+scriptNonce+"'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    if(req.headers.host!==host) return res.writeHead(403).end()
    if(req.method==='GET' && req.url==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page.replaceAll('__NONCE__',scriptNonce))
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||!authorized(req.headers['x-studio']))
      return res.writeHead(403).end()
    try {
      if(req.url!=='/status') {
        const action=req.url.match(/^\/(hold|resume|retry)\/([a-z0-9.-]+)\/([0-9]+)$/)
        if(!action) return res.writeHead(404).end()
        db.control(action[2],action[1],Number(action[3]))
      }
      const payload=JSON.stringify(await view())
      res.writeHead(200,{'Content-Type':'application/json'}).end(payload)
    } catch { res.writeHead(409).end() }
  })
  const authorized=operatorSession(server,sessionRoot)
  return server
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,file,report]=process.argv.slice(2)
  if(!file || !['demo','show','serve'].includes(mode)) throw Error('studio.mjs demo|show|serve <pilot.sqlite> [bundle.json]')
  const db=openDispatcher(resolve(file),{actions:new Set(['check','test'])})
  if(mode==='demo') {
    db.register('example','sample',dirname(resolve(file)))
    const input={project:'example',head:'a'.repeat(40),base:'b'.repeat(40),tree:'c'.repeat(40),
      profile:'1'.repeat(64),policy:'2'.repeat(64),environment:'3'.repeat(64),
      jobs:['check','test'].map((id,i)=>({id,action:id,needs:i?['check']:[],platform:'linux',timeoutSec:60}))}
    db.submit(input,compilePlan(input,new Set(['check','test'])).digest,'demo')
  }
  async function view() {
    const disk=statfsSync(dirname(resolve(file)))
    const data=snapshot(db.board())
    data.resources={cpu:os.availableParallelism(),free:os.freemem(),disk:disk.bavail*disk.bsize}
    if(report) {
      try {
        const input=await readBundle(report)
        const {policy,reports,checks}=input
        const proof=verify(policy,reports,checks)
        data.review={...proof,repository:policy.repository,head:policy.head,
          result:Object.hasOwn(input,'actual')?afterMerge(policy,input.actual):'VERIFIED'}
      } catch { data.review={result:'BLOCKED'} }
    }
    return data
  }
  if(mode==='serve') {
    const server=serve(db,view)
    server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port))
  } else {
    try { console.log(JSON.stringify(await view())) } finally { db.close() }
  }
}
