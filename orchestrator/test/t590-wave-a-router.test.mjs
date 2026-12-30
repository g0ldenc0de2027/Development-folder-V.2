import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMultiSignalRoutingDecision } from '../src/router/six-step-router.mjs';

test('T-590 orchestrator multi-signal routing returns trace and 429 overload guard', () => {
  const blocked = evaluateMultiSignalRoutingDecision({ guardOverloaded: true, decisions: [] });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.retryable, true);

  const res = evaluateMultiSignalRoutingDecision({
    signals: { domains: ['ui'], complexity: ['high'] },
    decisions: [
      { name: 'ui-pro', priority: 10, modelTier: 'pro', rules: [{ type: 'domain', value: 'ui' }, { type: 'complexity', value: 'high' }] },
      { name: 'fallback', priority: 1, modelTier: 'flash', rules: [{ type: 'domain', value: 'ui' }] },
    ],
    trace: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.selected.name, 'ui-pro');
  assert.equal(res.decisionTraces.length, 2);
});
