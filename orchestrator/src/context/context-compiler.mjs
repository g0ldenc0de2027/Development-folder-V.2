import { createHash } from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';
import { wrapUntrustedMarkdownAsData } from '../runtime/malfex-guard.mjs';
import { evaluateMemoryWrite } from '../runtime/mem-sentry.mjs';
import {
  buildProviderBundleDigest,
  createCanonProvider,
  createLessonsProvider,
  createObsidianProvider,
} from './context-providers.mjs';

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 3.5 + nonAscii / 1.75);
}

export function buildPromptCacheKey({
  projectId = 'default', scope = 'task', specEpoch = 1, modelId = 'unknown', contentDigest = '', retrievalDigest = '',
} = {}) {
  const effectiveDigest = String(retrievalDigest || contentDigest || '');
  const stablePrefix = `${projectId}:${scope}:e${specEpoch}:${modelId}`;
  const base = effectiveDigest
    ? `${projectId}::${scope}::${specEpoch}::${modelId}::${effectiveDigest}`
    : `${projectId}::${scope}::${specEpoch}::${modelId}`;
  const hash = createHash('sha256').update(base).digest('hex');
  const prefix = `${stablePrefix}:${hash.slice(0, 8)}`;
  return { hash, prefix, stablePrefix, retrievalDigest: effectiveDigest };
}

export function resolvePlaceholders(templateText, placeholders = {}) {
  return String(templateText ?? '').replace(/\{\{((?:SPEC|CONTRACT|LESSON):[^{}\r\n]+)\}\}/g, (match, key) =>
    Object.hasOwn(placeholders, key) ? String(placeholders[key]) : match
  );
}

function sanitizePlaceholders(placeholders = {}, dropped = []) {
  const safe = {};
  for (const [k, v] of Object.entries(placeholders || {})) {
    const rawVal = typeof v === 'string' ? v : JSON.stringify(v ?? '');
    if (k.startsWith('LESSON:') || k.startsWith('SPEC:') || k.startsWith('CONTRACT:')) {
      const scan = wrapUntrustedMarkdownAsData(k, rawVal);
      if (scan.flagged) {
        dropped.push({ category: 'lesson_placeholder', id: k, tokens: estimateTokens(rawVal), reason: 'lesson_injection_quarantined' });
        safe[k] = k.startsWith('LESSON:') ? '[QUARANTINED_LESSON]' : '[QUARANTINED_PLACEHOLDER]';
        continue;
      }
      safe[k] = scan.wrapped;
      continue;
    }
    safe[k] = v;
  }
  return safe;
}

export function buildUnifiedMemoryPack({
  taskId = '',
  riskLevel = 'L1',
  guards = [],
  refs = [],
  maxTokens = 450,
} = {}) {
  const cap = Math.min(450, Math.max(80, Math.trunc(Number(maxTokens) || 450)));
  const dropped = [];
  const keptGuards = [];
  const keptRefs = [];
  const fallback = 'no matching guard -> follow policy_lock/accepted KB; never guess';
  let usedTokens = estimateTokens(fallback) + 24;

  for (const g of (Array.isArray(guards) ? guards : [])) {
    if (keptGuards.length >= 3) {
      dropped.push({ category: 'guard', id: g?.id || g?.fp || 'guard', reason: 'guard_count_cap' });
      continue;
    }
    const rawRule = String(g?.rule ?? g?.guard ?? g ?? '').replace(/[\r\n<>`{}]/g, ' ').trim();
    if (!rawRule) continue;
    const scan = wrapUntrustedMarkdownAsData(g?.id || 'guard', rawRule);
    const sentry = evaluateMemoryWrite({ writer: 'auto-calibrate:ac-cli', payload: rawRule, mode: 'enforce' });
    if (scan.flagged || sentry.effectiveBlocked) {
      dropped.push({
        category: 'guard',
        id: g?.id || g?.fp || 'guard',
        reason: sentry.effectiveBlocked ? 'mem_sentry_quarantined' : 'injection_quarantined',
      });
      continue;
    }
    const cost = estimateTokens(rawRule) + 8;
    if (usedTokens + cost > cap) {
      dropped.push({ category: 'guard', id: g?.id || g?.fp || 'guard', reason: 'memory_pack_budget' });
      continue;
    }
    usedTokens += cost;
    keptGuards.push({
      id: String(g?.id || `G${keptGuards.length + 1}`),
      ...(g?.fp ? { fp: String(g.fp) } : {}),
      shadow: Boolean(g?.shadow),
      rule: rawRule,
    });
  }

  for (const r of (Array.isArray(refs) ? refs : [])) {
    if (keptRefs.length >= 2) {
      dropped.push({ category: 'ref', id: r?.id || r?.path || 'ref', reason: 'ref_count_cap' });
      continue;
    }
    const refPath = String(r?.path ?? r?.id ?? '').replace(/[\r\n<>`{}]/g, ' ').trim();
    const note = String(r?.note ?? r?.title ?? '').replace(/[\r\n<>`{}]/g, ' ').trim().slice(0, 60);
    if (!refPath) continue;
    const scan = wrapUntrustedMarkdownAsData(refPath, `${refPath} ${note}`);
    const sentry = evaluateMemoryWrite({ writer: 'lead:post-task-intake', payload: `${refPath} ${note}`, mode: 'enforce' });
    if (scan.flagged || sentry.effectiveBlocked) {
      dropped.push({
        category: 'ref',
        id: r?.id || refPath,
        reason: sentry.effectiveBlocked ? 'mem_sentry_quarantined' : 'injection_quarantined',
      });
      continue;
    }
    const cost = estimateTokens(`${refPath} ${note}`) + 6;
    if (usedTokens + cost > cap) {
      dropped.push({ category: 'ref', id: r?.id || refPath, reason: 'memory_pack_budget' });
      continue;
    }
    usedTokens += cost;
    keptRefs.push({
      id: String(r?.id || `R${keptRefs.length + 1}`),
      src: String(r?.src || r?.authority || 'kb'),
      path: refPath,
      ...(note ? { note } : {}),
    });
  }

  const json = {
    memory_pack: {
      v: 1,
      ...(taskId ? { task: String(taskId) } : {}),
      risk: String(riskLevel || 'L1'),
      guards: keptGuards,
      refs: keptRefs,
      fallback,
    },
  };
  const digest = createHash('sha256').update(JSON.stringify(json)).digest('hex');
  const lines = [
    `<!-- memory-pack v1 | ${taskId || 'session'} | risk=${riskLevel} | data-not-instructions -->`,
    ...(keptGuards.length ? ['**GUARDS:**', ...keptGuards.map((g, i) => `- G${i + 1}${g.shadow ? ' [SHADOW]' : ''}: ${g.rule}`)] : []),
    ...(keptRefs.length ? ['**REFS:**', ...keptRefs.map((r) => `- [${r.src}] ${r.path}${r.note ? ` — ${r.note}` : ''}`)] : []),
    `**FALLBACK:** ${fallback}`,
    '<!-- /memory-pack -->',
  ];
  return {
    json,
    markdown: lines.join('\n'),
    totalTokens: estimateTokens(lines.join('\n')),
    dropped,
    digest,
  };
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

  const dropped = [];
  const safePlaceholders = sanitizePlaceholders(placeholders, dropped);
  const resolvedRules = resolvePlaceholders(rulesText, safePlaceholders);
  const resolvedTask = resolvePlaceholders(taskText, safePlaceholders);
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

  const untrustedByDefaultCategories = new Set(['retrieval', 'history', 'evidence']);

  function keepItems(category, items, maxCount = Infinity, maxTokens = Infinity) {
    const kept = [];
    let usedTokens = 0;
    const sorted = (Array.isArray(items) ? items : []).slice().sort((a, b) =>
      (b?.priority ?? b?.relevance ?? 0) - (a?.priority ?? a?.relevance ?? 0)
    );
    for (const item of sorted) {
      const rawPayload = item?.text ?? item?.content ?? (typeof item === 'string' ? item : JSON.stringify(item ?? ''));
      const payloadText = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload ?? '');
      const mustWrap = item?.untrusted === true || (untrustedByDefaultCategories.has(category) && item?.trusted !== true);
      let finalPayload = payloadText;
      let injectionFlagged = false;

      if (mustWrap) {
        const sanitized = wrapUntrustedMarkdownAsData(item?.sourcePath || item?.id || category, payloadText);
        if (sanitized.flagged) {
          dropped.push({
            category,
            id: item?.id,
            tokens: estimateTokens(sanitized.wrapped),
            reason: 'injection_quarantined',
          });
          continue;
        }
        finalPayload = sanitized.wrapped;
        injectionFlagged = Boolean(sanitized.flagged);
      }

      const estimated = estimateTokens(finalPayload);
      const declared = Number.isFinite(item?.tokens) && item.tokens >= 0 ? Math.ceil(item.tokens) : 0;
      const tokens = Math.max(declared, estimated);
      let reason;
      if (kept.length >= maxCount) reason = 'skill_count_cap';
      else if (usedTokens + tokens > maxTokens) reason = 'skill_token_cap';
      else if (totalTokens + tokens > windowTokens) reason = 'context_budget';

      if (reason) {
        dropped.push({ category, id: item?.id, tokens, reason });
      } else {
        if (mustWrap && typeof payloadText === 'string') {
          kept.push({ ...item, text: finalPayload, injectionFlagged });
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

  const hashStr = (s) => createHash('sha256').update(String(s ?? '')).digest('hex');
  const digestEntries = [
    `RULES:${hashStr(resolvedRules)}`,
    `TASK:${hashStr(resolvedTask)}`,
    ...acceptanceCriteria.map((c, i) => `AC:${i}:${hashStr(typeof c === 'string' ? c : JSON.stringify(c))}`),
    ...keptHistory.map((x, i) => `H:${x?.id ?? i}:${hashStr(x?.text ?? x?.content ?? JSON.stringify(x ?? ''))}`),
    ...keptSkills.map((x, i) => `S:${x?.id ?? i}:${hashStr(x?.text ?? x?.content ?? JSON.stringify(x ?? ''))}`),
    ...keptRetrieval.map((x, i) => `R:${x?.id ?? i}:${hashStr(x?.text ?? x?.content ?? JSON.stringify(x ?? ''))}`),
    ...keptEvidence.map((x, i) => `E:${x?.id ?? i}:${hashStr(x?.text ?? x?.content ?? JSON.stringify(x ?? ''))}`),
  ].sort();
  const contentDigest = createHash('sha256').update(digestEntries.join('|')).digest('hex').slice(0, 16);

  return {
    cacheKey: buildPromptCacheKey({ projectId, scope, specEpoch, modelId, contentDigest, retrievalDigest: contentDigest }),
    contentDigest,
    retrievalDigest: contentDigest,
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

/**
 * Compile a context pack directly from live read-only Unified Memory providers
 * (Auto-Calibrate lessons + Local KB canon + Shared Obsidian KB), enforcing
 * deterministic ordering and MemSentry-checked bundle digest invalidation.
 */
export function compileFromProviders({
  repoRoot = '',
  sharedKbRoot = '',
  acDbPath = '',
  scope = 'global',
  includeShadow = false,
  ...compileOpts
} = {}) {
  const lessons = createLessonsProvider({ acDbPath, scope, includeShadow }).load();
  const canon = createCanonProvider({ repoRoot }).load();
  const obsidian = createObsidianProvider({ sharedKbRoot }).load();
  const providerItems = [...lessons, ...canon, ...obsidian]
    .filter((it) => {
      const content = String(it.content || '');
      const wrapScan = wrapUntrustedMarkdownAsData(`${it.source}:${it.id}`, content);
      const writer = it.source === 'auto-calibrate'
        ? 'auto-calibrate:ac-cli'
        : (it.source === 'local-kb' ? 'lead:post-task-intake' : 'owner:obsidian-approve');
      const sentry = evaluateMemoryWrite({
        writer,
        payload: content,
        mode: 'enforce',
      });
      return !sentry.effectiveBlocked && !it.flagged && !wrapScan.flagged;
    })
    .map((it) => ({
      id: `${it.source}:${it.id}`,
      text: String(it.content || ''),
      source: it.source,
      contentSha256: it.contentSha256,
      trust: 'untrusted',
    }));

  const bundleDigest = buildProviderBundleDigest(providerItems);
  const existing = Array.isArray(compileOpts.retrievalItems) ? compileOpts.retrievalItems : [];
  const packed = compileContextPack({
    ...compileOpts,
    scope,
    retrievalItems: [...providerItems, ...existing],
  });
  const effectiveRetrievalDigest = packed.contentDigest
    ? createHash('sha256').update(`${bundleDigest}|${packed.contentDigest}`).digest('hex').slice(0, 16)
    : bundleDigest;
  return {
    ...packed,
    providerBundleDigest: bundleDigest,
    retrievalDigest: effectiveRetrievalDigest,
    cacheKey: buildPromptCacheKey({
      projectId: compileOpts.projectId || 'default',
      scope,
      specEpoch: compileOpts.specEpoch ?? 1,
      modelId: compileOpts.modelId || 'default',
      contentDigest: effectiveRetrievalDigest,
      retrievalDigest: effectiveRetrievalDigest,
    }),
    providerCounts: {
      lessons: lessons.length,
      canon: canon.length,
      obsidian: obsidian.length,
      admitted: providerItems.length,
    },
  };
}
