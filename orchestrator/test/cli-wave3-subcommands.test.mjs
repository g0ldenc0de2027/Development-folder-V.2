import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCli } from '../src/cli.mjs';
import {
  runAdaptersCommandAsync,
  runMergeTrainCommandAsync,
  runTelemetryAuditCommandAsync,
} from '../src/runtime/cli-subcommands-extra.mjs';
import {
  SEVEN_CORRELATION_FIELDS,
  buildSanitizedGenAiSpan,
  exportOtelSpan,
} from '../src/telemetry/otel-exporter.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('T-546: Wave 3 read-only CLI commands (adapters, context-map, merge-train, telemetry-audit) return ok', () => {
  const ad = runCli(['adapters', '--json']);
  assert.equal(ad.exitCode, 0);
  assert.equal(ad.data.command, 'adapters');
  assert.equal(ad.data.ok, true);
  assert.equal(ad.data.channelsCount, 9);
  assert.equal(ad.data.ssrfBlocksMetadata, true);
  assert.equal(ad.data.a2aReady, true);
  assert.equal(ad.data.confirmationPolicySample.decision, 'CONFIRM');
  assert.equal(ad.data.confirmationPolicySample.reason, 'HIGH_RISK_ACTION');

  const cm = runCli(['context-map', '--json']);
  assert.equal(cm.exitCode, 0);
  assert.equal(cm.data.command, 'context-map');
  assert.equal(cm.data.ok, true);
  assert.equal(cm.data.contractsLockValid, true);

  const mt = runCli(['merge-train', '--json']);
  assert.equal(mt.exitCode, 0);
  assert.equal(mt.data.command, 'merge-train');
  assert.equal(mt.data.ok, true);
  assert.equal(mt.data.trailerRoundtripOk, true);
  assert.equal(mt.data.defaultBatchRunnerReady, true);

  const ta = runCli(['telemetry-audit', '--json']);
  assert.equal(ta.exitCode, 0);
  assert.equal(ta.data.command, 'telemetry-audit');
  assert.equal(ta.data.ok, true);
  assert.equal(ta.data.correlationFieldsCount, 7);
  assert.equal(ta.data.otelHttpExporterReady, false);
  assert.equal(ta.data.otelProbeMode, 'requires_async');
});

test('T-614: async CLI probes genuinely await conformance, merge-train, and OTel skip path', async () => {
  const ad = await runAdaptersCommandAsync();
  assert.equal(ad.ok, true);
  assert.equal(ad.conformanceProbeMode, 'live_awaited');
  assert.equal(ad.conformanceFailClosedOk, true);
  assert.equal(ad.conformanceRunnerReady, true);

  const mt = await runMergeTrainCommandAsync();
  assert.equal(mt.ok, true);
  assert.equal(mt.bisectProbeMode, 'live_awaited');
  assert.equal(mt.bisectTrainReady, true);

  const ta = await runTelemetryAuditCommandAsync();
  assert.equal(ta.ok, true);
  assert.equal(ta.otelProbeMode, 'live_awaited');
  assert.equal(ta.otelHttpExporterReady, true);
});

test('T-555: exportOtelSpan skips unconfigured, posts sanitized OTLP JSON to loopback HTTP server, and reports HTTP 500 honestly', async (t) => {
  const fakeKey = ['sk', '1234567890abcdefghijklmnop'].join('-');
  const correlation = Object.fromEntries(SEVEN_CORRELATION_FIELDS.map((k) => [k, 't555']));
  const span = buildSanitizedGenAiSpan({
    name: 'gen_ai.test',
    correlation,
    attributes: { 'gen_ai.system': fakeKey, 'gen_ai.request.model': 'm1' },
  });

  const skipped = await exportOtelSpan({ span, endpoint: '' });
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);

  const badProto = await exportOtelSpan({ span, endpoint: 'ftp://example.com' });
  assert.equal(badProto.ok, false);
  assert.equal(badProto.reason, 'OTEL_INVALID_ENDPOINT');

  let receivedPath = '';
  let receivedBody = '';
  let mode = 200;
  const server = http.createServer(async (req, res) => {
    receivedPath = req.url || '';
    const chunks = [];
    for await (const c of req) chunks.push(c);
    receivedBody = Buffer.concat(chunks).toString('utf8');
    res.writeHead(mode, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const ok = await exportOtelSpan({ span, endpoint: `http://127.0.0.1:${port}` });
  assert.equal(ok.ok, true);
  assert.equal(ok.exported, true);
  assert.equal(receivedPath, '/v1/traces');
  assert.equal(receivedBody.includes(fakeKey), false);
  assert.ok(JSON.parse(receivedBody).resourceSpans[0].scopeSpans[0].spans[0].name === 'gen_ai.test');

  mode = 500;
  const fail = await exportOtelSpan({ span, endpoint: `http://127.0.0.1:${port}` });
  assert.equal(fail.ok, false);
  assert.equal(fail.status, 500);
});

test('T-602: cli-subcommands-extra.mjs contains zero typeof === function readiness checks', async () => {
  const src = await fs.readFile(path.resolve(HERE, '../src/runtime/cli-subcommands-extra.mjs'), 'utf8');
  assert.equal(/typeof\s+[A-Za-z0-9_$.]+\s*===\s*['"]function['"]/.test(src), false);
});
