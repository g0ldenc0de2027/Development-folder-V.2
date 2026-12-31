#!/usr/bin/env node
/**
 * DF Defect Immunity Engine (`scripts/df-defect-immunity.mjs`).
 *
 * Born from the 3-audit meta-analysis (2026-12-23 @ 146672b -> 2026-12-23_2 @ 923299b -> 2026-12-31 @ 96023f5).
 * Prevents recurring defect classes across commits, CI, and audits:
 *   IMM-01  Anti-Semantic-Shelfware (lhs===rhs self-diff, hardcoded vulns:[] in getSummary, ephemeral create*().getState(), mandatoryDenies.length, empty {} wave calls)
 *   IMM-02  Anti-False-PASS (NO_SCAN_EXECUTED marked approved/green, .githooks pipe-to-grep without pipefail, visual-gate fixture matrix PASS)
 *   IMM-03  Split-Brain SSOT & Parity (capability-map localAcceptedRecords vs catalog.json, CI ds:audit, Desktop wizard_* parity)
 *   IMM-04  Audit Registry Freshness (valid updatedAtUtc <= 30d, repoCommits drift <= 40 vs git HEAD)
 *   IMM-05  Test Temp-Dir & Oracle Hygiene (no os.homedir() temp dirs in tests; t.skip in verify-test-oracles; new-key ratchet guard in checkwash)
 *   IMM-06  Task Card SSOT Integrity (tasks >= T-590 listed in INDEX.md and not left in_progress after merge)
 *   IMM-07  Anti-Shadow-Graveyard (quality-gate.ps1 runs no-shelfware, test-oracles, and df-defect-immunity in --mode block)
 *
 * Zero external npm dependencies (Node 24 stdlib only).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
  const opts = {
    repoRoot: DEFAULT_REPO_ROOT,
    mode: 'block',
    activeTask: '',
    json: false,
    selfTest: false,
    nowIso: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--repo-root' && argv[i + 1]) { opts.repoRoot = path.resolve(argv[i + 1]); i += 1; }
    else if (a.startsWith('--repo-root=')) opts.repoRoot = path.resolve(a.slice('--repo-root='.length));
    else if (a === '--mode' && argv[i + 1]) { opts.mode = String(argv[i + 1]).toLowerCase(); i += 1; }
    else if (a.startsWith('--mode=')) opts.mode = a.slice('--mode='.length).toLowerCase();
    else if (a === '--active-task' && argv[i + 1]) { opts.activeTask = String(argv[i + 1]).trim().toUpperCase(); i += 1; }
    else if (a.startsWith('--active-task=')) opts.activeTask = a.slice('--active-task='.length).trim().toUpperCase();
    else if (a === '--now' && argv[i + 1]) { opts.nowIso = String(argv[i + 1]).trim(); i += 1; }
    else throw new Error(`UNKNOWN_ARG:${a}`);
  }
  if (!['block', 'report'].includes(opts.mode)) {
    throw new Error(`INVALID_MODE:${opts.mode}`);
  }
  return opts;
}

function readTextIfExists(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile()
      ? fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
      : null;
  } catch {
    return null;
  }
}

function readJsonIfExists(filePath) {
  const txt = readTextIfExists(filePath);
  if (txt === null) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return { __parseError: true };
  }
}

function listFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (['node_modules', '.git', '.worktrees', 'dist'].includes(ent.name)) continue;
      out.push(...listFiles(full, predicate));
    } else if (ent.isFile() && predicate(full, ent.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function relPosix(root, p) {
  return path.relative(root, p).replace(/\\/g, '/');
}

function checkImm01SemanticShelfware(repoRoot, addFinding) {
  const modDir = path.join(repoRoot, 'control-center', 'src', 'modules');
  const modFiles = listFiles(modDir, (_f, n) => n.endsWith('.mjs'));
  for (const f of modFiles) {
    const rel = relPosix(repoRoot, f);
    const src = readTextIfExists(f) || '';

    // 1. Self-diff lhs === rhs inside checkPrReleaseReadiness({ lhs: X, rhs: X })
    for (const m of src.matchAll(/\blhs\s*:\s*([^,\n]+),\s*rhs\s*:\s*([^,}\n]+)/g)) {
      const lhs = m[1].trim();
      const rhs = m[2].trim();
      if (lhs && lhs === rhs) {
        addFinding('IMM-01', rel, `Self-diff theatre detected (lhs === rhs: ${lhs.slice(0, 60)})`);
      }
    }

    // 2. Hardcoded vulns: [] passed directly into buildWaveDSupplyChainDiagnostics({ ... vulns: [] ... })
    if (/buildWaveDSupplyChainDiagnostics\s*\(\s*\{[^}]*\bvulns\s*:\s*\[\s*\]/.test(src)) {
      addFinding('IMM-01', rel, 'Hardcoded empty vulns: [] passed to buildWaveDSupplyChainDiagnostics');
    }

    // 3. Fire-and-forget create*().getState() ephemeral state
    for (const m of src.matchAll(/\bcreate(?:RefcountedOtlpLifecycle|ResizableConcurrencyLimiter|SessionRuntimeLifecycle|EpochStatusStreamState)\s*\([^)]*\)\s*\.getState\s*\(/g)) {
      addFinding('IMM-01', rel, `Ephemeral discard call: ${m[0].trim()} (hold instance in module closure instead)`);
    }

    // 4. Object .length bug on mandatoryDenies
    if (/\bmandatoryDenies\.length\b/.test(src)) {
      addFinding('IMM-01', rel, 'mandatoryDenies.length reads .length on {ok, anchor, entries} object (always undefined)');
    }

    // 5. Empty diagnostic facade invocation buildWave*({}) / evaluateWave*({})
    for (const m of src.matchAll(/\b(?:buildWave|evaluateWave)[A-Za-z0-9_]*\s*\(\s*\{\s*\}\s*\)/g)) {
      addFinding('IMM-01', rel, `Empty diagnostic facade call: ${m[0]}`);
    }
  }
}

function checkImm02FalsePass(repoRoot, addFinding) {
  const swPath = path.join(repoRoot, 'scripts', 'security-watch.ps1');
  const sw = readTextIfExists(swPath);
  if (sw !== null && /APPROVAL_AND_HASH_VERIFIED_NO_SCAN_EXECUTED/.test(sw) && /approved_hash_verified/.test(sw)) {
    addFinding('IMM-02', 'scripts/security-watch.ps1', 'Emits approved_hash_verified when NO_SCAN_EXECUTED');
  }

  const hooksDir = path.join(repoRoot, '.githooks');
  if (fs.existsSync(hooksDir)) {
    for (const f of listFiles(hooksDir, () => true)) {
      const rel = relPosix(repoRoot, f);
      const src = readTextIfExists(f) || '';
      const hasPipefail = /set\s+-[a-z]*o\s+pipefail|set\s+-euo\s+pipefail/.test(src);
      if (!hasPipefail && /^\s*if\s+node\s+[^|\n]+\|\s*grep\s+-q\b/m.test(src)) {
        addFinding('IMM-02', rel, 'Shell condition pipes `node ... | grep -q` without pipefail (silently skips on node failure)');
      }
    }
  }

  const vgPath = path.join(repoRoot, 'control-center', 'design-system', 'visual-gate.mjs');
  const vg = readTextIfExists(vgPath);
  if (vg !== null) {
    const idx = vg.indexOf('if (fixturePath || fixtureHtml)');
    if (idx >= 0) {
      const block = vg.slice(idx, idx + 1500);
      if (/browserAvailable\s*:\s*false/.test(block) && /overallStatus\s*:\s*evalRes\.pass\s*\?\s*'PASS'/.test(block)) {
        addFinding('IMM-02', 'control-center/design-system/visual-gate.mjs', 'Fixture mode emits overallStatus: PASS while browserAvailable: false');
      }
    }
  }
}

function checkImm03SsotAndParity(repoRoot, addFinding) {
  const capMap = readJsonIfExists(path.join(repoRoot, 'config', 'capability-map.json'));
  const catalog = readJsonIfExists(path.join(repoRoot, 'knowledge', 'catalog.json'));
  if (!capMap || capMap.__parseError) {
    addFinding('IMM-03', 'config/capability-map.json', 'Missing or invalid JSON');
  } else if (!catalog || catalog.__parseError) {
    addFinding('IMM-03', 'knowledge/catalog.json', 'Missing or invalid JSON');
  } else {
    const records = Array.isArray(catalog.records) ? catalog.records : [];
    const acceptedCount = records.filter((r) => String(r?.status || '').toLowerCase() === 'accepted').length;
    const claimed = capMap?.layerA?.dualKb?.localAcceptedRecords;
    if (typeof claimed === 'number' && claimed !== acceptedCount) {
      addFinding('IMM-03', 'config/capability-map.json', `localAcceptedRecords=${claimed} drifts from knowledge/catalog.json accepted=${acceptedCount}`);
    }
  }

  const wf = readTextIfExists(path.join(repoRoot, '.github', 'workflows', 'quality-gate.yml'));
  if (wf === null) {
    addFinding('IMM-03', '.github/workflows/quality-gate.yml', 'Missing workflow file');
  } else {
    const ccMatch = wf.match(/^  control-center-ci:\s*$([\s\S]*?)(?=^  [a-z0-9_-]+:\s*$|(?![\s\S]))/im);
    if (!ccMatch) {
      addFinding('IMM-03', '.github/workflows/quality-gate.yml', 'Missing control-center-ci job definition');
    } else if (!/npm\s+run\s+ds:audit\b/.test(ccMatch[1])) {
      addFinding('IMM-03', '.github/workflows/quality-gate.yml', 'control-center-ci job omits `npm run ds:audit` (CI vs local verify drift)');
    }
  }

  const wsPicker = readTextIfExists(path.join(repoRoot, 'control-center', 'src', 'modules', 'workspace-picker.mjs'));
  const wsRuntime = readTextIfExists(path.join(repoRoot, 'desktop', 'src', 'workspace-runtime.mjs'));
  if (wsPicker === null || wsRuntime === null) {
    addFinding('IMM-03', 'desktop/src/workspace-runtime.mjs', 'Missing workspace-picker.mjs or workspace-runtime.mjs');
  } else {
    const allowlistMatch = wsRuntime.match(/export\s+const\s+DESKTOP_WORKSPACE_ACTIONS_FULL\s*=\s*(?:Object\.freeze\s*\(\s*)?\[([\s\S]*?)\]/);
    if (!allowlistMatch) {
      addFinding('IMM-03', 'desktop/src/workspace-runtime.mjs', 'Missing DESKTOP_WORKSPACE_ACTIONS_FULL array declaration');
    } else {
      const requiredWizard = [...new Set([...wsPicker.matchAll(/'(wizard_[a-z_]+)'/g)].map((m) => m[1]))];
      const missing = requiredWizard.filter((act) => !allowlistMatch[1].includes(`'${act}'`));
      if (missing.length > 0) {
        addFinding('IMM-03', 'desktop/src/workspace-runtime.mjs', `Missing wizard actions in Desktop parity allowlist: ${missing.join(', ')}`);
      }
    }
  }
}

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  env.GCM_INTERACTIVE = 'never';
  env.LC_ALL = 'C';
  return env;
}

function getGitCommitCount(repoRoot) {
  const res = spawnSync('git', ['-C', repoRoot, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
  if (res.status !== 0) return null;
  const n = Number(String(res.stdout || '').trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isGitShallowRepository(repoRoot) {
  const res = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--is-shallow-repository'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
  if (res.status !== 0) return false;
  return String(res.stdout || '').trim().toLowerCase() === 'true';
}

function checkImm04AuditRegistryFreshness(repoRoot, nowMs, addFinding, insights) {
  if (!Number.isFinite(nowMs)) {
    addFinding('IMM-04', 'config/audit-registry.json', 'Invalid reference timestamp (--now)');
    return;
  }
  const regPath = path.join(repoRoot, 'config', 'audit-registry.json');
  const reg = readJsonIfExists(regPath);
  if (reg === null) {
    addFinding('IMM-04', 'config/audit-registry.json', 'Missing audit-registry.json');
    return;
  }
  if (reg.__parseError) {
    addFinding('IMM-04', 'config/audit-registry.json', 'Invalid JSON');
    return;
  }
  const updatedMs = Date.parse(String(reg.updatedAtUtc || ''));
  if (!Number.isFinite(updatedMs)) {
    addFinding('IMM-04', 'config/audit-registry.json', 'Missing or invalid updatedAtUtc');
  } else {
    const ageDays = (nowMs - updatedMs) / (86400 * 1000);
    insights.auditRegistryAgeDays = Math.round(ageDays * 10) / 10;
    if (ageDays > 30) {
      addFinding('IMM-04', 'config/audit-registry.json', `updatedAtUtc is ${insights.auditRegistryAgeDays} days old (>30d)`);
    } else if (ageDays < -1) {
      addFinding('IMM-04', 'config/audit-registry.json', `updatedAtUtc is in the future (${insights.auditRegistryAgeDays}d)`);
    }
  }
  const recordedRaw = reg?.preflight?.repoCommits;
  const recorded = typeof recordedRaw === 'number' && Number.isInteger(recordedRaw) && recordedRaw >= 0 ? recordedRaw : null;
  if (recorded === null) {
    addFinding('IMM-04', 'config/audit-registry.json', 'Missing or invalid non-negative integer preflight.repoCommits');
  } else if (isGitShallowRepository(repoRoot)) {
    insights.auditRegistryShallowClone = true;
    insights.auditRegistryCommitDrift = null;
  } else {
    const actual = getGitCommitCount(repoRoot);
    if (actual === null) {
      addFinding('IMM-04', 'config/audit-registry.json', 'Unable to read git rev-list --count HEAD for freshness verification');
    } else {
      const drift = Math.abs(actual - recorded);
      insights.auditRegistryCommitDrift = drift;
      if (drift > 40) {
        addFinding('IMM-04', 'config/audit-registry.json', `preflight.repoCommits=${recorded} drifts by ${drift} commits from HEAD=${actual} (>40)`);
      }
    }
  }
  const defects = Array.isArray(reg.defects) ? reg.defects : [];
  insights.auditRegistryDefects = defects.length;
  insights.auditRegistryNullGuards = defects.filter((d) => !d?.guardId).length;
  insights.auditRegistryNoneProofs = defects.filter((d) => d?.regressionProof === 'none').length;
}

function checkImm05TempDirAndOracleHygiene(repoRoot, addFinding) {
  const testRoots = [
    path.join(repoRoot, 'tests'),
    path.join(repoRoot, 'control-center', 'test'),
    path.join(repoRoot, 'orchestrator', 'test'),
    path.join(repoRoot, 'desktop', 'test'),
  ];
  for (const r of testRoots) {
    for (const f of listFiles(r, (_p, n) => /\.(?:mjs|js|cjs|ps1)$/i.test(n))) {
      const rel = relPosix(repoRoot, f);
      if (rel === 'tests/df-defect-immunity-checks.ps1') continue;
      const src = readTextIfExists(f) || '';
      if (/mkdtemp(?:Sync)?\s*\(\s*path\.join\(\s*os\.homedir\(\)/.test(src)
          || /New-Item\b[^\n]*\$env:USERPROFILE\\df/i.test(src)) {
        addFinding('IMM-05', rel, 'Test creates temporary directory directly under user home instead of os.tmpdir()/TempRoot');
      }
    }
  }

  const oracles = readTextIfExists(path.join(repoRoot, 'scripts', 'verify-test-oracles.mjs'));
  if (oracles !== null && !oracles.includes('describe|t)\\.skip')) {
    addFinding('IMM-05', 'scripts/verify-test-oracles.mjs', 'ORACLE001 regex does not catch Node `t.skip(...)`');
  }

  const checkwash = readTextIfExists(path.join(repoRoot, 'scripts', 'verify-diff-checkwash.mjs'));
  if (checkwash !== null && !checkwash.includes('!remMap.has(key)')) {
    addFinding('IMM-05', 'scripts/verify-diff-checkwash.mjs', 'CHECKWASH-BASELINE-RAISE does not block newly added non-zero baseline keys');
  }
}

function checkImm06TaskCardSsot(repoRoot, activeTask, addFinding) {
  const tasksDir = path.join(repoRoot, 'tasks');
  const indexTxt = readTextIfExists(path.join(tasksDir, 'INDEX.md'));
  if (indexTxt === null) return;
  const files = listFiles(tasksDir, (_p, n) => /^T-\d{3,}-.+\.md$/.test(n));
  for (const f of files) {
    const base = path.basename(f);
    const idMatch = base.match(/^(T-(\d+))-/);
    if (!idMatch) continue;
    const tid = idMatch[1];
    const num = Number(idMatch[2]);
    if (num < 590) continue;
    if (!indexTxt.includes(`| ${tid} |`)) {
      addFinding('IMM-06', `tasks/${base}`, `Task ${tid} is missing from tasks/INDEX.md`);
    }
    if (tid !== activeTask) {
      const card = readTextIfExists(f) || '';
      if (/^\s*-\s*\*\*Статус\*\*:\s*in_progress\b/m.test(card)) {
        addFinding('IMM-06', `tasks/${base}`, `Merged/non-active task ${tid} is still marked in_progress`);
      }
    }
  }
}

function checkImm07NoShadowGraveyard(repoRoot, addFinding) {
  const qg = readTextIfExists(path.join(repoRoot, 'scripts', 'quality-gate.ps1'));
  if (qg === null) {
    addFinding('IMM-07', 'scripts/quality-gate.ps1', 'Missing scripts/quality-gate.ps1');
    return;
  }
  const requiredBlockGates = ['verify-no-shelfware.mjs', 'verify-test-oracles.mjs', 'df-defect-immunity.mjs'];
  for (const gate of requiredBlockGates) {
    const lineRe = new RegExp(`^.*${gate.replace(/\./g, '\\.')}.*$`, 'gm');
    const execLines = [...qg.matchAll(lineRe)]
      .map((m) => m[0])
      .filter((l) => !l.includes('--self-test') && /^\s*&\s*node\b/i.test(l));
    if (execLines.length === 0) {
      addFinding('IMM-07', 'scripts/quality-gate.ps1', `Gate ${gate} has no executable \`& node\` invocation in quality-gate.ps1`);
    } else if (!execLines.every((l) => /--mode\s+block\b/i.test(l))) {
      addFinding('IMM-07', 'scripts/quality-gate.ps1', `Gate ${gate} must run with explicit \`--mode block\` in quality-gate.ps1`);
    }
  }
}

function detectActiveTaskFromGit(repoRoot) {
  const res = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
  if (res.status !== 0) return '';
  const br = String(res.stdout || '').trim();
  const m = br.match(/^task\/(T-\d+)(?:-|$)/i);
  return m ? m[1].toUpperCase() : '';
}

export function scanDefectImmunity({ repoRoot = DEFAULT_REPO_ROOT, activeTask = '', nowMs = Date.now() } = {}) {
  const findings = [];
  const insights = {};
  const addFinding = (ruleId, file, message) => {
    findings.push({ ruleId, severity: 'ERROR', file, message });
  };
  const resolvedActiveTask = String(activeTask || '').trim().toUpperCase() || detectActiveTaskFromGit(repoRoot);

  checkImm01SemanticShelfware(repoRoot, addFinding);
  checkImm02FalsePass(repoRoot, addFinding);
  checkImm03SsotAndParity(repoRoot, addFinding);
  checkImm04AuditRegistryFreshness(repoRoot, nowMs, addFinding, insights);
  checkImm05TempDirAndOracleHygiene(repoRoot, addFinding);
  checkImm06TaskCardSsot(repoRoot, resolvedActiveTask, addFinding);
  checkImm07NoShadowGraveyard(repoRoot, addFinding);

  return {
    schema: 'df-defect-immunity/v1',
    repoRoot,
    status: findings.length === 0 ? 'pass' : 'fail',
    rulesChecked: 7,
    findingCount: findings.length,
    findings,
    recurrenceInsights: insights,
  };
}

function runSelfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-immunity-selftest-'));
  try {
    const w = (rel, body) => {
      const full = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body, 'utf8');
    };
    w('control-center/src/modules/bad.mjs', [
      'const x = check({ lhs: a, rhs: a });',
      'buildWaveDSupplyChainDiagnostics({ vulns: [] });',
      'const s = createRefcountedOtlpLifecycle().getState();',
      'const ok = mandatoryDenies.length > 0;',
      'buildWaveAEconomyDiagnostics({});',
    ].join('\n'));
    w('scripts/security-watch.ps1', "$state = 'approved_hash_verified'; $reason = 'APPROVAL_AND_HASH_VERIFIED_NO_SCAN_EXECUTED'");
    w('.githooks/pre-push', 'if node scripts/plan.mjs | grep -q "x"; then echo hi; fi');
    w('control-center/design-system/visual-gate.mjs', "if (fixturePath || fixtureHtml) { const r = { browserAvailable: false, overallStatus: evalRes.pass ? 'PASS' : 'FAIL' }; }");
    w('config/capability-map.json', JSON.stringify({ layerA: { dualKb: { localAcceptedRecords: 32 } } }));
    w('knowledge/catalog.json', JSON.stringify({ records: Array.from({ length: 40 }, () => ({ status: 'accepted' })) }));
    w('.github/workflows/quality-gate.yml', 'control-center-ci:\n  steps:\n    - run: npm run ds:check\n');
    w('control-center/src/modules/workspace-picker.mjs', "enum: ['wizard_preflight']");
    w('desktop/src/workspace-runtime.mjs', "export const DESKTOP_WORKSPACE_ACTIONS_FULL = ['pick_folder'];");
    w('config/audit-registry.json', JSON.stringify({ updatedAtUtc: '2020-01-01T00:00:00Z', defects: [] }));
    w('tests/bad.test.mjs', "fs.mkdtempSync(path.join(os.homedir(), 'df-'))");
    w('scripts/verify-test-oracles.mjs', 'const re = /\\b(?:it|test|describe)\\.skip/gi;');
    w('scripts/verify-diff-checkwash.mjs', 'if (remMap.has(key)) {}');
    w('tasks/INDEX.md', '# Index\n');
    w('tasks/T-599-sample.md', '- **Статус**: in_progress\n');
    w('scripts/quality-gate.ps1', "node verify-no-shelfware.mjs --mode shadow\n");

    const rep = scanDefectImmunity({ repoRoot: tmp, nowMs: Date.parse('2026-12-31T00:00:00Z') });
    const rulesHit = new Set(rep.findings.map((f) => f.ruleId));
    for (const expected of ['IMM-01', 'IMM-02', 'IMM-03', 'IMM-04', 'IMM-05', 'IMM-06', 'IMM-07']) {
      if (!rulesHit.has(expected)) {
        throw new Error(`IMMUNITY_SELFTEST_FAIL: missing ${expected}; got [${[...rulesHit].join(',')}]`);
      }
    }
    if (rep.status !== 'fail' || rep.findingCount < 14) {
      throw new Error(`IMMUNITY_SELFTEST_FAIL: expected fail with >=14 findings, got status=${rep.status} count=${rep.findingCount}`);
    }
    console.log(`DEFECT-IMMUNITY-SELFTEST=PASS rules=7 injectedFindings=${rep.findingCount}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    if (opts.selfTest) {
      runSelfTest();
      process.exit(0);
    }
  } catch (err) {
    console.error(`DEFECT-IMMUNITY=ERROR (${err?.message || err})`);
    process.exit(2);
  }
  const nowMs = opts.nowIso ? Date.parse(opts.nowIso) : Date.now();
  const report = scanDefectImmunity({ repoRoot: opts.repoRoot, activeTask: opts.activeTask, nowMs });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`DEFECT-IMMUNITY=${report.status.toUpperCase()} (mode=${opts.mode}; rules=${report.rulesChecked}; findings=${report.findingCount})`);
    for (const f of report.findings.slice(0, 25)) {
      console.log(`  [${f.ruleId}] ${f.file}: ${f.message}`);
    }
  }
  if (opts.mode === 'block' && report.status !== 'pass') {
    process.exit(1);
  }
}
