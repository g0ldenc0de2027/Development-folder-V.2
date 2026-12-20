import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compilePlan,openDispatcher} from './dispatcher.mjs';

const actions = new Set(['check','test']);
const step = (id,needs=[]) => ({id,action:id,platform:'linux',timeoutSec:60,needs});
const plan = {project:'demo',head:'a'.repeat(40),base:'b'.repeat(40),tree:'c'.repeat(40),
  profile:'1'.repeat(64),policy:'2'.repeat(64),environment:'3'.repeat(64),
  jobs:[step('test',['check']),step('check')]};
const approved = compilePlan(plan,actions).digest;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'df-dispatch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('R06 deterministic dependency order and invalid plans',()=>{
  const compile = jobs=>compilePlan({...plan,jobs},actions);
  assert.equal(compile([...plan.jobs].reverse()).digest,approved);
  assert.throws(()=>compile([step('check',['test']),step('test',['check'])]),/CYCLE/);
  assert.throws(()=>compile([step('test',['check'])]),/MISSING_JOB/);
  assert.throws(()=>compile([step('test'),step('test')]),/DUPLICATE_JOB/);
  assert.throws(()=>compile([step('shell')]),/UNSUPPORTED_ACTION/);
  assert.throws(()=>compile([{...step('test'),command:'other'}]),/BAD_FIELDS/);
});
test('R05 R07 R08 two clients, restart, stale lease, explicit retry and verification boundary',t=>{
  const root=fixture(t), file=join(root,'state.sqlite');
  let now=1;
  const open=()=>openDispatcher(file,{actions,clock:()=>now});
  const a=open(), b=open();
  try {
    a.register('demo','repo',root);
    const other=join(root,'other');
    mkdirSync(other);
    assert.throws(()=>b.register('demo','repo',other),/REGISTRATION_CONFLICT/);
    const calls=Array.from({length:50},(_,i)=>(i%2?a:b).submit(plan,approved,'one'));
    assert.equal(new Set(calls).size,1);
    const run=calls[0];
    const changed={...plan,head:'f'.repeat(40)};
    assert.throws(()=>b.submit(changed,approved,'two'),/PLAN_CHANGED/);
    assert.throws(()=>b.submit(changed,compilePlan(changed,actions).digest,'one'),/IDEMPOTENCY_CONFLICT/);
    const lease=a.claim();
    assert.equal(lease.run,run);
    assert.equal(b.claim(),null);
    now+=59000;
    b.heartbeat(lease);
    now+=2000;
    assert.throws(()=>a.recover(run,lease.epoch,true),/RECOVERY_DENIED/);
    now+=60000;
    assert.throws(()=>a.recover(run,lease.epoch,false),/RECOVERY_DENIED/);
    b.recover(run,lease.epoch,true);
    const second=b.submit(plan,approved,'retry',run);
    assert.notEqual(second,run);
    const current=a.claim();
    assert.ok(current.epoch>lease.epoch);
    assert.throws(()=>a.finish(lease,[]),/STALE_WORKER/);
    assert.throws(()=>a.finish(current,[]),/BAD_RESULTS/);
    b.finish(current,[{id:'check',code:0},{id:'test',code:0}]);
    assert.equal(a.history(second).at(-1).kind,'verifying');
  } finally { a.close(); b.close(); }
  const reopened=open();
  try {
    const first=reopened.submit(plan,approved,'one');
    assert.deepEqual(reopened.history(first).map(e=>e.kind),['queued','running','interrupted']);
    assert.equal(reopened.claim(),null);
  } finally { reopened.close(); }
});
test('R09 rollback on orphan, replay-safe read-only legacy archive, no admission',t=>{
  const root=fixture(t), old=join(root,'old.db'), file=join(root,'new.db');
  const src=new DatabaseSync(old);
  const queue=openDispatcher(file,{actions});
  try {
    src.exec('CREATE TABLE jobs(id INTEGER,sha,os,config,state,attempt,changed); CREATE TABLE events(id INTEGER,job,attempt,state,at)');
    for(let i=1;i<=100;i++){
      src.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)').run(i,plan.head,'linux',approved,'passed',1,'now');
      src.prepare('INSERT INTO events VALUES(?,?,1,?,?)').run(i,i,'passed','now');
    }
    src.exec("INSERT INTO events VALUES(101,999,1,'passed','now')");
    assert.throws(()=>queue.importLegacy('pilot',old),/FOREIGN KEY/);
    src.exec('DELETE FROM events WHERE id=101');
    const result=queue.importLegacy('pilot',old);
    assert.equal(result.jobs,100);
    assert.equal(result.events,100);
    assert.deepEqual(queue.importLegacy('pilot',old),result);
    assert.equal(queue.claim(),null);
    const inspect=new DatabaseSync(file,{readOnly:true});
    try {
      for(const table of ['legacy_jobs','legacy_events']) assert.equal(inspect.prepare('SELECT count(*) AS n FROM '+table).get().n,100);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM runs').get().n,0);
    } finally { inspect.close(); }
    src.exec('DELETE FROM events WHERE id=100');
    assert.throws(()=>queue.importLegacy('pilot',old),/LEGACY_SOURCE_CHANGED/);
  } finally { src.close(); queue.close(); }
});

test('abrupt process exit after commit requires confirmed recovery',t=>{
  const root=fixture(t), file=join(root,'crash.sqlite');
  const code = `
    import {openDispatcher} from ${JSON.stringify(new URL('./dispatcher.mjs',import.meta.url).href)};
    const q=openDispatcher(process.argv[1],{actions:['check','test'],clock:()=>1});
    q.register('demo','repo',process.argv[2]);
    q.submit(${JSON.stringify(plan)},'${approved}','crash');
    if(q.claim()) process.exit(23);
  `;
  const child=spawnSync(process.execPath,['--input-type=module','-e',code,file,root],{timeout:30000});
  assert.equal(child.status,23,String(child.stderr));
  const q=openDispatcher(file,{actions,clock:()=>90000});
  try {
    const run=q.submit(plan,approved,'crash');
    assert.equal(q.history(run).at(-1).kind,'running');
    assert.equal(q.claim(),null);
    const active=q.active();
    assert.equal(active.run,run);
    assert.equal(active.token,undefined);
    q.recover(run,active.epoch,true);
    const retry=q.submit(plan,approved,'resumed',run);
    const lease=q.claim();
    assert.equal(lease.run,retry);
    q.finish(lease,[{id:'check',code:0},{id:'test',code:1}]);
    assert.equal(q.history(retry).at(-1).kind,'failed');
    assert.deepEqual(q.results(retry).map(r=>r.code),[0,1]);
    assert.equal(q.active(),undefined);
  } finally {q.close();}
});

test('retired action blocks only its own plan after restart',t=>{
  const dir=fixture(t), file=join(dir,'change.sqlite');
  const before=openDispatcher(file,{actions});
  const next={...plan,jobs:[step('check')]};
  let first,second;
  try {
    before.register('demo','repo',dir);
    first=before.submit(plan,approved,'first');
    second=before.submit(next,compilePlan(next,actions).digest,'second');
  } finally { before.close(); }
  const after=openDispatcher(file,{actions:['check']});
  try {
    const lease=after.claim();
    assert.equal(lease.run,second);
    assert.equal(after.history(first).at(-1).kind,'action_unavailable');
    after.finish(lease,[{id:'check',code:0}]);
    assert.equal(after.claim(),null);
  } finally { after.close(); }
  const restored=openDispatcher(file,{actions});
  try {
    assert.equal(restored.claim(),null);
    const retry=restored.submit(plan,approved,'explicit',first);
    assert.equal(restored.claim().run,retry);
  } finally { restored.close(); }
});
