import { ArbiterError } from '../ledger/db.mjs';

const REACTION_ROUTES = Object.freeze({
  ci_failure: { targetStatus: 'FIX_REQUIRED', notifyOwner: true, consumeLlmTokens: 0 },
  review_changes_requested: { targetStatus: 'TARGETED_RETURN', notifyOwner: true, consumeLlmTokens: 0 },
  merge_conflict: { targetStatus: 'REBASE_REQUIRED', notifyOwner: true, consumeLlmTokens: 0 },
  ci_green_reviewed: { targetStatus: 'TRAIN_QUEUED', notifyOwner: false, consumeLlmTokens: 0 },
});

/**
 * Deterministic 0-LLM-token Reactions Router mapping CI, review, and merge events directly to run/branch owner.
 */
export function routeDeterministicReaction(event = {}) {
  const type = String(event?.eventType || '');
  const rule = Object.hasOwn(REACTION_ROUTES, type) ? REACTION_ROUTES[type] : null;
  if (!rule) {
    throw new ArbiterError('ERR_UNKNOWN_REACTION_EVENT', 400, `Unsupported deterministic reaction event "${type}".`);
  }
  if (!event.runId || !event.ownerAgent) {
    throw new ArbiterError('ERR_REACTION_MISSING_TARGET', 400, 'runId and ownerAgent are required for Reactions routing.');
  }
  if (type === 'ci_green_reviewed' && event.reviewCertificate?.eligibleForTrainQueued !== true) {
    throw new ArbiterError('ERR_TRAIN_ADMISSION_REQUIRES_CROSS_REVIEW', 403, 'Cannot transition to TRAIN_QUEUED without verified cross-vendor review certificate.');
  }
  return {
    eventType: type,
    runId: String(event.runId),
    taskId: event.taskId ? String(event.taskId) : null,
    branch: event.branch ? String(event.branch) : null,
    routedToAgent: String(event.ownerAgent),
    nextState: rule.targetStatus,
    notifyOwner: rule.notifyOwner,
    llmTokensUsed: 0,
    details: String(event.summary || ''),
  };
}
