#!/usr/bin/env node
/**
 * DF DESIGN OS v3.0 — DNA -> Tokens Compiler (zero-dep Node >= 22 ESM).
 * Compiles a design.dna.v1 document into a bespoke 3-layer W3C DTCG token doc,
 * verifies all T0 WCAG 2.2 AA (unrounded) + APCA Lc contrast pairs, and emits
 * cross-platform targets without losing perceptual uniformity.
 *
 * Usage:
 *   node dna-compiler.mjs --dna <file> [--targets tailwind-v4,ts,variables|all] [--out <dir> | --json-files]
 *   node dna-compiler.mjs --stdin [--targets ...] [--out <dir> | --json-files]
 *   node dna-compiler.mjs --archetype <id> [--project <id>] [--targets ...] [--out <dir> | --json-files]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hardenNtfsDaclSync } from './ntfs-acl.mjs';
import { fileURLToPath } from 'node:url';
import { oklchToSrgbGamutMapped, srgbToHex } from './color-math.mjs';
import { solveAccentForTheme } from './contrast-solver.mjs';
import { buildTokensFromDoc } from './generate.mjs';
import { loadDesignCatalog } from './synthesizer.mjs';
import { TARGET_FILENAMES, compileTarget } from './targets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TOKENS_PATH = path.join(HERE, 'tokens', 'df.tokens.json');

const NEUTRAL_RAMPS = Object.freeze([
  ['0', 1.0, 0.0],
  ['50', 0.985, 0.35],
  ['100', 0.955, 0.55],
  ['200', 0.905, 0.75],
  ['300', 0.825, 0.85],
  ['400', 0.695, 0.95],
  ['500', 0.535, 1.0],
  ['600', 0.435, 1.0],
  ['700', 0.355, 1.0],
  ['800', 0.255, 1.0],
  ['850', 0.215, 1.0],
  ['900', 0.178, 1.0],
  ['950', 0.14, 0.95],
  ['975', 0.105, 0.9],
]);

const BRAND_STEPS = Object.freeze([
  ['50', 0.96, 0.16],
  ['100', 0.91, 0.34],
  ['200', 0.83, 0.56],
  ['300', 0.73, 0.78],
  ['400', 0.64, 0.95],
  ['500', 0.54, 1.0],
  ['600', 0.45, 1.0],
  ['700', 0.37, 0.95],
  ['800', 0.3, 0.85],
  ['900', 0.23, 0.72],
  ['950', 0.165, 0.55],
]);

const LOCALE_FALLBACK_SANS = '"IBM Plex Sans", "Segoe UI", "Inter", system-ui, -apple-system, "Noto Sans", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans Bengali", "Noto Sans SC", sans-serif';
const LOCALE_FALLBACK_MONO = 'ui-monospace, "Cascadia Code", "JetBrains Mono", "SF Mono", Consolas, monospace';

function quoteFont(name) {
  const clean = String(name || '').replace(/["\\;\r\n]/g, '').trim();
  return clean ? `"${clean}"` : '';
}

function finiteNumber(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function makeColorToken(hex, L, C, H) {
  return {
    $type: 'color',
    $value: {
      hex,
      oklch: [Number(L.toFixed(4)), Number(C.toFixed(4)), Number(H.toFixed(2))],
    },
  };
}

function writeAtomicStrict(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const dirStat = fs.lstatSync(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error('DNA_COMPILER_UNSAFE_DIR');
  }
  try {
    const existing = fs.lstatSync(filePath);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('DNA_COMPILER_UNSAFE_TARGET');
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, content, null, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hardenNtfsDaclSync(tmp, { fresh: true });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function compileDnaToTokenDoc(dna, baseDoc) {
  if (!dna || typeof dna !== 'object' || Array.isArray(dna)) {
    throw new Error('DNA_INVALID_OBJECT');
  }
  const doc = structuredClone(baseDoc);
  const colorAxis = dna.axes?.color || {};
  const typoAxis = dna.axes?.typography || {};
  const neutralHue = finiteNumber(colorAxis.neutral_hue, 250, 0, 360);
  const neutralChroma = finiteNumber(colorAxis.neutral_chroma, 0.008, 0, 0.025);
  const accentHue = finiteNumber(colorAxis.accent_hue, 250, 0, 360);
  const catalogArch = dna.archetype ? (loadDesignCatalog().archetypes || []).find((a) => a.id === dna.archetype) : null;
  const accentChroma = finiteNumber(colorAxis.accent_chroma ?? catalogArch?.color?.accent_chroma, 0.155, 0.04, 0.22);

  // Build bespoke perceptually uniform neutral ramp (preserving T0 contrast headroom)
  const neutralMap = {};
  for (const [step, L, cFactor] of NEUTRAL_RAMPS) {
    const c = step === '0' ? 0 : Math.min(0.014, neutralChroma * cFactor);
    const hex = step === '0' ? '#FFFFFF' : srgbToHex(oklchToSrgbGamutMapped(L, c, neutralHue));
    neutralMap[step] = { hex, L, C: c, H: neutralHue };
    if (doc.primitive?.color?.neutral?.[step]) {
      doc.primitive.color.neutral[step] = makeColorToken(hex, L, c, neutralHue);
    }
  }

  // Build bespoke brand ramp in primitive.color.cobalt (canonical accent slot in df.tokens.json)
  for (const [step, L, cFactor] of BRAND_STEPS) {
    const c = accentChroma * cFactor;
    const hex = srgbToHex(oklchToSrgbGamutMapped(L, c, accentHue));
    if (doc.primitive?.color?.cobalt?.[step]) {
      doc.primitive.color.cobalt[step] = makeColorToken(hex, L, c, accentHue);
    }
  }

  // Solve contrast-guaranteed accent colors for light & dark themes (unrounded WCAG + APCA)
  const lightPanelHex = neutralMap['0'].hex;
  const darkPanelHex = neutralMap['900'].hex;
  const darkFgHex = neutralMap['975'].hex;

  const lightPrimary = solveAccentForTheme({
    hue: accentHue,
    chroma: accentChroma,
    surfaceHex: lightPanelHex,
    fgHex: '#FFFFFF',
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 40,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: true,
  });
  const lightHover = solveAccentForTheme({
    hue: accentHue,
    chroma: accentChroma,
    surfaceHex: lightPanelHex,
    fgHex: '#FFFFFF',
    minWcagOnSurface: 4.5,
    minApcaOnSurface: 75,
    minWcagOnFg: 5.2,
    minApcaOnFg: 80,
    preferDarker: true,
  });
  const lightPressed = solveAccentForTheme({
    hue: accentHue,
    chroma: accentChroma,
    surfaceHex: lightPanelHex,
    fgHex: '#FFFFFF',
    minWcagOnSurface: 5.5,
    minApcaOnSurface: 80,
    minWcagOnFg: 6.0,
    minApcaOnFg: 85,
    preferDarker: true,
  });
  const lightSelected = srgbToHex(oklchToSrgbGamutMapped(0.955, Math.min(0.025, accentChroma * 0.16), accentHue));

  const darkPrimary = solveAccentForTheme({
    hue: accentHue,
    chroma: Math.min(0.11, accentChroma),
    surfaceHex: darkPanelHex,
    fgHex: darkFgHex,
    minWcagOnSurface: 3.0,
    minApcaOnSurface: 45,
    minWcagOnFg: 4.5,
    minApcaOnFg: 75,
    preferDarker: false,
  });
  const darkHover = solveAccentForTheme({
    hue: accentHue,
    chroma: Math.min(0.075, accentChroma),
    surfaceHex: darkPanelHex,
    fgHex: darkFgHex,
    minWcagOnSurface: 4.5,
    minApcaOnSurface: 75,
    minWcagOnFg: 6.0,
    minApcaOnFg: 82,
    preferDarker: false,
  });
  const darkSelected = srgbToHex(oklchToSrgbGamutMapped(0.22, Math.min(0.055, accentChroma * 0.35), accentHue));

  const ext = doc.$extensions?.['com.df.design'];
  if (ext?.themes?.light) {
    Object.assign(ext.themes.light, {
      'action.primary.bg.default': lightPrimary.hex,
      'action.primary.bg.hover': lightHover.hex,
      'action.primary.bg.pressed': lightPressed.hex,
      'action.primary.fg': '#FFFFFF',
      'border.focus': lightPrimary.hex,
      'focus.ring': lightPrimary.hex,
      'text.link': lightHover.hex,
      'surface.selected': lightSelected,
    });
  }
  if (ext?.themes?.dark) {
    Object.assign(ext.themes.dark, {
      'action.primary.bg.default': darkPrimary.hex,
      'action.primary.bg.hover': darkHover.hex,
      'action.primary.bg.pressed': darkPrimary.hex,
      'action.primary.fg': darkFgHex,
      'border.focus': darkPrimary.hex,
      'focus.ring': darkPrimary.hex,
      'text.link': darkHover.hex,
      'surface.selected': darkSelected,
    });
  }

  // Apply bespoke typography with safe 10-locale fallbacks (no external CDN required)
  const uiFont = quoteFont(typoAxis.ui_family);
  const displayFont = quoteFont(typoAxis.display_family);
  const monoFont = quoteFont(typoAxis.mono_family);
  if (doc.primitive?.font) {
    if (uiFont && doc.primitive.font.sans) {
      doc.primitive.font.sans.$value = `${uiFont}, ${LOCALE_FALLBACK_SANS}`;
    }
    if (displayFont && doc.primitive.font.display) {
      doc.primitive.font.display.$value = `${displayFont}, ${uiFont ? `${uiFont}, ` : ''}${LOCALE_FALLBACK_SANS}`;
    }
    if (monoFont && doc.primitive.font.mono) {
      doc.primitive.font.mono.$value = `${monoFont}, ${LOCALE_FALLBACK_MONO}`;
    }
  }

  // Preserve provenance inside $extensions
  if (ext) {
    ext.name = `DF Bespoke Tokens (${String(dna.archetype || 'custom')})`;
    ext.archetype = String(dna.archetype || 'custom');
    ext.projectId = String(dna.project_id || 'df-product');
    ext.vectorHash = String(dna.portfolio_fingerprint?.vector_hash || '');
  }

  return doc;
}

export function compileDnaBundle(dna, { targets = ['tailwind-v4', 'ts', 'variables'], baseTokensPath = DEFAULT_TOKENS_PATH } = {}) {
  const baseRaw = fs.readFileSync(baseTokensPath, 'utf8').replace(/^\uFEFF/, '');
  const baseDoc = JSON.parse(baseRaw);
  const tokenDoc = compileDnaToTokenDoc(dna, baseDoc);
  const built = buildTokensFromDoc(tokenDoc, { sourceLabel: 'tokens/df.bespoke.tokens.json' });
  if (built.errors.length > 0) {
    throw new Error(`DNA_TOKENS_CONTRAST_OR_COMPILE_FAILED:${built.errors.join('; ')}`);
  }

  const requestedTargets = targets === 'all' || (Array.isArray(targets) && targets.includes('all'))
    ? Object.keys(TARGET_FILENAMES)
    : (Array.isArray(targets) ? targets : String(targets || '').split(',').map((s) => s.trim()).filter(Boolean));

  const files = {};
  for (const t of requestedTargets) {
    const fileName = TARGET_FILENAMES[t];
    if (!fileName) throw new Error(`UNKNOWN_TARGET:${t}`);
    files[fileName] = compileTarget(built, t);
  }

  return {
    ok: true,
    schema: 'df-design-os/dna-bundle/v1.0',
    projectId: String(dna.project_id || 'df-product'),
    archetype: String(dna.archetype || 'custom'),
    vectorHash: String(dna.portfolio_fingerprint?.vector_hash || ''),
    contrastAllPassed: true,
    contrastPairs: built.manifest.stats.contrastPairs,
    tokenCount: built.listing.count,
    cssBytes: built.manifest.stats.cssBytes,
    files,
  };
}

export function buildDnaFromArchetype(archetypeId, projectId = 'df-product') {
  const catalog = loadDesignCatalog();
  const arch = (catalog.archetypes || []).find((a) => a.id === archetypeId);
  if (!arch) throw new Error(`UNKNOWN_ARCHETYPE:${archetypeId}`);
  const axes = {
    domain_mood: arch.domainMood,
    grid: arch.grid,
    density: arch.density,
    typography: arch.typography,
    color: {
      space: 'oklch',
      neutral_hue: arch.color.neutral_hue,
      neutral_chroma: arch.color.neutral_chroma,
      accent_hue: arch.color.accent_hue,
      themes: ['light', 'dark', 'high-contrast'],
    },
    surfaces: arch.surfaces,
    iconography: arch.iconography || { library: 'lucide', stroke_width_px: 1.5, allow_emoji_in_ui: false },
    motion: arch.motion || { view_transitions: true, starting_style: true, anchor_positioning: true, reduced_motion_fallback: true },
  };
  const vectorHash = crypto.createHash('sha256').update(JSON.stringify({ archetype: arch.id, axes })).digest('hex');
  return {
    schema_id: 'design.dna.v1',
    project_id: projectId,
    archetype: arch.id,
    direction_lock: true,
    axes,
    portfolio_fingerprint: { vector_hash: vectorHash, max_similarity: 0 },
  };
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : '';
}

function main() {
  const args = process.argv.slice(2);
  const useStdin = args.includes('--stdin');
  const jsonFiles = args.includes('--json-files');
  const dnaFile = parseFlag(args, '--dna');
  const archId = parseFlag(args, '--archetype');
  const projectId = parseFlag(args, '--project') || 'df-product';
  const targetsRaw = parseFlag(args, '--targets') || 'tailwind-v4,ts,variables';
  const outDir = parseFlag(args, '--out');

  let dna;
  if (useStdin) {
    const raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) throw new Error('DNA_EMPTY_STDIN');
    dna = JSON.parse(raw);
  } else if (dnaFile) {
    dna = JSON.parse(fs.readFileSync(path.resolve(dnaFile), 'utf8').replace(/^\uFEFF/, ''));
  } else if (archId) {
    dna = buildDnaFromArchetype(archId, projectId);
  } else {
    throw new Error('USAGE: dna-compiler.mjs (--stdin | --dna <file> | --archetype <id>) [--targets <csv|all>] [--out <dir> | --json-files]');
  }

  const targets = targetsRaw === 'all' ? 'all' : targetsRaw.split(',').map((s) => s.trim()).filter(Boolean);
  const bundle = compileDnaBundle(dna, { targets });

  if (outDir) {
    const absOut = path.resolve(outDir);
    for (const [name, body] of Object.entries(bundle.files)) {
      writeAtomicStrict(path.join(absOut, name), body);
    }
  }

  if (jsonFiles) {
    process.stdout.write(JSON.stringify(bundle) + '\n');
  } else {
    process.stdout.write(JSON.stringify({
      ok: bundle.ok,
      schema: bundle.schema,
      projectId: bundle.projectId,
      archetype: bundle.archetype,
      vectorHash: bundle.vectorHash,
      contrastAllPassed: bundle.contrastAllPassed,
      contrastPairs: bundle.contrastPairs,
      tokenCount: bundle.tokenCount,
      cssBytes: bundle.cssBytes,
      files: Object.keys(bundle.files),
    }) + '\n');
  }
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'dna-compiler.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`DNA_COMPILER_FAILED: ${err.message}\n`);
    process.exit(1);
  }
}
