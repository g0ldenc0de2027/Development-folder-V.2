#!/usr/bin/env node
/**
 * Fail-closed keyed-HMAC denylist leak-guard CLI (DF-SEC-07, IMP-0216).
 * Reads immutable Git staged blobs via `git cat-file blob :<path>` when `--staged` is passed.
 * Exits with code 2 (fail-closed) when denylist or HMAC key is missing/empty.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildKeyedDenylistHashes,
  scanTextWithKeyedDenylist,
} from '../control-center/src/core/leak-guard-policy.mjs';

function cleanGitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_')) delete env[k];
  }
  env.GCM_INTERACTIVE = 'never';
  return env;
}

function parseArgs(argv) {
  const out = { staged: false, denylist: '', keyEnv: 'DF_LEAK_GUARD_KEY', repoRoot: process.cwd(), files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--staged') out.staged = true;
    else if (a === '--denylist' && argv[i + 1]) { out.denylist = argv[i + 1]; i += 1; }
    else if (a === '--key-env' && argv[i + 1]) { out.keyEnv = argv[i + 1]; i += 1; }
    else if (a === '--repo-root' && argv[i + 1]) { out.repoRoot = argv[i + 1]; i += 1; }
    else if (!a.startsWith('-')) out.files.push(a);
  }
  return out;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const hmacKey = String(process.env[opts.keyEnv] || '').trim();
  if (!hmacKey) {
    console.error(`LEAK-GUARD=FAIL_CLOSED reason=MISSING_KEY_ENV:${opts.keyEnv}`);
    process.exit(2);
  }
  if (!opts.denylist || !fs.existsSync(opts.denylist)) {
    console.error('LEAK-GUARD=FAIL_CLOSED reason=DENYLIST_FILE_MISSING');
    process.exit(2);
  }
  const terms = fs.readFileSync(opts.denylist, 'utf8').split(/\r?\n/);
  const built = buildKeyedDenylistHashes(terms, hmacKey);
  if (!built.ok) {
    console.error(`LEAK-GUARD=FAIL_CLOSED reason=${built.reason}`);
    process.exit(2);
  }

  const env = cleanGitEnv();
  const findings = [];
  if (opts.staged) {
    const listed = execFileSync('git', ['-C', opts.repoRoot, 'diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
      env,
      encoding: 'utf8',
      windowsHide: true,
    });
    const relPaths = listed.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const rel of relPaths) {
      const blob = execFileSync('git', ['-C', opts.repoRoot, 'cat-file', 'blob', `:${rel}`], {
        env,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      const res = scanTextWithKeyedDenylist(blob, { hashedDenylist: built.hashes, key: hmacKey });
      if (!res.ok) {
        for (const m of res.matches) findings.push({ path: rel, ...m });
      }
    }
  } else {
    for (const f of opts.files) {
      const full = path.resolve(opts.repoRoot, f);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, 'utf8');
      const res = scanTextWithKeyedDenylist(content, { hashedDenylist: built.hashes, key: hmacKey });
      if (!res.ok) {
        for (const m of res.matches) findings.push({ path: f, ...m });
      }
    }
  }

  if (findings.length > 0) {
    console.error(JSON.stringify({ status: 'fail', count: findings.length, findings }, null, 2));
    process.exit(1);
  }
  console.log(`LEAK-GUARD=PASS denylistTerms=${built.count} mode=${opts.staged ? 'staged' : 'files'}`);
}

main();
