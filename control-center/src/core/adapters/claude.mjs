import os from 'node:os';
import path from 'node:path';
import { readJsonSafe } from '../config-store.mjs';
import { execFileAsync, fileExists, runQuickVersion } from './probes.mjs';
import { hasNonEmptyCredentialValue, safeText } from './provider-utils.mjs';

const CLAUDE_AUTH_CACHE = new Map();
const CLAUDE_AUTH_CACHE_TTL_MS = 30_000;

const DEFAULT_CLAUDE_MODELS = [
  { id: '', label: 'Claude CLI Default (Account Setting)', tier: 'default', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'fable', label: 'fable (Alias — Latest Fable 5 • Flagship 1M)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-fable-5[1m]', label: 'Claude Fable 5 (1M Context)', tier: 'fable', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'opus', label: 'opus (Alias — Latest Opus)', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', tier: 'opus', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet', label: 'sonnet (Alias — Latest Sonnet)', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'sonnet[1m]', label: 'Sonnet 1M (Extended Context)', tier: 'sonnet', contextWindow: 1000000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', tier: 'sonnet', contextWindow: 200000, maxContextWindow: 1000000, supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], visible: true },
  { id: 'haiku', label: 'haiku (Alias — Fast Haiku)', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', tier: 'haiku', contextWindow: 200000, maxContextWindow: 200000, supportedEfforts: ['low', 'medium', 'high'], visible: true },
];

function resolveClaudeBinaryPaths() {
  const claudeHome = path.join(os.homedir(), '.claude');
  const localBin = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return { claudeHome, localBin };
}

function formatClaudePlanTier(rateLimitTier = '', subscriptionType = '') {
  const tier = String(rateLimitTier || '').toLowerCase();
  const sub = String(subscriptionType || '').toLowerCase();
  if (tier.includes('max_20x')) return 'Claude Max (20x)';
  if (tier.includes('max_5x')) return 'Claude Max (5x)';
  if (tier.includes('max') || sub.includes('max')) return 'Claude Max';
  if (tier.includes('pro') || sub.includes('pro')) return 'Claude Pro';
  if (tier.includes('team') || sub.includes('team')) return 'Claude Team';
  if (tier.includes('enterprise') || sub.includes('enterprise')) return 'Claude Enterprise';
  return 'Claude CLI';
}

export async function discoverClaudeCatalog({
  claudeHomeOverride = '',
  claudeBinOverride = '',
  claudeJsonOverride = '',
  claudeAuthOverride = null,
  claudeEnvOverride = null,
} = {}) {
  const isolatedSandbox = Boolean(
    claudeHomeOverride || claudeBinOverride || claudeJsonOverride || claudeAuthOverride || claudeEnvOverride,
  );
  const resolved = resolveClaudeBinaryPaths();
  const claudeHome = claudeHomeOverride || resolved.claudeHome;
  const candidateBin = claudeBinOverride || ((await fileExists(resolved.localBin)) ? resolved.localBin : 'claude');
  const envMap = claudeEnvOverride || (isolatedSandbox ? {} : process.env);

  const probe = await runQuickVersion(candidateBin, ['--version'], 3500);
  const installed = probe.ok;

  // Safe non-secret inspection of .credentials.json (validate real tokens + expiresAt instead of size > 20)
  const credsPath = path.join(claudeHome, '.credentials.json');
  const credsJson = await readJsonSafe(credsPath, null);
  const oauth = credsJson?.claudeAiOauth || credsJson?.oauth || credsJson || null;
  const hasAccessToken = hasNonEmptyCredentialValue(oauth?.accessToken);
  const hasRefreshToken = hasNonEmptyCredentialValue(oauth?.refreshToken);
  const expiresAt = Number(oauth?.expiresAt || 0);
  const credsValid = Boolean(
    hasRefreshToken || (hasAccessToken && (expiresAt === 0 || expiresAt > Date.now())),
  );

  // Read ~/.claude.json non-secret metadata & dynamic additionalModelOptionsCache
  const claudeJsonPath = claudeJsonOverride || (
    claudeHomeOverride
      ? path.join(path.dirname(claudeHomeOverride), '.claude.json')
      : path.join(os.homedir(), '.claude.json')
  );
  const claudeJson = await readJsonSafe(claudeJsonPath, null);
  const oauthAccount = claudeJson?.oauthAccount || null;

  const subscriptionType = safeText(
    claudeAuthOverride?.subscriptionType || oauth?.subscriptionType || oauthAccount?.organizationType,
  );
  const rateLimitTier = safeText(
    claudeAuthOverride?.rateLimitTier || oauth?.rateLimitTier || oauthAccount?.organizationRateLimitTier,
  );
  const displayName = safeText(oauthAccount?.displayName);
  const installMethod = safeText(claudeJson?.installMethod);

  // Authoritative `claude auth status` probe ONLY on live host (exits 1 when logged out, still writes JSON to stdout)
  let liveAuthStatus = null;
  if (claudeAuthOverride && typeof claudeAuthOverride === 'object') {
    liveAuthStatus = claudeAuthOverride;
  } else if (installed && !isolatedSandbox) {
    const cacheKey = `auth:${candidateBin}`;
    const cached = CLAUDE_AUTH_CACHE.get(cacheKey);
    if (cached && (Date.now() - cached.tsMs) < CLAUDE_AUTH_CACHE_TTL_MS) {
      liveAuthStatus = cached.data;
    } else {
      let stdoutText = '';
      try {
        const res = await execFileAsync(candidateBin, ['auth', 'status'], { timeout: 3000, windowsHide: true });
        stdoutText = res?.stdout || '';
      } catch (err) {
        stdoutText = err?.stdout || '';
      }
      if (stdoutText.trim().startsWith('{')) {
        try {
          liveAuthStatus = JSON.parse(stdoutText);
        } catch {}
      }
      CLAUDE_AUTH_CACHE.set(cacheKey, { tsMs: Date.now(), data: liveAuthStatus });
    }
  }

  const cliLoggedIn = liveAuthStatus && typeof liveAuthStatus.loggedIn === 'boolean'
    ? liveAuthStatus.loggedIn
    : credsValid;
  const authMethod = safeText(liveAuthStatus?.authMethod) || (credsValid ? 'oauth' : 'none');
  const apiKeyDetected = Boolean(envMap?.ANTHROPIC_API_KEY);
  const authReady = Boolean(installed && (cliLoggedIn || apiKeyDetected));
  const authStatus = !installed
    ? 'NOT_INSTALLED'
    : authReady
      ? 'READY_CLI'
      : 'AUTH_REQUIRED';

  const settings = await readJsonSafe(path.join(claudeHome, 'settings.json'), null);
  const configuredModel = typeof settings?.model === 'string' ? settings.model.trim() : '';

  const models = DEFAULT_CLAUDE_MODELS.map((m) => ({ ...m }));
  const extraCacheModels = Array.isArray(claudeJson?.additionalModelOptionsCache)
    ? claudeJson.additionalModelOptionsCache
    : [];
  for (const extra of extraCacheModels) {
    const id = safeText(extra?.value);
    if (!id || models.some((m) => m.id === id)) continue;
    const is1m = /\[1m\]/i.test(id);
    const labelText = safeText(extra?.label);
    const descText = safeText(extra?.description);
    models.splice(1, 0, {
      id,
      label: labelText ? `${labelText}${is1m ? ' (1M Context)' : ''}` : id,
      description: descText,
      tier: /fable/i.test(id) ? 'fable' : /opus/i.test(id) ? 'opus' : 'custom',
      contextWindow: is1m ? 1000000 : 200000,
      maxContextWindow: 1000000,
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      visible: true,
    });
  }
  if (configuredModel && !models.some((m) => m.id === configuredModel)) {
    models.splice(1, 0, {
      id: configuredModel,
      label: `${configuredModel} (Configured in settings.json)`,
      tier: 'configured',
      contextWindow: /\[1m\]/i.test(configuredModel) ? 1000000 : 200000,
      maxContextWindow: 1000000,
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      visible: true,
    });
  }

  const planTier = formatClaudePlanTier(rateLimitTier, subscriptionType);
  const quota = (subscriptionType || rateLimitTier)
    ? {
        planTier,
        isFreePlan: false,
        lowestQuotaPercent: null,
        resetTime: null,
        source: 'claude_oauth_metadata',
      }
    : null;

  return {
    providerId: 'claude',
    group: 'primary',
    builtIn: true,
    category: 'cli',
    executionMode: 'cli_headless',
    supportedChannels: ['CLI', 'API', 'IDE'],
    defaultChannel: 'CLI',
    leadWriteCapable: true,
    defaultMaxConcurrent: 2,
    apiEnvHints: ['ANTHROPIC_API_KEY'],
    apiKeyDetected,
    displayName: 'Anthropic Claude',
    vendor: 'anthropic',
    installed,
    liveOnline: authReady,
    authReady,
    authStatus,
    cliVersion: probe.versionText,
    detectedBinary: installed ? 'claude' : '',
    defaultCommand: installed ? candidateBin : 'claude',
    defaultArgs: ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--exclude-dynamic-system-prompt-sections', '--system-prompt-snapshot', 'on'],
    modelFlag: '--model',
    effortFlag: '--effort',
    source: installed ? 'claude_cli_live' : 'claude_cli_missing',
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    supportsFallbackModel: true,
    supportsProfile: false,
    quota,
    claudeMeta: {
      planTier,
      subscriptionType,
      rateLimitTier,
      organizationType: safeText(oauthAccount?.organizationType),
      displayName,
      authMethod,
      cliLoggedIn,
      credsValid,
      installMethod,
      cliPath: installed ? candidateBin : '',
    },
    models,
  };
}
