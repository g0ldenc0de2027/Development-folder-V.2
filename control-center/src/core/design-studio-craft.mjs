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
