/**
 * Pure L1a Wave C Progressive Memory Recall, Compact Projection & Owner Repair (T-592).
 * Clean-room adaptations of:
 * - thedotmack/claude-mem (DF-MEM-16, DF-UI-24, AP-099): 3-step progressive search & hybrid->keyword offset reset
 * - Gentleman-Programming/engram (DF-MEM-17, DF-OBS-34, AP-100): bounded projections & retry-safe tx repair
 */

const TITLE_TERM_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const UNSEGMENTED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}]/u;
const OBSERVATION_ALLOWED_KEYS = new Set([
  'contentSessionId', 'toolName', 'toolInput', 'toolResponse', 'projectId',
  'sourceAdapter', 'agentId', 'createdAtMs', 'kind', 'title',
]);

const MAX_LIMIT = 200;
const MAX_CANDIDATE_WINDOW = 1000;
const MAX_TIMELINE_DEPTH = 50;
const MAX_FETCH_IDS = 100;
const MAX_PROJECTION_ITEMS = 200;
const MAX_RELATIONS_PER_ITEM = 50;
const MAX_PAGINATION_LIMIT = 500;
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const UTF8_ENCODER = new TextEncoder();

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function tokenizeTerms(text) {
  return [...new Set(String(text || '').normalize('NFC').toLowerCase().match(TITLE_TERM_RE) ?? [])];
}

function scoreTitleOverlap(title, queryTerms) {
  const norm = String(title || '').normalize('NFC').toLowerCase();
  const titleWords = new Set(norm.match(TITLE_TERM_RE) ?? []);
  let hits = 0;
  for (const term of queryTerms) {
    if (UNSEGMENTED_SCRIPT_RE.test(term) ? norm.includes(term) : titleWords.has(term)) {
      hits += 1;
    }
  }
  return hits;
}

/**
 * Three-step ProgressiveMemorySearch (`index -> timeline -> fetch`, DF-MEM-16).
 * Hydrates bounded candidate window before cutting to `limit`, ranks by Unicode term coverage,
 * and caps each timeline arm independently (never unbounded materialization).
 */
export function runProgressiveMemorySearch({
  rows = [],
  query = '',
  limit = 10,
  candidateWindow = 50,
  stage = 'index',
  anchorId = '',
  depthBefore = 2,
  depthAfter = 2,
  fetchIds = [],
} = {}) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object' && r.id !== undefined && r.id !== null) : [];
  const cap = clampInt(limit, 10, 1, MAX_LIMIT);
  const windowCap = Math.max(cap, clampInt(candidateWindow, 50, 1, MAX_CANDIDATE_WINDOW));

  if (stage === 'timeline') {
    const targetAnchor = String(anchorId ?? '');
    const idx = list.findIndex((r) => String(r.id) === targetAnchor);
    if (idx < 0) return { stage: 'timeline', items: [], found: false };
    const before = clampInt(depthBefore, 2, 0, MAX_TIMELINE_DEPTH);
    const after = clampInt(depthAfter, 2, 0, MAX_TIMELINE_DEPTH);
    const lo = Math.max(0, idx - before);
    const hi = Math.min(list.length, idx + after + 1);
    return {
      stage: 'timeline',
      found: true,
      anchorId: targetAnchor,
      items: list.slice(lo, hi).map((r) => ({
        id: String(r.id),
        kind: r.kind || 'observation',
        title: String(r.title ?? ''),
        createdAtMs: r.createdAtMs ?? null,
      })),
    };
  }

  if (stage === 'fetch') {
    const wantList = Array.isArray(fetchIds) ? fetchIds.slice(0, MAX_FETCH_IDS) : [];
    const want = new Set(wantList.map((x) => String(x)));
    const matched = [];
    for (const r of list) {
      if (want.has(String(r.id))) {
        matched.push(r);
        if (matched.length >= MAX_FETCH_IDS) break;
      }
    }
    return {
      stage: 'fetch',
      items: matched,
    };
  }

  const terms = tokenizeTerms(query);
  const candidates = list.slice(0, windowCap).map((row, position) => ({
    row,
    position,
    overlap: scoreTitleOverlap(row.title, terms),
  }));
  candidates.sort((a, b) => b.overlap - a.overlap || a.position - b.position);
  return {
    stage: 'index',
    candidateCount: candidates.length,
    items: candidates.slice(0, cap).map((c) => ({
      id: String(c.row.id),
      kind: c.row.kind || 'observation',
      title: String(c.row.title ?? ''),
      score: c.overlap,
      createdAtMs: c.row.createdAtMs ?? null,
    })),
  };
}

/**
 * Bounded search projection with non-fatal relation hydration while propagating cancellation (DF-MEM-17).
 */
export function buildCompactSearchProjection(results = [], relationsMap = {}, { aborted = false, relationLookupFailed = false, previewMaxChars = 200 } = {}) {
  if (aborted === true) {
    return { ok: false, aborted: true, errorCode: 'CANCELLED', items: [] };
  }
  const list = Array.isArray(results) ? results.slice(0, MAX_PROJECTION_ITEMS) : [];
  const cap = clampInt(previewMaxChars, 200, 20, 4000);
  const items = list.map((r) => {
    const row = r && typeof r === 'object' ? r : {};
    const rawPreview = String(row.preview ?? row.body ?? '');
    const truncated = rawPreview.length > cap;
    const entry = {
      id: String(row.id ?? ''),
      title: String(row.title ?? ''),
      type: String(row.type || 'note'),
      scope: String(row.scope || 'local'),
      preview: truncated ? rawPreview.slice(0, cap) : rawPreview,
      truncated,
    };
    if (row.topicKey) entry.topicKey = String(row.topicKey);
    if (!relationLookupFailed && relationsMap && Object.prototype.hasOwnProperty.call(relationsMap, entry.id)) {
      const rel = relationsMap[entry.id];
      entry.relations = Array.isArray(rel) ? rel.slice(0, MAX_RELATIONS_PER_ITEM) : rel;
    }
    return entry;
  });
  return { ok: true, aborted: false, relationsDegraded: Boolean(relationLookupFailed), items };
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Dry-run/apply transactional owner repair clearing its action plan on every attempt (DF-OBS-34, AP-100).
 * Rejects non-boolean `apply`, requires nonempty session/project/directory evidence, and requires
 * explicit principal authorization (`actorAuthorized === true`) before mutating ownership.
 */
export function planAndApplyOwnerRepair({
  mutations = [],
  sessions = {},
  projectFilter = '',
  actorAuthorized = false,
  apply = false,
} = {}) {
  if (typeof apply !== 'boolean') {
    return { ok: false, errorCode: 'INVALID_APPLY_FLAG', actions: [], applied: false, mutations: [] };
  }
  const shouldApply = apply === true;
  if (shouldApply && actorAuthorized !== true) {
    return { ok: false, errorCode: 'UNAUTHORIZED_ACTOR', actions: [], applied: false, mutations: [] };
  }
  const sessionMap = sessions && typeof sessions === 'object' && !Array.isArray(sessions) ? sessions : {};
  const filter = typeof projectFilter === 'string' ? projectFilter.trim() : '';
  const actions = [];
  const updated = [];
  for (const m of Array.isArray(mutations) ? mutations : []) {
    if (!m || typeof m !== 'object' || isNonEmptyString(m.project) || m.disposition !== 'pending') {
      updated.push(m);
      continue;
    }
    if (!isNonEmptyString(m.sessionId) || !isNonEmptyString(m.payloadProject) || !isNonEmptyString(m.directory)) {
      updated.push(m);
      continue;
    }
    const authSess = Object.prototype.hasOwnProperty.call(sessionMap, m.sessionId) ? sessionMap[m.sessionId] : null;
    if (
      !authSess
      || typeof authSess !== 'object'
      || !isNonEmptyString(authSess.project)
      || !isNonEmptyString(authSess.directory)
      || authSess.project !== m.payloadProject
      || authSess.directory !== m.directory
    ) {
      updated.push(m);
      continue;
    }
    if (filter && authSess.project !== filter) {
      updated.push(m);
      continue;
    }
    actions.push({ seq: m.seq, sessionId: m.sessionId, restoredProject: authSess.project });
    updated.push(shouldApply ? { ...m, project: authSess.project } : m);
  }
  return { ok: true, errorCode: null, applied: shouldApply, actions, mutations: updated };
}

/**
 * Strict observation event validator rejecting unknown/inherited keys (no .passthrough()),
 * non-string scope fields, cyclic/BigInt payloads, and oversized payloads (AP-099).
 */
export function validateStrictObservationEvent(payload, { maxBytes = 65536 } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reasonCode: 'INVALID_PAYLOAD' };
  }
  const limitBytes = clampInt(maxBytes, 65536, 1, MAX_PAYLOAD_BYTES);
  const ownKeys = Object.keys(payload);
  const unknown = ownKeys.filter((k) => !OBSERVATION_ALLOWED_KEYS.has(k));
  if (unknown.length > 0) {
    return { ok: false, reasonCode: 'UNKNOWN_PROPERTIES', unknown };
  }
  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(payload, key);
  if (
    !hasOwn('contentSessionId')
    || !hasOwn('projectId')
    || !isNonEmptyString(payload.contentSessionId)
    || !isNonEmptyString(payload.projectId)
  ) {
    return { ok: false, reasonCode: 'SCOPE_FIELDS_REQUIRED' };
  }
  if (hasOwn('sourceAdapter') && payload.sourceAdapter !== undefined) {
    if (!isNonEmptyString(payload.sourceAdapter) || payload.sourceAdapter.trim().length > 64) {
      return { ok: false, reasonCode: 'INVALID_SOURCE_ADAPTER' };
    }
  }
  for (const field of ['toolName', 'agentId', 'kind', 'title']) {
    if (hasOwn(field) && payload[field] !== undefined && typeof payload[field] !== 'string') {
      return { ok: false, reasonCode: 'INVALID_FIELD_TYPE', field };
    }
  }
  if (hasOwn('createdAtMs') && payload.createdAtMs !== undefined && !Number.isFinite(payload.createdAtMs)) {
    return { ok: false, reasonCode: 'INVALID_FIELD_TYPE', field: 'createdAtMs' };
  }
  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return { ok: false, reasonCode: 'UNSERIALIZABLE_PAYLOAD' };
  }
  const bytes = UTF8_ENCODER.encode(serialized).byteLength;
  if (bytes > limitBytes) {
    return { ok: false, reasonCode: 'PAYLOAD_TOO_LARGE', bytes, maxBytes: limitBytes };
  }
  return { ok: true, reasonCode: null, bytes };
}

/**
 * Hybrid-to-keyword pagination reducer resetting offset=0, expanding limit safely on fallback,
 * and re-scheduling pending refreshes on RESOLVE so mutations are never silently dropped (DF-UI-24).
 */
export function reduceHybridSearchPaginationState(state = {}, event = {}) {
  const cur = {
    phase: state.phase || 'idle',
    busy: Boolean(state.busy),
    keywordOnly: Boolean(state.keywordOnly),
    offset: clampInt(state.offset, 0, 0, 100000),
    limit: clampInt(state.limit, 20, 1, MAX_PAGINATION_LIMIT),
    refreshPending: Boolean(state.refreshPending),
    items: Array.isArray(state.items) ? state.items : [],
  };
  switch (event?.type) {
    case 'MUTATION':
      return cur.busy ? { ...cur, refreshPending: true } : { ...cur, phase: 'loading', offset: 0 };
    case 'START':
      return {
        ...cur,
        phase: 'loading',
        busy: true,
        offset: clampInt(event.offset ?? cur.offset, cur.offset, 0, 100000),
      };
    case 'HYBRID_UNAVAILABLE': {
      const nextLimit = cur.offset > 0
        ? Math.min(MAX_PAGINATION_LIMIT, cur.offset + cur.limit)
        : cur.limit;
      return { ...cur, keywordOnly: true, offset: 0, limit: nextLimit, phase: 'loading', busy: true };
    }
    case 'RESOLVE': {
      const nextItems = Array.isArray(event.items) ? event.items : cur.items;
      if (cur.refreshPending) {
        return {
          ...cur,
          phase: 'loading',
          busy: true,
          offset: 0,
          items: nextItems,
          refreshPending: false,
        };
      }
      return {
        ...cur,
        phase: 'ready',
        busy: false,
        items: nextItems,
        refreshPending: false,
      };
    }
    case 'ERROR':
      return { ...cur, phase: 'error', busy: false };
    default:
      return cur;
  }
}
