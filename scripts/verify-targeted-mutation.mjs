#!/usr/bin/env node
/**
 * DF Zero-Recurrence v4 — Targeted Mutation Gate (`IMM-13`, pure Node 24 built-ins).
 * Enforces >= 75% mutant kill rate on the 6 critical state-owner modules using
 * Node 24 `module.registerHooks` in-memory interception (files on disk are never mutated).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateMutants, resolveTestCwd } from './verify-diff-mutation.mjs';
import { loadDebtRegister } from './lib/defect-immunity-v2.mjs';

export const MIN_KILL_RATE_PCT = 75;
export const CRITICAL_STATE_OWNERS = Object.freeze([
  Object.freeze({
    file: 'control-center/src/modules/registry.mjs',
    tests: Object.freeze([
      'control-center/test/runtime-default-deny-auth.test.mjs',
      'control-center/test/v21-resilience.test.mjs',
    ]),
  }),
  Object.freeze({
    file: 'orchestrator/src/scheduler/dag-scheduler.mjs',
    tests: Object.freeze([
      'orchestrator/test/scheduler-dag-and-cr.test.mjs',
    ]),
  }),
  Object.freeze({
    file: 'orchestrator/src/ledger/state-machine.mjs',
    tests: Object.freeze([
      'orchestrator/test/arbiter-ledger.test.mjs',
      'orchestrator/test/t604-wave-s1-ledger-router.test.mjs',
    ]),
  }),
  Object.freeze({
    file: 'control-center/src/core/execution-intent-store.mjs',
    tests: Object.freeze([
      'control-center/test/t611-execution-intent-and-broker.test.mjs',
    ]),
  }),
  Object.freeze({
    file: 'control-center/src/core/win-safe-io.mjs',
    testNamePattern: 'NTFS|win-safe-io|System32',
    tests: Object.freeze([
      'control-center/test/t605-wave-s2-ntfs-cdp-a11y.test.mjs',
      'control-center/test/t588-wave3-security-reliability.test.mjs',
    ]),
  }),
  Object.freeze({
    file: 'orchestrator/src/adapters/credential-broker.mjs',
    tests: Object.freeze([
      'orchestrator/test/adapters-and-broker.test.mjs',
      'orchestrator/test/t611-dpapi-pipe-broker.test.mjs',
      'orchestrator/test/t605-wave-s2-broker-vault-acl.test.mjs',
    ]),
  }),
]);

function parseArgs(argv) {
  const opts = {
    repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    mode: 'block',
    minKillRate: MIN_KILL_RATE_PCT,
    maxMutants: 8,
    timeoutMs: 15000,
    concurrency: 4,
    debtRegister: '',
    json: false,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--repo-root' && argv[i + 1]) { opts.repoRoot = path.resolve(argv[i + 1]); i += 1; }
    else if (a === '--mode' && argv[i + 1]) { opts.mode = String(argv[i + 1]).toLowerCase(); i += 1; }
    else if (a === '--min-kill-rate' && argv[i + 1]) { opts.minKillRate = Number(argv[i + 1]); i += 1; }
    else if (a === '--max-mutants' && argv[i + 1]) { opts.maxMutants = Math.max(1, Number(argv[i + 1])); i += 1; }
    else if (a === '--timeout-ms' && argv[i + 1]) { opts.timeoutMs = Math.max(1000, Number(argv[i + 1])); i += 1; }
    else if (a === '--debt-register' && argv[i + 1]) { opts.debtRegister = path.resolve(argv[i + 1]); i += 1; }
    else throw new Error(`UNKNOWN_ARG:${a}`);
  }
  if (!['block', 'report'].includes(opts.mode)) throw new Error(`INVALID_MODE:${opts.mode}`);
  return opts;
}

function runNodeTestAsync(args, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    let outBuf = '';
    const appendTail = (chunk) => {
      outBuf += chunk.toString('utf8');
      if (outBuf.length > 3000) outBuf = outBuf.slice(-3000);
    };
    const getTail = () => outBuf.slice(-1500).trim();
    const child = spawn(process.execPath, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve({ timedOut: true, status: null, signal: 'SIGKILL', spawnError: false, outputTail: getTail() });
    }, timeoutMs);
    child.stdout?.on('data', appendTail);
    child.stderr?.on('data', appendTail);
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const tail = getTail() || String(err?.message || err);
      resolve({ timedOut: false, status: null, signal: null, spawnError: true, outputTail: tail });
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut: false, status: code, signal: signal || null, spawnError: false, outputTail: getTail() });
    });
  });
}

async function runMutantAsync(absTargetPath, mutatedCode, absTestPaths, { cwd, timeoutMs, testNamePattern }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-tmut-'));
  try {
    const targetUrl = pathToFileURL(path.resolve(absTargetPath)).href;
    const mutPath = path.join(tmpDir, 'mutated.mjs');
    const flagPath = path.join(tmpDir, 'intercepted.flag');
    const hookPath = path.join(tmpDir, 'loader.mjs');
    fs.writeFileSync(mutPath, mutatedCode, 'utf8');
    const hookCode = [
      "import fs from 'node:fs';",
      "import { registerHooks } from 'node:module';",
      `const TARGET_URL = ${JSON.stringify(targetUrl)};`,
      `const FLAG_PATH = ${JSON.stringify(flagPath)};`,
      `const MUTATED_SOURCE = fs.readFileSync(${JSON.stringify(mutPath)}, 'utf8');`,
      'registerHooks({',
      '  load(url, context, nextLoad) {',
      '    if (url === TARGET_URL) {',
      "      fs.writeFileSync(FLAG_PATH, '1');",
      "      return { format: 'module', shortCircuit: true, source: MUTATED_SOURCE };",
      '    }',
      '    return nextLoad(url, context);',
      '  },',
      '});',
      '',
    ].join('\n');
    fs.writeFileSync(hookPath, hookCode, 'utf8');
    const hookUrl = pathToFileURL(hookPath).href;
    const patternArgs = testNamePattern ? ['--test-name-pattern', testNamePattern] : [];
    const runRes = await runNodeTestAsync(['--import', hookUrl, '--test', ...patternArgs, ...absTestPaths], { cwd, timeoutMs });
    return { ...runRes, intercepted: fs.existsSync(flagPath) };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function runWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function selectBehavioralMutants(src, maxMutants) {
  const rawMutants = generateMutants(src, { maxMutants: maxMutants * 2 });
  const lines = src.split(/\r?\n/);
  return rawMutants
    .filter((m) => {
      const lineText = String(lines[m.line - 1] || '').trim();
      return lineText && !/^\s*(?:console\.|logger\.)/.test(lineText);
    })
    .slice(0, maxMutants);
}

export async function runTargetedMutation({
  repoRoot,
  owners = CRITICAL_STATE_OWNERS,
  minKillRate = MIN_KILL_RATE_PCT,
  maxMutants = 8,
  timeoutMs = 15000,
  concurrency = 4,
  debtRegisterPath = '',
} = {}) {
  const debtMap = new Map();
  if (debtRegisterPath && fs.existsSync(debtRegisterPath)) {
    const raw = JSON.parse(fs.readFileSync(debtRegisterPath, 'utf8'));
    for (const e of (Array.isArray(raw?.entries) ? raw.entries : [])) {
      if (e?.ruleId === 'IMM-13' && e?.file) {
        debtMap.set(String(e.file).replace(/\\/g, '/'), e);
      }
    }
  } else if (!debtRegisterPath) {
    const autoDebt = loadDebtRegister(repoRoot);
    for (const e of (Array.isArray(autoDebt.data?.entries) ? autoDebt.data.entries : [])) {
      if (e?.ruleId === 'IMM-13' && e?.file) {
        debtMap.set(String(e.file).replace(/\\/g, '/'), e);
      }
    }
  }

  const targetResults = await runWithConcurrency(owners, concurrency, async (owner) => {
    const absTarget = path.resolve(repoRoot, owner.file);
    const absTests = owner.tests.map((t) => path.resolve(repoRoot, t));
    const cwd = resolveTestCwd(repoRoot, owner.tests[0]);
    if (!fs.existsSync(absTarget)) {
      return { file: owner.file, status: 'MISSING_TARGET', killRatePct: 0, killed: 0, survived: 0, inconclusive: 0, total: 0, details: [] };
    }
    const missingTests = owner.tests.filter((t) => !fs.existsSync(path.resolve(repoRoot, t)));
    if (missingTests.length > 0) {
      return { file: owner.file, status: 'MISSING_TEST', missingTests, killRatePct: 0, killed: 0, survived: 0, inconclusive: 0, total: 0, details: [] };
    }

    const patternArgs = owner.testNamePattern ? ['--test-name-pattern', owner.testNamePattern] : [];
    const baseRun = await runNodeTestAsync(['--test', ...patternArgs, ...absTests], { cwd, timeoutMs: timeoutMs * 2 });
    if (baseRun.status !== 0) {
      return {
        file: owner.file,
        status: 'BASELINE_FAILED',
        baseError: baseRun.outputTail || '',
        killRatePct: 0,
        killed: 0,
        survived: 0,
        inconclusive: 0,
        total: 0,
        details: [],
      };
    }

    const src = fs.readFileSync(absTarget, 'utf8');
    const mutants = selectBehavioralMutants(src, maxMutants);
    let killed = 0;
    let survived = 0;
    let killedByTimeout = 0;
    let infraErrors = 0;
    const details = [];
    for (const m of mutants) {
      const r = await runMutantAsync(absTarget, m.code, absTests, { cwd, timeoutMs, testNamePattern: owner.testNamePattern });
      if (r.timedOut) {
        killedByTimeout += 1;
        details.push({ id: m.id, line: m.line, outcome: 'KILLED_BY_TIMEOUT' });
      } else if (r.spawnError || r.signal || !r.intercepted) {
        infraErrors += 1;
        details.push({ id: m.id, line: m.line, outcome: 'INFRA_ERROR' });
      } else if (r.status !== 0) {
        killed += 1;
        details.push({ id: m.id, line: m.line, outcome: 'KILLED' });
      } else {
        survived += 1;
        details.push({ id: m.id, line: m.line, outcome: 'SURVIVED' });
      }
    }
    const inconclusive = killedByTimeout + infraErrors;
    const notRun = Math.max(0, mutants.length - (killed + survived + inconclusive));
    const totalN = killed + survived + inconclusive + notRun;
    const effectiveScorePct = totalN > 0 ? Math.round((killed / totalN) * 1000) / 10 : 0;
    const completionPct = totalN > 0 ? Math.round(((killed + survived) / totalN) * 1000) / 10 : 0;
    const killRatePct = effectiveScorePct;
    const metThreshold = totalN > 0 && killedByTimeout === 0 && notRun === 0 && effectiveScorePct >= minKillRate;
    const debt = debtMap.get(owner.file) || null;
    const hasValidFloor = debt !== null
      && typeof debt.floorKillRatePct === 'number'
      && Number.isFinite(debt.floorKillRatePct)
      && debt.floorKillRatePct >= 0
      && debt.floorKillRatePct <= 100;
    const floorKillRatePct = hasValidFloor ? debt.floorKillRatePct : null;
    const meetsFloor = hasValidFloor && totalN > 0 && effectiveScorePct >= floorKillRatePct;
    const waived = !metThreshold && meetsFloor;
    const floorInvalid = !metThreshold && debt !== null && !hasValidFloor;
    const floorRegressed = !metThreshold && hasValidFloor && !meetsFloor;
    return {
      file: owner.file,
      tests: [...owner.tests],
      status: metThreshold ? 'PASS' : (waived ? 'DEBT_WAIVED' : 'FAIL'),
      ...(waived ? { debtId: debt.id, impId: debt.impId, floorKillRatePct } : {}),
      ...(floorInvalid ? { debtId: debt.id, impId: debt.impId, reason: 'INVALID_FLOOR_RATCHET' } : {}),
      ...(floorRegressed ? { debtId: debt.id, impId: debt.impId, floorKillRatePct, reason: 'BELOW_FLOOR_RATCHET' } : {}),
      killRatePct,
      effectiveScorePct,
      completionPct,
      minKillRate,
      killed,
      survived,
      killedByTimeout,
      infraErrors,
      inconclusive,
      notRun,
      total: mutants.length,
      details,
    };
  });

  const failedTargets = targetResults.filter((r) => r.status !== 'PASS' && r.status !== 'DEBT_WAIVED');
  const waivedTargets = targetResults.filter((r) => r.status === 'DEBT_WAIVED');
  return {
    schema: 'targeted-mutation/v1',
    minKillRatePct: minKillRate,
    status: failedTargets.length === 0 ? 'pass' : 'fail',
    targetsChecked: targetResults.length,
    passedTargets: targetResults.filter((r) => r.status === 'PASS').length,
    waivedTargets: waivedTargets.length,
    failedTargets: failedTargets.length,
    targets: targetResults,
  };
}

async function runSelfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-tmut-self-'));
  try {
    const srcRel = 'sample/owner.mjs';
    const weakTestRel = 'sample/weak.test.mjs';
    const strongTestRel = 'sample/strong.test.mjs';
    const src = 'export function gate(x) {\n  return x > 0 && x !== 7 ? true : false;\n}\n';
    fs.mkdirSync(path.join(tmp, 'sample'), { recursive: true });
    fs.writeFileSync(path.join(tmp, srcRel), src, 'utf8');
    fs.writeFileSync(path.join(tmp, weakTestRel), "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { gate } from './owner.mjs';\ntest('weak', () => { assert.equal(typeof gate, 'function'); });\n", 'utf8');
    fs.writeFileSync(path.join(tmp, strongTestRel), "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { gate } from './owner.mjs';\ntest('strong', () => { assert.equal(gate(1), true); assert.equal(gate(7), false); assert.equal(gate(-1), false); });\n", 'utf8');

    const weakRes = await runTargetedMutation({
      repoRoot: tmp,
      owners: [{ file: srcRel, tests: [weakTestRel] }],
      minKillRate: 75,
      maxMutants: 8,
    });
    if (weakRes.status !== 'fail' || weakRes.targets[0].killRatePct >= 75) {
      throw new Error(`TARGETED_MUTATION_SELFTEST_FAIL: weak test should fail <75%, got ${JSON.stringify(weakRes)}`);
    }

    const strongRes = await runTargetedMutation({
      repoRoot: tmp,
      owners: [{ file: srcRel, tests: [strongTestRel] }],
      minKillRate: 75,
      maxMutants: 8,
    });
    if (strongRes.status !== 'pass' || strongRes.targets[0].killRatePct < 75) {
      throw new Error(`TARGETED_MUTATION_SELFTEST_FAIL: strong test should pass >=75%, got ${JSON.stringify(strongRes)}`);
    }

    // Negative check: malformed debt entry without numeric floorKillRatePct must NOT grant waiver
    const badDebtPath = path.join(tmp, 'bad-debt.json');
    fs.writeFileSync(badDebtPath, JSON.stringify({ entries: [{ id: 'DEBT-999', ruleId: 'IMM-13', file: srcRel, impId: 'IMP-0339' }] }), 'utf8');
    const badWaiverRes = await runTargetedMutation({
      repoRoot: tmp,
      owners: [{ file: srcRel, tests: [weakTestRel] }],
      minKillRate: 75,
      maxMutants: 8,
      debtRegisterPath: badDebtPath,
    });
    if (badWaiverRes.status !== 'fail' || badWaiverRes.targets[0].reason !== 'INVALID_FLOOR_RATCHET') {
      throw new Error(`TARGETED_MUTATION_SELFTEST_FAIL: missing floor must fail closed, got ${JSON.stringify(badWaiverRes)}`);
    }

    // Regression check: testNamePattern isolates matching tests from unrelated crashing tests
    const filteredTestRel = 'sample/filtered.test.mjs';
    fs.writeFileSync(
      path.join(tmp, filteredTestRel),
      [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import { gate } from './owner.mjs';",
        "test('unrelated_crash', () => { throw new Error('ENOENT dist/app.html'); });",
        "test('target_gate', () => { assert.equal(gate(1), true); assert.equal(gate(7), false); assert.equal(gate(-1), false); });",
        '',
      ].join('\n'),
      'utf8',
    );
    const filteredRes = await runTargetedMutation({
      repoRoot: tmp,
      owners: [{ file: srcRel, tests: [filteredTestRel], testNamePattern: 'target_gate' }],
      minKillRate: 75,
      maxMutants: 8,
    });
    if (filteredRes.status !== 'pass' || filteredRes.targets[0].killRatePct < 75) {
      throw new Error(`TARGETED_MUTATION_SELFTEST_FAIL: testNamePattern should pass >=75%, got ${JSON.stringify(filteredRes)}`);
    }

    if (
      strongRes.targets[0].effectiveScorePct !== strongRes.targets[0].killRatePct
      || strongRes.targets[0].completionPct !== 100
      || strongRes.targets[0].killedByTimeout !== 0
      || strongRes.targets[0].notRun !== 0
    ) {
      throw new Error(`TARGETED_MUTATION_SELFTEST_FAIL: missing v5-1 metrics in ${JSON.stringify(strongRes.targets[0])}`);
    }

    if (fs.readFileSync(path.join(tmp, srcRel), 'utf8') !== src) {
      throw new Error('TARGETED_MUTATION_SELFTEST_FAIL: source mutated on disk');
    }
    console.log(`TARGETED-MUTATION-SELFTEST=PASS weak=${weakRes.targets[0].effectiveScorePct}% strong=${strongRes.targets[0].effectiveScorePct}% completion=${strongRes.targets[0].completionPct}% filtered=${filteredRes.targets[0].effectiveScorePct}% invalidFloor=BLOCKED inMemoryOnly=OK`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTest) {
    await runSelfTest();
    process.exit(0);
  }
  const rep = await runTargetedMutation({
    repoRoot: opts.repoRoot,
    minKillRate: opts.minKillRate,
    maxMutants: opts.maxMutants,
    timeoutMs: opts.timeoutMs,
    concurrency: opts.concurrency,
    debtRegisterPath: opts.debtRegister,
  });
  if (opts.json) {
    console.log(JSON.stringify(rep, null, 2));
  } else {
    console.log(`TARGETED-MUTATION=${rep.status.toUpperCase()} (mode=${opts.mode}; min=${rep.minKillRatePct}%; passed=${rep.passedTargets}/${rep.targetsChecked}; waived=${rep.waivedTargets}; failed=${rep.failedTargets})`);
    for (const t of rep.targets) {
      console.log(`  [${t.status}] ${t.file}: ${t.killRatePct}% (${t.killed}/${t.killed + t.survived} killed, ${t.inconclusive} inconclusive)`);
      if (t.baseError) {
        const excerpt = String(t.baseError).replace(/\s+/g, ' ').trim().slice(0, 240);
        if (excerpt) console.log(`    baseError: ${excerpt}`);
      }
    }
  }
  if (opts.mode === 'block' && rep.status !== 'pass') {
    process.exit(1);
  }
}
