import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildInspectorInvocation,
  defaultCliExecutor,
} from './improvement-inspector-runner.mjs';
import { getPersistentLlmCircuitBreaker } from './llm-circuit-breaker-store.mjs';
import {
  hasRetrievalSubject,
  hybridRankCatalogRecords,
  quotaRoundRobinByBlockType,
} from './kb-hybrid-search.mjs';
import { redactSecrets } from './redaction.mjs';
import {
  createAttemptIdentity,
  createTaskCapsule,
  evaluateProviderUsageReceiptGate,
  validateTaskCapsule,
} from './continuity-contracts.mjs';
import { evaluateBudgetGate } from './finops-governance.mjs';
import { buildGenAiOtelSpan, buildUsageReceiptV2 } from './usage-receipts.mjs';

const MAX_REPLY_CHARS = 12000;
const MAX_KB_CATALOG_BYTES = 25 * 1024 * 1024;
const DEFAULT_PROMPT_TIMEOUT_MS = 60000;
export const DEFAULT_MAX_A2A_HOPS = 4;
const SOFT_ERROR_STATUS_RE = /^(?:error|failed|failure|rejected|denied|halted|blocked|timeout)$/i;
const SOFT_ERROR_TYPE_RE = /^(?:error|step_error|fatal)$/i;

/**
 * Enforces a hard hop limit on multi-agent A2A threads to stop infinite ping-pong loops (IMP-0097).
 */
export function evaluateA2aHopGuard({ hopCount = 0, maxHops = DEFAULT_MAX_A2A_HOPS } = {}) {
  const numericMax = Number(maxHops);
  const effectiveMax = Number.isInteger(numericMax) && numericMax >= 1
    ? Math.min(16, numericMax)
    : DEFAULT_MAX_A2A_HOPS;
  if (!Number.isInteger(hopCount) || hopCount < 0) {
    return {
      ok: false,
      errorCode: 'A2A_INVALID_HOP_COUNT',
      severity: 'P0',
      hopCount,
      maxHops: effectiveMax,
      error: `Недопустимое значение hopCount (${String(hopCount)}): требуется неотрицательное целое.`,
    };
  }
  if (hopCount >= effectiveMax) {
    return {
      ok: false,
      errorCode: 'A2A_LOOP_HALTED',
      severity: 'P0',
      hopCount,
      maxHops: effectiveMax,
      error: `A2A-цикл остановлен (halted_loop): hopCount=${hopCount} достиг лимита maxHops=${effectiveMax}.`,
    };
  }
  return {
    ok: true,
    hopCount,
    nextHopCount: hopCount + 1,
    maxHops: effectiveMax,
  };
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function sanitizeSoftErrorCode(rawCode) {
  const redacted = redactSecrets(String(rawCode ?? '').trim());
  return SAFE_ERROR_CODE_RE.test(redacted) ? redacted : 'SOFT_ERROR';
}

function detectJsonSoftError(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const statusStr = typeof obj.status === 'string' ? obj.status.trim() : '';
  const typeStr = typeof obj.type === 'string' ? obj.type.trim() : '';
  const hasExplicitBoolFail = obj.is_error === true || obj.ok === false || obj.success === false;
  const hasStatusFail = Boolean(statusStr) && SOFT_ERROR_STATUS_RE.test(statusStr);
  const hasTypeFail = Boolean(typeStr) && SOFT_ERROR_TYPE_RE.test(typeStr);
  const hasErrorObj = Boolean(
    obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error) && Object.keys(obj.error).length > 0,
  );
  const hasErrorField = (typeof obj.error === 'string' && obj.error.trim().length > 0) || hasErrorObj;
  if (!hasExplicitBoolFail && !hasStatusFail && !hasTypeFail && !hasErrorField) return null;

  let code = 'SOFT_ERROR';
  let detail = '';
  if (typeof obj.error === 'string' && obj.error.trim()) {
    detail = obj.error.trim();
  } else if (hasErrorObj) {
    code = sanitizeSoftErrorCode(obj.error.code || code);
    detail = String(obj.error.message || obj.error.error || obj.error.code || '').trim();
    if (!detail) {
      try { detail = JSON.stringify(obj.error); } catch { detail = 'structured_error'; }
    }
  }
  if (!detail) {
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      detail = obj.errors.map((e) => (typeof e === 'string' ? e : (e?.message || JSON.stringify(e)))).filter(Boolean).join('; ');
    } else if (typeof obj.message === 'string' && obj.message.trim()) detail = obj.message.trim();
    else if (typeof obj.result === 'string' && obj.result.trim()) detail = obj.result.trim();
    else if (statusStr) detail = `CLI status=${statusStr}`;
    else if (typeStr) detail = `CLI event=${typeStr}`;
    else detail = 'CLI returned error flag with exit code 0';
  }
  if (code === 'SOFT_ERROR') {
    if (typeof obj.error_code === 'string' && obj.error_code.trim()) code = sanitizeSoftErrorCode(obj.error_code);
    else if (typeof obj.code === 'string' && obj.code.trim()) code = sanitizeSoftErrorCode(obj.code);
    else if (hasStatusFail) code = sanitizeSoftErrorCode(`STATUS_${statusStr.toUpperCase()}`);
    else if (hasTypeFail) code = sanitizeSoftErrorCode(`EVENT_${typeStr.toUpperCase()}`);
  }
  return { code: sanitizeSoftErrorCode(code), message: detail };
}

const RUNNER_DEFAULTS = Object.freeze({
  workbuddy: 'hy4.1-flash',
  mimo: 'xiaomi/mimo-v2.6-flash',
  deepseek: 'deepseek-flash',
  kimi: 'kimi-code/k3.2-flash',
  zcode: 'GLM-5.3-Flash',
  qoder: 'MiniMax-M4',
  codex: 'gpt-6.3-astra',
});

const PROVIDER_ALIASES = Object.freeze({
  workbuddy: 'workbuddy',
  'workbuddy-ai': 'workbuddy',
  mimo: 'mimo',
  'xiaomi-mimo': 'mimo',
  deepseek: 'deepseek',
  'deepseek-harness': 'deepseek',
  kimi: 'kimi',
  'kimi-cli': 'kimi',
  zcode: 'zcode',
  glm: 'zcode',
  qoder: 'qoder',
  'qoder-ai': 'qoder',
  codex: 'codex',
  'openai-codex': 'codex',
});

export function normalizeFleetProviderId(rawId) {
  const key = String(rawId || '').trim().toLowerCase();
  if (!key || key === 'antigravity') return null;
  return PROVIDER_ALIASES[key] || null;
}

export function getDefaultFleetModel(runnerId) {
  const key = normalizeFleetProviderId(runnerId) || String(runnerId || '').trim().toLowerCase();
  return RUNNER_DEFAULTS[key] || '';
}

export function pickCrossVendorPartner(runnerId) {
  const key = normalizeFleetProviderId(runnerId) || String(runnerId || '').trim().toLowerCase();
  return key === 'workbuddy' ? 'mimo' : 'workbuddy';
}

function clampTokens(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1e8, Math.round(n));
}

function clampCost(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1e5, n);
}

function pickJsonReplyText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  for (const k of ['result', 'text', 'reply', 'content', 'output']) {
    if (typeof obj[k] === 'string' && obj[k].trim()) return obj[k];
  }
  if (typeof obj.message?.content === 'string' && obj.message.content.trim()) {
    return obj.message.content;
  }
  return '';
}

function extractJsonMetrics(obj) {
  if (!obj || typeof obj !== 'object') return { tokensUsed: 0, costUsd: 0 };
  const rawTokens = obj.usage?.total_tokens
    ?? obj.usage?.totalTokens
    ?? obj.tokens?.total
    ?? obj.part?.tokens?.total
    ?? (typeof obj.tokens === 'number' ? obj.tokens : 0);
  const rawCost = obj.total_cost_usd ?? obj.cost_usd ?? obj.cost ?? obj.part?.cost ?? 0;
  return {
    tokensUsed: clampTokens(rawTokens),
    costUsd: clampCost(rawCost),
  };
}

export function extractFleetReplyText(rawOutput) {
  const raw = String(rawOutput ?? '').trim();
  if (!raw) return { text: '', tokensUsed: 0, costUsd: 0, softError: '', softErrorCode: '' };

  let tokensUsed = 0;
  let costUsd = 0;
  const ndjsonTextParts = [];
  let sawNdjsonEvent = false;
  let softError = '';
  let softErrorCode = '';

  const captureSoftErr = (evt) => {
    if (softError) return;
    const found = detectJsonSoftError(evt);
    if (found) {
      softError = redactSecrets(found.message).slice(0, 240);
      softErrorCode = found.code;
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed);
      if (!evt || typeof evt !== 'object') continue;
      if (evt.type === 'text' && typeof evt.part?.text === 'string') {
        sawNdjsonEvent = true;
        ndjsonTextParts.push(evt.part.text);
        if (evt.is_error === true || evt.ok === false || evt.success === false) {
          captureSoftErr(evt);
        }
      } else if (evt.type === 'step_finish') {
        sawNdjsonEvent = true;
        const m = extractJsonMetrics(evt);
        tokensUsed = Math.min(1e8, tokensUsed + m.tokensUsed);
        costUsd = Math.min(1e5, costUsd + m.costUsd);
        captureSoftErr(evt);
      } else if (evt.type === 'result') {
        sawNdjsonEvent = true;
        if (typeof evt.result === 'string') {
          ndjsonTextParts.push(evt.result);
        }
        const m = extractJsonMetrics(evt);
        tokensUsed = Math.min(1e8, tokensUsed + m.tokensUsed);
        costUsd = Math.min(1e5, costUsd + m.costUsd);
        captureSoftErr(evt);
      } else if (typeof evt.type === 'string' && SOFT_ERROR_TYPE_RE.test(evt.type.trim())) {
        sawNdjsonEvent = true;
        captureSoftErr(evt);
      } else if (!evt.type) {
        if (detectJsonSoftError(evt)) {
          sawNdjsonEvent = true;
          captureSoftErr(evt);
        }
      }
    } catch {
      // Ignore non-JSON lines in mixed CLI streams
    }
  }

  let extracted = '';
  if (sawNdjsonEvent && ndjsonTextParts.length > 0) {
    extracted = ndjsonTextParts.join('');
  } else {
    try {
      const parsed = JSON.parse(raw);
      captureSoftErr(parsed);
      const fromJson = pickJsonReplyText(parsed);
      const m = extractJsonMetrics(parsed);
      if (m.tokensUsed > 0) tokensUsed = m.tokensUsed;
      if (m.costUsd > 0) costUsd = m.costUsd;
      extracted = fromJson || raw;
    } catch {
      extracted = raw;
    }
  }

  const safeText = redactSecrets(String(extracted || '').trim()).slice(0, MAX_REPLY_CHARS);
  return { text: safeText, tokensUsed, costUsd, softError, softErrorCode };
}

function normalizeBlockedBudgetGate(rawGate, source = 'explicit_gate') {
  return {
    allowed: false,
    tier: String(rawGate?.tier || 'INVALID_GATE'),
    gate: String(rawGate?.gate || 'BLOCK_100'),
    utilizationPct: rawGate?.utilizationPct ?? null,
    remainingUsd: rawGate?.remainingUsd ?? 0,
    budgetLimitUsd: rawGate?.budgetLimitUsd ?? null,
    spentUsd: rawGate?.spentUsd ?? null,
    projectedTotalUsd: rawGate?.projectedTotalUsd ?? null,
    source,
  };
}

function isStrictNonNegNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

function extractVerifiedLiveMonthlySpend(summaryData) {
  if (!summaryData || typeof summaryData !== 'object') return null;
  const month = summaryData.totals?.month;
  const spend = month?.estimatedApiCostUsd;
  if (!isStrictNonNegNumber(spend)) return null;
  const hasProviderTelemetry = Boolean(
    summaryData.byProvider
    && typeof summaryData.byProvider === 'object'
    && Object.values(summaryData.byProvider).some((p) => p?.telemetryAvailable === true),
  );
  const hasEvidence = summaryData.telemetryReady === true
    || hasProviderTelemetry
    || (isStrictNonNegNumber(month?.sessions) && month.sessions > 0)
    || (isStrictNonNegNumber(summaryData.totals?.allTime?.sessions) && summaryData.totals.allTime.sessions > 0)
    || (isStrictNonNegNumber(month?.totalTokens) && month.totalTokens > 0)
    || spend > 0;
  return hasEvidence ? spend : null;
}

const budgetScopeLocks = new Map();
const inFlightBudgetReservations = new Map();

function resolveBudgetScopeKey(store, ctx) {
  return String(store?.roots?.dataDir || ctx?.roots?.dataDir || ctx?.store?.roots?.dataDir || '__default__');
}

function withBudgetScopeLock(scopeKey, fn) {
  const prev = budgetScopeLocks.get(scopeKey) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(() => undefined, () => undefined).finally(() => {
    if (budgetScopeLocks.get(scopeKey) === tail) budgetScopeLocks.delete(scopeKey);
  });
  budgetScopeLocks.set(scopeKey, tail);
  return next;
}

/**
 * Mandatory fail-closed FinOps budget gate resolver for all fleet CLI executions (IMP-0341 / DF-F03).
 * Explicit `budgetGate` objects are tighten-only: `{ allowed: false }` blocks immediately,
 * while `{ allowed: true }` never bypasses configured monthly budget policy.
 */
export async function resolveFleetBudgetGate({
  budgetGate,
  store = null,
  ctx = null,
  budgetLimitUsd = undefined,
  spentUsd = undefined,
  projectedAddUsd = 0,
  reservedUsd = 0,
} = {}) {
  if (budgetGate !== undefined) {
    if (!budgetGate || typeof budgetGate !== 'object' || budgetGate.allowed !== true) {
      return normalizeBlockedBudgetGate(budgetGate, 'explicit_gate');
    }
  }

  let controlConfig = ctx?.controlConfig;
  const effectiveStore = store || ctx?.store || null;
  if (!controlConfig || typeof controlConfig !== 'object') {
    if (typeof effectiveStore?.readControlConfig === 'function') {
      try {
        controlConfig = await effectiveStore.readControlConfig();
      } catch {
        return {
          ...evaluateBudgetGate({ spentUsd: NaN, projectedAddUsd: 0, budgetLimitUsd: 0 }),
          source: 'config_read_error',
        };
      }
    } else {
      controlConfig = effectiveStore?.getConfig?.() || {};
    }
  }

  const configuredRaw = controlConfig?.finopsBudget?.monthlyLimitUsd;
  const hasConfigured = configuredRaw !== undefined && configuredRaw !== null && configuredRaw !== '';
  const hasOverride = budgetLimitUsd !== undefined && budgetLimitUsd !== null && budgetLimitUsd !== '';
  if ((hasConfigured && !isStrictNonNegNumber(configuredRaw)) || (hasOverride && !isStrictNonNegNumber(budgetLimitUsd))) {
    return {
      ...evaluateBudgetGate({ spentUsd: NaN, projectedAddUsd: 0, budgetLimitUsd: 0 }),
      source: 'invalid_limit',
    };
  }
  let effectiveLimit = null;
  if (hasConfigured && hasOverride) {
    effectiveLimit = Math.min(configuredRaw, budgetLimitUsd);
  } else if (hasConfigured) {
    effectiveLimit = configuredRaw;
  } else if (hasOverride) {
    effectiveLimit = budgetLimitUsd;
  }

  const validProjected = isStrictNonNegNumber(projectedAddUsd) ? projectedAddUsd : NaN;
  const validReserved = isStrictNonNegNumber(reservedUsd) ? reservedUsd : 0;
  const totalProjected = Number.isFinite(validProjected) ? validProjected + validReserved : NaN;

  if (effectiveLimit === null) {
    if (!Number.isFinite(validProjected)) {
      return {
        ...evaluateBudgetGate({ spentUsd: 0, projectedAddUsd: NaN, budgetLimitUsd: 0 }),
        source: 'invalid_projected_cost',
      };
    }
    const unbounded = {
      ...evaluateBudgetGate({ spentUsd: 0, projectedAddUsd: totalProjected, budgetLimitUsd: null }),
      source: 'unbounded',
    };
    return budgetGate !== undefined ? { ...budgetGate, source: budgetGate.source || 'explicit_gate' } : unbounded;
  }

  let liveSpent = extractVerifiedLiveMonthlySpend(ctx?.finopsSummary);
  if (liveSpent === null && ctx?.budgetSpentUsd !== undefined) {
    liveSpent = isStrictNonNegNumber(ctx.budgetSpentUsd) ? ctx.budgetSpentUsd : null;
  }
  if (liveSpent === null && typeof ctx?.getMonthlySpentUsd === 'function') {
    try {
      const val = await ctx.getMonthlySpentUsd();
      liveSpent = isStrictNonNegNumber(val) ? val : null;
    } catch {
      liveSpent = null;
    }
  }
  if (liveSpent === null) {
    const usageMod = ctx?.registry?.modulesById?.get?.('usage-economics')
      || ctx?.registry?.getModule?.('usage-economics');
    if (usageMod && typeof usageMod.getSummary === 'function') {
      try {
        const summary = await usageMod.getSummary(ctx);
        liveSpent = extractVerifiedLiveMonthlySpend(summary?.data);
      } catch {
        liveSpent = null;
      }
    }
  }

  // Never fall back to caller-supplied spentUsd when live telemetry is missing under a configured limit.
  const callerSpent = isStrictNonNegNumber(spentUsd) ? spentUsd : null;
  let effectiveSpent;
  let source;
  if (liveSpent !== null) {
    effectiveSpent = callerSpent !== null ? Math.max(liveSpent, callerSpent) : liveSpent;
    source = 'live_telemetry';
  } else {
    effectiveSpent = NaN;
    source = 'missing_live_spend';
  }

  const configuredGate = {
    ...evaluateBudgetGate({
      spentUsd: effectiveSpent,
      projectedAddUsd: totalProjected,
      budgetLimitUsd: effectiveLimit,
    }),
    source,
  };
  if (!configuredGate.allowed) return configuredGate;
  return configuredGate;
}

export async function runFleetPrompt({
  providerId,
  modelId = '',
  prompt,
  cwd = '',
  pluginRoot = '',
  timeoutMs = DEFAULT_PROMPT_TIMEOUT_MS,
  hopCount = 0,
  maxHops = DEFAULT_MAX_A2A_HOPS,
  taskId = '',
  accountId = 'primary',
  previousAttempt = null,
  usageReceipt = null,
  enforceUsageReceipt = false,
  budgetGate,
  store = null,
  ctx = null,
  budgetLimitUsd = undefined,
  spentUsd = undefined,
  projectedAddUsd = 0,
  taskCapsule = null,
  captureFacts = null,
  cliExecutor = null,
  circuitBreaker = null,
  bypassCircuitBreaker = false,
} = {}) {
  const hopCheck = evaluateA2aHopGuard({ hopCount, maxHops });
  if (!hopCheck.ok) {
    return {
      ok: false,
      errorCode: hopCheck.errorCode,
      severity: hopCheck.severity,
      error: hopCheck.error,
      hopCount: hopCheck.hopCount,
      maxHops: hopCheck.maxHops,
      providerId: String(providerId || ''),
      modelId: String(modelId || '').trim(),
      latencyMs: 0,
    };
  }
  const runnerId = normalizeFleetProviderId(providerId);
  const requestedModel = String(modelId || '').trim();
  if (!runnerId) {
    return {
      ok: false,
      errorCode: 'HOST_ONLY_PROVIDER',
      error: 'Провайдер работает в окне хоста и не имеет headless CLI.',
      providerId: String(providerId || ''),
      modelId: requestedModel,
      latencyMs: 0,
    };
  }
  const model = requestedModel || getDefaultFleetModel(runnerId);
  const inv = buildInspectorInvocation({ id: runnerId, model }, String(prompt || ''), { cwd, pluginRoot });
  if (!inv) {
    return {
      ok: false,
      errorCode: 'HOST_ONLY_PROVIDER',
      error: 'Провайдер работает в окне хоста и не имеет headless CLI.',
      providerId: runnerId,
      modelId: model,
      latencyMs: 0,
    };
  }
  let activeCapsule = taskCapsule;
  try {
    if (!activeCapsule && Array.isArray(captureFacts)) {
      activeCapsule = createTaskCapsule({
        taskId: taskId || runnerId,
        phase: 'CAPTURE',
        facts: captureFacts,
      });
    }
    if (activeCapsule) {
      const capCheck = validateTaskCapsule(activeCapsule, { expectedTaskId: taskId || '' });
      if (!capCheck.ok) {
        return {
          ok: false,
          errorCode: 'CAPSULE_INVALID',
          capsuleErrorCode: capCheck.errorCode,
          error: `TaskCapsule не прошла проверку целостности (${capCheck.errorCode}).`,
          providerId: runnerId,
          modelId: model,
          latencyMs: 0,
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      errorCode: 'CAPSULE_INVALID',
      capsuleErrorCode: String(err?.message || 'CAPSULE_CREATE_FAILED').slice(0, 64),
      error: `Ошибка TaskCapsule: ${redactSecrets(String(err?.message || 'invalid')).slice(0, 180)}`,
      providerId: runnerId,
      modelId: model,
      latencyMs: 0,
    };
  }
  const cleanAccountId = String(accountId || '').trim() || 'primary';
  const capsuleId = activeCapsule?.capsuleId || '';
  if (enforceUsageReceipt || usageReceipt !== null) {
    const receiptGate = evaluateProviderUsageReceiptGate({
      receipt: usageReceipt,
      expectedProviderId: runnerId,
      expectedAccountId: cleanAccountId,
    });
    if (!receiptGate.allowed) {
      return {
        ok: false,
        errorCode: receiptGate.code,
        error: receiptGate.reason,
        providerId: runnerId,
        modelId: model,
        capsuleId,
        latencyMs: 0,
      };
    }
  }
  const scopeKey = resolveBudgetScopeKey(store, ctx);
  let reservedAmount = 0;
  const effectiveBudgetGate = await withBudgetScopeLock(scopeKey, async () => {
    const initialReserved = inFlightBudgetReservations.get(scopeKey) || 0;
    const gate = await resolveFleetBudgetGate({
      budgetGate,
      store,
      ctx,
      budgetLimitUsd,
      spentUsd,
      projectedAddUsd,
      reservedUsd: initialReserved,
    });
    // Re-read current reservation synchronously after any async telemetry await so releases cannot be resurrected.
    const latestReserved = inFlightBudgetReservations.get(scopeKey) || 0;
    if (gate.allowed && latestReserved > initialReserved && gate.budgetLimitUsd !== null) {
      const recheck = evaluateBudgetGate({
        spentUsd: gate.spentUsd,
        projectedAddUsd: (isStrictNonNegNumber(projectedAddUsd) ? projectedAddUsd : NaN) + latestReserved,
        budgetLimitUsd: gate.budgetLimitUsd,
      });
      if (!recheck.allowed) {
        return { ...recheck, source: gate.source };
      }
    }
    if (gate.allowed && isStrictNonNegNumber(projectedAddUsd) && projectedAddUsd > 0) {
      reservedAmount = projectedAddUsd;
      inFlightBudgetReservations.set(scopeKey, latestReserved + reservedAmount);
    }
    return gate;
  });
  const releaseReservation = () => {
    if (reservedAmount <= 0) return;
    const amount = reservedAmount;
    reservedAmount = 0;
    const cur = inFlightBudgetReservations.get(scopeKey) || 0;
    const next = Math.max(0, cur - amount);
    if (next === 0) inFlightBudgetReservations.delete(scopeKey);
    else inFlightBudgetReservations.set(scopeKey, next);
  };
  if (!effectiveBudgetGate.allowed) {
    return {
      ok: false,
      errorCode: 'FINOPS_BUDGET_BLOCKED',
      error: `Запуск заблокирован FinOps budget gate (${effectiveBudgetGate.tier || 'BLOCK_100'}).`,
      budgetGate: effectiveBudgetGate,
      providerId: runnerId,
      modelId: model,
      capsuleId,
      latencyMs: 0,
    };
  }
  let attemptIdentity;
  try {
    attemptIdentity = createAttemptIdentity({
      taskId,
      providerId: runnerId,
      modelId: model,
      accountId: cleanAccountId,
      previousAttempt,
    });
  } catch (err) {
    releaseReservation();
    return {
      ok: false,
      errorCode: 'ATTEMPT_IDENTITY_INVALID',
      error: `Некорректная AttemptIdentity: ${redactSecrets(String(err?.message || 'invalid')).slice(0, 180)}`,
      providerId: runnerId,
      modelId: model,
      capsuleId,
      latencyMs: 0,
    };
  }
  const breaker = bypassCircuitBreaker ? null : (circuitBreaker || getPersistentLlmCircuitBreaker());
  const nowStart = Date.now();
  let startGeneration = null;
  if (breaker) {
    const gate = breaker.canExecute(runnerId, nowStart);
    startGeneration = Number.isInteger(gate.generation) ? gate.generation : null;
    if (!gate.allowed) {
      releaseReservation();
      return {
        ok: false,
        errorCode: 'PROVIDER_CIRCUIT_OPEN',
        error: `Провайдер ${runnerId} временно на паузе (circuit breaker: ${gate.lastKind || 'OPEN'}, повтор через ${Math.ceil(gate.retryAfterMs / 1000)}с).`,
        retryAfterMs: gate.retryAfterMs,
        failureClass: gate.lastKind || '',
        providerId: runnerId,
        modelId: model,
        latencyMs: 0,
      };
    }
  }
  const execFn = typeof cliExecutor === 'function' ? cliExecutor : defaultCliExecutor;
  const started = Date.now();
  let raw;
  try {
    raw = await execFn(inv, { cwd, timeoutMs });
  } catch (err) {
    raw = { ok: false, stdout: '', stderr: String(err?.message || 'CLI_EXEC_FAILED'), exitCode: 1 };
  } finally {
    releaseReservation();
  }
  const latencyMs = Math.max(0, Date.now() - started);
  const extracted = extractFleetReplyText(raw?.stdout || '');
  if (raw?.ok && extracted.softError) {
    const cbRes = breaker
      ? breaker.recordFailure(runnerId, { stderr: extracted.softError, stdout: raw?.stdout, errorMessage: extracted.softError }, Date.now())
      : null;
    return {
      ok: false,
      errorCode: 'CLI_SOFT_ERROR',
      softErrorCode: extracted.softErrorCode || 'SOFT_ERROR',
      error: extracted.softError,
      failureClass: cbRes?.classification?.kind || '',
      circuitTripped: Boolean(cbRes?.tripped),
      providerId: runnerId,
      modelId: model,
      latencyMs,
    };
  }
  if (!raw?.ok || !extracted.text) {
    const errRaw = raw?.stderr || raw?.stdout || `exit=${raw?.exitCode ?? 1}`;
    const cbRes = breaker
      ? breaker.recordFailure(runnerId, { stderr: raw?.stderr, stdout: raw?.stdout, errorMessage: errRaw }, Date.now())
      : null;
    return {
      ok: false,
      errorCode: raw?.exitCode === 124 ? 'CLI_TIMEOUT' : (raw?.exitCode === 125 ? 'CLI_LOOP_GUARD' : (raw?.exitCode === 126 ? 'CLI_IDLE_TIMEOUT' : 'CLI_EXEC_FAILED')),
      error: redactSecrets(String(errRaw)).slice(0, 240),
      failureClass: cbRes?.classification?.kind || '',
      circuitTripped: Boolean(cbRes?.tripped),
      providerId: runnerId,
      modelId: model,
      latencyMs,
    };
  }
  breaker?.recordSuccess(runnerId, startGeneration);
  const nowEndIso = new Date().toISOString();
  const emittedUsageReceipt = buildUsageReceiptV2({
    providerId: runnerId,
    sessionId: taskId || attemptIdentity.attemptId,
    worktreeKey: cwd ? path.basename(cwd) : '',
    tokens: { total: extracted.tokensUsed },
    costUsd: extracted.costUsd,
    windowStartUtc: new Date(started).toISOString(),
    windowEndUtc: nowEndIso,
  });
  const otelSpan = buildGenAiOtelSpan(emittedUsageReceipt, {
    operationName: 'chat',
    model,
    provenance: 'live_cli',
    latencyMs,
  });
  return {
    ok: true,
    providerId: runnerId,
    modelId: model,
    text: extracted.text,
    tokensUsed: extracted.tokensUsed,
    costUsd: extracted.costUsd,
    latencyMs,
    hopCount: hopCheck.hopCount,
    nextHopCount: hopCheck.nextHopCount,
    maxHops: hopCheck.maxHops,
    attemptIdentity,
    closedPreviousAttempt: attemptIdentity.closedPrevious,
    capsuleId,
    budgetGate: effectiveBudgetGate,
    usageReceipt: emittedUsageReceipt,
    otelSpan,
  };
}

function foldRu(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е');
}

function tokenMatchesHay(hay, tok) {
  if (hay.includes(tok)) return true;
  if (tok.length >= 6 && hay.includes(tok.slice(0, tok.length - 2))) return true;
  if (tok.length >= 5 && hay.includes(tok.slice(0, tok.length - 1))) return true;
  return false;
}

function tokenizeQuery(queryText) {
  const tokens = foldRu(queryText)
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((w) => w.length >= 3);
  return [...new Set(tokens)].slice(0, 16);
}

async function readCatalogRecords(catalogPath) {
  try {
    const st = await fs.stat(catalogPath);
    if (!st.isFile() || st.size > MAX_KB_CATALOG_BYTES) return [];
    const raw = (await fs.readFile(catalogPath, 'utf8')).replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.records) ? parsed.records : [];
  } catch {
    return [];
  }
}

export async function recallKbContext({
  roots = {},
  store = null,
  queryText = '',
  limit = 5,
} = {}) {
  const maxItems = Math.max(1, Math.min(20, Math.round(Number(limit) || 5)));
  const trimmedQuery = String(queryText || '').trim();
  const cfg = store?.getConfig?.() || {};

  let sharedRoot = '';
  if (roots?.kbRoot && roots?.kbVaultStatus === 'connected') {
    sharedRoot = String(roots.kbRoot).trim();
  } else if (cfg.sharedKbPath) {
    const cand = String(cfg.sharedKbPath).trim();
    if (cand && fsSync.existsSync(path.join(cand, '.kb-vault.json'))) {
      sharedRoot = cand;
    }
  }
  const sharedConnected = Boolean(sharedRoot);
  if (trimmedQuery && !hasRetrievalSubject(trimmedQuery)) {
    return { sharedConnected, refs: [], skippedNoSubject: true };
  }

  const sources = [];
  if (roots?.v2Root) sources.push({ source: 'local-kb', dir: path.join(String(roots.v2Root), 'knowledge', 'catalog.json') });
  if (sharedConnected) sources.push({ source: 'shared-kb', dir: path.join(sharedRoot, 'knowledge', 'catalog.json') });

  const eligible = [];
  const seen = new Set();
  for (const src of sources) {
    const records = await readCatalogRecords(src.dir);
    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const status = String(rec.status || '').trim().toLowerCase();
      if (status && status !== 'accepted' && status !== 'active') continue;
      const sens = String(rec.sensitivity || '').trim().toLowerCase();
      if (sens === 'confidential' || sens === 'restricted') continue;

      const safeId = redactSecrets(String(rec.id || '').trim()).slice(0, 120);
      const safeTitle = redactSecrets(String(rec.title || safeId || 'Запись БЗ').trim()).slice(0, 140);
      const safeSummary = redactSecrets(String(rec.summary || rec.title || '').trim()).slice(0, 260);
      const id = safeId || `${src.source}:${safeTitle.slice(0, 80)}`;
      const key = `${src.source}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const updatedAtMs = rec.updatedAt ? Date.parse(String(rec.updatedAt)) : (rec.recheckAfter ? Date.parse(String(rec.recheckAfter)) : 0);
      eligible.push({
        id,
        source: src.source,
        title: safeTitle,
        summary: safeSummary,
        tags: Array.isArray(rec.tags) ? rec.tags : [],
        entities: Array.isArray(rec.entities) ? rec.entities : [],
        relations: Array.isArray(rec.relations) ? rec.relations : [],
        blockType: rec.blockType || (rec.kind === 'recipe' ? 'code' : 'prose'),
        workspaceMatch: src.source === 'local-kb',
        updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
      });
    }
  }

  const ranked = hybridRankCatalogRecords(eligible, trimmedQuery, {
    limit: maxItems * 2,
    nowMs: Date.now(),
    scope: 'global',
  });
  const selected = quotaRoundRobinByBlockType(ranked.items, { limit: maxItems }).map((r) => ({
    id: r.id,
    source: r.source,
    title: r.title,
    summary: r.summary,
    score: r.score,
  }));
  return {
    sharedConnected,
    refs: selected,
  };
}
