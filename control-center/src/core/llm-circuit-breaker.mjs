/**
 * Pure L1a process-wide LLM circuit breaker & precision quota/status classifier
 * (Wave 1 / T-586; DF-REL-25, DF-REL-26).
 * Strict pure L1a: zero node:* imports, explicit clock (nowMs), no global IO.
 */

const DEFAULT_COOLDOWN_LADDER_MS = Object.freeze([
  60_000,
  300_000,
  1_800_000,
]);

const CONTENT_REFUSAL_RE = /\b(?:content_policy|content_filter|safety_filter|refusal|prompt_blocked|blocked by safety|request too large|context_length_exceeded|payload too large)\b/i;
const TRANSIENT_RATE_RE = /\b(?:rpm|tpm|rpd|qps|quota_metric|rate[_ -]?limit(?:ed|s)?|too many requests|requests per minute|tokens per minute|retry[- ]after)\b/i;
const HARD_BILLING_RE = /\b(?:insufficient_quota|credit balance|billing(?:_not_active)?|payment required|out of credits|quota exceeded for billing|no active subscription)\b/i;
const FIRST_HTTP_STATUS_RE = /\b(?:http[/\s:]+|status(?:\s*code)?[:=\s]+)([1-5]\d{2})\b/i;

function extractFirstHttpStatus(explicitStatus, combinedText) {
  const num = Number(explicitStatus);
  if (Number.isInteger(num) && num >= 100 && num <= 599) return num;
  const m = FIRST_HTTP_STATUS_RE.exec(combinedText);
  return m ? Number(m[1]) : null;
}

export function classifyLlmFailure({
  httpStatus = null,
  stderr = '',
  stdout = '',
  errorMessage = '',
} = {}) {
  const combined = `${errorMessage || ''}\n${stderr || ''}\n${stdout || ''}`.slice(0, 8192);
  const status = extractFirstHttpStatus(httpStatus, combined);

  // Content refusals and 413 payload-too-large stay neutral (do not trip provider breaker).
  if (status === 413 || (status !== 402 && status !== 429 && CONTENT_REFUSAL_RE.test(combined))) {
    return { kind: 'NEUTRAL', tripBreaker: false, httpStatus: status, reason: status === 413 ? 'HTTP_413_TOO_LARGE' : 'CONTENT_OR_LENGTH_REFUSAL' };
  }

  // 401/403 ignore any quota-like phrases echoed in auth error bodies.
  if (status === 401 || status === 403) {
    return { kind: 'AUTH_ERROR', tripBreaker: false, httpStatus: status, reason: `HTTP_${status}_AUTH` };
  }

  // 5xx errors stay server errors even if error body echoes quota phrases.
  if (status !== null && status >= 500 && status <= 599) {
    return { kind: 'SERVER_ERROR', tripBreaker: true, httpStatus: status, reason: `HTTP_${status}_SERVER` };
  }

  // Prioritize real status 429 (even if body mentions "HTTP 402") and transient rpm/tpm/qps limits.
  if (status === 429 || TRANSIENT_RATE_RE.test(combined)) {
    return { kind: 'RATE_LIMIT', tripBreaker: true, httpStatus: status, reason: status === 429 ? 'HTTP_429_RATE_LIMIT' : 'TRANSIENT_RATE_LIMIT' };
  }

  // Hard billing exhaustion only after 401/403/5xx/429/transient filters.
  if (status === 402 || (HARD_BILLING_RE.test(combined) && !/\bRESOURCE_EXHAUSTED\b.*\b(?:rpm|tpm|rpd|qps|quota_metric)\b/i.test(combined))) {
    return { kind: 'BILLING_EXHAUSTED', tripBreaker: true, httpStatus: status, reason: status === 402 ? 'HTTP_402_BILLING' : 'HARD_BILLING_EXHAUSTED' };
  }

  if (/\bRESOURCE_EXHAUSTED\b/i.test(combined)) {
    return { kind: 'RATE_LIMIT', tripBreaker: true, httpStatus: status, reason: 'GRPC_RESOURCE_EXHAUSTED_TRANSIENT' };
  }

  return { kind: 'TRANSIENT_ERROR', tripBreaker: true, httpStatus: status, reason: status !== null ? `HTTP_${status}` : 'TRANSIENT_ERROR' };
}

export function createLlmCircuitBreaker({ cooldownLadderMs = DEFAULT_COOLDOWN_LADDER_MS } = {}) {
  const ladder = Array.isArray(cooldownLadderMs) && cooldownLadderMs.length > 0
    ? cooldownLadderMs.map((ms) => Math.max(1000, Math.floor(Number(ms) || 60_000)))
    : [...DEFAULT_COOLDOWN_LADDER_MS];
  const states = new Map();

  function getOrCreate(providerId) {
    const key = String(providerId || '').trim().toLowerCase() || 'unknown';
    let st = states.get(key);
    if (!st) {
      st = { fails: 0, trips: 0, openUntilMs: 0, generation: 0, lastKind: '', lastReason: '' };
      states.set(key, st);
    }
    return { key, st };
  }

  return {
    getGeneration(providerId) {
      const { st } = getOrCreate(providerId);
      return st.generation;
    },

    canExecute(providerId, nowMs = 0) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const { st } = getOrCreate(providerId);
      if (st.openUntilMs > ts) {
        return {
          allowed: false,
          generation: st.generation,
          retryAfterMs: Math.max(0, st.openUntilMs - ts),
          openUntilMs: st.openUntilMs,
          lastKind: st.lastKind,
          lastReason: st.lastReason,
        };
      }
      return { allowed: true, generation: st.generation, retryAfterMs: 0, openUntilMs: 0, lastKind: st.lastKind, lastReason: st.lastReason };
    },

    recordFailure(providerId, failureInfo = {}, nowMs = 0) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const cls = classifyLlmFailure(failureInfo);
      const { key, st } = getOrCreate(providerId);
      st.lastKind = cls.kind;
      st.lastReason = cls.reason;

      if (!cls.tripBreaker) {
        return { providerId: key, tripped: false, escalated: false, generation: st.generation, classification: cls, openUntilMs: st.openUntilMs, trips: st.trips };
      }

      // In-flight failure guard: if already open, concurrent failures do NOT escalate cooldown.
      if (st.openUntilMs > ts) {
        return { providerId: key, tripped: false, escalated: false, generation: st.generation, classification: cls, openUntilMs: st.openUntilMs, trips: st.trips };
      }

      st.fails += 1;
      st.trips += 1;
      st.generation += 1;
      const cooldown = ladder[Math.min(st.trips - 1, ladder.length - 1)];
      st.openUntilMs = ts + cooldown;
      return {
        providerId: key,
        tripped: true,
        escalated: st.trips > 1,
        generation: st.generation,
        cooldownMs: cooldown,
        openUntilMs: st.openUntilMs,
        trips: st.trips,
        classification: cls,
      };
    },

    recordSuccess(providerId, expectedGeneration = null) {
      const key = String(providerId || '').trim().toLowerCase() || 'unknown';
      const { st } = getOrCreate(key);
      // Late-success race guard: ignore completion belonging to an older circuit generation.
      if (expectedGeneration !== null && Number.isInteger(expectedGeneration) && expectedGeneration !== st.generation) {
        return false;
      }
      states.set(key, { fails: 0, trips: 0, openUntilMs: 0, generation: st.generation + 1, lastKind: '', lastReason: '' });
      return true;
    },

    getSnapshot(nowMs = 0) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const out = {};
      for (const [key, st] of states.entries()) {
        const isOpen = st.openUntilMs > ts;
        out[key] = {
          open: isOpen,
          retryAfterMs: isOpen ? st.openUntilMs - ts : 0,
          openUntilMs: st.openUntilMs,
          fails: st.fails,
          trips: st.trips,
          lastKind: st.lastKind,
          lastReason: st.lastReason,
        };
      }
      return out;
    },

    reset(providerId = '') {
      if (!providerId) {
        states.clear();
        return;
      }
      states.delete(String(providerId).trim().toLowerCase());
    },

    exportState(nowMs = 0) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const providers = {};
      for (const [key, st] of states.entries()) {
        if (st.openUntilMs > ts || st.fails > 0) {
          providers[key] = {
            fails: st.fails,
            trips: st.trips,
            openUntilMs: st.openUntilMs,
            generation: st.generation,
            lastKind: st.lastKind,
            lastReason: st.lastReason,
          };
        }
      }
      return { schemaVersion: 1, savedAtMs: ts, providers };
    },

    hydrateState(saved, nowMs = 0) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
      const providers = saved && typeof saved === 'object' && saved.providers && typeof saved.providers === 'object'
        ? saved.providers
        : null;
      if (!providers) return { restoredCount: 0, prunedCount: 0 };
      let restoredCount = 0;
      let prunedCount = 0;
      for (const [rawKey, entry] of Object.entries(providers)) {
        const key = String(rawKey || '').trim().toLowerCase();
        if (!key || !entry || typeof entry !== 'object') {
          prunedCount += 1;
          continue;
        }
        const openUntilMs = Number(entry.openUntilMs || 0);
        if (!Number.isFinite(openUntilMs) || openUntilMs <= ts) {
          prunedCount += 1;
          continue;
        }
        const cur = states.get(key);
        const nextGen = Math.max(cur?.generation || 0, Math.max(0, Math.floor(Number(entry.generation) || 0))) + 1;
        states.set(key, {
          fails: Math.max(0, Math.floor(Number(entry.fails) || 0)),
          trips: Math.max(0, Math.floor(Number(entry.trips) || 0)),
          openUntilMs,
          generation: nextGen,
          lastKind: String(entry.lastKind || ''),
          lastReason: String(entry.lastReason || ''),
        });
        restoredCount += 1;
      }
      return { restoredCount, prunedCount };
    },
  };
}
