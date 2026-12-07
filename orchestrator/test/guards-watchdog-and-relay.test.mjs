import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  QuotaGuard,
  checkHourlyBillingDrift,
  estimateEmpiricalBayesEta,
} from '../src/guards/quota-guard.mjs';
import {
  MAX_HANDOFF_CAPSULE_TOKENS,
  PINNED_OPENING_CHARS,
  executeSeamlessRelay,
  isChannelCompatibleForDataClass,
} from '../src/guards/seamless-relay.mjs';
import { evaluateWasteSignals } from '../src/guards/waste-monitor.mjs';
import { TWELVE_SRE_STOP_RULES, evaluateTwelveSreStopRules } from '../src/guards/stop-rules.mjs';
import {
  WatchdogSupervisor,
  resolveGovernanceRoleScope,
  runWatchdogBehavioralEval,
} from '../src/watchdog/supervisor-tiers.mjs';
import {
  buildSanitizedGenAiSpan,
  createVerifiableSessionReceipt,
} from '../src/telemetry/otel-exporter.mjs';
import { AuditTailLedger } from '../src/telemetry/audit-tail.mjs';

test('T-281 #1: QuotaGuard hysteresis (RED at 9%, recover only >=35% after 15m), Empirical Bayes ETA, and >3% billing drift P1', () => {
  const qg = new QuotaGuard({ cooldownMs: 15 * 60 * 1000 });
  const t0 = 1_700_000_000_000;
  assert.equal(qg.updateQuota('codex-cli', 50, t0).level, 'GREEN');

  const red = qg.updateQuota('codex-cli', 9, t0 + 1000);
  assert.equal(red.level, 'RED');
  assert.equal(red.relayTriggered, true);

  // At 36% only 2 minutes later -> stays RED (cooldown hysteresis prevents thrash)
  const stillCooling = qg.updateQuota('codex-cli', 36, t0 + 2 * 60 * 1000);
  assert.equal(stillCooling.level, 'RED');
  assert.equal(stillCooling.inCooldownRecovery, true);

  // At 32% after 20 minutes -> still not >=35%, stays RED
  const below35 = qg.updateQuota('codex-cli', 32, t0 + 20 * 60 * 1000);
  assert.equal(below35.level, 'RED');

  // At 38% after 20 minutes -> recovers cleanly to GREEN
  const recovered = qg.updateQuota('codex-cli', 38, t0 + 20 * 60 * 1000);
  assert.equal(recovered.level, 'GREEN');

  const etaCold = estimateEmpiricalBayesEta({
    samples: [1, 2, 3],
    criticalPathSteps: [
      { kind: 'agent', baseHours: 2, sigma: 0.5 },
      { kind: 'review', baseHours: 1, sigma: 0.3 },
      { kind: 'human', baseHours: 0.5, sigma: 0.2 },
    ],
  });
  assert.equal(etaCold.iterations, 2000);
  assert.equal(etaCold.statusBadge, 'CALIBRATING (n < 15)');
  assert.ok(etaCold.p95Hours >= etaCold.p80Hours && etaCold.p80Hours >= etaCold.p50Hours);

  const etaWarm = estimateEmpiricalBayesEta({
    samples: Array.from({ length: 16 }, () => 2),
    criticalPathSteps: [{ kind: 'agent', baseHours: 2, sigma: 0.5 }],
  });
  assert.equal(etaWarm.statusBadge, 'CALIBRATED');

  assert.equal(checkHourlyBillingDrift({ estimatedUsd: 10, billedUsd: 10.2 }).drifted, false);
  assert.equal(checkHourlyBillingDrift({ estimatedUsd: 10, billedUsd: 10.6 }).severity, 'P1');
});

test('T-281 #2: Seamless Relay (9% RED -> refs/relay + Handoff <= 800t + PINNED_OPENING_CHARS + dataClass firewall) & Waste Monitor + 12 Stop Rules', () => {
  assert.equal(isChannelCompatibleForDataClass('CLI', 'NDA', false), false);
  assert.equal(isChannelCompatibleForDataClass('API', 'NDA', true), true);
  assert.equal(isChannelCompatibleForDataClass('LOCAL', 'SECRET_LOCAL_ONLY', false), true);

  // NDA cannot relay to non-ZDR CLI
  assert.throws(
    () => executeSeamlessRelay({
      taskId: 'T-900',
      fromChannel: 'API',
      dataClass: 'NDA',
      checkpointSha: 'deadbeef',
      targetCandidates: [{ providerId: 'codex', channel: 'CLI', enabled: true, healthLight: 'GREEN', zdrCompliant: false }],
    }),
    (err) => err.code === 'ERR_NO_RELAY_TARGET_FOR_DATA_CLASS',
  );

  const relay = executeSeamlessRelay({
    taskId: 'T-901',
    fromChannel: 'CLI',
    dataClass: 'INTERNAL',
    checkpointSha: 'abc1234',
    openingPrompt: 'O'.repeat(9000),
    recentHistory: 'H'.repeat(5000),
    locks: ['orchestrator/src/a.mjs'],
    targetCandidates: [
      { providerId: 'broken', channel: 'API', enabled: true, healthLight: 'RED' },
      { providerId: 'openrouter', channel: 'API', enabled: true, healthLight: 'GREEN' },
    ],
  });
  assert.equal(relay.relayed, true);
  assert.equal(relay.relayRef, 'refs/relay/T-901');
  assert.equal(relay.target.providerId, 'openrouter');
  assert.equal(relay.pinnedOpening.length, PINNED_OPENING_CHARS);
  assert.ok(relay.capsule.omittedBefore > 0);
  assert.ok(relay.capsule.capsuleTokens <= MAX_HANDOFF_CAPSULE_TOKENS);

  const wasteOsc = evaluateWasteSignals({
    errorFingerprints: ['E1', 'E1', 'E1'],
    diffHashes: ['h1', 'h2', 'h1', 'h3', 'h1'],
    actionObservationPairs: [
      { a: 'read', o: 'err' },
      { a: 'read', o: 'err' },
      { a: 'read', o: 'err' },
      { a: 'read', o: 'err' },
    ],
  });
  assert.equal(wasteOsc.shouldStop, true);
  assert.ok(wasteOsc.triggers.some((x) => x.signal === 'stuck_x4_loop'));

  assert.equal(TWELVE_SRE_STOP_RULES.length, 12);
  const sre = evaluateTwelveSreStopRules({ budgetPressure: 0.7, acCompletedRatio: 0.3, billingDriftRatio: 0.05 });
  assert.equal(sre.stopTriggered, true);
  assert.ok(sre.triggeredRules.includes('SR-03_BUDGET_PRESSURE_LOW_AC'));
});

test('T-281 #3: 3-Tier Watchdog + Boot + Behavioral Eval, OTel 7-tuple allowlist redaction & tamper-evident AuditTailLedger', (t) => {
  assert.equal(resolveGovernanceRoleScope('hq-chief').scope, 'PORTFOLIO_TOWN');
  assert.equal(resolveGovernanceRoleScope('proj1-witness').scope, 'PROJECT_RIG');
  assert.equal(runWatchdogBehavioralEval().passed, true);

  const correlation = {
    project_id: 'p1',
    task_id: 'T-281',
    run_id: 'r1',
    assignment_id: 'a1',
    attempt_id: '1',
    provider_call_id: 'call-1',
    commit_sha: 'abc1234',
  };
  const span = buildSanitizedGenAiSpan({
    name: 'gen_ai.codex',
    correlation,
    attributes: {
      'gen_ai.system': 'openai',
      'gen_ai.request.model': 'gpt-6.2-sol',
      rawPromptSecret: ['sk', 'secret-value-1234567890'].join('-'),
      'df.status': `token=${['sk', 'leak123456789012'].join('-')} mail=user@example.com`,
    },
  });
  assert.equal(span.attributes.rawPromptSecret, undefined);
  assert.ok(span.droppedAttributes.includes('rawPromptSecret'));
  assert.equal(span.attributes['df.status'].includes('leak1234'), false);
  assert.equal(span.attributes['df.status'].includes('user@example.com'), false);

  const receipt = createVerifiableSessionReceipt({ correlation, outcome: 'completed' });
  assert.match(receipt.receiptSha256, /^[0-9a-f]{64}$/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't281-audit-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const auditFile = path.join(tmpDir, 'audit-tail.ndjson');
  const ledger = new AuditTailLedger(auditFile);
  ledger.appendEvent({ event: 'DISPATCH', taskId: 'T-281' });
  ledger.appendEvent({ event: 'COMPLETE', taskId: 'T-281' });
  ledger.appendEvent({ event: 'MERGE', taskId: 'T-281' });
  assert.equal(ledger.verifyChain().ok, true);

  // Tamper line 2 -> verifyChain detects EVENT_PAYLOAD_TAMPERED
  const origLines = fs.readFileSync(auditFile, 'utf8').trim().split('\n');
  const tampered = [...origLines];
  const parsed2 = JSON.parse(tampered[1]);
  parsed2.event.taskId = 'T-999';
  tampered[1] = JSON.stringify(parsed2);
  fs.writeFileSync(auditFile, tampered.join('\n') + '\n', 'utf8');
  assert.equal(ledger.verifyChain().ok, false);
  assert.equal(ledger.verifyChain().brokenAtLine, 2);

  // Delete line 2 -> verifyChain detects missing seq / line deletion
  fs.writeFileSync(auditFile, [origLines[0], origLines[2]].join('\n') + '\n', 'utf8');
  assert.equal(ledger.verifyChain().ok, false);
  assert.equal(ledger.verifyChain().reason, 'MISSING_OR_REORDERED_SEQ');

  // Truncate last line -> verifyChain detects AUDIT_SUFFIX_TRUNCATED via high-water mark
  fs.writeFileSync(auditFile, [origLines[0], origLines[1]].join('\n') + '\n', 'utf8');
  assert.equal(ledger.verifyChain().ok, false);
  assert.equal(ledger.verifyChain().reason, 'AUDIT_SUFFIX_TRUNCATED');

  // Hardened regressions: RESTRICTED dataClass blocked on non-ZDR API, OTel Bearer/github_pat_ redacted in receipt, Witness null previousCursor, QuotaGuard escalation reset
  assert.throws(
    () => executeSeamlessRelay({
      taskId: 'T-902',
      fromChannel: 'LOCAL',
      dataClass: 'RESTRICTED',
      checkpointSha: 'abc',
      targetCandidates: [{ providerId: 'cli-1', channel: 'CLI', enabled: true, healthLight: 'GREEN', zdrCompliant: false }],
    }),
    (err) => err.code === 'ERR_NO_RELAY_TARGET_FOR_DATA_CLASS',
  );
  const cleanReceipt = createVerifiableSessionReceipt({
    correlation: { ...correlation, task_id: ['github', 'pat', '1234567890abcdef123456'].join('_') },
    outcome: 'Bearer topsecretbearer123456',
  });
  assert.equal(cleanReceipt.correlation.task_id.includes('1234567890abcdef'), false);
  assert.equal(cleanReceipt.outcome.includes('topsecretbearer'), false);

  const sup = new WatchdogSupervisor();
  const wRes = sup.runWitnessCycle({ runs: [{ runId: 'r-stale', lastHeartbeatMs: 0, progressCursor: 0 }], nowMs: 200000 });
  assert.equal(wRes[0].status, 'STALLED_NEEDS_DEACON');

  const qg2 = new QuotaGuard({ cooldownMs: 10000 });
  qg2.updateQuota('ch', 20, 1000); // AMBER at 1000ms
  qg2.updateQuota('ch', 0, 20000); // Escalates to BLACK at 20000ms -> resets cooldown
  assert.equal(qg2.updateQuota('ch', 40, 20500).level, 'BLACK'); // stays BLACK because only 500ms since escalation
});
