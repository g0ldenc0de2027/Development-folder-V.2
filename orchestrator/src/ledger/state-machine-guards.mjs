import crypto from 'node:crypto';
import { ArbiterError, computeCardHash } from './db.mjs';
import { assertCrossVendorReviewEligible } from '../review/cross-review-engine.mjs';

function parseEventPayload(raw, eventId) {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" has invalid payload.`);
    }
    return parsed;
  } catch (err) {
    if (err instanceof ArbiterError) throw err;
    throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" has malformed payload JSON.`);
  }
}

function stableJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * Verifies an existing ledger event_id matches the expected operation, entity IDs, and payload fields.
 * Throws ERR_IDEMPOTENCY_CONFLICT (409) when the same eventId is reused with conflicting semantics.
 */
export function assertIdempotentEvent(db, {
  eventId,
  expectedEventType,
  expectedTaskId = null,
  expectedRunId = null,
  matchFields = null,
}) {
  if (!eventId) return null;
  const existing = db
    .prepare('SELECT seq, task_id, run_id, event_type, payload_json FROM events WHERE event_id = ?')
    .get(eventId);
  if (!existing) return null;

  const prevPayload = parseEventPayload(existing.payload_json, eventId);
  const conflict =
    (expectedEventType && existing.event_type !== expectedEventType)
    || (expectedTaskId !== null && existing.task_id !== expectedTaskId)
    || (expectedRunId !== null && existing.run_id !== expectedRunId)
    || (matchFields && Object.entries(matchFields).some(([k, v]) => (
      Object.prototype.hasOwnProperty.call(prevPayload, k)
      && stableJson(prevPayload[k]) !== stableJson(v)
    )));

  if (conflict) {
    throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" conflicts with existing record.`);
  }
  return { seq: existing.seq, prevPayload, row: existing };
}

/**
 * Loads a run, enforces optional allowedStates, and verifies ACTIVE assignment + fencing token.
 */
export function assertActiveRunFencing(ledger, runId, fencingToken, opName, allowedStates = null) {
  const run = ledger.getRun(runId);
  if (!run) {
    throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
  }
  if (Array.isArray(allowedStates) && !allowedStates.includes(run.state)) {
    throw new ArbiterError('ERR_INVALID_TRANSITION', 409, `Cannot run ${opName} on run "${runId}" in state "${run.state}".`);
  }
  const assignment = ledger.getAssignment(run.assignment_id);
  if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
    throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, `Stale fencing token on ${opName}.`);
  }
  return { run, assignment };
}

/**
 * Verifies assignment.lease_epoch matches the active coordinator lease epoch when one exists.
 */
export function assertActiveCoordinatorLeaseEpoch(ledger, assignment, opName, extraDetails = {}) {
  const activeLease = ledger.getCoordinatorLease();
  if (activeLease && Number(assignment.lease_epoch) !== Number(activeLease.lease_epoch)) {
    throw new ArbiterError('ERR_STALE_LEASE_EPOCH', 409, `Stale coordinator lease epoch on ${opName}.`, {
      ...extraDetails,
      expectedEpoch: Number(activeLease.lease_epoch),
      assignmentEpoch: Number(assignment.lease_epoch),
    });
  }
}

export function resolveDispatchCardHash({ task, taskId, operationKey, cardHash, permitRow, writeSet }) {
  const computedCardHash = computeCardHash({
    taskId,
    projectId: task.project_id,
    specEpoch: task.spec_epoch,
    baseSha: task.base_sha,
    writeSet,
  });
  const permitDispatchHash = computeCardHash({
    operationKey,
    projectId: task.project_id,
    taskId,
    specEpoch: task.spec_epoch,
    target: 'DISPATCH',
  });
  const legacyCardHash = computeCardHash({ taskId, writeSet, baseSha: task.base_sha });
  const isAuthorizedSupplied = !cardHash || cardHash === computedCardHash || cardHash === permitDispatchHash || cardHash === legacyCardHash;
  const resolvedCardHash = cardHash
    || (permitRow && permitRow.card_hash === permitDispatchHash ? permitDispatchHash : computedCardHash);
  return { computedCardHash, permitDispatchHash, legacyCardHash, isAuthorizedSupplied, resolvedCardHash };
}

export function hashCanonicalResultPayload(payload) {
  if (payload === null || payload === undefined) return null;
  return crypto.createHash('sha256').update(stableJson(payload), 'utf8').digest('hex');
}

export function evaluateReviewValidityImpl(task, latestAssignment, review, { contextIsolated = true } = {}) {
  const threshold = (task?.tier === 'C3' || task?.owner_role === 'LEAD_HYBRID' || task?.data_class === 'RESTRICTED') ? 0.85 : 0.65;
  if (!review || review.verdict !== 'APPROVE') {
    return { valid: false, reason: 'NOT_APPROVED', threshold };
  }
  if (!latestAssignment || review.assignment_id !== latestAssignment.assignment_id || ['EXPIRED', 'SUPERSEDED'].includes(latestAssignment.status)) {
    return { valid: false, reason: 'STALE_OR_EXPIRED_ASSIGNMENT', threshold };
  }
  if (Number(latestAssignment.revision_no) !== Number(task?.revision_count)) {
    return { valid: false, reason: 'REVISION_MISMATCH', threshold };
  }
  if (review.spec_epoch && task?.spec_epoch && review.spec_epoch !== task.spec_epoch) {
    return { valid: false, reason: 'SPEC_EPOCH_MISMATCH', threshold };
  }
  if (!task?.head_sha || !review.head_sha || review.head_sha !== task.head_sha) {
    return { valid: false, reason: 'HEAD_SHA_MISMATCH', threshold };
  }
  if (review.base_sha && task.base_sha && review.base_sha !== task.base_sha) {
    return { valid: false, reason: 'BASE_SHA_MISMATCH', threshold };
  }
  if (!String(review.diff_digest || '').trim()) {
    return { valid: false, reason: 'DIFF_DIGEST_MISSING', threshold };
  }
  const reviewerVendor = String(review.reviewer_vendor_family || '').trim().toLowerCase();
  const authorVendor = String(review.author_vendor_family || '').trim().toLowerCase();
  if (!reviewerVendor || !authorVendor || reviewerVendor === authorVendor) {
    return { valid: false, reason: 'SELF_REVIEW_OR_SAME_VENDOR', threshold };
  }
  if (latestAssignment.provider_id && review.reviewer_provider_id === latestAssignment.provider_id) {
    return { valid: false, reason: 'SAME_PROVIDER_REVIEW', threshold };
  }
  if (contextIsolated === false) {
    return { valid: false, reason: 'CONTEXT_NOT_ISOLATED', threshold };
  }
  const score = Number(review.independence_score);
  if (!Number.isFinite(score) || score < threshold) {
    return { valid: false, reason: 'INDEPENDENCE_SCORE_TOO_LOW', threshold };
  }
  return { valid: true, reason: null, threshold };
}

export function assertMergeTrainTransitionGate(db, { taskId, toState, effectiveTask, ownerApproved }) {
  if (toState !== 'READY_FOR_OWNER' && toState !== 'MERGED') return;
  const trainRow = db
    .prepare("SELECT * FROM merge_train WHERE task_id = ? AND head_sha = ? AND spec_epoch = ? AND status IN ('PASSED', 'MERGED') ORDER BY position DESC LIMIT 1")
    .get(taskId, effectiveTask.head_sha, effectiveTask.spec_epoch);
  if (!trainRow) {
    throw new ArbiterError(
      'ERR_MERGE_TRAIN_REQUIRED',
      409,
      `Cannot transition task "${taskId}" to ${toState} without a PASSED/MERGED merge_train entry for head_sha/spec_epoch.`,
      { taskId, toState, headSha: effectiveTask.head_sha, specEpoch: effectiveTask.spec_epoch }
    );
  }
  if (toState === 'MERGED' && ownerApproved !== true) {
    throw new ArbiterError(
      'ERR_OWNER_APPROVAL_REQUIRED',
      403,
      `Cannot transition task "${taskId}" to MERGED without explicit ownerApproved=true.`,
      { taskId, trainId: trainRow.train_id }
    );
  }
}

export function assertReviewApprovalGate({
  task,
  taskId,
  assignment,
  latestAssignment,
  assignmentId,
  reviewerProviderId,
  reviewerVendorFamily,
  authorVendorFamily,
  headSha,
  storedBaseSha,
  diffDigest,
  numericScore,
  contextIsolated,
  specSha256,
  policySha256,
}) {
  if (contextIsolated !== true) {
    throw new ArbiterError('ERR_REVIEW_CONTEXT_NOT_ISOLATED', 403, `APPROVE review for "${taskId}" requires isolated reviewer context.`);
  }
  if (specSha256 && task.spec_sha256 && String(specSha256).toLowerCase() !== String(task.spec_sha256).toLowerCase()) {
    throw new ArbiterError('ERR_REVIEW_SPEC_OR_POLICY_MISMATCH', 409, `Review specSha256 does not match task "${taskId}".`);
  }
  if (policySha256 && task.policy_sha256 && String(policySha256).toLowerCase() !== String(task.policy_sha256).toLowerCase()) {
    throw new ArbiterError('ERR_REVIEW_SPEC_OR_POLICY_MISMATCH', 409, `Review policySha256 does not match task "${taskId}".`);
  }
  const confLevel = task.tier === 'C3' ? 'C3' : (task.tier === 'C2' ? 'C2' : 'C1');
  const crossCheck = assertCrossVendorReviewEligible({
    taskId,
    author: { providerId: assignment.provider_id, vendorFamily: authorVendorFamily },
    reviewer: { providerId: reviewerProviderId, vendorFamily: reviewerVendorFamily },
    confidentialityLevel: confLevel,
    isLeadAuthored: task.owner_role === 'LEAD_HYBRID',
    contextIsolated: true,
    lineageShared: String(reviewerVendorFamily || '').trim().toLowerCase() === String(authorVendorFamily || '').trim().toLowerCase(),
    selfReview: assignment.provider_id === reviewerProviderId,
  });
  const effectiveIndScore = Number.isFinite(numericScore) ? Math.min(numericScore, crossCheck.score) : crossCheck.score;
  const validity = evaluateReviewValidityImpl(task, latestAssignment, {
    verdict: 'APPROVE',
    assignment_id: assignmentId,
    head_sha: headSha,
    base_sha: storedBaseSha,
    spec_epoch: task.spec_epoch,
    diff_digest: diffDigest,
    reviewer_vendor_family: reviewerVendorFamily,
    author_vendor_family: authorVendorFamily,
    reviewer_provider_id: reviewerProviderId,
    independence_score: effectiveIndScore,
  }, { contextIsolated });
  if (!validity.valid) {
    throw new ArbiterError(
      validity.reason === 'INDEPENDENCE_SCORE_TOO_LOW' ? 'ERR_INDEPENDENCE_SCORE_TOO_LOW' : 'ERR_REVIEW_INVALID',
      403,
      `Review cannot qualify for TRAIN_QUEUED (${validity.reason}; score=${effectiveIndScore}, threshold=${validity.threshold}).`,
      { taskId, reason: validity.reason, independenceScore: effectiveIndScore, threshold: validity.threshold }
    );
  }
}
