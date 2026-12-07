import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(val).filter((k) => val[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

/**
 * Signs an A2A Agent Card using HMAC-SHA256 for verifiable agent discovery & anti-spoofing.
 */
export function signAgentCard(card, secretKey) {
  if (!card || typeof card !== 'object' || !secretKey) {
    throw new ArbiterError('ERR_INVALID_A2A_SIGN_ARGS', 400, 'card and secretKey are required.');
  }
  const body = { ...card };
  delete body.signature;
  const canonical = canonicalJson(body);
  const sig = crypto.createHmac('sha256', String(secretKey)).update(canonical, 'utf8').digest('hex');
  return { ...body, signature: { alg: 'HMAC-SHA256', value: sig } };
}

/**
 * Verifies signed A2A v1.0.1 Agent Card signature + expiration timestamp.
 */
export function verifyAgentCard(signedCard, secretKey, nowMs = Date.now()) {
  if (!secretKey || typeof secretKey !== 'string') {
    throw new ArbiterError('ERR_A2A_SECRET_REQUIRED', 403, 'A2A secretKey is required for card verification.');
  }
  if (!signedCard || typeof signedCard !== 'object' || !signedCard.signature?.value) {
    throw new ArbiterError('ERR_A2A_CARD_UNSIGNED', 403, 'A2A Agent Card is missing signature.');
  }
  if (signedCard.signature?.alg !== 'HMAC-SHA256') {
    throw new ArbiterError('ERR_A2A_UNSUPPORTED_ALG', 403, 'A2A Agent Card must use HMAC-SHA256.');
  }
  if (!signedCard.expiresAtUtc) {
    throw new ArbiterError('ERR_A2A_CARD_MISSING_EXPIRY', 403, 'A2A Agent Card must specify expiresAtUtc.');
  }
  const expMs = Date.parse(signedCard.expiresAtUtc);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    throw new ArbiterError('ERR_A2A_CARD_EXPIRED', 403, `A2A Agent Card "${signedCard.agentId}" is expired.`);
  }
  const unsigned = { ...signedCard };
  delete unsigned.signature;
  const canonical = canonicalJson(unsigned);
  const expected = crypto.createHmac('sha256', secretKey).update(canonical, 'utf8').digest('hex');
  const actual = String(signedCard.signature.value || '');
  const aBuf = Buffer.from(expected, 'utf8');
  const bBuf = Buffer.from(actual, 'utf8');
  if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
    throw new ArbiterError('ERR_A2A_CARD_INVALID_SIGNATURE', 403, `Invalid A2A signature for "${signedCard.agentId}".`);
  }
  return true;
}

/**
 * Async cloud worker A2A v1.0.1 client (Devin / Manus) with submit / poll / cancel lifecycle.
 */
export class A2aClient {
  constructor({ rpcFn = null, secretKey = '' } = {}) {
    this.rpcFn = rpcFn;
    this.secretKey = secretKey;
  }

  async submitTask({ agentCard, taskPayload = {} } = {}) {
    verifyAgentCard(agentCard, this.secretKey);
    if (typeof this.rpcFn !== 'function') {
      throw new ArbiterError('ERR_A2A_NO_TRANSPORT', 400, 'A2A rpcFn is required.');
    }
    return this.rpcFn('tasks/send', { agentId: agentCard?.agentId, payload: taskPayload });
  }

  async getTaskStatus({ taskId } = {}) {
    if (typeof this.rpcFn !== 'function') throw new ArbiterError('ERR_A2A_NO_TRANSPORT', 400, 'A2A rpcFn is required.');
    return this.rpcFn('tasks/get', { taskId });
  }

  async cancelTask({ taskId } = {}) {
    if (typeof this.rpcFn !== 'function') throw new ArbiterError('ERR_A2A_NO_TRANSPORT', 400, 'A2A rpcFn is required.');
    return this.rpcFn('tasks/cancel', { taskId });
  }
}
