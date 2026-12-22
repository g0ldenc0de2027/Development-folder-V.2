import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModuleRegistry } from '../src/modules/registry.mjs';
import { createDesignSystemModule } from '../src/modules/design-system.mjs';
import { ProjectViewerBridge } from '../src/core/project-viewer-bridge.mjs';
import { synthesizeConcepts } from '../design-system/synthesizer.mjs';
import { MAX_PORTFOLIO_BYTES, registerPortfolioFingerprint } from '../design-system/portfolio-registry.mjs';

function registryFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't489-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'registry.json');
}

test('CC-01 checks both writes before dispatch and keeps lint public', async (t) => {
  const mod = createDesignSystemModule();
  const handler = t.mock.method(mod.tools[0], 'handler');
  const registry = new ModuleRegistry([mod]);
  const decisions = { synthetic: 'accepted' };
  const cfg = { designSystem: { advisorDecisions: decisions, extra: 42 } };
  const ctx = {
    sessionToken: 'test-session',
    store: { mutateControlConfig: (update) => update(cfg), appendOperatorAudit: async () => {} },
  };
  const invoke = (args) => registry.invokeTool('app_design_system_action', args, ctx);
  const prefs = { action: 'set_preferences', theme: 'dark' };
  for (const args of [prefs, { action: 'set_advisor_decision', findingId: 'demo', decision: 'accepted' }]) {
    await assert.rejects(invoke(args), /WRITE_ACTION_UNAUTHORIZED:app_design_system_action/);
  }
  assert.equal(handler.mock.callCount(), 0);
  await invoke({ ...prefs, _appToken: ctx.sessionToken });
  assert.equal(cfg.designSystem.theme, 'dark');
  assert.equal(cfg.designSystem.extra, 42);
  assert.deepEqual(cfg.designSystem.advisorDecisions, decisions);
  assert.notEqual(cfg.designSystem.advisorDecisions, decisions);
  assert.ok((await invoke({ action: 'lint_snippet', snippet: '<main>Demo</main>' })).report);
});

test('P01 registry errors require explicit opt-out and remain visible', (t) => {
  const registryPath = registryFile(t);
  for (const [raw, error] of [
    ['{', /PORTFOLIO_CORRUPT_REGISTRY/],
    ['{"schemaVersion":99,"entries":[]}', /PORTFOLIO_UNSUPPORTED_SCHEMA/],
    ['x'.repeat(MAX_PORTFOLIO_BYTES + 1), /PORTFOLIO_SIZE_LIMIT_EXCEEDED/],
  ]) {
    fs.writeFileSync(registryPath, raw);
    assert.throws(() => synthesizeConcepts({}, null, { registryPath }), error);
    const result = synthesizeConcepts({}, null, { registryPath, strictPortfolio: false });
    assert.equal(result.partial, true);
    assert.match(result.portfolioRegistryError, error);
    assert.equal(result.concepts.length, 3);
  }
  assert.equal(synthesizeConcepts({}, [], { registryPath }).partial, undefined);
});

const dna = { project_id: 'sample', archetype: 'demo' };

function oldLock(file, pid) {
  fs.writeFileSync(file, JSON.stringify({ pid, token: 'previous-owner' }));
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(file, old, old);
}

test('P02 recovers stale dead PID and releases its own token', (t) => {
  const file = registryFile(t);
  const lock = file + '.lock';
  oldLock(lock, 2147483647);
  const rename = fs.renameSync;
  let owner;
  t.mock.method(fs, 'renameSync', (src, dst) => {
    owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
    return rename(src, dst);
  });
  assert.equal(registerPortfolioFingerprint(dna, file).ok, true);
  assert.match(owner.token, /^[0-9a-f-]{36}$/);
  assert.equal(owner.pid, process.pid);
  assert.equal(fs.existsSync(lock), false);
});

test('P02 release preserves a replacement with the same PID', (t) => {
  const file = registryFile(t);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dst) => {
    oldLock(file + '.lock', process.pid);
    return rename(src, dst);
  });
  registerPortfolioFingerprint(dna, file);
  assert.equal(JSON.parse(fs.readFileSync(file + '.lock', 'utf8')).token, 'previous-owner');
});

test('P02 old live owner survives timeout', (t) => {
  const file = registryFile(t);
  oldLock(file + '.lock', process.pid);
  const original = fs.readFileSync(file + '.lock');
  assert.throws(() => registerPortfolioFingerprint(dna, file), /PORTFOLIO_LOCK_TIMEOUT/);
  assert.deepEqual(fs.readFileSync(file + '.lock'), original);
});

function viewer(t, respond) {
  const bridge = new ProjectViewerBridge({});
  bridge.url = 'http://127.0.0.1:8765/';
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(respond(new URL(url))));
  return bridge;
}

test('VIEW-01 normalizes nested and flat studio snapshots including zeros', async (t) => {
  const knowledge = { localRecords: 2, sharedRecords: 3, sharedInboxPending: 0 };
  const releaseReadiness = { mcpToolsCount: 4, specStatus: 'READY' };
  const flat = { studioVersion: 'v3', ...knowledge, ...releaseReadiness };
  let payload;
  const bridge = viewer(t, (url) => url.pathname === '/studio' ? payload : []);
  for (payload of [{ studioVersion: 'v3', knowledge, releaseReadiness }, flat]) {
    bridge.lastStudio = null;
    await bridge.fetchLiveSnapshots();
    const { fetchedAtUtc, ...fields } = bridge.lastStudio;
    assert.deepEqual(fields, flat);
  }
});

test('VIEW-01 forwards encoded frames and separates period cache entries', async (t) => {
  const bridge = viewer(t, (url) => ({ query: url.search }));
  for (const frame of ['', 'a&b', 'other']) {
    const suffix = frame ? '&frame=' + encodeURIComponent(frame) : '';
    const period = await bridge.fetchPeriod('demo', 7, frame);
    assert.equal(period.query, '?project=demo&days=7' + suffix);
    const card = await bridge.fetchCard('demo', 'task', 'v1', frame);
    assert.equal(card.query, '?project=demo&task=task&version=v1' + suffix);
  }
  assert.equal(new Set(Object.values(bridge.lastPeriodByKey).map((v) => v.query)).size, 3);
});

test('VIEW-01 stops a verified hydrated PID without a child handle', { skip: process.platform !== 'win32' }, async () => {
  const killed = [];
  const bridge = new ProjectViewerBridge({ supervisor: { killPidTree: async (pid) => killed.push(pid) } });
  bridge.hydrateSavedState = async () => { bridge.pid = process.pid; };
  bridge.findExternalViewerPids = async () => [bridge.pid];
  bridge.persistState = async () => {};
  bridge.getStatus = async () => ({});
  await bridge.stop();
  assert.deepEqual(killed, [process.pid]);
});

test('P02 retries transient Windows open errors and recovers an abandoned empty lock', (t) => {
  const file = registryFile(t);
  const lock = file + '.lock';
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(lock, old, old);
  const open = fs.openSync;
  const errors = ['EPERM', 'EBUSY', 'EACCES'];
  t.mock.method(fs, 'openSync', (target, flags, mode) => {
    if (target === lock && flags === 'wx' && errors.length) {
      throw Object.assign(new Error('transient'), { code: errors.shift() });
    }
    return open(target, flags, mode);
  });
  assert.equal(registerPortfolioFingerprint(dna, file).ok, true);
  assert.equal(errors.length, 0);
  assert.equal(fs.existsSync(lock), false);
});
