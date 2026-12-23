import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openQueue} from './queue.mjs';
import {verify,verifyStored,readCounts,reportHash,runDirs} from './evidence.mjs';

test('two clients, restart, stale completion, retry and durability',()=>{
  const dir=mkdtempSync(join(tmpdir(),'radar-queue-test-'));
  const file=join(dir,'test.db'),args=['a'.repeat(40),'win32','b'.repeat(64)];
  const a=openQueue(file),b=openQueue(file);
  try{
    const job=a.request(...args);
    assert.equal(job.id,b.request(...args).id);
    const old=a.claim(job.id);
    const linux=b.request(args[0],'linux',args[2]);
    assert.throws(()=>b.claim(linux.id),/BUSY/);
    assert.equal(b.request(...args,true).state,'running');
    assert.throws(()=>b.recover(job.id,2),/NOT_CURRENT/);
    b.recover(job.id,1);
    assert.equal(a.request(...args).state,'interrupted');
    b.request(...args,true);
    const fresh=b.claim(job.id);
    assert.throws(()=>a.finish(old,true,'invalid'),/STALE/);
    b.finish(fresh,false,'failed check');
    a.request(...args,true);
    a.finish(a.claim(job.id),true,'ok');
    assert.equal(b.request(...args).attempt,3);
    assert.throws(()=>a.request('bad','linux',args[2]));
  }finally{a.close();b.close();}
  const c=openQueue(file);
  try{
    assert.equal(c.history()[0].state,'passed');
    assert.equal(c.list().find(r=>r.os==='linux').state,'queued');
  }finally{c.close();rmSync(dir,{recursive:true,force:true});}
});

test('diagnostic reports, partial inventories and tampering are rejected',()=>{
  const p={sha:'a'.repeat(40),files:['src/a.js'],node:'24.22.1',spec:'s',matrix:'m'};
  const now=new Date().toISOString();
  const sample={
    summary:{platform:'Win32NT',revision:p.sha,result:'LOCAL_PASS',stage:'verify',node:p.node,expectedNode:p.node,linePercent:80,started:now,finished:now},
    trace:{schemaVersion:1,scope:'local',mappingStatus:'PASS',issues:[],revision:p.sha,sourceRevision:p.sha,specSha256:'s',matrixSha256:'m',timestamp:now},
    coverage:{os:'win32',node:'v'+p.node,revision:p.sha,job:{scope:'local',sourceRevision:p.sha},timestamp:now,
      schemaVersion:1,dirty:false,testExitCode:0,runtimeCoverage:'PASS',threshold:80,browser:{status:'PASS'},
      files:[{file:p.files[0],line:{covered:8,total:10}}],totals:{line:{covered:8,total:10,percent:80}}}
  };
  assert.equal(verify(p,'win32',sample).percent,80);
  const dir=mkdtempSync(join(tmpdir(),'df-evidence-'));
  const queue=openQueue(':memory:');
  try{
    assert.deepEqual(runDirs(dir),[]);
    for(const [k,v] of Object.entries(sample))writeFileSync(join(dir,k+'.json'),JSON.stringify(v));
    const check=()=>verifyStored(p,'win32',dir,queue);
    const args=[p.sha,'win32','c'.repeat(64)];
    const claim=()=>queue.claim(queue.request(...args,true).id);
    queue.finish(claim(),false,'INCOMPLETE_TESTS');
    assert.throws(check,/UNCONFIRMED_RUN/);
    const output='# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0';
    assert.throws(()=>readCounts(output.replace('skipped 0','skipped 1')),/INCOMPLETE_TESTS/);
    assert.throws(()=>readCounts(''),/MISSING_COUNTS/);
    const counts=readCounts(output);
    queue.finish(claim(),true,dir.split(/[\\/]/).pop(),{digest:reportHash(sample),counts});
    assert.equal(check().counts.pass,1);
    writeFileSync(join(dir,'summary.json'),JSON.stringify({...sample.summary,extra:true}));
    assert.throws(check,/UNCONFIRMED_RUN/);
  }finally{queue.close();rmSync(dir,{recursive:true,force:true});}
  for(const edit of [r=>r.summary.result='DIAGNOSTIC_ONLY',r=>r.trace.specSha256='other',r=>r.coverage.dirty=true,
    r=>r.coverage.files.pop(),r=>r.coverage.files[0].line.covered=7,r=>r.summary.revision='wrong',
    r=>r.coverage.os='linux',r=>r.coverage.browser.status='FAIL',r=>r.summary.started='bad']){
    const run=structuredClone(sample);
    edit(run);
    assert.throws(()=>verify(p,'win32',run));
  }
});

test('LCI-P2-2: readCounts anchors Node summary lines and handles CRLF',()=>{
  const summary=prefix=>['tests 3','pass 3','fail 0','skipped 0','cancelled 0','todo 0'].map(l=>`${prefix} ${l}`);
  assert.equal(readCounts(['INFO fake tests 999',...summary('#'),'worker pass 10 done'].join('\n')).tests,3);
  assert.equal(readCounts(['log fail 1',...summary('\u2139')].join('\r\n')).pass,3);
  assert.throws(()=>readCounts([...summary('#'),'# tests 3'].join('\n')),/MISSING_COUNTS/);
  assert.throws(()=>readCounts('INFO tests 3\nINFO pass 3\nINFO fail 0\nINFO skipped 0\nINFO cancelled 0\nINFO todo 0'),/MISSING_COUNTS/);
  assert.throws(()=>readCounts(summary('#').join('\n').replace('fail 0','fail 1')),/INCOMPLETE_TESTS/);
  assert.throws(()=>readCounts(undefined),/MISSING_COUNTS/);
});

test('LCI-P2-2: verify bounds WSL clock skew to 5000ms and stays strict on win32',()=>{
  const base=Date.parse('2026-12-22T12:00:00.000Z');
  const iso=offset=>new Date(base+offset).toISOString();
  const makeRun=(os,t0,t1,t2,t3)=>({
    summary:{platform:os==='linux'?'Unix':'Win32NT',revision:'a'.repeat(40),result:'LOCAL_PASS',stage:'verify',node:'24.22.1',expectedNode:'24.22.1',linePercent:80,started:iso(t0),finished:iso(t3)},
    trace:{schemaVersion:1,scope:'local',mappingStatus:'PASS',issues:[],revision:'a'.repeat(40),sourceRevision:'a'.repeat(40),specSha256:'s',matrixSha256:'m',timestamp:iso(t1)},
    coverage:{os,node:'v24.22.1',revision:'a'.repeat(40),job:{scope:'local',sourceRevision:'a'.repeat(40)},timestamp:iso(t2),
      schemaVersion:1,dirty:false,testExitCode:0,runtimeCoverage:'PASS',threshold:80,browser:{status:'PASS'},
      files:[{file:'src/a.js',line:{covered:8,total:10}}],totals:{line:{covered:8,total:10,percent:80}}}
  });
  const p={sha:'a'.repeat(40),files:['src/a.js'],node:'24.22.1',spec:'s',matrix:'m'};
  assert.equal(verify(p,'linux',makeRun('linux',0,-2000,1000,3000)).percent,80);
  assert.equal(verify(p,'linux',makeRun('linux',0,1000,3000,2000)).percent,80);
  assert.throws(()=>verify(p,'linux',makeRun('linux',0,-5000,6000,1000)),/TIMESTAMPS/);
  assert.throws(()=>verify(p,'linux',makeRun('linux',0,-10000,1000,3000)),/TIMESTAMPS/);
  assert.throws(()=>verify(p,'linux',makeRun('linux',0,1000,12000,2000)),/TIMESTAMPS/);
  assert.throws(()=>verify(p,'linux',makeRun('linux',0,2000,1000,3000)),/TIMESTAMPS/);
  assert.throws(()=>verify(p,'linux',makeRun('linux',5000,6000,7000,4000)),/TIMESTAMPS/);
  assert.throws(()=>verify(p,'win32',makeRun('win32',0,-2000,1000,3000)),/TIMESTAMPS/);
});
