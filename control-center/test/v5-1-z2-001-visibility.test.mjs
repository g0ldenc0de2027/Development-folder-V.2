import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createControlCenterContext, createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import {
  assertToolVisibilityAllowed,
  evaluateToolPolicyKernel,
} from '../src/core/tool-auth-policy.mjs';
import { createIdeExtAppsTransport } from '../src/ui/transport.mjs';

async function connectPair(t, ctx, options = {}) {
  const server = createControlCenterMcpServer(ctx, options);
  const client = new Client({ name: 'z2-001-test', version: '1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(a);
  await client.connect(b);
  return client;
}

test('Z2-001: unauthenticated MCP model caller is denied app_get_dashboard and receives zero sessionToken', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-z2-001-'));
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ctx = createControlCenterContext({
    pluginRoot: path.resolve('.'),
    dataDir,
    hubRoot: '',
    v2Root: '',
    kbRoot: '',
  });
  const modelClient = await connectPair(t, ctx); // defaults to callerAudience: 'model'

  const dashRes = await modelClient.callTool({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  assert.equal(dashRes.isError, true);
  assert.match(dashRes.structuredContent.error, /TOOL_VISIBILITY_DENIED:app_get_dashboard/);
  assert.equal(JSON.stringify(dashRes).includes(ctx.sessionToken), false);
  assert.equal(Object.hasOwn(dashRes.structuredContent, 'sessionToken'), false);

  const forgedRes = await modelClient.callTool({
    name: 'app_get_dashboard',
    arguments: { skipPrFetch: true, _appToken: 'forged-token-00000000000000000000' },
  });
  assert.equal(forgedRes.isError, true);
  assert.match(forgedRes.structuredContent.error, /TOOL_VISIBILITY_DENIED:app_get_dashboard/);
  assert.equal(JSON.stringify(forgedRes).includes(ctx.sessionToken), false);
});

test('Z2-001: authenticated MCP app callers succeed on app_get_dashboard without disclosing sessionToken', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-z2-001-app-'));
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ctx = createControlCenterContext({
    pluginRoot: path.resolve('.'),
    dataDir,
    hubRoot: '',
    v2Root: '',
    kbRoot: '',
  });

  // Case A: explicit app-audience transport
  const appClient = await connectPair(t, ctx, { callerAudience: 'app' });
  const appDash = await appClient.callTool({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  assert.notEqual(appDash.isError, true);
  assert.equal(Object.hasOwn(appDash.structuredContent, 'sessionToken'), false);
  assert.equal(JSON.stringify(appDash).includes(ctx.sessionToken), false);
  assert.ok(Array.isArray(appDash.structuredContent.modules));

  // Case B: default transport presenting valid out-of-band _appToken
  const modelClient = await connectPair(t, ctx);
  const tokDash = await modelClient.callTool({
    name: 'app_get_dashboard',
    arguments: { skipPrFetch: true, _appToken: ctx.sessionToken },
  });
  assert.notEqual(tokDash.isError, true);
  assert.equal(Object.hasOwn(tokDash.structuredContent, 'sessionToken'), false);
  assert.equal(JSON.stringify(tokDash).includes(ctx.sessionToken), false);
});

test('Z2-001: model caller is denied visibility=["app"] module tools before handler execution', async (t) => {
  const calls = [];
  const registry = createModuleRegistry([
    {
      id: 'vis-test-mod',
      tools: [
        {
          name: 'app_register_extension',
          visibility: ['app'],
          handler: async () => { calls.push('app_register_extension'); return { ok: true }; },
        },
        {
          name: 'app_todo_action',
          visibility: ['app'],
          handler: async () => { calls.push('app_todo_action'); return { ok: true }; },
        },
        {
          name: 'app_template_action',
          visibility: ['app'],
          handler: async () => { calls.push('app_template_action'); return { ok: true }; },
        },
        {
          name: 'app_model_visible_read',
          visibility: ['model', 'app'],
          authPolicy: 'public-read',
          handler: async () => { calls.push('app_model_visible_read'); return { ok: true }; },
        },
      ],
    },
  ]);

  const ctx = {
    registry,
    sessionToken: 'a'.repeat(48),
  };
  const client = await connectPair(t, ctx);

  for (const name of ['app_register_extension', 'app_todo_action', 'app_template_action']) {
    const res = await client.callTool({ name, arguments: {} });
    assert.equal(res.isError, true);
    assert.match(res.structuredContent.error, new RegExp(`TOOL_VISIBILITY_DENIED:${name}`));
  }
  assert.deepEqual(calls, [], 'Handler must never execute for visibility-denied tool calls');

  const allowed = await client.callTool({ name: 'app_model_visible_read', arguments: {} });
  assert.notEqual(allowed.isError, true);
  assert.deepEqual(calls, ['app_model_visible_read']);

  await assert.rejects(
    () => registry.invokeTool('app_register_extension', {}, { ...ctx, callerAudience: 'model' }),
    /TOOL_VISIBILITY_DENIED:app_register_extension/,
  );
  assert.deepEqual(calls, ['app_model_visible_read']);
});

test('Z2-001: model-visible tools succeed without sessionToken disclosure and policy kernel denies mismatch', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-z2-001-model-'));
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ctx = createControlCenterContext({
    pluginRoot: path.resolve('.'),
    dataDir,
    hubRoot: '',
    v2Root: '',
    kbRoot: '',
  });
  const modelClient = await connectPair(t, ctx);

  const openRes = await modelClient.callTool({ name: 'open_control_center', arguments: {} });
  assert.notEqual(openRes.isError, true);
  assert.equal(Object.hasOwn(openRes.structuredContent.dashboard, 'sessionToken'), false);
  assert.equal(JSON.stringify(openRes).includes(ctx.sessionToken), false);

  const statusRes = await modelClient.callTool({ name: 'get_control_center_status', arguments: {} });
  assert.notEqual(statusRes.isError, true);
  assert.equal(JSON.stringify(statusRes).includes(ctx.sessionToken), false);

  const twRes = await modelClient.callTool({ name: 'open_token_watch', arguments: {} });
  assert.notEqual(twRes.isError, true);
  assert.equal(JSON.stringify(twRes).includes(ctx.sessionToken), false);

  assert.throws(
    () => assertToolVisibilityAllowed('app_get_dashboard', ['app'], 'model'),
    /TOOL_VISIBILITY_DENIED/,
  );
  assert.equal(assertToolVisibilityAllowed('app_get_dashboard', ['app'], 'app'), true);
  assert.equal(assertToolVisibilityAllowed('open_control_center', ['model', 'app'], 'model'), true);

  const denyDecision = evaluateToolPolicyKernel({
    toolName: 'app_register_extension',
    args: {},
    visibility: ['app'],
    callerAudience: 'model',
    subject: ctx.policySubject,
    evidence: { emergencyState: 'NORMAL' },
    projectId: ctx.projectId,
  });
  assert.equal(denyDecision.decision, 'DENY');
  assert.deepEqual(denyDecision.reasons, ['TOOL_VISIBILITY_DENIED']);
});

test('Z2-001 Option A: IDE transport never harvests sessionToken from app_get_dashboard and uses out-of-band token', async () => {
  const seen = [];
  const fakeApp = {
    connect: async () => {},
    getHostCapabilities: () => ({}),
    getHostContext: () => ({}),
    callServerTool: async (req) => {
      seen.push(req);
      return { structuredContent: { ok: true, sessionToken: 'should-never-be-cached' } };
    },
  };

  // Without out-of-band token: does NOT call app_get_dashboard first
  const noTok = createIdeExtAppsTransport(fakeApp);
  await noTok.init();
  await noTok.callTool('app_todo_action', { action: 'query' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].name, 'app_todo_action');
  assert.equal(Object.hasOwn(seen[0].arguments, '_appToken'), false);

  // Even after a tool returns a fake sessionToken field, transport does not cache it
  await noTok.callTool('app_todo_action', { action: 'query' });
  assert.equal(Object.hasOwn(seen[1].arguments, '_appToken'), false);

  // With out-of-band appSessionToken: attaches _appToken directly (including app_get_dashboard)
  const withTok = createIdeExtAppsTransport(fakeApp, { appSessionToken: 'oob-secret-token-1234567890123456' });
  await withTok.init();
  await withTok.callTool('app_get_dashboard', { skipPrFetch: true });
  assert.equal(seen[2].name, 'app_get_dashboard');
  assert.equal(seen[2].arguments._appToken, 'oob-secret-token-1234567890123456');
});
