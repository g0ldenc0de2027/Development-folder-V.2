/**
 * Pure L1a Wave B Eval Tracing, Bounded Variable Resolver & Pooled Transcript Ledger (T-591).
 * Clean-room adaptations of:
 * - promptfoo/promptfoo (DF-CAL-28, DF-CAL-29, AP-097): refcounted OTLP tracing & bounded literal var resolver
 * - UKGovernmentBEIS/inspect_ai (DF-CAL-30, DF-AGT-46, AP-098): pooled SQLite-style transcript ledger & resizable semaphore
 * - vllm-project/semantic-router (DF-OBS-33, AP-096): guard-scan window coverage metrics & backpressure
 */
import crypto from 'node:crypto';

/**
 * Bounded fixed-point {{var}} template resolver preserving literal $&, $', $`
 * with transitive skip-taint propagation and explicit cycle failure (DF-CAL-29, AP-097).
 */
export function resolveBoundedVariables(variables = {}, { maxPasses = 5, skipKeys = [], strictUnresolved = false } = {}) {
  const out = { ...(variables || {}) };
  const tainted = new Set((Array.isArray(skipKeys) ? skipKeys : []).map((k) => String(k)));
  const unresolvedKeys = new Set();
  const seenStates = new Set();
  const placeholderRe = /\{\{\s*(\w+)\s*\}\}/;
  let converged = false;
  let cycleDetected = false;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    // Frame only active non-tainted string values so BigInt/circular skipped vars never throw.
    const stateParts = [];
    for (const key of Object.keys(out).sort()) {
      if (tainted.has(key) || typeof out[key] !== 'string') continue;
      stateParts.push(`${key.length}:${key}=${out[key].length}:${out[key]}`);
    }
    const stateKey = stateParts.join('\n');
    if (seenStates.has(stateKey)) {
      cycleDetected = true;
      break;
    }
    seenStates.add(stateKey);
    let changed = false;
    for (const key of Object.keys(out)) {
      if (tainted.has(key) || typeof out[key] !== 'string') continue;
      const val = out[key];
      const match = placeholderRe.exec(val);
      if (!match) continue;
      const [full, refName] = match;
      if (Object.prototype.hasOwnProperty.call(out, refName) && out[refName] !== undefined) {
        if (refName === key) {
          cycleDetected = true;
          break;
        }
        // Function replacer keeps $&, $', and $` literal.
        const nextVal = val.replace(full, () => String(out[refName]));
        if (nextVal !== val) {
          out[key] = nextVal;
          if (tainted.has(refName)) tainted.add(key);
          changed = true;
        }
      } else {
        unresolvedKeys.add(refName);
      }
    }
    if (cycleDetected) break;
    if (!changed) {
      converged = true;
      break;
    }
  }

  if (cycleDetected) {
    return { ok: false, errorCode: 'TEMPLATE_CYCLE_DETECTED', variables: out, taintedKeys: [...tainted], unresolvedKeys: [...unresolvedKeys] };
  }
  if (!converged) {
    return { ok: false, errorCode: 'NON_CONVERGENT', variables: out, taintedKeys: [...tainted], unresolvedKeys: [...unresolvedKeys] };
  }
  if (strictUnresolved && unresolvedKeys.size > 0) {
    return { ok: false, errorCode: 'UNRESOLVED_PLACEHOLDER', variables: out, taintedKeys: [...tainted], unresolvedKeys: [...unresolvedKeys] };
  }
  return { ok: true, errorCode: null, variables: out, taintedKeys: [...tainted], unresolvedKeys: [...unresolvedKeys] };
}

/**
 * Formats a W3C Trace Context traceparent header (DF-CAL-28).
 */
export function formatW3cTraceparent(traceIdHex, spanIdHex, sampled = true) {
  const traceId = String(traceIdHex || '').toLowerCase();
  const spanId = String(spanIdHex || '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(traceId) || !/^[0-9a-f]{16}$/.test(spanId)) {
    throw new Error('INVALID_TRACE_CONTEXT_HEX');
  }
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

/**
 * Refcounted OTLP receiver lifecycle with explicit opt-in retention pruning (DF-CAL-28).
 */
export function createRefcountedOtlpLifecycle() {
  let users = 0;
  let running = false;
  return {
    acquire() {
      users += 1;
      const startedNow = !running;
      running = true;
      return { running, users, startedNow };
    },
    release() {
      if (users > 0) users -= 1;
      const stoppedNow = running && users === 0;
      if (stoppedNow) running = false;
      return { running, users, stoppedNow };
    },
    shouldPrune({ retentionDays = 0, isInMemory = false } = {}) {
      if (isInMemory === true) return false;
      return Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0;
    },
    getState() {
      return { running, users };
    },
  };
}

/**
 * Content-addressed pooled transcript ledger enforcing immutable hash-keyed attachments
 * and typed unavailable/conflict errors (DF-CAL-30, AP-098).
 */
export function createPooledTranscriptLedger() {
  const messagePool = new Map();
  const callPool = new Map();
  const attachments = new Map();
  const events = [];
  let closed = false;

  const ensureOpen = () => {
    if (closed) {
      const err = new Error('Transcript ledger is closed');
      err.code = 'TRANSCRIPT_UNAVAILABLE';
      throw err;
    }
  };

  const hashValue = (val) => crypto.createHash('sha256').update(JSON.stringify(val), 'utf8').digest('hex');

  return {
    putAttachment(key, content) {
      ensureOpen();
      const k = String(key || '');
      const text = String(content ?? '');
      if (attachments.has(k) && attachments.get(k) !== text) {
        const err = new Error(`Attachment key conflict for "${k}"`);
        err.code = 'ATTACHMENT_KEY_CONFLICT';
        throw err;
      }
      attachments.set(k, text);
      return k;
    },
    appendEvent(event = {}) {
      ensureOpen();
      const msgHash = event.message !== undefined ? hashValue(event.message) : null;
      const callHash = event.call !== undefined ? hashValue(event.call) : null;
      if (msgHash && !messagePool.has(msgHash)) messagePool.set(msgHash, event.message);
      if (callHash && !callPool.has(callHash)) callPool.set(callHash, event.call);
      events.push({ type: String(event.type || 'event'), msgHash, callHash });
      return events.length - 1;
    },
    counts() {
      ensureOpen();
      return {
        events: events.length,
        messagePool: messagePool.size,
        callPool: callPool.size,
        attachments: attachments.size,
      };
    },
    getEvent(index) {
      ensureOpen();
      const idx = Number(index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= events.length) return null;
      const ev = events[idx];
      return {
        type: ev.type,
        msgHash: ev.msgHash,
        callHash: ev.callHash,
        message: ev.msgHash ? messagePool.get(ev.msgHash) : undefined,
        call: ev.callHash ? callPool.get(ev.callHash) : undefined,
      };
    },
    getMessage(hash) {
      ensureOpen();
      return messagePool.has(String(hash || '')) ? messagePool.get(String(hash)) : undefined;
    },
    snapshot() {
      ensureOpen();
      return {
        counts: this.counts(),
        events: events.map((ev) => ({ ...ev })),
        attachmentKeys: [...attachments.keys()],
      };
    },
    close() {
      closed = true;
    },
  };
}

/**
 * Guard-scan window coverage ratio & overload backpressure evaluator (DF-OBS-33, AP-096).
 */
export function evaluateGuardScanCoverage({ totalWindows = 0, readWindows = 0, decidedEarly = false, overloaded = false, minCoverageRatio = 0 } = {}) {
  if (overloaded === true) {
    return { coverageState: 'none', ratio: 0, statusCode: 429, retryable: true, allowForward: false };
  }
  const total = Math.max(0, Math.trunc(Number(totalWindows) || 0));
  const read = Math.max(0, Math.min(total, Math.trunc(Number(readWindows) || 0)));
  if (total === 0) return { coverageState: 'none', ratio: 0, statusCode: 200, retryable: false, allowForward: false };
  const rawRatio = read / total;
  const ratio = Number(rawRatio.toFixed(4));
  const minFloor = Number.isFinite(Number(minCoverageRatio)) ? Math.max(0, Math.min(1, Number(minCoverageRatio))) : 0;
  const coverageState = read === total ? 'full' : (read > 0 ? 'partial' : 'none');
  const meetsFloor = rawRatio >= minFloor;
  return {
    coverageState,
    ratio,
    decidedEarly: Boolean(decidedEarly && read < total),
    statusCode: 200,
    retryable: false,
    allowForward: meetsFloor && (coverageState === 'full' || decidedEarly === true),
    belowMinCoverage: !meetsFloor,
  };
}

/**
 * Runtime-resizable per-sandbox concurrency semaphore state machine (DF-AGT-46).
 */
export function createResizableConcurrencyLimiter({ initialLimit = 1 } = {}) {
  let limit = Math.max(1, Math.trunc(Number(initialLimit) || 1));
  let active = 0;
  let seq = 0;
  return {
    tryAcquire() {
      if (active >= limit) return { acquired: false, active, limit };
      active += 1;
      seq += 1;
      return { acquired: true, ticket: seq, active, limit };
    },
    release() {
      if (active > 0) active -= 1;
      return { active, limit };
    },
    resize(newLimit) {
      limit = Math.max(1, Math.trunc(Number(newLimit) || 1));
      return { active, limit };
    },
    getState() {
      return { active, limit, issuedTickets: seq };
    },
  };
}
