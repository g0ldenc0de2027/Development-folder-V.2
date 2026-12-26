import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  IDEMPOTENCY_SCHEMA_VERSION,
  SqliteIdempotencyStore,
  isBlockedSsrfAddress,
  resolveContainedPath,
  safeExec,
  safeFetch,
  writeNewFileExclusive,
} from '../src/core/platform-adapters.mjs';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
}

test('SafePathIo rejects traversal, reserved names, ADS, UNC, drive-relative, and junction escapes', () => {
  const root = makeTmpDir('df-sp-root-');
  const outside = makeTmpDir('df-sp-out-');
  try {
    for (const bad of ['../escape.txt', 'a/../../b', 'NUL.txt', 'CON.', 'COM¹', 'file:ads', 'C:foo', '\\\\server\\share\\x', '\\\\?\\C:\\x']) {
      assert.throws(() => resolveContainedPath(root, bad), `Expected reject for ${bad}`);
    }
    // Exclusive write & (dev, ino) verification
    const created = writeNewFileExclusive(root, 'nested/data.json', '{"ok":true}');
    assert.ok(created.bytesWritten > 0);
    assert.equal(fs.readFileSync(created.path, 'utf8'), '{"ok":true}');
    assert.throws(() => writeNewFileExclusive(root, 'nested/data.json', 'dup'), /EEXIST/);

    // Real junction/symlink escape check (Windows uses junction without admin)
    const linkPath = path.join(root, 'evil-link');
    fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => resolveContainedPath(root, 'evil-link/secret.txt'), /SYMLINK/);
  } finally {
    rmSafe(root);
    rmSafe(outside);
  }
});

test('safeExec blocks env overrides, cmd metachars, oversized stdout, and resolves past lingering grandchild', async () => {
  const res = await safeExec(
    process.execPath,
    ['-e', 'console.log(JSON.stringify({ nodeOpts: process.env.NODE_OPTIONS || null, proxy: process.env.NODE_USE_ENV_PROXY || null, ok: true }))'],
    {
      env: { ...process.env, node_options: '--bad', NODE_USE_ENV_PROXY: '1' },
      timeoutMs: 10_000,
    },
  );
  assert.equal(res.exitCode, 0);
  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(parsed.nodeOpts, null);
  assert.equal(parsed.proxy, null);
  assert.equal(parsed.ok, true);

  await assert.rejects(() => safeExec('C:\\Windows\\System32\\cmd.exe', ['a&calc']), /SAFE_EXEC_CMD_METACHAR_REJECTED/);

  // Runaway stdout exceeding byte-accurate maxBufferBytes triggers kill
  await assert.rejects(
    () => safeExec(process.execPath, ['-e', 'process.stdout.write("x".repeat(50000))'], { maxBufferBytes: 1024, timeoutMs: 10_000 }),
    /SAFE_EXEC_MAX_BUFFER_EXCEEDED/,
  );

  // Real grandchild test: parent exits immediately while detached grandchild holds stdout open
  const startMs = Date.now();
  const childScript = `
    const cp = require('node:child_process');
    const grand = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 8000)'], { stdio: 'inherit' });
    grand.unref();
    process.stdout.write('PARENT_DONE');
    process.exit(0);
  `;
  const grandRes = await safeExec(process.execPath, ['-e', childScript], { timeoutMs: 10_000, exitGraceMs: 250 });
  const elapsedMs = Date.now() - startMs;
  assert.equal(grandRes.exitCode, 0);
  assert.equal(grandRes.stdout, 'PARENT_DONE');
  assert.ok(elapsedMs < 4000, `safeExec must resolve on exit+grace, not hang on grandchild (${elapsedMs}ms)`);
});

test('safeFetch blocks SSRF, redirect-to-metadata, lying Content-Length stream bomb, and retries 429 with Retry-After cap', async () => {
  for (const bad of ['127.1', '::1', '::ffff:127.0.0.1', 'fd00:ec2::254', '0177.0.0.1', '127.0.0.1.nip.io']) {
    assert.equal(isBlockedSsrfAddress(bad), true, `Expected SSRF block for ${bad}`);
  }
  await assert.rejects(() => safeFetch('http://127.1:80/'), /SAFE_HTTP_SSRF_BLOCKED/);

  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (req.url === '/redirect-evil') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/bomb') {
      // Chunked response exceeding maxResponseBytes without trustworthy Content-Length
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('A'.repeat(2048));
      res.end('B'.repeat(2048));
      return;
    }
    if (req.url === '/retry') {
      if (hits === 1) {
        res.writeHead(429, { 'Retry-After': '120' }); // capped by maxRetryAfterMs!
        res.end('rate limited');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, idemp: req.headers['idempotency-key'] }));
      return;
    }
    if (req.url === '/not-modified') {
      res.writeHead(304, { ETag: '"v1"' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await assert.rejects(
      () => safeFetch(`${baseUrl}/redirect-evil`, { allowLoopbackForTest: true }),
      /SAFE_HTTP_SSRF_BLOCKED/,
    );
    await assert.rejects(
      () => safeFetch(`${baseUrl}/bomb`, { allowLoopbackForTest: true, maxResponseBytes: 512 }),
      /SAFE_HTTP_RESPONSE_TOO_LARGE/,
    );
    const nmRes = await safeFetch(`${baseUrl}/not-modified`, { allowLoopbackForTest: true });
    assert.equal(nmRes.status, 304, '304 Not Modified must NOT be treated as a redirect');
    hits = 0;
    const okRes = await safeFetch(`${baseUrl}/retry`, {
      method: 'POST',
      allowLoopbackForTest: true,
      idempotencyKey: 'key-123',
      maxRetries: 1,
      maxRetryAfterMs: 50,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.attempts, 2);
    assert.deepEqual(JSON.parse(okRes.bodyText), { ok: true, idemp: 'key-123' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('safeFetch strips Authorization/Cookie/Idempotency-Key and downgrades method on cross-origin redirect', async () => {
  let receivedHeaders = null;
  let receivedMethod = null;
  const targetServer = http.createServer((req, res) => {
    receivedHeaders = req.headers;
    receivedMethod = req.method;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => targetServer.listen(0, '127.0.0.1', r));
  const targetPort = targetServer.address().port;

  const originServer = http.createServer((req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/dest` });
    res.end();
  });
  await new Promise((r) => originServer.listen(0, '127.0.0.1', r));
  const originPort = originServer.address().port;

  try {
    const res = await safeFetch(`http://127.0.0.1:${originPort}/start`, {
      method: 'POST',
      body: 'secret-payload',
      headers: { Authorization: 'Bearer super-secret', Cookie: 'sid=abc', 'X-Safe': 'keep' },
      idempotencyKey: 'ik-99',
      allowLoopbackForTest: true,
    });
    assert.equal(res.status, 200);
    assert.equal(receivedMethod, 'GET', 'Cross-origin redirect must downgrade POST to GET');
    assert.equal(receivedHeaders.authorization, undefined);
    assert.equal(receivedHeaders.cookie, undefined);
    assert.equal(receivedHeaders['idempotency-key'], undefined);
    assert.equal(receivedHeaders['x-safe'], 'keep');
  } finally {
    await new Promise((r) => originServer.close(r));
    await new Promise((r) => targetServer.close(r));
  }
});

test('SqliteIdempotencyStore enforces WAL, STRICT, schema handshake, 2-phase fencing, secret redaction, and crash recovery', () => {
  const dir = makeTmpDir('df-sql-idemp-');
  const dbPath = path.join(dir, 'state.sqlite');
  try {
    const store = new SqliteIdempotencyStore(dbPath);
    assert.equal(store.getJournalMode(), 'wal');

    // STRICT table rejects wrong type
    assert.throws(() => {
      store.db.prepare("INSERT INTO schema_meta (key, value) VALUES ('bad', 'not-an-int')").run();
    });

    // 2-phase claim -> live in_flight -> GC preserves -> commit with redaction -> replay
    const t0 = 1_700_000_000_000;
    const c1 = store.claim({ scope: 's1', key: 'k1', payloadHash: 'hashA', leaseMs: 10_000, ttlMs: 60_000, nowWallMs: t0 });
    assert.equal(c1.state, 'claimed');
    assert.equal(store.claim({ scope: 's1', key: 'k1', payloadHash: 'hashA', nowWallMs: t0 + 1000 }).state, 'in_flight');
    assert.throws(() => store.claim({ scope: 's1', key: 'k1', payloadHash: 'hashB', nowWallMs: t0 + 1000 }), /IDEMPOTENCY_CONFLICT/);
    // GC must NOT delete live in_flight even if ttl passed
    assert.equal(store.gcExpiredDone(t0 + 999_999), 0);
    // Wrong fencing token rejected
    assert.throws(() => store.commit({ scope: 's1', key: 'k1', token: 'wrong', responseJson: '{}', nowWallMs: t0 + 1000 }), /IDEMPOTENCY_TOKEN_MISMATCH/);

    const fakeSecret = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-');
    const committed = store.commit({
      scope: 's1',
      key: 'k1',
      token: c1.token,
      responseJson: JSON.stringify({ ok: true, token: fakeSecret }),
      ttlMs: 60_000,
      nowWallMs: t0 + 2000,
    });
    assert.equal(committed.committed, true);
    assert.ok(!committed.responseJson.includes(fakeSecret), 'Secrets must be redacted before persisting');

    const replay = store.claim({ scope: 's1', key: 'k1', payloadHash: 'hashA', nowWallMs: t0 + 3000 });
    assert.equal(replay.state, 'replay');
    assert.equal(replay.responseJson, committed.responseJson);

    // Reap expired in_flight lease
    store.claim({ scope: 's1', key: 'k2', payloadHash: 'h2', leaseMs: 100, nowWallMs: t0 });
    assert.equal(store.reapExpiredInFlight(t0 + 500), 1);

    // Crash recovery test via separate child process committing then exiting abruptly
    const adapterUrl = new URL('../src/core/platform-adapters.mjs', import.meta.url).href;
    const childCode = `
      import { SqliteIdempotencyStore } from ${JSON.stringify(adapterUrl)};
      const s = new SqliteIdempotencyStore(${JSON.stringify(dbPath)});
      const c = s.claim({ scope: 'crash', key: 'ck1', payloadHash: 'ph1', nowWallMs: 1700000000000 });
      s.commit({ scope: 'crash', key: 'ck1', token: c.token, responseJson: '{"survived":true}', nowWallMs: 1700000000100 });
      process.exit(0);
    `;
    const childRes = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], { encoding: 'utf8' });
    assert.equal(childRes.status, 0, childRes.stderr);

    const recovered = store.claim({ scope: 'crash', key: 'ck1', payloadHash: 'ph1', nowWallMs: 1700000000200 });
    assert.equal(recovered.state, 'replay');
    assert.equal(recovered.responseJson, '{"survived":true}');

    store.checkpointTruncate();
    store.close();

    // Schema version handshake refuses newer schema
    const rawDb = new DatabaseSync(dbPath);
    rawDb.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(IDEMPOTENCY_SCHEMA_VERSION + 10);
    rawDb.close();
    assert.throws(() => new SqliteIdempotencyStore(dbPath), /SCHEMA_VERSION_TOO_NEW/);
  } finally {
    rmSafe(dir);
  }
});

test('T-522 CDX-011: safeFetch bounds slow dns.lookup inside total timeout deadline', async () => {
  const started = Date.now();
  await assert.rejects(
    () => safeFetch('https://slow-dns.example.invalid/ping', {
      timeoutMs: 120,
      maxRedirects: 0,
      maxRetries: 0,
      dnsLookupFn: () => new Promise((resolve) => {
        const t = setTimeout(() => resolve([{ address: '93.184.216.34' }]), 5000);
        t.unref?.();
      }),
    }),
    /SAFE_HTTP_TIMEOUT/,
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 600, `Expected DNS timeout under 600ms, got ${elapsed}ms`);
});

test('T-503 regressions: expanded IPv6/NAT64/6to4/multicast SSRF blocked, sensitive headers stripped, control chars & db traversal rejected', async () => {
  const blockedAddresses = [
    '0:0:0:0:0:0:0:1',
    '0:0:0:0:0:ffff:127.0.0.1',
    '0:0:0:0:0:ffff:7f00:1',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::10.0.0.1',
    '2002:7f00:0001::',
    '224.0.0.1',
    '240.0.0.1',
    '192.0.0.1',
    '198.18.0.1',
    '2001:db8::1',
    '100::1',
    '::127.0.0.1',
    '::7f00:1',
    '::169.254.169.254',
    '::a9fe:a9fe',
    '::10.0.0.1',
    '::a00:1',
    '2001::1',
    'fec0::1',
    '192.0.2.1',
    '192.88.99.1',
    '198.51.100.1',
    '203.0.113.1',
  ];
  for (const addr of blockedAddresses) {
    assert.equal(isBlockedSsrfAddress(addr), true, `Expected SSRF block for ${addr}`);
  }
  assert.equal(isBlockedSsrfAddress('93.184.216.34'), false);
  assert.equal(isBlockedSsrfAddress('2606:2800:220:1:248:1893:25c8:1946'), false);

  // Control chars in SafePathIo
  const dir = makeTmpDir('df-t503-');
  try {
    assert.throws(() => resolveContainedPath(dir, 'ok\nname.txt'), /SAFE_PATH_CONTROL_CHAR/);
    assert.throws(() => resolveContainedPath(dir, 'ok\rname.txt'), /SAFE_PATH_CONTROL_CHAR/);
    assert.throws(() => new SqliteIdempotencyStore(`${dir}${path.sep}..${path.sep}escape.sqlite`), /SQLITE_DB_PATH_TRAVERSAL_REJECTED/);
    assert.throws(() => new SqliteIdempotencyStore('\\\\evil\\share\\a.sqlite'), /SQLITE_DB_PATH_UNC_REJECTED/);
    assert.throws(() => new SqliteIdempotencyStore('bad\n.sqlite'), /SQLITE_DB_PATH_INVALID_CONTROL_CHAR/);
  } finally {
    rmSafe(dir);
  }

  // safeFetch strips x-api-key / x-auth-token on cross-origin redirect and defaults Accept-Encoding: identity
  let receivedHeaders = {};
  const targetServer = http.createServer((req, res) => {
    receivedHeaders = req.headers;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => targetServer.listen(0, '127.0.0.1', r));
  const targetPort = targetServer.address().port;

  const originServer = http.createServer((req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/dest` });
    res.end();
  });
  await new Promise((r) => originServer.listen(0, '127.0.0.1', r));
  const originPort = originServer.address().port;
  try {
    const res = await safeFetch(`http://127.0.0.1:${originPort}/start`, {
      method: 'POST',
      body: 'payload',
      headers: { 'X-API-Key': 'k-secret', 'X-Auth-Token': 't-secret', 'X-Custom': 'keep' },
      idempotencyKey: 'ik-t503',
      allowLoopbackForTest: true,
    });
    assert.equal(res.status, 200);
    assert.equal(receivedHeaders['x-api-key'], undefined);
    assert.equal(receivedHeaders['x-auth-token'], undefined);
    assert.equal(receivedHeaders['idempotency-key'], undefined);
    assert.equal(receivedHeaders['accept-encoding'], 'identity');
    assert.equal(receivedHeaders['x-custom'], 'keep');
  } finally {
    await new Promise((r) => originServer.close(r));
    await new Promise((r) => targetServer.close(r));
  }
});

test('T-558: rejected redirect closes an unfinished response', async (t) => {
  let closed = false;
  const server = http.createServer((req, res) => {
    res.on('close', () => { closed = true; });
    res.writeHead(302);
    res.write('unfinished');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(safeFetch('http://127.0.0.1:' + server.address().port, { allowLoopbackForTest: true }), /NO_LOCATION/);
  for (let i = 0; !closed && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(closed, true);
});
