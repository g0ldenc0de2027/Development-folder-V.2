import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeBackupSettings } from './backup-folder.mjs';
import { normalizeRadarThresholds } from './commercial-ideas-logic.mjs';
import { normalizeStoredProjectPlan } from './project-lifecycle.mjs';
import { normalizeRepoPath } from './redaction.mjs';
import { normalizeFleetAccountsList, normalizeProviderMetaMap } from './multi-account-telemetry.mjs';
import { createPricingService } from './pricing-service.mjs';
import { validateAdapterManifest } from './adapter-manifest.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(THIS_DIR, '..', '..');
const DEFAULT_CONTROL_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center');

const DEFAULT_CTRL03_PATHS = Object.freeze([
  'rules/',
  'scripts/quality-gate.ps1',
  '.githooks/',
  '.github/workflows/',
  'specification-system/tz_state.md',
  'tasks/INDEX.md',
  'docs/handoff.md',
  'CHANGELOG.md',
  'spec/СОСТОЯНИЕ.md',
]);

export const PRIMARY_PROVIDER_IDS = Object.freeze(['antigravity', 'codex', 'claude']);

export function clampInt(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function inferDefaultChannel(src = {}, fallback = {}) {
  if (['IDE', 'API', 'CLI'].includes(src.channel)) return src.channel;
  if (['IDE', 'API', 'CLI'].includes(fallback.channel)) return fallback.channel;
  const mode = src.executionMode || fallback.executionMode || '';
  if (mode === 'cli_headless') return 'CLI';
  return 'IDE';
}

const UNSAFE_AGENT_SHELL_RE = /[&|;><`$\r\n()]/;

function normalizeAgentEntry(src = {}, fallback = {}) {
  const channel = inferDefaultChannel(src, fallback);
  const rawCommand = typeof src.command === 'string' ? src.command.trim() : '';
  const safeCommand = rawCommand && rawCommand.length <= 256 && !UNSAFE_AGENT_SHELL_RE.test(rawCommand)
    ? rawCommand
    : (fallback.command || '');
  const rawArgs = Array.isArray(src.argsTemplate)
    ? src.argsTemplate.filter((a) => typeof a === 'string')
    : null;
  const safeArgs = rawArgs
    ? rawArgs.filter((a) => a.length <= 256 && !UNSAFE_AGENT_SHELL_RE.test(a))
    : (Array.isArray(fallback.argsTemplate) ? [...fallback.argsTemplate] : []);
  return {
    enabled: src.enabled === undefined ? Boolean(fallback.enabled) : Boolean(src.enabled),
    role: typeof src.role === 'string' && src.role ? src.role : (fallback.role || 'worker_and_reviewer'),
    channel,
    executionMode: typeof src.executionMode === 'string' && src.executionMode
      ? src.executionMode
      : (fallback.executionMode || (channel === 'CLI' ? 'cli_headless' : 'relay_workbench')),
    command: safeCommand,
    argsTemplate: safeArgs,
    modelFlag: typeof src.modelFlag === 'string' ? src.modelFlag.trim() : (fallback.modelFlag || ''),
    effortFlag: typeof src.effortFlag === 'string' ? src.effortFlag.trim() : (fallback.effortFlag || ''),
    model: typeof src.model === 'string' ? src.model.trim() : (fallback.model || ''),
    reasoningEffort: typeof src.reasoningEffort === 'string' ? src.reasoningEffort.trim() : (fallback.reasoningEffort || ''),
    fallbackModel: typeof src.fallbackModel === 'string' ? src.fallbackModel.trim() : (fallback.fallbackModel || ''),
    profile: typeof src.profile === 'string' ? src.profile.trim() : (fallback.profile || ''),
    leadWriteCapable: src.leadWriteCapable === undefined ? Boolean(fallback.leadWriteCapable) : Boolean(src.leadWriteCapable),
    apiConfigured: src.apiConfigured === undefined ? Boolean(fallback.apiConfigured) : Boolean(src.apiConfigured),
    maxConcurrent: clampInt(src.maxConcurrent, 1, 8, fallback.maxConcurrent || 1),
    timeoutMinutes: clampInt(src.timeoutMinutes, 5, 120, fallback.timeoutMinutes || 25),
    maxAttempts: clampInt(src.maxAttempts, 1, 5, fallback.maxAttempts || 2),
  };
}

export function normalizeCustomProvider(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!id) return null;
  const displayName = String(raw.displayName || id).trim();
  const vendor = String(raw.vendor || 'custom').trim().toLowerCase();
  const category = ['cli', 'ide', 'hybrid'].includes(raw.category) ? raw.category : 'hybrid';
  const executionMode = ['cli_headless', 'relay_workbench'].includes(raw.executionMode)
    ? raw.executionMode
    : 'relay_workbench';
  const UNSAFE_SHELL_RE = /[&|;><`$\r\n()]/;
  const defaultCommand = typeof raw.command === 'string' ? raw.command.trim() : id;
  if (!defaultCommand || defaultCommand.length > 256 || UNSAFE_SHELL_RE.test(defaultCommand)) {
    return null;
  }
  const rawArgs = Array.isArray(raw.argsTemplate) ? raw.argsTemplate.map((a) => String(a)) : [];
  for (const arg of rawArgs) {
    if (arg.length > 256 || UNSAFE_SHELL_RE.test(arg)) {
      return null;
    }
  }
  const models = Array.isArray(raw.models)
    ? raw.models
        .map((m) => (typeof m === 'string' ? m.trim() : String(m?.id || m?.label || '').trim()))
        .filter(Boolean)
        .map((slug) => ({ id: slug, label: slug, visible: true }))
    : [];
  const supportedEfforts = Array.isArray(raw.supportedEfforts)
    ? raw.supportedEfforts.map((e) => String(e).trim()).filter(Boolean)
    : [];

  const candidateTransport = typeof raw.transport === 'string' && raw.transport.trim()
    ? raw.transport.trim().toLowerCase()
    : (executionMode === 'cli_headless' ? 'cli-json' : 'ide-relay');
  const manifestCheck = validateAdapterManifest({
    id,
    displayName,
    transport: candidateTransport,
    tos: raw.tos,
    secretRef: raw.secretRef,
    ...(raw.eventMap !== undefined ? { eventMap: raw.eventMap } : {}),
    deprecated: Boolean(raw.deprecated),
    replacedBy: raw.replacedBy || '',
    sunsetUtc: raw.sunsetUtc || '',
  });
  if (!manifestCheck.ok) {
    return null;
  }

  return {
    id,
    group: 'custom',
    displayName,
    vendor,
    category,
    executionMode,
    transport: manifestCheck.normalized.transport,
    ...(raw.tos && typeof raw.tos === 'object' ? { tos: manifestCheck.normalized.tos } : {}),
    ...(manifestCheck.normalized.secretRef.length ? { secretRef: manifestCheck.normalized.secretRef } : {}),
    ...(Object.keys(manifestCheck.normalized.eventMap).length ? { eventMap: manifestCheck.normalized.eventMap } : {}),
    ...(raw.deprecated ? {
      deprecated: true,
      replacedBy: manifestCheck.normalized.deprecation.replacedBy,
      ...(manifestCheck.normalized.deprecation.sunsetUtc ? { sunsetUtc: manifestCheck.normalized.deprecation.sunsetUtc } : {}),
    } : {}),
    binaryHints: Array.isArray(raw.binaryHints)
      ? raw.binaryHints.map((b) => String(b).trim()).filter((b) => Boolean(b) && b.length <= 256 && !UNSAFE_SHELL_RE.test(b))
      : [defaultCommand],
    defaultCommand,
    defaultArgs: rawArgs,
    modelFlag: typeof raw.modelFlag === 'string' ? raw.modelFlag.trim() : '--model',
    effortFlag: typeof raw.effortFlag === 'string' ? raw.effortFlag.trim() : '',
    supportsEffort: supportedEfforts.length > 0,
    supportedEfforts,
    models: models.length > 0 ? models : [{ id: 'default', label: `${displayName} Default`, visible: true }],
  };
}

const ALLOWED_EXTENSION_ROOT_SUBCOMMANDS = new Set([
  'version',
  'doctor',
  'task',
  'kb',
  'gate',
  'spec',
  'pr',
  'deps',
  'profile',
  'handover',
  'backup',
  'help',
  'template',
  'orch',
]);

function isExtensionCtrl03Safe(subcommand = []) {
  const lower = subcommand.map((s) => String(s || '').toLowerCase());
  const cmd = lower[0] || '';
  const sub = lower[1] || '';
  const hasDryRun = lower.includes('-dryrun');

  if (cmd === 'version' || cmd === 'help' || cmd === 'doctor') return true;
  if (cmd === 'profile') return sub === 'list' || sub === 'catalog';
  if (cmd === 'deps') return sub === 'audit' || sub === 'sbom';
  if (cmd === 'spec') return sub === 'lint' || sub === 'converge' || sub === 'context-pack';
  if (cmd === 'pr') return sub === 'status' || sub === 'safeguards' || sub === 'check';
  if (cmd === 'kb') {
    return ['search', 'query', 'recall', 'status', 'doctor', 'context', 'capabilities', 'list', 'show', 'validate', 'graph', 'reflect'].includes(sub);
  }
  if (cmd === 'task') {
    if (['list', 'audit', 'check', 'packet', 'scope'].includes(sub)) return true;
    if (sub === 'gc') return hasDryRun;
    return false;
  }
  if (cmd === 'backup') return sub === 'verify' || sub === 'list' || hasDryRun;
  if (cmd === 'handover' || cmd === 'gate') return hasDryRun;
  if (cmd === 'template') {
    const sub2 = lower[2] || '';
    if (sub === 'diff' || sub === 'check-updates') return true;
    if (sub === 'inbox' && ['list', 'show', 'validate'].includes(sub2)) return true;
    return hasDryRun;
  }
  if (cmd === 'orch') {
    return ['status', 'events', 'verify-chain', 'stats', 'lease-info'].includes(sub);
  }
  return false;
}

export function normalizeCustomExtension(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!id) return null;
  const title = String(raw.title || id).trim();
  const category = String(raw.category || 'Custom').trim();
  const description = String(raw.description || '').trim();
  if (!Array.isArray(raw.subcommand) || raw.subcommand.length === 0) return null;

  const subcommand = [];
  for (const rawToken of raw.subcommand) {
    if (typeof rawToken !== 'string') return null;
    const token = rawToken.trim();
    if (!token || /[&|;><`$\r\n()]/.test(token) || /(^|[\\/])\.\.([\\/]|$)/.test(token)) {
      return null;
    }
    subcommand.push(token);
  }
  if (subcommand.length === 0 || !ALLOWED_EXTENSION_ROOT_SUBCOMMANDS.has(subcommand[0].toLowerCase())) {
    return null;
  }

  const parameters = Array.isArray(raw.parameters)
    ? raw.parameters
        .filter((p) => {
          if (!p || typeof p !== 'object' || typeof p.name !== 'string' || typeof p.flag !== 'string') return false;
          const n = p.name.trim();
          const f = p.flag.trim();
          const defVal = String(p.default ?? '');
          return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(n) &&
            /^-[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(f) &&
            !/[&|;><`$\r\n()]/.test(defVal);
        })
        .map((p) => ({
          name: String(p.name).trim(),
          flag: String(p.flag).trim(),
          label: String(p.label || p.name).trim(),
          type: ['string', 'number', 'boolean'].includes(p.type) ? p.type : 'string',
          default: p.default ?? '',
        }))
    : [];
  return {
    id,
    title,
    category,
    description,
    runner: 'df_cli',
    subcommand,
    acceptsTargetProject: Boolean(raw.acceptsTargetProject),
    parameters,
    ctrl03Safe: isExtensionCtrl03Safe(subcommand),
    custom: true,
  };
}

function createDefaultControlConfig() {
  return {
    schemaVersion: 3,
    revision: 0,
    updatedAtUtc: new Date().toISOString(),
    queuePaused: false,
    crossVendorRequired: true,
    enableFailover: true,
    failoverOrder: ['codex', 'claude'],
    maxParallelWave: 3,
    defaultTimeoutMinutes: 25,
    defaultMaxAttempts: 2,
    ctrl03ProtectedPaths: [...DEFAULT_CTRL03_PATHS],
    customProviders: [],
    customModels: {},
    customPricing: {},
    customExtensions: [],
    fleetAccounts: [],
    providerMeta: {},
    limitAlertThresholds: { warnPct: 20, critPct: 10, subWarnDays: 7, subCritDays: 3 },
    activeWorkspacePath: '',
    recentWorkspaces: [],
    projectRepos: {},
    projectPlans: {},
    backupSettings: normalizeBackupSettings({}),
    radarIdeaSettings: { radarScoutPath: '', radarPort: 4799, thresholds: normalizeRadarThresholds({}) },
    designSystem: {
      enabled: true,
      theme: 'auto',
      density: 'comfortable',
      accentId: 'blue',
      previewRtl: false,
      advisorDecisions: {},
    },
    agents: {
      antigravity: normalizeAgentEntry({}, {
        enabled: true,
        role: 'coordinator_and_reviewer',
        channel: 'IDE',
        executionMode: 'coordinator_native',
        leadWriteCapable: true,
        reasoningEffort: 'high',
        maxConcurrent: 3,
      }),
      codex: normalizeAgentEntry({}, {
        enabled: true,
        role: 'worker_and_reviewer',
        channel: 'CLI',
        executionMode: 'cli_headless',
        leadWriteCapable: true,
        reasoningEffort: 'high',
        maxConcurrent: 2,
      }),
      claude: normalizeAgentEntry({}, {
        enabled: false,
        role: 'worker_and_reviewer',
        channel: 'CLI',
        executionMode: 'cli_headless',
        command: 'claude',
        argsTemplate: ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--exclude-dynamic-system-prompt-sections', '--system-prompt-snapshot', 'on'],
        modelFlag: '--model',
        effortFlag: '--effort',
        leadWriteCapable: true,
        model: 'sonnet',
        reasoningEffort: 'high',
        fallbackModel: 'haiku',
        maxConcurrent: 2,
      }),
    },
  };
}

export function normalizeControlConfig(raw) {
  const base = createDefaultControlConfig();
  if (!raw || typeof raw !== 'object') return base;
  const customModels = {};
  if (raw.customModels && typeof raw.customModels === 'object') {
    for (const [pid, arr] of Object.entries(raw.customModels)) {
      if (!Array.isArray(arr)) continue;
      const clean = [...new Set(arr.map((x) => String(x || '').trim()).filter(Boolean))];
      if (clean.length > 0) customModels[pid] = clean;
    }
  }
  const customProviders = [];
  const seenCustom = new Set();
  if (Array.isArray(raw.customProviders)) {
    for (const cp of raw.customProviders) {
      const norm = normalizeCustomProvider(cp);
      if (norm && !seenCustom.has(norm.id)) {
        seenCustom.add(norm.id);
        customProviders.push(norm);
      }
    }
  }

  const customPricing = {};
  if (raw.customPricing && typeof raw.customPricing === 'object') {
    for (const [mKey, val] of Object.entries(raw.customPricing)) {
      if (!mKey || !val || typeof val !== 'object') continue;
      const inp = Number(val.inputPer1M);
      const cached = Number(val.cachedInputPer1M);
      const out = Number(val.outputPer1M);
      customPricing[String(mKey).trim()] = {
        inputPer1M: Number.isFinite(inp) && inp >= 0 ? inp : 0,
        cachedInputPer1M: Number.isFinite(cached) && cached >= 0 ? cached : 0,
        outputPer1M: Number.isFinite(out) && out >= 0 ? out : 0,
        billingMode: val.billingMode === 'api_payg' ? 'api_payg' : 'subscription_included',
      };
    }
  }

  const customExtensions = [];
  const seenExt = new Set();
  if (Array.isArray(raw.customExtensions)) {
    for (const ce of raw.customExtensions) {
      const norm = normalizeCustomExtension(ce);
      if (norm && !seenExt.has(norm.id)) {
        seenExt.add(norm.id);
        customExtensions.push(norm);
      }
    }
  }

  const merged = {
    ...base,
    schemaVersion: Math.max(3, Number(raw.schemaVersion) || 3),
    revision: clampInt(raw.revision, 0, Number.MAX_SAFE_INTEGER, base.revision),
    updatedAtUtc: typeof raw.updatedAtUtc === 'string' ? raw.updatedAtUtc : base.updatedAtUtc,
    queuePaused: Boolean(raw.queuePaused),
    crossVendorRequired: raw.crossVendorRequired === undefined ? base.crossVendorRequired : Boolean(raw.crossVendorRequired),
    enableFailover: raw.enableFailover === undefined ? base.enableFailover : Boolean(raw.enableFailover),
    failoverOrder: Array.isArray(raw.failoverOrder) && raw.failoverOrder.length > 0
      ? raw.failoverOrder.filter((id) => typeof id === 'string' && id.length > 0)
      : [...base.failoverOrder],
    maxParallelWave: clampInt(raw.maxParallelWave, 1, 32, base.maxParallelWave),
    defaultTimeoutMinutes: clampInt(raw.defaultTimeoutMinutes, 5, 120, base.defaultTimeoutMinutes),
    defaultMaxAttempts: clampInt(raw.defaultMaxAttempts, 1, 5, base.defaultMaxAttempts),
    ctrl03ProtectedPaths: [...DEFAULT_CTRL03_PATHS],
    customProviders,
    customModels,
    customPricing,
    customExtensions,
    fleetAccounts: normalizeFleetAccountsList(raw.fleetAccounts),
    providerMeta: normalizeProviderMetaMap(raw.providerMeta),
    limitAlertThresholds: (() => {
      const th = raw.limitAlertThresholds && typeof raw.limitAlertThresholds === 'object' ? raw.limitAlertThresholds : {};
      const warnPct = clampInt(th.warnPct, 5, 80, 20);
      const critPct = clampInt(th.critPct, 1, Math.min(50, warnPct - 1), Math.min(10, warnPct - 1));
      const subWarnDays = clampInt(th.subWarnDays, 1, 60, 7);
      const subCritDays = clampInt(th.subCritDays, 0, Math.min(30, subWarnDays - 1), Math.min(3, subWarnDays - 1));
      return { warnPct, critPct, subWarnDays, subCritDays };
    })(),
    activeWorkspacePath: typeof raw.activeWorkspacePath === 'string' ? raw.activeWorkspacePath.trim().slice(0, 1024) : '',
    recentWorkspaces: (() => {
      if (!Array.isArray(raw.recentWorkspaces)) return [];
      const seen = new Set();
      const out = [];
      for (const item of raw.recentWorkspaces) {
        const wsPath = typeof item?.path === 'string' ? item.path.trim().slice(0, 1024) : '';
        if (!wsPath) continue;
        const key = wsPath.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const mk = item?.markers && typeof item.markers === 'object' ? item.markers : {};
        out.push({
          path: wsPath,
          name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : path.basename(wsPath),
          markers: {
            hasGit: Boolean(mk.hasGit),
            hasTz: Boolean(mk.hasTz),
            hasDf: Boolean(mk.hasDf),
            hasPackageJson: Boolean(mk.hasPackageJson),
          },
          warnings: Array.isArray(item?.warnings) ? item.warnings.filter((w) => typeof w === 'string').slice(0, 8) : [],
          githubRepo: item?.githubRepo && typeof item.githubRepo === 'object' && typeof item.githubRepo.slug === 'string' && item.githubRepo.slug.trim()
            ? {
                slug: item.githubRepo.slug.trim().slice(0, 140),
                url: typeof item.githubRepo.url === 'string' ? item.githubRepo.url.trim().slice(0, 200) : '',
                webUrl: typeof item.githubRepo.webUrl === 'string' ? item.githubRepo.webUrl.trim().slice(0, 200) : '',
              }
            : null,
          openedAtUtc: typeof item?.openedAtUtc === 'string' ? item.openedAtUtc : '',
        });
        if (out.length >= 12) break;
      }
      return out;
    })(),
    projectRepos: (() => {
      const out = Object.create(null);
      if (raw.projectRepos && typeof raw.projectRepos === 'object' && !Array.isArray(raw.projectRepos)) {
        let count = 0;
        for (const [k, v] of Object.entries(raw.projectRepos)) {
          if (count >= 64) break;
          const cleanKey = String(k || '').trim().toLowerCase().slice(0, 1024);
          if (!cleanKey || ['__proto__', 'constructor', 'prototype'].includes(cleanKey)) continue;
          if (!v || typeof v !== 'object' || typeof v.slug !== 'string' || !v.slug.trim()) continue;
          out[cleanKey] = {
            slug: v.slug.trim().slice(0, 140),
            url: typeof v.url === 'string' ? v.url.trim().slice(0, 200) : '',
            webUrl: typeof v.webUrl === 'string' ? v.webUrl.trim().slice(0, 200) : '',
            updatedAtUtc: typeof v.updatedAtUtc === 'string' ? v.updatedAtUtc.slice(0, 40) : '',
          };
          count += 1;
        }
      }
      return { ...out };
    })(),
    projectPlans: (() => {
      const out = {};
      if (raw.projectPlans && typeof raw.projectPlans === 'object') {
        for (const [pid, planRaw] of Object.entries(raw.projectPlans)) {
          const cleanId = String(pid || '').trim();
          const norm = normalizeStoredProjectPlan(planRaw);
          if (cleanId && norm) out[cleanId] = norm;
        }
      }
      return out;
    })(),
    backupSettings: {
      ...normalizeBackupSettings(raw.backupSettings),
      ...(Array.isArray(raw.backupSettings?.sqlitePaths) && { sqlitePaths: raw.backupSettings.sqlitePaths.filter(p => typeof p === 'string') }),
      ...(typeof raw.backupSettings?.signingKeyPath === 'string' && { signingKeyPath: raw.backupSettings.signingKeyPath }),
      ...(raw.backupSettings?.requirePinnedKey === true && { requirePinnedKey: true }),
    },
    radarIdeaSettings: (() => {
      const rs = raw.radarIdeaSettings && typeof raw.radarIdeaSettings === 'object' ? raw.radarIdeaSettings : {};
      return {
        radarScoutPath: typeof rs.radarScoutPath === 'string' ? rs.radarScoutPath.trim().slice(0, 1024) : '',
        radarPort: clampInt(rs.radarPort, 1024, 65535, 4799),
        thresholds: normalizeRadarThresholds(rs.thresholds),
      };
    })(),
    designSystem: (() => {
      const ds = raw.designSystem && typeof raw.designSystem === 'object' ? raw.designSystem : {};
      const theme = ['auto', 'light', 'dark', 'high-contrast'].includes(ds.theme) ? ds.theme : 'auto';
      const density = ['compact', 'comfortable', 'spacious'].includes(ds.density) ? ds.density : 'comfortable';
      const accentId = ['blue', 'indigo', 'purple', 'pink', 'red', 'orange', 'amber', 'green', 'teal'].includes(ds.accentId) ? ds.accentId : 'blue';
      const advisorDecisions = {};
      if (ds.advisorDecisions && typeof ds.advisorDecisions === 'object' && !Array.isArray(ds.advisorDecisions)) {
        for (const [k, v] of Object.entries(ds.advisorDecisions).slice(0, 64)) {
          if (/^[a-z0-9._-]{2,64}$/i.test(k) && ['accepted', 'deferred', 'dismissed'].includes(v)) {
            advisorDecisions[k] = v;
          }
        }
      }
      return {
        enabled: ds.enabled === undefined ? true : Boolean(ds.enabled),
        theme,
        density,
        accentId,
        previewRtl: Boolean(ds.previewRtl),
        advisorDecisions,
      };
    })(),
    agents: { ...base.agents },
  };
  if (raw.agents && typeof raw.agents === 'object') {
    for (const [id, src] of Object.entries(raw.agents)) {
      if (!src || typeof src !== 'object') continue;
      merged.agents[id] = normalizeAgentEntry(src, merged.agents[id] || {});
    }
  }
  return merged;
}

export function isCtrl03ProtectedPath(repoPath, protectedList = DEFAULT_CTRL03_PATHS) {
  const raw = String(repoPath ?? '').replace(/\\/g, '/').trim();
  if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    return true;
  }
  const norm = normalizeRepoPath(raw).toLowerCase();
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('../')) {
    return true;
  }
  for (const rawProt of protectedList) {
    const prot = normalizeRepoPath(rawProt).toLowerCase();
    if (!prot) continue;
    if (prot.endsWith('/')) {
      if (norm.startsWith(prot) || norm === prot.slice(0, -1)) return true;
    } else if (norm === prot) {
      return true;
    }
  }
  return false;
}

export async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  try {
    const tempFile = await fs.open(tmpPath, 'w');
    let writeError;
    try {
      await tempFile.writeFile(serialized, 'utf8');
      // Flush file data before replacement; this does not sync the directory entry.
      await tempFile.sync();
    } catch (error) {
      writeError = error;
      throw error;
    } finally {
      await tempFile.close().catch((closeError) => {
        if (!writeError) throw closeError;
        throw new AggregateError([writeError, closeError], writeError.message, { cause: writeError });
      });
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
        break;
      } catch (err) {
        const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
        if (!retryable || attempt === 3) throw err;
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
      }
    }
  } finally {
    if (fsSync.existsSync(tmpPath)) {
      try {
        await fs.unlink(tmpPath);
      } catch {}
    }
  }
}

export async function readJsonStrict(filePath, missingFallback = null) {
  let raw = '';
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return missingFallback;
    throw new Error(`CONFIG_READ_ERROR:${err?.message || 'IO_FAILURE'}`);
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`CONFIG_CORRUPT:${err?.message || 'INVALID_JSON'}`);
  }
}

async function readJsonLinesTail(filePath, limit = 150) {
  const maxLines = Math.max(1, Math.min(2000, Number(limit) || 150));
  const MAX_TAIL_BYTES = 64 * 1024;
  let fh = null;
  try {
    fh = await fs.open(filePath, 'r');
    const st = await fh.stat();
    if (st.size <= 0) return [];
    const readSize = Math.min(st.size, MAX_TAIL_BYTES);
    const startOffset = Math.max(0, st.size - readSize);
    const buf = Buffer.allocUnsafe(readSize);
    const { bytesRead } = await fh.read(buf, 0, readSize, startOffset);
    let raw = buf.subarray(0, bytesRead).toString('utf8');
    if (startOffset > 0) {
      const firstNl = raw.indexOf('\n');
      raw = firstNl >= 0 ? raw.slice(firstNl + 1) : '';
    }
    const lines = raw.replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim().length > 0);
    const slice = lines.slice(Math.max(0, lines.length - maxLines));
    const parsed = [];
    for (const line of slice) {
      try {
        parsed.push(JSON.parse(line));
      } catch {}
    }
    return parsed;
  } catch {
    return [];
  } finally {
    try { await fh?.close(); } catch {}
  }
}

async function appendJsonLine(filePath, entry) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

import {
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
} from './shared-kb-vault.mjs';

export async function resolveWorkspaceRoots({ pluginRoot = PLUGIN_ROOT, dataDir = '' } = {}) {
  const explicitDataDir = String(dataDir || '').trim();
  const envDataDir = String(process.env.DF_CONTROL_DATA_DIR || process.env.PLUGIN_DATA || '').trim();
  const resolvedDataDir = path.resolve(explicitDataDir || envDataDir || DEFAULT_CONTROL_DATA_DIR);
  const runtimeParsed = await readJsonSafe(path.join(pluginRoot, 'runtime-roots.json'), null);
  const workspaceParsed = await readJsonSafe(path.join(resolvedDataDir, 'workspace-roots.json'), null);
  const rt = runtimeParsed && typeof runtimeParsed === 'object' ? runtimeParsed : {};
  const ws = workspaceParsed && typeof workspaceParsed === 'object' ? workspaceParsed : {};
  // Merge per-key so a workspace-roots.json containing only kbRoot does not shadow updated runtime-roots.json paths,
  // while an explicit empty string kbRoot:'' in workspace-roots.json still disconnects Shared KB intentionally.
  const fileRoots = {
    ...rt,
    ...ws,
    hubRoot: ws.hubRoot || rt.hubRoot || '',
    v2Root: ws.v2Root || rt.v2Root || '',
    devFolderRoot: ws.devFolderRoot || rt.devFolderRoot || '',
    kbRoot: Object.hasOwn(ws, 'kbRoot') ? String(ws.kbRoot || '') : String(rt.kbRoot || ''),
  };

  const hubRoot = String(process.env.DF_CONTROL_HUB_ROOT || '').trim() || fileRoots.hubRoot || '';
  const v2Root = String(process.env.DF_CONTROL_V2_ROOT || '').trim() || fileRoots.v2Root || '';
  const envKbRoot = String(process.env.DF_CONTROL_KB_ROOT || '').trim();
  const hasExplicitEnv = Boolean(envKbRoot);
  const explicitKbRoot = hasExplicitEnv ? envKbRoot : (fileRoots.kbRoot || '');
  let kbRoot = '';
  let kbStatus = 'unavailable';
  let kbVaultStatus = 'disconnected';
  let kbUnavailableReason = '';
  let kbVault = null;
  const devFolderRoot = process.env.DF_CONTROL_DEV_ROOT || fileRoots.devFolderRoot || '';
  const rawBackupsDir = String(process.env.DF_BACKUPS_DIR || fileRoots.backupsDir || '').trim();
  const sharedKbAnchor = fileRoots.sharedKbAnchor && typeof fileRoots.sharedKbAnchor === 'object'
    ? fileRoots.sharedKbAnchor
    : null;
  const recentSharedKbs = Array.isArray(fileRoots.recentSharedKbs) ? fileRoots.recentSharedKbs : [];
  const expectedProjectId = hasExplicitEnv ? '' : String(sharedKbAnchor?.expectedProjectId || '').trim();

  // FR-009: When kbRoot is explicitly configured and missing/invalid, fail explicitly instead of silently substituting another repo
  if (explicitKbRoot) {
    const inspected = inspectSharedKbVault(explicitKbRoot, { expectedProjectId, devFolderRoot });
    if (inspected.ok) {
      kbRoot = inspected.path;
      kbStatus = 'connected';
      kbVaultStatus = 'connected';
      kbVault = inspected.vault;
    } else if (inspected.status === 'disconnected') {
      kbRoot = '';
      kbStatus = 'unavailable';
      kbVaultStatus = 'disconnected';
      kbUnavailableReason = 'CONFIGURED_KB_ROOT_MISSING';
    } else if (fsSync.existsSync(explicitKbRoot)) {
      // Preserve directory-based legacy compatibility for non-vault tests while surfacing honest vault status for the Shared KB Gate.
      kbRoot = path.resolve(explicitKbRoot);
      kbStatus = 'connected';
      kbVaultStatus = inspected.status;
      kbUnavailableReason = inspected.reason;
      kbVault = inspected.vault;
    }
  } else {
    kbVaultStatus = 'disconnected';
    kbUnavailableReason = 'KB_ROOT_NOT_CONFIGURED';
  }

  const kbCandidates = kbVaultStatus === 'connected'
    ? []
    : discoverCandidateSharedKbVaults({
      anchor: sharedKbAnchor,
      devFolderRoot,
      currentRoot: explicitKbRoot,
      recent: recentSharedKbs,
    });

  return {
    pluginRoot,
    dataDir: resolvedDataDir,
    hubRoot: hubRoot ? path.resolve(hubRoot) : '',
    v2Root: v2Root ? path.resolve(v2Root) : '',
    kbRoot: kbRoot ? path.resolve(kbRoot) : '',
    kbStatus,
    kbVaultStatus,
    kbUnavailableReason,
    kbVault,
    sharedKbAnchor,
    recentSharedKbs,
    kbCandidates,
    devFolderRoot: devFolderRoot ? path.resolve(devFolderRoot) : '',
    backupsDir: rawBackupsDir ? path.resolve(rawBackupsDir) : '',
    configured: Boolean(hubRoot && v2Root),
  };
}

export async function withFileLock(lockPath, fn, kind, timeoutMs = 4000) {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = performance.now() + timeoutMs;
  const staleLockMs = 30000;
  const isPidDead = (pid) => {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0 || n === process.pid) return false;
    try {
      process.kill(n, 0);
      return false;
    } catch (err) {
      return err?.code === 'ESRCH';
    }
  };
  let handle;
  while (!handle) {
    try {
      handle = await fs.open(lockPath, 'wx');
    } catch (err) {
      const exists = err?.code === 'EEXIST';
      const windowsSharingError = process.platform === 'win32' && err?.code === 'EPERM';
      if (!exists && !windowsSharingError) throw err;
      if (exists) {
        try {
          const [rawLock, lockStat] = await Promise.all([
            fs.readFile(lockPath, 'utf8'),
            fs.stat(lockPath),
          ]);
          let parsed = null;
          try { parsed = JSON.parse(rawLock); } catch {}
          const hasPid = Number.isInteger(Number(parsed?.pid)) && Number(parsed.pid) > 0;
          const deadHolder = hasPid ? isPidDead(parsed.pid) : false;
          const orphanWithoutPid = !hasPid && (Date.now() - lockStat.mtimeMs) > staleLockMs;
          if (deadHolder || orphanWithoutPid) {
            if (await fs.readFile(lockPath, 'utf8') === rawLock) await fs.unlink(lockPath).catch(() => {});
            continue;
          }
        } catch (probeErr) {
          if (probeErr?.code === 'ENOENT') continue;
        }
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        if (exists) throw new Error(`${kind}_LOCK_TIMEOUT`);
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 15 + Math.random() * 20)));
    }
  }

  const owner = JSON.stringify({ pid: process.pid, token: crypto.randomUUID(), atUtc: new Date().toISOString() });
  let operationSucceeded = false;
  let ownerWritten = false;
  try {
    await handle.writeFile(owner, 'utf8');
    ownerWritten = true;
    const result = await fn();
    operationSucceeded = true;
    return result;
  } finally {
    try {
      await handle.close();
      const current = await fs.readFile(lockPath, 'utf8');
      if (current === owner || (!ownerWritten && current.length === 0)) {
        await fs.unlink(lockPath);
      }
    } catch (err) {
      if (operationSucceeded && err?.code !== 'ENOENT') throw new Error(`${kind}_LOCK_RELEASE_FAILED`, { cause: err });
    }
  }
}

export class ControlConfigStore {
  constructor({ roots }) {
    this.roots = roots;
    this._pricingService = createPricingService({
      catalogPath: this.roots?.pluginRoot
        ? path.join(this.roots.pluginRoot, 'pricing-catalog.json')
        : '',
      cachePath: this.roots?.dataDir
        ? path.join(this.roots.dataDir, 'pricing-catalog.cache.json')
        : '',
    });
  }

  get hubRoot() {
    return this.roots.hubRoot;
  }

  get controlConfigPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'control-plane-config.json')
      : path.join(this.roots.dataDir, 'control-plane-config.json');
  }

  get scoreboardPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'agent-scoreboard.json')
      : path.join(this.roots.dataDir, 'agent-scoreboard.json');
  }

  get telemetryPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'agent-telemetry.jsonl')
      : path.join(this.roots.dataDir, 'agent-telemetry.jsonl');
  }

  get operatorAuditPath() {
    return this.hubRoot
      ? path.join(this.hubRoot, 'logs', 'operator-audit.jsonl')
      : path.join(this.roots.dataDir, 'operator-audit.jsonl');
  }

  get antigravityModelsCachePath() {
    return path.join(this.roots.pluginRoot, 'runtime-antigravity-models.json');
  }

  get antigravityModelsDataCachePath() {
    return this.roots.dataDir
      ? path.join(this.roots.dataDir, 'runtime-antigravity-models.json')
      : '';
  }

  get todoDbPath() {
    return path.join(this.roots.dataDir, 'todo-planner.sqlite');
  }

  async readCapabilities() {
    const capPath = path.join(this.roots.pluginRoot, 'capabilities.json');
    return (await readJsonSafe(capPath, { schemaVersion: 1, modules: [] }));
  }

  async readProvidersCatalog() {
    const catalogPath = path.join(this.roots.pluginRoot, 'providers-catalog.json');
    return (await readJsonSafe(catalogPath, { schemaVersion: 1, providers: [] }));
  }

  async readPricingCatalog() {
    const state = this._pricingService.getCatalog();
    if (state.hasCatalog) return state.catalog;
    const pricingPath = path.join(this.roots.pluginRoot, 'pricing-catalog.json');
    return (await readJsonSafe(pricingPath, { schemaVersion: 1, currency: 'USD', rates: {} }));
  }

  async refreshPricingCatalog(opts = {}) {
    return this._pricingService.refresh(opts);
  }

  async readRepoExtensions() {
    const candidates = [];
    if (this.roots.v2Root) {
      candidates.push(path.join(this.roots.v2Root, 'config', 'control-center', 'extensions.json'));
    }
    candidates.push(path.join(this.roots.pluginRoot, 'default-extensions.json'));
    for (const c of candidates) {
      const parsed = await readJsonSafe(c, null);
      if (parsed && Array.isArray(parsed.extensions)) {
        return parsed;
      }
    }
    return { schemaVersion: 1, extensions: [] };
  }

  async withConfigLock(fn, timeoutMs = 4000) {
    const lockPath = `${this.controlConfigPath}.lock`;
    return withFileLock(lockPath, fn, 'CONFIG', timeoutMs);
  }

  async readControlConfig() {
    const raw = await readJsonStrict(this.controlConfigPath, null);
    return normalizeControlConfig(raw);
  }

  async _writeControlConfigUnlocked(nextConfig, options = {}) {
    const expectedUpdatedAtUtc = options.expectedUpdatedAtUtc ?? nextConfig?._expectedUpdatedAtUtc;
    const expectedRevision = options.expectedRevision ?? nextConfig?._expectedRevision;
    const current = await readJsonStrict(this.controlConfigPath, null);
    if (current && typeof current === 'object') {
      if (expectedUpdatedAtUtc && current.updatedAtUtc && current.updatedAtUtc !== expectedUpdatedAtUtc) {
        throw new Error('CONFIG_CONFLICT:STALE_UPDATED_AT');
      }
      if (
        expectedRevision !== undefined &&
        expectedRevision !== null &&
        Number(current.revision || 0) !== Number(expectedRevision)
      ) {
        throw new Error('CONFIG_CONFLICT:STALE_REVISION');
      }
    }
    const cleanInput = { ...(nextConfig && typeof nextConfig === 'object' ? nextConfig : {}) };
    delete cleanInput._expectedUpdatedAtUtc;
    delete cleanInput._expectedRevision;
    const nextRevision = Number(current?.revision ?? cleanInput.revision ?? 0) + 1;
    const normalized = normalizeControlConfig({
      ...cleanInput,
      revision: nextRevision,
      updatedAtUtc: new Date().toISOString(),
    });
    await writeJsonAtomic(this.controlConfigPath, normalized);
    return normalized;
  }

  async writeControlConfig(nextConfig, options = {}) {
    return await this.withConfigLock(() => this._writeControlConfigUnlocked(nextConfig, options));
  }

  async mutateControlConfig(mutator, options = {}) {
    return await this.withConfigLock(async () => {
      const currentRaw = await readJsonStrict(this.controlConfigPath, null);
      const current = normalizeControlConfig(currentRaw);
      const updated = (await mutator(current)) || current;
      return await this._writeControlConfigUnlocked(updated, {
        ...options,
        expectedRevision: currentRaw ? current.revision : undefined,
      });
    });
  }

  async readScoreboard() {
    const fallback = {
      schemaVersion: 1,
      updatedAtUtc: new Date().toISOString(),
      calibrationMinRuns: 3,
      agents: [],
    };
    const sb = await readJsonSafe(this.scoreboardPath, fallback);
    if (!Array.isArray(sb.agents)) sb.agents = [];
    return sb;
  }

  async writeScoreboard(scoreboard) {
    scoreboard.updatedAtUtc = new Date().toISOString();
    await writeJsonAtomic(this.scoreboardPath, scoreboard);
    return scoreboard;
  }

  async readTelemetry(limit = 150) {
    return await readJsonLinesTail(this.telemetryPath, limit);
  }

  async readOperatorAudit(limit = 100) {
    return await readJsonLinesTail(this.operatorAuditPath, limit);
  }

  async appendOperatorAudit(action, target, summary) {
    const entry = {
      timestampUtc: new Date().toISOString(),
      action: String(action || ''),
      target: String(target || ''),
      summary: String(summary || ''),
    };
    await appendJsonLine(this.operatorAuditPath, entry);
    return entry;
  }
}
