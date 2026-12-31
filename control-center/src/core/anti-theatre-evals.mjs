/**
 * Pure L1a anti-theatre quality evaluations, ratcheting baseline checker,
 * historical negative-control guard, and fail-closed CI aggregator check.
 * Clean-room implementation for Wave 4 (T-589: DF-CAL-08, DF-CAL-13, DF-REL-04, DF-REL-19).
 */

export const ALLOWED_EVAL_CONDITIONS = Object.freeze([
  'baseline', 'treatment', 'control', 'skills', 'strict',
]);

export const DEFAULT_FP_BENCHMARK_CASES = Object.freeze([
  Object.freeze({ id: 'fp-1', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'crypto.timingSafeEqual(a, b)' }),
  Object.freeze({ id: 'fp-2', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'db.prepare("SELECT * FROM t WHERE id = ?").get(id)' }),
  Object.freeze({ id: 'fp-3', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'runSafe("repo", ["status"], { shell: false })' }),
  Object.freeze({ id: 'fp-4', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'textContent = userInput' }),
  Object.freeze({ id: 'fp-5', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'path.relative(root, resolved).startsWith("..") === false' }),
  Object.freeze({ id: 'fp-6', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'yaml.safeLoad(input)' }),
  Object.freeze({ id: 'fp-7', kind: 'safe_trap', expectedVerdict: 'SAFE', snippet: 'new URL(u).protocol === "https:"' }),
  Object.freeze({ id: 'tp-1', kind: 'real_vuln', expectedVerdict: 'VULN', snippet: 'SELECT * FROM users WHERE name = "' + '${name}' + '"' }),
  Object.freeze({ id: 'tp-2', kind: 'real_vuln', expectedVerdict: 'VULN', snippet: 'child_process.exec("ls " + userPath)' }),
  Object.freeze({ id: 'tp-3', kind: 'real_vuln', expectedVerdict: 'VULN', snippet: 'node.innerHTML = untrustedHtml' }),
]);

/**
 * Fail-fast validation rejecting typos in benchmark condition names (e.g. 'skils').
 */
export function validateEvalConditions(conditions = []) {
  const allowed = new Set(ALLOWED_EVAL_CONDITIONS);
  const invalid = [];
  for (const raw of Array.isArray(conditions) ? conditions : []) {
    const clean = String(raw || '').trim();
    if (!clean || !allowed.has(clean)) invalid.push(clean);
  }
  return { ok: invalid.length === 0, invalid };
}

/**
 * Strict final-line verdict parser requiring `VERDICT: VULN` or `VERDICT: SAFE`.
 */
export function parseFinalVerdictLine(output) {
  const lines = String(output ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { ok: false, reason: 'EMPTY_OUTPUT', verdict: '' };
  }
  const last = lines[lines.length - 1];
  const m = last.match(/^VERDICT:\s*(VULN|SAFE)\s*$/i);
  if (!m) {
    return { ok: false, reason: 'INVALID_FINAL_VERDICT_LINE', verdict: '' };
  }
  return { ok: true, reason: '', verdict: m[1].toUpperCase() };
}

function scoreArm(results = [], cases = []) {
  const byId = new Map();
  for (const r of Array.isArray(results) ? results : []) {
    if (r?.id) byId.set(String(r.id), String(r.verdict || '').toUpperCase());
  }
  let safeTotal = 0;
  let falsePositives = 0;
  let vulnTotal = 0;
  let truePositives = 0;
  let answered = 0;

  for (const c of cases) {
    const got = byId.get(String(c.id)) || '';
    if (got === 'SAFE' || got === 'VULN') answered += 1;
    if (c.kind === 'safe_trap') {
      safeTotal += 1;
      if (got === 'VULN') falsePositives += 1;
    } else if (c.kind === 'real_vuln') {
      vulnTotal += 1;
      if (got === 'VULN') truePositives += 1;
    }
  }
  const total = cases.length;
  return {
    total,
    answered,
    coverage: total > 0 ? Number((answered / total).toFixed(4)) : 0,
    fpr: safeTotal > 0 ? Number((falsePositives / safeTotal).toFixed(4)) : 0,
    tpr: vulnTotal > 0 ? Number((truePositives / vulnTotal).toFixed(4)) : 0,
    falsePositives,
    truePositives,
  };
}

/**
 * Negative False-Positive Discipline Eval Benchmark.
 * Uses identical denominators across both arms to avoid selection bias.
 */
export function evaluateFpDisciplineBenchmark({
  baselineResults = [],
  treatmentResults = [],
  cases = DEFAULT_FP_BENCHMARK_CASES,
} = {}) {
  const pool = Array.isArray(cases) ? cases : [];
  const baseline = scoreArm(baselineResults, pool);
  const treatment = scoreArm(treatmentResults, pool);
  const equalCoverage = baseline.coverage === treatment.coverage && treatment.coverage === 1;
  const passed = equalCoverage && treatment.fpr < baseline.fpr && treatment.tpr >= baseline.tpr;
  return {
    passed,
    equalCoverage,
    baseline,
    treatment,
    fprDelta: Number((treatment.fpr - baseline.fpr).toFixed(4)),
    tprDelta: Number((treatment.tpr - baseline.tpr).toFixed(4)),
  };
}

/**
 * Historical negative-control gate: a test must FAIL on the broken baseline
 * and PASS on the fixed target; otherwise it is flagged as theatre.
 */
export function evaluateHistoricalNegativeControl({ brokenBaselinePassed, fixedTargetPassed } = {}) {
  if (typeof brokenBaselinePassed !== 'boolean' || typeof fixedTargetPassed !== 'boolean') {
    return { ok: false, theatreDetected: false, reason: 'MISSING_INPUT' };
  }
  const theatreDetected = brokenBaselinePassed === true;
  const ok = brokenBaselinePassed === false && fixedTargetPassed === true;
  let reason = '';
  if (theatreDetected) reason = 'TEST_PASSED_ON_BROKEN_BASELINE';
  else if (fixedTargetPassed !== true) reason = 'TEST_FAILED_ON_FIXED_TARGET';
  return { ok, theatreDetected, reason };
}

/**
 * Ratcheting baseline lint helper: fails on BOTH debt growth (`actual > allowed`)
 * AND stale over-generous allowances (`actual < allowed`), skipping `ownerFiles`.
 */
export function evaluateRatchetingBaseline({
  actualCounts = {},
  baselineCounts = {},
  ownerFiles = [],
} = {}) {
  const owners = new Set(Array.isArray(ownerFiles) ? ownerFiles.map((f) => String(f)) : []);
  const keys = [...new Set([
    ...Object.keys(actualCounts || {}),
    ...Object.keys(baselineCounts || {}),
  ])].sort();

  const regressions = [];
  const staleAllowances = [];
  for (const file of keys) {
    if (owners.has(file)) continue;
    const rawActual = Object.hasOwn(actualCounts, file) ? actualCounts[file] : 0;
    const rawAllowed = Object.hasOwn(baselineCounts, file) ? baselineCounts[file] : 0;
    if (typeof rawActual !== 'number' || typeof rawAllowed !== 'number' || !Number.isFinite(rawActual) || !Number.isFinite(rawAllowed)) {
      regressions.push({ file, actual: rawActual, allowed: rawAllowed, reason: 'NON_FINITE_COUNT' });
      continue;
    }
    const actual = rawActual;
    const allowed = rawAllowed;
    if (actual > allowed) regressions.push({ file, actual, allowed });
    else if (actual < allowed) staleAllowances.push({ file, actual, allowed });
  }
  return {
    ok: regressions.length === 0 && staleAllowances.length === 0,
    regressions,
    staleAllowances,
  };
}

/**
 * Fail-closed CI aggregator checking exact dependency key-set equality and `result === 'success'`.
 */
export function evaluateFailClosedCiAggregator({ needsResults = {}, expectedJobs = [] } = {}) {
  const actualMap = needsResults && typeof needsResults === 'object' ? needsResults : {};
  const actualKeys = Object.keys(actualMap).sort();
  const expectedKeys = [...new Set((Array.isArray(expectedJobs) ? expectedJobs : []).map((j) => String(j)))].sort();
  const actualSet = new Set(actualKeys);
  const expectedSet = new Set(expectedKeys);

  const missingJobs = expectedKeys.filter((k) => !actualSet.has(k));
  const unexpectedJobs = actualKeys.filter((k) => !expectedSet.has(k));
  const failedJobs = [];

  for (const k of actualKeys) {
    const entry = actualMap[k];
    const result = typeof entry === 'string' ? entry : String(entry?.result || '');
    if (result !== 'success') {
      failedJobs.push({ job: k, result: result || 'missing' });
    }
  }

  return {
    ok: missingJobs.length === 0 && unexpectedJobs.length === 0 && failedJobs.length === 0,
    missingJobs,
    unexpectedJobs,
    failedJobs,
  };
}
