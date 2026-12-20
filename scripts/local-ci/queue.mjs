import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';

export function openQueue(path){
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS jobs(
      id INTEGER PRIMARY KEY, sha TEXT NOT NULL, os TEXT NOT NULL, config TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('queued','running','passed','failed','interrupted')),
      attempt INTEGER NOT NULL DEFAULT 0, ticket TEXT, changed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(sha,os,config));
    CREATE UNIQUE INDEX IF NOT EXISTS single_worker ON jobs(state) WHERE state='running';
    CREATE TABLE IF NOT EXISTS receipts(sha TEXT,os TEXT,folder TEXT,digest TEXT NOT NULL,counts TEXT NOT NULL,
      PRIMARY KEY(sha,os,folder));
    CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, job INTEGER NOT NULL,
      attempt INTEGER NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  function event(row,detail){
    db.prepare('INSERT INTO events(job,attempt,state,detail) VALUES (?,?,?,?)').run(row.id,row.attempt,row.state,detail);
    return row;
  }
  return {
    close:()=>db.close(),
    list:()=>db.prepare('SELECT id,sha,os,state,attempt,changed FROM jobs ORDER BY id DESC LIMIT 50').all(),
    history:()=>db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 50').all(),
    request(sha,os,config,retry=false){
      if(!/^[a-f0-9]{40}$/.test(sha)||!['win32','linux'].includes(os)||!/^[a-f0-9]{64}$/.test(config))throw Error('INVALID_JOB');
      return transaction(()=>{
        const row=db.prepare('SELECT * FROM jobs WHERE sha=? AND os=? AND config=?').get(sha,os,config);
        if(!row)return event(db.prepare("INSERT INTO jobs(sha,os,config,state) VALUES(?,?,?,'queued') RETURNING *").get(sha,os,config),'new');
        if(retry&&['failed','interrupted','passed'].includes(row.state))
          return event(db.prepare("UPDATE jobs SET state='queued',changed=CURRENT_TIMESTAMP WHERE id=? RETURNING *").get(row.id),'explicit retry');
        return row;
      });
    },
    claim(id){
      return transaction(()=>{
        const row=db.prepare(`UPDATE jobs SET state='running',attempt=attempt+1,ticket=?,changed=CURRENT_TIMESTAMP
          WHERE id=? AND state='queued' AND NOT EXISTS(SELECT 1 FROM jobs WHERE state='running') RETURNING *`).get(randomUUID(),id);
        if(!row)throw Error('BUSY_OR_NOT_QUEUED');
        return event(row,'started');
      });
    },
    receipt:(sha,os,folder)=>db.prepare('SELECT digest,counts FROM receipts WHERE sha=? AND os=? AND folder=?').get(sha,os,folder),
    finish(job,pass,detail,proof){
      return transaction(()=>{
        const row=db.prepare(`UPDATE jobs SET state=?,ticket=NULL,changed=CURRENT_TIMESTAMP
          WHERE id=? AND state='running' AND ticket=? RETURNING *`).get(pass?'passed':'failed',job.id,job.ticket);
        if(!row)throw Error('STALE_WORKER');
        if(pass&&proof)db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(
          row.sha,row.os,detail,proof.digest,JSON.stringify(proof.counts));
        return event(row,detail);
      });
    },
    recover(id,attempt){
      return transaction(()=>{
        const row=db.prepare(`UPDATE jobs SET state='interrupted',ticket=NULL,changed=CURRENT_TIMESTAMP
          WHERE id=? AND attempt=? AND state='running' RETURNING *`).get(id,attempt);
        if(!row)throw Error('NOT_CURRENT_ATTEMPT');
        return event(row,'operator confirmed worker stopped');
      });
    }
  };
}
