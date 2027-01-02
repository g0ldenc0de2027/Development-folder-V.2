import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildGenAiOtelSpan, buildUsageReceiptV2 } from '../src/core/usage-receipts.mjs';
import { runFleetPrompt } from '../src/core/fleet-prompt-runner.mjs';
import { readModelOnlyTools } from '../src/server/mcp-server.mjs';
import { createUiDebounce } from '../src/ui/app-helpers.mjs';

test('T-620: buildGenAiOtelSpan emits OTel GenAI Semantic Conventions and runFleetPrompt attaches usageReceipt + otelSpan', async () => {
  const receipt = buildUsageReceiptV2({
    providerId: 'openai',
    sessionId: 'sess-t620',
    worktreeKey: 'T-620',
    tokens: { input: 120, output: 45, cacheRead: 30, total: 195 },
    costUsd: 0.0042,
    windowStartUtc: '2027-01-02T09:00:00.000Z',
    windowEndUtc: '2027-01-02T09:00:02.000Z',
  });
  const span = buildGenAiOtelSpan(receipt, {
    operationName: 'chat',
    model: 'gpt-6.3-astra',
    provenance: 'live_cli',
    latencyMs: 250,
  });
  assert.equal(span.kind, 'CLIENT');
  assert.equal(span.durationMs, 250);
  assert.equal(span.attributes['gen_ai.system'], 'openai');
  assert.equal(span.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(span.attributes['gen_ai.request.model'], 'gpt-6.3-astra');
  assert.equal(span.attributes['gen_ai.usage.input_tokens'], 120);
  assert.equal(span.attributes['gen_ai.usage.output_tokens'], 45);
  assert.equal(span.attributes['gen_ai.usage.cache_read_input_tokens'], 30);
  assert.equal(span.attributes['gen_ai.usage.total_tokens'], 195);
  assert.equal(span.attributes['df.cost_usd'], 0.0042);
  assert.equal(span.attributes['df.provenance'], 'live_cli');
  assert.equal(span.attributes['df.receipt_id'], receipt.receiptId);

  const res = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'ping',
    model: 'gpt-6.3-astra',
    budgetGate: { allowed: true, tier: 'OK', spentUsd: 0, budgetLimitUsd: 0 },
    bypassCircuitBreaker: true,
    cliExecutor: async () => ({
      ok: true,
      stdout: JSON.stringify({ text: 'pong', tokens: { total: 42 }, cost: 0.001 }),
    }),
  });
  assert.equal(res.ok, true);
  assert.match(res.usageReceipt?.receiptId || '', /^v2\.[a-f0-9]{64}$/);
  assert.equal(res.otelSpan?.attributes?.['gen_ai.request.model'], 'gpt-6.3-astra');
  assert.equal(res.otelSpan?.attributes?.['gen_ai.usage.total_tokens'], 42);
  assert.equal(res.otelSpan?.attributes?.['df.provenance'], 'live_cli');
});

test('T-620: readModelOnlyTools loads capabilities.json modelOnlyTools and fails safe when missing', async () => {
  const modelOnly = readModelOnlyTools();
  assert.ok(modelOnly.has('app_estimate_project_effort'));
  assert.ok(modelOnly.has('app_release_passport_action'));
  assert.ok(modelOnly.has('df_import_radarscout_blueprint'));

  const missing = readModelOnlyTools(path.join(os.tmpdir(), `df-missing-caps-${Date.now()}.json`));
  assert.equal(missing.size, 0);

  const mcpSrc = await fs.readFile(path.resolve(import.meta.dirname, '..', 'src', 'server', 'mcp-server.mjs'), 'utf8');
  assert.ok(mcpSrc.includes("DF_MCP_RETAIN_EVIDENCE !== '0'"));
});

test('T-620: createUiDebounce coalesces rapid calls and supports cancel', async () => {
  const calls = [];
  const fn = createUiDebounce((v) => calls.push(v), 25);
  fn('a');
  fn('ab');
  fn('abc');
  assert.deepEqual(calls, []);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls, ['abc']);

  fn('x');
  fn.cancel();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(calls, ['abc']);
});
