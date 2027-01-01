import assert from 'node:assert/strict';
import test from 'node:test';
import { ProcessSupervisor } from '../src/core/process-supervisor.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';

test('failed stops survive retention and retry until termination succeeds', async () => {
  const supervisor = new ProcessSupervisor();
  supervisor.jobs.set('a', { jobId: 'a', pid: process.pid, status: 'running', output: '' });
  let attempts = 0;
  supervisor.killPidTree = async () => ({ killed: ++attempts === 3, method: 'stub' });
  assert.equal((await supervisor.stopJob('a')).stopped, false);
  supervisor.jobs.set('b', { jobId: 'b', status: 'running' });
  assert.equal(supervisor.pruneCompletedJobs(1), 0);
  supervisor.jobs.delete('b');
  const retry = await supervisor.emergencyStopAll();
  assert.equal(retry.allStopped, false);
  assert.equal(retry.failedCount, 1);
  assert.equal((await supervisor.emergencyStopAll()).stoppedCount, 1);
  assert.equal(attempts, 3);
});

test('pause persistence failure preserves real emergency stop counts', async () => {
  const tool = createMissionControlModule().tools.find(t => t.name === 'app_wave_action');
  const result = await tool.handler({ action: 'emergency_stop_all' }, {
    store: {
      async mutateControlConfig() { throw new Error('disk unavailable'); },
      async appendOperatorAudit() {},
    },
    supervisor: { async emergencyStopAll() { return { allStopped: false, stoppedCount: 2, failedCount: 1 }; } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.pauseSaved, false);
  assert.ok(result.pauseError);
  assert.equal(result.stoppedCount, 2);
  assert.equal(result.failedCount, 1);
});

test('dashboard classification follows registered policies and defaults to write', () => {
  const registry = createModuleRegistry([{ id: 'checks', tools: [
    { name: 'app_engineering_check', inputSchema: { type: 'object', properties: { check: { type: 'string' } } }, handler() {} },
    { name: 'app_custom_read', authPolicy: 'authenticated-read', handler() {} },
  ] }]);
  assert.equal(registry.isReadOnlyInvocation('app_engineering_check', { check: 'spec_lint' }), true);
  assert.equal(registry.isReadOnlyInvocation('app_engineering_check', { check: 'unknown' }), false);
  assert.equal(registry.isReadOnlyInvocation('app_custom_read', {}), true);
  assert.equal(registry.isReadOnlyInvocation('unknown', {}), false);
});

test('registry lookup uses bounded safeFetch and parses bodyText', async (t) => {
  const { registerHooks } = await import('node:module');
  const adapter = new URL('../src/core/platform-adapters.mjs', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './platform-adapters.mjs' && context.parentURL?.endsWith('cli-freshness.mjs?bounded')) {
        return { url: adapter + '?probe', shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url !== adapter + '?probe') return next(url, context);
      return { format: 'module', shortCircuit: true, source: `
        export function safeFetch(url, options) {
          const ok = url === 'https://registry.npmjs.org/%40sample%2Fcli/latest'
            && options.allowedHosts.join() === 'registry.npmjs.org'
            && options.timeoutMs === 1234 && options.maxResponseBytes === 524288;
          return { ok, bodyText: JSON.stringify({ version: '2.0.0' }) };
        }
      ` };
    },
  });
  t.after(() => hooks.deregister());
  const { checkSingleCliFreshness } = await import('../src/core/cli-freshness.mjs?bounded');
  const result = await checkSingleCliFreshness({
    npmPackage: '@sample/cli', installedVersionText: '1.0.0', timeoutMs: 1234,
  });
  assert.equal(result.cliLatestVersion, '2.0.0');
});

test('unreadable pause error and failed audit cannot mask a successful stop', async () => {
  const tool = createMissionControlModule().tools.find(t => t.name === 'app_wave_action');
  const result = await tool.handler({ action: 'emergency_stop_all' }, {
    store: {
      async mutateControlConfig() { throw { get message() { throw new Error('unreadable'); } }; },
      async appendOperatorAudit() { throw new Error('offline'); },
    },
    supervisor: { async emergencyStopAll() { return { allStopped: true, stoppedCount: 1, failedCount: 0 }; } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.pauseSaved, false);
  assert.equal(result.pauseError, 'QUEUE_PAUSE_FAILED');
  assert.equal(result.auditError, 'OPERATOR_AUDIT_FAILED');
  assert.equal(result.allStopped, true);
  assert.equal(result.stoppedCount, 1);
  assert.equal(result.failedCount, 0);
});

test('T-522 CDX-006 / T-604 DF-AUD-03: SQLite CAS cache ignores legacy .lock files and creates none', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { LocalCasCache } = await import('../src/core/cache-engine.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't522-cas-lock-'));
  try {
    const cas = new LocalCasCache({ store: { roots: { dataDir: dir } } });
    assert.ok(cas.cacheFilePath, 'cacheFilePath must be defined');
    assert.ok(cas.cacheFilePath.endsWith('local-cas-cache.sqlite'));
    const lockPath = `${cas.cacheFilePath}.lock`;

    // Legacy stale or corrupt .lock files do not block SQLite CAS operations and are never created by cache-engine.
    fs.writeFileSync(lockPath, 'not-a-pid\n', 'utf8');
    const putRes = await cas.put({ key: 't522-key', value: 'sqlite-ok' });
    assert.equal(putRes.ok, true);
    const getRes = await cas.get({ key: 't522-key' });
    assert.equal(getRes.hit, true);
    assert.equal(getRes.value, 'sqlite-ok');
    assert.equal(fs.existsSync(lockPath), true, 'legacy unrelated .lock file must not be unlinked');
    const createdLocks = fs.readdirSync(dir).filter((f) => f.endsWith('.lock') && f !== 'local-cas-cache.sqlite.lock');
    assert.deepEqual(createdLocks, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-614 IMP-0339: registry.invokeTool exercises default-deny and returns handler result', async () => {
  const registry = createModuleRegistry([{
    id: 'v21-probe',
    tools: [{
      name: 'app_v21_read_probe',
      authPolicy: 'public-read',
      inputSchema: { type: 'object', properties: { tag: { type: 'string' } }, additionalProperties: false },
      async handler(args) { return { ok: true, tag: args.tag }; },
    }],
  }]);
  const res = await registry.invokeTool('app_v21_read_probe', { tag: 'green' }, {});
  assert.deepEqual(res, { ok: true, tag: 'green' });
});
