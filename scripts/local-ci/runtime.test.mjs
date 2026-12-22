import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
for (const page of ['center.html', 'studio.html']) {
  test(page + ' inline JavaScript parses without execution', () => {
    const scripts = [...read(page).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0);
    for (const [, body] of scripts) {
      assert.ok(body.trim());
      new Script(body, { filename: page });
    }
  });
}

test('CI validates exact Node and rejects the other runtime profile', () => {
  const probe = fileURLToPath(new URL('../verify-ci-node.mjs', import.meta.url));
  const target = read('../../.node-version').trim();
  const floor = JSON.parse(read('../../config/runtime-support.json')).node.minimumVersion;
  for (const [mode, expected] of [['target', target], ['minimum', floor]]) {
    const result = spawnSync(process.execPath, [probe, mode], { encoding: 'utf8' });
    if (process.versions.node === expected) {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /CI_NODE_SQLITE=PASS/);
    } else {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /CI Node version drift/);
    }
  }
});

test('both hosted jobs select exact Node and control-center also exercises the floor', () => {
  const workflow = read('../../.github/workflows/quality-gate.yml');
  const jobs = workflow.split(/^  control-center-ci:\s*$/m);
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    assert.match(job, /uses: actions\/setup-node@[0-9a-f]{40}\s+with:\s+node-version-file: \.node-version\s+package-manager-cache: false/);
    assert.match(job, /node scripts\/verify-ci-node\.mjs target/);
  }
  assert.match(jobs[1], /node-version: \$\{\{ steps\.node_floor\.outputs\.version \}\}/);
  assert.ok(jobs[1].indexOf('verify-ci-node.mjs minimum') < jobs[1].indexOf('verify-ci-node.mjs target'));
  assert.match(jobs[1], /node scripts\/verify-ci-node\.mjs minimum/);
});
