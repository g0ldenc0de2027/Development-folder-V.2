import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CEM_BRIEF_VERSION,
  CEM_DEFAULT_MAX_BYTES,
  CEM_EXTENDED_MAX_BYTES,
  createCrossIdeHandoffSession,
  screenItemContent,
  sha256Hex,
  utf8ByteLength,
} from '../src/core/cross-ide-handoff.mjs';
import { createWorktreeSourceReader } from '../src/core/cross-ide-worktree-reader.mjs';
import { createControlCenterContext } from '../src/server/mcp-server.mjs';
import { resolveWorkspaceRoots } from '../src/core/config-store.mjs';

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('pure-JS sha256Hex matches node:crypto for ASCII and Cyrillic UTF-8', () => {
  for (const sample of ['', 'abc', 'Привет мир · Cross-IDE M1 · 1234567890']) {
    const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(sha256Hex(sample), expected);
    assert.equal(sha256Hex(Buffer.from(sample, 'utf8')), expected);
  }
});

test('CEM M1 is OFF by default and clears all session state on disable/reset', async () => {
  const session = createCrossIdeHandoffSession();
  assert.equal(session.getSnapshot().enabled, false);

  const regDisabled = session.registerBinding({
    projectId: 'proj-alpha',
    repoId: 'same-origin-repo',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: false,
  });
  assert.equal(regDisabled.ok, false);
  assert.equal(regDisabled.errorCode, 'FEATURE_DISABLED');

  const prevDisabled = await session.preparePreview({
    projectId: 'proj-alpha',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [],
  });
  assert.equal(prevDisabled.ok, false);
  assert.equal(prevDisabled.errorCode, 'FEATURE_DISABLED');

  session.enable();
  assert.equal(session.getSnapshot().enabled, true);
  assert.equal(session.registerBinding({
    projectId: 'proj-alpha',
    repoId: 'same-origin-repo',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: false,
  }).ok, true);

  const prevOk = await session.preparePreview({
    projectId: 'proj-alpha',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [{
      id: 'g1',
      kind: 'goal_constraint',
      action: 'keep',
      source: { type: 'fragment', fragmentId: 'f1', revision: 'r1', content: 'Только ручная вставка.' },
    }],
  });
  assert.equal(prevOk.ok, true);
  assert.equal(session.getSnapshot().hasPendingPreview, true);

  session.reset();
  assert.equal(session.getSnapshot().bindingCount, 0);
  assert.equal(session.getSnapshot().hasPendingPreview, false);
  assert.equal(session.getSnapshot().hasRevealedBrief, false);

  session.disable();
  assert.equal(session.getSnapshot().enabled, false);
});

test('CEM-001 blocks cross-project, ambiguous bindings, sibling worktree, branch/SHA drift, unknown mode, and strict-local-only external', async () => {
  const session = createCrossIdeHandoffSession();
  session.enable();

  // Two distinct projects sharing the exact same repoId / origin name, plus two worktrees wt-1 and wt-2
  assert.equal(session.registerBinding({
    projectId: 'proj-1',
    repoId: 'shared-origin-name',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: true,
  }).ok, true);

  assert.equal(session.registerBinding({
    projectId: 'proj-2',
    repoId: 'shared-origin-name',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: false,
  }).ok, true);

  // Filesystem path in worktreeId is forbidden
  assert.equal(session.registerBinding({
    projectId: 'proj-1',
    repoId: 'shared-origin-name',
    worktreeId: 'worktrees/wt-1',
    branch: 'task/T-396',
    headSha: SHA_A,
    strictLocalOnly: false,
  }).errorCode, 'INVALID_WORKTREE_ID');

  const baseItem = {
    id: 'f1',
    kind: 'observed_fact',
    action: 'keep',
    source: { type: 'fragment', fragmentId: 'obs-1', revision: 'r1', content: 'Тесты прошли на SHA_A.' },
  };

  // Sibling worktree wt-2 (not registered for proj-1) -> blocked
  const siblingWt = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-2',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(siblingWt.ok, false);
  assert.equal(siblingWt.errorCode, 'BINDING_NOT_REGISTERED');
  assert.equal(siblingWt.briefText, null);

  // Branch mismatch -> blocked
  const branchDrift = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/other',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(branchDrift.errorCode, 'BRANCH_MISMATCH');

  // SHA mismatch -> blocked
  const shaDrift = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_B,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(shaDrift.errorCode, 'SHA_MISMATCH');

  // Unknown provider mode -> blocked
  const unknownMode = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'unknown',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(unknownMode.errorCode, 'PROVIDER_MODE_UNKNOWN');

  // strictLocalOnly + external target -> blocked
  const externalBlocked = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'external',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(externalBlocked.errorCode, 'STRICT_LOCAL_ONLY_BLOCKED');

  // Conflicting registration for same (projectId, worktreeId) marks it ambiguous fail-closed
  const conflict = session.registerBinding({
    projectId: 'proj-1',
    repoId: 'shared-origin-name',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_B,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: true,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.errorCode, 'BINDING_AMBIGUOUS');

  const ambRes = await session.preparePreview({
    projectId: 'proj-1',
    worktreeId: 'wt-1',
    taskId: 'T-396',
    branch: 'task/T-396',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [baseItem],
  });
  assert.equal(ambRes.errorCode, 'BINDING_AMBIGUOUS');
});

test('CEM-008 detects 1-byte source modification without Git HEAD change as STALE and fails closed on missing source', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cem-m1-stale-'));
  try {
    const fileRel = 'notes/check.md';
    const fileFull = path.join(tmpDir, 'notes', 'check.md');
    await fs.mkdir(path.dirname(fileFull), { recursive: true });
    await fs.writeFile(fileFull, 'line1: limit=8192\nline2: verify status=PASS\nline3: next=implement\n', 'utf8');

    const sourceReader = createWorktreeSourceReader(new Map([['wt-real', tmpDir]]));
    const session = createCrossIdeHandoffSession();
    session.enable();
    session.registerBinding({
      projectId: 'proj-live',
      repoId: 'repo-live',
      worktreeId: 'wt-real',
      taskId: 'T-396',
      branch: 'task/T-396',
      headSha: SHA_A,
      allowedIdes: ['codex', 'antigravity'],
      strictLocalOnly: true,
    });

    const req = {
      projectId: 'proj-live',
      worktreeId: 'wt-real',
      taskId: 'T-396',
      branch: 'task/T-396',
      headSha: SHA_A,
      sourceIde: 'codex',
      targetIde: 'antigravity',
      targetProviderMode: 'local',
      lang: 'ru',
      items: [{
        id: 'file-item-1',
        kind: 'goal_constraint',
        action: 'keep',
        source: { type: 'repo_file', relPath: fileRel, startLine: 1, endLine: 2, sha: SHA_A },
      }],
    };

    const preview = await session.preparePreview(req, { sourceReader });
    assert.equal(preview.ok, true);

    // Mutate 1 byte inside approved range on disk WITHOUT changing Git HEAD SHA_A
    await fs.writeFile(fileFull, 'line1: limit=8193\nline2: verify status=PASS\nline3: next=implement\n', 'utf8');
    const staleConfirm = await session.confirmAndReveal({
      previewDigest: preview.preview.briefSha256,
      confirmedWorktreeId: 'wt-real',
      confirmedTargetIde: 'antigravity',
      confirmedProviderMode: 'local',
      confirmedRightToTransfer: true,
    }, { sourceReader });

    assert.equal(staleConfirm.ok, false);
    assert.equal(staleConfirm.status, 'STALE');
    assert.equal(staleConfirm.errorCode, 'SOURCE_BYTES_CHANGED');
    assert.deepEqual(staleConfirm.staleItemIds, ['file-item-1']);
    assert.equal(staleConfirm.briefText, null);

    // Re-preview after edit, then verify missing file fails closed with ZERO fallback
    const preview2 = await session.preparePreview(req, { sourceReader });
    assert.equal(preview2.ok, true);
    await fs.unlink(fileFull);

    const missingConfirm = await session.confirmAndReveal({
      previewDigest: preview2.preview.briefSha256,
      confirmedWorktreeId: 'wt-real',
      confirmedTargetIde: 'antigravity',
      confirmedProviderMode: 'local',
      confirmedRightToTransfer: true,
    }, { sourceReader });
    assert.equal(missingConfirm.ok, false);
    assert.equal(missingConfirm.status, 'STALE');
    assert.equal(missingConfirm.errorCode, 'SOURCE_UNAVAILABLE');
    assert.equal(missingConfirm.briefText, null);

    // Recreate file, re-preview, check live git branch/SHA drift guard
    await fs.writeFile(fileFull, 'line1: limit=8192\nline2: verify status=PASS\n', 'utf8');
    const preview3 = await session.preparePreview(req, { sourceReader });
    assert.equal(preview3.ok, true);
    const gitDrift = await session.confirmAndReveal({
      previewDigest: preview3.preview.briefSha256,
      confirmedWorktreeId: 'wt-real',
      confirmedTargetIde: 'antigravity',
      confirmedProviderMode: 'local',
      confirmedRightToTransfer: true,
    }, {
      sourceReader,
      gitStateReader: async () => ({ worktreeId: 'wt-real', branch: 'task/T-396', headSha: SHA_B }),
    });
    assert.equal(gitDrift.ok, false);
    assert.equal(gitDrift.status, 'STALE');
    assert.equal(gitDrift.errorCode, 'GIT_STATE_CHANGED');

    // Full matching confirmation succeeds cleanly
    const cleanConfirm = await session.confirmAndReveal({
      previewDigest: preview3.preview.briefSha256,
      confirmedWorktreeId: 'wt-real',
      confirmedTargetIde: 'antigravity',
      confirmedProviderMode: 'local',
      confirmedRightToTransfer: true,
    }, {
      sourceReader,
      gitStateReader: async () => ({ worktreeId: 'wt-real', branch: 'task/T-396', headSha: SHA_A }),
    });
    assert.equal(cleanConfirm.ok, true);
    assert.equal(cleanConfirm.status, 'READY_FOR_MANUAL_COPY');
    assert.equal(cleanConfirm.briefText, preview3.preview.briefText);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('CEM-008 produces byte-identical RU/EN briefs, keeps hypothesis non-decision, defaults missing verification to UNKNOWN, and enforces 8192/8193 and 16384/16385 Cyrillic byte budgets', async () => {
  const session = createCrossIdeHandoffSession();
  session.enable();
  session.registerBinding({
    projectId: 'proj-det',
    repoId: 'repo-det',
    worktreeId: 'wt-det',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    allowedIdes: ['codex', 'antigravity'],
    strictLocalOnly: false,
  });

  const makeReq = (lang, items, allowExtendedBudget = false) => ({
    projectId: 'proj-det',
    worktreeId: 'wt-det',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang,
    allowExtendedBudget,
    items,
  });

  const sampleItems = [
    {
      id: 'hyp-1',
      kind: 'hypothesis',
      action: 'summarize',
      source: { type: 'fragment', fragmentId: 'hyp', revision: 'r3', content: 'Возможно узкое место в парсере.' },
      manualSummary: 'Проверяем узкое место парсера.',
    },
    {
      id: 'ver-missing',
      kind: 'verification',
      action: 'keep',
      source: { type: 'fragment', fragmentId: 'v1', revision: 'r1', content: 'Запуск e2e теста' },
      verificationStatus: '',
      checkedSha: '',
    },
    {
      id: 'excluded-1',
      kind: 'observed_fact',
      action: 'exclude',
      source: { type: 'fragment', fragmentId: 'ex', revision: 'r1', content: 'Не включать в бриф.' },
    },
  ];

  const ru1 = await session.preparePreview(makeReq('ru', sampleItems));
  const ru2 = await session.preparePreview(makeReq('ru', sampleItems));
  assert.equal(ru1.ok, true);
  assert.equal(ru2.ok, true);
  assert.equal(ru1.preview.briefText, ru2.preview.briefText);
  assert.equal(ru1.preview.briefSha256, ru2.preview.briefSha256);
  assert.equal(ru1.preview.includedCount, 2);
  assert.equal(ru1.preview.excludedCount, 1);
  assert.ok(!ru1.preview.briefText.includes('\r'));
  assert.ok(ru1.preview.briefText.includes(`version` ) || ru1.preview.briefText.includes(CEM_BRIEF_VERSION));
  // Quoted text stays verbatim across EN labels and hypothesis does NOT become an owner decision
  const en1 = await session.preparePreview(makeReq('en', sampleItems));
  assert.equal(en1.ok, true);
  assert.ok(en1.preview.briefText.includes('## 5. Hypotheses\n- [Summary] Проверяем узкое место парсера.'));
  assert.ok(en1.preview.briefText.includes('## 4. Verifications\n- [UNKNOWN | checked at: UNKNOWN] Запуск e2e теста'));
  assert.ok(!en1.preview.briefText.includes('Не включать в бриф.'));

  // Exact Cyrillic UTF-8 byte boundary testing: measure empty overhead with 1-char Cyrillic item, then pad cleanly to 8192/8193 and 16384/16385
  const probeItem = (text) => [{
    id: 'pad-1',
    kind: 'observed_fact',
    action: 'keep',
    source: { type: 'fragment', fragmentId: 'pad', revision: 'r1', content: text },
  }];
  const baseRes = await session.preparePreview(makeReq('ru', probeItem('А')));
  assert.equal(baseRes.ok, true);
  const delta8192 = CEM_DEFAULT_MAX_BYTES - baseRes.preview.byteLength;
  assert.ok(delta8192 > 0 && delta8192 % 2 === 0 || delta8192 > 0);
  const exactAsciiOrCyr = (targetDelta) => {
    const pairs = Math.floor(targetDelta / 2);
    const rem = targetDelta % 2;
    return 'А' + 'Б'.repeat(pairs) + 'x'.repeat(rem);
  };

  const pass8192 = await session.preparePreview(makeReq('ru', probeItem(exactAsciiOrCyr(delta8192))));
  assert.equal(pass8192.ok, true);
  assert.equal(pass8192.preview.byteLength, 8192);

  const fail8193 = await session.preparePreview(makeReq('ru', probeItem(`${exactAsciiOrCyr(delta8192)}z`)));
  assert.equal(fail8193.ok, false);
  assert.equal(fail8193.status, 'BUDGET_EXCEEDED');
  assert.equal(fail8193.errorCode, 'BRIEF_BUDGET_EXCEEDED');
  assert.equal(fail8193.actualBytes, 8193);
  assert.equal(fail8193.briefText, null);

  const delta16384 = CEM_EXTENDED_MAX_BYTES - baseRes.preview.byteLength;
  const pass16384 = await session.preparePreview(makeReq('ru', probeItem(exactAsciiOrCyr(delta16384)), true));
  assert.equal(pass16384.ok, true);
  assert.equal(pass16384.preview.byteLength, 16384);
  assert.equal(utf8ByteLength(pass16384.preview.briefText), 16384);

  const fail16385 = await session.preparePreview(makeReq('ru', probeItem(`${exactAsciiOrCyr(delta16384)}z`), true));
  assert.equal(fail16385.ok, false);
  assert.equal(fail16385.status, 'BUDGET_EXCEEDED');
  assert.equal(fail16385.actualBytes, 16385);
  assert.equal(fail16385.briefText, null);
});

test('CEM-003 screens secrets, personal paths, emails, BiDi, and hidden reasoning without quoting rejected text', async () => {
  const forbiddenSamples = [
    ['ghp', 'SecretTokenValue1234567890'].join('_'),
    ['sk', 'ant', 'api03', 'secretvalue123456'].join('-'),
    'C:\\Users\\demo-user\\secret-notes.txt',
    '/home/alice/private/key.txt',
    'owner@example.com',
    'text with \u202E override',
    '<thinking>hidden chain</thinking>',
  ];
  for (const sample of forbiddenSamples) {
    const res = screenItemContent(sample);
    assert.equal(res.ok, false);
    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes(sample), 'rejected content leaked into error response');
  }

  const session = createCrossIdeHandoffSession();
  session.enable();
  session.registerBinding({
    projectId: 'proj-sec',
    repoId: 'repo-sec',
    worktreeId: 'wt-sec',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    strictLocalOnly: true,
  });

  const canary = ['ghp', 'DoNotQuoteCanarySecret998877'].join('_');
  const prevBlocked = await session.preparePreview({
    projectId: 'proj-sec',
    worktreeId: 'wt-sec',
    taskId: 'T-396',
    branch: 'main',
    headSha: SHA_A,
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'local',
    lang: 'ru',
    items: [{
      id: 'sec-1',
      kind: 'observed_fact',
      action: 'keep',
      source: { type: 'fragment', fragmentId: 's1', revision: 'r1', content: canary },
    }],
  });
  assert.equal(prevBlocked.ok, false);
  assert.equal(prevBlocked.briefText, null);
  assert.ok(!JSON.stringify(prevBlocked).includes(canary));
});

test('M1 obeys no-network/no-clipboard/no-write/no-MCP-expansion invariants', async () => {
  const coreSrc = await fs.readFile(new URL('../src/core/cross-ide-handoff.mjs', import.meta.url), 'utf8');
  const viewsSrc = await fs.readFile(new URL('../src/ui/views/engineering-views.mjs', import.meta.url), 'utf8');
  const appSrc = await fs.readFile(new URL('../src/ui/views/app-click-handler.mjs', import.meta.url), 'utf8');

  assert.doesNotMatch(coreSrc, /\bfrom\s+['"]node:/);
  assert.doesNotMatch(coreSrc, /\bfetch\s*\(/);
  assert.doesNotMatch(coreSrc, /navigator\.clipboard/);
  assert.doesNotMatch(coreSrc, /localStorage/);
  assert.doesNotMatch(viewsSrc, /navigator\.clipboard/);

  const cemStart = appSrc.indexOf("action === 'cem-toggle'");
  assert.ok(cemStart > 0);
  const cemEnd = appSrc.indexOf('} catch (err) {', cemStart);
  assert.ok(cemEnd > cemStart);
  const cemHandlerSlice = appSrc.slice(cemStart, cemEnd);
  assert.doesNotMatch(cemHandlerSlice, /navigator\.clipboard/);
  assert.doesNotMatch(cemHandlerSlice, /localStorage/);
  assert.doesNotMatch(cemHandlerSlice, /\bfetch\s*\(/);
  assert.doesNotMatch(cemHandlerSlice, /transport\.callTool/);

  const roots = resolveWorkspaceRoots(path.resolve('.'));
  const ctx = createControlCenterContext(roots);
  assert.equal(ctx.registry.modules.length, 19);
});
