#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Shift-Left <2s author-time check (`ze quick`).
 * Checks changed files for conflict markers, LF line endings, trailing newline,
 * CLI worker residue (`.mimocode/`, `.mimosa/`, `.qoder/`, `.zcode-tmp/`), and JSON syntax.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_RESIDUE_DIRS = ['.mimocode', '.mimosa', '.qoder', '.zcode-tmp'];

export function detectWorkerResidue(repoRoot) {
  const found = [];
  for (const name of WORKER_RESIDUE_DIRS) {
    if (fs.existsSync(path.join(repoRoot, name))) found.push(name);
  }
  return found;
}

export function checkTextHygiene(rel, buf) {
  const issues = [];
  if (buf.includes(13)) issues.push({ code: 'CRLF_DETECTED', file: rel });
  if (buf.length > 0 && buf[buf.length - 1] !== 10) issues.push({ code: 'MISSING_EOF_LF', file: rel });
  const text = buf.toString('utf8');
  if (/^(?:<{7}|>{7}) /m.test(text)) issues.push({ code: 'CONFLICT_MARKER', file: rel });
  if (rel.endsWith('.json')) {
    try { JSON.parse(text.replace(/^\uFEFF/, '')); } catch (err) {
      issues.push({ code: 'INVALID_JSON', file: rel, message: String(err.message || err) });
    }
  }
  return issues;
}

function runSelfTest() {
  const crlf = checkTextHygiene('a.mjs', Buffer.from('x\r\n'));
  if (!crlf.some((i) => i.code === 'CRLF_DETECTED')) throw new Error('SELFTEST_FAIL:CRLF');
  const noEof = checkTextHygiene('a.mjs', Buffer.from('x'));
  if (!noEof.some((i) => i.code === 'MISSING_EOF_LF')) throw new Error('SELFTEST_FAIL:EOF');
  const cm = checkTextHygiene('a.md', Buffer.from('<<<<<<< HEAD\n'));
  if (!cm.some((i) => i.code === 'CONFLICT_MARKER')) throw new Error('SELFTEST_FAIL:CONFLICT');
  const badJson = checkTextHygiene('a.json', Buffer.from('{bad}\n'));
  if (!badJson.some((i) => i.code === 'INVALID_JSON')) throw new Error('SELFTEST_FAIL:JSON');
  const clean = checkTextHygiene('ok.json', Buffer.from('{"ok":true}\n'));
  if (clean.length !== 0) throw new Error('SELFTEST_FAIL:CLEAN');
  console.log('ZE-QUICK-SELFTEST=PASS cases=5');
}

function main() {
  const t0 = Date.now();
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const ri = args.indexOf('--repo-root');
  const repoRoot = ri >= 0 && args[ri + 1]
    ? path.resolve(args[ri + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  const residue = detectWorkerResidue(repoRoot);
  const issues = residue.map((d) => ({ code: 'CLI_WORKER_RESIDUE', file: d }));

  const st = spawnSync('git', ['-C', repoRoot, 'status', '--porcelain=v1'], { encoding: 'utf8', timeout: 5000 });
  const changed = st.status === 0
    ? st.stdout.split(/\r?\n/).map((l) => l.slice(3).trim()).filter(Boolean)
    : [];
  const textExts = new Set(['.mjs', '.js', '.cjs', '.ps1', '.psm1', '.json', '.md', '.yml', '.yaml']);
  let checked = 0;
  for (const rel of changed) {
    if (!textExts.has(path.extname(rel).toLowerCase())) continue;
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    checked++;
    issues.push(...checkTextHygiene(rel, fs.readFileSync(full)));
  }

  const elapsedMs = Date.now() - t0;
  const ok = issues.length === 0;
  console.log(`ZE-QUICK=${ok ? 'PASS' : 'FAIL'} (checked=${checked}; residue=${residue.length}; issues=${issues.length}; ms=${elapsedMs})`);
  if (!ok) {
    console.error(JSON.stringify(issues, null, 2));
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
