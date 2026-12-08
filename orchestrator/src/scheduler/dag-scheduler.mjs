import path from 'node:path';
import { ArbiterError } from '../ledger/db.mjs';

function normalizeRepoPath(p) {
  let s = String(p || '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  s = path.posix.normalize(s).replace(/^\.\//, '');
  while (s.endsWith('/') && s.length > 1) s = s.slice(0, -1);
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

function globBasePrefix(normPath) {
  const starIdx = normPath.indexOf('*');
  let base = starIdx >= 0 ? normPath.slice(0, starIdx) : normPath;
  while (base.endsWith('/') && base.length > 1) base = base.slice(0, -1);
  return { base, hasWildcard: starIdx >= 0 };
}

/**
 * Checks whether two normalized write_set path globs/prefixes overlap on file, directory, case, dot-segment, or wildcard containment.
 */
export function writeSetsOverlap(setA = [], setB = []) {
  const aList = (Array.isArray(setA) ? setA : []).map(normalizeRepoPath).filter(Boolean);
  const bList = (Array.isArray(setB) ? setB : []).map(normalizeRepoPath).filter(Boolean);
  for (const a of aList) {
    const ga = globBasePrefix(a);
    for (const b of bList) {
      const gb = globBasePrefix(b);
      if (a === b || a === '*' || b === '*' || ga.base === '' || gb.base === '') return true;
      if (ga.base === gb.base) return true;
      if (gb.base.startsWith(`${ga.base}/`) || ga.base.startsWith(`${gb.base}/`)) return true;
    }
  }
  return false;
}

/**
 * Validates WORKFLOW.md lifecycle hook contracts (`after_create`, `before_run`, `after_run`).
 */
export async function runWorkflowHooks(phase, hooks = {}, context = {}) {
  const validPhases = new Set(['after_create', 'before_run', 'after_run']);
  if (!validPhases.has(phase)) {
    throw new ArbiterError('ERR_INVALID_HOOK_PHASE', 400, `Unsupported WORKFLOW.md hook phase "${phase}".`);
  }
  if (!context.sandboxReady && (phase === 'after_create' || phase === 'before_run')) {
    throw new ArbiterError('ERR_SANDBOX_REQUIRED_FOR_HOOK', 403, `Hook "${phase}" cannot execute before sandbox/broker is active.`);
  }
  const fn = hooks?.[phase];
  if (typeof fn !== 'function') return { phase, ran: false };
  const result = await fn(context);
  return { phase, ran: true, result };
}

/**
 * Lead Write-Capable invariant: Coordinator may take a disjoint write_set slice ONLY with independent cross-vendor review.
 */
export function validateLeadWriteAssignment({
  agent,
  task,
  activeAssignments = [],
  reviewer = null,
} = {}) {
  if (!agent?.enabled || agent?.healthLight !== 'GREEN') {
    throw new ArbiterError('ERR_AGENT_NOT_ELIGIBLE', 403, 'Disabled or RED agents cannot be assigned.');
  }
  if (agent.isLead && !agent.leadWriteCapable) {
    throw new ArbiterError('ERR_LEAD_READONLY_MODE', 403, 'Lead Coordinator is not enabled for LEAD_HYBRID writes.');
  }
  for (const active of activeAssignments) {
    if (writeSetsOverlap(task?.writeSet, active?.writeSet)) {
      throw new ArbiterError('ERR_LEAD_WRITE_SET_COLLISION', 409, `Lead write_set collides with active task "${active.taskId}".`);
    }
  }
  if (agent.isLead) {
    if (
      !reviewer ||
      !reviewer.providerId ||
      !reviewer.vendorFamily ||
      !agent.providerId ||
      !agent.vendorFamily ||
      reviewer.providerId === agent.providerId ||
      reviewer.vendorFamily === agent.vendorFamily ||
      reviewer.selfReview === true
    ) {
      throw new ArbiterError(
        'ERR_LEAD_REQUIRES_CROSS_VENDOR_REVIEW',
        403,
        'Lead Write-Capable requires an identified independent cross-vendor reviewer (self_review=false).'
      );
    }
  }
  return { ok: true, mode: agent.isLead ? 'LEAD_HYBRID' : 'WORKER' };
}

/**
 * N=1 Scaling Heuristic: reverts multi-agent swarm classes back to N=1 when gain < +20% over 2 iterations.
 */
export function evaluateScalingHeuristic({ taskClass, singleWorkerFirstPassRate, swarmHistory = [] } = {}) {
  if (!Array.isArray(swarmHistory) || swarmHistory.length < 2) {
    return { taskClass, recommendedN: 1, action: 'KEEP_DEFAULT_N1', reason: 'INSUFFICIENT_SWARM_EVIDENCE' };
  }
  const recent = swarmHistory.slice(-2);
  const avgSwarmRate = recent.reduce((sum, x) => sum + Number(x.firstPassRate || 0), 0) / recent.length;
  const baseline = Math.max(0.0001, Number(singleWorkerFirstPassRate || 0));
  const relativeGain = (avgSwarmRate - baseline) / baseline;
  if (relativeGain < 0.20) {
    return {
      taskClass,
      recommendedN: 1,
      action: 'REVERT_TO_N1',
      relativeGain: Number(relativeGain.toFixed(4)),
      reason: 'GAIN_BELOW_20_PERCENT_THRESHOLD',
    };
  }
  return {
    taskClass,
    recommendedN: Math.max(2, Number(recent[recent.length - 1].workersCount || 2)),
    action: 'ALLOW_SWARM',
    relativeGain: Number(relativeGain.toFixed(4)),
    reason: 'VERIFIED_GAIN_GE_20_PERCENT',
  };
}

/**
 * Parallel write_set DAG scheduler: launches ALL eligible enabled + GREEN agents simultaneously
 * on disjoint write_sets, serializing overlapping paths and unmet DAG dependencies with no arbitrary 2-6 cap.
 */
export function scheduleParallelDagWave({
  tasks = [],
  agents = [],
  completedTaskIds = new Set(),
  activeTasks = [],
  resourceGovernor = null,
} = {}) {
  const completed = completedTaskIds instanceof Set ? completedTaskIds : new Set(completedTaskIds);
  const eligibleAgents = agents.filter(
    (a) => a && a.enabled === true && a.healthLight === 'GREEN' && (a.activeRuns ?? 0) < (a.maxConcurrent ?? 1)
  );
  const governorSlots = resourceGovernor
    ? resourceGovernor.computeAvailableSlots().allowedSlots
    : Number.POSITIVE_INFINITY;

  const assigned = [];
  const waiting = [];
  const lockedWriteSets = activeTasks.map((t) => ({ taskId: t.taskId, writeSet: t.writeSet || [] }));

  const isAgentCompatible = (agent, task) => {
    if (agent.isLead) {
      if (!agent.leadWriteCapable) return false;
      try {
        validateLeadWriteAssignment({
          agent,
          task,
          activeAssignments: lockedWriteSets,
          reviewer: task.reviewer || null,
        });
      } catch {
        return false;
      }
    }
    const reqCaps = Array.isArray(task.requiredCapabilities) ? task.requiredCapabilities : [];
    return reqCaps.every((c) => (agent.capabilities || []).includes(c));
  };

  // Pre-filter structurally blocked tasks before scarcity-first (MRV) agent allocation
  const candidateQueue = [];
  for (let idx = 0; idx < tasks.length; idx += 1) {
    const task = tasks[idx];
    const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
    const unmetDeps = deps.filter((d) => !completed.has(d));
    if (unmetDeps.length > 0) {
      waiting.push({ taskId: task.taskId, reason: 'UNMET_DAG_DEPENDENCY', unmetDeps });
      continue;
    }
    candidateQueue.push({ task, order: idx });
  }

  // MRV loop: always pick the remaining task with the fewest compatible remaining agents (> 0)
  // and pair it with the least-broad compatible agent so specialists are preserved for specialist tasks.
  while (candidateQueue.length > 0) {
    let bestTaskPos = -1;
    let bestAgentIdx = -1;
    let bestOptionCount = Number.POSITIVE_INFINITY;
    let deferredReason = null;

    for (let pos = candidateQueue.length - 1; pos >= 0; pos -= 1) {
      const { task } = candidateQueue[pos];
      const collision = lockedWriteSets.find((l) => writeSetsOverlap(task.writeSet || [], l.writeSet));
      if (collision) {
        waiting.push({ taskId: task.taskId, reason: 'WRITE_SET_CONFLICT', blockedByTaskId: collision.taskId });
        candidateQueue.splice(pos, 1);
        continue;
      }
      if (activeTasks.length + assigned.length >= governorSlots) {
        waiting.push({ taskId: task.taskId, reason: 'RESOURCE_GOVERNOR_LIMIT' });
        candidateQueue.splice(pos, 1);
        continue;
      }
      const compatIndices = [];
      for (let i = 0; i < eligibleAgents.length; i += 1) {
        if (isAgentCompatible(eligibleAgents[i], task)) compatIndices.push(i);
      }
      if (compatIndices.length === 0) {
        waiting.push({ taskId: task.taskId, reason: 'NO_ELIGIBLE_GREEN_ENABLED_AGENT' });
        candidateQueue.splice(pos, 1);
        continue;
      }
      if (
        compatIndices.length < bestOptionCount ||
        (compatIndices.length === bestOptionCount && bestTaskPos !== -1 && candidateQueue[pos].order < candidateQueue[bestTaskPos].order)
      ) {
        bestOptionCount = compatIndices.length;
        bestTaskPos = pos;
        // Pick compatible agent with fewest total capabilities so generalists aren't wasted on narrow tasks or vice-versa
        bestAgentIdx = compatIndices.reduce((bestIdx, candIdx) => {
          const bestCaps = (eligibleAgents[bestIdx].capabilities || []).length;
          const candCaps = (eligibleAgents[candIdx].capabilities || []).length;
          return candCaps < bestCaps ? candIdx : bestIdx;
        }, compatIndices[0]);
      }
    }

    if (bestTaskPos === -1) break;
    const { task } = candidateQueue.splice(bestTaskPos, 1)[0];
    const [agent] = eligibleAgents.splice(bestAgentIdx, 1);
    lockedWriteSets.push({ taskId: task.taskId, writeSet: task.writeSet || [] });
    assigned.push({
      taskId: task.taskId,
      providerId: agent.providerId,
      modelId: agent.modelId,
      writeSet: task.writeSet || [],
      isLeadSlice: Boolean(agent.isLead),
    });
    void deferredReason;
  }

  return { assigned, waiting, eligibleAgentsRemaining: eligibleAgents.length };
}
