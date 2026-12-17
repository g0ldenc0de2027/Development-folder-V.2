#!/usr/bin/env node
/**
 * DF DESIGN OS v2.0 (Phase 0.5) — Anti-Slop & Anti-Bypass Linter.
 * Zero dependencies, Node >= 22 ESM.
 *
 *   node validate.mjs [--json] [--score] <files...>
 *   Exits 1 if score < 7 OR any non-compensable blocker fires (even with --json / --score).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const PURPLE_HEX_RE = /#(?:8b5cf6|7c3aed|a855f7|9333ea|6d28d9|c026d3|d946ef|e879f9|bf5af2|8a2be2|9b5de5)\b/i;

const RULES = [
  {
    id: 'DS-SLOP-01',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Raw hex/rgb/hsl color literal outside tokens/',
    test: (ctx) => ctx.hardcodedHex,
    fix: 'Replace raw hex colors with semantic tokens (var(--df-*)).',
  },
  {
    id: 'DS-SLOP-02',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Purple/violet AI-slop gradient cliché',
    test: (ctx) => ctx.gradientPurple,
    fix: 'Remove generic purple/violet gradients; use calibrated tonal surfaces.',
  },
  {
    id: 'DS-SLOP-06',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Emoji used as UI control icon',
    test: (ctx) => ctx.emojiIcons,
    fix: 'Use the unified vector SVG icon set instead of system emoji.',
  },
  {
    id: 'DS-SLOP-08',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Lorem ipsum or fake vanity metrics',
    test: (ctx) => ctx.lorem || ctx.fakeMetrics,
    fix: 'Use real domain fixtures or explicitly labeled synthetic previews.',
  },
  {
    id: 'DS-SLOP-09',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'backdrop-filter blur without prefers-reduced-transparency fallback',
    test: (ctx) => ctx.unsafeGlass,
    fix: 'Add @media (prefers-reduced-transparency: reduce) opaque fallback and restrict blur to nav chrome.',
  },
  {
    id: 'DS-SLOP-10',
    group: 'slop',
    blocker: true,
    weight: 2,
    title: 'Physical left/right CSS properties instead of logical inline/start/end',
    test: (ctx) => ctx.physicalCss,
    fix: 'Use margin-inline/padding-inline/inset-inline/text-align: start|end for RTL readiness.',
  },
  {
    id: 'DS-SLOP-11',
    group: 'slop',
    blocker: false,
    weight: 2,
    title: 'Inline style= or on*= event handler attribute',
    test: (ctx) => ctx.inlineStyle || ctx.inlineHandler,
    fix: 'Move styles to CSS classes/tokens and bind events declaratively.',
  },
  {
    id: 'DS-SLOP-16',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Decor stacking (simultaneous gradient + blur + heavy shadow)',
    test: (ctx) => ctx.decorStacking,
    fix: 'Keep at most one leading surface treatment (tonal shift + 1px hairline).',
  },
  {
    id: 'DS-SLOP-17',
    group: 'slop',
    blocker: true,
    weight: 2,
    title: 'Direct --df-primitive-* / --df-p-* reference in product code',
    test: (ctx) => ctx.primitiveVarLeak,
    fix: 'Reference semantic or component tokens (--df-surface-*, --df-text-*, --df-button-*), never primitive vars.',
  },
  {
    id: 'DS-SLOP-18',
    group: 'slop',
    blocker: true,
    weight: 3,
    title: 'Design system bypass (CustomButton/Modal2/eslint-disable)',
    test: (ctx) => ctx.bypassPattern,
    fix: 'Reuse registered primitives and remove rule suppression comments.',
  },
  {
    id: 'DS-SLOP-19',
    group: 'slop',
    blocker: false,
    weight: 2,
    title: 'transition: all or click handler on non-interactive div/span',
    test: (ctx) => ctx.transitionAll || ctx.clickableDiv,
    fix: 'Transition explicit properties and use <button>/<a> for interactive triggers.',
  },
  {
    id: 'DS-SLOP-20',
    group: 'warn',
    blocker: false,
    weight: 1,
    title: 'UX-copywriting cliché / stop-word',
    test: (ctx) => ctx.copyStopWords,
    fix: 'Replace generic hype words ("бесшовный", "революционный", "next-gen AI-powered") with concrete actions.',
  },
  {
    id: 'DS-A11Y-01',
    group: 'slop',
    blocker: true,
    weight: 2,
    title: 'Missing :focus-visible style in CSS/HTML',
    test: (ctx) => ctx.noFocus,
    fix: 'Define high-contrast :focus-visible outline (>= 2px) using --df-focus-outline.',
  },
  {
    id: 'DS-A11Y-02',
    group: 'slop',
    blocker: true,
    weight: 2,
    title: 'Animations/transitions without prefers-reduced-motion',
    test: (ctx) => ctx.noReducedMotion,
    fix: 'Provide @media (prefers-reduced-motion: reduce) fallback.',
  },
  {
    id: 'DS-WARN-02',
    group: 'warn',
    blocker: false,
    weight: 1,
    title: 'Off-scale spacing or magic z-index',
    test: (ctx) => ctx.offScaleSpacing + ctx.zIndexMagic,
    fix: 'Use 4px grid spacing and z tokens (0, 100, 200, 300, 400, 500, 600, 700).',
  },
];

function stripCssComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '');
}

export function lintSource(source, file = 'snippet.html') {
  const ext = path.extname(file).toLowerCase();
  const isCss = ext === '.css';
  const isHtml = ext === '.html' || ext === '.htm';
  const isJs = ['.js', '.mjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte'].includes(ext);

  const isGeneratedTokenFile = /(?:^|[\\/])(?:df\.tokens\.json|df-tokens\.css|tokens\.catalog\.json|tokens\.listing\.json|contrast-report\.json)$/i.test(file);
  if (isGeneratedTokenFile) {
    return { file, tokenFile: true, score: 10, verdict: 'PREMIUM', blockerCount: 0, findings: [] };
  }

  const authoredCss = isHtml
    ? [...source.matchAll(/<style(?![^>]*id="df-tokens")[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n')
    : '';
  const css = stripCssComments(isCss ? source : authoredCss);
  const markup = isHtml
    ? source.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    : (isJs ? source : '');
  const jsCode = isJs
    ? source
    : [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const all = [css, markup, jsCode].join('\n');

  const hexMatches = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
  const hardcodedHex = hexMatches.length;

  const gradientPurple =
    /linear-gradient\([^)]*(?:#(?:8b5cf6|7c3aed|a855f7|9333ea|6d28d9|c026d3|d946ef|e879f9)|violet|purple|fuchsia|indigo)/i.test(all) ||
    /from-(?:purple|violet|fuchsia|indigo)-\d+[^"]*to-(?:pink|purple|violet|fuchsia|indigo)-\d+/i.test(all) ||
    PURPLE_HEX_RE.test(css);

  const emojiIcons =
    (markup.match(/<(?:button|a)[^>]*>[^<]*[\u{1F300}-\u{1FAFF}]/gu) || []).length +
    (markup.match(new RegExp(`<span[^>]*class=["'][^"']*icon[^"']*["'][^>]*>[^<]*${EMOJI_RE.source}`, 'gu')) || []).length;

  const lorem = /\blorem ipsum\b/i.test(all) || /\bdolor sit amet\b/i.test(all);
  const fakeMetrics = /\b(?:99\.99%\s*uptime|10,000\+\s*(?:users|customers)|million(?:s)? of (?:users|customers))\b/i.test(all) ? 1 : 0;

  const blurHits = (css.match(/backdrop-filter\s*:\s*[^;}]*blur/gi) || []).length;
  const hasReducedTransparency = /prefers-reduced-transparency/i.test(css);
  const unsafeGlass = blurHits > 0 && !hasReducedTransparency ? blurHits : 0;

  const cssSafeBidi = css.replace(/\/\*[^*]*bidi-safe[^*]*\*\/[^\n;]*[;\n]/gi, '');
  const physicalCss = (cssSafeBidi.match(/(?:^|[;{\s])(?:margin-left|margin-right|padding-left|padding-right|border-left|border-right)\s*:|text-align\s*:\s*(?:left|right)\b/gi) || []).length;

  const inlineStyle = (markup.match(/\sstyle\s*=\s*["'][^"']+["']/gi) || []).length;
  const inlineHandler = (markup.match(/\son[a-z]+\s*=\s*["'][^"']+["']/gi) || []).length;

  const hasHeavyShadow = /box-shadow\s*:\s*[^;}]*\b(?:1[6-9]|[2-9]\d)px\b/i.test(css);
  const hasGradient = /(?:linear|radial)-gradient\(/i.test(css);
  const decorStacking = blurHits > 0 && hasHeavyShadow && hasGradient ? 1 : 0;

  const primitiveVarLeak = (all.match(/var\(\s*--df-(?:primitive|p)-/g) || []).length;
  const bypassPattern = /\b(?:CustomButton|Modal2|NewCard2)\b|eslint-disable.*(?:design|slop)/i.test(all) ? 1 : 0;
  const transitionAll = (css.match(/transition\s*:\s*all\b/gi) || []).length;
  const clickableDiv = (markup.match(/<(?:div|span)[^>]*\bon(?:click|Click)\b(?![^>]*\brole=)/g) || []).length;
  const copyStopWords = /(?:next-gen\s+AI-powered|синергия|революционн(?:ый|ая|ое)|бесшовн(?:ый|ая|ое))/iu.test(all) ? 1 : 0;

  const noFocus = (isHtml || isCss) && css.length > 0 && !/:focus-visible/i.test(css) ? 1 : 0;
  const hasAnim = /@keyframes|animation\s*:|transition\s*:/i.test(css);
  const noReducedMotion = hasAnim && !/prefers-reduced-motion/i.test(css) ? 1 : 0;

  const cssNoVars = css.replace(/var\(\s*--[a-z0-9-]+(?:\s*,[^)]*)?\)/gi, 'var');
  const spacing = [...cssNoVars.matchAll(/(?:^|[;{\s])(?:margin|padding|gap|row-gap|column-gap)(?:-(?:inline|block|top|bottom|start|end))?\s*:\s*([^;}]+)/gi)]
    .flatMap((m) => [...m[1].matchAll(/(-?\d*\.?\d+)px/g)].map((n) => Math.abs(parseFloat(n[1]))))
    .filter((n) => n > 0);
  const offScaleSpacing = spacing.filter((n) => n % 4 !== 0 && n !== 1 && n !== 2).length;
  const zIndexMagic = [...css.matchAll(/z-index\s*:\s*(\d+)/gi)]
    .map((m) => parseInt(m[1], 10))
    .filter((n) => ![0, 100, 200, 300, 400, 500, 600, 700].includes(n)).length;

  const ctx = {
    hardcodedHex,
    gradientPurple: gradientPurple ? 1 : 0,
    emojiIcons,
    lorem: lorem ? 1 : 0,
    fakeMetrics,
    unsafeGlass,
    physicalCss,
    inlineStyle,
    inlineHandler,
    decorStacking,
    primitiveVarLeak,
    bypassPattern,
    transitionAll,
    clickableDiv,
    copyStopWords,
    noFocus,
    noReducedMotion,
    offScaleSpacing,
    zIndexMagic,
  };

  const findings = [];
  for (const rule of RULES) {
    const hit = Number(rule.test(ctx)) || 0;
    if (hit > 0) {
      findings.push({
        rule: rule.id,
        group: rule.group,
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
    schema: 'df-design-os/validate/v2.0',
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
    const safeUri = relUri.startsWith('..') ? path.basename(f.file) : relUri;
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
            version: '2.0.0',
            rules: [...rulesSeen.values()],
          },
        },
        results,
      },
    ],
  };
}

/**
 * Builds structured design.audit.v1 report with 0-4 rubric and non-compensable blockers.
 */
export function buildAuditV1Report({ sourceSha = '0000000', lintReport, contrastPass = true } = {}) {
  const blockers = [];
  if (!contrastPass) blockers.push('CONTRAST_WCAG_APCA_FAILED');
  for (const f of lintReport?.findings || []) {
    if (f.blocker && !blockers.includes(f.rule)) blockers.push(f.rule);
  }
  const score10 = Number(lintReport?.score ?? 10);
  const base4 = score10 >= 9 ? 4 : score10 >= 7 ? 3 : score10 >= 5 ? 2 : 1;
  const a11yScore = contrastPass && !blockers.includes('DS-A11Y-01') && !blockers.includes('DS-A11Y-02') ? 4 : 1;

  return {
    schema_id: 'design.audit.v1',
    source_sha: String(sourceSha || '0000000').slice(0, 64),
    status: blockers.length === 0 && score10 >= 7 ? 'PASS' : 'FAIL',
    score_0_10: score10,
    craft_score_0_100: Math.round(score10 * 10),
    non_compensable_blockers: blockers,
    rubric_0_4: {
      specificity: base4,
      hierarchy: base4,
      consistency: base4,
      originality: base4,
      craft: base4,
      accessibility: a11yScore,
      truthfulness: blockers.includes('DS-SLOP-08') ? 0 : 4,
      practicality: base4,
    },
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
  const scanDir = parseArgValue(args, '--scan');
  const sha = parseArgValue(args, '--sha') || '0000000';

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
      if (args[i] === '--scan' || args[i] === '--sha') { i++; continue; }
      if (!args[i].startsWith('--')) files.push(path.resolve(args[i]));
    }
    if (files.length === 0) {
      console.error('Usage: node validate.mjs [--json] [--score] [--sarif] [--audit-json] [--scan <dir>] <files...>');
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
    console.log(JSON.stringify(buildAuditV1Report({ sourceSha: sha, lintReport: report, contrastPass: true }), null, 2));
    process.exit(report.pass ? 0 : 1);
  }
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.pass ? 0 : 1);
  }
  if (scoreOnly) {
    console.log(report.score.toFixed(1));
    process.exit(report.pass ? 0 : 1);
  }

  console.log(`DF DESIGN OS v2.0 Linter — Score: ${report.score.toFixed(1)}/10 [${report.verdict}] (blockers: ${report.blockerCount})`);
  for (const f of report.findings) {
    console.log(`  [${f.rule}] (${f.blocker ? 'BLOCKER' : 'WARN'}) ${f.title} x${f.count} -> ${f.fix}`);
  }
  process.exit(report.pass ? 0 : 1);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
