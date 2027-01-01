import { discoverWorkspaceTargets } from '../core/df-runner.mjs';
import { redactSecrets } from '../core/redaction.mjs';
import {
  assertToolVisibilityAllowed,
  evaluateToolPolicyKernel,
  normalizeCallerAudience,
  normalizeToolName,
  requiresAppToken,
  requiresExtensionConfirmation,
  resolveToolAuthClass,
  timingSafeTokenMatch,
  validateToolAuthPolicyDeclaration,
} from '../core/tool-auth-policy.mjs';

// Only module-owned schemas supply expressions. Never compile tool arguments.
const patterns = new WeakMap();

function schemaPattern(toolName, schema) {
  const source = schema.pattern;
  const cached = patterns.get(schema);
  if (cached && cached.source === source) return cached.expression;
  if (typeof source === 'string' && schema.type === 'string') {
    try {
      const expression = new RegExp(source, 'u');
      patterns.set(schema, { source, expression });
      return expression;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new Error(`INVALID_TOOL_SCHEMA:${toolName}:pattern`);
}

const UNSUPPORTED_TOOL_SCHEMA_KEYWORDS = Object.freeze(['oneOf', 'anyOf', 'allOf', '$ref']);

function schemaDeepEqual(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!schemaDeepEqual(a[i], b[i])) return false;
      }
      return true;
    }
    const keysA = Object.keys(a);
    if (keysA.length !== Object.keys(b).length) return false;
    for (const k of keysA) {
      if (!Object.hasOwn(b, k) || !schemaDeepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return Number.isNaN(a) && Number.isNaN(b);
}

function checkSchemaPatterns(toolName, schema, seen = new WeakSet()) {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return;
  seen.add(schema);
  for (const kw of UNSUPPORTED_TOOL_SCHEMA_KEYWORDS) {
    if (Object.hasOwn(schema, kw)) {
      throw new Error(`INVALID_TOOL_SCHEMA:${toolName}:unsupported keyword ${kw}`);
    }
  }
  if (Object.hasOwn(schema, 'pattern')) schemaPattern(toolName, schema);
  for (const child of Object.values(schema.properties ?? {})) checkSchemaPatterns(toolName, child, seen);
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    checkSchemaPatterns(toolName, schema.additionalProperties, seen);
  }
  checkSchemaPatterns(toolName, schema.items, seen);
}

function validateSchemaValue(toolName, schema, value, propPath = '') {
  if (!schema || typeof schema !== 'object' || value === undefined) return;
  const label = propPath || '<root>';
  const expectedType = schema.type;

  if (expectedType === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be an object`);
    }
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (value[reqKey] === undefined || value[reqKey] === null) {
          throw new Error(`INVALID_TOOL_ARGS:${toolName}:missing required field ${reqKey}`);
        }
      }
    }
    const props = schema.properties || {};
    const addProps = schema.additionalProperties;
    for (const key of Object.keys(value)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) continue;
      const keyPath = propPath ? `${propPath}.${key}` : key;
      if (addProps === false || addProps === undefined) {
        throw new Error(`INVALID_TOOL_ARGS:${toolName}:UNKNOWN_PROPERTY:${keyPath}`);
      }
      if (addProps && typeof addProps === 'object') {
        validateSchemaValue(toolName, addProps, value[key], keyPath);
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (value[key] !== undefined) {
        validateSchemaValue(toolName, propSchema, value[key], propPath ? `${propPath}.${key}` : key);
      }
    }
  } else if (expectedType === 'string') {
    if (typeof value !== 'string') {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be a string`);
    }
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} shorter than minLength`);
    }
    const maxLen = typeof schema.maxLength === 'number' ? schema.maxLength : 65536;
    if (value.length > maxLen) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} exceeds maxLength`);
    }
    if (Object.hasOwn(schema, 'pattern') && !schemaPattern(toolName, schema).test(value)) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} does not match pattern`);
    }
  } else if (expectedType === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be a boolean`);
    }
  } else if (expectedType === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be an integer`);
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} below minimum`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} exceeds maximum`);
    }
  } else if (expectedType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be a finite number`);
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} below minimum`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} exceeds maximum`);
    }
  } else if (expectedType === 'array') {
    if (!Array.isArray(value)) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be an array`);
    }
    const maxItems = typeof schema.maxItems === 'number' ? schema.maxItems : 500;
    if (value.length > maxItems) {
      throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} exceeds maxItems`);
    }
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (schemaDeepEqual(value[i], value[j])) {
            throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must contain unique items`);
          }
        }
      }
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateSchemaValue(toolName, schema.items, value[i], `${label}[${i}]`);
      }
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new Error(`INVALID_TOOL_ARGS:${toolName}:${label} must be one of [${schema.enum.join(', ')}]`);
  }
}

export function validateToolArgs(toolName, schema, rawArgs = {}) {
  const input = rawArgs == null ? {} : rawArgs;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`INVALID_TOOL_ARGS:${toolName}:arguments must be an object`);
  }
  if (input._appToken !== undefined && typeof input._appToken !== 'string') {
    throw new Error(`INVALID_TOOL_ARGS:${toolName}:_appToken must be a string`);
  }
  if (input.confirmAction !== undefined && typeof input.confirmAction !== 'boolean') {
    throw new Error(`INVALID_TOOL_ARGS:${toolName}:confirmAction must be a boolean`);
  }
  const cleanArgs = { ...input };
  delete cleanArgs._appToken;
  delete cleanArgs.confirmAction;
  validateSchemaValue(toolName, schema || { type: 'object', properties: {} }, cleanArgs);
  return cleanArgs;
}

/**
 * Central pluggable module registry for DF Control Center.
 * Adding a new module = implement the ControlModule contract and register it here.
 */
export class ModuleRegistry {
  constructor(modules = []) {
    this.modules = [];
    this.modulesById = new Map();
    this.toolToHandler = new Map();
    this.toolNamesNormalized = new Set();
    this.toolDefinitions = [];
    this.auditUnclassifiedCalls = 0;

    for (const mod of modules) {
      this.register(mod);
    }
  }

  register(mod) {
    const id = mod?.id;
    if (!id) throw new Error('MODULE_MISSING_ID');
    if (this.modulesById.has(id)) throw new Error(`DUPLICATE_MODULE_ID:${id}`);

    // Validate ALL tools (authPolicy + schema patterns + normalized duplicates) before publishing any state.
    const pending = new Map();
    const batchNamesNorm = new Set();
    const tools = mod.tools;
    for (const tool of Array.isArray(tools) ? tools : []) {
      const name = tool?.name;
      const handler = tool?.handler;
      if (!name || typeof handler !== 'function') {
        throw new Error(`INVALID_TOOL_IN_MODULE:${id}`);
      }
      const normName = normalizeToolName(name);
      if (this.toolToHandler.has(name) || this.toolNamesNormalized.has(normName) || batchNamesNorm.has(normName)) {
        throw new Error(`DUPLICATE_TOOL_NAME:${name}`);
      }
      const declaredAuthPolicy = tool.authPolicy !== undefined
        ? validateToolAuthPolicyDeclaration(name, tool.authPolicy)
        : null;
      const inputSchema = tool.inputSchema || { type: 'object', properties: {} };
      checkSchemaPatterns(name, inputSchema);
      const visibility = tool.visibility;
      const normalizedVisibility = Array.isArray(visibility) && visibility.length > 0 ? [...visibility] : ['app'];
      batchNamesNorm.add(normName);
      pending.set(name, {
        normName,
        entry: { module: mod, handler, inputSchema, authPolicy: declaredAuthPolicy, visibility: normalizedVisibility },
        definition: {
          moduleId: id,
          name,
          title: tool.title || name,
          description: tool.description || '',
          inputSchema,
          visibility: [...normalizedVisibility],
        },
      });
    }

    this.modules.push(mod);
    this.modulesById.set(id, mod);
    for (const [name, { normName, entry, definition }] of pending) {
      this.toolNamesNormalized.add(normName);
      this.toolToHandler.set(name, entry);
      this.toolDefinitions.push(definition);
    }
  }

  listTools() {
    return this.toolDefinitions.map((t) => ({ ...t }));
  }

  hasTool(name) {
    return this.toolToHandler.has(name);
  }

  getToolAuthPolicy(name) {
    return this.toolToHandler.get(name)?.authPolicy || null;
  }

  getToolVisibility(name) {
    const vis = this.toolToHandler.get(name)?.visibility;
    return Array.isArray(vis) && vis.length > 0 ? [...vis] : ['app'];
  }

  getAuthCoverageReport() {
    const unclassifiedTools = [];
    let manifestCovered = 0;
    let moduleCovered = 0;
    for (const def of this.toolDefinitions) {
      const entry = this.toolToHandler.get(def.name);
      const res = resolveToolAuthClass(def.name, {}, entry?.authPolicy || null);
      if (!res.classified) unclassifiedTools.push(def.name);
      else if (res.source === 'module') moduleCovered++;
      else if (res.source === 'manifest') manifestCovered++;
      else unclassifiedTools.push(def.name);
    }
    return {
      totalTools: this.toolDefinitions.length,
      moduleCovered,
      manifestCovered,
      unclassifiedTools,
      coveragePct: this.toolDefinitions.length === 0 ? 100 : Math.round(((moduleCovered + manifestCovered) / this.toolDefinitions.length) * 1000) / 10,
      auditUnclassifiedCalls: this.auditUnclassifiedCalls,
    };
  }

  isReadOnlyInvocation(name, args = {}) {
    const entry = this.toolToHandler.get(name);
    if (!entry) return false;
    const cleanArgs = validateToolArgs(name, entry.inputSchema, args);
    const { authClass } = resolveToolAuthClass(name, cleanArgs, entry.authPolicy);
    return authClass === 'public-read' || authClass === 'authenticated-read';
  }

  async invokeTool(name, args = {}, ctx = {}) {
    const entry = this.toolToHandler.get(name);
    if (!entry) {
      throw new Error(`UNKNOWN_TOOL:${name}`);
    }
    const effectiveAudience = ctx?.callerAudience !== undefined
      ? normalizeCallerAudience(ctx.callerAudience)
      : 'app';
    const toolVisibility = Array.isArray(entry.visibility) && entry.visibility.length > 0 ? entry.visibility : ['app'];
    assertToolVisibilityAllowed(name, toolVisibility, effectiveAudience);
    const cleanArgs = validateToolArgs(name, entry.inputSchema, args);
    const decision = resolveToolAuthClass(name, cleanArgs, entry.authPolicy || null);
    if (!decision.classified) {
      this.auditUnclassifiedCalls++;
    }
    const mustAuth = requiresAppToken(decision.authClass);
    if (mustAuth) {
      if (!timingSafeTokenMatch(ctx?.sessionToken, args?._appToken)) {
        throw new Error(`WRITE_ACTION_UNAUTHORIZED:${name}`);
      }
      if (decision.authClass === 'confirmed-write' || (await requiresExtensionConfirmation(name, cleanArgs, ctx))) {
        if (args?.confirmAction !== true) {
          throw new Error(`CONFIRMATION_REQUIRED:${name}`);
        }
      }
    }
    // Enforce fail-closed policy kernel whenever emergencyState, policySubject, or approvalStore is active (P1-01).
    if (ctx?.emergencyState || ctx?.policySubject || ctx?.approvalStore) {
      const resolvedProjectId = ctx?.projectId || 'v2:main';
      const serverSubject = ctx?.policySubject || {
        subjectId: 'authenticated-local-operator',
        role: decision.authClass === 'confirmed-write' ? 'OWNER' : 'OPERATOR',
        capabilities: decision.authClass === 'confirmed-write' ? ['tool:write', 'tool:confirm'] : ['tool:write'],
        projectId: resolvedProjectId,
      };
      const kernelInput = {
        toolName: name,
        args: cleanArgs,
        declaredPolicy: entry.authPolicy || null,
        subject: serverSubject,
        evidence: {
          emergencyState: ctx?.emergencyState || 'NORMAL',
        },
        approval: ctx?.approval ?? null,
        approvalStore: ctx?.approvalStore || null,
        consumeApproval: Boolean(ctx?.approvalStore && ctx?.approval),
        projectId: resolvedProjectId,
        policy: ctx?.policy,
        visibility: toolVisibility,
        callerAudience: effectiveAudience,
      };
      let kernelDecision = evaluateToolPolicyKernel(kernelInput);
      if (
        kernelDecision.decision !== 'ALLOW'
        && kernelDecision.reasons.length === 1
        && kernelDecision.reasons[0] === 'APPROVAL_REQUIRED'
        && ctx?.approval === undefined
        && ctx?.requireExplicitApproval !== true
        && mustAuth
        && args?.confirmAction === true
        && decision.authClass === 'confirmed-write'
        && ctx?.approvalStore
        && typeof ctx.approvalStore.issue === 'function'
      ) {
        const issued = ctx.approvalStore.issue({
          issuer: 'local-owner-confirm-action',
          projectId: resolvedProjectId,
          bindingDigest: kernelDecision.approvalBindingDigest,
          policyVersion: kernelDecision.policyVersion,
          ttlMs: 30_000,
        });
        kernelDecision = evaluateToolPolicyKernel({
          ...kernelInput,
          approval: { approvalId: issued.approvalId },
          approvalStore: ctx.approvalStore,
          consumeApproval: true,
        });
      }
      if (kernelDecision.decision !== 'ALLOW') {
        throw new Error(`POLICY_DENIED:${kernelDecision.reasons.join(',')}`);
      }
    }
    return await entry.handler(cleanArgs, ctx);
  }

  async getDashboardSnapshot(ctx, options = {}) {
    const capabilities = await ctx.store.readCapabilities();
    const controlConfig = await ctx.store.readControlConfig();
    const scoreboard = await ctx.store.readScoreboard();
    let targetsPromise = null;
    let viewerStatusPromise = null;
    const sharedCtx = {
      ...ctx,
      capabilities,
      controlConfig,
      scoreboard,
      options,
      getWorkspaceTargets: () => {
        if (!targetsPromise) targetsPromise = discoverWorkspaceTargets(ctx.roots);
        return targetsPromise;
      },
      getProjectViewerStatus: () => {
        if (!viewerStatusPromise) {
          viewerStatusPromise = ctx.projectViewer
            ? ctx.projectViewer.getStatus({ fetchLive: false })
            : Promise.resolve(null);
        }
        return viewerStatusPromise;
      },
    };

    const descriptors = [];
    const summaries = {};
    const alerts = [];

    const capById = new Map((capabilities.modules || []).map((m) => [m.id, m]));
    const moduleResults = await Promise.all(
      this.modules.map(async (mod) => {
        if (typeof mod.getSummary !== 'function') return { mod, res: null, err: null };
        try {
          return { mod, res: await mod.getSummary(sharedCtx), err: null };
        } catch (err) {
          return { mod, res: null, err };
        }
      }),
    );
    for (const { mod, res, err } of moduleResults) {
      if (err) {
        const capMeta = capById.get(mod.id) || {};
        descriptors.push({
          id: mod.id,
          group: capMeta.group || 'projects',
          icon: capMeta.icon || 'alert',
          title: capMeta.title || mod.id,
          shortTitle: capMeta.shortTitle || mod.id,
          description: capMeta.description || '',
          order: typeof capMeta.order === 'number' ? capMeta.order : 999,
          status: 'error',
          badge: 'ERR',
        });
        alerts.push({
          severity: 'danger',
          code: 'MODULE_SUMMARY_ERROR',
          title: `Ошибка загрузки модуля «${capMeta.shortTitle || mod.id}»`,
          message: redactSecrets(err?.message || String(err)),
        });
        continue;
      }
      if (res && typeof res === 'object') {
        const mergeDesc = (rawDesc) => {
          const capMeta = capById.get(rawDesc.id) || {};
          return {
            ...rawDesc,
            group: capMeta.group || rawDesc.group || 'projects',
            icon: capMeta.icon || rawDesc.icon || '•',
            title: capMeta.title || rawDesc.title,
            shortTitle: capMeta.shortTitle || rawDesc.shortTitle,
            description: capMeta.description || rawDesc.description || '',
            order: typeof capMeta.order === 'number' ? capMeta.order : (rawDesc.order ?? 999),
          };
        };
        if (res.descriptor) {
          descriptors.push(mergeDesc(res.descriptor));
        }
        if (Array.isArray(res.descriptors)) {
          for (const d of res.descriptors) {
            if (d && d.id) descriptors.push(mergeDesc(d));
          }
        }
        if (res.data !== undefined) summaries[mod.id] = res.data;
        if (Array.isArray(res.alerts)) alerts.push(...res.alerts);
      }
    }

    descriptors.sort((a, b) => (a.order || 999) - (b.order || 999));

    return {
      generatedAtUtc: new Date().toISOString(),
      product: capabilities.product || 'DF Control Center',
      version: capabilities.version || '1.0.0',
      schemaVersion: controlConfig.schemaVersion || 3,
      groups: Array.isArray(capabilities.groups) ? capabilities.groups : [],
      rootsConfigured: ctx.roots.configured,
      roots: {
        hubConfigured: Boolean(ctx.roots.hubRoot),
        v2Configured: Boolean(ctx.roots.v2Root),
        kbConfigured: Boolean(ctx.roots.kbRoot),
      },
      modules: descriptors,
      alerts,
      summaries,
    };
  }
}

export function createModuleRegistry(modules = []) {
  return new ModuleRegistry(modules);
}
