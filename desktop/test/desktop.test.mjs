import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createDesktopServer, invokeBridgeChannel, renderFallbackShellHtml } from '../src/main.mjs';

const unavailableSearch = { ok: false, channel: 'kb:search', error: 'KB_SEARCH_NOT_IMPLEMENTED' };

async function desktopSearchProbe(t) {
  const parent = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'df-kb-status-'));
  const root = await fs.realpath(dir);
  assert.equal(path.dirname(root), parent);
  assert.equal(root, dir);
  assert.match(path.basename(root), /^df-kb-status-[A-Za-z0-9]{6}$/);
  const srv = createDesktopServer({ dataRoot: root });
  t.after(async () => {
    await srv.close();
    assert.equal(await fs.realpath(dir), root);
    assert.equal((await fs.lstat(dir)).isSymbolicLink(), false);
    // Only remove the known empty directories of this test server.
    const children = (await fs.readdir(root)).sort();
    assert.deepEqual(children, ['config', 'logs']);
    for (const name of children) {
      const child = path.join(root, name);
      assert.equal((await fs.lstat(child)).isSymbolicLink(), false);
      assert.equal(await fs.realpath(child), child);
      assert.deepEqual(await fs.readdir(child), []);
    }
    for (const name of children) await fs.rmdir(path.join(root, name));
    await fs.rmdir(root);
  });
  await srv.listen();
  assert.equal(srv.host, '127.0.0.1');
  const base = `http://${srv.host}:${srv.port}`;
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  return {
    health: () => fetch(base + '/api/health', { headers }),
    bridge: (channel, payload) => fetch(base + '/api/bridge', {
      method: 'POST', headers, body: JSON.stringify({ channel, payload }),
    }),
  };
}

test('R-060: a valid Desktop search is not an empty successful lookup and does not echo the query', () => {
  const result = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'Project calendar' } });
  assert.deepEqual(result, unavailableSearch);
});

test('R-060: the Desktop HTTP bridge reports an unimplemented search, but ordinary ping still succeeds', async (t) => {
  const api = await desktopSearchProbe(t);
  const result = await api.bridge('kb:search', { query: 'Календарь проекта' });
  assert.equal(result.status, 501);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), unavailableSearch);
  const ping = await api.bridge('control:ping');
  assert.equal(ping.status, 200);
  assert.deepEqual(await ping.json(), { ok: true, channel: 'control:ping', payload: { pong: true } });
});

test('R-060: Desktop health separates known channel names from unavailable services', async (t) => {
  const api = await desktopSearchProbe(t);
  const response = await api.health();
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.ok, true);
  assert.ok(status.bridgeChannels.includes('kb:search'));
  assert.ok(status.bridgeChannels.includes('control:ping'));
  assert.deepEqual(status.unavailableBridgeChannels, ['kb:search']);
});

test('desktop server serves UI route /, health, and live arbiter:summary / telemetry:read bridge channels', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const dataRoot = path.join(dir, 'ntfs-data');
  await fs.mkdir(path.join(dataRoot, 'logs'), { recursive: true });

  // Seed runtime.sqlite + telemetry.jsonl
  const dbPath = path.join(dataRoot, 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE tasks (task_id TEXT PRIMARY KEY);
    CREATE TABLE waves (wave_id TEXT PRIMARY KEY);
    CREATE TABLE runs (run_id TEXT PRIMARY KEY, state TEXT NOT NULL);
    INSERT INTO waves VALUES ('W-1');
    INSERT INTO tasks VALUES ('T-1'), ('T-2');
    INSERT INTO runs VALUES ('R-1', 'RUNNING'), ('R-2', 'SUCCEEDED');
  `);
  db.close();

  await fs.writeFile(
    path.join(dataRoot, 'logs', 'telemetry.jsonl'),
    [
      JSON.stringify({ event: 'run_started', taskId: 'T-1' }),
      JSON.stringify({ event: 'run_finished', taskId: 'T-2' }),
    ].join('\n') + '\n',
    'utf8',
  );

  const customHtml = path.join(dir, 'custom-app.html');
  await fs.writeFile(customHtml, '<!doctype html><html><body><h1>DF-DESKTOP-OK</h1></body></html>', 'utf8');

  const directArb = invokeBridgeChannel({ channel: 'arbiter:summary', dataRoot });
  assert.equal(directArb.ok, true);
  assert.equal(directArb.payload.status, 'ready');
  assert.equal(directArb.payload.tasks, 2);
  assert.equal(directArb.payload.activeRuns, 1);
  assert.equal(directArb.payload.waves, 1);

  const srv = createDesktopServer({ dataRoot, uiBundlePath: customHtml });
  await srv.listen();
  t.after(() => srv.close());

  const baseUrl = `http://${srv.host}:${srv.port}`;
  assert.equal((await fetch(`${baseUrl}/`)).status, 401);

  const uiRes = await fetch(`${baseUrl}/`, { headers: { Authorization: `Bearer ${srv.token}` } });
  assert.equal(uiRes.status, 200);
  const uiHtml = await uiRes.text();
  assert.ok(uiHtml.includes('DF-DESKTOP-OK'));

  const arbRes = await fetch(`${baseUrl}/api/bridge`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'arbiter:summary' }),
  });
  assert.equal(arbRes.status, 200);
  const arbJson = await arbRes.json();
  assert.equal(arbJson.payload.tasks, 2);
  assert.equal(arbJson.payload.activeRuns, 1);

  const telRes = await fetch(`${baseUrl}/api/bridge`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'telemetry:read' }),
  });
  assert.equal(telRes.status, 200);
  const telJson = await telRes.json();
  assert.equal(telJson.payload.source, 'telemetry.jsonl');
  assert.equal(telJson.payload.events.length, 2);
  assert.equal(telJson.payload.events[1].taskId, 'T-2');
});

test('P0-04: createDesktopServer enforces launchToken minimum length >= 32', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-tok-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  for (const shortToken of ['', 'a', 'a'.repeat(31)]) {
    assert.throws(
      () => createDesktopServer({ dataRoot: dir, launchToken: shortToken }),
      /INVALID_LAUNCH_TOKEN/,
    );
  }
  const okSrv = createDesktopServer({ dataRoot: dir, launchToken: 'a'.repeat(32) });
  assert.equal(okSrv.token.length, 32);
  await okSrv.close();
});

test('P0-04: non-loopback LAN auth lockout blocks even valid token during lockout while preserving loopback anti-DoS', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const srv = createDesktopServer({
    dataRoot: dir,
    host: '127.0.0.1',
    allowLan: true,
    maxAuthFailures: 3,
    lockoutMs: 60000,
  });
  t.after(() => srv.close());

  function dispatchSynthetic(remoteAddress, authHeader) {
    return new Promise((resolve) => {
      let statusCode = 0;
      let body = '';
      const req = {
        method: 'GET',
        url: '/api/health',
        headers: authHeader ? { authorization: authHeader } : {},
        socket: { remoteAddress },
      };
      const res = {
        destroyed: false,
        writeHead(code) {
          statusCode = code;
        },
        end(chunk = '') {
          body += String(chunk);
          resolve({ status: statusCode, json: JSON.parse(body || '{}') });
        },
      };
      srv.server.emit('request', req, res);
    });
  }

  // Non-loopback peer locks out on 3rd failure and CANNOT bypass with valid token while locked out
  const b1 = await dispatchSynthetic('192.168.1.50', 'Bearer wrong1');
  const b2 = await dispatchSynthetic('192.168.1.50', 'Bearer wrong2');
  const b3 = await dispatchSynthetic('192.168.1.50', 'Bearer wrong3');
  assert.deepEqual([b1.status, b2.status, b3.status], [401, 401, 429]);

  const lockedValid = await dispatchSynthetic('192.168.1.50', `Bearer ${srv.token}`);
  assert.equal(lockedValid.status, 429);
  assert.equal(lockedValid.json.error, 'SOURCE_LOCKED_OUT');

  // Loopback anti-DoS invariant: 3 failures lock bad attempts (429), yet valid token recovers (200)
  const l1 = await dispatchSynthetic('127.0.0.1', 'Bearer wrong1');
  const l2 = await dispatchSynthetic('127.0.0.1', 'Bearer wrong2');
  const l3 = await dispatchSynthetic('127.0.0.1', 'Bearer wrong3');
  assert.deepEqual([l1.status, l2.status, l3.status], [401, 401, 429]);
  const loopbackRecover = await dispatchSynthetic('127.0.0.1', `Bearer ${srv.token}`);
  assert.equal(loopbackRecover.status, 200);
});

test('I04: resolve/serve packaged DF_DESKTOP_UI_BUNDLE html cleanly on GET /', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-ui-'));
  const bundlePath = path.join(dir, 'app.html');
  await fs.writeFile(bundlePath, '<!doctype html><html><body>Packaged UI Bundle OK</body></html>', 'utf8');
  const prevBundle = process.env.DF_DESKTOP_UI_BUNDLE;
  process.env.DF_DESKTOP_UI_BUNDLE = bundlePath;
  const dataRoot = path.join(dir, 'data');
  const srv = createDesktopServer({ dataRoot });
  t.after(async () => {
    await srv.close();
    if (prevBundle === undefined) delete process.env.DF_DESKTOP_UI_BUNDLE;
    else process.env.DF_DESKTOP_UI_BUNDLE = prevBundle;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await srv.listen();
  const res = await fetch(`http://${srv.host}:${srv.port}/`, {
    headers: { Authorization: `Bearer ${srv.token}` },
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(body.includes('Packaged UI Bundle OK'));

  const hRes = await fetch(`http://${srv.host}:${srv.port}/api/health`, {
    headers: { Authorization: `Bearer ${srv.token}` },
  });
  assert.equal(hRes.status, 200);
  const health = await hRes.json();
  assert.equal(health.edition, 'full-with-ui');
  assert.equal(health.uiBundled, true);
  assert.equal(health.arbiterStatus, 'not_initialized');

  const unauthDiag = await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`);
  assert.equal(unauthDiag.status, 401);

  const dRes = await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, {
    headers: { Authorization: `Bearer ${srv.token}` },
  });
  assert.equal(dRes.status, 200);
  const diag = await dRes.json();
  assert.equal(diag.ok, true);
  assert.equal(diag.schemaVersion, 1);
  assert.equal(diag.edition, 'full-with-ui');
  assert.equal(diag.dataRootName, 'data');
  assert.equal(JSON.stringify(diag).includes(dir), false);
});

test('Wave 4: cockpit:status reflects real ARBITER readiness and fallback shell renders zero-CDN accessible HTML', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-cockpit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dataRoot = path.join(dir, 'ntfs-data');
  await fs.mkdir(dataRoot, { recursive: true });

  const degraded = invokeBridgeChannel({ channel: 'cockpit:status', dataRoot });
  assert.equal(degraded.ok, true);
  assert.equal(degraded.payload.status, 'degraded');
  assert.equal(degraded.payload.arbiterStatus, 'not_initialized');

  const dbPath = path.join(dataRoot, 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE tasks (task_id TEXT PRIMARY KEY); INSERT INTO tasks VALUES ('T-1');`);
  db.close();

  const ready = invokeBridgeChannel({ channel: 'cockpit:status', dataRoot });
  assert.equal(ready.ok, true);
  assert.equal(ready.payload.status, 'ready');
  assert.equal(ready.payload.arbiter.tasks, 1);

  const fallbackHtml = renderFallbackShellHtml({ arbiter: ready.payload.arbiter, dataRootName: 'pilot-data' });
  assert.ok(fallbackHtml.includes('<main>'));
  assert.ok(fallbackHtml.includes('Shell-Only Mode'));
  assert.ok(fallbackHtml.includes('prefers-reduced-motion'));
  assert.equal(/https?:\/\//i.test(fallbackHtml), false);
});

test('T-440: desktop kb:search searches validated portable Shared KB without leaking vault path in diagnostics', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const vaultRoot = path.join(tmp, 'portable-kb');
  await fs.mkdir(path.join(vaultRoot, 'knowledge'), { recursive: true });
  await fs.mkdir(dataRoot, { recursive: true });

  const projectId = '7c85d01f-3de1-4fe6-b090-960e41c20cf1';
  await fs.writeFile(path.join(vaultRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId,
  }), 'utf8');
  await fs.writeFile(path.join(vaultRoot, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    records: [
      { id: 'r-1', title: 'Архитектура переносной БЗ', kind: 'decision', status: 'accepted', summary: 'Использует .kb-vault.json', tags: ['vault', 'kb'] },
      { id: 'r-2', title: 'Unrelated item', kind: 'note', status: 'accepted', summary: 'Other topic', tags: ['misc'] },
    ],
  }), 'utf8');
  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({ kbRoot: vaultRoot }), 'utf8');

  const srv = createDesktopServer({ dataRoot });
  await srv.listen();
  t.after(() => srv.close());

  const base = `http://${srv.host}:${srv.port}`;
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };

  const hRes = await fetch(`${base}/api/health`, { headers });
  const health = await hRes.json();
  assert.equal(health.sharedKbStatus, 'connected');
  assert.deepEqual(health.unavailableBridgeChannels, []);

  const dRes = await fetch(`${base}/api/diagnostics`, { headers });
  const diag = await dRes.json();
  assert.equal(diag.sharedKb.configured, true);
  assert.equal(diag.sharedKb.status, 'connected');
  assert.equal(diag.sharedKb.vaultProjectId, projectId);
  assert.equal(diag.sharedKb.recordsCount, 2);
  assert.equal(JSON.stringify(diag).includes(vaultRoot), false);

  const sRes = await fetch(`${base}/api/bridge`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ channel: 'kb:search', payload: { query: 'переносной БЗ' } }),
  });
  assert.equal(sRes.status, 200);
  const sJson = await sRes.json();
  assert.equal(sJson.ok, true);
  assert.equal(sJson.payload.vaultProjectId, projectId);
  assert.equal(sJson.payload.totalMatches, 1);
  assert.equal(sJson.payload.hits[0].id, 'r-1');
  assert.equal(sJson.payload.hits[0].source, 'shared_kb');

  // Invalid vault falls back to honest 501 R-060
  const badVault = path.join(tmp, 'bad-vault');
  await fs.mkdir(badVault, { recursive: true });
  const badRes = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'vault' }, dataRoot, sharedKbRoot: badVault });
  assert.deepEqual(badRes, unavailableSearch);
});

test('T-444: desktop kb:search enforces expectedProjectId, filters draft/restricted, adds recordTrust, and handles ё/е + fallback HTML', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-kb-sec-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const vaultRoot = path.join(tmp, 'vault');
  await fs.mkdir(path.join(vaultRoot, 'knowledge'), { recursive: true });
  await fs.mkdir(dataRoot, { recursive: true });

  await fs.writeFile(path.join(vaultRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId: 'vault-id-1',
  }), 'utf8');
  await fs.writeFile(path.join(vaultRoot, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    records: [
      { id: 'acc-1', title: 'Учёт времени', kind: 'decision', status: 'accepted', summary: 'Принято', tags: ['time'] },
      { id: 'drf-1', title: 'Учёт черновик', kind: 'note', status: 'draft', summary: 'Скрыть', tags: ['time'] },
      { id: 'rst-1', title: 'Учёт секрет', kind: 'fact', status: 'accepted', classification: 'restricted', summary: 'Скрыть', tags: ['time'] },
    ],
  }), 'utf8');

  // Mismatched expectedProjectId in workspace-roots.json blocks access
  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    kbRoot: vaultRoot,
    sharedKbAnchor: { expectedProjectId: 'expected-other-id' },
  }), 'utf8');
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'учет' }, dataRoot }), unavailableSearch);

  // Matching expectedProjectId returns only accepted non-restricted record, with ё->е normalization & recordTrust: untrusted
  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    kbRoot: vaultRoot,
    sharedKbAnchor: { expectedProjectId: 'vault-id-1' },
  }), 'utf8');
  const res = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'учет' }, dataRoot });
  assert.equal(res.ok, true);
  assert.equal(res.payload.recordTrust, 'untrusted');
  assert.equal(res.payload.totalMatches, 1);
  assert.equal(res.payload.truncated, false);
  assert.equal(res.payload.hits[0].id, 'acc-1');
  assert.equal(res.payload.hits[0].recordTrust, 'untrusted');

  // Fallback shell reflects live connected status instead of hardcoded 501
  const htmlConnected = renderFallbackShellHtml({ sharedKbStatus: 'connected' });
  assert.equal(htmlConnected.includes('501 KB_SEARCH_NOT_IMPLEMENTED'), false);
  assert.ok(htmlConnected.includes('переносного vault'));
});
