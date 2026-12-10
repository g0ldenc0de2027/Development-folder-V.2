import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileExists, probeCommandOnPath } from './probes.mjs';
import { hasNonEmptyCredentialValue } from './provider-utils.mjs';

function sanitizeCursorModelLabel(m, fallbackSpec) {
  if (m?.clientDisplayName && m.name === 'default') return 'Auto (Smart Router • Free)';
  const ctx = Number(m?.contextTokenLimit || fallbackSpec?.contextWindow || 0);
  const maxCtx = Number(m?.contextTokenLimitForMaxMode || fallbackSpec?.maxContextWindow || 0);
  if (m?.clientDisplayName) {
    if (ctx >= 1000000) return `${m.clientDisplayName} [1M]`;
    if (maxCtx > ctx && maxCtx >= 500000) return `${m.clientDisplayName} (${Math.round(ctx / 1000)}K–${maxCtx >= 1000000 ? '1M' : `${Math.round(maxCtx / 1000)}K`} Max)`;
    if (ctx > 0) return `${m.clientDisplayName} (${Math.round(ctx / 1000)}K)`;
    return m.clientDisplayName;
  }
  return fallbackSpec?.label || m?.name || '';
}

/**
 * Discovers Cursor IDE + Cursor Agent CLI (`agent`), live state.vscdb auth/models, and local MCP/CLI config.
 * @param {object} spec Provider specification entry from providers-catalog.json.
 * @param {object} options Optional sandbox overrides for isolated testing.
 * @returns {Promise<object>} Normalized Cursor adapter status and live model catalog.
 */
export async function discoverCursorCatalog(spec = {}, options = {}) {
  const {
    cursorHomeOverride = '',
    cursorAppDataOverride = '',
    cursorProgramsOverride = '',
    cursorAgentDirOverride = '',
    cursorBinOverride = '',
    cursorEnvOverride = null,
    cursorAuthOverride = null,
  } = options;

  const isolatedSandbox = Boolean(
    cursorHomeOverride
    || cursorAppDataOverride
    || cursorProgramsOverride
    || cursorAgentDirOverride
    || cursorBinOverride
    || cursorEnvOverride
    || cursorAuthOverride !== null
    || options.dshHomeOverride
    || options.grokHomeOverride
    || options.kimiHomeOverride
    || options.minimaxHomeOverride
    || options.kiroHomeOverride
    || options.zcodeHomeOverride
    || options.copilotHomeOverride
    || options.qoderHomeOverride
    || options.workbuddyHomeOverride
    || options.mimoAppDataOverride,
  );
  const envSource = cursorEnvOverride || (isolatedSandbox ? {} : process.env);
  const localAppData = envSource.LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = envSource.APPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

  const agentDir = cursorAgentDirOverride || (isolatedSandbox ? '' : path.join(localAppData, 'cursor-agent'));
  let agentCliInstalled = false;
  let agentCliPath = '';
  let agentCliVersion = '';
  if (cursorBinOverride) {
    agentCliInstalled = await fileExists(cursorBinOverride);
    if (agentCliInstalled) agentCliPath = cursorBinOverride;
  } else if (agentDir) {
    const candidate = path.join(agentDir, 'agent.cmd');
    if (await fileExists(candidate)) {
      agentCliInstalled = true;
      agentCliPath = candidate;
    }
  }
  if (!agentCliInstalled && !isolatedSandbox) {
    for (const cmd of ['agent', 'cursor-agent']) {
      const probed = await probeCommandOnPath(cmd);
      if (probed.found) {
        agentCliInstalled = true;
        agentCliPath = probed.resolved;
        break;
      }
    }
  }
  const versionsDir = agentDir
    ? path.join(agentDir, 'versions')
    : (agentCliPath ? path.join(path.dirname(agentCliPath), 'versions') : '');
  if (versionsDir) {
    try {
      const ents = await fs.readdir(versionsDir, { withFileTypes: true });
      const verDirs = ents
        .filter((e) => e.isDirectory() && e.name !== '.running')
        .map((e) => e.name)
        .sort()
        .reverse();
      if (verDirs.length > 0) agentCliVersion = verDirs[0];
    } catch {
      // Optional versions folder
    }
  }

  const programsDir = cursorProgramsOverride || (isolatedSandbox ? '' : path.join(localAppData, 'Programs', 'cursor'));
  const ideExe = programsDir ? path.join(programsDir, 'Cursor.exe') : '';
  const ideInstalled = ideExe ? await fileExists(ideExe) : false;
  let ideVersion = '';
  if (programsDir) {
    for (const rel of [path.join('resources', 'app', 'product.json'), path.join('resources', 'app', 'package.json')]) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(programsDir, rel), 'utf8'));
        if (meta?.version) {
          ideVersion = String(meta.version).trim();
          break;
        }
      } catch {
        // Optional IDE manifest
      }
    }
  }

  const cursorAppData = cursorAppDataOverride || (isolatedSandbox ? '' : path.join(appData, 'Cursor'));
  const cursorHome = cursorHomeOverride || (isolatedSandbox ? '' : path.join(os.homedir(), '.cursor'));

  let email = '';
  let membershipType = '';
  let hasIdeToken = false;
  let totalCatalogModels = 0;
  let liveDefaultModels = [];
  if (cursorAppData) {
    const stateDbPath = path.join(cursorAppData, 'User', 'globalStorage', 'state.vscdb');
    if (await fileExists(stateDbPath)) {
      let db;
      try {
        const sqliteMod = await import('node:sqlite');
        if (typeof sqliteMod?.DatabaseSync === 'function') {
          db = new sqliteMod.DatabaseSync(stateDbPath, { open: true, readOnly: true });
          const rows = db.prepare(`
          SELECT key, value FROM ItemTable
          WHERE key IN (
            'cursorAuth/cachedEmail',
            'cursorAuth/stripeMembershipType',
            'cursorAuth/accessToken',
            'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser'
          )
        `).all();
        for (const r of rows) {
          if (r.key === 'cursorAuth/cachedEmail') email = String(r.value || '').trim();
          else if (r.key === 'cursorAuth/stripeMembershipType') membershipType = String(r.value || '').trim();
          else if (r.key === 'cursorAuth/accessToken') hasIdeToken = hasNonEmptyCredentialValue(String(r.value || ''));
          else if (r.key.endsWith('applicationUser') && r.value) {
            try {
              const appObj = JSON.parse(String(r.value));
              const rawList = Array.isArray(appObj?.availableDefaultModels2) ? appObj.availableDefaultModels2 : [];
              totalCatalogModels = rawList.length;
              liveDefaultModels = rawList.filter((m) => m?.name && m.defaultOn);
            } catch {
              // Ignore malformed applicationUser blob
            }
          }
        }
        }
      } catch {
        // Ignore sqlite read/lock error gracefully
      } finally {
        try { db?.close(); } catch {}
      }
    }
  }

  let approvalMode = '';
  let mcpServerCount = 0;
  let cliAuthFilePresent = false;
  if (cursorHome) {
    try {
      const cliCfg = JSON.parse(await fs.readFile(path.join(cursorHome, 'cli-config.json'), 'utf8'));
      if (cliCfg?.approvalMode) approvalMode = String(cliCfg.approvalMode).trim();
    } catch {}
    try {
      const mcpCfg = JSON.parse(await fs.readFile(path.join(cursorHome, 'mcp.json'), 'utf8'));
      if (mcpCfg?.mcpServers && typeof mcpCfg.mcpServers === 'object') {
        mcpServerCount = Object.keys(mcpCfg.mcpServers).length;
      }
    } catch {}
    for (const authFile of [path.join(cursorHome, 'auth.json'), !isolatedSandbox ? path.join(os.homedir(), '.config', 'cursor', 'auth.json') : '']) {
      if (!authFile) continue;
      try {
        const authJson = JSON.parse(await fs.readFile(authFile, 'utf8'));
        if (hasNonEmptyCredentialValue(authJson?.accessToken || authJson?.token || authJson?.apiKey)) {
          cliAuthFilePresent = true;
          break;
        }
      } catch {}
    }
  }

  const rawApiKey = String(envSource.CURSOR_API_KEY || envSource.CURSOR_AUTH_TOKEN || '').trim();
  const hasApiKeyEnv = hasNonEmptyCredentialValue(rawApiKey);
  let cliLoggedIn = Boolean(cliAuthFilePresent || hasApiKeyEnv);
  if (cursorAuthOverride && typeof cursorAuthOverride === 'object') {
    if (cursorAuthOverride.cliLoggedIn !== undefined) cliLoggedIn = Boolean(cursorAuthOverride.cliLoggedIn);
    if (cursorAuthOverride.hasIdeToken !== undefined) hasIdeToken = Boolean(cursorAuthOverride.hasIdeToken);
    if (cursorAuthOverride.email !== undefined) email = String(cursorAuthOverride.email || '');
    if (cursorAuthOverride.membershipType !== undefined) membershipType = String(cursorAuthOverride.membershipType || '');
  }

  const installed = Boolean(agentCliInstalled || ideInstalled);
  let authStatus = 'NOT_INSTALLED';
  let authReady = false;
  if (agentCliInstalled && cliLoggedIn) {
    authStatus = 'READY_CLI';
    authReady = true;
  } else if (hasApiKeyEnv) {
    authStatus = 'READY_API';
    authReady = true;
  } else if (ideInstalled && hasIdeToken) {
    authStatus = 'READY_IDE_DESKTOP';
    authReady = true;
  } else if (installed) {
    authStatus = 'NEEDS_LOGIN';
    authReady = false;
  }

  let cliVersion = 'not_on_path';
  if (ideInstalled && agentCliInstalled) {
    cliVersion = `Cursor ${ideVersion || 'IDE'} + agent ${agentCliVersion || 'CLI'}`.trim();
  } else if (ideInstalled) {
    cliVersion = `Cursor ${ideVersion || 'IDE'}`.trim();
  } else if (agentCliInstalled) {
    cliVersion = `agent ${agentCliVersion || 'CLI'}`.trim();
  }

  const specModels = Array.isArray(spec.models) ? spec.models : [];
  const specById = new Map(specModels.map((m) => [m.id, m]));
  let models;
  if (liveDefaultModels.length > 0) {
    models = liveDefaultModels.map((m) => {
      const fb = specById.get(m.name);
      return {
        id: m.name,
        label: sanitizeCursorModelLabel(m, fb),
        isFree: m.name === 'default' || Boolean(fb?.isFree),
        contextWindow: Number(m.contextTokenLimit || fb?.contextWindow || 200000),
        maxContextWindow: Number(m.contextTokenLimitForMaxMode || fb?.maxContextWindow || m.contextTokenLimit || 200000),
        supportsImages: m.supportsImages !== undefined ? Boolean(m.supportsImages) : Boolean(fb?.supportsImages),
        visible: true,
        isDefault: m.name === 'default',
      };
    });
  } else {
    models = specModels.length > 0
      ? specModels
      : [
        { id: 'default', label: 'Auto (Smart Router • Free)', isFree: true, contextWindow: 200000, supportsImages: true, visible: true },
        { id: 'composer-2.5', label: 'Composer 2.5 (Agent • 200K)', contextWindow: 200000, visible: true },
      ];
  }

  const freeTierLabel = membershipType && membershipType !== 'free'
    ? `Cursor ${membershipType.charAt(0).toUpperCase() + membershipType.slice(1)}`
    : (spec?.freeOffer?.tierLabel || 'Cursor Hobby (Free • Auto)');

  return {
    providerId: spec.id || 'cursor',
    group: spec.group || 'extended',
    builtIn: spec.group !== 'custom',
    category: spec.category || 'hybrid',
    executionMode: spec.executionMode || 'cli_headless',
    supportedChannels: Array.isArray(spec.supportedChannels) && spec.supportedChannels.length > 0
      ? spec.supportedChannels
      : ['CLI', 'IDE', 'API'],
    defaultChannel: spec.defaultChannel || 'IDE',
    leadWriteCapable: spec.leadWriteCapable !== undefined ? Boolean(spec.leadWriteCapable) : true,
    defaultMaxConcurrent: Number(spec.defaultMaxConcurrent) || 2,
    apiEnvHints: Array.isArray(spec.apiEnvHints) && spec.apiEnvHints.length > 0 ? spec.apiEnvHints : ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'],
    apiKeyDetected: hasApiKeyEnv,
    displayName: spec.displayName || 'Cursor',
    vendor: spec.vendor || 'cursor',
    installed,
    liveOnline: authReady,
    authReady,
    authStatus,
    cliVersion,
    detectedBinary: agentCliInstalled ? 'agent' : (ideInstalled ? 'Cursor.exe' : ''),
    source: liveDefaultModels.length > 0 ? 'cursor_state_vscdb_and_cli' : 'cursor_local_probe',
    defaultCommand: spec.defaultCommand || 'agent',
    defaultArgs: Array.isArray(spec.defaultArgs) && spec.defaultArgs.length > 0
      ? spec.defaultArgs
      : ['-p', '--output-format', 'json', '--trust', '--yolo'],
    modelFlag: spec.modelFlag || '--model',
    effortFlag: spec.effortFlag || '',
    supportsEffort: Boolean(spec.supportsEffort),
    supportedEfforts: Array.isArray(spec.supportedEfforts) ? spec.supportedEfforts : [],
    supportsFallbackModel: false,
    supportsProfile: false,
    freeOffer: spec?.freeOffer ? { ...spec.freeOffer, tierLabel: freeTierLabel } : null,
    quota: {
      planTier: freeTierLabel,
      email,
      totalCatalogModels,
    },
    cursorMeta: {
      ideVersion,
      ideInstalled,
      agentCliVersion,
      agentCliInstalled,
      agentCliPath,
      email,
      membershipType: membershipType || 'free',
      hasIdeToken,
      cliLoggedIn,
      totalCatalogModels,
      approvalMode,
      mcpServerCount,
    },
    models,
  };
}
