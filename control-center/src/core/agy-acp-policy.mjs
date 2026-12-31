/**
 * Pure L1a clean-room policy for bidirectional `agy acp` permission gating.
 * Closes donor readOnlyCommand holes (`find -fprintf/-fls`, `env/printenv`,
 * `git --output/-c`, unsafe `awk`) and enforces exact-action keys and denial cap.
 * Wave 3 (T-588: DF-AGT-06, IMP-0209).
 */

export const MAX_ACP_DENIAL_ROUNDS = 2;
export const ACP_PERMISSION_MODES = Object.freeze(['readOnly', 'limited', 'full']);

const SHELL_META_RE = /[>|;&`\r\n]|\$\(/;
const ALLOWED_READONLY_BASE = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'rg', 'grep', 'find', 'wc', 'stat',
]);
const ALLOWED_GIT_SUB = new Set([
  'status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'describe',
]);
const BLOCKED_GIT_FLAGS = new Set([
  '--output', '-o', '-c', '--exec-path', '--git-dir', '--work-tree', '--config-env',
  '--no-index', '--ext-diff', '--textconv', '--paginate',
]);
const BLOCKED_FIND_FLAGS = new Set([
  '-fprintf', '-fls', '-fprint', '-fprint0', '-exec', '-execdir', '-ok', '-okdir', '-delete',
]);
const BLOCKED_RG_FLAGS = new Set([
  '--pre', '--pre-glob', '--hostname-bin', '-z', '--config', '--config-file',
]);
const BLOCKED_GREP_FLAGS = new Set([
  '-f', '--file',
]);
const BLOCKED_BASE_ALWAYS = new Set([
  'awk', 'gawk', 'mawk', 'env', 'printenv', 'export', 'set', 'sh', 'bash', 'pwsh', 'cmd', 'curl', 'wget',
]);

function normalizeSlashPath(p) {
  const raw = String(p || '').trim().replace(/\\/g, '/');
  if (!raw) return '';
  const parts = raw.split('/');
  const stack = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else stack.push('..');
    } else {
      stack.push(seg);
    }
  }
  const joined = stack.join('/');
  return raw.startsWith('/') ? `/${joined}` : joined;
}

/**
 * Verify `targetPath` stays strictly inside `allowedRoot` (rejecting sibling prefix collisions).
 */
export function isPathInsideRoot(targetPath, allowedRoot) {
  const target = normalizeSlashPath(targetPath).toLowerCase();
  const root = normalizeSlashPath(allowedRoot).toLowerCase().replace(/\/+$/, '');
  if (!target || !root) return false;
  if (target.includes('..')) return false;
  if (target === root) return true;
  return target.startsWith(`${root}/`);
}

/**
 * Strict fail-closed read-only command checker blocking known donor escape flags.
 */
export function isStrictReadOnlyCommand(commandStr, { allowedRoot = '' } = {}) {
  const raw = String(commandStr || '').trim();
  if (!raw) return false;
  if (SHELL_META_RE.test(raw)) return false;
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  const base = tokens[0].toLowerCase().replace(/\.exe$/i, '');
  if (BLOCKED_BASE_ALWAYS.has(base)) return false;

  if (base === 'git') {
    const sub = String(tokens[1] || '').toLowerCase();
    if (!ALLOWED_GIT_SUB.has(sub)) return false;
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i].toLowerCase();
      const flagName = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;
      if (BLOCKED_GIT_FLAGS.has(flagName)) return false;
    }
    return true;
  }

  if (!ALLOWED_READONLY_BASE.has(base)) return false;
  if (base === 'find') {
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i].toLowerCase();
      if (BLOCKED_FIND_FLAGS.has(tok)) return false;
    }
  }
  if (base === 'rg') {
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i].toLowerCase();
      const flagName = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;
      if (BLOCKED_RG_FLAGS.has(flagName)) return false;
    }
  }
  if (base === 'grep') {
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i].toLowerCase();
      const flagName = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;
      if (BLOCKED_GREP_FLAGS.has(flagName) || /^-[a-z]*f.+/.test(tok)) return false;
    }
  }
  if (allowedRoot) {
    for (let i = 1; i < tokens.length; i += 1) {
      const arg = tokens[i].replace(/^["']|["']$/g, '');
      if (arg.startsWith('-')) continue;
      if (arg.includes('..') || /^[a-z]:[\\/]/i.test(arg) || arg.startsWith('/') || arg.startsWith('\\')) {
        if (!isPathInsideRoot(arg, allowedRoot)) return false;
      }
    }
  }
  return true;
}

/**
 * Build deterministic exact-action key (`command:<verbatim>` or `<kind>:<resolvedPath>`).
 */
export function buildAcpActionKey({ kind = 'tool', command = '', resolvedPath = '' } = {}) {
  const cleanCmd = String(command || '').trim();
  if (cleanCmd) return `command:${cleanCmd}`;
  const cleanKind = String(kind || 'tool').trim().toLowerCase();
  return `${cleanKind}:${normalizeSlashPath(resolvedPath)}`;
}

/**
 * Evaluate a single `session/request_permission` call under `readOnly`, `limited`, or `full`.
 */
export function evaluateAcpPermissionRequest({
  mode = 'readOnly',
  kind = 'read',
  command = '',
  resolvedPath = '',
  allowedRoot = '',
  denialRounds = 0,
} = {}) {
  const safeMode = ACP_PERMISSION_MODES.includes(mode) ? mode : 'readOnly';
  const safeKind = String(kind || 'read').trim().toLowerCase();
  const actionKey = buildAcpActionKey({ kind: safeKind, command, resolvedPath });

  if (Number(denialRounds) >= MAX_ACP_DENIAL_ROUNDS) {
    return {
      decision: 'abort',
      reason: 'MAX_DENIAL_ROUNDS_EXCEEDED',
      pauseIdleTimer: false,
      actionKey,
    };
  }

  if (resolvedPath && allowedRoot && !isPathInsideRoot(resolvedPath, allowedRoot)) {
    return {
      decision: 'deny',
      reason: 'PATH_OUTSIDE_ALLOWED_ROOT',
      pauseIdleTimer: false,
      actionKey,
    };
  }

  if (safeMode === 'readOnly') {
    if (safeKind === 'read') {
      return { decision: 'allow', reason: 'READ_ALLOWED', pauseIdleTimer: false, actionKey };
    }
    if (safeKind === 'exec' && isStrictReadOnlyCommand(command, { allowedRoot })) {
      return { decision: 'allow', reason: 'READONLY_EXEC_ALLOWED', pauseIdleTimer: false, actionKey };
    }
    return { decision: 'deny', reason: 'READONLY_POLICY_DENIED', pauseIdleTimer: false, actionKey };
  }

  if (safeMode === 'limited') {
    if (safeKind === 'read' || safeKind === 'write') {
      return { decision: 'allow', reason: 'LIMITED_WORKSPACE_ALLOWED', pauseIdleTimer: false, actionKey };
    }
    if (safeKind === 'exec' && isStrictReadOnlyCommand(command, { allowedRoot })) {
      return { decision: 'allow', reason: 'READONLY_EXEC_ALLOWED', pauseIdleTimer: false, actionKey };
    }
    return { decision: 'prompt', reason: 'HUMAN_APPROVAL_REQUIRED', pauseIdleTimer: true, actionKey };
  }

  return { decision: 'allow', reason: 'FULL_MODE_ALLOWED', pauseIdleTimer: false, actionKey };
}

/**
 * Build isolated `agy acp` spawn arguments with telemetry disabled by default.
 */
export function buildAgyAcpSpawnSpec({ appDataDir = '', disableTelemetry = true } = {}) {
  const args = ['acp'];
  if (disableTelemetry !== false) args.push('--disable-telemetry');
  const cleanDir = String(appDataDir || '').trim();
  if (cleanDir) args.push('--app-data-dir', cleanDir);
  return { command: 'agy', args };
}
