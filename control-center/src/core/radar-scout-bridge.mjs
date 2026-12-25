import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { evaluateCommercialVerdict, normalizeRadarThresholds } from './commercial-ideas-logic.mjs';
import { redactSecrets } from './redaction.mjs';

const execFileAsync = promisify(execFile);
const HTTP_HEALTH_TIMEOUT_MS = 2000;
const HTTP_API_TIMEOUT_MS = 8000;

function cleanChildEnv() {
  const env = { ...process.env };
  delete env.npm_config_python;
  delete env.RADAR_SESSION_TOKEN;
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_')) delete env[k];
  }
  env.NO_COLOR = '1';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

function isUncPath(rawPath) {
  const s = String(rawPath || '').trim();
  return /^\\\\/.test(s) || /^\/\//.test(s);
}

function isSymlinkChain(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fsSync.lstatSync(cur).isSymbolicLink()) return true;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function validateRadarCandidate(rawCandidate) {
  const trimmed = String(rawCandidate || '').trim();
  if (!trimmed) return { ok: false, errorCode: 'RADAR_CLI_NOT_FOUND', root: '' };
  if (isUncPath(trimmed)) return { ok: false, errorCode: 'RADAR_UNC_BLOCKED', root: '' };
  const resolved = path.resolve(trimmed);
  if (isUncPath(resolved)) return { ok: false, errorCode: 'RADAR_UNC_BLOCKED', root: '' };
  const cliFile = path.join(resolved, 'src', 'cli.mjs');
  if (isSymlinkChain(resolved) || isSymlinkChain(cliFile)) {
    return { ok: false, errorCode: 'RADAR_SYMLINK_BLOCKED', root: '' };
  }
  if (!fsSync.existsSync(cliFile)) {
    return { ok: false, errorCode: 'RADAR_CLI_NOT_FOUND', root: '' };
  }
  return { ok: true, errorCode: '', root: resolved, cliFile };
}

export function resolveRadarScoutRoot({ radarScoutPath = '', devFolderRoot = '' } = {}) {
  const explicit = String(radarScoutPath || '').trim();
  if (explicit) {
    return validateRadarCandidate(explicit);
  }
  const candidates = [
    String(process.env.DF_RADAR_SCOUT_ROOT || '').trim(),
    devFolderRoot ? path.resolve(devFolderRoot, '..', '4. OSINT and DEEP RESEARCH PARSER') : '',
  ].filter(Boolean);

  for (const cand of candidates) {
    const checked = validateRadarCandidate(cand);
    if (checked.ok) return checked;
    if (checked.errorCode === 'RADAR_SYMLINK_BLOCKED' || checked.errorCode === 'RADAR_UNC_BLOCKED') {
      return checked;
    }
  }
  return { ok: false, errorCode: 'RADAR_CLI_NOT_FOUND', root: '' };
}

export function resolveRadarToken(radarSettings = {}) {
  return String(radarSettings?.sessionToken || process.env.RADAR_SESSION_TOKEN || '').trim();
}

function redactJsonValue(val, depth = 0) {
  if (depth > 8) return null;
  if (typeof val === 'string') return redactSecrets(val);
  if (Array.isArray(val)) return val.map((item) => redactJsonValue(item, depth + 1));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = redactJsonValue(v, depth + 1);
    }
    return out;
  }
  return val;
}

export function extractJsonPayload(rawStdout) {
  const text = String(rawStdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const brace = text.search(/[{[]/);
    if (brace >= 0) {
      try {
        return JSON.parse(text.slice(brace));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function fetchWithTimeout(fetchFn, url, options = {}, timeoutMs = HTTP_API_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...options, redirect: 'manual', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function probeRadarLoopback({ port = 4799, token = '', httpFetch = null } = {}) {
  const safePort = Math.max(1024, Math.min(65535, Math.round(Number(port) || 4799)));
  const fetchFn = typeof httpFetch === 'function' ? httpFetch : globalThis.fetch;
  if (typeof fetchFn !== 'function') return { running: false, port: safePort, version: '', stats: null };
  try {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const res = await fetchWithTimeout(fetchFn, `http://127.0.0.1:${safePort}/api/health`, { method: 'GET', headers }, HTTP_HEALTH_TIMEOUT_MS);
    if (!res?.ok) return { running: false, port: safePort, version: '', stats: null };
    const data = await res.json();
    return {
      running: Boolean(data?.ok),
      port: safePort,
      version: redactSecrets(String(data?.version || '')).slice(0, 40),
      stats: data?.stats || null,
    };
  } catch {
    return { running: false, port: safePort, version: '', stats: null };
  }
}

export function parseRadarCliPayload(rawStdout) {
  const rawObj = extractJsonPayload(rawStdout);
  if (!rawObj || typeof rawObj !== 'object') {
    return {
      cards: [],
      radarCardId: '',
      competitorCount: 0,
      evidenceCount: 0,
      score: 0,
      scoreSource: 'none',
      wtpStage: 'W0',
      riskScore: 50,
      miniTzMarkdown: '',
      parseError: true,
    };
  }
  const obj = redactJsonValue(rawObj);
  const cards = Array.isArray(obj.cards) ? obj.cards : (Array.isArray(obj.opportunities) ? obj.opportunities : (Array.isArray(obj) ? obj : []));
  const compMatrix = Array.isArray(obj.competitorMatrix) ? obj.competitorMatrix : [];
  const topCard = cards[0] || {};
  const rawExplicitScore = obj.score ?? topCard.score ?? topCard.opportunityScore;
  const hasExplicitScore = rawExplicitScore !== null && rawExplicitScore !== undefined && rawExplicitScore !== '' && Number.isFinite(Number(rawExplicitScore));
  const evidenceCount = Math.max(
    cards.length,
    compMatrix.length,
    Number(obj.evidenceCount ?? obj.signalsCount ?? (Array.isArray(obj.signals) ? obj.signals.length : 0)) || 0,
  );
  const derivedScore = hasExplicitScore
    ? Math.max(0, Math.min(100, Math.round(Number(rawExplicitScore))))
    : Math.min(90, evidenceCount > 0 ? 48 + Math.min(32, evidenceCount * 6) : 0);
  const wtpStage = String(obj.wtpStage || topCard.wtpStage || (evidenceCount >= 3 ? 'W2' : (evidenceCount >= 1 ? 'W1' : 'W0'))).toUpperCase();
  const rawRisk = obj.riskScore ?? topCard.riskScore;
  const riskScore = rawRisk !== null && rawRisk !== undefined && rawRisk !== '' && Number.isFinite(Number(rawRisk))
    ? Math.max(0, Math.min(100, Math.round(Number(rawRisk))))
    : 50;
  const competitorCount = Math.max(compMatrix.length, Number(obj.competitorCount) || 0, Math.max(0, cards.length - 1));
  const miniTzMarkdown = redactSecrets(String(obj.miniTzMarkdown || obj.miniTz || topCard.miniTz || topCard.summary || '')).slice(0, 6000);
  return {
    cards: cards.slice(0, 10),
    radarCardId: String(topCard.id || ''),
    competitorCount,
    evidenceCount,
    score: derivedScore,
    scoreSource: hasExplicitScore ? 'explicit' : (evidenceCount > 0 ? 'derived' : 'none'),
    wtpStage,
    riskScore,
    miniTzMarkdown,
    parseError: false,
  };
}

export async function runRadarCliCommand(radarRoot, cliArgs = [], { timeoutMs = 45000, cliRunner = null } = {}) {
  if (typeof cliRunner === 'function') {
    return await cliRunner(radarRoot, cliArgs, { timeoutMs });
  }
  const cliFile = path.join(radarRoot, 'src', 'cli.mjs');
  try {
    const res = await execFileAsync(process.execPath, [cliFile, ...cliArgs.map(String)], {
      cwd: radarRoot,
      env: cleanChildEnv(),
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    return { ok: true, stdout: res.stdout || '', stderr: res.stderr || '' };
  } catch (err) {
    return { ok: false, stdout: String(err?.stdout || ''), stderr: redactSecrets(String(err?.stderr || err?.message || 'RADAR_CLI_FAILED')) };
  }
}

export async function getRadarBridgeStatus({ radarSettings = {}, roots = {}, httpFetch = null } = {}) {
  const port = Math.max(1024, Math.min(65535, Math.round(Number(radarSettings?.radarPort) || 4799)));
  const token = resolveRadarToken(radarSettings);
  const probe = await probeRadarLoopback({ port, token, httpFetch });
  const cli = resolveRadarScoutRoot({
    radarScoutPath: radarSettings?.radarScoutPath || '',
    devFolderRoot: roots?.devFolderRoot || '',
  });
  const liveReady = probe.running && Boolean(token);
  const mode = liveReady ? 'live_api' : (cli.ok ? 'headless_cli' : 'unavailable');
  const available = mode !== 'unavailable';
  return {
    ok: available,
    available,
    mode,
    port,
    liveApiRunning: probe.running,
    hasToken: Boolean(token),
    liveApiNeedsToken: probe.running && !token,
    cliAvailable: cli.ok,
    version: probe.version || '',
    stats: probe.stats || null,
    errorCode: !liveReady && !cli.ok ? cli.errorCode : '',
  };
}

export async function evaluateIdeaWithRadar({
  idea = {},
  radarSettings = {},
  roots = {},
  quick = false,
  httpFetch = null,
  cliRunner = null,
} = {}) {
  const port = Math.max(1024, Math.min(65535, Math.round(Number(radarSettings?.radarPort) || 4799)));
  const token = resolveRadarToken(radarSettings);
  const thresholds = normalizeRadarThresholds(radarSettings?.thresholds);
  const queryText = [idea.title, idea.targetAudience, idea.monetizationModel].filter(Boolean).join(' ').trim().slice(0, 200);
  if (!queryText) {
    return { ok: false, recoverable: true, code: 'IDEA_QUERY_EMPTY', guidance: 'Заполните заголовок идеи перед проверкой в Radar Scout Pro.' };
  }

  // 1. Hybrid path A: Live loopback HTTP API (127.0.0.1 only, strict redirect/timeout)
  const probe = await probeRadarLoopback({ port, token, httpFetch });
  if (probe.running && token) {
    const fetchFn = typeof httpFetch === 'function' ? httpFetch : globalThis.fetch;
    try {
      const url = `http://127.0.0.1:${port}/api/search?q=${encodeURIComponent(queryText)}`;
      const res = await fetchWithTimeout(fetchFn, url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } }, HTTP_API_TIMEOUT_MS);
      if (!res?.ok) {
        return {
          ok: false,
          recoverable: true,
          code: 'RADAR_API_ERROR',
          status: res?.status || 0,
          guidance: `Radar Scout Pro API ответил HTTP ${res?.status || 'error'}. Проверьте токен сессии или повторите позже.`,
        };
      }
      const json = await res.json();
      const parsed = parseRadarCliPayload(JSON.stringify(json));
      if (parsed.parseError) {
        return { ok: false, recoverable: true, code: 'RADAR_PARSE_ERROR', guidance: 'Radar Scout Pro API вернул некорректный JSON.' };
      }
      let miniTz = parsed.miniTzMarkdown;
      if (parsed.radarCardId && !miniTz) {
        const tzRes = await fetchWithTimeout(fetchFn, `http://127.0.0.1:${port}/api/opportunities/${encodeURIComponent(parsed.radarCardId)}/mini-tz`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: '{}',
        }, HTTP_API_TIMEOUT_MS);
        if (tzRes?.ok) {
          const tzJson = await tzRes.json();
          miniTz = redactSecrets(String(tzJson?.markdown || tzJson?.miniTz || '')).slice(0, 6000);
        }
      }
      const evaluated = evaluateCommercialVerdict({ radarResult: { ...parsed, miniTzMarkdown: miniTz }, thresholds, idea });
      return {
        ok: true,
        radarMode: 'live_api',
        radarCardId: parsed.radarCardId,
        miniTzMarkdown: miniTz,
        radarSummary: { query: queryText, cardCount: parsed.cards.length, scoreSource: parsed.scoreSource, reasons: evaluated.reasons, recommendedAction: evaluated.recommendedAction },
        ...evaluated,
      };
    } catch (err) {
      return {
        ok: false,
        recoverable: true,
        code: err?.name === 'AbortError' ? 'RADAR_API_TIMEOUT' : 'RADAR_API_ERROR',
        guidance: `Ошибка обращения к Radar Scout Pro API (: ${port}): ${redactSecrets(String(err?.message || 'timeout')).slice(0, 160)}`,
      };
    }
  }

  // 2. Hybrid path B: Headless CLI fallback (src/cli.mjs)
  const cli = resolveRadarScoutRoot({
    radarScoutPath: radarSettings?.radarScoutPath || '',
    devFolderRoot: roots?.devFolderRoot || '',
  });
  if (!cli.ok) {
    return {
      ok: false,
      recoverable: true,
      code: ['RADAR_SYMLINK_BLOCKED', 'RADAR_UNC_BLOCKED'].includes(cli.errorCode) ? cli.errorCode : 'RADAR_SCOUT_UNAVAILABLE',
      guidance: 'Radar Scout Pro не запущен и не найден на диске. Откройте Radar Scout Pro (:4799) или укажите путь DF_RADAR_SCOUT_ROOT.',
    };
  }
  const subCmd = quick ? 'search' : 'opportunity';
  const cliRes = await runRadarCliCommand(cli.root, [subCmd, '--query', queryText], { cliRunner });
  if (!cliRes?.ok) {
    return {
      ok: false,
      recoverable: true,
      code: 'RADAR_CLI_ERROR',
      guidance: `Ошибка headless Radar CLI: ${String(cliRes?.stderr || 'unknown').slice(0, 200)}`,
    };
  }
  const parsed = parseRadarCliPayload(cliRes.stdout);
  if (parsed.parseError) {
    return {
      ok: false,
      recoverable: true,
      code: 'RADAR_PARSE_ERROR',
      guidance: 'Headless Radar CLI вернул не-JSON ответ — вердикт не вычислен (честный отказ вместо догадок).',
    };
  }
  const evaluated = evaluateCommercialVerdict({ radarResult: parsed, thresholds, idea });
  return {
    ok: true,
    radarMode: 'headless_cli',
    radarCardId: parsed.radarCardId,
    miniTzMarkdown: parsed.miniTzMarkdown,
    radarSummary: { query: queryText, cardCount: parsed.cards.length, scoreSource: parsed.scoreSource, reasons: evaluated.reasons, recommendedAction: evaluated.recommendedAction },
    ...evaluated,
  };
}

export async function addIdeaToRadarWatchlist({ idea = {}, radarSettings = {}, roots = {}, cliRunner = null } = {}) {
  const cli = resolveRadarScoutRoot({
    radarScoutPath: radarSettings?.radarScoutPath || '',
    devFolderRoot: roots?.devFolderRoot || '',
  });
  if (!cli.ok) {
    return {
      ok: false,
      recoverable: true,
      code: ['RADAR_SYMLINK_BLOCKED', 'RADAR_UNC_BLOCKED'].includes(cli.errorCode) ? cli.errorCode : 'RADAR_SCOUT_UNAVAILABLE',
      guidance: 'Radar Scout Pro CLI не найден — невозможно создать Watchlist.',
    };
  }
  const queryText = [idea.title, idea.targetAudience].filter(Boolean).join(' ').trim().slice(0, 180);
  const name = String(idea.title || idea.id || 'Idea').slice(0, 80);
  const cliRes = await runRadarCliCommand(cli.root, ['watchlist', 'add', '--name', name, '--query', queryText], { cliRunner });
  if (!cliRes?.ok) {
    return { ok: false, recoverable: true, code: 'RADAR_WATCHLIST_FAILED', guidance: String(cliRes?.stderr || 'Ошибка добавления в Watchlist').slice(0, 200) };
  }
  const rawObj = extractJsonPayload(cliRes.stdout);
  const rawId = rawObj && typeof rawObj === 'object' ? (rawObj.id ?? rawObj.watchlist?.id) : '';
  const watchlistId = (typeof rawId === 'string' || typeof rawId === 'number') ? redactSecrets(String(rawId)).trim() : '';
  if (!watchlistId) {
    return {
      ok: false,
      recoverable: true,
      code: 'RADAR_WATCHLIST_FAILED',
      guidance: 'Radar Scout Pro CLI не вернул корректный ID Watchlist.',
    };
  }
  return { ok: true, watchlistId };
}
