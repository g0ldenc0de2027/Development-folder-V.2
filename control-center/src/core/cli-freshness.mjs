import { safeFetch } from './platform-adapters.mjs';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './config-store.mjs';
import { writeCliFreshnessToArbiter } from './arbiter-bridge.mjs';

export const NPM_CLI_PACKAGES = Object.freeze({
  codex: '@openai/codex',
  claude: '@anthropic-ai/claude-code',
  'workbuddy-ai': '@tencent-ai/codebuddy-code',
  'xiaomi-mimo': '@mimo-ai/cli',
  qoder: '@qoder-ai/qodercli',
  'github-copilot': '@github/copilot',
  kimi: '@moonshot-ai/kimi-code',
  'minimax-code': '@minimax-ai/code',
  'deepseek-harness': '@deepseek-ai/dsh',
  antigravity: '@google/gemini-cli',
  opencode: 'opencode-ai',
});

export const DEFAULT_FRESHNESS_TTL_MS = 6 * 3600 * 1000;
const CACHE_FILENAME = 'cli-freshness-cache.json';

export function parseSemverFromText(text) {
  if (typeof text !== 'string') return null;
  const cliMatch = /\(CLI\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\)/i.exec(text);
  const match = cliMatch ?? /(?:\(CLI\s+|v?)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i.exec(text);
  return match?.[1] ?? null;
}

function comparePrerelease(aPre = '', bPre = '') {
  if (!aPre && !bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  const aParts = aPre.split('.');
  const bParts = bPre.split('.');
  const maxLen = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= aParts.length) return -1;
    if (i >= bParts.length) return 1;
    const ap = aParts[i];
    const bp = bParts[i];
    const aNum = /^\d+$/.test(ap);
    const bNum = /^\d+$/.test(bp);
    if (aNum && bNum) {
      const an = BigInt(ap);
      const bn = BigInt(bp);
      if (an !== bn) return an < bn ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ap !== bp) {
      return ap < bp ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(a, b) {
  const pattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/i;
  const left = typeof a === 'string' ? pattern.exec(a.trim()) : null;
  const right = typeof b === 'string' ? pattern.exec(b.trim()) : null;
  if (!left || !right) return null;

  for (let index = 1; index <= 3; index += 1) {
    const leftPart = BigInt(left[index]);
    const rightPart = BigInt(right[index]);
    if (leftPart < rightPart) return -1;
    if (leftPart > rightPart) return 1;
  }
  return comparePrerelease(left[4] || '', right[4] || '');
}

export async function checkSingleCliFreshness({
  providerId,
  installedVersionText,
  installed = true,
  npmPackage = Object.hasOwn(NPM_CLI_PACKAGES, providerId) ? NPM_CLI_PACKAGES[providerId] : '',
  fetchRegistry = null,
  timeoutMs = 4000,
  nowIso = new Date().toISOString(),
}) {
  const cliVersion = parseSemverFromText(installedVersionText);
  const result = {
    providerId,
    npmPackage,
    cliVersion,
    cliLatestVersion: null,
    lastCheckedUtc: nowIso,
  };
  if (!installed && !cliVersion) {
    return { ...result, freshnessStatus: 'NOT_INSTALLED' };
  }
  if (installed && !cliVersion) {
    return { ...result, freshnessStatus: 'CHECK_FAILED', reason: 'UNPARSEABLE_INSTALLED_VERSION' };
  }
  if (!npmPackage) {
    return { ...result, npmPackage: '', freshnessStatus: 'CHECK_FAILED', reason: 'NO_REGISTRY_MAPPING' };
  }

  let rawLatest;
  try {
    if (fetchRegistry) {
      const latest = await fetchRegistry(npmPackage);
      rawLatest = typeof latest === 'string' ? latest : latest?.version;
    } else {
      const response = await safeFetch(`https://registry.npmjs.org/${encodeURIComponent(npmPackage)}/latest`, {
        headers: { accept: 'application/json' },
        allowedHosts: ['registry.npmjs.org'],
        timeoutMs,
        maxResponseBytes: 512 * 1024,
        maxRetries: 0,
      });
      if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);
      rawLatest = JSON.parse(response.bodyText).version;
    }
  } catch (err) {
    return { ...result, freshnessStatus: 'CHECK_FAILED', reason: err?.message || 'FETCH_ERROR' };
  }

  const cliLatestVersion = parseSemverFromText(rawLatest);
  if (!cliLatestVersion) {
    return { ...result, cliLatestVersion: null, freshnessStatus: 'CHECK_FAILED', reason: 'UNPARSEABLE_LATEST_VERSION' };
  }
  const cmp = compareSemver(cliVersion, cliLatestVersion);
  if (cmp === null) {
    return { ...result, cliLatestVersion, freshnessStatus: 'CHECK_FAILED', reason: 'SEMVER_COMPARE_FAILED' };
  }
  return { ...result, cliLatestVersion, freshnessStatus: cmp < 0 ? 'UPDATE_AVAILABLE' : 'UP_TO_DATE' };
}

export async function readCachedCliFreshness(store) {
  if (!store?.roots?.dataDir) {
    return { checkedAtUtc: null, ttlMs: DEFAULT_FRESHNESS_TTL_MS, providers: {}, autoCheckDue: true };
  }
  const data = await readJsonSafe(path.join(store.roots.dataDir, CACHE_FILENAME), null);
  const checkedAtUtc = data?.checkedAtUtc ?? null;
  if (!data?.providers || typeof data.providers !== 'object' || Array.isArray(data.providers) ||
      (checkedAtUtc && (typeof checkedAtUtc !== 'string' || !Number.isFinite(Date.parse(checkedAtUtc))))) {
    return { checkedAtUtc: null, ttlMs: DEFAULT_FRESHNESS_TTL_MS, providers: {}, autoCheckDue: true };
  }
  const ttlMs = data.ttlMs || DEFAULT_FRESHNESS_TTL_MS;
  const autoCheckDue = !checkedAtUtc || (Date.now() - Date.parse(checkedAtUtc)) > ttlMs;
  return { ...data, checkedAtUtc, ttlMs, autoCheckDue };
}

export async function checkAllCliFreshness({
  adapters,
  store,
  v2Root = '',
  force = false,
  ttlMs = DEFAULT_FRESHNESS_TTL_MS,
  fetchRegistry = null,
  timeoutMs = 4000,
  dbPathOverride = '',
}) {
  if (!force) {
    const cached = await readCachedCliFreshness(store);
    if (!cached.autoCheckDue && Object.keys(cached.providers).length > 0) {
      if (cached.ledgerSynced === false) {
        try {
          const wr = await writeCliFreshnessToArbiter(v2Root, cached.providers, dbPathOverride);
          if (!wr?.error) {
            cached.ledgerSynced = true;
            if (store?.roots?.dataDir) {
              await writeJsonAtomic(path.join(store.roots.dataDir, CACHE_FILENAME), cached);
            }
          }
        } catch {}
      }
      return cached;
    }
  }

  const nowIso = new Date().toISOString();
  const eligible = Object.entries(adapters?.all || {}).filter(([providerId, adapter]) =>
    Object.hasOwn(NPM_CLI_PACKAGES, providerId) || parseSemverFromText(adapter?.cliVersion));
  const results = await Promise.all(eligible.map(([providerId, adapter]) => checkSingleCliFreshness({
    providerId,
    installedVersionText: adapter?.cliVersion,
    installed: Boolean(adapter?.installed),
    fetchRegistry,
    timeoutMs,
    nowIso,
  })));
  const providers = Object.fromEntries(results.map((result) => [result.providerId, result]));
  const summary = {
    totalChecked: results.length,
    upToDateCount: 0,
    updateAvailableCount: 0,
    notInstalledCount: 0,
    failedCount: 0,
  };
  const countKey = {
    UP_TO_DATE: 'upToDateCount',
    UPDATE_AVAILABLE: 'updateAvailableCount',
    NOT_INSTALLED: 'notInstalledCount',
    CHECK_FAILED: 'failedCount',
  };
  for (const { freshnessStatus } of results) summary[countKey[freshnessStatus]] += 1;

  let ledgerSynced = true;
  try {
    const wr = await writeCliFreshnessToArbiter(v2Root, providers, dbPathOverride);
    if (wr?.error) ledgerSynced = false;
  } catch {
    ledgerSynced = false;
  }
  const report = { checkedAtUtc: nowIso, ttlMs, providers, autoCheckDue: false, ledgerSynced, summary };
  if (store?.roots?.dataDir) {
    await writeJsonAtomic(path.join(store.roots.dataDir, CACHE_FILENAME), report);
  }
  return report;
}
