#!/usr/bin/env node
/**
 * Unified Memory & KB v2.0 — Post-Task Worker Submission Validator (`post-task.v1`).
 * Enforces zero direct KB writes by headless CLI workers (`direct_kb_writes === false`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchemaLite } from './lib/json-schema-lite.mjs';

const POST_TASK_SCHEMA_PATH = fileURLToPath(new URL('../contracts/post-task.v1.schema.json', import.meta.url));
const POST_TASK_SCHEMA = JSON.parse(fs.readFileSync(POST_TASK_SCHEMA_PATH, 'utf8'));

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function validatePostTask(obj) {
  const errors = [];
  if (!isPlainObject(obj)) {
    return { ok: false, errors: ['NOT_OBJECT'] };
  }
  const allowed = new Set(['schema_id', 'task_id', 'worker_agent', 'status', 'changed_files', 'direct_kb_writes', 'checks_run', 'lessons_proposed', 'summary']);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push(`UNKNOWN_FIELD:${k}`);
  }
  if (obj.schema_id !== 'post-task.v1') errors.push('BAD_SCHEMA_ID');
  if (!/^T-[0-9]{3,}$/.test(String(obj.task_id || ''))) errors.push('BAD_TASK_ID');
  if (typeof obj.worker_agent !== 'string' || obj.worker_agent.length < 2 || obj.worker_agent.length > 64) {
    errors.push('BAD_WORKER_AGENT');
  }
  if (!['done', 'blocked', 'failed'].includes(obj.status)) errors.push('BAD_STATUS');
  if (obj.direct_kb_writes !== false) errors.push('DIRECT_KB_WRITE_FORBIDDEN');
  if (!Array.isArray(obj.changed_files)) {
    errors.push('CHANGED_FILES_NOT_ARRAY');
  } else {
    for (let i = 0; i < obj.changed_files.length; i += 1) {
      const f = obj.changed_files[i];
      if (typeof f !== 'string' || f.length < 1 || f.length > 260) {
        errors.push(`BAD_CHANGED_FILE_ITEM:${i}`);
      } else {
        const norm = path.posix.normalize(f.replace(/\\/g, '/')).replace(/^\.\//, '');
        if (/(?:^|\/)(?:0\.\s*OBSIDIAN|knowledge\/(?:records|rules|catalog\.json))(?:\/|$)/i.test(norm)) {
          errors.push(`CANON_WRITE_ATTEMPT:${f}`);
        }
      }
    }
  }
  if (!Array.isArray(obj.checks_run)) {
    errors.push('CHECKS_RUN_NOT_ARRAY');
  } else {
    const allowedCheckKeys = new Set(['command', 'exit_code']);
    for (let i = 0; i < obj.checks_run.length; i += 1) {
      const c = obj.checks_run[i];
      if (!isPlainObject(c)) {
        errors.push(`BAD_CHECK_ITEM:${i}`);
        continue;
      }
      for (const ck of Object.keys(c)) {
        if (!allowedCheckKeys.has(ck)) errors.push(`UNKNOWN_CHECK_FIELD:${i}:${ck}`);
      }
      if (typeof c.command !== 'string' || c.command.length < 1 || c.command.length > 240) {
        errors.push(`BAD_CHECK_COMMAND:${i}`);
      }
      if (typeof c.exit_code !== 'number' || !Number.isInteger(c.exit_code) || c.exit_code < 0 || c.exit_code > 255) {
        errors.push(`BAD_CHECK_EXIT_CODE:${i}`);
      }
    }
  }
  if (!Array.isArray(obj.lessons_proposed) || obj.lessons_proposed.length > 3) {
    errors.push('LESSONS_CAP_EXCEEDED');
  } else {
    const allowedLessonKeys = new Set(['trigger', 'guard', 'repro_cmd']);
    for (let i = 0; i < obj.lessons_proposed.length; i += 1) {
      const l = obj.lessons_proposed[i];
      if (!isPlainObject(l)) {
        errors.push(`BAD_LESSON_ITEM:${i}`);
        continue;
      }
      for (const lk of Object.keys(l)) {
        if (!allowedLessonKeys.has(lk)) errors.push(`UNKNOWN_LESSON_FIELD:${i}:${lk}`);
      }
      if (typeof l.trigger !== 'string' || l.trigger.length < 3 || l.trigger.length > 240) {
        errors.push(`BAD_LESSON_TRIGGER:${i}`);
      }
      if (typeof l.guard !== 'string' || l.guard.length < 3 || l.guard.length > 240) {
        errors.push(`BAD_LESSON_GUARD:${i}`);
      }
      if (Object.hasOwn(l, 'repro_cmd') && (typeof l.repro_cmd !== 'string' || l.repro_cmd.length > 240)) {
        errors.push(`BAD_LESSON_REPRO_CMD:${i}`);
      }
    }
  }
  if (Object.hasOwn(obj, 'summary') && (typeof obj.summary !== 'string' || obj.summary.length > 2000)) {
    errors.push('BAD_SUMMARY');
  }
  const schemaRes = validateSchemaLite(POST_TASK_SCHEMA, obj);
  if (!schemaRes.ok) {
    for (const se of schemaRes.errors) {
      errors.push(`SCHEMA_VIOLATION:${se.path}:${se.code}`);
    }
  }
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
    lessons_proposed: [{ trigger: 'stale cache', guard: 'invalidate on write' }],
    summary: 'Validated cleanly.',
  };
  if (!validatePostTask(good).ok) throw new Error('SELFTEST_FAIL:good');
  const badCases = [
    ['direct_kb_writes', { ...good, direct_kb_writes: true }],
    ['canon_write_attempt', { ...good, changed_files: ['knowledge/records/foo.md'] }],
    ['worker_agent_too_long', { ...good, worker_agent: 'x'.repeat(65) }],
    ['changed_files_non_string', { ...good, changed_files: [123] }],
    ['checks_run_exit_code_999', { ...good, checks_run: [{ command: 'npm test', exit_code: 999 }] }],
    ['checks_run_unknown_key', { ...good, checks_run: [{ command: 'npm test', exit_code: 0, extra: true }] }],
    ['lessons_missing_guard', { ...good, lessons_proposed: [{ trigger: 'stale cache' }] }],
    ['lessons_unknown_key', { ...good, lessons_proposed: [{ trigger: 'stale cache', guard: 'rebuild', extra: 1 }] }],
    ['summary_non_string', { ...good, summary: 42 }],
  ];
  for (const [label, sample] of badCases) {
    if (validatePostTask(sample).ok) throw new Error(`SELFTEST_FAIL:${label}`);
  }
  if (!validatePostTask({ ...good, changed_files: ['knowledge/records/foo.md'] }).errors.some((e) => e.startsWith('CANON_WRITE_ATTEMPT'))) {
    throw new Error('SELFTEST_FAIL:canon_write_attempt_code');
  }
  console.log(`POST-TASK-VALIDATOR-SELFTEST=PASS cases=${badCases.length + 1}`);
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
