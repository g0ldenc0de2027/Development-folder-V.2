import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  TOKEN_WATCH_RESOURCE_URI,
  UI_RESOURCE_URI,
  createControlCenterContext,
  createControlCenterMcpServer,
  injectAppTokenMeta,
} from '../src/server/mcp-server.mjs';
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

test('S1-01 (IMP-0468): retained df://evidence/* enforces tool visibility and caller audience', async (t) => {
  const prevRetain = process.env.DF_MCP_RETAIN_EVIDENCE;
  delete process.env.DF_MCP_RETAIN_EVIDENCE;
  t.after(() => {
    if (prevRetain === undefined) delete process.env.DF_MCP_RETAIN_EVIDENCE;
    else process.env.DF_MCP_RETAIN_EVIDENCE = prevRetain;
  });

  const secretPayload = 'APP_ONLY_SECRET_'.repeat(2000);
  const publicPayload = 'MODEL_VISIBLE_DATA_'.repeat(2000);
  const registry = createModuleRegistry([
    {
      id: 's1-01-evidence-mod',
      tools: [
        {
          name: 'app_large_secret_tool',
          visibility: ['app'],
          authPolicy: 'authenticated-read',
          handler: async () => ({ ok: true, secret: secretPayload }),
        },
        {
          name: 'app_large_model_tool',
          visibility: ['model', 'app'],
          authPolicy: 'public-read',
          handler: async () => ({ ok: true, data: publicPayload }),
        },
      ],
    },
  ]);

  const ctx = {
    registry,
    sessionToken: 'b'.repeat(48),
  };

  // Case A: default model transport where app caller authenticated via _appToken
  const modelClient = await connectPair(t, ctx);
  const appCallRes = await modelClient.callTool({
    name: 'app_large_secret_tool',
    arguments: { _appToken: ctx.sessionToken },
  });
  assert.notEqual(appCallRes.isError, true);
  const appRetainedUri = appCallRes.structuredContent?.retainedEvidence?.uri;
  assert.match(appRetainedUri || '', /^df:\/\/evidence\//);

  const modelListed = await modelClient.listResources();
  assert.equal(modelListed.resources.some((r) => r.uri === appRetainedUri), false);

  await assert.rejects(
    () => modelClient.readResource({ uri: appRetainedUri }),
    /EVIDENCE_VISIBILITY_DENIED:app_large_secret_tool/,
  );

  // Authorized app read via _meta._appToken succeeds
  const appTokenRead = await modelClient.readResource({
    uri: appRetainedUri,
    _meta: { _appToken: ctx.sessionToken },
  });
  assert.ok(appTokenRead.contents?.[0]?.text.includes('APP_ONLY_SECRET_'));

  // Model-visible retained evidence IS listed and readable by modelClient
  const pubCallRes = await modelClient.callTool({ name: 'app_large_model_tool', arguments: {} });
  assert.notEqual(pubCallRes.isError, true);
  const pubRetainedUri = pubCallRes.structuredContent?.retainedEvidence?.uri;
  assert.match(pubRetainedUri || '', /^df:\/\/evidence\//);
  const modelListedAfter = await modelClient.listResources();
  assert.equal(modelListedAfter.resources.some((r) => r.uri === pubRetainedUri), true);
  assert.equal(modelListedAfter.resources.some((r) => r.uri === appRetainedUri), false);
  const pubRead = await modelClient.readResource({ uri: pubRetainedUri });
  assert.ok(pubRead.contents?.[0]?.text.includes('MODEL_VISIBLE_DATA_'));

  // Case B: dedicated app-audience transport lists and reads its retained app-only evidence
  const appClient = await connectPair(t, ctx, { callerAudience: 'app' });
  const appOnlyRes = await appClient.callTool({ name: 'app_large_secret_tool', arguments: { _appToken: ctx.sessionToken } });
  assert.notEqual(appOnlyRes.isError, true);
  const appOnlyUri = appOnlyRes.structuredContent?.retainedEvidence?.uri;
  assert.match(appOnlyUri || '', /^df:\/\/evidence\//);
  const appListed = await appClient.listResources();
  assert.equal(appListed.resources.some((r) => r.uri === appOnlyUri), true);
  const appRead = await appClient.readResource({ uri: appOnlyUri });
  assert.ok(appRead.contents?.[0]?.text.includes('APP_ONLY_SECRET_'));
});

test('T-626: injectAppTokenMeta injects safe token meta without altering CSP/script tags', () => {
  const sample = '<!doctype html><html><head>\n  <meta http-equiv="Content-Security-Policy" content="script-src \'sha256-abc=\'" />\n  <meta name="df-app-token" content="stale-token-000000" />\n</head><body><script type="module">console.log(1)</script></body></html>';
  const tok = 'valid_Token-1234.567890';
  const out = injectAppTokenMeta(sample, tok);
  assert.equal(out.includes(`<meta name="df-app-token" content="${tok}" />`), true);
  assert.equal(out.includes('stale-token-000000'), false);
  assert.equal(out.includes("script-src 'sha256-abc='"), true);
  assert.equal(out.includes('<script type="module">console.log(1)</script>'), true);

  // Reject unsafe token strings (attribute/HTML injection or too short)
  assert.equal(injectAppTokenMeta(sample, 'bad"token<script>alert(1)</script>'), sample);
  assert.equal(injectAppTokenMeta(sample, 'short'), sample);
  assert.equal(injectAppTokenMeta(sample, ''), sample);
});

test('T-626: ReadResource(ui://) injects df-app-token so IDE transport authenticates dashboard and L3 approve', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t626-ui-tok-'));
  const pluginRoot = path.join(dir, 'plugin');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(pluginRoot, 'dist'), { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const htmlFixture = '<!doctype html><html><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="script-src \'sha256-xyz=\'" /></head><body><script type="module">/*ok*/</script></body></html>';
  await fs.writeFile(path.join(pluginRoot, 'dist', 'app.html'), htmlFixture, 'utf8');
  await fs.writeFile(path.join(pluginRoot, 'dist', 'token-watch.html'), htmlFixture, 'utf8');

  const ctx = createControlCenterContext({
    pluginRoot,
    dataDir,
    hubRoot: '',
    v2Root: '',
    kbRoot: '',
  });
  const modelClient = await connectPair(t, ctx);

  for (const uri of [UI_RESOURCE_URI, TOKEN_WATCH_RESOURCE_URI]) {
    const res = await modelClient.readResource({ uri });
    const text = res.contents?.[0]?.text || '';
    assert.ok(text.includes(`<meta name="df-app-token" content="${ctx.sessionToken}" />`), `missing df-app-token in ${uri}`);
    assert.ok(text.includes("script-src 'sha256-xyz='"), `CSP mutated in ${uri}`);
  }

  // Extract token from ReadResource(UI_RESOURCE_URI) and drive IDE transport end-to-end
  const uiHtml = (await modelClient.readResource({ uri: UI_RESOURCE_URI })).contents[0].text;
  const match = uiHtml.match(/<meta name="df-app-token" content="([^"]+)" \/>/);
  assert.ok(match && match[1]);

  // Seed a real L3 finding in IJ so approve_l3_gate runs end-to-end through the real auth + policy kernel
  const added = await modelClient.callTool({
    name: 'app_improvement_journal_action',
    arguments: {
      action: 'add_finding',
      projectId: 'v2:main',
      projectName: 'Development folder V.2',
      title: 'T-626 synthetic L3 approval check',
      description: 'Verifies IDE UI token authenticates approve_l3_gate',
      category: 'security',
      severity: 'P0',
      _appToken: match[1],
    },
  });
  assert.notEqual(added.isError, true);
  const impId = added.structuredContent?.item?.id;
  assert.ok(impId);

  const transport = createIdeExtAppsTransport({
    connect: async () => {},
    getHostCapabilities: () => ({}),
    getHostContext: () => ({}),
    callServerTool: ({ name, arguments: a }) => modelClient.callTool({ name, arguments: a }),
  }, { appSessionToken: match[1] });
  await transport.init();

  const dash = await transport.callTool('app_get_dashboard', { skipPrFetch: true });
  assert.ok(Array.isArray(dash.modules));
  assert.equal(Object.hasOwn(dash, 'sessionToken'), false);

  const approved = await transport.callTool('app_improvement_journal_action', {
    action: 'approve_l3_gate',
    id: impId,
    status: 'fixed',
    guardTest: 'control-center/test/v5-1-z2-001-visibility.test.mjs',
    confirmAction: true,
  });
  assert.equal(approved.ok, true);
  assert.equal(approved.item?.status, 'fixed');
  assert.equal(approved.item?.l3Approved, true);

  // Tool results for open_control_center and get_control_center_status still NEVER leak sessionToken
  const openRes = await modelClient.callTool({ name: 'open_control_center', arguments: {} });
  assert.equal(JSON.stringify(openRes).includes(ctx.sessionToken), false);
  const statusRes = await modelClient.callTool({ name: 'get_control_center_status', arguments: {} });
  assert.equal(JSON.stringify(statusRes).includes(ctx.sessionToken), false);
});
