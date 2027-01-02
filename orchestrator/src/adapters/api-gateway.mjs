import { ArbiterError } from '../ledger/db.mjs';

export const NINE_CHANNELS = Object.freeze([
  'CLI',
  'ACP',
  'APP_SERVER',
  'API',
  'A2A',
  'LOCAL',
  'PLAYWRIGHT_MCP',
  'IDE_RELAY',
  'HTTP_WS',
]);

export const DEFAULT_INSTRUCTION_BYTE_LIMIT = 24000;

/**
 * Open string schema validation (`paperclip`) allowing custom adapterType identifiers cleanly.
 */
export function validateAdapterTypeSchema(adapterType) {
  if (typeof adapterType !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{1,63}$/i.test(adapterType.trim())) {
    throw new ArbiterError('ERR_INVALID_ADAPTER_TYPE', 400, `Invalid adapterType "${adapterType}".`);
  }
  return adapterType.trim();
}

/**
 * Validates `manifest.yaml` / adapter manifest metadata including `instruction_byte_limit` against silent truncation.
 */
export function parseAdapterManifest(manifestObj = {}) {
  if (!manifestObj || typeof manifestObj !== 'object') {
    throw new ArbiterError('ERR_INVALID_MANIFEST', 400, 'Adapter manifest must be an object.');
  }
  const adapterType = validateAdapterTypeSchema(manifestObj.adapterType || manifestObj.id || '');
  const limit = Number(manifestObj.instruction_byte_limit) || DEFAULT_INSTRUCTION_BYTE_LIMIT;
  const contributes = Array.isArray(manifestObj.contributes?.acpAdapters)
    ? manifestObj.contributes.acpAdapters.map((a) => ({
        id: validateAdapterTypeSchema(a.id || ''),
        command: String(a.command || '').trim(),
        args: Array.isArray(a.args) ? a.args.map(String) : [],
      }))
    : [];

  return {
    adapterType,
    channel: NINE_CHANNELS.includes(manifestObj.channel) ? manifestObj.channel : 'CLI',
    instructionByteLimit: Math.max(1024, limit),
    contributesAcpAdapters: contributes,
  };
}

export function enforceInstructionByteLimit(instructions = '', byteLimit = DEFAULT_INSTRUCTION_BYTE_LIMIT) {
  const bytes = Buffer.byteLength(String(instructions || ''), 'utf8');
  if (bytes > byteLimit) {
    throw new ArbiterError(
      'ERR_INSTRUCTION_BYTE_LIMIT_EXCEEDED',
      413,
      `Instructions (${bytes} bytes) exceed instruction_byte_limit (${byteLimit} bytes) and would silently truncate rules.`,
      { bytes, byteLimit }
    );
  }
  return { ok: true, bytes, byteLimit };
}

/**
 * Supervised Playwright-MCP (Ch-9) browser bridge pausing immediately (`awaiting_human`) on login / 2FA / CAPTCHA.
 */
export function evaluateBrowserNavigationStep({ url = '', pageSignals = {} } = {}) {
  const requiresHuman = Boolean(pageSignals.hasLoginForm || pageSignals.hasTwoFactor || pageSignals.hasCaptcha || pageSignals.hasPayment);
  if (requiresHuman) {
    const reason = pageSignals.hasCaptcha ? 'CAPTCHA_GATE' : (pageSignals.hasTwoFactor ? 'TWO_FACTOR_GATE' : (pageSignals.hasPayment ? 'PAYMENT_GATE' : 'LOGIN_REQUIRED'));
    return { status: 'awaiting_human', reason, url: String(url || '') };
  }
  return { status: 'ready', url: String(url || '') };
}

function isPolicyOrSecurityDenial(err) {
  if (err?.statusCode === 403) return true;
  const code = String(err?.code || '');
  return (
    code.startsWith('ERR_ZDR_') ||
    code.startsWith('ERR_DLP_') ||
    code.startsWith('ERR_SSRF_') ||
    code.startsWith('ERR_SECRET_LOCAL_ONLY_') ||
    code.startsWith('ERR_CONSUMER_OAUTH_')
  );
}

/**
 * 9-channel uniai v2 mutable adapter registry + Subscriptions-First fallback/retry gateway with real-time cancel.
 */
export class ApiGateway {
  constructor() {
    this.adapters = new Map();
    this.inFlight = new Map();
  }

  registerAdapter(adapterSpec) {
    const type = validateAdapterTypeSchema(adapterSpec?.adapterType || adapterSpec?.providerId || '');
    const channel = NINE_CHANNELS.includes(adapterSpec?.channel) ? adapterSpec.channel : 'API';
    const entry = {
      ...adapterSpec,
      adapterType: type,
      channel,
    };
    this.adapters.set(type, entry);
    return entry;
  }

  registerFromManifest(manifestObj) {
    const parsed = parseAdapterManifest(manifestObj);
    for (const contrib of parsed.contributesAcpAdapters) {
      this.registerAdapter({
        adapterType: contrib.id,
        channel: 'ACP',
        command: contrib.command,
        args: contrib.args,
      });
    }
    return parsed;
  }

  cancelRun(runId) {
    const ctrl = this.inFlight.get(runId);
    if (ctrl) {
      ctrl.abort(new ArbiterError('ERR_RUN_CANCELLED', 499, `Run "${runId}" cancelled in real time.`));
      this.inFlight.delete(runId);
      return true;
    }
    return false;
  }

  /**
   * Executes request across ordered chain (`Subscriptions-First`: subscription -> local -> api) with real-time AbortSignal.
   */
  async executeWithFallback({ runId = 'run-1', chain = [], payload = {}, onAttempt = null } = {}) {
    if (!Array.isArray(chain) || chain.length === 0) {
      throw new ArbiterError('ERR_EMPTY_FALLBACK_CHAIN', 400, 'Fallback chain must contain at least one target.');
    }
    if (this.inFlight.has(runId)) {
      throw new ArbiterError('ERR_DUPLICATE_ACTIVE_RUN_ID', 409, `Run "${runId}" is already active.`);
    }
    const controller = new AbortController();
    this.inFlight.set(runId, controller);
    const errors = [];
    try {
      for (let i = 0; i < chain.length; i += 1) {
        if (controller.signal.aborted) {
          throw controller.signal.reason || new ArbiterError('ERR_RUN_CANCELLED', 499, 'Cancelled.');
        }
        const target = chain[i];
        try {
          if (typeof onAttempt === 'function') await onAttempt(target, i);
          if (typeof target.invoke !== 'function') {
            throw new ArbiterError('ERR_MISSING_INVOKE', 500, `Target "${target.providerId || i}" missing invoke().`);
          }
          const result = await target.invoke({ ...payload, signal: controller.signal });
          if (controller.signal.aborted) {
            throw controller.signal.reason || new ArbiterError('ERR_RUN_CANCELLED', 499, 'Cancelled.');
          }
          return { ok: true, usedTarget: target.providerId || target.adapterType, attemptIndex: i, result };
        } catch (err) {
          if (controller.signal.aborted || err?.code === 'ERR_RUN_CANCELLED' || isPolicyOrSecurityDenial(err)) {
            throw err;
          }
          errors.push({ target: target.providerId || i, code: err?.code || 'ERR_TARGET_FAILED', message: err?.message || 'failed' });
        }
      }
      throw new ArbiterError('ERR_ALL_FALLBACKS_FAILED', 502, 'All targets in fallback chain failed.', { errors });
    } finally {
      this.inFlight.delete(runId);
    }
  }
}
