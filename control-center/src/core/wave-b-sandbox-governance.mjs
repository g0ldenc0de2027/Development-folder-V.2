/**
 * Pure L1a Wave B Sandbox Egress Policy, ReDoS-Safe Policy Regex, Agent Trust & MCP Governance (T-591).
 * Clean-room adaptations of:
 * - anthropics/sandbox-runtime (DF-SEC-65, DF-SEC-66, AP-091): anchored cwd mandatory denies & fd-decider egress proxy
 * - opensandbox-group/OpenSandbox (DF-SEC-67, AP-092): strict fail-closed sandbox label selector builder
 * - microsoft/agent-governance-toolkit (DF-SEC-68, DF-AGT-44, AP-093): AST ReDoS validator & HMAC-SHA256 DID guardrail
 * - IBM/mcp-context-forge (DF-AGT-45, DF-SEC-69, AP-094): per-tool RBAC policy bindings & split sanitizers/filters
 * - evalstate/fast-agent (DF-AGT-50, DF-AGT-51, AP-104): SEP-2640 chunked skill tool & ACP-to-MCP transport guard
 */
import crypto from 'node:crypto';

const DEFAULT_DANGEROUS_FILES = Object.freeze([
  '.env', '.bashrc', '.zshrc', '.profile', '.npmrc', '.pypirc', '.netrc',
]);
const DEFAULT_DANGEROUS_DIRS = Object.freeze([
  '.ssh', '.aws', '.gnupg', '.claude', '.codex',
]);
const ALLOWED_SKILL_ACTIONS = new Set(['read', 'list_files', 'list_skills']);
const ALLOWED_ON_ERROR_MODES = new Set(['fail_closed', 'fail_open_audit']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const LABEL_KEY_RE = /^(?:[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?\/)?[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;
const LABEL_VAL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;

function normalizeLiteralAnchor(cwd) {
  return String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Separates literal cwd anchor from **\/<name> tail glob so paths containing [, *, ?
 * never silently disarm mandatory write-deny rules (DF-SEC-66).
 */
export function buildAnchoredMandatoryDenyEntries(cwd, { allowGitConfig = false } = {}) {
  const anchor = normalizeLiteralAnchor(cwd);
  if (!anchor) {
    return { ok: false, reasonCode: 'INVALID_CWD_ANCHOR', entries: [] };
  }
  const entries = [];
  const pushPair = (rel) => {
    const cleanRel = String(rel).replace(/^\/+/, '');
    entries.push({ kind: 'literal', anchor, path: `${anchor}/${cleanRel}` });
    entries.push({ kind: 'anchored_glob', anchor, tailPattern: `**/${cleanRel}` });
  };
  for (const f of DEFAULT_DANGEROUS_FILES) pushPair(f);
  for (const d of DEFAULT_DANGEROUS_DIRS) {
    entries.push({ kind: 'literal', anchor, path: `${anchor}/${d}` });
    entries.push({ kind: 'anchored_glob', anchor, tailPattern: `**/${d}/**` });
  }
  entries.push({ kind: 'literal', anchor, path: `${anchor}/.git/hooks` });
  entries.push({ kind: 'anchored_glob', anchor, tailPattern: '**/.git/hooks/**' });
  if (!allowGitConfig) {
    entries.push({ kind: 'literal', anchor, path: `${anchor}/.git/config` });
    entries.push({ kind: 'anchored_glob', anchor, tailPattern: '**/.git/config' });
  }
  return { ok: true, anchor, entries };
}

function isLoopbackAddress(listen) {
  const raw = String(listen || '').trim();
  const idx = raw.lastIndexOf(':');
  if (idx < 0) return { valid: false, loopback: false, port: -1 };
  const hostPart = raw.slice(0, idx).replace(/^\[|\]$/g, '').toLowerCase();
  const portPart = raw.slice(idx + 1);
  if (!/^\d+$/.test(portPart)) return { valid: false, loopback: false, port: -1 };
  const port = Number(portPart);
  if (port < 0 || port > 65535) return { valid: false, loopback: false, port: -1 };
  return { valid: true, loopback: LOOPBACK_HOSTS.has(hostPart), host: hostPart, port };
}

/**
 * Validates fd-decider HTTP egress proxy config (DF-SEC-65, AP-091).
 * Defaults strictly to loopback-only, requires decider + lifeline FDs, and surfaces degradation.
 */
export function validateEgressProxyConfig({
  listen = '127.0.0.1:0',
  listenAnyInterface = false,
  deciderInFd = null,
  deciderOutFd = null,
  lifelineFd = null,
  maskedDegradations = [],
} = {}) {
  const errors = [];
  if (!Number.isInteger(deciderInFd) || deciderInFd < 0) errors.push('DECIDER_IN_FD_REQUIRED');
  if (!Number.isInteger(deciderOutFd) || deciderOutFd < 0) errors.push('DECIDER_OUT_FD_REQUIRED');
  if (!Number.isInteger(lifelineFd) || lifelineFd < 0) errors.push('LIFELINE_FD_REQUIRED');
  const parsed = isLoopbackAddress(listen);
  if (!parsed.valid) {
    errors.push('INVALID_LISTEN_ADDRESS');
  } else if (!parsed.loopback && listenAnyInterface !== true) {
    errors.push('NON_LOOPBACK_BIND_FORBIDDEN');
  }
  const degradations = (Array.isArray(maskedDegradations) ? maskedDegradations : [])
    .map((d) => ({ target: String(d?.target || ''), degradedTo: String(d?.degradedTo || 'read_deny') }))
    .filter((d) => d.target);
  return {
    ok: errors.length === 0,
    errors,
    degraded: degradations.length > 0,
    degradations,
    status: errors.length > 0 ? 'DENIED' : (degradations.length > 0 ? 'DEGRADED' : 'READY'),
  };
}

/**
 * Linear-time structural ReDoS validator capping pattern length, variable quantifiers,
 * and nested ambiguous repeats / alternations (DF-SEC-68).
 */
export function validatePolicyRegexSafe(pattern, { maxLength = 200, maxVariableQuantifiers = 16 } = {}) {
  const src = String(pattern ?? '');
  if (!src) return { ok: false, reasonCode: 'EMPTY_PATTERN' };
  if (src.length > maxLength) return { ok: false, reasonCode: 'PATTERN_TOO_LONG' };

  let varQuantifiers = 0;
  let inClass = false;
  const groupStack = [];
  for (let i = 0; i < src.length; i += 1) {
    const ch = src.charAt(i);
    if (ch === '\\') { i += 1; continue; }
    if (ch === '[' && !inClass) { inClass = true; continue; }
    if (ch === ']' && inClass) { inClass = false; continue; }
    if (inClass) continue;

    if (ch === '(') {
      groupStack.push({ hasVarQuant: false, hasAlt: false });
      continue;
    }
    if (ch === '|') {
      if (groupStack.length > 0) groupStack.at(groupStack.length - 1).hasAlt = true;
      continue;
    }
    if (ch === ')') {
      if (groupStack.length === 0) return { ok: false, reasonCode: 'UNBALANCED_PAREN' };
      const closed = groupStack.pop();
      const next = src.charAt(i + 1);
      const isQuant = next === '*' || next === '+' || next === '?' || next === '{';
      if (isQuant && (closed.hasVarQuant || closed.hasAlt)) {
        return { ok: false, reasonCode: 'CATASTROPHIC_REPEAT_DETECTED' };
      }
      if (groupStack.length > 0 && (closed.hasVarQuant || closed.hasAlt)) {
        groupStack.at(groupStack.length - 1).hasVarQuant = true;
      }
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '?') {
      varQuantifiers += 1;
      if (groupStack.length > 0) groupStack.at(groupStack.length - 1).hasVarQuant = true;
      // Reject adjacent/polynomial unbounded quantifiers like ^a+a+a+a+b$
      if (ch === '*' || ch === '+') {
        const tail = src.slice(i + 1);
        if (/^(?:[A-Za-z0-9_.\]]|\[\^?[^\]]+\])(?:[*+]|\{\d+,\d*\})/.test(tail)) {
          return { ok: false, reasonCode: 'POLYNOMIAL_REPEAT_DETECTED' };
        }
      }
    } else if (ch === '{') {
      const m = src.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (m) {
        const min = Number(m[1]);
        const maxStr = m[2];
        const isVar = maxStr === '' || (maxStr !== undefined && Number(maxStr) !== min);
        if (isVar) {
          varQuantifiers += 1;
          if (groupStack.length > 0) groupStack.at(groupStack.length - 1).hasVarQuant = true;
          const tail = src.slice(i + m[0].length);
          if (/^(?:[A-Za-z0-9_.\]]|\[\^?[^\]]+\])(?:[*+]|\{\d+,\d*\})/.test(tail)) {
            return { ok: false, reasonCode: 'POLYNOMIAL_REPEAT_DETECTED' };
          }
        }
        i += m[0].length - 1;
      }
    }
    if (varQuantifiers > Math.min(maxVariableQuantifiers, 6)) {
      return { ok: false, reasonCode: 'TOO_MANY_VARIABLE_QUANTIFIERS' };
    }
  }
  if (inClass || groupStack.length > 0) return { ok: false, reasonCode: 'MALFORMED_PATTERN' };
  try {
    new RegExp(src);
  } catch {
    return { ok: false, reasonCode: 'REGEX_SYNTAX_ERROR' };
  }
  return { ok: true, reasonCode: null, varQuantifiers };
}

/**
 * Evaluates a policy regex condition fail-closed: invalid or oversized inputs return DENY.
 */
export function evaluateRegexPolicyCondition(pattern, subject, { maxLength = 200, maxSubjectLength = 1024 } = {}) {
  const subj = String(subject ?? '');
  if (subj.length > maxSubjectLength) {
    return { matched: false, decision: 'DENY', errorCode: 'CONDITION_EVAL_ERROR', reason: 'SUBJECT_TOO_LONG' };
  }
  const check = validatePolicyRegexSafe(pattern, { maxLength });
  if (!check.ok) {
    return { matched: false, decision: 'DENY', errorCode: 'CONDITION_EVAL_ERROR', reason: check.reasonCode };
  }
  const re = new RegExp(String(pattern));
  const matched = re.test(subj);
  return { matched, decision: matched ? 'MATCH' : 'NO_MATCH', errorCode: null, reason: null };
}

function computeBoundAgentMac(agentId, message, secretKey) {
  const idBuf = Buffer.from(String(agentId), 'utf8');
  const msgBuf = Buffer.from(String(message ?? ''), 'utf8');
  const idLen = Buffer.alloc(4);
  idLen.writeUInt32BE(idBuf.length, 0);
  return crypto.createHmac('sha256', String(secretKey)).update(Buffer.concat([idLen, idBuf, msgBuf])).digest('hex');
}

/**
 * Explicitly labeled HMAC-SHA256 agent identity with DID (never mislabeled Ed25519; AP-093).
 * Binds `agentId` into the signed payload so a signature cannot be replayed across agent IDs.
 */
export function createAgentIdentityHmac(agentId, secretKey) {
  const id = String(agentId || '').trim();
  const key = String(secretKey || '');
  if (!id || !key) throw new Error('AGENT_IDENTITY_REQUIRED');
  const didDigest = crypto.createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 16);
  const sign = (msg) => computeBoundAgentMac(id, msg, key);
  return Object.freeze({
    agentId: id,
    did: `did:df-agent:${didDigest}`,
    scheme: 'HMAC-SHA256',
    sign,
  });
}

/**
 * Verifies agent trust guardrail using constant-time HMAC-SHA256 check bound to `agentId`.
 * `requireIdentity` defaults to TRUE (fixing donor AP-093/Codex finding).
 */
export function verifyAgentTrustGuardrail({
  agentId = '',
  message = '',
  signature = '',
  expectedSecretKey = '',
  score = 0,
  minScore = 0.5,
  requireIdentity = true,
} = {}) {
  const id = String(agentId || '').trim();
  let identityOk = !requireIdentity;
  if (requireIdentity) {
    if (id && expectedSecretKey && typeof signature === 'string' && /^[0-9a-f]{64}$/i.test(signature)) {
      const expectedHex = computeBoundAgentMac(id, message, expectedSecretKey);
      const a = Buffer.from(expectedHex, 'hex');
      const b = Buffer.from(signature, 'hex');
      identityOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    } else {
      identityOk = false;
    }
  }
  const scoreOk = Number.isFinite(Number(score)) && Number(score) >= Number(minScore);
  const allowed = identityOk && scoreOk;
  return {
    allowed,
    tripwireTriggered: !allowed,
    scheme: 'HMAC-SHA256',
    identityVerified: identityOk,
    scorePassed: scoreOk,
    reasonCode: !identityOk ? 'IDENTITY_UNVERIFIED' : (!scoreOk ? 'TRUST_SCORE_LOW' : 'ALLOWED'),
  };
}

/**
 * Resolves authorized teams with strict fail-closed semantics (never null-bypass; AP-094).
 */
export function resolveAuthorizedTeams({ isAdmin = false, tokenTeams = undefined, explicitWildcardGrant = false } = {}) {
  if (isAdmin === true && explicitWildcardGrant === true) {
    return { unrestricted: true, allowedTeams: null };
  }
  const list = Array.isArray(tokenTeams) ? tokenTeams.map((t) => String(t || '').trim()).filter(Boolean) : [];
  return { unrestricted: false, allowedTeams: list };
}

/**
 * Per-tool plugin policy splitting mutating sanitizers from blocking filters (DF-AGT-45, DF-SEC-69).
 * Non-null `onError` defaults strictly to `fail_closed`.
 */
export function buildPerToolPluginPolicy({
  teamId = '',
  toolName = '',
  pluginId = '',
  onError = 'fail_closed',
  inputGuard = {},
  outputGuard = {},
} = {}) {
  const mode = ALLOWED_ON_ERROR_MODES.has(String(onError || '')) ? String(onError) : 'fail_closed';
  if (!teamId || !toolName || !pluginId) {
    return { ok: false, reasonCode: 'BINDING_FIELDS_REQUIRED', policy: null };
  }
  return {
    ok: true,
    reasonCode: null,
    policy: {
      teamId: String(teamId),
      toolName: String(toolName),
      pluginId: String(pluginId),
      onError: mode,
      input: {
        sanitizers: Array.isArray(inputGuard.sanitizers) ? [...inputGuard.sanitizers] : [],
        filters: Array.isArray(inputGuard.filters) ? [...inputGuard.filters] : [],
      },
      output: {
        sanitizers: Array.isArray(outputGuard.sanitizers) ? [...outputGuard.sanitizers] : [],
        filters: Array.isArray(outputGuard.filters) ? [...outputGuard.filters] : [],
      },
      commitBeforeInvalidate: true,
    },
  };
}

/**
 * Splits wildcard team cache invalidations from per-tool context reloads (DF-AGT-45).
 */
export function planBindingCacheInvalidation(bindings = [], { committed = false } = {}) {
  if (committed !== true) {
    return { ok: false, reasonCode: 'COMMIT_REQUIRED_BEFORE_INVALIDATE', wildcardTeams: [], contextIds: [] };
  }
  const wildcardTeams = new Set();
  const contextIds = new Set();
  for (const b of Array.isArray(bindings) ? bindings : []) {
    if (!b?.teamId) continue;
    if (b.toolName === '*') wildcardTeams.add(String(b.teamId));
    else if (b.toolName) contextIds.add(`${b.teamId}::${b.toolName}`);
  }
  return {
    ok: true,
    reasonCode: null,
    wildcardTeams: [...wildcardTeams].sort(),
    contextIds: [...contextIds].sort(),
  };
}

/**
 * Validates SEP-2640 chunked read_mcp_skill request with additionalProperties: false (DF-AGT-50).
 */
export function validateChunkedMcpSkillRequest(req, { minBytes = 256, maxBytesCap = 32768, defaultMaxBytes = 8192 } = {}) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return { ok: false, reasonCode: 'INVALID_REQUEST' };
  }
  const allowedKeys = new Set(['server', 'uri', 'path', 'action', 'offset', 'maxBytes']);
  const unknown = Object.keys(req).filter((k) => !allowedKeys.has(k));
  if (unknown.length > 0) return { ok: false, reasonCode: 'UNKNOWN_PROPERTIES', unknown };
  const server = String(req.server || '').trim();
  const action = String(req.action || 'read').trim();
  if (!server) return { ok: false, reasonCode: 'SERVER_REQUIRED' };
  if (!ALLOWED_SKILL_ACTIONS.has(action)) return { ok: false, reasonCode: 'INVALID_ACTION' };
  if ((action === 'read' || action === 'list_files') && !String(req.uri || '').trim()) {
    return { ok: false, reasonCode: 'URI_REQUIRED' };
  }
  const offset = Math.max(0, Math.trunc(Number(req.offset) || 0));
  const rawMax = req.maxBytes === undefined ? defaultMaxBytes : Math.trunc(Number(req.maxBytes) || defaultMaxBytes);
  const maxBytes = Math.max(minBytes, Math.min(maxBytesCap, rawMax));
  return { ok: true, normalized: { server, action, uri: String(req.uri || '').trim(), path: String(req.path || '').trim(), offset, maxBytes } };
}

/**
 * Normalizes ACP-to-MCP transport configs while refusing nested ACP proxies (DF-AGT-51).
 */
export function normalizeAcpMcpServerConfig(server = {}) {
  const kind = String(server?.type || '').toLowerCase();
  if (kind === 'acp') {
    return { ok: false, reasonCode: 'ACP_PROXIED_MCP_UNSUPPORTED' };
  }
  if (!['stdio', 'http', 'sse'].includes(kind)) {
    return { ok: false, reasonCode: 'UNSUPPORTED_MCP_TRANSPORT' };
  }
  const name = String(server?.name || '').trim();
  if (!name) return { ok: false, reasonCode: 'SERVER_NAME_REQUIRED' };
  const env = Array.isArray(server.env) && server.env.length > 0
    ? Object.fromEntries(server.env.filter((e) => e?.name != null && e?.value != null).map((e) => [String(e.name), String(e.value)]))
    : null;
  const headers = Array.isArray(server.headers) && server.headers.length > 0
    ? Object.fromEntries(server.headers.filter((h) => h?.name != null && h?.value != null).map((h) => [String(h.name), String(h.value)]))
    : null;
  return { ok: true, config: { name, transport: kind, command: server.command || null, url: server.url || null, env, headers } };
}

/**
 * Escapes delimiter tags inside external A2A AgentCard strings and verifies ID uniqueness (AP-104).
 */
export function sanitizeAgentCardForRouting(cards = [], allowedAgentIds = []) {
  const allowed = new Set((Array.isArray(allowedAgentIds) ? allowedAgentIds : []).map((id) => String(id)));
  const seen = new Set();
  const sanitized = [];
  const duplicates = [];
  const rejected = [];

  for (const card of Array.isArray(cards) ? cards : []) {
    const id = String(card?.name || card?.id || '').trim();
    if (!id || !allowed.has(id)) {
      rejected.push(id || '<empty>');
      continue;
    }
    if (seen.has(id)) {
      duplicates.push(id);
      continue;
    }
    seen.add(id);
    const desc = String(card?.description || '')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .slice(0, 512);
    sanitized.push({ name: id, description: desc });
  }
  return { ok: duplicates.length === 0 && rejected.length === 0, sanitized, duplicates, rejected };
}

/**
 * Strict fail-closed Kubernetes sandbox label selector builder (DF-SEC-67, AP-092).
 * Rejects invalid metadata entries instead of silently dropping them and broadening selection.
 */
export function buildValidatedSandboxLabelSelector(metadata = {}, sandboxId = '', labelKey = 'opensandbox.io/sandbox-id') {
  const invalid = [];
  const terms = [sandboxId ? `${labelKey}=${sandboxId}` : labelKey];
  if (sandboxId && !LABEL_VAL_RE.test(String(sandboxId))) {
    return { ok: false, reasonCode: 'INVALID_SANDBOX_ID', invalid: [labelKey], selector: null };
  }
  for (const key of Object.keys(metadata || {}).sort()) {
    const val = metadata[key];
    if (typeof val !== 'string' || !val || !LABEL_KEY_RE.test(key) || !LABEL_VAL_RE.test(val)) {
      invalid.push(key);
      continue;
    }
    if (key === labelKey) {
      if (sandboxId && val !== String(sandboxId)) {
        return { ok: false, reasonCode: 'SANDBOX_ID_OVERRIDE_FORBIDDEN', invalid: [labelKey], selector: null };
      }
      terms[0] = `${key}=${val}`;
    } else {
      terms.push(`${key}=${val}`);
    }
  }
  if (invalid.length > 0) {
    return { ok: false, reasonCode: 'INVALID_LABEL_SELECTOR_ENTRY', invalid, selector: null };
  }
  return { ok: true, reasonCode: null, invalid: [], selector: terms.join(',') };
}
