/**
 * Pure L1a DF Quality Combine Wave 4A — Immunity Loop engine:
 *  - buildImmunityLockPayload: converts fixed P0/P1 findings into compact Auto-Calibrate lock drafts (<=70 tokens)
 *    with suggested Class-Level Gate guards and portable hygiene checks.
 *  - buildPreTaskRecallBlock: selects top relevant verified P0/P1 guards by file/category overlap
 *    and formats a bounded recall block (<=250 tokens) for Task Packet injection.
 * Zero Node built-ins, zero chained bracket indexing (G01 safe).
 */

const FIXED_STATUSES = new Set(['fixed', 'auto_fixed']);
const HIGH_SEVS = new Set(['P0', 'P1']);
const PERSONAL_PATH_RE = /[A-Za-z]:\\Users\\[^\\/\s]+|\/(?:Users|home)\/[^/\s]+/gi;
const INLINE_SECRET_RE = /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|hf|sk-proj)[_-][A-Za-z0-9_-]{8,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|((?:api[_-]?key|token|password|passwd|secret|client_secret)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi;

function normPath(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/{2,}/g, '/');
}

function sanitizePortable(raw, maxLen = 220, redactFn = null) {
  let s = String(raw ?? '');
  if (typeof redactFn === 'function') {
    s = String(redactFn(s) ?? '');
  }
  return s
    .replace(PERSONAL_PATH_RE, '<USER_HOME>')
    .replace(INLINE_SECRET_RE, (_m, prefix) => (prefix ? `${prefix}[REDACTED]` : '[REDACTED]'))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Conservative token estimator factoring ASCII punctuation and non-ASCII/Cyrillic UTF-8 density.
 */
export function estimateCompactTokens(text) {
  const s = String(text ?? '').trim();
  if (!s) return 0;
  let units = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code > 127) units += 0.9;
    else if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 32) units += 0.34;
    else units += 0.65;
  }
  return Math.max(1, Math.ceil(units));
}

function truncateToTokens(text, maxTokens, redactFn = null) {
  const clean = sanitizePortable(text, Math.max(40, maxTokens * 6), redactFn);
  if (estimateCompactTokens(clean) <= maxTokens) return clean;
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateCompactTokens(clean.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  const cut = Math.max(0, lo - 1);
  return `${clean.slice(0, cut).trimEnd()}…`;
}

function extractFiles(item) {
  const out = new Set();
  const single = normPath(item?.filePath ?? item?.file_path ?? '');
  if (single) out.add(single);
  if (Array.isArray(item?.filePaths)) {
    for (const p of item.filePaths) {
      const n = normPath(p);
      if (n) out.add(n);
    }
  }
  return [...out].sort();
}

export function suggestClassLevelGates(item = {}) {
  const cat = String(item?.category || '').toLowerCase();
  const files = extractFiles(item);
  const text = `${item?.title || ''} ${item?.description || ''} ${files.join(' ')}`.toLowerCase();
  const gates = new Set();

  if (files.some((f) => f.includes('/src/ui/') || f.endsWith('.css')) || cat === 'ux') {
    gates.add('ds:audit');
    gates.add('negative-ui-test');
  }
  if (cat === 'security' || /sqlite|git_|proto|auth|secret|redact|traversal/.test(text)) {
    gates.add('architecture-guards');
  }
  if (files.some((f) => f.includes('/src/core/')) || /layer|l1a|boundary/.test(text)) {
    gates.add('layer-boundary');
  }
  if (cat === 'shelfware' || /unwired|orphan|shelfware|deadui/.test(text)) {
    gates.add('no-shelfware');
  }
  if (cat === 'bug' && /toast|ok:\s*false|iserror/.test(text)) {
    gates.add('negative-ui-test');
  }
  if (gates.size === 0) gates.add('architecture-guards');
  return [...gates].sort();
}

/**
 * Builds a compact Auto-Calibrate lock draft (<=70 tokens) from a fixed P0/P1 finding.
 */
export function buildImmunityLockPayload(item = {}, { maxTokens = 70, redactFn = null } = {}) {
  const sev = String(item?.severity || '').toUpperCase();
  const st = String(item?.status || '').toLowerCase();
  const id = String(item?.id || '').trim() || 'IMP-UNKNOWN';
  const guardTest = sanitizePortable(item?.guardTest || '', 120, redactFn);
  const safeMax = Number.isInteger(Number(maxTokens)) ? Math.max(16, Math.min(70, Number(maxTokens))) : 70;

  if (!HIGH_SEVS.has(sev)) {
    return { eligible: false, reason: 'severity_below_p1', id, suggestedGates: [] };
  }
  if (!FIXED_STATUSES.has(st)) {
    return { eligible: false, reason: 'not_fixed', id, suggestedGates: suggestClassLevelGates(item) };
  }

  const suggestedGates = suggestClassLevelGates(item);
  const titlePart = sanitizePortable(item?.title || id, 120, redactFn);
  const primaryGate = suggestedGates[0] || 'architecture-guards';
  const rawGuardText = guardTest
    ? `[${id}/${sev}] Guard: ${titlePart}. Verify: ${guardTest}.`
    : `[${id}/${sev}] Guard: ${titlePart}. Gate: ${primaryGate}.`;
  const guardText = truncateToTokens(rawGuardText, safeMax, redactFn);
  const tokenEstimate = estimateCompactTokens(guardText);

  return {
    eligible: true,
    id,
    severity: sev,
    category: String(item?.category || 'bug'),
    guardText,
    tokenEstimate,
    withinBudget: tokenEstimate <= safeMax,
    verifyCommandHint: guardTest || primaryGate,
    suggestedGates,
    redacted: guardText.includes('[REDACTED]') || guardText.includes('<USER_HOME>'),
  };
}

/**
 * Builds a bounded Pre-Task Recall block (<=250 tokens) of verified P0/P1 guards
 * relevant to the task's targetFiles.
 */
export function buildPreTaskRecallBlock(items = [], { targetFiles = [], maxTokens = 250, maxItems = 5, redactFn = null } = {}) {
  const safeMaxTokens = Number.isInteger(Number(maxTokens)) ? Math.max(1, Math.min(250, Number(maxTokens))) : 250;
  const safeMaxItems = Number.isInteger(Number(maxItems)) ? Math.max(0, Math.min(10, Number(maxItems))) : 5;
  if (safeMaxItems === 0) {
    return { block: '', tokenEstimate: 0, maxTokens: safeMaxTokens, itemsIncluded: [], totalCandidates: 0 };
  }
  const targets = (Array.isArray(targetFiles) ? targetFiles : []).map(normPath).filter(Boolean);
  const targetSet = new Set(targets);
  const targetDirs = new Set(targets.map((f) => {
    const idx = f.lastIndexOf('/');
    return idx > 0 ? f.slice(0, idx) : '';
  }).filter(Boolean));

  const scored = [];
  for (const item of Array.isArray(items) ? items : []) {
    const sev = String(item?.severity || '').toUpperCase();
    const st = String(item?.status || '').toLowerCase();
    if (!HIGH_SEVS.has(sev) || !FIXED_STATUSES.has(st)) continue;
    const files = extractFiles(item);
    let score = sev === 'P0' ? 4 : 2;
    let fileOverlap = 0;
    let dirOverlap = 0;
    for (const f of files) {
      if (targetSet.has(f)) fileOverlap += 1;
      else {
        const idx = f.lastIndexOf('/');
        const dir = idx > 0 ? f.slice(0, idx) : '';
        if (dir && targetDirs.has(dir)) dirOverlap += 1;
      }
    }
    score += fileOverlap * 10 + dirOverlap * 3;
    if (String(item?.guardTest || '').trim()) score += 2;
    if (targets.length > 0 && fileOverlap === 0 && dirOverlap === 0 && sev !== 'P0') continue;

    const lock = buildImmunityLockPayload(item, { maxTokens: Math.min(56, safeMaxTokens), redactFn });
    if (!lock.eligible) continue;
    scored.push({
      id: lock.id,
      severity: lock.severity,
      score,
      fileOverlap,
      guardText: lock.guardText,
      suggestedGates: lock.suggestedGates,
    });
  }

  scored.sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));

  if (scored.length === 0) {
    return {
      block: '',
      tokenEstimate: 0,
      maxTokens: safeMaxTokens,
      itemsIncluded: [],
      totalCandidates: 0,
    };
  }

  const header = '## Pre-Task Recall (Verified P0/P1 Guards)';
  const lines = [header];
  const included = [];
  for (const entry of scored.slice(0, safeMaxItems)) {
    const line = `- ${entry.guardText}`;
    const candidate = `${lines.join('\n')}\n${line}`;
    if (estimateCompactTokens(candidate) > safeMaxTokens) continue;
    lines.push(line);
    included.push({
      id: entry.id,
      severity: entry.severity,
      score: entry.score,
      suggestedGates: entry.suggestedGates,
    });
  }

  if (included.length === 0) {
    return {
      block: '',
      tokenEstimate: 0,
      maxTokens: safeMaxTokens,
      itemsIncluded: [],
      totalCandidates: scored.length,
    };
  }

  const block = lines.join('\n');
  return {
    block,
    tokenEstimate: estimateCompactTokens(block),
    maxTokens: safeMaxTokens,
    itemsIncluded: included,
    totalCandidates: scored.length,
  };
}
