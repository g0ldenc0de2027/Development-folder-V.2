function badge(id, label, shape, tone) {
  return Object.freeze({ id, label, shape, ariaLabel: `Provenance: ${label}`, tone });
}

export const PROVENANCE_BADGES = Object.freeze({
  AGENT_CLAIMED: badge('AGENT_CLAIMED', 'Agent claimed', 'circle', 'neutral'),
  PROVIDER_RECEIPT: badge('PROVIDER_RECEIPT', 'Provider receipt', 'square', 'info'),
  OWNER_ATTESTED: badge('OWNER_ATTESTED', 'Owner attested', 'diamond', 'accent'),
  INDEPENDENT_VERIFIED: badge('INDEPENDENT_VERIFIED', 'Independently verified', 'hexagon', 'success'),
  UNKNOWN: badge('UNKNOWN', 'Unknown', 'triangle', 'warning'),
});

export const DERIVED_LANES = Object.freeze(['Working', 'Needs You', 'In Review', 'Ready to Merge']);

const SHA256_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotateRight = (word, bits) => (word >>> bits) | (word << (32 - bits));

export function computeHbmsDigest(pr = {}) {
  const { headSha = '', baseSha = '', mergeResultSha = '', suiteRunId = '' } = pr;
  const input = new TextEncoder().encode(JSON.stringify([headSha, baseSha, mergeResultSha, suiteRunId]));
  const padded = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(input.length / 0x20000000));
  view.setUint32(padded.length - 4, input.length * 8);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const words = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15];
      const y = words[i - 2];
      const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      words[i] = words[i - 16] + sigma0 + words[i - 7] + sigma1;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choose + SHA256_CONSTANTS[i] + words[i]) >>> 0;
      const sigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      [a, b, c, d, e, f, g, h] = [(temp1 + sigma0 + majority) >>> 0, a, b, c, (d + temp1) >>> 0, e, f, g];
    }
    [a, b, c, d, e, f, g, h].forEach((word, index) => { hash[index] += word; });
  }
  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
}

export function evaluatePrApproveGate(pr = {}, visibleDigest = '') {
  const expectedDigest = computeHbmsDigest(pr);
  const reviewedHead = typeof pr.reviewedHeadSha === 'string' && pr.reviewedHeadSha.length > 0 ? pr.reviewedHeadSha : null;
  const currentHead = typeof pr.headSha === 'string' && pr.headSha.length > 0 ? pr.headSha : null;
  const digestRecorded = typeof visibleDigest === 'string' && visibleDigest.length === 64;
  const allowed = Boolean(reviewedHead && currentHead && reviewedHead === currentHead && digestRecorded && visibleDigest === expectedDigest);
  return { allowed, reason: allowed ? null : 'STALE_DIGEST_REQUIRES_REFRESH', expectedDigest, visibleDigest: visibleDigest || null };
}

export function computeHonestEta({
  completedWeight = 0, totalWeight = 0, remainingWeight, hasBaseline, pacePerDay,
  ownerAttentionMinutes, completedTasksCount,
} = {}) {
  const oarMeasured = typeof ownerAttentionMinutes === 'number'
    && Number.isFinite(ownerAttentionMinutes)
    && ownerAttentionMinutes >= 0;
  const oarMinutes = oarMeasured ? ownerAttentionMinutes : null;
  const oarTargetMax = 8;
  const oarHealthy = oarMeasured ? oarMinutes <= oarTargetMax : null;
  const cpao = oarMeasured && completedTasksCount > 0
    ? Number((oarMinutes / completedTasksCount).toFixed(2))
    : null;
  const attention = { oarMeasured, oarMinutes, oarTargetMax, oarHealthy, cpao };
  if (!hasBaseline || !(totalWeight > 0)) {
    return { status: 'NOT_ESTIMABLE', percentComplete: null, etaIso: null, ...attention };
  }
  const percentComplete = Math.min(100, Math.max(0, completedWeight / totalWeight * 100));
  const days = Math.max(0, remainingWeight ?? (totalWeight - completedWeight)) / pacePerDay;
  const eta = new Date(Date.now() + days * 86_400_000);
  const etaIso = pacePerDay > 0 && Number.isFinite(eta.getTime()) ? eta.toISOString() : null;
  return { status: 'ESTIMABLE', percentComplete, etaIso, ...attention };
}

const EXCEPTIONS = new Map([
  ['UNKNOWN_EFFECT', 'CRITICAL'], ['INDETERMINATE', 'CRITICAL'],
  ['BUDGET_EXCEEDED', 'HIGH'], ['NEEDS_YOU', 'HIGH'],
  ['REVIEW_OVERDUE', 'HIGH'], ['CONFLICT', 'CRITICAL'],
]);

const EVENT_LANES = new Map([
  ['READY_TO_MERGE', 'Ready to Merge'], ['PR_GREEN_CLEAN', 'Ready to Merge'],
  ['IN_REVIEW', 'In Review'], ['REVIEW_REQUESTED', 'In Review'], ['CROSS_VENDOR_REVIEW', 'In Review'],
  ['DISPATCHED', 'Working'], ['STARTED', 'Working'], ['HEARTBEAT', 'Working'], ['WORKING', 'Working'],
]);
const PRIORITY_ORDER = ['CRITICAL', 'P0', 'HIGH', 'P1', 'MEDIUM', 'P2', 'LOW', 'P3'];

function priorityRank(item) {
  const rank = PRIORITY_ORDER.indexOf(item.blockerPriority);
  return rank < 0 ? PRIORITY_ORDER.length : rank;
}

function taskEvents(task, events, allowUnscoped) {
  return events.filter(event => (
    (event.taskId == null ? allowUnscoped : event.taskId === task.id) &&
    event.source === 'ARBITER'
  ));
}

export function deriveTaskLane(task, events = []) {
  const whyChain = [];
  let lane = 'Working';
  let exceptionReason = null;
  let blockerPriority = null;
  let provenance = task.provenance;

  function apply(eventType, rule, ts = null) {
    if (eventType === 'EXCEPTION_RESOLVED' || eventType === 'RESOLVED') {
      exceptionReason = null;
      blockerPriority = null;
      lane = 'Working';
      whyChain.push({ step: whyChain.length + 1, rule, eventType, ts });
      return;
    }
    if (exceptionReason && !EXCEPTIONS.has(eventType)) {
      // Unresolved ARBITER exception cannot be cleared implicitly by subsequent non-resolution events.
      whyChain.push({ step: whyChain.length + 1, rule: 'EXCEPTION_STILL_OPEN', eventType, ts });
      return;
    }
    exceptionReason = EXCEPTIONS.has(eventType) ? eventType : exceptionReason;
    blockerPriority = EXCEPTIONS.get(eventType) ?? blockerPriority;
    lane = exceptionReason ? 'Needs You' : EVENT_LANES.get(eventType);
    whyChain.push({ step: whyChain.length + 1, rule, eventType, ts });
  }

  apply('WORKING',
    task.activeRun && !task.activeRun.terminal ? 'ACTIVE_NON_TERMINAL_RUN' : 'DEFAULT_WORKING_LANE');
  if (task.crossVendorReviewPassed) {
    apply('CROSS_VENDOR_REVIEW', 'CROSS_VENDOR_REVIEW_PASSED');
  } else if (task.inReview) {
    apply('REVIEW_REQUESTED', 'AWAITING_CROSS_VENDOR_REVIEW');
  }

  for (const event of taskEvents(task, events, true)) {
    const eventType = event.type ?? event.eventType;
    if (eventType !== 'EXCEPTION_RESOLVED' && eventType !== 'RESOLVED' && !EXCEPTIONS.has(eventType) && !EVENT_LANES.has(eventType)) continue;
    apply(eventType, 'ARBITER_EVENT', event.ts ?? null);
    provenance = event.provenance ?? provenance;
  }

  const flags = [
    [task.hasConflict, 'CONFLICT'],
    [task.effectState === 'UNKNOWN_EFFECT', 'UNKNOWN_EFFECT'],
    [task.effectState === 'INDETERMINATE', 'INDETERMINATE'],
    [task.budgetExceeded, 'BUDGET_EXCEEDED'],
    [task.reviewOverdue, 'REVIEW_OVERDUE'],
  ];
  // Record all current exceptions and keep the highest priority as the jump target.
  const activeFlags = flags.filter(([active]) => active).reverse();
  for (const [, eventType] of activeFlags) {
    if (priorityRank({ blockerPriority: EXCEPTIONS.get(eventType) }) > priorityRank({ blockerPriority })) {
      whyChain.push({ step: whyChain.length + 1, rule: 'ACTIVE_EXCEPTION_FLAG', eventType, ts: null });
    } else {
      apply(eventType, 'ACTIVE_EXCEPTION_FLAG');
    }
  }

  return {
    lane, exceptionReason, blockerPriority, whyChain,
    provenanceBadge: Object.hasOwn(PROVENANCE_BADGES, provenance)
      ? PROVENANCE_BADGES[provenance] : PROVENANCE_BADGES.UNKNOWN,
    blockerJumpTarget: exceptionReason ? { kind: 'task', id: task.id } : null,
  };
}

export function deriveCockpitState({
  tasks = [], events = [], pullRequests = [], budgets = {}, bugItems = [], baseline = {},
} = {}) {
  const lanes = Object.fromEntries(DERIVED_LANES.map(lane => [lane, []]));
  for (const task of tasks) {
    const budget = Object.hasOwn(budgets, task.id) ? budgets[task.id] : null;
    const derived = deriveTaskLane({
      ...task, budgetExceeded: task.budgetExceeded || budget?.exceeded === true,
    }, taskEvents(task, events, tasks.length === 1));
    lanes[derived.lane].push({ ...task, ...derived });
  }
  const exceptionQueue = [...lanes['Needs You']].sort((a, b) => priorityRank(a) - priorityRank(b));
  const bugBlockers = [];
  const bugs = bugItems.map(bug => {
    const closed = bug.closed === true || ['CLOSED', 'RESOLVED'].includes(String(bug.status).toUpperCase());
    const rec = Number.isInteger(bug.recurrenceCount) ? bug.recurrenceCount : 0;
    const barrierOk = bug.structuralBarrier && typeof bug.structuralBarrier.id === 'string' && bug.structuralBarrier.id.length > 0 && bug.structuralBarrier.verified === true;
    const closureViolation = closed && rec >= 2 && !barrierOk;
    if ((bug.priority !== 'P0' || closed) && !closureViolation) return { ...bug };
    const blocked = { ...bug, status: 'RELEASE_BLOCKED', closureViolation };
    bugBlockers.push({
      ...blocked, blockerPriority: bug.priority || 'P0', blockerJumpTarget: { kind: 'bug', id: bug.id ?? bug.bugId },
    });
    return blocked;
  });
  const blockers = [...exceptionQueue, ...bugBlockers].sort((a, b) => priorityRank(a) - priorityRank(b));
  const prs = pullRequests.map(pr => {
    const approveGate = evaluatePrApproveGate(pr, pr.visibleDigest);
    return { ...pr, digest: approveGate.expectedDigest, approveGate };
  });
  const oar = computeHonestEta({
    ...baseline,
    ownerAttentionMinutes: baseline.ownerAttentionMinutes ?? budgets.ownerAttentionMinutes,
    completedTasksCount: baseline.completedTasksCount ?? budgets.completedTasksCount,
  });
  return { lanes, exceptionQueue, releaseBlockedByP0: bugBlockers.length > 0, blockers, bugs, oar, prs };
}
