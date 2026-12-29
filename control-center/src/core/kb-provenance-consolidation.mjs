import crypto from 'node:crypto';

/**
 * Pure L1a provenance receipts, reversible sleep consolidation, pros/cons-safe
 * topic reconciliation, Zero-LLM memory policy, compact evidence rescue,
 * idle-first engine ordering, and append-only death-condition reconciliation.
 * Clean-room implementation for Wave 2 (T-587: DF-MEM-09, DF-MEM-11, IMP-0228/0229/0230/0215).
 */

export const NON_INVALIDATING_OUTCOMES = Object.freeze(new Set([
  'timeout', 'blocked', 'error', 'skipped', 'unavailable',
]));

const MEMORY_TIER_ORDER = Object.freeze({
  lite: 0,
  standard: 1,
  pro: 2,
  max: 3,
});

const MEMORY_CLASS_RULES = Object.freeze([
  { kind: 'rule', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:always|never|must|mandatory|forbidden|strictly|invariant|всегда|никогда|обязательн\p{L}*|запрещен\p{L}*|нельзя|инвариант|правил\p{L}*)(?=$|[^\p{L}\p{N}_])/iu },
  { kind: 'correction', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:correction|corrected|instead of|actually|исправлен\p{L}*|вместо|на самом деле|ошибк\p{L}* в|правильнее)(?=$|[^\p{L}\p{N}_])/iu },
  { kind: 'decision', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:decided|decision|approved|chosen|we chose|architecture decision|решили|решение|выбрали|утвердили|приняли|договорились)(?=$|[^\p{L}\p{N}_])/iu },
  { kind: 'exception', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:exception|unless|except|override|workaround|исключен\p{L}*|кроме|если только|обход\p{L}*)(?=$|[^\p{L}\p{N}_])/iu },
  { kind: 'pending', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:pending|blocked on|awaiting|waiting for|deferred|ожида\p{L}*|в ожидании|отложен\p{L}*|заблокирован\p{L}*)(?=$|[^\p{L}\p{N}_])/iu },
  { kind: 'todo', protected: true, re: /(?:^|[^\p{L}\p{N}_])(?:todo|fixme|next step|follow-up|action item|сделать|нужно сделать|следующий шаг|задач\p{L}*|план)(?=$|[^\p{L}\p{N}_])/iu },
]);

const RESCUE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was',
  'для', 'или', 'при', 'без', 'что', 'это', 'как', 'так', 'все', 'под', 'над',
]);

const VERSION_KEY_RE = /\b(?:v\d+(?:\.\d+)?|wave\s*\d+|phase\s*\d+|T-\d{2,5})\b/gi;
const NUMERIC_ANCHOR_RE = /\b(?:T-\d{2,5}|v\d+(?:\.\d+)*|\d+(?:\.\d+)?(?:px|ms|mb|kb|gb|%|s|d|h)?)\b/gi;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function normWords(text) {
  const out = new Set();
  for (const tok of String(text || '').toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}_.-]+/u)) {
    if (tok.length >= 2 && !RESCUE_STOPWORDS.has(tok)) out.add(tok);
  }
  return out;
}

/**
 * Hash a single turn pointer `[role, text]` using SHA-256 without retaining raw prose.
 */
export function hashTurnPointer(role, text) {
  return sha256Hex(JSON.stringify([String(role || ''), String(text || '')]));
}

/**
 * Create a strictly pointer-only provenance receipt (zero raw text, paths, or URLs).
 */
export function createPointerReceipt({
  sourceId = '',
  startTurn = 0,
  endTurn = 0,
  startRole = '',
  startText = '',
  endRole = '',
  endText = '',
  charStart = 0,
  charEnd = 0,
  createdAtIso = '',
} = {}) {
  const safeStart = Math.max(0, Math.trunc(Number(startTurn) || 0));
  const safeEnd = Math.max(safeStart, Math.trunc(Number(endTurn) || 0));
  const safeCharStart = Math.max(0, Math.trunc(Number(charStart) || 0));
  const safeCharEnd = Math.max(safeCharStart, Math.trunc(Number(charEnd) || 0));
  const safeSourceId = String(sourceId || '').replace(/[^a-zA-Z0-9:._-]/g, '-').slice(0, 120);

  return {
    schemaVersion: 1,
    sourceId: safeSourceId,
    span: {
      startTurn: safeStart,
      endTurn: safeEnd,
      charStart: safeCharStart,
      charEnd: safeCharEnd,
    },
    startHash: hashTurnPointer(startRole, startText),
    endHash: hashTurnPointer(endRole, endText),
    createdAtIso: String(createdAtIso || ''),
  };
}

/**
 * Verify a pointer-only receipt against source turns and return safe +/-1 context window indices.
 */
export function verifyPointerReceipt(receipt, turns = []) {
  if (!receipt || typeof receipt !== 'object' || !receipt.span) {
    return { ok: false, reason: 'INVALID_RECEIPT' };
  }
  if (!Array.isArray(turns) || turns.length === 0) {
    return { ok: false, reason: 'TURNS_EMPTY' };
  }
  const startTurn = Math.trunc(Number(receipt.span.startTurn));
  const endTurn = Math.trunc(Number(receipt.span.endTurn));
  if (!Number.isInteger(startTurn) || !Number.isInteger(endTurn) || startTurn < 0 || endTurn < startTurn || endTurn >= turns.length) {
    return { ok: false, reason: 'SPAN_OUT_OF_BOUNDS' };
  }
  const first = turns[startTurn];
  const last = turns[endTurn];
  if (!first || !last) return { ok: false, reason: 'TURN_MISSING' };

  const actualStartHash = hashTurnPointer(first.role, first.text);
  const actualEndHash = hashTurnPointer(last.role, last.text);
  if (actualStartHash !== receipt.startHash) {
    return { ok: false, reason: 'START_HASH_MISMATCH' };
  }
  if (actualEndHash !== receipt.endHash) {
    return { ok: false, reason: 'END_HASH_MISMATCH' };
  }

  const winStart = Math.max(0, startTurn - 1);
  const winEnd = Math.min(turns.length - 1, endTurn + 1);
  const windowIndices = [];
  for (let i = winStart; i <= winEnd; i += 1) windowIndices.push(i);

  return { ok: true, windowIndices };
}

/**
 * Group tasks with disjoint topicKey/targetIds into parallel batches while preserving
 * deterministic commitOrder and expectedVersion for ordered writer-lock commit.
 */
export function packIndependentBatches(tasks = []) {
  const indexed = (Array.isArray(tasks) ? tasks : []).map((task, idx) => ({
    ...task,
    commitOrder: Number.isInteger(task?.commitOrder) ? task.commitOrder : idx,
    expectedVersion: task?.expectedVersion ?? null,
    _keys: new Set([
      ...(task?.topicKey ? [`topic:${String(task.topicKey)}`] : []),
      ...(Array.isArray(task?.targetIds) ? task.targetIds.map((id) => `id:${String(id)}`) : []),
    ]),
  }));

  const batches = [];
  for (const item of indexed) {
    let placed = false;
    for (const batch of batches) {
      let conflict = false;
      for (const k of item._keys) {
        if (batch.keys.has(k)) {
          conflict = true;
          break;
        }
      }
      if (!conflict) {
        batch.items.push(item);
        for (const k of item._keys) batch.keys.add(k);
        placed = true;
        break;
      }
    }
    if (!placed) {
      batches.push({ keys: new Set(item._keys), items: [item] });
    }
  }

  return batches.map((b, batchIndex) => ({
    batchIndex,
    items: b.items.map(({ _keys, ...rest }) => rest),
  }));
}

/**
 * Trigger sleep consolidation once enough records have changed since the last tidy pass.
 */
export function shouldTriggerSleepConsolidation({ changedSinceTidy = 0, threshold = 15 } = {}) {
  const changed = Math.max(0, Number(changedSinceTidy) || 0);
  const limit = Math.max(1, Number(threshold) || 15);
  return changed >= limit;
}

/**
 * Combine two decisions without leaking a superseded choice's pros/cons onto the new choice.
 */
export function combineDecisionSafe(prevDecision, nextDecision) {
  if (!prevDecision || typeof prevDecision !== 'object') {
    return nextDecision && typeof nextDecision === 'object' ? { ...nextDecision } : null;
  }
  if (!nextDecision || typeof nextDecision !== 'object') {
    return { ...prevDecision };
  }
  const prevChoice = String(prevDecision.choice || prevDecision.selected || '').trim();
  const nextChoice = String(nextDecision.choice || nextDecision.selected || '').trim();
  const sameChoice = Boolean(prevChoice && nextChoice && prevChoice.toLowerCase() === nextChoice.toLowerCase());

  if (sameChoice) {
    const pros = [...new Set([...(prevDecision.pros || []), ...(nextDecision.pros || [])])];
    const cons = [...new Set([...(prevDecision.cons || []), ...(nextDecision.cons || [])])];
    return {
      ...prevDecision,
      ...nextDecision,
      pros,
      cons,
      supersededChoices: Array.isArray(prevDecision.supersededChoices) ? [...prevDecision.supersededChoices] : [],
    };
  }

  const priorSuperseded = Array.isArray(prevDecision.supersededChoices) ? [...prevDecision.supersededChoices] : [];
  if (prevChoice || (prevDecision.pros?.length) || (prevDecision.cons?.length)) {
    priorSuperseded.push({
      choice: prevChoice,
      pros: Array.isArray(prevDecision.pros) ? [...prevDecision.pros] : [],
      cons: Array.isArray(prevDecision.cons) ? [...prevDecision.cons] : [],
    });
  }

  return {
    ...nextDecision,
    pros: Array.isArray(nextDecision.pros) ? [...nextDecision.pros] : [],
    cons: Array.isArray(nextDecision.cons) ? [...nextDecision.cons] : [],
    supersededChoices: priorSuperseded,
  };
}

/**
 * Bucket staged items by numeric version/phase keys so incompatible versions do not collide.
 */
export function reconcileStagedByVersionKey(stagedItems = []) {
  const buckets = new Map();
  for (const item of Array.isArray(stagedItems) ? stagedItems : []) {
    if (!item || typeof item !== 'object') continue;
    const text = `${item.title || ''} ${Array.isArray(item.tags) ? item.tags.join(' ') : ''}`;
    const matches = [...new Set((text.match(VERSION_KEY_RE) || []).map((m) => m.toLowerCase().replace(/\s+/g, '-')))].sort();
    const key = matches.length > 0 ? matches.join('|') : 'unversioned';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  const out = {};
  for (const k of [...buckets.keys()].sort()) out[k] = buckets.get(k);
  return out;
}

/**
 * Plan a bounded, sliding-cursor sleep consolidation run over version-keyed topic buckets.
 */
export function planSleepConsolidation({
  records = [],
  auditedTopics = [],
  maxTopicsPerRun = 10,
  runId = 'sleep-1',
} = {}) {
  const list = Array.isArray(records) ? records.filter((r) => r && r.id) : [];
  const topicMap = new Map();
  for (const r of list) {
    const versionKey = Object.keys(reconcileStagedByVersionKey([r]))[0] || 'unversioned';
    const topic = `${String(r.kind || 'note')}:${versionKey}`;
    if (!topicMap.has(topic)) topicMap.set(topic, []);
    topicMap.get(topic).push(r);
  }

  const allTopics = [...topicMap.keys()].sort();
  const seenSet = new Set(Array.isArray(auditedTopics) ? auditedTopics : []);
  let candidates = allTopics.filter((t) => !seenSet.has(t));
  let wrapped = false;
  if (candidates.length === 0 && allTopics.length > 0) {
    candidates = allTopics;
    seenSet.clear();
    wrapped = true;
  }

  const limit = Math.max(1, Math.trunc(Number(maxTopicsPerRun) || 10));
  const selectedTopics = candidates.slice(0, limit);
  const nextAuditedTopics = [...new Set([...seenSet, ...selectedTopics])].sort();

  const operations = [];
  for (const topic of selectedTopics) {
    const group = topicMap.get(topic) || [];
    const byNormTitle = new Map();
    for (const r of group) {
      const nt = String(r.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (!nt) continue;
      if (!byNormTitle.has(nt)) byNormTitle.set(nt, []);
      byNormTitle.get(nt).push(r);
    }
    for (const dupes of byNormTitle.values()) {
      if (dupes.length < 2) continue;
      dupes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const keep = dupes[0];
      for (let i = 1; i < dupes.length; i += 1) {
        const drop = dupes[i];
        operations.push({
          type: 'supersede',
          topic,
          keepId: keep.id,
          targetId: drop.id,
          mergedDecision: (keep.decision || drop.decision)
            ? combineDecisionSafe(drop.decision, keep.decision)
            : undefined,
        });
      }
    }
  }

  const safeRunId = String(runId || 'sleep-1').replace(/[^a-zA-Z0-9._-]/g, '-');
  return {
    runId: safeRunId,
    revisionPrefix: `sleep:${safeRunId}:`,
    operations,
    selectedTopics,
    nextAuditedTopics,
    wrapped,
    summary: {
      totalTopics: allTopics.length,
      auditedNow: selectedTopics.length,
      operationsCount: operations.length,
    },
  };
}

/**
 * Apply a sleep consolidation plan non-destructively and record lossless before-snapshots.
 */
export function applySleepConsolidation(records = [], plan, { nowIso = '' } = {}) {
  const nextRecords = (Array.isArray(records) ? records : []).map((r) => ({ ...r }));
  const byId = new Map(nextRecords.map((r, i) => [String(r.id), i]));
  const revisions = [];
  const ops = Array.isArray(plan?.operations) ? plan.operations : [];
  const prefix = plan?.revisionPrefix || `sleep:${plan?.runId || 'sleep-1'}:`;

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op.type !== 'supersede') continue;
    const tIdx = byId.get(String(op.targetId));
    const kIdx = byId.get(String(op.keepId));
    if (tIdx === undefined || kIdx === undefined) continue;

    const beforeTarget = { ...nextRecords[tIdx] };
    revisions.push({
      key: `${prefix}${i}:target`,
      runId: plan.runId,
      recordId: beforeTarget.id,
      before: beforeTarget,
      appliedAtIso: String(nowIso || ''),
    });

    nextRecords[tIdx] = {
      ...nextRecords[tIdx],
      status: 'superseded',
      supersededBy: op.keepId,
      updatedAt: nowIso || nextRecords[tIdx].updatedAt || '',
    };

    if (op.mergedDecision !== undefined) {
      const beforeKeep = { ...nextRecords[kIdx] };
      revisions.push({
        key: `${prefix}${i}:keep`,
        runId: plan.runId,
        recordId: beforeKeep.id,
        before: beforeKeep,
        appliedAtIso: String(nowIso || ''),
      });
      nextRecords[kIdx] = {
        ...nextRecords[kIdx],
        decision: op.mergedDecision,
        updatedAt: nowIso || nextRecords[kIdx].updatedAt || '',
      };
    }
  }

  return { records: nextRecords, revisions };
}

/**
 * Fully reverse a sleep consolidation run using its `sleep:<runId>:` revision snapshots.
 */
export function undoSleepConsolidation(records = [], revisions = [], runId = '') {
  const prefix = `sleep:${String(runId || '')}:`;
  const restored = (Array.isArray(records) ? records : []).map((r) => ({ ...r }));
  const byId = new Map(restored.map((r, i) => [String(r.id), i]));
  const matching = (Array.isArray(revisions) ? revisions : [])
    .filter((rev) => String(rev?.key || '').startsWith(prefix))
    .reverse();

  let restoredCount = 0;
  for (const rev of matching) {
    const idx = byId.get(String(rev.recordId));
    if (idx !== undefined && rev.before) {
      restored[idx] = { ...rev.before };
      restoredCount += 1;
    }
  }

  const remainingRevisions = (Array.isArray(revisions) ? revisions : [])
    .filter((rev) => !String(rev?.key || '').startsWith(prefix));

  return { records: restored, remainingRevisions, restoredCount };
}

/**
 * Deterministic Zero-LLM sentence classifier protecting rules, decisions, exceptions,
 * corrections, pending items, and todos from silent compaction loss.
 */
export function classifyMemorySentenceZeroLlm(text) {
  const raw = String(text || '').trim();
  if (!raw) return { kind: 'note', protected: false };
  for (const rule of MEMORY_CLASS_RULES) {
    if (rule.re.test(raw)) {
      return { kind: rule.kind, protected: rule.protected };
    }
  }
  return { kind: 'note', protected: false };
}

/**
 * Extract numeric, version, and unit anchors that must survive compaction verbatim.
 */
export function extractNumericAnchors(text) {
  const matches = String(text || '').match(NUMERIC_ANCHOR_RE) || [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

/**
 * Verify protected source clauses survived compaction (>= minOverlap token overlap + numeric anchors).
 */
export function rescueCompactCoverage(sourceClauses = [], compactedText = '', { minOverlap = 0.6 } = {}) {
  const compLower = String(compactedText || '').toLowerCase();
  const compWords = normWords(compactedText);
  const compAnchors = new Set(extractNumericAnchors(compactedText));

  const missingProtected = [];
  const rescuedExcerpts = [];
  let protectedTotal = 0;
  let coveredCount = 0;

  for (const clause of Array.isArray(sourceClauses) ? sourceClauses : []) {
    const text = String(clause || '').trim();
    if (!text) continue;
    const cls = classifyMemorySentenceZeroLlm(text);
    if (!cls.protected) continue;
    protectedTotal += 1;

    const cWords = normWords(text);
    let shared = 0;
    for (const w of cWords) {
      if (compWords.has(w) || compLower.includes(w)) shared += 1;
    }
    const overlap = cWords.size > 0 ? shared / cWords.size : 1;
    const anchors = extractNumericAnchors(text);
    const missingAnchors = anchors.filter((a) => !compAnchors.has(a));

    if (overlap >= minOverlap && missingAnchors.length === 0) {
      coveredCount += 1;
    } else {
      missingProtected.push({
        kind: cls.kind,
        text,
        overlap: Number(overlap.toFixed(3)),
        missingAnchors,
      });
      rescuedExcerpts.push(`[${cls.kind}] ${text}`);
    }
  }

  const coveragePct = protectedTotal === 0 ? 100 : Math.round((coveredCount * 1000) / protectedTotal) / 10;
  return {
    coveragePct,
    protectedTotal,
    coveredCount,
    missingProtected,
    rescuedExcerpts,
  };
}

/**
 * Idle-first CLI worker ordering balancing load and respecting open circuits/cooldowns.
 */
export function orderAvailableEnginesIdleFirst(engines = []) {
  return [...(Array.isArray(engines) ? engines : [])].sort((a, b) => {
    const aOpen = a?.circuitOpen ? 1 : 0;
    const bOpen = b?.circuitOpen ? 1 : 0;
    if (aOpen !== bOpen) return aOpen - bOpen;
    const aJobs = Number(a?.activeJobs || 0);
    const bJobs = Number(b?.activeJobs || 0);
    if (aJobs !== bJobs) return aJobs - bJobs;
    const aCool = Number(a?.cooldownRemainingMs || 0);
    const bCool = Number(b?.cooldownRemainingMs || 0);
    if (aCool !== bCool) return aCool - bCool;
    const aLat = Number(a?.avgLatencyMs || 0);
    const bLat = Number(b?.avgLatencyMs || 0);
    if (aLat !== bLat) return aLat - bLat;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

/**
 * Select memory model tier without ever downgrading below the owner's configured tier.
 */
export function selectMemoryModel({ ownerTier = 'standard', requestedTier = 'standard' } = {}) {
  const ownerKey = String(ownerTier || 'standard').toLowerCase();
  const reqKey = String(requestedTier || 'standard').toLowerCase();
  const ownerRank = Object.hasOwn(MEMORY_TIER_ORDER, ownerKey) ? MEMORY_TIER_ORDER[ownerKey] : 1;
  const reqRank = Object.hasOwn(MEMORY_TIER_ORDER, reqKey) ? MEMORY_TIER_ORDER[reqKey] : 1;
  const finalRank = Math.max(ownerRank, reqRank);
  const tierName = Object.keys(MEMORY_TIER_ORDER).find((k) => MEMORY_TIER_ORDER[k] === finalRank) || 'standard';
  return {
    tier: tierName,
    downgradedPrevented: reqRank < ownerRank,
  };
}

/**
 * Compute a version-free, line-number-free stack/error signature (empty-sig guard).
 */
export function computeVersionFreeStackSig(framesOrText) {
  const raw = Array.isArray(framesOrText) ? framesOrText.join('\n') : String(framesOrText || '');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const normalized = trimmed
    .toLowerCase()
    .replace(/:\d+:\d+/g, '')
    .replace(/line\s+\d+/gi, 'line')
    .replace(/\bv?\d+\.\d+(?:\.\d+)*(?:-[a-z0-9.]+)?\b/g, '<ver>')
    .replace(/\b[0-9a-f]{7,40}\b/g, '<hex>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  return sha256Hex(normalized).slice(0, 16);
}

/**
 * Reconcile append-only death-condition verification events for a finding or instinct.
 * - `timeout`/`blocked`/`error`/`skipped`/`unavailable` NEVER invalidate.
 * - Malformed timestamps map to `_TS_MIN` (`-Infinity`) -> `live_stale`.
 * - Tie at newest timestamp between `valid` and `invalidated` -> `invalidated` (`tieInvalidated: true`).
 * - `ttlMs === 0` -> always requires re-verification.
 */
export function reconcileDeathCondition(finding, verificationEvents = [], { nowMs = 0, ttlMs = 14 * 86_400_000 } = {}) {
  const events = Array.isArray(verificationEvents) ? verificationEvents : [];
  const targetId = finding?.id ? String(finding.id) : '';
  const filtered = events.filter((e) => {
    if (!e || typeof e !== 'object') return false;
    if (targetId && e.id && String(e.id) !== targetId) return false;
    const outcome = String(e.outcome || '').toLowerCase();
    return !NON_INVALIDATING_OUTCOMES.has(outcome);
  });

  if (filtered.length === 0) {
    return {
      status: ttlMs === 0 ? 'live_stale' : 'unverified',
      needsReverify: true,
      reason: ttlMs === 0 ? 'always_reverify' : 'no_decisive_events',
      tieInvalidated: false,
      newestTsMs: null,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  let hasMalformedTs = false;
  const parsed = filtered.map((e) => {
    const ms = Date.parse(String(e.ts || e.timestamp || ''));
    if (!Number.isFinite(ms)) {
      hasMalformedTs = true;
      return { event: e, tsMs: -Infinity };
    }
    return { event: e, tsMs: ms };
  });

  if (hasMalformedTs) {
    return {
      status: 'live_stale',
      needsReverify: true,
      reason: 'malformed_timestamp',
      tieInvalidated: false,
      newestTsMs: null,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  const newestTsMs = Math.max(...parsed.map((p) => p.tsMs));
  const atNewest = parsed.filter((p) => p.tsMs === newestTsMs);
  const hasValid = atNewest.some((p) => ['valid', 'confirmed', 'alive', 'true'].includes(String(p.event.outcome || '').toLowerCase()));
  const hasInvalid = atNewest.some((p) => ['invalid', 'invalidated', 'fixed', 'gone', 'false'].includes(String(p.event.outcome || '').toLowerCase()));

  if (hasValid && hasInvalid) {
    return {
      status: 'invalidated',
      needsReverify: false,
      reason: 'tie_invalidates',
      tieInvalidated: true,
      newestTsMs,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  if (hasInvalid) {
    return {
      status: 'invalidated',
      needsReverify: false,
      reason: 'verified_invalid',
      tieInvalidated: false,
      newestTsMs,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  if (ttlMs === 0) {
    return {
      status: 'live_stale',
      needsReverify: true,
      reason: 'always_reverify',
      tieInvalidated: false,
      newestTsMs,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  if (nowMs > 0 && nowMs - newestTsMs > ttlMs) {
    return {
      status: 'live_stale',
      needsReverify: true,
      reason: 'ttl_expired',
      tieInvalidated: false,
      newestTsMs,
      ignoredNonInvalidatingCount: events.length - filtered.length,
    };
  }

  return {
    status: 'live',
    needsReverify: false,
    reason: 'within_ttl',
    tieInvalidated: false,
    newestTsMs,
    ignoredNonInvalidatingCount: events.length - filtered.length,
  };
}
