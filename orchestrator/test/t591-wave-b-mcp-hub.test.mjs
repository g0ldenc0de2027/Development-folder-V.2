import test from 'node:test';
import assert from 'node:assert/strict';
import { McpHub, normalizeAcpMcpServer } from '../src/adapters/mcp-hub.mjs';

test('T-591 McpHub tool plugin policy, fail-closed enforcement, commit-before-invalidate & ACP proxy refusal', async () => {
  const hub = new McpHub({ transportFn: async () => ({ ok: true }) });
  const pol = hub.bindToolPluginPolicy({ teamId: 'core', toolName: 'kb_search', pluginId: 'dlp', onError: 'unknown', filters: ['prompt_injection'] });
  assert.equal(pol.onError, 'fail_closed');
  const tool = { name: 'kb_search', description: 'search', inputSchema: {} };
  hub.pinTool('srv', tool);
  await assert.rejects(() => hub.callTool({ serverId: 'srv', tool, teamId: 'core' }), (e) => e.code === 'ERR_MCP_PLUGIN_EVALUATOR_REQUIRED');
  const ok = await hub.callTool({ serverId: 'srv', tool, teamId: 'core', pluginEvaluator: async () => ({ allow: true }) });
  assert.equal(ok.status, 'completed');
  assert.throws(() => hub.invalidateCommittedBindings({ committed: false }), (e) => e.code === 'ERR_COMMIT_REQUIRED_BEFORE_INVALIDATE');
  const inv = hub.invalidateCommittedBindings({ committed: true, bindings: [pol, { teamId: 'ops', toolName: '*' }] });
  assert.deepEqual(inv.wildcardTeams, ['ops']);
  assert.deepEqual(inv.contextIds, ['core::kb_search']);
  assert.throws(() => normalizeAcpMcpServer({ type: 'acp', name: 'loop' }), (e) => e.code === 'ERR_ACP_PROXIED_MCP_UNSUPPORTED');
});
