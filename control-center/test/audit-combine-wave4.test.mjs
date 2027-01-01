import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildImmunityLockPayload,
  buildPreTaskRecallBlock,
  estimateCompactTokens,
  suggestClassLevelGates,
} from '../src/core/audit-immunity-logic.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';

function makeTmpDir(t, prefix = 'T-567-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('T-567: pure L1a buildImmunityLockPayload enforces <=70 tokens, redacts secrets/paths & suggests class-level gates', () => {
  const fakeTok = ['github', 'pat', '11ABCDEFGH22334455'].join('_');
  const fakeHome = ['C:', 'Users', 'demo-user', 'secret'].join('\\');
  const lock = buildImmunityLockPayload({
    id: 'IMP-0101',
    severity: 'P1',
    status: 'fixed',
    category: 'security',
    title: `Mask leaked token ${fakeTok} in ${fakeHome} across all logs and exported HTML/JSON reports`,
    description: 'Security leak in core redaction module',
    filePaths: ['control-center/src/core/redaction.mjs'],
    guardTest: 'control-center/test/audit-analytics.test.mjs',
  });
  assert.equal(lock.eligible, true);
  assert.equal(lock.withinBudget, true);
  assert.ok(lock.tokenEstimate <= 70);
  assert.doesNotMatch(lock.guardText, new RegExp(fakeTok));
  assert.doesNotMatch(lock.guardText, /demo-user/i);
  assert.equal(lock.redacted, true);
  assert.ok(lock.suggestedGates.includes('architecture-guards'));
  assert.ok(lock.suggestedGates.includes('layer-boundary'));

  assert.equal(buildImmunityLockPayload({ id: 'IMP-0102', severity: 'P2', status: 'fixed' }).eligible, false);
  assert.equal(buildImmunityLockPayload({ id: 'IMP-0103', severity: 'P1', status: 'new' }).eligible, false);

  const uiGates = suggestClassLevelGates({
    category: 'ux',
    title: 'Button shows green toast on ok: false',
    filePaths: ['control-center/src/ui/views/audit-analytics-view.mjs'],
  });
  assert.ok(uiGates.includes('ds:audit'));
  assert.ok(uiGates.includes('negative-ui-test'));
});

test('T-567: buildPreTaskRecallBlock enforces <=250 token cap and prioritizes overlapping verified P0/P1 guards', () => {
  const items = [
    {
      id: 'IMP-0010', severity: 'P1', status: 'fixed', category: 'bug',
      title: 'Exact file overlap guard',
      filePaths: ['control-center/src/modules/spec-studio.mjs'],
      guardTest: 'test/spec-studio.test.mjs',
    },
    {
      id: 'IMP-0011', severity: 'P0', status: 'fixed', category: 'security',
      title: 'Global P0 guard always recalled',
      filePaths: ['control-center/src/core/redaction.mjs'],
      guardTest: 'test/audit-analytics.test.mjs',
    },
    {
      id: 'IMP-0012', severity: 'P1', status: 'fixed', category: 'bug',
      title: 'Unrelated P1 must be skipped',
      filePaths: ['other/unrelated/file.mjs'],
    },
    {
      id: 'IMP-0013', severity: 'P1', status: 'new', category: 'bug',
      title: 'Open P1 must not be recalled',
      filePaths: ['control-center/src/modules/spec-studio.mjs'],
    },
  ];
  const recall = buildPreTaskRecallBlock(items, {
    targetFiles: ['control-center/src/modules/spec-studio.mjs'],
    maxTokens: 250,
  });
  assert.ok(recall.tokenEstimate > 0 && recall.tokenEstimate <= 250);
  assert.equal(estimateCompactTokens(recall.block), recall.tokenEstimate);
  assert.deepEqual(recall.itemsIncluded.map((x) => x.id), ['IMP-0010', 'IMP-0011']);
  assert.doesNotMatch(recall.block, /IMP-0012|IMP-0013/);
});

test('T-567: MCP build_immunity_lock, get_pre_task_recall, auth policy & record_fix_outcome immunitySuggestion', async (t) => {
  const dataDir = makeTmpDir(t, 'T-567-journal-');
  const mod = createImprovementJournalModule();
  const tool = mod.tools[0];

  assert.equal(resolveToolAuthClass(tool.name, { action: 'build_immunity_lock' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'get_pre_task_recall' }).authClass, 'public-read');

  const ctx = { roots: { dataDir } };
  const added = await tool.handler({
    action: 'add_finding',
    title: 'Prevent silent baseline wipe in spec-studio',
    description: 'Unreadable BL manifest resets counter to BL-0001',
    category: 'bug',
    severity: 'P1',
    filePaths: ['control-center/src/modules/spec-studio.mjs'],
  }, ctx);
  assert.equal(added.ok, true);

  const beforeFix = await tool.handler({ action: 'build_immunity_lock', id: added.item.id }, ctx);
  assert.equal(beforeFix.ok, true);
  assert.equal(beforeFix.lock.eligible, false);

  const fixed = await tool.handler({
    action: 'record_fix_outcome',
    id: added.item.id,
    status: 'fixed',
    guardTest: 'control-center/test/spec-studio.test.mjs',
  }, ctx);
  assert.equal(fixed.ok, true);
  assert.ok(fixed.immunitySuggestion);
  assert.equal(fixed.immunitySuggestion.eligible, true);
  assert.ok(fixed.immunitySuggestion.tokenEstimate <= 70);

  const recall = await tool.handler({
    action: 'get_pre_task_recall',
    targetFiles: ['control-center/src/modules/spec-studio.mjs'],
    maxTokens: 250,
  }, ctx);
  assert.equal(recall.ok, true);
  assert.equal(recall.itemsIncluded.length, 1);
  assert.equal(recall.itemsIncluded[0].id, added.item.id);

  const recallZero = await tool.handler({
    action: 'get_pre_task_recall',
    targetFiles: ['control-center/src/modules/spec-studio.mjs'],
    maxItems: 0,
  }, ctx);
  assert.equal(recallZero.ok, true);
  assert.equal(recallZero.itemsIncluded.length, 0);

  const recallTight = await tool.handler({
    action: 'get_pre_task_recall',
    targetFiles: ['control-center/src/modules/spec-studio.mjs'],
    maxTokens: 24,
  }, ctx);
  assert.equal(recallTight.ok, true);
  assert.ok(recallTight.tokenEstimate <= 24);

  const skTok = ['sk', 'proj', 'ABCDEFGH12345678'].join('-');
  const secRec = await tool.handler({
    action: 'add_finding',
    title: 'Mask runtime header leak',
    description: 'Header redaction guard',
    category: 'bug',
    severity: 'P1',
  }, ctx);
  assert.equal(secRec.ok, true);
  const secFixed = await tool.handler({
    action: 'record_fix_outcome',
    id: secRec.item.id,
    status: 'fixed',
    guardTest: `Bearer ${skTok}`,
  }, ctx);
  assert.equal(secFixed.ok, true);
  const secLock = await tool.handler({ action: 'build_immunity_lock', id: secRec.item.id }, ctx);
  assert.equal(secLock.lock.eligible, true);
  assert.doesNotMatch(secLock.lock.guardText, new RegExp(skTok));
  assert.doesNotMatch(secLock.lock.verifyCommandHint, new RegExp(skTok));
});

test('T-615 IMM-08: audit-combine-wave4 invokes app_improvement_journal_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-imm08-acw4-'));
  try {
    const reg = new ModuleRegistry([createImprovementJournalModule()]);
    const res = await reg.invokeTool('app_improvement_journal_action', { action: 'list', projectId: 'v2:test' }, { roots: { dataDir: dir, v2Root: dir } });
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_improvement_journal_action', { action: 'list', __bogusKey: 1 }, { roots: { dataDir: dir, v2Root: dir } }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
