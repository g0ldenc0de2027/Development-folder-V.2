import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const ToggleAuxPaneSchema = z.object({ isError: z.boolean().optional() }).passthrough();

/**
 * Transport abstraction decoupling UI views from the host runtime.
 * Default transport uses @modelcontextprotocol/ext-apps; future Project Viewer V2
 * can swap in an HTTP fetch transport with zero changes to UI view modules.
 */
export function createAntigravityTransport() {
  const app = new App({ name: 'DF Control Center', version: '0.1.0' }, {});
  let connected = false;
  let sessionToken = '';
  const listeners = {
    input: [],
    result: [],
    theme: [],
  };

  app.ontoolinput = ({ arguments: args }) => {
    for (const cb of listeners.input) cb(args);
  };

  app.ontoolresult = (result) => {
    const token = result?.structuredContent?.sessionToken;
    if (typeof token === 'string' && token) sessionToken = token;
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
      if (!sessionToken && name !== 'app_get_dashboard') {
        const dashRes = await app.callServerTool({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
        const tok = dashRes?.structuredContent?.sessionToken;
        if (typeof tok === 'string' && tok) sessionToken = tok;
      }
      const payloadArgs = { ...(args && typeof args === 'object' ? args : {}) };
      if (sessionToken && name !== 'app_get_dashboard' && !Object.prototype.hasOwnProperty.call(payloadArgs, '_appToken')) {
        payloadArgs._appToken = sessionToken;
      }
      const res = await app.callServerTool({ name, arguments: payloadArgs });
      if (res?.isError) {
        const msg = res?.structuredContent?.error || res?.content?.[0]?.text || `Tool ${name} failed`;
        throw new Error(msg);
      }
      if (name === 'app_get_dashboard' && typeof res?.structuredContent?.sessionToken === 'string' && res.structuredContent.sessionToken) {
        sessionToken = res.structuredContent.sessionToken;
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
