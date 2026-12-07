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

  async callTool({ serverId, endpointUrl = '', tool, args = {}, timeoutMs = 8000 } = {}) {
    if (!this.isServerRoutable(serverId)) {
      throw new ArbiterError('ERR_MCP_SERVER_QUARANTINED', 403, `MCP server "${serverId}" is quarantined (RED NOT_ROUTABLE).`);
    }
    this.verifyToolIntegrity(serverId, tool);

    let result;
    if (typeof this.transportFn === 'function') {
      result = await this.transportFn({ serverId, endpointUrl, toolName: tool.name, args });
    } else if (endpointUrl) {
      const parsed = new URL(endpointUrl);
      if (parsed.username || parsed.password || (!this.allowInsecureHttp && parsed.protocol !== 'https:')) {
        throw new ArbiterError('ERR_MCP_INSECURE_ENDPOINT', 403, 'MCP HTTP endpoint must use HTTPS without URL credentials.');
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
}
