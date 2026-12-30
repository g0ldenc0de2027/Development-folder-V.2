/**
 * Pure L1a delimiter-aware structural syntax diff engine (T-590).
 * Clean-room adaptation of Wilfred/difftastic (DF-OSN-07, DF-OBS-32, AP-090):
 * - Once-per-language syntax config cache (atom nodes, delimiters, opt-in ignoreTrailingTokens).
 * - PopBoth vs PopEither delimiter tracking catching "(a b c)" vs "(a b) c".
 * - Honest fallback to exact line diff in exact security mode or node-budget overflow.
 */

const BASE_LANG_CONFIGS = Object.freeze({
  js: Object.freeze({
    lang: 'js',
    atomNodes: Object.freeze(['string', 'template_string', 'regex']),
    delimiters: Object.freeze([['(', ')'], ['[', ']'], ['{', '}']]),
    ignoreTrailingTokens: Object.freeze([',', ';']),
  }),
  ts: Object.freeze({
    lang: 'ts',
    atomNodes: Object.freeze(['string', 'template_string', 'regex']),
    delimiters: Object.freeze([['(', ')'], ['[', ']'], ['{', '}']]),
    ignoreTrailingTokens: Object.freeze([',', ';']),
  }),
  py: Object.freeze({
    lang: 'py',
    atomNodes: Object.freeze(['string', 'bytes']),
    delimiters: Object.freeze([['(', ')'], ['[', ']'], ['{', '}']]),
    // Empty by default: Python `(1)` vs `(1,)` changes tuple semantics!
    ignoreTrailingTokens: Object.freeze([]),
  }),
  rust: Object.freeze({
    lang: 'rust',
    atomNodes: Object.freeze(['string_literal', 'char_literal']),
    delimiters: Object.freeze([['(', ')'], ['[', ']'], ['{', '}']]),
    ignoreTrailingTokens: Object.freeze([',']),
  }),
  go: Object.freeze({
    lang: 'go',
    atomNodes: Object.freeze(['interpreted_string_literal', 'raw_string_literal']),
    delimiters: Object.freeze([['(', ')'], ['[', ']'], ['{', '}']]),
    ignoreTrailingTokens: Object.freeze([',']),
  }),
  json: Object.freeze({
    lang: 'json',
    atomNodes: Object.freeze(['string']),
    delimiters: Object.freeze([['[', ']'], ['{', '}']]),
    ignoreTrailingTokens: Object.freeze([]),
  }),
});

const CONFIG_CACHE = new Map();

/**
 * Memoized syntax configuration lookup per language.
 */
export function getLanguageSyntaxConfig(lang = 'js') {
  const key = String(lang || 'js').toLowerCase();
  if (CONFIG_CACHE.has(key)) return CONFIG_CACHE.get(key);
  const resolved = Object.prototype.hasOwnProperty.call(BASE_LANG_CONFIGS, key)
    ? BASE_LANG_CONFIGS[key]
    : BASE_LANG_CONFIGS.js;
  CONFIG_CACHE.set(key, resolved);
  return resolved;
}

function tokenizeSyntax(source, cfg) {
  const src = String(source || '');
  const openSet = new Set(cfg.delimiters.map((p) => p[0]));
  const closeToOpen = new Map(cfg.delimiters.map((p) => [p[1], p[0]]));
  const tokens = [];
  let i = 0;
  let line = 1;

  while (i < src.length) {
    const ch = src.charAt(i);
    if (ch === '\n') { line += 1; i += 1; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { i += 1; continue; }

    // Single/double string atoms kept intact
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      let j = i + 1;
      while (j < src.length) {
        const c = src.charAt(j);
        if (c === '\\') { j += 2; continue; }
        if (c === '\n') line += 1;
        if (c === quote) { j += 1; break; }
        j += 1;
      }
      tokens.push({ kind: 'atom', value: src.slice(i, j), line: startLine });
      i = j;
      continue;
    }

    if (openSet.has(ch)) {
      tokens.push({ kind: 'open', value: ch, line });
      i += 1;
      continue;
    }
    if (closeToOpen.has(ch)) {
      tokens.push({ kind: 'close', value: ch, open: closeToOpen.get(ch), line });
      i += 1;
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ kind: 'punct', value: ch, line });
      i += 1;
      continue;
    }

    const startLine = line;
    let j = i + 1;
    while (j < src.length) {
      const c = src.charAt(j);
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '"' || c === "'" || c === ',' || c === ';' || openSet.has(c) || closeToOpen.has(c)) {
        break;
      }
      j += 1;
    }
    tokens.push({ kind: 'atom', value: src.slice(i, j), line: startLine });
    i = j;
  }
  return tokens;
}

function stripTrailingPunctuation(tokens, ignorableSet) {
  if (ignorableSet.size === 0) return tokens;
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens.at(i);
    const next = i + 1 < tokens.length ? tokens.at(i + 1) : null;
    if (t.kind === 'punct' && ignorableSet.has(t.value) && next && next.kind === 'close') {
      continue;
    }
    out.push(t);
  }
  return out;
}

function computeLineDiffSummary(lhs, rhs) {
  const a = String(lhs || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(rhs || '').replace(/\r\n/g, '\n').split('\n');
  const max = Math.max(a.length, b.length);
  const changedLines = [];
  for (let i = 0; i < max; i += 1) {
    if (a.at(i) !== b.at(i)) changedLines.push(i + 1);
  }
  return { mode: 'line_fallback', changedLineCount: changedLines.length, changedLines: changedLines.slice(0, 40) };
}

/**
 * Delimiter-aware structural diff distinguishing PopBoth (matched delimiters entered together)
 * from PopEither (independent delimiters).
 * Always falls back to exact line diff when `exactSecurityMode === true` or token budget is exceeded.
 */
export function computeDelimiterAwareStructuralDiff(lhs, rhs, {
  lang = 'js',
  ignoreTrailingTokens = false,
  exactSecurityMode = false,
  maxNodes = 4000,
} = {}) {
  if (exactSecurityMode === true) {
    const lineDiff = computeLineDiffSummary(lhs, rhs);
    return {
      ok: true,
      mode: 'exact_line_diff',
      fallbackToLineDiff: true,
      reason: 'EXACT_SECURITY_MODE',
      semanticallyEqual: String(lhs || '') === String(rhs || ''),
      delimiterBoundaryShifts: 0,
      novelLhs: [],
      novelRhs: [],
      lineDiff,
    };
  }

  const cfg = getLanguageSyntaxConfig(lang);
  const ignorableSet = ignoreTrailingTokens ? new Set(cfg.ignoreTrailingTokens) : new Set();
  const left = stripTrailingPunctuation(tokenizeSyntax(lhs, cfg), ignorableSet);
  const right = stripTrailingPunctuation(tokenizeSyntax(rhs, cfg), ignorableSet);

  if (left.length > maxNodes || right.length > maxNodes) {
    const lineDiff = computeLineDiffSummary(lhs, rhs);
    return {
      ok: true,
      mode: 'line_fallback',
      fallbackToLineDiff: true,
      reason: 'MAX_NODES_EXCEEDED',
      semanticallyEqual: String(lhs || '') === String(rhs || ''),
      delimiterBoundaryShifts: 0,
      novelLhs: [],
      novelRhs: [],
      lineDiff,
    };
  }

  // Paired walk with PopBoth vs PopEither stack tracking (detects "(a b c)" vs "(a b) c").
  const stack = [];
  let i = 0;
  let j = 0;
  let delimiterBoundaryShifts = 0;
  const novelLhs = [];
  const novelRhs = [];

  while (i < left.length || j < right.length) {
    const lTok = i < left.length ? left.at(i) : null;
    const rTok = j < right.length ? right.at(j) : null;

    if (lTok && rTok && lTok.kind === rTok.kind && lTok.value === rTok.value) {
      if (lTok.kind === 'open') {
        stack.push({ mode: 'PopBoth', token: lTok.value, hadDivergence: false });
      } else if (lTok.kind === 'close') {
        const top = stack.at(stack.length - 1);
        if (top && top.mode === 'PopBoth') {
          if (top.hadDivergence) delimiterBoundaryShifts += 1;
          stack.pop();
        } else {
          delimiterBoundaryShifts += 1;
        }
      }
      i += 1;
      j += 1;
      continue;
    }

    // Lookahead 1 token on either side to resync after a single insertion/deletion
    if (lTok && rTok && i + 1 < left.length && left.at(i + 1).kind === rTok.kind && left.at(i + 1).value === rTok.value) {
      if (lTok.kind === 'open' || lTok.kind === 'close') delimiterBoundaryShifts += 1;
      if (lTok.kind === 'open') stack.push({ mode: 'PopEither', side: 'lhs', token: lTok.value, hadDivergence: true });
      else if (rTok.kind === 'close' && stack.length > 0) stack.at(stack.length - 1).hadDivergence = true;
      novelLhs.push({ value: lTok.value, kind: lTok.kind, line: lTok.line });
      i += 1;
      continue;
    }
    if (lTok && rTok && j + 1 < right.length && right.at(j + 1).kind === lTok.kind && right.at(j + 1).value === lTok.value) {
      if (rTok.kind === 'open' || rTok.kind === 'close') delimiterBoundaryShifts += 1;
      if (rTok.kind === 'open') stack.push({ mode: 'PopEither', side: 'rhs', token: rTok.value, hadDivergence: true });
      else if (lTok.kind === 'close' && stack.length > 0) stack.at(stack.length - 1).hadDivergence = true;
      novelRhs.push({ value: rTok.value, kind: rTok.kind, line: rTok.line });
      j += 1;
      continue;
    }

    if (lTok) {
      if (lTok.kind === 'open' || lTok.kind === 'close') delimiterBoundaryShifts += 1;
      novelLhs.push({ value: lTok.value, kind: lTok.kind, line: lTok.line });
      i += 1;
    }
    if (rTok) {
      if (rTok.kind === 'open' || rTok.kind === 'close') delimiterBoundaryShifts += 1;
      novelRhs.push({ value: rTok.value, kind: rTok.kind, line: rTok.line });
      j += 1;
    }
  }

  return {
    ok: true,
    mode: 'structural_delimiter_diff',
    fallbackToLineDiff: false,
    reason: null,
    lang: cfg.lang,
    ignoreTrailingTokens: Boolean(ignoreTrailingTokens && cfg.ignoreTrailingTokens.length > 0),
    semanticallyEqual: novelLhs.length === 0 && novelRhs.length === 0 && delimiterBoundaryShifts === 0,
    delimiterBoundaryShifts,
    novelLhs,
    novelRhs,
    unclosedStackDepth: stack.length,
  };
}
