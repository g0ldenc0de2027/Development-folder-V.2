import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BugOutbox } from '../src/verify/sealed-vault.mjs';

function registry(t) {
  const root = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, 't336-'));
  assert.equal(path.dirname(dir), root);
  t.after(() => {
    assert.equal(fs.realpathSync(dir), dir);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      assert.ok(entry.isFile());
      assert.match(entry.name, /^bugs\.json(?:\.lock\.sqlite(?:-journal)?|\.[\da-f-]+\.tmp)?$/);
      fs.unlinkSync(path.join(dir, entry.name));
    }
    fs.rmdirSync(dir);
  });
  const persistFile = path.join(dir, 'bugs.json');
  return { persistFile, writer: new BugOutbox({ persistFile }) };
}

function expectPublished(file, rows) {
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), rows);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp')), []);
  const reopened = new BugOutbox({ persistFile: file });
  for (const row of rows) assert.deepEqual(reopened.getBug(row.id), row);
}

test('T-336 reader sees ordinary creations and status changes after opening', (t) => {
  const { persistFile, writer } = registry(t);
  const observer = new BugOutbox({ persistFile });
  const created = writer.createBug({ title: 'Spelling', severity: 'P3' });
  assert.deepEqual(observer.getBug(created.id), created);
  const triaged = writer.transitionBug(created.id, 'TRIAGED');
  assert.deepEqual(observer.getBug(created.id), { ...created, status: 'TRIAGED' });
  expectPublished(persistFile, [triaged]);
});

test('T-336 temporary Windows rename errors retry just the same complete file', (t) => {
  const { persistFile, writer } = registry(t);
  const first = writer.createBug({ title: 'Spacing' });
  const original = fs.renameSync;
  const prior = fs.readFileSync(persistFile);
  const attempts = [];
  t.mock.method(fs, 'renameSync', (staging, file) => {
    assert.equal(file, persistFile);
    assert.equal(path.dirname(staging), path.dirname(file));
    assert.notEqual(staging, file);
    assert.deepEqual(fs.readFileSync(file), prior);
    attempts.push({ staging, bytes: fs.readFileSync(staging) });
    const code = ['EPERM', 'EBUSY'][attempts.length - 1];
    if (code) throw Object.assign(new Error(code), { code, syscall: 'rename' });
    return original(staging, file);
  });
  const add = () => writer.createBug({ title: 'Layout', severity: 'P3' });
  if (process.platform === 'win32') {
    const second = add();
    assert.equal(attempts.length, 3);
    for (const attempt of attempts) assert.deepEqual(attempt, attempts[0]);
    assert.deepEqual(fs.readFileSync(persistFile), attempts[0].bytes);
    expectPublished(persistFile, [first, second]);
  } else {
    assert.throws(add, { code: 'EPERM' });
    assert.equal(attempts.length, 1);
    expectPublished(persistFile, [first]);
  }
});

for (const code of ['EPERM', 'EIO', 'EACCES']) {
  test(`T-336 persistent ${code} reports the last error and keeps the prior status`, (t) => {
    const { persistFile, writer } = registry(t);
    const first = writer.createBug({ title: 'Heading' });
    const prior = fs.readFileSync(persistFile);
    const errors = [];
    t.mock.method(fs, 'renameSync', () => {
      const error = Object.assign(new Error(code), { code, syscall: 'rename' });
      errors.push(error);
      throw error;
    });
    assert.throws(() => writer.transitionBug(first.id, 'TRIAGED'), err => err === errors.at(-1));
    assert.equal(errors.length, process.platform === 'win32' && code === 'EPERM' ? 4 : 1);
    assert.deepEqual(fs.readFileSync(persistFile), prior);
    assert.deepEqual(writer.getBug(first.id), first);
    expectPublished(persistFile, [first]);
  });
}

test('T-336 an unconfirmed result is not replayed when the staged file has moved', (t) => {
  const { persistFile, writer } = registry(t);
  const id = 'c154a1fa-2a2e-441f-be40-45a32b8d59b0';
  const original = fs.renameSync;
  const uncertain = Object.assign(new Error('No acknowledgement'), { code: 'EPERM', syscall: 'rename' });
  let calls = 0;
  t.mock.method(fs, 'renameSync', (staging, file) => {
    calls++;
    original(staging, file);
    throw uncertain;
  });
  assert.throws(() => writer.createBug({ id, title: 'Labels' }), err => err === uncertain);
  assert.equal(calls, 1);
  expectPublished(persistFile, [{ id, title: 'Labels', severity: 'P2', status: 'NEW',
    ref: `refs/arbiter/state/ledger/bugs/${id}.json` }]);
});

test('T-460 a legacy empty sidecar excludes another writer before the first snapshot read', (t) => {
  const { persistFile, writer } = registry(t);
  const sidecar = persistFile + '.lock.sqlite';
  fs.writeFileSync(sidecar, '');
  const read = fs.readFileSync;
  let checked = false;
  const mock = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === persistFile) {
      const peer = new DatabaseSync(sidecar);
      try {
        assert.equal(peer.prepare('PRAGMA schema_version').get().schema_version > 0, true);
        assert.throws(() => peer.exec('BEGIN IMMEDIATE'), { errcode: 5 });
        checked = true;
      } finally {
        peer.close();
      }
    }
    return read(file, ...args);
  });
  const bug = writer.createBug({ title: 'First', severity: 'P0' });
  mock.mock.restore();
  assert.ok(checked);
  expectPublished(persistFile, [bug]);
  assert.ok(writer.isReleaseBlocked());
});

test('T-336 two processes publish 500 ordinary records each', async (t) => {
  const { persistFile, writer: observer } = registry(t);
  const severities = ['P2', 'P3'];
  const worker = new URL('./fixtures/bug-outbox-writer.mjs', import.meta.url);
  const children = severities.map(severity => fork(worker, [persistFile, severity], { timeout: 60_000 }));
  let ready = 0;
  for (const child of children) {
    child.once('message', (message) => {
      if (message === 'ready' && ++ready === children.length) {
        for (const peer of children) peer.send('start');
      }
    });
  }
  const exits = await Promise.all(children.map(child => once(child, 'exit')));
  assert.deepEqual(exits, [[0, null], [0, null]]);
  const rows = JSON.parse(fs.readFileSync(persistFile, 'utf8'));
  assert.equal(rows.length, 1000);
  assert.equal(new Set(rows.map(row => row.id)).size, 1000);
  const byTitle = new Map(rows.map(row => [row.title, row]));
  const reopened = new BugOutbox({ persistFile });
  for (const severity of severities) {
    for (let i = 0; i < 500; i++) {
      const title = `${severity}/${i}`;
      const row = byTitle.get(title);
      assert.ok(row, title);
      assert.deepEqual(row, { title, severity, id: row.id, status: 'NEW', ref: `refs/arbiter/state/ledger/bugs/${row.id}.json` });
      assert.deepEqual(observer.getBug(row.id), row);
      assert.deepEqual(reopened.getBug(row.id), row);
    }
  }
  assert.deepEqual(fs.readdirSync(path.dirname(persistFile)).filter(name => name.endsWith('.tmp')), []);
});
