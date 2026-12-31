/**
 * Pure L1a Wave C Branching Session Trees, Live Cockpit Streams & Durable Enqueue Primitives (T-592).
 * Clean-room adaptations of:
 * - earendil-works/pi (DF-AGT-47, DF-AGT-48, AP-101): common-ancestor branch summary & stage-before-teardown
 * - agent-of-empires/agent-of-empires (DF-UI-25, DF-AGT-49, AP-102): epoch+BigInt WS stream & 3-state AgentSeed
 * - dbos-inc/dbos-transact-ts (DF-OBS-35, AP-103): replay-safe deterministic child workflow enqueue
 * - opensandbox-group/OpenSandbox (DF-AGT-43, AP-092): COMMAND_STREAM_INCOMPLETE & POSIX single-quoted env escaping
 */
import crypto from 'node:crypto';

const DECIMAL_REVISION_RE = /^\d{1,39}$/;

function parseRevisionStrict(raw) {
  if (typeof raw === 'string') {
    if (!DECIMAL_REVISION_RE.test(raw)) return null;
    return BigInt(raw);
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null;
    return BigInt(raw);
  }
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null;
  }
  return null;
}

function normalizeEpoch(raw) {
  if (typeof raw === 'string' && raw.length > 0) return raw;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return String(raw);
  return '';
}

function walkToRoot(nodesById, leafId) {
  const path = [];
  const seen = new Set();
  let cur = leafId;
  while (cur && !seen.has(cur) && Object.prototype.hasOwnProperty.call(nodesById, cur)) {
    seen.add(cur);
    const node = nodesById[cur];
    path.push(node);
    cur = node.parentId || null;
  }
  return path.reverse();
}

/**
 * Walks from oldLeafId back to the deepest common ancestor with newLeafId
 * (crossing compaction boundaries) and aggregates read/modified files (DF-AGT-47).
 */
export function collectBranchSummaryEntries({ nodesById = {}, oldLeafId = null, newLeafId = null } = {}) {
  if (!oldLeafId || !Object.prototype.hasOwnProperty.call(nodesById, oldLeafId)) {
    return { commonAncestorId: null, entries: [], readFiles: [], modifiedFiles: [] };
  }
  const oldPath = walkToRoot(nodesById, oldLeafId);
  const newPath = newLeafId ? walkToRoot(nodesById, newLeafId) : [];
  const oldIds = new Set(oldPath.map((n) => n.id));
  let commonAncestorId = null;
  for (let i = newPath.length - 1; i >= 0; i -= 1) {
    if (oldIds.has(newPath.at(i).id)) {
      commonAncestorId = newPath.at(i).id;
      break;
    }
  }
  const entries = [];
  let passedAncestor = commonAncestorId === null;
  const readSet = new Set();
  const modSet = new Set();
  for (const node of oldPath) {
    if (!passedAncestor) {
      if (node.id === commonAncestorId) passedAncestor = true;
      continue;
    }
    entries.push(node);
    for (const f of Array.isArray(node.readFiles) ? node.readFiles : []) readSet.add(String(f));
    for (const f of Array.isArray(node.modifiedFiles) ? node.modifiedFiles : []) modSet.add(String(f));
  }
  return {
    commonAncestorId,
    entries,
    readFiles: [...readSet].sort(),
    modifiedFiles: [...modSet].sort(),
  };
}

/**
 * Stage-before-teardown session runtime lifecycle with diagnostic dedup (DF-AGT-48, AP-101).
 */
export function createSessionRuntimeLifecycle(initialRuntime = null) {
  let active = initialRuntime;
  const reportedDiagnostics = new Set();
  const retiredPendingWrites = [];
  return {
    takeUnreportedDiagnostics(list = []) {
      const fresh = [];
      for (const d of Array.isArray(list) ? list : []) {
        const key = `${String(d?.type || 'info')}\0${String(d?.message || '')}`;
        if (reportedDiagnostics.has(key)) continue;
        reportedDiagnostics.add(key);
        fresh.push(d);
      }
      return fresh;
    },
    swapRuntime(stagedRuntime, { stageOk = true } = {}) {
      // Never tear down the active runtime if staging failed or stageOk is not strictly true.
      if (stageOk !== true || !stagedRuntime) {
        return { swapped: false, active, reasonCode: 'STAGE_FAILED_ACTIVE_PRESERVED' };
      }
      if (stagedRuntime === active) {
        return { swapped: false, active, retired: null, reasonCode: 'IDENTITY_NOOP' };
      }
      const retired = active;
      active = stagedRuntime;
      if (retired?.pendingWriteId) retiredPendingWrites.push(retired.pendingWriteId);
      return { swapped: true, active, retired, reasonCode: null };
    },
    getState() {
      return { active, reportedCount: reportedDiagnostics.size, retiredPendingWrites: [...retiredPendingWrites] };
    },
  };
}

/**
 * Epoch + BigInt-revision WebSocket status cursor with dual outage grace, epoch history guard,
 * defensive copies, and lifecycle-invalidated probe sequence guard (DF-UI-25, AP-102).
 */
export function createEpochStatusStreamState(initialNowMs = 0) {
  const initTs = Number.isFinite(Number(initialNowMs)) ? Number(initialNowMs) : 0;
  let outage = { since: initTs, graceFrom: initTs };
  let lastEpoch = '';
  let lastRevision = -1n;
  const seenRetiredEpochs = new Set();
  let probeSeq = 0;
  let pendingProbeSeq = null;
  let statuses = {};

  const copyOutage = () => (outage ? { since: outage.since, graceFrom: outage.graceFrom } : null);
  const invalidateProbes = () => { pendingProbeSeq = null; };

  return {
    applyFrame(frame = {}, nowMs = initTs) {
      const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : initTs;
      if (!frame || typeof frame !== 'object') {
        return { action: 'ignored', outage: copyOutage() };
      }
      if (frame.kind === 'open') {
        outage = null;
        invalidateProbes();
        return { action: 'opened', outage: copyOutage() };
      }
      if (frame.kind === 'close') {
        outage = outage ?? { since: ts, graceFrom: ts };
        invalidateProbes();
        return { action: 'closed', outage: copyOutage() };
      }
      if (frame.kind === 'reachable') {
        outage = outage ? { since: outage.since, graceFrom: ts } : null;
        return { action: 'grace_restarted', outage: copyOutage() };
      }
      if (frame.kind === 'ready' || frame.kind === 'resync') {
        const nextEpoch = normalizeEpoch(frame.epoch);
        if (nextEpoch && nextEpoch !== lastEpoch) {
          if (seenRetiredEpochs.has(nextEpoch)) {
            return { action: 'ignored_retired_epoch', outage: copyOutage() };
          }
          if (lastEpoch) seenRetiredEpochs.add(lastEpoch);
          lastEpoch = nextEpoch;
          lastRevision = -1n;
        }
        invalidateProbes();
        return { action: 'resync_required', outage: copyOutage() };
      }
      if (frame.kind === 'status') {
        const normEpoch = normalizeEpoch(frame.epoch);
        const rev = parseRevisionStrict(frame.revision);
        if (!frame.id || !frame.status || !normEpoch || rev === null) {
          return { action: 'ignored_invalid', outage: copyOutage() };
        }
        if (seenRetiredEpochs.has(normEpoch)) {
          return { action: 'ignored_retired_epoch', outage: copyOutage() };
        }
        if (lastEpoch && normEpoch !== lastEpoch) {
          // Status frames cannot silently rewind to a different epoch without resync/ready authority.
          return { action: 'ignored_epoch_mismatch', outage: copyOutage() };
        }
        if (normEpoch === lastEpoch && rev <= lastRevision) {
          return { action: 'ignored_stale', outage: copyOutage() };
        }
        lastEpoch = normEpoch;
        lastRevision = rev;
        statuses = { ...statuses, [String(frame.id)]: String(frame.status) };
        return {
          action: 'updated',
          id: String(frame.id),
          status: String(frame.status),
          epoch: lastEpoch,
          revision: rev.toString(),
          outage: copyOutage(),
        };
      }
      return { action: 'ignored', outage: copyOutage() };
    },
    nextProbeSeq() {
      probeSeq += 1;
      pendingProbeSeq = probeSeq;
      return probeSeq;
    },
    shouldAcceptProbeReply(seq) {
      return Number.isInteger(seq) && seq > 0 && pendingProbeSeq !== null && seq === pendingProbeSeq;
    },
    getState() {
      return {
        outage: copyOutage(),
        lastEpoch,
        lastRevision: lastRevision < 0n ? null : lastRevision.toString(),
        statuses: { ...statuses },
        pendingProbeSeq,
      };
    },
  };
}

/**
 * Three-state session seed discovery preventing wrong-pane title fallback (DF-AGT-49).
 */
export function classifyAgentSeed(livePanes = null, instanceId = '') {
  if (!Array.isArray(livePanes) || livePanes.length === 0) {
    return { state: 'NOTHING_LIVE', target: null, allowTitleFallback: true };
  }
  const id = String(instanceId || '');
  const alive = livePanes.filter((p) => p && p.dead !== true && p.instanceId === id);
  const agentPanes = alive.filter((p) => p.kind === 'agent');
  if (agentPanes.length === 1) {
    return { state: 'AGENT', target: String(agentPanes[0].name || ''), allowTitleFallback: false };
  }
  if (alive.length > 0) {
    return { state: 'NO_UNIQUE_AGENT', target: null, allowTitleFallback: false };
  }
  return { state: 'NOTHING_LIVE', target: null, allowTitleFallback: true };
}

/**
 * Versioned, collision-free deterministic child workflow ID derivation (DF-OBS-35).
 * Uses unambiguous typed JSON tuple framing and rejects unsafe integer sequences.
 */
export function deriveDeterministicChildWorkflowId({ parentWorkflowId = '', stepSeq = 0, shardKey = 'default', version = 'v2' } = {}) {
  const parent = String(parentWorkflowId ?? '');
  const shard = String(shardKey ?? 'default');
  if (typeof stepSeq !== 'number' || !Number.isSafeInteger(stepSeq) || stepSeq < 0) {
    throw new RangeError('INVALID_STEP_SEQUENCE');
  }
  const canonical = JSON.stringify([String(version), parent, stepSeq, shard]);
  const digest = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 20);
  return `wf-child-${digest}`;
}

/**
 * Replay-safe enqueue validator enforcing step boundary, strict replay record validation,
 * mismatch detection, explicit null deadline detach, and deterministic relative timeout (DF-OBS-35).
 */
export function evaluateReplaySafeEnqueue({
  inStep = false,
  requestedName = '',
  recordedStep = null,
  expectedChildWorkflowId = '',
  parentWorkflowId = '',
  stepSeq = undefined,
  parentDeadlineMs = null,
  explicitTimeoutMs = undefined,
  nowMs = null,
} = {}) {
  if (inStep === true) {
    return { ok: false, errorCode: 'INVALID_ENQUEUE_FROM_STEP' };
  }
  if (recordedStep !== null && recordedStep !== undefined) {
    if (
      typeof recordedStep !== 'object'
      || Array.isArray(recordedStep)
      || typeof recordedStep.functionName !== 'string'
      || !recordedStep.functionName
      || typeof recordedStep.childWorkflowId !== 'string'
      || !recordedStep.childWorkflowId
    ) {
      return { ok: false, errorCode: 'INVALID_REPLAY_RECORD' };
    }
    if (recordedStep.functionName !== String(requestedName ?? '')) {
      return { ok: false, errorCode: 'UNEXPECTED_STEP_REPLAY_MISMATCH' };
    }
    const derivedExpected = expectedChildWorkflowId
      ? String(expectedChildWorkflowId)
      : (parentWorkflowId && stepSeq !== undefined
        ? deriveDeterministicChildWorkflowId({ parentWorkflowId, stepSeq })
        : '');
    if (derivedExpected && recordedStep.childWorkflowId !== derivedExpected) {
      return { ok: false, errorCode: 'REPLAY_CHILD_WORKFLOW_ID_MISMATCH' };
    }
    let persistedDeadline = null;
    if (recordedStep.deadlineMs !== null && recordedStep.deadlineMs !== undefined) {
      if (typeof recordedStep.deadlineMs !== 'number' || !Number.isFinite(recordedStep.deadlineMs) || recordedStep.deadlineMs <= 0) {
        return { ok: false, errorCode: 'INVALID_REPLAY_DEADLINE_MS' };
      }
      persistedDeadline = recordedStep.deadlineMs;
    }
    return {
      ok: true,
      replayed: true,
      childWorkflowId: recordedStep.childWorkflowId,
      deadlineMs: persistedDeadline,
    };
  }
  let deadlineMs = null;
  if (explicitTimeoutMs === null) {
    deadlineMs = null; // Explicit null detaches parent's propagated deadline
  } else if (explicitTimeoutMs !== undefined) {
    if (typeof explicitTimeoutMs !== 'number' || !Number.isFinite(explicitTimeoutMs) || explicitTimeoutMs <= 0) {
      return { ok: false, errorCode: 'INVALID_TIMEOUT_MS' };
    }
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      deadlineMs = nowMs + explicitTimeoutMs;
    } else {
      deadlineMs = explicitTimeoutMs;
    }
  } else if (typeof parentDeadlineMs === 'number' && Number.isFinite(parentDeadlineMs)) {
    deadlineMs = parentDeadlineMs;
  }
  return { ok: true, replayed: false, deadlineMs };
}

/**
 * Metadata-only workflow list projection unless caller explicitly opts into `loadIo` (AP-103).
 */
export function projectWorkflowListMetadata(workflows = [], { loadIo = false } = {}) {
  return (Array.isArray(workflows) ? workflows : []).map((wf) => {
    const base = {
      id: String(wf?.id ?? ''),
      name: String(wf?.name ?? ''),
      status: String(wf?.status || 'UNKNOWN'),
    };
    if (loadIo === true) {
      base.input = wf?.input ?? null;
      base.output = wf?.output ?? null;
    }
    return base;
  });
}

/**
 * Foreground SSE command stream evaluator requiring valid integer exitCode on terminal events
 * and throwing COMMAND_STREAM_INCOMPLETE on truncated EOF (DF-AGT-43).
 */
export function evaluateExecdStreamOutcome(events = []) {
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const ev = list.at(i);
    if (!ev || typeof ev !== 'object') continue;
    const type = String(ev.type || '');
    if (type === 'complete') {
      if (typeof ev.exitCode !== 'number' || !Number.isInteger(ev.exitCode)) {
        return { ok: false, status: 'INDETERMINATE', exitCode: null, errorCode: 'INVALID_EXIT_CODE' };
      }
      return {
        ok: ev.exitCode === 0,
        status: 'COMPLETED',
        exitCode: ev.exitCode,
        errorCode: ev.exitCode === 0 ? null : 'COMMAND_NONZERO_EXIT',
      };
    }
    if (type === 'error') {
      const code = (typeof ev.exitCode === 'number' && Number.isInteger(ev.exitCode)) ? ev.exitCode : 1;
      return { ok: false, status: 'ERROR', exitCode: code, errorCode: 'COMMAND_ERROR' };
    }
  }
  return { ok: false, status: 'INDETERMINATE', exitCode: null, errorCode: 'COMMAND_STREAM_INCOMPLETE' };
}

/**
 * Safe env assignment serializer using strict POSIX single-quoting (never JSON double quotes)
 * plus structured `{ key, value }` output for direct non-shell env APIs (AP-092).
 */
export function serializeSafeEnvAssignment(key, value) {
  const k = String(key || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
    return { ok: false, errorCode: 'INVALID_ENV_KEY', serialized: null, envEntry: null };
  }
  const v = String(value ?? '');
  if (/[\r\n\0]/.test(v)) {
    return { ok: false, errorCode: 'CONTROL_CHAR_FORBIDDEN', serialized: null, envEntry: null };
  }
  const posixSingleQuoted = `'${v.replace(/'/g, "'\\''")}'`;
  return {
    ok: true,
    errorCode: null,
    serialized: `${k}=${posixSingleQuoted}`,
    envEntry: Object.freeze({ key: k, value: v }),
    literalValue: v,
  };
}
