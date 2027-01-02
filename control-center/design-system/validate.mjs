#!/usr/bin/env node
/**
 * DF Design Engine v3.0 (Wave 3, T-448) — Anti-Slop Linter v2 & Safe Codemod CLI.
 * Zero dependencies, Node >= 22 ESM.
 *
 *   node validate.mjs [--json] [--score] [--sarif] [--audit-json] [--fix] [--dry-run] [--scan <dir>] <files...>
 *   Exits 1 if score < 7 OR any non-compensable blocker fires (even with --json / --score).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySafeCodemods, fixFiles } from './codemods.mjs';
import { SLOP_RULES, computeIndependentRubric, extractLintContext } from './rules-slop.mjs';
import {
  DTCG_COLOR_SPACES,
  checkPrivacyCleanReflow320,
  compareSemanticElements,
  createImmutableVisualDiffSnapshot,
  evaluateCalmColourBudget,
  lintDtcgCompositeColorTokens,
  lintPurposeAwareTokens,
  validateVisualDiffStructuredReport,
} from '../src/core/design-studio-craft.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export {
  DTCG_COLOR_SPACES,
  SLOP_RULES,
  applySafeCodemods,
  checkPrivacyCleanReflow320,
  compareSemanticElements,
  computeIndependentRubric,
  createImmutableVisualDiffSnapshot,
  evaluateCalmColourBudget,
  fixFiles,
  lintDtcgCompositeColorTokens,
  lintPurposeAwareTokens,
  validateVisualDiffStructuredReport,
};

const GENERATED_TOKEN_FILE_RE =
  /(?:^|[\\/])(?:df\.tokens\.json|df-tokens\.css|tokens\.catalog\.json|tokens\.listing\.json|contrast-report\.json)$/i;

export function lintSource(source, file = 'snippet.html') {
  if (GENERATED_TOKEN_FILE_RE.test(file)) {
    return { file, tokenFile: true, score: 10, verdict: 'PREMIUM', blockerCount: 0, findings: [] };
  }

  const ctx = extractLintContext(source, file);
  const findings = [];
  for (const rule of SLOP_RULES) {
    const hit = Number(rule.test(ctx)) || 0;
    if (hit > 0) {
      findings.push({
        rule: rule.id,
        group: rule.group,
        axis: rule.axis,
        blocker: rule.blocker,
        weight: rule.weight,
        file,
        count: hit,
        title: rule.title,
        fix: rule.fix,
      });
    }
  }

  const penalty = findings.reduce(
    (sum, f) => sum + f.weight * Math.min(3, f.count) * (f.group === 'slop' ? 3 : 1),
    0,
  );
  const score = Math.max(0, Math.min(10, Math.round((10 - penalty * 0.5) * 10) / 10));
  const blockerCount = findings.filter((f) => f.blocker).length;
  const verdict = blockerCount > 0 || score < 7 ? 'FAIL' : score >= 9 ? 'PREMIUM' : 'ACCEPTABLE';

  return {
    file,
    tokenFile: false,
    score,
    penalty,
    blockerCount,
    verdict,
    findings,
  };
}

export function lintFiles(targetPaths) {
  const reports = targetPaths.map((p) => lintSource(fs.readFileSync(p, 'utf8'), p));
  const allFindings = reports.flatMap((r) => r.findings);
  const penalty = reports.reduce((s, r) => s + (r.penalty || 0), 0);
  const score = Math.max(0, Math.min(10, Math.round((10 - penalty * 0.5) * 10) / 10));
  const blockerCount = allFindings.filter((f) => f.blocker).length;
  const pass = blockerCount === 0 && score >= 7;
  return {
    schema: 'df-design-os/validate/v3.0',
    ruleCount: SLOP_RULES.length,
    pass,
    score,
    blockerCount,
    penalty,
    verdict: pass ? (score >= 9 ? 'PREMIUM' : 'ACCEPTABLE') : 'FAIL',
    files: reports.map((r) => ({ file: r.file, score: r.score, blockerCount: r.blockerCount })),
    findings: allFindings,
  };
}

function collectUiFiles(dirPath, out = []) {
  const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.worktrees']);
  const EXTS = new Set(['.css', '.html', '.htm', '.mjs', '.js', '.jsx', '.ts', '.tsx']);
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectUiFiles(path.join(dirPath, entry.name), out);
    } else if (entry.isFile() && EXTS.has(path.extname(entry.name).toLowerCase())) {
      out.push(path.join(dirPath, entry.name));
    }
  }
  return out;
}

/**
 * Foundations scan across a project folder (inspired by impeccable foundations-scan).
 */
export function scanFoundations(targetDir) {
  const absDir = path.resolve(targetDir);
  const uiFiles = collectUiFiles(absDir, []);
  const lintReport = lintFiles(uiFiles);
  let tokenRefCount = 0;
  let logicalCssCount = 0;
  let physicalCssCount = 0;
  for (const f of uiFiles) {
    const src = fs.readFileSync(f, 'utf8');
    tokenRefCount += (src.match(/var\(\s*--df-/g) || []).length;
    logicalCssCount += (src.match(/(?:margin-inline|padding-inline|inset-inline|border-inline|text-align\s*:\s*(?:start|end))/gi) || []).length;
    physicalCssCount += (src.match(/(?:margin-left|margin-right|padding-left|padding-right|text-align\s*:\s*(?:left|right))/gi) || []).length;
  }
  return {
    schema: 'df-design-os/foundations-scan/v1.0',
    scannedFiles: uiFiles.length,
    tokenRefCount,
    logicalCssCount,
    physicalCssCount,
    ...lintReport,
  };
}

/**
 * Builds SARIF 2.1.0 L2 output with strict relative URIs (no host path leakage).
 */
export function toSarif210(report, projectRoot = process.cwd()) {
  const absRoot = path.resolve(projectRoot);
  const rulesSeen = new Map();
  const results = (report.findings || []).map((f) => {
    if (!rulesSeen.has(f.rule)) {
      rulesSeen.set(f.rule, {
        id: f.rule,
        name: f.rule,
        shortDescription: { text: f.title },
        help: { text: f.fix },
      });
    }
    const relUri = path.relative(absRoot, path.resolve(f.file)).replace(/\\/g, '/');
    const safeUri = (relUri.startsWith('..') || path.isAbsolute(relUri) || /^[A-Za-z]:/.test(relUri))
      ? path.basename(f.file)
      : relUri;
    return {
      ruleId: f.rule,
      level: f.blocker ? 'error' : 'warning',
      message: { text: `${f.title} (x${f.count}). ${f.fix}` },
      locations: [{ physicalLocation: { artifactLocation: { uri: safeUri } } }],
    };
  });

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'df-design-engine',
            version: '3.0.0',
            rules: [...rulesSeen.values()],
          },
        },
        results,
      },
    ],
  };
}

export function loadContrastVerification(contrastReportPath) {
  const target = contrastReportPath || path.join(HERE, 'dist', 'contrast-report.json');
  if (!fs.existsSync(target)) {
    return { contrastChecked: false, contrastPass: false, reason: 'ERR_NO_CONTRAST_DATA' };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { contrastChecked: false, contrastPass: false, reason: 'ERR_NO_CONTRAST_DATA' };
  }
  const summary = parsed?.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    return { contrastChecked: false, contrastPass: false, reason: 'ERR_NO_CONTRAST_DATA' };
  }
  const themes = Object.values(summary);
  if (themes.length === 0) {
    return { contrastChecked: false, contrastPass: false, reason: 'ERR_NO_CONTRAST_DATA' };
  }
  const allValidAndPassed = themes.every((t) => (
    t && typeof t === 'object'
    && Number.isFinite(Number(t.total)) && Number(t.total) > 0
    && Number.isFinite(Number(t.failed)) && Number(t.failed) === 0
  ));
  return {
    contrastChecked: true,
    contrastPass: allValidAndPassed,
    reason: allValidAndPassed ? null : 'CONTRAST_WCAG_APCA_FAILED',
  };
}

/**
 * Builds structured design.audit.v1 report with independent 8-axis 0-4 rubric and non-compensable blockers.
 */
export function buildAuditV1Report({ sourceSha = '0000000', lintReport, contrastPass = false, contrastChecked = true } = {}) {
  const blockers = [];
  if (!contrastChecked) blockers.push('ERR_NO_CONTRAST_DATA');
  else if (!contrastPass) blockers.push('CONTRAST_WCAG_APCA_FAILED');
  for (const f of lintReport?.findings || []) {
    if (f.blocker && !blockers.includes(f.rule)) blockers.push(f.rule);
  }
  const score10 = Number(lintReport?.score ?? 10);
  const rubric = computeIndependentRubric(lintReport?.findings || [], { contrastPass, contrastChecked });

  return {
    schema_id: 'design.audit.v1',
    source_sha: String(sourceSha || '0000000').slice(0, 64),
    status: blockers.length === 0 && score10 >= 7 ? 'PASS' : 'FAIL',
    score_0_10: score10,
    craft_score_0_100: Math.round(score10 * 10),
    non_compensable_blockers: blockers,
    rubric_0_4: rubric,
    findings: (lintReport?.findings || []).map((f) => ({
      rule_id: f.rule,
      severity: f.blocker ? 'blocker' : 'warn',
      observation: `${f.title} (x${f.count})`,
      impact: f.blocker ? 'Блокирует приёмку по стандарту DF Design Engine' : 'Снижает качество гигиены интерфейса',
      evidence: path.basename(f.file),
      action: f.fix,
    })),
  };
}

function parseArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return '';
}

function main() {
  const args = process.argv.slice(2);
  const jsonOut = args.includes('--json');
  const scoreOnly = args.includes('--score');
  const sarifOut = args.includes('--sarif');
  const auditJson = args.includes('--audit-json');
  const fixMode = args.includes('--fix');
  const dryRun = args.includes('--dry-run');
  const scanDir = parseArgValue(args, '--scan');
  const sha = parseArgValue(args, '--sha') || '0000000';
  const contrastReportPath = parseArgValue(args, '--contrast-report');

  if (fixMode) {
    let targetFiles = [];
    if (scanDir) {
      if (!fs.existsSync(scanDir)) {
        console.error(`validate: directory not found: ${scanDir}`);
        process.exit(2);
      }
      targetFiles = collectUiFiles(path.resolve(scanDir), []);
    } else {
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--scan' || args[i] === '--sha' || args[i] === '--contrast-report') { i++; continue; }
        if (!args[i].startsWith('--')) targetFiles.push(path.resolve(args[i]));
      }
      if (targetFiles.length === 0) {
        console.error('Usage: node validate.mjs --fix [--dry-run] [--json] [--sarif] [--audit-json] [--score] [--scan <dir>] <files...>');
        process.exit(2);
      }
      for (const f of targetFiles) {
        if (!fs.existsSync(f)) {
          console.error(`validate: file not found: ${f}`);
          process.exit(2);
        }
      }
    }
    const fixReport = fixFiles(targetFiles, { dryRun });
    if (sarifOut || auditJson || scoreOnly) {
      const postReport = lintFiles(targetFiles);
      if (sarifOut) {
        console.log(JSON.stringify(toSarif210(postReport, scanDir || process.cwd()), null, 2));
        process.exit(postReport.pass ? 0 : 1);
      }
      if (auditJson) {
        const cv = loadContrastVerification(contrastReportPath);
        const audit = buildAuditV1Report({ sourceSha: sha, lintReport: postReport, contrastPass: cv.contrastPass, contrastChecked: cv.contrastChecked });
        console.log(JSON.stringify(audit, null, 2));
        process.exit(postReport.pass && audit.status === 'PASS' ? 0 : 1);
      }
      console.log(postReport.score.toFixed(1));
      process.exit(postReport.pass ? 0 : 1);
    }
    if (jsonOut) {
      console.log(JSON.stringify(fixReport, null, 2));
    } else {
      console.log(`DF Design Engine v3.0 Fix (${dryRun ? 'dry-run' : 'applied'}) — files changed: ${fixReport.filesChanged}/${fixReport.filesScanned}, edits: ${fixReport.totalEdits}`);
    }
    process.exit(0);
  }

  let report;
  if (scanDir) {
    if (!fs.existsSync(scanDir)) {
      console.error(`validate: directory not found: ${scanDir}`);
      process.exit(2);
    }
    report = scanFoundations(scanDir);
  } else {
    const files = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--scan' || args[i] === '--sha' || args[i] === '--contrast-report') { i++; continue; }
      if (!args[i].startsWith('--')) files.push(path.resolve(args[i]));
    }
    if (files.length === 0) {
      console.error('Usage: node validate.mjs [--json] [--score] [--sarif] [--audit-json] [--fix] [--dry-run] [--scan <dir>] <files...>');
      process.exit(2);
    }
    for (const f of files) {
      if (!fs.existsSync(f)) {
        console.error(`validate: file not found: ${f}`);
        process.exit(2);
      }
    }
    report = lintFiles(files);
  }

  if (sarifOut) {
    console.log(JSON.stringify(toSarif210(report, scanDir || process.cwd()), null, 2));
    process.exit(report.pass ? 0 : 1);
  }
  if (auditJson) {
    const cv = loadContrastVerification(contrastReportPath);
    const audit = buildAuditV1Report({ sourceSha: sha, lintReport: report, contrastPass: cv.contrastPass, contrastChecked: cv.contrastChecked });
    console.log(JSON.stringify(audit, null, 2));
    process.exit(report.pass && audit.status === 'PASS' ? 0 : 1);
  }
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.pass ? 0 : 1);
  }
  if (scoreOnly) {
    console.log(report.score.toFixed(1));
    process.exit(report.pass ? 0 : 1);
  }

  console.log(`DF Design Engine v3.0 Linter (${SLOP_RULES.length} rules) — Score: ${report.score.toFixed(1)}/10 [${report.verdict}] (blockers: ${report.blockerCount})`);
  for (const f of report.findings) {
    console.log(`  [${f.rule}] (${f.blocker ? 'BLOCKER' : 'WARN'}) ${f.title} x${f.count} -> ${f.fix}`);
  }
  process.exit(report.pass ? 0 : 1);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'validate.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
