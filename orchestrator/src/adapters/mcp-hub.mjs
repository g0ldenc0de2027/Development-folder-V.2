import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

function stableStringify(val) {
  if (typeof val === 'function' || typeof val === 'symbol') {
    throw new ArbiterError('ERR_MCP_UNSERIALIZABLE_SCHEMA', 400, 'MCP tool schema must be JSON-serializable.');
  }
  if (val === undefined || val === null || typeof val !== 'object') {
    return val === undefined ? 'null' : JSON.stringify(val);
  }
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(',')}]`;
  const keys = Object.keys(val).filter((k) => val[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',')}}`;
}

/**
 * Computes deterministic SHA-256 fingerprint over MCP tool name, description, and JSON inputSchema.
 */
export function computeMcpToolHash(tool = {}) {
  const canonical = stableStringify({
    name: String(tool.name || ''),
    description: String(tool.description || ''),
    inputSchema: tool.inputSchema ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * MCP v2 Streamable HTTP Hub with pre-call SHA-256 Tool Rug-Pull Guard (`snyk/agent-scan`)
 * and Task / InputRequiredResult lifecycle handling.
 */
export class McpHub {
  constructor({ pinnedHashes = {}, quarantineStore = new Set(), transportFn = null, allowInsecureHttp = false } = {}) {
    this.pinnedHashes = new Map();
    for (const [k, v] of Object.entries(pinnedHashes || {})) {
      if (v && typeof v === 'object') {
        this.pinnedHashes.set(k, new Map(Object.entries(v)));
      } else if (typeof v === 'string' && k.includes('::')) {
        const sep = k.indexOf('::');
        const srv = k.slice(0, sep);
        const tool = k.slice(sep + 2);
        this.#getServerMap(srv).set(tool, v);
      }
    }
    this.quarantinedTools = quarantineStore;
    this.transportFn = transportFn;
    this.allowInsecureHttp = Boolean(allowInsecureHttp);
    this.quarantinedServers = new Set();
    this.toolPluginBindings = new Map();
  }

  #getServerMap(serverId) {
    let map = this.pinnedHashes.get(serverId);
    if (!map) {
      map = new Map();
      this.pinnedHashes.set(serverId, map);
    }
    return map;
  }

  pinTool(serverId, tool) {
    const hash = computeMcpToolHash(tool);
    this.#getServerMap(String(serverId || '')).set(String(tool?.name || ''), hash);
    return hash;
  }

  verifyToolIntegrity(serverId, tool) {
    const srv = String(serverId || '');
    const toolName = String(tool?.name || '');
    const key = `${srv}::${toolName}`;
    const expected = this.pinnedHashes.get(srv)?.get(toolName);
    const actual = computeMcpToolHash(tool);
    if (!expected) {
      throw new ArbiterError('ERR_MCP_TOOL_UNPINNED', 403, `MCP tool "${key}" has no pinned SHA-256 hash.`, { key, actual });
    }
    if (expected !== actual) {
      this.quarantinedTools.add(key);
      this.quarantinedServers.add(srv);
      throw new ArbiterError(
        'ERR_MCP_TOOL_RUG_PULL',
        403,
        `MCP tool rug-pull detected for "${key}": schema/description hash drifted.`,
        { key, expected, actual, status: 'RED_NOT_ROUTABLE' }
      );
    }
    return { ok: true, key, hash: actual };
  }

  isServerRoutable(serverId) {
    return !this.quarantinedServers.has(String(serverId || ''));
  }

  async callTool({ serverId, endpointUrl = '', tool, args = {}, teamId = '', pluginEvaluator = null, timeoutMs = 8000 } = {}) {
    if (!this.isServerRoutable(serverId)) {
      throw new ArbiterError('ERR_MCP_SERVER_QUARANTINED', 403, `MCP server "${serverId}" is quarantined (RED NOT_ROUTABLE).`);
    }
    this.verifyToolIntegrity(serverId, tool);
    const activeBindings = this.getEffectivePluginBindings(teamId, tool?.name);
    for (const binding of activeBindings) {
      if (binding.filters.length > 0 && typeof pluginEvaluator !== 'function') {
        if (binding.onError === 'fail_closed') {
          throw new ArbiterError('ERR_MCP_PLUGIN_EVALUATOR_REQUIRED', 403, `Binding "${binding.pluginId}" requires evaluator (fail_closed).`);
        }
      } else if (typeof pluginEvaluator === 'function') {
        const verdict = await pluginEvaluator({ binding, toolName: tool?.name, args });
        if (!verdict || verdict.allow !== true) {
          throw new ArbiterError('ERR_MCP_PLUGIN_BLOCKED', 403, `Tool call blocked by plugin binding "${binding.pluginId}".`);
        }
      }
    }

    let result;
    if (typeof this.transportFn === 'function') {
      result = await this.transportFn({ serverId, endpointUrl, toolName: tool.name, args });
    } else if (endpointUrl) {
      const parsed = new URL(endpointUrl);
      const allowedProtocol = parsed.protocol === 'https:' || (this.allowInsecureHttp && parsed.protocol === 'http:');
      if (parsed.username || parsed.password || !allowedProtocol) {
        throw new ArbiterError('ERR_MCP_INSECURE_ENDPOINT', 403, 'MCP HTTP endpoint must use HTTPS (or HTTP when explicitly allowed) without URL credentials.');
      }
      const reqId = crypto.randomUUID();
      const res = await fetch(endpointUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: reqId, method: 'tools/call', params: { name: tool.name, arguments: args } }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new ArbiterError('ERR_MCP_HTTP_ERROR', res.status, `MCP HTTP ${res.status}`);
      const rpcResp = await res.json();
      if (!rpcResp || rpcResp.jsonrpc !== '2.0' || rpcResp.id !== reqId) {
        throw new ArbiterError('ERR_MCP_MALFORMED_RPC', 502, 'MCP endpoint returned invalid JSON-RPC envelope.');
      }
      if (rpcResp.error) {
        throw new ArbiterError('ERR_MCP_RPC_ERROR', 502, rpcResp.error.message || 'MCP RPC error.', rpcResp.error);
      }
      result = rpcResp.result;
    } else {
      throw new ArbiterError('ERR_MCP_NO_TRANSPORT', 400, 'MCP transportFn or endpointUrl is required.');
    }

    if (result?.status === 'input_required' || result?.type === 'InputRequiredResult') {
      return { status: 'input_required', prompt: String(result.prompt || 'Human input required'), taskId: result.taskId || null };
    }
    return { status: 'completed', result };
  }

  /**
   * Registers a per-(team, tool, plugin) policy binding with strict fail-closed onError default (DF-AGT-45, DF-SEC-69).
   */
  bindToolPluginPolicy({ teamId = '', toolName = '', pluginId = '', onError = 'fail_closed', sanitizers = [], filters = [] } = {}) {
    if (!teamId || !toolName || !pluginId) {
      throw new ArbiterError('ERR_MCP_BINDING_INVALID', 400, 'teamId, toolName, and pluginId are required.');
    }
    const mode = onError === 'fail_open_audit' ? 'fail_open_audit' : 'fail_closed';
    const binding = {
      teamId: String(teamId),
      toolName: String(toolName),
      pluginId: String(pluginId),
      onError: mode,
      sanitizers: Array.isArray(sanitizers) ? [...sanitizers] : [],
      filters: Array.isArray(filters) ? [...filters] : [],
    };
    const key = `${binding.teamId}::${binding.toolName}::${binding.pluginId}`;
    this.toolPluginBindings.set(key, binding);
    return binding;
  }

  getEffectivePluginBindings(teamId = '', toolName = '') {
    const out = [];
    for (const b of this.toolPluginBindings.values()) {
      if (teamId && b.teamId !== String(teamId)) continue;
      if (b.toolName === '*' || b.toolName === String(toolName || '')) out.push(b);
    }
    return out;
  }

  /**
   * Splits wildcard team invalidations from per-tool reloads; requires committed DB state first (DF-AGT-45).
   */
  invalidateCommittedBindings({ committed = false, bindings = [] } = {}) {
    if (committed !== true) {
      throw new ArbiterError('ERR_COMMIT_REQUIRED_BEFORE_INVALIDATE', 409, 'Binding changes must be committed before invalidating caches.');
    }
    const wildcardTeams = new Set();
    const contextIds = new Set();
    for (const b of Array.isArray(bindings) ? bindings : []) {
      if (!b?.teamId) continue;
      if (b.toolName === '*') wildcardTeams.add(String(b.teamId));
      else if (b.toolName) contextIds.add(`${b.teamId}::${b.toolName}`);
    }
    return { wildcardTeams: [...wildcardTeams].sort(), contextIds: [...contextIds].sort() };
  }
}

/**
 * Normalizes ACP-to-MCP server descriptors and refuses nested ACP proxies (DF-AGT-51).
 */
export function normalizeAcpMcpServer(server = {}) {
  const kind = String(server?.type || '').toLowerCase();
  if (kind === 'acp') {
    throw new ArbiterError('ERR_ACP_PROXIED_MCP_UNSUPPORTED', 400, 'ACP-proxied MCP servers are not supported.');
  }
  if (!['stdio', 'http', 'sse'].includes(kind)) {
    throw new ArbiterError('ERR_UNSUPPORTED_MCP_TRANSPORT', 400, `Unsupported MCP transport "${kind}".`);
  }
  const name = String(server?.name || '').trim();
  if (!name) throw new ArbiterError('ERR_MCP_SERVER_NAME_REQUIRED', 400, 'MCP server name is required.');
  return { name, transport: kind, command: server.command || null, url: server.url || null };
}
