import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { BugOutbox } from '../src/verify/sealed-vault.mjs';

const run = promisify(execFile);
const vaultUrl = new URL('../src/verify/sealed-vault.mjs', import.meta.url).href;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bug-outbox-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, 'bugs.json');
}

test('independent BugOutbox processes retain all 1000 writes and existing readers see new blockers', async (t) => {
  const persistFile = fixture(t);
  const reader = new BugOutbox({ persistFile });
  const writer = `
    const { BugOutbox } = await import(process.env.OUTBOX_MODULE);
    const outbox = new BugOutbox({ persistFile: process.argv[1] });
    for (let index = 0; index < 500; index++) {
      outbox.createBug({ severity: index === 0 ? 'P0' : 'P2' });
    }
  `;
  const args = ['--input-type=module', '--eval', writer, persistFile];
  const options = { timeout: 45000, env: { ...process.env, OUTBOX_MODULE: vaultUrl } };
  const workers = await Promise.allSettled([run(process.execPath, args, options), run(process.execPath, args, options)]);
  for (const worker of workers) {
    if (worker.status === 'rejected') throw worker.reason;
  }
  const entries = JSON.parse(fs.readFileSync(persistFile, 'utf8'));
  assert.equal(entries.length, 1000);
  assert.equal(new Set(entries.map(({ id }) => id)).size, 1000);
  assert.equal(reader.isReleaseBlocked(), true);
});

test('a competing BugOutbox writer waits through an extended SQLite lock', async (t) => {
  const persistFile = fixture(t);
  const lock = new DatabaseSync(persistFile + '.lock.sqlite');
  lock.exec('BEGIN IMMEDIATE;');
  const writer = [
    'const { BugOutbox } = await import(process.env.OUTBOX_MODULE);',
    'process.stdout.write("ready");',
    'new BugOutbox({ persistFile: process.argv[1] }).createBug();',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '--eval', writer, persistFile], {
    env: { ...process.env, OUTBOX_MODULE: vaultUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20000,
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), closed]);
    assert.equal(ready?.toString(), 'ready', stderr);
    await delay(6500);
  } finally {
    lock.close();
  }
  const [code, signal] = await closed;
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, stderr);
  assert.equal(JSON.parse(fs.readFileSync(persistFile, 'utf8')).length, 1);
});

test('failed publication preserves legacy JSON and another instance can retry', (t) => {
  const persistFile = fixture(t);
  const id = '834117ad-e46a-4851-9de3-efdb62220620';
  fs.writeFileSync(persistFile, JSON.stringify([{
    id, severity: 'P0', status: 'NEW', title: 'synthetic',
    ref: `refs/arbiter/state/ledger/bugs/${id}.json`,
  }]));
  const first = new BugOutbox({ persistFile });
  const before = fs.readFileSync(persistFile);
  const staleWriter = new BugOutbox({ persistFile });
  const failure = new Error('simulated publication failure');
  const rename = t.mock.method(fs, 'renameSync', () => { throw failure; });
  try {
    assert.throws(() => first.transitionBug(id, 'TRIAGED'), (error) => error === failure);
    assert.deepEqual(fs.readFileSync(persistFile), before);
    assert.equal(first.getBug(id).status, 'NEW');
  } finally {
    rename.mock.restore();
  }
  first.transitionBug(id, 'TRIAGED');
  assert.equal(staleWriter.getBug(id).status, 'TRIAGED');
  assert.throws(() => staleWriter.transitionBug(id, 'TRIAGED'), { code: 'ERR_INVALID_BUG_TRANSITION' });
  assert.equal(staleWriter.transitionBug(id, 'ASSIGNED').status, 'ASSIGNED');
  assert.deepEqual(fs.readdirSync(path.dirname(persistFile)).sort(), ['bugs.json', 'bugs.json.lock.sqlite']);
});

test('process exit before publication retains the snapshot and releases the writer lock', async (t) => {
  const persistFile = fixture(t);
  const outbox = new BugOutbox({ persistFile });
  const { id } = outbox.createBug({ severity: 'P0' });
  const before = fs.readFileSync(persistFile);
  const writer = `
    const { default: fs } = await import('node:fs');
    const { BugOutbox } = await import(process.env.OUTBOX_MODULE);
    fs.renameSync = () => process.exit(73);
    new BugOutbox({ persistFile: process.argv[1] }).createBug();
  `;
  await assert.rejects(run(process.execPath, ['--input-type=module', '--eval', writer, persistFile], {
    timeout: 15000, env: { ...process.env, OUTBOX_MODULE: vaultUrl },
  }), { code: 73 });
  assert.deepEqual(fs.readFileSync(persistFile), before);
  assert.equal(outbox.transitionBug(id, 'TRIAGED').status, 'TRIAGED');
  assert.equal(JSON.parse(fs.readFileSync(persistFile, 'utf8')).length, 1);
});

test('malformed persisted state aborts reads and writes without overwriting the snapshot', (t) => {
  const persistFile = fixture(t);
  const outbox = new BugOutbox({ persistFile });
  const invalid = '{"not":"an array"}';
  fs.writeFileSync(persistFile, invalid);
  assert.throws(() => outbox.isReleaseBlocked(), { code: 'ERR_BUG_OUTBOX_INVALID' });
  assert.throws(() => outbox.createBug(), { code: 'ERR_BUG_OUTBOX_INVALID' });
  assert.equal(fs.readFileSync(persistFile, 'utf8'), invalid);
});
