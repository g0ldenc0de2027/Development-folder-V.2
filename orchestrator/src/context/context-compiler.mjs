import { createHash } from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';
import { wrapUntrustedMarkdownAsData } from '../runtime/malfex-guard.mjs';

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 3.5);
}

export function buildPromptCacheKey({
  projectId = 'default', scope = 'task', specEpoch = 1, modelId = 'unknown'
} = {}) {
  const hash = createHash('sha256').update(`${projectId}::${scope}::${specEpoch}::${modelId}`).digest('hex');
  const prefix = `${projectId}:${scope}:e${specEpoch}:${modelId}:${hash.slice(0, 8)}`;
  return { hash, prefix };
}

export function resolvePlaceholders(templateText, placeholders = {}) {
  return String(templateText ?? '').replace(/\{\{((?:SPEC|CONTRACT|LESSON):[^{}\r\n]+)\}\}/g, (match, key) =>
    Object.hasOwn(placeholders, key) ? String(placeholders[key]) : match
  );
}

export function compileContextPack({
  projectId = 'default', scope = 'task', specEpoch = 1, modelId = 'default',
  windowTokens = 8192, rulesText = '', acceptanceCriteria = [], taskText = '',
  evidenceItems = [], historyItems = [], retrievalItems = [], skills = [],
  reserves = {}, placeholders = {}, fuzzySemanticCacheRequested = false
} = {}) {
  if (fuzzySemanticCacheRequested === true) {
    throw new ArbiterError('ERR_FUZZY_CACHE_FORBIDDEN_FOR_CODEGEN', 403, 'Fuzzy semantic cache is forbidden for code generation.');
  }

  const resolvedRules = resolvePlaceholders(rulesText, placeholders);
  const resolvedTask = resolvePlaceholders(taskText, placeholders);
  const T_rules = estimateTokens(resolvedRules) + acceptanceCriteria.reduce(
    (sum, criterion) => sum + estimateTokens(typeof criterion === 'string' ? criterion : JSON.stringify(criterion)), 0
  );
  const T_task = estimateTokens(resolvedTask);
  const normReserve = (val, fallback) => {
    if (val === undefined) return fallback;
    if (!Number.isFinite(val) || val < 0) {
      throw new ArbiterError('ERR_INVALID_CONTEXT_RESERVE', 400, 'Context reserves must be finite nonnegative numbers.');
    }
    return Math.ceil(val);
  };
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) {
    throw new ArbiterError('BLOCKED_CONTEXT', 413, 'windowTokens must be a positive finite number.');
  }
  const R_output = normReserve(reserves?.output, 1024);
  const R_tools = normReserve(reserves?.tools, 512);
  const R_reasoning = normReserve(reserves?.reasoning, 512);
  const R_safety = normReserve(reserves?.safety, 256);
  let totalTokens = T_rules + T_task + R_output + R_tools + R_reasoning + R_safety;

  if (totalTokens > windowTokens) {
    throw new ArbiterError('BLOCKED_CONTEXT', 413, 'Mandatory T_rules, task, and safety reserves exceed W_context.');
  }

  const dropped = [];
  function keepItems(category, items, maxCount = Infinity, maxTokens = Infinity) {
    const kept = [];
    let usedTokens = 0;
    const sorted = (Array.isArray(items) ? items : []).slice().sort((a, b) =>
      (b?.priority ?? b?.relevance ?? 0) - (a?.priority ?? a?.relevance ?? 0)
    );
    for (const item of sorted) {
      const payloadText = item?.text ?? item?.content ?? (typeof item === 'string' ? item : JSON.stringify(item ?? ''));
      const estimated = estimateTokens(payloadText);
      const declared = Number.isFinite(item?.tokens) && item.tokens >= 0 ? Math.ceil(item.tokens) : 0;
      const tokens = Math.max(declared, estimated);
      let reason;
      if (kept.length >= maxCount) reason = 'skill_count_cap';
      else if (usedTokens + tokens > maxTokens) reason = 'skill_token_cap';
      else if (totalTokens + tokens > windowTokens) reason = 'context_budget';

      if (reason) {
        dropped.push({ category, id: item.id, tokens, reason });
      } else {
        if (item?.untrusted === true && typeof payloadText === 'string') {
          const sanitized = wrapUntrustedMarkdownAsData(item.sourcePath || item.id || category, payloadText);
          kept.push({ ...item, text: sanitized.wrapped, injectionFlagged: sanitized.flagged });
        } else {
          kept.push(item);
        }
        usedTokens += tokens;
        totalTokens += tokens;
      }
    }
    return { kept, usedTokens };
  }

  const { kept: keptSkills, usedTokens: T_skills } = keepItems('skills', skills, 3, 1500);
  const { kept: keptRetrieval, usedTokens: T_retrieval } = keepItems('retrieval', retrievalItems);
  const { kept: keptHistory, usedTokens: T_history } = keepItems('history', historyItems);
  const { kept: keptEvidence, usedTokens: T_evidence } = keepItems('evidence', evidenceItems);

  return {
    cacheKey: buildPromptCacheKey({ projectId, scope, specEpoch, modelId }),
    totalTokens,
    windowTokens,
    budgetBreakdown: {
      T_rules, T_task, T_evidence, T_history, T_retrieval, T_skills, R_output, R_tools, R_reasoning, R_safety
    },
    rulesText: resolvedRules,
    acceptanceCriteria,
    taskText: resolvedTask,
    skills: keptSkills,
    evidenceItems: keptEvidence,
    historyItems: keptHistory,
    retrievalItems: keptRetrieval,
    dropped
  };
}
