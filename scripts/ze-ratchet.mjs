#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Ratchet Advisor & Updater (`scripts/ze-ratchet.mjs`).
 *   `--check` (default): strictly READ-ONLY. Computes `ratchetSuggestions` for:
 *     - `config/gate-policy.json` (`g04BoolParamBaseline`)
 *     - `config/architecture-budget.json` (`monolithRatchetMaxLines`)
 *     - `config/test-oracle-baseline.json` (`counts`)
 *   `--write`: standalone opt-in update that ONLY lowers baselines (never raises!).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectTestFiles, scanOracleSource } from './verify-test-oracles.mjs';

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJsonLf(p, obj) {
  fs.writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function countLines(filePath) {
  const txt = fs.readFileSync(filePath, 'utf8');
  return txt.length === 0 ? 0 : txt.split(/\r?\n/).length;
}

function countPsBoolParams(filePath) {
  const txt = fs.readFileSync(filePath, 'utf8');
  const matches = txt.match(/\[(?:bool|boolean)\]\s*\$[A-Za-z_][A-Za-z0-9_]*/gi);
  return matches ? matches.length : 0;
}

export function computeRatchetReport(repoRoot) {
  const root = path.resolve(repoRoot);
  const suggestions = [];

  // 1. config/architecture-budget.json -> monolithRatchetMaxLines
  const archPath = path.join(root, 'config', 'architecture-budget.json');
  const arch = fs.existsSync(archPath) ? readJson(archPath) : null;
  if (arch && arch.monolithRatchetMaxLines) {
    for (const [rel, cap] of Object.entries(arch.monolithRatchetMaxLines)) {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) {
        suggestions.push({ config: 'config/architecture-budget.json', section: 'monolithRatchetMaxLines', key: rel, current: cap, measured: 0, action: 'remove' });
        continue;
      }
      const lines = countLines(abs);
      if (lines < cap) {
        suggestions.push({ config: 'config/architecture-budget.json', section: 'monolithRatchetMaxLines', key: rel, current: cap, measured: lines, action: 'lower' });
      }
    }
  }

  // 2. config/gate-policy.json -> g04BoolParamBaseline
  const policyPath = path.join(root, 'config', 'gate-policy.json');
  const policy = fs.existsSync(policyPath) ? readJson(policyPath) : null;
  if (policy && policy.g04BoolParamBaseline) {
    for (const [rel, cap] of Object.entries(policy.g04BoolParamBaseline)) {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) {
        suggestions.push({ config: 'config/gate-policy.json', section: 'g04BoolParamBaseline', key: rel, current: cap, measured: 0, action: 'remove' });
        continue;
      }
      const actual = countPsBoolParams(abs);
      if (actual < cap) {
        suggestions.push({ config: 'config/gate-policy.json', section: 'g04BoolParamBaseline', key: rel, current: cap, measured: actual, action: actual === 0 ? 'remove' : 'lower' });
      }
    }
  }

  // 3. config/test-oracle-baseline.json -> counts
  const oraclePath = path.join(root, 'config', 'test-oracle-baseline.json');
  const oracle = fs.existsSync(oraclePath) ? readJson(oraclePath) : null;
  if (oracle && oracle.counts) {
    const liveCounts = {};
    for (const rel of collectTestFiles(root)) {
      if (rel === 'scripts/verify-test-oracles.mjs') continue;
      const raw = fs.readFileSync(path.join(root, rel), 'utf8');
      for (const hit of scanOracleSource(rel, raw)) {
        const k = `${hit.file}::${hit.ruleId}`;
        liveCounts[k] = (liveCounts[k] || 0) + 1;
      }
    }
    for (const [key, cap] of Object.entries(oracle.counts)) {
      const actual = Number(liveCounts[key] || 0);
      if (actual < cap) {
        suggestions.push({ config: 'config/test-oracle-baseline.json', section: 'counts', key, current: cap, measured: actual, action: actual === 0 ? 'remove' : 'lower' });
      }
    }
  }

  return {
    schema: 'ze-ratchet/v1',
    repoRoot: root,
    mode: 'check',
    suggestionCount: suggestions.length,
    suggestions,
  };
}

export function applyRatchetReport(report) {
  const byFile = new Map();
  for (const s of report.suggestions) {
    if (s.measured >= s.current && s.action !== 'remove') continue; // strictly decrease-only
    if (!byFile.has(s.config)) byFile.set(s.config, []);
    byFile.get(s.config).push(s);
  }
  const updatedFiles = [];
  for (const [relCfg, items] of byFile.entries()) {
    const absCfg = path.join(report.repoRoot, relCfg);
    if (!fs.existsSync(absCfg)) continue;
    const data = readJson(absCfg);
    let changed = false;
    for (const item of items) {
      const sec = data[item.section];
      if (!sec || !Object.hasOwn(sec, item.key)) continue;
      if (item.action === 'remove' || item.measured <= 0) {
        delete sec[item.key];
        changed = true;
      } else if (item.measured < sec[item.key]) {
        sec[item.key] = item.measured;
        changed = true;
      }
    }
    if (changed) {
      writeJsonLf(absCfg, data);
      updatedFiles.push(relCfg);
    }
  }
  return { ...report, mode: 'write', updatedFiles };
}

function runSelfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ze-ratchet-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'scripts', 'big.html'), 'a\nb\nc\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'scripts', 'fn.ps1'), 'param([bool]$Flag)\n', 'utf8');
    writeJsonLf(path.join(tmp, 'config', 'architecture-budget.json'), {
      schemaVersion: 1,
      monolithRatchetMaxLines: { 'scripts/big.html': 100 },
    });
    writeJsonLf(path.join(tmp, 'config', 'gate-policy.json'), {
      schemaVersion: 1,
      g04BoolParamBaseline: { 'scripts/fn.ps1': 3 },
    });
    const before = fs.readFileSync(path.join(tmp, 'config', 'architecture-budget.json'), 'utf8');
    const chk = computeRatchetReport(tmp);
    const afterCheck = fs.readFileSync(path.join(tmp, 'config', 'architecture-budget.json'), 'utf8');
    if (before !== afterCheck) throw new Error('SELFTEST_FAIL:check_mutated_file');
    if (chk.suggestionCount !== 2) throw new Error(`SELFTEST_FAIL:expected_2_got_${chk.suggestionCount}`);

    const wr = applyRatchetReport(chk);
    if (wr.updatedFiles.length !== 2) throw new Error('SELFTEST_FAIL:write_count');
    const archAfter = readJson(path.join(tmp, 'config', 'architecture-budget.json'));
    const polAfter = readJson(path.join(tmp, 'config', 'gate-policy.json'));
    if (archAfter.monolithRatchetMaxLines['scripts/big.html'] !== 4) throw new Error(`SELFTEST_FAIL:arch_val=${archAfter.monolithRatchetMaxLines['scripts/big.html']}`);
    if (polAfter.g04BoolParamBaseline['scripts/fn.ps1'] !== 1) throw new Error(`SELFTEST_FAIL:pol_val=${polAfter.g04BoolParamBaseline['scripts/fn.ps1']}`);
    // Verify decrease-only: raising fails silently / does nothing
    const again = computeRatchetReport(tmp);
    if (again.suggestionCount !== 0) throw new Error(`SELFTEST_FAIL:not_converged=${again.suggestionCount}`);
    console.log('ZE-RATCHET-SELFTEST=PASS cases=3');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const rIdx = args.indexOf('--repo-root');
  const repoRoot = rIdx >= 0 && args[rIdx + 1]
    ? path.resolve(args[rIdx + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const report = computeRatchetReport(repoRoot);
  if (args.includes('--write')) {
    console.log(JSON.stringify(applyRatchetReport(report), null, 2));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
