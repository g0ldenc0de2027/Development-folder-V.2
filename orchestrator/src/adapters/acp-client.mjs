import { ArbiterError } from '../ledger/db.mjs';

export const CONFIRMATION_POLICIES = Object.freeze(['NeverConfirm', 'AlwaysConfirm', 'ConfirmRisky']);

export const CONTRACT_SCHEMAS = Object.freeze({
  ProviderAdapter: ['providerId', 'vendor', 'channels', 'capabilities'],
  CodingWorkerAdapter: ['providerId', 'executeTask', 'cancelTask'],
  RepoAdapter: ['repoRoot', 'getHeadSha', 'readDiff'],
  SandboxProfile: ['profileId', 'permissionLevel', 'networkPolicy'],
  TestProfile: ['stackId', 'testCommand'],
});

const KNOWN_RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical', 'unknown']);

/**
 * Validates one of the 5 anti-lock-in versioned runtime interfaces.
 */
export function validateContractInterface(contractName, instance) {
  const required = Object.hasOwn(CONTRACT_SCHEMAS, contractName) ? CONTRACT_SCHEMAS[contractName] : null;
  if (!required) {
    throw new ArbiterError('ERR_UNKNOWN_CONTRACT', 400, `Unknown interface contract "${contractName}".`);
  }
  if (!instance || typeof instance !== 'object') {
    throw new ArbiterError('ERR_CONTRACT_VIOLATION', 400, `${contractName} must be an object.`);
  }
  for (const field of required) {
    if (!Object.hasOwn(instance, field) || instance[field] === undefined || instance[field] === null) {
      throw new ArbiterError('ERR_CONTRACT_VIOLATION', 400, `${contractName} missing required member "${field}".`, { field });
    }
  }
  return true;
}

/**
 * Runtime confirmation policy + fail-closed security analyzer (`OpenHands F08`).
 */
export function evaluateConfirmationPolicy({
  policy = 'ConfirmRisky',
  action = 'edit',
  risk = 'low',
  confirmUnknown = true,
  inWriteSet = true,
  ctrl03Protected = false,
} = {}) {
  if (!CONFIRMATION_POLICIES.includes(policy)) {
    throw new ArbiterError('ERR_INVALID_CONFIRMATION_POLICY', 400, `Unsupported confirmation_policy "${policy}".`);
  }
  if (ctrl03Protected || !inWriteSet) {
    return { decision: 'DENY', status: 'blocked_scope', reason: ctrl03Protected ? 'CTRL_03_PROTECTED' : 'OUTSIDE_WRITE_SET' };
  }
  const rawRisk = String(risk || 'unknown').toLowerCase();
  const normalizedRisk = KNOWN_RISK_LEVELS.has(rawRisk) ? rawRisk : 'unknown';
  if (normalizedRisk === 'high' || normalizedRisk === 'critical') {
    return { decision: 'CONFIRM', status: 'waiting_for_confirmation', reason: 'HIGH_RISK_ACTION' };
  }
  if (normalizedRisk === 'unknown' && confirmUnknown) {
    return { decision: 'CONFIRM', status: 'waiting_for_confirmation', reason: 'CONFIRM_UNKNOWN_ENABLED' };
  }
  if (policy === 'AlwaysConfirm') {
    return { decision: 'CONFIRM', status: 'waiting_for_confirmation', reason: 'ALWAYS_CONFIRM_POLICY' };
  }
  if (policy === 'ConfirmRisky' && (normalizedRisk === 'medium' || action === 'shell' || action === 'delete')) {
    return { decision: 'CONFIRM', status: 'waiting_for_confirmation', reason: 'RISKY_ACTION' };
  }
  return { decision: 'ALLOW', status: 'approved', reason: 'POLICY_AUTO_APPROVED' };
}

/**
 * Canonical hook state deriver (`OrchestratorInc`): distinguishes active, idle, and waiting_input.
 */
export function deriveSessionHookState({ eventType = '', pendingPermission = false, inFlightTools = 0 } = {}) {
  if (pendingPermission || eventType === 'session/request_permission' || eventType === 'input_required') {
    return 'waiting_input';
  }
  if (inFlightTools > 0 || eventType === 'turn.started' || eventType === 'tool.started') {
    return 'active';
  }
  return 'idle';
}

/**
 * Strict parser for headless NDJSON terminal events catching silent `is_error`/`permission_denials` even when exit code = 0.
 */
export function parseNdjsonTerminalOutput(ndjsonText = '', exitCode = 0) {
  const lines = String(ndjsonText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const events = [];
  let sessionId = null;
  let authModeActual = null;
  let permissionDenials = [];
  let silentError = null;
  let usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

  for (const line of lines) {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    events.push(evt);
    if (evt.session_id || evt.thread_id) sessionId = String(evt.session_id || evt.thread_id);
    if (evt.auth_mode_actual) authModeActual = String(evt.auth_mode_actual);
    if (Array.isArray(evt.permission_denials)) permissionDenials.push(...evt.permission_denials);
    if (evt.is_error === true || evt.type === 'turn.failed' || evt.type === 'error') {
      silentError = String(evt.error?.message || evt.message || evt.result || 'SILENT_TERMINAL_ERROR');
    }
    if (evt.usage && typeof evt.usage === 'object') {
      usage.inputTokens += Number(evt.usage.input_tokens || 0);
      usage.cachedInputTokens += Number(evt.usage.cached_input_tokens || 0);
      usage.outputTokens += Number(evt.usage.output_tokens || 0);
    }
  }

  const failed = Number(exitCode) !== 0 || Boolean(silentError) || permissionDenials.length > 0;
  return {
    ok: !failed,
    exitCode: Number(exitCode) || 0,
    sessionId,
    authModeActual,
    permissionDenials,
    errorMessage: silentError,
    usage,
    eventsCount: events.length,
  };
}

/**
 * Builds --resume argv without interpolating prompt or session ID via shell.
 */
export function buildResumeArgs({ baseArgs = [], resumeFlag = '--resume', sessionId = '' } = {}) {
  const cleanId = String(sessionId || '').trim();
  if (!cleanId || /[&|;><`$\r\n]/.test(cleanId)) {
    throw new ArbiterError('ERR_INVALID_SESSION_ID', 400, `Invalid session_id "${sessionId}".`);
  }
  return [...baseArgs, resumeFlag, cleanId];
}

/**
 * 4-component capability fallback layer (`claw-orchestrator`): plan, compaction, askAside, structuredOutput.
 */
export function createCapabilityFallbacks(invokeModelFn) {
  if (typeof invokeModelFn !== 'function') {
    throw new ArbiterError('ERR_INVALID_MODEL_FN', 400, 'invokeModelFn must be a function.');
  }
  return {
    async plan(prompt, opts = {}) {
      return invokeModelFn({ ...opts, mode: 'read-only', prompt: `[PLAN_ONLY]\n${prompt}` });
    },
    async compact(historyItems = [], opts = {}) {
      const joined = (Array.isArray(historyItems) ? historyItems : []).map((x) => String(x)).join('\n---\n');
      const res = await invokeModelFn({ ...opts, mode: 'compaction', prompt: `Summarize state concisely:\n${joined}` });
      return `<conversation_summary>\n${String(res?.text || res || '')}\n</conversation_summary>`;
    },
    async askAside(question, opts = {}) {
      // Runs on an isolated read-only branch so the primary worker session is never interrupted
      return invokeModelFn({ ...opts, sideQuery: true, readOnly: true, prompt: String(question || '') });
    },
    async structuredOutput(prompt, schemaFields = [], opts = {}) {
      const res = await invokeModelFn({ ...opts, responseFormat: 'json', schemaFields, prompt });
      if (res && typeof res === 'object' && !Array.isArray(res) && res.json) return res.json;
      const parsed = typeof res === 'string' ? JSON.parse(res) : res;
      for (const f of schemaFields) {
        if (parsed?.[f] === undefined) {
          throw new ArbiterError('ERR_STRUCTURED_OUTPUT_MISSING_FIELD', 422, `Structured output missing "${f}".`);
        }
      }
      return parsed;
    },
  };
}

/**
 * JSON-RPC 2.0 over stdio ACP client with session/request_permission policy interception.
 */
export class AcpClient {
  constructor({ transport, confirmationPolicy = 'ConfirmRisky', policyCheckFn = null } = {}) {
    this.transport = transport;
    this.confirmationPolicy = confirmationPolicy;
    this.policyCheckFn = policyCheckFn;
    this.nextId = 1;
  }

  async request(method, params = {}) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    if (!this.transport || typeof this.transport.send !== 'function') {
      throw new ArbiterError('ERR_ACP_TRANSPORT_MISSING', 500, 'ACP transport with send() is required.');
    }
    const resp = await this.transport.send(payload);
    if (!resp || typeof resp !== 'object' || resp.jsonrpc !== '2.0' || resp.id !== id) {
      throw new ArbiterError('ERR_ACP_MALFORMED_RESPONSE', 502, 'Malformed or mismatched JSON-RPC 2.0 ACP response.');
    }
    if (resp.error) {
      throw new ArbiterError('ERR_ACP_RPC_ERROR', 502, resp.error.message || 'ACP JSON-RPC error.', resp.error);
    }
    if (!Object.hasOwn(resp, 'result')) {
      throw new ArbiterError('ERR_ACP_MALFORMED_RESPONSE', 502, 'ACP JSON-RPC response missing result.');
    }
    return resp.result;
  }

  async handleIncomingRequest(msg = {}) {
    if (msg.method === 'session/request_permission') {
      const p = msg.params || {};
      const customAllowed = typeof this.policyCheckFn === 'function' ? await this.policyCheckFn(p) : null;
      if (customAllowed === false) {
        return { jsonrpc: '2.0', id: msg.id, result: { outcome: 'denied', reason: 'CUSTOM_POLICY_DENY' } };
      }
      const evalRes = evaluateConfirmationPolicy({
        policy: this.confirmationPolicy,
        action: p.action || 'edit',
        risk: p.risk || 'unknown',
        inWriteSet: p.inWriteSet === true,
        ctrl03Protected: Boolean(p.ctrl03Protected),
      });
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          outcome: evalRes.decision === 'ALLOW' ? 'approved' : (evalRes.decision === 'DENY' ? 'denied' : 'waiting_for_confirmation'),
          reason: evalRes.reason,
        },
      };
    }
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unsupported ACP method "${msg.method}"` } };
  }
}
