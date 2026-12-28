#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Diff-Scoped Micro-Mutation Verifier (pure Node 24 built-ins).
 * Inspired by Meta ACH (arXiv:2501.12862) & JiTTests (arXiv:2601.22832).
 * Runs <= 8 targeted mutators strictly on changed diff lines using Node 24
 * `module.registerHooks` in-memory module interception (source files on disk are never mutated).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MUTATORS = [
  { id: 'MUT-EQ-STRICT', from: '===', to: '!==' },
  { id: 'MUT-NEQ-STRICT', from: '!==', to: '===' },
  { id: 'MUT-AND-TO-OR', from: '&&', to: '||' },
  { id: 'MUT-OR-TO-AND', from: '||', to: '&&' },
  { id: 'MUT-GTE-TO-GT', from: '>=', to: '>' },
  { id: 'MUT-LTE-TO-LT', from: '<=', to: '<' },
  { id: 'MUT-TRUE-TO-FALSE', from: 'return true;', to: 'return false;' },
  { id: 'MUT-FALSE-TO-TRUE', from: 'return false;', to: 'return true;' },
];

const TEST_ROOTS = ['control-center/test', 'orchestrator/test', 'desktop/test', 'tests'];

export function parseChangedLineRanges(diffText) {
  const ranges = [];
  const re = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(String(diffText || '')))) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count > 0 && Number.isFinite(start)) {
      ranges.push([start, start + count - 1]);
    }
  }
  return ranges;
}

function lineNumberAt(src, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function isCommentOrBlankLine(src, idx) {
  const lineStart = src.lastIndexOf('\n', idx - 1) + 1;
  const lineEnd = src.indexOf('\n', idx);
  const line = src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd);
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return true;
  const col = idx - lineStart;
  const slComment = line.indexOf('//');
  if (slComment >= 0 && slComment < col) return true;
  return false;
}

function lineInRanges(lineNo, ranges) {
  for (const [s, e] of ranges) {
    if (lineNo >= s && lineNo <= e) return true;
  }
  return false;
}

export function generateMutants(source, { maxMutants = 8, changedLines = null } = {}) {
  const src = String(source || '');
  const mutants = [];
  const hasRanges = Array.isArray(changedLines) && changedLines.length > 0;

  for (const m of MUTATORS) {
    if (mutants.length >= maxMutants) break;
    let searchFrom = 0;
    while (searchFrom < src.length) {
      const idx = src.indexOf(m.from, searchFrom);
      if (idx < 0) break;
      searchFrom = idx + m.from.length;
      if (isCommentOrBlankLine(src, idx)) continue;
      const lineNo = lineNumberAt(src, idx);
      if (hasRanges && !lineInRanges(lineNo, changedLines)) continue;
      const mutated = src.slice(0, idx) + m.to + src.slice(idx + m.from.length);
      if (mutated === src) continue; // provably equivalent filter
      mutants.push({ id: m.id, offset: idx, line: lineNo, code: mutated });
      break; // one representative mutant per operator per file
    }
  }
  return mutants;
}

export function classifyDiffFiles(files = []) {
  const codeFiles = files.filter((f) => /\.(?:mjs|js|cjs)$/i.test(f) && !/(?:^|\/)(?:tests?|docs|tasks)\//i.test(f));
  if (codeFiles.length === 0) return { applicable: false, reason: 'docs_or_non_js_only', files: [] };
  return { applicable: true, reason: 'js_code_diff', files: codeFiles };
}

export function resolveTestCwd(repoRoot, testRelPath) {
  const rel = String(testRelPath || '').replace(/\\/g, '/');
  if (rel.startsWith('control-center/')) return path.join(repoRoot, 'control-center');
  if (rel.startsWith('orchestrator/')) return path.join(repoRoot, 'orchestrator');
  if (rel.startsWith('desktop/')) return path.join(repoRoot, 'desktop');
  return repoRoot;
}

export function discoverTargetTests(repoRoot, sourceRelPath, { maxTests = 1 } = {}) {
  const base = path.basename(sourceRelPath);
  const stem = base.replace(/\.(?:mjs|js|cjs)$/i, '');
  const matches = [];
  const seen = new Set();

  for (const rootRel of TEST_ROOTS) {
    const absRoot = path.join(repoRoot, rootRel);
    if (!fs.existsSync(absRoot)) continue;
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== 'node_modules') walk(full);
        } else if (ent.isFile() && /\.(?:test|spec)\.(?:mjs|js)$/i.test(ent.name)) {
          const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
          if (seen.has(rel)) continue;
          let txt = '';
          let size = 0;
          try {
            const st = fs.statSync(full);
            size = st.size;
            txt = fs.readFileSync(full, 'utf8');
          } catch {
            continue;
          }
          const testStem = ent.name.replace(/\.(?:test|spec)\.(?:mjs|js)$/i, '');
          const importsBase = txt.includes(`/${base}`) || txt.includes(`'${base}'`) || txt.includes(`"${base}"`);
          if (importsBase || testStem === stem) {
            seen.add(rel);
            const score = (testStem === stem ? 2 : 0) + (importsBase ? 1 : 0);
            matches.push({ rel, abs: full, score, size });
          }
        }
      }
    };
    walk(absRoot);
  }
  matches.sort((a, b) => b.score - a.score || a.size - b.size || a.rel.localeCompare(b.rel));
  return matches.slice(0, maxTests);
}

export function runMutantWithInMemoryHook(absTargetPath, mutatedCode, absTestPaths, timeoutMs = 5000, cwd = undefined) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-mut-hook-'));
  try {
    const targetUrl = pathToFileURL(path.resolve(absTargetPath)).href;
    const mutPath = path.join(tmpDir, 'mutated.mjs');
    const hookPath = path.join(tmpDir, 'loader.mjs');
    fs.writeFileSync(mutPath, mutatedCode, 'utf8');
    const hookCode = [
      "import fs from 'node:fs';",
      "import { registerHooks } from 'node:module';",
      `const TARGET_URL = ${JSON.stringify(targetUrl)};`,
      `const MUTATED_SOURCE = fs.readFileSync(${JSON.stringify(mutPath)}, 'utf8');`,
      'registerHooks({',
      '  load(url, context, nextLoad) {',
      '    if (url === TARGET_URL) {',
      "      return { format: 'module', shortCircuit: true, source: MUTATED_SOURCE };",
      '    }',
      '    return nextLoad(url, context);',
      '  },',
      '});',
      '',
    ].join('\n');
    fs.writeFileSync(hookPath, hookCode, 'utf8');
    const hookUrl = pathToFileURL(hookPath).href;
    const tests = Array.isArray(absTestPaths) ? absTestPaths : [absTestPaths];
    const res = spawnSync(
      process.execPath,
      ['--import', hookUrl, '--test', ...tests],
      { ...(cwd ? { cwd } : {}), timeout: Math.max(1000, timeoutMs), encoding: 'utf8' },
    );
    if (res.error && res.error.code === 'ETIMEDOUT') {
      return { timedOut: true, status: null };
    }
    return { timedOut: false, status: res.status };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runDiffMutation({
  repoRoot = process.cwd(),
  baseRef = 'origin/main',
  mode = 'shadow',
  maxMutants = 8,
  budgetMs = 15_000,
} = {}) {
  const normMode = String(mode || 'shadow').toLowerCase();
  const diff = spawnSync('git', ['diff', '--name-only', `${baseRef}...HEAD`], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 5000,
  });
  const files = diff.status === 0 ? diff.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const cls = classifyDiffFiles(files);

  if (normMode === 'classify-only') {
    return {
      schema: 'diff-mutation/v1',
      mode: normMode,
      status: cls.applicable ? 'READY' : 'NOT_APPLICABLE',
      reason: cls.reason,
      candidates: cls.files,
      mutatorCount: MUTATORS.length,
    };
  }

  if (!cls.applicable) {
    return {
      schema: 'diff-mutation/v1',
      mode: normMode,
      status: 'NOT_APPLICABLE',
      reason: cls.reason,
      candidates: [],
      mutatorCount: MUTATORS.length,
      killed: 0,
      survived: 0,
      inconclusive: 0,
      total: 0,
      details: [],
    };
  }

  const deadline = Date.now() + Math.max(2000, Number(budgetMs) || 15_000);
  const workItems = [];
  for (const rel of cls.files) {
    const abs = path.resolve(repoRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const tests = discoverTargetTests(repoRoot, rel, { maxTests: 1 });
    if (tests.length === 0) continue;
    const hunkDiff = spawnSync('git', ['diff', '-U0', `${baseRef}...HEAD`, '--', rel], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
    });
    const changedLines = hunkDiff.status === 0 ? parseChangedLineRanges(hunkDiff.stdout) : [];
    const src = fs.readFileSync(abs, 'utf8');
    const mutants = generateMutants(src, {
      maxMutants: Math.max(1, maxMutants - workItems.length),
      changedLines: changedLines.length > 0 ? changedLines : null,
    });
    const testCwd = resolveTestCwd(repoRoot, tests[0].rel);
    for (const mut of mutants) {
      if (workItems.length >= maxMutants) break;
      workItems.push({ file: rel, abs, tests: tests.map((t) => t.abs), testRels: tests.map((t) => t.rel), testCwd, mut });
    }
    if (workItems.length >= maxMutants) break;
  }

  if (workItems.length === 0) {
    return {
      schema: 'diff-mutation/v1',
      mode: normMode,
      status: 'NO_TARGET_TEST',
      reason: 'no_paired_tests_or_mutants_in_diff',
      candidates: cls.files,
      mutatorCount: MUTATORS.length,
      killed: 0,
      survived: 0,
      inconclusive: 0,
      total: 0,
      details: [],
    };
  }

  // Run baseline tests once per unique test set (with package-scoped cwd) before mutation.
  // Isolate a failing baseline to its item(s) instead of aborting the entire diff run.
  const baselineResults = new Map();
  let killed = 0;
  let survived = 0;
  let inconclusive = 0;
  const details = [];

  for (const item of workItems) {
    const key = `${item.testCwd}|${item.tests.join('|')}`;
    if (!baselineResults.has(key)) {
      const remaining = deadline - Date.now();
      if (remaining <= 500) {
        baselineResults.set(key, 'INCONCLUSIVE_BUDGET');
      } else {
        const baseRun = spawnSync(process.execPath, ['--test', ...item.tests], {
          cwd: item.testCwd,
          timeout: Math.max(1000, remaining),
          encoding: 'utf8',
        });
        baselineResults.set(key, baseRun.status === 0 ? 'OK' : 'BASELINE_FAILED');
      }
    }
    const baseOutcome = baselineResults.get(key);
    if (baseOutcome !== 'OK') {
      inconclusive++;
      details.push({ file: item.file, id: item.mut.id, line: item.mut.line, test: item.testRels[0], outcome: baseOutcome });
      continue;
    }

    const remaining = deadline - Date.now();
    if (remaining <= 500) {
      inconclusive++;
      details.push({ file: item.file, id: item.mut.id, line: item.mut.line, test: item.testRels[0], outcome: 'INCONCLUSIVE_BUDGET' });
      continue;
    }
    const res = runMutantWithInMemoryHook(item.abs, item.mut.code, item.tests, remaining, item.testCwd);
    if (res.timedOut) {
      inconclusive++;
      details.push({ file: item.file, id: item.mut.id, line: item.mut.line, test: item.testRels[0], outcome: 'INCONCLUSIVE_TIMEOUT' });
    } else if (res.status !== 0) {
      killed++;
      details.push({ file: item.file, id: item.mut.id, line: item.mut.line, test: item.testRels[0], outcome: 'KILLED' });
    } else {
      survived++;
      details.push({ file: item.file, id: item.mut.id, line: item.mut.line, test: item.testRels[0], outcome: 'SURVIVED' });
    }
  }

  const allBaselineFailed = killed === 0 && survived === 0 && details.length > 0 && details.every((d) => d.outcome === 'BASELINE_FAILED');
  const finalStatus = allBaselineFailed
    ? 'BASELINE_FAILED'
    : (survived > 0 ? 'SURVIVED' : (inconclusive > 0 && killed === 0 ? 'INCONCLUSIVE_BUDGET' : 'KILLED_ALL'));

  return {
    schema: 'diff-mutation/v1',
    mode: normMode,
    status: finalStatus,
    reason: 'diff_scoped_in_memory_hooks',
    candidates: cls.files,
    mutatorCount: MUTATORS.length,
    killed,
    survived,
    inconclusive,
    total: workItems.length,
    details,
  };
}

function runInExternalTemp(targetSrc, testSrc, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-mut-'));
  try {
    const modPath = path.join(tmpDir, 'target.mjs');
    const testPath = path.join(tmpDir, 'check.test.mjs');
    fs.writeFileSync(modPath, targetSrc, 'utf8');
    fs.writeFileSync(testPath, testSrc, 'utf8');
    const baseline = spawnSync(process.execPath, ['--test', testPath], { timeout: Math.max(1000, deadline - Date.now()), encoding: 'utf8' });
    if (baseline.status !== 0) return { status: 'BASELINE_FAILED', killed: 0, survived: 0, total: 0 };

    const mutants = generateMutants(targetSrc);
    let killed = 0;
    let survived = 0;
    const details = [];
    for (const mut of mutants) {
      if (Date.now() > deadline) {
        details.push({ id: mut.id, outcome: 'INCONCLUSIVE_BUDGET' });
        break;
      }
      const r = runMutantWithInMemoryHook(modPath, mut.code, testPath, Math.max(1000, deadline - Date.now()));
      if (r.status !== 0) {
        killed++;
        details.push({ id: mut.id, outcome: 'KILLED' });
      } else {
        survived++;
        details.push({ id: mut.id, outcome: 'SURVIVED' });
      }
    }
    const afterDisk = fs.readFileSync(modPath, 'utf8');
    if (afterDisk !== targetSrc) throw new Error('SELFTEST_FAIL:source_file_modified_on_disk');
    return {
      status: survived === 0 ? 'KILLED_ALL' : 'SURVIVED',
      killed,
      survived,
      total: mutants.length,
      details,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runSelfTest() {
  const docs = classifyDiffFiles(['docs/README.md', 'tasks/T-528.md']);
  if (docs.applicable !== false) throw new Error('SELFTEST_FAIL:docs_only_must_be_NOT_APPLICABLE');

  const fakeRoot = path.resolve(os.tmpdir(), 'df-root-check');
  if (resolveTestCwd(fakeRoot, 'control-center/test/x.test.mjs') !== path.join(fakeRoot, 'control-center')) {
    throw new Error('SELFTEST_FAIL:resolveTestCwd_control_center');
  }
  if (resolveTestCwd(fakeRoot, 'orchestrator/test/y.test.mjs') !== path.join(fakeRoot, 'orchestrator')) {
    throw new Error('SELFTEST_FAIL:resolveTestCwd_orchestrator');
  }
  if (resolveTestCwd(fakeRoot, 'tests/z.test.mjs') !== fakeRoot) {
    throw new Error('SELFTEST_FAIL:resolveTestCwd_root');
  }

  const ranges = parseChangedLineRanges('@@ -1,2 +10,3 @@\n+a\n+b\n+c\n@@ -20 +25 @@\n+d\n');
  if (ranges.length !== 2 || ranges[0][0] !== 10 || ranges[0][1] !== 12 || ranges[1][0] !== 25) {
    throw new Error(`SELFTEST_FAIL:bad_hunk_ranges:${JSON.stringify(ranges)}`);
  }

  const multiLineSrc = [
    'export function unchanged(x) { return x === 1; }',
    'export function isPositive(x) {',
    '  return x > 0 && x !== 42 ? true : false;',
    '}',
  ].join('\n') + '\n';
  const scoped = generateMutants(multiLineSrc, { changedLines: [[3, 3]] });
  if (scoped.length === 0 || scoped.some((m) => m.line !== 3)) {
    throw new Error(`SELFTEST_FAIL:changed_lines_filter_broken:${JSON.stringify(scoped.map((m) => m.line))}`);
  }

  const src = 'export function isPositive(x) {\n  return x > 0 && x !== 42 ? true : false;\n}\n';
  const weakTest = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { isPositive } from './target.mjs';\ntest('weak', () => { assert.equal(typeof isPositive, 'function'); });\n";
  const strongTest = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { isPositive } from './target.mjs';\ntest('strong', () => { assert.equal(isPositive(5), true); assert.equal(isPositive(42), false); assert.equal(isPositive(-1), false); });\n";

  const weakRes = runInExternalTemp(src, weakTest);
  if (weakRes.survived === 0) throw new Error(`SELFTEST_FAIL:weak_should_survive:${JSON.stringify(weakRes)}`);
  const strongRes = runInExternalTemp(src, strongTest);
  if (strongRes.killed === 0 || strongRes.survived > 0) throw new Error(`SELFTEST_FAIL:strong_should_kill_all:${JSON.stringify(strongRes)}`);
  console.log(`DIFF-MUTATION-SELFTEST=PASS mutators=${MUTATORS.length} weakSurvived=${weakRes.survived} strongKilled=${strongRes.killed}/${strongRes.total} inMemoryHook=OK docsOnly=NOT_APPLICABLE`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { runSelfTest(); return; }
  const getFlag = (name, def) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const mode = String(getFlag('--mode', 'shadow')).toLowerCase();
  const baseRef = getFlag('--base', 'origin/main');
  const repoRoot = path.resolve(getFlag('--repo-root', process.cwd()));
  const budgetMs = Number(getFlag('--budget-ms', '15000'));
  const maxMutants = Math.min(8, Math.max(1, Number(getFlag('--max-mutants', '8'))));

  const result = runDiffMutation({ repoRoot, baseRef, mode, maxMutants, budgetMs });
  console.log(JSON.stringify(result, null, 2));
  if (mode === 'block' && result.survived > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
