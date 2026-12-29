import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DESKTOP_KB_ACTIONS_ALL } from './kb-runtime.mjs';
import { DESKTOP_WORKSPACE_ACTIONS_FULL } from './workspace-runtime.mjs';

const STATUS_CACHE_TTL_MS = 10_000;
const FALLBACK_MINIMAL_TABS = Object.freeze([
  'fleet',
  'chat',
  'today',
  'todo',
  'projects',
  'create-project',
  'spec-studio',
  'improvements',
  'review',
]);

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function sanitizeErrorMessage(err) {
  return String(err?.message || err || 'ENGINE_TOOL_FAILED')
    .replace(/\b(?:sk|ghp|gho|github_pat)_[A-Za-z0-9_]{8,}\b/g, '[REDACTED]')
    .slice(0, 600);
}

function mapToolErrorStatus(msg) {
  if (/CONFIRMATION_REQUIRED|POLICY_DENIED|UNAUTHORIZED|FORBIDDEN/i.test(msg)) return 403;
  if (/INVALID_TOOL_ARGS|INVALID_|_REQUIRED\b/i.test(msg)) return 400;
  if (/NOT_FOUND/i.test(msg)) return 404;
  if (/CONFLICT/i.test(msg)) return 409;
  if (/UNAVAILABLE|NOT_CONFIGURED/i.test(msg)) return 501;
  return 500;
}

function readWorkspaceRootsObject(dataRoot, readBoundedJsonSync) {
  if (!dataRoot) return null;
  const wrPath = path.join(dataRoot, 'workspace-roots.json');
  try {
    if (!existsSync(wrPath)) return {};
    const parsed = readBoundedJsonSync(wrPath, 2 * 1024 * 1024);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function mirrorSharedKbBinding(sourceDataDir, targetDataDir, readBoundedJsonSync) {
  if (!sourceDataDir || !targetDataDir || path.resolve(sourceDataDir).toLowerCase() === path.resolve(targetDataDir).toLowerCase()) {
    return { ok: true, skipped: true };
  }
  try {
    const srcWr = readWorkspaceRootsObject(sourceDataDir, readBoundedJsonSync);
    const dstWr = readWorkspaceRootsObject(targetDataDir, readBoundedJsonSync);
    if (!srcWr || !dstWr) return { ok: false, warning: 'DESKTOP_WORKSPACE_ROOTS_SYNC_FAILED' };
    const merged = {
      ...dstWr,
      kbRoot: Object.hasOwn(srcWr, 'kbRoot') ? srcWr.kbRoot : dstWr.kbRoot,
      sharedKbAnchor: Object.hasOwn(srcWr, 'sharedKbAnchor') ? srcWr.sharedKbAnchor : dstWr.sharedKbAnchor,
      ...(Array.isArray(srcWr.recentSharedKbs) ? { recentSharedKbs: srcWr.recentSharedKbs } : {}),
      updatedAtUtc: new Date().toISOString(),
    };
    const targetPath = path.join(targetDataDir, 'workspace-roots.json');
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, targetPath);
    return { ok: true };
  } catch {
    return { ok: false, warning: 'DESKTOP_WORKSPACE_ROOTS_SYNC_FAILED' };
  }
}

async function disposeContext(ctx) {
  if (!ctx) return;
  await Promise.allSettled([
    ctx.supervisor?.emergencyStopAll?.(),
    ctx.projectViewer?.stop?.(),
  ]);
}

export function createDesktopFullEngineRuntime({
  dataRoot = '',
  allowLan = false,
  csrfToken = '',
  arbiterDbPath = '',
  kbRuntime,
  validateSafeLocalDir,
  validateSafeLocalFile,
  readBoundedJsonSync,
  readArbiterSummaryFromDisk,
} = {}) {
  let state = null;
  let activeKey = '';
  let initPromise = null;
  let initKey = '';
  let initGen = 0;
  let closing = false;
  let syncedRootsKey = '';
  let minimalTabs = FALLBACK_MINIMAL_TABS;
  const snapshots = new Map();
  const pending = new Map();

  function invalidateCache() {
    snapshots.clear();
    pending.clear();
  }

  function resolveCandidateConfig() {
    if (allowLan) return null;
    const kbRoots = kbRuntime.getRoots();
    if (!kbRoots?.v2Root || kbRoots.workspaceRootsCorrupt) return null;
    let ccRoot = '';
    let factoryPath = '';
    try {
      ccRoot = validateSafeLocalDir(path.join(kbRoots.v2Root, 'control-center'));
      if (!ccRoot) return null;
      factoryPath = validateSafeLocalFile(path.join(ccRoot, 'src', 'server', 'engine-factory.mjs'));
      const catalogOk = validateSafeLocalFile(path.join(ccRoot, 'providers-catalog.json'));
      if (!factoryPath || !catalogOk) return null;
    } catch {
      return null;
    }

    const wr = readWorkspaceRootsObject(dataRoot, readBoundedJsonSync) || {};
    let effectiveDataDir = dataRoot;
    if (typeof wr.sharedDataDir === 'string' && wr.sharedDataDir.trim()) {
      try {
        const safeShared = validateSafeLocalDir(path.resolve(wr.sharedDataDir.trim()));
        if (safeShared) effectiveDataDir = safeShared;
      } catch {
        effectiveDataDir = dataRoot;
      }
    }
    const sharedWr = path.resolve(effectiveDataDir).toLowerCase() !== path.resolve(dataRoot).toLowerCase()
      ? (readWorkspaceRootsObject(effectiveDataDir, readBoundedJsonSync) || {})
      : {};
    let hubRoot = '';
    for (const candHub of [process.env.DF_CONTROL_HUB_ROOT, wr.hubRoot, sharedWr.hubRoot]) {
      if (typeof candHub !== 'string' || !candHub.trim()) continue;
      try {
        const safeHub = validateSafeLocalDir(path.resolve(candHub.trim()));
        if (safeHub) {
          hubRoot = safeHub;
          break;
        }
      } catch {
        // Skip invalid hubRoot candidate.
      }
    }

    return {
      ccRoot,
      factoryPath,
      effectiveDataDir,
      hubRoot,
      kbRoots,
      key: `${ccRoot.toLowerCase()}|${effectiveDataDir.toLowerCase()}|${hubRoot.toLowerCase()}`,
    };
  }

  async function ensureReady() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (closing) return false;
      const cand = resolveCandidateConfig();
      if (!cand) {
        if (state) {
          const prev = state;
          state = null;
          activeKey = '';
          syncedRootsKey = '';
          invalidateCache();
          await disposeContext(prev.ctx);
        }
        return false;
      }
      if (state && activeKey === cand.key) {
        syncRoots(cand.kbRoots, cand.hubRoot);
        return true;
      }
      if (initPromise) {
        if (initKey === cand.key) return initPromise;
        await initPromise.catch(() => {});
        continue;
      }
      const myGen = ++initGen;
      const myKey = cand.key;
      initKey = myKey;
      const run = (async () => {
        try {
          const factoryUrl = pathToFileURL(cand.factoryPath).href;
          // Runtime variable URL keeps esbuild from statically bundling control-center modules.
          const mod = await import(factoryUrl);
          if (closing || myGen !== initGen) return false;
          if (typeof mod?.createControlCenterContext !== 'function') return false;
          if (Array.isArray(mod.CONTROL_CENTER_MINIMAL_TABS) && mod.CONTROL_CENTER_MINIMAL_TABS.length > 0) {
            minimalTabs = Object.freeze([...mod.CONTROL_CENTER_MINIMAL_TABS]);
          }
          const engineRoots = {
            pluginRoot: cand.ccRoot,
            dataDir: cand.effectiveDataDir,
            hubRoot: cand.hubRoot || '',
            v2Root: cand.kbRoots.v2Root,
            devFolderRoot: cand.kbRoots.devFolderRoot || '',
            kbRoot: cand.kbRoots.kbRoot || '',
            kbStatus: cand.kbRoots.kbStatus || 'unavailable',
            kbVaultStatus: cand.kbRoots.kbVaultStatus || 'disconnected',
            kbUnavailableReason: cand.kbRoots.kbUnavailableReason || '',
            kbVault: cand.kbRoots.kbVault || null,
            sharedKbAnchor: cand.kbRoots.sharedKbAnchor || null,
            recentSharedKbs: Array.isArray(cand.kbRoots.recentSharedKbs) ? cand.kbRoots.recentSharedKbs : [],
            kbCandidates: Array.isArray(cand.kbRoots.kbCandidates) ? cand.kbRoots.kbCandidates : [],
            configured: Boolean(cand.kbRoots.v2Root),
          };
          const ctx = mod.createControlCenterContext(engineRoots, { sessionToken: csrfToken });
          if (closing || myGen !== initGen) {
            await disposeContext(ctx);
            return false;
          }
          const prevState = state;
          state = {
            ctx,
            ccRoot: cand.ccRoot,
            effectiveDataDir: cand.effectiveDataDir,
          };
          activeKey = myKey;
          syncedRootsKey = `${engineRoots.v2Root}|${engineRoots.devFolderRoot}|${engineRoots.hubRoot}|${engineRoots.kbRoot}|${engineRoots.kbVaultStatus}`;
          invalidateCache();
          if (prevState?.ctx) {
            await disposeContext(prevState.ctx);
          }
          return true;
        } catch {
          return false;
        } finally {
          if (initPromise === run) {
            initPromise = null;
            initKey = '';
          }
        }
      })();
      initPromise = run;
      return run;
    }
    return false;
  }

  function syncRoots(kbRoots, hubRoot = undefined) {
    if (!state?.ctx?.roots || !kbRoots) return;
    const r = state.ctx.roots;
    if (kbRoots.v2Root) r.v2Root = kbRoots.v2Root;
    r.devFolderRoot = kbRoots.devFolderRoot || '';
    if (hubRoot !== undefined) r.hubRoot = hubRoot || '';
    if (state.effectiveDataDir === dataRoot) {
      r.kbRoot = kbRoots.kbRoot || '';
      r.kbStatus = kbRoots.kbStatus || 'unavailable';
      r.kbVaultStatus = kbRoots.kbVaultStatus || 'disconnected';
      r.kbUnavailableReason = kbRoots.kbUnavailableReason || '';
      r.kbVault = kbRoots.kbVault || null;
      r.sharedKbAnchor = kbRoots.sharedKbAnchor || null;
      r.recentSharedKbs = Array.isArray(kbRoots.recentSharedKbs) ? kbRoots.recentSharedKbs : [];
      r.kbCandidates = Array.isArray(kbRoots.kbCandidates) ? kbRoots.kbCandidates : [];
    }
    const nextRootsKey = `${r.v2Root || ''}|${r.devFolderRoot || ''}|${r.hubRoot || ''}|${r.kbRoot || ''}|${r.kbVaultStatus || ''}`;
    if (nextRootsKey !== syncedRootsKey) {
      syncedRootsKey = nextRootsKey;
      invalidateCache();
    }
  }

  async function getDashboard({ skipPrFetch = true, useCache = false, hasTokenWatch = false } = {}) {
    if (!state?.ctx) throw new Error('FULL_ENGINE_UNAVAILABLE');
    const kbRoots = kbRuntime.getRoots();
    syncRoots(kbRoots);

    const cacheKey = Boolean(skipPrFetch);
    const forceRefresh = !useCache;
    let rawDash = null;
    const currentPending = pending.get(cacheKey);
    if (currentPending && (!forceRefresh || currentPending.forceRefresh)) {
      rawDash = await currentPending.promise;
    } else {
      const cached = snapshots.get(cacheKey);
      if (!forceRefresh && cached) {
        const age = Date.now() - cached.completedAt;
        const elapsed = performance.now() - cached.completedTick;
        if (age >= 0 && age < STATUS_CACHE_TTL_MS && elapsed >= 0 && elapsed < STATUS_CACHE_TTL_MS) {
          rawDash = cached.value;
        }
      }
    }

    if (!rawDash) {
      const req = {
        forceRefresh,
        promise: state.ctx.registry.getDashboardSnapshot(state.ctx, {
          skipExternalPrFetch: cacheKey,
          forceRefresh,
        }),
      };
      pending.set(cacheKey, req);
      try {
        rawDash = await req.promise;
        if (pending.get(cacheKey) === req) {
          snapshots.set(cacheKey, {
            value: rawDash,
            completedAt: Date.now(),
            completedTick: performance.now(),
          });
        }
      } finally {
        if (pending.get(cacheKey) === req) pending.delete(cacheKey);
      }
    }

    const arbiter = readArbiterSummaryFromDisk(dataRoot, arbiterDbPath, kbRoots.v2Root);
    const summaries = { ...(rawDash.summaries || {}) };
    if (arbiter?.dbPresent && summaries['mission-control']) {
      summaries['mission-control'] = {
        ...summaries['mission-control'],
        arbiter: { status: arbiter.status, tasks: arbiter.tasks, activeRuns: arbiter.activeRuns, waves: arbiter.waves, eventsCount: arbiter.eventsCount || 0, telemetryModels: arbiter.telemetryModels || 0 },
      };
    }

    const allowedTools = [
      ...new Set([
        ...state.ctx.registry.listTools().map((t) => t.name),
        'app_get_dashboard',
        'app_read_log',
      ]),
    ];

    return {
      ...rawDash,
      summaries,
      hostMode: 'desktop',
      hostCapabilities: {
        fullControlCenter: true,
        hasWorkspacePicker: true,
        hasLocalKb: Boolean(kbRoots.localKbConfigured),
        hasUsageEconomics: true,
        hasDesignSystem: true,
        hasImprovementJournal: true,
        hasCommercialIdeas: true,
        hasTokenWatch: Boolean(hasTokenWatch),
        kbActions: [...DESKTOP_KB_ACTIONS_ALL],
        workspaceActions: [...DESKTOP_WORKSPACE_ACTIONS_FULL],
        allowedTools,
        supportedMinimalTabs: [...minimalTabs],
      },
      sessionToken: csrfToken,
    };
  }

  function hasTool(toolName) {
    return Boolean(state?.ctx?.registry?.hasTool?.(toolName));
  }

  async function invokeTool(toolName, rawArgs = {}) {
    const invState = state;
    const invCtx = invState?.ctx;
    const invDataDir = invState?.effectiveDataDir;
    if (!invCtx || !invCtx.registry.hasTool(toolName)) {
      return { handled: false };
    }
    const cleanInput = isPlainRecord(rawArgs) ? { ...rawArgs } : {};
    const callArgs = { ...cleanInput, _appToken: csrfToken };
    try {
      let result = await invCtx.registry.invokeTool(toolName, callArgs, invCtx);
      let isReadOnly = false;
      try {
        isReadOnly = Boolean(invCtx.registry.isReadOnlyInvocation(toolName, cleanInput));
      } catch {
        isReadOnly = false;
      }
      if (!isReadOnly) {
        invalidateCache();
      }
      if (
        invState === state
        && toolName === 'app_kb_action'
        && (cleanInput.action === 'vault_connect' || cleanInput.action === 'vault_disconnect')
        && result?.ok !== false
        && invDataDir
        && invDataDir !== dataRoot
      ) {
        const syncRes = mirrorSharedKbBinding(invDataDir, dataRoot, readBoundedJsonSync);
        if (!syncRes.ok && isPlainRecord(result)) {
          result = { ...result, syncWarning: syncRes.warning };
        }
      }
      const failed = result?.ok === false || result?.success === false || Boolean(result?.error || result?.isError || result?.recoverable);
      return {
        handled: true,
        status: 200,
        body: {
          ok: !failed || Boolean(result?.recoverable),
          structuredContent: failed ? { ...result, ok: false } : result,
        },
      };
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      return {
        handled: true,
        status: mapToolErrorStatus(msg),
        body: { ok: false, isError: true, error: msg },
      };
    }
  }

  function getEffectiveDataDir() {
    return state?.effectiveDataDir || dataRoot;
  }

  function getHubRoot() {
    return state?.ctx?.roots?.hubRoot || '';
  }

  function getMeta() {
    if (!state?.ctx) {
      return {
        active: false,
        engineMode: 'desktop-lite',
        registeredModulesCount: 0,
        registeredToolsCount: 0,
        sharedDataDirActive: false,
        hubConfigured: false,
      };
    }
    return {
      active: true,
      engineMode: 'full-control-center',
      registeredModulesCount: state.ctx.registry.modules.length,
      registeredToolsCount: state.ctx.registry.listTools().length,
      sharedDataDirActive: path.resolve(state.effectiveDataDir).toLowerCase() !== path.resolve(dataRoot).toLowerCase(),
      hubConfigured: Boolean(state.ctx.roots?.hubRoot),
    };
  }

  async function close() {
    closing = true;
    initGen += 1;
    if (initPromise) {
      await initPromise.catch(() => {});
    }
    const prev = state;
    state = null;
    activeKey = '';
    syncedRootsKey = '';
    invalidateCache();
    await disposeContext(prev?.ctx);
  }

  return {
    ensureReady,
    getDashboard,
    hasTool,
    invokeTool,
    getEffectiveDataDir,
    getHubRoot,
    getMeta,
    close,
    readJsonFile: (p) => {
      try { return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
    },
  };
}
