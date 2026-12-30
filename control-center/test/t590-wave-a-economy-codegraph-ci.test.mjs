import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeSecretSafeTaskFingerprint,
  deriveLengthFramedCacheKey,
  evaluateMultiSignalRoute,
  injectPromptCacheBreakpoints,
  MAX_CACHE_BREAKPOINTS,
} from '../src/core/wave-a-economy-cache.mjs';
import {
  computeDelimiterAwareStructuralDiff,
  getLanguageSyntaxConfig,
} from '../src/core/structural-ast-diff.mjs';
import { extractDiagramGraphEdges, extractFileGraph } from '../src/core/code-graph-parser.mjs';
import { claimPublicationFence, openCodeGraphStore } from '../src/core/code-graph-store.mjs';
import { readTokenCraftSummary } from '../src/core/token-craft-telemetry.mjs';
import { checkPrReleaseReadiness } from '../src/modules/pr-release-gate.mjs';

test('T-590 length-framed cache key prevents delimiter collisions (DF-SEC-70)', () => {
  const k1 = deriveLengthFramedCacheKey('v1', ['a|b', 'c']);
  const k2 = deriveLengthFramedCacheKey('v1', ['a', 'b|c']);
  const k3 = deriveLengthFramedCacheKey('v2', ['a|b', 'c']);
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.match(k1, /^[0-9a-f]{64}$/);
});

test('T-590 CoW prompt-cache injector respects opt-in, cap=4, skipIndex & leaves input immutable (DF-TOK-14, AP-095)', () => {
  const shared = [
    { role: 'system', content: 'static rules' },
    { role: 'system', content: 'gateway ephemeral' },
    { role: 'user', content: [{ type: 'text', text: 'hello' }] },
  ];
  const noCfg = injectPromptCacheBreakpoints({ config: null, messages: shared, supportsCaching: true, headerAutoInjectOverride: true });
  assert.equal(noCfg.injectedCount, 0);
  assert.equal(noCfg.skippedReason, 'no_config');

  const noOptIn = injectPromptCacheBreakpoints({ config: { autoInject: false }, messages: shared, supportsCaching: true, headerAutoInjectOverride: true });
  assert.equal(noOptIn.injectedCount, 0);
  assert.equal(noOptIn.skippedReason, 'opt_in_disabled');

  const noCap = injectPromptCacheBreakpoints({ config: { autoInject: true }, messages: shared, supportsCaching: false });
  assert.equal(noCap.injectedCount, 0);
  assert.equal(noCap.skippedReason, 'model_capability_unsupported');

  const injected = injectPromptCacheBreakpoints({
    config: { injectionIndices: [0, 1, 2, 3, 4], ttl: '5m' },
    messages: shared,
    skipIndex: 1,
    supportsCaching: true,
  });
  assert.equal(injected.injectedCount, 2);
  assert.ok(injected.injectedCount <= MAX_CACHE_BREAKPOINTS);
  // Original shared slice must be completely untouched for fallback chains
  assert.equal(typeof shared[0].content, 'string');
  assert.equal(shared[2].content[0].cache_control, undefined);
  // Skipped gateway message stays unmarked
  assert.equal(typeof injected.messages[1].content, 'string');
  assert.equal(injected.messages[0].content[0].cache_control.ttl, '5m');
});

test('T-590 multi-signal router returns trace trees and 429 on guard overload (DF-TOK-15, AP-096)', () => {
  const overloaded = evaluateMultiSignalRoute({ guardOverloaded: true, decisions: [{ name: 'fast', rules: [] }] });
  assert.equal(overloaded.ok, false);
  assert.equal(overloaded.statusCode, 429);
  assert.equal(overloaded.retryable, true);

  const res = evaluateMultiSignalRoute({
    signals: { domains: ['backend'], complexity: ['low'], keywords: ['lint'] },
    decisions: [
      { name: 'heavy', priority: 10, modelTier: 'pro', rules: [{ type: 'complexity', value: 'high' }] },
      { name: 'fast-lint', priority: 5, modelTier: 'flash', rules: [{ type: 'domain', value: 'backend' }, { type: 'complexity', value: 'low' }] },
    ],
    trace: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.selected.name, 'fast-lint');
  assert.equal(res.decisionTraces.length, 2);
});

test('T-590 secret-safe task fingerprint hashes env values, rejects .env & blocks failed deps (DF-REL-36, DF-REL-37, AP-107)', () => {
  const fpA = computeSecretSafeTaskFingerprint({
    taskId: 'cc:test',
    args: ['--b', '--a'],
    inputFiles: [{ path: 'src/index.mjs', sha256: 'abc' }],
    inputEnv: { API_SECRET: 'super-secret-value-123' },
    depStates: [
      { target: 'build', type: 'required', cacheStrategy: 'Hash', state: 'Passed', hash: 'h1' },
      { target: 'cleanup', type: 'cleanup', cacheStrategy: 'Hash', state: 'Failed', hash: 'h2' },
    ],
  });
  assert.equal(fpA.cacheable, true);
  assert.ok(fpA.fingerprint);
  assert.equal(JSON.stringify(fpA).includes('super-secret-value-123'), false);

  const badEnv = computeSecretSafeTaskFingerprint({
    taskId: 'cc:test',
    inputFiles: [{ path: '.env.local', sha256: 'zzz' }],
  });
  assert.equal(badEnv.cacheable, false);
  assert.deepEqual(badEnv.rejectedSecretPaths, ['.env.local']);

  const failedDep = computeSecretSafeTaskFingerprint({
    taskId: 'cc:test',
    depStates: [{ target: 'lint', type: 'required', cacheStrategy: 'Hash', state: 'Failed' }],
  });
  assert.equal(failedDep.cacheable, false);
});

test('T-590 delimiter-aware structural diff catches (a b c) vs (a b) c & respects Python tuples (DF-OSN-07, DF-OBS-32, AP-090)', () => {
  assert.equal(getLanguageSyntaxConfig('js'), getLanguageSyntaxConfig('js'));
  const shift = computeDelimiterAwareStructuralDiff('(a b c)', '(a b) c', { lang: 'js' });
  assert.equal(shift.semanticallyEqual, false);
  assert.ok(shift.delimiterBoundaryShifts > 0);

  const fmtOnly = computeDelimiterAwareStructuralDiff('[1, 2]', '[1, 2,]', { lang: 'js', ignoreTrailingTokens: true });
  assert.equal(fmtOnly.semanticallyEqual, true);

  const pyTuple = computeDelimiterAwareStructuralDiff('(1)', '(1,)', { lang: 'py', ignoreTrailingTokens: true });
  assert.equal(pyTuple.semanticallyEqual, false);

  const exact = computeDelimiterAwareStructuralDiff('a()', 'a()', { exactSecurityMode: true });
  assert.equal(exact.fallbackToLineDiff, true);
  assert.equal(exact.reason, 'EXACT_SECURITY_MODE');
});

test('T-590 diagram edge pass & exclusive publication fence (DF-MEM-15, DF-OBS-31)', () => {
  const md = '# Arch\n```mermaid\nflowchart LR\n  A[Client] --> B[Gateway]\n  B -.-> C[SQLite]\n```\n';
  const diag = extractDiagramGraphEdges(md, 'docs/arch.md');
  assert.equal(diag.diagrams.length, 1);
  assert.equal(diag.arrows.length, 2);
  assert.equal(extractFileGraph('docs/arch.md', md).diagrams.length, 1);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t590-fence-'));
  try {
    const fence = path.join(tmp, 'publish.fence');
    assert.equal(claimPublicationFence(fence).claimed, true);
    assert.equal(claimPublicationFence(fence).claimed, false);
    const store = openCodeGraphStore(tmp, { dbPath: path.join(tmp, 'graph.sqlite') });
    store.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-590 token-craft reports uninitialized hint cleanly & pr-release-gate exposes structural diff helper', () => {
  const missing = readTokenCraftSummary({ dbPath: path.join(os.tmpdir(), 'nonexistent-t590-ccr.sqlite') });
  assert.equal(missing.available, false);
  assert.equal(typeof missing.fallbackHint, 'string');
  assert.equal(typeof checkPrReleaseReadiness, 'function');
});
