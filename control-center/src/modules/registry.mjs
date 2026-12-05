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
    if (!mod || !mod.id) {
      throw new Error('MODULE_MISSING_ID');
    }
    if (this.modulesById.has(mod.id)) {
      throw new Error(`DUPLICATE_MODULE_ID:${mod.id}`);
    }
    this.modules.push(mod);
    this.modulesById.set(mod.id, mod);

    const tools = Array.isArray(mod.tools) ? mod.tools : [];
    for (const tool of tools) {
      if (!tool?.name || typeof tool.handler !== 'function') {
        throw new Error(`INVALID_TOOL_IN_MODULE:${mod.id}`);
      }
      if (this.toolToHandler.has(tool.name)) {
        throw new Error(`DUPLICATE_TOOL_NAME:${tool.name}`);
      }
      this.toolToHandler.set(tool.name, { module: mod, handler: tool.handler });
      this.toolDefinitions.push({
        moduleId: mod.id,
        name: tool.name,
        title: tool.title || tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        visibility: Array.isArray(tool.visibility) ? tool.visibility : ['app'],
      });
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
    return await entry.handler(args, ctx);
  }

  async getDashboardSnapshot(ctx, options = {}) {
    const capabilities = await ctx.store.readCapabilities();
    const controlConfig = await ctx.store.readControlConfig();
    const scoreboard = await ctx.store.readScoreboard();
    const sharedCtx = {
      ...ctx,
      capabilities,
      controlConfig,
      scoreboard,
      options,
    };

    const descriptors = [];
    const summaries = {};
    const alerts = [];

    const capById = new Map((capabilities.modules || []).map((m) => [m.id, m]));
    for (const mod of this.modules) {
      if (typeof mod.getSummary === 'function') {
        const res = await mod.getSummary(sharedCtx);
        if (res && typeof res === 'object') {
          if (res.descriptor) {
            const capMeta = capById.get(res.descriptor.id) || {};
            descriptors.push({
              group: capMeta.group || 'operations',
              icon: capMeta.icon || '•',
              title: capMeta.title || res.descriptor.title,
              shortTitle: capMeta.shortTitle || res.descriptor.shortTitle,
              description: capMeta.description || '',
              ...res.descriptor,
            });
          }
          if (Array.isArray(res.descriptors)) descriptors.push(...res.descriptors);
          if (res.data !== undefined) summaries[mod.id] = res.data;
          if (Array.isArray(res.alerts)) alerts.push(...res.alerts);
        }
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
