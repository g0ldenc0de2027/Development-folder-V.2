import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CAS_DB_FILENAME = 'local-cas-cache.sqlite';
const LEGACY_CAS_FILENAME = 'local-cas-cache.json';
const LEGACY_STATS_FILENAME = 'cache-engine-stats.json';
const CAS_BUSY_DEADLINE_MS = 5000;
const CAS_BUSY_STEP_TIMEOUT_MS = 250;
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
const initializedCasDbs = new Set();

function isSqliteBusyError(err) {
  const msg = String(err?.message || err || '');
  return err?.errcode === 5 || err?.errcode === 6 || /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database schema is locked/i.test(msg);
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, Math.max(1, ms));
}

function readLegacyJsonSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function runWithBusyRetry(fn, deadlineMs = CAS_BUSY_DEADLINE_MS) {
  const deadline = Date.now() + Math.max(100, deadlineMs);
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      attempt += 1;
      const remaining = deadline - Date.now();
      if (!isSqliteBusyError(err) || remaining <= 0) throw err;
      sleepSync(Math.min(remaining, 8 + Math.floor(Math.random() * 20) + Math.min(attempt * 5, 50)));
    }
  }
}

function initCasSchemaAndMigrate(db, dataDir) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cas_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cas_entries (
      provider_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      tokens INTEGER NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      last_hit_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      PRIMARY KEY (provider_id, key)
    );
    CREATE INDEX IF NOT EXISTS idx_cas_entries_key ON cas_entries(key);
    CREATE INDEX IF NOT EXISTS idx_cas_entries_lru ON cas_entries(last_hit_at_ms ASC, created_at_ms ASC);
    CREATE TABLE IF NOT EXISTS cas_stats (
      provider_id TEXT PRIMARY KEY,
      cas_hits INTEGER NOT NULL DEFAULT 0,
      cas_misses INTEGER NOT NULL DEFAULT 0,
      cas_tokens_saved INTEGER NOT NULL DEFAULT 0,
      compression_runs INTEGER NOT NULL DEFAULT 0,
      compression_tokens_saved INTEGER NOT NULL DEFAULT 0,
      prefix_lint_runs INTEGER NOT NULL DEFAULT 0,
      prefix_lint_score_sum REAL NOT NULL DEFAULT 0,
      prefix_lint_avg_score REAL NOT NULL DEFAULT 0,
      estimated_usd_saved REAL NOT NULL DEFAULT 0,
      updated_at_utc TEXT
    );
  `);

  const migratedRow = db.prepare("SELECT value FROM cas_meta WHERE key = 'legacy_json_migrated'").get();
  if (migratedRow?.value === '1') {
    return;
  }

  const entryCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get()?.cnt || 0);
  if (entryCount === 0) {
    const legacyCas = readLegacyJsonSync(path.join(dataDir, LEGACY_CAS_FILENAME));
    if (Array.isArray(legacyCas?.entries) && legacyCas.entries.length > 0) {
      const nowMs = Date.now();
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO cas_entries (
          provider_id, key, value_json, tokens, hits, created_at_ms, last_hit_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of legacyCas.entries) {
        if (!e || typeof e.key !== 'string') continue;
        const expiresAt = Number(e.expiresAtMs || 0);
        if (expiresAt > 0 && expiresAt <= nowMs) continue;
        const prov = String(e.providerId || 'global').toLowerCase();
        const serialized = typeof e.value === 'string' ? e.value : JSON.stringify(e.value ?? null);
        const explicitTok = parseExplicitTokens(e.tokens);
        const tok = explicitTok !== null ? explicitTok : estimateTokens(serialized);
        stmt.run(
          prov,
          e.key,
          JSON.stringify(e.value ?? null),
          tok,
          Math.max(0, Number(e.hits) || 0),
          Number(e.createdAtMs) || nowMs,
          Number(e.lastHitAtMs) || nowMs,
          expiresAt > 0 ? expiresAt : nowMs + DEFAULT_CAS_TTL_MS,
        );
      }
    }
  }

  const statsCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_stats').get()?.cnt || 0);
  if (statsCount === 0) {
    const legacyStats = readLegacyJsonSync(path.join(dataDir, LEGACY_STATS_FILENAME));
    if (legacyStats && legacyStats.byAgent && typeof legacyStats.byAgent === 'object') {
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO cas_stats (
          provider_id, cas_hits, cas_misses, cas_tokens_saved,
          compression_runs, compression_tokens_saved,
          prefix_lint_runs, prefix_lint_score_sum, prefix_lint_avg_score,
          estimated_usd_saved, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [pid, row] of Object.entries(legacyStats.byAgent)) {
        if (!row || typeof row !== 'object') continue;
        stmt.run(
          String(pid || 'unknown').toLowerCase(),
          Math.max(0, Number(row.casHits) || 0),
          Math.max(0, Number(row.casMisses) || 0),
          Math.max(0, Number(row.casTokensSaved) || 0),
          Math.max(0, Number(row.compressionRuns) || 0),
          Math.max(0, Number(row.compressionTokensSaved) || 0),
          Math.max(0, Number(row.prefixLintRuns) || 0),
          Number(row.prefixLintScoreSum) || 0,
          Number(row.prefixLintAvgScore) || 0,
          Number(row.estimatedUsdSaved) || 0,
          legacyStats.updatedAtUtc || null,
        );
      }
    }
  }

  db.prepare("INSERT OR REPLACE INTO cas_meta (key, value) VALUES ('legacy_json_migrated', '1')").run();
}

function withCasDb(dataDir, fn, { createIfMissing = true } = {}) {
  const resolvedDir = path.resolve(String(dataDir));
  const dbPath = path.join(resolvedDir, CAS_DB_FILENAME);
  if (!createIfMissing && !fs.existsSync(dbPath)) {
    return null;
  }
  if (createIfMissing) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath, { readOnly: !createIfMissing });
  try {
    db.exec(`PRAGMA busy_timeout = ${CAS_BUSY_STEP_TIMEOUT_MS};`);
    if (createIfMissing) {
      db.exec('PRAGMA synchronous = NORMAL;');
    }
    if (createIfMissing && (!initializedCasDbs.has(dbPath) || !db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_meta'").get())) {
      runWithBusyRetry(() => {
        db.exec('PRAGMA journal_mode = WAL;');
        db.exec('BEGIN IMMEDIATE;');
        try {
          initCasSchemaAndMigrate(db, resolvedDir);
          db.exec('COMMIT;');
        } catch (err) {
          try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
          throw err;
        }
      });
      initializedCasDbs.add(dbPath);
    }
    return fn(db, dbPath);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function withImmediateCasTx(db, fn) {
  return runWithBusyRetry(() => {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  });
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

function rowToAgentStat(r) {
  return {
    casHits: Number(r.cas_hits) || 0,
    casMisses: Number(r.cas_misses) || 0,
    casTokensSaved: Number(r.cas_tokens_saved) || 0,
    compressionRuns: Number(r.compression_runs) || 0,
    compressionTokensSaved: Number(r.compression_tokens_saved) || 0,
    prefixLintRuns: Number(r.prefix_lint_runs) || 0,
    prefixLintScoreSum: Number(r.prefix_lint_score_sum) || 0,
    prefixLintAvgScore: Number(r.prefix_lint_avg_score) || 0,
    estimatedUsdSaved: Number(r.estimated_usd_saved) || 0,
  };
}

export async function readCacheEngineStats(store) {
  if (!store?.roots?.dataDir) return { ...emptyStats(), entriesCount: 0 };
  const dataDir = store.roots.dataDir;
  const dbPath = path.join(path.resolve(String(dataDir)), CAS_DB_FILENAME);
  if (fs.existsSync(dbPath)) {
    const out = withCasDb(dataDir, (db) => {
      const hasStats = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_stats'").get();
      const hasEntries = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_entries'").get();
      if (!hasStats || !hasEntries) return null;
      const rows = db.prepare('SELECT * FROM cas_stats').all();
      const byAgent = {};
      let updatedAtUtc = null;
      for (const r of rows) {
        byAgent[r.provider_id] = rowToAgentStat(r);
        if (r.updated_at_utc && (!updatedAtUtc || r.updated_at_utc > updatedAtUtc)) {
          updatedAtUtc = r.updated_at_utc;
        }
      }
      const entriesCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries WHERE expires_at_ms > ?').get(Date.now())?.cnt || 0);
      return { schemaVersion: 1, updatedAtUtc, byAgent, entriesCount };
    }, { createIfMissing: false });
    if (out) return out;
  }

  const legacyStats = readLegacyJsonSync(path.join(dataDir, LEGACY_STATS_FILENAME));
  const legacyCas = readLegacyJsonSync(path.join(dataDir, LEGACY_CAS_FILENAME));
  const safeStats = legacyStats && typeof legacyStats.byAgent === 'object' ? legacyStats : emptyStats();
  const entriesCount = Array.isArray(legacyCas?.entries) ? legacyCas.entries.length : 0;
  return { ...safeStats, entriesCount };
}

function recordStatInTx(db, {
  providerId = 'global',
  kind = 'cas_hit',
  tokensSaved = 0,
  usdSaved = 0,
  lintScore = null,
} = {}) {
  const pid = String(providerId || 'unknown').toLowerCase();
  const tok = Math.max(0, Math.round(Number(tokensSaved) || 0));
  const usd = Math.max(0, Number(usdSaved) || 0);
  const nowIso = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM cas_stats WHERE provider_id = ?').get(pid);
  const next = existing ? rowToAgentStat(existing) : {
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

  if (kind === 'cas_hit') {
    next.casHits += 1;
    next.casTokensSaved += tok;
  } else if (kind === 'cas_miss') {
    next.casMisses += 1;
  } else if (kind === 'compression') {
    next.compressionRuns += 1;
    next.compressionTokensSaved += tok;
  } else if (kind === 'prefix_lint' && Number.isFinite(Number(lintScore))) {
    next.prefixLintRuns += 1;
    next.prefixLintScoreSum += Number(lintScore);
    next.prefixLintAvgScore = Math.round((next.prefixLintScoreSum / next.prefixLintRuns) * 10) / 10;
  }
  next.estimatedUsdSaved = Math.round((next.estimatedUsdSaved + usd) * 10000) / 10000;

  db.prepare(`
    INSERT INTO cas_stats (
      provider_id, cas_hits, cas_misses, cas_tokens_saved,
      compression_runs, compression_tokens_saved,
      prefix_lint_runs, prefix_lint_score_sum, prefix_lint_avg_score,
      estimated_usd_saved, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      cas_hits = excluded.cas_hits,
      cas_misses = excluded.cas_misses,
      cas_tokens_saved = excluded.cas_tokens_saved,
      compression_runs = excluded.compression_runs,
      compression_tokens_saved = excluded.compression_tokens_saved,
      prefix_lint_runs = excluded.prefix_lint_runs,
      prefix_lint_score_sum = excluded.prefix_lint_score_sum,
      prefix_lint_avg_score = excluded.prefix_lint_avg_score,
      estimated_usd_saved = excluded.estimated_usd_saved,
      updated_at_utc = excluded.updated_at_utc
  `).run(
    pid,
    next.casHits,
    next.casMisses,
    next.casTokensSaved,
    next.compressionRuns,
    next.compressionTokensSaved,
    next.prefixLintRuns,
    next.prefixLintScoreSum,
    next.prefixLintAvgScore,
    next.estimatedUsdSaved,
    nowIso,
  );
  return nowIso;
}

export async function recordLocalCacheSaving(store, opts = {}) {
  if (!store?.roots?.dataDir) return null;
  return withCasDb(store.roots.dataDir, (db) => withImmediateCasTx(db, () => {
    const nowIso = recordStatInTx(db, opts);
    const rows = db.prepare('SELECT * FROM cas_stats').all();
    const byAgent = {};
    for (const r of rows) {
      byAgent[r.provider_id] = rowToAgentStat(r);
    }
    return { schemaVersion: 1, updatedAtUtc: nowIso, byAgent };
  }));
}

/**
 * Deterministic SHA-256 Content-Addressed Cache backed by indexed node:sqlite with LRU eviction and TTL expiry.
 */
export class LocalCasCache {
  constructor({ store = null, maxEntries = DEFAULT_CAS_MAX_ENTRIES, ttlMs = DEFAULT_CAS_TTL_MS, mode = 'READ_WRITE', keepOpen = false } = {}) {
    this.store = store;
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.keepOpen = Boolean(keepOpen);
    this._db = null;
    this._dbPath = '';
    this._shadowEntries = new Map();
    this._memEntries = new Map();
    this.mode = 'OFF';
    this.setMode(mode);
  }

  close() {
    if (this._db) {
      try { this._db.close(); } catch { /* ignore */ }
      this._db = null;
      this._dbPath = '';
    }
  }

  _withDb(fn) {
    const dataDir = this.store?.roots?.dataDir;
    if (!this.keepOpen) {
      return withCasDb(dataDir, fn);
    }
    const resolvedDir = path.resolve(String(dataDir));
    const dbPath = path.join(resolvedDir, CAS_DB_FILENAME);
    if (!this._db || this._dbPath !== dbPath) {
      this.close();
      fs.mkdirSync(resolvedDir, { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec(`PRAGMA busy_timeout = ${CAS_BUSY_STEP_TIMEOUT_MS};`);
      db.exec('PRAGMA synchronous = NORMAL;');
      if (!initializedCasDbs.has(dbPath) || !db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_meta'").get()) {
        runWithBusyRetry(() => {
          db.exec('PRAGMA journal_mode = WAL;');
          db.exec('BEGIN IMMEDIATE;');
          try {
            initCasSchemaAndMigrate(db, resolvedDir);
            db.exec('COMMIT;');
          } catch (err) {
            try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
            throw err;
          }
        });
        initializedCasDbs.add(dbPath);
      }
      this._db = db;
      this._dbPath = dbPath;
    }
    return fn(this._db, this._dbPath);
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
    return path.join(this.store.roots.dataDir, CAS_DB_FILENAME);
  }

  static makeKey({ prefixHash = '', action = 'run', payload = '' } = {}) {
    const serialized = typeof payload === 'string' ? payload : canonicalizeJson(payload);
    return sha256Hex(`${prefixHash}::${action}::${serialized}`);
  }

  _getInMemory(key, normProvider, nowMs) {
    for (const [k, e] of this._memEntries.entries()) {
      if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
    }
    let hitEntry = null;
    if (normProvider) {
      hitEntry = this._memEntries.get(`${normProvider}::${key}`) || null;
    } else {
      for (const e of this._memEntries.values()) {
        if (e.key === key && (!hitEntry || e.lastHitAtMs >= hitEntry.lastHitAtMs)) hitEntry = e;
      }
    }
    if (!hitEntry) return { hit: false, value: null, tokensSaved: 0, miss: true };
    if (this.mode !== 'READ_ONLY') {
      hitEntry.hits = (Number(hitEntry.hits) || 0) + 1;
      hitEntry.lastHitAtMs = nowMs;
      const scopedKey = `${hitEntry.providerId}::${hitEntry.key}`;
      this._memEntries.delete(scopedKey);
      this._memEntries.set(scopedKey, hitEntry);
    }
    const entryTokens = parseExplicitTokens(hitEntry.tokens);
    const clonedValue = structuredClone(hitEntry.value);
    const tokensSaved = entryTokens !== null ? entryTokens : estimateTokens(JSON.stringify(clonedValue ?? ''));
    return { hit: true, value: clonedValue, tokensSaved, entry: { ...hitEntry, value: clonedValue } };
  }

  async get({ key, providerId = null, usdPer1MTokens = 2.0, resolveInputRate, nowMs = Date.now() } = {}) {
    if (this.mode === 'OFF' || this.mode === 'WRITE_ONLY' || this.mode === 'SHADOW') {
      return { hit: false, value: null, tokensSaved: 0, skipped: `CACHE_MODE_${this.mode}` };
    }
    const normProvider = providerId && String(providerId).toLowerCase() !== 'global'
      ? String(providerId).toLowerCase()
      : null;

    const hasStore = Boolean(this.store?.roots?.dataDir);
    const out = hasStore
      ? this._withDb((db) => {
          const selectRow = () => (normProvider
            ? db.prepare('SELECT * FROM cas_entries WHERE provider_id = ? AND key = ? AND expires_at_ms > ?').get(normProvider, key, nowMs)
            : db.prepare('SELECT * FROM cas_entries WHERE key = ? AND expires_at_ms > ? ORDER BY last_hit_at_ms DESC LIMIT 1').get(key, nowMs));

          let row;
          if (this.mode !== 'READ_ONLY') {
            row = withImmediateCasTx(db, () => {
              const found = selectRow();
              if (!found) {
                recordStatInTx(db, { providerId, kind: 'cas_miss' });
                return null;
              }
              const updated = db.prepare(`
                UPDATE cas_entries
                SET hits = hits + 1, last_hit_at_ms = ?
                WHERE provider_id = ? AND key = ? AND expires_at_ms > ?
                RETURNING *
              `).get(nowMs, found.provider_id, found.key, nowMs) || null;
              if (!updated) {
                recordStatInTx(db, { providerId, kind: 'cas_miss' });
                return null;
              }
              if (!resolveInputRate) {
                const expTok = parseExplicitTokens(updated.tokens);
                const tokSaved = expTok !== null ? expTok : estimateTokens(updated.value_json);
                const hitPid = updated.provider_id && updated.provider_id !== 'global' ? updated.provider_id : providerId;
                const savedUsd = (tokSaved * Math.max(0, Number(usdPer1MTokens) || 0)) / 1_000_000;
                recordStatInTx(db, { providerId: hitPid, kind: 'cas_hit', tokensSaved: tokSaved, usdSaved: savedUsd });
                updated.__statsRecorded = true;
                updated.__usdSaved = savedUsd;
              }
              return updated;
            });
          } else {
            row = runWithBusyRetry(selectRow);
            if (!row) {
              withImmediateCasTx(db, () => { recordStatInTx(db, { providerId, kind: 'cas_miss' }); });
            }
          }

          if (!row) {
            return { hit: false, value: null, tokensSaved: 0, miss: true, statsRecorded: true };
          }
          let parsedValue = null;
          try {
            parsedValue = JSON.parse(row.value_json);
          } catch {
            parsedValue = row.value_json;
          }
          const explicitTokens = parseExplicitTokens(row.tokens);
          const tokensSaved = explicitTokens !== null ? explicitTokens : estimateTokens(row.value_json);
          return {
            hit: true,
            value: parsedValue,
            tokensSaved,
            statsRecorded: Boolean(row.__statsRecorded),
            usdSavedPre: row.__usdSaved,
            entry: {
              key: row.key,
              providerId: row.provider_id,
              value: parsedValue,
              tokens: explicitTokens,
              hits: Number(row.hits) || 0,
              createdAtMs: Number(row.created_at_ms) || nowMs,
              lastHitAtMs: Number(row.last_hit_at_ms) || nowMs,
              expiresAtMs: Number(row.expires_at_ms) || nowMs,
            },
          };
        })
      : this._getInMemory(key, normProvider, nowMs);

    if (out.miss) {
      if (hasStore && !out.statsRecorded) {
        await recordLocalCacheSaving(this.store, { providerId, kind: 'cas_miss' });
      }
      return { hit: false, value: null, tokensSaved: 0 };
    }
    if (out.statsRecorded) {
      return { hit: true, value: out.value, tokensSaved: out.tokensSaved, entry: out.entry, usdSaved: out.usdSavedPre };
    }
    const hitProvider = out.entry.providerId && out.entry.providerId !== 'global' ? out.entry.providerId : providerId;
    const rate = await resolveInputRate?.(hitProvider);
    const usdSaved = (out.tokensSaved * Math.max(0, Number(rate?.inputPer1M ?? usdPer1MTokens) || 0)) / 1_000_000;
    if (hasStore) {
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

    if (this.mode === 'SHADOW') {
      const scopedKey = `${normProvider}::${key}`;
      this._shadowEntries.set(scopedKey, { key, providerId: normProvider, value: snapshotValue, tokens: tokCount, createdAtMs: nowMs });
      return { ok: true, shadow: true, key, tokens: tokCount, entriesCount: this._shadowEntries.size };
    }

    const expiresAtMs = nowMs + Math.max(1000, Number(ttlMs) || this.ttlMs);
    if (!this.store?.roots?.dataDir) {
      for (const [k, e] of this._memEntries.entries()) {
        if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
      }
      const scopedKey = `${normProvider}::${key}`;
      this._memEntries.delete(scopedKey);
      this._memEntries.set(scopedKey, {
        key,
        providerId: normProvider,
        value: snapshotValue,
        tokens: tokCount,
        hits: 0,
        createdAtMs: nowMs,
        lastHitAtMs: nowMs,
        expiresAtMs,
      });
      while (this._memEntries.size > this.maxEntries) {
        const oldestKey = this._memEntries.keys().next().value;
        if (oldestKey === undefined) break;
        this._memEntries.delete(oldestKey);
      }
      return { ok: true, key, tokens: tokCount, entriesCount: this._memEntries.size };
    }

    const valueJson = JSON.stringify(snapshotValue ?? null);
    return this._withDb((db) => withImmediateCasTx(db, () => {
      db.prepare('DELETE FROM cas_entries WHERE expires_at_ms <= ?').run(nowMs);
      db.prepare(`
        INSERT INTO cas_entries (
          provider_id, key, value_json, tokens, hits, created_at_ms, last_hit_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(provider_id, key) DO UPDATE SET
          value_json = excluded.value_json,
          tokens = excluded.tokens,
          hits = 0,
          created_at_ms = excluded.created_at_ms,
          last_hit_at_ms = excluded.last_hit_at_ms,
          expires_at_ms = excluded.expires_at_ms
      `).run(normProvider, key, valueJson, tokCount, nowMs, nowMs, expiresAtMs);

      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get();
      let entriesCount = Number(countRow?.cnt || 0);
      if (entriesCount > this.maxEntries) {
        const overflow = entriesCount - this.maxEntries;
        db.prepare(`
          DELETE FROM cas_entries
          WHERE (provider_id, key) IN (
            SELECT provider_id, key FROM cas_entries
            ORDER BY last_hit_at_ms ASC, created_at_ms ASC
            LIMIT ?
          )
        `).run(overflow);
        entriesCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get()?.cnt || 0);
      }
      return { ok: true, key, tokens: tokCount, entriesCount };
    }));
  }

  async prune(nowMs = Date.now()) {
    if (!this.store?.roots?.dataDir) {
      for (const [k, e] of this._memEntries.entries()) {
        if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
      }
      return { entriesCount: this._memEntries.size };
    }
    return this._withDb((db) => withImmediateCasTx(db, () => {
      db.prepare('DELETE FROM cas_entries WHERE expires_at_ms <= ?').run(nowMs);
      const entriesCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get()?.cnt || 0);
      return { entriesCount };
    }));
  }

  async clear() {
    this._memEntries.clear();
    if (!this.store?.roots?.dataDir) return { ok: true };
    const dataDir = this.store.roots.dataDir;
    this._withDb((db) => withImmediateCasTx(db, () => {
      db.exec('DELETE FROM cas_entries; DELETE FROM cas_stats;');
    }));
    for (const legacyName of [LEGACY_CAS_FILENAME, LEGACY_STATS_FILENAME]) {
      try {
        await fs.promises.unlink(path.join(dataDir, legacyName));
      } catch {
        // ignore missing legacy file
      }
    }
    return { ok: true };
  }
}
