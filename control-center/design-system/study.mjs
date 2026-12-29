#!/usr/bin/env node
/**
 * DF Design Engine v3.0 (Wave 4, T-449) — Offline Clean-Room `study` DNA Extractor.
 * Zero dependencies, zero network access (CTRL-02), Rule 19 clean-room compliant.
 *
 * Inspects local CSS/HTML/JS/JSON snapshots to extract structural design signals
 * (palette hexes/hues, font families, radii, spacing rhythm, density estimate,
 * shadow/glass usage) and maps them to a clean-room DF Design DNA candidate
 * without copying donor code, prompts, or assets.
 *
 * CLI:
 *   node study.mjs --in <file|dir> [--project <id>] [--json]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDesignCatalog } from './synthesizer.mjs';
import { RUBRIC_AXES, computeIndependentRubric } from './rules-slop.mjs';
import { lintSource } from './validate.mjs';

function hexToHue(hex) {
  const clean = String(hex || '').replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.04) return null; // near-neutral
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return Math.round(h);
}

function estimateDensity(spacings) {
  if (spacings.length === 0) return 'comfortable';
  const sorted = [...spacings].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  if (med <= 8) return 'compact';
  if (med >= 20) return 'spacious';
  return 'comfortable';
}

function hueDistance(a, b) {
  const raw = Math.abs(Number(a) - Number(b)) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function pickClosestArchetype(density, dominantHue, hasGlass) {
  const cat = loadDesignCatalog();
  let best = cat.archetypes[0];
  let bestScore = -1;
  for (const arch of cat.archetypes) {
    let score = 0;
    if (arch.density === density) score += 2.0;
    if (hasGlass && arch.surfaces?.glass_chrome !== 'none') score += 1.5;
    if (!hasGlass && arch.surfaces?.glass_chrome === 'none') score += 0.5;
    if (dominantHue !== null) {
      const dist = hueDistance(dominantHue, arch.color?.accent_hue ?? 250);
      score += Math.max(0, 2.0 - dist / 45);
    }
    if (score > bestScore) {
      bestScore = score;
      best = arch;
    }
  }
  return best;
}

function buildStudyReport({
  text,
  fileName,
  projectId,
  antiSlopAudit,
  status,
  filesAnalyzed,
  perFile,
  rubric,
}) {
  const hexes = [...new Set((text.match(/#[0-9a-fA-F]{3,6}\b/g) || []).map((h) => h.toUpperCase()))];
  const hues = hexes.map(hexToHue).filter((h) => h !== null);
  const dominantHue = hues.length > 0 ? hues[0] : null;

  const fontFamilies = [
    ...new Set(
      [...text.matchAll(/font-family\s*:\s*([^;}\n]+)/gi)]
        .map((m) => m[1].split(',')[0].replace(/['"]/g, '').trim())
        .filter((f) => f && !f.startsWith('var(')),
    ),
  ].slice(0, 8);

  const radii = [
    ...new Set(
      [...text.matchAll(/border-radius\s*:\s*(\d+(?:\.\d+)?)px/gi)].map((m) => Number(m[1])),
    ),
  ].sort((a, b) => a - b);

  const spacings = [...text.matchAll(/(?:padding|margin|gap)(?:-[a-z-]+)?\s*:\s*(\d+(?:\.\d+)?)px/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n > 0 && n <= 128);

  const hasGlass = /backdrop-filter\s*:\s*[^;}]*blur/i.test(text);
  const hasDarkSurface = /prefers-color-scheme\s*:\s*dark|data-theme\s*=\s*["']dark["']|data-df-theme\s*=\s*["']dark["']/i.test(text);
  const density = estimateDensity(spacings);
  const arch = pickClosestArchetype(density, dominantHue, hasGlass);

  const dna = {
    schema_id: 'design.dna.v1',
    project_id: projectId,
    archetype: arch.id,
    direction_lock: false,
    axes: {
      domain_mood: arch.domainMood,
      grid: arch.grid,
      density,
      typography: {
        display_family: fontFamilies[0] || arch.typography.display_family,
        ui_family: fontFamilies[1] || fontFamilies[0] || arch.typography.ui_family,
        mono_family: arch.typography.mono_family,
        tabular_nums: /tabular-nums/i.test(text) || arch.typography.tabular_nums,
        scale_ratio: arch.typography.scale_ratio,
      },
      color: {
        space: 'oklch',
        neutral_hue: arch.color.neutral_hue,
        neutral_chroma: arch.color.neutral_chroma,
        accent_hue: dominantHue !== null ? dominantHue : arch.color.accent_hue,
        themes: hasDarkSurface ? ['light', 'dark', 'high-contrast'] : ['light', 'dark'],
      },
      surfaces: {
        elevation_model: hasGlass ? 'translucent-chrome' : arch.surfaces.elevation_model,
        glass_chrome: hasGlass ? 'nav-only-with-opaque-fallback' : 'none',
        max_card_nesting_depth: arch.surfaces.max_card_nesting_depth,
      },
      iconography: arch.iconography || { library: 'lucide', stroke_width_px: 1.5, allow_emoji_in_ui: false },
      motion: arch.motion || { view_transitions: true, starting_style: true, anchor_positioning: true, reduced_motion_fallback: true },
    },
    portfolio_fingerprint: {
      vector_hash: crypto.createHash('sha256').update(`${projectId}|${arch.id}|${density}|${dominantHue ?? 'auto'}`).digest('hex'),
      max_similarity: 0,
    },
  };

  const report = {
    schema: 'df-design-os/study/v1.0',
    cleanRoom: true,
    sourceAnalyzed: path.basename(fileName),
    signals: {
      uniqueHexCount: hexes.length,
      sampleHexes: hexes.slice(0, 12),
      dominantHue,
      fontFamilies,
      radiiPx: radii,
      spacingSampleCount: spacings.length,
      estimatedDensity: density,
      hasGlass,
      hasDarkSurface,
    },
    matchedArchetype: {
      id: arch.id,
      title: arch.title,
    },
    antiSlopAudit,
    dnaCandidate: dna,
  };
  if (status !== undefined) report.status = status;
  if (filesAnalyzed !== undefined) report.filesAnalyzed = filesAnalyzed;
  if (rubric !== undefined) report.rubric = rubric;
  if (perFile !== undefined) report.perFile = perFile;
  return report;
}

export function studyDesignSnapshot({ source, fileName = 'snapshot.css', projectId = 'studied-product' } = {}) {
  const text = String(source || '');
  const lint = lintSource(text, fileName);
  return buildStudyReport({
    text,
    fileName,
    projectId,
    antiSlopAudit: {
      score: lint.score,
      verdict: lint.verdict,
      blockerCount: lint.blockerCount,
      findingIds: lint.findings.map((f) => f.rule),
    },
  });
}

function collectFiles(targetPath, out = []) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) throw new Error(`SYMLINK_REJECTED:${targetPath}`);
  if (stat.isFile()) {
    out.push(targetPath);
    return out;
  }
  const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.worktrees']);
  const EXTS = new Set(['.css', '.html', '.htm', '.mjs', '.js', '.jsx', '.ts', '.tsx']);
  for (const e of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (e.isDirectory() && !SKIP.has(e.name)) collectFiles(path.join(targetPath, e.name), out);
    else if (e.isFile() && EXTS.has(path.extname(e.name).toLowerCase())) out.push(path.join(targetPath, e.name));
  }
  return out;
}

export function studyPath(targetPath, { projectId = 'studied-product' } = {}) {
  const abs = path.resolve(targetPath);
  const files = collectFiles(abs, []).slice(0, 40);
  if (files.length === 0) {
    return buildStudyReport({
      text: '',
      fileName: path.basename(abs),
      projectId,
      antiSlopAudit: {
        score: null,
        verdict: 'NOT_COVERED',
        blockerCount: 0,
        findingIds: [],
      },
      status: 'NOT_COVERED',
      filesAnalyzed: 0,
      perFile: [],
    });
  }

  const contents = files.map((f) => fs.readFileSync(f, 'utf8'));
  const combined = contents.join('\n\n');
  const perFile = [];
  const perFileRubrics = [];
  const allFindings = [];

  files.forEach((filePath, idx) => {
    const lint = lintSource(contents[idx], filePath);
    const findingIds = [...new Set(lint.findings.map((f) => f.rule))];
    perFile.push({
      file: filePath,
      score: lint.score,
      verdict: lint.verdict,
      blockerCount: lint.blockerCount,
      findingIds,
    });
    perFileRubrics.push(computeIndependentRubric(lint.findings, { contrastPass: true }));
    allFindings.push(...lint.findings);
  });

  const scores = perFile.map((p) => p.score).filter((n) => Number.isFinite(n));
  const score = scores.length > 0 ? Math.min(...scores) : 0;
  const blockerCount = perFile.reduce((sum, p) => sum + p.blockerCount, 0);
  const findingIds = [...new Set(allFindings.map((f) => f.rule))];
  const verdict = blockerCount > 0 || score < 7 ? 'FAIL' : score >= 9 ? 'PREMIUM' : 'ACCEPTABLE';

  const rubric = {};
  for (const axis of RUBRIC_AXES) {
    const values = perFileRubrics.map((r) => Number(r[axis])).filter((n) => Number.isFinite(n));
    const worst = values.length > 0 ? Math.min(...values) : 4;
    rubric[axis] = Math.max(0, Math.min(4, worst));
  }

  const name = files.length === 1 ? path.basename(files[0]) : path.basename(abs);
  return buildStudyReport({
    text: combined,
    fileName: name,
    projectId,
    antiSlopAudit: {
      score,
      verdict,
      blockerCount,
      findingIds,
      rubric,
    },
    status: verdict,
    filesAnalyzed: files.length,
    perFile,
    rubric,
  });
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return '';
}

function main() {
  const args = process.argv.slice(2);
  const target = parseFlag(args, '--in');
  const projectId = parseFlag(args, '--project') || 'studied-product';
  const jsonOut = args.includes('--json');

  if (!target) {
    console.error('Usage: node study.mjs --in <file|dir> [--project <id>] [--json]');
    process.exit(2);
  }
  if (!fs.existsSync(target)) {
    console.error(`study: path not found: ${target}`);
    process.exit(2);
  }

  const report = studyPath(target, { projectId });
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`DF Design Engine v3.0 Study — archetype: ${report.matchedArchetype.id}, density: ${report.signals.estimatedDensity}, anti-slop: ${report.antiSlopAudit.score}/10 [${report.antiSlopAudit.verdict}]`);
  }
  process.exit(0);
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'study.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
