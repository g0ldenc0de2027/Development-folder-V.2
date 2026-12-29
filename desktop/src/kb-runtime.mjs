import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createKnowledgeBaseModule } from '../../control-center/src/modules/knowledge-base.mjs';
import {
  SHARED_KB_ALLOWED_CLASSIFICATIONS,
  SHARED_KB_ALLOWED_STATUSES,
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
} from '../../control-center/src/core/shared-kb-vault.mjs';

export const ALLOWED_KB_STATUSES = new Set(SHARED_KB_ALLOWED_STATUSES);
export const ALLOWED_KB_CLASSIFICATIONS = new Set(SHARED_KB_ALLOWED_CLASSIFICATIONS);

export const DESKTOP_KB_ACTIONS_SHARED_FULL = Object.freeze([
  'recall',
  'vault_inspect',
  'vault_connect',
  'vault_disconnect',
  'vault_pick_folder',
  'vault_discover',
  'vault_rebind',
  'inbox_list',
  'inbox_triage',
]);

export const DESKTOP_KB_ACTIONS_LOCAL_FULL = Object.freeze([
  'reflect',
  'local_read',
  'graph',
  'radar',
  'brief',
  'contradiction_check',
  'rebuild_index',
  'promote',
]);

export const DESKTOP_KB_ACTIONS_ALL = Object.freeze([
  ...DESKTOP_KB_ACTIONS_SHARED_FULL,
  ...DESKTOP_KB_ACTIONS_LOCAL_FULL,
]);

export const DESKTOP_KB_ACTIONS_LAN_SHARED = Object.freeze([
  'vault_inspect',
  'recall',
  'inbox_list',
]);

export const DESKTOP_KB_ACTIONS_LAN_ALL = Object.freeze([
  'vault_inspect',
  'recall',
  'inbox_list',
  'local_read',
  'contradiction_check',
]);

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

export function validateCatalogProjectIdStrict(catalog, vaultProjectId) {
  if (!isPlainRecord(catalog) || typeof vaultProjectId !== 'string' || !vaultProjectId) return false;
  const keys = ['collectionId', 'projectId'].filter((key) => Object.hasOwn(catalog, key));
  return keys.length > 0 && keys.every((key) => (
    typeof catalog[key] === 'string' && catalog[key].trim() === vaultProjectId
  ));
}

function readJsonUnboundedIfSafe(filePath, readBoundedJsonSync, maxBytes = 25 * 1024 * 1024) {
  try {
    return readBoundedJsonSync(filePath, maxBytes);
  } catch {
    return null;
  }
}

function hasLocalKbOnDisk(v2Root) {
  if (!v2Root) return false;
  try {
    return existsSync(path.join(v2Root, 'knowledge', 'catalog.json'));
  } catch {
    return false;
  }
}

function hasDfCliOnDisk(v2Root) {
  if (!v2Root) return false;
  try {
    return existsSync(path.join(v2Root, 'scripts', 'df.ps1'));
  } catch {
    return false;
  }
}

function appendDesktopAuditEntry(dataRoot, action, target, summary) {
  if (!dataRoot) return;
  try {
    const logsDir = path.join(dataRoot, 'logs');
    mkdirSync(logsDir, { recursive: true });
    const entry = {
      timestampUtc: new Date().toISOString(),
      action: String(action || ''),
      target: String(target || ''),
      summary: String(summary || ''),
    };
    appendFileSync(path.join(logsDir, 'operator-audit.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Audit logging must not break interactive KB queries.
  }
}

function sanitizeSharedKbStatusResult({ inspected, vaultProjectId = '', recordsCount = 0, statusOverride = '', reasonOverride = '' }) {
  const status = statusOverride || inspected?.status || 'disconnected';
  const ok = status === 'connected';
  return {
    ok,
    status,
    reason: reasonOverride || inspected?.reason || '',
    vaultProjectId: vaultProjectId || inspected?.vault?.projectId || '',
    recordsCount: ok ? Number(recordsCount || inspected?.vault?.recordsCount || 0) : 0,
    vault: ok ? (inspected?.vault || null) : (inspected?.vault || null),
    warnings: Array.isArray(inspected?.warnings) ? inspected.warnings : [],
  };
}

export function resolveDesktopWorkspaceRoots({
  dataRoot = '',
  sharedKbRoot = '',
  v2Root = '',
  devFolderRoot = '',
  runtimeKbOverride = false,
  validateSafeLocalDir,
  readBoundedJsonSync,
} = {}) {
  let wr = {};
  let workspaceRootsCorrupt = false;
  if (dataRoot) {
    try {
      const wrPath = path.join(dataRoot, 'workspace-roots.json');
      if (existsSync(wrPath)) {
        const parsed = readBoundedJsonSync(wrPath, 2 * 1024 * 1024);
        if (!isPlainRecord(parsed)) {
          workspaceRootsCorrupt = true;
        } else {
          wr = parsed;
        }
      }
    } catch {
      workspaceRootsCorrupt = true;
    }
  }

  const safeDir = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    try {
      return validateSafeLocalDir(path.resolve(clean)) || '';
    } catch {
      return '';
    }
  };

  const envV2 = String(process.env.DF_CONTROL_V2_ROOT || '').trim();
  const envDev = String(process.env.DF_CONTROL_DEV_ROOT || '').trim();
  const envKb = String(process.env.DF_CONTROL_KB_ROOT || '').trim();

  const resolvedV2 = workspaceRootsCorrupt ? '' : safeDir(v2Root || envV2 || wr.v2Root || '');
  const resolvedDev = workspaceRootsCorrupt ? '' : safeDir(devFolderRoot || envDev || wr.devFolderRoot || '');
  const sharedKbAnchor = (!workspaceRootsCorrupt && isPlainRecord(wr.sharedKbAnchor)) ? wr.sharedKbAnchor : null;
  const recentSharedKbs = (!workspaceRootsCorrupt && Array.isArray(wr.recentSharedKbs)) ? wr.recentSharedKbs : [];
  const expectedProjectId = (!envKb && typeof sharedKbAnchor?.expectedProjectId === 'string')
    ? sharedKbAnchor.expectedProjectId.trim()
    : '';

  const wrHasKbRoot = Object.hasOwn(wr, 'kbRoot');
  const rawKbCandidate = workspaceRootsCorrupt
    ? ''
    : runtimeKbOverride
      ? String(wr.kbRoot || '').trim()
      : (String(sharedKbRoot || '').trim() || envKb || (wrHasKbRoot ? String(wr.kbRoot || '').trim() : ''));

  let kbRoot = '';
  let kbStatus = 'unavailable';
  let kbVaultStatus = workspaceRootsCorrupt ? 'invalid' : 'disconnected';
  let kbUnavailableReason = workspaceRootsCorrupt ? 'INVALID_WORKSPACE_ROOTS' : 'KB_ROOT_NOT_CONFIGURED';
  let kbVault = null;
  let kbWarnings = [];
  let kbSchemaVersion = 2;

  if (!workspaceRootsCorrupt && rawKbCandidate) {
    const safeKb = safeDir(rawKbCandidate);
    if (!safeKb) {
      kbVaultStatus = existsSync(rawKbCandidate) ? 'invalid' : 'disconnected';
      kbUnavailableReason = existsSync(rawKbCandidate) ? 'INVALID_KB_PATH' : 'CONFIGURED_KB_ROOT_MISSING';
    } else {
      const inspected = inspectSharedKbVault(safeKb, {
        expectedProjectId,
        devFolderRoot: resolvedDev,
      });
      kbWarnings = Array.isArray(inspected.warnings) ? inspected.warnings : [];
      if (!inspected.ok) {
        kbVaultStatus = inspected.status || 'invalid';
        kbUnavailableReason = inspected.reason || 'INVALID_VAULT_MANIFEST';
        kbVault = inspected.vault || null;
      } else {
        const catalogPath = path.join(inspected.path, 'knowledge', 'catalog.json');
        const catalog = readJsonUnboundedIfSafe(catalogPath, readBoundedJsonSync);
        if (!validateCatalogProjectIdStrict(catalog, inspected.vault.projectId)) {
          kbVaultStatus = 'vault_id_mismatch';
          kbUnavailableReason = 'CATALOG_PROJECT_ID_MISMATCH';
          kbVault = { ...inspected.vault, recordsCount: 0 };
        } else {
          kbRoot = inspected.path;
          kbStatus = 'connected';
          kbVaultStatus = 'connected';
          kbUnavailableReason = '';
          kbVault = inspected.vault;
          kbSchemaVersion = Number(catalog.schemaVersion || inspected.vault.schemaVersion || 2);
        }
      }
    }
  }

  const kbCandidates = kbVaultStatus === 'connected' || workspaceRootsCorrupt
    ? []
    : discoverCandidateSharedKbVaults({
      anchor: sharedKbAnchor,
      devFolderRoot: resolvedDev,
      currentRoot: rawKbCandidate,
      recent: recentSharedKbs,
    });

  return {
    workspaceRootsCorrupt,
    pluginRoot: dataRoot,
    dataDir: dataRoot,
    hubRoot: '',
    v2Root: resolvedV2,
    devFolderRoot: resolvedDev,
    kbRoot,
    kbStatus,
    kbVaultStatus,
    kbUnavailableReason,
    kbVault,
    kbWarnings,
    kbSchemaVersion,
    sharedKbAnchor,
    recentSharedKbs,
    kbCandidates,
    rawKbCandidate,
    localKbConfigured: hasLocalKbOnDisk(resolvedV2),
    localCliAvailable: hasDfCliOnDisk(resolvedV2),
    configured: Boolean(resolvedV2),
  };
}

export function createDesktopKbRuntime({
  dataRoot = '',
  allowLan = false,
  sharedKbRoot = '',
  v2Root = '',
  devFolderRoot = '',
  sessionToken = '',
  validateSafeLocalDir,
  readBoundedJsonSync,
  invokeBridgeSearch,
  desktopState,
} = {}) {
  const kbModule = createKnowledgeBaseModule();
  const actionTool = kbModule.tools.find((t) => t.name === 'app_kb_action');
  let runtimeKbOverride = false;

  const store = {
    async appendOperatorAudit(action, target, summary) {
      appendDesktopAuditEntry(dataRoot, action, target, summary);
    },
  };

  function getRoots() {
    return resolveDesktopWorkspaceRoots({
      dataRoot,
      sharedKbRoot,
      v2Root,
      devFolderRoot,
      runtimeKbOverride,
      validateSafeLocalDir,
      readBoundedJsonSync,
    });
  }

  function getAllowedActions(roots) {
    if (allowLan) {
      return roots.localKbConfigured ? DESKTOP_KB_ACTIONS_LAN_ALL : DESKTOP_KB_ACTIONS_LAN_SHARED;
    }
    return roots.localKbConfigured ? DESKTOP_KB_ACTIONS_ALL : DESKTOP_KB_ACTIONS_SHARED_FULL;
  }

  async function getSummary() {
    const roots = getRoots();
    const kbActions = getAllowedActions(roots);
    const hasLocalKb = Boolean(roots.localKbConfigured);
    const ctx = { roots, store, sessionToken };

    if (!roots.workspaceRootsCorrupt) {
      const modSummary = await kbModule.getSummary(ctx);
      const data = modSummary?.data || {};
      if (desktopState) {
        data.lastKbResult = desktopState.lastKbResult ?? data.lastKbResult ?? null;
      }
      if (roots.rawKbCandidate && roots.kbVaultStatus !== 'connected') {
        data.sharedKb = {
          ...data.sharedKb,
          configured: true,
          status: 'unavailable',
          vaultStatus: roots.kbVaultStatus,
          unavailableReason: roots.kbUnavailableReason,
          recordsCount: 0,
          inboxPendingCount: 0,
          inboxItems: [],
        };
      }
      const badge = roots.kbVaultStatus === 'connected'
        ? `${Number(data.localKb?.acceptedCount || 0) + Number(data.sharedKb?.recordsCount || 0)} зап.`
        : (hasLocalKb ? `${Number(data.localKb?.acceptedCount || 0)} KB2` : '⚠ БЗ');
      return {
        roots,
        hasLocalKb,
        kbActions,
        badge,
        alerts: Array.isArray(modSummary?.alerts) ? modSummary.alerts : [],
        summaryData: data,
      };
    }

    return {
      roots,
      hasLocalKb: false,
      kbActions,
      badge: '⚠ БЗ',
      alerts: [{
        severity: 'warn',
        code: 'INVALID_WORKSPACE_ROOTS',
        title: 'Повреждён workspace-roots.json',
        message: 'Проверьте синтаксис и размер файла workspace-roots.json в папке данных Desktop.',
      }],
      summaryData: {
        localKb: { configured: false, schemaVersion: 1, totalRecords: 0, acceptedCount: 0, draftCount: 0 },
        sharedKb: {
          configured: true,
          status: 'unavailable',
          vaultStatus: 'invalid',
          unavailableReason: 'INVALID_WORKSPACE_ROOTS',
          path: '',
          vault: null,
          anchor: null,
          recent: [],
          candidates: [],
          envOverrideActive: Boolean(process.env.DF_CONTROL_KB_ROOT),
          recordsCount: 0,
          inboxPendingCount: 0,
          inboxDisplayedCount: 0,
          inboxTotalMatching: 0,
          inboxOffset: 0,
          inboxNextCursor: null,
          inboxItems: [],
        },
        lastKbResult: desktopState?.lastKbResult ?? null,
      },
    };
  }

  async function handleKbAction(rawArgs = {}) {
    const args = isPlainRecord(rawArgs) ? rawArgs : {};
    const action = String(args.action || '').trim();
    const roots = getRoots();
    const allowed = new Set(getAllowedActions(roots));
    if (!action || !allowed.has(action)) {
      return { status: 403, body: { ok: false, isError: true, error: `DESKTOP_KB_ACTION_NOT_ALLOWED:${action}` } };
    }

    if (action === 'vault_inspect' && !String(args.path || '').trim()) {
      const ok = roots.kbVaultStatus === 'connected';
      const body = sanitizeSharedKbStatusResult({
        inspected: {
          status: roots.kbVaultStatus,
          reason: roots.kbUnavailableReason,
          vault: roots.kbVault,
          warnings: roots.kbWarnings,
        },
        vaultProjectId: roots.kbVault?.projectId || '',
        recordsCount: roots.kbVault?.recordsCount || 0,
      });
      return { status: 200, body: { ok: true, structuredContent: { ...body, ok } } };
    }

    if (action === 'recall') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) {
        return { status: 400, body: { ok: false, isError: true, error: 'KB_QUERY_REQUIRED' } };
      }
      if (query.length > 4096) {
        return { status: 400, body: { ok: false, isError: true, error: 'KB_QUERY_TOO_LONG' } };
      }
      if (!roots.localKbConfigured || !roots.localCliAvailable || allowLan) {
        const res = invokeBridgeSearch(query);
        if (!res.ok) {
          return { status: 501, body: { ok: false, isError: true, error: res.error, structuredContent: res } };
        }
        const sc = {
          action: 'recall',
          query,
          ok: true,
          exitCode: 0,
          stdout: JSON.stringify(res.payload, null, 2),
          timestampUtc: new Date().toISOString(),
          ...res.payload,
        };
        if (desktopState) desktopState.lastKbResult = sc;
        return { status: 200, body: { ok: true, structuredContent: sc } };
      }
      // Validate strict catalog parity before federated Shared KB search.
      const wantShared = args.includeShared === true;
      if (wantShared && roots.kbVaultStatus !== 'connected') {
        return { status: 501, body: { ok: false, isError: true, error: 'KB_SHARED_UNAVAILABLE' } };
      }
    }

    const ctx = { roots, store, sessionToken };
    const callArgs = { ...args };
    if (action === 'inbox_triage') {
      callArgs._appToken = sessionToken;
    }

    try {
      const res = await actionTool.handler(callArgs, ctx);
      if (action === 'vault_connect' && res?.ok) {
        runtimeKbOverride = true;
      } else if (action === 'vault_disconnect' && res?.ok) {
        runtimeKbOverride = true;
      }
      if (desktopState && ['recall', 'reflect', 'graph', 'radar', 'brief', 'rebuild_index', 'promote', 'inbox_triage', 'vault_rebind'].includes(action)) {
        desktopState.lastKbResult = res;
      }
      return { status: 200, body: { ok: true, structuredContent: res } };
    } catch (err) {
      const msg = String(err?.message || 'KB_ACTION_FAILED');
      const code = err?.statusCode
        || (msg === 'INBOX_TRIAGE_CONFLICT' || msg.startsWith('INBOX_TRIAGE_CONFLICT:') ? 409 : 0)
        || (msg === 'LOCAL_KB_RECORD_NOT_FOUND' || msg.startsWith('INBOX_ITEM_NOT_FOUND:') ? 404 : 0)
        || (msg === 'KB_QUERY_REQUIRED' || msg.startsWith('INVALID_') || msg === 'KB_ENTITY_ID_REQUIRED' || msg === 'KB_BRIEF_QUERY_OR_ENTITY_REQUIRED' ? 400 : 0)
        || (msg === 'KB_SHARED_UNAVAILABLE' || msg === 'LOCAL_KB_UNAVAILABLE' ? 501 : 500);
      return { status: code, body: { ok: false, isError: true, error: msg } };
    }
  }

  return {
    getRoots,
    getSummary,
    handleKbAction,
    isLiveOverrideActive: () => runtimeKbOverride,
  };
}
