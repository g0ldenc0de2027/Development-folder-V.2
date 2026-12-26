import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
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
    projectId,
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
    projectId: 'vault-id-1',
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

test('Audit A3 Wave D (T-454) D01: one-time /auth/launch handoff, cookie+CSRF enforcement, and /api/ui/tool flow', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-d01-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const vaultRoot = path.join(tmp, 'vault');
  await fs.mkdir(path.join(dataRoot, 'logs'), { recursive: true });
  await fs.mkdir(path.join(vaultRoot, 'knowledge'), { recursive: true });
  await fs.writeFile(path.join(vaultRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId: 'proj-d01',
  }), 'utf8');
  await fs.writeFile(path.join(vaultRoot, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    projectId: 'proj-d01',
    records: [
      { id: 'k-1', title: 'Calibration guide', kind: 'decision', status: 'accepted', summary: 'Standalone Desktop recall check' },
    ],
  }), 'utf8');
  await fs.writeFile(path.join(dataRoot, 'logs', 'telemetry.jsonl'), JSON.stringify({ event: 'boot', ok: true }) + '\n', 'utf8');

  const dbPath = path.join(dataRoot, 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE tasks (task_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, state TEXT);
    CREATE TABLE runs (run_id TEXT PRIMARY KEY, state TEXT NOT NULL);
    INSERT INTO tasks VALUES ('T-1', 'alpha', 'Build desktop bridge', 'OPEN'), ('T-2', 'beta', 'Verify UI', 'DONE');
    INSERT INTO runs VALUES ('R-1', 'RUNNING');
  `);
  db.close();

  const uiPath = path.join(tmp, 'app.html');
  await fs.writeFile(uiPath, '<!doctype html><html><head><title>CC</title></head><body><div id="app-root"></div></body></html>', 'utf8');

  const srv = createDesktopServer({ dataRoot, uiBundlePath: uiPath, sharedKbRoot: vaultRoot });
  await srv.listen();
  t.after(() => srv.close());
  const base = `http://${srv.host}:${srv.port}`;

  // Unauthenticated access remains strictly 401
  assert.equal((await fetch(`${base}/`)).status, 401);
  assert.equal((await fetch(`${base}/auth/launch?code=wrong`)).status, 401);

  // Valid single-use launch code redirects 303 with HttpOnly SameSite=Strict cookie
  const launchRes = await fetch(srv.launchUrl, { redirect: 'manual' });
  assert.equal(launchRes.status, 303);
  assert.equal(launchRes.headers.get('location'), '/');
  assert.equal(launchRes.headers.get('referrer-policy'), 'no-referrer');
  const setCookie = launchRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /df_desktop_sid=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(';')[0];

  // Replay of single-use launch code is rejected
  const replayRes = await fetch(srv.launchUrl, { redirect: 'manual' });
  assert.equal(replayRes.status, 401);

  // Cookie GET / injects desktop runtime & csrf meta tags
  const pageRes = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.ok(html.includes('name="df-desktop-runtime" content="1"'));
  const csrfMatch = html.match(/name="df-desktop-csrf"\s+content="([^"]+)"/i);
  assert.ok(csrfMatch && csrfMatch[1].length >= 32);
  const csrf = csrfMatch[1];

  // POST without X-DF-CSRF is blocked 403
  const noCsrf = await fetch(`${base}/api/ui/tool`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'app_get_dashboard', arguments: {} }),
  });
  assert.equal(noCsrf.status, 403);

  // Dashboard, project selection, KB search, log read, and disallowed tool
  const postTool = (name, args = {}) => fetch(`${base}/api/ui/tool`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-DF-CSRF': csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, arguments: args }),
  });

  const dashRes = await postTool('app_get_dashboard', { skipPrFetch: true });
  assert.equal(dashRes.status, 200);
  const dash = (await dashRes.json()).structuredContent;
  assert.equal(dash.hostMode, 'desktop');
  // T-518 (DSK-005): explicit hostCapabilities prevent 403 buttons and dead tabs
  assert.deepEqual(dash.hostCapabilities?.kbActions, ['vault_inspect', 'recall']);
  assert.equal(dash.hostCapabilities?.hasUsageEconomics, false);
  assert.equal(dash.hostCapabilities?.hasDesignSystem, false);
  assert.ok(dash.sessionToken && dash.sessionToken.length >= 32);
  assert.ok(dash.modules.length >= 6);
  assert.equal(dash.summaries['project-analytics'].projects.length, 2);
  assert.equal(dash.summaries['queue-workbenches'].tickets.length, 2);

  const projRes = await postTool('app_project_analytics_query', { projectId: 'beta' });
  assert.equal(projRes.status, 200);
  assert.equal((await projRes.json()).structuredContent.project.id, 'beta');

  const kbRes = await postTool('app_kb_action', { action: 'recall', query: 'calibration' });
  assert.equal(kbRes.status, 200);
  const kbJson = (await kbRes.json()).structuredContent;
  assert.equal(kbJson.totalMatches, 1);
  assert.equal(kbJson.hits[0].id, 'k-1');

  const logRes = await postTool('app_read_log', { source: 'telemetry.jsonl' });
  assert.equal(logRes.status, 200);
  assert.ok((await logRes.json()).structuredContent.content.includes('"boot"'));

  const badLog = await postTool('app_read_log', { source: '../runtime.sqlite' });
  assert.equal(badLog.status, 404);

  const denied = await postTool('app_run_shell', {});
  assert.equal(denied.status, 403);
});

test('Audit A3 Wave D (T-454) K02: strict catalog projectId match, schemaVersion check, and allowlisted status matrix', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-k02-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  await fs.mkdir(dataRoot, { recursive: true });

  const makeVault = async (name, manifest, catalog) => {
    const dir = path.join(tmp, name);
    await fs.mkdir(path.join(dir, 'knowledge'), { recursive: true });
    await fs.writeFile(path.join(dir, '.kb-vault.json'), JSON.stringify(manifest), 'utf8');
    await fs.writeFile(path.join(dir, 'knowledge', 'catalog.json'), JSON.stringify(catalog), 'utf8');
    return dir;
  };

  // demoA manifest vs demoB catalog -> MUST NOT return results under demoA
  const mismatchVault = await makeVault(
    'mismatch',
    { schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'demoA' },
    { schemaVersion: 2, projectId: 'demoB', records: [{ id: 'x-1', title: 'calibration', status: 'accepted' }] },
  );
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: mismatchVault }), unavailableSearch);

  // Missing catalog projectId -> rejected
  const noCatIdVault = await makeVault(
    'no-cat-id',
    { schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'demoA' },
    { schemaVersion: 2, records: [{ id: 'x-1', title: 'calibration', status: 'accepted' }] },
  );
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: noCatIdVault }), unavailableSearch);

  // Unsupported future schemaVersion 99 -> rejected
  const futureVault = await makeVault(
    'future-schema',
    { schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'demoA' },
    { schemaVersion: 99, projectId: 'demoA', records: [{ id: 'x-1', title: 'calibration', status: 'accepted' }] },
  );
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: futureVault }), unavailableSearch);

  // Invalid vaultRole -> rejected
  const badRoleVault = await makeVault(
    'bad-role',
    { schemaVersion: 1, vaultRole: 'other-role', projectId: 'demoA' },
    { schemaVersion: 2, projectId: 'demoA', records: [{ id: 'x-1', title: 'calibration', status: 'accepted' }] },
  );
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: badRoleVault }), unavailableSearch);

  // Allowlisted statuses and classifications: ONLY accepted/reviewed and portfolio-general
  // (or legacy records without a declared classification) pass; draft/superseded/withdrawn,
  // confidential/internal/unknown classifications, and non-matching local-scope records excluded.
  const matrixVault = await makeVault(
    'matrix',
    { schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'demoA' },
    {
      schemaVersion: 2,
      projectId: 'demoA',
      records: [
        { id: 'ok-acc', title: 'calibration accepted', status: 'accepted' },
        { id: 'ok-rev', title: 'calibration reviewed', status: 'reviewed' },
        { id: 'ok-portfolio', title: 'calibration portfolio', status: 'accepted', classification: 'portfolio-general' },
        { id: 'ok-legacy', title: 'calibration legacy', status: 'reviewed', classification: '' },
        { id: 'ok-local', title: 'calibration local own', status: 'accepted', scope: 'local', originProjectId: 'demoA', classification: 'portfolio-general' },
        { id: 'no-missing', title: 'calibration missing status' },
        { id: 'no-empty', title: 'calibration empty status', status: '' },
        { id: 'no-draft', title: 'calibration draft', status: 'draft' },
        { id: 'no-sup', title: 'calibration superseded', status: 'superseded' },
        { id: 'no-wd', title: 'calibration withdrawn', status: 'withdrawn' },
        { id: 'no-priv', title: 'calibration private', status: 'accepted', classification: 'private' },
        { id: 'no-sec', title: 'calibration secret', status: 'accepted', classification: 'secret' },
        { id: 'no-conf', title: 'calibration confidential', status: 'accepted', classification: 'confidential' },
        { id: 'no-int', title: 'calibration internal', status: 'accepted', classification: 'internal' },
        { id: 'no-pconf', title: 'calibration project-confidential', status: 'accepted', classification: 'project-confidential' },
        { id: 'no-unknown', title: 'calibration unknown class', status: 'accepted', classification: 'mystery-class' },
        { id: 'no-local-no-origin', title: 'calibration local missing origin', status: 'accepted', scope: 'local' },
        { id: 'no-local-other', title: 'calibration local other', status: 'accepted', scope: 'local', originProjectId: 'other-vault' },
      ],
    },
  );
  const res = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: matrixVault });
  assert.equal(res.ok, true);
  assert.equal(res.payload.totalMatches, 5);
  assert.deepEqual(res.payload.hits.map((h) => h.id).sort(), ['ok-acc', 'ok-legacy', 'ok-local', 'ok-portfolio', 'ok-rev']);

  // expectedProjectId in workspace-roots.json enforced even when sharedKbRoot is passed explicitly
  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    sharedKbAnchor: { expectedProjectId: 'expected-other' },
  }), 'utf8');
  assert.deepEqual(invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: matrixVault }), unavailableSearch);
});

async function desktopFixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'df-t493-'));
  t.after(async () => {
    assert.equal(await fs.realpath(root), root);
    assert.equal((await fs.lstat(root)).isSymbolicLink(), false);
    await fs.rm(root, { recursive: true });
  });
  return root;
}

test('D01: standalone stdout provides a launch URL without the persistent token', async (t) => {
  const root = await desktopFixture(t);
  const token = 'synthetic-standalone-token-1234567890';
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/main.mjs', import.meta.url)), root], {
    env: { ...process.env, DF_DESKTOP_LAUNCH_TOKEN: token },
  });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    if (output.includes('Desktop server listening') && output.endsWith('\n')) child.kill();
  });
  const timer = setTimeout(() => child.kill(), 10000);
  try { await closed; } finally { clearTimeout(timer); }
  assert.equal(output.includes(token), false);
  assert.match(output, /http:\/\/127\.0\.0\.1:\d+\/auth\/launch\?code=[^\s]+/);
});

test('D01: empty and unsafe UI candidates fall through to the next bundle', async (t) => {
  const root = await desktopFixture(t);
  const empty = path.join(root, 'empty.html');
  const next = path.join(root, 'next.html');
  const link = path.join(root, 'link.html');
  await fs.writeFile(empty, '');
  await fs.writeFile(next, '<html>second candidate</html>');
  const candidates = [empty, root];
  try {
    await fs.symlink(next, link, 'file');
    candidates.push(link);
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) throw error;
  }
  const previous = process.env.DF_DESKTOP_UI_BUNDLE;
  t.after(() => {
    if (previous === undefined) delete process.env.DF_DESKTOP_UI_BUNDLE;
    else process.env.DF_DESKTOP_UI_BUNDLE = previous;
  });
  process.env.DF_DESKTOP_UI_BUNDLE = next;
  for (const uiBundlePath of candidates) {
    const srv = createDesktopServer({ dataRoot: root, uiBundlePath });
    try {
      await srv.listen();
      const response = await fetch('http://' + srv.host + ':' + srv.port + '/api/diagnostics', {
        headers: { Authorization: 'Bearer ' + srv.token },
      });
      assert.equal((await response.json()).bundleSource, 'next.html');
    } finally { await srv.close(); }
  }
});

test('K02: confidential records and unverified project or local origins stay hidden', async (t) => {
  const root = await desktopFixture(t);
  const records = [{ id: 'hidden', classification: 'project-confidential' }];
  for (const scope of ['project', 'local']) {
    for (const originProjectId of [undefined, ' ', 42, 'foreign', 'demo']) {
      records.push({ id: scope + '-' + String(originProjectId), scope, originProjectId });
    }
  }
  await writeDesktopVault(root, { projectId: 'demo', records });
  const result = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'sample' }, sharedKbRoot: root });
  assert.deepEqual(result.payload.hits.map(hit => hit.id).sort(), ['local-demo', 'project-demo']);
});

async function writeDesktopVault(root, { records = [{ id: 'one' }], ...ids }) {
  await fs.mkdir(path.join(root, 'knowledge'), { recursive: true });
  await fs.writeFile(path.join(root, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'demo',
  }));
  await fs.writeFile(path.join(root, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2, ...ids, records: records.map(record => ({ title: 'sample', status: 'accepted', ...record })),
  }));
}

test('K02: conflicting catalog IDs and corrupt workspace roots disable explicit vault access', async (t) => {
  const root = await desktopFixture(t);
  const options = { dataRoot: root, sharedKbRoot: root };
  const check = async (expected) => {
    const srv = createDesktopServer(options);
    try {
      await srv.listen();
      const response = await fetch('http://' + srv.host + ':' + srv.port + '/api/health', {
        headers: { Authorization: 'Bearer ' + srv.token },
      });
      assert.equal((await response.json()).sharedKbStatus, expected);
      assert.deepEqual(invokeBridgeChannel({ ...options, channel: 'kb:search', payload: { query: 'sample' } }), unavailableSearch);
    } finally { await srv.close(); }
  };
  for (const [collectionId, projectId] of [['demo', 'other'], ['other', 'demo'], ['demo', ''], [null, 'demo']]) {
    await writeDesktopVault(root, { collectionId, projectId });
    await check('vault_id_mismatch');
  }
  await writeDesktopVault(root, { collectionId: 'demo' });
  for (const contents of ['{', 'null', '[]', '42', '{}'.padEnd(2 * 1024 * 1024 + 1)]) {
    await fs.writeFile(path.join(root, 'workspace-roots.json'), contents);
    await check('invalid');
  }
});

test('T-552: app_read_artifact reads safe job-log and ticket-log, blocks traversal and disallowed kinds', async (t) => {
  const root = await desktopFixture(t);
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs', 'job-42.log'), 'JOB_OK\n', 'utf8');
  await fs.writeFile(path.join(root, 'logs', 'ticket-7.txt'), 'TICKET_OK\n', 'utf8');
  const srv = createDesktopServer({ dataRoot: root });
  t.after(() => srv.close());
  await srv.listen();
  const postTool = (name, args) => fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, arguments: args }),
  });

  const jobRes = await postTool('app_read_artifact', { kind: 'job-log', jobId: 'job-42' });
  assert.equal(jobRes.status, 200);
  const jobSc = (await jobRes.json()).structuredContent;
  assert.ok(jobSc.title.includes('job-42'));
  assert.ok(jobSc.content.includes('JOB_OK'));

  const ticketRes = await postTool('app_read_artifact', { kind: 'ticket-log', logFile: 'ticket-7.txt' });
  assert.equal(ticketRes.status, 200);
  const ticketSc = (await ticketRes.json()).structuredContent;
  assert.ok(ticketSc.title.includes('ticket-7.txt'));
  assert.ok(ticketSc.content.includes('TICKET_OK'));

  const travRes = await postTool('app_read_artifact', { kind: 'ticket-log', logFile: '../secret.txt' });
  assert.equal(travRes.status, 404);

  const badKind = await postTool('app_read_artifact', { kind: 'arbitrary-file', logFile: 'ticket-7.txt' });
  assert.equal(badKind.status, 403);
});

test('T-552: Desktop serves read-only improvement-journal and commercial-ideas, diagnostics, and rejects mutations', async (t) => {
  const root = await desktopFixture(t);
  const jDb = new DatabaseSync(path.join(root, 'improvement-journal.sqlite'));
  jDb.exec(`
    CREATE TABLE improvements (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, project_id TEXT, project_name TEXT, title TEXT, description TEXT, category TEXT, severity TEXT, track TEXT, autonomy_level TEXT, status TEXT, file_paths_json TEXT, repeat_count INTEGER, kb_check_json TEXT, verdict_json TEXT, kb_tier TEXT, guard_test TEXT, after_metric TEXT, created_at_utc TEXT, updated_at_utc TEXT);
    CREATE TABLE improvement_inspections (id INTEGER PRIMARY KEY AUTOINCREMENT, improvement_id TEXT, inspector_provider TEXT, inspector_vendor TEXT, inspector_model TEXT, tier TEXT, verdict TEXT, confidence REAL, rationale TEXT, risks_json TEXT, tokens_used INTEGER, cost_usd REAL, created_at_utc TEXT);
    CREATE TABLE improvement_timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, improvement_id TEXT, actor TEXT, action TEXT, summary TEXT, created_at_utc TEXT);
    INSERT INTO improvements (id, project_id, project_name, title, description, category, severity, track, autonomy_level, status, file_paths_json, repeat_count, kb_check_json, verdict_json, kb_tier, guard_test, after_metric, created_at_utc, updated_at_utc)
    VALUES ('IMP-0001', 'df-v2', 'DF V2', 'Fix race', 'desc', 'bug', 'P1', 'journal', 'L2', 'new', '["a.mjs"]', 2, '{}', '{}', 'journal', '', '', '2026-12-25T10:00:00Z', '2026-12-25T10:00:00Z'),
           ('IMP-0002', 'df-v2', 'DF V2', 'Fast fix', 'desc2', 'ux', 'P3', 'fast_fix', 'L1', 'auto_fixed', '[]', 1, '{}', '{}', 'local_kb', 't.mjs', '', '2026-12-25T10:01:00Z', '2026-12-25T10:01:00Z');
    INSERT INTO improvement_inspections (improvement_id, inspector_provider, inspector_vendor, inspector_model, tier, verdict, confidence, rationale, risks_json, tokens_used, cost_usd, created_at_utc)
    VALUES ('IMP-0001', 'workbuddy', 'tencent', 'hy4.1-flash', 'cheap', 'APPROVE', 0.9, 'Looks solid', '[]', 100, 0, '2026-12-25T10:02:00Z');
    INSERT INTO improvement_timeline (improvement_id, actor, action, summary, created_at_utc)
    VALUES ('IMP-0001', 'system', 'created', 'Seeded', '2026-12-25T10:00:00Z');
  `);
  jDb.close();

  const cDb = new DatabaseSync(path.join(root, 'commercial-ideas.sqlite'));
  cDb.exec(`
    CREATE TABLE commercial_ideas (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, title TEXT, hypothesis TEXT, target_audience TEXT, monetization_model TEXT, market TEXT, estimated_mvp_weeks INTEGER, stage TEXT, verdict TEXT, score INTEGER, wtp_stage TEXT, competitor_count INTEGER, risk_score INTEGER, radar_mode TEXT, radar_summary_json TEXT, mini_tz_markdown TEXT, refusal_reason TEXT, created_at_utc TEXT, updated_at_utc TEXT);
    INSERT INTO commercial_ideas (id, title, hypothesis, target_audience, monetization_model, market, estimated_mvp_weeks, stage, verdict, score, wtp_stage, competitor_count, risk_score, radar_mode, radar_summary_json, mini_tz_markdown, refusal_reason, created_at_utc, updated_at_utc)
    VALUES ('IDEA-0001', 'AI Audit SaaS', 'Fast audits', 'SMBs', 'Sub', 'ru_intl', 4, 'verdict_ready', 'GO', 84, 'W2', 3, 25, 'live_api', '{"reasons":["Strong WTP"]}', '# Mini-TZ', '', '2026-12-25T10:00:00Z', '2026-12-25T10:00:00Z');
  `);
  cDb.close();

  const srv = createDesktopServer({ dataRoot: root });
  t.after(() => srv.close());
  await srv.listen();
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const postTool = (name, args) => fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name, arguments: args }),
  });

  const diag = await (await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, { headers })).json();
  assert.deepEqual(diag.journal, { available: true, total: 2, awaitingDecision: 1 });
  assert.deepEqual(diag.commercialIdeas, { available: true, total: 1, go: 1 });

  const dash = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.equal(dash.hostCapabilities.hasImprovementJournal, true);
  assert.equal(dash.hostCapabilities.hasCommercialIdeas, true);
  assert.equal(dash.summaries['improvement-journal'].stats.total, 2);
  assert.equal(dash.summaries['todo-planner'].commercialIdeas.stats.go, 1);

  const jGet = await postTool('app_improvement_journal_action', { action: 'get', id: 'IMP-0001' });
  assert.equal(jGet.status, 200);
  const jItem = (await jGet.json()).structuredContent.item;
  assert.equal(jItem.inspections.length, 1);
  assert.equal(jItem.timeline.length, 1);

  const ciGet = await postTool('app_commercial_idea_action', { action: 'get', id: 'IDEA-0001' });
  assert.equal(ciGet.status, 200);
  const ciSc = (await ciGet.json()).structuredContent;
  assert.equal(ciSc.item.verdict, 'GO');
  assert.equal(ciSc.handoff, null);

  assert.equal((await postTool('app_improvement_journal_action', { action: 'update_status', id: 'IMP-0001' })).status, 403);
  assert.equal((await postTool('app_improvement_journal_action', { action: 'run_nightly_audit' })).status, 403);
  assert.equal((await postTool('app_commercial_idea_action', { action: 'create', title: 'X' })).status, 403);
  assert.equal((await postTool('app_commercial_idea_action', { action: 'evaluate_idea', id: 'IDEA-0001' })).status, 403);

  // T-554: logs-scoreboard logFiles + honest ok:false on freshness/free models + analytics flags
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs', 'run-1.log'), 'OK\n', 'utf8');
  const dashLogs = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.ok(Array.isArray(dashLogs.summaries['logs-scoreboard'].logFiles));
  assert.ok(dashLogs.summaries['logs-scoreboard'].logFiles.some((f) => f.name === 'run-1.log'));
  assert.ok(Array.isArray(dashLogs.summaries['logs-scoreboard'].jobs));

  const freshRes = await (await postTool('app_check_cli_freshness', {})).json();
  assert.equal(freshRes.ok, false);
  assert.equal(freshRes.structuredContent.ok, false);
  assert.equal(freshRes.structuredContent.reason, 'DESKTOP_MODE_UNAVAILABLE');

  const scanRes = await (await postTool('app_scan_free_models', {})).json();
  assert.equal(scanRes.ok, false);
  assert.equal(scanRes.structuredContent.ok, false);

  const paRes = (await (await postTool('app_project_analytics_query', { action: 'sync' })).json()).structuredContent;
  assert.equal(paRes.readOnly, true);
  assert.equal(paRes.forecastsAvailable, false);
  assert.equal(paRes.action, 'sync');
});

function httpRequestWithHost({ port, hostHeader, urlPath = '/api/health', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'GET',
      headers: { host: hostHeader, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('T-558: Desktop rejects non-loopback Host headers (DNS-rebinding guard) when allowLan=false and invalidates catalog cache', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-host-'));
  const kbRoot = path.join(root, 'shared-kb');
  await fs.mkdir(path.join(kbRoot, 'knowledge'), { recursive: true });
  await fs.writeFile(path.join(kbRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId: 'portfolio-kb',
  }), 'utf8');
  const catalogPath = path.join(kbRoot, 'knowledge', 'catalog.json');
  await fs.writeFile(catalogPath, JSON.stringify({
    schemaVersion: 2,
    projectId: 'portfolio-kb',
    records: [{ id: 'KB-1', title: 'Alpha guard', summary: 'first', status: 'accepted', classification: 'portfolio-general' }],
  }), 'utf8');

  const launchToken = 't558-launch-token-0123456789abcdef0123456789abcdef';
  const srv = await createDesktopServer({ dataRoot: root, sharedKbRoot: kbRoot, port: 0, allowLan: false, launchToken });
  await srv.listen();
  t.after(async () => {
    await srv.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const port = srv.server.address().port;
  const auth = { authorization: `Bearer ${launchToken}` };

  // Negative Host matrix (DNS-rebinding attempts)
  for (const badHost of ['evil.com', '127.0.0.1.evil.com', 'localhost@evil.com', `localhost :${port}`, 'localhost:65536', 'localhost:0']) {
    const res = await httpRequestWithHost({ port, hostHeader: badHost, urlPath: '/api/health', headers: auth });
    assert.equal(res.status, 403, `Expected 403 for Host=${badHost}`);
    const json = JSON.parse(res.body);
    assert.equal(json.ok, false);
    assert.equal(json.error, 'INVALID_HOST_HEADER');
  }
  const badLaunch = await httpRequestWithHost({ port, hostHeader: 'evil.com', urlPath: '/auth/launch?code=abc' });
  assert.equal(badLaunch.status, 403);
  assert.equal(JSON.parse(badLaunch.body).error, 'INVALID_HOST_HEADER');

  // Positive loopback Host headers succeed
  for (const goodHost of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, '127.0.0.1', '[::1]']) {
    const res = await httpRequestWithHost({ port, hostHeader: goodHost, urlPath: '/api/health', headers: auth });
    assert.equal(res.status, 200, `Expected 200 for Host=${goodHost}`);
  }

  // Catalog cache invalidates when catalog.json changes (mtime/size)
  const hit1 = await invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'Beta' }, dataRoot: root, sharedKbRoot: kbRoot });
  assert.equal(hit1.ok, true);
  assert.equal(hit1.payload.hits.length, 0);
  await fs.writeFile(catalogPath, JSON.stringify({
    schemaVersion: 2,
    projectId: 'portfolio-kb',
    records: [
      { id: 'KB-1', title: 'Alpha guard', summary: 'first', status: 'accepted', classification: 'portfolio-general' },
      { id: 'KB-2', title: 'Beta cache invalidation', summary: 'second', status: 'accepted', classification: 'portfolio-general' },
    ],
  }), 'utf8');
  const future = new Date(Date.now() + 5000);
  await fs.utimes(catalogPath, future, future);
  const hit2 = await invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'Beta' }, dataRoot: root, sharedKbRoot: kbRoot });
  assert.equal(hit2.ok, true);
  assert.equal(hit2.payload.hits.length, 1);
  assert.equal(hit2.payload.hits[0].id, 'KB-2');
});
