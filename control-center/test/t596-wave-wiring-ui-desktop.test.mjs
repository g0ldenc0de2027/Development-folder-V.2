import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPooledTranscriptLedger,
  evaluateGuardScanCoverage,
  resolveBoundedVariables,
} from '../src/core/wave-b-evals-transcript.mjs';
import {
  evaluateHistoricalNegativeControl,
  evaluateRatchetingBaseline,
} from '../src/core/anti-theatre-evals.mjs';
import { buildCommandPaletteItems, renderCommandPaletteModal } from '../src/ui/command-palette.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '../src');

test('T-596 Semantic Shelfware Gate: all Wave A-D diagnostics are called inside live getSummary()', () => {
  const wiredChecks = [
    ['modules/usage-economics.mjs', 'buildWaveAEconomyDiagnostics('],
    ['modules/spec-gate-security.mjs', 'evaluateWaveBGovernanceCheck('],
    ['modules/spec-gate-security.mjs', 'buildWaveDSupplyChainDiagnostics('],
    ['modules/queue-workbenches.mjs', 'buildWaveCCockpitDiagnostics('],
    ['modules/knowledge-base.mjs', 'buildWaveCMemoryDiagnostics('],
    ['modules/pr-release-gate.mjs', 'checkPrReleaseReadiness('],
    ['modules/design-system.mjs', 'buildWaveDDesignVisualDiagnostics('],
  ];
  for (const [rel, callToken] of wiredChecks) {
    const src = fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');
    const summaryIdx = src.indexOf('async getSummary(');
    assert.ok(summaryIdx >= 0, `${rel} must define async getSummary()`);
    const summaryBody = src.slice(summaryIdx);
    const matches = src.split(callToken).length - 1;
    assert.ok(matches >= 2 || (rel.endsWith('pr-release-gate.mjs') && summaryBody.includes(callToken)),
      `${rel} must call ${callToken} inside getSummary() (not only export a dead helper)`);
    assert.ok(summaryBody.includes(callToken), `${rel} getSummary() must call ${callToken}`);
  }
});

test('T-596 Semantic Shelfware Gate: zero fake typeof === "function" readiness in modules/', () => {
  const modDir = path.join(SRC_ROOT, 'modules');
  for (const file of fs.readdirSync(modDir).filter((f) => f.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join(modDir, file), 'utf8');
    assert.equal(
      /Ready\s*:\s*typeof\s+\w+\s*===\s*['"]function['"]/.test(src),
      false,
      `${file} must not report fake readiness via typeof fn === "function"`,
    );
  }
});

test('T-596 wave-b-evals-transcript: read accessors, minCoverageRatio, UNRESOLVED_PLACEHOLDER & NON_CONVERGENT', () => {
  const ledger = createPooledTranscriptLedger();
  try {
    const idx = ledger.appendEvent({ type: 'tool', message: { text: 'hello' }, call: { name: 'ping' } });
    const ev = ledger.getEvent(idx);
    assert.equal(ev.type, 'tool');
    assert.deepEqual(ev.message, { text: 'hello' });
    assert.deepEqual(ledger.getMessage(ev.msgHash), { text: 'hello' });
    assert.equal(ledger.snapshot().counts.events, 1);
  } finally {
    ledger.close();
  }

  const covLow = evaluateGuardScanCoverage({ totalWindows: 10, readWindows: 2, decidedEarly: true, minCoverageRatio: 0.5 });
  assert.equal(covLow.belowMinCoverage, true);
  assert.equal(covLow.allowForward, false);
  const covRoundBypass = evaluateGuardScanCoverage({ totalWindows: 100000, readWindows: 99999, decidedEarly: true, minCoverageRatio: 1 });
  assert.equal(covRoundBypass.belowMinCoverage, true);
  assert.equal(covRoundBypass.allowForward, false);

  const withBigInt = resolveBoundedVariables({ a: 'ok', skip: 42n }, { skipKeys: ['skip'] });
  assert.equal(withBigInt.ok, true);

  const unresolved = resolveBoundedVariables({ a: 'hi {{missing}}' }, { strictUnresolved: true });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.errorCode, 'UNRESOLVED_PLACEHOLDER');
  assert.deepEqual(unresolved.unresolvedKeys, ['missing']);

  const selfCycle = resolveBoundedVariables({ a: '{{a}}' });
  assert.equal(selfCycle.ok, false);
  assert.equal(selfCycle.errorCode, 'TEMPLATE_CYCLE_DETECTED');

  const nonConv = resolveBoundedVariables({ a: 'x{{b}}', b: 'y{{c}}', c: 'z{{d}}', d: 'done' }, { maxPasses: 1 });
  assert.equal(nonConv.ok, false);
  assert.equal(nonConv.errorCode, 'NON_CONVERGENT');
});

test('T-596 anti-theatre-evals: MISSING_INPUT and non-finite ratchet guards', () => {
  const missing = evaluateHistoricalNegativeControl({});
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'MISSING_INPUT');

  const nonFinite = evaluateRatchetingBaseline({
    actualCounts: { 'x.mjs': Number.NaN, 'y.mjs': null, 'z.mjs': '' },
    baselineCounts: { 'x.mjs': 1, 'y.mjs': 1, 'z.mjs': 1 },
  });
  assert.equal(nonFinite.ok, false);
  assert.equal(nonFinite.regressions.length, 3);
  assert.ok(nonFinite.regressions.every((r) => r.reason === 'NON_FINITE_COUNT'));
});

test('T-596 UI Craft: Cmd+K ARIA listbox/options, desktop allowed kinds, toast-stack outside #app-root, transport timeout', () => {
  const html = renderCommandPaletteModal({
    cmdPaletteOpen: true,
    cmdQuery: '',
    cmdSelectedIdx: 0,
    dashboard: {
      groups: [{ id: 'projects', title: 'Projects' }],
      modules: [{ id: 'mission-control', group: 'projects', title: 'Overview', shortTitle: 'Overview' }],
      summaries: {},
    },
  });
  assert.ok(html.includes('role="combobox"'));
  assert.ok(html.includes('role="listbox"'));
  assert.ok(html.includes('role="option"'));
  assert.ok(html.includes('tabindex="-1"'));
  assert.ok(html.includes('aria-selected="true"'));
  assert.ok(html.includes('aria-activedescendant="cmdk-opt-0"'));

  const deskItems = buildCommandPaletteItems({
    hostMode: 'desktop',
    hostCapabilities: { hasTokenWatch: true, hasImprovementJournal: true, hasCommercialIdeas: true },
    groups: [],
    modules: [],
    summaries: {},
  });
  const kinds = new Set(deskItems.map((i) => i.kind));
  assert.ok(kinds.has('open-token-watch'));
  assert.ok(kinds.has('open-improvement-journal'));
  assert.ok(kinds.has('open-commercial-ideas'));

  const tpl = fs.readFileSync(path.join(SRC_ROOT, 'ui/template.html'), 'utf8');
  assert.ok(tpl.indexOf('id="toast-stack"') > tpl.indexOf('</div>\n  <div id="toast-stack"'));

  const appSrc = fs.readFileSync(path.join(SRC_ROOT, 'ui/app.mjs'), 'utf8');
  assert.ok(appSrc.includes('aria-current="page"'));
  assert.ok(appSrc.includes("setAttribute?.('inert', '')"));
  assert.ok(appSrc.includes('isLimitedDesktop'));
  assert.ok(!appSrc.includes('id="toast-stack"'));

  const transportSrc = fs.readFileSync(path.join(SRC_ROOT, 'ui/transport.mjs'), 'utf8');
  assert.ok(transportSrc.includes('AbortSignal.timeout(20_000)'));
});
