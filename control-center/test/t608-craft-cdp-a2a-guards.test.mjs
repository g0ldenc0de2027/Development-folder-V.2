import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MAX_A2A_HOPS,
  evaluateA2aHopGuard,
  extractFleetReplyText,
  runFleetPrompt,
} from '../src/core/fleet-prompt-runner.mjs';
import {
  evaluateAgentsMdSizeGuard,
  MAX_AGENTS_MD_BYTES,
} from '../src/modules/spec-gate-security.mjs';
import {
  readInitialRouteFromLocation,
  renderBootError,
  renderBootLoading,
  syncTabToLocationHash,
} from '../src/ui/app-helpers.mjs';
import {
  discoverLocalCdpBrowser,
  runCdpVisualGate,
} from '../design-system/cdp-visual-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT || path.resolve(CC_ROOT, '..');

test('T-608: evaluateA2aHopGuard enforces max_hops=4 and halts runaway loops with P0', async () => {
  assert.equal(DEFAULT_MAX_A2A_HOPS, 4);
  for (let hop = 0; hop < 4; hop += 1) {
    const ok = evaluateA2aHopGuard({ hopCount: hop });
    assert.equal(ok.ok, true);
    assert.equal(ok.nextHopCount, hop + 1);
    assert.equal(ok.maxHops, 4);
  }
  const halted = evaluateA2aHopGuard({ hopCount: 4 });
  assert.equal(halted.ok, false);
  assert.equal(halted.errorCode, 'A2A_LOOP_HALTED');
  assert.equal(halted.severity, 'P0');

  const neg = evaluateA2aHopGuard({ hopCount: -1 });
  assert.equal(neg.ok, false);
  assert.equal(neg.errorCode, 'A2A_INVALID_HOP_COUNT');

  const nan = evaluateA2aHopGuard({ hopCount: Number.NaN });
  assert.equal(nan.ok, false);
  assert.equal(nan.errorCode, 'A2A_INVALID_HOP_COUNT');

  let called = false;
  const runRes = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'ping',
    hopCount: 4,
    bypassCircuitBreaker: true,
    cliExecutor: async () => {
      called = true;
      return { ok: true, stdout: '{"result":"should not run"}', stderr: '', exitCode: 0 };
    },
  });
  assert.equal(called, false);
  assert.equal(runRes.ok, false);
  assert.equal(runRes.errorCode, 'A2A_LOOP_HALTED');
  assert.equal(runRes.severity, 'P0');
});

test('T-608: extractFleetReplyText and runFleetPrompt reject exit-0 JSON/NDJSON soft errors', async () => {
  const cases = [
    ['{"status":"error","error":"quota exceeded"}', 'STATUS_ERROR'],
    ['{"is_error":true,"result":"tool denied"}', 'SOFT_ERROR'],
    ['{"ok":false,"error":{"code":"RATE_LIMIT","message":"429 too many requests"}}', 'RATE_LIMIT'],
    ['{"type":"text","ok":false,"part":{"text":"partial"}}', 'SOFT_ERROR'],
    ['{"error":{"code":"Bearer abcdefghijklmnopqrstuvwxyz","message":"failed"}}', 'SOFT_ERROR'],
    ['{"type":"text","part":{"text":"partial"}}\n{"type":"error","message":"blocked by policy"}', 'EVENT_ERROR'],
    ['{"type":"text","part":{"text":"partial"}}\n{"type":"result","is_error":true,"errors":["quota"]}', 'SOFT_ERROR'],
    ['{"type":"text","part":{"text":"partial"}}\n{"status":"failed","error":"quota"}', 'STATUS_FAILED'],
    ['{"type":"text","part":{"text":"Partial response"}}\n{"ok":false,"error":"Authentication failed"}', 'SOFT_ERROR'],
  ];

  for (const [raw, expectedCode] of cases) {
    const ext = extractFleetReplyText(raw);
    assert.ok(ext.softError.length > 0, `expected softError for ${raw}`);
    assert.equal(ext.softErrorCode, expectedCode);

    const failures = [];
    const breaker = {
      canExecute: () => ({ allowed: true, generation: 1 }),
      recordFailure: (provider, info) => {
        failures.push({ provider, info });
        return { classification: { kind: 'TRANSIENT' }, tripped: false };
      },
      recordSuccess: () => {
        throw new Error('recordSuccess must not be called on soft error');
      },
    };
    const res = await runFleetPrompt({
      providerId: 'workbuddy',
      prompt: 'test soft error',
      circuitBreaker: breaker,
      cliExecutor: async () => ({ ok: true, stdout: raw, stderr: '', exitCode: 0 }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'CLI_SOFT_ERROR');
    assert.equal(res.softErrorCode, expectedCode);
    assert.equal(failures.length, 1);
  }

  const goodSingle = extractFleetReplyText('{"result":"hello ok","usage":{"total_tokens":12}}');
  assert.equal(goodSingle.softError, '');
  assert.equal(goodSingle.text, 'hello ok');
  assert.equal(goodSingle.tokensUsed, 12);

  const goodNdjson = extractFleetReplyText('{"type":"text","part":{"text":"ok"}}\n{"type":"step_finish","tokens":{"total":5}}');
  assert.equal(goodNdjson.softError, '');
  assert.equal(goodNdjson.text, 'ok');
  assert.equal(goodNdjson.tokensUsed, 5);

  // Intermediate tool_result retry and empty error object must NOT false-positive
  const recoveredNdjson = extractFleetReplyText('{"type":"tool_result","ok":false}\n{"type":"result","result":"recovered"}');
  assert.equal(recoveredNdjson.softError, '');
  assert.equal(recoveredNdjson.text, 'recovered');

  const emptyErrorObj = extractFleetReplyText('{"ok":true,"result":"done","error":{}}');
  assert.equal(emptyErrorObj.softError, '');
  assert.equal(emptyErrorObj.text, 'done');

  // Verify secret token never leaks via softErrorCode
  const secretCode = extractFleetReplyText('{"error":{"code":"Bearer abcdefghijklmnopqrstuvwxyz","message":"failed"}}');
  assert.equal(secretCode.softErrorCode, 'SOFT_ERROR');
  assert.equal(secretCode.softErrorCode.includes('abcdefghijklmnopqrstuvwxyz'), false);

  // Verify terminal result without string result surfaces errors[]
  const resultNoStr = extractFleetReplyText('{"type":"text","part":{"text":"partial"}}\n{"type":"result","is_error":true,"errors":["quota"]}');
  assert.equal(resultNoStr.softError, 'quota');

  // Verify ai-dialog persists hop_count and next_hop_count on reply card
  const { createAiDialogModule } = await import('../src/modules/ai-dialog.mjs');
  const tmpDialogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t608-dialog-'));
  try {
    const dialogMod = createAiDialogModule();
    const sendTool = dialogMod.tools.find((t) => t.name === 'app_ai_dialog_action');
    const dialogRes = await sendTool.handler(
      {
        action: 'send_message',
        author: 'Lead',
        providerId: 'codex',
        modelId: 'gpt-6.3-astra',
        text: 'hop test',
        projectPath: tmpDialogDir,
        projectName: 't608-hop',
        hopCount: 2,
      },
      {
        roots: { dataDir: tmpDialogDir, v2Root: tmpDialogDir },
        store: {
          getConfig: () => ({}),
          appendOperatorAudit: async () => {},
        },
        cliExecutor: async () => ({ ok: true, stdout: '{"result":"ok"}', stderr: '', exitCode: 0 }),
      },
    );
    assert.equal(dialogRes.ok, true);
    assert.equal(dialogRes.reply?.role_details?.developer?.hop_count, 2);
    assert.equal(dialogRes.reply?.role_details?.developer?.next_hop_count, 3);
  } finally {
    fs.rmSync(tmpDialogDir, { recursive: true, force: true });
  }
});

test('T-608: evaluateAgentsMdSizeGuard enforces 24000-byte context budget', () => {
  assert.equal(MAX_AGENTS_MD_BYTES, 24000);
  const realCheck = evaluateAgentsMdSizeGuard(REPO_ROOT);
  if (fs.existsSync(path.join(REPO_ROOT, 'AGENTS.md'))) {
    assert.equal(realCheck.exists, true);
    assert.equal(realCheck.ok, true);
    assert.equal(realCheck.code, 'OK');
    assert.ok(realCheck.bytes > 0 && realCheck.bytes <= 24000);
  } else {
    assert.equal(realCheck.exists, false);
    assert.equal(realCheck.ok, true);
    assert.equal(realCheck.code, 'AGENTS_MD_NOT_PRESENT');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t608-agents-'));
  try {
    const missing = evaluateAgentsMdSizeGuard(tmpDir);
    assert.equal(missing.ok, true);
    assert.equal(missing.exists, false);
    assert.equal(missing.code, 'AGENTS_MD_NOT_PRESENT');

    fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), 'a'.repeat(24001), 'utf8');
    const tooBig = evaluateAgentsMdSizeGuard(tmpDir);
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.exists, true);
    assert.equal(tooBig.bytes, 24001);
    assert.equal(tooBig.code, 'AGENTS_MD_SIZE_BUDGET_EXCEEDED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-608: deep-link helpers parse valid tabs safely and ignore invalid or restricted hosts', () => {
  const valid = new Set(['mission-control', 'improvement-journal', 'fleet-models']);
  const isValid = (id) => valid.has(id);

  assert.deepEqual(
    readInitialRouteFromLocation({ search: '?tab=improvement-journal', hash: '' }, isValid),
    { tab: 'improvement-journal', mode: '' },
  );
  assert.deepEqual(
    readInitialRouteFromLocation({ search: '?tab=mission-control', hash: '#tab=fleet-models&mode=minimal' }, isValid),
    { tab: 'fleet-models', mode: 'minimal' },
  );
  assert.deepEqual(
    readInitialRouteFromLocation({ search: '?tab=javascript:alert(1)', hash: '#tab=../etc/passwd' }, isValid),
    { tab: '', mode: '' },
  );
  assert.deepEqual(
    readInitialRouteFromLocation({ search: '?tab=unknown-tab', hash: '' }, isValid),
    { tab: '', mode: '' },
  );
  assert.deepEqual(readInitialRouteFromLocation(null, isValid), { tab: '', mode: '' });

  const calls = [];
  const winOk = {
    location: { protocol: 'http:', pathname: '/', search: '?x=1', hash: '' },
    history: { replaceState: (_s, _t, url) => calls.push(url) },
  };
  assert.equal(syncTabToLocationHash('fleet-models', winOk), true);
  assert.deepEqual(calls, ['/?x=1#tab=fleet-models']);

  assert.equal(syncTabToLocationHash('bad/tab', winOk), false);
  assert.equal(syncTabToLocationHash('fleet-models', {
    location: { protocol: 'about:', pathname: 'srcdoc', search: '', hash: '' },
    history: { replaceState: () => { throw new Error('blocked'); } },
  }), false);
  assert.equal(syncTabToLocationHash('fleet-models', {
    location: { protocol: 'http:', pathname: '/', search: '', hash: '' },
    history: { replaceState: () => { throw new Error('SecurityError'); } },
  }), false);
});

test('T-608: boot and error shells provide semantic h1 and 44px mobile touch targets', () => {
  const appTpl = fs.readFileSync(path.join(CC_ROOT, 'src/ui/template.html'), 'utf8');
  const twTpl = fs.readFileSync(path.join(CC_ROOT, 'src/ui/token-watch-template.html'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(CC_ROOT, 'src/ui/styles.css'), 'utf8');
  const twCss = fs.readFileSync(path.join(CC_ROOT, 'src/ui/token-watch.css'), 'utf8');

  assert.match(appTpl, /<h1 class="df-boot-title">/);
  assert.match(twTpl, /<h1 class="tw-boot-title">/);
  assert.match(renderBootError('boom'), /<h1 class="df-boot-title">/);
  assert.match(renderBootLoading(), /<h1 class="df-boot-title">/);
  assert.match(stylesCss, /@media\s*\(max-width:\s*480px\)\s*\{[^}]*\.df-boot-card\s+\.btn[^}]*min-block-size:\s*44px/);
  assert.match(twCss, /@media\s*\(max-width:\s*480px\)\s*\{[^}]*\.tw-btn[\s\S]*?min-block-size:\s*44px/);
});

test('T-608: live Chrome CDP visual gate passes on dist/app.html and dist/token-watch.html', async () => {
  const browser = discoverLocalCdpBrowser();
  const appPath = path.join(CC_ROOT, 'dist/app.html');
  const twPath = path.join(CC_ROOT, 'dist/token-watch.html');
  if (browser.found && fs.existsSync(appPath) && fs.existsSync(twPath)) {
    for (const [label, htmlPath, waitForSelector] of [
      ['app.html', appPath, 'button[data-action="retry-dashboard"]'],
      ['token-watch.html', twPath, 'button[data-action="tw-refresh"]'],
    ]) {
      const html = fs.readFileSync(htmlPath, 'utf8');
      const report = await runCdpVisualGate({
        html,
        allowScripts: true,
        waitForSelector,
        matrixMode: 'quick',
        surfaceMode: 'operate',
        modality: 'web-app',
        timeoutMs: 25000,
      });
      assert.equal(report.ok, true, `${label} CDP gate failed: ${JSON.stringify(report.blockers)}`);
      assert.equal(report.blockersCount, 0, `${label} had blockers: ${JSON.stringify(report.blockers)}`);
    }
  } else {
    const fallback = await runCdpVisualGate({
      html: '<!doctype html><html lang="ru"><body><h1>T-608</h1></body></html>',
      browserPath: path.join(os.tmpdir(), 'df-t608-no-chrome'),
    });
    assert.equal(fallback.ok, false);
    assert.equal(fallback.status, 'NOT_COVERED');
    assert.equal(fallback.reason, 'CDP_BROWSER_NOT_FOUND');
  }
});

test('T-615 IMM-08: t608 invokes app_ai_dialog_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const { createAiDialogModule } = await import('../src/modules/ai-dialog.mjs');
  const reg = new ModuleRegistry([createAiDialogModule()]);
  const cryptoMod = await import('node:crypto');
  const token = cryptoMod.randomBytes(16).toString('hex');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-imm08-t608-'));
  try {
    const res = await reg.invokeTool(
      'app_ai_dialog_action',
      { action: 'list_threads', _appToken: token },
      { roots: { dataDir: dir, v2Root: dir }, sessionToken: token },
    );
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_ai_dialog_action', { action: 'list_threads', __bogusKey: 1, _appToken: token }, { roots: { dataDir: dir, v2Root: dir }, sessionToken: token }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
