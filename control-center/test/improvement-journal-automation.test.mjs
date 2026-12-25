import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const CC_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');
const CLI_PATH = path.join(CC_ROOT, 'scripts', 'improvement-journal-cli.mjs');

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t540-ij-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function runCli(args, { input = '', env = {} } = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: CC_ROOT,
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
    env: {
      ...process.env,
      DF_CONTROL_V2_ROOT: REPO_ROOT,
      DF_CONTROL_KB_ROOT: '',
      ...env,
    },
  });
}

test('T-540 CLI record-fast-fix, redaction, import-audit (b64/stdin/file), record-gate-failure, and nightly-audit', async () => {
  await withTempDir(async (tmp) => {
    const titleB64 = Buffer.from('Локальный фикс: валидация пустого заголовка', 'utf8').toString('base64');
    const descB64 = Buffer.from('Исправлена проверка границ в модуле импорта', 'utf8').toString('base64');

    const fastFix = runCli([
      'record-fast-fix',
      '--data-dir', tmp,
      '--title-b64', titleB64,
      '--description-b64', descB64,
      '--category', 'bug',
      '--severity', 'P2',
      '--file-paths', 'control-center/src/a.mjs,control-center/src/b.mjs',
      '--guard-test', `test/a.test.mjs ${['sk', 'guardsecret1234567890'].join('-')}`,
      '--before-metric', ['ghp', '1234567890123456789012345'].join('_'),
      '--after-metric', '0 errors',
      '--vendor', 'google',
      '--model', 'gemini-helium',
    ]);
    assert.equal(fastFix.status, 0, fastFix.stderr);
    const ffJson = JSON.parse(fastFix.stdout.trim());
    assert.equal(ffJson.ok, true);
    assert.equal(ffJson.created, true);
    assert.equal(ffJson.item.track, 'fast_fix');
    assert.equal(ffJson.item.status, 'auto_fixed');
    assert.equal(ffJson.item.title, 'Локальный фикс: валидация пустого заголовка');
    // P2 #9: non-title fields must be redacted too
    assert.equal(ffJson.item.guardTest.includes(['sk', 'guardsecret'].join('-')), false);
    assert.equal(ffJson.item.beforeMetric.includes(['ghp', '12345'].join('_')), false);

    // Import cross-review findings via stdin (Markdown list)
    const auditMd = [
      '- [P1] [security] Unchecked path in handler (`src/core/foo.mjs`)',
      '- [P2] [tests] Missing edge-case test for empty payload',
    ].join('\n');
    const imp1 = runCli([
      'import-audit',
      '--data-dir', tmp,
      '--vendor', 'tencent',
      '--model', 'hy4.1-flash',
      '--stdin',
    ], { input: auditMd });
    assert.equal(imp1.status, 0, imp1.stderr);
    const imp1Json = JSON.parse(imp1.stdout.trim());
    assert.equal(imp1Json.ok, true);
    assert.equal(imp1Json.createdCount, 2);

    // Re-import via --payload-file (bounded read)
    const payloadFile = path.join(tmp, 'audit.json');
    await fs.writeFile(payloadFile, JSON.stringify([
      { severity: 'P1', category: 'security', title: 'Unchecked path in handler (src/core/foo.mjs)', description: 'Repeated finding' },
    ]), 'utf8');
    const impFile = runCli(['import-audit', '--data-dir', tmp, '--vendor', 'openai', '--model', 'gpt-6.3-astra', '--payload-file', payloadFile]);
    assert.equal(impFile.status, 0, impFile.stderr);
    const impFileJson = JSON.parse(impFile.stdout.trim());
    assert.equal(impFileJson.ok, true);
    assert.ok(impFileJson.importedCount >= 1);

    // Oversized payload-file rejected cleanly
    const hugeFile = path.join(tmp, 'huge.json');
    await fs.writeFile(hugeFile, 'x'.repeat(132 * 1024), 'utf8');
    const impHuge = runCli(['import-audit', '--data-dir', tmp, '--payload-file', hugeFile]);
    assert.notEqual(impHuge.status, 0);
    assert.ok(impHuge.stderr.includes('JOURNAL_PAYLOAD_TOO_LARGE'));

    // Record CI gate failure with secret that must be redacted
    const gateRes = runCli([
      'record-gate-failure',
      '--data-dir', tmp,
      '--gate', 'quality-gate',
      '--message-b64', Buffer.from(`QUALITY-GATE=FAIL: token ${['sk', 'supersecret123456789012'].join('-')} rejected`, 'utf8').toString('base64'),
    ]);
    assert.equal(gateRes.status, 0, gateRes.stderr);
    const gateJson = JSON.parse(gateRes.stdout.trim());
    assert.equal(gateJson.ok, true);
    assert.equal(gateJson.item.sourceKind, 'ci_gate');
    assert.equal(gateJson.item.title.includes('sk-supersecret'), false);
    assert.equal(gateJson.item.description.includes('sk-supersecret'), false);

    // Nightly audit with max-items=0 (no external AI calls in unit test)
    const nightly = runCli(['nightly-audit', '--data-dir', tmp, '--max-items', '0']);
    assert.equal(nightly.status, 0, nightly.stderr);
    const nightlyJson = JSON.parse(nightly.stdout.trim());
    assert.equal(nightlyJson.ok, true);
    assert.equal(nightlyJson.inspection.inspectedCount, 0);
    assert.equal(nightlyJson.inspection.unavailableCount, 0);
    assert.ok(nightlyJson.stats.total >= 3);

    // Symlink dataDir rejected explicitly (P1 #5)
    const linkDir = path.join(tmp, 'sym-data');
    let linked = false;
    try {
      fsSync.symlinkSync(tmp, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(err?.code)) throw err;
    }
    if (linked) {
      const symRes = runCli(['stats', '--data-dir', linkDir]);
      assert.notEqual(symRes.status, 0);
      assert.ok(symRes.stderr.includes('JOURNAL_DATA_DIR_SYMLINK_BLOCKED'));
    }
  });
});

test('T-540 hook-post-tool obeys strict protojson contract, handles structured errors & oversized stdin, and rate-limits repeats', async () => {
  await withTempDir(async (tmp) => {
    const invokeHook = (stdinPayload) => runCli(['hook-post-tool', '--data-dir', tmp], { input: stdinPayload });

    // 1. Malformed stdin -> fail-open with {}
    const malformed = invokeHook('{broken json');
    assert.equal(malformed.status, 0);
    assert.equal(malformed.stdout.trim(), '{}');

    // 2. Oversized stdin (>256KB) -> drained safely, fail-open with {}
    const oversized = invokeHook('x'.repeat(270 * 1024));
    assert.equal(oversized.status, 0);
    assert.equal(oversized.stdout.trim(), '{}');

    // 3. Passing run_command -> ignored
    const passing = invokeHook(JSON.stringify({
      toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
    }));
    assert.equal(passing.status, 0);
    assert.equal(passing.stdout.trim(), '{}');

    // 4. Failing unrelated command -> ignored
    const unrelated = invokeHook(JSON.stringify({
      toolCall: { name: 'run_command', args: { CommandLine: 'git status' } },
      error: 'exit status 1',
    }));
    assert.equal(unrelated.status, 0);
    assert.equal(unrelated.stdout.trim(), '{}');

    const statsRes = JSON.parse(runCli(['stats', '--data-dir', tmp]).stdout.trim());
    assert.equal(statsRes.stats.total, 0);

    // 5. Failing npm test -> captured as ci_gate
    const failPayload = JSON.stringify({
      toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
      error: 'exit status 1: assertion failed in foo.test.mjs',
    });
    const captured = invokeHook(failPayload);
    assert.equal(captured.status, 0);
    assert.equal(captured.stdout.trim(), '{}');

    // 6. Immediate duplicate within 30s -> rate-limited
    const dup = invokeHook(failPayload);
    assert.equal(dup.status, 0);
    assert.equal(dup.stdout.trim(), '{}');

    // 7. Different command with structured object error -> captured separately (P1 #6, P2 #8)
    const structured = invokeHook(JSON.stringify({
      tool_name: 'run_command',
      tool_input: { command: 'node scripts/verify-no-shelfware.mjs' },
      tool_response: { error: { message: 'NO-SHELFWARE=FAIL orphan module' } },
    }));
    assert.equal(structured.status, 0);
    assert.equal(structured.stdout.trim(), '{}');

    // 8. T-556: expanded GATE_CMD_RE captures df gate, verify-*, and ds:generate failures
    for (const [command, error] of [
      ['pwsh -NoProfile -File scripts/df.ps1 gate -Quick', 'DF_GATE=FAIL quality gate blocked'],
      ['node scripts/verify-memory-kb-hygiene.mjs --hygiene', 'HYGIENE=FAIL catalog missing'],
      ['npm run ds:generate', 'DS_GENERATE=FAIL token contrast drift'],
    ]) {
      const gateFailure = invokeHook(JSON.stringify({
        toolCall: { name: 'run_command', args: { CommandLine: command } },
        error,
      }));
      assert.equal(gateFailure.status, 0, command);
      assert.equal(gateFailure.stdout.trim(), '{}', command);
    }

    // 9. T-548: transient canceled runs must be ignored cleanly
    for (const msg of ['context canceled', 'Tool execution was canceled']) {
      const canceled = invokeHook(JSON.stringify({
        toolCall: { name: 'run_command', args: { CommandLine: 'pwsh -File scripts/quality-gate.ps1' } },
        error: msg,
      }));
      assert.equal(canceled.status, 0);
      assert.equal(canceled.stdout.trim(), '{}');
    }

    const listRes = JSON.parse(runCli(['list', '--data-dir', tmp]).stdout.trim());
    assert.equal(listRes.items.length, 5);
    assert.ok(listRes.items.every((i) => i.sourceKind === 'ci_gate'));
  });
});

test('T-540 packaging contract: hooks.json, rules/AGENTS.md, and installer $itemsToCopy', async () => {
  const hooks = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'hooks.json'), 'utf8'));
  const postTool = hooks?.['df-improvement-journal-capture']?.PostToolUse;
  assert.ok(Array.isArray(postTool) && postTool.length === 1);
  assert.equal(postTool[0].matcher, 'run_command');
  assert.ok(String(postTool[0].hooks?.[0]?.command || '').includes('improvement-journal-cli.mjs hook-post-tool'));
  assert.ok(Number(postTool[0].hooks?.[0]?.timeout) >= 30);

  const rules = await fs.readFile(path.join(CC_ROOT, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(rules.includes('record_fast_fix'));
  assert.ok(rules.includes('import_audit_findings'));
  assert.ok(rules.includes('$env:PLUGIN_ROOT'));

  const installer = await fs.readFile(path.join(REPO_ROOT, 'scripts', 'install-control-center.ps1'), 'utf8');
  const blockMatch = installer.match(/\$itemsToCopy\s*=\s*@\(([\s\S]*?)\)/);
  assert.ok(blockMatch, '$itemsToCopy array must exist in install-control-center.ps1');
  assert.ok(blockMatch[1].includes("'hooks.json'"));
  assert.ok(blockMatch[1].includes("'rules'"));
});
