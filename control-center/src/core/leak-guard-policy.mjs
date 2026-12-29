import crypto from 'node:crypto';

/**
 * Pure L1a keyed-HMAC identifier leak guard, rotated-secret diff,
 * hard coverage closure gate, and strict YAML frontmatter linter.
 * Clean-room implementation for Wave 3 (T-588: DF-SEC-07, DF-AGT-07, IMP-0216, IMP-0221).
 */

const C0_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

function normalizeTerm(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compute keyed HMAC-SHA256 hex digest.
 */
export function computeKeyedHmac(key, value) {
  return crypto
    .createHmac('sha256', String(key || ''))
    .update(String(value || ''), 'utf8')
    .digest('hex');
}

/**
 * Build keyed-HMAC denylist hash set (fail-closed exitCode 2 if key or terms empty).
 */
export function buildKeyedDenylistHashes(terms = [], key = '') {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) {
    return { ok: false, exitCode: 2, reason: 'HMAC_KEY_REQUIRED', hashes: new Set(), count: 0 };
  }
  if (!Array.isArray(terms)) {
    return { ok: false, exitCode: 2, reason: 'DENYLIST_MUST_BE_ARRAY', hashes: new Set(), count: 0 };
  }
  const hashes = new Set();
  for (const raw of terms) {
    const norm = normalizeTerm(raw);
    if (!norm || norm.startsWith('#')) continue;
    hashes.add(computeKeyedHmac(cleanKey, norm));
  }
  if (hashes.size === 0) {
    return { ok: false, exitCode: 2, reason: 'DENYLIST_EMPTY', hashes: new Set(), count: 0 };
  }
  return { ok: true, exitCode: 0, reason: '', hashes, count: hashes.size };
}

/**
 * Scan text across line boundaries using 1..maxShingleWords Unicode shingles
 * against a keyed-HMAC denylist. Zero-echo: never returns matched term text.
 */
export function scanTextWithKeyedDenylist(text, { hashedDenylist, key = '', maxShingleWords = 3 } = {}) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) {
    return { ok: false, exitCode: 2, reason: 'HMAC_KEY_REQUIRED', matches: [] };
  }
  const set = hashedDenylist instanceof Set ? hashedDenylist : null;
  if (!set || set.size === 0) {
    return { ok: false, exitCode: 2, reason: 'DENYLIST_EMPTY', matches: [] };
  }

  const maxWords = Math.max(1, Math.min(6, Math.trunc(Number(maxShingleWords) || 3)));
  const lines = String(text || '').split(/\r?\n/);
  const tokens = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const parts = normalizeTerm(lines[lineIdx]).match(/[\p{L}\p{N}_-]+/gu) || [];
    for (const word of parts) {
      tokens.push({ word, line: lineIdx + 1 });
    }
  }

  const matches = [];
  const seen = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    let phrase = '';
    for (let w = 0; w < maxWords && i + w < tokens.length; w += 1) {
      phrase = w === 0 ? tokens[i].word : `${phrase} ${tokens[i + w].word}`;
      const digest = computeKeyedHmac(cleanKey, phrase);
      if (set.has(digest)) {
        const hitKey = `${tokens[i].line}:${digest}`;
        if (!seen.has(hitKey)) {
          seen.add(hitKey);
          matches.push({
            hashPrefix: digest.slice(0, 12),
            line: tokens[i].line,
            shingleWords: w + 1,
          });
        }
      }
    }
  }

  return {
    ok: matches.length === 0,
    exitCode: matches.length === 0 ? 0 : 1,
    reason: matches.length === 0 ? '' : 'DENYLIST_MATCH_FOUND',
    matches,
  };
}

/**
 * Diff previous and current secret inventories strictly via keyed HMAC fingerprints
 * so rotated secrets at the same path are caught without storing raw secret values.
 */
export function diffRotatedSecrets({ prevEntries = [], nextEntries = [], hmacKey = '' } = {}) {
  const cleanKey = String(hmacKey || '').trim();
  if (!cleanKey) {
    return { ok: false, reason: 'HMAC_KEY_REQUIRED', added: [], removed: [], rotated: [], unchanged: [] };
  }

  const toMap = (list) => {
    const m = new Map();
    for (const entry of Array.isArray(list) ? list : []) {
      const p = String(entry?.path || '').trim();
      if (!p) continue;
      const fp = entry?.hmac
        ? String(entry.hmac)
        : computeKeyedHmac(cleanKey, String(entry?.value ?? ''));
      m.set(p, fp);
    }
    return m;
  };

  const prev = toMap(prevEntries);
  const next = toMap(nextEntries);
  const added = [];
  const removed = [];
  const rotated = [];
  const unchanged = [];

  for (const [p, fp] of next.entries()) {
    if (!prev.has(p)) {
      added.push({ path: p, hmacPrefix: fp.slice(0, 12) });
    } else if (prev.get(p) !== fp) {
      rotated.push({
        path: p,
        prevHmacPrefix: prev.get(p).slice(0, 12),
        nextHmacPrefix: fp.slice(0, 12),
      });
    } else {
      unchanged.push({ path: p, hmacPrefix: fp.slice(0, 12) });
    }
  }
  for (const [p, fp] of prev.entries()) {
    if (!next.has(p)) {
      removed.push({ path: p, hmacPrefix: fp.slice(0, 12) });
    }
  }

  return { ok: true, added, removed, rotated, unchanged };
}

/**
 * Hard coverage closure gate: any blocked or never_tested item blocks clean close.
 */
export function evaluateCoverageClosureGate(checks = []) {
  const blockedIds = [];
  for (const item of Array.isArray(checks) ? checks : []) {
    const status = String(item?.status || '').trim().toLowerCase();
    if (status === 'blocked' || status === 'never_tested') {
      blockedIds.push(String(item?.id || item?.name || 'unknown'));
    }
  }
  const cleanCloseAllowed = blockedIds.length === 0;
  return {
    cleanCloseAllowed,
    blockedIds,
    caveatBanner: cleanCloseAllowed ? '' : 'Not tested — do not read as passing',
  };
}

/**
 * Strict YAML frontmatter linter rejecting raw C0 controls and unquoted ': ' inside scalars.
 */
export function lintStrictSkillYamlFrontmatter(markdown) {
  const text = String(markdown ?? '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { ok: false, issues: [{ line: 1, code: 'MISSING_FRONTMATTER', message: 'Missing YAML frontmatter fences' }] };
  }
  const lines = match[1].split(/\r?\n/);
  const issues = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 2;
    if (C0_CONTROL_RE.test(line)) {
      issues.push({ line: lineNo, code: 'RAW_C0_CONTROL', message: 'Raw C0 control character forbidden in frontmatter' });
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s+(.+)$/);
    if (!kv) continue;
    const val = kv[2].trim();
    const isQuoted = (val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"));
    const isFlow = (val.startsWith('[') && val.endsWith(']')) || (val.startsWith('{') && val.endsWith('}'));
    if (!isQuoted && !isFlow && val.includes(': ')) {
      issues.push({ line: lineNo, code: 'UNQUOTED_COLON_SPACE', message: `Unquoted ': ' in key '${kv[1]}'` });
    }
  }
  return { ok: issues.length === 0, issues };
}
