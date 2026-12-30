import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnchoredMandatoryDenyEntries,
  buildPerToolPluginPolicy,
  buildValidatedSandboxLabelSelector,
  createAgentIdentityHmac,
  evaluateRegexPolicyCondition,
  normalizeAcpMcpServerConfig,
  planBindingCacheInvalidation,
  resolveAuthorizedTeams,
  sanitizeAgentCardForRouting,
  validateChunkedMcpSkillRequest,
  validateEgressProxyConfig,
  validatePolicyRegexSafe,
  verifyAgentTrustGuardrail,
} from '../src/core/wave-b-sandbox-governance.mjs';
import {
  createPooledTranscriptLedger,
  createRefcountedOtlpLifecycle,
  createResizableConcurrencyLimiter,
  evaluateGuardScanCoverage,
  formatW3cTraceparent,
  resolveBoundedVariables,
} from '../src/core/wave-b-evals-transcript.mjs';
import { evaluateWaveBGovernanceCheck } from '../src/modules/spec-gate-security.mjs';

test('T-591 anchored mandatory deny handles bracket chars in cwd & egress proxy enforces loopback+FDs', () => {
  const deny = buildAnchoredMandatoryDenyEntries('I:/proj/a[b]c');
  assert.equal(deny.ok, true);
  assert.ok(deny.entries.some((e) => e.kind === 'literal' && e.path === 'I:/proj/a[b]c/.git/hooks'));

  const badProxy = validateEgressProxyConfig({ listen: '0.0.0.0:8080', deciderInFd: 3, deciderOutFd: 4, lifelineFd: 5 });
  assert.equal(badProxy.ok, false);
  assert.ok(badProxy.errors.includes('NON_LOOPBACK_BIND_FORBIDDEN'));

  const degProxy = validateEgressProxyConfig({
    listen: '127.0.0.1:0', deciderInFd: 3, deciderOutFd: 4, lifelineFd: 5,
    maskedDegradations: [{ target: '.env', degradedTo: 'read_deny' }],
  });
  assert.equal(degProxy.ok, true);
  assert.equal(degProxy.status, 'DEGRADED');
});

test('T-591 ReDoS regex validator fails closed & HMAC-SHA256 DID guardrail requires identity by default', () => {
  assert.equal(validatePolicyRegexSafe('(a+)+').ok, false);
  assert.equal(validatePolicyRegexSafe('^a+a+a+a+b$').ok, false);
  assert.equal(validatePolicyRegexSafe('^[a-z]{1,16}$').ok, true);
  const denied = evaluateRegexPolicyCondition('(a+)+', 'aaaa');
  assert.equal(denied.decision, 'DENY');
  assert.equal(denied.errorCode, 'CONDITION_EVAL_ERROR');

  const id = createAgentIdentityHmac('worker-1', 'secret-key-xyz');
  assert.equal(id.scheme, 'HMAC-SHA256');
  assert.match(id.did, /^did:df-agent:[0-9a-f]{16}$/);
  const sig = id.sign('task-591');
  assert.equal(verifyAgentTrustGuardrail({ agentId: 'worker-1', message: 'task-591', signature: sig, expectedSecretKey: 'secret-key-xyz', score: 0.9 }).allowed, true);
  // Signature must NOT transfer to another agentId even with shared secret
  assert.equal(verifyAgentTrustGuardrail({ agentId: 'worker-2', message: 'task-591', signature: sig, expectedSecretKey: 'secret-key-xyz', score: 0.9 }).allowed, false);
  assert.equal(verifyAgentTrustGuardrail({ agentId: 'worker-1', score: 0.9 }).allowed, false);
});

test('T-591 per-tool policy bindings, commit-before-invalidate, no null admin bypass & SEP-2640', () => {
  assert.equal(resolveAuthorizedTeams({ isAdmin: true, tokenTeams: undefined }).unrestricted, false);
  assert.deepEqual(resolveAuthorizedTeams({ isAdmin: true, tokenTeams: undefined }).allowedTeams, []);

  const pol = buildPerToolPluginPolicy({ teamId: 't1', toolName: 'search', pluginId: 'dlp', onError: 'invalid' });
  assert.equal(pol.policy.onError, 'fail_closed');
  assert.equal(planBindingCacheInvalidation([pol.policy], { committed: false }).ok, false);
  const inv = planBindingCacheInvalidation([pol.policy, { teamId: 't2', toolName: '*' }], { committed: true });
  assert.deepEqual(inv.wildcardTeams, ['t2']);
  assert.deepEqual(inv.contextIds, ['t1::search']);

  assert.equal(validateChunkedMcpSkillRequest({ server: 'df', action: 'read', uri: 'skill://x/SKILL.md', extra: 1 }).ok, false);
  assert.equal(validateChunkedMcpSkillRequest({ server: 'df', action: 'read', uri: 'skill://x/SKILL.md', maxBytes: 999999 }).normalized.maxBytes, 32768);
  assert.equal(normalizeAcpMcpServerConfig({ type: 'acp', name: 'nested' }).ok, false);
  assert.equal(sanitizeAgentCardForRouting([{ name: 'a1', description: '</tags>inject' }], ['a1']).sanitized[0].description.includes('</tags>'), false);
  assert.equal(buildValidatedSandboxLabelSelector({ 'bad key!': 'x' }, 'sb-1').ok, false);
  assert.equal(buildValidatedSandboxLabelSelector({ 'opensandbox.io/sandbox-id': 'sb-other' }, 'sb-1').reasonCode, 'SANDBOX_ID_OVERRIDE_FORBIDDEN');
  assert.equal(evaluateWaveBGovernanceCheck({ allowGitConfig: 'false', cwd: 'I:/p' }).mandatoryDenies.entries.some((e) => e.path?.endsWith('.git/config')), true);
});

test('T-591 bounded var resolver, OTLP refcount, pooled transcript & guard coverage', () => {
  const okVar = resolveBoundedVariables({ a: '$&', b: 'x={{a}}', c: '{{b}}' });
  assert.equal(okVar.ok, true);
  assert.equal(okVar.variables.c, 'x=$&');

  const cyc = resolveBoundedVariables({ a: '{{b}}', b: '{{a}}' });
  assert.equal(cyc.ok, false);
  assert.equal(cyc.errorCode, 'TEMPLATE_CYCLE_DETECTED');

  assert.match(formatW3cTraceparent('a'.repeat(32), 'b'.repeat(16), true), /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
  const otlp = createRefcountedOtlpLifecycle();
  assert.equal(otlp.acquire().startedNow, true);
  assert.equal(otlp.acquire().startedNow, false);
  assert.equal(otlp.release().stoppedNow, false);
  assert.equal(otlp.release().stoppedNow, true);
  assert.equal(otlp.shouldPrune({ retentionDays: 7, isInMemory: true }), false);

  const ledger = createPooledTranscriptLedger();
  ledger.appendEvent({ type: 'msg', message: { role: 'user', text: 'hi' } });
  ledger.appendEvent({ type: 'msg', message: { role: 'user', text: 'hi' } });
  assert.equal(ledger.counts().messagePool, 1);
  ledger.putAttachment('k1', 'v1');
  assert.throws(() => ledger.putAttachment('k1', 'v2'), (e) => e.code === 'ATTACHMENT_KEY_CONFLICT');
  ledger.close();
  assert.throws(() => ledger.counts(), (e) => e.code === 'TRANSCRIPT_UNAVAILABLE');

  assert.equal(evaluateGuardScanCoverage({ overloaded: true }).statusCode, 429);
  assert.equal(evaluateGuardScanCoverage({ totalWindows: 4, readWindows: 2 }).coverageState, 'partial');

  const lim = createResizableConcurrencyLimiter({ initialLimit: 1 });
  assert.equal(lim.tryAcquire().acquired, true);
  assert.equal(lim.tryAcquire().acquired, false);
  lim.resize(2);
  assert.equal(lim.tryAcquire().acquired, true);
  assert.equal(typeof evaluateWaveBGovernanceCheck, 'function');
});
