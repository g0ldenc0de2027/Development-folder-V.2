import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isStrictReadOnlyCommand } from '../src/core/agy-acp-policy.mjs';
import { createLlmCircuitBreaker } from '../src/core/llm-circuit-breaker.mjs';
import { createWalValve } from '../src/core/sqlite-wal-valve.mjs';
import { readUsageReceiptsDir, writeUsageReceiptAtomic, buildUsageReceiptV2 } from '../src/core/usage-receipts.mjs';
import { readTokenCraftSummary } from '../src/core/token-craft-telemetry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const CC_SRC = path.join(CC_ROOT, 'src');
const CC_TEST = path.join(CC_ROOT, 'test');

function walkMjs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMjs(full, out);
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('T-594 Unlisted-Test Gate: every control-center/test/*.test.mjs must be registered in package.json npm test', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CC_ROOT, 'package.json'), 'utf8'));
  const listed = new Set([...String(pkg.scripts?.test || '').matchAll(/test\/([a-z0-9._-]+\.test\.mjs)/gi)].map((m) => m[1]));
  const onDisk = fs.readdirSync(CC_TEST).filter((n) => n.endsWith('.test.mjs'));
  const missing = onDisk.filter((n) => !listed.has(n));
  assert.deepEqual(missing, [], `Unlisted test files missing from npm test: ${missing.join(', ')}`);
});

test('T-594 DF-SEC-45: zero PEM-header-only secret regexes (AP-004) in control-center/src', () => {
  const headerOnlyRe = new RegExp('/' + '-----BEG' + 'IN \\[A-Z0-9 \\]\\+ PRIVATE KEY-----/[gim]*');
  const offenders = [];
  for (const file of walkMjs(CC_SRC)) {
    const src = fs.readFileSync(file, 'utf8');
    if (headerOnlyRe.test(src)) offenders.push(path.relative(CC_SRC, file));
  }
  assert.deepEqual(offenders, [], `AP-004 violation in ${offenders.join(', ')}`);
});

test('T-594: agy-acp-policy blocks rg --pre, git diff --no-index/--textconv, grep -f, and out-of-root paths', () => {
  assert.equal(isStrictReadOnlyCommand('rg --pre sh foo .'), false);
  assert.equal(isStrictReadOnlyCommand('rg --pre=node foo .'), false);
  assert.equal(isStrictReadOnlyCommand('rg --config evil.rg foo .'), false);
  assert.equal(isStrictReadOnlyCommand('rg --config=evil.rg foo .'), false);
  assert.equal(isStrictReadOnlyCommand('git diff --no-index a b'), false);
  assert.equal(isStrictReadOnlyCommand('git diff --ext-diff HEAD'), false);
  assert.equal(isStrictReadOnlyCommand('git show --textconv HEAD:a'), false);
  assert.equal(isStrictReadOnlyCommand('grep -f /etc/passwd foo'), false);
  assert.equal(isStrictReadOnlyCommand('grep -fC:\\Windows\\win.ini foo'), false);
  assert.equal(isStrictReadOnlyCommand('cat C:\\Windows\\System32\\drivers\\etc\\hosts', { allowedRoot: 'C:\\repo' }), false);
  assert.equal(isStrictReadOnlyCommand('cat \\Windows\\System32\\drivers\\etc\\hosts', { allowedRoot: 'C:\\repo' }), false);
  assert.equal(isStrictReadOnlyCommand('cat \\\\server\\share\\secret.txt', { allowedRoot: 'C:\\repo' }), false);
  assert.equal(isStrictReadOnlyCommand('cat C:\\repo\\README.md', { allowedRoot: 'C:\\repo' }), true);
  assert.equal(isStrictReadOnlyCommand('git status'), true);
});

test('T-594: llm-circuit-breaker ignores late success from an earlier circuit generation', () => {
  const cb = createLlmCircuitBreaker({ cooldownLadderMs: [60_000] });
  const g0 = cb.getGeneration('codex');
  const trip = cb.recordFailure('codex', { stderr: '429 rate limit exceeded' }, 1000);
  assert.equal(trip.tripped, true);
  assert.equal(cb.recordSuccess('codex', g0), false);
  assert.equal(cb.canExecute('codex', 2000).allowed, false);
  assert.equal(cb.recordSuccess('codex', trip.generation), true);
  assert.equal(cb.canExecute('codex', 2000).allowed, true);
});

test('T-594: sqlite-wal-valve records PRAGMA errors & effective mode without swallowing silently', () => {
  const valve = createWalValve({
    db: {
      exec() { throw new Error('PRAGMA_LOCKED'); },
      prepare() { return { get() { return { journal_mode: 'delete' }; } }; },
    },
    dbPath: '',
  });
  const stats = valve.getStats();
  assert.equal(stats.initErrors.length, 2);
  assert.equal(stats.effectiveJournalMode, 'delete');
});

test('T-594: usage-receipts exposes partial/rejectedCount instead of silently dropping corrupt JSON', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t594-rcpt-'));
  try {
    const dir = path.join(tmp, 'import-usage');
    fs.mkdirSync(dir, { recursive: true });
    const rec = buildUsageReceiptV2({
      providerId: 'codex',
      modelId: 'gpt-6.3-astra',
      sessionId: 's1',
      inputTokens: 100,
      outputTokens: 50,
      windowStartUtc: '2026-12-30T00:00:00Z',
      windowEndUtc: '2026-12-30T01:00:00Z',
    });
    writeUsageReceiptAtomic(tmp, rec);
    fs.writeFileSync(path.join(dir, 'a'.repeat(64) + '.json'), '{not-json', 'utf8');
    const summary = readUsageReceiptsDir(tmp);
    assert.equal(summary.available, true);
    assert.equal(summary.partial, true);
    assert.equal(summary.rejectedCount, 1);
    assert.equal(summary.rejectedReasons.corrupt_json, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('T-594: token-craft-telemetry reports not_installed when default dir absent', () => {
  const orig = process.env.TOKEN_CRAFT_DB;
  const origLocal = process.env.LOCALAPPDATA;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t594-tc-'));
  try {
    delete process.env.TOKEN_CRAFT_DB;
    process.env.LOCALAPPDATA = path.join(tmp, 'nonexistent-localappdata');
    const sum = readTokenCraftSummary();
    assert.equal(sum.available, false);
    assert.equal(sum.sourceState, 'not_installed');
  } finally {
    if (orig === undefined) delete process.env.TOKEN_CRAFT_DB; else process.env.TOKEN_CRAFT_DB = orig;
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
