/**
 * Pure L1a Wave A Economy, Multi-Signal Router & Secret-Safe Task Cache helpers (T-590).
 * Clean-room adaptations of:
 * - maximhq/bifrost (DF-TOK-14, DF-SEC-70, AP-095): length-framed SHA-256 keys & CoW prompt-cache breakpoints
 * - vllm-project/semantic-router (DF-TOK-15, AP-096): pre-computed multi-signal routing & 429 overload guard
 * - titon/moon (DF-REL-36, DF-REL-37, AP-107): secret-safe content-addressed task fingerprint & tri-mode deps
 */
import crypto from 'node:crypto';

export const MAX_CACHE_BREAKPOINTS = 4;

/**
 * Derive a versioned, length-framed SHA-256 cache key (BigEndian uint64 length prefixes).
 * Eliminates delimiter collisions such as ("a|b", "c") vs ("a", "b|c").
 */
export function deriveLengthFramedCacheKey(version, fields = []) {
  const ver = String(version ?? '');
  const list = Array.isArray(fields) ? fields : [];
  const chunks = [];
  const writeFramed = (str) => {
    const buf = Buffer.from(String(str ?? ''), 'utf8');
    const lenBuf = Buffer.alloc(8);
    lenBuf.writeBigUInt64BE(BigInt(buf.length), 0);
    chunks.push(lenBuf, buf);
  };
  writeFramed(ver);
  for (const item of list) {
    writeFramed(item);
  }
  return crypto.createHash('sha256').update(Buffer.concat(chunks)).digest('hex');
}

function messageHasCacheMarker(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.cache_control || msg.cacheControl) return true;
  const content = msg.content;
  if (Array.isArray(content)) {
    return content.some((b) => b && typeof b === 'object' && (b.cache_control || b.cacheControl));
  }
  return false;
}

function deepCloneMessageForCache(msg) {
  const copy = { ...msg };
  if (Array.isArray(msg.content)) {
    copy.content = msg.content.map((block) => (block && typeof block === 'object' ? { ...block } : block));
  }
  return copy;
}

/**
 * Two-gate, copy-on-write prompt-cache breakpoint injector (max 4 markers).
 * - Gate 1: operator opt-in (`config.autoInject` or explicit `config.injectionIndices`).
 * - Gate 2: model capability (`supportsCaching === true`).
 * - Header override cannot manufacture opt-in when `config` is absent.
 * - Client-supplied markers are left untouched.
 * - Marked messages are cloned copy-on-write so fallback chains never mutate shared payloads.
 */
export function injectPromptCacheBreakpoints({
  config = null,
  provider = '',
  model = '',
  messages = [],
  skipIndex = -1,
  supportsCaching = false,
  headerAutoInjectOverride = null,
} = {}) {
  const list = Array.isArray(messages) ? messages : [];
  if (!config || typeof config !== 'object' || list.length === 0) {
    return { messages: list, injectedCount: 0, skippedReason: 'no_config' };
  }
  const hasExplicitPoints = Array.isArray(config.injectionIndices) && config.injectionIndices.length > 0;
  // Per-request header can only disable or toggle an already-opted-in provider config;
  // it must never manufacture operator consent when autoInject is false and no injectionIndices are set.
  const operatorOptedIn = Boolean(config.autoInject) || hasExplicitPoints;
  if (!operatorOptedIn) {
    return { messages: list, injectedCount: 0, skippedReason: 'opt_in_disabled' };
  }
  const effectiveAutoInject = typeof headerAutoInjectOverride === 'boolean'
    ? headerAutoInjectOverride
    : Boolean(config.autoInject);

  if (!effectiveAutoInject && !hasExplicitPoints) {
    return { messages: list, injectedCount: 0, skippedReason: 'opt_in_disabled' };
  }
  if (supportsCaching !== true) {
    return { messages: list, injectedCount: 0, skippedReason: 'model_capability_unsupported', provider, model };
  }
  if (list.some(messageHasCacheMarker)) {
    return { messages: list, injectedCount: 0, skippedReason: 'client_markers_present' };
  }

  const eligibleIndices = [];
  for (let i = 0; i < list.length; i += 1) {
    if (i === skipIndex) continue;
    eligibleIndices.push(i);
  }
  if (eligibleIndices.length === 0) {
    return { messages: list, injectedCount: 0, skippedReason: 'no_eligible_messages' };
  }

  let targets = [];
  if (hasExplicitPoints) {
    for (const rawIdx of config.injectionIndices) {
      const idx = Math.trunc(Number(rawIdx));
      if (idx >= 0 && idx < eligibleIndices.length) {
        const mapped = eligibleIndices.at(idx);
        if (!targets.includes(mapped)) targets.push(mapped);
      }
      if (targets.length >= MAX_CACHE_BREAKPOINTS) break;
    }
  } else {
    // Auto-inject places a single stable breakpoint on the last eligible non-skipped prefix message
    // (or up to MAX_CACHE_BREAKPOINTS if caller passes `maxAutoBreakpoints`).
    const cap = Math.max(1, Math.min(MAX_CACHE_BREAKPOINTS, Math.trunc(Number(config.maxAutoBreakpoints) || 1)));
    const step = Math.max(1, Math.floor(eligibleIndices.length / cap));
    for (let i = 0; i < eligibleIndices.length && targets.length < cap; i += step) {
      targets.push(eligibleIndices.at(i));
    }
  }

  if (targets.length === 0) {
    return { messages: list, injectedCount: 0, skippedReason: 'no_targets' };
  }

  const ttl = typeof config.ttl === 'string' && config.ttl.trim() ? config.ttl.trim() : undefined;
  const marker = ttl ? Object.freeze({ type: 'ephemeral', ttl }) : Object.freeze({ type: 'ephemeral' });
  const out = list.slice();
  const targetSet = new Set(targets);
  let injectedCount = 0;

  for (let i = 0; i < out.length; i += 1) {
    if (!targetSet.has(i)) continue;
    const cloned = deepCloneMessageForCache(out.at(i));
    if (typeof cloned.content === 'string') {
      cloned.content = [{ type: 'text', text: cloned.content, cache_control: marker }];
    } else if (Array.isArray(cloned.content) && cloned.content.length > 0) {
      const lastBlockIdx = cloned.content.length - 1;
      const lastBlock = cloned.content.at(lastBlockIdx);
      if (lastBlock && typeof lastBlock === 'object') {
        cloned.content[lastBlockIdx] = { ...lastBlock, cache_control: marker };
      } else {
        cloned.cache_control = marker;
      }
    } else {
      cloned.cache_control = marker;
    }
    out[i] = cloned;
    injectedCount += 1;
  }

  return {
    messages: out,
    injectedCount,
    skippedReason: null,
    targetIndices: targets,
  };
}

function normalizeSignalSet(arr) {
  return new Set((Array.isArray(arr) ? arr : []).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
}

/**
 * Single-pass pre-computed multi-signal router with explainable boolean decision traces.
 * Fails closed with retryable backpressure (statusCode 429) when guard runtime is overloaded.
 */
export function evaluateMultiSignalRoute({
  signals = {},
  decisions = [],
  strategy = 'priority',
  trace = false,
  guardOverloaded = false,
} = {}) {
  if (guardOverloaded === true) {
    return {
      ok: false,
      statusCode: 429,
      retryable: true,
      reasonCode: 'GUARD_RUNTIME_OVERLOADED',
      selected: null,
      decisionTraces: [],
    };
  }

  const list = Array.isArray(decisions) ? decisions : [];
  if (list.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      retryable: false,
      reasonCode: 'NO_DECISIONS_CONFIGURED',
      selected: null,
      decisionTraces: [],
    };
  }

  const signalBuckets = {
    domain: normalizeSignalSet(signals.domains),
    keyword: normalizeSignalSet(signals.keywords),
    complexity: normalizeSignalSet(signals.complexity),
    modality: normalizeSignalSet(signals.modalities),
    safety: normalizeSignalSet(signals.safety),
  };

  const decisionTraces = [];
  const matched = [];

  for (const dec of list) {
    if (!dec || typeof dec !== 'object') continue;
    const name = String(dec.name || 'unnamed');
    const priority = Number.isFinite(Number(dec.priority)) ? Number(dec.priority) : 0;
    const rules = Array.isArray(dec.rules) ? dec.rules : [];
    const ruleChecks = [];
    let allMatched = rules.length > 0;
    let hits = 0;

    for (const rule of rules) {
      const type = String(rule?.type || '').toLowerCase();
      const value = String(rule?.value || '').trim().toLowerCase();
      const bucket = Object.prototype.hasOwnProperty.call(signalBuckets, type) ? signalBuckets[type] : null;
      const isHit = Boolean(bucket && value && bucket.has(value));
      if (isHit) hits += 1;
      else allMatched = false;
      if (trace) ruleChecks.push({ type, value, matched: isHit });
    }

    const op = String(dec.operator || 'AND').toUpperCase();
    const isMatch = op === 'OR' ? hits > 0 : allMatched;
    const confidence = rules.length > 0 ? Number((hits / rules.length).toFixed(4)) : 0;
    if (isMatch) {
      matched.push({ name, modelTier: String(dec.modelTier || 'default'), priority, confidence, matchedRules: hits });
    }
    if (trace) {
      decisionTraces.push({ name, operator: op, priority, matched: isMatch, confidence, rules: ruleChecks });
    }
  }

  const sorted = matched.sort((a, b) => (
    strategy === 'confidence'
      ? (b.confidence - a.confidence || b.priority - a.priority)
      : (b.priority - a.priority || b.confidence - a.confidence)
  ));

  return {
    ok: true,
    statusCode: 200,
    retryable: false,
    reasonCode: sorted.length > 0 ? 'DECISION_MATCHED' : 'NO_MATCH_FALLBACK',
    selected: sorted.at(0) || null,
    decisionTraces: trace ? decisionTraces : [],
  };
}

const DOT_ENV_PATH_RE = /(?:^|[/\\])\.env(?:\.[A-Za-z0-9_-]+)?$/i;

/**
 * Secret-safe content-addressed task fingerprint (titon/moon clean-room).
 * - Sorts args and projectDeps deterministically.
 * - Stores ONLY SHA-256 digests of `inputEnv` values (never raw secrets).
 * - Rejects plaintext `.env` paths inside shared cache `inputFiles`.
 * - Supports tri-mode dependency cache strategies: `Hash | Outputs | Ignored`.
 * - Excludes non-required `wait`/`cleanup` dependencies and blocks caching on `Failed`/`Skipped`.
 */
export function computeSecretSafeTaskFingerprint({
  taskId = '',
  args = [],
  projectDeps = [],
  inputFiles = [],
  inputEnv = {},
  depStates = [],
  envOverrideKeys = [],
  schemaVersion = 'task-fp-v1',
} = {}) {
  const rejectedSecretPaths = [];
  const safeFiles = [];

  for (const entry of Array.isArray(inputFiles) ? inputFiles : []) {
    const filePath = String(entry?.path || '').replace(/\\/g, '/').trim();
    const digest = String(entry?.sha256 || '').trim();
    if (!filePath) continue;
    if (DOT_ENV_PATH_RE.test(filePath)) {
      rejectedSecretPaths.push(filePath);
      continue;
    }
    safeFiles.push(`${filePath}:${digest}`);
  }
  safeFiles.sort();

  const sortedArgs = [...(Array.isArray(args) ? args : [])].map((a) => String(a)).sort();
  const sortedProjectDeps = [...(Array.isArray(projectDeps) ? projectDeps : [])].map((d) => String(d)).sort();
  const sortedOverrides = [...(Array.isArray(envOverrideKeys) ? envOverrideKeys : [])].map((k) => String(k)).sort();

  const envDigests = {};
  for (const key of Object.keys(inputEnv || {}).sort()) {
    const rawVal = inputEnv[key];
    envDigests[key] = rawVal === undefined || rawVal === null
      ? 'UNSET'
      : crypto.createHash('sha256').update(String(rawVal), 'utf8').digest('hex');
  }

  let cacheable = rejectedSecretPaths.length === 0;
  const uncacheableReasons = [];
  if (rejectedSecretPaths.length > 0) uncacheableReasons.push('PLAINTEXT_ENV_FILE_FORBIDDEN');

  const depInputs = [];
  for (const dep of Array.isArray(depStates) ? depStates : []) {
    if (!dep || typeof dep !== 'object') continue;
    const type = String(dep.type || 'required').toLowerCase();
    if (type !== 'required') continue;
    const target = String(dep.target || '');
    const strategy = String(dep.cacheStrategy || 'Hash');
    const state = String(dep.state || '');
    if (strategy === 'Ignored') {
      depInputs.push(`${target}=ignored`);
      continue;
    }
    if (state === 'Failed' || state === 'Skipped') {
      cacheable = false;
      uncacheableReasons.push(`DEP_NOT_CACHEABLE:${target}:${state}`);
      continue;
    }
    if (strategy === 'Outputs') {
      if (state === 'SkippedOs') {
        depInputs.push(`${target}=outputs-skipped-os`);
      } else if (state === 'Passthrough') {
        depInputs.push(`${target}=outputs-passthrough`);
      } else {
        const rawDigests = Array.isArray(dep.outputDigests)
          ? [...dep.outputDigests].map((d) => String(d || '').trim()).filter(Boolean).sort()
          : (dep.outputsHash ? [String(dep.outputsHash).trim()] : (dep.hash ? [String(dep.hash).trim()] : []));
        if (rawDigests.length === 0) {
          cacheable = false;
          uncacheableReasons.push(`DEP_OUTPUTS_DIGEST_MISSING:${target}`);
          continue;
        }
        depInputs.push(`${target}=outputs:${rawDigests.join(',')}`);
      }
    } else {
      const token = state === 'SkippedOs' ? 'skipped-os' : (state === 'Passthrough' ? 'passthrough' : String(dep.hash || ''));
      depInputs.push(`${target}=${token}`);
    }
  }
  depInputs.sort();

  const fields = [
    String(taskId || ''),
    JSON.stringify(sortedArgs),
    JSON.stringify(sortedProjectDeps),
    JSON.stringify(safeFiles),
    JSON.stringify(envDigests),
    JSON.stringify(sortedOverrides),
    JSON.stringify(depInputs),
  ];

  const fingerprint = cacheable ? deriveLengthFramedCacheKey(schemaVersion, fields) : null;

  return {
    cacheable,
    fingerprint,
    rejectedSecretPaths,
    uncacheableReasons,
    envDigestKeys: Object.keys(envDigests),
    depContributions: depInputs,
  };
}
