import { createWorkspacePickerModule } from '../../control-center/src/modules/workspace-picker.mjs';
import { ControlConfigStore } from '../../control-center/src/core/config-store.mjs';

export const DESKTOP_WORKSPACE_ACTIONS_FULL = Object.freeze([
  'pick_folder',
  'inspect_folder',
  'open_folder',
  'create_project',
  'bind_github_repo',
  'wizard_preflight',
  'wizard_recommend',
  'wizard_draft_save',
  'wizard_draft_load',
  'wizard_draft_clear',
]);

export const DESKTOP_WORKSPACE_ACTIONS_LAN = Object.freeze([
  'inspect_folder',
]);

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

export function createDesktopWorkspaceRuntime({ dataRoot = '', allowLan = false } = {}) {
  const store = new ControlConfigStore({
    roots: {
      hubRoot: '',
      dataDir: dataRoot,
      pluginRoot: dataRoot,
    },
  });
  const wsModule = createWorkspacePickerModule();
  const actionTool = wsModule.tools.find((t) => t.name === 'app_workspace_action');

  function getAllowedActions() {
    return allowLan ? DESKTOP_WORKSPACE_ACTIONS_LAN : DESKTOP_WORKSPACE_ACTIONS_FULL;
  }

  async function getSummary(roots) {
    let controlConfig = {};
    try {
      controlConfig = await store.readControlConfig();
    } catch {
      controlConfig = {};
    }
    const res = await wsModule.getSummary({ roots, controlConfig });
    return {
      summaryData: res?.data || {},
      hasWorkspacePicker: !allowLan,
      workspaceActions: getAllowedActions(),
    };
  }

  async function handleWorkspaceAction(rawArgs = {}, roots = {}) {
    const args = isPlainRecord(rawArgs) ? rawArgs : {};
    const action = String(args.action || '').trim();
    const allowed = new Set(getAllowedActions());
    if (!action || !allowed.has(action)) {
      return {
        status: 403,
        body: { ok: false, isError: true, error: `DESKTOP_WORKSPACE_ACTION_NOT_ALLOWED:${action}` },
      };
    }
    try {
      const res = await actionTool.handler(args, { roots, store });
      return { status: 200, body: { ok: true, structuredContent: res } };
    } catch (err) {
      const msg = String(err?.message || 'WORKSPACE_ACTION_FAILED');
      const status = (msg.startsWith('INVALID_') || msg === 'PARENT_DIR_REQUIRED' || msg.startsWith('UNSUPPORTED_WORKSPACE_ACTION:'))
        ? 400
        : (msg === 'V2_ROOT_NOT_CONFIGURED' ? 501 : 500);
      return { status, body: { ok: false, isError: true, error: msg } };
    }
  }

  function mergeProjects(baseProjects = [], wsSummary = {}) {
    const out = Array.isArray(baseProjects) ? [...baseProjects] : [];
    const seenPaths = new Set();
    const seenIds = new Set();
    for (const p of out) {
      if (p?.path) seenPaths.add(String(p.path).trim().toLowerCase());
      else if (p?.id) seenIds.add(String(p.id).trim().toLowerCase());
    }

    const candidates = [
      ...(Array.isArray(wsSummary?.recentWorkspaces) ? wsSummary.recentWorkspaces : []),
      ...(Array.isArray(wsSummary?.discoveredProjects) ? wsSummary.discoveredProjects : []),
    ];

    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      const itemPath = String(item.path || '').trim();
      const itemName = String(item.name || '').trim();
      const itemId = String(item.id || itemName || itemPath).trim();
      if (!itemId && !itemPath) continue;
      const pathKey = itemPath.toLowerCase();
      const idKey = itemId.toLowerCase();
      if (pathKey) {
        if (seenPaths.has(pathKey)) continue;
        seenPaths.add(pathKey);
      } else if (idKey) {
        if (seenIds.has(idKey)) continue;
        seenIds.add(idKey);
      }
      out.push({
        id: itemId,
        name: itemName || itemId,
        path: itemPath,
        githubRepo: item.githubRepo || null,
        markers: item.markers || {},
        weightedProgress: { percent: null, completed: 0, total: 0 },
        tasks: [],
      });
    }
    return out;
  }

  return {
    getAllowedActions,
    getSummary,
    handleWorkspaceAction,
    mergeProjects,
  };
}
