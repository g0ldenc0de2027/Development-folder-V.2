/**
 * DF Design Engine v3.0 (Wave 3, T-448) — Safe Deterministic Anti-Slop Codemods (--fix).
 * Zero dependencies, Node >= 22 ESM.
 *
 * Applies idempotent, lossless fixes only inside CSS or HTML <style> blocks:
 *   1. DS-SLOP-10: physical left/right CSS properties -> logical inline-start/inline-end / start|end
 *   2. DS-SLOP-19: transition: all <timing> -> transition: background-color/border-color/color <timing>
 *   3. DS-SLOP-01: exact unambiguous semantic light-theme #hex -> var(--df-*)
 * Never modifies generated token files and rejects symbolic links.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TOKENS_PATH = path.join(HERE, 'tokens', 'df.tokens.json');
const GENERATED_TOKEN_FILE_RE =
  /(?:^|[\\/])(?:df\.tokens\.json|df-tokens\.css|tokens\.catalog\.json|tokens\.listing\.json|contrast-report\.json)$/i;
const ALIAS_RE = /^\{([^{}]+)\}$/;

const CANONICAL_LIGHT_OVERRIDES = Object.freeze({
  '#FFFFFF': 'var(--df-surface-panel)',
  '#151A21': 'var(--df-text-primary)',
});

function lookupPath(doc, dottedPath) {
  const parts = String(dottedPath || '').split('.');
  let cur = doc;
  for (const p of parts) {
    if (!cur || typeof cur !== 'object' || !(p in cur)) return undefined;
    cur = cur[p];
  }
  return cur;
}

function resolveColorHex(doc, raw, stack = []) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const m = ALIAS_RE.exec(raw);
    if (m) {
      if (stack.includes(m[1])) return null;
      const target = lookupPath(doc, m[1]);
      return target && typeof target === 'object' ? resolveColorHex(doc, target.$value, [...stack, m[1]]) : null;
    }
    if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase();
    return null;
  }
  if (typeof raw === 'object' && typeof raw.hex === 'string' && /^#[0-9a-f]{6}$/i.test(raw.hex)) {
    return raw.hex.toUpperCase();
  }
  return null;
}

export function buildSemanticHexMap(tokensPath = DEFAULT_TOKENS_PATH) {
  const doc = JSON.parse(fs.readFileSync(tokensPath, 'utf8').replace(/^\uFEFF/, ''));
  const lightTheme = doc?.$extensions?.['com.df.design']?.themes?.light || {};
  const candidates = new Map();
  for (const [semKey, rawRef] of Object.entries(lightTheme)) {
    const hex = resolveColorHex(doc, rawRef);
    if (!hex) continue;
    const varExpr = `var(--df-${semKey.replace(/\./g, '-').toLowerCase()})`;
    if (!candidates.has(hex)) candidates.set(hex, []);
    candidates.get(hex).push(varExpr);
  }
  const map = new Map();
  for (const [hex, vars] of candidates.entries()) {
    if (CANONICAL_LIGHT_OVERRIDES[hex]) {
      map.set(hex, CANONICAL_LIGHT_OVERRIDES[hex]);
    } else if (vars.length === 1) {
      map.set(hex, vars[0]);
    }
  }
  // Ensure short #fff maps cleanly if #FFFFFF is known
  if (map.has('#FFFFFF') && !map.has('#FFF')) {
    map.set('#FFF', map.get('#FFFFFF'));
  }
  return map;
}

const LOGICAL_PROP_MAP = Object.freeze({
  'margin-left': 'margin-inline-start',
  'margin-right': 'margin-inline-end',
  'padding-left': 'padding-inline-start',
  'padding-right': 'padding-inline-end',
  'border-left': 'border-inline-start',
  'border-right': 'border-inline-end',
  'border-left-color': 'border-inline-start-color',
  'border-right-color': 'border-inline-end-color',
  'border-left-width': 'border-inline-start-width',
  'border-right-width': 'border-inline-end-width',
});

function transformCssBlock(cssText, tokenHexMap, edits) {
  // Split preserving /* ... */ comments verbatim so we never rewrite comments or bidi-safe lines.
  const parts = cssText.split(/(\/\*[\s\S]*?\*\/)/g);
  let skipNextBidiSafe = false;

  const out = parts.map((chunk) => {
    if (chunk.startsWith('/*')) {
      skipNextBidiSafe = /bidi-safe/i.test(chunk);
      return chunk;
    }
    let text = chunk;

    const lines = text.split('\n');
    const fixedLines = lines.map((line) => {
      if (skipNextBidiSafe && line.trim() !== '') {
        skipNextBidiSafe = false;
        return line;
      }
      if (/bidi-safe/i.test(line)) return line;
      let cur = line;

      // 1. DS-SLOP-10: physical CSS properties -> logical inline-start/inline-end
      cur = cur.replace(
        /(^|[;{\s])(margin-left|margin-right|padding-left|padding-right|border-left(?:-color|-width)?|border-right(?:-color|-width)?)(\s*:)/gi,
        (full, lead, prop, colon) => {
          const next = LOGICAL_PROP_MAP[prop.toLowerCase()];
          if (!next) return full;
          edits.push({ rule: 'DS-SLOP-10', from: prop, to: next });
          return `${lead}${next}${colon}`;
        },
      );

      cur = cur.replace(
        /(text-align\s*:\s*)(left|right)\b/gi,
        (full, prefix, dir) => {
          const next = dir.toLowerCase() === 'left' ? 'start' : 'end';
          edits.push({ rule: 'DS-SLOP-10', from: `text-align: ${dir}`, to: `text-align: ${next}` });
          return `${prefix}${next}`;
        },
      );

      // 2. DS-SLOP-19: transition: all <timing> -> explicit properties
      cur = cur.replace(
        /(transition\s*:\s*)all(\s+[^;}\n]+)/gi,
        (full, prefix, timing) => {
          const t = timing.trim();
          const replacement = `${prefix}background-color ${t}, border-color ${t}, color ${t}`;
          edits.push({ rule: 'DS-SLOP-19', from: full.trim(), to: replacement.trim() });
          return replacement;
        },
      );

      // 3. DS-SLOP-01: exact unambiguous semantic #hex in declaration value -> var(--df-*)
      if (tokenHexMap && tokenHexMap.size > 0) {
        cur = cur.replace(/(:\s*[^;}\n]+)/g, (declVal) =>
          declVal.replace(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (hexMatch) => {
            const upper = hexMatch.toUpperCase();
            const tokenVar = tokenHexMap.get(upper);
            if (!tokenVar) return hexMatch;
            edits.push({ rule: 'DS-SLOP-01', from: hexMatch, to: tokenVar });
            return tokenVar;
          }),
        );
      }

      return cur;
    });
    return fixedLines.join('\n');
  });

  return out.join('');
}

export function applySafeCodemods(source, filePath = 'snippet.css', { tokenHexMap } = {}) {
  const normalized = String(source ?? '').replace(/\r\n/g, '\n');
  if (GENERATED_TOKEN_FILE_RE.test(filePath)) {
    return { file: filePath, changed: false, content: normalized, edits: [], totalEdits: 0 };
  }
  const ext = path.extname(filePath).toLowerCase();
  const hexMap = tokenHexMap || buildSemanticHexMap();
  const edits = [];
  let content = normalized;

  if (ext === '.css') {
    content = transformCssBlock(normalized, hexMap, edits);
  } else if (ext === '.html' || ext === '.htm') {
    content = normalized.replace(
      /(<style(?![^>]*id="df-tokens")[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (full, openTag, cssInner, closeTag) => `${openTag}${transformCssBlock(cssInner, hexMap, edits)}${closeTag}`,
    );
  }

  return {
    file: filePath,
    changed: content !== normalized,
    content,
    edits,
    totalEdits: edits.length,
  };
}

function writeAtomicLf(targetPath, content) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  const lf = content.replace(/\r\n/g, '\n');
  fs.writeFileSync(tmpPath, lf, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

export function fixFiles(targetPaths, { dryRun = false, tokensPath = DEFAULT_TOKENS_PATH } = {}) {
  const hexMap = buildSemanticHexMap(tokensPath);
  const results = [];
  let filesChanged = 0;
  let totalEdits = 0;

  for (const rawPath of targetPaths) {
    const absPath = path.resolve(rawPath);
    const stat = fs.lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`SYMLINK_REJECTED:${absPath}`);
    }
    if (!stat.isFile()) continue;

    const src = fs.readFileSync(absPath, 'utf8');
    const fixed = applySafeCodemods(src, absPath, { tokenHexMap: hexMap });
    if (fixed.changed) {
      filesChanged++;
      totalEdits += fixed.totalEdits;
      if (!dryRun) {
        writeAtomicLf(absPath, fixed.content);
      }
    }
    results.push({
      file: absPath,
      changed: fixed.changed,
      totalEdits: fixed.totalEdits,
      edits: fixed.edits,
    });
  }

  return {
    schema: 'df-design-os/fix/v1.0',
    dryRun: Boolean(dryRun),
    filesScanned: results.length,
    filesChanged,
    totalEdits,
    results,
  };
}
