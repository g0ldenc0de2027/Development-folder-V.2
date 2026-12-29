#!/usr/bin/env node
/**
 * DF DESIGN OS v2.0 (Phase 0.5) — deterministic zero-dep token compiler & T0 contrast gate.
 * Node >= 22 ESM. No external dependencies, no timestamps in hashed outputs.
 *
 * Usage:
 *   node generate.mjs          -> atomically writes 5 files into dist/
 *   node generate.mjs --check  -> checks dist/ in memory with zero disk writes (exit 1 on drift)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  apcaContrastLc,
  compositeOver,
  contrastRatio,
  hexToRgb,
  linearToSrgbChannel,
  oklchToLinearSrgb,
  oklchToSrgb,
  oklchToSrgbGamutMapped,
  parseColorRgba,
  relLuminance,
  srgbToHex,
} from './color-math.mjs';
import { generate18MultiAccentThemes } from './contrast-solver.mjs';
import { TARGET_FILENAMES, compileAllTargets, compileTarget } from './targets.mjs';

export {
  apcaContrastLc,
  compositeOver,
  contrastRatio,
  hexToRgb,
  linearToSrgbChannel,
  oklchToLinearSrgb,
  oklchToSrgb,
  oklchToSrgbGamutMapped,
  parseColorRgba,
  relLuminance,
  srgbToHex,
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKENS_PATH = path.join(HERE, 'tokens', 'df.tokens.json');
const DIST_DIR = path.join(HERE, 'dist');
const MAX_CSS_RAW_BYTES = 22 * 1024;
const ALIAS_RE = /^\{([^{}]+)\}$/;

function isToken(node) {
  return node && typeof node === 'object' && !Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, '$value');
}

function flatten(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object') return out;
  for (const key of Object.keys(node).sort()) {
    if (key.startsWith('$')) continue;
    const p = prefix ? `${prefix}.${key}` : key;
    const v = node[key];
    if (isToken(v)) out.push([p, v]);
    else if (v && typeof v === 'object') flatten(v, p, out);
  }
  return out;
}

function cssVarName(p) {
  if (p.startsWith('primitive.')) return '--df-p-' + p.slice('primitive.'.length).replace(/\./g, '-').toLowerCase();
  if (p.startsWith('semantic.')) return '--df-' + p.slice('semantic.'.length).replace(/\./g, '-').toLowerCase();
  if (p.startsWith('component.')) return '--df-c-' + p.slice('component.'.length).replace(/\./g, '-').toLowerCase();
  return '--df-' + p.replace(/\./g, '-').toLowerCase();
}

function resolveValue(raw, all, stack = []) {
  if (typeof raw !== 'string') return raw;
  const m = ALIAS_RE.exec(raw);
  if (!m) return raw;
  const target = m[1];
  if (stack.includes(target)) throw new Error(`ALIAS_CYCLE:${[...stack, target].join(' -> ')}`);
  const node = all.get(target);
  if (!node) throw new Error(`UNKNOWN_ALIAS:${target} (from ${stack[stack.length - 1] || '?'})`);
  return resolveValue(node.$value, all, [...stack, target]);
}

function resolveCssTokenColor(value, all, stack = []) {
  let v = value;
  while (typeof v === 'string' && ALIAS_RE.test(v)) v = resolveValue(v, all, stack);
  if (v && typeof v === 'object') {
    if (Array.isArray(v.oklch) && v.hex) {
      const derived = srgbToHex(oklchToSrgb(...v.oklch));
      const [dr, dg, db] = hexToRgb(derived);
      const [hr, hg, hb] = hexToRgb(v.hex);
      const diff = Math.max(Math.abs(dr - hr), Math.abs(dg - hg), Math.abs(db - hb));
      if (diff > 64) {
        throw new Error(`OKLCH_HEX_DIVERGENCE:${v.hex} vs ${derived}`);
      }
      const hex = String(v.hex).toUpperCase();
      return { hex, css: hex };
    }
    if (v.hex) {
      const hex = String(v.hex).toUpperCase();
      return { hex, css: hex };
    }
    if (Array.isArray(v.oklch)) {
      const hex = srgbToHex(oklchToSrgb(...v.oklch));
      return { hex, css: `oklch(${v.oklch[0]} ${v.oklch[1]} ${v.oklch[2]})` };
    }
  }
  if (typeof v === 'string' && /^#[0-9a-f]{6,8}$/i.test(v)) {
    const hex = v.toUpperCase();
    return { hex, css: hex };
  }
  if (typeof v === 'string' && /^oklch\(/i.test(v)) {
    const m = /^oklch\(\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\)$/i.exec(v);
    if (m) {
      const hex = srgbToHex(oklchToSrgb(Number(m[1]), Number(m[2]), Number(m[3])));
      return { hex, css: v };
    }
  }
  throw new Error(`COLOR_UNRESOLVED:${JSON.stringify(value)}`);
}

function valueToCss(node, all) {
  const t = node.$type;
  const v = resolveValue(node.$value, all);
  if (t === 'color') return resolveCssTokenColor(v, all);
  if (t === 'cubicBezier') return { css: `cubic-bezier(${v.join(', ')})` };
  if (t === 'shadow') {
    if (typeof v === 'string') return { css: v };
    return {
      css: `${v.offsetX || '0px'} ${v.offsetY || '0px'} ${v.blur || '0px'} ${v.spread || '0px'} ${v.color || 'transparent'}`,
    };
  }
  return { css: String(v) };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function checkCssTokenReferences(cssText, definedTokensCss) {
  const defined = new Set();
  for (const source of [definedTokensCss, cssText]) {
    for (const match of String(source || '').matchAll(/--df-[a-z0-9-]+\s*:/g)) {
      defined.add(match[0].replace(/\s*:$/, ''));
    }
  }
  const missing = new Set();
  for (const match of String(cssText || '').matchAll(/var\(\s*(--df-[a-z0-9-]+)/g)) {
    if (!defined.has(match[1])) missing.add(match[1]);
  }
  const missingTokens = [...missing].sort();
  return { ok: missingTokens.length === 0, missingTokens };
}

export function buildTokensFromDoc(raw, { sourceLabel = 'tokens/df.tokens.json', rawBytes = null } = {}) {
  const bytesBuf = rawBytes || Buffer.from(JSON.stringify(raw, null, 2) + '\n', 'utf8');
  const ext = raw.$extensions?.['com.df.design'] || {};
  const themes = ext.themes || {};
  const contrastPairs = ext.contrastPairs || [];
  const defaultTheme = ext.defaultTheme || 'light';

  const all = new Map();
  for (const lvl of ['primitive', 'semantic', 'component']) {
    if (raw[lvl]) flatten(raw[lvl], lvl, []).forEach(([p, n]) => all.set(p, n));
  }
  const structural = new Map();
  for (const lvl of ['semantic', 'component']) {
    if (raw[lvl]) flatten(raw[lvl], lvl, []).forEach(([p, n]) => structural.set(p, n));
  }
  for (const [p, n] of structural) {
    const bare = p.replace(/^(?:semantic|component)\./, '');
    if (!all.has(bare)) all.set(bare, n);
  }

  const errors = [];
  const usedCssNames = new Map();

  // Check static primitive tokens first
  const staticTokens = [];
  for (const [p, node] of [...all.entries()].filter(([k]) => k.startsWith('primitive.')).sort((a, b) => a[0].localeCompare(b[0]))) {
    try {
      const resolved = valueToCss(node, all);
      const cn = cssVarName(p);
      if (usedCssNames.has(cn) && usedCssNames.get(cn) !== p) {
        errors.push(`CSS_NAME_COLLISION:${cn}`);
      }
      usedCssNames.set(cn, p);
      staticTokens.push({ path: p, cssVar: cn, css: resolved.css, hex: resolved.hex || null, type: node.$type });
    } catch (e) {
      errors.push(`${p}: ${e.message}`);
    }
  }

  // Resolve semantic & component tokens per theme (single canonical CSS var per token)
  const themeValues = {};
  const themeHexes = {};
  const themeNames = Object.keys(themes).sort();
  for (const themeName of themeNames) {
    const overrides = themes[themeName] || {};
    const cssMap = new Map();
    const hexMap = new Map();
    const ordered = [...structural.entries()].sort(
      (x, y) => (x[0].startsWith('component.') ? 1 : 0) - (y[0].startsWith('component.') ? 1 : 0),
    );
    for (const [p, node] of ordered) {
      const isComp = p.startsWith('component.');
      const bare = isComp ? p.slice('component.'.length) : p.slice('semantic.'.length);
      let rawVal = node.$value;
      if (Object.prototype.hasOwnProperty.call(overrides, p)) rawVal = overrides[p];
      else if (Object.prototype.hasOwnProperty.call(overrides, bare)) rawVal = overrides[bare];

      let val = rawVal;
      if (isComp && typeof rawVal === 'string' && ALIAS_RE.test(rawVal)) {
        const target = ALIAS_RE.exec(rawVal)[1];
        const themedHex = hexMap.get(`semantic.${target}`) || hexMap.get(target);
        if (themedHex) val = themedHex;
      }

      try {
        const resolved = valueToCss({ $type: node.$type, $value: val }, all);
        const cn = cssVarName(p);
        if (usedCssNames.has(cn) && usedCssNames.get(cn) !== p) {
          errors.push(`CSS_NAME_COLLISION:${cn} (${usedCssNames.get(cn)} vs ${p})`);
        }
        usedCssNames.set(cn, p);
        cssMap.set(p, resolved.css);
        if (resolved.hex) hexMap.set(p, resolved.hex);
      } catch (e) {
        errors.push(`[${themeName}] ${p}: ${e.message}`);
        cssMap.set(p, 'transparent');
      }
    }
    themeValues[themeName] = cssMap;
    themeHexes[themeName] = hexMap;
  }

  const lookupHex = (themeName, tokenPath) => {
    const map = themeHexes[themeName];
    if (!map) return undefined;
    return map.get(tokenPath) || map.get(`semantic.${tokenPath}`) || map.get(`component.${tokenPath}`);
  };

  // T0 Contrast Gate (unrounded ratio + APCA Lc)
  const contrast = {};
  for (const themeName of themeNames) {
    contrast[themeName] = contrastPairs.map((pair) => {
      const fg = lookupHex(themeName, pair.fg);
      const bg = lookupHex(themeName, pair.bg);
      let ratioRaw = null;
      let ratioDisplay = null;
      let apcaLc = null;
      let wcagPass = false;
      let apcaPass = true;

      if (fg && bg) {
        ratioRaw = contrastRatio(fg, bg);
        ratioDisplay = Math.round(ratioRaw * 100) / 100;
        wcagPass = ratioRaw >= pair.min;
        apcaLc = Math.round(apcaContrastLc(fg, bg) * 10) / 10;
        if (typeof pair.minApcaLc === 'number') {
          apcaPass = Math.abs(apcaLc) >= pair.minApcaLc;
        }
      }
      const pass = wcagPass && apcaPass;
      if (!wcagPass) errors.push(`CONTRAST_WCAG_FAIL[${themeName}] ${pair.id}: ${ratioRaw} < ${pair.min}`);
      if (!apcaPass) errors.push(`CONTRAST_APCA_FAIL[${themeName}] ${pair.id}: |${apcaLc}| < ${pair.minApcaLc}`);
      return {
        id: pair.id,
        fgToken: pair.fg,
        bgToken: pair.bg,
        fg: fg || null,
        bg: bg || null,
        ratioRaw,
        ratioDisplay,
        min: pair.min,
        apcaLc,
        minApcaLc: typeof pair.minApcaLc === 'number' ? pair.minApcaLc : null,
        pass,
      };
    });
  }

  // Emit compact single-var CSS (<= 22 KiB raw) using CSS light-dark() when light+dark exist
  const hasLightDark = Boolean(themeValues.light && themeValues.dark);
  const L = [];
  L.push('/* DF Design Engine v3.0 — generated by design-system/generate.mjs. DO NOT EDIT. */');
  L.push(':root {');
  L.push('  color-scheme: light dark;');
  L.push('  --df-density-scale: 1;');
  L.push('  --df-surface-specular: light-dark(oklch(0 0 0 / 0.04), oklch(1 0 0 / 0.08));');
  for (const t of staticTokens) L.push(`  ${t.cssVar}: ${t.css};`);
  L.push('}');

  const defaultEntries = themeValues[defaultTheme]
    ? [...themeValues[defaultTheme].entries()].sort((a, b) => a[0].localeCompare(b[0]))
    : [];
  const defaultMap = new Map(defaultEntries);

  if (hasLightDark) {
    const lightMap = themeValues.light;
    const darkMap = themeValues.dark;
    const lightDarkKeys = new Set();

    L.push(':root, [data-df-theme="light"] {');
    for (const [p, lVal] of [...lightMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const dVal = darkMap.get(p);
      const isColor = structural.get(p)?.$type === 'color';
      if (isColor && dVal && dVal !== lVal) {
        L.push(`  ${cssVarName(p)}: light-dark(${lVal}, ${dVal});`);
        lightDarkKeys.add(p);
      } else {
        L.push(`  ${cssVarName(p)}: ${lVal};`);
      }
    }
    L.push('}');
    L.push('[data-df-theme="light"] { color-scheme: light; }');

    const darkNonColorDiffs = [...darkMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .filter(([p, val]) => !lightDarkKeys.has(p) && lightMap.get(p) !== val);
    L.push('[data-df-theme="dark"] {');
    L.push('  color-scheme: dark;');
    for (const [p, val] of darkNonColorDiffs) {
      L.push(`  ${cssVarName(p)}: ${val};`);
    }
    L.push('}');

    L.push('@media (prefers-color-scheme: dark) { :root:not([data-df-theme]) {');
    L.push('  color-scheme: dark;');
    for (const [p, val] of darkNonColorDiffs) {
      L.push(`  ${cssVarName(p)}: ${val};`);
    }
    L.push('} }');

    for (const themeName of themeNames) {
      if (themeName === 'light' || themeName === 'dark') continue;
      L.push(`[data-df-theme="${themeName}"] {`);
      if (themeName === 'high-contrast') L.push('  color-scheme: light;');
      const entries = [...themeValues[themeName].entries()].sort((a, b) => a[0].localeCompare(b[0]));
      for (const [p, val] of entries) {
        if (lightMap.get(p) === val) continue;
        L.push(`  ${cssVarName(p)}: ${val};`);
      }
      L.push('}');
    }
  } else {
    for (const themeName of themeNames) {
      const sel = themeName === defaultTheme
        ? `:root, [data-df-theme="${defaultTheme}"]`
        : `[data-df-theme="${themeName}"]`;
      L.push(`${sel} {`);
      if (themeName === 'dark') L.push('  color-scheme: dark;');
      else if (themeName === 'light') L.push('  color-scheme: light;');
      const entries = [...themeValues[themeName].entries()].sort((a, b) => a[0].localeCompare(b[0]));
      for (const [p, val] of entries) {
        if (themeName !== defaultTheme && defaultMap.get(p) === val) continue;
        L.push(`  ${cssVarName(p)}: ${val};`);
      }
      L.push('}');
    }
  }

  L.push('@supports (color: oklch(0.5 0.1 250)) { :root { --df-accent-p3-ready: 1; } }');
  L.push('[data-df-density="compact"] { --df-density-scale: 0.875; }');
  L.push('[data-df-density="comfortable"] { --df-density-scale: 1; }');
  L.push('[data-df-density="spacious"] { --df-density-scale: 1.125; }');
  L.push(':is(:lang(ar), :lang(hi), :lang(bn)) { line-height: 1.5; letter-spacing: 0; }');
  L.push('@media (prefers-reduced-motion: reduce) { :root { --df-motion-duration-instant: 0.01ms; --df-motion-duration-fast: 0.01ms; --df-motion-duration-normal: 0.01ms; --df-motion-duration-slow: 0.01ms; --df-motion-duration-story: 0.01ms; } }');
  L.push('@media (prefers-reduced-transparency: reduce) { .df-chrome-glass { backdrop-filter: none; background: var(--df-surface-panel); } }');
  L.push('@media (prefers-contrast: more) { :root { --df-border-subtle: var(--df-border-control); } }');
  L.push('@media (forced-colors: active) { .df-surface, .df-btn, .df-input { border: 1px solid ButtonText; forced-color-adjust: auto; } }');

  const css = L.join('\n') + '\n';
  const cssBytes = Buffer.byteLength(css, 'utf8');
  if (cssBytes > MAX_CSS_RAW_BYTES) {
    errors.push(`CSS_BUDGET_EXCEEDED: ${cssBytes} > ${MAX_CSS_RAW_BYTES}`);
  }

  const catalog = {
    schema: 'df-design-os/catalog/v2.0',
    name: ext.name,
    version: ext.version,
    date: ext.date,
    defaultTheme,
    themes: themeNames,
    static: Object.fromEntries(staticTokens.map((t) => [t.path, { cssVar: t.cssVar, value: t.css, type: t.type }])),
    semantic: Object.fromEntries(
      [...structural.keys()].filter((p) => p.startsWith('semantic.')).sort().map((p) => [
        p,
        {
          cssVar: cssVarName(p),
          type: structural.get(p).$type,
          values: Object.fromEntries(themeNames.map((t) => [t, themeValues[t].get(p)])),
        },
      ]),
    ),
    component: Object.fromEntries(
      [...structural.keys()].filter((p) => p.startsWith('component.')).sort().map((p) => [
        p,
        {
          cssVar: cssVarName(p),
          type: structural.get(p).$type,
          values: Object.fromEntries(themeNames.map((t) => [t, themeValues[t].get(p)])),
        },
      ]),
    ),
  };

  // Joint Token Listing Format (Terrazzo / Style Dictionary RFC style)
  const listing = {
    schema: 'df-design-os/token-listing/v1.0',
    count: staticTokens.length + structural.size,
    tokens: [
      ...staticTokens.map((t) => ({ id: t.path, cssVar: t.cssVar, layer: 'primitive', type: t.type, value: t.css })),
      ...[...structural.keys()].sort().map((p) => ({
        id: p,
        cssVar: cssVarName(p),
        layer: p.startsWith('component.') ? 'component' : 'semantic',
        type: structural.get(p).$type,
        themes: Object.fromEntries(themeNames.map((t) => [t, themeValues[t].get(p)])),
      })),
    ],
  };

  const contrastReport = {
    schema: 'df-design-os/contrast/v2.0',
    standard: 'WCAG 2.2 AA (0.04045 unrounded) + APCA Lc',
    summary: Object.fromEntries(
      Object.entries(contrast).map(([t, rows]) => [
        t,
        { total: rows.length, passed: rows.filter((r) => r.pass).length, failed: rows.filter((r) => !r.pass).length },
      ]),
    ),
    themes: contrast,
  };

  const themes18 = generate18MultiAccentThemes();
  if (!themes18.allPassed) {
    errors.push('THEMES_18_CONTRAST_SOLVER_FAILED');
  }

  const files = {
    'df-tokens.css': css,
    'tokens.catalog.json': JSON.stringify(catalog, null, 2) + '\n',
    'tokens.listing.json': JSON.stringify(listing, null, 2) + '\n',
    'contrast-report.json': JSON.stringify(contrastReport, null, 2) + '\n',
    'themes-18.json': JSON.stringify(themes18, null, 2) + '\n',
  };

  const manifest = {
    schema: 'df-design-os/manifest/v2.0',
    inputs: {
      [sourceLabel]: { sha256: sha256(bytesBuf), bytes: bytesBuf.length },
    },
    outputs: Object.fromEntries(
      Object.entries(files).map(([name, body]) => {
        const buf = Buffer.from(body, 'utf8');
        return [name, { sha256: sha256(buf), bytes: buf.length }];
      }),
    ),
    stats: {
      staticTokens: staticTokens.length,
      semanticTokens: Object.keys(catalog.semantic).length,
      componentTokens: Object.keys(catalog.component).length,
      contrastPairs: Object.values(contrast).reduce((s, r) => s + r.length, 0),
      multiAccentSchemes: themes18.totalCombinations,
      cssBytes,
    },
  };
  files['tokens.manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';

  return { errors, files, contrastReport, manifest, catalog, listing, themes18 };
}

export function buildTokens(tokensPath = TOKENS_PATH) {
  const rawBytes = fs.readFileSync(tokensPath);
  const raw = JSON.parse(rawBytes.toString('utf8').replace(/^\uFEFF/, ''));
  return buildTokensFromDoc(raw, { sourceLabel: 'tokens/df.tokens.json', rawBytes });
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function parseFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : '';
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const tokensArg = parseFlagValue(args, '--tokens');
  const targetArg = parseFlagValue(args, '--target');
  const outArg = parseFlagValue(args, '--out');

  let result;
  try {
    result = buildTokens(tokensArg ? path.resolve(tokensArg) : TOKENS_PATH);
  } catch (e) {
    console.error(`GENERATE_FAILED: ${e.message}`);
    process.exit(1);
  }
  if (result.errors.length > 0) {
    console.error('TOKEN ERRORS:');
    for (const err of result.errors) console.error('  - ' + err);
    process.exit(1);
  }

  if (targetArg) {
    const outDir = path.resolve(outArg || DIST_DIR);
    fs.mkdirSync(outDir, { recursive: true });
    const compiled = targetArg === 'all'
      ? compileAllTargets(result)
      : { [TARGET_FILENAMES[targetArg]]: compileTarget(result, targetArg) };
    for (const [name, content] of Object.entries(compiled)) {
      writeAtomic(path.join(outDir, name), content);
    }
    console.log(JSON.stringify({
      ok: true,
      target: targetArg,
      outDir,
      files: Object.keys(compiled),
    }));
    process.exit(0);
  }

  if (check) {
    const stylesPath = path.join(HERE, '..', 'src', 'ui', 'styles.css');
    const stylesCss = fs.existsSync(stylesPath) ? fs.readFileSync(stylesPath, 'utf8') : '';
    const tokenCheck = checkCssTokenReferences(stylesCss, result.files['df-tokens.css']);
    if (!tokenCheck.ok) {
      for (const name of tokenCheck.missingTokens) console.error(`UNDEFINED_CSS_TOKEN: ${name}`);
      process.exit(1);
    }
    let drift = 0;
    for (const [name, content] of Object.entries(result.files)) {
      const p = path.join(DIST_DIR, name);
      const existing = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
      if (existing !== content) {
        console.error(`DRIFT: ${name}`);
        drift++;
      }
    }
    if (drift > 0) {
      console.error('Generated files are out of date. Run: node control-center/design-system/generate.mjs');
      process.exit(1);
    }
    console.log(
      `OK: ${Object.keys(result.files).length} generated files match tokens. ` +
      `CSS: ${result.manifest.stats.cssBytes} B. Contrast pairs: ${result.manifest.stats.contrastPairs}. Schemes-18: ${result.themes18.totalCombinations}.`,
    );
    process.exit(0);
  }

  const outDir = path.resolve(outArg || DIST_DIR);
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(result.files)) {
    writeAtomic(path.join(outDir, name), content);
  }
  console.log(
    `Generated ${Object.keys(result.files).length} files in ${outDir} ` +
    `(CSS: ${result.manifest.stats.cssBytes} B, tokens: ${result.listing.count}, schemes18: ${result.themes18.totalCombinations})`,
  );
}

const isEntrypoint = Boolean(process.argv[1])
  && path.basename(process.argv[1]).toLowerCase() === 'generate.mjs'
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) main();
