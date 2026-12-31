import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CredentialBroker } from '../src/adapters/credential-broker.mjs';
import { BugOutbox } from '../src/verify/sealed-vault.mjs';
import { inspectNtfsDaclSync } from '../src/runtime/ntfs-acl.mjs';

test('T-605 R-01/R-02/R-03: CredentialBroker serializes concurrent start/stop and propagates listen errors', async () => {
  const broker = new CredentialBroker({ allowedDomains: ['api.example.com'], lookupFn: async () => [{ address: '93.184.216.34' }] });
  const [p1, p2] = await Promise.all([
    broker.startEgressProxy({ requireProxyAuth: true }),
    broker.startEgressProxy({ requireProxyAuth: true }),
  ]);
  assert.equal(typeof p1, 'number');
  assert.ok(p1 > 0);
  assert.equal(p1, p2, 'concurrent startEgressProxy calls must return the same listenPort');

  await Promise.all([broker.stopEgressProxy(), broker.stopEgressProxy()]);
  assert.equal(broker.server, null);
  assert.equal(broker.listenPort, null);

  // R-02: listen failure rejects Promise and resets internal server state
  const failBroker = new CredentialBroker();
  await assert.rejects(
    () => failBroker.startEgressProxy({
      listenFn: (srv) => {
        process.nextTick(() => srv.emit('error', new Error('EADDRINUSE_TEST')));
      },
    }),
    /EADDRINUSE_TEST/,
  );
  assert.equal(failBroker.server, null);
  assert.equal(failBroker.listenPort, null);
});

test('T-605 R-04/R-05: CredentialBroker enforces bounded Web ReadableStream and absolute upstream deadline', async (t) => {
  const broker = new CredentialBroker({
    allowedDomains: ['api.example.com'],
    lookupFn: async () => [{ address: '93.184.216.34' }],
  });
  broker.setDomainZdr('api.example.com', true);
  broker.registerSecret({
    envName: 'TEST_KEY',
    secretValue: 'sk-test-secret-value-123456',
    targetDomain: 'api.example.com',
    zdrCompliant: true,
  });
  const env = broker.issueChildLeaseEnv({}, { runId: 'r-t605' });
  const lease = env.TEST_KEY;

  // 1. Oversized declared content-length is rejected before buffering body
  let cancelCalled = false;
  const port = await broker.startEgressProxy({
    forwardUpstream: true,
    timeoutMs: 2000,
    upstreamFetch: async () => ({
      status: 200,
      headers: {
        get: (h) => (String(h).toLowerCase() === 'content-length' ? String(10 * 1024 * 1024) : 'text/plain'),
      },
      body: {
        cancel: async () => { cancelCalled = true; },
      },
      text: async () => { throw new Error('MUST_NOT_BUFFER_FULL_TEXT'); },
    }),
  });
  t.after(() => broker.stopEgressProxy());

  const resLen = await fetch(`http://127.0.0.1:${port}/`, {
    method: 'POST',
    headers: {
      'x-df-proxy-auth': broker.getProxyAuthToken(),
      'x-df-target-url': 'https://api.example.com/v1/chat',
      'x-df-lease': lease,
      'x-df-run-id': 'r-t605',
      'x-df-data-class': 'PUBLIC',
      'x-df-channel': 'API',
    },
    body: '{}',
  });
  assert.equal(resLen.status, 502);
  const bodyLen = await resLen.json();
  assert.match(bodyLen.message, /ERR_UPSTREAM_PAYLOAD_TOO_LARGE/);
  assert.equal(cancelCalled, true);

  // 2. Web ReadableStream (getReader without Symbol.asyncIterator) overflow stops reading immediately
  const brokerStream = new CredentialBroker({
    allowedDomains: ['api.example.com'],
    lookupFn: async () => [{ address: '93.184.216.34' }],
  });
  brokerStream.setDomainZdr('api.example.com', true);
  brokerStream.registerSecret({
    envName: 'TEST_KEY',
    secretValue: 'sk-test-secret-value-654321',
    targetDomain: 'api.example.com',
    zdrCompliant: true,
  });
  const leaseStream = brokerStream.issueChildLeaseEnv({}, { runId: 'r-stream' }).TEST_KEY;
  let pulls = 0;
  let streamCancelled = false;
  const streamPort = await brokerStream.startEgressProxy({
    forwardUpstream: true,
    timeoutMs: 2000,
    upstreamFetch: async () => ({
      status: 200,
      headers: { get: () => 'application/octet-stream' },
      body: {
        getReader() {
          return {
            async read() {
              pulls += 1;
              if (pulls > 10) return { done: true, value: undefined };
              return { done: false, value: new Uint8Array(1024 * 1024) };
            },
            async cancel() { streamCancelled = true; },
          };
        },
      },
    }),
  });
  t.after(() => brokerStream.stopEgressProxy());

  const resStream = await fetch(`http://127.0.0.1:${streamPort}/`, {
    method: 'POST',
    headers: {
      'x-df-proxy-auth': brokerStream.getProxyAuthToken(),
      'x-df-target-url': 'https://api.example.com/v1/stream',
      'x-df-lease': leaseStream,
      'x-df-run-id': 'r-stream',
      'x-df-data-class': 'PUBLIC',
      'x-df-channel': 'API',
    },
    body: '{}',
  });
  assert.equal(resStream.status, 502);
  const bodyStream = await resStream.json();
  assert.match(bodyStream.message, /ERR_UPSTREAM_PAYLOAD_TOO_LARGE/);
  assert.equal(streamCancelled, true);
  assert.equal(pulls, 6, 'stream reader must stop on the first chunk exceeding 5 MiB');

  // 3. Pinned HTTP transport enforces wall-clock deadline against trickling upstream
  const trickleServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('a');
    const iv = setInterval(() => {
      if (!res.destroyed) res.write('b');
      else clearInterval(iv);
    }, 80);
    res.on('close', () => clearInterval(iv));
  });
  await new Promise((resolve) => trickleServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => trickleServer.close(resolve)));

  const tricklePort = trickleServer.address().port;
  const deadlineBroker = new CredentialBroker({
    dnsLookup: async () => [{ address: '127.0.0.1' }],
    domainZdrMap: { 'trickle.test': true },
  });
  deadlineBroker.allowLocalhostForTests = true;
  // Bypass SSRF check solely for local loopback test via evaluateAndPrepareEgress stub
  deadlineBroker.evaluateAndPrepareEgress = async () => ({
    allowed: true,
    pinnedIps: ['127.0.0.1'],
    injectedAuthHeader: '',
  });
  const dlPort = await deadlineBroker.startEgressProxy({ forwardUpstream: true, timeoutMs: 250 });
  t.after(() => deadlineBroker.stopEgressProxy());

  const t0 = Date.now();
  const resDl = await fetch(`http://127.0.0.1:${dlPort}/`, {
    method: 'POST',
    headers: {
      'x-df-proxy-auth': deadlineBroker.getProxyAuthToken(),
      'x-df-target-url': `http://127.0.0.1:${tricklePort}/slow`,
    },
    body: '',
  });
  const elapsed = Date.now() - t0;
  assert.equal(resDl.status, 502);
  const bodyDl = await resDl.json();
  assert.match(bodyDl.message, /UPSTREAM_TIMEOUT/);
  assert.ok(elapsed < 1500, `deadline should abort quickly, elapsed=${elapsed}ms`);
});

test('T-605 R-06/R-07: BugOutbox normalizes UUID case across CRUD and hardens NTFS DACL on Windows', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t605-vault-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'bugs.json');
  const outbox = new BugOutbox({ persistFile: file, lockTimeoutMs: 5000 });
  const upperId = '11111111-2222-3333-4444-55555555555A';
  const created = outbox.createBug({ id: upperId, severity: 'P1', title: 'case test' });
  assert.equal(created.id, upperId.toLowerCase());

  const fetchedUpper = outbox.getBug(upperId);
  assert.ok(fetchedUpper, 'getBug must find bug by uppercase UUID');
  assert.equal(fetchedUpper.id, upperId.toLowerCase());

  const triaged = outbox.transitionBug(upperId, 'TRIAGED');
  assert.equal(triaged.status, 'TRIAGED');
  assert.equal(outbox.getBug(upperId.toLowerCase()).status, 'TRIAGED');
  assert.equal(outbox.getBug('not-a-uuid'), undefined);

  if (process.platform === 'win32') {
    const dacl = inspectNtfsDaclSync(file);
    assert.equal(dacl.ok, true);
    assert.equal(dacl.inheritedCount, 0, `persisted BugOutbox file must have 0 inherited ACEs: ${dacl.raw}`);

    const { execFileSync } = await import('node:child_process');
    const gitUsrBin = 'C:\\Program Files\\Git\\usr\\bin';
    const env = { ...process.env, PATH: `${gitUsrBin};${process.env.PATH || ''}` };
    const aclModUrl = new URL('../src/runtime/ntfs-acl.mjs', import.meta.url).href;
    const probe = [
      `import { hardenNtfsDaclSync } from ${JSON.stringify(aclModUrl)};`,
      `const r = hardenNtfsDaclSync(${JSON.stringify(file)});`,
      'if (!r.ok) process.exit(2);',
    ].join(' ');
    execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env, windowsHide: true, stdio: 'pipe' });
  }
});
