import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './config-store.mjs';

const CAS_FILENAME = 'local-cas-cache.json';
const STATS_FILENAME = 'cache-engine-stats.json';
export const DEFAULT_CAS_MAX_ENTRIES = 500;
export const DEFAULT_CAS_TTL_MS = 6 * 3600 * 1000;
export const CACHE_MODES = Object.freeze(['OFF', 'SHADOW', 'WRITE_ONLY', 'READ_ONLY', 'READ_WRITE']);
export const FORBIDDEN_CACHE_TYPES = Object.freeze([
  'effect',
  'approval',
  'capability',
  'nonce',
  'credential',
  'signature',
  'money_mutation',
]);
const FORBIDDEN_CACHE_KEYS = new Set([
  'approvaltoken',
  'sessioncapability',
  'nonce',
  'password',
  'pass',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'apptoken',
  'secret',
  'privatekey',
  'leasetoken',
  'signature',
]);

function normalizeKeyForScan(k) {
  return String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function scanForbiddenCacheKeys(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanForbiddenCacheKeys(item, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    const lk = normalizeKeyForScan(k);
    if (FORBIDDEN_CACHE_KEYS.has(lk)) return k;
    const hit = scanForbiddenCacheKeys(v, seen);
    if (hit) return hit;
  }
  return null;
}

export function assertCacheablePayload(payload, { payloadType = 'artifact' } = {}) {
  const normType = String(payloadType || 'artifact').trim().toLowerCase();
  if (FORBIDDEN_CACHE_TYPES.includes(normType)) {
    throw new Error(`ERR_CACHE_FORBIDDEN_TYPE:${normType}`);
  }
  // Serialize once and scan the parsed JSON snapshot to defeat toJSON()/TOCTOU mutation (P2-04).
  const serialized = JSON.stringify(payload ?? null);
  const snapshot = serialized === undefined ? null : JSON.parse(serialized);
  const badKey = scanForbiddenCacheKeys(snapshot);
  if (badKey) {
    throw new Error(`ERR_CACHE_FORBIDDEN_KEY:${badKey}`);
  }
  return snapshot;
}

export function evaluatePairedCachePromotion({
  onRun = {},
  offRun = {},
  maxQualityDrop = 0,
  maxPrivacyRegressions = 0,
} = {}) {
  const reqFields = [
    onRun?.qualityScore,
    offRun?.qualityScore,
    onRun?.costUsd,
    offRun?.costUsd,
    onRun?.privacyRegressions,
    onRun?.hits,
    onRun?.misses,
  ];
  const validRange = reqFields.every((v) => typeof v === 'number' && Number.isFinite(v))
    && Number.isFinite(Number(maxQualityDrop)) && Number(maxQualityDrop) >= 0
    && Number.isFinite(Number(maxPrivacyRegressions)) && Number(maxPrivacyRegressions) >= 0
    && onRun.privacyRegressions >= 0
    && onRun.hits >= 0
    && onRun.misses >= 0
    && onRun.costUsd >= 0
    && offRun.costUsd >= 0;
  if (!validRange) {
    return {
      promote: false,
      reasons: ['INVALID_METRICS'],
      qualityDelta: null,
      netSavingsUsd: null,
      hitRate: null,
    };
  }
  const qualityOn = onRun.qualityScore;
  const qualityOff = offRun.qualityScore;
  const costOn = onRun.costUsd;
  const costOff = offRun.costUsd;
  const privacyRegressions = onRun.privacyRegressions;
  const hits = onRun.hits;
  const misses = onRun.misses;
  // Compare unrounded deltas so sub-rounding regressions are never masked (P2-08).
  const rawQualityDelta = qualityOn - qualityOff;
  const rawNetSavingsUsd = costOff - costOn;
  const total = hits + misses;
  const hitRate = total > 0 ? Math.round((hits / total) * 1000) / 1000 : 0;

  const reasons = [];
  if (privacyRegressions > maxPrivacyRegressions) {
    reasons.push('PRIVACY_REGRESSION');
  }
  if (rawQualityDelta < -maxQualityDrop) {
    reasons.push('QUALITY_REGRESSION');
  }
  if (rawNetSavingsUsd <= 0) {
    reasons.push('NO_NET_SAVINGS');
  }
  return {
    promote: reasons.length === 0,
    reasons,
    qualityDelta: rawQualityDelta,
    netSavingsUsd: Math.round(rawNetSavingsUsd * 10000) / 10000,
    hitRate,
  };
}

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 3.5);
}

export function canonicalizeJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

const ISO_TS_RE = /\b20\d{2}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const VOLATILE_RE = /(?:current\s+(?:time|date|timestamp)|session[_\s]?id\s*[:=]|pid\s*[:=])/i;
const MAX_CAS_ENTRY_BYTES = 256 * 1024;
const fileWriteChains = new Map();

function serializeFileMutation(filePath, fn) {
  const rawPath = String(filePath || 'default');
  const isMemoryOnly = !filePath || rawPath === 'cas-mem';
  const key = path.resolve(rawPath);
  const runLocked = async () => {
    if (isMemoryOnly) {
      return await fn();
    }
    const lockPath = `${key}.lock`;
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
    const deadline = Date.now() + 10_000;
    let fd = null;
    while (true) {
      try {
        fd = fs.openSync(lockPath, 'wx');
        try {
          fs.writeSync(fd, `${process.pid}:${Date.now()}\n`);
        } catch (writeErr) {
          try { fs.closeSync(fd); } catch { /* ignore */ }
          fd = null;
          try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
          throw writeErr;
        }
        break;
      } catch (err) {
        const code = err?.code;
        // On Windows NTFS, concurrent wx-open against a handle being closed/unlinked
        // can surface EPERM/EBUSY/EACCES instead of EEXIST.
        const retryable = code === 'EEXIST' || code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
        if (!retryable) throw err;
        if (code === 'EEXIST') {
          try {
            const st = fs.statSync(lockPath);
            if (Date.now() - st.mtimeMs > 30_000) {
              // Tri-state owner check (CDX-006 / T-522): reclaim ONLY on provably DEAD (ESRCH).
              let ownerState = 'UNKNOWN';
              try {
                const rawOwner = fs.readFileSync(lockPath, 'utf8').trim();
                const ownerPid = Number(/^([1-9]\d*)(?::\d+)?$/.exec(rawOwner)?.[1]);
                if (Number.isSafeInteger(ownerPid) && ownerPid > 0 && ownerPid <= 0x7fffffff) {
                  try {
                    process.kill(ownerPid, 0);
                    ownerState = 'ALIVE';
                  } catch (sigErr) {
                    if (sigErr?.code === 'ESRCH') ownerState = 'DEAD';
                    else if (sigErr?.code === 'EPERM') ownerState = 'ALIVE';
                    else ownerState = 'UNKNOWN';
                  }
                }
              } catch {
                ownerState = 'UNKNOWN';
              }
              if (ownerState === 'DEAD') {
                fs.unlinkSync(lockPath);
                continue;
              }
            }
          } catch {
            // Lock removed concurrently; retry immediately.
          }
        }
        if (Date.now() >= deadline) {
          const lockErr = new Error(`Timed out waiting for cache lock (${code}): ${lockPath}`);
          lockErr.code = 'ERR_CACHE_LOCK_TIMEOUT';
          throw lockErr;
        }
        await new Promise((resolve) => setTimeout(resolve, 10 + Math.floor(Math.random() * 20)));
      }
    }
    try {
      return await fn();
    } finally {
      try { if (fd !== null) fs.closeSync(fd); } catch { /* ignore */ }
      for (let i = 0; i < 5; i++) {
        try {
          fs.unlinkSync(lockPath);
          break;
        } catch (err) {
          if (err?.code === 'ENOENT') break;
          if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && i < 4) {
            await new Promise((resolve) => setTimeout(resolve, 10 * (i + 1)));
            continue;
          }
          break;
        }
      }
    }
  };
  const prev = fileWriteChains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(runLocked);
  const tail = next.then(() => {}, () => {});
  fileWriteChains.set(key, tail);
  tail.then(() => {
    if (fileWriteChains.get(key) === tail) fileWriteChains.delete(key);
  });
  return next;
}

/**
 * Checks static prompt sections for prefix-busting anti-patterns.
 */
export function lintPromptPrefix({ systemPrompt = '', tools = [], repoContext = '' } = {}) {
  const findings = [];
  let score = 100;
  const sysText = String(systemPrompt || '');
  const repoText = String(repoContext || '');
  const staticCombined = `${sysText}\n${repoText}`;

  const isoHits = staticCombined.match(ISO_TS_RE) || [];
  if (isoHits.length > 0) {
    findings.push({
      code: 'ISO_TIMESTAMP',
      severity: 'high',
      count: isoHits.length,
      message: 'Найдены динамические ISO-даты/время в статическом префиксе — они обнуляют попадания в KV-кэш.',
    });
    score -= Math.min(35, isoHits.length * 15);
  }

  const uuidHits = staticCombined.match(UUID_RE) || [];
  if (uuidHits.length > 0) {
    findings.push({
      code: 'UUID_SESSION_ID',
      severity: 'high',
      count: uuidHits.length,
      message: 'Найдены UUID/ID сессии внутри системного префикса — вынесите их в динамический хвост.',
    });
    score -= Math.min(30, uuidHits.length * 15);
  }

  if (VOLATILE_RE.test(staticCombined)) {
    findings.push({
      code: 'VOLATILE_DATETIME',
      severity: 'medium',
      count: 1,
      message: 'Обнаружены волатильные маркеры времени/PID в статической части промпта.',
    });
    score -= 15;
  }

  const toolNames = (Array.isArray(tools) ? tools : [])
    .map((t) => String(t?.name || t?.function?.name || '').trim())
    .filter(Boolean);
  const sortedNames = [...toolNames].sort((a, b) => a.localeCompare(b));
  const unsorted = toolNames.some((name, idx) => name !== sortedNames[idx]);
  if (unsorted) {
    findings.push({
      code: 'UNSORTED_TOOLS',
      severity: 'high',
      count: toolNames.length,
      message: 'Список tools[] не отсортирован по алфавиту — любая перестановка ломает префикс кэша.',
    });
    score -= 20;
  }

  const serializedTools = toolNames.length > 0 ? canonicalizeJson(tools) : '';
  const staticTokens = estimateTokens(`${serializedTools}\n${sysText}\n${repoText}`);
  if (staticTokens > 0 && staticTokens < 1024) {
    findings.push({
      code: 'EMPTY_PREFIX_BELOW_THRESHOLD',
      severity: 'info',
      count: staticTokens,
      message: `Статический префикс ${staticTokens} ток. меньше порога 1024 ток. для OpenAI/Claude KV-кэша (DeepSeek/WorkBuddy кэшируют от ~64).`,
    });
  }

  const cleanScore = Math.max(0, Math.min(100, score));
  return {
    stable: findings.every((f) => f.severity !== 'high'),
    score: cleanScore,
    findings,
    staticTokens,
  };
}

/**
 * Emits provider-native prompt caching directives and TTL break-even ROI guidance.
 */
export function buildProviderCacheEnvelope({
  providerId = 'codex',
  modelId = 'default',
  promptCacheKey = '',
  staticTokens = 0,
  expectedTurns = 4,
  hitlPauseMinutes = 0,
} = {}) {
  const pid = String(providerId || '').toLowerCase();
  if (pid === 'claude' || pid === 'anthropic') {
    const ttl = Number(hitlPauseMinutes) >= 5 ? '1h' : '5m';
    return {
      providerId: pid,
      mode: 'explicit_breakpoints',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        ttl,
        maxBreakpoints: 4,
        breakpoints: ['tools', 'system', 'repo_context', 'rolling_history'],
        cache_control: { type: 'ephemeral', ttl },
        excludeDynamicSystemPromptSections: true,
        systemPromptSnapshot: 'on',
      },
      recommendation: staticTokens < 1024
        ? 'Собранный префикс <1024 токенов; объедините системные правила и схему инструментов в 1-й блок (--exclude-dynamic-system-prompt-sections).'
        : `4-точечный cache_control (TTL ${ttl}, ${expectedTurns} ходов) + --exclude-dynamic-system-prompt-sections — скидка 90% на cache read.`,
    };
  }
  if (pid === 'codex' || pid === 'openai') {
    return {
      providerId: pid,
      mode: 'implicit_sticky_key',
      minTokens: 1024,
      blockStepTokens: 128,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        prompt_cache_key: promptCacheKey || `${pid}:${modelId}`,
        prompt_cache_retention: '24h',
      },
      recommendation: 'Передавайте стабильный prompt_cache_key + retention=24h; выравнивайте статический префикс >=1024 токенов.',
    };
  }
  if (pid === 'antigravity' || pid === 'gemini' || pid === 'gemini-cli') {
    const explicitRec = staticTokens >= 32768;
    return {
      providerId: pid,
      mode: explicitRec ? 'explicit_cached_content' : 'implicit_prefix',
      minTokens: 2048,
      expectedDiscountPercent: 75,
      eligible: staticTokens >= 2048,
      explicitCachedContentRecommended: explicitRec,
      directives: explicitRec ? { api: 'CachedContent', minTtlSec: 3600 } : { implicitPrefix: true },
      recommendation: explicitRec
        ? 'Контекст >=32K токенов — выгодно создать явный Gemini CachedContent с TTL 1ч.'
        : 'Держите статические инструкции и файлы репо первыми (>=2048 токенов) для авто-кэширования Gemini.',
    };
  }
  if (pid === 'xiaomi-mimo' || pid === 'xiaomi' || pid === 'mimo') {
    return {
      providerId: pid,
      mode: 'auto_prefix_kv_99',
      minTokens: 64,
      expectedDiscountPercent: 98,
      eligible: staticTokens >= 64,
      directives: {
        stickyPrefixKey: promptCacheKey || `${pid}:${modelId}`,
        zeroWriteSurcharge: true,
        contextWindow: 1048576,
      },
      recommendation: 'Xiaomi MiMo KV-кэш: скидка 98–99.2% на cache read ($0.0028–$0.0036/1M, 0% за запись, окно 1M).',
    };
  }
  if (pid === 'qoder') {
    const ttl = Number(hitlPauseMinutes) >= 5 ? '1h' : '5m';
    return {
      providerId: pid,
      mode: 'auto_ephemeral_kv',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        ttl,
        stickyPrefixKey: promptCacheKey || `qoder:${modelId}`,
      },
      recommendation: `Qoder Ephemeral KV (${ttl}): стабильный префикс tools[]/repo кэшируется со скидкой 90%.`,
    };
  }
  if (pid === 'github-copilot' || pid === 'copilot') {
    return {
      providerId: pid,
      mode: 'copilot_ephemeral_kv',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        copilot_cache_control: { type: 'ephemeral' },
        stickyPrefixKey: promptCacheKey || `github-copilot:${modelId}`,
        cacheTtlSeconds: 1800,
        zeroCacheWriteSurcharge: true,
      },
      recommendation: 'GitHub Copilot Ephemeral KV (TTL 30 мин): стабильный префикс tools[]/repo даёт ~90–99% cache hit (0% за запись на /responses).',
    };
  }
  if (pid === 'zcode' || pid === 'zai' || pid === 'glm') {
    return {
      providerId: pid,
      mode: 'zcode_anthropic_kv_98',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        wireApi: 'anthropic-messages',
        stickyPrefixKey: promptCacheKey || `zcode:${modelId}`,
        zeroCacheWriteSurcharge: true,
        contextWindow: 1000000,
      },
      recommendation: 'ZCode / Z.AI GLM KV-кэш (окно 1M): стабильный префикс даёт ~98% cache hit при 0% наценки за запись.',
    };
  }
  if (pid === 'kiro' || pid === 'aws-kiro') {
    return {
      providerId: pid,
      mode: 'kiro_bedrock_ephemeral_kv',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        ttl: '5m',
        bedrockCachePoints: ['steering', 'tools', 'system', 'history'],
        stickyPrefixKey: promptCacheKey || `kiro:${modelId}`,
      },
      recommendation: 'Kiro / AWS Bedrock KV-кэш: стабильные steering-файлы (.kiro/steering) + tools[] дают до 90% скидки на cache read.',
    };
  }
  if (pid === 'minimax-code' || pid === 'minimax' || pid === 'mcode') {
    return {
      providerId: pid,
      mode: 'minimax_anthropic_kv_96',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        wireApi: 'anthropic-messages',
        ptcEnabled: true,
        stickyPrefixKey: promptCacheKey || `minimax-code:${modelId}`,
        zeroCacheWriteSurcharge: true,
        contextWindow: 512000,
        maxContextWindow: 1000000,
      },
      recommendation: 'MiniMax Code Anthropic KV-кэш (до ~95% cache read hit, PTC run_code, окно 512K–1M): держите AGENTS.md и tools[] неизменными.',
    };
  }
  if (pid === 'kimi' || pid === 'moonshot' || pid === 'kimi-code') {
    return {
      providerId: pid,
      mode: 'moonshot_auto_prefix_kv',
      minTokens: 1024,
      expectedDiscountPercent: 75,
      eligible: staticTokens >= 1024,
      directives: {
        contextWindow: 1048576,
        stickyPrefixKey: promptCacheKey || `kimi:${modelId}`,
        zeroCacheWriteSurcharge: true,
        dynamicallyLoadedTools: true,
      },
      recommendation: 'Kimi / Moonshot автоматический prefix KV-кэш (окно 1M, dynamically_loaded_tools, 0% за запись) — сохраняйте стабильный системный префикс.',
    };
  }
  if (pid === 'grok-bot' || pid === 'grok' || pid === 'xai') {
    return {
      providerId: pid,
      mode: 'xai_responses_auto_kv',
      minTokens: 1024,
      expectedDiscountPercent: 75,
      eligible: staticTokens >= 1024,
      directives: {
        apiBackend: 'responses',
        stickyPrefixKey: promptCacheKey || `grok-bot:${modelId}`,
        zeroCacheWriteSurcharge: true,
        contextWindow: 256000,
        maxContextWindow: 500000,
      },
      recommendation: 'xAI Grok Responses KV-кэш (~90% cache hit, 0% за запись, окно 256K–500K): сохраняйте неизменный префикс rules/tools[].',
    };
  }
  if (pid === 'deepseek-harness' || pid === 'deepseek' || pid === 'dsh') {
    return {
      providerId: pid,
      mode: 'deepseek_disk_kv_90',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        contextWindow: 1048576,
        maxOutputTokens: 256000,
        stickyPrefixKey: promptCacheKey || `deepseek-harness:${modelId}`,
        zeroCacheWriteSurcharge: true,
        systemPromptUpdate: 'in-history',
        toolUpdate: 'addition-only',
      },
      recommendation: 'DeepSeek V4.1 Disk KV-кэш (90% скидка на cache read, 0% за запись, окно 1M / 256K out): держите systemPromptUpdate=in-history и toolUpdate=addition-only.',
    };
  }
  if (pid === 'cursor' || pid === 'cursor-agent') {
    return {
      providerId: pid,
      mode: 'cursor_composer_warm_kv',
      minTokens: 1024,
      expectedDiscountPercent: 90,
      eligible: staticTokens >= 1024,
      directives: {
        composerWarmCacheDelayMs: 60000,
        cmdkWarmCacheDelayMs: 60000,
        cacheChatPrompts: true,
        contextWindow: 200000,
        maxContextWindow: 1000000,
        rulesDir: '.cursor/rules',
      },
      recommendation: 'Cursor Composer Warm KV-кэш (warmDelay=60s, окно 200K–1M Max Mode, 48 моделей): храните постоянный контекст в .cursor/rules/*.mdc и AGENTS.md.',
    };
  }
  return {
    providerId: pid || 'generic',
    mode: 'auto_disk_kv',
    minTokens: 64,
    expectedDiscountPercent: 90,
    eligible: staticTokens >= 64,
    directives: {
      stickyPrefixKey: promptCacheKey || `${pid}:${modelId}`,
      zeroWriteSurcharge: true,
    },
    recommendation: 'Дисковый автоматический KV-кэш (от 64 токенов, 0% наценки за запись) — держите tools[] и system неизменными.',
  };
}

function stripVolatileMarkers(text, source = 'text', extractedMarkers = []) {
  return String(text || '')
    .replace(ISO_TS_RE, (match) => {
      extractedMarkers.push({ source, kind: 'iso_timestamp', token: '<TIME_MOVED_TO_TAIL>', value: match });
      return '<TIME_MOVED_TO_TAIL>';
    })
    .replace(UUID_RE, (match) => {
      extractedMarkers.push({ source, kind: 'uuid', token: '<ID_MOVED_TO_TAIL>', value: match });
      return '<ID_MOVED_TO_TAIL>';
    });
}

function parseExplicitTokens(tokens) {
  if (tokens === null || tokens === undefined || typeof tokens === 'boolean') return null;
  if (typeof tokens === 'string' && tokens.trim() === '') return null;
  const n = Number(tokens);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

/**
 * Compiles a deterministic byte-stable prefix + sorted tools[] + provider cache envelope.
 * Rejects fuzzy semantic caching for codegen (fail-closed).
 */
export function compileStablePrefix({
  projectId = 'default',
  specEpoch = 1,
  modelId = 'default',
  providerId = 'codex',
  systemPrompt = '',
  tools = [],
  repoContext = '',
  dynamicContext = '',
  expectedTurns = 4,
  hitlPauseMinutes = 0,
  autoStabilize = false,
  fuzzySemanticCacheRequested = false,
} = {}) {
  if (fuzzySemanticCacheRequested === true) {
    const err = new Error('Fuzzy semantic cache is forbidden for code generation.');
    err.code = 'ERR_FUZZY_CACHE_FORBIDDEN_FOR_CODEGEN';
    throw err;
  }

  const sortedTools = (Array.isArray(tools) ? tools : [])
    .slice()
    .sort((a, b) => String(a?.name || a?.function?.name || '').localeCompare(String(b?.name || b?.function?.name || '')));
  const extractedMarkers = [];
  const cleanSystem = autoStabilize ? stripVolatileMarkers(systemPrompt, 'systemPrompt', extractedMarkers) : String(systemPrompt || '');
  const cleanRepo = autoStabilize ? stripVolatileMarkers(repoContext, 'repoContext', extractedMarkers) : String(repoContext || '');
  const lint = lintPromptPrefix({ systemPrompt: cleanSystem, tools: sortedTools, repoContext: cleanRepo });

  const staticPayload = `${canonicalizeJson(sortedTools)}\n\n${cleanSystem}\n\n${cleanRepo}`;
  const prefixHash = sha256Hex(staticPayload);
  const promptCacheKey = `${projectId}:e${specEpoch}:${modelId}:${prefixHash.slice(0, 12)}`;
  const tailParts = [];
  if (dynamicContext) {
    tailParts.push(String(dynamicContext));
  }
  if (extractedMarkers.length > 0) {
    tailParts.push(`[VOLATILE_TAIL]\n${extractedMarkers.map((m) => `${m.source}.${m.kind}=${m.value}`).join('\n')}`);
  }
  const dynamicTail = tailParts.join('\n\n');
  const staticTokens = estimateTokens(staticPayload);
  const dynamicTokens = estimateTokens(dynamicTail);
  const envelope = buildProviderCacheEnvelope({
    providerId,
    modelId,
    promptCacheKey,
    staticTokens,
    expectedTurns,
    hitlPauseMinutes,
  });

  return {
    prefixHash,
    promptCacheKey,
    sortedTools,
    lint,
    envelope,
    staticTokens,
    dynamicTokens,
    dynamicTail,
    extractedMarkers,
  };
}

/**
 * Deterministic CLI & tool output compressor (inspired by rtk / chop / headroom).
 * Collapses passing test noise and duplicate compiler errors while preserving 100% of failures/traces.
 */
export function compressToolOutput(rawText, { mode = 'auto' } = {}) {
  const input = String(rawText ?? '');
  const withoutAnsi = input
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
  const rawLines = withoutAnsi.split(/\r?\n/).map((line) => (line.includes('\r') ? line.split('\r').pop() : line));

  let resolvedMode = mode;
  if (resolvedMode === 'auto') {
    const sample = rawLines.slice(0, 80).join('\n');
    if (/(?:✔|✓|\bPASS:|\bFAIL:|npm notice run .*test|ℹ tests \d+|pytest|jest|vitest)/i.test(sample)) {
      resolvedMode = 'test';
    } else if (/(?:error TS\d+|SyntaxError|ReferenceError|warning TS\d+|\berror\[E\d+\]|npm notice run .*build)/i.test(sample)) {
      resolvedMode = 'build';
    } else if (/^(?:diff --git|commit [0-9a-f]{7,40}|@@ -\d+)/m.test(sample)) {
      resolvedMode = 'git';
    } else {
      resolvedMode = 'generic';
    }
  }

  const out = [];
  if (resolvedMode === 'test') {
    let passCount = 0;
    let emptyRun = 0;
    const passLineRe = /^\s*(?:✔|✓|ok \d+|PASS:)/i;
    const flushPass = () => {
      if (passCount > 0) {
        out.push(`[... ${passCount} passing checks collapsed ...]`);
        passCount = 0;
      }
    };
    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) {
        if (passCount === 0 && emptyRun === 0 && out.length > 0) out.push('');
        emptyRun += 1;
        continue;
      }
      emptyRun = 0;
      if (passLineRe.test(line) && !/(?:fail|error|exception|assert)/i.test(line)) {
        passCount += 1;
        continue;
      }
      flushPass();
      out.push(line);
    }
    flushPass();
  } else if (resolvedMode === 'build') {
    const counts = new Map();
    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^(?:added|removed|changed|audited) \d+ packages|^\d+%|\.\.\.$/.test(trimmed)) continue;
      const key = line.replace(/\(\d+(?:,\d+)?\)/g, '(*)');
      if (counts.has(key)) {
        counts.get(key).count += 1;
      } else {
        counts.set(key, { sample: line, count: 1 });
      }
    }
    for (const entry of counts.values()) {
      out.push(entry.count > 1 ? `${entry.sample} (×${entry.count})` : entry.sample);
    }
  } else {
    let blankRun = 0;
    let prev = null;
    let dupCount = 0;
    const flushDup = () => {
      if (dupCount > 0 && prev !== null) {
        out.push(`[... repeated ×${dupCount} ...]`);
        dupCount = 0;
      }
    };
    for (const line of rawLines) {
      if (!line.trim()) {
        flushDup();
        if (blankRun === 0 && out.length > 0) out.push('');
        blankRun += 1;
        prev = null;
        continue;
      }
      blankRun = 0;
      if (line === prev) {
        dupCount += 1;
        continue;
      }
      flushDup();
      out.push(line);
      prev = line;
    }
    flushDup();
  }

  const text = out.join('\n').trim();
  const rawTokens = estimateTokens(input);
  const compressedTokens = estimateTokens(text);
  const tokensSaved = Math.max(0, rawTokens - compressedTokens);
  const savingsPercent = rawTokens > 0 ? Math.round((tokensSaved / rawTokens) * 1000) / 10 : 0;

  return {
    text,
    mode: resolvedMode,
    rawChars: input.length,
    compressedChars: text.length,
    rawTokens,
    compressedTokens,
    tokensSaved,
    savingsPercent,
  };
}

function emptyStats() {
  return {
    schemaVersion: 1,
    updatedAtUtc: null,
    byAgent: {},
  };
}

function ensureAgentStat(stats, providerId) {
  const pid = String(providerId || 'unknown').toLowerCase();
  if (!stats.byAgent[pid]) {
    stats.byAgent[pid] = {
      casHits: 0,
      casMisses: 0,
      casTokensSaved: 0,
      compressionRuns: 0,
      compressionTokensSaved: 0,
      prefixLintRuns: 0,
      prefixLintScoreSum: 0,
      prefixLintAvgScore: 0,
      estimatedUsdSaved: 0,
    };
  }
  return stats.byAgent[pid];
}

export async function readCacheEngineStats(store) {
  if (!store?.roots?.dataDir) return { ...emptyStats(), entriesCount: 0 };
  const [stats, casFile] = await Promise.all([
    readJsonSafe(path.join(store.roots.dataDir, STATS_FILENAME), null),
    readJsonSafe(path.join(store.roots.dataDir, CAS_FILENAME), null),
  ]);
  const safeStats = stats && typeof stats.byAgent === 'object' ? stats : emptyStats();
  const entriesCount = Array.isArray(casFile?.entries) ? casFile.entries.length : 0;
  return { ...safeStats, entriesCount };
}

export async function recordLocalCacheSaving(store, {
  providerId = 'global',
  kind = 'cas_hit',
  tokensSaved = 0,
  usdSaved = 0,
  lintScore = null,
} = {}) {
  if (!store?.roots?.dataDir) return null;
  const filePath = path.join(store.roots.dataDir, STATS_FILENAME);
  return await serializeFileMutation(filePath, async () => {
    const stats = (await readJsonSafe(filePath, null)) || emptyStats();
    if (!stats.byAgent || typeof stats.byAgent !== 'object') stats.byAgent = {};
    const row = ensureAgentStat(stats, providerId);

    const tok = Math.max(0, Math.round(Number(tokensSaved) || 0));
    const usd = Math.max(0, Number(usdSaved) || 0);
    if (kind === 'cas_hit') {
      row.casHits += 1;
      row.casTokensSaved += tok;
    } else if (kind === 'cas_miss') {
      row.casMisses += 1;
    } else if (kind === 'compression') {
      row.compressionRuns += 1;
      row.compressionTokensSaved += tok;
    } else if (kind === 'prefix_lint' && Number.isFinite(Number(lintScore))) {
      row.prefixLintRuns += 1;
      row.prefixLintScoreSum = (Number(row.prefixLintScoreSum) || 0) + Number(lintScore);
      row.prefixLintAvgScore = Math.round((row.prefixLintScoreSum / row.prefixLintRuns) * 10) / 10;
    }
    row.estimatedUsdSaved = Math.round(((Number(row.estimatedUsdSaved) || 0) + usd) * 10000) / 10000;
    stats.updatedAtUtc = new Date().toISOString();
    await writeJsonAtomic(filePath, stats);
    return stats;
  });
}

/**
 * Deterministic SHA-256 Content-Addressed Cache with LRU eviction and TTL expiry.
 */
export class LocalCasCache {
  constructor({ store = null, maxEntries = DEFAULT_CAS_MAX_ENTRIES, ttlMs = DEFAULT_CAS_TTL_MS, mode = 'READ_WRITE' } = {}) {
    this.store = store;
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this._shadowEntries = new Map();
    this.mode = 'OFF';
    this.setMode(mode);
  }

  getMode() {
    return this.mode;
  }

  setMode(mode) {
    if (!CACHE_MODES.includes(mode)) {
      throw new Error(`ERR_CACHE_MODE_INVALID:${mode}`);
    }
    this.mode = mode;
    return this.mode;
  }

  emergencyOff() {
    this.mode = 'OFF';
    return this.mode;
  }

  get cacheFilePath() {
    if (!this.store?.roots?.dataDir) return '';
    return path.join(this.store.roots.dataDir, CAS_FILENAME);
  }

  async _load(nowMs = Date.now()) {
    if (!this.cacheFilePath) return { schemaVersion: 1, entries: [] };
    const data = await readJsonSafe(this.cacheFilePath, null);
    const list = Array.isArray(data?.entries) ? data.entries : [];
    const live = list.filter((e) => e && typeof e.key === 'string' && (!e.expiresAtMs || Number(e.expiresAtMs) > nowMs));
    return { schemaVersion: 1, entries: live };
  }

  async _save(data) {
    if (!this.cacheFilePath) return;
    await writeJsonAtomic(this.cacheFilePath, data);
  }

  static makeKey({ prefixHash = '', action = 'run', payload = '' } = {}) {
    const serialized = typeof payload === 'string' ? payload : canonicalizeJson(payload);
    return sha256Hex(`${prefixHash}::${action}::${serialized}`);
  }

  async get({ key, providerId = null, usdPer1MTokens = 2.0, resolveInputRate, nowMs = Date.now() } = {}) {
    if (this.mode === 'OFF' || this.mode === 'WRITE_ONLY' || this.mode === 'SHADOW') {
      return { hit: false, value: null, tokensSaved: 0, skipped: `CACHE_MODE_${this.mode}` };
    }
    const normProvider = providerId && String(providerId).toLowerCase() !== 'global'
      ? String(providerId).toLowerCase()
      : null;
    const out = await serializeFileMutation(this.cacheFilePath || 'cas-mem', async () => {
      const data = await this._load(nowMs);
      const idx = data.entries.findIndex((e) => (
        e.key === key && (!normProvider || String(e.providerId || 'global').toLowerCase() === normProvider)
      ));
      if (idx === -1) {
        return { hit: false, value: null, tokensSaved: 0, miss: true };
      }
      const entry = data.entries[idx];
      if (this.mode !== 'READ_ONLY') {
        data.entries.splice(idx, 1);
        entry.hits = (Number(entry.hits) || 0) + 1;
        entry.lastHitAtMs = nowMs;
        data.entries.push(entry); // MRU tail
        await this._save(data);
      }

      const entryTokens = parseExplicitTokens(entry.tokens);
      const tokensSaved = entryTokens !== null ? entryTokens : estimateTokens(JSON.stringify(entry.value ?? ''));
      return { hit: true, value: entry.value, tokensSaved, entry };
    });

    if (out.miss) {
      if (this.store) {
        await recordLocalCacheSaving(this.store, { providerId, kind: 'cas_miss' });
      }
      return { hit: false, value: null, tokensSaved: 0 };
    }
    const hitProvider = out.entry.providerId && out.entry.providerId !== 'global' ? out.entry.providerId : providerId;
    const rate = await resolveInputRate?.(hitProvider);
    const usdSaved = (out.tokensSaved * Math.max(0, Number(rate?.inputPer1M ?? usdPer1MTokens) || 0)) / 1_000_000;
    if (this.store) {
      await recordLocalCacheSaving(this.store, {
        providerId: hitProvider,
        kind: 'cas_hit',
        tokensSaved: out.tokensSaved,
        usdSaved,
      });
    }
    return { hit: true, value: out.value, tokensSaved: out.tokensSaved, entry: out.entry, usdSaved, ...rate };
  }

  async put({ key, value, providerId = 'global', payloadType = 'artifact', tokens = null, ttlMs = this.ttlMs, nowMs = Date.now() } = {}) {
    if (this.mode === 'OFF' || this.mode === 'READ_ONLY') {
      return { ok: false, skipped: `CACHE_MODE_${this.mode}`, key, tokens: 0 };
    }
    // Validate and capture the immutable JSON snapshot once to defeat TOCTOU/toJSON() mutation (P2-04).
    const snapshotValue = assertCacheablePayload(value, { payloadType });
    const normProvider = String(providerId || 'global').toLowerCase();
    const serialized = typeof snapshotValue === 'string' ? snapshotValue : JSON.stringify(snapshotValue ?? '');
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CAS_ENTRY_BYTES) {
      return { ok: false, skipped: 'CAS_ENTRY_TOO_LARGE', key, tokens: 0 };
    }
    const explicitTokens = parseExplicitTokens(tokens);
    const tokCount = explicitTokens !== null
      ? explicitTokens
      : estimateTokens(serialized);

    // Isolate SHADOW writes from production cache storage (P2-06).
    if (this.mode === 'SHADOW') {
      const scopedKey = `${normProvider}::${key}`;
      this._shadowEntries.set(scopedKey, { key, providerId: normProvider, value: snapshotValue, tokens: tokCount, createdAtMs: nowMs });
      return { ok: true, shadow: true, key, tokens: tokCount, entriesCount: this._shadowEntries.size };
    }

    return await serializeFileMutation(this.cacheFilePath || 'cas-mem', async () => {
      const data = await this._load(nowMs);
      const filtered = data.entries.filter((e) => !(e.key === key && String(e.providerId || 'global').toLowerCase() === normProvider));
      filtered.push({
        key,
        providerId: normProvider,
        value: snapshotValue,
        tokens: tokCount,
        hits: 0,
        createdAtMs: nowMs,
        lastHitAtMs: nowMs,
        expiresAtMs: nowMs + Math.max(1000, Number(ttlMs) || this.ttlMs),
      });

      while (filtered.length > this.maxEntries) {
        filtered.shift();
      }
      await this._save({ schemaVersion: 1, entries: filtered });
      return { ok: true, key, tokens: tokCount, entriesCount: filtered.length };
    });
  }

  async prune(nowMs = Date.now()) {
    return await serializeFileMutation(this.cacheFilePath || 'cas-mem', async () => {
      const data = await this._load(nowMs);
      await this._save(data);
      return { entriesCount: data.entries.length };
    });
  }

  async clear() {
    if (!this.store?.roots?.dataDir) return { ok: true };
    const statsPath = path.join(this.store.roots.dataDir, STATS_FILENAME);
    await serializeFileMutation(this.cacheFilePath || 'cas-mem', async () => {
      await this._save({ schemaVersion: 1, entries: [] });
    });
    await serializeFileMutation(statsPath, async () => {
      await writeJsonAtomic(statsPath, emptyStats());
    });
    return { ok: true };
  }
}
