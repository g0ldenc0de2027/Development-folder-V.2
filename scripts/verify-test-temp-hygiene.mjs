#!/usr/bin/env node
/**
 * Isolated TEMP test wrapper failing closed on any leftover owned temporary residue.
 * Clean-room implementation for Wave 4 (T-589: DF-REL-23).
 *
 * Usage:
 *   node scripts/verify-test-temp-hygiene.mjs --selftest
 *   node scripts/verify-test-temp-hygiene.mjs -- <command> [args...]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function listEntriesRecursive(dirPath, baseDir = dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    out.push(rel);
    if (entry.isDirectory()) listEntriesRecursive(full, baseDir, out);
  }
  return out;
}

export function runWithIsolatedTemp(command, args = [], { cwd = process.cwd() } = {}) {
  const isoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-temp-hygiene-'));
  try {
    const env = {
      ...process.env,
      TEMP: isoRoot,
      TMP: isoRoot,
      TMPDIR: isoRoot,
    };
    const res = spawnSync(command, args, {
      cwd,
      env,
      stdio: 'pipe',
      encoding: 'utf8',
      windowsHide: true,
    });
    const residue = listEntriesRecursive(isoRoot);
    return {
      ok: (res.status ?? 1) === 0 && residue.length === 0,
      exitCode: res.status ?? 1,
      residue,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
    };
  } finally {
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
}

function runSelftest() {
  const clean = runWithIsolatedTemp(process.execPath, [
    '-e',
    'const fs=require("fs"),p=require("path").join(process.env.TEMP,"ok.tmp");fs.writeFileSync(p,"1");fs.unlinkSync(p);',
  ]);
  const dirty = runWithIsolatedTemp(process.execPath, [
    '-e',
    'const fs=require("fs"),p=require("path").join(process.env.TEMP,"leak.tmp");fs.writeFileSync(p,"1");',
  ]);
  if (!clean.ok) {
    console.error(`TEMP-HYGIENE-SELFTEST=FAIL clean_run_failed residue=${JSON.stringify(clean.residue)}`);
    process.exit(1);
  }
  if (dirty.ok || !dirty.residue.includes('leak.tmp')) {
    console.error('TEMP-HYGIENE-SELFTEST=FAIL dirty_run_not_caught');
    process.exit(1);
  }
  console.log('TEMP-HYGIENE-SELFTEST=PASS clean=ok dirty=caught');
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    runSelftest();
    return;
  }
  const sep = argv.indexOf('--');
  const cmdParts = sep >= 0 ? argv.slice(sep + 1) : argv;
  if (cmdParts.length === 0) {
    console.error('Usage: verify-test-temp-hygiene.mjs --selftest | -- <cmd> [args...]');
    process.exit(2);
  }
  const res = runWithIsolatedTemp(cmdParts[0], cmdParts.slice(1));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.residue.length > 0) {
    console.error(`TEMP-HYGIENE=FAIL leftover_residue=${JSON.stringify(res.residue.slice(0, 20))}`);
    process.exit(1);
  }
  if (res.exitCode !== 0) process.exit(res.exitCode);
  console.log('TEMP-HYGIENE=PASS residue=0');
}

if (process.argv[1] && path.basename(process.argv[1]).toLowerCase() === 'verify-test-temp-hygiene.mjs') {
  main();
}
