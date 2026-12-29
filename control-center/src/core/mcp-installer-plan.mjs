/**
 * Pure L1a planning helpers for universal Fleet MCP client auto-installer.
 * Zero IO, zero globals, zero nondeterminism (verified by G-01 verify-layer-boundaries.mjs).
 */

export const FLEET_MCP_TARGETS = Object.freeze([
  Object.freeze({ id: 'antigravity', label: 'Antigravity', format: 'json', rootKey: 'mcpServers', relConfigPath: '.gemini/config/mcp_config.json', detectDir: '.gemini/config', supportsAutoWrite: true }),
  Object.freeze({ id: 'codex', label: 'Codex CLI', format: 'toml', rootKey: 'mcp_servers', relConfigPath: '.codex/config.toml', detectDir: '.codex', supportsAutoWrite: true }),
  Object.freeze({ id: 'claude-code', label: 'Claude Code', format: 'json', rootKey: 'mcpServers', relConfigPath: '.claude.json', detectDir: '.claude', supportsAutoWrite: true }),
  Object.freeze({ id: 'cursor', label: 'Cursor', format: 'json', rootKey: 'mcpServers', relConfigPath: '.cursor/mcp.json', detectDir: '.cursor', supportsAutoWrite: true }),
  Object.freeze({ id: 'gemini-cli', label: 'Gemini CLI', format: 'json', rootKey: 'mcpServers', relConfigPath: '.gemini/settings.json', detectDir: '.gemini', supportsAutoWrite: true }),
  Object.freeze({ id: 'kiro', label: 'Kiro IDE', format: 'json', rootKey: 'mcpServers', relConfigPath: '.kiro/settings/mcp.json', detectDir: '.kiro', supportsAutoWrite: true }),
  Object.freeze({ id: 'xiaomi-mimo', label: 'Xiaomi MiMo', format: 'jsonc', rootKey: 'mcp', entryFormat: 'opencode-local', relConfigPath: '.config/mimocode/mimocode.jsonc', detectDir: '.config/mimocode', supportsAutoWrite: true }),
  Object.freeze({ id: 'deepseek-harness', label: 'DeepSeek Harness', format: 'yaml-snippet', rootKey: 'mcp', relConfigPath: '.dsh/profiles/headless/cordis.patch.yml', detectDir: '.dsh', supportsAutoWrite: false }),
]);

export function jsonDeepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const aIsArr = Array.isArray(a);
  const bIsArr = Array.isArray(b);
  if (aIsArr !== bIsArr) return false;
  if (aIsArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!jsonDeepEqual(a.at(i), b.at(i))) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA.at(i);
    if (k !== keysB.at(i)) return false;
    if (!jsonDeepEqual(Object.entries(a).find((p) => p.at(0) === k)?.at(1), Object.entries(b).find((p) => p.at(0) === k)?.at(1))) {
      return false;
    }
  }
  return true;
}

export function stripJsoncComments(rawText) {
  const src = String(rawText || '');
  let noComments = '';
  let i = 0;
  let inStr = false;
  let escaped = false;
  while (i < src.length) {
    const ch = src.charAt(i);
    const next = i + 1 < src.length ? src.charAt(i + 1) : '';
    if (inStr) {
      noComments += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      noComments += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src.charAt(i) !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < src.length && !(src.charAt(i) === '*' && src.charAt(i + 1) === '/')) i += 1;
      i += 2;
      continue;
    }
    noComments += ch;
    i += 1;
  }
  let out = '';
  i = 0;
  inStr = false;
  escaped = false;
  while (i < noComments.length) {
    const ch = noComments.charAt(i);
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments.charAt(j))) j += 1;
      const ahead = j < noComments.length ? noComments.charAt(j) : '';
      if (ahead === '}' || ahead === ']') {
        i += 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function containsJsoncComments(rawText) {
  const src = String(rawText || '');
  let i = 0;
  let inStr = false;
  let escaped = false;
  while (i < src.length) {
    const ch = src.charAt(i);
    const next = i + 1 < src.length ? src.charAt(i + 1) : '';
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      i += 1;
      continue;
    }
    if (ch === '/' && (next === '/' || next === '*')) return true;
    i += 1;
  }
  return false;
}

function joinWinAware(base, seg) {
  const b = String(base || '').replace(/[\\/]+$/, '');
  if (!b) return seg;
  const sep = b.includes('\\') || /^[A-Za-z]:/.test(b) ? '\\' : '/';
  return `${b}${sep}${seg.replace(/\//g, sep)}`;
}

export function formatEntryForTarget(entry, entryFormat = '') {
  if (entryFormat === 'opencode-local') {
    const cmdArr = [entry?.command || '', ...(Array.isArray(entry?.args) ? entry.args : [])].filter((x) => String(x).length > 0);
    return { type: 'local', command: cmdArr };
  }
  return entry;
}

export function buildDesiredDfMcpEntries({ pluginRoot = '', v2Root = '', dataDir = '' } = {}) {
  const serverEntry = pluginRoot ? joinWinAware(pluginRoot, 'src/server/mcp-server.mjs') : 'src/server/mcp-server.mjs';
  const dfMcpScript = v2Root ? joinWinAware(v2Root, 'scripts/df-mcp.ps1') : 'scripts/df-mcp.ps1';
  const ccArgs = dataDir ? [serverEntry, '--data-dir', dataDir] : [serverEntry];
  const studioArgs = v2Root
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', dfMcpScript, '-ProjectRoot', v2Root]
    : ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', dfMcpScript];
  const pairs = [
    ['df-control-center', { command: 'node', args: ccArgs }],
    ['df-studio', { command: 'pwsh', args: studioArgs }],
  ];
  return Object.fromEntries(pairs);
}

export function planJsonMcpUpdate(existingText = '', desiredEntries = {}, { format = 'json', rootKey = 'mcpServers', entryFormat = '' } = {}) {
  const raw = String(existingText || '').replace(/^\uFEFF/, '');
  const warnings = [];
  if (format === 'jsonc' && containsJsoncComments(raw)) warnings.push('JSONC_COMMENTS_MAY_BE_LOST');
  let parsed = {};
  if (raw.trim().length > 0) {
    try {
      const normalized = format === 'jsonc' ? stripJsoncComments(raw) : raw;
      const obj = JSON.parse(normalized);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { status: 'parse_error', changedKeys: [], nextContent: '', error: 'CONFIG_ROOT_NOT_OBJECT', warnings: [] };
      }
      parsed = obj;
    } catch (err) {
      return { status: 'parse_error', changedKeys: [], nextContent: '', error: err?.message || 'INVALID_JSON', warnings: [] };
    }
  }

  const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const rootPair = Object.entries(parsed).find((p) => p.at(0) === rootKey);
  if (rootPair && !isPlainObject(rootPair.at(1))) {
    return { status: 'parse_error', changedKeys: [], nextContent: '', error: `CONFIG_ROOT_KEY_NOT_OBJECT:${rootKey}`, warnings: [] };
  }
  if (entryFormat === 'opencode-local' && rootKey !== 'mcpServers') {
    const legacyPair = Object.entries(parsed).find((p) => p.at(0) === 'mcpServers');
    if (legacyPair && !isPlainObject(legacyPair.at(1))) {
      return { status: 'parse_error', changedKeys: [], nextContent: '', error: 'CONFIG_ROOT_KEY_NOT_OBJECT:mcpServers', warnings: [] };
    }
  }
  const currentServers = rootPair ? rootPair.at(1) : {};
  const nextServersMap = new Map(Object.entries(currentServers));
  const changedKeys = [];
  let hadExisting = false;

  for (const [name, rawDesiredVal] of Object.entries(desiredEntries || {})) {
    const desiredVal = formatEntryForTarget(rawDesiredVal, entryFormat);
    if (nextServersMap.has(name)) {
      const existingEntry = nextServersMap.get(name);
      const mergedVal = (existingEntry && typeof existingEntry === 'object' && !Array.isArray(existingEntry))
        ? { ...existingEntry, ...desiredVal }
        : desiredVal;
      if (jsonDeepEqual(existingEntry, mergedVal)) continue;
      hadExisting = true;
      nextServersMap.set(name, mergedVal);
      changedKeys.push(name);
      continue;
    }
    nextServersMap.set(name, desiredVal);
    changedKeys.push(name);
  }

  const nextRootMap = new Map(Object.entries(parsed));
  let cleanedLegacyKey = false;
  if (entryFormat === 'opencode-local' && nextRootMap.has('mcpServers')) {
    const legacy = nextRootMap.get('mcpServers');
    const desiredKeys = new Set(Object.keys(desiredEntries || {}));
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy) && Object.keys(legacy).every((k) => desiredKeys.has(k))) {
      nextRootMap.delete('mcpServers');
      cleanedLegacyKey = true;
      hadExisting = true;
    }
  }

  if (changedKeys.length === 0 && !cleanedLegacyKey) {
    return { status: 'already_configured', changedKeys: [], nextContent: raw, error: '', warnings: [] };
  }

  nextRootMap.set(rootKey, Object.fromEntries(nextServersMap));
  const nextContent = `${JSON.stringify(Object.fromEntries(nextRootMap), null, 2)}\n`;
  return {
    status: hadExisting ? 'would_update' : 'would_install',
    changedKeys: cleanedLegacyKey && !changedKeys.includes('mcpServers') ? [...changedKeys, 'mcpServers'] : changedKeys,
    nextContent,
    error: '',
    warnings,
  };
}

function escapeTomlString(value) {
  return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function renderTomlMcpSection(name, entry) {
  const argsList = Array.isArray(entry?.args) ? entry.args.map((a) => escapeTomlString(a)).join(', ') : '';
  return `[mcp_servers.${name}]\ncommand = ${escapeTomlString(entry?.command || '')}\nargs = [${argsList}]\n`;
}

function normalizeTomlSectionForComparison(lines) {
  return lines
    .map((rawLine) => {
      const line = String(rawLine ?? '').trim();
      if (line.length === 0 || line.startsWith('#')) return line;
      const eqIndex = line.indexOf('=');
      if (eqIndex <= 0) return line;
      const key = line.slice(0, eqIndex).trim();
      const value = line.slice(eqIndex + 1).trim();
      return `${key} = ${value}`;
    })
    .join('\n')
    .trim();
}

function extractTomlSection(text, sectionName) {
  const escName = String(sectionName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^\\[\\s*mcp_servers\\s*\\.\\s*(?:${escName}|"${escName}"|'${escName}')\\s*\\]\\s*(?:#.*)?$`);
  const nextTableRe = /^\[\s*.+\s*\]\s*(?:#.*)?$/;
  const lines = text.split('\n');
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const tr = lines.at(i).trim();
    if (start === -1) {
      if (headerRe.test(tr)) start = i;
    } else if (nextTableRe.test(tr)) {
      end = i;
      break;
    }
  }
  return { start, end, lines };
}

export function planTomlMcpUpdate(existingText = '', desiredEntries = {}) {
  let content = String(existingText || '').replace(/\r\n/g, '\n');
  const changedKeys = [];
  let hadExisting = false;

  for (const [name, entry] of Object.entries(desiredEntries || {})) {
    const expectedBlock = renderTomlMcpSection(name, entry).trimEnd();
    const { start, end, lines } = extractTomlSection(content, name);
    if (start >= 0) {
      const currentBlockLines = lines.slice(start, end);
      if (normalizeTomlSectionForComparison(currentBlockLines) === normalizeTomlSectionForComparison(expectedBlock.split('\n'))) continue;
      hadExisting = true;
      const before = lines.slice(0, start);
      const after = lines.slice(end);
      content = [...before, expectedBlock, ...after].join('\n');
      changedKeys.push(name);
    } else {
      const sep = content.trim().length > 0 ? (content.endsWith('\n\n') ? '' : (content.endsWith('\n') ? '\n' : '\n\n')) : '';
      content = `${content}${sep}${expectedBlock}\n`;
      changedKeys.push(name);
    }
  }

  if (changedKeys.length === 0) {
    return { status: 'already_configured', changedKeys: [], nextContent: existingText, error: '' };
  }
  const normalized = content.endsWith('\n') ? content : `${content}\n`;
  return {
    status: hadExisting ? 'would_update' : 'would_install',
    changedKeys,
    nextContent: normalized,
    error: '',
  };
}

export function buildDeepSeekHarnessSnippet(desiredEntries = {}) {
  const lines = [
    '# Add manually to ~/.dsh/profiles/headless/cordis.patch.yml (top-level YAML patch list — review root key `mcp`):',
    '- id: mcp',
    '  config:',
    '    servers:',
  ];
  for (const [name, entry] of Object.entries(desiredEntries || {})) {
    const argsJson = JSON.stringify(entry?.args || []);
    lines.push(`      ${name}:`, `        command: ${JSON.stringify(entry?.command || '')}`, `        args: ${argsJson}`);
  }
  return `${lines.join('\n')}\n`;
}
