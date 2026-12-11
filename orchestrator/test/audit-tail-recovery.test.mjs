import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuditTailLedger } from '../src/telemetry/audit-tail.mjs';

const moduleUrl = new URL('../src/telemetry/audit-tail.mjs', import.meta.url).href;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-audit-tail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new AuditTailLedger(path.join(dir, 'audit.ndjson'));
}

test('audit append resumes after the process exits before publishing the high-water mark', (t) => {
  const ledger = fixture(t);
  ledger.appendEvent({ name: 'first' });
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    const { AuditTailLedger } = await import(process.argv[1]);
    const { default: fs } = await import('node:fs');
    const ledger = new AuditTailLedger(process.argv[2]);
    const write = fs.writeFileSync;
    const rename = fs.renameSync;
    fs.writeFileSync = (file, ...args) => {
      if (file === ledger.hwmFilePath) process.exit(73);
      return write(file, ...args);
    };
    fs.renameSync = (source, target) => {
      if (target === ledger.hwmFilePath) process.exit(73);
      return rename(source, target);
    };
    ledger.appendEvent({ name: 'second' });
  `, moduleUrl, ledger.filePath], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 73, child.stderr);
  assert.deepEqual(ledger.verifyChain(), { ok: false, reason: 'AUDIT_APPEND_PENDING' });
  assert.equal(JSON.parse(fs.readFileSync(ledger.hwmFilePath, 'utf8')).count, 1);
  assert.equal(ledger.appendEvent({ name: 'third' }).seq, 3);
  assert.equal(ledger.verifyChain().count, 3);
  assert.equal(ledger.verifyChain().ok, true);
});

test('a process exit during a partial write rolls back only the pending suffix', (t) => {
  const ledger = fixture(t);
  const first = ledger.appendEvent({ name: 'first' });
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    const { AuditTailLedger } = await import(process.argv[1]);
    const { default: fs } = await import('node:fs');
    const ledger = new AuditTailLedger(process.argv[2]);
    const open = fs.openSync;
    const write = fs.writeFileSync;
    let auditFd;
    fs.openSync = (file, ...args) => {
      const fd = open(file, ...args);
      if (file === ledger.filePath && args[0] === 'a') auditFd = fd;
      return fd;
    };
    fs.writeFileSync = (file, content, ...args) => {
      if (file === auditFd) {
        write(file, content.subarray(0, 12));
        fs.fsyncSync(file);
        process.exit(74);
      }
      return write(file, content, ...args);
    };
    ledger.appendEvent({ name: 'partial' });
  `, moduleUrl, ledger.filePath], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 74, child.stderr);
  const second = ledger.appendEvent({ name: 'new' });
  assert.equal(second.seq, 2);
  assert.equal(second.prevHash, first.hash);
  const events = fs.readFileSync(ledger.filePath, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line).event.name);
  assert.deepEqual(events, ['first', 'new']);
  assert.equal(ledger.verifyChain().ok, true);
});

test('batch append binds every event to the preceding hash and extends a legacy audit file', (t) => {
  const ledger = fixture(t);
  const first = ledger.appendEvent({ name: 'first' });
  fs.writeFileSync(ledger.hwmFilePath, JSON.stringify({ count: 1, headHash: first.hash }));
  const entries = ledger.appendEvents(Array.from({ length: 10000 }, (_, index) => ({ index })));
  assert.equal(entries.length, 10000);
  assert.equal(entries[0].prevHash, first.hash);
  assert.equal(entries.at(-1).seq, 10001);
  assert.deepEqual(ledger.verifyChain(), { ok: true, count: 10001, headHash: entries.at(-1).hash });
});
