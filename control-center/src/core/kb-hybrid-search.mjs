/**
 * Pure L1a hybrid retrieval, safe RU/EN stemming, long-prompt decomposition,
 * compact int16 vector scoring, round-robin block quoting, and oneline scan.
 * Clean-room implementation for Wave 2 (T-587: DF-MEM-08, IMP-0222, IMP-0231, IMP-0206).
 */

export const PROTECTED_EN_STEMS = Object.freeze(new Set([
  'billing', 'booking', 'padding', 'routing', 'hosting', 'testing', 'logging',
  'caching', 'hashing', 'merging', 'parsing', 'tracing', 'polling', 'locking',
  'seeding', 'binding', 'building', 'shipping', 'training', 'settings',
  'findings', 'bindings', 'warnings', 'metrics', 'status', 'address',
  'access', 'success', 'class', 'pass', 'bus', 'dns', 'tls', 'xss', 'css',
]));

export const PROTECTED_PRODUCT_TERMS = Object.freeze([
  'GitHub', 'TypeScript', 'JavaScript', 'PowerShell', 'OpenAI', 'DeepSeek',
  'WorkBuddy', 'AutoCalibrate', 'DFStudio', 'RadarScout', 'CrossMem',
  'SQLite', 'GraphQL', 'NextJS', 'FastAPI', 'PostgreSQL', 'OAuth', 'WebSocket',
]);

const CONTINUATION_PHRASES = new Set([
  'давай дальше', 'дальше', 'продолжай', 'продолжим', 'продолжаем',
  'ок', 'окей', 'хорошо', 'ладно', 'понял', 'принято', 'да', 'нет',
  'делай', 'действуй', 'вперед', 'вперёд', 'го', 'супер', 'отлично',
  'ok', 'okay', 'yes', 'no', 'yep', 'nope', 'sure', 'continue',
  'go ahead', 'next', 'proceed', 'do it', 'carry on', 'sounds good', 'thanks',
]);

const RETRIEVAL_STOPWORDS = new Set([
  'для', 'или', 'при', 'без', 'что', 'это', 'как', 'так', 'все', 'еще',
  'уже', 'под', 'над', 'про', 'кто', 'где', 'чем', 'тем', 'его', 'она',
  'они', 'мы', 'вы', 'тут', 'там', 'был', 'была', 'были', 'есть', 'надо',
  'нужно', 'давай', 'дальше', 'продолжай',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'not',
  'are', 'was', 'were', 'have', 'has', 'had', 'will', 'can', 'but', 'our',
]);

const RU_SUFFIX_RE = /(?:ами|ями|ому|ему|ого|его|ыми|ими|ить|ать|ять|ться|ся|ия|ие|ию|ии|ой|ей|ых|их|ов|ев|ом|ем|ая|яя|ое|ее|ые|ут|ют|ат|ят|и|ы|а|я|у|ю|е|о)$/;
const EN_SUFFIX_RE = /(?:ing|ed|es|s)$/;
const INT16_SCALE = 32767;
const RRF_K = 50;
const DAY_MS = 86_400_000;

function foldRu(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е');
}

/**
 * Tokenize text preserving protected product terms before splitting camelCase identifiers.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeProtected(text) {
  let working = String(text || '');
  const preserved = [];

  for (let i = 0; i < PROTECTED_PRODUCT_TERMS.length; i += 1) {
    const term = PROTECTED_PRODUCT_TERMS[i];
    const re = new RegExp(`\\b${term}\\b`, 'gi');
    if (re.test(working)) {
      const marker = `__DFTERM${i}__`;
      preserved.push({ marker: marker.toLowerCase(), value: term.toLowerCase() });
      working = working.replace(re, ` ${marker} `);
    }
  }

  working = working.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  const rawTokens = foldRu(working)
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((t) => t.length >= 2);

  const markerMap = new Map(preserved.map((p) => [p.marker, p.value]));
  const out = [];
  for (const tok of rawTokens) {
    const mapped = markerMap.get(tok);
    if (mapped) {
      out.push(mapped);
    } else if (tok.length >= 2 && !RETRIEVAL_STOPWORDS.has(tok)) {
      out.push(tok);
    }
  }
  return out;
}

/**
 * Safe RU/EN suffix stemmer that protects domain terms (e.g. billing != bill, booking != book).
 * @param {string} token
 * @returns {string}
 */
export function safeStemToken(token) {
  const clean = foldRu(String(token || '').trim());
  if (!clean) return '';
  if (PROTECTED_EN_STEMS.has(clean)) return clean;

  if (/^[а-я]+$/.test(clean) && clean.length >= 6) {
    const stripped = clean.replace(RU_SUFFIX_RE, '');
    return stripped.length >= 4 ? stripped : clean;
  }

  if (/^[a-z]+$/.test(clean) && clean.length >= 6) {
    const stripped = clean.replace(EN_SUFFIX_RE, '');
    return stripped.length >= 4 ? stripped : clean;
  }

  return clean;
}

/**
 * Distinguish pure continuation/acknowledgement utterances from substantive retrieval queries.
 * @param {string} prompt
 * @returns {boolean}
 */
export function hasRetrievalSubject(prompt) {
  const raw = foldRu(String(prompt || '').trim())
    .replace(/[.!?,;:—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return false;
  if (CONTINUATION_PHRASES.has(raw)) return false;
  const tokens = tokenizeProtected(raw).filter((t) => t.length >= 3);
  return tokens.length > 0;
}

/**
 * Split long/multi-clause prompts (>= minChars) into <= maxClauses focused retrieval clauses.
 * @param {string} prompt
 * @param {{ minChars?: number, maxClauses?: number }} [opts]
 * @returns {string[]}
 */
export function decomposeLongPrompt(prompt, { minChars = 95, maxClauses = 32 } = {}) {
  const trimmed = String(prompt || '').trim();
  if (!trimmed) return [];
  const cap = Math.max(1, Math.min(32, Math.trunc(Number(maxClauses) || 32)));
  if (trimmed.length < minChars) return [trimmed];

  const rough = trimmed
    .split(/(?:\r?\n+|[.!?;]+|\s+[—–]\s+|,\s+(?:а|но|и|and|but)\s+)/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const seen = new Set();
  const clauses = [];
  for (const part of rough) {
    if (!hasRetrievalSubject(part)) continue;
    const key = foldRu(part);
    if (seen.has(key)) continue;
    seen.add(key);
    clauses.push(part);
    if (clauses.length >= cap) break;
  }

  return clauses.length > 0 ? clauses : [trimmed.slice(0, 240)];
}

/**
 * L2-normalize a float vector and quantize it to compact Int16Array.
 * @param {ArrayLike<number>} floatVec
 * @returns {Int16Array}
 */
export function quantizeUnitVectorInt16(floatVec) {
  const len = floatVec?.length || 0;
  if (len === 0) return new Int16Array(0);
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const v = Number(floatVec[i]) || 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  const out = new Int16Array(len);
  if (!Number.isFinite(norm) || norm <= 0) return out;
  for (let i = 0; i < len; i += 1) {
    const unit = (Number(floatVec[i]) || 0) / norm;
    const q = Math.round(unit * INT16_SCALE);
    out[i] = Math.max(-INT16_SCALE, Math.min(INT16_SCALE, q));
  }
  return out;
}

/**
 * Exact cosine similarity between two unit-normalized Int16Array vectors.
 * @param {Int16Array|ArrayLike<number>} a
 * @param {Int16Array|ArrayLike<number>} b
 * @returns {number}
 */
export function cosineSimilarityInt16(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += Number(a[i]) * Number(b[i]);
  }
  const cos = dot / (INT16_SCALE * INT16_SCALE);
  if (!Number.isFinite(cos)) return 0;
  return Math.max(-1, Math.min(1, cos));
}

/**
 * Adaptive top-gap cosine floor preventing low-signal tail vectors from entering fusion.
 * @param {number} topCosine
 * @param {{ minCosine?: number, maxGapFromTop?: number }} [opts]
 * @returns {number}
 */
export function computeAdaptiveCosineFloor(topCosine, { minCosine = 0.25, maxGapFromTop = 0.14 } = {}) {
  const safeTop = Number.isFinite(Number(topCosine)) ? Number(topCosine) : 0;
  const safeMin = Number.isFinite(Number(minCosine)) ? Number(minCosine) : 0.25;
  const safeGap = Number.isFinite(Number(maxGapFromTop)) ? Math.max(0, Number(maxGapFromTop)) : 0.14;
  return Math.max(safeMin, safeTop - safeGap);
}

/**
 * Fuse exact AND FTS, soft-OR FTS, and vector hits using tuned RRF + consensus + diversity.
 */
export function fuseHybridRrf({
  exactAndHits = [],
  softOrHits = [],
  vectorHits = [],
  minCosine = 0.25,
  maxGapFromTop = 0.14,
  scope = 'all',
  maxPerConversation = 1,
  nowMs = 0,
  limit = 10,
} = {}) {
  const byId = new Map();

  const ensureEntry = (hit) => {
    const id = String(hit?.id || '');
    if (!id) return null;
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        item: hit,
        score: 0,
        exactMatched: false,
        softMatched: false,
        vectorMatched: false,
        cosine: 0,
      });
    } else {
      const cur = byId.get(id);
      cur.item = { ...cur.item, ...hit };
    }
    return byId.get(id);
  };

  for (let i = 0; i < exactAndHits.length; i += 1) {
    const entry = ensureEntry(exactAndHits[i]);
    if (!entry) continue;
    const rank = i + 1;
    entry.score += 1.05 / (RRF_K + rank) + 0.011;
    entry.exactMatched = true;
  }

  for (let i = 0; i < softOrHits.length; i += 1) {
    const entry = ensureEntry(softOrHits[i]);
    if (!entry) continue;
    const rank = i + 1;
    entry.score += 0.72 / (RRF_K + rank);
    entry.softMatched = true;
  }

  let topCosine = 0;
  for (const vh of vectorHits) {
    const c = Number(vh?.cosine);
    if (Number.isFinite(c) && c > topCosine) topCosine = c;
  }
  const floor = computeAdaptiveCosineFloor(topCosine, { minCosine, maxGapFromTop });

  const eligibleVec = vectorHits
    .filter((vh) => Number.isFinite(Number(vh?.cosine)) && Number(vh.cosine) >= floor)
    .sort((a, b) => Number(b.cosine) - Number(a.cosine) || String(a.id || '').localeCompare(String(b.id || '')));

  for (let i = 0; i < eligibleVec.length; i += 1) {
    const vh = eligibleVec[i];
    const entry = ensureEntry(vh);
    if (!entry) continue;
    const rank = i + 1;
    const cos = Number(vh.cosine);
    const strongBonus = cos >= minCosine + 0.15 ? 0.0085 : 0;
    entry.score += 1.10 / (RRF_K + rank) + strongBonus + Math.max(0, cos - minCosine) * 0.055;
    entry.vectorMatched = true;
    entry.cosine = cos;
  }

  const ranked = [];
  for (const entry of byId.values()) {
    const hasFts = entry.exactMatched || entry.softMatched;
    if (hasFts && entry.vectorMatched) entry.score += 0.008;
    if (entry.exactMatched && entry.softMatched) entry.score += 0.0025;

    const meta = entry.item;
    if (nowMs > 0 && Number.isFinite(Number(meta.updatedAtMs)) && Number(meta.updatedAtMs) > 0) {
      const ageDays = Math.max(0, (nowMs - Number(meta.updatedAtMs)) / DAY_MS);
      entry.score += 0.003 * Math.exp(-ageDays / 60);
    }
    if (meta.workspaceMatch === true) entry.score += 0.004;
    const degree = Number(meta.graphDegree || 0);
    if (Number.isFinite(degree) && degree > 0) {
      entry.score += 0.002 * Math.min(1, degree / 5);
    }
    if (meta.currentChat === true) entry.score += 0.003;

    ranked.push({
      ...meta,
      id: entry.id,
      score: Number(entry.score.toFixed(6)),
      exactMatched: entry.exactMatched,
      softMatched: entry.softMatched,
      vectorMatched: entry.vectorMatched,
      cosine: entry.cosine,
    });
  }

  ranked.sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));

  const cap = Math.max(1, Math.trunc(Number(limit) || 10));
  const items = [];
  const convCounts = new Map();
  for (const r of ranked) {
    const convId = r.conversationId ? String(r.conversationId) : '';
    if (scope !== 'current' && maxPerConversation > 0 && convId) {
      const used = convCounts.get(convId) || 0;
      if (used >= maxPerConversation) continue;
      convCounts.set(convId, used + 1);
    }
    items.push(r);
    if (items.length >= cap) break;
  }

  return { floor, topCosine, items };
}

function buildRecordTokens(rec) {
  const tags = Array.isArray(rec?.tags) ? rec.tags.join(' ') : '';
  const entities = Array.isArray(rec?.entities)
    ? rec.entities.map((e) => `${e?.id || ''} ${e?.label || ''}`).join(' ')
    : '';
  const text = `${rec?.id || ''} ${rec?.title || ''} ${rec?.summary || ''} ${rec?.body || ''} ${tags} ${entities}`;
  const rawTokens = tokenizeProtected(text);
  const stems = new Set();
  for (const t of rawTokens) {
    stems.add(t);
    const s = safeStemToken(t);
    if (s) stems.add(s);
  }
  return { rawLower: foldRu(text), stems };
}

/**
 * Rank catalog records using prompt decomposition, safe RU/EN stemming, and hybrid RRF.
 */
export function hybridRankCatalogRecords(
  records = [],
  queryText = '',
  {
    limit = 10,
    nowMs = 0,
    scope = 'all',
    queryVector = null,
    minCosine = 0.25,
    maxGapFromTop = 0.14,
  } = {},
) {
  const clauses = decomposeLongPrompt(queryText);
  const termSet = new Set();
  for (const clause of clauses) {
    for (const tok of tokenizeProtected(clause)) {
      const s = safeStemToken(tok);
      if (s) termSet.add(s);
    }
  }
  const queryStems = [...termSet];

  const exactAndHits = [];
  const softOrHits = [];
  const vectorHits = [];

  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || !rec.id) continue;
    const base = {
      ...rec,
      id: String(rec.id),
      blockType: rec.blockType || rec.kind || 'prose',
      graphDegree: Array.isArray(rec.relations) ? rec.relations.length : Number(rec.graphDegree || 0),
    };

    if (queryStems.length === 0) {
      softOrHits.push({ ...base, matchedTerms: 0 });
    } else {
      const { rawLower, stems } = buildRecordTokens(rec);
      let matchedTerms = 0;
      for (const qs of queryStems) {
        if (stems.has(qs) || rawLower.includes(qs)) matchedTerms += 1;
      }
      if (matchedTerms === queryStems.length) {
        exactAndHits.push({ ...base, matchedTerms });
      }
      if (matchedTerms > 0) {
        softOrHits.push({ ...base, matchedTerms });
      }
    }

    if (queryVector && rec.vectorInt16) {
      const cosine = cosineSimilarityInt16(queryVector, rec.vectorInt16);
      if (cosine > 0) vectorHits.push({ ...base, cosine });
    }
  }

  exactAndHits.sort((a, b) => (b.matchedTerms - a.matchedTerms) || a.id.localeCompare(b.id));
  softOrHits.sort((a, b) => (b.matchedTerms - a.matchedTerms) || a.id.localeCompare(b.id));

  const fused = fuseHybridRrf({
    exactAndHits,
    softOrHits,
    vectorHits,
    minCosine,
    maxGapFromTop,
    scope,
    nowMs,
    limit,
  });

  return {
    ...fused,
    clauses,
    queryStems,
  };
}

/**
 * Round-robin block-type quoting so verbose tool outputs never starve prose/decisions.
 */
export function quotaRoundRobinByBlockType(
  items = [],
  {
    limit = 10,
    shareByType = { prose: 0.5, code: 0.25, tool_use: 0.15, tool_result: 0.10 },
    defaultType = 'prose',
  } = {},
) {
  const cap = Math.max(0, Math.trunc(Number(limit) || 0));
  if (cap === 0 || !Array.isArray(items) || items.length === 0) return [];

  const knownTypes = Object.keys(shareByType);
  const buckets = new Map();
  for (const t of knownTypes) buckets.set(t, []);

  for (const item of items) {
    const rawType = String(item?.blockType || item?.type || defaultType);
    const bucketKey = buckets.has(rawType) ? rawType : (buckets.has(defaultType) ? defaultType : knownTypes[0]);
    if (!bucketKey) continue;
    buckets.get(bucketKey).push(item);
  }

  const picked = [];
  const usedIdx = new Map(knownTypes.map((t) => [t, 0]));

  // Phase 1: weighted minimum quota per type
  for (const t of knownTypes) {
    if (picked.length >= cap) break;
    const share = Math.max(0, Number(shareByType[t] || 0));
    const quota = Math.min(buckets.get(t).length, Math.max(0, Math.floor(cap * share)));
    for (let i = 0; i < quota && picked.length < cap; i += 1) {
      picked.push(buckets.get(t)[i]);
      usedIdx.set(t, i + 1);
    }
  }

  // Phase 2: round-robin redistribution of remaining slots
  let progressed = true;
  while (picked.length < cap && progressed) {
    progressed = false;
    for (const t of knownTypes) {
      if (picked.length >= cap) break;
      const list = buckets.get(t);
      const idx = usedIdx.get(t) || 0;
      if (idx < list.length) {
        picked.push(list[idx]);
        usedIdx.set(t, idx + 1);
        progressed = true;
      }
    }
  }

  return picked;
}

/**
 * Compact oneline scan formatter with Resume/Done cursor and Crowded flag.
 */
export function formatOnelineScan(
  items = [],
  { cursor = 0, limit = 20, maxLineChars = 140 } = {},
) {
  const list = Array.isArray(items) ? items : [];
  const start = Math.max(0, Math.trunc(Number(cursor) || 0));
  const pageSize = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 20)));
  const maxLen = Math.max(40, Math.trunc(Number(maxLineChars) || 140));
  const slice = list.slice(start, start + pageSize);
  const nextCursor = start + slice.length;
  const hasMore = nextCursor < list.length;

  const lines = slice.map((item) => {
    const id = String(item?.id || 'item');
    const src = item?.source ? `[${item.source}] ` : '';
    const title = String(item?.title || item?.summary || '').replace(/\s+/g, ' ').trim();
    const score = Number.isFinite(Number(item?.score)) ? ` (${Number(item.score).toFixed(3)})` : '';
    const line = `${id}: ${src}${title}${score}`.trim();
    return line.length > maxLen ? `${line.slice(0, maxLen - 1)}…` : line;
  });

  return {
    lines,
    total: list.length,
    cursor: start,
    nextCursor: hasMore ? nextCursor : null,
    status: hasMore ? 'Resume' : 'Done',
    crowded: list.length > pageSize * 3,
  };
}
