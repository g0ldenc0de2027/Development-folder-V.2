import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DF_STUDIO_MCP_CATEGORIES,
  DF_STUDIO_MCP_TOOLS,
  DF_STUDIO_READ_TOOLS,
  DF_STUDIO_WRITE_TOOLS,
  sanitizeDfStudioToolArgs,
} from '../src/core/df-studio-mcp-catalog.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createSpecGateSecurityModule } from '../src/modules/spec-gate-security.mjs';
import { buildCommandPaletteItems } from '../src/ui/command-palette.mjs';
import { handleDfStudioMcpAction, renderDfStudioMcpPanel } from '../src/ui/views/df-studio-mcp-panel.mjs';
import { handleDualModeCmdkAction } from '../src/ui/views/dual-mode-click-actions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const V2_ROOT = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..');

test('T-547: catalog matches config/studio-registry.json 41/41 with valid categories and dfIcon IDs', async () => {
  const reg = JSON.parse(await fs.readFile(path.join(V2_ROOT, 'config', 'studio-registry.json'), 'utf8'));
  const regTools = [...reg.mcpTools].sort();
  const catTools = DF_STUDIO_MCP_TOOLS.map((t) => t.name).sort();
  assert.equal(regTools.length, 41);
  assert.deepEqual(catTools, regTools);
  assert.equal(new Set(catTools).size, 41);

  const validCats = new Set(DF_STUDIO_MCP_CATEGORIES.map((c) => c.id));
  assert.equal(validCats.size, 6);
  const iconsSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'df-icons.mjs'), 'utf8');
  for (const c of DF_STUDIO_MCP_CATEGORIES) {
    assert.match(iconsSrc, new RegExp(`['"]?${c.icon}['"]?\\s*:`), `Missing dfIcon '${c.icon}'`);
  }
  for (const t of DF_STUDIO_MCP_TOOLS) {
    assert.ok(validCats.has(t.category), `Invalid category for ${t.name}`);
    assert.ok(t.titleRu && t.descriptionRu, `Missing RU copy for ${t.name}`);
  }
  assert.equal(DF_STUDIO_READ_TOOLS.size, 40);
  assert.deepEqual([...DF_STUDIO_WRITE_TOOLS], ['kb_capture_draft']);
});

test('T-547: Default-Deny auth classifies list_catalog, all 40 read/preview tools, kb_capture_draft, and unknowns', () => {
  assert.equal(resolveToolAuthClass('app_df_studio_mcp_action', { action: 'list_catalog' }).authClass, 'public-read');
  for (const name of DF_STUDIO_READ_TOOLS) {
    assert.equal(
      resolveToolAuthClass('app_df_studio_mcp_action', { action: 'invoke_tool', tool: name }).authClass,
      'public-read',
      `Expected public-read for ${name}`,
    );
  }
  assert.equal(
    resolveToolAuthClass('app_df_studio_mcp_action', { action: 'invoke_tool', tool: 'kb_capture_draft' }).authClass,
    'confirmed-write',
  );
  assert.equal(
    resolveToolAuthClass('app_df_studio_mcp_action', { action: 'invoke_tool', tool: 'unknown_evil_tool' }).authClass,
    'authenticated-write',
  );
  assert.equal(
    resolveToolAuthClass('app_df_studio_mcp_action', { action: '__unknown_action__' }).authClass,
    'authenticated-write',
  );
});

test('T-547: sanitizeDfStudioToolArgs drops unknown/prototype keys and rejects invalid inputs', () => {
  const clean = sanitizeDfStudioToolArgs('kb_recall', {
    query: 'worktree',
    limit: '5',
    includeShared: 'true',
    __proto__: { polluted: true },
    extraInjected: 'ignored',
  });
  assert.deepEqual(clean, { query: 'worktree', limit: 5, includeShared: true });
  assert.equal(Object.hasOwn(clean, 'extraInjected'), false);

  assert.throws(() => sanitizeDfStudioToolArgs('kb_recall', { query: '' }), /REQUIRED_ARG_MISSING/);
  assert.throws(() => sanitizeDfStudioToolArgs('kb_recall', { query: 'ok\x00bad' }), /INVALID_CONTROL_CHAR/);
  assert.throws(() => sanitizeDfStudioToolArgs('kb_recall', { query: 'ok', limit: 999 }), /INVALID_INT_ARG/);
  assert.throws(() => sanitizeDfStudioToolArgs('doctor_report', { mode: 'bogus' }), /INVALID_ENUM_ARG/);
  assert.throws(() => sanitizeDfStudioToolArgs('task_get_context', { taskId: 'x'.repeat(30) }), /ARG_TOO_LONG/);
  assert.deepEqual(sanitizeDfStudioToolArgs('project_scaffold_preview', { name: 'app', profiles: 'ts-web, py-api' }).profiles, ['ts-web', 'py-api']);
});

test('T-547: live stdio JSON-RPC bridge runs profiles_catalog and kb_ingest_capabilities via scripts/df-mcp.ps1', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-mcp-cockpit-'));
  try {
    const mod = createSpecGateSecurityModule();
    const tool = mod.tools.find((t) => t.name === 'app_df_studio_mcp_action');
    assert.ok(tool, 'app_df_studio_mcp_action must be registered');
    const ctx = {
      roots: { v2Root: V2_ROOT, devFolderRoot: tmp, dataDir: tmp },
      store: { async appendOperatorAudit() { return true; } },
    };

    const listRes = await tool.handler({ action: 'list_catalog' }, ctx);
    assert.equal(listRes.ok, true);
    assert.equal(listRes.totalCount, 41);

    const profRes = await tool.handler({ action: 'invoke_tool', tool: 'profiles_catalog', targetId: 'v2:main', params: {} }, ctx);
    assert.equal(profRes.ok, true, `profiles_catalog failed: ${profRes.error || profRes.rawText}`);
    assert.ok(profRes.data && Array.isArray(profRes.data.profiles), 'Expected profiles array from live df-mcp');

    const capRes = await tool.handler({ action: 'invoke_tool', tool: 'kb_ingest_capabilities', targetId: 'v2:main', params: {} }, ctx);
    assert.equal(capRes.ok, true, `kb_ingest_capabilities failed: ${capRes.error || capRes.rawText}`);
    assert.ok(capRes.data, 'Expected JSON data from kb_ingest_capabilities');

    const hoRes = await tool.handler({ action: 'invoke_tool', tool: 'handover_preview', targetId: 'v2:main', params: {} }, ctx);
    assert.equal(hoRes.ok, true, `handover_preview failed: ${hoRes.error || hoRes.rawText}`);
    assert.equal(hoRes.data?.status, 'dry_run');

    const badRes = await tool.handler({ action: 'invoke_tool', tool: 'no_such_tool', params: {} }, ctx);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.recoverable, true);
    assert.equal(badRes.code, 'UNKNOWN_DF_STUDIO_MCP_TOOL');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test('T-547: UI renders ARIA, zero style=, escapes XSS, gates kb_capture_draft, filters Ctrl+K in Desktop & passes ds:audit 10/10', async () => {
  const html = renderDfStudioMcpPanel({
    dashboard: {
      summaries: {
        'spec-gate-security': {
          targets: [{ id: 'v2:main', label: '<script>alert(1)</script>' }],
          dfStudioMcp: { totalCount: 41, categories: DF_STUDIO_MCP_CATEGORIES, tools: DF_STUDIO_MCP_TOOLS },
        },
      },
    },
    dfMcp: {
      category: 'kb',
      query: '',
      selectedTool: 'kb_capture_draft',
      confirmTool: 'kb_capture_draft',
      lastInvocation: { ok: false, tool: 'kb_capture_draft', error: '<img src=x onerror=1>', durationMs: 12 },
    },
  });
  assert.equal(html.includes('style='), false);
  assert.equal(html.includes('role="region"'), true);
  assert.equal(html.includes('aria-label="DF Studio MCP Cockpit"'), true);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x onerror=1>'), false);
  assert.equal(html.includes('data-dfmcp-confirm="true"'), true);

  // Confirm write-gated action requires second step
  const calls = [];
  const state = {
    dashboard: { summaries: { 'spec-gate-security': { dfStudioMcp: { totalCount: 41, categories: DF_STUDIO_MCP_CATEGORIES, tools: DF_STUDIO_MCP_TOOLS } } } },
    dfMcp: { selectedTool: 'kb_capture_draft', paramsByTool: { kb_capture_draft: { title: 't', text: 'x', source: 's', scope: 'p', author: 'a', runtime: 'r' } } },
  };
  await handleDfStudioMcpAction('dfmcp-run', { dataset: { tool: 'kb_capture_draft' } }, {
    state,
    transport: { async callTool(n, p) { calls.push([n, p]); return { ok: true }; } },
  });
  assert.equal(calls.length, 0);
  assert.equal(state.dfMcp.confirmTool, 'kb_capture_draft');

  // Ctrl+K visibility web vs Desktop
  const webItems = buildCommandPaletteItems({ hostMode: 'web', modules: [], groups: [] });
  const deskItems = buildCommandPaletteItems({ hostMode: 'desktop', modules: [], groups: [] });
  assert.ok(webItems.some((i) => i.kind === 'open-df-studio-mcp'));
  assert.ok(!deskItems.some((i) => i.kind === 'open-df-studio-mcp'));

  const blocked = { viewMode: 'minimal', dashboard: { hostMode: 'desktop' } };
  await handleDualModeCmdkAction('open-df-studio-mcp', {}, {
    state: blocked,
    setActiveTab() { throw new Error('must not switch tab in Desktop mode'); },
    render() {},
  });
  assert.equal(blocked.viewMode, 'minimal');

  // DF Design Studio audit must score 10.0/10 [PREMIUM]
  const out = execFileSync(process.execPath, [
    path.join(CC_ROOT, 'design-system', 'validate.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'df-studio-mcp-panel.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'mimo-gateway-panel.mjs'),
  ], { encoding: 'utf8' });
  assert.match(out, /10\.0\/10|10\/10/);
  assert.match(out, /PREMIUM/i);
});

test('T-614 IMP-0339 (DF-F01): registry.invokeTool accepts non-empty params and enforces additionalProperties map schemas', async () => {
  const seenArgs = [];
  const baseMod = createSpecGateSecurityModule();
  const baseTool = baseMod.tools.find((t) => t.name === 'app_df_studio_mcp_action');
  assert.ok(baseTool);

  const registry = createModuleRegistry([
    {
      id: 'spec-gate-security',
      tools: [
        {
          ...baseTool,
          async handler(args) {
            seenArgs.push(args);
            return { ok: true, echoed: args };
          },
        },
        {
          name: 'app_map_schema_probe',
          authPolicy: 'public-read',
          inputSchema: {
            type: 'object',
            properties: {
              counts: {
                type: 'object',
                additionalProperties: { type: 'number', minimum: 0 },
              },
              openBag: {
                type: 'object',
                additionalProperties: true,
              },
            },
            additionalProperties: false,
          },
          async handler(args) {
            return { ok: true, args };
          },
        },
      ],
    },
  ]);

  const ctx = { sessionToken: 'tok-r0a' };
  const invoked = await registry.invokeTool(
    'app_df_studio_mcp_action',
    { action: 'invoke_tool', tool: 'kb_recall', targetId: 'v2:main', params: { query: 'worktree', limit: 3 } },
    ctx,
  );
  assert.equal(invoked.ok, true);
  assert.deepEqual(seenArgs[0].params, { query: 'worktree', limit: 3 });

  const mapOk = await registry.invokeTool('app_map_schema_probe', { counts: { a: 1, b: 2 }, openBag: { any: 'val' } }, ctx);
  assert.equal(mapOk.ok, true);
  await assert.rejects(
    () => registry.invokeTool('app_map_schema_probe', { counts: { bad: 'nope' } }, ctx),
    /INVALID_TOOL_ARGS:app_map_schema_probe:counts\.bad must be a finite number/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_map_schema_probe', { counts: { ok: 1 }, rogue: true }, ctx),
    /UNKNOWN_PROPERTY:rogue/,
  );
});
