import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createDesktopServer, invokeBridgeChannel } from '../src/main.mjs';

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
