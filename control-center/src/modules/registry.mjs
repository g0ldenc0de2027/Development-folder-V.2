import crypto from 'node:crypto';
import { discoverWorkspaceTargets } from '../core/df-runner.mjs';
import { redactSecrets } from '../core/redaction.mjs';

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

function checkSchemaPatterns(toolName, schema, seen = new WeakSet()) {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return;
  seen.add(schema);
  if (Object.hasOwn(schema, 'pattern')) schemaPattern(toolName, schema);
  for (const child of Object.values(schema.properties ?? {})) checkSchemaPatterns(toolName, child, seen);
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
    if (schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          throw new Error(`INVALID_TOOL_ARGS:${toolName}:UNKNOWN_PROPERTY:${propPath ? `${propPath}.${key}` : key}`);
        }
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

function timingSafeTokenMatch(expectedToken, providedToken) {
  if (typeof expectedToken !== 'string' || !expectedToken || typeof providedToken !== 'string' || !providedToken) {
    return false;
  }
  const a = Buffer.from(expectedToken, 'utf8');
  const b = Buffer.from(providedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const ALWAYS_MUTATING_TOOLS = new Set([
  'app_rebuild_panel',
  'app_register_extension',
  'app_remove_extension',
  'app_delete_ai_ticket',
  'app_create_ai_ticket',
  'app_update_agent_config',
  'app_register_provider',
  'app_remove_provider',
  'app_update_policies',
  'app_update_model_pricing',
  'app_ticket_action',
  'app_run_extension',
  'app_wave_action',
  'app_save_project_plan',
]);

function isMutatingInvocation(name, args) {
  if (ALWAYS_MUTATING_TOOLS.has(name)) return true;
  if (name === 'app_backup_action') return args.action === 'backup_run';
  if (name === 'app_kb_action') {
    const a = args?.action;
    if (['rebuild_index', 'vault_connect', 'vault_disconnect', 'vault_rebind', 'inbox_triage', 'vault_pick_folder'].includes(a)) {
      return true;
    }
    if (a === 'promote' && args?.dryRun !== true) return true;
    return false;
  }
  if (name === 'app_df_task_action') return args.action === 'task_new_create' || args.action === 'task_sync';
  if (name === 'app_factory_action') return args.action === 'scaffold_create' || args.action === 'agents_sync_apply';
  if (name === 'app_project_viewer_action') return ['start', 'restart', 'stop'].includes(args.action);
  if (name === 'app_template_action') return args.action === 'upgrade_apply';
  if (name === 'app_project_analytics_query') return Boolean(args.autoStart) || args.action === 'refresh' || args.action === 'sync';
  if (name === 'app_engineering_check') return args.check === 'run_quality_gate';
  if (name === 'app_mimo_desktop_gateway') return ['talk', 'report_event'].includes(args.action);
  if (name === 'app_cache_engine_action') return ['cas_get', 'cas_put', 'cas_prune', 'clear_local_cache', 'lint_prefix', 'compress_output'].includes(args.action);
  if (name === 'app_todo_action') return !['query', 'export_json', 'export_markdown', 'format_df_draft', 'hotkey_status'].includes(args.action);
  if (name === 'app_token_craft_guard_config') return args.action === 'update';
  return false;
}

async function requiresExplicitConfirmation(name, args, ctx) {
  if (name === 'app_backup_action') return args.action === 'backup_run';
  if (name === 'app_kb_action') {
    return ['vault_rebind', 'vault_disconnect'].includes(args?.action)
      || (args?.action === 'promote' && args?.dryRun === false);
  }
  if (
    name === 'app_rebuild_panel' ||
    name === 'app_register_extension' ||
    name === 'app_remove_extension' ||
    name === 'app_delete_ai_ticket'
  ) {
    return true;
  }
  if (name === 'app_create_ai_ticket') return Boolean(args.runImmediately);
  if (name === 'app_df_task_action') return args.action === 'task_new_create';
  if (name === 'app_factory_action') return args.action === 'scaffold_create';
  if (name === 'app_wave_action') return ['run_wave', 'stop_process', 'emergency_stop_all'].includes(args.action);
  if (name === 'app_project_viewer_action') return ['start', 'restart', 'stop'].includes(args.action);
  if (name === 'app_template_action') return args.action === 'upgrade_apply';
  if (name === 'app_engineering_check') return args.check === 'run_quality_gate';
  if (name === 'app_mimo_desktop_gateway') return args.action === 'talk';
  if (name === 'app_cache_engine_action') return args.action === 'clear_local_cache';
  if (name === 'app_todo_action') return args.action === 'send_to_df_kb' || args.action === 'hotkey_start' || args.action === 'import_json';
  if (name === 'app_run_extension') {
    const extId = String(args.extensionId || '').trim();
    if (!ctx?.store) return true;
    const repoExt = await ctx.store.readRepoExtensions().catch(() => ({ extensions: [] }));
    const cfg = await ctx.store.readControlConfig().catch(() => ({ customExtensions: [] }));
    const all = [...(repoExt.extensions || []), ...(cfg.customExtensions || [])];
    const match = all.find((e) => e?.id === extId);
    return !match || match.ctrl03Safe !== true;
  }
  return false;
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
    this.toolDefinitions = [];

    for (const mod of modules) {
      this.register(mod);
    }
  }

  register(mod) {
    const id = mod?.id;
    if (!id) throw new Error('MODULE_MISSING_ID');
    if (this.modulesById.has(id)) throw new Error(`DUPLICATE_MODULE_ID:${id}`);

    // Resolve and validate all metadata before publishing any part of this module.
    const pending = new Map();
    const tools = mod.tools;
    for (const tool of Array.isArray(tools) ? tools : []) {
      const name = tool?.name;
      const handler = tool?.handler;
      if (!name || typeof handler !== 'function') {
        throw new Error(`INVALID_TOOL_IN_MODULE:${id}`);
      }
      if (this.toolToHandler.has(name) || pending.has(name)) {
        throw new Error(`DUPLICATE_TOOL_NAME:${name}`);
      }
      const inputSchema = tool.inputSchema || { type: 'object', properties: {} };
      checkSchemaPatterns(name, inputSchema);
      const visibility = tool.visibility;
      const definition = {
        moduleId: id,
        name,
        title: tool.title || name,
        description: tool.description || '',
        inputSchema,
        visibility: Array.isArray(visibility) ? visibility : ['app'],
      };
      pending.set(name, { entry: { module: mod, handler, inputSchema }, definition });
    }

    this.modules.push(mod);
    this.modulesById.set(id, mod);
    for (const [name, { entry, definition }] of pending) {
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

  async invokeTool(name, args = {}, ctx = {}) {
    const entry = this.toolToHandler.get(name);
    if (!entry) {
      throw new Error(`UNKNOWN_TOOL:${name}`);
    }
    const cleanArgs = validateToolArgs(name, entry.inputSchema, args);
    if (isMutatingInvocation(name, cleanArgs)) {
      if (!timingSafeTokenMatch(ctx?.sessionToken, args?._appToken)) {
        throw new Error(`WRITE_ACTION_UNAUTHORIZED:${name}`);
      }
      if (await requiresExplicitConfirmation(name, cleanArgs, ctx)) {
        if (args?.confirmAction !== true) {
          throw new Error(`CONFIRMATION_REQUIRED:${name}`);
        }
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
          icon: capMeta.icon || '⚠',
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
