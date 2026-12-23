import { verify, fingerprint } from './admission.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';

const key = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const digest = /^[0-9a-f]{64}$/;
const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function check(value, reason) { if (!value) throw new Error(reason); }
function id(value) {
  check(typeof value === 'string' && key.test(value), 'BAD_ID');
  return value;
}
function fields(value, allowed) {
  check(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(k => allowed.includes(k)), 'BAD_FIELDS');
}

const maxPlanBytes = 5 * 1024 * 1024;
const boundedBody = `CASE WHEN length(CAST(body AS BLOB)) <= ${maxPlanBytes} THEN body END AS body`;

export function storedPlan(row) {
  try {
    if (typeof row.body !== 'string' || Buffer.byteLength(row.body)>maxPlanBytes) return null;
    const parsed = JSON.parse(row.body);
    const {version,...input} = parsed;
    if (version!==1 || input.project!==row.project || !Array.isArray(input.jobs) || input.jobs.length>256) return null;
    const compiled = compilePlan(input,new Set(input.jobs.map(job=>job.action)));
    if (compiled.digest===row.plan && hash(parsed)===row.plan) return compiled.plan;
  } catch { /* An unreadable record must not hide other runs. */ }
  return null;
}

// Compile a declarative graph only. Actions are never evaluated here.
export function compilePlan(input, actions) {
  fields(input, ['project','head','base','tree','policy','profile','environment','jobs']);
  const {project, head, base, tree, policy, profile, environment, jobs} = input;
  id(project);
  check([head,base,tree].every(v => typeof v === 'string' && sha.test(v) && v.length === head.length), 'BAD_SHA');
  check([policy,profile,environment].every(v => typeof v === 'string' && digest.test(v)), 'BAD_DIGEST');
  check(Array.isArray(jobs) && jobs.length > 0 && jobs.length <= 256, 'BAD_GRAPH');
  const graph = new Map();
  for (const job of jobs) {
    fields(job, ['id','action','needs','platform','timeoutSec']);
    const name = id(job.id);
    check(!graph.has(name), 'DUPLICATE_JOB');
    check(actions.has(id(job.action)), 'UNSUPPORTED_ACTION');
    check(['linux','windows','macos'].includes(job.platform), 'BAD_PLATFORM');
    check(Number.isInteger(job.timeoutSec) && job.timeoutSec >= 1 && job.timeoutSec <= 86400, 'BAD_TIMEOUT');
    check(Array.isArray(job.needs) && job.needs.length <= jobs.length &&
      new Set(job.needs).size === job.needs.length, 'BAD_EDGES');
    graph.set(name, {id:name, action:job.action, needs:job.needs.map(id).sort(),
      platform:job.platform, timeoutSec:job.timeoutSec});
  }
  const done = new Set(), visiting = new Set(), order = [];
  function visit(name) {
    if (done.has(name)) return;
    check(graph.has(name), 'MISSING_JOB');
    check(!visiting.has(name), 'CYCLE');
    visiting.add(name);
    const job = graph.get(name);
    job.needs.forEach(visit);
    visiting.delete(name);
    done.add(name);
    order.push(job);
  }
  [...graph.keys()].sort().forEach(visit);
  const plan = {version:1, project, head, base, tree, policy, profile, environment, jobs:order};
  return {plan, digest:hash(plan)};
}

const schema = `
CREATE TABLE projects(id TEXT PRIMARY KEY, repository TEXT NOT NULL UNIQUE, root TEXT NOT NULL UNIQUE);
CREATE TABLE plans(digest TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects, body TEXT NOT NULL);
CREATE TABLE runs(
  id TEXT PRIMARY KEY, plan TEXT NOT NULL REFERENCES plans, attempt INTEGER NOT NULL,
  parent TEXT UNIQUE REFERENCES runs, state TEXT NOT NULL, UNIQUE(plan,attempt));
CREATE UNIQUE INDEX one_active ON runs((1)) WHERE state='running';
CREATE TABLE results(run TEXT REFERENCES runs, job TEXT, code INTEGER NOT NULL, PRIMARY KEY(run,job));
CREATE TABLE requests(project TEXT REFERENCES projects, request TEXT, digest TEXT NOT NULL,
  run TEXT NOT NULL REFERENCES runs, PRIMARY KEY(project,request));
CREATE TABLE leases(resource TEXT PRIMARY KEY, epoch INTEGER NOT NULL, run TEXT REFERENCES runs,
  token TEXT, expires INTEGER);
INSERT INTO leases VALUES('local',0,NULL,NULL,NULL);
CREATE TABLE events(seq INTEGER PRIMARY KEY, run TEXT REFERENCES runs, kind TEXT, at INTEGER);
CREATE TABLE imports(source TEXT PRIMARY KEY, digest TEXT NOT NULL, jobs INTEGER, events INTEGER);
CREATE TABLE legacy_jobs(source TEXT REFERENCES imports, id INTEGER, body TEXT NOT NULL,
  PRIMARY KEY(source,id));
CREATE TABLE legacy_events(source TEXT, id INTEGER, job INTEGER, body TEXT NOT NULL,
  PRIMARY KEY(source,id), FOREIGN KEY(source,job) REFERENCES legacy_jobs(source,id));
PRAGMA user_version=1;`;

export function openDispatcher(file, {actions, clock = Date.now, resolveAdmission} = {}) {
  const allowed = new Set(actions);
  const db = new DatabaseSync(file);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const write = (sql,...args) => db.prepare(sql).run(...args);
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
    check(get('PRAGMA user_version').user_version <= 1, 'NEWER_SCHEMA');
    tx(() => {
      if (get('PRAGMA user_version').user_version === 0) {
        check(!get("SELECT 1 FROM sqlite_schema WHERE type='table'"), 'USE_NEW_DATABASE');
        db.exec(schema);
      }
      db.exec(`CREATE TABLE IF NOT EXISTS admission_receipts(
        run TEXT PRIMARY KEY REFERENCES runs, plan TEXT NOT NULL, basis TEXT NOT NULL, digest TEXT NOT NULL)`);
      check(get('SELECT epoch FROM leases WHERE resource=?','local'), 'INVALID_DATABASE');
    });
    if (file !== ':memory:') check(get('PRAGMA journal_mode=WAL').journal_mode === 'wal','WAL_REQUIRED');
    db.exec('PRAGMA synchronous=FULL');
  } catch (e) { db.close(); throw e; }
  const receipt = run => get('SELECT * FROM admission_receipts WHERE run=?',id(run));
  const resultsFor = run => db.prepare('SELECT job,code FROM results WHERE run=? ORDER BY job').all(run);
  function event(run,kind) { write('INSERT INTO events(run,kind,at) VALUES(?,?,?)', run,kind,clock()); }
  function current(lease) {
    const row = get("SELECT * FROM leases WHERE resource='local'");
    check(row.run && row.run === lease.run && row.token === lease.token &&
      row.epoch === lease.epoch && row.expires > clock(), 'STALE_WORKER');
  }
  function end(run,state) {
    write("UPDATE runs SET state=? WHERE id=? AND state='running'",state,run);
    write('UPDATE leases SET run=NULL, token=NULL, expires=NULL WHERE run=?',run);
    event(run,state);
  }
  return {
    close: () => db.close(),
    register(project,repository,root) {
      id(project);
      if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository)) id(repository);
      else check(repository.split('/').every(part => part !== '.' && part !== '..'), 'BAD_ID');
      const canonical = realpathSync.native(root);
      check(statSync(canonical).isDirectory(),'NOT_DIRECTORY');
      const path = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
      return tx(() => {
        const old = get('SELECT * FROM projects WHERE id=? OR repository=? OR root=?',project,repository,path);
        if (old) check(old.id === project && old.repository === repository && old.root === path, 'REGISTRATION_CONFLICT');
        else write('INSERT INTO projects VALUES(?,?,?)',project,repository,path);
        return project;
      });
    },
    submit(input, approved, request, parent = null, revision = null) {
      const {plan,digest} = compilePlan(input,allowed);
      check(digest === approved, 'PLAN_CHANGED');
      id(request);
      if (parent !== null) id(parent);
      const payload = hash([digest,parent]);
      return tx(() => {
        const old = get('SELECT * FROM requests WHERE project=? AND request=?',plan.project,request);
        if (old) {
          check(old.digest === payload,'IDEMPOTENCY_CONFLICT');
          return old.run;
        }
        write('INSERT OR IGNORE INTO plans VALUES(?,?,?)',digest,plan.project,JSON.stringify(plan));
        let last = get('SELECT * FROM runs WHERE plan=? ORDER BY attempt DESC LIMIT 1',digest);
        if (parent !== null) {
          if(revision!==null) check(get('SELECT max(seq) AS n FROM events WHERE run=?',parent).n===revision,'STALE_RUN');
          check(last && last.id === parent && ['failed','interrupted','blocked'].includes(last.state),'NOT_RETRYABLE');
        }
        let run = last?.id;
        if (!last || parent !== null) {
          run = randomUUID();
          write("INSERT INTO runs VALUES(?,?,?,?,'queued')",run,digest,(last?.attempt ?? 0)+1,parent);
          event(run,'queued');
        }
        write('INSERT INTO requests VALUES(?,?,?,?)',plan.project,request,payload,run);
        return run;
      });
    },
    claim() {
      return tx(() => {
        if (get('SELECT 1 FROM leases WHERE run IS NOT NULL')) return null;
        let row, plan;
        while (true) {
          row = get("SELECT * FROM runs WHERE state='queued' ORDER BY rowid LIMIT 1");
          if (!row) return null;
          const record = get(`SELECT ${boundedBody},project FROM plans WHERE digest=?`,row.plan);
          plan = storedPlan({...record,plan:row.plan});
          if (plan && plan.jobs.every(j=>allowed.has(j.action))) break;
          const reason = plan ? 'action_unavailable' : 'invalid_plan';
          write("UPDATE runs SET state='blocked' WHERE id=?",row.id);
          event(row.id,reason);
        }
        write("UPDATE runs SET state='running' WHERE id=?",row.id);
        const lease = get("UPDATE leases SET epoch=epoch+1,run=?,token=?,expires=? WHERE resource='local' RETURNING *",
          row.id,randomUUID(),clock()+60000);
        event(row.id,'running');
        return {...lease,plan};
      });
    },
    heartbeat(lease) {
      tx(() => { current(lease); write('UPDATE leases SET expires=? WHERE run=?',clock()+60000,lease.run); });
    },
    recover(run,epoch,confirmedStopped) {
      tx(() => {
        check(confirmedStopped === true && get('SELECT 1 FROM leases WHERE run=? AND epoch=? AND expires<=?',run,epoch,clock()),'RECOVERY_DENIED');
        end(run,'interrupted');
      });
    },
    finish(lease,results) {
      tx(() => {
        current(lease);
        const row = get('SELECT p.body,p.digest FROM runs r JOIN plans p ON p.digest=r.plan WHERE r.id=?',lease.run);
        const plan = JSON.parse(row.body);
        check(hash(plan) === row.digest && Array.isArray(results) && results.length === plan.jobs.length,'BAD_RESULTS');
        check(plan.jobs.every((j,i)=>results[i]?.id === j.id && Number.isInteger(results[i].code)), 'BAD_RESULTS');
        for (const result of results) write('INSERT INTO results VALUES(?,?,?)',lease.run,result.id,result.code);
        end(lease.run,results.every(r=>r.code===0) ? 'verifying' : 'failed');
      });
    },
    receipt,
    admit(run,revision) {
      id(run);
      check(typeof resolveAdmission === 'function','NO_ADMISSION_SOURCE');
      const request = get("SELECT plan FROM runs WHERE id=? AND state='verifying'",run);
      check(request && Number.isSafeInteger(revision) && revision > 0,'STALE_RUN');
      // Resolve outside the transaction. Only the trusted host supplies this callback.
      const packet = resolveAdmission({run,plan:request.plan});
      check(packet?.run===run && packet.plan===request.plan,'WRONG_EVIDENCE');
      const {policy,reports,checks} = packet;
      const {hashes,...rules} = policy;
      const proof = verify(policy,reports,checks);
      return tx(()=>{
        const row=get(`SELECT r.plan,p.body,p.project,x.repository FROM runs r
          JOIN plans p ON r.plan=p.digest JOIN projects x ON p.project=x.id
          WHERE r.id=? AND r.state='verifying'`,run);
        check(row && row.plan===request.plan &&
          get('SELECT max(seq) AS n FROM events WHERE run=?',run).n===revision,'STALE_RUN');
        const {version,...input}=JSON.parse(row.body);
        const {plan,digest}=compilePlan(input,allowed);
        check(version===1 && digest===row.plan && row.project===plan.project,'PLAN_CHANGED');
        check(row.repository===policy.repository && plan.policy===fingerprint(rules) &&
          ['head','base','tree'].every(k=>plan[k]===policy[k]),'POLICY_MISMATCH');
        const results=new Map(resultsFor(run).map(r=>[r.job,r.code]));
        check(results.size===plan.jobs.length && policy.jobs.length===plan.jobs.length &&
          plan.jobs.every(j=>results.get(j.id)===0 &&
            policy.jobs.some(p=>p.id===j.id && p.platform===j.platform)),'JOB_MISMATCH');
        write('INSERT INTO admission_receipts(run,plan,basis,digest) VALUES(?,?,?,?)',run,row.plan,proof.basis,proof.digest);
        check(write("UPDATE runs SET state='passed' WHERE id=? AND state='verifying'",run).changes===1,'STALE_RUN');
        event(run,'passed');
        return receipt(run);
      });
    },
    board() {
      return tx(()=>{
        let remaining = 12 * 1024 * 1024;
        const read = db.prepare(`SELECT ${boundedBody} FROM plans WHERE digest=?`);
        return {
        projects:db.prepare('SELECT id FROM projects ORDER BY id').all(),
        runs:db.prepare(`SELECT r.id,r.state,r.attempt,r.plan,p.project,length(CAST(p.body AS BLOB)) AS bytes,
          l.expires,(SELECT max(seq) FROM events WHERE run=r.id) AS revision,NOT EXISTS(SELECT 1 FROM runs n WHERE n.parent=r.id) AS latest
          FROM runs r JOIN plans p ON r.plan=p.digest LEFT JOIN leases l ON l.run=r.id
          ORDER BY r.rowid DESC LIMIT 500`).all().map(({bytes,...row})=>{
            if (bytes>maxPlanBytes) return {...row,body:null};
            if (bytes>remaining) return {...row,body:null,limited:true};
            remaining-=bytes;
            return {...row,body:read.get(row.plan).body};
          }),
        events:db.prepare(`SELECT e.seq,e.run,e.kind,e.at FROM events e
          ORDER BY seq DESC LIMIT 2000`).all()
        };
      });
    },
    control(run,action,revision) {
      check(Number.isSafeInteger(revision) && revision>0,'STALE_RUN');
      id(run);
      const validated = ()=>{
        const row=get(`SELECT ${boundedBody},r.plan,p.project FROM runs r JOIN plans p ON r.plan=p.digest WHERE r.id=?`,run);
        check(row,'UNKNOWN_RUN');
        const plan=storedPlan(row);
        check(plan,'INVALID_PLAN');
        return plan;
      };
      if(action==='retry') {
        const {version,...input}=validated();
        return this.submit(input,hash({version,...input}),randomUUID(),run,revision);
      }
      return tx(()=>{
        check(get('SELECT max(seq) AS n FROM events WHERE run=?',run).n===revision,'STALE_RUN');
        check(['hold','resume'].includes(action),'BAD_ACTION');
        validated();
        const [from,to]=action==='hold'?['queued','held']:['held','queued'];
        check(write('UPDATE runs SET state=? WHERE id=? AND state=?',to,run,from).changes===1,'STALE_RUN');
        event(run,to);
        return run;
      });
    },
    results: resultsFor,
    active: () => get('SELECT run,epoch,expires FROM leases WHERE run IS NOT NULL'),
    history: run => db.prepare('SELECT * FROM events WHERE run=? ORDER BY seq').all(run),
    importLegacy(source,path) { return importArchive(db,id(source),path,tx); }
  };
}

function importArchive(db, source, path, tx) {
  const old = new DatabaseSync(path,{readOnly:true});
  try {
    old.exec('PRAGMA trusted_schema=OFF; BEGIN');
    check(old.prepare('PRAGMA integrity_check').get().integrity_check === 'ok','LEGACY_CORRUPT');
    // Exclude worker tickets and free-form log text from the archive.
    check(old.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('jobs','events')").get().n === 2,'BAD_LEGACY_SCHEMA');
    const jobs = old.prepare('SELECT id,sha,os,config,state,attempt,changed FROM jobs ORDER BY id').all();
    const events = old.prepare('SELECT id,job,attempt,state,at FROM events ORDER BY id').all();
    const fingerprint = hash([jobs,events]);
    return tx(() => {
      const saved = db.prepare('SELECT * FROM imports WHERE source=?').get(source);
      if (saved) {
        check(saved.digest === fingerprint,'LEGACY_SOURCE_CHANGED');
        return saved;
      }
      db.prepare('INSERT INTO imports VALUES(?,?,?,?)').run(source,fingerprint,jobs.length,events.length);
      const job = db.prepare('INSERT INTO legacy_jobs VALUES(?,?,?)');
      const event = db.prepare('INSERT INTO legacy_events VALUES(?,?,?,?)');
      for (const row of jobs) {
        check(sha.test(row.sha) && digest.test(row.config) && ['linux','win32'].includes(row.os),'BAD_LEGACY_JOB');
        job.run(source,row.id,JSON.stringify(row));
      }
      for (const row of events) event.run(source,row.id,row.job,JSON.stringify(row));
      return db.prepare('SELECT * FROM imports WHERE source=?').get(source);
    });
  } finally { old.close(); }
}
