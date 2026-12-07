import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';
import { estimateTokens } from '../context/context-compiler.mjs';

/**
 * Hub-and-Spoke Artifact Bus (SHA-256 content-addressed refs instead of chat walls)
 * + bounded `agent-bus` (`max_hops = 4`, `<= 12` msgs / `32000` tokens per thread, `cc: ['chief_ai']`, `NON_BINDING_PROPOSAL`).
 */
export class ArtifactBus {
  constructor({ maxHops = 4, maxMessagesPerThread = 12, maxTokensPerThread = 32000 } = {}) {
    this.maxHops = maxHops;
    this.maxMessagesPerThread = maxMessagesPerThread;
    this.maxTokensPerThread = maxTokensPerThread;
    this.artifacts = new Map(); // sha256 -> { sha256, kind, mediaType, bytes, content }
    this.threads = new Map(); // threadId -> { messages: [], totalTokens: number }
  }

  putArtifact({ kind = 'diff', mediaType = 'text/plain', content = '' } = {}) {
    const raw = typeof content === 'string' ? content : JSON.stringify(content);
    const sha256 = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
    const entry = { sha256, kind, mediaType, bytes: Buffer.byteLength(raw, 'utf8'), content: raw };
    this.artifacts.set(sha256, entry);
    return { sha256, kind, mediaType, bytes: entry.bytes };
  }

  getArtifact(sha256) {
    return this.artifacts.get(sha256) || null;
  }

  postMessage({
    threadId,
    fromAgent,
    toAgent,
    cc = [],
    hopCount = 0,
    summary = '',
    artifactRefs = [],
    binding = false,
  } = {}) {
    if (typeof threadId !== 'string' || !threadId.trim() || !fromAgent || !toAgent) {
      throw new ArbiterError('ERR_BUS_INVALID_MESSAGE', 400, 'String threadId, fromAgent, and toAgent are required.');
    }
    const cleanThreadId = threadId.trim();
    if (binding === true) {
      throw new ArbiterError('ERR_BUS_BINDING_FORBIDDEN', 403, 'Peer agent-bus messages are strictly NON_BINDING_PROPOSAL.');
    }
    const ccList = Array.isArray(cc) ? cc.map(String) : [];
    if (!ccList.includes('chief_ai')) {
      throw new ArbiterError('ERR_BUS_MISSING_CHIEF_CC', 403, 'All agent-bus messages must include cc: ["chief_ai"].');
    }

    const thread = this.threads.get(cleanThreadId) || { messages: [], totalTokens: 0, maxObservedHop: -1 };
    const effectiveHop = Math.max(Number(hopCount) || 0, thread.maxObservedHop + 1);
    if (effectiveHop > this.maxHops) {
      throw new ArbiterError('ERR_BUS_MAX_HOPS_EXCEEDED', 429, `Hop count ${effectiveHop} exceeds max_hops=${this.maxHops}.`);
    }
    if (thread.messages.length >= this.maxMessagesPerThread) {
      throw new ArbiterError(
        'ERR_BUS_THREAD_MSG_LIMIT',
        429,
        `Thread "${cleanThreadId}" exceeded ${this.maxMessagesPerThread} messages.`
      );
    }

    const summaryStr = typeof summary === 'string' ? summary : JSON.stringify(summary ?? '');
    const frozenRefs = Object.freeze((Array.isArray(artifactRefs) ? artifactRefs : []).map((r) =>
      typeof r === 'string' ? r : JSON.stringify(r)
    ));
    const msgTokens = estimateTokens(summaryStr) + estimateTokens(JSON.stringify(frozenRefs));
    if (thread.totalTokens + msgTokens > this.maxTokensPerThread) {
      throw new ArbiterError(
        'ERR_BUS_THREAD_TOKEN_LIMIT',
        429,
        `Thread "${cleanThreadId}" exceeded ${this.maxTokensPerThread} tokens.`
      );
    }

    const msg = Object.freeze({
      threadId: cleanThreadId,
      fromAgent: String(fromAgent),
      toAgent: String(toAgent),
      cc: Object.freeze([...ccList]),
      hopCount: effectiveHop,
      status: 'NON_BINDING_PROPOSAL',
      summary: summaryStr,
      artifactRefs: frozenRefs,
      tokens: msgTokens,
      createdAtUtc: new Date().toISOString(),
    });
    thread.messages.push(msg);
    thread.totalTokens += msgTokens;
    thread.maxObservedHop = effectiveHop;
    this.threads.set(cleanThreadId, thread);
    return msg;
  }
}
