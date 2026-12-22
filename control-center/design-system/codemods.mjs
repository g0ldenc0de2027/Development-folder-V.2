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
  const output = [];
  let start = 0;
  let depth = 0;
  let colon = -1;
  let skip = false;
  let complex = false;
  let urlDepth = 0;
  const groups = [];
  const hashes = [];

  function declaration(end) {
    const raw = cssText.slice(start, end);
    if (skip || depth === 0 || colon < start) return raw;
    const head = cssText.slice(start, colon);
    const match = /^(?:\s|\/\*[\s\S]*?\*\/)*([\w-]+)\s*$/.exec(head);
    if (!match) return raw;
    const prop = match[1];
    const key = prop.toLowerCase();
    let prefix = head;
    if (Object.hasOwn(LOGICAL_PROP_MAP, key)) {
      const to = LOGICAL_PROP_MAP[key];
      edits.push({ rule: 'DS-SLOP-10', from: prop, to });
      prefix = head.replace(/[\w-]+(?=\s*$)/, to);
    }

    let value = '';
    let cursor = colon + 1;
    for (const [index, hex] of hashes) {
      const to = tokenHexMap?.get(hex.toUpperCase());
      if (!to) continue;
      edits.push({ rule: 'DS-SLOP-01', from: hex, to });
      value += cssText.slice(cursor, index) + to;
      cursor = index + hex.length;
    }
    value += cssText.slice(cursor, end);
    if (key === 'text-align') {
      value = value.replace(/^(\s*)(left|right)(?=\s|!|$)/i, (_, space, dir) => {
        const to = dir.toLowerCase() === 'left' ? 'start' : 'end';
        edits.push({ rule: 'DS-SLOP-10', from: `text-align: ${dir}`, to: `text-align: ${to}` });
        return space + to;
      });
    }
    if (key === 'transition' && !complex) {
      // Priority belongs to the entire declaration, including all comma-separated items.
      const timing = /^(\s*)all\s+([^!]*?\S)(\s*!\s*important)?(\s*)$/i.exec(value);
      if (timing && !timing[2].includes('!')) {
        const [, space, t, priority = '', tail] = timing;
        const to = `${space}background-color ${t}, border-color ${t}, color ${t}${priority}${tail}`;
        edits.push({ rule: 'DS-SLOP-19', from: `${prop}:${value}`.trim(), to: `${prop}:${to}`.trim() });
        value = to;
      }
    }
    return prefix + ':' + value;
  }

  // Delay edits until a delimiter distinguishes a declaration from a nested selector.
  for (let i = 0; i < cssText.length; i++) {
    const ch = cssText[i];
    if (ch === '/' && cssText[i + 1] === '*') {
      const close = cssText.indexOf('*/', i + 2);
      if (close < 0) break;
      if (/bidi-safe/i.test(cssText.slice(i, close))) {
        const trailing = cssText[start - 1] === ';' && /^[ \t]*$/.test(cssText.slice(start, i))
          && /^[ \t]*(?:\n|$)/.test(cssText.slice(close + 2));
        if (!trailing) skip = true;
      }
      if (colon >= 0) complex = true;
      i = close + 1;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      complex = true;
      while (++i < cssText.length && cssText[i] !== ch) {
        if (cssText[i] === '\\') i++;
      }
      continue;
    }
    if (ch === '(' || ch === '[') {
      groups.push(ch === '(' ? ')' : ']');
      if (!urlDepth && ch === '(' && cssText.slice(i - 3, i).toLowerCase() === 'url') {
        urlDepth = groups.length;
        complex = true;
      }
      continue;
    }
    if (ch === groups.at(-1)) {
      if (urlDepth === groups.length) urlDepth = 0;
      groups.pop();
      continue;
    }
    if (ch === '#' && colon >= 0 && !urlDepth) {
      const hex = /^#(?:[\da-f]{6}|[\da-f]{3})(?![\w\\-]|[^\x00-\x7f])/i.exec(cssText.slice(i, i + 8));
      if (hex) hashes.push([i, hex[0]]);
    }
    if (groups.length) continue;
    if (ch === ':' && colon < 0) colon = i;
    if (ch === ',') complex = true;
    if (ch !== '{' && ch !== '}' && ch !== ';') continue;
    if (ch === '{') {
      depth++;
      output.push(cssText.slice(start, i));
    } else {
      // A trailing marker on this line also protects the preceding declaration.
      if (ch === ';' && /^[ \t]*\/\*[ \t]*bidi-safe[ \t]*\*\/[ \t]*(?:\n|$)/i.test(cssText.slice(i + 1))) skip = true;
      output.push(declaration(i));
      if (ch === '}') depth = Math.max(0, depth - 1);
      skip = false;
    }
    output.push(ch);
    start = i + 1;
    colon = -1;
    complex = false;
    hashes.length = 0;
  }
  output.push(cssText.slice(start));
  return output.join('');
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

function assertNoSymlinkInChain(absPath, rootLimit = '') {
  let current = absPath;
  for (;;) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`SYMLINK_REJECTED:${current}`);
    const parent = path.dirname(current);
    if (current === rootLimit || parent === current) break;
    current = parent;
  }
}

function assertContained(target, root, absPath) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (target !== root && !target.startsWith(prefix)) {
    throw new Error(`PATH_OUTSIDE_ALLOWED_ROOT:${absPath}`);
  }
}

export function fixFiles(targetPaths, { dryRun = false, tokensPath = DEFAULT_TOKENS_PATH, allowedRoot = '' } = {}) {
  const root = allowedRoot ? path.resolve(allowedRoot) : '';
  if (root) assertNoSymlinkInChain(root);
  const rootResolved = root && fs.realpathSync.native(root);
  const hexMap = buildSemanticHexMap(tokensPath);
  const results = [];
  let filesChanged = 0;
  let totalEdits = 0;

  for (const rawPath of targetPaths) {
    const absPath = path.resolve(rawPath);
    if (root) assertContained(absPath, root, absPath);
    assertNoSymlinkInChain(absPath, root);
    if (root) assertContained(fs.realpathSync.native(absPath), rootResolved, absPath);
    const stat = fs.lstatSync(absPath);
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
