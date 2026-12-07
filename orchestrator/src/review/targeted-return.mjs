import { ArbiterError } from '../ledger/db.mjs';

/**
 * Targeted Return Protocol + Noise Filter:
 * Drops review remarks lacking (requirementId + file + line + evidence).
 * Returns structured passedAC[], failedAC[{ claimId, requirementId, file, line, evidence, deltaMarkerRequired }].
 */
export function buildTargetedReturnPacket({
  taskId,
  revision = 1,
  passedAc = [],
  findings = [],
  requireDeltaMarker = true,
} = {}) {
  if (!taskId) {
    throw new ArbiterError('ERR_INVALID_RETURN_TASK', 400, 'taskId is required for Targeted Return.');
  }

  const admitted = [];
  const droppedNoise = [];

  for (const f of Array.isArray(findings) ? findings : []) {
    const hasReq = typeof f?.requirementId === 'string' && f.requirementId.trim().length > 0;
    const hasFile = typeof f?.file === 'string' && f.file.trim().length > 0;
    const hasLine = Number.isInteger(f?.line) && f.line > 0;
    const hasEvidence = typeof f?.evidence === 'string' && f.evidence.trim().length > 0;

    if (!hasReq || !hasFile || !hasLine || !hasEvidence) {
      droppedNoise.push({
        claimId: f?.claimId || null,
        reason: 'NOISE_MISSING_REQUIREMENT_FILE_LINE_OR_EVIDENCE',
      });
      continue;
    }
    admitted.push({
      claimId: String(f.claimId || `CLAIM-${admitted.length + 1}`),
      requirementId: f.requirementId.trim(),
      file: f.file.trim(),
      line: f.line,
      evidence: f.evidence.trim(),
      severity: String(f.severity || 'P2'),
      deltaMarkerRequired: Boolean(requireDeltaMarker),
    });
  }

  return {
    taskId: String(taskId),
    revision,
    status: admitted.length === 0 ? 'APPROVED_CLEAN' : 'RETURN_FOR_TARGETED_FIX',
    passedAc: Array.isArray(passedAc) ? [...passedAc] : [],
    failedFindings: admitted,
    droppedNoise,
    requireDeltaMarker: Boolean(requireDeltaMarker),
  };
}
