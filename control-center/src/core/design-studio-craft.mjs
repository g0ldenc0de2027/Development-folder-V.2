import crypto from 'node:crypto';

/**
 * Pure L1a Design Studio craft validators:
 * - OKLCH calm-colour brand-ground budget & neon/warmth-match gate (DF-UI-07)
 * - Privacy-clean 320px large-font WCAG 1.4.10 reflow checker (DF-UI-09)
 * - Semantic layout <-> live DOM element comparator & purpose-aware token lint (IMP-0212)
 */

const DEFAULT_TOLERANCES = Object.freeze({
  posPx: 2,
  sizePx: 2,
  colorChannel: 6,
  fontSizePx: 0.5,
  spacingPx: 1,
});

const TOKEN_PURPOSE_ALLOWED = new Set(['font', 'radius', 'border', 'space']);

/**
 * Enforce OKLCH calm-colour brand-ground budget (<= 1.2 screens),
 * forbid neon chroma (`c >= 0.17 && l >= 0.60`), and guard accent warmth clash.
 */
export function evaluateCalmColourBudget({
  swatches = [],
  brandGroundScreens = 0,
  hasWarmImagery = false,
  accentHueDeg = null,
} = {}) {
  const violations = [];
  if (Number(brandGroundScreens) > 1.2) {
    violations.push({
      code: 'BRAND_GROUND_BUDGET_EXCEEDED',
      value: Number(brandGroundScreens),
      limit: 1.2,
    });
  }

  for (const sw of Array.isArray(swatches) ? swatches : []) {
    if (!sw || typeof sw !== 'object') continue;
    const name = String(sw.name || 'swatch');
    const l = Number(sw.l);
    const c = Number(sw.c);
    if (!Number.isFinite(l) || !Number.isFinite(c)) continue;
    if (c >= 0.17 && l >= 0.6) {
      violations.push({ code: 'NEON_CHROMA_FORBIDDEN', name, l, c });
    }
    if (sw.role === 'brand-ground' && (c < 0.04 || c > 0.11 || l < 0.28 || l > 0.8)) {
      violations.push({ code: 'BRAND_GROUND_OUT_OF_CALM_BAND', name, l, c });
    }
  }

  if (hasWarmImagery && accentHueDeg !== null && Number.isFinite(Number(accentHueDeg))) {
    const h = ((Number(accentHueDeg) % 360) + 360) % 360;
    if (h >= 190 && h <= 290) {
      violations.push({ code: 'ACCENT_WARMTH_MISMATCH', hueDeg: h });
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Privacy-clean 320px large-font WCAG 1.4.10 reflow checker.
 * Emits ONLY structural coordinates (`section N, tag near Ypx`) without copying text or selectors.
 */
export function checkPrivacyCleanReflow320({
  viewportWidth = 320,
  fontScale = 1.25,
  boxes = [],
} = {}) {
  const vp = Math.max(240, Number(viewportWidth) || 320);
  const overflows = [];

  for (const b of Array.isArray(boxes) ? boxes : []) {
    if (!b || typeof b !== 'object') continue;
    const x = Number(b.x || 0);
    const y = Number(b.y || 0);
    const width = Number(b.width || 0);
    const rightOverflow = x + width - vp;
    const leftOverflow = -x;
    const maxOverflow = Math.max(rightOverflow, leftOverflow);
    if (maxOverflow > 1) {
      const sec = Math.max(1, Math.trunc(Number(b.sectionIndex || 1)));
      const tag = String(b.tag || 'div').replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'div';
      overflows.push({
        location: `section ${sec}, ${tag} near ${Math.round(y)}px`,
        overflowPx: Math.round(maxOverflow * 10) / 10,
      });
    }
  }

  return {
    ok: overflows.length === 0,
    viewportWidth: vp,
    fontScale: Number(fontScale) || 1.25,
    overflows,
  };
}

function parseRgbChannels(val) {
  if (Array.isArray(val) && val.length >= 3) {
    return [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0];
  }
  const m = String(val || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

/**
 * Semantic layout <-> live DOM element comparator matched by `dataName`.
 */
export function compareSemanticElements(expectedEls = [], actualEls = [], tolerances = {}) {
  const tol = { ...DEFAULT_TOLERANCES, ...(tolerances || {}) };
  const actualMap = new Map();
  for (const el of Array.isArray(actualEls) ? actualEls : []) {
    if (el?.dataName) actualMap.set(String(el.dataName), el);
  }

  const diffs = [];
  let matchedCount = 0;

  for (const exp of Array.isArray(expectedEls) ? expectedEls : []) {
    const key = String(exp?.dataName || '');
    if (!key) continue;
    const act = actualMap.get(key);
    if (!act) {
      diffs.push({ dataName: key, field: 'existence', expected: 'present', actual: 'missing' });
      continue;
    }
    matchedCount += 1;

    for (const [field, limit] of [
      ['x', tol.posPx],
      ['y', tol.posPx],
      ['width', tol.sizePx],
      ['height', tol.sizePx],
      ['fontSize', tol.fontSizePx],
      ['radius', tol.spacingPx],
      ['padding', tol.spacingPx],
      ['gap', tol.spacingPx],
    ]) {
      if (exp[field] === undefined || act[field] === undefined) continue;
      const delta = Math.abs(Number(exp[field]) - Number(act[field]));
      if (delta > limit) {
        diffs.push({
          dataName: key,
          field,
          expected: Number(exp[field]),
          actual: Number(act[field]),
          delta: Number(delta.toFixed(2)),
          tolerance: limit,
        });
      }
    }

    if (exp.color !== undefined && act.color !== undefined) {
      const ec = parseRgbChannels(exp.color);
      const ac = parseRgbChannels(act.color);
      if (ec && ac) {
        const maxCh = Math.max(Math.abs(ec[0] - ac[0]), Math.abs(ec[1] - ac[1]), Math.abs(ec[2] - ac[2]));
        if (maxCh > tol.colorChannel) {
          diffs.push({
            dataName: key,
            field: 'color',
            delta: maxCh,
            tolerance: tol.colorChannel,
          });
        }
      }
    }
  }

  return { ok: diffs.length === 0, matchedCount, diffs };
}

/**
 * Purpose-aware design token linter respecting `metadata.lint === 'free'` opt-out.
 */
export function lintPurposeAwareTokens(tokens = []) {
  const issues = [];
  for (const tok of Array.isArray(tokens) ? tokens : []) {
    if (!tok || typeof tok !== 'object') continue;
    if (tok.metadata?.lint === 'free') continue;
    const name = String(tok.name || '');
    const purpose = String(tok.purpose || '').toLowerCase();
    const val = String(tok.value ?? '').trim();
    if (!TOKEN_PURPOSE_ALLOWED.has(purpose)) {
      issues.push({ name, code: 'UNKNOWN_TOKEN_PURPOSE', purpose });
      continue;
    }
    if (!val) {
      issues.push({ name, code: 'EMPTY_TOKEN_VALUE', purpose });
      continue;
    }
    if (purpose === 'radius' && !/^(?:0|\d+(?:\.\d+)?(?:px|rem|%|em))$/.test(val)) {
      issues.push({ name, code: 'INVALID_RADIUS_VALUE', value: val });
    }
    if (purpose === 'space' && !/^(?:0|-?\d+(?:\.\d+)?(?:px|rem|em))$/.test(val)) {
      issues.push({ name, code: 'INVALID_SPACE_VALUE', value: val });
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * 16 deduplicated W3C DTCG Color Module color spaces (DF-UI-26).
 */
export const DTCG_COLOR_SPACES = Object.freeze([
  'srgb',
  'srgb-linear',
  'hsl',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'display-p3',
  'a98-rgb',
  'prophoto-rgb',
  'rec2020',
  'xyz-d65',
  'xyz-d50',
  'acescg',
  'ictcp',
]);

const DTCG_COLOR_SPACE_SET = new Set(DTCG_COLOR_SPACES);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const HEX8_RE = /^#[0-9a-f]{8}$/i;
const HEX4_RE = /^#[0-9a-f]{4}$/i;
const LEGACY_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const ALIAS_REF_RE = /^\{([A-Za-z0-9_.-]+)\}$/;
const PHYSICAL_CSS_PROP_MAP = Object.freeze({
  'margin-left': 'margin-inline-start',
  'margin-right': 'margin-inline-end',
  'padding-left': 'padding-inline-start',
  'padding-right': 'padding-inline-end',
  'border-left': 'border-inline-start',
  'border-right': 'border-inline-end',
  'border-left-width': 'border-inline-start-width',
  'border-right-width': 'border-inline-end-width',
  left: 'inset-inline-start',
  right: 'inset-inline-end',
});

function matchSimpleGlobLinear(pattern, value) {
  const p = String(pattern ?? '').slice(0, 256);
  const s = String(value ?? '').slice(0, 512);
  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === '*') pi += 1;
  return pi === p.length;
}

function deepFreezeClone(value, seen = new WeakMap(), active = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ? undefined : value;
  }
  if (active.has(value)) return null; // True cycle
  if (seen.has(value)) return seen.get(value); // Preserve shared acyclic references
  active.add(value);
  if (Array.isArray(value)) {
    const outArr = [];
    seen.set(value, outArr);
    for (let i = 0; i < value.length; i += 1) {
      outArr.push(deepFreezeClone(value[i], seen, active));
    }
    active.delete(value);
    return Object.freeze(outArr);
  }
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const cloned = deepFreezeClone(value[key], seen, active);
    if (cloned !== undefined) out[key] = cloned;
  }
  active.delete(value);
  return Object.freeze(out);
}

/**
 * Lint DTCG composite color tokens, alias graphs, and physical directional CSS rules (DF-UI-26, DF-UI-27, AP-105).
 */
export function lintDtcgCompositeColorTokens(tokens = [], {
  targetColorSpace = 'oklch',
  ignoreGlobs = [],
  allowLegacyHex = false,
} = {}) {
  const list = Array.isArray(tokens) ? tokens : [];
  const globs = Array.isArray(ignoreGlobs)
    ? ignoreGlobs.filter((g) => typeof g === 'string' && g.length > 0).slice(0, 64)
    : [];
  const targetSpace = targetColorSpace ? String(targetColorSpace).trim().toLowerCase() : '';
  const issues = [];
  if (targetSpace && !DTCG_COLOR_SPACE_SET.has(targetSpace)) {
    issues.push({ name: '', code: 'ERR_UNKNOWN_TARGET_COLOR_SPACE', colorSpace: targetSpace });
  }

  const tokenMap = new Map();
  const aliasEdges = new Map();
  const ignoredNames = new Set();
  let checkedCount = 0;
  let ignoredCount = 0;

  // Pass 1: build full token map & alias graph (including ignored nodes so cycles are never hidden).
  for (const tok of list) {
    if (!tok || typeof tok !== 'object') continue;
    const name = String(tok.name ?? tok.path ?? '').trim();
    if (!name) continue;
    if (tokenMap.has(name)) {
      issues.push({ name, code: 'ERR_DUPLICATE_TOKEN_NAME' });
      continue;
    }
    tokenMap.set(name, tok);
    if (globs.some((g) => matchSimpleGlobLinear(g, name))) {
      ignoredNames.add(name);
    }
    if (typeof tok.value === 'string') {
      const m = ALIAS_REF_RE.exec(tok.value.trim());
      if (m) aliasEdges.set(name, m[1]);
    }
  }

  // Pass 2: run diagnostics on non-ignored tokens.
  for (const tok of list) {
    if (!tok || typeof tok !== 'object') continue;
    const name = String(tok.name ?? tok.path ?? '').trim();
    if (name && ignoredNames.has(name)) {
      ignoredCount += 1;
      continue;
    }
    checkedCount += 1;
    const val = tok.value;
    const cssProp = typeof tok.cssProperty === 'string' ? tok.cssProperty.trim().toLowerCase() : '';
    const cssValue = typeof tok.cssValue === 'string' ? tok.cssValue.trim().toLowerCase() : '';

    if (cssProp && Object.prototype.hasOwnProperty.call(PHYSICAL_CSS_PROP_MAP, cssProp)) {
      issues.push({
        name,
        code: 'ERR_PHYSICAL_CSS_PROPERTY',
        property: cssProp,
        recommended: PHYSICAL_CSS_PROP_MAP[cssProp],
      });
    } else if (cssProp === 'text-align' && (cssValue === 'left' || cssValue === 'right')) {
      issues.push({
        name,
        code: 'ERR_PHYSICAL_CSS_PROPERTY',
        property: `text-align:${cssValue}`,
        recommended: cssValue === 'left' ? 'text-align:start' : 'text-align:end',
      });
    }

    if (typeof val === 'string') {
      const trimmed = val.trim();
      const aliasMatch = ALIAS_REF_RE.exec(trimmed);
      if (aliasMatch) {
        const refTarget = aliasMatch[1];
        if (!tokenMap.has(refTarget)) {
          issues.push({ name, code: 'ERR_MISSING_ALIAS_TARGET', target: refTarget });
        }
        continue;
      }
      if (trimmed.includes('{') || trimmed.includes('}')) {
        issues.push({ name, code: 'ERR_MALFORMED_ALIAS_REF', value: trimmed });
        continue;
      }
      if (HEX8_RE.test(trimmed) || HEX4_RE.test(trimmed)) {
        issues.push({ name, code: 'ERR_HEX8_FORBIDDEN', value: trimmed });
        continue;
      }
      if (LEGACY_HEX_RE.test(trimmed) && allowLegacyHex !== true) {
        issues.push({ name, code: 'ERR_LEGACY_HEX_TOKEN', value: trimmed });
      }
      continue;
    }

    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const cs = typeof val.colorSpace === 'string' ? val.colorSpace.trim().toLowerCase() : '';
      if (!cs || !DTCG_COLOR_SPACE_SET.has(cs)) {
        issues.push({ name, code: 'ERR_UNKNOWN_COLOR_SPACE', colorSpace: cs || null });
      } else if (targetSpace && DTCG_COLOR_SPACE_SET.has(targetSpace) && cs !== targetSpace) {
        issues.push({ name, code: 'ERR_COLOR_SPACE_DRIFT', colorSpace: cs, expected: targetSpace });
      }
      if (val.hex !== undefined) {
        const hexStr = String(val.hex).trim();
        if (HEX8_RE.test(hexStr) || HEX4_RE.test(hexStr)) {
          issues.push({ name, code: 'ERR_HEX8_FORBIDDEN', value: hexStr });
        }
      }
      if (val.alpha !== undefined) {
        if (typeof val.alpha !== 'number' || !Number.isFinite(val.alpha) || val.alpha < 0 || val.alpha > 1) {
          issues.push({ name, code: 'ERR_INVALID_ALPHA', alpha: val.alpha });
        }
      }
      if (!Array.isArray(val.components) || val.components.length !== 3) {
        issues.push({ name, code: 'ERR_INVALID_COMPONENTS', count: Array.isArray(val.components) ? val.components.length : null });
      } else if (val.components.some((c) => c !== 'none' && (typeof c !== 'number' || !Number.isFinite(c)))) {
        issues.push({ name, code: 'ERR_INVALID_COMPONENTS', reason: 'NON_FINITE_COMPONENT' });
      }
    }
  }

  // Pass 3: O(V) 3-color DFS cycle detection emitting each distinct cycle exactly once.
  const visitState = new Map(); // 0=unvisited, 1=visiting, 2=done
  const reportedCycles = new Set();
  for (const start of aliasEdges.keys()) {
    if ((visitState.get(start) || 0) !== 0) continue;
    const chain = [];
    const indexByNode = new Map();
    let cur = start;
    while (cur && aliasEdges.has(cur)) {
      const state = visitState.get(cur) || 0;
      if (state === 2) break;
      if (state === 1) {
        const loopNodes = chain.slice(indexByNode.get(cur));
        const canonicalKey = [...loopNodes].sort().join('|');
        if (!reportedCycles.has(canonicalKey)) {
          reportedCycles.add(canonicalKey);
          issues.push({ name: loopNodes[0], code: 'ERR_ALIAS_CYCLE', cycle: loopNodes.concat(loopNodes[0]) });
        }
        break;
      }
      visitState.set(cur, 1);
      indexByNode.set(cur, chain.length);
      chain.push(cur);
      cur = aliasEdges.get(cur);
    }
    for (const node of chain) visitState.set(node, 2);
  }

  return {
    ok: issues.length === 0,
    checkedCount,
    ignoredCount,
    colorSpaceCount: DTCG_COLOR_SPACES.length,
    issues,
  };
}

/**
 * Validate structured visual diff report containing LayoutShift & WordChange entries (DF-UI-28).
 * Requires an actual non-sparse `entries` array (fail-closed on null/missing/object/sparse entries).
 */
export function validateVisualDiffStructuredReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || !Array.isArray(report.entries)) {
    return { ok: false, layoutShiftCount: 0, wordChangeCount: 0, totalEntries: 0, issues: [{ code: 'ERR_INVALID_DIFF_REPORT' }] };
  }
  const entries = report.entries;
  const issues = [];
  let layoutShiftCount = 0;
  let wordChangeCount = 0;

  for (let index = 0; index < entries.length; index += 1) {
    if (!(index in entries)) {
      issues.push({ index, code: 'ERR_INVALID_DIFF_ENTRY', reason: 'SPARSE_ENTRY' });
      continue;
    }
    const entry = entries[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push({ index, code: 'ERR_INVALID_DIFF_ENTRY', reason: 'NOT_OBJECT' });
      continue;
    }
    if (entry.type === 'LayoutShift') {
      const validId = typeof entry.elementId === 'string' && entry.elementId.trim().length > 0;
      const validNums = ['deltaX', 'deltaY', 'deltaWidth', 'deltaHeight'].every(
        (k) => typeof entry[k] === 'number' && Number.isFinite(entry[k]),
      );
      if (!validId || !validNums) {
        issues.push({ index, type: 'LayoutShift', code: 'ERR_INVALID_DIFF_ENTRY', reason: 'BAD_LAYOUT_SHIFT' });
        continue;
      }
      layoutShiftCount += 1;
      continue;
    }
    if (entry.type === 'WordChange') {
      const validId = typeof entry.regionId === 'string' && entry.regionId.trim().length > 0;
      const validHashes = typeof entry.beforeHash === 'string' && entry.beforeHash.trim().length > 0
        && typeof entry.afterHash === 'string' && entry.afterHash.trim().length > 0;
      const validDelta = typeof entry.wordDeltaCount === 'number' && Number.isInteger(entry.wordDeltaCount) && entry.wordDeltaCount >= 0;
      if (!validId || !validHashes || !validDelta) {
        issues.push({ index, type: 'WordChange', code: 'ERR_INVALID_DIFF_ENTRY', reason: 'BAD_WORD_CHANGE' });
        continue;
      }
      wordChangeCount += 1;
      continue;
    }
    issues.push({ index, type: String(entry.type ?? ''), code: 'ERR_INVALID_DIFF_ENTRY', reason: 'UNKNOWN_TYPE' });
  }

  return {
    ok: issues.length === 0,
    layoutShiftCount,
    wordChangeCount,
    totalEntries: entries.length,
    issues,
  };
}

/**
 * Create an immutable visual diff snapshot preventing post-run ignoreConfig mutation
 * and blocking early-exit skips without a verified 64-hex SHA-256 artifactDigest (DF-CAL-31, AP-106).
 * Separates `digestFormatValid` from real `digestVerified` (checked via `artifactContent` SHA-256
 * or explicit trusted `digestVerifiedByCaller: true`).
 */
export function createImmutableVisualDiffSnapshot({
  diff = {},
  ignoreConfig = {},
  artifactDigest = '',
  artifactContent = null,
  digestVerifiedByCaller = false,
} = {}) {
  const report = validateVisualDiffStructuredReport(diff);
  const frozenIgnore = deepFreezeClone(ignoreConfig && typeof ignoreConfig === 'object' ? ignoreConfig : {});
  const ignoredIds = new Set(Array.isArray(frozenIgnore.ignoredIds) ? frozenIgnore.ignoredIds.map((x) => String(x)) : []);
  const entries = Array.isArray(diff?.entries) ? diff.entries : [];

  let ignoredChangeCount = 0;
  let unignoredChangeCount = 0;
  for (let i = 0; i < entries.length; i += 1) {
    if (!(i in entries)) continue;
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') continue;
    const id = entry.type === 'LayoutShift' ? String(entry.elementId ?? '') : String(entry.regionId ?? '');
    if (id && ignoredIds.has(id)) {
      ignoredChangeCount += 1;
    } else {
      unignoredChangeCount += 1;
    }
  }

  const digest = typeof artifactDigest === 'string' ? artifactDigest.trim() : '';
  const digestFormatValid = SHA256_HEX_RE.test(digest);
  let computedDigest = null;
  let digestVerified = false;
  if (digestFormatValid && artifactContent !== null && artifactContent !== undefined) {
    computedDigest = crypto.createHash('sha256').update(artifactContent).digest('hex');
    digestVerified = computedDigest === digest.toLowerCase();
  } else if (digestFormatValid && digestVerifiedByCaller === true) {
    digestVerified = true;
  }

  const status = typeof diff?.status === 'string' ? diff.status : 'incomplete';
  const blockingReasons = [];
  if (!report.ok) blockingReasons.push('ERR_INVALID_DIFF_REPORT');
  if (status !== 'complete') blockingReasons.push('ERR_DIFF_NOT_COMPLETE');
  if (!digestFormatValid) blockingReasons.push('ERR_MISSING_ARTIFACT_DIGEST');
  else if (!digestVerified) blockingReasons.push('ERR_ARTIFACT_DIGEST_UNVERIFIED');
  if (unignoredChangeCount > 0) blockingReasons.push('ERR_UNIGNORED_CHANGES');

  return Object.freeze({
    status,
    artifactDigest: digestFormatValid ? digest.toLowerCase() : null,
    computedDigest,
    digestFormatValid,
    digestVerified,
    ignored: frozenIgnore,
    ignoredChangeCount,
    unignoredChangeCount,
    reportValid: report.ok,
    earlyExitAllowed: blockingReasons.length === 0,
    blockingReasons: Object.freeze(blockingReasons),
  });
}
