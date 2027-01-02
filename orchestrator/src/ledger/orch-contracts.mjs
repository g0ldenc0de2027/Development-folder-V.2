import crypto from 'node:crypto';

function requireHexDigestOrNull(raw) {
  const s = String(raw ?? '').trim();
  if (/^[0-9a-fA-F]{7,64}$/.test(s)) return s.toLowerCase();
  return null;
}

export function buildOrchResultV1({ run, task, assignment, outcome, headSha, resultPayload, errorCode }) {
  const mappedOutcome = outcome === 'SUCCEEDED' ? 'RESULT_REPORTED' : (outcome === 'UNKNOWN_PROCESS' ? 'UNKNOWN' : 'FAIL');
  const effectiveHead = requireHexDigestOrNull(headSha || task?.head_sha);
  const payloadObj = resultPayload && typeof resultPayload === 'object' ? resultPayload : null;
  const diffDigest = requireHexDigestOrNull(payloadObj?.diffDigest || payloadObj?.diff_digest || task?.diff_digest);
  const artifacts = Array.isArray(payloadObj?.artifacts)
    ? payloadObj.artifacts
      .filter((a) => a && typeof a === 'object' && a.id && a.path)
      .map((a) => ({ id: String(a.id), path: String(a.path), digest: requireHexDigestOrNull(a.digest) }))
    : [];
  const missingEvidence = [];
  if (!effectiveHead) missingEvidence.push('head_sha');
  if (!diffDigest) missingEvidence.push('diff_digest');
  return {
    schema_id: 'orch.result.v1',
    task_id: String(task?.task_id || run?.task_id || 'T-000'),
    attempt_no: Math.max(1, Math.floor(Number(assignment?.attempt_no) || 1)),
    revision: Math.max(1, Math.floor((Number(task?.revision_count) || 0) + 1)),
    outcome: mappedOutcome,
    head_sha: effectiveHead,
    diff_digest: diffDigest,
    artifacts,
    handoff: { done: outcome === 'SUCCEEDED' ? [`run:${run?.run_id || 'unknown'}`] : [], notes: [], concerns: [], deviations: [], findings: errorCode ? [String(errorCode)] : [] },
    outstanding_effects: task?.effect_state && task.effect_state !== 'NONE' ? [String(task.effect_state)] : [],
    ...(missingEvidence.length > 0 ? { missing_evidence: missingEvidence } : {}),
    trust: 'DATA',
  };
}

export function buildOrchReviewV1({ review, task, assignment, contextIsolated, specSha256: argSpecSha = null, policySha256: argPolicySha = null }) {
  const score = Math.max(0, Math.min(1, Number(review?.independence_score) || 0));
  const revVendor = String(review?.reviewer_vendor_family || '').trim().toLowerCase();
  const authVendor = String(review?.author_vendor_family || '').trim().toLowerCase();
  const revProvider = String(review?.reviewer_provider_id || '').trim();
  const assignProvider = String(assignment?.provider_id || '').trim();
  if (!revVendor || !authVendor || revVendor === authVendor || (revProvider && assignProvider && revProvider === assignProvider)) return null;
  const diffProvider = assignProvider && revProvider && assignProvider !== revProvider ? 1 : 0;
  const diffPrincipal = review?.reviewer_principal && assignment?.principal_id ? (String(review.reviewer_principal) !== String(assignment.principal_id) ? 1 : 0) : diffProvider;
  const diffBinary = review?.reviewer_binary && assignment?.binary_id ? (String(review.reviewer_binary) !== String(assignment.binary_id) ? 1 : 0) : 0;
  let rawFindings = Array.isArray(review?.findings) ? review.findings : [];
  if (!rawFindings.length && typeof review?.findings_json === 'string') {
    try { const p = JSON.parse(review.findings_json); rawFindings = Array.isArray(p) ? p : []; } catch { rawFindings = []; }
  }
  const findings = rawFindings.filter((f) => f && typeof f === 'object').map((f) => {
    const sev = String(f.severity || 'minor').toLowerCase();
    return {
      requirement_id: String(f.requirement_id || f.requirementId || task?.task_id || 'UNSPECIFIED'),
      severity: ['blocker', 'major', 'minor'].includes(sev) ? sev : 'minor',
      file: String(f.file || 'unknown'),
      line: Math.max(1, Math.floor(Number(f.line) || 1)),
      evidence: String(f.evidence || f.message || 'unspecified'),
    };
  });
  const baseSha = requireHexDigestOrNull(review?.base_sha || task?.base_sha);
  const headSha = requireHexDigestOrNull(review?.head_sha || task?.head_sha);
  const diffDigest = requireHexDigestOrNull(review?.diff_digest);
  const specSha256 = requireHexDigestOrNull(argSpecSha || task?.spec_sha256);
  const policySha256 = requireHexDigestOrNull(argPolicySha || review?.policy_sha256);
  const notChecked = [];
  if (!baseSha) notChecked.push('base_sha');
  if (!headSha) notChecked.push('head_sha');
  if (!diffDigest) notChecked.push('diff_digest');
  if (!specSha256) notChecked.push('spec_sha256');
  if (!policySha256) notChecked.push('policy_sha256');
  return {
    schema_id: 'orch.review.v1',
    task_id: String(review?.task_id || task?.task_id || 'T-000'),
    verdict: ['APPROVE', 'CHANGES_REQUESTED', 'REJECT'].includes(review?.verdict) ? review.verdict : 'REJECT',
    tuple: {
      base_sha: baseSha,
      head_sha: headSha,
      diff_digest: diffDigest,
      spec_sha256: specSha256,
      policy_sha256: policySha256,
    },
    reviewer_principal: revProvider || 'unknown',
    vendor_family: revVendor,
    author_vendor_family: authVendor,
    self_review: false,
    independence: { score, axes: { provider: diffProvider, principal: diffPrincipal, binary: diffBinary, context: contextIsolated === true ? 1 : 0, lineage: revVendor !== authVendor ? 1 : 0 } },
    findings,
    not_checked: notChecked,
  };
}
