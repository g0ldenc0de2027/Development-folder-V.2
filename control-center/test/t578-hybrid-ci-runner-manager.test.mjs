import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateSelfHostedRunnerSafety,
  formatRunnerInventory,
  resolveCiStrategy,
  validateIsolatedRunnerDir,
  validateRunnerLabel,
  validateRunnerRepoSlug,
} from '../src/core/self-hosted-runner-policy.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';

test('T-578 repo slug, label, and isolated runner directory validators fail closed', () => {
  assert.equal(validateRunnerRepoSlug('acme/private-app').ok, true);
  assert.equal(validateRunnerRepoSlug('acme/../../evil').ok, false);
  assert.equal(validateRunnerRepoSlug('no-slash').ok, false);
  assert.equal(validateRunnerRepoSlug('acme/has space').ok, false);

  assert.equal(validateRunnerLabel('radarscout-win').ok, true);
  assert.equal(validateRunnerLabel('Bad_Label').ok, false);
  assert.equal(validateRunnerLabel('x').ok, false);

  assert.equal(validateIsolatedRunnerDir('/opt/actions-runner/my-app').ok, true);
  assert.equal(validateIsolatedRunnerDir('relative/runner').ok, false);
  assert.equal(validateIsolatedRunnerDir('\\\\server\\share\\runner').ok, false);
  assert.equal(validateIsolatedRunnerDir('/').ok, false);
  assert.equal(validateIsolatedRunnerDir('D:\\').ok, false);
  assert.equal(validateIsolatedRunnerDir('/tmp/../escape').ok, false);
  assert.equal(validateIsolatedRunnerDir('/repo/.git/runner').ok, false);
});

test('T-578 evaluateSelfHostedRunnerSafety strictly forbids PUBLIC, INTERNAL and unverified repos', () => {
  const pub = evaluateSelfHostedRunnerSafety({ repoSlug: 'acme/open', isPrivate: false, visibility: 'PUBLIC', action: 'drain' });
  assert.equal(pub.allowed, false);
  assert.equal(pub.code, 'PUBLIC_REPO_SELF_HOSTED_FORBIDDEN');
  assert.equal(pub.severity, 'critical');

  const internal = evaluateSelfHostedRunnerSafety({ repoSlug: 'acme/int', isPrivate: true, visibility: 'INTERNAL', action: 'drain' });
  assert.equal(internal.allowed, false);
  assert.equal(internal.code, 'PUBLIC_REPO_SELF_HOSTED_FORBIDDEN');

  const unverified = evaluateSelfHostedRunnerSafety({ repoSlug: 'acme/unknown', isPrivate: undefined, visibility: '', action: 'drain' });
  assert.equal(unverified.allowed, false);
  assert.equal(unverified.code, 'REPO_VISIBILITY_UNVERIFIED');

  const ok = evaluateSelfHostedRunnerSafety({
    repoSlug: 'acme/priv',
    isPrivate: true,
    visibility: 'PRIVATE',
    runnerDir: '/opt/actions-runner/priv',
    action: 'drain',
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.code, 'PRIVATE_REPO_VERIFIED');
});

test('T-578 resolveCiStrategy routes by visibility, GitHub plan, and quota health', () => {
  const pub = resolveCiStrategy({ repoSlug: 'acme/pub', isPrivate: false, visibility: 'PUBLIC', githubPlan: 'free' });
  assert.equal(pub.mode, 'cloud-public');
  assert.equal(pub.factoryRunnerMode, 'cloud');
  assert.equal(pub.selfHostedAllowed, false);

  const unv = resolveCiStrategy({ repoSlug: 'acme/u', isPrivate: undefined, visibility: 'UNKNOWN', githubPlan: 'free' });
  assert.equal(unv.mode, 'cloud-lean');
  assert.equal(unv.selfHostedAllowed, false);
  assert.equal(unv.reasonCode, 'VISIBILITY_UNVERIFIED_FAIL_CLOSED');

  const privFree = resolveCiStrategy({ repoSlug: 'acme/pf', isPrivate: true, visibility: 'PRIVATE', githubPlan: 'free' });
  assert.equal(privFree.mode, 'hybrid-private');
  assert.equal(privFree.factoryRunnerMode, 'hybrid-private');
  assert.equal(privFree.selfHostedAllowed, true);
  assert.equal(privFree.reasonCode, 'PRIVATE_FREE_QUOTA');

  const privProBilling = resolveCiStrategy({ repoSlug: 'acme/pb', isPrivate: true, visibility: 'PRIVATE', githubPlan: 'pro', billingBlocked: true });
  assert.equal(privProBilling.mode, 'hybrid-private');
  assert.equal(privProBilling.reasonCode, 'PRIVATE_BILLING_LIMIT');

  const privProStorage = resolveCiStrategy({ repoSlug: 'acme/ps', isPrivate: true, visibility: 'PRIVATE', githubPlan: 'pro', storageBlocked: true });
  assert.equal(privProStorage.mode, 'hybrid-private');
  assert.equal(privProStorage.reasonCode, 'PRIVATE_STORAGE_LIMIT');

  const privProHealthy = resolveCiStrategy({ repoSlug: 'acme/pp', isPrivate: true, visibility: 'PRIVATE', githubPlan: 'pro' });
  assert.equal(privProHealthy.mode, 'cloud-lean');
  assert.equal(privProHealthy.factoryRunnerMode, 'cloud-lean');
  assert.equal(privProHealthy.selfHostedAllowed, true);
});

test('T-578 formatRunnerInventory normalizes runner counts and labels', () => {
  const inv = formatRunnerInventory(
    [
      { id: 1, name: 'win-a', status: 'online', busy: true, os: 'Windows', labels: [{ name: 'self-hosted' }, 'priv-win'] },
      { id: 2, name: 'win-b', status: 'offline', busy: false, os: 'Windows', labels: [{ name: 'priv-win' }] },
    ],
    { nowIso: '2026-12-27T13:00:00Z' },
  );
  assert.equal(inv.total, 2);
  assert.equal(inv.online, 1);
  assert.equal(inv.offline, 1);
  assert.equal(inv.busy, 1);
  assert.deepEqual(inv.items[0].labels, ['self-hosted', 'priv-win']);
  assert.equal(inv.checkedAtUtc, '2026-12-27T13:00:00Z');
});

test('T-578 tool-auth-policy classifies app_self_hosted_runner_action correctly', () => {
  assert.equal(resolveToolAuthClass('app_self_hosted_runner_action', { action: 'status' }).authClass, 'authenticated-read');
  assert.equal(resolveToolAuthClass('app_self_hosted_runner_action', { action: 'preflight' }).authClass, 'authenticated-read');
  assert.equal(resolveToolAuthClass('app_self_hosted_runner_action', { action: 'drain' }).authClass, 'confirmed-write');
  assert.equal(resolveToolAuthClass('app_self_hosted_runner_action', { action: 'unknown' }).authClass, 'authenticated-write');
});

test('T-578 pr-release-gate blocks drain on PUBLIC repos and permits drain on PRIVATE repos', async () => {
  const mod = createPrReleaseGateModule();
  const tool = mod.tools.find((t) => t.name === 'app_self_hosted_runner_action');
  assert.ok(tool, 'tool must be registered');

  let runnerCalled = 0;
  const pubRes = await tool.handler(
    { action: 'drain', repoSlug: 'acme/public-repo' },
    {
      roots: { v2Root: '/repo' },
      ghExecutor: async (args) => {
        if (args[0] === 'repo') return { stdout: JSON.stringify({ isPrivate: false, visibility: 'PUBLIC' }) };
        if (args[0] === 'api' && args[1] === 'user') return { stdout: 'free\n' };
        return { stdout: '{}' };
      },
      runnerExecutor: async () => {
        runnerCalled += 1;
        return { stdout: 'should-not-run' };
      },
    },
  );
  assert.equal(pubRes.ok, false);
  assert.equal(pubRes.code, 'PUBLIC_REPO_SELF_HOSTED_FORBIDDEN');
  assert.equal(pubRes.strategy.mode, 'cloud-public');
  assert.equal(runnerCalled, 0);

  const auditCalls = [];
  const privRes = await tool.handler(
    { action: 'status', repoSlug: 'acme/private-repo' },
    {
      roots: { v2Root: '/repo' },
      ghExecutor: async (args) => {
        if (args[0] === 'repo') return { stdout: JSON.stringify({ isPrivate: true, visibility: 'PRIVATE' }) };
        if (args[0] === 'api' && args[1] === 'user') return { stdout: JSON.stringify({ login: 'acme', plan: 'free' }) };
        if (args[0] === 'api' && args[1].endsWith('/actions/runners')) {
          return { stdout: JSON.stringify({ runners: [{ id: 7, name: 'priv-win', status: 'offline', busy: false, os: 'Windows', labels: [{ name: 'priv-win' }] }] }) };
        }
        return { stdout: '{}' };
      },
    },
  );
  assert.equal(privRes.ok, true);
  assert.equal(privRes.strategy.mode, 'hybrid-private');
  assert.equal(privRes.runners.offline, 1);

  const drainRes = await tool.handler(
    { action: 'drain', repoSlug: 'acme/private-repo', idleTimeoutSec: 15, maxWaitSec: 120 },
    {
      roots: { v2Root: '/repo' },
      store: { appendOperatorAudit: async (...a) => auditCalls.push(a) },
      ghExecutor: async (args) => {
        if (args[0] === 'repo') return { stdout: JSON.stringify({ isPrivate: true, visibility: 'PRIVATE' }) };
        if (args[0] === 'api' && args[1] === 'user') return { stdout: JSON.stringify({ login: 'acme', plan: 'free' }) };
        return { stdout: '{}' };
      },
      runnerExecutor: async () => {
        runnerCalled += 1;
        return { stdout: 'drained-ok' };
      },
    },
  );
  assert.equal(drainRes.ok, true);
  assert.equal(runnerCalled, 1);
  assert.equal(auditCalls.length, 1);

  const summary = await mod.getSummary({ roots: { v2Root: '/repo' }, options: { skipExternalPrFetch: true } });
  assert.equal(summary.data.runnerManager.strategy.mode, 'hybrid-private');

  // Verify org-owned private repo resolves org plan, not personal user plan, and clears cross-repo stale inventory
  const orgDrainRes = await tool.handler(
    { action: 'drain', repoSlug: 'corp-org/private-svc', idleTimeoutSec: 15, maxWaitSec: 120 },
    {
      roots: { v2Root: '/repo' },
      store: { appendOperatorAudit: async (...a) => auditCalls.push(a) },
      ghExecutor: async (args) => {
        if (args[0] === 'repo') return { stdout: JSON.stringify({ isPrivate: true, visibility: 'PRIVATE' }) };
        if (args[0] === 'api' && args[1] === 'user') return { stdout: JSON.stringify({ login: 'personal-dev', plan: 'free' }) };
        if (args[0] === 'api' && args[1] === 'orgs/corp-org') return { stdout: 'team\n' };
        return { stdout: '{}' };
      },
      runnerExecutor: async () => ({ stdout: 'org-drained-ok' }),
    },
  );
  assert.equal(orgDrainRes.ok, true);
  assert.equal(orgDrainRes.githubPlan, 'team');
  assert.equal(orgDrainRes.strategy.mode, 'cloud-lean');
  const orgSummary = await mod.getSummary({ roots: { v2Root: '/repo' }, options: { skipExternalPrFetch: true } });
  assert.equal(orgSummary.data.runnerManager.runners, null);
});

test('T-615 IMM-08: t578 invokes app_self_hosted_runner_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const osMod = await import('node:os');
  const reg = new ModuleRegistry([createPrReleaseGateModule()]);
  const cryptoMod = await import('node:crypto');
  const token = cryptoMod.randomBytes(16).toString('hex');
  const res = await reg.invokeTool('app_self_hosted_runner_action', { action: 'status', repoSlug: 'owner/repo', _appToken: token }, { roots: { v2Root: osMod.tmpdir() }, sessionToken: token });
  assert.equal(res.repoSlug, 'owner/repo');
  await assert.rejects(
    () => reg.invokeTool('app_self_hosted_runner_action', { action: 'status', __bogusKey: 1, _appToken: token }, { roots: { v2Root: osMod.tmpdir() }, sessionToken: token }),
    /INVALID_TOOL_ARGS/,
  );
});
