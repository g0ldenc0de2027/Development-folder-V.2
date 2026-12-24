#!/usr/bin/env node
/**
 * Unified Memory & KB v2.0 — Post-Task Worker Submission Validator (`post-task.v1`).
 * Enforces zero direct KB writes by headless CLI workers (`direct_kb_writes === false`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function validatePostTask(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['NOT_OBJECT'] };
  }
  const allowed = new Set(['schema_id', 'task_id', 'worker_agent', 'status', 'changed_files', 'direct_kb_writes', 'checks_run', 'lessons_proposed', 'summary']);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push(`UNKNOWN_FIELD:${k}`);
  }
  if (obj.schema_id !== 'post-task.v1') errors.push('BAD_SCHEMA_ID');
  if (!/^T-[0-9]{3,}$/.test(String(obj.task_id || ''))) errors.push('BAD_TASK_ID');
  if (typeof obj.worker_agent !== 'string' || obj.worker_agent.length < 2) errors.push('BAD_WORKER_AGENT');
  if (!['done', 'blocked', 'failed'].includes(obj.status)) errors.push('BAD_STATUS');
  if (obj.direct_kb_writes !== false) errors.push('DIRECT_KB_WRITE_FORBIDDEN');
  if (!Array.isArray(obj.changed_files)) errors.push('CHANGED_FILES_NOT_ARRAY');
  else {
    for (const f of obj.changed_files) {
      if (typeof f === 'string' && /(?:^|[\\/])(?:0\.\s*OBSIDIAN|knowledge[\\/](?:records|rules|catalog\.json))/i.test(f)) {
        errors.push(`CANON_WRITE_ATTEMPT:${f}`);
      }
    }
  }
  if (!Array.isArray(obj.checks_run)) errors.push('CHECKS_RUN_NOT_ARRAY');
  if (!Array.isArray(obj.lessons_proposed) || obj.lessons_proposed.length > 3) errors.push('LESSONS_CAP_EXCEEDED');
  return { ok: errors.length === 0, errors };
}

function runSelfTest() {
  const good = {
    schema_id: 'post-task.v1',
    task_id: 'T-527',
    worker_agent: 'deepseek-flash',
    status: 'done',
    changed_files: ['scripts/ze-quick.mjs'],
    direct_kb_writes: false,
    checks_run: [{ command: 'node scripts/ze-quick.mjs --self-test', exit_code: 0 }],
    lessons_proposed: [],
  };
  if (!validatePostTask(good).ok) throw new Error('SELFTEST_FAIL:good');
  const badDirect = { ...good, direct_kb_writes: true };
  if (validatePostTask(badDirect).ok) throw new Error('SELFTEST_FAIL:direct_kb_writes');
  const badCanon = { ...good, changed_files: ['knowledge/records/foo.md'] };
  if (!validatePostTask(badCanon).errors.some((e) => e.startsWith('CANON_WRITE_ATTEMPT'))) {
    throw new Error('SELFTEST_FAIL:canon_write_attempt');
  }
  console.log('POST-TASK-VALIDATOR-SELFTEST=PASS cases=3');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { runSelfTest(); return; }
  const idx = args.indexOf('--validate');
  if (idx < 0 || !args[idx + 1]) {
    console.error('Usage: validate-post-task.mjs (--self-test | --validate <file.json>)');
    process.exit(1);
  }
  const obj = JSON.parse(fs.readFileSync(path.resolve(args[idx + 1]), 'utf8').replace(/^\uFEFF/, ''));
  const res = validatePostTask(obj);
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
