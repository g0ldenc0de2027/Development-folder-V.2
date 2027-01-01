import crypto from 'node:crypto';

function ensureHexDigest(raw, fallbackInput = 'empty') {
  const s = String(raw ?? '').trim();
  if (/^[0-9a-fA-F]{7,64}$/.test(s)) return s.toLowerCase();
  return crypto.createHash('sha256').update(`${fallbackInput}:${s}`, 'utf8').digest('hex');
}

export function buildOrchResultV1({ run, task, assignment, outcome, headSha, resultPayload, errorCode }) {
  const mappedOutcome = outcome === 'SUCCEEDED' ? 'RESULT_REPORTED' : (outcome === 'UNKNOWN_PROCESS' ? 'UNKNOWN' : 'FAIL');
  const effectiveHead = ensureHexDigest(headSha || task?.head_sha, `head:${run?.run_id || ''}`);
  const payloadObj = resultPayload && typeof resultPayload === 'object' ? resultPayload : null;
  const diffDigest = ensureHexDigest(payloadObj?.diffDigest || payloadObj?.diff_digest || task?.diff_digest, `diff:${run?.run_id || ''}:${effectiveHead}`);
  const artifacts = Array.isArray(payloadObj?.artifacts)
    ? payloadObj.artifacts.filter((a) => a && typeof a === 'object' && a.id && a.path).map((a) => ({ id: String(a.id), path: String(a.path), digest: ensureHexDigest(a.digest, `${a.id}:${a.path}`) }))
    : [];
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
    trust: 'DATA',
  };
}

export function buildOrchReviewV1({ review, task, assignment, contextIsolated }) {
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
  return {
    schema_id: 'orch.review.v1',
    task_id: String(review?.task_id || task?.task_id || 'T-000'),
    verdict: ['APPROVE', 'CHANGES_REQUESTED', 'REJECT'].includes(review?.verdict) ? review.verdict : 'REJECT',
    tuple: {
      base_sha: ensureHexDigest(review?.base_sha || task?.base_sha, `base:${review?.task_id || ''}`),
      head_sha: ensureHexDigest(review?.head_sha || task?.head_sha, `head:${review?.task_id || ''}`),
      diff_digest: ensureHexDigest(review?.diff_digest, `diff:${review?.review_id || ''}`),
      spec_sha256: ensureHexDigest(task?.spec_sha256 || task?.spec_epoch, `spec_epoch:${review?.task_id || ''}`),
      policy_sha256: ensureHexDigest(review?.policy_sha256 || review?.spec_epoch || task?.spec_epoch, `policy_epoch:${review?.task_id || ''}`),
    },
    reviewer_principal: revProvider || 'unknown',
    vendor_family: revVendor,
    author_vendor_family: authVendor,
    self_review: false,
    independence: { score, axes: { provider: diffProvider, principal: diffPrincipal, binary: diffBinary, context: contextIsolated === true ? 1 : 0, lineage: revVendor !== authVendor ? 1 : 0 } },
    findings,
    not_checked: [],
  };
}
