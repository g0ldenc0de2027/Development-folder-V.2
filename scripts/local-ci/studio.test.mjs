import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {openDispatcher,compilePlan} from './dispatcher.mjs'
import {snapshot,serve} from './studio.mjs'
import {afterMerge,verify,fingerprint,reconcile} from './admission.mjs'

function bundle(){
  const head='a'.repeat(40), base='b'.repeat(40), merge='c'.repeat(40), tree='d'.repeat(40)
  const jobs=['linux','windows'].map(platform=>({id:platform,platform,tests:3}))
  const policy={head,base,merge,tree,jobs,repository:'team/sample',minCoverage:80,
    hashes:{},allowBillingFallback:true,checks:['a','b','c','d']}
  const reports=['source','merge'].flatMap(target=>jobs.map(({id,platform})=>{
    const report={target,id,platform,sha:target==='merge'?merge:head,parents:[base,head],tree,
      passed:3,skipped:0,failed:0,coverage:90,status:'PASS'}
    policy.hashes[target+':'+id]=fingerprint(report)
    return report
  }))
  const checks=policy.checks.map(id=>({id,sha:merge,status:'not_started',code:'BILLING_LIMIT'}))
  return {policy,reports,checks,action:'publish'}
}
test('R19–21 separate trusted hashes, complete coverage, history and billing',()=>{
  const {policy,reports,checks}=bundle()
  const run=(rows=reports)=>verify(policy,rows,checks)
  assert.equal(run().basis,'LOCAL_BILLING')
  assert.throws(()=>run(reports.slice(1)),/INCOMPLETE/)
  assert.throws(()=>run([reports[1],...reports.slice(1)]),/UNEXPECTED_JOB/)
  for(const patch of [{parents:[]},{coverage:0},{coverage:99},{skipped:1},{status:'UNVERIFIED'}])
    assert.throws(()=>run([...reports.slice(0,3),{...reports[3],...patch}]))
  checks[2].status='failed'
  assert.throws(()=>run(),/CLOUD/)
})
test('R22–24 changed base, revoked decision, lost response and newer branch',async()=>{
  const input=bundle(), p=input.policy
  const consent={key:fingerprint([input.action,verify(p,input.reports,input.checks).digest]),revoked:false,expires:Date.now()+30000}
  let receipt,writes=0
  const adapter={lookup:()=>receipt,current:()=>({...p,allowed:true}),apply:({key})=>{
    writes++; receipt={key,applied:true}; throw Error('lost')
  }}
  await assert.rejects(reconcile(input,{...consent,revoked:true},adapter))
  await assert.rejects(reconcile(input,consent,{...adapter,current:()=>({...p,allowed:true,base:p.tree})}))
  assert.equal(writes,0)
  for(let i=0;i<2;i++) assert.equal(await reconcile(input,consent,adapter),'APPLIED')
  assert.equal(writes,1)
  const main={repository:p.repository,sha:p.merge,checkedSha:p.merge,ci:'success',tree:p.tree,parent:p.base,branch:p.head,inUse:false}
  for(const repository of [undefined,'team/other']) assert.equal(afterMerge(p,{...main,repository}),'INCIDENT')
  assert.equal(afterMerge(p,main),'CLEANUP_ELIGIBLE')
  assert.equal(afterMerge(p,{...main,tree:p.head}),'INCIDENT')
  assert.equal(afterMerge(p,{...main,branch:p.tree}),'KEEP_BRANCH')
})
test('R26 group 100 events without dropping recovery',()=>{
  const events=Array.from({length:100},()=>({run:'a',kind:'blocked'}))
  events.unshift({run:'a',kind:'recovered'})
  const view=snapshot({projects:[],runs:[],events})
  assert.deepEqual(view.alerts.map(x=>x.count),[1,100])
  assert.equal(view.events.length,101)
})
test('R25 R27 HTTP and CLI parity, origin checks, hold across restart and retry',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-'))
  const file=join(dir,'db.sqlite')
  const cli=mode=>JSON.parse(spawnSync(process.execPath,[join(import.meta.dirname,'studio.mjs'),mode,file],{encoding:'utf8'}).stdout)
  const run=cli('demo').runs[0].id
  const open=()=>openDispatcher(file,{actions:new Set(['check','test'])})
  let db=open()
  const server=serve(db,()=>snapshot(db.board()))
  t.after(()=>{server.close();db.close();rmSync(dir,{recursive:true,force:true})})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const html=await (await fetch(origin)).text()
  const key=html.match(/nonce="([0-9a-f]+)"/)[1]
  const post=url=>fetch(origin+'/'+url,{method:'POST',headers:{origin,'x-studio':key}})
  assert.equal((await fetch(origin+'/hold/'+run,{method:'POST'})).status,403)
  const rev=()=>db.history(run).at(-1).seq
  const stale=cli('show').runs[0].revision
  for(let i=0;i<10;i++){
    const state=await (await post((i%2?'resume/':'hold/')+run+'/'+rev())).json()
    assert.deepEqual(state.runs,cli('show').runs)
  }
  assert.equal((await post('hold/'+run+'/'+stale)).status,409)
  db.control(run,'hold',rev())
  db.close()
  db=open()
  assert.equal(db.claim(),null)
  db.control(run,'resume',rev())
  const lease=db.claim()
  assert.throws(()=>db.control(run,'hold',rev()))
  db.finish(lease,[{id:'check',code:1},{id:'test',code:1}])
  assert.notEqual(db.control(run,'retry',rev()),run)
  assert.throws(()=>db.control(run,'retry',rev()))
})

test('T-474: only trusted evidence for this run can finish verification, including after restart', t=>{
  const dir=mkdtempSync(join(tmpdir(),'admit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'runs.db'), actions=['check','test']
  const packet=bundle()
  const {hashes,...rules}=packet.policy
  const input={project:'demo',head:rules.head,base:rules.base,tree:rules.tree,policy:fingerprint(rules),
    environment:'1'.repeat(64),profile:'2'.repeat(64),
    jobs:rules.jobs.map(({id,platform})=>({id,platform,action:'test',needs:[],timeoutSec:30}))}
  const approved=compilePlan(input,new Set(actions)).digest
  const a=openDispatcher(file,{actions})
  let b
  try {
    a.register('demo',rules.repository,dir)
    const run=a.submit(input,approved,'initial')
    const lease=a.claim()
    a.finish(lease,input.jobs.map(({id})=>({id,code:0})))
    const revision=a.history(run).at(-1).seq
    assert.throws(()=>a.admit(run,revision),/NO_ADMISSION_SOURCE/)
    const evidence={...packet,run,plan:approved}
    let current=evidence
    const resolveAdmission=()=>current
    b=openDispatcher(file,{actions,resolveAdmission})
    const admit=()=>b.admit(run,revision)
    for(const bad of [{run:'other'},{plan:'0'.repeat(64)},{reports:packet.reports.slice(1)},
      {checks:[]},{policy:{...packet.policy,minCoverage:0}},{policy:{...packet.policy,hashes:{}}}]) {
      current={...evidence,...bad}
      assert.throws(admit)
      assert.equal(a.history(run).at(-1).kind,'verifying')
      assert.equal(a.receipt(run),undefined)
    }
    current=evidence
    assert.throws(()=>b.admit(run,revision-1),/STALE_RUN/)
    const faults=new DatabaseSync(file)
    try {
      faults.exec("CREATE TRIGGER reject_pass BEFORE UPDATE OF state ON runs WHEN NEW.state='passed' BEGIN SELECT RAISE(ABORT,'TEST_ABORT'); END")
      assert.throws(admit,/TEST_ABORT/)
      assert.equal(a.receipt(run),undefined)
      assert.equal(a.history(run).at(-1).seq,revision)
      assert.equal(a.board().runs[0].state,'verifying')
      faults.exec('DROP TRIGGER reject_pass')
    } finally { faults.close() }
    const receipt=admit()
    assert.equal(receipt.basis,'LOCAL_BILLING')
    assert.equal(a.history(run).at(-1).kind,'passed')
    assert.equal(snapshot(a.board()).runs[0].state,'passed')
    assert.throws(admit,/STALE_RUN/)
    b.close()
    b=openDispatcher(file,{actions,resolveAdmission})
    assert.deepEqual(b.receipt(run),receipt)
    assert.equal(b.history(run).filter(e=>e.kind==='passed').length,1)
    for (const [name,patch,code,reason] of [
      ['head',{head:'e'.repeat(40)},0,/POLICY_MISMATCH/],
      ['platform',{jobs:input.jobs.map(j=>({...j,platform:'linux'}))},0,/JOB_MISMATCH/],
      ['failure',{environment:'9'.repeat(64)},1,/STALE_RUN/],
    ]) {
      const changed={...input,...patch}
      const digest=compilePlan(changed,new Set(actions)).digest
      const next=b.submit(changed,digest,name)
      const token=b.claim()
      b.finish(token,changed.jobs.map(({id})=>({id,code})))
      current={...evidence,run:next,plan:digest}
      assert.throws(()=>b.admit(next,b.history(next).at(-1).seq),reason)
      assert.equal(b.receipt(next),undefined)
      assert.equal(b.history(next).at(-1).kind,code?'failed':'verifying')
    }
  } finally { a.close(); b?.close() }
})
