import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  BUILTIN_TOOL_AUTH_MANIFEST,
  getAuthManifestKeys,
  resolveToolAuthClass,
} from '../src/core/tool-auth-policy.mjs';
import { createModuleRegistry, validateToolArgs } from '../src/modules/registry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulesDir = path.resolve(__dirname, '../src/modules');

test('Default-Deny manifest covers 100% of Control Center module tools', () => {
  const registeredNames = [];
  for (const file of fs.readdirSync(modulesDir).filter((f) => f.endsWith('.mjs') && f !== 'registry.mjs').sort()) {
    const src = fs.readFileSync(path.join(modulesDir, file), 'utf8');
    const re = /name:\s*['"](app_[a-z0-9_]+)['"]/g;
    let m;
    while ((m = re.exec(src))) registeredNames.push(m[1]);
  }
  const manifestSet = new Set(getAuthManifestKeys());
  const missing = registeredNames.filter((n) => !manifestSet.has(n.toLowerCase()));
  assert.ok(registeredNames.length >= 30, `Expected >= 30 tools, got ${registeredNames.length}`);
  assert.deepEqual(missing, [], `Tools missing from Default-Deny manifest: ${missing.join(', ')}`);
});

test('CC-01 & Default-Deny: mutating and unknown (tool, action) fail closed without token or with foreign token', async () => {
  const sideEffects = [];
  const registry = createModuleRegistry([
    {
      id: 'mod-auth-test',
      tools: [
        {
          name: 'app_design_system_action',
          inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
          handler: async (args) => { sideEffects.push(`ds:${args.action}`); return { ok: true }; },
        },
        {
          name: 'app_kb_action',
          inputSchema: { type: 'object', properties: { action: { type: 'string' }, dryRun: { type: 'boolean' } } },
          handler: async (args) => { sideEffects.push(`kb:${args.action}`); return { ok: true }; },
        },
        {
          name: 'app_brand_new_unclassified',
          inputSchema: { type: 'object', properties: {} },
          handler: async () => { sideEffects.push('unclassified'); return { ok: true }; },
        },
      ],
    },
  ]);
  const ctx = { sessionToken: 'valid-secret-token-123456' };

  // 1. CC-01: set_preferences & set_advisor_decision require token
  await assert.rejects(() => registry.invokeTool('app_design_system_action', { action: 'set_preferences' }, ctx), /WRITE_ACTION_UNAUTHORIZED/);
  await assert.rejects(() => registry.invokeTool('app_design_system_action', { action: 'set_advisor_decision', _appToken: 'wrong-token' }, ctx), /WRITE_ACTION_UNAUTHORIZED/);
  await assert.rejects(() => registry.invokeTool('app_design_system_action', { action: '__unknown_action__' }, ctx), /WRITE_ACTION_UNAUTHORIZED/);

  // 2. Unknown sub-action on multi-action tool fails closed
  await assert.rejects(() => registry.invokeTool('app_kb_action', { action: '__evil_mutation__' }, ctx), /WRITE_ACTION_UNAUTHORIZED/);

  // 3. Unclassified dynamically registered tool fails closed and increments audit counter
  await assert.rejects(() => registry.invokeTool('app_brand_new_unclassified', {}, ctx), /WRITE_ACTION_UNAUTHORIZED/);
  assert.equal(sideEffects.length, 0, 'No side effect may run on unauthorized invocation');
  const rep = registry.getAuthCoverageReport();
  assert.deepEqual(rep.unclassifiedTools, ['app_brand_new_unclassified']);
  assert.equal(rep.auditUnclassifiedCalls, 1);

  // 4. Valid token allows authorized call
  const ok = await registry.invokeTool('app_design_system_action', { action: 'set_preferences', _appToken: ctx.sessionToken }, ctx);
  assert.equal(ok.ok, true);
  assert.deepEqual(sideEffects, ['ds:set_preferences']);
});

test('Case-folded duplicate tool registration is rejected', () => {
  assert.throws(() => createModuleRegistry([
    {
      id: 'm1',
      tools: [{ name: 'app_Alpha_Tool', handler: async () => ({ ok: true }) }],
    },
    {
      id: 'm2',
      tools: [{ name: 'app_alpha_tool', handler: async () => ({ ok: true }) }],
    },
  ]), /DUPLICATE_TOOL_NAME/);
});

test('Per-module authPolicy declaration overrides default-deny cleanly', async () => {
  let called = 0;
  const registry = createModuleRegistry([
    {
      id: 'mod-declared',
      tools: [
        {
          name: 'app_custom_safe_read',
          authPolicy: 'public-read',
          handler: async () => { called++; return { ok: true }; },
        },
        {
          name: 'app_custom_confirmed',
          authPolicy: 'confirmed-write',
          handler: async () => { called++; return { ok: true }; },
        },
      ],
    },
  ]);
  const ctx = { sessionToken: 'tok-xyz' };
  const r = await registry.invokeTool('app_custom_safe_read', {}, ctx);
  assert.equal(r.ok, true);
  assert.equal(called, 1);
  await assert.rejects(() => registry.invokeTool('app_custom_confirmed', { _appToken: 'tok-xyz' }, ctx), /CONFIRMATION_REQUIRED/);
  assert.equal(called, 1);
  const r2 = await registry.invokeTool('app_custom_confirmed', { _appToken: 'tok-xyz', confirmAction: true }, ctx);
  assert.equal(r2.ok, true);
  assert.equal(called, 2);
  const rep = registry.getAuthCoverageReport();
  assert.equal(rep.moduleCovered, 2);
  assert.equal(rep.coveragePct, 100);
});

test('Invalid per-module auth class throws at registration', () => {
  assert.throws(() => createModuleRegistry([
    {
      id: 'mod-bad-policy',
      tools: [{ name: 'app_bad', authPolicy: 'super-admin', handler: async () => ({}) }],
    },
  ]), /INVALID_TOOL_AUTH_CLASS/);
  assert.equal(resolveToolAuthClass('app_does_not_exist', {}).authClass, 'authenticated-write');
  assert.ok(Object.isFrozen(BUILTIN_TOOL_AUTH_MANIFEST));
});

test('validateToolArgs rejects NaN, Infinity, unknown keys, wrong types, and oversized arrays/strings', () => {
  const schema = {
    type: 'object',
    required: ['count'],
    properties: {
      count: { type: 'number', minimum: 0, maximum: 10 },
      label: { type: 'string', maxLength: 5 },
      items: { type: 'array', maxItems: 2, items: { type: 'integer' } },
    },
  };
  assert.throws(() => validateToolArgs('t', schema, { count: Number.NaN }), /finite number/);
  assert.throws(() => validateToolArgs('t', schema, { count: Number.POSITIVE_INFINITY }), /finite number/);
  assert.throws(() => validateToolArgs('t', schema, { count: 1, extra: true }), /UNKNOWN_PROPERTY/);
  assert.throws(() => validateToolArgs('t', schema, { count: 1, label: '123456' }), /maxLength/);
  assert.throws(() => validateToolArgs('t', schema, { count: 1, items: [1, 2, 3] }), /maxItems/);
  assert.deepEqual(validateToolArgs('t', schema, { count: 5, label: 'ok', items: [1, 2] }), { count: 5, label: 'ok', items: [1, 2] });
  const uniqSchema = { type: 'object', properties: { rows: { type: 'array', uniqueItems: true } } };
  assert.throws(
    () => validateToolArgs('t', uniqSchema, { rows: [{ a: 1, b: 2 }, { b: 2, a: 1 }] }),
    /unique items/,
  );
  assert.doesNotThrow(() => validateToolArgs('t', uniqSchema, { rows: [{ a: 1, b: 2 }, { a: 1, b: 3 }] }));
});

test('Atomic module registration leaves zero partial state on error & invalid policy lowers coverage', () => {
  const registry = createModuleRegistry([]);
  assert.throws(() => registry.register({
    id: 'atomic-fail-mod',
    tools: [
      { name: 'app_first_valid', authPolicy: 'public-read', handler: async () => ({ ok: true }) },
      { name: 'app_second_invalid', authPolicy: 'not-a-class', handler: async () => ({ ok: true }) },
    ],
  }), /INVALID_TOOL_AUTH_CLASS/);
  assert.equal(registry.hasTool('app_first_valid'), false, 'Partial tool registration must roll back');
  assert.equal(registry.modulesById.has('atomic-fail-mod'), false, 'Rejected module ID must not remain occupied');

  registry.register({
    id: 'bad-dyn-policy-mod',
    tools: [
      { name: 'app_dyn_bad_policy', authPolicy: () => 'invalid-runtime-class', handler: async () => ({ ok: true }) },
    ],
  });
  const rep = registry.getAuthCoverageReport();
  assert.deepEqual(rep.unclassifiedTools, ['app_dyn_bad_policy']);
  assert.equal(rep.coveragePct, 0);
});

test('MiMo contacts and reply require a token without write confirmation', async () => {
  const name = 'app_mimo_desktop_gateway';
  const registry = createModuleRegistry([{ id: 'gateway', tools: [{
    name, inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
    handler: async () => true,
  }] }]);
  const ctx = { sessionToken: 'local-session' };
  for (const action of ['contacts', 'reply']) {
    assert.equal(resolveToolAuthClass(name, { action }).authClass, 'authenticated-read');
    await assert.rejects(registry.invokeTool(name, { action }, ctx), /UNAUTHORIZED/);
    assert.equal(await registry.invokeTool(name, { action, _appToken: ctx.sessionToken }, ctx), true);
  }
});

test('a module cannot downgrade built-in confirmation to public read', async () => {
  const name = 'app_rebuild_panel';
  const registry = createModuleRegistry([{ id: 'panel', tools: [
    { name, authPolicy: 'public-read', handler: async () => true },
  ] }]);
  const ctx = { sessionToken: 'local-session' };
  await assert.rejects(registry.invokeTool(name, {}, ctx), /UNAUTHORIZED/);
  await assert.rejects(registry.invokeTool(name, { _appToken: ctx.sessionToken }, ctx), /CONFIRMATION_REQUIRED/);
});

test('extension confirmation follows the current ctrl03Safe flag after authentication', async () => {
  const name = 'app_run_extension';
  const registry = createModuleRegistry([{ id: 'extensions', tools: [{
    name, inputSchema: { type: 'object', properties: { extensionId: { type: 'string' } } },
    handler: async () => true,
  }] }]);
  const extension = { id: 'local', ctrl03Safe: true };
  const ctx = { sessionToken: 'local-session', store: {
    async readRepoExtensions() { return { extensions: [extension] }; },
    async readControlConfig() { return {}; },
  } };
  const args = { extensionId: extension.id, _appToken: ctx.sessionToken };
  await assert.rejects(registry.invokeTool(name, { extensionId: extension.id }, ctx), /UNAUTHORIZED/);
  assert.equal(await registry.invokeTool(name, args, ctx), true);
  extension.ctrl03Safe = false;
  await assert.rejects(registry.invokeTool(name, args, ctx), /CONFIRMATION_REQUIRED/);
  assert.equal(await registry.invokeTool(name, { ...args, confirmAction: true }, ctx), true);
});

test('T-614 registry mutation kills: pattern cache refresh on source change and cyclic/null schema guards', () => {
  const dynSchema = {
    type: 'object',
    properties: {
      code: { type: 'string', pattern: '^[a-z]+$' },
    },
    additionalProperties: false,
  };
  assert.deepEqual(validateToolArgs('t_pat', dynSchema, { code: 'abc' }), { code: 'abc' });
  assert.throws(() => validateToolArgs('t_pat', dynSchema, { code: '123' }), /does not match pattern/);
  // Mutating schema.pattern must invalidate cached RegExp instead of reusing stale match
  dynSchema.properties.code.pattern = '^[0-9]+$';
  assert.deepEqual(validateToolArgs('t_pat', dynSchema, { code: '123' }), { code: '123' });
  assert.throws(() => validateToolArgs('t_pat', dynSchema, { code: 'abc' }), /does not match pattern/);

  // Cyclic schema + null child schema must register without infinite recursion or crash
  const cyclic = { type: 'object', properties: { empty: null }, additionalProperties: false };
  cyclic.properties.self = cyclic;
  const reg = createModuleRegistry([{
    id: 'cyc-mod',
    tools: [{ name: 'app_cyc_tool', authPolicy: 'public-read', inputSchema: cyclic, handler: async () => true }],
  }]);
  assert.equal(reg.hasTool('app_cyc_tool'), true);
});
