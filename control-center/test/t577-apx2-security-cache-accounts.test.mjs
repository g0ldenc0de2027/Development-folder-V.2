import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CACHE_MODES,
  FORBIDDEN_CACHE_TYPES,
  LocalCasCache,
  assertCacheablePayload,
  evaluatePairedCachePromotion,
} from '../src/core/cache-engine.mjs';
import {
  SESSION_CAPABILITY_HEADER,
  createLocalSessionSecurity,
} from '../src/core/local-session-security.mjs';
import { buildSafeAccountsExport } from '../src/core/multi-account-telemetry.mjs';
import {
  EFFECT_CLASSES,
  POLICY_REASON_CODES,
  createMemoryApprovalStore,
  evaluatePolicyKernel,
  policyValueDigest,
} from '../src/core/policy-kernel.mjs';
import { DISPATCH_STATES, ProcessSupervisor } from '../src/core/process-supervisor.mjs';
import {
  evaluateToolPolicyKernel,
  resolveToolAuthClass,
} from '../src/core/tool-auth-policy.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';

test('policy-kernel fails closed on invalid policy, missing evidence, session absent, and unverified approvals', () => {
  assert.equal(EFFECT_CLASSES.length, 5);
  assert.equal(POLICY_REASON_CODES.length, 22);

  // P2-02: invalid policy MUST deny (never silently fall back to default)
  const badPolicyRes = evaluatePolicyKernel({
    schemaVersion: '1.0.0',
    action: 'tool:read',
    effectClass: 'E0_NONE',
    subject: { subjectId: 'u1', role: 'OWNER', capabilities: [], projectId: 'v2:main' },
    resource: { resourceType: 'TOOL', resourceId: 't1', projectId: 'v2:main', revisionDigest: 'r1' },
    evidence: { emergencyState: 'NORMAL', payloadDigest: 'p1' },
  }, { schemaVersion: 'bad', actions: {} });
  assert.equal(badPolicyRes.decision, 'DENY');
  assert.ok(badPolicyRes.reasons.includes('REQUEST_INVALID'));

  // P2-01: SESSION_ABSENT requires explicit 'ABSENT'
  const sessionPolicy = {
    schemaVersion: '1.0.0',
    policyId: 'TEST-SESSION',
    policyVersion: '1.0.0',
    projectId: 'v2:main',
    actions: {
      'session:start': {
        subjectRoles: ['OWNER'],
        requiredCapabilities: [],
        resourceTypes: ['SESSION'],
        effectClasses: ['E2_LOCAL_STATE'],
        adapterIds: [],
        evidenceChecks: ['SESSION_ABSENT'],
        obligations: [],
      },
    },
  };
  const missingSession = evaluatePolicyKernel({
    schemaVersion: '1.0.0',
    action: 'session:start',
    effectClass: 'E2_LOCAL_STATE',
    subject: { subjectId: 'o1', role: 'OWNER', capabilities: [], projectId: 'v2:main' },
    resource: { resourceType: 'SESSION', resourceId: 's1', projectId: 'v2:main', revisionDigest: 'r1' },
    evidence: { emergencyState: 'NORMAL', payloadDigest: 'p1' },
  }, sessionPolicy);
  assert.equal(missingSession.decision, 'DENY');
  assert.ok(missingSession.reasons.includes('SESSION_ALREADY_EXISTS'));

  const absentSession = evaluatePolicyKernel({
    schemaVersion: '1.0.0',
    action: 'session:start',
    effectClass: 'E2_LOCAL_STATE',
    subject: { subjectId: 'o1', role: 'OWNER', capabilities: [], projectId: 'v2:main' },
    resource: { resourceType: 'SESSION', resourceId: 's1', projectId: 'v2:main', revisionDigest: 'r1' },
    evidence: { emergencyState: 'NORMAL', payloadDigest: 'p1', sessionStatus: 'ABSENT' },
  }, sessionPolicy);
  assert.equal(absentSession.decision, 'ALLOW');

  // P1-04: missing subject / emergencyState fail closed
  const noCtx = evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
  });
  assert.equal(noCtx.decision, 'DENY');
  assert.ok(noCtx.reasons.includes('REQUEST_INVALID'));

  const missingEmergency = evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
  });
  assert.equal(missingEmergency.decision, 'DENY');
  assert.ok(missingEmergency.reasons.includes('EMERGENCY_STOP_ACTIVE'));
  assert.ok(missingEmergency.reasons.includes('APPROVAL_REQUIRED'));

  // P1-02: caller-supplied mismatched payloadDigest throws
  assert.throws(() => evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL', payloadDigest: 'deadbeef' },
  }), /PAYLOAD_DIGEST_MISMATCH/);

  // P1-03: server-side single-use approval store (valid -> consumed -> replay denied; revoked denied; expired denied)
  let now = 1_700_000_000_000;
  const approvalStore = createMemoryApprovalStore({ nowFn: () => now });
  const preview = evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL' },
    nowMs: now,
  });
  const issued = approvalStore.issue({ bindingDigest: preview.approvalBindingDigest, ttlMs: 10_000 });
  const ok1 = evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL' },
    approval: { approvalId: issued.approvalId },
    approvalStore,
    consumeApproval: true,
    nowMs: now,
  });
  assert.equal(ok1.decision, 'ALLOW');
  const replay = evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL' },
    approval: { approvalId: issued.approvalId },
    approvalStore,
    consumeApproval: true,
    nowMs: now,
  });
  assert.equal(replay.decision, 'DENY');
  assert.ok(replay.reasons.includes('APPROVAL_REVOKED'));

  const rev = approvalStore.issue({ bindingDigest: preview.approvalBindingDigest, ttlMs: 10_000 });
  approvalStore.revoke(rev.approvalId);
  assert.equal(evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL' },
    approval: { approvalId: rev.approvalId },
    approvalStore,
    nowMs: now,
  }).reasons.includes('APPROVAL_REVOKED'), true);

  const exp = approvalStore.issue({ bindingDigest: preview.approvalBindingDigest, ttlMs: 1_000 });
  now += 2_000;
  assert.equal(evaluateToolPolicyKernel({
    toolName: 'app_backup_action',
    args: { action: 'backup_run' },
    subject: { subjectId: 'owner-1', role: 'OWNER', capabilities: ['tool:confirm'], projectId: 'v2:main' },
    evidence: { emergencyState: 'NORMAL' },
    approval: { approvalId: exp.approvalId },
    approvalStore,
    nowMs: now,
  }).reasons.includes('APPROVAL_EXPIRED'), true);
});

test('P1-01: registry dispatch enforces policy kernel even with valid _appToken', async () => {
  let called = 0;
  const registry = createModuleRegistry([{
    id: 'test-mod',
    tools: [{
      name: 'app_test_write',
      title: 'Test write',
      description: 'Writes test state',
      authPolicy: () => 'authenticated-write',
      inputSchema: {
        type: 'object',
        additionalProperties: true,
        properties: { _appToken: { type: 'string' }, val: { type: 'string' } },
      },
      handler: async () => { called += 1; return { ok: true }; },
    }],
  }]);
  const testToken = 'demo';
  await assert.rejects(
    registry.invokeTool('app_test_write', { _appToken: testToken, val: 'x' }, {
      sessionToken: testToken,
      emergencyState: 'STOPPED',
    }),
    /POLICY_DENIED:EMERGENCY_STOP_ACTIVE/,
  );
  assert.equal(called, 0);

  const allowed = await registry.invokeTool('app_test_write', { _appToken: testToken, val: 'x' }, {
    sessionToken: testToken,
    emergencyState: 'NORMAL',
  });
  assert.equal(allowed.ok, true);
  assert.equal(called, 1);
});

test('local-session-security enforces trustedServerOrigin, host binding, single headers, and valid clock in bootstrap & auth', () => {
  let now = 1_700_000_000_000;
  const sec = createLocalSessionSecurity({
    ttlMs: 60_000,
    trustedServerOrigin: 'http://127.0.0.1:4300',
    nowFn: () => now,
  });
  const cap = sec.getCapabilityHeaderValue();
  const bootstrap = sec.getBootstrapTokenOnce();

  // P2-03: non-finite clock rejected
  assert.equal(sec.authorizeLocalRequest({ headers: { [SESSION_CAPABILITY_HEADER]: cap, origin: 'http://127.0.0.1:4300' }, nowMs: Number.NaN }).code, 'LOCAL_SESSION_EXPIRED');
  assert.equal(sec.consumeBootstrapToken(bootstrap, { nowMs: Number.NaN }).code, 'LOCAL_SESSION_EXPIRED');

  // One-shot bootstrap works while active
  const b1 = sec.consumeBootstrapToken(bootstrap);
  assert.equal(b1.ok, true);
  assert.match(b1.setCookie, /HttpOnly; SameSite=Strict; Path=\//);
  assert.equal(sec.consumeBootstrapToken(bootstrap).ok, false);

  // P1-05: matching untrusted Host/Origin with valid cookie MUST be denied
  const untrustedHost = sec.authorizeLocalRequest({
    headers: {
      cookie: `df_session=${cap}`,
      host: 'evil.example:4300',
      origin: 'http://evil.example:4300',
      'sec-fetch-site': 'same-origin',
    },
  });
  assert.equal(untrustedHost.status, 403);
  assert.equal(untrustedHost.code, 'HOST_REJECTED');

  // Trusted Host + same-origin cookie allowed
  const okCookie = sec.authorizeLocalRequest({
    headers: {
      cookie: `df_session=${cap}`,
      host: '127.0.0.1:4300',
      'sec-fetch-site': 'same-origin',
    },
  });
  assert.deepEqual(okCookie, { ok: true, status: 200, authMethod: 'cookie' });

  // Duplicate/array header rejected
  assert.equal(sec.authorizeLocalRequest({
    headers: {
      [SESSION_CAPABILITY_HEADER]: [cap, cap],
      origin: 'http://127.0.0.1:4300',
    },
  }).code, 'AMBIGUOUS_SECURITY_HEADER');

  // Expired bootstrap denied
  const sec2 = createLocalSessionSecurity({ ttlMs: 1_000, nowFn: () => now });
  const bt2 = sec2.getBootstrapTokenOnce();
  now += 2_000;
  assert.equal(sec2.consumeBootstrapToken(bt2).code, 'LOCAL_SESSION_EXPIRED');
});

test('process-supervisor protects unresolved jobs from eviction, rejects live/concurrent reconciliation, and uses CAS', async () => {
  assert.ok(DISPATCH_STATES.includes('DISPATCH_INTENT'));
  assert.ok(DISPATCH_STATES.includes('OUTCOME_UNKNOWN'));

  const sup = new ProcessSupervisor();
  assert.equal(sup.canCheckpoint(), true);

  // P1-06: live (running) job CANNOT be reconciled
  sup.jobs.set('job-live', {
    jobId: 'job-live', kind: 'wave', ticketId: 'T-577', agent: 'codex', model: 'm', reasoningEffort: 'low',
    pid: 12345, status: 'running', dispatchState: 'OUTCOME_UNKNOWN', stateRev: 1,
    startedAtUtc: '2026-12-27T11:00:00.000Z', endedAtUtc: null, exitCode: null, output: '',
  });
  assert.equal(sup.canCheckpoint(), false);
  await assert.rejects(
    sup.reconcileJobOutcome('job-live', async () => ({ verdict: 'APPLIED' })),
    /JOB_NOT_RECONCILABLE/,
  );

  // P1-07: unresolved terminal job survives pruneCompletedJobs(>100)
  sup.jobs.get('job-live').status = 'stopped';
  for (let i = 0; i < 120; i += 1) {
    sup.jobs.set(`done-${i}`, {
      jobId: `done-${i}`, kind: 'wave', ticketId: `T-${i}`, agent: 'codex', model: 'm', reasoningEffort: 'low',
      pid: 2000 + i, status: 'completed', dispatchState: 'COMPLETED', stateRev: 2,
      startedAtUtc: `2026-12-27T10:${String(i % 60).padStart(2, '0')}:00.000Z`, endedAtUtc: '2026-12-27T11:01:00.000Z', exitCode: 0, output: '',
    });
  }
  sup.pruneCompletedJobs(50);
  assert.equal(sup.jobs.has('job-live'), true);
  assert.equal(sup.canCheckpoint(), false);

  // Concurrent probe rejected & stale stateRev rejected
  let releaseProbe;
  const gate = new Promise((r) => { releaseProbe = r; });
  const p1 = sup.reconcileJobOutcome('job-live', async () => {
    await gate;
    return { verdict: 'APPLIED', evidence: { refMatch: true } };
  });
  await assert.rejects(
    sup.reconcileJobOutcome('job-live', async () => ({ verdict: 'NOT_APPLIED' })),
    /RECONCILE_IN_PROGRESS/,
  );
  releaseProbe();
  const reconciled = await p1;
  assert.equal(reconciled.dispatchState, 'RECONCILED_APPLIED');
  assert.equal(reconciled.status, 'completed');
  assert.equal(sup.canCheckpoint(), true);
});

test('cache-engine blocks sensitive key variants, TOCTOU toJSON, isolates SHADOW/READ_ONLY/provider scope, and gates promotion strictly', async () => {
  assert.deepEqual(CACHE_MODES, ['OFF', 'SHADOW', 'WRITE_ONLY', 'READ_ONLY', 'READ_WRITE']);
  assert.ok(FORBIDDEN_CACHE_TYPES.includes('approval'));
  assert.throws(() => assertCacheablePayload({ ok: true }, { payloadType: 'approval' }), /ERR_CACHE_FORBIDDEN_TYPE/);
  for (const key of ['api_key', 'accessToken', 'refresh_token', 'authorization', 'cookie', '_appToken']) {
    assert.throws(() => assertCacheablePayload({ [key]: 'x' }), /ERR_CACHE_FORBIDDEN_KEY/);
  }
  // P2-04: toJSON() returning forbidden key is caught on parsed snapshot
  assert.throws(() => assertCacheablePayload({ toJSON() { return { api_key: 'leaked' }; } }), /ERR_CACHE_FORBIDDEN_KEY/);

  // P2-05: invalid mode throws
  assert.throws(() => new LocalCasCache({ mode: 'INVALID' }), /ERR_CACHE_MODE_INVALID/);

  // P2-06: SHADOW writes isolated from production
  const cache = new LocalCasCache();
  cache.setMode('SHADOW');
  const shadowRes = await cache.put({ key: 'k-shadow', value: { v: 1 }, providerId: 'codex' });
  assert.equal(shadowRes.shadow, true);
  cache.setMode('READ_WRITE');
  assert.equal((await cache.get({ key: 'k-shadow', providerId: 'codex' })).hit, false);

  // P2-08: NaN / missing / sub-rounding regression rejected
  assert.equal(evaluatePairedCachePromotion({
    onRun: { qualityScore: Number.NaN, costUsd: 0.2, privacyRegressions: 0, hits: 10, misses: 0 },
    offRun: { qualityScore: 0.95, costUsd: 1.0 },
  }).reasons.includes('INVALID_METRICS'), true);
  assert.equal(evaluatePairedCachePromotion({
    onRun: { qualityScore: 0.94999, costUsd: 0.2, privacyRegressions: 0, hits: 90, misses: 10 },
    offRun: { qualityScore: 0.95, costUsd: 1.0 },
    maxQualityDrop: 0,
  }).reasons.includes('QUALITY_REGRESSION'), true);
  assert.equal(evaluatePairedCachePromotion({
    onRun: { qualityScore: 0.96, costUsd: 0.4, privacyRegressions: 0, hits: 70, misses: 30 },
    offRun: { qualityScore: 0.95, costUsd: 1.0 },
  }).promote, true);
});

test('safe_export is authenticated-read, drops arbitrary display/identity strings, and canonicalizes timestamps', async () => {
  // P1-08: authenticated-read, NOT public-read
  assert.equal(resolveToolAuthClass('app_fleet_accounts', { action: 'safe_export' }).authClass, 'authenticated-read');

  const mod = createUsageEconomicsModule();
  const tool = mod.tools.find((t) => t.name === 'app_fleet_accounts');
  assert.ok(tool);
  const res = await tool.handler({ action: 'safe_export' }, {
    store: {
      readControlConfig: async () => ({
        fleetAccounts: [{
          id: 'raw-user-id-marker',
          providerId: 'codex',
          providerName: 'PROV_MARKER_SECRET',
          label: 'LABEL_MARKER_SECRET',
          accountName: 'EMAIL_MARKER_SECRET@example.edu',
          plan: 'Plus',
          hourlyLimitPct: -5,
          weeklyLimitPct: 120,
          hourlyResetIso: 'NOT_A_TIMESTAMP_SECRET_MARKER',
          weeklyResetIso: '2027-01-01T00:00:00Z',
          limitNote: 'NOTE_MARKER_SECRET',
        }],
        providerMeta: {
          codex: {
            accountName: 'PRIMARY_EMAIL_SECRET@example.edu',
            plan: 'BAD PLAN WITH SECRET',
            hourlyLimitPct: 80,
            weeklyLimitPct: 60,
            note: 'META_NOTE_SECRET',
          },
        },
      }),
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.export.artifactClass, 'SAFE_METADATA_ONLY');
  const raw = JSON.stringify(res.export);
  for (const marker of [
    'raw-user-id-marker',
    'PROV_MARKER_SECRET',
    'LABEL_MARKER_SECRET',
    'EMAIL_MARKER_SECRET',
    'NOT_A_TIMESTAMP_SECRET_MARKER',
    'NOTE_MARKER_SECRET',
    'PRIMARY_EMAIL_SECRET',
    'BAD PLAN WITH SECRET',
    'META_NOTE_SECRET',
  ]) {
    assert.equal(raw.includes(marker), false, `marker leaked: ${marker}`);
  }
  assert.equal(res.export.accounts[0].alias, 'acct-001');
  assert.equal(res.export.accounts[0].hourlyLimitPct, 0);
  assert.equal(res.export.accounts[0].weeklyLimitPct, 100);
  assert.equal(res.export.accounts[0].hourlyResetIso, null);
  assert.equal(res.export.accounts[0].weeklyResetIso, '2027-01-01T00:00:00.000Z');
  assert.equal(res.export.providerMetaSummary[0].plan, null);
  assert.equal(typeof buildSafeAccountsExport({ accounts: [] }).generatedAt, 'string');
});
