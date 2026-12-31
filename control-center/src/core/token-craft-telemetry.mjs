import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';
import { redactSecrets } from './redaction.mjs';
import { tokenCraftChange } from './token-craft-change.mjs';

function emptyPeriod() {
  return {
    runs: 0,
    rawTokens: 0,
    compactTokens: 0,
    savedTokens: 0,
    savedPercent: 0,
    rawBytes: 0,
    compactBytes: 0,
    estimatedUsdSaved: 0,
  };
}

export const DEFAULT_TOKEN_CRAFT_GUARD_CONFIG = Object.freeze({
  mode: 'banner',
  warnThresholds: [120_000, 150_000],
  hardStopThreshold: 200_000,
  autoHandoffThreshold: 150_000,
  blockLongWaits: true,
  longWaitContextThreshold: 150_000,
  longWaitMinSec: 180,
  warnIdleTtl: true,
  idleTtlSec: 180,
  warnModelSwitch: true,
  autoWrapNoisyCommands: false,
});

const TC_GUARD_MODES = ['off', 'banner', 'hard_stop', 'auto_handoff'];

function clampTcInt(v, min, max, fallback) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

export function resolveTokenCraftGuardPath(explicitPath = '') {
  const clean = String(explicitPath || '').trim();
  if (clean) return path.resolve(clean);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'token-craft', 'guard-settings.json');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'token-craft', 'guard-settings.json');
}

export function normalizeTokenCraftGuardConfig(raw = {}) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mode = TC_GUARD_MODES.includes(r.mode) ? r.mode : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.mode;
  const rawWarns = Array.isArray(r.warnThresholds)
    ? r.warnThresholds.slice(0, 8)
    : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.warnThresholds;
  const warns = [...new Set(
    rawWarns
      .filter((x) => typeof x === 'number' && Number.isFinite(x))
      .map((x) => clampTcInt(x, 50_000, 900_000, 120_000)),
  )].sort((a, b) => a - b);
  return {
    mode,
    warnThresholds: warns.length ? warns : [...DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.warnThresholds],
    hardStopThreshold: clampTcInt(r.hardStopThreshold, 50_000, 900_000, DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.hardStopThreshold),
    autoHandoffThreshold: clampTcInt(r.autoHandoffThreshold, 50_000, 900_000, DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.autoHandoffThreshold),
    blockLongWaits: typeof r.blockLongWaits === 'boolean' ? r.blockLongWaits : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.blockLongWaits,
    longWaitContextThreshold: clampTcInt(r.longWaitContextThreshold, 50_000, 900_000, DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.longWaitContextThreshold),
    longWaitMinSec: clampTcInt(r.longWaitMinSec, 60, 3600, DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.longWaitMinSec),
    warnIdleTtl: typeof r.warnIdleTtl === 'boolean' ? r.warnIdleTtl : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.warnIdleTtl,
    idleTtlSec: clampTcInt(r.idleTtlSec, 60, 3600, DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.idleTtlSec),
    warnModelSwitch: typeof r.warnModelSwitch === 'boolean' ? r.warnModelSwitch : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.warnModelSwitch,
    autoWrapNoisyCommands: typeof r.autoWrapNoisyCommands === 'boolean' ? r.autoWrapNoisyCommands : DEFAULT_TOKEN_CRAFT_GUARD_CONFIG.autoWrapNoisyCommands,
  };
}

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function assertSafeGuardFilePath(targetPath) {
  const dir = path.dirname(targetPath);
  const parent = path.dirname(dir);
  for (const candidateDir of parent && parent !== dir ? [parent, dir] : [dir]) {
    const dirStat = lstatIfExists(candidateDir);
    if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) {
      throw new Error('TOKEN_CRAFT_GUARD_UNSAFE_DIR');
    }
  }
  const targetStat = lstatIfExists(targetPath);
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isFile())) {
    throw new Error('TOKEN_CRAFT_GUARD_UNSAFE_TARGET');
  }
}

export function readTokenCraftGuardConfig({ configPath = '' } = {}) {
  const primary = resolveTokenCraftGuardPath(configPath);
  try {
    const dirStat = fs.lstatSync(path.dirname(primary));
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ...normalizeTokenCraftGuardConfig(DEFAULT_TOKEN_CRAFT_GUARD_CONFIG), source: 'default' };
    }
    const st = fs.lstatSync(primary);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 65_536) {
      return { ...normalizeTokenCraftGuardConfig(DEFAULT_TOKEN_CRAFT_GUARD_CONFIG), source: 'default' };
    }
    const parsed = JSON.parse(fs.readFileSync(primary, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...normalizeTokenCraftGuardConfig(DEFAULT_TOKEN_CRAFT_GUARD_CONFIG), source: 'default' };
    }
    return { ...normalizeTokenCraftGuardConfig(parsed), source: 'primary' };
  } catch {
    return { ...normalizeTokenCraftGuardConfig(DEFAULT_TOKEN_CRAFT_GUARD_CONFIG), source: 'default' };
  }
}

export function writeTokenCraftGuardConfig(patch = {}, { configPath = '' } = {}) {
  const target = resolveTokenCraftGuardPath(configPath);
  assertSafeGuardFilePath(target);

  const current = readTokenCraftGuardConfig({ configPath });
  const safePatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const next = normalizeTokenCraftGuardConfig({ ...current, ...safePatch });
  const payload = { ...next, updatedAtUtc: new Date().toISOString() };
  const body = JSON.stringify(payload, null, 2);

  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  assertSafeGuardFilePath(target);

  const tmp = path.join(dir, `.guard-settings.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeSync(fd, body, null, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    hardenNtfsDaclSync(tmp);
    fs.renameSync(tmp, target);
    return { ok: true, source: 'primary', config: { ...next, updatedAtUtc: payload.updatedAtUtc } };
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function emptyTokenCraftSummary(sourceState = 'missing', { guardConfigPath = '' } = {}) {
  return {
    available: false,
    sourceState,
    storageMode: 'uninitialized',
    checkedAtUtc: new Date(Date.now()).toISOString(),
    source: 'token-craft-ccr',
    ...emptyPeriod(),
    lastRunAtUtc: null,
    periods: {
      today: emptyPeriod(),
      week: emptyPeriod(),
      month: emptyPeriod(),
      allTime: emptyPeriod(),
    },
    byKind: {},
    recentRuns: [],
    guardConfig: readTokenCraftGuardConfig({ configPath: guardConfigPath }),
  };
}

export function resolveTokenCraftDbPath(explicitPath = '') {
  const cleanExplicit = String(explicitPath || '').trim();
  if (cleanExplicit) return path.resolve(cleanExplicit);
  const envPath = String(process.env.TOKEN_CRAFT_DB || '').trim();
  if (envPath) return path.resolve(envPath);
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'token-craft', 'ccr.sqlite');
}

function resolveFallbackTokenCraftDbPath() {
  return path.join(os.tmpdir(), 'token-craft', 'ccr.sqlite');
}

function toImmutableSqliteUri(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
  const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `file:///${encoded}?immutable=1`;
}

function openReadOnlySqliteWithFallback(dbPath) {
  if (!dbPath) return { state: 'missing' };
  let st;
  try {
    st = fs.lstatSync(dbPath);
  } catch (error) {
    return { state: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { state: 'unreadable' };

  let plainDb = null;
  try {
    plainDb = new DatabaseSync(dbPath, { readOnly: true });
    plainDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
    return { state: 'ready', db: plainDb, mode: 'readonly' };
  } catch {
    try {
      plainDb?.close();
    } catch {
      // ignore close error before immutable retry
    }
    try {
      const uri = toImmutableSqliteUri(dbPath);
      const immDb = new DatabaseSync(uri, { readOnly: true });
      immDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
      return { state: 'ready', db: immDb, mode: 'immutable' };
    } catch {
      return { state: 'unreadable' };
    }
  }
}

function sanitizeLabel(text) {
  let out = String(text || '');
  const home = os.homedir();
  if (home && home.length > 3) {
    out = out.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  }
  return redactSecrets(out).slice(0, 80);
}

function changeWithLegacySavings(rawTokens, compactTokens, usdPer1MTokens) {
  const change = tokenCraftChange({ rawTokens, compactTokens, usdPer1MTokens });
  if (change.deltaTokens === null) {
    return { ...change, savedTokens: null, savedPercent: null, estimatedUsdSaved: null };
  }
  // Existing readers ask for savings only. The signed fields above also
  // describe growth; the compatibility counters cannot represent it.
  return {
    ...change,
    savedTokens: change.deltaTokens < 0 ? -change.deltaTokens : 0,
    savedPercent: change.deltaPercent < 0 ? -change.deltaPercent : 0,
    estimatedUsdSaved: change.estimatedUsdDelta === null ? null
      : Math.round(Math.max(0, -change.estimatedUsdDelta) * 10000) / 10000,
  };
}

function finalizePeriod(agg, prefix, usdPer1MTokens) {
  // SUM skips NULL. Preserve the known run count but do not report a partial
  // comparison or let it erase a complete, narrower window.
  const runs = agg[prefix + '_runs'] ?? 0;
  const available = !agg[prefix + '_incomplete'];
  const rawTokens = available ? agg[prefix + '_raw_tok'] ?? 0 : null;
  const compactTokens = available ? agg[prefix + '_cmp_tok'] ?? 0 : null;
  return {
    available, runs, rawTokens, compactTokens,
    ...changeWithLegacySavings(rawTokens, compactTokens, usdPer1MTokens),
    rawBytes: agg[prefix + '_raw_bytes'] ?? 0,
    compactBytes: agg[prefix + '_cmp_bytes'] ?? 0,
  };
}

/**
 * Read-only, fail-open telemetry summary from Token Craft's SQLite CCR + savings_events store.
 * Never returns raw local filesystem paths or uncompressed command outputs.
 */
export function readTokenCraftSummary({
  dbPath = '',
  usdPer1MTokens = 2.0,
  recentLimit = 5,
  dayBoundary = 'utc',
  guardConfigPath = '',
} = {}) {
  const explicitProvided = Boolean(String(dbPath || '').trim() || String(process.env.TOKEN_CRAFT_DB || '').trim());
  const targetPath = resolveTokenCraftDbPath(dbPath);
  const candidates = [targetPath];
  if (!explicitProvided) {
    const fbPath = resolveFallbackTokenCraftDbPath();
    if (path.resolve(fbPath).toLowerCase() !== path.resolve(targetPath).toLowerCase()) {
      candidates.push(fbPath);
    }
  }

  let opened = { state: 'missing' };
  let firstUnreadable = null;
  for (const candidate of candidates) {
    const attempt = openReadOnlySqliteWithFallback(candidate);
    if (attempt.state === 'ready') {
      opened = attempt;
      break;
    }
    if (attempt.state === 'unreadable' && !firstUnreadable) {
      firstUnreadable = attempt;
    }
    opened = attempt;
    if (explicitProvided) break;
  }
  if (opened.state !== 'ready' && firstUnreadable) {
    opened = firstUnreadable;
  }

  if (opened.state !== 'ready' || !opened.db) {
    const primaryDirExists = fs.existsSync(path.dirname(targetPath));
    const state = opened.state === 'unreadable' ? 'unreadable' : (!explicitProvided && !primaryDirExists ? 'not_installed' : 'missing');
    const base = emptyTokenCraftSummary(state, { guardConfigPath });
    return {
      ...base,
      fallbackHint: state === 'unreadable'
        ? 'Token Craft SQLite store unreadable; check permissions or TOKEN_CRAFT_DB.'
        : state === 'not_installed'
          ? 'Token Craft producer not installed locally; set TOKEN_CRAFT_DB or configure local usage receipts.'
          : 'Token Craft SQLite store not initialized (set TOKEN_CRAFT_DB or run token-craft proxy to populate ccr.sqlite).',
    };
  }

  try {
    const summary = summarizeTokenCraftDb(opened.db, { usdPer1MTokens, recentLimit, dayBoundary });
    return {
      ...summary,
      storageMode: summary.sourceState === 'unsupported' ? 'unsupported' : opened.mode,
      guardConfig: readTokenCraftGuardConfig({ configPath: guardConfigPath }),
    };
  } catch {
    return emptyTokenCraftSummary('unreadable', { guardConfigPath });
  } finally {
    try {
      opened.db.close();
    } catch {
      // ignore close failure on read-only fallback
    }
  }
}

// Read an already opened connection; the caller owns its lifetime.
export function summarizeTokenCraftDb(db, { usdPer1MTokens = 2.0, recentLimit = 5, dayBoundary = 'utc' } = {}) {
  const ccrColumns = new Set(db.prepare('PRAGMA table_info(ccr_entries)').all().map((c) => c.name));
  const requiredCcr = ['id', 'command', 'content_type', 'exit_code', 'raw_bytes', 'compact_bytes',
    'raw_tokens', 'compact_tokens', 'created_at'];
  const hasCcr = requiredCcr.every((name) => ccrColumns.has(name));

  const savingsColumns = new Set(db.prepare('PRAGMA table_info(savings_events)').all().map((c) => c.name));
  const requiredSavings = ['id', 'kind', 'target', 'content_type', 'raw_bytes', 'out_bytes',
    'raw_tokens', 'out_tokens', 'created_at'];
  const hasSavings = requiredSavings.every((name) => savingsColumns.has(name));

  if (!hasCcr && !hasSavings) return emptyTokenCraftSummary('unsupported');

  const nowMs = Date.now();
  const asOfUtc = new Date(nowMs).toISOString();
  const midnight = new Date(nowMs);
  if (dayBoundary === 'local') midnight.setHours(0, 0, 0, 0);
  else midnight.setUTCHours(0, 0, 0, 0);
  const todayIso = midnight.toISOString();
  const weekIso = new Date(nowMs - 7 * 86400 * 1000).toISOString();
  const monthIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();

  // The producer emits UTC seconds or milliseconds. Verify a complete
  // round trip: SQLite otherwise interprets bare dates as midnight and
  // silently rolls impossible dates forward. Other forms remain undated.
  const instantSql = `CASE
    WHEN substr(created_at, 1, 4) <> '0000'
      AND created_at = strftime(CASE length(created_at)
        WHEN 20 THEN '%Y-%m-%dT%H:%M:%SZ'
        WHEN 24 THEN '%Y-%m-%dT%H:%M:%fZ'
        WHEN 25 THEN '%Y-%m-%dT%H:%M:%S+00:00'
        WHEN 29 THEN '%Y-%m-%dT%H:%M:%f+00:00'
      END, julianday(created_at))
    THEN julianday(created_at)
  END`;

  let sourceSelectSql;
  if (hasSavings && hasCcr) {
    sourceSelectSql = `
      SELECT
        s.id,
        COALESCE(NULLIF(TRIM(s.kind), ''), 'ccr_run') AS kind,
        COALESCE(s.target, 'stdin') AS command,
        COALESCE(s.content_type, 'text') AS content_type,
        (SELECT c.exit_code FROM ccr_entries c WHERE c.id = s.id LIMIT 1) AS exit_code,
        s.raw_bytes,
        s.out_bytes AS compact_bytes,
        s.raw_tokens,
        s.out_tokens AS compact_tokens,
        s.created_at
      FROM savings_events s
      UNION ALL
      SELECT
        c.id,
        'ccr_run' AS kind,
        c.command,
        c.content_type,
        c.exit_code,
        c.raw_bytes,
        c.compact_bytes,
        c.raw_tokens,
        c.compact_tokens,
        c.created_at
      FROM ccr_entries c
      WHERE c.id NOT IN (SELECT id FROM savings_events)
    `;
  } else if (hasCcr) {
    sourceSelectSql = `
      SELECT
        id,
        'ccr_run' AS kind,
        command,
        content_type,
        exit_code,
        raw_bytes,
        compact_bytes,
        raw_tokens,
        compact_tokens,
        created_at
      FROM ccr_entries
    `;
  } else {
    sourceSelectSql = `
      SELECT
        id,
        COALESCE(NULLIF(TRIM(kind), ''), 'ccr_run') AS kind,
        COALESCE(target, 'stdin') AS command,
        COALESCE(content_type, 'text') AS content_type,
        NULL AS exit_code,
        raw_bytes,
        out_bytes AS compact_bytes,
        raw_tokens,
        out_tokens AS compact_tokens,
        created_at
      FROM savings_events
    `;
  }

  const timedCteSql = `
    WITH raw_events AS (${sourceSelectSql}),
    timed AS MATERIALIZED (
      SELECT
        id, kind, command, content_type, exit_code, created_at,
        ${instantSql} AS at_utc, raw_tokens, compact_tokens, raw_bytes, compact_bytes,
        (typeof(raw_tokens) <> 'integer' OR raw_tokens < 0
          OR typeof(compact_tokens) <> 'integer' OR compact_tokens < 0) AS incomplete
      FROM raw_events
    )
  `;

  // A single conversion per aggregate input keeps the validated time
  // consistent across the three rolling counters and their components.
  const agg = db.prepare(`
    ${timedCteSql}
    SELECT
      COUNT(*) AS all_runs,
      COUNT(*) FILTER (WHERE incomplete) AS all_incomplete,
      COUNT(*) FILTER (WHERE incomplete AND at_utc >= julianday($today)) AS today_incomplete,
      COUNT(*) FILTER (WHERE incomplete AND at_utc >= julianday($week)) AS week_incomplete,
      COUNT(*) FILTER (WHERE incomplete AND at_utc >= julianday($month)) AS month_incomplete,
      COUNT(*) - COUNT(at_utc) AS undated_runs,
      SUM(raw_tokens) AS all_raw_tok,
      SUM(compact_tokens) AS all_cmp_tok,
      SUM(raw_bytes) AS all_raw_bytes,
      SUM(compact_bytes) AS all_cmp_bytes,
      strftime('%Y-%m-%dT%H:%M:%fZ', MAX(at_utc)) AS last_run_at,
      SUM(CASE WHEN at_utc >= julianday($today) THEN 1 ELSE 0 END) AS today_runs,
      SUM(CASE WHEN at_utc >= julianday($today) THEN raw_tokens ELSE 0 END) AS today_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($today) THEN compact_tokens ELSE 0 END) AS today_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($today) THEN raw_bytes ELSE 0 END) AS today_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($today) THEN compact_bytes ELSE 0 END) AS today_cmp_bytes,
      SUM(CASE WHEN at_utc >= julianday($week) THEN 1 ELSE 0 END) AS week_runs,
      SUM(CASE WHEN at_utc >= julianday($week) THEN raw_tokens ELSE 0 END) AS week_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($week) THEN compact_tokens ELSE 0 END) AS week_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($week) THEN raw_bytes ELSE 0 END) AS week_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($week) THEN compact_bytes ELSE 0 END) AS week_cmp_bytes,
      SUM(CASE WHEN at_utc >= julianday($month) THEN 1 ELSE 0 END) AS month_runs,
      SUM(CASE WHEN at_utc >= julianday($month) THEN raw_tokens ELSE 0 END) AS month_raw_tok,
      SUM(CASE WHEN at_utc >= julianday($month) THEN compact_tokens ELSE 0 END) AS month_cmp_tok,
      SUM(CASE WHEN at_utc >= julianday($month) THEN raw_bytes ELSE 0 END) AS month_raw_bytes,
      SUM(CASE WHEN at_utc >= julianday($month) THEN compact_bytes ELSE 0 END) AS month_cmp_bytes
    FROM timed
    WHERE at_utc IS NULL OR at_utc <= julianday($cutoff)
  `).get({ $today: todayIso, $week: weekIso, $month: monthIso, $cutoff: asOfUtc }) || {};

  const periods = {
    today: finalizePeriod(agg, 'today', usdPer1MTokens),
    week: finalizePeriod(agg, 'week', usdPer1MTokens),
    month: finalizePeriod(agg, 'month', usdPer1MTokens),
    allTime: finalizePeriod(agg, 'all', usdPer1MTokens),
  };

  // Undated entries still contribute to history, but a dated total would
  // be incomplete. Keep the typed counters for legacy readers.
  if (agg.undated_runs > 0) {
    for (const key of ['today', 'week', 'month']) {
      Object.assign(periods[key], {
        available: false, deltaTokens: null, deltaPercent: null, estimatedUsdDelta: null,
      });
    }
  }

  const kindRows = db.prepare(`
    ${timedCteSql}
    SELECT
      kind,
      COUNT(*) AS kind_runs,
      COUNT(*) FILTER (WHERE incomplete) AS kind_incomplete,
      SUM(raw_tokens) AS kind_raw_tok,
      SUM(compact_tokens) AS kind_cmp_tok,
      SUM(raw_bytes) AS kind_raw_bytes,
      SUM(compact_bytes) AS kind_cmp_bytes
    FROM timed
    WHERE at_utc IS NULL OR at_utc <= julianday($cutoff)
    GROUP BY kind
    ORDER BY kind ASC
  `).all({ $cutoff: asOfUtc });

  const byKind = {};
  for (const row of kindRows) {
    const kindKey = String(row.kind || 'ccr_run');
    byKind[kindKey] = finalizePeriod(row, 'kind', usdPer1MTokens);
  }

  const parsedLimit = (recentLimit === null || recentLimit === undefined || recentLimit === '')
    ? 5
    : Number(recentLimit);
  const limit = Number.isFinite(parsedLimit) ? Math.max(0, Math.min(25, Math.trunc(parsedLimit))) : 5;
  const recentRows = limit > 0
    ? db.prepare(`
        ${timedCteSql}
        SELECT id, kind, command, content_type, exit_code, raw_bytes, raw_tokens, compact_bytes, compact_tokens,
          strftime('%Y-%m-%dT%H:%M:%fZ', at_utc) AS created_at
        FROM timed
        WHERE at_utc IS NOT NULL AND at_utc <= julianday($cutoff)
        ORDER BY at_utc DESC, id DESC
        LIMIT $limit
      `).all({ $cutoff: asOfUtc, $limit: limit })
    : [];

  const recentRuns = recentRows.map((row) => {
    const rawTokens = row.raw_tokens;
    const compactTokens = row.compact_tokens;
    const hasExitCode = row.exit_code !== null
      && row.exit_code !== undefined
      && row.exit_code !== ''
      && Number.isFinite(Number(row.exit_code));
    const exitCode = hasExitCode ? Number(row.exit_code) : null;
    const exitState = exitCode === null ? 'unknown' : (exitCode === 0 ? 'ok' : 'failed');
    return {
      id: String(row.id || ''),
      kind: String(row.kind || 'ccr_run'),
      command: sanitizeLabel(row.command || ''),
      contentType: String(row.content_type || 'text'),
      exitCode,
      exitState,
      rawTokens,
      compactTokens,
      ...changeWithLegacySavings(rawTokens, compactTokens, usdPer1MTokens),
      createdAtUtc: row.created_at ? String(row.created_at) : null,
    };
  });

  return {
    sourceState: periods.allTime.available ? 'ready' : 'incomplete',
    storageMode: 'readonly',
    checkedAtUtc: asOfUtc,
    source: 'token-craft-ccr',
    ...periods.allTime,
    asOfUtc,
    periodStartsUtc: { today: todayIso, week: weekIso, month: monthIso },
    lastRunAtUtc: !agg.undated_runs && agg.last_run_at ? String(agg.last_run_at) : null,
    periods,
    byKind,
    recentRuns,
  };
}
