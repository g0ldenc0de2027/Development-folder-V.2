import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createControlCenterContext } from '../src/server/engine-factory.mjs';
import { evaluateToolPolicyKernel } from '../src/core/tool-auth-policy.mjs';
import { createMemoryApprovalStore } from '../src/core/policy-kernel.mjs';
import { evaluateExecutionIntentReadiness } from '../src/modules/spec-gate-security.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');

function makeTempRoots(prefix = 'df-t617-cc-') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(tmpDir, 'data');
  const hubRoot = path.join(tmpDir, 'hub');
  const v2Root = path.join(tmpDir, 'v2');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(hubRoot, { recursive: true });
  fs.mkdirSync(v2Root, { recursive: true });
  return {
    tmpDir,
    roots: { pluginRoot: CC_ROOT, dataDir, hubRoot, v2Root, kbRoot: '', configured: true },
  };
}

test('T-617 DEBT-028: createControlCenterContext initializes PolicyKernel and enforces emergencyState, subject, and approvals via invokeTool', async () => {
  const { tmpDir, roots } = makeTempRoots('df-t617-pol-');
  try {
    const ctx = createControlCenterContext(roots);
    assert.equal(ctx.emergencyState, 'NORMAL');
    assert.equal(ctx.projectId, 'v2:main');
    assert.equal(ctx.policySubject.role, 'OWNER');
    assert.equal(typeof ctx.approvalStore.verifyAndConsume, 'function');

    // Public read succeeds under NORMAL
    const catalog = await ctx.registry.invokeTool('app_df_studio_mcp_action', { action: 'list_catalog' }, ctx);
    assert.equal(catalog.ok, true);

    // Authenticated write succeeds under NORMAL OWNER
    const paused = await ctx.registry.invokeTool(
      'app_wave_action',
      { action: 'pause_queue', _appToken: ctx.sessionToken },
      ctx,
    );
    assert.equal(paused.ok, true);
    assert.equal(paused.queuePaused, true);

    // Confirmed write with confirmAction: true issues & consumes single-use approval under NORMAL OWNER
    const stopAll = await ctx.registry.invokeTool(
      'app_wave_action',
      { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
      ctx,
    );
    assert.equal(stopAll.ok, true);

    // Emergency STOPPED denies authenticated-write and confirmed-write even with valid _appToken + confirmAction
    const stoppedCtx = createControlCenterContext(roots, { sessionToken: ctx.sessionToken, emergencyState: 'STOPPED' });
    await assert.rejects(
      () => stoppedCtx.registry.invokeTool('app_wave_action', { action: 'resume_queue', _appToken: ctx.sessionToken }, stoppedCtx),
      /POLICY_DENIED:EMERGENCY_STOP_ACTIVE/,
    );
    await assert.rejects(
      () => stoppedCtx.registry.invokeTool('app_wave_action', { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true }, stoppedCtx),
      /POLICY_DENIED:EMERGENCY_STOP_ACTIVE/,
    );

    // Downgraded policySubject denies writes & confirmed-writes
    const readOnlyCtx = createControlCenterContext(roots, {
      sessionToken: ctx.sessionToken,
      policySubject: { subjectId: 'agent-ro', role: 'AGENT', capabilities: [], projectId: 'v2:main' },
    });
    await assert.rejects(
      () => readOnlyCtx.registry.invokeTool('app_wave_action', { action: 'resume_queue', _appToken: ctx.sessionToken }, readOnlyCtx),
      /POLICY_DENIED:.*ROLE_NOT_ALLOWED/,
    );
    await assert.rejects(
      () => readOnlyCtx.registry.invokeTool('app_wave_action', { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true }, readOnlyCtx),
      /POLICY_DENIED:.*ROLE_NOT_ALLOWED/,
    );

    // Explicit approval mode blocks confirmed-write without approval; single-use approval succeeds once then blocks replay/revocation/expiry
    let now = 1_800_000_000_000;
    const approvalStore = createMemoryApprovalStore({ nowFn: () => now });
    const explicitCtx = createControlCenterContext(roots, {
      sessionToken: ctx.sessionToken,
      approvalStore,
      requireExplicitApproval: true,
    });
    assert.equal(explicitCtx.requireExplicitApproval, true);
    await assert.rejects(
      () => explicitCtx.registry.invokeTool(
        'app_wave_action',
        { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
        explicitCtx,
      ),
      /POLICY_DENIED:APPROVAL_REQUIRED/,
    );
    const preview = evaluateToolPolicyKernel({
      toolName: 'app_wave_action',
      args: { action: 'emergency_stop_all' },
      subject: explicitCtx.policySubject,
      evidence: { emergencyState: 'NORMAL' },
      projectId: explicitCtx.projectId,
      nowMs: now,
    });
    const issued = approvalStore.issue({
      bindingDigest: preview.approvalBindingDigest,
      projectId: explicitCtx.projectId,
      ttlMs: 10_000,
    });
    const allowedOnce = await explicitCtx.registry.invokeTool(
      'app_wave_action',
      { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
      { ...explicitCtx, approval: { approvalId: issued.approvalId }, requireExplicitApproval: true },
    );
    assert.equal(allowedOnce.ok, true);
    await assert.rejects(
      () => explicitCtx.registry.invokeTool(
        'app_wave_action',
        { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
        { ...explicitCtx, approval: { approvalId: issued.approvalId }, requireExplicitApproval: true },
      ),
      /POLICY_DENIED:APPROVAL_REVOKED/,
    );
    const rev = approvalStore.issue({
      bindingDigest: preview.approvalBindingDigest,
      projectId: explicitCtx.projectId,
      ttlMs: 10_000,
    });
    approvalStore.revoke(rev.approvalId);
    await assert.rejects(
      () => explicitCtx.registry.invokeTool(
        'app_wave_action',
        { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
        { ...explicitCtx, approval: { approvalId: rev.approvalId } },
      ),
      /POLICY_DENIED:APPROVAL_REVOKED/,
    );
    const exp = approvalStore.issue({
      bindingDigest: preview.approvalBindingDigest,
      projectId: explicitCtx.projectId,
      ttlMs: 1_000,
    });
    now += 2_000;
    await assert.rejects(
      () => explicitCtx.registry.invokeTool(
        'app_wave_action',
        { action: 'emergency_stop_all', _appToken: ctx.sessionToken, confirmAction: true },
        { ...explicitCtx, approval: { approvalId: exp.approvalId } },
      ),
      /POLICY_DENIED:APPROVAL_EXPIRED/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-617 DEBT-020..023: app_ticket_action run enforces runExecutionIntentAdmission fail-closed and populates readiness', async () => {
  const { tmpDir, roots } = makeTempRoots('df-t617-intent-');
  try {
    const manifestPath = path.join(roots.hubRoot, 'tickets-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: 1,
      tickets: [
        {
          id: 'T-901',
          repo: 'V2',
          title: 'Wave R2 intent wire test',
          writeSet: ['docs/note.md'],
          findings: ['IMP-0340'],
        },
        {
          id: 'T-902',
          repo: 'V2',
          title: 'Bad finding traversal test',
          writeSet: ['docs/note.md'],
          findings: ['../escape'],
        },
      ],
    }, null, 2), 'utf8');

    const ctx = createControlCenterContext(roots);
    let spawnCount = 0;
    ctx.supervisor.launchPowershellJob = (opts) => {
      spawnCount += 1;
      return { jobId: `job-${spawnCount}`, pid: process.pid, status: 'running', ...opts };
    };

    // Uninitialized v2Root fails closed
    const before = evaluateExecutionIntentReadiness(roots.v2Root);
    assert.equal(before.ok, false);
    assert.equal(before.initialized, false);
    assert.equal(before.code, 'NOT_INITIALIZED');

    // Invalid/revoked executionIntent rejected without spawning
    await assert.rejects(
      () => ctx.registry.invokeTool('app_ticket_action', {
        action: 'run',
        ticketId: 'T-901',
        manifestName: 'tickets-manifest.json',
        agent: 'codex',
        executionIntent: {
          request: {
            idempotencyKey: 'idem-revoked',
            taskId: 'T-901',
            sessionName: 'ticket-T-901-codex',
            imageDigest: `sha256:${'1'.repeat(64)}`,
            candidateDigest: `sha256:${'2'.repeat(64)}`,
            approvalId: 'apr-rev',
            windowStartUtc: '2027-01-01T10:00:00Z',
            windowEndUtc: '2027-01-01T12:00:00Z',
            blackouts: [],
            findingIds: ['IMP-0340'],
          },
          nowUtc: '2027-01-01T10:30:00Z',
          approval: {
            approvalId: 'apr-rev',
            taskId: 'T-901',
            status: 'ACTIVE',
            revoked: true,
            expiresAtUtc: '2027-01-01T15:00:00Z',
            candidateDigest: `sha256:${'2'.repeat(64)}`,
          },
          expectedCandidateDigest: `sha256:${'2'.repeat(64)}`,
        },
        _appToken: ctx.sessionToken,
      }, ctx),
      /EXECUTION_INTENT_DENIED:APPROVAL_REVOKED/,
    );
    assert.equal(spawnCount, 0);

    // Missing v2Root fails closed without spawning
    const noV2Ctx = createControlCenterContext({ ...roots, v2Root: '' });
    await assert.rejects(
      () => noV2Ctx.registry.invokeTool('app_ticket_action', {
        action: 'run',
        ticketId: 'T-901',
        manifestName: 'tickets-manifest.json',
        agent: 'codex',
        _appToken: noV2Ctx.sessionToken,
      }, noV2Ctx),
      /EXECUTION_INTENT_DENIED:V2_ROOT_NOT_CONFIGURED/,
    );
    assert.equal(spawnCount, 0);

    // Mismatched taskId in executionIntent rejected without spawning
    await assert.rejects(
      () => ctx.registry.invokeTool('app_ticket_action', {
        action: 'run',
        ticketId: 'T-901',
        manifestName: 'tickets-manifest.json',
        agent: 'codex',
        executionIntent: { request: { taskId: 'T-OTHER' } },
        _appToken: ctx.sessionToken,
      }, ctx),
      /EXECUTION_INTENT_DENIED:TASK_ID_MISMATCH/,
    );
    assert.equal(spawnCount, 0);

    // Finding traversal in ticket manifest rejected before spawning
    await assert.rejects(
      () => ctx.registry.invokeTool('app_ticket_action', {
        action: 'run',
        ticketId: 'T-902',
        manifestName: 'tickets-manifest.json',
        agent: 'codex',
        _appToken: ctx.sessionToken,
      }, ctx),
      /EXECUTION_INTENT_DENIED:FINDING_ID_TRAVERSAL_BLOCKED/,
    );
    assert.equal(spawnCount, 0);

    // Valid run admits execution intent and transitions readiness to ok: true
    const runOk = await ctx.registry.invokeTool('app_ticket_action', {
      action: 'run',
      ticketId: 'T-901',
      manifestName: 'tickets-manifest.json',
      agent: 'codex',
      _appToken: ctx.sessionToken,
    }, ctx);
    assert.equal(runOk.ok, true);
    assert.equal(spawnCount, 1);
    assert.equal(runOk.executionIntent.ok, true);
    assert.equal(runOk.executionIntent.state, 'admitted');

    const after = evaluateExecutionIntentReadiness(roots.v2Root);
    assert.equal(after.ok, true);
    assert.equal(after.initialized, true);
    assert.equal(after.code, 'OK');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-617: remediation-debt-register.json reaches zero debt (0 entries, maxEntries=0)', () => {
  const debtPath = path.join(REPO_ROOT, 'config', 'remediation-debt-register.json');
  const reg = JSON.parse(fs.readFileSync(debtPath, 'utf8'));
  assert.equal(reg.maxEntries, 0);
  assert.deepEqual(reg.entries, []);
});
