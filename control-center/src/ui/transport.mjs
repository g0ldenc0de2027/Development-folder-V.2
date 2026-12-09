import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { isIdeModuleRead } from '../core/ide-tool-policy.mjs';

const ToggleAuxPaneSchema = z.object({ isError: z.boolean().optional() }).passthrough();

/**
 * Transport abstraction decoupling UI views from the host runtime.
 * Default transport uses @modelcontextprotocol/ext-apps; future Project Viewer V2
 * can swap in an HTTP fetch transport with zero changes to UI view modules.
 */
export function createAntigravityTransport() {
  const app = new App({ name: 'DF Control Center', version: '1.0.0' }, {});
  let connected = false;
  const listeners = {
    input: [],
    result: [],
    theme: [],
  };

  app.ontoolinput = ({ arguments: args }) => {
    for (const cb of listeners.input) cb(args);
  };

  app.ontoolresult = (result) => {
    for (const cb of listeners.result) cb(result);
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    for (const cb of listeners.theme) cb(ctx);
  };

  return {
    async init() {
      if (connected) return this.getHostInfo();
      await app.connect();
      connected = true;
      const ctx = app.getHostContext();
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      return this.getHostInfo();
    },

    getHostInfo() {
      return {
        capabilities: app.getHostCapabilities() || {},
        context: app.getHostContext() || {},
      };
    },

    onToolInput(cb) {
      listeners.input.push(cb);
    },

    onToolResult(cb) {
      listeners.result.push(cb);
    },

    onThemeChange(cb) {
      listeners.theme.push(cb);
    },

    async callTool(name, args = {}) {
      if (name !== 'app_get_dashboard' && !isIdeModuleRead(name, args)) {
        throw new Error('Панель IDE доступна только для чтения. Операции выполняются в локальном терминале.');
      }
      const res = await app.callServerTool({ name, arguments: args });
      if (res?.isError) {
        const msg = res?.structuredContent?.error || res?.content?.[0]?.text || `Tool ${name} failed`;
        throw new Error(msg);
      }
      return res?.structuredContent ?? null;
    },

    async openExternalLink(url) {
      const caps = app.getHostCapabilities() || {};
      if (!caps.openLinks) return false;
      await app.openLink({ url });
      return true;
    },

    async openWorkspaceFile(filePath) {
      if (!filePath) return false;
      const normalized = filePath.replace(/\\/g, '/');
      const uri = normalized.startsWith('file://')
        ? normalized
        : `file:///${normalized.replace(/^\/+/, '')}`;
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          },
          ToggleAuxPaneSchema,
        );
        return !res?.isError;
      } catch {
        return false;
      }
    },

    async sendCoordinatorMessage(text) {
      const caps = app.getHostCapabilities() || {};
      if (!caps.message) return false;
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      return true;
    },
  };
}
