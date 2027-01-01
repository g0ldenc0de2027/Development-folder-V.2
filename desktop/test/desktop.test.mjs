import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createDesktopServer, invokeBridgeChannel, renderFallbackShellHtml } from '../src/main.mjs';
import { DESKTOP_KB_ACTIONS_ALL, DESKTOP_KB_ACTIONS_SHARED_FULL } from '../src/kb-runtime.mjs';
import { DESKTOP_WORKSPACE_ACTIONS_FULL } from '../src/workspace-runtime.mjs';
import { applyDesktopNonceCsp, isFetchBadPort, listenAvoidingBadPorts } from '../src/desktop-extras.mjs';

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
        headers: authHeader ? { host: '127.0.0.1', authorization: authHeader } : { host: '127.0.0.1' },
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
  // T-518/Live KB: when only Shared KB is attached (no v2Root), Desktop exposes full Shared KB actions
  assert.deepEqual(dash.hostCapabilities?.kbActions, [...DESKTOP_KB_ACTIONS_SHARED_FULL]);
  assert.equal(dash.hostCapabilities?.hasLocalKb, false);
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

  // Allowlisted statuses and classifications: accepted/reviewed and portfolio-general/public/internal
  // (or legacy records without a declared classification) pass; draft/superseded/withdrawn,
  // confidential/project-confidential/restricted/private/secret/unknown classifications,
  // and non-matching local-scope records are excluded.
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
        { id: 'ok-public', title: 'calibration public', status: 'accepted', classification: 'public' },
        { id: 'ok-int', title: 'calibration internal', status: 'accepted', classification: 'internal' },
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
        { id: 'no-restr', title: 'calibration restricted', status: 'accepted', classification: 'restricted' },
        { id: 'no-pconf', title: 'calibration project-confidential', status: 'accepted', classification: 'project-confidential' },
        { id: 'no-unknown', title: 'calibration unknown class', status: 'accepted', classification: 'mystery-class' },
        { id: 'no-local-no-origin', title: 'calibration local missing origin', status: 'accepted', scope: 'local' },
        { id: 'no-local-other', title: 'calibration local other', status: 'accepted', scope: 'local', originProjectId: 'other-vault' },
      ],
    },
  );
  const res = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'calibration' }, dataRoot, sharedKbRoot: matrixVault });
  assert.equal(res.ok, true);
  assert.equal(res.payload.totalMatches, 7);
  assert.deepEqual(res.payload.hits.map((h) => h.id).sort(), ['ok-acc', 'ok-int', 'ok-legacy', 'ok-local', 'ok-portfolio', 'ok-public', 'ok-rev']);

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
  assert.equal(dash.summaries['commercial-ideas'].stats.go, 1);
  assert.equal(dash.summaries['commercial-ideas'].readOnly, true);
  assert.equal(dash.groups.find((g) => g.id === 'system')?.icon, '⚙');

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

test('Live KB unification: Desktop serves full Local KB2 + Shared KB, inbox triage, live counter refresh, and LAN read-only guard', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-live-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const v2Root = path.join(tmp, 'v2-proj');
  const vaultRoot = path.join(tmp, 'shared-vault');
  const secondVault = path.join(tmp, 'second-vault');
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(path.join(v2Root, 'knowledge', 'records'), { recursive: true });
  await fs.mkdir(path.join(vaultRoot, 'knowledge'), { recursive: true });
  await fs.mkdir(path.join(vaultRoot, 'data', 'knowledge', 'inbox'), { recursive: true });
  await fs.mkdir(path.join(secondVault, 'knowledge'), { recursive: true });

  const localBody = '# Local Decision\n\nUnified KB2 check for DCF and VK Shops.\n';
  const localSha = createHash('sha256').update(localBody, 'utf8').digest('hex');
  await fs.writeFile(path.join(v2Root, 'knowledge', 'records', 'local-dec-1.md'), localBody, 'utf8');
  await fs.writeFile(path.join(v2Root, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    projectId: 'local-proj-1',
    records: [{
      id: 'local-dec-1',
      kind: 'decision',
      title: 'Unified KB2 Decision',
      status: 'accepted',
      classification: 'internal',
      scope: 'project',
      path: 'knowledge/records/local-dec-1.md',
      contentSha256: localSha,
      recheckAfter: '2027-06-30T00:00:00.000Z',
      entities: [{ id: 'component:kb2', type: 'component', label: 'KB2' }],
      relations: [],
    }],
  }), 'utf8');

  const vaultId = '11111111-2222-3333-4444-555555555555';
  const catalogPath = path.join(vaultRoot, 'knowledge', 'catalog.json');
  await fs.writeFile(path.join(vaultRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId: vaultId,
  }), 'utf8');
  await fs.writeFile(catalogPath, JSON.stringify({
    schemaVersion: 2,
    projectId: vaultId,
    records: [
      { id: 'sh-1', title: 'DCF Architecture Note', kind: 'decision', status: 'accepted', classification: 'internal', scope: 'portfolio' },
    ],
  }), 'utf8');
  await fs.writeFile(path.join(vaultRoot, 'data', 'knowledge', 'inbox', 'draft-1.json'), JSON.stringify({
    id: 'draft-1',
    title: 'Pending DCF draft',
    kind: 'lesson',
    author: 'owner',
    status: 'pending',
    text: 'Test inbox triage from Desktop',
  }), 'utf8');

  const secondId = '99999999-8888-7777-6666-555555555555';
  await fs.writeFile(path.join(secondVault, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1,
    vaultRole: 'unified-kb-obsidian',
    projectId: secondId,
  }), 'utf8');
  await fs.writeFile(path.join(secondVault, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    projectId: secondId,
    records: [
      { id: 'sv-1', title: 'Second Vault Record', kind: 'reference', status: 'accepted', classification: 'internal', scope: 'portfolio' },
    ],
  }), 'utf8');

  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    v2Root,
    devFolderRoot: tmp,
    kbRoot: vaultRoot,
    sharedKbAnchor: { expectedProjectId: vaultId },
  }), 'utf8');

  const srv = createDesktopServer({ dataRoot });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const postTool = (name, args = {}) => fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name, arguments: args }),
  });

  // 1. Dashboard exposes full live KB2 + Shared KB + all 17 actions
  const dash1 = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.equal(dash1.hostCapabilities.hasLocalKb, true);
  assert.deepEqual(dash1.hostCapabilities.kbActions, [...DESKTOP_KB_ACTIONS_ALL]);
  assert.equal(dash1.summaries['knowledge-base'].localKb.acceptedCount, 1);
  assert.equal(dash1.summaries['knowledge-base'].localKb.graph.entitiesCount, 1);
  assert.equal(dash1.summaries['knowledge-base'].sharedKb.recordsCount, 1);
  assert.equal(dash1.summaries['knowledge-base'].sharedKb.inboxPendingCount, 1);
  assert.equal(dash1.summaries['knowledge-base'].sharedKb.inboxItems.length, 1);
  assert.match(dash1.modules.find((m) => m.id === 'knowledge-base').badge, /2 зап\./);

  // Diagnostics exposes non-leaking localKb summary
  const diag = await (await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, { headers })).json();
  assert.deepEqual(diag.localKb, { configured: true, acceptedCount: 1, totalRecords: 1, schemaVersion: 2 });
  assert.equal(JSON.stringify(diag).includes(v2Root), false);
  assert.equal(JSON.stringify(diag).includes(vaultRoot), false);

  // 2. local_read, contradiction_check, inbox_list, vault_inspect, vault_discover
  const readSc = (await (await postTool('app_kb_action', { action: 'local_read', recordId: 'local-dec-1' })).json()).structuredContent;
  assert.equal(readSc.ok, true);
  assert.ok(readSc.content.includes('Unified KB2 check'));

  const contraSc = (await (await postTool('app_kb_action', { action: 'contradiction_check' })).json()).structuredContent;
  assert.equal(contraSc.ok, true);

  const inboxBefore = (await (await postTool('app_kb_action', { action: 'inbox_list' })).json()).structuredContent;
  assert.equal(inboxBefore.totalMatching, 1);

  const triageRes = (await (await postTool('app_kb_action', { action: 'inbox_triage', id: 'draft-1', decision: 'accept' })).json()).structuredContent;
  assert.equal(triageRes.ok, true);
  assert.equal(triageRes.inboxPendingCount, 0);

  const dashAfterTriage = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.equal(dashAfterTriage.summaries['knowledge-base'].sharedKb.inboxPendingCount, 0);

  const inspectSc = (await (await postTool('app_kb_action', { action: 'vault_inspect' })).json()).structuredContent;
  assert.equal(inspectSc.ok, true);
  assert.equal(inspectSc.recordsCount, 1);

  const discoverSc = (await (await postTool('app_kb_action', { action: 'vault_discover' })).json()).structuredContent;
  assert.equal(discoverSc.ok, true);

  // 3. Live counter update without restart when catalog.json grows
  await fs.writeFile(catalogPath, JSON.stringify({
    schemaVersion: 2,
    projectId: vaultId,
    records: [
      { id: 'sh-1', title: 'DCF Architecture Note', kind: 'decision', status: 'accepted', classification: 'internal', scope: 'portfolio' },
      { id: 'sh-2', title: 'VK Shops Unit Economics', kind: 'reference', status: 'accepted', classification: 'internal', scope: 'portfolio' },
    ],
  }), 'utf8');
  const dashAfterGrow = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.equal(dashAfterGrow.summaries['knowledge-base'].sharedKb.recordsCount, 2);

  // 4. vault_connect switches vault and preserves v2Root
  const connSc = (await (await postTool('app_kb_action', { action: 'vault_connect', path: secondVault, allowProjectSwitch: true })).json()).structuredContent;
  assert.equal(connSc.ok, true);
  const wrSaved = JSON.parse(await fs.readFile(path.join(dataRoot, 'workspace-roots.json'), 'utf8'));
  assert.equal(wrSaved.v2Root, v2Root);
  assert.equal(wrSaved.kbRoot, secondVault);

  const dashAfterSwitch = (await (await postTool('app_get_dashboard', {})).json()).structuredContent;
  assert.equal(dashAfterSwitch.summaries['knowledge-base'].sharedKb.vault.projectId, secondId);

  // 5. allowLan: true blocks mutating/exec KB actions
  const lanSrv = createDesktopServer({ dataRoot, allowLan: true });
  await lanSrv.listen();
  t.after(() => lanSrv.close());
  const lanPost = (args) => fetch(`http://${lanSrv.host}:${lanSrv.port}/api/ui/tool`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'app_kb_action', arguments: args }),
  });
  for (const blocked of ['vault_connect', 'vault_rebind', 'rebuild_index', 'promote', 'inbox_triage', 'reflect', 'radar', 'brief']) {
    assert.equal((await lanPost({ action: blocked })).status, 403, `LAN mode must block ${blocked}`);
  }
  assert.equal((await lanPost({ action: 'vault_inspect' })).status, 200);
  assert.equal((await lanPost({ action: 'local_read', recordId: 'local-dec-1' })).status, 200);
});

const REAL_V2_MAIN_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REAL_DEV_FOLDER_ROOT = path.resolve(REAL_V2_MAIN_ROOT, path.basename(path.dirname(REAL_V2_MAIN_ROOT)) === '.worktrees' ? '../../..' : '..');
const REAL_OBSIDIAN_ROOT = process.env.DF_CONTROL_KB_ROOT
  ? path.resolve(process.env.DF_CONTROL_KB_ROOT)
  : path.resolve(REAL_DEV_FOLDER_ROOT, '../0. OBSIDIAN');

test('Real-disk E2E: Desktop operates live against 0. OBSIDIAN (67 internal) + V2 main KB2 (40 accepted)', {
  skip: !(fsSync.existsSync(path.join(REAL_OBSIDIAN_ROOT, 'knowledge', 'catalog.json')) && fsSync.existsSync(path.join(REAL_V2_MAIN_ROOT, 'knowledge', 'catalog.json'))),
}, async (t) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-real-e2e-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));

  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    v2Root: REAL_V2_MAIN_ROOT,
    devFolderRoot: REAL_DEV_FOLDER_ROOT,
    kbRoot: REAL_OBSIDIAN_ROOT,
    sharedKbAnchor: { expectedProjectId: '7c85d01f-3de1-4fe6-b090-960e41c20cf1' },
  }), 'utf8');

  const srv = createDesktopServer({ dataRoot });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const postTool = async (name, args = {}) => {
    const res = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
      method: 'POST', headers, body: JSON.stringify({ name, arguments: args }),
    });
    assert.equal(res.status, 200, `${name} ${args.action || ''} expected 200`);
    return (await res.json()).structuredContent;
  };

  const dash = await postTool('app_get_dashboard');
  assert.equal(dash.hostCapabilities.hasLocalKb, true);
  assert.deepEqual(dash.hostCapabilities.kbActions, [...DESKTOP_KB_ACTIONS_ALL]);
  const kb = dash.summaries['knowledge-base'];
  assert.ok(kb.localKb.acceptedCount >= 40, `Expected >=40 local KB2 accepted, got ${kb.localKb.acceptedCount}`);
  assert.equal(kb.localKb.graph.coveragePct, 100);
  assert.ok(kb.sharedKb.recordsCount >= 67, `Expected >=67 shared KB records, got ${kb.sharedKb.recordsCount}`);
  assert.equal(kb.sharedKb.vaultStatus, 'connected');

  const bridgeDcf = invokeBridgeChannel({ channel: 'kb:search', payload: { query: 'DCF' }, dataRoot });
  assert.equal(bridgeDcf.ok, true);
  assert.ok(bridgeDcf.payload.totalMatches >= 1);
  assert.ok(bridgeDcf.payload.hits.some((h) => h.id === 'dcf-v3-architecture-and-roadmap'));

  const recall = await postTool('app_kb_action', { action: 'recall', query: 'DCF', includeShared: true });
  assert.equal(recall.ok, true);
  assert.ok(recall.data.hits.some((h) => h.id === 'dcf-v3-architecture-and-roadmap'));

  const radar = await postTool('app_kb_action', { action: 'radar' });
  assert.equal(radar.ok, true);
  assert.ok(radar.data.acceptedCount >= 40);

  const reflect = await postTool('app_kb_action', { action: 'reflect' });
  assert.equal(reflect.ok, true);

  const brief = await postTool('app_kb_action', { action: 'brief', query: 'DCF', includeShared: true });
  assert.equal(brief.ok, true);

  const graph = await postTool('app_kb_action', { action: 'graph', entityId: kb.localKb.graph.topEntities[0].id, maxDepth: 2 });
  assert.equal(graph.ok, true);

  const read = await postTool('app_kb_action', { action: 'local_read', recordId: kb.localKb.records[0].id });
  assert.equal(read.ok, true);
});

test('Workspace Picker integration: Desktop inspects, opens, creates, binds GitHub, merges projects, and enforces LAN read-only guard', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-ws-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const existingProj = path.join(tmp, 'my-dcf-app');
  const parentDir = path.join(tmp, 'projects');
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(path.join(existingProj, '.git'), { recursive: true });
  await fs.mkdir(path.join(existingProj, 'spec'), { recursive: true });
  await fs.mkdir(parentDir, { recursive: true });

  const srv = createDesktopServer({ dataRoot });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const postTool = (name, args = {}) => fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name, arguments: args }),
  });

  // 1. Dashboard advertises full workspace picker capabilities
  const dash1 = (await (await postTool('app_get_dashboard')).json()).structuredContent;
  assert.equal(dash1.hostCapabilities.hasWorkspacePicker, true);
  assert.deepEqual(dash1.hostCapabilities.workspaceActions, [...DESKTOP_WORKSPACE_ACTIONS_FULL]);
  assert.ok(dash1.hostCapabilities.allowedTools.includes('app_workspace_action'));

  // 2. inspect_folder detects Git + spec markers
  const inspRes = await postTool('app_workspace_action', { action: 'inspect_folder', folderPath: existingProj });
  assert.equal(inspRes.status, 200);
  const inspSc = (await inspRes.json()).structuredContent;
  assert.equal(inspSc.ok, true);
  assert.equal(inspSc.markers.hasGit, true);
  assert.equal(inspSc.markers.hasTz, true);

  // 3. open_folder persists active + recent workspaces and surfaces project in project-analytics
  const openSc = (await (await postTool('app_workspace_action', { action: 'open_folder', folderPath: existingProj })).json()).structuredContent;
  assert.equal(openSc.ok, true);
  const cfgOnDisk = JSON.parse(await fs.readFile(path.join(dataRoot, 'control-plane-config.json'), 'utf8'));
  assert.equal(cfgOnDisk.activeWorkspacePath, existingProj);
  assert.equal(cfgOnDisk.recentWorkspaces.length, 1);

  const dash2 = (await (await postTool('app_get_dashboard')).json()).structuredContent;
  assert.equal(dash2.summaries['workspace-picker'].activeWorkspacePath, existingProj);
  assert.ok(dash2.summaries['project-analytics'].projects.some((p) => p.name === 'my-dcf-app'));

  // 4. bind_github_repo persists repo slug without overwriting active project
  const bindSc = (await (await postTool('app_workspace_action', {
    action: 'bind_github_repo',
    folderPath: existingProj,
    githubRepo: 'g0ldenc0de2027/my-dcf-app',
    initGitRemote: false,
  })).json()).structuredContent;
  assert.equal(bindSc.ok, true);
  assert.equal(bindSc.githubRepo.slug, 'g0ldenc0de2027/my-dcf-app');

  // 5. create_project dryRun and real empty project creation with Design DNA
  const drySc = (await (await postTool('app_workspace_action', {
    action: 'create_project',
    parentDir,
    name: 'vk-pilot-empty',
    preset: 'empty',
    designArchetype: 'industrial-precision',
    dryRun: true,
  })).json()).structuredContent;
  assert.equal(drySc.ok, true);
  assert.equal(drySc.dryRun, true);

  const createSc = (await (await postTool('app_workspace_action', {
    action: 'create_project',
    parentDir,
    name: 'vk-pilot-empty',
    preset: 'empty',
    designArchetype: 'industrial-precision',
    dryRun: false,
  })).json()).structuredContent;
  assert.equal(createSc.ok, true);
  const createdDir = path.join(parentDir, 'vk-pilot-empty');
  assert.equal(fsSync.existsSync(path.join(createdDir, '.df-design-dna.json')), true);
  assert.equal(fsSync.existsSync(path.join(createdDir, '.df-project-meta.json')), true);

  // 6. Diagnostics reports non-leaking workspace counts
  const diag = await (await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, { headers })).json();
  assert.equal(diag.workspace.activeConfigured, true);
  assert.equal(diag.workspace.recentCount, 2);
  assert.equal(JSON.stringify(diag).includes(existingProj), false);
  assert.equal(JSON.stringify(diag).includes(createdDir), false);

  // 7. allowLan: true keeps workspace picker read-only (inspect_folder only)
  const lanSrv = createDesktopServer({ dataRoot, allowLan: true });
  await lanSrv.listen();
  t.after(() => lanSrv.close());
  const lanPost = (args) => fetch(`http://${lanSrv.host}:${lanSrv.port}/api/ui/tool`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'app_workspace_action', arguments: args }),
  });
  const lanDash = (await (await fetch(`http://${lanSrv.host}:${lanSrv.port}/api/ui/tool`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'app_get_dashboard', arguments: {} }),
  })).json()).structuredContent;
  assert.equal(lanDash.hostCapabilities.hasWorkspacePicker, false);
  for (const blocked of ['pick_folder', 'open_folder', 'create_project', 'bind_github_repo']) {
    assert.equal((await lanPost({ action: blocked, folderPath: existingProj })).status, 403, `LAN must block ${blocked}`);
  }
  assert.equal((await lanPost({ action: 'inspect_folder', folderPath: existingProj })).status, 200);
});

test('Full Control Center Engine in Desktop: all 19 modules, 48+ tools, isolated writes, confirmAction guard, and LAN isolation', {
  skip: !(fsSync.existsSync(path.join(REAL_OBSIDIAN_ROOT, 'knowledge', 'catalog.json')) && fsSync.existsSync(path.join(REAL_V2_MAIN_ROOT, 'control-center', 'src', 'server', 'engine-factory.mjs'))),
}, async (t) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-full-cc-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));

  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    v2Root: REAL_V2_MAIN_ROOT,
    devFolderRoot: REAL_DEV_FOLDER_ROOT,
    kbRoot: REAL_OBSIDIAN_ROOT,
    sharedKbAnchor: { expectedProjectId: '7c85d01f-3de1-4fe6-b090-960e41c20cf1' },
  }), 'utf8');

  const srv = createDesktopServer({ dataRoot });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const callRaw = (name, args = {}) => fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name, arguments: args }),
  });
  const callOk = async (name, args = {}) => {
    const r = await callRaw(name, args);
    assert.equal(r.status, 200, `${name} (${args.action || ''}) -> HTTP ${r.status}`);
    return (await r.json()).structuredContent;
  };

  // 1. Health & Diagnostics advertise full engine without leaking paths
  const health = await (await fetch(`http://${srv.host}:${srv.port}/api/health`, { headers })).json();
  assert.equal(health.engineMode, 'full-control-center');
  assert.equal(health.registeredModulesCount, 19);
  assert.ok(health.registeredToolsCount >= 48);

  const diag = await (await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, { headers })).json();
  assert.equal(diag.engineMode, 'full-control-center');
  assert.equal(diag.registeredModulesCount, 19);
  assert.equal(JSON.stringify(diag).includes(REAL_V2_MAIN_ROOT), false);
  assert.equal(JSON.stringify(diag).includes(REAL_OBSIDIAN_ROOT), false);
  assert.equal(JSON.stringify(diag).includes(dataRoot), false);

  // 2. Dashboard unlocks all 9 Minimal tabs + all 48+ tools
  const dash = await callOk('app_get_dashboard', { skipPrFetch: true });
  assert.equal(dash.hostMode, 'desktop');
  assert.equal(dash.hostCapabilities.fullControlCenter, true);
  assert.equal(dash.hostCapabilities.hasUsageEconomics, true);
  assert.equal(dash.hostCapabilities.hasDesignSystem, true);
  assert.equal(dash.hostCapabilities.supportedMinimalTabs.length, 9);
  assert.ok(dash.hostCapabilities.allowedTools.length >= 50);

  // 3. Exercise representative live tools across all major groups in isolated temp dataRoot
  const todoCreate = await callOk('app_todo_action', { action: 'create_task', rawInput: 'Test Desktop Full Engine !1' });
  assert.equal(todoCreate.ok, true);
  const todoList = await callOk('app_todo_action', { action: 'query', smartList: 'all' });
  assert.ok((todoList.snapshot?.tasks || []).length >= 1);

  const impFix = await callOk('app_improvement_journal_action', {
    action: 'record_fast_fix',
    title: 'Desktop full engine test guard',
    guardTest: 'desktop/test/desktop.test.mjs',
  });
  assert.equal(impFix.ok, true);
  const impList = await callOk('app_improvement_journal_action', { action: 'list' });
  assert.ok((impList.items || []).length >= 1);

  const ideaCreate = await callOk('app_commercial_idea_action', {
    action: 'create_idea',
    title: 'Desktop Idea Smoke',
    hypothesis: 'Fast local smoke validation',
  });
  assert.equal(ideaCreate.ok, true);
  const ideaList = await callOk('app_commercial_idea_action', { action: 'list' });
  assert.ok((ideaList.items || []).length >= 1);

  const dsSynth = await callOk('app_design_system_action', {
    action: 'synthesize_concepts',
    domain: 'saas analytics workbench',
  });
  assert.ok(Array.isArray(dsSynth.concepts) && dsSynth.concepts.length >= 1);

  const dsLint = await callOk('app_design_system_action', {
    action: 'lint_snippet',
    snippet: '<section class="panel"><button type="button" class="btn btn-primary">OK</button></section>',
  });
  assert.ok(dsLint.report);

  const specState = await callOk('app_spec_studio_action', { action: 'get_state' });
  assert.ok(specState);

  const aiThreads = await callOk('app_ai_dialog_action', { action: 'list_threads' });
  assert.ok(Array.isArray(aiThreads.threads));

  const tw = await callOk('app_token_watch', { action: 'poll' });
  assert.ok(tw);

  const wsInsp = await callOk('app_workspace_action', { action: 'inspect_folder', folderPath: REAL_V2_MAIN_ROOT });
  assert.equal(wsInsp.ok, true);

  const kbRecall = await callOk('app_kb_action', { action: 'recall', query: 'DCF', includeShared: true });
  assert.equal(kbRecall.ok, true);
  assert.ok(kbRecall.data.hits.some((h) => h.id === 'dcf-v3-architecture-and-roadmap'));

  const facPreview = await callOk('app_factory_action', {
    action: 'scaffold_preview',
    name: 'desk-preview-app',
    profiles: ['ts-web'],
  });
  assert.equal(facPreview.ok, true);

  // 4. Unconfirmed destructive confirmed-write stays blocked (403)
  const unconfirmed = await callRaw('app_backup_action', { action: 'backup_run', targetId: 'v2:main' });
  assert.equal(unconfirmed.status, 403);

  // 5. allowLan: true NEVER boots full Control Center engine
  const lanSrv = createDesktopServer({ dataRoot, allowLan: true });
  await lanSrv.listen();
  t.after(() => lanSrv.close());
  const lanHeaders = { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' };
  const lanHealth = await (await fetch(`http://${lanSrv.host}:${lanSrv.port}/api/health`, { headers: lanHeaders })).json();
  assert.equal(lanHealth.engineMode, 'desktop-lite');
  assert.equal(lanHealth.registeredModulesCount, 0);
  const lanTodo = await fetch(`http://${lanSrv.host}:${lanSrv.port}/api/ui/tool`, {
    method: 'POST', headers: lanHeaders, body: JSON.stringify({ name: 'app_todo_action', arguments: { action: 'query' } }),
  });
  assert.equal(lanTodo.status, 403);
});

test('Desktop extras: /token-watch route, /api/desktop/open-file containment, v2Root ARBITER discovery, and hubRoot forwarding', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-extras-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const dataRoot = path.join(tmp, 'data');
  const v2Root = path.join(tmp, 'v2');
  const hubRoot = path.join(tmp, 'hub');
  const outsideFile = path.join(tmp, 'outside.txt');
  const insideFile = path.join(v2Root, 'report.md');
  const twHtmlPath = path.join(tmp, 'token-watch.html');
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(path.join(v2Root, '.work', 'arbiter'), { recursive: true });
  await fs.mkdir(hubRoot, { recursive: true });
  await fs.writeFile(outsideFile, 'outside', 'utf8');
  await fs.writeFile(insideFile, '# Inside Report', 'utf8');
  await fs.writeFile(twHtmlPath, '<!doctype html><html><head><title>TW</title></head><body>TW</body></html>', 'utf8');

  // Seed v2Root/.work/arbiter/runtime.sqlite with lifecycle_state and model_telemetry_stats
  const dbPath = path.join(v2Root, '.work', 'arbiter', 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE tasks (task_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, lifecycle_state TEXT, updated_at_utc TEXT);
    CREATE TABLE runs (run_id TEXT PRIMARY KEY, task_id TEXT, state TEXT);
    CREATE TABLE waves (wave_id TEXT PRIMARY KEY);
    CREATE TABLE events (seq INTEGER PRIMARY KEY);
    CREATE TABLE model_telemetry_stats (provider_id TEXT, model_id TEXT);
    INSERT INTO tasks VALUES ('T-1', 'demo', 'Test task', 'DONE', '2026-12-28T00:00:00Z');
    INSERT INTO model_telemetry_stats VALUES ('codex', 'gpt-6.3-astra');
  `);
  db.close();

  await fs.writeFile(path.join(dataRoot, 'workspace-roots.json'), JSON.stringify({
    v2Root,
    hubRoot,
    devFolderRoot: tmp,
  }), 'utf8');

  const openedPaths = [];
  const srv = createDesktopServer({
    dataRoot,
    tokenWatchBundlePath: twHtmlPath,
    openFileImpl: async (p) => { openedPaths.push(p); return true; },
  });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };

  // 1. /token-watch serves HTML with injected Desktop runtime + CSRF meta
  const twRes = await fetch(`http://${srv.host}:${srv.port}/token-watch`, { headers });
  assert.equal(twRes.status, 200);
  const twBody = await twRes.text();
  assert.ok(twBody.includes('<meta name="df-desktop-runtime" content="1">'));
  assert.ok(twBody.includes('<meta name="df-desktop-csrf" content="'));

  // 2. /api/health & /api/diagnostics report tokenWatchBundled + ARBITER from v2Root
  const health = await (await fetch(`http://${srv.host}:${srv.port}/api/health`, { headers })).json();
  assert.equal(health.tokenWatchBundled, true);
  assert.equal(health.arbiterStatus, 'ready');
  const diag = await (await fetch(`http://${srv.host}:${srv.port}/api/diagnostics`, { headers })).json();
  assert.equal(diag.tokenWatchBundled, true);
  assert.equal(diag.arbiter.status, 'ready');
  assert.equal(diag.arbiter.tasks, 1);
  assert.equal(diag.arbiter.telemetryModels, 1);

  // 3. /api/desktop/open-file allows file inside v2Root, blocks file outside roots
  const okOpen = await fetch(`http://${srv.host}:${srv.port}/api/desktop/open-file`, {
    method: 'POST', headers, body: JSON.stringify({ path: insideFile }),
  });
  assert.equal(okOpen.status, 200);
  assert.equal((await okOpen.json()).opened, true);
  assert.equal(openedPaths.length, 1);

  // Remove devFolderRoot from allowed roots by checking system file outside all roots
  const sysHosts = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
    : '/etc/hosts';
  const badOpen = await fetch(`http://${srv.host}:${srv.port}/api/desktop/open-file`, {
    method: 'POST', headers, body: JSON.stringify({ path: sysHosts }),
  });
  assert.equal(badOpen.status, 403);
  assert.equal((await badOpen.json()).error, 'PATH_OUTSIDE_WORKSPACE_ROOTS');

  // 4. allowLan blocks /api/desktop/open-file
  const lanSrv = createDesktopServer({ dataRoot, allowLan: true });
  await lanSrv.listen();
  t.after(() => lanSrv.close());
  const lanOpen = await fetch(`http://${lanSrv.host}:${lanSrv.port}/api/desktop/open-file`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: insideFile }),
  });
  assert.equal(lanOpen.status, 403);
  assert.equal((await lanOpen.json()).error, 'LAN_OPEN_FILE_FORBIDDEN');

  // 5. Full engine forwards hubRoot when pointing to real V2 main + temp hubRoot
  const fullData = path.join(tmp, 'full-data');
  await fs.mkdir(fullData, { recursive: true });
  await fs.writeFile(path.join(fullData, 'workspace-roots.json'), JSON.stringify({
    v2Root: REAL_V2_MAIN_ROOT,
    hubRoot,
    devFolderRoot: path.dirname(REAL_V2_MAIN_ROOT),
    kbRoot: REAL_OBSIDIAN_ROOT,
  }), 'utf8');
  const fullSrv = createDesktopServer({ dataRoot: fullData, tokenWatchBundlePath: twHtmlPath });
  await fullSrv.listen();
  t.after(() => fullSrv.close());
  const fullHeaders = { Authorization: `Bearer ${fullSrv.token}`, 'Content-Type': 'application/json' };
  const fullHealth = await (await fetch(`http://${fullSrv.host}:${fullSrv.port}/api/health`, { headers: fullHeaders })).json();
  assert.equal(fullHealth.engineMode, 'full-control-center');
  assert.equal(fullHealth.hubConfigured, true);
  assert.equal(fullHealth.tokenWatchBundled, true);
  const fullDash = (await (await fetch(`http://${fullSrv.host}:${fullSrv.port}/api/ui/tool`, {
    method: 'POST', headers: fullHeaders, body: JSON.stringify({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } }),
  })).json()).structuredContent;
  assert.equal(fullDash.hostCapabilities.hasTokenWatch, true);
});

test('Deep polish regressions: lite readers >100 rows, mergeProjects same basename, KB_QUERY_TOO_LONG, explicit 404 projectId, spawn error, engine close race', async (t) => {
  const { createDesktopWorkspaceRuntime } = await import('../src/workspace-runtime.mjs');
  const { createDesktopKbRuntime } = await import('../src/kb-runtime.mjs');
  const { openDesktopWorkspaceFile } = await import('../src/desktop-extras.mjs');
  const { createDesktopFullEngineRuntime } = await import('../src/full-engine-runtime.mjs');
  const { readDesktopJournalFromDisk, readDesktopCommercialIdeasFromDisk } = await import('../src/lite-readers.mjs');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-polish-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const safeFile = (p) => fsSync.existsSync(p) ? fsSync.realpathSync(p) : '';
  const safeDir = (p) => fsSync.existsSync(p) ? fsSync.realpathSync(p) : '';

  // 1. lite-readers compute full-table stats & detail lookup beyond row 100
  const jDb = new DatabaseSync(path.join(tmp, 'improvement-journal.sqlite'));
  jDb.exec(`
    CREATE TABLE improvements (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, project_id TEXT, project_name TEXT, title TEXT, description TEXT, category TEXT, severity TEXT, track TEXT, autonomy_level TEXT, status TEXT, file_paths_json TEXT, repeat_count INTEGER, kb_check_json TEXT, verdict_json TEXT, kb_tier TEXT, guard_test TEXT, after_metric TEXT, created_at_utc TEXT, updated_at_utc TEXT);
  `);
  const insImp = jDb.prepare('INSERT INTO improvements (id, project_id, project_name, title, status, track, repeat_count, kb_tier) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 1; i <= 105; i += 1) {
    insImp.run(`IMP-${String(i).padStart(4, '0')}`, 'p1', 'Proj 1', `Item ${i}`, i === 1 ? 'new' : 'fixed', i <= 3 ? 'fast_fix' : 'journal', i === 1 ? 3 : 1, 'journal');
  }
  jDb.close();
  const jRes = readDesktopJournalFromDisk(tmp, { detailId: 'IMP-0001', validateSafeLocalFile: safeFile });
  assert.equal(jRes.available, true);
  assert.equal(jRes.items.length, 100);
  assert.equal(jRes.stats.total, 105);
  assert.equal(jRes.stats.fastFixed, 3);
  assert.equal(jRes.stats.awaitingDecision, 1);
  assert.equal(jRes.stats.totalRepeatsPrevented, 2);
  assert.equal(jRes.detail?.id, 'IMP-0001');

  const cDb = new DatabaseSync(path.join(tmp, 'commercial-ideas.sqlite'));
  cDb.exec(`
    CREATE TABLE commercial_ideas (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, title TEXT, hypothesis TEXT, target_audience TEXT, monetization_model TEXT, market TEXT, estimated_mvp_weeks INTEGER, stage TEXT, verdict TEXT, score INTEGER, wtp_stage TEXT, competitor_count INTEGER, risk_score INTEGER, radar_mode TEXT, radar_summary_json TEXT, mini_tz_markdown TEXT, refusal_reason TEXT, created_at_utc TEXT, updated_at_utc TEXT);
  `);
  const insIdea = cDb.prepare('INSERT INTO commercial_ideas (id, title, stage, verdict) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= 105; i += 1) {
    insIdea.run(`IDEA-${String(i).padStart(4, '0')}`, `Idea ${i}`, i === 1 ? 'in_development' : 'draft', i <= 2 ? 'GO' : 'WATCH');
  }
  cDb.close();
  const cRes = readDesktopCommercialIdeasFromDisk(tmp, { detailId: 'IDEA-0001', validateSafeLocalFile: safeFile });
  assert.equal(cRes.available, true);
  assert.equal(cRes.truncated, true);
  assert.equal(cRes.items.length, 100);
  assert.equal(cRes.stats.total, 105);
  assert.equal(cRes.stats.go, 2);
  assert.equal(cRes.stats.watch, 103);
  assert.equal(cRes.stats.inDevelopment, 1);
  assert.equal(cRes.detail?.id, 'IDEA-0001');

  // 2. workspace-runtime.mergeProjects keeps two distinct folders with identical basename "api"
  const wsRt = createDesktopWorkspaceRuntime({ dataRoot: tmp });
  const merged = wsRt.mergeProjects([], {
    discoveredProjects: [
      { id: 'proj:a', name: 'api', path: path.join(tmp, 'team-a', 'api') },
      { id: 'proj:b', name: 'api', path: path.join(tmp, 'team-b', 'api') },
    ],
  });
  assert.equal(merged.length, 2);

  // 3. kb-runtime distinguishes KB_QUERY_REQUIRED vs KB_QUERY_TOO_LONG
  const kbRt = createDesktopKbRuntime({
    dataRoot: tmp,
    validateSafeLocalDir: safeDir,
    readBoundedJsonSync: () => ({}),
    invokeBridgeSearch: () => ({ ok: false, error: 'KB_SEARCH_NOT_IMPLEMENTED' }),
  });
  assert.equal((await kbRt.handleKbAction({ action: 'recall', query: '   ' })).body.error, 'KB_QUERY_REQUIRED');
  assert.equal((await kbRt.handleKbAction({ action: 'recall', query: 'x'.repeat(4097) })).body.error, 'KB_QUERY_TOO_LONG');

  // 4. desktop-extras handles failing openFileImpl cleanly without unhandled errors
  const sampleFile = path.join(tmp, 'note.txt');
  await fs.writeFile(sampleFile, 'hi', 'utf8');
  const openFail = await openDesktopWorkspaceFile({
    rawPath: sampleFile,
    allowedRoots: [tmp],
    validateSafeLocalFile: safeFile,
    validateSafeLocalDir: safeDir,
    openFileImpl: async () => { throw new Error('ENOENT_OPENER'); },
  });
  assert.equal(openFail.ok, false);
  assert.equal(openFail.error, 'OPEN_FILE_FAILED');

  // 5. full-engine-runtime close() prevents late init from reactivating engine
  const engRt = createDesktopFullEngineRuntime({
    dataRoot: tmp,
    kbRuntime: kbRt,
    validateSafeLocalDir: safeDir,
    validateSafeLocalFile: safeFile,
    readBoundedJsonSync: () => ({}),
    readArbiterSummaryFromDisk: () => ({ dbPresent: false }),
  });
  await engRt.close();
  assert.equal(await engRt.ensureReady(), false);
  assert.equal(engRt.getMeta().active, false);

  // 6. Lite app_project_analytics_query returns 404 PROJECT_NOT_FOUND for unknown explicit projectId
  const srv = createDesktopServer({ dataRoot: tmp });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const unknownProj = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name: 'app_project_analytics_query', arguments: { projectId: 'does-not-exist' } }),
  });
  assert.equal(unknownProj.status, 404);
  assert.equal((await unknownProj.json()).error, 'PROJECT_NOT_FOUND');
});

test('T-600: desktop readArbiterDetailsFromDisk projects agent, model, and created_at_utc for runs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-runs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'runtime.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE tasks (task_id TEXT PRIMARY KEY);
    CREATE TABLE waves (wave_id TEXT PRIMARY KEY);
    CREATE TABLE runs (run_id TEXT PRIMARY KEY, task_id TEXT, state TEXT NOT NULL, provider_id TEXT, model_id TEXT, created_at_utc TEXT);
    INSERT INTO runs VALUES ('R-LIVE', 'T-10', 'RUNNING', 'codex', 'gpt-6-luna', '2026-12-31T10:00:00Z');
  `);
  db.close();
  const srv = createDesktopServer({ dataRoot: dir, arbiterDbPath: dbPath });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const dashResp = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name: 'app_get_dashboard', arguments: {} }),
  });
  assert.equal(dashResp.status, 200);
  const dashPayload = await dashResp.json();
  const dash = dashPayload?.structuredContent || {};
  const activeJobs = dash?.summaries?.['mission-control']?.activeJobs || [];
  const logJobs = dash?.summaries?.['logs-scoreboard']?.jobs || [];
  const foundActive = activeJobs.find((r) => r.jobId === 'R-LIVE');
  const foundLog = logJobs.find((r) => r.jobId === 'R-LIVE');
  assert.ok(foundActive, 'mission-control.activeJobs must include R-LIVE');
  assert.equal(foundActive.agent, 'codex');
  assert.equal(foundActive.model, 'gpt-6-luna');
  assert.equal(foundActive.startedAtUtc, '2026-12-31T10:00:00Z');
  assert.ok(foundLog, 'logs-scoreboard.jobs must include R-LIVE');
  assert.equal(foundLog.agent, 'codex');
  assert.equal(foundLog.model, 'gpt-6-luna');
});

test('T-607: readonly SQLite helpers distinguish unsafe paths from unreadable databases', async (t) => {
  const { openReadOnlySqliteSafe, readDesktopJournalFromDisk } = await import('../src/lite-readers.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desktop-sqlite-reasons-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'improvement-journal.sqlite');
  await fs.writeFile(dbPath, 'invalid sqlite bytes', 'utf8');

  const unreadable = openReadOnlySqliteSafe(dbPath, () => path.join(dir, 'vanished.sqlite'));
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.reason, 'read_error');

  const blocked = openReadOnlySqliteSafe(dbPath, () => { throw new Error('LOCAL_PATH_BLOCKED'); });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'unsafe_path_blocked');

  const liteResult = readDesktopJournalFromDisk(dir, {
    validateSafeLocalFile: () => { throw new Error('LOCAL_PATH_BLOCKED'); },
  });
  assert.equal(liteResult.available, false);
  assert.equal(liteResult.reason, 'read_error');
});

test('T-603 DF-AUD-08: DESKTOP_WORKSPACE_ACTIONS_FULL covers all wizard_* actions from workspace-picker', async () => {
  const pickerPath = fileURLToPath(new URL('../../control-center/src/modules/workspace-picker.mjs', import.meta.url));
  const src = await fs.readFile(pickerPath, 'utf8');
  const wizardActions = [...new Set([...src.matchAll(/'(wizard_[a-z_]+)'/g)].map((m) => m[1]))];
  assert.ok(wizardActions.length >= 5, `expected >=5 wizard actions, got ${wizardActions.length}`);
  for (const act of wizardActions) {
    assert.ok(
      DESKTOP_WORKSPACE_ACTIONS_FULL.includes(act),
      `DESKTOP_WORKSPACE_ACTIONS_FULL missing wizard action: ${act}`,
    );
  }
});

test('T-605 Desktop Nonce-CSP: GET /, GET /token-watch, and shell-only emit nonce CSP with zero unsafe-inline', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t605-csp-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const uiPath = path.join(dir, 'app.html');
  const twPath = path.join(dir, 'token-watch.html');
  const sampleHtml = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'"><style>body{margin:0}</style></head><body><script type="module">window.__ok=1;</script></body></html>';
  await fs.writeFile(uiPath, sampleHtml, 'utf8');
  await fs.writeFile(twPath, sampleHtml, 'utf8');

  const srv = createDesktopServer({ dataRoot: path.join(dir, 'data-bundled'), uiBundlePath: uiPath, tokenWatchBundlePath: twPath });
  await srv.listen();
  t.after(() => srv.close());

  for (const route of ['/', '/token-watch']) {
    const res = await fetch(`http://${srv.host}:${srv.port}${route}`, {
      headers: { Authorization: `Bearer ${srv.token}` },
    });
    assert.equal(res.status, 200, `expected 200 for ${route}`);
    const csp = res.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("'nonce-"), `${route} CSP must contain nonce: ${csp}`);
    assert.equal(csp.includes("'unsafe-inline'"), false, `${route} CSP must not allow unsafe-inline: ${csp}`);
    assert.ok(csp.includes("object-src 'none'"), `${route} CSP must set object-src 'none'`);
    const nonceMatch = csp.match(/'nonce-([^']+)'/);
    assert.ok(nonceMatch, `${route} nonce token must be parseable`);
    const body = await res.text();
    assert.equal(body.includes('http-equiv="Content-Security-Policy"'), false, `${route} must strip static meta CSP in served response`);
    assert.ok(body.includes(`<script nonce="${nonceMatch[1]}"`), `${route} script tag must carry matching nonce`);
    assert.ok(body.includes(`<style nonce="${nonceMatch[1]}"`), `${route} style tag must carry matching nonce`);
  }

  // Shell-only fallback (no UI bundle) also has zero unsafe-inline
  const shellSecured = applyDesktopNonceCsp(renderFallbackShellHtml({ status: 'ok' }), { csrfToken: '', isBundled: false });
  assert.equal(shellSecured.csp.includes("'unsafe-inline'"), false, `shell-only CSP must not allow unsafe-inline: ${shellSecured.csp}`);
  assert.ok(shellSecured.csp.includes("style-src 'nonce-"), `shell-only CSP must use nonce style-src: ${shellSecured.csp}`);
  assert.ok(shellSecured.csp.includes("object-src 'none'"), `shell-only CSP must set object-src 'none'`);
});

test('T-607 Wave S4: desktop catalog cache returns deep-frozen immutable snapshot and lite-readers sqlite helpers guard symlinks', async (t) => {
  const {
    openReadOnlySqliteSafe,
    readDesktopCommercialIdeasFromDisk,
    readDesktopJournalFromDisk,
    sqliteTableExists,
  } = await import('../src/lite-readers.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t607-desktop-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // 1. Catalog cache returns frozen immutable snapshot without structuredClone overhead
  const kbRoot = path.join(dir, 'vault');
  await fs.mkdir(path.join(kbRoot, 'knowledge'), { recursive: true });
  await fs.writeFile(path.join(kbRoot, '.kb-vault.json'), JSON.stringify({
    schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'proj-s4',
  }), 'utf8');
  const records = Array.from({ length: 1200 }, (_, i) => ({
    id: `rec-${i}`, title: `Frozen record ${i}`, status: 'accepted', kind: 'decision', scope: 'shared', summary: 'x'.repeat(120),
  }));
  await fs.writeFile(path.join(kbRoot, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2, projectId: 'proj-s4', records,
  }), 'utf8');

  const srv = createDesktopServer({ dataRoot: path.join(dir, 'data'), sharedKbRoot: kbRoot });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const t0 = performance.now();
  const r1 = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name: 'app_kb_action', arguments: { action: 'recall', query: 'rec-999' } }),
  });
  assert.equal(r1.status, 200);
  const r2 = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST', headers, body: JSON.stringify({ name: 'app_kb_action', arguments: { action: 'recall', query: 'rec-1000' } }),
  });
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.ok(performance.now() - t0 < 5000);
  const b1 = await r1.json();
  for (const [body, recordId] of [[b1, 'rec-999'], [b2, 'rec-1000']]) {
    assert.ok(Array.isArray(body?.structuredContent?.hits));
    assert.ok(body.structuredContent.hits.some((hit) => hit.id === recordId));
  }

  // 2. openReadOnlySqliteSafe & sqliteTableExists reject missing/throwing validators and work on valid DB
  assert.equal(openReadOnlySqliteSafe(path.join(dir, 'absent.sqlite'), (p) => p).reason, 'missing');
  const realDb = path.join(dir, 'ok.sqlite');
  const initDb = new DatabaseSync(realDb);
  initDb.exec('CREATE TABLE items (id INTEGER PRIMARY KEY);');
  initDb.close();
  assert.equal(openReadOnlySqliteSafe(realDb, () => { throw new Error('SYMLINK_BLOCKED'); }).reason, 'unsafe_path_blocked');
  const opened = openReadOnlySqliteSafe(realDb, (p) => p);
  assert.equal(opened.ok, true);
  try {
    assert.equal(sqliteTableExists(opened.db, 'items'), true);
    assert.equal(sqliteTableExists(opened.db, 'missing_table'), false);
  } finally {
    opened.db.close();
  }

  const journalRoot = path.join(dir, 'journal-blocked');
  const ideasRoot = path.join(dir, 'ideas-blocked');
  await fs.mkdir(journalRoot);
  await fs.mkdir(ideasRoot);
  await fs.writeFile(path.join(journalRoot, 'improvement-journal.sqlite'), 'blocked fixture', 'utf8');
  await fs.writeFile(path.join(ideasRoot, 'commercial-ideas.sqlite'), 'blocked fixture', 'utf8');
  const blockUnsafePath = () => { throw new Error('SYMLINK_BLOCKED'); };
  assert.equal(readDesktopJournalFromDisk(journalRoot, { validateSafeLocalFile: blockUnsafePath }).reason, 'read_error');
  assert.equal(readDesktopCommercialIdeasFromDisk(ideasRoot, { validateSafeLocalFile: blockUnsafePath }).reason, 'read_error');
});

test('T-608: listenAvoidingBadPorts retries past WHATWG Fetch bad ports for ephemeral binds', async () => {
  assert.equal(isFetchBadPort(6000), true);
  assert.equal(isFetchBadPort(6667), true);
  assert.equal(isFetchBadPort(6679), true);
  assert.equal(isFetchBadPort(5060), true);
  assert.equal(isFetchBadPort(8080), false);

  const createFakeServer = (ports) => {
    const handlers = new Map();
    let idx = 0;
    let currentPort = null;
    const srv = {
      listenCount: 0,
      closeCount: 0,
      once(ev, fn) {
        if (!handlers.has(ev)) handlers.set(ev, new Set());
        handlers.get(ev).add(fn);
      },
      off(ev, fn) {
        handlers.get(ev)?.delete(fn);
      },
      address() {
        return { address: '127.0.0.1', port: currentPort };
      },
      listen(_p, _h) {
        srv.listenCount += 1;
        currentPort = ports[idx++];
        queueMicrotask(() => {
          const list = [...(handlers.get('listening') || [])];
          handlers.get('listening')?.clear();
          for (const fn of list) fn();
        });
      },
      close(cb) {
        srv.closeCount += 1;
        if (cb) queueMicrotask(cb);
      },
    };
    return srv;
  };

  const fakeEphemeral = createFakeServer([6665, 6666, 6667, 6668, 6669, 41234]);
  const addr = await listenAvoidingBadPorts(fakeEphemeral, '127.0.0.1', 0);
  assert.equal(addr.port, 41234);
  assert.equal(fakeEphemeral.listenCount, 6);
  assert.equal(fakeEphemeral.closeCount, 5);

  const fakeExplicit = createFakeServer([6000]);
  const explicitAddr = await listenAvoidingBadPorts(fakeExplicit, '127.0.0.1', 6000);
  assert.equal(explicitAddr.port, 6000);
  assert.equal(fakeExplicit.listenCount, 1);
  assert.equal(fakeExplicit.closeCount, 0);
});

test('T-615 IMP-0356: allowLan enforces Host validation, Secure session cookie, and refuses cleartext non-loopback LAN cookies', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-lan-sec-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srv = createDesktopServer({ dataRoot: dir, host: '127.0.0.1', port: 0, allowLan: true, allowedHosts: ['workstation.local'] });
  await srv.listen();
  t.after(() => srv.close());
  const port = srv.port;
  const auth = { authorization: `Bearer ${srv.token}` };

  // Reject missing Host, public domains, public IPs, arbitrary single-label, unallowed .local, malformed IPv6, and bad ports even when allowLan=true
  for (const badHost of ['evil.com', '127.0.0.1.evil.com', '8.8.8.8', 'randomhost', 'other.local', '[::1::2]', `192.168.1.1:0`, `192.168.1.1:65536`, 'localhost@evil.com']) {
    const res = await httpRequestWithHost({ port, hostHeader: badHost, urlPath: '/api/health', headers: auth });
    assert.equal(res.status, 403, `Expected 403 for allowLan Host=${badHost}`);
    assert.equal(JSON.parse(res.body).error, 'INVALID_HOST_HEADER');
  }

  // Accept loopback, private IPv4, and .local LAN hostnames
  for (const goodHost of [`127.0.0.1:${port}`, `192.168.1.10:${port}`, `workstation.local:${port}`]) {
    const res = await httpRequestWithHost({ port, hostHeader: goodHost, urlPath: '/api/health', headers: auth });
    assert.equal(res.status, 200, `Expected 200 for allowLan Host=${goodHost}`);
  }

  // Missing Host header rejected via synthetic request
  const missingHostRes = await new Promise((resolve) => {
    let statusCode = 0;
    let body = '';
    srv.server.emit('request', {
      method: 'GET',
      url: '/api/health',
      headers: { ...auth },
      socket: { remoteAddress: '127.0.0.1', encrypted: false },
    }, {
      destroyed: false,
      writeHead(code) { statusCode = code; },
      end(chunk = '') { body += String(chunk); resolve({ status: statusCode, json: JSON.parse(body || '{}') }); },
    });
  });
  assert.equal(missingHostRes.status, 403);
  assert.equal(missingHostRes.json.error, 'INVALID_HOST_HEADER');

  // Non-loopback cleartext /auth/launch refuses to issue session cookie
  const cleartextLan = await new Promise((resolve) => {
    let statusCode = 0;
    let headersOut = {};
    let body = '';
    srv.server.emit('request', {
      method: 'GET',
      url: `/auth/launch?code=${srv.launchCode}`,
      headers: { host: `192.168.1.10:${port}` },
      socket: { remoteAddress: '192.168.1.55', encrypted: false },
    }, {
      destroyed: false,
      writeHead(code, h = {}) { statusCode = code; headersOut = h; },
      end(chunk = '') { body += String(chunk); resolve({ status: statusCode, headers: headersOut, json: JSON.parse(body || '{}') }); },
    });
  });
  assert.equal(cleartextLan.status, 403);
  assert.equal(cleartextLan.json.error, 'LAN_TLS_REQUIRED_FOR_SESSION_COOKIE');
  assert.equal(cleartextLan.headers['Set-Cookie'], undefined);

  // TLS (encrypted) LAN /auth/launch succeeds with HttpOnly; SameSite=Strict; Secure
  const tlsLan = await new Promise((resolve) => {
    let statusCode = 0;
    let headersOut = {};
    srv.server.emit('request', {
      method: 'GET',
      url: `/auth/launch?code=${srv.launchCode}`,
      headers: { host: `192.168.1.10:${port}` },
      socket: { remoteAddress: '192.168.1.55', encrypted: true },
    }, {
      destroyed: false,
      writeHead(code, h = {}) { statusCode = code; headersOut = h; },
      end() { resolve({ status: statusCode, headers: headersOut }); },
    });
  });
  assert.equal(tlsLan.status, 303);
  assert.match(String(tlsLan.headers['Set-Cookie'] || ''), /df_desktop_sid=/);
  assert.match(String(tlsLan.headers['Set-Cookie'] || ''), /;\s*Secure\b/i);
  assert.match(String(tlsLan.headers['Set-Cookie'] || ''), /HttpOnly/i);
  assert.match(String(tlsLan.headers['Set-Cookie'] || ''), /SameSite=Strict/i);
});

test('T-615 IMP-0358: Desktop-lite handles app_factory_action list_profiles and app_save_project_plan parity', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-desk-parity-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const srv = createDesktopServer({ dataRoot: dir, port: 0, allowLan: false });
  await srv.listen();
  t.after(() => srv.close());
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };

  const facRes = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'app_factory_action', arguments: { action: 'list_profiles' } }),
  });
  assert.equal(facRes.status, 200);
  const facJson = await facRes.json();
  assert.equal(facJson.ok, true);
  assert.ok(Array.isArray(facJson.structuredContent?.profiles) && facJson.structuredContent.profiles.length > 0);

  const planRes = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'app_save_project_plan',
      arguments: { projectId: 'demo-proj', plannedTasks: 10, plannedHours: 40, rateRub: 2000 },
    }),
  });
  assert.equal(planRes.status, 200);
  const planJson = await planRes.json();
  assert.equal(planJson.ok, true);
  assert.equal(planJson.structuredContent?.projectId, 'demo-proj');

  const lanSrv = createDesktopServer({ dataRoot: dir, port: 0, allowLan: true });
  await lanSrv.listen();
  t.after(() => lanSrv.close());
  const lanHeaders = { Authorization: `Bearer ${lanSrv.token}`, 'Content-Type': 'application/json' };
  const lanPlan = await fetch(`http://${lanSrv.host}:${lanSrv.port}/api/ui/tool`, {
    method: 'POST',
    headers: lanHeaders,
    body: JSON.stringify({ name: 'app_save_project_plan', arguments: { projectId: 'demo-proj' } }),
  });
  assert.equal(lanPlan.status, 403);
  assert.equal((await lanPlan.json()).error, 'LAN_PLAN_WRITE_FORBIDDEN');

  // Corrupt projects.json must fail closed (409) instead of silently resetting registry
  await fs.writeFile(path.join(dir, 'config', 'projects.json'), '{not-valid-json', 'utf8');
  const corruptPlan = await fetch(`http://${srv.host}:${srv.port}/api/ui/tool`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'app_save_project_plan', arguments: { projectId: 'demo-proj' } }),
  });
  assert.equal(corruptPlan.status, 409);
  assert.equal((await corruptPlan.json()).error, 'PROJECTS_REGISTRY_UNREADABLE');
});
