import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint, verify, afterMerge, reconcile } from './admission.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));

test('LCI-P2-1: canonical fingerprint, order-independent checks digest, null afterMerge, double-fault reconcile', async () => {
  assert.equal(fingerprint({ b: 1, a: { z: 2, c: 3 } }), fingerprint({ a: { c: 3, z: 2 }, b: 1 }));
  assert.notEqual(fingerprint([1, 2]), fingerprint([2, 1]));

  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const merge = 'c'.repeat(40);
  const tree = 'd'.repeat(40);
  const job = { id: 'win-unit', platform: 'windows', tests: 2 };
  const reports = ['source', 'merge'].map((target) => ({
    ...job,
    target,
    sha: target === 'source' ? head : merge,
    tree,
    parents: [base, head],
    status: 'PASS',
    passed: 2,
    failed: 0,
    skipped: 0,
    coverage: 90,
  }));
  const policy = {
    repository: 'owner/repo',
    head,
    base,
    merge,
    tree,
    jobs: [job],
    minCoverage: 80,
    checks: ['check-b', 'check-a'],
    hashes: Object.fromEntries(reports.map((r) => [`${r.target}:${r.id}`, fingerprint(r)])),
  };
  const checksAB = [
    { id: 'check-a', sha: merge, status: 'success' },
    { id: 'check-b', sha: merge, status: 'success' },
  ];
  const checksBA = [checksAB[1], checksAB[0]];
  const v1 = verify(policy, reports, checksAB);
  const v2 = verify(policy, reports, checksBA);
  assert.equal(v1.digest, v2.digest);
  assert.equal(afterMerge(policy, null), 'INCIDENT');
  assert.equal(afterMerge(null, {}), 'INCIDENT');

  const key = fingerprint(['merge', v1.digest]);
  let lookupCalls = 0;
  const adapter = {
    async lookup() {
      lookupCalls += 1;
      if (lookupCalls >= 2) throw new Error('LOOKUP_DOWN');
      return null;
    },
    async current() {
      return { repository: policy.repository, head, base, merge, allowed: true };
    },
    async apply() {
      throw new Error('APPLY_TIMEOUT');
    },
  };
  const consent = { key, revoked: false, expires: Date.now() + 60_000 };
  assert.equal(await reconcile({ policy, reports, checks: checksAB, action: 'merge' }, consent, adapter), 'UNKNOWN');
  assert.equal(lookupCalls, 2);
});

test('LCI-P2-3: control.mjs guards typeof option before regex and rejects missing verify option', () => {
  const src = readFileSync(join(HERE, 'control.mjs'), 'utf8');
  assert.match(src, /typeof\s+option\s*!==\s*['"]string['"]/);
  const tempDir = mkdtempSync(join(tmpdir(), 'df-lci-t494-'));
  try {
    const res = spawnSync(
      process.execPath,
      [join(HERE, 'control.mjs'), 'verify', 'a'.repeat(40)],
      { cwd: tempDir, encoding: 'utf8', windowsHide: true },
    );
    assert.notEqual(res.status, 0);
    assert.match(`${res.stdout}\n${res.stderr}`, /STALE_HEAD|BAD_RUN_NAME/);
    assert.doesNotMatch(`${res.stdout}\n${res.stderr}`, /runs[\\/]undefined/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('LCI-07: studio.html preserves snapshot on errors, disables controls while busy, guards resources, keeps nonce', () => {
  const html = readFileSync(join(HERE, 'studio.html'), 'utf8');
  assert.match(html, /<script\s+nonce="__NONCE__">/);
  const catchBlock = html.match(/catch\s*\([^)]*\)\s*\{([\s\S]*?)finally\s*\{/)?.[1] ?? '';
  assert.ok(catchBlock.length > 0, 'Expected load() catch block');
  const outsideLogin = catchBlock.replace(/if\s*\(\s*login\.open\s*\)\s*\{[^}]*\}/, '');
  assert.doesNotMatch(outsideLogin, /data\s*=\s*null/);
  assert.match(html, /\.disabled\s*=\s*true/);
  assert.match(html, /Number\.isFinite/);
  assert.match(html, /409/);
  assert.match(html, /msgKey=/);
  assert.match(html, /Array\.isArray\(next\.runs\)/);
});

test('LCI-08: install.mjs uses realpathSync.native, broken-symlink lstatSync, and partial-write rollback', () => {
  const src = readFileSync(join(HERE, 'install.mjs'), 'utf8');
  assert.match(src, /realpathSync\.native/);
  assert.doesNotMatch(src, /existsSync\([^)]+\)\s*&&\s*lstatSync/);
  assert.match(src, /lstatSync/);
  assert.match(src, /unlinkSync/);
  assert.match(src, /ENOENT/);
});
