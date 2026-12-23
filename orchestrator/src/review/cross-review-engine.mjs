import { ArbiterError } from '../ledger/db.mjs';

/**
 * Computes 5-axis Independence Score for cross-vendor review:
 * 0.30*ProviderFamily + 0.20*Principal + 0.15*Binary + 0.25*ContextIsolation + 0.10*Lineage
 */
function normId(val) {
  return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

export function computeFiveAxisIndependenceScore({
  author = {},
  reviewer = {},
  contextIsolated = false,
  lineageShared = true,
} = {}) {
  const aVendor = normId(author.vendorFamily);
  const rVendor = normId(reviewer.vendorFamily);
  const aProvider = normId(author.providerId);
  const rProvider = normId(reviewer.providerId);
  const aBinary = normId(author.binaryId);
  const rBinary = normId(reviewer.binaryId);
  const providerFamily = aVendor && rVendor && aVendor !== rVendor ? 1 : 0;
  const principal = aProvider && rProvider && aProvider !== rProvider ? 1 : 0;
  const binary = aBinary && rBinary && aBinary !== rBinary ? 1 : 0;
  const ctx = contextIsolated === true ? 1 : 0;
  const lineage = lineageShared === false ? 1 : 0;

  const score =
    0.30 * providerFamily +
    0.20 * principal +
    0.15 * binary +
    0.25 * ctx +
    0.10 * lineage;

  return {
    score: Number(score.toFixed(4)),
    axes: { providerFamily, provider: providerFamily, principal, binary, contextIsolation: ctx, context: ctx, lineage },
  };
}

/**
 * Strips author justification/chat transcripts so reviewers inspect an anonymized clean bundle only.
 */
export function buildAnonymizedReviewBundle({ taskId, specText = '', acceptanceCriteria = [], diff = '', oracleReport = null } = {}) {
  return Object.freeze({
    taskId: String(taskId || ''),
    specText: String(specText || ''),
    acceptanceCriteria: Array.isArray(acceptanceCriteria) ? [...acceptanceCriteria] : [],
    diff: String(diff || ''),
    oracleReport: oracleReport ? { ...oracleReport } : null,
    // Intentionally excludes authorProvider, authorChatTranscript, and justifications
  });
}

/**
 * Rubber-Stamp Detector + seeded-defect calibration check (healthy corridor 60-85%; alert > 95%).
 */
export function evaluateReviewerCalibration({ approvals = 0, totalReviews = 0, seededDefectsCaught = 0, seededDefectsTotal = 0 } = {}) {
  const total = Math.max(0, Number(totalReviews) || 0);
  const approved = Math.max(0, Number(approvals) || 0);
  if (total === 0) {
    return { status: 'CALIBRATING', approvalRate: 0, rubberStampAlert: false, catchRate: null };
  }
  const approvalRate = approved / total;
  const catchRate = seededDefectsTotal > 0 ? seededDefectsCaught / seededDefectsTotal : null;
  const rubberStampAlert = (total >= 10 && approvalRate > 0.95) || (seededDefectsTotal >= 3 && catchRate < 0.70);
  return {
    status: rubberStampAlert ? 'RUBBER_STAMP_QUARANTINED' : (approvalRate >= 0.60 && approvalRate <= 0.85 ? 'HEALTHY_CORRIDOR' : 'OUTSIDE_CORRIDOR'),
    approvalRate: Number(approvalRate.toFixed(4)),
    catchRate: catchRate === null ? null : Number(catchRate.toFixed(4)),
    rubberStampAlert,
  };
}

/**
 * Two-level cross-vendor review gate preventing TRAIN_QUEUED transitions with self_review or low independence.
 */
export function assertCrossVendorReviewEligible({
  taskId,
  author = {},
  reviewer = {},
  confidentialityLevel = 'C1',
  isLeadAuthored = false,
  contextIsolated = false,
  lineageShared = false,
  selfReview = false,
} = {}) {
  if (selfReview === true || (normId(author.providerId) && normId(author.providerId) === normId(reviewer.providerId))) {
    throw new ArbiterError('ERR_SELF_REVIEW_FORBIDDEN', 403, `Task "${taskId}" cannot enter TRAIN_QUEUED with self_review.`);
  }
  if (contextIsolated !== true) {
    throw new ArbiterError('ERR_REVIEW_CONTEXT_NOT_ISOLATED', 403, `Reviewer context for "${taskId}" must be isolated.`);
  }
  const highTrust = confidentialityLevel === 'C2' || confidentialityLevel === 'C3' || isLeadAuthored;
  if (highTrust && (!normId(author.vendorFamily) || !normId(reviewer.vendorFamily) || normId(author.vendorFamily) === normId(reviewer.vendorFamily))) {
    throw new ArbiterError(
      'ERR_SAME_VENDOR_FAMILY_FORBIDDEN',
      403,
      `Task "${taskId}" (${confidentialityLevel}${isLeadAuthored ? '/Lead' : ''}) requires distinct vendor_family for review.`
    );
  }
  const threshold = (confidentialityLevel === 'C3' || isLeadAuthored) ? 0.85 : 0.65;
  const ind = computeFiveAxisIndependenceScore({ author, reviewer, contextIsolated, lineageShared });
  if (ind.score < threshold) {
    throw new ArbiterError(
      'ERR_INDEPENDENCE_SCORE_TOO_LOW',
      403,
      `Independence score ${ind.score} is below threshold ${threshold} for "${taskId}".`,
      ind
    );
  }
  return { eligibleForTrainQueued: true, threshold, ...ind };
}
