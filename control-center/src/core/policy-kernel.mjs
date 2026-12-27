import crypto from 'node:crypto';

function canonicalizeJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const EFFECT_CLASSES = Object.freeze([
  'E0_NONE',
  'E1_DRAFT_ISOLATED',
  'E2_LOCAL_STATE',
  'E3_EXTERNAL_REVERSIBLE',
  'E4_EXTERNAL_COMMITTING',
]);

export const POLICY_EVIDENCE_CHECKS = Object.freeze([
  'EMERGENCY_NORMAL',
  'ADAPTER_ALLOWED',
  'SESSION_RUNNING',
  'SESSION_ABSENT',
  'ROUTE_BOUND',
  'CAPACITY_FRESH',
  'OPERATION_ABSENT',
  'OPERATION_UNRESOLVED',
  'CHECKPOINT_ACTIVE',
  'RESOURCE_STATE_ALLOWED',
  'RESOURCE_BINDING_VALID',
]);

export const POLICY_REASON_CODES = Object.freeze([
  'REQUEST_INVALID',
  'ACTION_NOT_ALLOWED',
  'ROLE_NOT_ALLOWED',
  'CAPABILITY_MISSING',
  'RESOURCE_TYPE_NOT_ALLOWED',
  'PROJECT_SCOPE_MISMATCH',
  'EFFECT_CLASS_NOT_ALLOWED',
  'EMERGENCY_STOP_ACTIVE',
  'ADAPTER_NOT_ALLOWED',
  'SESSION_NOT_RUNNING',
  'ROUTE_BINDING_MISMATCH',
  'CAPACITY_EVIDENCE_STALE',
  'OPERATION_ALREADY_EXISTS',
  'OPERATION_NOT_RECONCILABLE',
  'SESSION_ALREADY_EXISTS',
  'CHECKPOINT_NOT_ACTIVE',
  'RESOURCE_STATE_INVALID',
  'RESOURCE_BINDING_MISMATCH',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'APPROVAL_REVOKED',
  'APPROVAL_BINDING_MISMATCH',
]);

export const DEFAULT_CONTROL_CENTER_POLICY = Object.freeze({
  schemaVersion: '1.0.0',
  policyId: 'DF-CONTROL-CENTER-POLICY',
  policyVersion: '1.0.0',
  projectId: 'v2:main',
  actions: Object.freeze({
    'tool:read': Object.freeze({
      subjectRoles: Object.freeze(['OWNER', 'OPERATOR', 'AGENT', 'SYSTEM']),
      requiredCapabilities: Object.freeze([]),
      resourceTypes: Object.freeze(['TOOL']),
      effectClasses: Object.freeze(['E0_NONE']),
      adapterIds: Object.freeze([]),
      evidenceChecks: Object.freeze([]),
      obligations: Object.freeze([]),
    }),
    'tool:draft': Object.freeze({
      subjectRoles: Object.freeze(['OWNER', 'OPERATOR', 'AGENT']),
      requiredCapabilities: Object.freeze(['tool:write']),
      resourceTypes: Object.freeze(['TOOL']),
      effectClasses: Object.freeze(['E1_DRAFT_ISOLATED']),
      adapterIds: Object.freeze([]),
      evidenceChecks: Object.freeze(['EMERGENCY_NORMAL']),
      obligations: Object.freeze(['AUDIT_LOG']),
    }),
    'tool:write': Object.freeze({
      subjectRoles: Object.freeze(['OWNER', 'OPERATOR']),
      requiredCapabilities: Object.freeze(['tool:write']),
      resourceTypes: Object.freeze(['TOOL']),
      effectClasses: Object.freeze(['E2_LOCAL_STATE']),
      adapterIds: Object.freeze([]),
      evidenceChecks: Object.freeze(['EMERGENCY_NORMAL']),
      obligations: Object.freeze(['AUDIT_LOG']),
    }),
    'tool:external_reversible': Object.freeze({
      subjectRoles: Object.freeze(['OWNER', 'OPERATOR']),
      requiredCapabilities: Object.freeze(['tool:external']),
      resourceTypes: Object.freeze(['TOOL']),
      effectClasses: Object.freeze(['E3_EXTERNAL_REVERSIBLE']),
      adapterIds: Object.freeze([]),
      evidenceChecks: Object.freeze(['EMERGENCY_NORMAL', 'RESOURCE_BINDING_VALID']),
      obligations: Object.freeze(['AUDIT_LOG', 'RECONCILE_CAPABLE']),
    }),
    'tool:confirmed_write': Object.freeze({
      subjectRoles: Object.freeze(['OWNER']),
      requiredCapabilities: Object.freeze(['tool:confirm']),
      resourceTypes: Object.freeze(['TOOL']),
      effectClasses: Object.freeze(['E4_EXTERNAL_COMMITTING']),
      adapterIds: Object.freeze([]),
      evidenceChecks: Object.freeze(['EMERGENCY_NORMAL']),
      obligations: Object.freeze(['AUDIT_LOG', 'OWNER_APPROVAL']),
    }),
  }),
});

export function policyValueDigest(value) {
  return crypto.createHash('sha256').update(canonicalizeJson(value ?? null), 'utf8').digest('hex');
}

function addReason(reasons, code) {
  if (!reasons.includes(code)) reasons.push(code);
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((item) => typeof item === 'string' && item.length > 0);
}

function isValidPolicy(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false;
  if (policy.schemaVersion !== '1.0.0') return false;
  if (typeof policy.policyId !== 'string' || !policy.policyId) return false;
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion) return false;
  if (typeof policy.projectId !== 'string' || !policy.projectId) return false;
  if (!policy.actions || typeof policy.actions !== 'object' || Array.isArray(policy.actions)) return false;
  for (const [, rule] of Object.entries(policy.actions)) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
    if (!isStringArray(rule.subjectRoles) || rule.subjectRoles.length === 0) return false;
    if (!isStringArray(rule.requiredCapabilities)) return false;
    if (!isStringArray(rule.resourceTypes) || rule.resourceTypes.length === 0) return false;
    if (!Array.isArray(rule.effectClasses) || rule.effectClasses.length === 0 || !rule.effectClasses.every((e) => EFFECT_CLASSES.includes(e))) return false;
    if (!isStringArray(rule.adapterIds)) return false;
    if (!Array.isArray(rule.evidenceChecks) || !rule.evidenceChecks.every((c) => POLICY_EVIDENCE_CHECKS.includes(c))) return false;
    if (!isStringArray(rule.obligations)) return false;
  }
  return true;
}

/**
 * Trusted server-side single-use approval store for E4/OWNER_APPROVAL enforcement (P1-03).
 */
export function createMemoryApprovalStore({ nowFn = null } = {}) {
  if (typeof nowFn !== 'function') {
    throw new Error('APPROVAL_CLOCK_REQUIRED');
  }
  const records = new Map();

  return {
    issue({
      approvalId = `apr_${crypto.randomBytes(12).toString('hex')}`,
      issuer = 'owner-control-plane',
      projectId = 'v2:main',
      bindingDigest,
      policyVersion = '1.0.0',
      ttlMs = 300_000,
    } = {}) {
      if (typeof approvalId !== 'string' || !approvalId || typeof bindingDigest !== 'string' || !/^[0-9a-f]{64}$/.test(bindingDigest)) {
        throw new Error('APPROVAL_ISSUE_INVALID');
      }
      const now = Number(nowFn());
      if (!Number.isFinite(now) || !Number.isFinite(Number(ttlMs)) || Number(ttlMs) <= 0) {
        throw new Error('APPROVAL_CLOCK_INVALID');
      }
      const rec = {
        approvalId,
        issuer,
        projectId,
        bindingDigest,
        policyVersion,
        issuedAtMs: now,
        expiresAtMs: now + Math.floor(Number(ttlMs)),
        revoked: false,
        consumed: false,
      };
      records.set(approvalId, rec);
      return Object.freeze({ ...rec });
    },
    revoke(approvalId) {
      const rec = records.get(approvalId);
      if (!rec) return false;
      rec.revoked = true;
      return true;
    },
    verifyAndConsume(approvalId, { expectedBindingDigest, expectedProjectId, expectedPolicyVersion, consume = true } = {}) {
      const rec = records.get(approvalId);
      if (!rec) return { ok: false, reason: 'APPROVAL_REQUIRED' };
      const now = Number(nowFn());
      if (!Number.isFinite(now) || now < rec.issuedAtMs || now >= rec.expiresAtMs) {
        return { ok: false, reason: 'APPROVAL_EXPIRED' };
      }
      if (rec.revoked) return { ok: false, reason: 'APPROVAL_REVOKED' };
      if (rec.consumed) return { ok: false, reason: 'APPROVAL_REVOKED' };
      if (rec.projectId !== expectedProjectId || rec.policyVersion !== expectedPolicyVersion || rec.bindingDigest !== expectedBindingDigest) {
        return { ok: false, reason: 'APPROVAL_BINDING_MISMATCH' };
      }
      if (consume) rec.consumed = true;
      return { ok: true, approval: Object.freeze({ ...rec }) };
    },
  };
}

function evaluateEvidenceChecks(rule, evidence, reasons) {
  for (const check of rule.evidenceChecks) {
    switch (check) {
      case 'EMERGENCY_NORMAL':
        if (evidence.emergencyState !== 'NORMAL') addReason(reasons, 'EMERGENCY_STOP_ACTIVE');
        break;
      case 'ADAPTER_ALLOWED':
        if (!evidence.adapterId || (rule.adapterIds.length > 0 && !rule.adapterIds.includes(evidence.adapterId))) {
          addReason(reasons, 'ADAPTER_NOT_ALLOWED');
        }
        break;
      case 'SESSION_RUNNING':
        if (evidence.sessionStatus !== 'RUNNING') addReason(reasons, 'SESSION_NOT_RUNNING');
        break;
      case 'SESSION_ABSENT':
        if (evidence.sessionStatus !== 'ABSENT') addReason(reasons, 'SESSION_ALREADY_EXISTS');
        break;
      case 'ROUTE_BOUND':
        if (evidence.routeMatchesTask !== true) addReason(reasons, 'ROUTE_BINDING_MISMATCH');
        break;
      case 'CAPACITY_FRESH':
        if (evidence.capacityFresh !== true) addReason(reasons, 'CAPACITY_EVIDENCE_STALE');
        break;
      case 'OPERATION_ABSENT':
        if (evidence.operationState !== 'ABSENT') addReason(reasons, 'OPERATION_ALREADY_EXISTS');
        break;
      case 'OPERATION_UNRESOLVED':
        if (evidence.operationState !== 'UNRESOLVED') addReason(reasons, 'OPERATION_NOT_RECONCILABLE');
        break;
      case 'CHECKPOINT_ACTIVE':
        if (evidence.checkpointActive !== true) addReason(reasons, 'CHECKPOINT_NOT_ACTIVE');
        break;
      case 'RESOURCE_STATE_ALLOWED':
        if (evidence.resourceStateAllowed !== true) addReason(reasons, 'RESOURCE_STATE_INVALID');
        break;
      case 'RESOURCE_BINDING_VALID':
        if (evidence.resourceBindingValid !== true) addReason(reasons, 'RESOURCE_BINDING_MISMATCH');
        break;
      default:
        addReason(reasons, 'REQUEST_INVALID');
        break;
    }
  }
}

export function evaluatePolicyKernel(
  request,
  policy = DEFAULT_CONTROL_CENTER_POLICY,
  { approvalStore = null, consumeApproval = false, nowMs = null } = {},
) {
  const policyValid = isValidPolicy(policy);
  const safePolicy = policyValid ? policy : { policyId: 'INVALID_POLICY', policyVersion: '0.0.0', projectId: '', actions: {} };
  const policyDigest = policyValueDigest(policy ?? null);
  const req = request && typeof request === 'object' ? request : null;
  const reasons = [];
  let obligations = [];

  const subject = req?.subject && typeof req.subject === 'object' ? req.subject : {};
  const resource = req?.resource && typeof req.resource === 'object' ? req.resource : {};
  const evidence = req?.evidence && typeof req.evidence === 'object' ? req.evidence : {};
  const approval = req?.approval && typeof req.approval === 'object' ? req.approval : null;

  const subjectDigest = policyValueDigest(subject);
  const resourceDigest = policyValueDigest(resource);
  const evidenceDigest = policyValueDigest(evidence);
  const approvalBindingDigest = policyValueDigest({
    action: req?.action ?? null,
    effectClass: req?.effectClass ?? null,
    subjectDigest,
    resourceDigest,
    payloadDigest: evidence?.payloadDigest ?? null,
  });
  const requestDigest = policyValueDigest({
    schemaVersion: req?.schemaVersion ?? null,
    action: req?.action ?? null,
    effectClass: req?.effectClass ?? null,
    subjectDigest,
    resourceDigest,
    evidenceDigest,
    approval: approval ? {
      approvalId: approval.approvalId ?? null,
      bindingDigest: approval.bindingDigest ?? null,
    } : null,
  });

  if (!policyValid) {
    addReason(reasons, 'REQUEST_INVALID');
  } else if (
    !req
    || req.schemaVersion !== '1.0.0'
    || typeof req.action !== 'string'
    || !req.action
    || !EFFECT_CLASSES.includes(req.effectClass)
    || typeof subject.subjectId !== 'string'
    || !subject.subjectId
    || typeof subject.role !== 'string'
    || !Array.isArray(subject.capabilities)
    || typeof resource.resourceType !== 'string'
    || !resource.resourceType
    || typeof resource.resourceId !== 'string'
    || !resource.resourceId
  ) {
    addReason(reasons, 'REQUEST_INVALID');
  } else {
    const rule = Object.hasOwn(safePolicy.actions, req.action) ? safePolicy.actions[req.action] : null;
    if (!rule) {
      addReason(reasons, 'ACTION_NOT_ALLOWED');
    } else {
      obligations = [...rule.obligations];
      if (!rule.subjectRoles.includes(subject.role)) {
        addReason(reasons, 'ROLE_NOT_ALLOWED');
      }
      for (const cap of rule.requiredCapabilities) {
        if (!subject.capabilities.includes(cap)) {
          addReason(reasons, 'CAPABILITY_MISSING');
          break;
        }
      }
      if (!rule.resourceTypes.includes(resource.resourceType)) {
        addReason(reasons, 'RESOURCE_TYPE_NOT_ALLOWED');
      }
      if (subject.projectId !== safePolicy.projectId || resource.projectId !== safePolicy.projectId) {
        addReason(reasons, 'PROJECT_SCOPE_MISMATCH');
      }
      if (!rule.effectClasses.includes(req.effectClass)) {
        addReason(reasons, 'EFFECT_CLASS_NOT_ALLOWED');
      }
      if (rule.adapterIds.length > 0 && (!evidence.adapterId || !rule.adapterIds.includes(evidence.adapterId))) {
        addReason(reasons, 'ADAPTER_NOT_ALLOWED');
      }
      evaluateEvidenceChecks(rule, evidence, reasons);

      const requiresApproval = req.effectClass === 'E4_EXTERNAL_COMMITTING' || obligations.includes('OWNER_APPROVAL');
      if (requiresApproval) {
        if (!approval || typeof approval.approvalId !== 'string' || !approval.approvalId) {
          addReason(reasons, 'APPROVAL_REQUIRED');
        } else if (approvalStore && typeof approvalStore.verifyAndConsume === 'function') {
          const check = approvalStore.verifyAndConsume(approval.approvalId, {
            expectedBindingDigest: approvalBindingDigest,
            expectedProjectId: safePolicy.projectId,
            expectedPolicyVersion: safePolicy.policyVersion,
            consume: Boolean(consumeApproval) && reasons.length === 0,
          });
          if (!check.ok) addReason(reasons, check.reason);
        } else {
          // Pure evaluation still requires explicit issuer/expiry/revocation/consumption metadata (P1-03).
          const exp = Number(approval.expiresAtMs);
          const now = Number(nowMs);
          if (approval.revoked === true || approval.consumed === true || approval.status === 'REVOKED') {
            addReason(reasons, 'APPROVAL_REVOKED');
          } else if (approval.status === 'EXPIRED' || !Number.isFinite(exp) || !Number.isFinite(now) || now >= exp) {
            addReason(reasons, 'APPROVAL_EXPIRED');
          } else if (approval.status !== 'VALID' || typeof approval.issuer !== 'string' || !approval.issuer) {
            addReason(reasons, 'APPROVAL_REQUIRED');
          } else if (approval.bindingDigest !== approvalBindingDigest) {
            addReason(reasons, 'APPROVAL_BINDING_MISMATCH');
          }
        }
      }
    }
  }

  const decision = reasons.length === 0 ? 'ALLOW' : 'DENY';
  const decisionBody = {
    schemaVersion: '1.0.0',
    policyId: safePolicy.policyId,
    policyVersion: safePolicy.policyVersion,
    policyDigest,
    requestDigest,
    subjectDigest,
    resourceDigest,
    evidenceDigest,
    approvalBindingDigest,
    decision,
    reasons,
    obligations,
  };
  return {
    ...decisionBody,
    decisionDigest: policyValueDigest(decisionBody),
  };
}
