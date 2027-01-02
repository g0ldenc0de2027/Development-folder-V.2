#!/usr/bin/env node
/**
 * Zero-Recurrence v5.1 — Unified Verification Runner (`scripts/verify.mjs`).
 * Single entry point replacing ad-hoc `scripts/verify-*.mjs` proliferation.
 *
 * Suites:
 *   contracts  Ajv2020 standalone --check + coverage-matrix.json (76 findings, >=2 stages) + validator self-tests
 *   arch       ESLint flat config + compact direct-call visibility/sessionToken sink check
 *   integrity  Isolated clean-env Base-Verifier child process (NO NODE_OPTIONS, all 5 ratchet configs)
 *   exec       V5-1 core barrier tests (Z2-001 visibility, contract parity, SQLite STRICT+authorizer)
 *   all        Runs contracts + arch + integrity + exec
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateContract } from './lib/contract-validator.mjs';
import { decide, isTrustedDecision, serializeDecision } from './lib/decision.mjs';
import {
  RATCHET_CONFIG_PATHS,
  compareCoverageMatrixSnapshot,
  compareRatchetConfigSnapshot,
  runBaseVerifier,
} from './lib/base-verifier.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HERE, '..');
const EXPECTED_A3_COUNT = 58;
const EXPECTED_Z2_COUNT = 18;
const EXPECTED_TOTAL_FINDINGS = EXPECTED_A3_COUNT + EXPECTED_Z2_COUNT;

function cleanChildEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.NODE_OPTIONS;
  delete env.NODE_EXTRA_CA_CERTS;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function runNode(args, cwd) {
  return spawnSync(process.execPath, args, {
    cwd,
    env: cleanChildEnv(),
    encoding: 'utf8',
    timeout: 180_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function validateCoverageMatrixDoc(matrix, repoRoot) {
  const errors = [];
  const schemaRes = validateContract('coverage-matrix.v1', matrix);
  if (!schemaRes.ok) {
    for (const err of schemaRes.errors) {
      errors.push(`SCHEMA:${err.path}:${err.code}`);
    }
    return errors;
  }

  const seenIds = new Set();
  let a3Count = 0;
  let z2Count = 0;
  for (const f of matrix.findings) {
    if (seenIds.has(f.id)) errors.push(`DUPLICATE_ID:${f.id}`);
    seenIds.add(f.id);
    if (f.id.startsWith('A3-')) a3Count += 1;
    if (f.id.startsWith('Z2-')) z2Count += 1;

    const kinds = new Set(f.mechanisms.map((m) => m.kind));
    const stages = new Set(f.mechanisms.map((m) => m.stage));
    if (!kinds.has('prevention') || !kinds.has('verification')) {
      errors.push(`MISSING_PREVENTION_OR_VERIFICATION:${f.id}`);
    }
    if (stages.size < 2) {
      errors.push(`LT_2_DISTINCT_STAGES:${f.id}`);
    }
    if (f.status === 'CLOSED' && repoRoot) {
      for (const m of f.mechanisms) {
        if (!fs.existsSync(path.join(repoRoot, m.ref))) {
          errors.push(`CLOSED_REF_MISSING:${f.id}:${m.ref}`);
        }
      }
    }
  }
  if (a3Count !== EXPECTED_A3_COUNT || z2Count !== EXPECTED_Z2_COUNT || matrix.findings.length !== EXPECTED_TOTAL_FINDINGS) {
    errors.push(`FINDING_COUNT_MISMATCH:A3=${a3Count}:Z2=${z2Count}:total=${matrix.findings.length}`);
  }
  return errors;
}

export function checkMcpVisibilitySinks(repoRoot) {
  const errors = [];
  const mcpPath = path.join(repoRoot, 'control-center', 'src', 'server', 'mcp-server.mjs');
  if (!fs.existsSync(mcpPath)) {
    return ['MCP_SERVER_MISSING'];
  }
  const src = fs.readFileSync(mcpPath, 'utf8');
  const dashIdx = src.indexOf("if (name === 'app_get_dashboard')");
  if (dashIdx < 0) {
    errors.push('APP_GET_DASHBOARD_BRANCH_MISSING');
  } else {
    const dashSlice = src.slice(dashIdx, dashIdx + 1200);
    const guardPos = dashSlice.indexOf("assertToolVisibilityAllowed('app_get_dashboard'");
    const fetchPos = dashSlice.indexOf('getCachedDashboard(');
    if (guardPos < 0 || (fetchPos >= 0 && guardPos > fetchPos)) {
      errors.push('APP_GET_DASHBOARD_MISSING_VISIBILITY_GUARD_BEFORE_FETCH');
    }
    if (/structuredContent\s*:\s*\{[^}]*\bsessionToken\s*:/.test(dashSlice)) {
      errors.push('APP_GET_DASHBOARD_DISCLOSES_SESSION_TOKEN');
    }
  }
  const modIdx = src.indexOf('if (ctx.registry.hasTool(name))');
  if (modIdx < 0) {
    errors.push('MODULE_DISPATCH_BRANCH_MISSING');
  } else {
    const modSlice = src.slice(modIdx, modIdx + 700);
    const guardPos = modSlice.indexOf('assertToolVisibilityAllowed(name,');
    const invokePos = modSlice.indexOf('ctx.registry.invokeTool(');
    if (guardPos < 0 || (invokePos >= 0 && guardPos > invokePos)) {
      errors.push('MODULE_DISPATCH_MISSING_VISIBILITY_GUARD_BEFORE_INVOKE');
    }
  }
  return errors;
}

function runContractsSuite(repoRoot) {
  const details = {};
  const buildCheck = runNode([path.join(repoRoot, 'scripts', 'build-contract-validators.mjs'), '--check'], repoRoot);
  details.validatorsCheck = buildCheck.status === 0 ? 'ok' : (buildCheck.stderr || buildCheck.stdout).trim();
  if (buildCheck.status !== 0) {
    return decide('FAIL', { reason: 'VALIDATOR_DRIFT', subject: 'contracts', details });
  }

  const matrixPath = path.join(repoRoot, 'config', 'coverage-matrix.json');
  if (!fs.existsSync(matrixPath)) {
    return decide('FAIL', { reason: 'COVERAGE_MATRIX_MISSING', subject: 'contracts', details });
  }
  const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8').replace(/^\uFEFF/, ''));
  const matrixErrors = validateCoverageMatrixDoc(matrix, repoRoot);
  details.coverageMatrixFindings = Array.isArray(matrix.findings) ? matrix.findings.length : 0;
  if (matrixErrors.length > 0) {
    return decide('FAIL', { reason: `COVERAGE_MATRIX_INVALID:${matrixErrors[0]}`, subject: 'contracts', details: { ...details, matrixErrors } });
  }

  for (const script of ['validate-post-task.mjs', 'verify-review-attestation.mjs']) {
    const res = runNode([path.join(repoRoot, 'scripts', script), '--self-test'], repoRoot);
    if (res.status !== 0) {
      return decide('FAIL', { reason: `SELFTEST_FAILED:${script}`, subject: 'contracts', details: { output: (res.stderr || res.stdout).trim() } });
    }
  }

  return decide('PASS', {
    evidenceId: `contracts:validators=18:matrix=${matrix.findings.length}`,
    subject: 'contracts',
    details,
  });
}

function runArchSuite(repoRoot) {
  const eslintBin = path.join(repoRoot, 'control-center', 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (!fs.existsSync(eslintBin)) {
    return decide('UNKNOWN', { reason: 'ESLINT_NOT_INSTALLED', subject: 'arch' });
  }
  const eslintRes = runNode([
    eslintBin,
    '--config', path.join(repoRoot, 'eslint.config.mjs'),
    '--max-warnings', '0',
    path.join(repoRoot, 'orchestrator', 'src'),
    path.join(repoRoot, 'control-center', 'src'),
    path.join(repoRoot, 'desktop', 'src'),
    path.join(repoRoot, 'scripts'),
  ], repoRoot);
  if (eslintRes.status !== 0) {
    return decide('FAIL', {
      reason: 'ESLINT_FAILED',
      subject: 'arch',
      details: { output: (eslintRes.stdout || eslintRes.stderr).slice(0, 4000) },
    });
  }

  const sinkErrors = checkMcpVisibilitySinks(repoRoot);
  if (sinkErrors.length > 0) {
    return decide('FAIL', { reason: `VISIBILITY_SINK_FAIL:${sinkErrors.join(',')}`, subject: 'arch', details: { sinkErrors } });
  }

  return decide('PASS', {
    evidenceId: 'arch:eslint=0:visibility-sinks=ok',
    subject: 'arch',
  });
}

function runIntegritySuite(repoRoot, baseRef) {
  const baseVerifier = path.join(repoRoot, 'scripts', 'lib', 'base-verifier.mjs');
  const res = runNode([baseVerifier, '--repo-root', repoRoot, '--base', baseRef], repoRoot);
  let parsed = null;
  try {
    parsed = JSON.parse(res.stdout || '');
  } catch {
    return decide('FAIL', {
      reason: 'BASE_VERIFIER_INVALID_JSON',
      subject: 'integrity',
      details: { status: res.status, stderr: (res.stderr || '').slice(0, 1000) },
    });
  }
  if (res.status !== 0 || parsed?.status !== 'PASS') {
    return decide('FAIL', {
      reason: parsed?.reason || 'BASE_VERIFIER_FAILED',
      subject: 'integrity',
      details: parsed?.details,
    });
  }
  return decide('PASS', {
    evidenceId: String(parsed.evidenceId || `integrity:${baseRef}`),
    subject: 'integrity',
    details: parsed.details,
  });
}

function runExecSuite(repoRoot) {
  const ccRoot = path.join(repoRoot, 'control-center');
  const ccRes = runNode([
    '--test',
    '--test-timeout=60000',
    'test/v5-1-z2-001-visibility.test.mjs',
    'test/contract-schema-parity.test.mjs',
  ], ccRoot);
  if (ccRes.status !== 0) {
    return decide('FAIL', {
      reason: 'EXEC_CONTROL_CENTER_BARRIERS_FAILED',
      subject: 'exec',
      details: { output: (ccRes.stdout || ccRes.stderr).slice(-3000) },
    });
  }
  const orchRes = runNode([
    '--disable-warning=ExperimentalWarning',
    '--test',
    '--test-timeout=60000',
    'test/v5-1-db-strict-authorizer.test.mjs',
  ], path.join(repoRoot, 'orchestrator'));
  if (orchRes.status !== 0) {
    return decide('FAIL', {
      reason: 'EXEC_ORCHESTRATOR_BARRIERS_FAILED',
      subject: 'exec',
      details: { output: (orchRes.stdout || orchRes.stderr).slice(-3000) },
    });
  }
  return decide('PASS', {
    evidenceId: 'exec:z2-001+contracts+sqlite-strict',
    subject: 'exec',
  });
}

function runSelfTest() {
  // 1. Decision brand check: forged plain object must be rejected
  const forged = { evidenceId: 'fake', subject: 'x' };
  forged.status = 'PASS';
  if (isTrustedDecision(forged)) {
    throw new Error('SELFTEST_FAIL:forged_decision_accepted');
  }
  if (!isTrustedDecision(decide('PASS', { evidenceId: 'ev-1', subject: 'self-test' }))) {
    throw new Error('SELFTEST_FAIL:trusted_decision_rejected');
  }

  // 2. Coverage matrix rejects < 2 mechanisms
  const badCov = compareCoverageMatrixSnapshot(null, { findings: [{ id: 'A3-001', mechanisms: [{ kind: 'prevention', stage: 1, ref: 'a', note: 'bbb' }] }] });
  if (!badCov.some((v) => v.code === 'COVERAGE_LT_2_MECHANISMS')) {
    throw new Error('SELFTEST_FAIL:coverage_lt_2_not_caught');
  }

  // 3. Base-verifier catches raised AND removed numeric caps across ALL 5 ratchet configs + invalid baseRef
  for (const cfg of RATCHET_CONFIG_PATHS) {
    const baseCfg = { schemaVersion: 1, maxSample: 5, entries: [], requiredAntiFakeGreenRules: ['G05-OR-TRUE'] };
    const headCfg = { schemaVersion: 1, maxSample: 6, entries: [], requiredAntiFakeGreenRules: ['G05-OR-TRUE'] };
    const res = compareRatchetConfigSnapshot(cfg, baseCfg, headCfg);
    if (!res.some((v) => v.code === 'RATCHET_CAP_RAISED')) {
      throw new Error(`SELFTEST_FAIL:ratchet_raise_not_caught:${cfg}`);
    }
    const delCfg = { schemaVersion: 1, entries: [], requiredAntiFakeGreenRules: ['G05-OR-TRUE'] };
    const delRes = compareRatchetConfigSnapshot(cfg, baseCfg, delCfg);
    if (!delRes.some((v) => v.code === 'RATCHET_CAP_REMOVED')) {
      throw new Error(`SELFTEST_FAIL:ratchet_remove_not_caught:${cfg}`);
    }
  }
  const badBase = runBaseVerifier({ repoRoot: DEFAULT_REPO_ROOT, baseRef: 'nonexistent-ref-000000' });
  if (badBase.status !== 'FAIL' || !String(badBase.reason || '').startsWith('BASE_REF_INVALID:')) {
    throw new Error('SELFTEST_FAIL:invalid_base_ref_fail_open');
  }

  // 4. Visibility sink check passes on real repo
  const sinkErrs = checkMcpVisibilitySinks(DEFAULT_REPO_ROOT);
  if (sinkErrs.length > 0) {
    throw new Error(`SELFTEST_FAIL:sink_check:${sinkErrs.join(',')}`);
  }

  console.log('VERIFY-V51-SELFTEST=PASS');
}

function parseArgs(argv) {
  const opts = {
    suite: 'all',
    repoRoot: DEFAULT_REPO_ROOT,
    baseRef: 'HEAD',
    json: false,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--suite' && argv[i + 1]) opts.suite = String(argv[++i]);
    else if (a.startsWith('--suite=')) opts.suite = a.slice('--suite='.length);
    else if (a === '--repo-root' && argv[i + 1]) opts.repoRoot = path.resolve(argv[++i]);
    else if (a.startsWith('--repo-root=')) opts.repoRoot = path.resolve(a.slice('--repo-root='.length));
    else if (a === '--base' && argv[i + 1]) opts.baseRef = String(argv[++i]);
    else if (a.startsWith('--base=')) opts.baseRef = a.slice('--base='.length);
    else throw new Error(`UNKNOWN_ARG:${a}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.selfTest) {
    runSelfTest();
    return;
  }
  const requested = opts.suite === 'all'
    ? ['contracts', 'arch', 'integrity', 'exec']
    : opts.suite.split(',').map((s) => s.trim()).filter(Boolean);
  const valid = new Set(['contracts', 'arch', 'integrity', 'exec']);
  for (const s of requested) {
    if (!valid.has(s)) throw new Error(`UNKNOWN_SUITE:${s}`);
  }

  const results = {};
  let failed = false;
  let unknown = false;
  for (const s of requested) {
    const d = s === 'contracts'
      ? runContractsSuite(opts.repoRoot)
      : s === 'arch'
        ? runArchSuite(opts.repoRoot)
        : s === 'integrity'
          ? runIntegritySuite(opts.repoRoot, opts.baseRef)
          : runExecSuite(opts.repoRoot);
    results[s] = serializeDecision(d);
    if (d.status === 'FAIL') failed = true;
    if (d.status === 'UNKNOWN') unknown = true;
  }

  const overall = failed
    ? decide('FAIL', { reason: 'VERIFY_SUITE_FAILED', subject: requested.join(','), details: results })
    : unknown
      ? decide('UNKNOWN', { reason: 'VERIFY_SUITE_INCOMPLETE', subject: requested.join(','), details: results })
      : decide('PASS', { evidenceId: `verify:${requested.join('+')}`, subject: opts.baseRef, details: results });

  if (opts.json) {
    console.log(JSON.stringify(serializeDecision(overall), null, 2));
  } else {
    for (const [k, v] of Object.entries(results)) {
      console.log(`VERIFY-${k.toUpperCase()}=${v.status}${v.reason ? ` (${v.reason})` : ''}`);
    }
    console.log(`VERIFY-OVERALL=${overall.status}`);
  }
  if (overall.status !== 'PASS') process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
